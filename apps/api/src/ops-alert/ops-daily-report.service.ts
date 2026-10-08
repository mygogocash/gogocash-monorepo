import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  affiliateNetworkIdForSource,
  affiliateNetworkName,
} from 'src/admin/commission-management/affiliate-networks';
import {
  multiLinkBrands,
  type MultiLinkCandidate,
} from 'src/affiliate/multi-link-brands';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { MISSION_ORDER_COLLECTION } from 'src/offer/schemas/missing-order.schema';
import {
  Offer,
  OfferDocument,
  type OfferSource,
} from 'src/offer/schemas/offer.schema';
import { TRACKING_TAP_DROP_COUNTS_COLLECTION } from 'src/tracking-tap/schemas/tracking-tap-drop-count.schema';
import {
  FAILED_TAPS_READER,
  type FailedTapsReader,
  type FailedTapsReport,
} from './failed-taps.reader';
import {
  DAILY_REPORT_COULD_NOT_READ as COULD_NOT_READ,
  DAILY_REPORT_NOT_AVAILABLE as NOT_AVAILABLE_YET,
  type OpsAlertVars,
} from './ops-alert-event.catalog';
import { OpsAlertService } from './ops-alert.service';
import { bangkokDayKey } from './partner-order-notice';
import {
  PartnerOrderNoticeService,
  type PartnerNoticeDailyTotal,
} from './partner-order-notice.service';

/**
 * Rows listed in the email. The counts above the table are never trimmed.
 * The catalog copy says "the first 60 rows"; change both together.
 */
const MAX_TABLE_ROWS = 60;

/** Bangkok is UTC+7 all year (no daylight saving). */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const PARTNER_SOURCES: OfferSource[] = ['involve', 'optimise', 'accesstrade'];

/** Refresh failure codes (#2834) in words the reader can act on. */
const REFRESH_REASON: Readonly<Record<string, string>> = {
  provider_not_configured: 'Failed: the partner connection is not set up',
  provider_no_confirmed_commercial_data:
    'Failed: the partner sent no rate for this link',
  provider_request_failed: 'Failed: the partner did not answer',
  save_failed: 'Failed: the new rate could not be saved',
};

export interface ClaimShop {
  readonly shop: string;
  readonly source: string;
  readonly count: number;
  readonly oldest?: Date;
}

export interface ClaimsSection {
  readonly total: number;
  readonly oldest?: Date;
  readonly shops: readonly ClaimShop[];
}

export type RefreshResult = 'refreshed' | 'failed' | 'not_run';

export interface RefreshRow {
  readonly linkId: string;
  readonly shop: string;
  readonly source: string;
  readonly country: string;
  readonly result: RefreshResult;
  readonly code?: string;
}

export interface RefreshSection {
  /** Shop-and-country pairs with more than one live partner link. */
  readonly pairs: number;
  readonly rows: readonly RefreshRow[];
}

export interface OpsDailyReportInput {
  /** `null` when the section could not be read. */
  readonly claims: ClaimsSection | null;
  readonly refresh: RefreshSection | null;
  readonly failedTaps: FailedTapsReport | null;
  /** #3133 C1 — Involve notice totals for yesterday. */
  readonly involveNotices: PartnerNoticeDailyTotal | null;
  /** #3109 — queue-full drop count for yesterday; null when unread. */
  readonly droppedTaps?: number | null;
}

interface ClaimGroupRow {
  _id: unknown;
  count: number;
  oldest?: Date | null;
  snapshotName?: string | null;
  snapshotSource?: string | null;
  offerName?: string | null;
  offerSource?: string | null;
}

interface RefreshCandidate extends MultiLinkCandidate {
  partner_last_synced_at?: Date | null;
  partner_last_sync_state?: string | null;
  partner_last_sync_error?: string | null;
}

