import { randomUUID } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import {
  AnalyticsOutboxPort,
  type AnalyticsOutboxRow,
} from './analytics-outbox.port';
import { AnalyticsOutboxService } from './analytics-outbox.service';
import { ErasedMemberRegistry } from './erased-member-registry';
import { outboxEventUuid } from './outbox-event-uuid';

const LEASE_MS = 30_000;
const MAX_ATTEMPTS = 10;
const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 30 * 60_000; // 30m cap between retries
const FETCH_TIMEOUT_MS = 5_000;
const BATCH_LIMIT_PER_TICK = 20;
const RETENTION_MS = 30 * 24 * 60 * 60_000; // 30 days
const ERASED_CHECK_ERROR_ESCALATION_EVERY = 8;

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
  private erasedCheckFailures = 0;

  constructor(
    private readonly port: AnalyticsOutboxPort,
    private readonly outbox: AnalyticsOutboxService,
    // Optional so a hand-built consumer (and a hand-written test module) keeps
    // compiling; `AnalyticsModule` always provides it.
    @Optional() private readonly erased?: ErasedMemberRegistry,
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
    const leased = await this.port.claimNext({
      leaseToken,
      now,
      leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
    });
    if (!leased) return false;

    // #6645: a member who asked to be erased gets nothing sent, however long
    // the row waited. The registry answers true from memory, else with one
    // point read of the store (the set may be up to 5 minutes old).
    if (this.erased) {
      let erased: boolean;
      try {
        erased = await this.erased.has(leased.distinct_id);
        this.erasedCheckFailures = 0;
      } catch {
        // Cannot tell: never send. The row goes back for a later claim with
        // exponential back-off, so it is neither lost nor sent to an erased
        // member. `parkUntil`, not `markRetryable`: this is not a failed
        // delivery, so the claim is not counted, and a run of database blips
        // cannot push a healthy row to the attempt limit. No text of the error
        // is stored or logged: it may carry the filter value.
        this.erasedCheckFailures += 1;
        const attempts = Math.max(
          1,
          Number(leased.attempts ?? 1),
          this.erasedCheckFailures,
        );
        if (
          this.erasedCheckFailures % ERASED_CHECK_ERROR_ESCALATION_EVERY ===
          0
        ) {
          this.logger.error(
            `analytics outbox erased-member check failed ${this.erasedCheckFailures} consecutive times; parking row`,
          );
        } else if (this.erasedCheckFailures === 1) {
          this.logger.warn(
            'analytics outbox erased-member check failed; parking row with backoff',
          );
        }
        const outcome = await this.port.parkUntil(leased._id, leaseToken, {
          availableAt: new Date(now.getTime() + this.backoffMs(attempts)),
          message: 'erased-member check failed; will retry',
          errorClass: 'erased_check_failed',
        });
        if (outcome === 'lost') {
          this.logger.warn(
            'analytics outbox lease lost before parkUntil; another consumer holds the row',
          );
          return false;
        }
        return true;
      }
      if (erased) {
        // The payload is the erased member's data: delete the row. A lost
        // discard (another consumer holds the row) is not an error, and the
        // holder will run this check itself.
        await this.port.discard(leased._id, leaseToken);
        this.logger.log(
          'analytics outbox event discarded: its member asked to be erased',
        );
        return true;
      }
    }

    try {
      await this.deliver(leased);
      const outcome = await this.port.markCompleted(
        leased._id,
        leaseToken,
        now,
      );
      if (outcome === 'lost') {
        this.logger.warn(
          'analytics outbox lease lost before markCompleted; another consumer may have re-claimed the row',
        );
        return false;
      }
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
        const outcome = await this.port.markQuarantined(
          leased._id,
          leaseToken,
          {
            message,
            errorClass,
          },
        );
        if (outcome === 'lost') {
          this.logger.warn(
            'analytics outbox lease lost before markQuarantined; another consumer holds the row',
          );
          return false;
        }
        return true;
      }

      const outcome = await this.port.markRetryable(leased._id, leaseToken, {
        availableAt: new Date(now.getTime() + this.backoffMs(attempts)),
        message,
        errorClass,
      });
      if (outcome === 'lost') {
        this.logger.warn(
          'analytics outbox lease lost before markRetryable; another consumer holds the row',
        );
        return false;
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

  private async deliver(row: AnalyticsOutboxRow): Promise<void> {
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
          uuid: outboxEventUuid(row),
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
