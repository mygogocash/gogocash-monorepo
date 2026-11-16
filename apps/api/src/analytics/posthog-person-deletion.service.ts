import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { actorKeyForUserId } from './actor-key';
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
/** A first look that finds nobody is looked at again after this long. */
const SECOND_LOOK_MS = 24 * 60 * 60_000;
/** Margin for clock skew between PostHog's `created_at` and our request time. */
const CLOCK_SKEW_MS = 5 * 60_000;
/** A date-time that carries `Z` or a numeric offset. */
const HAS_OFFSET = /[T ]\d{2}:\d{2}.*(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;
const UUID_SHAPE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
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
 * two things.
 *
 * - No answer read yet: find the person (`persons/?distinct_id=`; entries with
 *   no usable `uuid` are an error), add what the lookup found to the UUIDs
 *   already stored, write the attempt, ask for the deletion
 *   (`persons/bulk_delete/`, 202 with a summary whose `deletion_errors` must be
 *   an empty array and whose `persons_found` must be a number) and record the
 *   answer. If the answer reports a person and we knew none, look once more
 *   straight away and store what it finds. If nobody is known and the answer
 *   found none, this is NOT a stopping point (the person may not exist yet, for
 *   example for a member erased seconds after an event): check again in 24
 *   hours. Otherwise check again in 1 hour.
 * - Answer read: for each stored UUID read `persons/deletion_status/`. The
 *   provider keeps ONE status row per person UUID, so an older completed row
 *   (a person deleted before and back) stays and must not confirm this
 *   request: only rows created at or after the first request we sent for a
 *   person we had found (less a 5 minute skew margin) count, and only a
 *   `created_at` that carries `Z` or a numeric offset (one without is read in
 *   the server's zone and is "not yet"). The event deletion runs in a weekend
 *   batch, so "completed" can come one to two weeks after the request. Every
 *   UUID needs a counted row and every counted row `completed`
 *   (`provider_completed`); a `pending` row, no counted row, or a row with no
 *   usable `created_at` is "not yet", and the next check is in 6 hours. If the
 *   provider never makes a new row the row stays open and visible for ever:
 *   that is intended. A row with no UUID stored looks the person up again:
 *   there now, the request is sent again; still nobody, the row is done as
 *   `no_person_found` only when our delete call found none AND every request
 *   we sent was answered (the two counters are equal): two looks 24 hours
 *   apart, events not tied to a person not checked. Anything else (a row the
 *   old code sent, an unanswered request, an answer that reported a person) is
 *   `person_absent_events_unverified`: the person record is gone and the event
 *   deletion cannot be checked without its UUID.
 *
 * Any error (HTTP, timeout, an answer of the wrong shape, `deletion_errors`
 * with entries) is retried with a doubling back-off, 30 s up to 6 h. A row is
 * never marked `failed` and never given up on: `error_count` and `last_error`
 * on the row keep it visible, and it is logged at `error` from the 8th
 * consecutive error and at every 8th after.
 *
 * Known gap, tracked in #6645: nothing consults a row yet to stop a delayed
 * analytics-outbox delivery from re-creating a PostHog person profile.
 */
@Injectable()
export class PosthogPersonDeletionService {
  private readonly logger = new Logger(PosthogPersonDeletionService.name);
  private draining = false;

  constructor(private readonly deletions: PosthogPersonDeletionPort) {}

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
    return this.deletions.enqueue({ distinctId, userIdHash, now });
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
   * so they still drain retroactively once the key is bound. This only makes the
   * gap visible. Fires at most once per process so a 60s interval cannot spam.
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
          'Rows are preserved and will drain once it is.',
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
    if (!apiKey || !projectId) {
      await this.warnOnceIfWorkPending();
      return false;
    }

    const leaseToken = randomUUID();
    const leased = await this.deletions.claimNext({
      leaseToken,
      now,
      leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
    });
    if (!leased) return false;

    try {
      await this.advance(leased, leaseToken, now, { apiKey, projectId });
    } catch (error) {
      const errorCount = Math.max(0, Number(leased.error_count ?? 0)) + 1;
      const message = this.safeMessage(error, [apiKey, leased.distinct_id]);
      this.logRetry(errorCount, message);
      await this.deletions.markRetry(leased._id, leaseToken, {
        availableAt: new Date(now.getTime() + this.backoffMs(errorCount)),
        message,
      });
    }
    return true;
  }

  /** The message that is stored and logged: bounded, with no key and no id. */
  private safeMessage(error: unknown, secrets: string[]): string {
    let message = error instanceof Error ? error.message : String(error);
    for (const secret of secrets) {
      for (const form of new Set([secret, encodeURIComponent(secret)])) {
        if (form) message = message.split(form).join('[redacted]');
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

  /** One claim does one of two things; see the class comment. */
  private async advance(
    row: PosthogPersonDeletionRow,
    leaseToken: string,
    now: Date,
    auth: { apiKey: string; projectId: string },
  ): Promise<void> {
    const call: ProviderCall = {
      apiBase: resolvePostHogApiHost(process.env.POSTHOG_HOST),
      projectId: auth.projectId,
      apiKey: auth.apiKey,
    };
    const stored = row.vendor_person_uuids ?? [];

    if (row.vendor_job_id && stored.length > 0) {
      // Only rows made by our request count. No time to compare with (neither
      // recorded nor on a legacy marker) is "not yet", never verified.
      const since =
        row.vendor_person_requested_at ?? legacyRequestTime(row.vendor_job_id);
      const confirmed = since
        ? await this.allUuidsCompleted(call, stored, since)
        : false;
      if (confirmed) {
        await this.deletions.markDone(row._id, leaseToken, {
          at: now,
          verification: 'provider_completed',
        });
      } else {
        await this.deletions.markPending(
          row._id,
          leaseToken,
          new Date(now.getTime() + POLL_INTERVAL_MS),
        );
      }
      return;
    }

    const found = await this.findPersonUuids(call, row.distinct_id);
    // What we know of: what is written on the row first, then what the lookup
    // adds. A row with a uuid written can never end through the "nobody" branch.
    const known = [...stored, ...found.filter((u) => !stored.includes(u))];

    if (row.vendor_job_id && known.length === 0) {
      // A request was answered and nobody is there now. The label says what was
      // checked: `no_person_found` only when our delete call found nobody AND
      // every request we sent was answered. Neither outcome is a proof.
      const sent = row.vendor_requests_sent;
      const read = row.vendor_answers_read;
      await this.deletions.markDone(row._id, leaseToken, {
        at: now,
        verification:
          row.vendor_receipt?.persons_found === 0 &&
          sent !== undefined &&
          read !== undefined &&
          sent === read
            ? 'no_person_found'
            : 'person_absent_events_unverified',
      });
      return;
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
    const attempted = await this.deletions.recordAttempt(row._id, leaseToken, {
      personUuids: known,
      ...(personRequestedAt ? { personRequestedAt } : {}),
    });
    if (attempted === 'lost') return;

    const receipt = await this.requestDeletion(call, row.distinct_id);
    const recorded = await this.deletions.recordRequest(row._id, leaseToken, {
      vendorJobId: `requested:${now.toISOString()}`,
      receipt,
    });
    if (recorded === 'lost') return;

    if (known.length === 0 && receipt.persons_found > 0) {
      // A person appeared between our two calls: look once more, straight away,
      // so the row can be polled like any other.
      const appeared = await this.findPersonUuids(call, row.distinct_id);
      if (appeared.length > 0) {
        const kept = await this.deletions.recordPersons(row._id, leaseToken, {
          personUuids: appeared,
          personRequestedAt: now,
        });
        if (kept === 'lost') return;
      }
    }

    // Nobody known and none found by the delete call: not a stopping point,
    // look again later.
    const wait =
      known.length === 0 && receipt.persons_found === 0
        ? SECOND_LOOK_MS
        : AFTER_REQUEST_MS;
    await this.deletions.markPending(
      row._id,
      leaseToken,
      new Date(now.getTime() + wait),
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
    const response = await fetch(
      this.projectUrl(
        call,
        `persons/?distinct_id=${encodeURIComponent(distinctId)}`,
      ),
      {
        headers: { Authorization: `Bearer ${call.apiKey}` },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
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
      if (
        typeof uuid === 'string' &&
        uuid.length > 0 &&
        !uuids.includes(uuid)
      ) {
        uuids.push(uuid);
      }
    }
    if (body.results.length > 0 && uuids.length === 0) {
      // Entries exist and none is usable: do not read that as "nobody".
      throw new Error('unexpected answer from persons list');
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
    const response = await fetch(
      this.projectUrl(call, 'persons/bulk_delete/'),
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${call.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          distinct_ids: [distinctId],
          delete_events: true,
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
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
   * True only when every UUID has at least one counted status row and every
   * counted row is `completed`. A counted row is one for that UUID whose
   * `created_at` parses and is at or after `since` less the skew margin: the
   * provider keeps one row per person UUID, so an older row is not ours.
   * A `pending` row, or no counted row, is "not yet". Only the first page of
   * the answer (newest first, filtered by person UUID) is read; one row per
   * person UUID means one page is enough.
   */
  private async allUuidsCompleted(
    call: ProviderCall,
    uuids: readonly string[],
    since: Date,
  ): Promise<boolean> {
    const earliest = since.getTime() - CLOCK_SKEW_MS;
    for (const uuid of uuids) {
      const response = await fetch(
        this.projectUrl(
          call,
          `persons/deletion_status/?person_uuid=${encodeURIComponent(uuid)}`,
        ),
        {
          headers: { Authorization: `Bearer ${call.apiKey}` },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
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
      const rows = (body.results as unknown[]).filter((entry) => {
        const row = entry as {
          person_uuid?: unknown;
          created_at?: unknown;
        } | null;
        if (row?.person_uuid !== uuid) return false;
        if (typeof row.created_at !== 'string') return false;
        // A time with no offset is read in the server's zone: not usable.
        if (!HAS_OFFSET.test(row.created_at)) return false;
        const created = Date.parse(row.created_at);
        return Number.isFinite(created) && created >= earliest;
      }) as Array<{ status?: unknown }>;
      if (rows.length === 0 || !rows.every((r) => r.status === 'completed')) {
        return false;
      }
    }
    return true;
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

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
