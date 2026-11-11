import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import {
  affiliateNetworkIdForSource,
  affiliateNetworkName,
} from 'src/admin/commission-management/affiliate-networks';
import { Offer } from 'src/offer/schemas/offer.schema';
import { bangkokIsoWeek, type BangkokIsoWeek } from 'src/utils/bangkok-day';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { OpsAlertService } from './ops-alert.service';
import { UntaggedOrderAlertSettingsService } from './untagged-order-alert-settings.service';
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
  /**
   * Brand page id for "Open brand" (#4201). Null when the offer has no
   * `brand_id` yet (legacy / unmatched programme).
   */
  brand_page_id: string | null;
}

/**
 * A shop-week as read, with the partner source the alert claims on. Internal:
 * the admin page gets `UntaggedShopWeek` (no `source`; `brand_page_id` filled
 * in `weeklyReport`).
 */
interface ShopWeekRead {
  week: string;
  source: string;
  network: string;
  offer_id: number;
  shop: string;
  count: number;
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

export type UntaggedOrdersAlertStatus =
  'disabled' | 'noop' | 'sent' | 'skipped' | 'failed';

/** `yyyy-mm-dd` → `dd-mm-yyyy`, the date shape every ops alert uses. */
function alertDay(dayKey: string): string {
  const [year, month, day] = dayKey.split('-');
  return `${day}-${month}-${year}`;
}

/**
 * #3130 slice C: orders with no member tag, counted per shop per ISO week on
 * the Bangkok calendar, for the admin page and the alert.
 *
 * READ ONLY. It reads the conversions ingest already stores and never writes
 * one: no new write path and no new collection. Mongo groups by Bangkok day
 * (one row per shop per day, never per order); the days are added into ISO
 * weeks here, where the week boundary is unit-tested.
 *
 * Every read is bounded on `datetime_conversion` (13 weeks for the page, 3 for
 * the alert), which production indexes (`datetime_conversion_1`). The tag
 * fields are filtered inside that window, so no new index is needed.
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
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    private readonly alertSettings?: UntaggedOrderAlertSettingsService,
  ) {}

  async weeklyReport(
    now: Date = new Date(),
    weeks: number = REPORT_WEEKS,
  ): Promise<UntaggedWeeklyReport> {
    const read = await this.readWeeks(now, weeks);
    const brandByOffer = await this.brandPageIdsForRows(read.rows);
    const settings = await this.resolveAlertSettings();
    return {
      timezone: 'Asia/Bangkok',
      threshold: settings.weekly_threshold,
      alert_enabled: settings.alert_enabled,
      weeks: read.weeks,
      // Named fields, so nothing read for the alert reaches the page.
      rows: read.rows.map((row) => ({
        week: row.week,
        network: row.network,
        offer_id: row.offer_id,
        shop: row.shop,
        count: row.count,
        previous_count: row.previous_count,
        brand_page_id:
          brandByOffer.get(`${row.source}:${row.offer_id}`) ?? null,
      })),
    };
  }

  /** #4955 — stored settings when wired; else env (tests / legacy inject). */
  private async resolveAlertSettings(): Promise<{
    weekly_threshold: number;
    alert_enabled: boolean;
  }> {
    if (this.alertSettings) {
      return this.alertSettings.read();
    }
    const { threshold, fallback } = resolveUntaggedOrderWeeklyThreshold();
    if (fallback) {
      this.logger.warn(
        `untagged_orders_misconfigured setting=${UNTAGGED_ORDER_WEEKLY_THRESHOLD_ENV} fallback=${threshold}`,
      );
    }
    return {
      weekly_threshold: threshold,
      alert_enabled: isUntaggedOrderAlertEnabled(),
    };
  }

  /**
   * Resolve offer_id (+ partner source) → brand Mongo id for the brand page.
   * Offers without `brand_id` stay null so the UI keeps "Waiting on the server"
   * only for those shops.
   */
  private async brandPageIdsForRows(
    rows: readonly ShopWeekRead[],
  ): Promise<Map<string, string>> {
    const pairs = new Map<string, { source: string; offer_id: number }>();
    for (const row of rows) {
      const key = `${row.source}:${row.offer_id}`;
      if (!Number.isFinite(row.offer_id)) continue;
      pairs.set(key, { source: row.source, offer_id: row.offer_id });
    }
    const out = new Map<string, string>();
    if (pairs.size === 0) return out;

    const offerIds = [...new Set([...pairs.values()].map((p) => p.offer_id))];
    const offers = await this.offerModel
      .find(
        { offer_id: mongoose.trusted({ $in: offerIds }) },
        { offer_id: 1, source: 1, brand_id: 1 },
      )
      .lean()
      .exec();

    for (const offer of offers) {
      const offerId = Number(offer.offer_id);
      if (!Number.isFinite(offerId) || !offer.brand_id) continue;
      const source = String(offer.source ?? 'involve');
      const key = `${source}:${offerId}`;
      if (!pairs.has(key)) continue;
      out.set(key, String(offer.brand_id));
    }
    return out;
  }

