import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import mongoose, { Model } from 'mongoose';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { AnalyticsOutboxService } from './analytics-outbox.service';
import {
  AnalyticsOutbox,
  AnalyticsOutboxDocument,
} from './schemas/analytics-outbox.schema';

const LEASE_MS = 30_000;
const MAX_ATTEMPTS = 10;
const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 30 * 60_000; // 30m cap between retries
const FETCH_TIMEOUT_MS = 5_000;
const BATCH_LIMIT_PER_TICK = 20;
const RETENTION_MS = 30 * 24 * 60 * 60_000; // 30 days

type CaptureErrorClass =
  'rate_limited' | 'server_error' | 'timeout' | 'client_error' | 'unknown';

/** 429/5xx/timeout are transient — retry. Any other 4xx means the request itself is wrong and will never succeed on replay. */
function classifyDeliveryError(
  status: number | undefined,
  timedOut: boolean,
): {
  errorClass: CaptureErrorClass;
  retryable: boolean;
} {
  if (timedOut) return { errorClass: 'timeout', retryable: true };
  if (status === 429) return { errorClass: 'rate_limited', retryable: true };
  if (status !== undefined && status >= 500) {
    return { errorClass: 'server_error', retryable: true };
  }
  if (status !== undefined && status >= 400) {
    return { errorClass: 'client_error', retryable: false };
  }
  return { errorClass: 'unknown', retryable: true };
}

@Injectable()
export class AnalyticsOutboxConsumerService {
  private readonly logger = new Logger(AnalyticsOutboxConsumerService.name);
  private draining = false;

  constructor(
    @InjectModel(AnalyticsOutbox.name)
    private readonly model: Model<AnalyticsOutboxDocument>,
    private readonly outbox: AnalyticsOutboxService,
  ) {}

  @Interval('analytics-outbox', 2_000)
  async scheduledDrain(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (this.draining) return;
    this.draining = true;
    try {
      for (
        let processed = 0;
        processed < BATCH_LIMIT_PER_TICK;
        processed += 1
      ) {
        if (!(await this.drainOne())) break;
      }
      await this.outbox.pruneDelivered(new Date(Date.now() - RETENTION_MS));
    } finally {
      this.draining = false;
    }
  }

  async drainOne(now = new Date()): Promise<boolean> {
    const apiKey = process.env.POSTHOG_KEY;
    if (!apiKey) return false;

    const leaseToken = randomUUID();
    const leased = await this.model.findOneAndUpdate(
      {
        $or: [
          { status: 'pending', available_at: mongoose.trusted({ $lte: now }) },
          {
            status: 'retryable',
            available_at: mongoose.trusted({ $lte: now }),
          },
          {
            status: 'leased',
            lease_expires_at: mongoose.trusted({ $lte: now }),
          },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: leaseToken,
          lease_expires_at: new Date(now.getTime() + LEASE_MS),
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { createdAt: 1 } },
    );
    if (!leased) return false;

    try {
      await this.deliver(leased);
      await this.model.updateOne(
        { _id: leased._id, lease_token: leaseToken },
        {
          $set: { status: 'completed', completed_at: now, delivered_at: now },
          $unset: {
            lease_token: 1,
            lease_expires_at: 1,
            last_error: 1,
            error_class: 1,
          },
        },
      );
      return true;
    } catch (error) {
      const status = (error as { httpStatus?: number })?.httpStatus;
      const timedOut = (error as { timedOut?: boolean })?.timedOut === true;
      const { errorClass, retryable } = classifyDeliveryError(status, timedOut);
      const message =
        error instanceof Error ? error.message.slice(0, 1_000) : String(error);
      const attempts = Math.max(1, Number(leased.attempts ?? 1));

      if (!retryable || attempts >= MAX_ATTEMPTS) {
        if (!retryable) {
          this.logger.error(
            `analytics outbox event permanently rejected (${errorClass}): ${message}`,
          );
        } else {
          this.logger.error(
            `analytics outbox event exhausted ${attempts} attempts (${errorClass}): ${message}`,
          );
        }
        await this.model.updateOne(
          { _id: leased._id, lease_token: leaseToken },
          {
            $set: {
              status: 'quarantined',
              last_error: message,
              error_class: errorClass,
            },
            $unset: { lease_token: 1, lease_expires_at: 1 },
          },
        );
        return true;
      }

      await this.model.updateOne(
        { _id: leased._id, lease_token: leaseToken },
        {
          $set: {
            status: 'retryable',
            available_at: new Date(now.getTime() + this.backoffMs(attempts)),
            last_error: message,
            error_class: errorClass,
          },
          $unset: { lease_token: 1, lease_expires_at: 1 },
        },
      );
      return true;
    }
  }

  private backoffMs(attempts: number): number {
    return Math.min(
      MAX_BACKOFF_MS,
      BASE_BACKOFF_MS * 2 ** Math.min(8, Math.max(0, attempts - 1)),
    );
  }

  private async deliver(row: AnalyticsOutboxDocument): Promise<void> {
    const apiKey = process.env.POSTHOG_KEY as string;
    const host = (
      process.env.POSTHOG_HOST || 'https://us.i.posthog.com'
    ).replace(/\/$/, '');

    let response: Response;
    try {
      response = await fetch(`${host}/i/v0/e/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: apiKey,
          event: row.event_name,
          distinct_id: row.distinct_id,
          properties: row.payload,
          timestamp: row.occurred_at.toISOString(),
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError');
      const err = new Error(
        `PostHog capture delivery failed: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      ) as Error & { timedOut?: boolean };
      err.timedOut = timedOut;
      throw err;
    }

    if (!response.ok) {
      const err = new Error(
        `PostHog capture delivery failed: HTTP ${response.status}`,
      ) as Error & { httpStatus?: number };
      err.httpStatus = response.status;
      throw err;
    }
  }
}