/** dd-MM-yyyy (HH:mm) on the Bangkok clock, the shape every ops alert uses. */
function bangkokStamp(value?: Date | null): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return '';
  const b = new Date(value.getTime() + BANGKOK_OFFSET_MS);
  const two = (n: number) => String(n).padStart(2, '0');
  return (
    `${two(b.getUTCDate())}-${two(b.getUTCMonth() + 1)}-${b.getUTCFullYear()} ` +
    `(${two(b.getUTCHours())}:${two(b.getUTCMinutes())})`
  );
}

/** Today and yesterday as Bangkok calendar days, in UTC instants. */
export function bangkokDayWindow(now: Date): {
  day: string;
  todayStart: Date;
  yesterdayStart: Date;
  yesterdayLabel: string;
} {
  const shifted = now.getTime() + BANGKOK_OFFSET_MS;
  const todayStart = new Date(
    shifted - (((shifted % DAY_MS) + DAY_MS) % DAY_MS) - BANGKOK_OFFSET_MS,
  );
  const yesterdayStart = new Date(todayStart.getTime() - DAY_MS);
  return {
    day: bangkokStamp(todayStart).split(' ')[0],
    todayStart,
    yesterdayStart,
    yesterdayLabel: bangkokStamp(yesterdayStart).split(' ')[0],
  };
}

function partnerName(source?: string | null): string {
  const s = String(source ?? '').trim();
  return s ? affiliateNetworkName(affiliateNetworkIdForSource(s)) : '—';
}

function refreshResultText(row: RefreshRow): string {
  if (row.result === 'refreshed') return 'Refreshed';
  if (row.result === 'not_run') return 'Not refreshed today';
  return REFRESH_REASON[row.code ?? ''] ?? 'Failed: reason not recorded';
}

const RESULT_ORDER: Record<RefreshResult, number> = {
  failed: 0,
  not_run: 1,
  refreshed: 2,
};

/**
 * Pure: turns the three sections into the catalog vars and one table.
 * Exported so the email content is testable without Mongo.
 */
export function buildOpsDailyReport(input: OpsDailyReportInput): {
  vars: OpsAlertVars;
  table: string[][];
} {
  const table: string[][] = [];
  const vars: Record<string, string> = {};

  // 1. Missing-order claims still at New.
  if (input.claims) {
    vars.unsentClaims = String(input.claims.total);
    vars.unsentClaimsOldest = bangkokStamp(input.claims.oldest);
    for (const shop of input.claims.shops) {
      const oldest = bangkokStamp(shop.oldest);
      table.push([
        'Claim not sent',
        shop.shop,
        partnerName(shop.source),
        '—',
        `${shop.count} claim${shop.count === 1 ? '' : 's'}` +
          (oldest ? `, oldest ${oldest}` : ''),
      ]);
    }
  } else {
    vars.unsentClaims = COULD_NOT_READ;
  }

  // 2. The 05:00 multi-partner rate refresh.
  if (input.refresh) {
    const byLink = new Map<string, RefreshResult>();
    for (const row of input.refresh.rows) byLink.set(row.linkId, row.result);
    const count = (r: RefreshResult) =>
      [...byLink.values()].filter((v) => v === r).length;
    vars.refreshPairs = String(input.refresh.pairs);
    vars.refreshLinks = String(byLink.size);
    vars.refreshOk = String(count('refreshed'));
    vars.refreshFailed = String(count('failed'));
    vars.refreshNotRun = String(count('not_run'));
    const rows = [...input.refresh.rows].sort(
      (a, b) =>
        RESULT_ORDER[a.result] - RESULT_ORDER[b.result] ||
        a.country.localeCompare(b.country) ||
        a.shop.localeCompare(b.shop),
    );
    for (const row of rows) {
      table.push([
        'Rate refresh',
        row.shop,
        partnerName(row.source),
        row.country || '—',
        refreshResultText(row),
      ]);
    }
  } else {
    vars.refreshLinks = COULD_NOT_READ;
  }

  // 3. Yesterday's failed taps (#2873).
  if (!input.failedTaps) {
    vars.failedTaps = COULD_NOT_READ;
  } else if (!input.failedTaps.available) {
    vars.failedTaps = NOT_AVAILABLE_YET;
  } else {
    vars.failedTaps = String(input.failedTaps.total);
    for (const g of input.failedTaps.groups) {
      table.push([
        'Failed taps',
        g.shop,
        partnerName(g.source),
        g.country || '—',
        `${g.failed} failed` +
          (g.topReason ? `, most often: ${g.topReason}` : ''),
      ]);
    }
  }

  // 4. #3109 — taps dropped when the write queue was saturated.
  if (input.droppedTaps === null) {
    vars.droppedTaps = COULD_NOT_READ;
  } else if (typeof input.droppedTaps === 'number') {
    vars.droppedTaps = String(input.droppedTaps);
  }

  // 5. Involve notice outcomes yesterday (#3133 C1).
  if (!input.involveNotices) {
    vars.involveNotices = COULD_NOT_READ;
  } else {
    vars.involveNotices = String(input.involveNotices.total);
    vars.involveNoticesSaved = String(input.involveNotices.saved);
    vars.involveNoticesHeld = String(input.involveNotices.held);
    vars.involveNoticesDropped = String(input.involveNotices.dropped);
    vars.involveNoticesSaveFailed = String(input.involveNotices.save_failed);
  }

  if (table.length > MAX_TABLE_ROWS) {
    vars.overflowCount = String(table.length - MAX_TABLE_ROWS);
  }
  return { vars, table: table.slice(0, MAX_TABLE_ROWS) };
}