  private async readWeeks(
    now: Date,
    weeks: number,
  ): Promise<{ weeks: UntaggedWeekSummary[]; rows: ShopWeekRead[] }> {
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
            datetime_conversion: mongoose.trusted({ $gte: from, $lt: to }),
          },
        },
        {
          $group: {
            _id: {
              source: '$source',
              offer_id: '$offer_id',
              day: mongoose.trusted({
                $dateToString: {
                  format: '%Y-%m-%d',
                  date: '$datetime_conversion',
                  timezone: 'Asia/Bangkok',
                },
              }),
            },
            count: mongoose.trusted({ $sum: 1 }),
            offer_name: mongoose.trusted({ $max: '$offer_name' }),
          },
        },
      ])
      .exec()) as DayCount[];

    // week key → shop key → shop-week
    const byWeek = new Map<string, Map<string, ShopWeekRead>>();
    for (const day of days) {
      const dayKey = day._id?.day ?? '';
      const at = new Date(`${dayKey}T00:00:00.000+07:00`);
      if (Number.isNaN(at.getTime())) continue;
      const week = bangkokIsoWeek(at).key;
      const source = String(day._id.source ?? 'involve');
      const offerId = Number(day._id.offer_id);
      const shopKey = `${source}:${offerId}`;
      const shops = byWeek.get(week) ?? new Map<string, ShopWeekRead>();
      byWeek.set(week, shops);
      const entry = shops.get(shopKey) ?? {
        week,
        source,
        network: affiliateNetworkName(affiliateNetworkIdForSource(source)),
        offer_id: offerId,
        shop: String(day.offer_name ?? '').trim() || `Offer ${offerId}`,
        count: 0,
        previous_count: 0,
      };
      entry.count += Number(day.count ?? 0);
      shops.set(shopKey, entry);
    }

    const rows: ShopWeekRead[] = [];
    const summaries: UntaggedWeekSummary[] = listed.map((week, i) => {
      const before = bangkokIsoWeek(
        new Date(week.start.getTime() - WEEK_MS),
      ).key;
      const shops = byWeek.get(week.key) ?? new Map<string, ShopWeekRead>();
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

    return { weeks: summaries, rows };
  }

  /**
   * One alert per shop per week, the morning after the shop reaches the level.
   *
   * Run daily over this week so far and last week, so a burst is caught the
   * morning after it crosses the level and a late Sunday order still counts.
   * The occurrence is the week plus the shop (partner source and offer id), so
   * the ops-alert ledger lets each shop through once per ISO week: a shop that
   * keeps growing, or another shop crossing later, never repeats it.
   *
   * OPT-IN via `UNTAGGED_ORDER_ALERT_ENABLED=1`; checked here as well as in
   * the cron, so no other caller can send it while it is off. Never throws; a
   * failure resolves to `failed` and is logged.
   */
  async sweepAndAlert(
    now: Date = new Date(),
  ): Promise<{ shops: number; status: UntaggedOrdersAlertStatus }> {
    const settings = await this.resolveAlertSettings();
    if (!settings.alert_enabled) {
      return { shops: 0, status: 'disabled' };
    }
    try {
      const threshold = settings.weekly_threshold;
      const read = await this.readWeeks(now, ALERT_WEEKS);

      let shops = 0;
      const outcomes: Array<'sent' | 'skipped' | 'failed'> = [];
      for (const week of read.weeks) {
        const over = read.rows.filter(
          (row) => row.week === week.week && row.count >= threshold,
        );
        shops += over.length;
        for (const row of over) {
          const result = await this.opsAlerts.dispatch({
            event: 'ops.conversion.untagged_orders',
            occurrenceId: `untagged-orders:${week.week}:${row.source}:${row.offer_id}`,
            vars: {
              count: '1',
              threshold: String(threshold),
              week: `${alertDay(week.starts_on)} to ${alertDay(week.ends_on)}`,
            },
            table: [
              [
                row.network,
                row.shop,
                String(row.count),
                String(row.previous_count),
              ],
            ],
            batchSize: 1,
          });
          const outcome =
            result.status === 'sent'
              ? 'sent'
              : result.status === 'skipped_duplicate' ||
                  result.status === 'skipped_not_configured'
                ? 'skipped'
                : 'failed';
          if (outcome === 'failed') {
            this.logger.warn(
              `Untagged-order alert not sent (${result.status}) week=${week.week} offer=${row.offer_id}`,
            );
          }
          outcomes.push(outcome);
        }
      }

      const status: UntaggedOrdersAlertStatus = outcomes.includes('failed')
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
