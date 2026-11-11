import {
  ADMIN_V2_EMAIL_SKIP_CHANNELS,
  ADMIN_V2_EMAIL_SKIP_REASONS,
  bangkokDayKey,
  type AdminV2EmailSkipChannel,
  type AdminV2EmailSkipReason,
} from '@gogocash/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { OPS_ALERT_EVENT_KEYS } from 'src/ops-alert/ops-alert-event.catalog';

import { NOTIFICATION_EVENT_CATALOG } from './notification-event.catalog';
import { notificationSkipCountIndexReady } from './notification-skip-count-index.migration';
import { NotificationSkipCount } from './schemas/notification-skip-count.schema';

/** A key it has seen is trusted this long: a migration never drops one, a repair might. */
export const SKIP_COUNTER_INDEX_RECHECK_MS = 5 * 60_000;
/** A missing key is looked for again after this long, so the migration takes effect without a restart. */
export const SKIP_COUNTER_INDEX_MISSING_RECHECK_MS = 60_000;
/**
 * Most counter writes in flight at once. More are dropped, never queued.
 *
 * The counter borrows connections from the pool the send path reads and claims
 * from. The driver's default pool is 100, the app sets none of its own, and
 * the driver waits for a free connection with no limit, so a cap of 100 let a
 * slow Mongo hold every connection with increments while the sends queued
 * behind them (#6111 review). 16 is about a sixth of that pool (a spec pins it
 * at a quarter or less). At a few milliseconds a write that is thousands of
 * skips a second, far more than any caller issues, so the cap only bites when
 * Mongo is slow, which is when it should. The index check is one more call and
 * never concurrent.
 */
export const SKIP_COUNTER_MAX_IN_FLIGHT = 16;
/**
 * The server-side time limit (`maxTimeMS`) on every database call the counter
 * makes: one second. A single-document upsert on a unique key takes
 * milliseconds, so this is hundreds of times the usual. It is long enough to
 * ride out a brief stall (a checkpoint, a short election) without dropping
 * increments, and short enough that a stalled Mongo gives back each of the
 * cap's connections within a second. It bounds the server's work, not the wait
 * for a free connection (the driver's queue has no limit): the cap bounds that.
 */
export const SKIP_COUNTER_MAX_TIME_MS = 1_000;
/** One warning of each kind at most this often. */
export const SKIP_COUNTER_LOG_INTERVAL_MS = 60_000;

/** One skip decision: which message, on which channel, and why. */
export type NotificationSkipInput = {
  readonly event_key: string;
  readonly channel: AdminV2EmailSkipChannel;
  readonly reason: AdminV2EmailSkipReason;
};

/** The counter document's unique key. */
export type NotificationSkipKey = {
  readonly day: string;
  readonly event_key: string;
  readonly channel: AdminV2EmailSkipChannel;
  readonly reason: AdminV2EmailSkipReason;
};

/**
 * Every message the counter may count: the member catalog and the ops alert
 * kinds. A counter document has no ledger name, so the two lists must not
 * share a key (the spec pins it).
 */
const MESSAGE_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(NOTIFICATION_EVENT_CATALOG),
  ...OPS_ALERT_EVENT_KEYS,
]);
const CHANNELS: ReadonlySet<string> = new Set(ADMIN_V2_EMAIL_SKIP_CHANNELS);
const REASONS: ReadonlySet<string> = new Set(ADMIN_V2_EMAIL_SKIP_REASONS);

/**
 * The counter document a skip raises, or null when the decision is not
 * countable. The message, channel and reason must come from their closed
 * lists, so the collection stays at most days x messages x channels x reasons
 * documents and no member id, address or free text can reach it. The day is
 * the Bangkok calendar day of `now`, whatever the host's zone is. Only these
 * four fields leave: whatever else a caller passes is dropped.
 */
