import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { partnerLabel } from 'src/admin/brand-pages/brand-page.util';
import { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';
import { TRACKING_TAP_RESULT_TIME_INDEX } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { notASyntheticPayoutFilter } from 'src/withdraw/synthetic-payout-conversion';
import { TRACKING_TAPS_COLLECTION } from './failed-taps.reader';
import { OpsAlertService } from './ops-alert.service';
import {
  SHOP_ORDERS_WATCH_MAX_TABLE_ROWS,
  mergeProgrammeWindows,
  shopOrdersVerdict,
  shopOrdersWatchMode,
  shopOrdersWatchPeriod,
  shopOrdersWatchWindows,
  type ProgrammeWatchCounts,
  type ProgrammeWindowSide,
  type ShopOrdersWatchWindows,
} from './shop-orders-watch';
import {
  conversionProgramme,
  conversionsPerTapPercent,
} from './taps-vs-conversions-weekly';

/** Bounds each tap read; the orders read is bounded by its window, as the weekly report's is. */
const TAP_READ_MAX_MS = 60_000;

interface WindowBucket {
  _id?: {
    source?: unknown;
    offer_id?: unknown;
    catalog_offer_source?: unknown;
    catalog_offer_id?: unknown;
  };
  baseline?: unknown;
  recent?: unknown;
  offer_name?: unknown;
}

interface OfferName {
  offer_id?: unknown;
  source?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
}

export type ShopOrdersWatchStatus =
  | 'disabled'
  | 'not_enough_history'
  | 'taps_unreadable'
  | 'noop'
  | 'dry_run'
  | 'sent'
  | 'skipped'
  | 'failed';

export interface ShopOrdersWatchResult {
  readonly status: ShopOrdersWatchStatus;
  readonly judged: number;
  readonly flagged: number;
}

type FlaggedProgramme = ProgrammeWatchCounts & {
  readonly expected: number;
  readonly z: number;
};

/** A Mongo `$sum`, as a non-negative number. */
function countOf(value: unknown): number {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * #3133 F2: runs the daily shop orders watch (shop-orders-watch.ts) and sends
 * at most one email a Bangkok day.
 *
 * READ ONLY. Taps are read from `tracking_taps` by collection name through the
 * Offer model's connection, as the daily and weekly reports do, so
 * TrackingTapModule is not imported. Both tap reads are hinted to
 * `tracking_tap_result_time_v1`: without that index the server refuses them
 * and the run is `taps_unreadable` (fail closed, nothing sent). Counts and
 * shop names only: no member id, link or order number reaches the email or the
 * log. It never switches a shop to another partner.
 */
@Injectable()
export class ShopOrdersWatchService {
  private readonly logger = new Logger(ShopOrdersWatchService.name);

  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  /**
   * One run. The switch is checked here as well as in the cron, so no other
   * caller can send while it is off. Never throws.
   */
  async run(now: Date = new Date()): Promise<ShopOrdersWatchResult> {
    const mode = shopOrdersWatchMode();
    if (mode === 'off') return { status: 'disabled', judged: 0, flagged: 0 };
    try {
      const windows = shopOrdersWatchWindows(now);
      const taps = await this.readTaps(windows);
      if (taps === 'not_enough_history' || taps === 'taps_unreadable') {
        this.logger.warn(`shop_orders_watch mode=${mode} status=${taps}`);
        return { status: taps, judged: 0, flagged: 0 };
      }
      const orders = await this.readOrders(windows);
      const programmes = mergeProgrammeWindows(taps, orders);
      const names = await this.offerNames(programmes);

      let judged = 0;
      const flagged: FlaggedProgramme[] = [];
      for (const programme of programmes) {
        const verdict = shopOrdersVerdict(programme);
        if (verdict.kind === 'too_few') continue;
        judged += 1;
        if (verdict.kind !== 'drop') continue;
        flagged.push({
          ...programme,
          shop:
            names.get(`${programme.source}:${programme.offer_id}`) ??
            programme.shop,
          expected: verdict.expected,
          z: verdict.z,
        });
      }
      flagged.sort((a, b) => b.z - a.z || a.shop.localeCompare(b.shop));
      this.logger.log(
        `shop_orders_watch mode=${mode} programmes=${programmes.length} judged=${judged} flagged=${flagged.length}`,
      );
      if (flagged.length === 0) return { status: 'noop', judged, flagged: 0 };

      const listed = flagged.slice(0, SHOP_ORDERS_WATCH_MAX_TABLE_ROWS);
      if (mode === 'dry-run') {
        for (const row of listed) {
          this.logger.log(
            `shop_orders_watch_flagged source=${row.source} offer_id=${row.offer_id} shop=${JSON.stringify(row.shop)} recent_taps=${row.recentTaps} recent_orders=${row.recentOrders} expected=${Math.round(row.expected)}`,
          );
        }
        return { status: 'dry_run', judged, flagged: flagged.length };
      }

      const result = await this.opsAlerts.dispatch({
        event: 'ops.tracking.shop_orders_drop',
        // One email per Bangkok day: a second tick or a manual re-run is a
        // ledger duplicate.
        occurrenceId: `shop-orders-drop:${bangkokDayKey(now)}`,
        batchSize: flagged.length,
        vars: {
          week: shopOrdersWatchPeriod(windows),
          count: String(listed.length),
          ...(flagged.length > listed.length
            ? { overflowCount: String(flagged.length - listed.length) }
            : {}),
        },
        table: listed.map((row) => [
          partnerLabel(row.source),
          row.shop,
          String(row.recentTaps),
          String(row.recentOrders),
          String(Math.round(row.expected)),
          conversionsPerTapPercent(row.baselineTaps, row.baselineOrders),
          conversionsPerTapPercent(row.recentTaps, row.recentOrders),
        ]),
      });
      const status: ShopOrdersWatchStatus =
        result.status === 'sent'
          ? 'sent'
          : result.status === 'skipped_duplicate' ||
              result.status === 'skipped_not_configured'
            ? 'skipped'
            : 'failed';
      if (status === 'failed') {
        this.logger.warn(`shop_orders_watch not sent (${result.status})`);
      }
      return { status, judged, flagged: flagged.length };
    } catch (error) {
      this.logger.error(
        'Shop orders watch failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return { status: 'failed', judged: 0, flagged: 0 };
    }
  }

  /**
   * Successful taps per programme in the two windows, or why there are none
   * to judge: recording does not reach back before the 14 days, or the hinted
   * read was refused (the index is missing).
   */
  private async readTaps(
    windows: ShopOrdersWatchWindows,
  ): Promise<ProgrammeWindowSide[] | 'not_enough_history' | 'taps_unreadable'> {
    const taps = this.offerModel.db.collection(TRACKING_TAPS_COLLECTION);
    try {
      const older = await taps.findOne(
        { result: 'success', occurred_at: { $lt: windows.baselineStart } },
        {
          projection: { _id: 1 },
          hint: TRACKING_TAP_RESULT_TIME_INDEX,
          maxTimeMS: TAP_READ_MAX_MS,
        },
      );
      if (!older) return 'not_enough_history';
      const buckets = (await taps
        .aggregate(
          [
            {
              $match: {
                result: 'success',
                occurred_at: {
                  $gte: windows.baselineStart,
                  $lt: windows.recentEnd,
                },
                offer_id: { $type: 'number' },
              },
            },
            {
              $group: {
                _id: { source: '$partner', offer_id: '$offer_id' },
                baseline: {
                  $sum: {
                    $cond: [
                      { $lt: ['$occurred_at', windows.recentStart] },
                      1,
                      0,
                    ],
                  },
                },
                recent: {
                  $sum: {
                    $cond: [
                      { $gte: ['$occurred_at', windows.recentStart] },
                      1,
                      0,
                    ],
                  },
                },
              },
            },
          ],
          { hint: TRACKING_TAP_RESULT_TIME_INDEX, maxTimeMS: TAP_READ_MAX_MS },
        )
        .toArray()) as unknown as WindowBucket[];
      return buckets.map((bucket) => ({
        source: trimmedText(bucket._id?.source) || 'unknown',
        offer_id: Number(bucket._id?.offer_id),
        shop: '',
        baseline: countOf(bucket.baseline),
        recent: countOf(bucket.recent),
      }));
    } catch (error) {
      this.logger.warn(
        `shop_orders_watch taps read failed (${
          error instanceof Error ? error.name : 'unknown'
        })`,
      );
      return 'taps_unreadable';
    }
  }

  /** Partner orders per programme in the two windows, keyed like the taps. */
  private async readOrders(
    windows: ShopOrdersWatchWindows,
  ): Promise<ProgrammeWindowSide[]> {
    const buckets = (await this.conversionModel
      .aggregate([
        {
          $match: {
            ...notASyntheticPayoutFilter,
            datetime_conversion: {
              $gte: windows.baselineStart,
              $lt: windows.recentEnd,
            },
            offer_id: { $type: 'number' },
          },
        },
        {
          $group: {
            _id: {
              source: '$source',
              offer_id: '$offer_id',
              catalog_offer_source: '$catalog_offer_source',
              catalog_offer_id: '$catalog_offer_id',
            },
            baseline: {
              $sum: {
                $cond: [
                  { $lt: ['$datetime_conversion', windows.recentStart] },
                  1,
                  0,
                ],
              },
            },
            recent: {
              $sum: {
                $cond: [
                  { $gte: ['$datetime_conversion', windows.recentStart] },
                  1,
                  0,
                ],
              },
            },
            offer_name: { $max: '$offer_name' },
          },
        },
      ])
      .exec()) as WindowBucket[];
    const rows: ProgrammeWindowSide[] = [];
    for (const bucket of buckets) {
      const programme = conversionProgramme(bucket._id ?? {});
      if (!programme) continue;
      rows.push({
        ...programme,
        shop: trimmedText(bucket.offer_name),
        baseline: countOf(bucket.baseline),
        recent: countOf(bucket.recent),
      });
    }
    return rows;
  }

  /** Shop names for the programmes, in one query (as the weekly report reads them). */
  private async offerNames(
    rows: readonly ProgrammeWatchCounts[],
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
      .find({ offer_id: { $in: ids } })
      .select('offer_id source offer_name offer_name_display')
      .lean()
      .exec()) as unknown as OfferName[];
    for (const offer of offers) {
      const name =
        trimmedText(offer.offer_name_display) || trimmedText(offer.offer_name);
      const source = trimmedText(offer.source) || 'involve';
      if (name) names.set(`${source}:${Number(offer.offer_id)}`, name);
    }
    return names;
  }
}
