import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';

import { PosthogPersonDeletionPort } from './posthog-person-deletion.port';

/** The most ids the registry holds. Past it, `has` reads the store per id. */
export const ERASED_MEMBER_LIMIT = 50_000;
/** How often the set is read again from the store. */
export const ERASED_MEMBER_REFRESH_MS = 5 * 60_000;

/**
 * The set of members who asked to be erased, in memory, so an analytics send
 * path can ask "is this member erased?" without a database read (#6645 step 5).
 * It holds the `distinct_id` of every row in `posthog_person_deletions`,
 * whatever its status: a row means the member asked.
 *
 * Two ways to ask:
 * - `has(id)` is for paths that can wait (the outbox consumer, the profile
 *   sync). It never answers "not erased" from a set that cannot vouch for the
 *   id: before the first successful load, or after a load that hit the limit
 *   for an id it does not hold, it awaits one point read (`isErased`). A failed
 *   point read throws to the caller.
 * - `holds(id)` is for the hot direct paths (`capture`, `identify`). It reads
 *   memory only and answers true only for an id in the set. That is the
 *   remaining gap: before the first load, and for an id past the limit, it
 *   answers false and the event is sent as before.
 *
 * Refresh: a load at module start and then every 5 minutes. It is read only
 * and fills this process's own memory, so it runs on EVERY instance that sends
 * analytics. It is deliberately not behind the legacy cron switch
 * (`CRON_ENABLED=false`, which makes one stack the single owner of write jobs):
 * an instance with that switch off still sends analytics and needs the set
 * (a per-replica cache). A
 * failed refresh keeps the last good set, warns without any id, and is tried
 * again at the next interval. `add` puts an id in at once on the instance that
 * erased the member. Nothing here logs an id.
 */
@Injectable()
export class ErasedMemberRegistry implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ErasedMemberRegistry.name);
  private ids = new Set<string>();
  private loaded = false;
  private truncated = false;
  private warnedTruncated = false;
  private inflight: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  /**
   * Ids `add` was given. Kept for the life of the process and merged into every
   * refresh: a row is never deleted (one row per member, for ever), and a read
   * that began before the row was stored must not forget the id.
   */
  private readonly added = new Set<string>();

  constructor(private readonly port: PosthogPersonDeletionPort) {}

  /**
   * Starts the first load without making the module start wait for it, and the
   * refresh every 5 minutes. A plain timer, not a scheduler decorator: the
   * decorators are the legacy-cron kind, each one listed in the scheduled-job
   * inventory and gated by `CRON_ENABLED`, and this refresh is neither a job
   * that writes nor one that may be single-owned. The timer is unref'd, so it
   * never holds the process open, and `refresh` never rejects.
   */
  onModuleInit(): void {
    void this.refresh();
    this.timer = setInterval(() => {
      void this.refresh();
    }, ERASED_MEMBER_REFRESH_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** True once a refresh has succeeded at least once. */
  isLoaded(): boolean {
    return this.loaded;
  }

  /** Puts an id in at once. An empty id is ignored. */
  add(distinctId: string): void {
    const id = distinctId?.trim();
    if (!id) return;
    this.ids.add(id);
    this.added.add(id);
  }

  /**
   * Memory only: true when the id is in the set. False means "not known to be
   * erased", not "not erased": before the first load, and for an id past the
   * limit, it is false. For the paths that must not wait on the database.
   */
  holds(distinctId: string): boolean {
    return this.ids.has(distinctId);
  }

  /**
   * Whether the member asked to be erased. Answers from memory when the set can
   * vouch for the id, else awaits one point read. Throws when that read fails.
   */
  async has(distinctId: string): Promise<boolean> {
    if (this.ids.has(distinctId)) return true;
    if (this.loaded && !this.truncated) return false;
    return this.port.isErased(distinctId);
  }

  /** Reads the set again. Never rejects. Two calls at once share one read. */
  refresh(): Promise<void> {
    if (this.inflight) return this.inflight;
    this.inflight = this.load().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async load(): Promise<void> {
    try {
      const answer = await this.port.listErasedDistinctIds(ERASED_MEMBER_LIMIT);
      const next = new Set(answer.ids);
      for (const id of this.added) next.add(id);
      this.ids = next;
      this.truncated = answer.truncated;
      this.loaded = true;
      if (answer.truncated && !this.warnedTruncated) {
        this.warnedTruncated = true;
        this.logger.warn(
          `erased-member registry hit its limit of ${ERASED_MEMBER_LIMIT}: it holds ${next.size} ids and checks the rest one by one; the direct analytics path cannot see an id past the limit`,
        );
      }
    } catch (error) {
      // The error text is not logged: a store error can echo a filter value.
      this.logger.warn(
        `erased-member registry refresh failed (${
          error instanceof Error ? error.name : 'unknown error'
        }); keeping the last good set and trying again at the next interval`,
      );
    }
  }
}
