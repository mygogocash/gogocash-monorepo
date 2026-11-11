import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import { partnerLabel } from 'src/admin/brand-pages/brand-page.util';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import {
  shopOrdersWatchPeriod,
  type ProgrammeWatchCounts,
  type ShopOrdersWatchWindows,
} from './shop-orders-watch';
import {
  ShopOrdersWatchRun,
  type ShopOrdersWatchRunMode,
  type ShopOrdersWatchRunStatus,
  type ShopOrdersWatchTapReadReason,
  type ShopOrdersWatchVerdict,
} from './schemas/shop-orders-watch-run.schema';
import { conversionsPerTapPercent } from './taps-vs-conversions-weekly';

/** Days of runs kept. A save removes the days older than this, by `_id`. */
export const SHOP_ORDERS_WATCH_RUN_RETENTION_DAYS = 90;
/** Judged shops stored per run, flagged first. The rest are counted, not kept. */
export const SHOP_ORDERS_WATCH_RUN_MAX_SHOPS = 100;

/** Newest runs the read lists. */
const LIST_LIMIT = 30;
/** Bounds each read, so a slow one fails the page instead of hanging it. */
const READ_MAX_MS = 3000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** One judged programme with its verdict and scores, as the watch ranked it. */
export type ShopOrdersWatchJudgedRow = ProgrammeWatchCounts & {
  readonly verdict: ShopOrdersWatchVerdict;
  readonly expected: number;
  readonly z: number;
  readonly dropShare: number;
};

/** What one run found. Built by the watch, after its email decision is made. */
export interface ShopOrdersWatchRunRecord {
  readonly ranAt: Date;
  readonly mode: ShopOrdersWatchRunMode;
  readonly status: ShopOrdersWatchRunStatus;
  readonly tapReadReason?: ShopOrdersWatchTapReadReason;
  readonly windows: ShopOrdersWatchWindows;
  readonly programmes: number;
  /** Flagged first, then near misses, then the rest, each by score. */
  readonly rows: readonly ShopOrdersWatchJudgedRow[];
}

/** A stored record as read back. Every field is checked before it is shown. */
interface StoredRun {
  readonly _id?: unknown;
  readonly ran_at?: unknown;
  readonly mode?: unknown;
  readonly status?: unknown;
  readonly tap_read_reason?: unknown;
  readonly baseline_start?: unknown;
  readonly recent_start?: unknown;
  readonly recent_end?: unknown;
  readonly programmes?: unknown;
  readonly judged?: unknown;
  readonly flagged?: unknown;
  readonly near_misses?: unknown;
  readonly shops?: unknown;
  readonly shops_left_out?: unknown;
}

/** A count: a finite, non-negative number, else 0. */
function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

/** A signed number such as a score or a drop: finite, else 0. */
function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Two decimal places, which is all a score or a share needs to be read. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function dateOf(value: unknown): Date | null {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? value
    : null;
}

function isoOf(value: unknown): string | null {
  return dateOf(value)?.toISOString() ?? null;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

function verdictCount(
  rows: readonly ShopOrdersWatchJudgedRow[],
  verdict: ShopOrdersWatchVerdict,
): number {
  return rows.filter((row) => row.verdict === verdict).length;
}

function modeOf(value: unknown): ShopOrdersWatchRunMode {
  return value === 'apply' ? 'apply' : 'dry-run';
}

/** One run without its shops: the row the page lists. */
function summaryOf(stored: StoredRun) {
  const reason =
    typeof stored.tap_read_reason === 'string'
      ? stored.tap_read_reason
      : undefined;
  return {
    day: String(stored._id),
    ran_at: isoOf(stored.ran_at),
    mode: modeOf(stored.mode),
    status: typeof stored.status === 'string' ? stored.status : '',
    ...(reason ? { tap_read_reason: reason } : {}),
    programmes: countOf(stored.programmes),
    judged: countOf(stored.judged),
    flagged: countOf(stored.flagged),
    near_misses: countOf(stored.near_misses),
  };
}

/** The last 7 days, as the email words them. Empty when a recent date is missing. */
function periodOf(stored: StoredRun): string {
  const recentStart = dateOf(stored.recent_start);
  const recentEnd = dateOf(stored.recent_end);
  if (!recentStart || !recentEnd) return '';
  // The period is the recent window alone, so the 14-day start is not needed.
  return shopOrdersWatchPeriod({
    baselineStart: recentStart,
    recentStart,
    recentEnd,
  });
}

/** Each stored shop with its partner label and its two rates, for the page. */
function shopsOf(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const shop = (
      typeof item === 'object' && item !== null ? item : {}
    ) as Record<string, unknown>;
    const baselineTaps = countOf(shop.baseline_taps);
    const baselineOrders = countOf(shop.baseline_orders);
    const recentTaps = countOf(shop.recent_taps);
    const recentOrders = countOf(shop.recent_orders);
    return {
      partner: partnerLabel(shop.source),
      offer_id: numberOf(shop.offer_id),
      shop: typeof shop.shop === 'string' ? shop.shop : '',
      verdict: typeof shop.verdict === 'string' ? shop.verdict : '',
      baseline_taps: baselineTaps,
      baseline_orders: baselineOrders,
      recent_taps: recentTaps,
      recent_orders: recentOrders,
      expected: numberOf(shop.expected),
      drop: numberOf(shop.drop),
      z: numberOf(shop.z),
      baseline_rate: conversionsPerTapPercent(baselineTaps, baselineOrders),
      recent_rate: conversionsPerTapPercent(recentTaps, recentOrders),
    };
  });
}

