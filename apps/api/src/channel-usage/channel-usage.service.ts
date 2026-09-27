import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { Connection, Model, PipelineStage } from 'mongoose';

import {
  BANGKOK_TIMEZONE,
  bangkokMonthWindows,
  emptySupportMessageCounts,
  estimateLineCost,
  foldSupportMessageGroups,
  medianFirstResponseByMonth,
  readLineCostConfig,
  type FirstResponseRow,
  type LineQuotaReading,
  type SupportMessageGroup,
} from './channel-usage-report';
import type {
  ChannelUsageMonth,
  ChannelUsageReport,
} from './channel-usage.types';
import { ChannelUsageSnapshot } from './schemas/channel-usage-snapshot.schema';

export const CHANNEL_USAGE_DEFAULT_MONTHS = 6;
export const CHANNEL_USAGE_MAX_MONTHS = 12;
/**
 * Upper bound on in-app messages read for the first-response median. Past it
 * the median is reported as null instead of computed from a truncated (and
 * therefore biased) sample.
 */
export const CHANNEL_USAGE_FIRST_RESPONSE_SCAN_MAX = 50_000;
/**
 * How far before the oldest month the first-response scan starts, so a wait
 * that began before the window and was answered inside it is measured. A
 * member left waiting longer than this before the window is not sampled.
 */
export const CHANNEL_USAGE_FIRST_RESPONSE_LOOKBACK_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Collections are read by raw name so this module has no compile-time
 * dependency on the support-inbox or notification-campaign schemas (which
 * other slices are expanding). A collection that does not exist yet reads as
 * zero rows.
 */
const SUPPORT_MESSAGES = 'support_messages';
const SUPPORT_THREADS = 'support_threads';
const NOTIFICATION_CAMPAIGNS = 'notification_campaigns';
const CAMPAIGN_INBOX_ITEMS = 'campaign_inbox_items';
const CAMPAIGN_RECIPIENTS = 'campaign_recipients';

const SUPPORT_CHANNELS = ['line_oa', 'messenger', 'in_app'];
const NAMESPACE_NOT_FOUND = 26;

type Db = NonNullable<Connection['db']>;
type MonthCount = { _id: string; count: number };
type CampaignMonth = MonthCount & { ids: unknown[] };

function monthOf(field: unknown) {
  return {
    $dateToString: { format: '%Y-%m', date: field, timezone: BANGKOK_TIMEZONE },
  };
}

function orNull(field: string) {
  return { $ifNull: [field, null] };
}

function clampMonths(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return CHANNEL_USAGE_DEFAULT_MONTHS;
  }
  return Math.min(CHANNEL_USAGE_MAX_MONTHS, Math.max(1, Math.trunc(raw)));
}

function countsByMonth(rows: readonly MonthCount[]): Map<string, number> {
  return new Map(rows.map((row) => [row._id, Number(row.count) || 0]));
}

/**
 * Monthly channel usage for the admin cost card (plan §5.7): LINE quota
 * snapshots plus database counts, bucketed by Asia/Bangkok month. Read-only
 * and aggregate-only — no member id, message text or token leaves here.
 */
@Injectable()
export class ChannelUsageService {
  private readonly logger = new Logger(ChannelUsageService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(ChannelUsageSnapshot.name)
    private readonly snapshots: Model<ChannelUsageSnapshot>,
  ) {}

