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
 * What a row ending `suppressed` through the drain means (#6645): PostHog said
 * so. One claim does one of two things.
 *
 * - No request sent yet: find the person (`persons/?distinct_id=`), ask for
 *   the deletion (`persons/bulk_delete/`, 202 with a summary whose
 *   `deletion_errors` must be an empty array), record the request with the
 *   person UUIDs and the receipt, then either mark the row done (`no_person`:
 *   PostHog holds no person for the id) or check again in 1 hour.
 * - Request sent: for each recorded UUID read `persons/deletion_status/`. The
 *   event deletion runs in a weekend batch, so "completed" can come one to two
 *   weeks after the request. Every UUID needs a row for it and every such row
 *   `completed` (`provider_completed`); a `pending` row or no row is "not yet",
 *   and the next check is in 6 hours. A row with no UUID recorded finds the
 *   person again: still there, the request is sent again; gone, the row is done
 *   as `person_absent_events_unverified` (the person record is gone and the
 *   event deletion cannot be checked without its UUID; the label says so).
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
   * Explicit, vendor-call-independent tombstone. Used both as the terminal
   * step of a confirmed vendor deletion (see `processDue`) and defensively by
   * callers (e.g. the analytics outbox consumer, PH-1.4) that need to block
   * future sends for a distinct_id without waiting on `processDue`.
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
    const uuids = row.vendor_person_uuids ?? [];

    if (row.vendor_job_id && uuids.length > 0) {
      const confirmed = await this.allUuidsCompleted(call, uuids);
      if (confirmed) {
        await this.deletions.markVerified(row._id, leaseToken, {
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

    if (row.vendor_job_id && found.length === 0) {
      // A request was sent and no UUID was kept (a row the old code sent, or a
      // person only the bulk call found). The person record is gone now; the
      // event deletion cannot be checked without a UUID.
      await this.deletions.markVerified(row._id, leaseToken, {
        at: now,
        verification: 'person_absent_events_unverified',
      });
      return;
    }

    const receipt = await this.requestDeletion(call, row.distinct_id);
    await this.deletions.recordRequest(row._id, leaseToken, {
      vendorJobId: `requested:${now.toISOString()}`,
      personUuids: found,
      receipt,
    });

    if (found.length === 0 && receipt.persons_found === 0) {
      await this.deletions.markVerified(row._id, leaseToken, {
        at: now,
        verification: 'no_person',
      });
      return;
    }
    await this.deletions.markPending(
      row._id,
      leaseToken,
      new Date(now.getTime() + AFTER_REQUEST_MS),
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
    return {
      persons_found: count(body.persons_found),
      persons_queued_for_deletion: count(body.persons_queued_for_deletion),
      events_queued_for_deletion: body.events_queued_for_deletion === true,
    };
  }

  /**
   * True only when every UUID has at least one status row and every row for it
   * is `completed`. A `pending` row, or no row at all, is "not yet".
   */
  private async allUuidsCompleted(
    call: ProviderCall,
    uuids: readonly string[],
  ): Promise<boolean> {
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
      const rows = (body.results as unknown[]).filter(
        (entry) =>
          (entry as { person_uuid?: unknown } | null)?.person_uuid === uuid,
      ) as Array<{ status?: unknown }>;
      if (rows.length === 0 || !rows.every((r) => r.status === 'completed')) {
        return false;
      }
    }
    return true;
  }
}

type ProviderCall = { apiBase: string; projectId: string; apiKey: string };

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