/**
 * The 06:00 daily ops report (#2878). REPORT ONLY: it reads missing-order
 * claims, offers and tap records, and writes nothing but the delivery ledger
 * row `OpsAlertService` keeps for every alert.
 *
 * PDPA: counts and shop names only. No member id, name, email or phone is read
 * into the email, the same rule as the stuck-mint alert.
 *
 * Each section is read on its own: one failing query prints "Could not be
 * read" in its place and the others still go out.
 */
@Injectable()
export class OpsDailyReportService {
  private readonly logger = new Logger(OpsDailyReportService.name);

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    private readonly opsAlerts: OpsAlertService,
    @Inject(FAILED_TAPS_READER) private readonly taps: FailedTapsReader,
    private readonly partnerNotices: PartnerOrderNoticeService,
  ) {}

  async sendDailyReport(
    now: Date = new Date(),
  ): Promise<{ status: 'sent' | 'skipped' | 'failed' }> {
    const window = bangkokDayWindow(now);
    const yesterdayKey = bangkokDayKey(window.yesterdayStart);
    const [claims, refresh, failedTaps, droppedTaps, involveNotices] =
      await Promise.all([
        this.section('unsent claims', () => this.readUnsentClaims()),
        this.section('multi-partner refresh', () =>
          this.readRefresh(window.todayStart),
        ),
        this.section('failed taps', () =>
          this.taps.failedTaps({
            from: window.yesterdayStart,
            to: window.todayStart,
          }),
        ),
        // #3109 — collection-name read (same pattern as failed taps / claims).
        // Do not import TrackingTapModule: OpsAlertModule must stay free of
        // TrackingTapModel so its wiring specs can compile without a live DB.
        this.section('dropped taps', () =>
          this.readDroppedTaps(window.yesterdayStart),
        ),
        this.section('involve notices', () =>
          this.partnerNotices.dailyTotals('involve', yesterdayKey, now),
        ),
      ]);

    const { vars, table } = buildOpsDailyReport({
      claims,
      refresh,
      failedTaps,
      droppedTaps,
      involveNotices,
    });
    // Sent every day, including a quiet one: the report arriving is how the
    // team knows the worker and the 05:00 refresh are alive.
    const result = await this.opsAlerts.dispatch({
      event: 'ops.daily.report',
      occurrenceId: `ops-daily-report:${window.day}`,
      vars,
      table,
      batchSize: table.length,
    });
    if (result.status === 'sent') return { status: 'sent' };
    if (result.status === 'skipped_duplicate') return { status: 'skipped' };
    this.logger.warn(`Daily ops report not sent (${result.status}).`);
    return { status: 'failed' };
  }

  private async section<T>(
    name: string,
    read: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      this.logger.error(
        `Daily ops report: ${name} could not be read.`,
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }

  /**
   * #3109 — durable counter of taps dropped when the write queue was full.
   * Keys match TrackingTapService's Bangkok-day `day` field (YYYY-MM-DD).
   */
  private async readDroppedTaps(yesterdayStart: Date): Promise<number> {
    const day = new Date(yesterdayStart.getTime() + BANGKOK_OFFSET_MS)
      .toISOString()
      .slice(0, 10);
    const row = await this.offerModel.db
      .collection<{ day: string; count: number }>(
        TRACKING_TAP_DROP_COUNTS_COLLECTION,
      )
      .findOne({ day });
    const count = Number(row?.count);
    return Number.isFinite(count) && count > 0 ? count : 0;
  }

  /** Claims at New (`pending`), grouped per shop. Never a member field. */
  private async readUnsentClaims(): Promise<ClaimsSection> {
    const rows = (await this.offerModel.db
      .collection(MISSION_ORDER_COLLECTION)
      .aggregate([
        { $match: { status: 'pending' } },
        {
          $group: {
            _id: '$offer_id',
            count: { $sum: 1 },
            oldest: { $min: '$createdAt' },
            snapshotName: { $first: '$offer_snapshot.name' },
            snapshotSource: { $first: '$offer_snapshot.source' },
          },
        },
        {
          $lookup: {
            from: this.offerModel.collection.name,
            localField: '_id',
            foreignField: '_id',
            as: 'offer',
          },
        },
        {
          $project: {
            count: 1,
            oldest: 1,
            snapshotName: 1,
            snapshotSource: 1,
            offerName: {
              $ifNull: [
                { $arrayElemAt: ['$offer.offer_name_display', 0] },
                { $arrayElemAt: ['$offer.offer_name', 0] },
              ],
            },
            offerSource: { $arrayElemAt: ['$offer.source', 0] },
          },
        },
        { $sort: { count: -1, oldest: 1 } },
      ])
      .toArray()) as unknown as ClaimGroupRow[];

    const shops: ClaimShop[] = rows.map((r) => ({
      shop:
        String(r.snapshotName || r.offerName || '').trim() || 'Unknown shop',
      source: String(r.snapshotSource || r.offerSource || ''),
      count: r.count,
      oldest: r.oldest ?? undefined,
    }));
    const oldest = shops
      .map((s) => s.oldest)
      .filter((d): d is Date => d instanceof Date)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    return {
      total: shops.reduce((sum, s) => sum + s.count, 0),
      oldest,
      shops,
    };
  }

  /**
   * Reads what the 05:00 refresh (#2834) saved on each link. A link whose last
   * sync is older than today's Bangkok midnight was not refreshed today.
   */
  private async readRefresh(todayStart: Date): Promise<RefreshSection> {
    const offers = (await this.offerModel
      .find({ ...ACTIVE_OFFER_FILTER, source: { $in: PARTNER_SOURCES } })
      .select(
        'source offer_id offer_name offer_name_display merchant_domains ' +
          'countries_iso countries disabled status partner_availability ' +
          'partner_last_synced_at partner_last_sync_state partner_last_sync_error',
      )
      .lean()
      .exec()) as unknown as RefreshCandidate[];

    const brands = multiLinkBrands(offers);
    const rows: RefreshRow[] = brands.flatMap((brand) =>
      (brand.offers as RefreshCandidate[]).map((link) => {
        const syncedAt = link.partner_last_synced_at;
        const today =
          syncedAt instanceof Date &&
          syncedAt.getTime() >= todayStart.getTime();
        const result: RefreshResult = !today
          ? 'not_run'
          : link.partner_last_sync_state === 'failed'
            ? 'failed'
            : 'refreshed';
        return {
          linkId: String(link._id),
          shop: String(link.offer_name_display || link.offer_name || '').trim(),
          source: String(link.source ?? ''),
          country: brand.country,
          result,
          ...(result === 'failed'
            ? { code: String(link.partner_last_sync_error ?? '') }
            : {}),
        };
      }),
    );
    return { pairs: brands.length, rows };
  }
}
