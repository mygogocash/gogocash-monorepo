import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import mongoose, { Model } from 'mongoose';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { actorKeyForUserId } from './actor-key';
import {
  PosthogPersonDeletion,
  PosthogPersonDeletionDocument,
} from './schemas/posthog-person-deletion.schema';

const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 8;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 6 * 60 * 60_000; // 6h cap between polls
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

type DeletionStatusResult = { distinct_ids?: string[] };
type DeletionStatusResponse = { results?: DeletionStatusResult[] };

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
 */
@Injectable()
export class PosthogPersonDeletionService {
  private readonly logger = new Logger(PosthogPersonDeletionService.name);
  private draining = false;

  constructor(
    @InjectModel(PosthogPersonDeletion.name)
    private readonly model: Model<PosthogPersonDeletionDocument>,
  ) {}

  async enqueueDeletion(
    input: EnqueueDeletionInput,
  ): Promise<PosthogPersonDeletionDocument> {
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
    return this.model.findOneAndUpdate(
      { distinct_id: distinctId },
      {
        $setOnInsert: {
          distinct_id: distinctId,
          user_id_hash: userIdHash,
          status: 'pending',
          attempts: 0,
          available_at: now,
          requested_at: now,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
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
  ): Promise<PosthogPersonDeletionDocument> {
    const trimmed = distinctId?.trim();
    if (!trimmed) {
      throw new Error('suppress requires a non-empty distinctId');
    }
    const now = new Date();
    return this.model.findOneAndUpdate(
      { distinct_id: trimmed },
      {
        $set: {
          status: 'suppressed',
          completed_at: now,
          ...(reason ? { last_error: reason.slice(0, 1_000) } : {}),
        },
        $setOnInsert: {
          distinct_id: trimmed,
          attempts: 0,
          available_at: now,
          requested_at: now,
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
      { upsert: true, returnDocument: 'after' },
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
      const pending = await this.model.countDocuments({
        status: mongoose.trusted({ $in: ['pending', 'leased'] }),
      });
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
    const row = await this.model
      .findOne({
        distinct_id: distinctId,
        status: mongoose.trusted({ $in: ['completed', 'suppressed'] }),
      })
      .lean();
    return Boolean(row);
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
    const leased = await this.model.findOneAndUpdate(
      {
        status: mongoose.trusted({ $in: ['pending', 'leased'] }),
        available_at: mongoose.trusted({ $lte: now }),
      },
      {
        $set: {
          status: 'leased',
          lease_token: leaseToken,
          lease_expires_at: new Date(now.getTime() + LEASE_MS),
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { requested_at: 1 } },
    );
    if (!leased) return false;

    try {
      const confirmed = await this.confirmVendorDeletion(
        leased,
        apiKey,
        projectId,
      );
      if (confirmed) {
        await this.suppress(leased.distinct_id);
        return true;
      }

      await this.model.updateOne(
        { _id: leased._id, lease_token: leaseToken },
        {
          $set: {
            status: 'pending',
            available_at: new Date(
              now.getTime() + this.backoffMs(leased.attempts),
            ),
          },
          $unset: { lease_token: 1, lease_expires_at: 1, last_error: 1 },
        },
      );
      return true;
    } catch (error) {
      const message =
        error instanceof Error ? error.message.slice(0, 1_000) : String(error);
      const attempts = Math.max(1, Number(leased.attempts ?? 1));
      if (attempts >= MAX_ATTEMPTS) {
        this.logger.error(
          `posthog person deletion permanently failed for a distinct_id after ${attempts} attempts: ${message}`,
        );
        await this.model.updateOne(
          { _id: leased._id, lease_token: leaseToken },
          {
            $set: { status: 'failed', last_error: message },
            $unset: { lease_token: 1, lease_expires_at: 1 },
          },
        );
      } else {
        await this.model.updateOne(
          { _id: leased._id, lease_token: leaseToken },
          {
            $set: {
              status: 'pending',
              available_at: new Date(now.getTime() + this.backoffMs(attempts)),
              last_error: message,
            },
            $unset: { lease_token: 1, lease_expires_at: 1 },
          },
        );
      }
      return true;
    }
  }

  private backoffMs(attempts: number): number {
    return Math.min(
      MAX_BACKOFF_MS,
      BASE_BACKOFF_MS * 2 ** Math.min(8, Math.max(0, attempts - 1)),
    );
  }

  /**
   * false = requested but not yet confirmed by the vendor (poll again later).
   * true = vendor confirmed the distinct_id no longer has a queued deletion,
   * i.e. the erasure completed.
   */
  private async confirmVendorDeletion(
    row: PosthogPersonDeletionDocument,
    apiKey: string,
    projectId: string,
  ): Promise<boolean> {
    const apiBase = resolvePostHogApiHost(process.env.POSTHOG_HOST);

    if (!row.vendor_job_id) {
      await this.requestBulkDelete(apiBase, projectId, apiKey, row.distinct_id);
      // PostHog processes deletion asynchronously — mark as requested and let
      // the next tick confirm via deletion_status rather than assuming success.
      await this.model.updateOne(
        { _id: row._id },
        { $set: { vendor_job_id: `requested:${new Date().toISOString()}` } },
      );
      return false;
    }

    return this.isDeletionConfirmed(
      apiBase,
      projectId,
      apiKey,
      row.distinct_id,
    );
  }

  private async requestBulkDelete(
    apiBase: string,
    projectId: string,
    apiKey: string,
    distinctId: string,
  ): Promise<void> {
    const response = await fetch(
      `${apiBase}/api/projects/${encodeURIComponent(projectId)}/persons/bulk_delete/`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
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
      // Never include the Authorization header or api key in the error.
      throw new Error(
        `PostHog persons bulk_delete failed: HTTP ${response.status}`,
      );
    }
  }

  private async isDeletionConfirmed(
    apiBase: string,
    projectId: string,
    apiKey: string,
    distinctId: string,
  ): Promise<boolean> {
    const response = await fetch(
      `${apiBase}/api/projects/${encodeURIComponent(projectId)}/persons/deletion_status/`,
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      throw new Error(
        `PostHog persons deletion_status failed: HTTP ${response.status}`,
      );
    }
    const data = (await response.json()) as DeletionStatusResponse;
    const results = Array.isArray(data?.results) ? data.results : [];
    const stillQueued = results.some((entry) =>
      Array.isArray(entry?.distinct_ids)
        ? entry.distinct_ids.includes(distinctId)
        : false,
    );
    return !stillQueued;
  }
}
