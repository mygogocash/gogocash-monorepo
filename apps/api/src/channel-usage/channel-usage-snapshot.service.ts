import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { bangkokDayKey } from '../ads/rewarded-ads-day';
import {
  LineQuotaError,
  fetchLineQuota,
  type LineQuotaErrorReason,
  type LineQuotaHttpGet,
} from './line-quota-client';
import { ChannelUsageSnapshot } from './schemas/channel-usage-snapshot.schema';

/** DI token for the HTTP seam; tests pass a mock, production uses fetch. */
const LINE_QUOTA_HTTP_GET = Symbol('LINE_QUOTA_HTTP_GET');

const DUPLICATE_KEY = 11000;
/** Plan §16: warn (future admin bell `line_quota_high`) above 80%. */
const QUOTA_HIGH_RATIO = 0.8;

export type LineSnapshotResult =
  | {
      status: 'stored';
      date: string;
      quota_type: 'none' | 'limited';
      quota_value: number | null;
      total_usage: number;
    }
  | { status: 'skipped'; reason: 'not_configured' }
  | {
      status: 'failed';
      reason: LineQuotaErrorReason | 'storage_error';
      http_status?: number;
    };

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

/**
 * Reads LINE's free usage counters and stores one row per Bangkok day.
 *
 * Logs carry the date, counts, reason codes and HTTP status codes only. The
 * channel token is read at call time and handed straight to the client; it is
 * never logged, persisted or included in a thrown message.
 */
@Injectable()
export class ChannelUsageSnapshotService {
  private readonly logger = new Logger(ChannelUsageSnapshotService.name);
  private indexSetup?: Promise<void>;

  constructor(
    @InjectModel(ChannelUsageSnapshot.name)
    private readonly snapshots: Model<ChannelUsageSnapshot>,
    @Optional()
    @Inject(LINE_QUOTA_HTTP_GET)
    private readonly get?: LineQuotaHttpGet,
  ) {}

  async snapshotLine(now: Date = new Date()): Promise<LineSnapshotResult> {
    const channelToken = process.env.LINE_MESSAGING_CHANNEL_TOKEN ?? '';
    if (!channelToken.trim()) {
      this.logger.log('LINE quota snapshot skipped: reason=not_configured');
      return { status: 'skipped', reason: 'not_configured' };
    }

    let quota: Awaited<ReturnType<typeof fetchLineQuota>>;
    try {
      quota = await fetchLineQuota({ channelToken, get: this.get });
    } catch (error) {
      if (error instanceof LineQuotaError) {
        this.logger.warn(
          `LINE quota snapshot failed: reason=${error.reason}` +
            (error.status === null ? '' : ` status=${error.status}`),
        );
        return {
          status: 'failed',
          reason: error.reason,
          ...(error.status === null ? {} : { http_status: error.status }),
        };
      }
      this.logger.warn(
        `LINE quota snapshot failed: reason=network error=${errorName(error)}`,
      );
      return { status: 'failed', reason: 'network' };
    }

    const date = bangkokDayKey(now);
    try {
      await this.ensureIndexes();
      await this.upsert(date, quota, now);
    } catch (error) {
      this.logger.error(
        `LINE quota snapshot storage failed: date=${date} error=${errorName(error)}`,
      );
      return { status: 'failed', reason: 'storage_error' };
    }

    this.logger.log(
      `LINE quota snapshot stored: date=${date} consumed=${quota.total_usage} ` +
        `limit=${quota.quota_value ?? 'none'}`,
    );
    if (
      quota.quota_type === 'limited' &&
      quota.quota_value !== null &&
      quota.quota_value > 0 &&
      quota.total_usage / quota.quota_value > QUOTA_HIGH_RATIO
    ) {
      this.logger.warn(
        `LINE_QUOTA_HIGH date=${date} consumed=${quota.total_usage} ` +
          `limit=${quota.quota_value}`,
      );
    }

    return {
      status: 'stored',
      date,
      quota_type: quota.quota_type,
      quota_value: quota.quota_value,
      total_usage: quota.total_usage,
    };
  }

  /**
   * Idempotent per `(provider, date)`: a re-run the same day overwrites that
   * day's values. Two concurrent upserts can both miss and race on the unique
   * index; the loser retries as a plain update of the winner's row.
   */
  private async upsert(
    date: string,
    quota: Awaited<ReturnType<typeof fetchLineQuota>>,
    now: Date,
  ): Promise<void> {
    const filter = { provider: 'line_oa' as const, date };
    const update = {
      $set: {
        quota_type: quota.quota_type,
        quota_value: quota.quota_value,
        total_usage: quota.total_usage,
        fetched_at: now,
      },
      $setOnInsert: { provider: 'line_oa' as const, date },
    };
    try {
      await this.snapshots.updateOne(filter, update, { upsert: true });
    } catch (error) {
      if ((error as { code?: number })?.code !== DUPLICATE_KEY) throw error;
      await this.snapshots.updateOne(filter, { $set: update.$set });
    }
  }

  private ensureIndexes(): Promise<void> {
    this.indexSetup ??= this.snapshots.createIndexes().then(
      () => undefined,
      (error: unknown) => {
        this.indexSetup = undefined;
        throw error;
      },
    );
    return this.indexSetup;
  }
}
