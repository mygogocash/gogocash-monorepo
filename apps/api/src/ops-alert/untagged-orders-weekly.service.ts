import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  affiliateNetworkIdForSource,
  affiliateNetworkName,
} from 'src/admin/commission-management/affiliate-networks';
import { bangkokIsoWeek, type BangkokIsoWeek } from 'src/utils/bangkok-day';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { OpsAlertService } from './ops-alert.service';
import {
  UNTAGGED_ORDER_MATCH,
  UNTAGGED_ORDER_WEEKLY_THRESHOLD_ENV,
  isUntaggedOrderAlertEnabled,
  resolveUntaggedOrderWeeklyThreshold,
} from './untagged-orders';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** Weeks on the admin page, newest first. About a quarter. */
const REPORT_WEEKS = 12;
/** The alert checks this week so far and last week (orders arrive late). */
const ALERT_WEEKS = 2;

interface DayCount {
  _id: { source?: string; offer_id?: number; day?: string };
  count?: number;
  offer_name?: string;
}

export interface UntaggedWeekSummary {
  week: string;
  starts_on: string;
  ends_on: string;
  /** Untagged orders in the week, all shops. */
  total: number;
  /** True for the current week, which is not over yet. */
  in_progress: boolean;
}

export interface UntaggedShopWeek {
  week: string;
  network: string;
  /** The partner's programme id. Not a member or an order. */
  offer_id: number;
  shop: string;
  count: number;
  /** The same shop's count the week before, for the trend. */
  previous_count: number;
}

export interface UntaggedWeeklyReport {
  timezone: 'Asia/Bangkok';
  threshold: number;
  alert_enabled: boolean;
  weeks: UntaggedWeekSummary[];
  /** Shop-weeks with at least one untagged order, newest week first. */
  rows: UntaggedShopWeek[];
}

/** `yyyy-mm-dd` → `dd-mm-yyyy`, the date shape every ops alert uses. */
function alertDay(dayKey: string): string {
  const [year, month, day] = dayKey.split('-');
  return `${day}-${month}-${year}`;
}

/**
 * #3130 slice C: orders with no member tag, counted per shop per ISO week on
 * the Bangkok calendar, for the admin page and the alert.
 *
 * Reads the conversions ingest already stores, so it needs no new write path
 * and no new collection. Mongo groups by Bangkok day (one row per shop per
 * day, never per order); the days are added into ISO weeks here, where the
 * week boundary is unit-tested.
 *
 * Counts only. Nothing returned or emailed carries an order number, a member
 * id or a tag value.
 */
@Injectable()
export class UntaggedOrdersWeeklyService {
  private readonly logger = new Logger(UntaggedOrdersWeeklyService.name);

  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  async weeklyReport(
    now: Date = new Date(),
    weeks: number = REPORT_WEEKS,
  ): Promise<UntaggedWeeklyReport> {
    const current = bangkokIsoWeek(now);
    const listed: BangkokIsoWeek[] = Array.from({ length: weeks }, (_, i) =>
      bangkokIsoWeek(new Date(current.start.getTime() - i * WEEK_MS)),
    );
    // One extra week before the oldest listed, read only for its trend.
    const from = new Date(current.start.getTime() - weeks * WEEK_MS);
    const to = new Date(current.start.getTime() + WEEK_MS);

    const days = (await this.conversionModel
      .aggregate([
        {
          $match: {
            ...UNTAGGED_ORDER_MATCH,
            datetime_conversion: { $gte: from, $lt: to },
          },
        },
        {
          $group: {
            _id: {
              source: '$source',
              offer_id: '$offer_id',
              day: {
                $dateToString: {
                  format: '%Y-%m-%d',
                  date: '$datetime_conversion',
                  timezone: 'Asia/Bangkok',
                },
              },
            },
            count: { $sum: 1 },
            offer_name: { $max: '$offer_name' },
          },
        },
      ])
      .exec()) as DayCount[];

    // week key → shop key → shop-week
    const byWeek = new Map<string, Map<string, UntaggedShopWeek>>();
    for (const day of days) {
      const dayKey = day._id?.day ?? '';
      const at = new Date(`${dayKey}T00:00:00.000+07:00`);
      if (Number.isNaN(at.getTime())) continue;
      const week = bangkokIsoWeek(at).key;
      const source = String(day._id.source ?? 'involve');
      const offerId = Number(day._id.offer_id);
      const shopKey = `${source}:${offerId}`;
      const shops = byWeek.get(week) ?? new Map<string, UntaggedShopWeek>();
      byWeek.set(week, shops);
      const entry = shops.get(shopKey) ?? {
        week,
        network: affiliateNetworkName(affiliateNetworkIdForSource(source)),
        offer_id: offerId,
        shop: String(day.offer_name ?? '').trim() || `Offer ${offerId}`,
        count: 0,
        previous_count: 0,
      };
      entry.count += Number(day.count ?? 0);
      shops.set(shopKey, entry);
    }

    const rows: UntaggedShopWeek[] = [];
    const summaries: UntaggedWeekSummary[] = listed.map((week, i) => {
      const before = bangkokIsoWeek(
        new Date(week.start.getTime() - WEEK_MS),
      ).key;
      const shops = byWeek.get(week.key) ?? new Map<string, UntaggedShopWeek>();
      const previous = byWeek.get(before);
      let total = 0;
      const weekRows = [...shops.entries()].map(([shopKey, entry]) => {
        total += entry.count;
        return {
          ...entry,
          previous_count: previous?.get(shopKey)?.count ?? 0,
        };
      });
      weekRows.sort(
        (a, b) =>
          b.count - a.count ||
          a.shop.localeCompare(b.shop) ||
          a.network.localeCompare(b.network),
      );
      rows.push(...weekRows);
      return {
        week: week.key,
        starts_on: week.startsOn,
        ends_on: week.endsOn,
        total,
        in_progress: i === 0,
      };
    });

    return {
      timezone: 'Asia/Bangkok',
      threshold: resolveUntaggedOrderWeeklyThreshold().threshold,
      alert_enabled: isUntaggedOrderAlertEnabled(),
      weeks: summaries,
      rows,
    };
  }

