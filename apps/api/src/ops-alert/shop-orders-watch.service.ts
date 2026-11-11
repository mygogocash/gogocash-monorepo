import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import { partnerLabel } from 'src/admin/brand-pages/brand-page.util';
import { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';
import { TRACKING_TAP_RESULT_TIME_INDEX } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { notASyntheticPayoutFilter } from 'src/withdraw/synthetic-payout-conversion';
import { TRACKING_TAPS_COLLECTION } from './failed-taps.reader';
import { OpsAlertService } from './ops-alert.service';
import type {
  ShopOrdersWatchRunMode,
  ShopOrdersWatchRunStatus,
  ShopOrdersWatchTapReadReason,
} from './schemas/shop-orders-watch-run.schema';
import {
  SHOP_ORDERS_WATCH_MAX_TABLE_ROWS,
  mergeProgrammeWindows,
  shopOrdersNearMiss,
  shopOrdersVerdict,
  shopOrdersWatchMode,
  shopOrdersWatchPeriod,
  shopOrdersWatchWindows,
  type ProgrammeWatchCounts,
  type ProgrammeWindowSide,
  type ShopOrdersWatchWindows,
} from './shop-orders-watch';
import {
  ShopOrdersWatchRunsService,
  type ShopOrdersWatchJudgedRow,
} from './shop-orders-watch-runs.service';
import {
  conversionProgramme,
  conversionsPerTapPercent,
} from './taps-vs-conversions-weekly';

/** Bounds each read (taps, orders, shop names), so a slow one fails the run instead of holding it. */
const TAP_READ_MAX_MS = 60_000;
/** Server error codes this watch classifies a failed tap read by: BadValue (2) as a missing index, MaxTimeMSExpired (50) as a timeout. */
const MONGO_BAD_VALUE = 2;
const MONGO_MAX_TIME_MS_EXPIRED = 50;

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
  | 'nothing_judged'
  | 'dry_run'
  | 'sent'
  | 'skipped'
  | 'failed';

export interface ShopOrdersWatchResult {
  readonly status: ShopOrdersWatchStatus;
  readonly judged: number;
  readonly flagged: number;
}

/** A judged shop: flagged, or logged as a near miss. */
type JudgedProgramme = ProgrammeWatchCounts & {
  readonly expected: number;
  readonly z: number;
  readonly dropShare: number;
};

/** What one run found, filled as it goes and saved as the run record (#3133 F2). */
interface RunFindings {
  programmes: number;
  tapReadReason?: ShopOrdersWatchTapReadReason;
  rows: ShopOrdersWatchJudgedRow[];
}

/** Largest score first; equal scores by shop name. */
function byScore(
  a: { readonly z: number; readonly shop: string },
  b: { readonly z: number; readonly shop: string },
): number {
  return b.z - a.z || a.shop.localeCompare(b.shop);
}

/** A Mongo `$sum`, as a non-negative number. */
function countOf(value: unknown): number {
  const count = Number(value);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** One log line for a shop the watch flagged or came close to: its programme, counts and scores. */
function watchedShopLine(event: string, row: JudgedProgramme): string {
  return `${event} source=${row.source} offer_id=${row.offer_id} shop=${JSON.stringify(row.shop)} recent_taps=${row.recentTaps} recent_orders=${row.recentOrders} expected=${row.expected.toFixed(2)} drop=${row.dropShare.toFixed(2)} z=${row.z.toFixed(2)}`;
}

/** The server error code of a thrown error, when it carries one. */
function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error
    ? error.code
    : undefined;
}

/** Why a tap read failed, from its server code (its message is never logged). */
function tapReadReason(code: unknown): ShopOrdersWatchTapReadReason {
  if (code === MONGO_BAD_VALUE) return 'missing_index';
  if (code === MONGO_MAX_TIME_MS_EXPIRED) return 'timeout';
  return 'other';
}

/**
 * #3133 F2: runs the daily shop orders watch (shop-orders-watch.ts) and sends
 * at most one email a Bangkok day.
 *
 * READ ONLY over the business data. Taps are read from `tracking_taps` by
 * collection name through the Offer model's connection, as the daily and weekly
 * reports do, so TrackingTapModule is not imported. Each run is saved as one
 * record for its day through ShopOrdersWatchRunsService (#3133 F2). Both tap
 * reads are hinted to `tracking_tap_result_time_v1`: without that index the
 * server refuses them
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
    private readonly runs: ShopOrdersWatchRunsService,
  ) {}

  /**
   * One run. The switch is checked here as well as in the cron, so no other
   * caller can send while it is off. Both modes save the run for its Bangkok
   * day (#3133 F2); `off` saves nothing. Never throws for a valid `now` (an
   * invalid date rejects before anything is read, sent or saved); the run
   * record's save never throws.
   */
  async run(now: Date = new Date()): Promise<ShopOrdersWatchResult> {
    const mode = shopOrdersWatchMode();
    if (mode === 'off') return { status: 'disabled', judged: 0, flagged: 0 };
    const windows = shopOrdersWatchWindows(now);
    const findings: RunFindings = { programmes: 0, rows: [] };
    const result = await this.judgeAndSend(mode, windows, now, findings);
    // Saved after the result and the email are decided, so a failed save
    // cannot change either.
    await this.runs.save({
      ranAt: now,
      mode,
      status: result.status,
      tapReadReason: findings.tapReadReason,
      windows,
      programmes: findings.programmes,
      rows: findings.rows,
    });
    return result;
  }

  /**
   * The judging and the send. Fills `findings` as it goes, so a run that fails
   * late still records what it had judged. Never throws.
   */
  private async judgeAndSend(
    mode: ShopOrdersWatchRunMode,
    windows: ShopOrdersWatchWindows,
    now: Date,
    findings: RunFindings,
  ): Promise<
    ShopOrdersWatchResult & { readonly status: ShopOrdersWatchRunStatus }
  > {
    try {
      const taps = await this.readTaps(windows, findings);
      if (taps === 'not_enough_history' || taps === 'taps_unreadable') {
        this.logger.warn(`shop_orders_watch mode=${mode} status=${taps}`);
        return { status: taps, judged: 0, flagged: 0 };
      }
      const orders = await this.readOrders(windows);
      const programmes = mergeProgrammeWindows(taps, orders);
      findings.programmes = programmes.length;
      const names = await this.offerNames(programmes);

      let judged = 0;
      const flagged: JudgedProgramme[] = [];
      const nearMisses: JudgedProgramme[] = [];
      const others: JudgedProgramme[] = [];
      for (const programme of programmes) {
        const verdict = shopOrdersVerdict(programme);
        if (verdict.kind === 'too_few') continue;
        judged += 1;
        const row: JudgedProgramme = {
          ...programme,
          shop:
            names.get(`${programme.source}:${programme.offer_id}`) ??
            programme.shop,
          expected: verdict.expected,
          z: verdict.z,
          dropShare: verdict.dropShare,
        };
        if (verdict.kind === 'drop') flagged.push(row);
        else if (shopOrdersNearMiss(verdict)) nearMisses.push(row);
        else others.push(row);
      }
      // Zero orders is the largest possible drop (share 1), but its score can
      // sit under MIN_Z, so it sorts first: by score alone the 30-row table
      // could cut it.
      flagged.sort(
        (a, b) =>
          Number(b.recentOrders === 0) - Number(a.recentOrders === 0) ||
          byScore(a, b),
      );
      // The run record: flagged in email order, then near misses, then the rest.
      findings.rows = [
        ...flagged.map((row) => ({ ...row, verdict: 'flagged' as const })),
        ...[...nearMisses]
          .sort(byScore)
          .map((row) => ({ ...row, verdict: 'near_miss' as const })),
        ...[...others]
          .sort(byScore)
          .map((row) => ({ ...row, verdict: 'ok' as const })),
      ];
      this.logger.log(
        `shop_orders_watch mode=${mode} programmes=${programmes.length} judged=${judged} flagged=${flagged.length}`,
      );
      if (programmes.length > 0 && judged === 0) {
        this.logger.warn(
          `shop_orders_watch mode=${mode} status=nothing_judged programmes=${programmes.length}`,
        );
        return { status: 'nothing_judged', judged: 0, flagged: 0 };
      }
      // Both modes log every flagged shop and near miss: counts and names only.
      for (const row of flagged) {
        this.logger.log(watchedShopLine('shop_orders_watch_flagged', row));
      }
      for (const row of nearMisses) {
        this.logger.log(watchedShopLine('shop_orders_watch_near_miss', row));
      }
      if (flagged.length === 0) return { status: 'noop', judged, flagged: 0 };
      if (mode === 'dry-run') {
        return { status: 'dry_run', judged, flagged: flagged.length };
      }

      const listed = flagged.slice(0, SHOP_ORDERS_WATCH_MAX_TABLE_ROWS);
      const result = await this.opsAlerts.dispatch({
        event: 'ops.tracking.shop_orders_drop',
        // One email per Bangkok day: a second tick or a manual re-run is a
        // ledger duplicate.
        occurrenceId: `shop-orders-drop:${bangkokDayKey(now)}`,
        batchSize: flagged.length,
        vars: {
          week: shopOrdersWatchPeriod(windows),
          // Every flagged shop, listed or not: the subject counts them all.
          count: String(flagged.length),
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
      const status: ShopOrdersWatchRunStatus =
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
    findings: RunFindings,
  ): Promise<ProgrammeWindowSide[] | 'not_enough_history' | 'taps_unreadable'> {
    const taps = this.offerModel.db.collection(TRACKING_TAPS_COLLECTION);
    try {
      const older = await taps.findOne(
        {
          result: 'success',
          occurred_at: mongoose.trusted({ $lt: windows.baselineStart }),
        },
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
                occurred_at: mongoose.trusted({
                  $gte: windows.baselineStart,
                  $lt: windows.recentEnd,
                }),
                offer_id: mongoose.trusted({ $type: 'number' }),
              },
            },
            {
              $group: {
                _id: { source: '$partner', offer_id: '$offer_id' },
                baseline: mongoose.trusted({
                  $sum: {
                    $cond: [
                      { $lt: ['$occurred_at', windows.recentStart] },
                      1,
                      0,
                    ],
                  },
                }),
                recent: mongoose.trusted({
                  $sum: {
                    $cond: [
                      { $gte: ['$occurred_at', windows.recentStart] },
                      1,
                      0,
                    ],
                  },
                }),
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
      const code = errorCode(error);
      const reason = tapReadReason(code);
      findings.tapReadReason = reason;
      const name = error instanceof Error ? error.name : 'unknown';
      this.logger.warn(
        `shop_orders_watch taps read failed reason=${reason} code=${String(code ?? 'none')} name=${name}`,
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
            datetime_conversion: mongoose.trusted({
              $gte: windows.baselineStart,
              $lt: windows.recentEnd,
            }),
            offer_id: mongoose.trusted({ $type: 'number' }),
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
            baseline: mongoose.trusted({
              $sum: {
                $cond: [
                  { $lt: ['$datetime_conversion', windows.recentStart] },
                  1,
                  0,
                ],
              },
            }),
            recent: mongoose.trusted({
              $sum: {
                $cond: [
                  { $gte: ['$datetime_conversion', windows.recentStart] },
                  1,
                  0,
                ],
              },
            }),
            offer_name: mongoose.trusted({ $max: '$offer_name' }),
          },
        },
      ])
      .option({ maxTimeMS: TAP_READ_MAX_MS })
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
      .find({ offer_id: mongoose.trusted({ $in: ids }) })
      .select('offer_id source offer_name offer_name_display')
      .lean()
      .maxTimeMS(TAP_READ_MAX_MS)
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
