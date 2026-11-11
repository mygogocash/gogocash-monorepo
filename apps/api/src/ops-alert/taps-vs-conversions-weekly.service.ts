import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import { partnerLabel } from 'src/admin/brand-pages/brand-page.util';
import { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';
import { bangkokIsoWeek } from 'src/utils/bangkok-day';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { notASyntheticPayoutFilter } from 'src/withdraw/synthetic-payout-conversion';
import { TRACKING_TAPS_COLLECTION } from './failed-taps.reader';
import { DAILY_REPORT_NOT_AVAILABLE } from './ops-alert-event.catalog';
import { OpsAlertService } from './ops-alert.service';
import {
  TAPS_VS_CONVERSIONS_MAX_TABLE_ROWS,
  conversionProgramme,
  isTapsVsConversionsWeeklyEnabled,
  mergeTapConversionRows,
  type ProgrammeCount,
  type TapConversionShopRow,
} from './taps-vs-conversions-weekly';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

interface TapBucket {
  _id?: { source?: unknown; offer_id?: unknown };
  count?: unknown;
}

interface ConversionBucket {
  _id?: {
    source?: unknown;
    offer_id?: unknown;
    catalog_offer_source?: unknown;
    catalog_offer_id?: unknown;
  };
  count?: unknown;
  offer_name?: unknown;
}

interface OfferName {
  offer_id?: unknown;
  source?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
}

export interface TapsVsConversionsWeekReport {
  /** `2026-W41`. */
  readonly week: string;
  /** Monday and Sunday of that week, `yyyy-mm-dd`, Bangkok calendar. */
  readonly starts_on: string;
  readonly ends_on: string;
  /**
   * False when tap recording did not cover the whole week: no tap row is
   * older than the week's start. Taps are then not counted at all, rather
   * than shown as a number that is too low.
   */
  readonly taps_available: boolean;
  readonly total_taps: number;
  readonly total_conversions: number;
  /** Shops with a tap or a conversion in the week, listed or not. */
  readonly shops: number;
  readonly rows: readonly TapConversionShopRow[];
  /** Shops left out of `rows` by the table limit. */
  readonly trimmed: number;
}

export type TapsVsConversionsWeeklyStatus =
  'disabled' | 'noop' | 'sent' | 'skipped' | 'failed';

/** `yyyy-mm-dd` to `dd-mm-yyyy`, the date shape every ops alert uses. */
function alertDay(dayKey: string): string {
  const [year, month, day] = dayKey.split('-');
  return `${day}-${month}-${year}`;
}

/** A Mongo `$sum`, as a non-negative number. */
function countOf(value: unknown): number {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * #3096: recorded Shop Now taps vs tracked conversions, per partner
 * programme, for the last completed Bangkok ISO week.
 *
 * READ ONLY. It reads `tracking_taps` by collection name through the Offer
 * model's connection (the daily report's route, so TrackingTapModule is not
 * imported), the conversions ingest stores, and offer names. No Involve click
 * API. Successful taps only. Payouts GoGoCash minted (quest rewards, referral
 * bonuses) are not conversions here. A manual programme's orders are counted
 * under the manual programme, beside its own taps. Counts and shop names
 * only: no member id, link or order number reaches the email.
 *
 * Both reads are bounded on time: conversions on `datetime_conversion`
 * (`datetime_conversion_1` in production), taps on `{ result, occurred_at }`
 * (`tracking_tap_result_time_v1`, created by `migrate:tracking-tap-indexes`).
 */
@Injectable()
export class TapsVsConversionsWeeklyService {
  private readonly logger = new Logger(TapsVsConversionsWeeklyService.name);

  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  /**
   * The Bangkok ISO week that finished most recently. On Monday morning that
   * is last week; a mid-week caller still gets the last completed week, so a
   * manual run can never report a week in progress.
   */
  async reportForLastCompletedWeek(
    now: Date = new Date(),
  ): Promise<TapsVsConversionsWeekReport> {
    const current = bangkokIsoWeek(now);
    const last = bangkokIsoWeek(new Date(current.start.getTime() - WEEK_MS));
    const from = last.start;
    const to = current.start;

    const tapsAvailable = await this.tapsCoverWeek(from);
    const [tapBuckets, conversionBuckets] = await Promise.all([
      tapsAvailable
        ? this.countSuccessTaps(from, to)
        : Promise.resolve<TapBucket[]>([]),
      this.countConversions(from, to),
    ]);

    const taps: ProgrammeCount[] = tapBuckets.map((bucket) => ({
      source: trimmedText(bucket._id?.source) || 'unknown',
      offer_id: Number(bucket._id?.offer_id),
      shop: '',
      count: countOf(bucket.count),
    }));
    const conversions: ProgrammeCount[] = [];
    for (const bucket of conversionBuckets) {
      const programme = conversionProgramme(bucket._id ?? {});
      if (!programme) continue;
      conversions.push({
        ...programme,
        shop: trimmedText(bucket.offer_name),
        count: countOf(bucket.count),
      });
    }

    const names = await this.offerNames([...taps, ...conversions]);
    const withName = (row: ProgrammeCount): ProgrammeCount => ({
      ...row,
      shop: names.get(`${row.source}:${row.offer_id}`) ?? row.shop,
    });
    const merged = mergeTapConversionRows({
      taps: taps.map(withName),
      conversions: conversions.map(withName),
      networkName: partnerLabel,
      maxRows: TAPS_VS_CONVERSIONS_MAX_TABLE_ROWS,
    });

    return {
      week: last.key,
      starts_on: last.startsOn,
      ends_on: last.endsOn,
      taps_available: tapsAvailable,
      total_taps: merged.totalTaps,
      total_conversions: merged.totalConversions,
      shops: merged.shops,
      rows: merged.rows,
      trimmed: merged.trimmed,
    };
  }

  /**
   * One email per completed week. The occurrence id is the week key, so a
   * second Monday tick or a manual re-run is a ledger duplicate, not a second
   * email.
   *
   * OPT-IN via `TAPS_VS_CONVERSIONS_WEEKLY_ENABLED=1`; checked here as well as
   * in the cron, so no other caller can send it while it is off. Never
   * throws: a failure resolves to `failed` and is logged.
   */
  async sendWeeklyReport(now: Date = new Date()): Promise<{
    shops: number;
    status: TapsVsConversionsWeeklyStatus;
  }> {
    if (!isTapsVsConversionsWeeklyEnabled()) {
      return { shops: 0, status: 'disabled' };
    }
    try {
      const report = await this.reportForLastCompletedWeek(now);
      if (report.shops === 0) return { shops: 0, status: 'noop' };

      // While recording did not cover the week, every tap figure reads
      // "Not available yet" rather than a number that is too low.
      const tapCell = (value: string): string =>
        report.taps_available ? value : DAILY_REPORT_NOT_AVAILABLE;
      const result = await this.opsAlerts.dispatch({
        event: 'ops.tracking.taps_vs_conversions',
        occurrenceId: `taps-vs-conversions:${report.week}`,
        batchSize: report.shops,
        vars: {
          week: `${alertDay(report.starts_on)} to ${alertDay(report.ends_on)}`,
          count: String(report.rows.length),
          recordedTaps: tapCell(String(report.total_taps)),
          trackedConversions: String(report.total_conversions),
          ...(report.trimmed > 0
            ? { overflowCount: String(report.trimmed) }
            : {}),
        },
        table: report.rows.map((row) => [
          row.network,
          row.shop,
          tapCell(String(row.taps)),
          String(row.conversions),
          tapCell(row.conversions_per_tap),
        ]),
      });

      const status: TapsVsConversionsWeeklyStatus =
        result.status === 'sent'
          ? 'sent'
          : result.status === 'skipped_duplicate' ||
              result.status === 'skipped_not_configured'
            ? 'skipped'
            : 'failed';
      if (status === 'failed') {
        this.logger.warn(
          `Taps-vs-conversions weekly not sent (${result.status}) week=${report.week}`,
        );
      }
      return { shops: report.shops, status };
    } catch (error) {
      this.logger.error(
        'Taps-vs-conversions weekly report failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { shops: 0, status: 'failed' };
    }
  }

  /**
   * Tap recording covered the whole week when a tap row (any result) is older
   * than the week's start. Without one, a week in which recording began, or
   * an environment that has never recorded a tap, would read as too few taps.
   */
  private async tapsCoverWeek(weekStart: Date): Promise<boolean> {
    const taps = this.offerModel.db.collection(TRACKING_TAPS_COLLECTION);
    const earlier = await taps.findOne(
      { occurred_at: mongoose.trusted({ $lt: weekStart }) },
      { projection: { _id: 1 } },
    );
    return Boolean(earlier);
  }

  private async countSuccessTaps(from: Date, to: Date): Promise<TapBucket[]> {
    const taps = this.offerModel.db.collection(TRACKING_TAPS_COLLECTION);
    return (await taps
      .aggregate([
        {
          $match: {
            result: 'success',
            occurred_at: mongoose.trusted({ $gte: from, $lt: to }),
            offer_id: mongoose.trusted({ $type: 'number' }),
          },
        },
        {
          $group: {
            _id: { source: '$partner', offer_id: '$offer_id' },
            count: mongoose.trusted({ $sum: 1 }),
          },
        },
      ])
      .toArray()) as unknown as TapBucket[];
  }

  private async countConversions(
    from: Date,
    to: Date,
  ): Promise<ConversionBucket[]> {
    // Partner orders only: quest rewards and referral bonuses are payouts
    // GoGoCash minted, not purchases.
    const match: Record<string, unknown> = {
      ...notASyntheticPayoutFilter,
      datetime_conversion: mongoose.trusted({ $gte: from, $lt: to }),
      offer_id: mongoose.trusted({ $type: 'number' }),
    };
    return (await this.conversionModel
      .aggregate([
        { $match: match },
        {
          $group: {
            _id: {
              source: '$source',
              offer_id: '$offer_id',
              catalog_offer_source: '$catalog_offer_source',
              catalog_offer_id: '$catalog_offer_id',
            },
            count: mongoose.trusted({ $sum: 1 }),
            offer_name: mongoose.trusted({ $max: '$offer_name' }),
          },
        },
      ])
      .exec()) as ConversionBucket[];
  }

  /** Shop names for the week's programmes, in one query. */
  private async offerNames(
    rows: readonly ProgrammeCount[],
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        rows
          .map((row) => row.offer_id)
          .filter((id) => Number.isSafeInteger(id) && id > 0),
      ),
    ];
    const names = new Map<string, string>();
    if (ids.length === 0) return names;
    const offers = (await this.offerModel
      .find({ offer_id: mongoose.trusted({ $in: ids }) })
      .select('offer_id source offer_name offer_name_display')
      .lean()
      .exec()) as unknown as OfferName[];
    for (const offer of offers) {
      const name =
        trimmedText(offer.offer_name_display) || trimmedText(offer.offer_name);
      const source = trimmedText(offer.source) || 'involve';
      if (name) {
        names.set(`${source}:${Number(offer.offer_id)}`, name);
      }
    }
    return names;
  }
}