  /**
   * One alert per week that has shops at or over the level, listing them all.
   *
   * Run daily over this week so far and last week, so a burst is caught the
   * morning after it crosses the level and a late Sunday order still counts.
   * The occurrence is the week plus WHICH shops are listed: the same shops do
   * not email twice in a week, and a shop joining them sends a new alert.
   *
   * Never throws; a failure resolves to `failed` and is logged.
   */
  async sweepAndAlert(now: Date = new Date()): Promise<{
    shops: number;
    status: 'sent' | 'skipped' | 'noop' | 'failed';
  }> {
    try {
      const { threshold, fallback } = resolveUntaggedOrderWeeklyThreshold();
      if (fallback) {
        this.logger.warn(
          `untagged_orders_misconfigured setting=${UNTAGGED_ORDER_WEEKLY_THRESHOLD_ENV} fallback=${threshold}`,
        );
      }
      const report = await this.weeklyReport(now, ALERT_WEEKS);

      let shops = 0;
      const outcomes: Array<'sent' | 'skipped' | 'failed'> = [];
      for (const week of report.weeks) {
        const over = report.rows.filter(
          (row) => row.week === week.week && row.count >= threshold,
        );
        if (over.length === 0) continue;
        shops += over.length;
        const which = createHash('sha256')
          .update(
            over
              .map((row) => `${row.network}:${row.offer_id}`)
              .sort()
              .join(','),
          )
          .digest('hex')
          .slice(0, 16);
        const result = await this.opsAlerts.dispatch({
          event: 'ops.conversion.untagged_orders',
          occurrenceId: `untagged-orders:${week.week}:${which}`,
          vars: {
            count: String(over.length),
            threshold: String(threshold),
            week: `${alertDay(week.starts_on)} to ${alertDay(week.ends_on)}`,
          },
          table: over.map((row) => [
            row.network,
            row.shop,
            String(row.count),
            String(row.previous_count),
          ]),
          batchSize: over.length,
        });
        const outcome =
          result.status === 'sent'
            ? 'sent'
            : result.status === 'skipped_duplicate'
              ? 'skipped'
              : 'failed';
        if (outcome === 'failed') {
          this.logger.warn(
            `Untagged-order alert not sent (${result.status}) week=${week.week} shops=${over.length}`,
          );
        }
        outcomes.push(outcome);
      }

      const status = outcomes.includes('failed')
        ? 'failed'
        : outcomes.includes('sent')
          ? 'sent'
          : outcomes.includes('skipped')
            ? 'skipped'
            : 'noop';
      return { shops, status };
    } catch (error) {
      this.logger.error(
        'Untagged-order alert failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { shops: 0, status: 'failed' };
    }
  }
}
