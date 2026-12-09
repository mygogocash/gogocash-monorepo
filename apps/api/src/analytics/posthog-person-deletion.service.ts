import { randomUUID } from 'node:crypto';

import { Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { actorKeyForUserId } from './actor-key';
import { ErasedMemberRegistry } from './erased-member-registry';
import {
  PosthogPersonDeletionPort,
  type PosthogPersonDeletionRow,
} from './posthog-person-deletion.port';
import type { PosthogVendorReceipt } from './schemas/posthog-person-deletion.schema';

const LEASE_MS = 60_000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 6 * 60 * 60_000; // 6h cap between retries of an error
/** Person records go in minutes; the event batch can take one to two weeks. */
const AFTER_REQUEST_MS = 60 * 60_000;
const POLL_INTERVAL_MS = 6 * 60 * 60_000;
/**
 * The gap between two looks that found nobody, and between two repeat requests
 * for a row whose person PostHog never made a status row for.
 */
const SECOND_LOOK_MS = 24 * 60 * 60_000;
/**
 * Margin for clock skew between PostHog's `created_at` and our clock, the same
 * on both sides: a status row counts from the first request less this margin
 * up to the claim's time plus this margin.
 */
const CLOCK_SKEW_MS = 60_000;
/** A date-time that carries `Z` or a numeric offset. */
const HAS_OFFSET = /[T ]\d{2}:\d{2}.*(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;
const UUID_SHAPE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/**
 * How many answered requests one row may have. A stored UUID the provider never
 * makes a status row for is asked about again once a day, and not for ever: past
 * this count the row is only polled, and stays open and visible.
 */
const MAX_ANSWERED_REQUESTS = 5;
const ERROR_ESCALATION_EVERY = 8;
const FETCH_TIMEOUT_MS = 5_000;
const BATCH_LIMIT_PER_TICK = 20;

/**
 * PostHog Cloud splits ingestion (`*.i.posthog.com`) from the private REST API
 * (`*.posthog.com`). `POSTHOG_HOST` in this repo is the capture/ingestion
 * host; the Persons delete/status endpoints live on the app host instead.
 * Self-hosted deployments typically use the same host for both, so anything
 * that doesn't match the Cloud ingestion pattern passes through unchanged.
 */
export function resolvePostHogApiHost(rawHost: string | undefined): string {
  const host = (rawHost || 'https://us.i.posthog.com').replace(/\/$/, '');
  const match = host.match(/^https:\/\/([a-z]+)\.i\.posthog\.com$/i);
  if (match) {
    return `https://${match[1]}.posthog.com`;
  }
  return host;
}

/**
 * What one claim did, in a fixed list that holds no identifier (#6645). A caller
 * can count these without ever seeing a row.
 * - `asked`: a request was sent and its answer recorded.
 * - `waiting`: nothing was asked; a status row is pending, or the row only waits
 *   for its 24 hours or its next poll.
 * - `proven`: `provider_completed`.
 * - `closed_no_person_found`, `closed_person_absent_events_unverified`: closed
 *   without a proof.
 * - `lost`: a write found the lease gone, and nothing more was done.
 */
export type PosthogDeletionAdvanceOutcome =
  | 'asked'
  | 'waiting'
  | 'proven'
  | 'closed_no_person_found'
  | 'closed_person_absent_events_unverified'
  | 'lost';

/**
 * The class of an error, with no text from the provider or the row. Derived
 * from what the service itself raised (fixed messages), from the error a store
 * call raised (`store`), or from the name a timed-out `fetch` gives its error.
 */
export type PosthogDeletionErrorClass =
  | 'http_4xx'
  | 'http_5xx'
  | 'http_429'
  | 'timeout'
  | 'redirect'
  | 'unexpected_answer'
  | 'deletion_errors'
  | 'store'
  | 'other';

/** What `advanceOne` answers: counts and fixed labels only. */
export type PosthogDeletionClaimResult =
  | { claimed: false }
  | { claimed: true; outcome: PosthogDeletionAdvanceOutcome }
  | { claimed: true; outcome: 'error'; errorClass: PosthogDeletionErrorClass };

/** The key and project id one claim is made with. */
export type PosthogDeletionAuth = { apiKey: string; projectId: string };

/** Errors a store call raised, told apart from the provider's by identity. */
const storeErrors = new WeakSet<object>();

/** The port, with every error a call raises remembered as a store error. */
function tagStoreErrors(
  port: PosthogPersonDeletionPort,
): PosthogPersonDeletionPort {
  return new Proxy(port, {
    get(target, property) {
      const member = Reflect.get(target, property, target);
      if (typeof member !== 'function') return member;
      return async (...args: unknown[]) => {
        try {
          return await Reflect.apply(member, target, args);
        } catch (error) {
          if (typeof error === 'object' && error !== null) {
            storeErrors.add(error);
          }
          throw error;
        }
      };
    },
  });
}

/**
 * What a redirect from the provider is reported as: a fixed message, with no
 * URL, no `Location` and no key. The calls carry the key in a header, so none
 * follows a redirect (`redirect: 'error'`).
 */
const REDIRECT_REFUSED = 'PostHog answered with a redirect, which is refused';

/**
 * The error handling for a provider call that carries the key. Each call sends
 * `redirect: 'error'`, so `fetch` never follows a redirect. The error it raises
 * for one (a `TypeError` whose cause says `unexpected redirect`) becomes the
 * one fixed error above; any other error is rethrown as it was.
 */
function refuseRedirect(error: unknown): never {
  const cause = (error as { cause?: unknown } | null)?.cause;
  // Read the message without `instanceof`: the error may come from another
  // realm (a test sandbox), where `instanceof Error` is false.
  const text = String((cause as { message?: unknown } | null)?.message ?? '');
  if (/redirect/i.test(text)) throw new Error(REDIRECT_REFUSED);
  throw error;
}

/** A 3xx answer that reaches the code anyway is a redirect too. */
function notRedirected(response: Response): Response {
  if (response.status >= 300 && response.status < 400) {
    throw new Error(REDIRECT_REFUSED);
  }
  return response;
}

/** The class of an error: never its message, only which kind of error it is. */
function classifyError(error: unknown): PosthogDeletionErrorClass {
  if (typeof error === 'object' && error !== null && storeErrors.has(error)) {
    return 'store';
  }
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : '';
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  if (/timed out|timeout/i.test(message)) return 'timeout';
  const http = /^PostHog [a-z_ ]+ failed: HTTP (\d{3})$/.exec(message);
  if (http) {
    const status = Number(http[1]);
    if (status === 429) return 'http_429';
    if (status >= 400 && status < 500) return 'http_4xx';
    if (status >= 500 && status < 600) return 'http_5xx';
    return 'other';
  }
  if (message === REDIRECT_REFUSED) return 'redirect';
  if (message.startsWith('unexpected answer from ')) return 'unexpected_answer';
  if (
    /^PostHog persons bulk_delete reported \d+ deletion error/.test(message)
  ) {
    return 'deletion_errors';
  }
  return 'other';
}

/** `lost` when the write found the lease gone, else what the step did. */
function after(
  write: 'applied' | 'lost' | undefined,
  outcome: PosthogDeletionAdvanceOutcome,
): PosthogDeletionAdvanceOutcome {
  return write === 'lost' ? 'lost' : outcome;
}

export type EnqueueDeletionInput = {
  /** Opaque PostHog distinct id ONLY — today the Mongo user id as a string. */
  distinctId: string;
  /** Raw user id, hashed one-way before persisting. Never stored in the clear. */
  userId?: string;
};

/**
 * D14 — durable, work-ahead PostHog person deletion (PDPA/GDPR erasure).
 *
 * `enqueueDeletion` persists the intent to Mongo BEFORE the vendor API is ever
 * called, so a crash between "user anonymized" and "PostHog notified" always
 * has a durable row to retry from on the next tick — the purge can never
 * silently forget a deletion it already committed to.
 *
 * What a row ending `suppressed` through the drain means (#6645). Only
 * `provider_completed` is a proof (and the only outcome that sets `verified_at`):
 * PostHog's own status rows say the event deletion completed. `no_person_found`
 * and `person_absent_events_unverified` end the row WITHOUT proving a deletion.
 *
 * The rule: write what you are about to do before you do it, and decide only
 * from what is written. Before every deletion request `recordAttempt` stores
 * the person UUIDs known and counts the request (`vendor_requests_sent`); a
 * valid answer is recorded with `recordRequest` (`vendor_answers_read`). A lost
 * lease at `recordAttempt` means the request is not sent. One claim does one of
 * three things.
 *
 * - No answer read yet: find the person (`persons/?distinct_id=`; ANY entry with
 *   no usable `uuid` is an error), add what the lookup found to the UUIDs
 *   already stored, write the attempt, ask for the deletion
 *   (`persons/bulk_delete/`, 202 with a summary whose `deletion_errors` must be
 *   an empty array and whose `persons_found` must be a number) and record the
 *   answer. If the answer reports a person and we knew none, look once more
 *   straight away and store what it finds. If nobody is known and that learned
 *   no UUID, this is NOT a stopping point (the person may not exist yet, for
 *   example for a member erased seconds after an event): check again in 24
 *   hours, whatever the answer said. Otherwise check again in 1 hour.
 * - A request answered and no UUID stored: nothing closes the row, and no call
 *   is made, until 24 hours have passed since the last answered request. That
 *   time is read from the `requested:<ISO time>` marker on `vendor_job_id` (the
 *   row's `requested_at` if it does not parse); an earlier claim, after a crash
 *   or a lost write, only waits until that time. After it the person is looked
 *   up again: there now, the request is sent again; still nobody, the row is
 *   done as `no_person_found` only when our delete call found none AND every
 *   request we sent was answered (the two counters are equal): two looks at
 *   least 24 hours apart, events not tied to a person not checked. Anything
 *   else (a row the old code sent, an unanswered request, an answer that
 *   reported a person) is `person_absent_events_unverified`: the person record
 *   is gone and the event deletion cannot be checked without its UUID. Only
 *   `provider_completed` is a proof; the other two are not.
 * - A request answered and UUIDs stored: for each stored UUID read
 *   `persons/deletion_status/`. The provider keeps ONE status row per person
 *   UUID, so an older completed row (a person deleted before and back) must not
 *   confirm this request, and a request cannot have been made in the future: a
 *   status row counts only when its `created_at` carries `Z` or a numeric
 *   offset (one without is read in the server's zone) and lies from the first
 *   request we sent for a found person, less 60 seconds, up to the claim's
 *   time plus 60 seconds (the same margin on both sides). The event deletion
 *   runs in a weekend batch, so "completed" can come one to two weeks after the
 *   request. Every stored UUID is read, then the verdict is `waiting` (a row
 *   of any stored UUID is not `completed`, whatever its time says: check again
 *   in 6 hours, and NEVER send a new request, a repeat could move the row's
 *   place in the provider's batch), else `unseen` (a UUID has no counted row),
 *   else `completed` (every UUID has a counted row and all its rows are
 *   `completed`: `provider_completed`). `unseen` is checked again in 6 hours until 24 hours
 *   have passed since the last answered request; then the request path runs
 *   again (lookup, attempt, delete, answer): the provider may never have made
 *   a row (the two endpoints can disagree for a moment). One repeat request a
 *   day at most, and 5 answered requests per row in all; after that the row is
 *   only polled and stays open (the limit is read only here: it never stops
 *   a first request or a look after the 24 hours). A row with UUIDs and no
 *   time to compare with is `waiting`, never verified.
 *
 * Any error (HTTP, timeout, an answer of the wrong shape, `deletion_errors`
 * with entries) is retried with a doubling back-off, 30 s up to 6 h. A row is
 * never marked `failed` and never given up on: `error_count` and `last_error`
 * on the row keep it visible, and it is logged at `error` from the 8th
 * consecutive error and at every 8th after.
 *
 * What stops a late event from re-creating the person (#6645 step 5): every
 * send path asks `ErasedMemberRegistry`, which holds the `distinct_id` of every
 * row here. The outbox consumer and the nightly profile sync read the database
 * (one point read, `isErased`) for any id the in-memory set does not hold, so a
 * queued event or a sync for an erased member is stopped even when the member
 * was erased on another instance a moment ago: the consumer discards the row,
 * the sync skips the member. The direct `capture` and `identify` read memory
 * only (they are hot, fire-and-forget paths) and drop an id the set holds.
 * `enqueueDeletion` adds the id to the registry at once on the instance that
 * erased the member. What remains uncovered on the direct path: before the
 * registry's first successful load on an instance, a direct capture on another
 * instance within one refresh interval (5 minutes) of the erasure, and an id
 * past the registry's limit of 50,000 erased members. And if the erasure's own
 * `enqueueDeletion` call fails, no row exists and nothing is guarded (the
 * existing manual-backfill case).
 */
@Injectable()
export class PosthogPersonDeletionService {
  private readonly logger = new Logger(PosthogPersonDeletionService.name);
  private draining = false;
  /** The port as `advance` uses it: its errors are told apart as store errors. */
  private readonly claimStore: PosthogPersonDeletionPort;

  constructor(
    private readonly deletions: PosthogPersonDeletionPort,
    // Optional so a hand-built service keeps compiling; the module provides it.
    // The registry depends on the port only, so there is no provider cycle.
    @Optional() private readonly erased?: ErasedMemberRegistry,
  ) {
    this.claimStore = tagStoreErrors(deletions);
  }

  async enqueueDeletion(
    input: EnqueueDeletionInput,
  ): Promise<PosthogPersonDeletionRow> {
    const distinctId = input.distinctId?.trim();
    if (!distinctId) {
      throw new Error('enqueueDeletion requires a non-empty distinctId');
    }
    const userIdHash = input.userId
      ? actorKeyForUserId(input.userId)
      : undefined;
    const now = new Date();

    // Upsert-only-on-insert: a distinct_id that already has a row (any
    // status) is never re-armed to 'pending' by a replayed purge run — the
    // unique index plus this $setOnInsert IS the suppression tombstone.
    const row = await this.deletions.enqueue({ distinctId, userIdHash, now });
    // The row is stored: this instance stops sending for the member at once,
    // without waiting for the next refresh.
    this.erased?.add(distinctId);
    return row;
  }

  /**
   * Explicit, vendor-call-independent tombstone for callers (for example the
   * analytics outbox consumer, PH-1.4) that need to block future sends for a
   * distinct_id without waiting on `processDue`. The drain does not use it: it
   * ends a row through the port's `markDone`, with the verification and the
   * time on the row.
   */
  async suppress(
    distinctId: string,
    reason?: string,
  ): Promise<PosthogPersonDeletionRow> {
    const trimmed = distinctId?.trim();
    if (!trimmed) {
      throw new Error('suppress requires a non-empty distinctId');
    }
    const now = new Date();
    return this.deletions.suppress(
      trimmed,
      now,
      reason ? reason.slice(0, 1_000) : undefined,
    );
  }

  /**
   * The unconfigured skip in `processDue` used to be completely silent: with no
   * `POSTHOG_PERSONAL_API_KEY` the drain returns before leasing, so erasure rows
   * queue up forever and nothing says so. Failures are logged loudly, but "never
   * even tried" produced no signal at all — the worst shape for a PDPA claim,
   * because the assertion "deletion removes the PostHog person" stays false
   * while every log stays clean.
   *
   * Rows are deliberately NOT consumed here (no lease, no `attempts` increment),
   * so they stay queued for the drain (run by hand where the key is not stored
   * on the hosting platform, see docs/runbooks/posthog-deletion-drain.md). This
   * only makes the gap visible. Fires at most once per process so a 60s interval cannot spam.
   */
  private warnedMissingCredentials = false;

  private async warnOnceIfWorkPending(): Promise<void> {
    if (this.warnedMissingCredentials) return;
    try {
      const pending = await this.deletions.countQueued();
      if (pending === 0) return;
      this.warnedMissingCredentials = true;
      this.logger.warn(
        `${pending} PostHog person-deletion row(s) are queued but cannot drain: ` +
          'POSTHOG_PERSONAL_API_KEY and/or POSTHOG_PROJECT_ID is unset on this ' +
          'instance. Erased accounts still have a PostHog person until it is bound. ' +
          'Rows are preserved. Where the key is not stored on the hosting ' +
          'platform, an operator drains them by hand: ' +
          'docs/runbooks/posthog-deletion-drain.md.',
      );
    } catch {
      // Never let an observability count break the drain path.
    }
  }

  /** True once a distinct_id has reached ANY terminal deletion state. */
  async isSuppressed(distinctId: string): Promise<boolean> {
    return this.deletions.isSuppressed(distinctId);
  }

  @Interval('posthog-person-deletion', 60_000)
  async scheduledProcessDue(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (this.draining) return;
    this.draining = true;
    try {
      for (
        let processed = 0;
        processed < BATCH_LIMIT_PER_TICK;
        processed += 1
      ) {
        if (!(await this.processDue())) break;
      }
    } finally {
      this.draining = false;
    }
  }

  /** Processes (at most) one due row. Returns true iff a row was leased. */
  async processDue(now = new Date()): Promise<boolean> {
    if (!isLegacyCronEnabled()) return false;

    const apiKey = process.env.POSTHOG_PERSONAL_API_KEY;
    const projectId = process.env.POSTHOG_PROJECT_ID;
    // A variable holding only white space is read as missing.
    if (!apiKey?.trim() || !projectId?.trim()) {
      await this.warnOnceIfWorkPending();
      return false;
    }

    const result = await this.advanceOne(now, { apiKey, projectId });
    return result.claimed;
  }

  /**
   * Makes one claim with the key and project id it is GIVEN. It reads neither
   * the cron gate nor `POSTHOG_PERSONAL_API_KEY` / `POSTHOG_PROJECT_ID`, so a
   * one-off operator process can use it (`processDue` keeps the gate, the
   * environment read and the warning). Answers what happened with no
   * identifier in it. An empty key or project id is refused with an error that
   * holds neither. An error in the claim is set to retry, as for the scheduled
   * path, and answered as `error` with its class; an error from the claim
   * itself (no row is held yet) is thrown.
   */
  async advanceOne(
    now: Date,
    auth: PosthogDeletionAuth,
  ): Promise<PosthogDeletionClaimResult> {
    const apiKey = auth?.apiKey;
    const projectId = auth?.projectId;
    // White space alone is not a key: the provider would only answer 401 and
    // the row would be set to retry for nothing.
    if (typeof apiKey !== 'string' || apiKey.trim() === '') {
      throw new Error('advanceOne requires a non-empty apiKey');
    }
    if (typeof projectId !== 'string' || projectId.trim() === '') {
      throw new Error('advanceOne requires a non-empty projectId');
    }

    const leaseToken = randomUUID();
    const leased = await this.deletions.claimNext({
      leaseToken,
      now,
      leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
    });
    if (!leased) return { claimed: false };

    try {
      const outcome = await this.advance(leased, leaseToken, now, {
        apiKey,
        projectId,
      });
      return { claimed: true, outcome };
    } catch (error) {
      const errorClass = classifyError(error);
      const errorCount = Math.max(0, Number(leased.error_count ?? 0)) + 1;
      const message = this.safeMessage(error, [apiKey, leased.distinct_id]);
      this.logRetry(errorCount, message);
      await this.deletions.markRetry(leased._id, leaseToken, {
        availableAt: new Date(now.getTime() + this.backoffMs(errorCount)),
        message,
      });
      return { claimed: true, outcome: 'error', errorClass };
    }
  }

  /** The message that is stored and logged: bounded, with no key and no id. */
  private safeMessage(error: unknown, secrets: string[]): string {
    let message = error instanceof Error ? error.message : String(error);
    for (const secret of secrets) {
      for (const form of new Set([secret, encodeURIComponent(secret)])) {
        if (!form) continue;
        // Case-insensitive: an upper-cased copy is still the key or the id.
        const pattern = new RegExp(
          form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
          'gi',
        );
        message = message.replace(pattern, '[redacted]');
      }
    }
    // A store error raised while a person uuid was in hand could echo it.
    message = message.replace(UUID_SHAPE, '[redacted]');
    return message.slice(0, 1_000);
  }

  private logRetry(errorCount: number, message: string): void {
    if (errorCount % ERROR_ESCALATION_EVERY === 0) {
      this.logger.error(
        `posthog person deletion has failed ${errorCount} times in a row and is still being retried: ${message}`,
      );
      return;
    }
    this.logger.warn(
      `posthog person deletion failed (error ${errorCount}), retrying later: ${message}`,
    );
  }

  /** 30 s, doubling, capped at 6 h: `errorCount` is the count including this error. */
  private backoffMs(errorCount: number): number {
    return Math.min(
      MAX_BACKOFF_MS,
      BASE_BACKOFF_MS * 2 ** Math.min(20, Math.max(0, errorCount - 1)),
    );
  }

  /** One claim does one of three things; see the class comment. */
  private async advance(
    row: PosthogPersonDeletionRow,
    leaseToken: string,
    now: Date,
    auth: PosthogDeletionAuth,
  ): Promise<PosthogDeletionAdvanceOutcome> {
    const call: ProviderCall = {
      apiBase: resolvePostHogApiHost(process.env.POSTHOG_HOST),
      projectId: auth.projectId,
      apiKey: auth.apiKey,
    };
    const stored = row.vendor_person_uuids ?? [];
    // When the last request we got an answer to was sent (the marker, else the
    // row's own `requested_at`): the 24 hour rules count from here.
    // (Unused before a request was answered.)
    const lastAnswered = row.vendor_job_id ? answeredAt(row, now) : now;
    const dayPassed = now.getTime() >= lastAnswered.getTime() + SECOND_LOOK_MS;
    const waitUntilDayPassed = () =>
      this.claimStore.markPending(
        row._id,
        leaseToken,
        new Date(lastAnswered.getTime() + SECOND_LOOK_MS),
      );
    const again = () => new Date(now.getTime() + POLL_INTERVAL_MS);
    const store = this.claimStore;

    if (row.vendor_job_id && stored.length > 0) {
      // Only rows made by our request count. No time to compare with (neither
      // recorded nor on a legacy marker) is "not yet", never verified.
      const since =
        row.vendor_person_requested_at ?? legacyRequestTime(row.vendor_job_id);
      const verdict = since
        ? await this.statusOf(call, stored, since, now)
        : 'waiting';
      if (verdict === 'completed') {
        return after(
          await store.markDone(row._id, leaseToken, {
            at: now,
            verification: 'provider_completed',
          }),
          'proven',
        );
      } else if (
        verdict === 'waiting' ||
        !dayPassed ||
        count(row.vendor_answers_read) >= MAX_ANSWERED_REQUESTS
      ) {
        // Never a new request while PostHog shows a row that is not completed
        // for a stored person: a repeat could move its place in the provider's
        // batch. And not for ever: past the limit of answered requests the row
        // is only polled.
        return after(
          await store.markPending(row._id, leaseToken, again()),
          'waiting',
        );
      } else {
        // A stored uuid PostHog never made a status row for, none pending, a
        // day after the last answered request: ask again (one request a day at
        // most, and `MAX_ANSWERED_REQUESTS` in all).
        return this.requestPath(row, leaseToken, now, call, stored);
      }
    }

    // Nobody known and a request answered: not a stopping point until a day
    // has passed since it, whatever happened in between (a crash, a lost write).
    if (row.vendor_job_id && !dayPassed) {
      return after(await waitUntilDayPassed(), 'waiting');
    }

    return this.requestPath(row, leaseToken, now, call, stored);
  }

  /**
   * The request path, used by both branches. Looks the person up, adds what it
   * finds to the uuids already stored, and either closes the row (nobody known
   * and a request already answered) or writes the attempt, sends the request,
   * records the answer and sets the next check.
   */
  private async requestPath(
    row: PosthogPersonDeletionRow,
    leaseToken: string,
    now: Date,
    call: ProviderCall,
    stored: readonly string[],
  ): Promise<PosthogDeletionAdvanceOutcome> {
    const store = this.claimStore;
    const found = await this.findPersonUuids(call, row.distinct_id);
    // What we know of: what is written on the row first, then what the lookup
    // adds. A row with a uuid written can never end through the "nobody" branch.
    const known = [...stored, ...found.filter((u) => !stored.includes(u))];

    if (row.vendor_job_id && known.length === 0) {
      // A request was answered, a day has passed and nobody is there now. The
      // label says what was checked: `no_person_found` only when our delete
      // call found nobody AND every request we sent was answered. Neither
      // outcome is a proof.
      const sent = row.vendor_requests_sent;
      const read = row.vendor_answers_read;
      const verification =
        row.vendor_receipt?.persons_found === 0 &&
        sent !== undefined &&
        read !== undefined &&
        sent === read
          ? 'no_person_found'
          : 'person_absent_events_unverified';
      return after(
        await store.markDone(row._id, leaseToken, {
          at: now,
          verification,
        }),
        verification === 'no_person_found'
          ? 'closed_no_person_found'
          : 'closed_person_absent_events_unverified',
      );
    }

    // Write what we are about to do BEFORE doing it, and decide only from what
    // is written. A row the old code sent (no receipt) keeps the time of that
    // request; any other row's person was found just now (or earlier: the time
    // already stored is kept).
    const legacy = row.vendor_job_id && !row.vendor_receipt;
    const personRequestedAt =
      known.length === 0
        ? undefined
        : legacy
          ? (legacyRequestTime(row.vendor_job_id) ?? row.requested_at)
          : now;
    const attempted = await store.recordAttempt(row._id, leaseToken, {
      personUuids: known,
      ...(personRequestedAt ? { personRequestedAt } : {}),
    });
    if (attempted === 'lost') return 'lost';

    const receipt = await this.requestDeletion(call, row.distinct_id);
    const recorded = await store.recordRequest(row._id, leaseToken, {
      vendorJobId: `requested:${now.toISOString()}`,
      receipt,
    });
    if (recorded === 'lost') return 'lost';

    let learned = known.length > 0;
    if (known.length === 0 && receipt.persons_found > 0) {
      // A person appeared between our two calls: look once more, straight away,
      // so the row can be polled like any other.
      const appeared = await this.findPersonUuids(call, row.distinct_id);
      if (appeared.length > 0) {
        const kept = await store.recordPersons(row._id, leaseToken, {
          personUuids: appeared,
          personRequestedAt: now,
        });
        if (kept === 'lost') return 'lost';
        learned = true;
      }
    }

    // Nobody known and no uuid learned: look again after a day, not before.
    return after(
      await store.markPending(
        row._id,
        leaseToken,
        new Date(now.getTime() + (learned ? AFTER_REQUEST_MS : SECOND_LOOK_MS)),
      ),
      'asked',
    );
  }

  private projectUrl(call: ProviderCall, path: string): string {
    return `${call.apiBase}/api/projects/${encodeURIComponent(call.projectId)}/${path}`;
  }

  /** The body as an object, or `unexpected answer from <what>`. Never echoes it. */
  private async readObject(
    response: Response,
    what: string,
  ): Promise<Record<string, unknown>> {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new Error(`unexpected answer from ${what}`);
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error(`unexpected answer from ${what}`);
    }
    return body as Record<string, unknown>;
  }

  /** The UUIDs of the persons PostHog holds for this distinct id (none: empty). */
  private async findPersonUuids(
    call: ProviderCall,
    distinctId: string,
  ): Promise<string[]> {
    const response = notRedirected(
      await fetch(
        this.projectUrl(
          call,
          `persons/?distinct_id=${encodeURIComponent(distinctId)}`,
        ),
        {
          headers: { Authorization: `Bearer ${call.apiKey}` },
          redirect: 'error',
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
      ).catch(refuseRedirect),
    );
    if (!response.ok) {
      // Never include the Authorization header or api key in the error.
      throw new Error(`PostHog persons list failed: HTTP ${response.status}`);
    }
    const body = await this.readObject(response, 'persons list');
    if (!Array.isArray(body.results)) {
      throw new Error('unexpected answer from persons list');
    }
    const uuids: string[] = [];
    for (const result of body.results as unknown[]) {
      const uuid = (result as { uuid?: unknown } | null)?.uuid;
      if (typeof uuid !== 'string' || uuid.length === 0) {
        // An entry with no usable uuid is a person we cannot follow: do not
        // drop it and go on as if it was not there.
        throw new Error('unexpected answer from persons list');
      }
      if (!uuids.includes(uuid)) uuids.push(uuid);
    }
    return uuids;
  }

  /**
   * Asks PostHog to delete the person and its events. A 202 reports failures in
   * `deletion_errors` instead of an error status, so the body is read: anything
   * but an empty list is an error and the request is retried.
   */
  private async requestDeletion(
    call: ProviderCall,
    distinctId: string,
  ): Promise<PosthogVendorReceipt> {
    const response = notRedirected(
      await fetch(this.projectUrl(call, 'persons/bulk_delete/'), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${call.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          distinct_ids: [distinctId],
          delete_events: true,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      }).catch(refuseRedirect),
    );
    if (!response.ok) {
      throw new Error(
        `PostHog persons bulk_delete failed: HTTP ${response.status}`,
      );
    }
    const body = await this.readObject(response, 'persons bulk_delete');
    if (!Array.isArray(body.deletion_errors)) {
      throw new Error('unexpected answer from persons bulk_delete');
    }
    if (body.deletion_errors.length > 0) {
      // The count only: an entry names a person.
      throw new Error(
        `PostHog persons bulk_delete reported ${body.deletion_errors.length} deletion error(s)`,
      );
    }
    // `persons_found` decides an outcome, so it is never guessed.
    if (
      typeof body.persons_found !== 'number' ||
      !Number.isFinite(body.persons_found)
    ) {
      throw new Error('unexpected answer from persons bulk_delete');
    }
    return {
      persons_found: body.persons_found,
      persons_queued_for_deletion: count(body.persons_queued_for_deletion),
      events_queued_for_deletion: body.events_queued_for_deletion === true,
    };
  }

  /**
   * What PostHog's status rows say about the stored UUIDs. A counted row is one
   * for that UUID whose `created_at` carries an offset, parses, and lies from
   * `since` less the margin up to `now` plus the margin: the provider keeps one
   * row per person UUID, so an older row is not ours, and a request cannot have
   * been made in the future.
   * - `waiting`: at least one row of a stored UUID is not `completed`, whatever
   *   its `created_at` says (and that wins: nothing may be asked again, and
   *   nothing is proven, while a row is pending).
   * - `unseen`: no row is pending, and at least one UUID has no counted row.
   * - `completed`: every UUID has a counted row, and every row it has is
   *   `completed`.
   * The time window decides only which `completed` rows are ours.
   * Every stored UUID is read before the verdict. Only the first page of the answer (newest first, filtered by person UUID) is
   * read; one row per person UUID means one page is enough.
   */
  private async statusOf(
    call: ProviderCall,
    uuids: readonly string[],
    since: Date,
    now: Date,
  ): Promise<'completed' | 'waiting' | 'unseen'> {
    const earliest = since.getTime() - CLOCK_SKEW_MS;
    const latest = now.getTime() + CLOCK_SKEW_MS;
    const outcomes = await Promise.all(
      uuids.map(async (uuid): Promise<'completed' | 'waiting' | 'unseen'> => {
        const response = notRedirected(
          await fetch(
            this.projectUrl(
              call,
              `persons/deletion_status/?person_uuid=${encodeURIComponent(uuid)}`,
            ),
            {
              headers: { Authorization: `Bearer ${call.apiKey}` },
              redirect: 'error',
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            },
          ).catch(refuseRedirect),
        );
        if (!response.ok) {
          throw new Error(
            `PostHog persons deletion_status failed: HTTP ${response.status}`,
          );
        }
        const body = await this.readObject(response, 'persons deletion_status');
        if (!Array.isArray(body.results)) {
          throw new Error('unexpected answer from persons deletion_status');
        }
        const mine = (body.results as unknown[]).filter(
          (entry) =>
            (entry as { person_uuid?: unknown } | null)?.person_uuid === uuid,
        ) as Array<{ status?: unknown; created_at?: unknown }>;
        // A row for this person that is not `completed`, whatever its time says:
        // PostHog is still working on it, or the answer is not one we can read.
        if (mine.some((row) => row.status !== 'completed')) {
          return 'waiting';
        }
        const counted = mine.filter((row) => {
          if (typeof row.created_at !== 'string') return false;
          // A time with no offset is read in the server's zone: not usable.
          if (!HAS_OFFSET.test(row.created_at)) return false;
          const created = Date.parse(row.created_at);
          return (
            Number.isFinite(created) && created >= earliest && created <= latest
          );
        });
        return counted.length === 0 ? 'unseen' : 'completed';
      }),
    );
    if (outcomes.includes('waiting')) return 'waiting';
    return outcomes.includes('unseen') ? 'unseen' : 'completed';
  }
}

type ProviderCall = { apiBase: string; projectId: string; apiKey: string };

/** The time on an old `requested:<ISO time>` marker, or null when it is not a date. */
function legacyRequestTime(marker: string | undefined): Date | null {
  const match = /^requested:(.+)$/.exec(marker ?? '');
  if (!match) return null;
  const time = Date.parse(match[1]);
  return Number.isFinite(time) ? new Date(time) : null;
}

/**
 * When the last request we got an answer to was sent: the time on the
 * `requested:<ISO time>` marker, else the row's `requested_at`.
 */
function answeredAt(row: PosthogPersonDeletionRow, now: Date): Date {
  // A row always has `requested_at`; `now` only keeps a broken row waiting.
  return legacyRequestTime(row.vendor_job_id) ?? row.requested_at ?? now;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