  async getUsage(
    months?: number,
    now: Date = new Date(),
  ): Promise<ChannelUsageReport> {
    const db = this.connection.db;
    if (!db) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'CHANNEL_USAGE_STORAGE_NOT_READY',
        message: 'Usage storage is not ready. Try again shortly.',
      });
    }

    const windows = bangkokMonthWindows(now, clampMonths(months));
    const start = windows[windows.length - 1].start;
    const end = windows[0].end;

    const [supportGroups, firstResponseRows, threads, campaigns, snapshots] =
      await Promise.all([
        this.supportMessageGroups(db, start, end),
        this.firstResponseRows(db, start, end),
        this.threadsStarted(db, start, end),
        this.campaignMonths(db, start, end),
        this.lineSnapshots(windows[windows.length - 1].month, windows[0].month),
      ]);

    const campaignIds = campaigns.flatMap((row) => row.ids ?? []);
    const [items, pushes] =
      campaignIds.length === 0
        ? [[], []]
        : await Promise.all([
            this.inboxItemsDelivered(db, campaignIds, start, end),
            this.campaignPushesSent(db, campaignIds, start, end),
          ]);

    const supportByMonth = foldSupportMessageGroups(supportGroups);
    const truncated =
      firstResponseRows.length > CHANNEL_USAGE_FIRST_RESPONSE_SCAN_MAX;
    if (truncated) {
      this.logger.warn(
        `Channel usage first-response scan exceeded ${CHANNEL_USAGE_FIRST_RESPONSE_SCAN_MAX} rows; median reported as null.`,
      );
    }
    const medians = truncated
      ? new Map<string, number>()
      : medianFirstResponseByMonth(firstResponseRows, { start, end });
    const threadsByMonth = countsByMonth(threads);
    const campaignsByMonth = countsByMonth(campaigns);
    const itemsByMonth = countsByMonth(items);
    const pushesByMonth = countsByMonth(pushes);
    const costConfig = readLineCostConfig();

    return {
      months: windows.map(({ month }): ChannelUsageMonth => {
        const support =
          supportByMonth.get(month) ?? emptySupportMessageCounts();
        const snapshot = snapshots.get(month) ?? null;
        const reading: LineQuotaReading | null = snapshot
          ? {
              quota_type: snapshot.quota_type,
              quota_value: snapshot.quota_value ?? null,
              total_usage: snapshot.total_usage,
            }
          : null;
        return {
          month,
          line: {
            quota_limit: snapshot?.quota_value ?? null,
            quota_consumed: snapshot?.total_usage ?? null,
            snapshot_at: snapshot
              ? new Date(snapshot.fetched_at).toISOString()
              : null,
            ...support.line,
          },
          messenger: support.messenger,
          in_app: {
            ...support.in_app,
            threads_started: threadsByMonth.get(month) ?? 0,
            median_first_response_s: medians.get(month) ?? null,
          },
          updates: {
            campaigns_sent: campaignsByMonth.get(month) ?? 0,
            items_delivered: itemsByMonth.get(month) ?? 0,
            push_sent: pushesByMonth.get(month) ?? 0,
          },
          est_line_cost: estimateLineCost(reading, costConfig),
        };
      }),
    };
  }

  private async aggregate<T>(
    db: Db,
    collection: string,
    pipeline: PipelineStage[] | Record<string, unknown>[],
  ): Promise<T[]> {
    try {
      return (await db
        .collection(collection)
        .aggregate(pipeline as Record<string, unknown>[], {
          allowDiskUse: true,
        })
        .toArray()) as T[];
    } catch (error) {
      if ((error as { code?: number })?.code === NAMESPACE_NOT_FOUND) return [];
      throw error;
    }
  }

  /**
   * One row per (month, channel, direction, delivery kind/state, kind,
   * outcome, staff) — a handful of groups, never message rows. The `$match`
   * leads with `channel` + `direction` so the `(channel, direction,
   * createdAt)` usage index (S4) can serve it.
   */
  private async supportMessageGroups(
    db: Db,
    start: Date,
    end: Date,
  ): Promise<SupportMessageGroup[]> {
    const rows = await this.aggregate<{
      _id: Omit<SupportMessageGroup, 'count'>;
      count: number;
    }>(db, SUPPORT_MESSAGES, [
      {
        $match: {
          channel: { $in: SUPPORT_CHANNELS },
          direction: { $in: ['inbound', 'outbound'] },
          createdAt: { $gte: start, $lt: end },
        },
      },
      {
        $group: {
          _id: {
            month: monthOf('$createdAt'),
            channel: '$channel',
            direction: '$direction',
            delivery_kind: orNull('$delivery_kind'),
            delivery_state: orNull('$delivery_state'),
            kind: orNull('$kind'),
            outcome: orNull('$outcome'),
            staff: { $ne: [orNull('$sent_by_admin_id'), null] },
          },
          count: { $sum: 1 },
        },
      },
    ]);
    return rows.map((row) => ({ ...row._id, count: row.count }));
  }

  /**
   * In-app rows for the median, starting `LOOKBACK_DAYS` before the window so
   * a wait answered inside it is measured even when it began earlier. Only
   * replies inside the window are sampled (`medianFirstResponseByMonth`).
   */
  private firstResponseRows(
    db: Db,
    start: Date,
    end: Date,
  ): Promise<FirstResponseRow[]> {
    const scanFrom = new Date(
      start.getTime() - CHANNEL_USAGE_FIRST_RESPONSE_LOOKBACK_DAYS * DAY_MS,
    );
    return this.aggregate<FirstResponseRow>(db, SUPPORT_MESSAGES, [
      {
        $match: { channel: 'in_app', createdAt: { $gte: scanFrom, $lt: end } },
      },
      { $sort: { thread_id: 1, createdAt: 1, _id: 1 } },
      { $limit: CHANNEL_USAGE_FIRST_RESPONSE_SCAN_MAX + 1 },
      {
        $project: {
          _id: 0,
          thread_id: 1,
          direction: 1,
          createdAt: 1,
          kind: orNull('$kind'),
          outcome: orNull('$outcome'),
          staff: { $ne: [orNull('$sent_by_admin_id'), null] },
          delivery_state: orNull('$delivery_state'),
        },
      },
    ]);
  }

  private threadsStarted(
    db: Db,
    start: Date,
    end: Date,
  ): Promise<MonthCount[]> {
    return this.aggregate<MonthCount>(db, SUPPORT_THREADS, [
      { $match: { channel: 'in_app', createdAt: { $gte: start, $lt: end } } },
      { $group: { _id: monthOf('$createdAt'), count: { $sum: 1 } } },
    ]);
  }

  /**
   * In-app ("inbox" channel) campaigns by the month they started sending.
   * `count` is campaigns that went out (`sending`/`sent`); `ids` also keeps
   * campaigns cancelled mid-send, because the items they already delivered
   * were delivered.
   */
  private campaignMonths(
    db: Db,
    start: Date,
    end: Date,
  ): Promise<CampaignMonth[]> {
    return this.aggregate<CampaignMonth>(db, NOTIFICATION_CAMPAIGNS, [
      {
        $match: {
          channels: 'inbox',
          status: { $in: ['sending', 'sent', 'cancelled'] },
        },
      },
      {
        $addFields: {
          usage_started_at: { $ifNull: ['$send_started_at', '$sent_at'] },
        },
      },
      { $match: { usage_started_at: { $gte: start, $lt: end } } },
      {
        $group: {
          _id: monthOf('$usage_started_at'),
          count: {
            $sum: { $cond: [{ $in: ['$status', ['sending', 'sent']] }, 1, 0] },
          },
          ids: { $push: '$_id' },
        },
      },
    ]);
  }

  /**
   * Leads with `campaign_id` so the unique `(campaign_id, user_id)` index
   * serves it. Accepts either `created_at` (plan §5.8) or a Mongoose
   * `createdAt` timestamp.
   */
  private inboxItemsDelivered(
    db: Db,
    campaignIds: unknown[],
    start: Date,
    end: Date,
  ): Promise<MonthCount[]> {
    const at = { $ifNull: ['$created_at', '$createdAt'] };
    return this.aggregate<MonthCount>(db, CAMPAIGN_INBOX_ITEMS, [
      { $match: { campaign_id: { $in: campaignIds } } },
      { $addFields: { usage_at: at } },
      { $match: { usage_at: { $gte: start, $lt: end } } },
      { $group: { _id: monthOf('$usage_at'), count: { $sum: 1 } } },
    ]);
  }

  /**
   * Pushes a device accepted, by the month the member was claimed.
   *
   * Counted from `push_status` only (set by the campaign consumer when a push
   * was attempted). `dispatch_status` is `'sent'` for an email and `'in_app'`
   * for a feed-only delivery, so counting it would report in-app items and
   * emails as pushes. Inbox campaigns ship with `push_status`, so there are no
   * earlier rows to fall back for.
   */
  private campaignPushesSent(
    db: Db,
    campaignIds: unknown[],
    start: Date,
    end: Date,
  ): Promise<MonthCount[]> {
    return this.aggregate<MonthCount>(db, CAMPAIGN_RECIPIENTS, [
      {
        $match: {
          campaign_id: { $in: campaignIds },
          push_status: { $in: ['sent', 'partial'] },
          claimed_at: { $gte: start, $lt: end },
        },
      },
      { $group: { _id: monthOf('$claimed_at'), count: { $sum: 1 } } },
    ]);
  }

  /** Latest snapshot per Bangkok month (dates are `YYYY-MM-DD` strings). */
  private async lineSnapshots(
    oldestMonth: string,
    newestMonth: string,
  ): Promise<Map<string, ChannelUsageSnapshot>> {
    const rows = (await this.snapshots
      .find({
        provider: 'line_oa',
        date: { $gte: `${oldestMonth}-01`, $lte: `${newestMonth}-31` },
      })
      .sort({ date: -1, fetched_at: -1 })
      .lean()) as ChannelUsageSnapshot[];
    const latest = new Map<string, ChannelUsageSnapshot>();
    for (const row of rows) {
      const month = row.date.slice(0, 7);
      if (!latest.has(month)) latest.set(month, row);
    }
    return latest;
  }
}