export function skipCountKey(
  input: NotificationSkipInput,
  now: Date,
): NotificationSkipKey | null {
  if (!(now instanceof Date)) return null;
  const day = bangkokDayKey(now);
  if (day === null) return null;
  const { event_key, channel, reason } = input ?? ({} as NotificationSkipInput);
  if (typeof event_key !== 'string' || !MESSAGE_KEYS.has(event_key))
    return null;
  if (typeof channel !== 'string' || !CHANNELS.has(channel)) return null;
  if (typeof reason !== 'string' || !REASONS.has(reason)) return null;
  return { day, event_key, channel, reason };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

/**
 * #5813 — counts the sends that were skipped, by Bangkok day, message,
 * channel and reason: `$inc` on an upsert of one small document (see
 * `NotificationSkipCount`).
 *
 * Bookkeeping, never a gate. `record` returns nothing, so no caller can wait
 * for it, and it:
 *  - NEVER THROWS or rejects: every failure is caught and logged by message,
 *    channel, reason and error name, never the error text, a member or an
 *    address, and at most once a minute;
 *  - NEVER WAITS ON THE SEND: `record` returns before any database call has
 *    finished. It starts the index check and the write and awaits neither, so
 *    a slow or down Mongo delays no one;
 *  - FAILS CLOSED: it writes only while the unique key exists
 *    (`migrate:notification-skip-count-index`). Without that key two
 *    concurrent first skips of one key could each insert a document and the
 *    counts would split. A missing key is looked for again every minute and a
 *    seen one every five, so running the migration starts counting with no
 *    restart, and dropping it stops it;
 *  - IS BOUNDED ON THE POOL THE SENDS SHARE (#6111 review): at most
 *    `SKIP_COUNTER_MAX_IN_FLIGHT` (16, a sixth of the driver's default pool of
 *    100) writes run at once, and every database call it makes (the write and
 *    the index check) carries a `maxTimeMS` of `SKIP_COUNTER_MAX_TIME_MS`. A
 *    slow or down Mongo drops increments instead of queueing them and gives
 *    each connection back within that limit, so the counter cannot hold the
 *    connections the send path reads and claims from. The limit bounds the
 *    server's work, not the wait for a free connection (the driver's queue has
 *    no limit): the cap bounds that.
 *
 * Each decision is one increment, so a retried occurrence that is skipped
 * twice counts twice. The counts are skip decisions, not messages.
 */
@Injectable()
export class NotificationSkipCounterService {
  private readonly logger = new Logger(NotificationSkipCounterService.name);
  private readonly pending = new Set<Promise<void>>();
  private readonly lastWarnAt = new Map<string, number>();
  private indexReady = false;
  private indexCheckedAt = Number.NEGATIVE_INFINITY;
  private indexCheck: Promise<boolean> | null = null;
  /** What the last successful index check found; null before the first. */
  private lastReported: boolean | null = null;

  constructor(
    @InjectModel(NotificationSkipCount.name)
    private readonly model: Model<NotificationSkipCount>,
  ) {}

  /**
   * Counts one skip decision. Returns at once; the write happens later, if
   * the unique key exists and the counter has room. `now` is the moment of the
   * decision and defaults to the present.
   */
  record(input: NotificationSkipInput, now: Date = new Date()): void {
    try {
      const key = skipCountKey(input, now);
      if (key === null) {
        // Nothing of the input is echoed: it is the one thing that could
        // carry a member id or an address if a caller ever passed one.
        this.warnAtMostOnce(
          'refused',
          'Skip not counted: not a known message, channel or reason.',
        );
        return;
      }
      if (this.pending.size >= SKIP_COUNTER_MAX_IN_FLIGHT) {
        this.warnAtMostOnce(
          'saturated',
          `Skip counter is saturated (${SKIP_COUNTER_MAX_IN_FLIGHT} writes in flight); increments are dropped until they settle.`,
        );
        return;
      }
      const write = this.write(key);
      this.pending.add(write);
      void write.finally(() => {
        this.pending.delete(write);
      });
    } catch (error) {
      this.warnAtMostOnce('record', `Skip not counted: ${errorName(error)}`);
    }
  }

  /**
   * Resolves when every write started so far has settled, never rejects. For
   * specs: the send path never calls it.
   */
  async idle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled(this.pending);
    }
  }

  /** Never rejects: the one place a failure is turned into a log line. */
  private async write(key: NotificationSkipKey): Promise<void> {
    try {
      if (!(await this.uniqueKeyExists())) return;
      // `.exec()`: a Mongoose query is lazy and runs only when asked.
      await this.model
        .updateOne(
          { ...key },
          { $inc: { count: 1 } },
          // `maxTimeMS`: the server ends a write it cannot finish, so a stalled
          // Mongo gets the connection back (#6111 review).
          { upsert: true, maxTimeMS: SKIP_COUNTER_MAX_TIME_MS },
        )
        .exec();
    } catch (error) {
      this.warnAtMostOnce(
        'write',
        `Skip count write failed for ${key.event_key} (${key.channel}, ${key.reason}): ${errorName(error)}`,
      );
    }
  }

  private async uniqueKeyExists(): Promise<boolean> {
    const age = Date.now() - this.indexCheckedAt;
    const trusted = this.indexReady
      ? SKIP_COUNTER_INDEX_RECHECK_MS
      : SKIP_COUNTER_INDEX_MISSING_RECHECK_MS;
    if (age < trusted) return this.indexReady;
    // One look at a time, however many skips arrive while it runs.
    this.indexCheck ??= this.checkIndex().finally(() => {
      this.indexCheck = null;
    });
    return this.indexCheck;
  }

  /** Never rejects. A check that fails is a missing key: fail closed. */
  private async checkIndex(): Promise<boolean> {
    let ready: boolean;
    try {
      ready = await notificationSkipCountIndexReady(this.model.collection, {
        maxTimeMS: SKIP_COUNTER_MAX_TIME_MS,
      });
    } catch (error) {
      this.indexReady = false;
      this.indexCheckedAt = Date.now();
      this.warnAtMostOnce(
        'index',
        `Skip counter index check failed (${errorName(error)}); skips are not counted until it succeeds.`,
      );
      return false;
    }
    this.indexReady = ready;
    this.indexCheckedAt = Date.now();
    if (ready !== this.lastReported) {
      this.lastReported = ready;
      if (ready) {
        this.logger.log('Skip counter is counting: its unique key exists.');
      } else {
        this.logger.warn(
          'Skip counter is not set up: its unique key does not exist, so skipped sends are not counted. Run npm run migrate:notification-skip-count-index -w gogocash-api.',
        );
      }
    }
    return ready;
  }

  private warnAtMostOnce(kind: string, message: string): void {
    const now = Date.now();
    const last = this.lastWarnAt.get(kind);
    if (last !== undefined && now - last < SKIP_COUNTER_LOG_INTERVAL_MS) return;
    this.lastWarnAt.set(kind, now);
    this.logger.warn(message);
  }
}
