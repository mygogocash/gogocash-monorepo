import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  affiliateNetworkIdForSource,
  affiliateNetworkName,
} from 'src/admin/commission-management/affiliate-networks';
import { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';
import { bangkokIsoWeek } from 'src/utils/bangkok-day';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { TRACKING_TAPS_COLLECTION } from './failed-taps.reader';
import { OpsAlertService } from './ops-alert.service';
import {
  TAPS_VS_CONVERSIONS_MAX_TABLE_ROWS,
  mergeTapConversionRows,
  type TapConversionShopRow,
} from './taps-vs-conversions-weekly';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

interface CountBucket {
  _id: { source?: string | null; offer_id?: number | null };
  count?: number;
  offer_name?: string | null;
}

export interface TapsVsConversionsWeekReport {
  readonly week: string;
  readonly starts_on: string;
  readonly ends_on: string;
  /** False when no tap row existed before the week ended (#2873 not live yet). */
  readonly taps_available: boolean;
  readonly total_taps: number;
  readonly total_conversions: number;
  readonly rows: readonly TapConversionShopRow[];
  readonly trimmed: number;
}

/** `yyyy-mm-dd` → `dd-mm-yyyy`, the date shape every ops alert uses. */
function alertDay(dayKey: string): string {
  const [year, month, day] = dayKey.split('-');
  return `${day}-${month}-${year}`;
}

function networkLabel(source: string): string {
  return affiliateNetworkName(affiliateNetworkIdForSource(source));
}

/**
 * #3096 slice C: recorded Shop Now taps vs tracked conversions, per programme
 * / shop, for the last completed Bangkok ISO week.
 *
 * Reads only: `tracking_taps` (by collection name) and the conversions ingest.
 * No Involve click API. Counts and shop names only — no member id, URL, or
 * order number (PDPA, same rule as the daily failed-taps section).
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
   * The Bangkok ISO week that just finished. On Monday morning that is last
   * week; mid-week callers still get the previous completed week so a manual
   * re-run cannot invent an in-progress week.
   */
  async reportForLastCompletedWeek(
    now: Date = new Date(),
  ): Promise<TapsVsConversionsWeekReport> {
    const current = bangkokIsoWeek(now);
    const last = bangkokIsoWeek(new Date(current.start.getTime() - WEEK_MS));
    const from = last.start;
    const to = new Date(last.start.getTime() + WEEK_MS);

    const [tapsAvailable, tapBuckets, conversionBuckets] = await Promise.all([
      this.tapsRecordedBefore(to),
      this.countSuccessTaps(from, to),
      this.countConversions(from, to),
    ]);

    const offerNames = await this.offerNames([
      ...tapBuckets,
      ...conversionBuckets,
    ]);

    const taps = tapBuckets.map((b) => ({
      source: String(b._id.source ?? '').trim() || 'involve',
      offer_id: Number(b._id.offer_id),
      shop: this.shopName(b, offerNames),
      count: Number(b.count ?? 0),
    }));
    const conversions = conversionBuckets.map((b) => ({
      source: String(b._id.source ?? '').trim() || 'involve',
      offer_id: Number(b._id.offer_id),
      shop: this.shopName(b, offerNames),
      count: Number(b.count ?? 0),
    }));

    const merged = mergeTapConversionRows({
      taps: taps.filter((r) => Number.isFinite(r.offer_id)),
      conversions: conversions.filter((r) => Number.isFinite(r.offer_id)),
      networkName: networkLabel,
      maxRows: TAPS_VS_CONVERSIONS_MAX_TABLE_ROWS,
    });

    return {
      week: last.key,
      starts_on: last.startsOn,
      ends_on: last.endsOn,
      taps_available: tapsAvailable,
      total_taps: tapsAvailable ? merged.totalTaps : 0,
      total_conversions: merged.totalConversions,
      rows: tapsAvailable
        ? merged.rows
        : merged.rows.map((r) => ({
            ...r,
            taps: 0,
            orders_per_tap: '—',
          })),
      trimmed: merged.trimmed,
    };
  }

  /**
   * One email per completed week. Occurrence id is the week key, so a second
   * Monday tick (or a manual re-run) is a delivery-ledger duplicate, not a
   * second send.
   *
   * Never throws; a failure resolves to `failed` and is logged.
   */
  async sendWeeklyReport(now: Date = new Date()): Promise<{
    shops: number;
    status: 'sent' | 'skipped' | 'noop' | 'failed';
  }> {
    try {
      const report = await this.reportForLastCompletedWeek(now);
      if (report.rows.length === 0 && report.total_conversions === 0) {
        return { shops: 0, status: 'noop' };
      }

      const weekLabel = `${alertDay(report.starts_on)} to ${alertDay(report.ends_on)}`;
      const result = await this.opsAlerts.dispatch({
        event: 'ops.tracking.taps_vs_conversions',
        occurrenceId: `taps-vs-conversions:${report.week}`,
        vars: {
          week: weekLabel,
          count: String(report.rows.length),
          recordedTaps: report.taps_available
            ? String(report.total_taps)
            : 'Not available yet',
          trackedConversions: String(report.total_conversions),
          ...(report.trimmed > 0
            ? { overflowCount: String(report.trimmed) }
            : {}),
        },
        table: report.rows.map((r) => [
          r.network,
          r.shop,
          report.taps_available ? String(r.taps) : '—',
          String(r.conversions),
          report.taps_available ? r.orders_per_tap : '—',
        ]),
        batchSize: report.rows.length,
      });

      const status =
        result.status === 'sent'
          ? 'sent'
          : result.status === 'skipped_duplicate'
            ? 'skipped'
            : 'failed';
      if (status === 'failed') {
        this.logger.warn(
          `Taps-vs-conversions weekly not sent (${result.status}) week=${report.week}`,
        );
      }
      return { shops: report.rows.length, status };
    } catch (error) {
      this.logger.error(
        'Taps-vs-conversions weekly report failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { shops: 0, status: 'failed' };
    }
  }

  private async tapsRecordedBefore(before: Date): Promise<boolean> {
    const taps = this.offerModel.db.collection(TRACKING_TAPS_COLLECTION);
    const recorded = await taps.findOne(
      { occurred_at: { $lt: before } },
      { projection: { _id: 1 } },
    );
    return Boolean(recorded);
  }

  private async countSuccessTaps(from: Date, to: Date): Promise<CountBucket[]> {
    const taps = this.offerModel.db.collection(TRACKING_TAPS_COLLECTION);
    return (await taps
      .aggregate([
        {
          $match: {
            result: 'success',
            occurred_at: { $gte: from, $lt: to },
            offer_id: { $type: 'number' },
          },
        },
        {
          $group: {
            _id: {
              source: '$partner',
              offer_id: '$offer_id',
            },
            count: { $sum: 1 },
          },
        },
      ])
      .toArray()) as unknown as CountBucket[];
  }

  private async countConversions(from: Date, to: Date): Promise<CountBucket[]> {
    return (await this.conversionModel
      .aggregate([
        {
          $match: {
            datetime_conversion: { $gte: from, $lt: to },
            offer_id: { $type: 'number' },
          },
        },
        {
          $group: {
            _id: {
              source: '$source',
              offer_id: '$offer_id',
            },
            count: { $sum: 1 },
            offer_name: { $max: '$offer_name' },
          },
        },
      ])
      .exec()) as CountBucket[];
  }

  private async offerNames(
    buckets: readonly CountBucket[],
  ): Promise<Map<string, { name: string }>> {
    const ids = [
      ...new Set(
        buckets
          .map((b) => b._id.offer_id)
          .filter((id): id is number => typeof id === 'number'),
      ),
    ];
    const map = new Map<string, { name: string }>();
    if (ids.length === 0) return map;
    const offers = (await this.offerModel
      .find({ offer_id: { $in: ids } })
      .select('offer_id source offer_name offer_name_display')
      .lean()
      .exec()) as Array<{
      offer_id?: number;
      source?: string;
      offer_name?: string;
      offer_name_display?: string;
    }>;
    for (const o of offers) {
      const name =
        String(o.offer_name_display || o.offer_name || '').trim() ||
        `Offer ${o.offer_id}`;
      map.set(`${String(o.source ?? '')}:${o.offer_id}`, { name });
      if (!map.has(`*:${o.offer_id}`)) map.set(`*:${o.offer_id}`, { name });
    }
    return map;
  }

  private shopName(
    bucket: CountBucket,
    names: Map<string, { name: string }>,
  ): string {
    const source = String(bucket._id.source ?? '').trim();
    const offerId = bucket._id.offer_id;
    if (typeof offerId !== 'number') return 'Unknown shop';
    const fromOffer =
      names.get(`${source}:${offerId}`)?.name ??
      names.get(`*:${offerId}`)?.name;
    const fromConversion = String(bucket.offer_name ?? '').trim();
    return fromOffer || fromConversion || `Offer ${offerId}`;
  }
}