/** One run with its shops: the summary, the period, and the judged shops. */
function detailOf(stored: StoredRun) {
  return {
    ...summaryOf(stored),
    period: periodOf(stored),
    shops: shopsOf(stored.shops),
    shops_left_out: countOf(stored.shops_left_out),
  };
}

/**
 * #3133 F2: keeps one record of each shop orders watch run, per Bangkok day,
 * and reads them back for Admin → Conversion Management → Shop orders watch.
 *
 * Both modes save (`dry-run` and `apply`); the watch's own switch decides
 * whether it runs at all. A record is replaced by a re-run on the same day, so
 * a day shows its last run. The save never throws: a failed write or removal
 * only logs, and the watch's result and email are decided before it runs.
 */
@Injectable()
export class ShopOrdersWatchRunsService {
  private readonly logger = new Logger(ShopOrdersWatchRunsService.name);

  constructor(
    @InjectModel(ShopOrdersWatchRun.name)
    private readonly runModel: Model<ShopOrdersWatchRun>,
  ) {}

  /**
   * Saves the run for its Bangkok day, then removes the days past retention.
   * Never throws.
   */
  async save(record: ShopOrdersWatchRunRecord): Promise<void> {
    const day = bangkokDayKey(record.ranAt);
    try {
      const shops = record.rows
        .slice(0, SHOP_ORDERS_WATCH_RUN_MAX_SHOPS)
        .map((row) => ({
          source: row.source,
          offer_id: row.offer_id,
          shop: row.shop,
          verdict: row.verdict,
          baseline_taps: row.baselineTaps,
          baseline_orders: row.baselineOrders,
          recent_taps: row.recentTaps,
          recent_orders: row.recentOrders,
          expected: round2(row.expected),
          drop: round2(row.dropShare),
          z: round2(row.z),
        }));
      await this.runModel
        .replaceOne(
          { _id: day },
          {
            _id: day,
            ran_at: record.ranAt,
            mode: record.mode,
            status: record.status,
            ...(record.tapReadReason
              ? { tap_read_reason: record.tapReadReason }
              : {}),
            baseline_start: record.windows.baselineStart,
            recent_start: record.windows.recentStart,
            recent_end: record.windows.recentEnd,
            programmes: record.programmes,
            judged: record.rows.length,
            flagged: verdictCount(record.rows, 'flagged'),
            near_misses: verdictCount(record.rows, 'near_miss'),
            shops,
            shops_left_out: record.rows.length - shops.length,
          },
          { upsert: true },
        )
        .exec();
    } catch (error) {
      this.logger.warn(
        `shop_orders_watch_run not saved day=${day} name=${errorName(error)}`,
      );
      return;
    }
    const before = bangkokDayKey(
      new Date(
        record.ranAt.getTime() - SHOP_ORDERS_WATCH_RUN_RETENTION_DAYS * DAY_MS,
      ),
    );
    try {
      await this.runModel
        .deleteMany({ _id: mongoose.trusted({ $lt: before }) })
        .exec();
    } catch (error) {
      this.logger.warn(
        `shop_orders_watch_run old runs not removed before=${before} name=${errorName(error)}`,
      );
    }
  }

  /**
   * The newest runs without their shops, and one run in full: the day asked
   * for, else the newest. `run` is null when there is no such day.
   */
  async read(day?: string) {
    const listed = (await this.runModel
      .find({}, { shops: 0 })
      .sort({ _id: -1 })
      .limit(LIST_LIMIT)
      .maxTimeMS(READ_MAX_MS)
      .lean()
      .exec()) as unknown as StoredRun[];
    const target = day ?? (listed[0] ? String(listed[0]._id) : undefined);
    const stored =
      target === undefined
        ? null
        : ((await this.runModel
            .findOne({ _id: target })
            .maxTimeMS(READ_MAX_MS)
            .lean()
            .exec()) as unknown as StoredRun | null);
    return {
      retention_days: SHOP_ORDERS_WATCH_RUN_RETENTION_DAYS,
      runs: listed.map(summaryOf),
      run: stored ? detailOf(stored) : null,
    };
  }
}
