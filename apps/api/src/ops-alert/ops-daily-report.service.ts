import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { PosthogPersonDeletionPort } from 'src/analytics/posthog-person-deletion.port';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  canonicalConversionStatus,
} from 'src/common/conversion-status';
import { isPartnerPaidConversion } from 'src/common/partner-paid';
import { partnerLabel } from 'src/admin/brand-pages/brand-page.util';
import {
  partnerRecordSyncMode,
  type PartnerRecordSyncMode,
} from 'src/admin/missing-orders/missing-order-partner-record.sync';
import {
  MULTI_LINK_PARTNER_SOURCES,
  multiLinkBrands,
  type MultiLinkCandidate,
} from 'src/affiliate/multi-link-brands';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import {
  missingOrderDeadlineAlertPurchaseRange,
  missingOrderNoAnswerFilter,
  missingOrderPartnerDeadline,
} from 'src/offer/missing-order-claim-window';
import { MISSION_ORDER_COLLECTION } from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';
import {
  PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS,
  memberPurchasePointsOwedFilter,
  purchaseAwardWindow,
  purchasePayoutRepairMode,
  type PurchasePayoutRepairMode,
} from 'src/point/purchase-payout-repair';
import {
  FAILED_TAPS_READER,
  type FailedTapsReader,
  type FailedTapsReport,
} from './failed-taps.reader';
import {
  DAILY_REPORT_COULD_NOT_READ as COULD_NOT_READ,
  DAILY_REPORT_NOT_AVAILABLE as NOT_AVAILABLE_YET,
  DAILY_REPORT_PARTNER_RECORD_SYNC,
  DAILY_REPORT_POINTS_JOB,
  type OpsAlertVars,
} from './ops-alert-event.catalog';
import { OpsAlertService } from './ops-alert.service';
import { INVOLVE_NOTICE_PARTNER } from './partner-order-notice';
import {
  PartnerOrderNoticeService,
  type AwaitingPullNotices,
  type PartnerNoticeTotals,
} from './partner-order-notice.service';

/**
 * Rows listed in the email. The counts above the table are never trimmed.
 * The catalog copy says "the first 60 rows"; change both together.
 */
const MAX_TABLE_ROWS = 60;

/** Bangkok is UTC+7 all year (no daylight saving). */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * #3100: how long a purchase must have been approved before it counts as overdue
 * for its points. The nightly points job runs at midnight and this report at
 * 06:00 Bangkok, so two days gives every counted purchase at least one full
 * nightly pass, with room for the 12-hourly conversion pull.
 */
const POINTS_OWED_GRACE_DAYS = 2;
/** #3100: a slow owed-points count degrades to "Could not be read" instead of stalling the report. */
const POINTS_OWED_MAX_TIME_MS = 20_000;
/** #3107 D36: a slow order read degrades to "Could not be read" instead of stalling the report. */
const AWAITING_PULL_MAX_TIME_MS = 20_000;
/**
 * #3107 D36: what the confirmed check reads on each order a waiting postback
 * names. The status and the partner stamps only, never a member field.
 */
const AWAITING_PULL_FIELDS = {
  _id: 0,
  conversion_id: 1,
  source: 1,
  conversion_status: 1,
  partner_status: 1,
  partner_paid_at: 1,
  partner_approved_at: 1,
};

/**
 * What the brand page's country and liveness rules read (`multiLinkBrands`),
 * plus what the 05:00 refresh writes on each link. The same field set as the
 * post-release partner sync check, which reads the same links.
 */
const REFRESH_FIELDS = [
  '_id',
  'brand_id',
  'source',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'countries',
  'countries_iso',
  'is_global',
  'disabled',
  'status',
  'partner_availability',
  'cashback_allowed',
  'partner_last_synced_at',
  'partner_last_sync_state',
  'partner_last_sync_error',
  'updatedAt',
].join(' ');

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

/**
 * #3115 — claims still at New whose partner deadline (Involve: 90 days after
 * the purchase) is at most `MISSING_ORDER_DEADLINE_ALERT_DAYS` away, per shop.
 */
export interface ClaimDueShop {
  readonly shop: string;
  readonly source: string;
  readonly count: number;
  /** The nearest partner deadline among this shop's claims. */
  readonly firstDeadline?: Date;
}

export interface ClaimsDueSection {
  readonly total: number;
  readonly firstDeadline?: Date;
  readonly shops: readonly ClaimDueShop[];
}

/**
 * #3115 (D27): claims sent to the partner 30 or more days ago that still have
 * no partner record, per shop.
 */
export interface ClaimNoAnswerShop {
  readonly shop: string;
  readonly source: string;
  readonly count: number;
  /** When the oldest of this shop's claims was sent to the partner. */
  readonly oldestSent?: Date;
}

export interface ClaimsNoAnswerSection {
  readonly total: number;
  readonly oldestSent?: Date;
  readonly shops: readonly ClaimNoAnswerShop[];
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
  /** #3115. Optional so a caller that predates it reads as "not handed". */
  readonly claimsDue?: ClaimsDueSection | null;
  /** #3115 (D27). Optional so a caller that predates it reads as "not handed". */
  readonly claimsNoAnswer?: ClaimsNoAnswerSection | null;
  /** #3115: how the partner-record sync runs; absent when not handed. */
  readonly partnerRecordSync?: PartnerRecordSyncMode;
  readonly refresh: RefreshSection | null;
  readonly failedTaps: FailedTapsReport | null;
  /**
   * #3109 — taps not recorded yesterday because the tap writer was saturated.
   * `null` when it could not be read; absent when not asked.
   */
  readonly droppedTaps?: number | null;
  /**
   * #3133 C1 — yesterday's Involve order notices by outcome. Optional so a
   * caller that predates it reads as "not handed".
   */
  readonly involveNotices?: PartnerNoticeTotals | null;
  /**
   * #3107 D36 — yesterday's Involve postbacks that waited for the daily pull.
   * Optional so a caller that predates it reads as "not handed"; `null` when
   * the notice log could not be read.
   */
  readonly awaitingPull?: AwaitingPullSection | null;
  /**
   * #3100: approved member purchases still without their GGQ points. Optional
   * so a caller that predates it reads as "not handed"; `null` when unreadable.
   */
  readonly pointsOwed?: PointsOwedSection | null;
  /**
   * #6645: erased members whose analytics deletion is waiting, or closed
   * without proof, or failed. Optional so a caller that predates it reads as
   * "not handed"; `null` when the queue could not be read.
   */
  readonly privacyDeletions?: PrivacyDeletionsSection | null;
}

/**
 * #6645: the privacy-deletion queue in counts and one age. The drain is run by
 * hand, so this report is the signal that rows are waiting. Never an id, a
 * hash, an error text or a token.
 */
export interface PrivacyDeletionsSection {
  /** Rows still waiting (`pending` or `leased`). */
  readonly waiting: number;
  /** Whole days since the oldest waiting row was requested; null when none. */
  readonly oldestDays: number | null;
  /** Waiting rows requested more than 14 days ago (the operating document's limit). */
  readonly olderThan14Days: number;
  readonly withErrors: number;
  /** Waiting rows whose deletion was not yet asked of the provider. */
  readonly notAsked: number;
  /** Waiting rows with no usable request date: their age is unknown. */
  readonly withoutRequestedAt: number;
  readonly noPersonFound: number;
  readonly personAbsentEventsUnverified: number;
  /** Closed with no check: closed before checks existed, or by a tombstone. */
  readonly unchecked: number;
  readonly failed: number;
  /** Rows with a status this code does not know. */
  readonly other: number;
}

/** #3100: the owed-points counts and the mode the nightly points job runs in. */
export interface PointsOwedSection {
  /** Approved more than `POINTS_OWED_GRACE_DAYS` ago, still without points. */
  readonly overdue: number;
  /** Of those, the ones outside the nightly job's 90-day reach. */
  readonly tooOld: number;
  readonly job: PurchasePayoutRepairMode;
}

/**
 * #3107 D36: yesterday's Involve postbacks that waited for the daily pull, the
 * distinct orders they name, and how many of those orders the re-read has
 * confirmed since (`null` when that read failed).
 */
export interface AwaitingPullSection {
  readonly postbacks: number;
  readonly orders: number;
  readonly confirmed: number | null;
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

interface ClaimDueGroupRow {
  _id: unknown;
  count: number;
  firstPurchase?: Date | null;
  snapshotName?: string | null;
  snapshotSource?: string | null;
  offerName?: string | null;
  offerSource?: string | null;
}

interface ClaimNoAnswerGroupRow {
  _id: unknown;
  count: number;
  oldestSent?: Date | null;
  snapshotName?: string | null;
  snapshotSource?: string | null;
  offerName?: string | null;
  offerSource?: string | null;
}

interface RefreshCandidate extends MultiLinkCandidate {
  partner_last_synced_at?: Date | null;
  partner_last_sync_state?: string | null;
  partner_last_sync_error?: string | null;
  updatedAt?: Date | null;
}

function isOnOrAfter(value: unknown, start: Date): boolean {
  return value instanceof Date && value.getTime() >= start.getTime();
}

/**
 * How today's 05:00 refresh left one link. The refresh stamps
 * `partner_last_synced_at` on SUCCESS only (#2881); a failure saves its state
 * and code and nothing else, so a failure is dated by `updatedAt`, the same
 * rule the post-release partner sync check uses. Anything else was not
 * refreshed today.
 */
function refreshResultOf(
  link: RefreshCandidate,
  todayStart: Date,
): RefreshResult {
  if (
    link.partner_last_sync_state === 'succeeded' &&
    isOnOrAfter(link.partner_last_synced_at, todayStart)
  ) {
    return 'refreshed';
  }
  if (
    link.partner_last_sync_state === 'failed' &&
    isOnOrAfter(link.updatedAt, todayStart)
  ) {
    return 'failed';
  }
  return 'not_run';
}

/**
 * #3107 D36: true when the re-read has confirmed what a waiting postback said.
 * The order must read approved now, and either carry Involve's paid signal or
 * have been moved into approved at or after the order's latest waiting
 * postback. Only an ingest stamps `partner_approved_at`, and while D36 is on a
 * postback cannot approve an order we store, so a stamp that late is the
 * pull's. A `paid` word for an order approved earlier therefore counts only
 * once the paid signal is recorded. Known limits, both read as not confirmed:
 * an order re-approved after a rejection keeps its first approval time, and a
 * pre-v2 row approved by its first v2 write has none (see `recordApprovedTime`).
 */
function confirmedSincePostback(
  row: Record<string, unknown>,
  latestAt: Date,
): boolean {
  if (
    canonicalConversionStatus(row.conversion_status) !==
    CANONICAL_APPROVED_CONVERSION_STATUS
  ) {
    return false;
  }
  if (isPartnerPaidConversion(row)) return true;
  const approvedAt = row.partner_approved_at;
  return (
    approvedAt instanceof Date && approvedAt.getTime() >= latestAt.getTime()
  );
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

/** dd-MM-yyyy on the Bangkok clock. */
function bangkokDay(value?: Date | null): string {
  return bangkokStamp(value).split(' ')[0] ?? '';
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

/** The brand page's partner names; an unknown source prints as itself. */
function partnerName(source?: string | null): string {
  const s = String(source ?? '').trim();
  return s ? partnerLabel(s) : '—';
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

  // 1b. #3115 — of those, the ones the partner refuses within the alert days.
  if (input.claimsDue) {
    vars.claimsDueSoon = String(input.claimsDue.total);
    vars.claimsDueFirst = bangkokDay(input.claimsDue.firstDeadline);
    for (const shop of input.claimsDue.shops) {
      const first = bangkokDay(shop.firstDeadline);
      table.push([
        'Claim deadline',
        shop.shop,
        partnerName(shop.source),
        '—',
        `${shop.count} claim${shop.count === 1 ? '' : 's'} due` +
          (first ? `, first deadline ${first}` : ''),
      ]);
    }
  } else if (input.claimsDue === null) {
    vars.claimsDueSoon = COULD_NOT_READ;
  }

  // 1c. #3115 (D27): claims sent to the partner 30 or more days ago that
  // still have no partner record.
  if (input.claimsNoAnswer) {
    vars.claimsNoAnswer = String(input.claimsNoAnswer.total);
    vars.claimsNoAnswerOldest = bangkokDay(input.claimsNoAnswer.oldestSent);
    for (const shop of input.claimsNoAnswer.shops) {
      const oldest = bangkokDay(shop.oldestSent);
      table.push([
        'No partner answer',
        shop.shop,
        partnerName(shop.source),
        '—',
        `${shop.count} claim${shop.count === 1 ? '' : 's'}` +
          (oldest ? `, oldest sent ${oldest}` : ''),
      ]);
    }
  } else if (input.claimsNoAnswer === null) {
    vars.claimsNoAnswer = COULD_NOT_READ;
  }
  if (input.partnerRecordSync) {
    vars.partnerRecordSync =
      DAILY_REPORT_PARTNER_RECORD_SYNC[input.partnerRecordSync];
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

  // 4. #3109 — taps the writer dropped yesterday (a count, never a member).
  if (input.droppedTaps === null) {
    vars.droppedTaps = COULD_NOT_READ;
  } else if (typeof input.droppedTaps === 'number') {
    vars.droppedTaps = String(input.droppedTaps);
  }

  // 5. Yesterday's Involve order notices (#3133 C1). Counts only.
  if (input.involveNotices) {
    vars.involveNotices = String(input.involveNotices.total);
    vars.involveNoticesSaved = String(input.involveNotices.saved);
    vars.involveNoticesHeld = String(input.involveNotices.held);
    vars.involveNoticesDropped = String(input.involveNotices.dropped);
    vars.involveNoticesSaveFailed = String(input.involveNotices.save_failed);
  } else if (input.involveNotices === null) {
    vars.involveNotices = COULD_NOT_READ;
  }

  // 5b. #3107 D36: yesterday's Involve postbacks that waited for the daily
  // pull, the orders they name, and how many of those the re-read has
  // confirmed since. Counts only; never a row in the table.
  if (input.awaitingPull) {
    vars.postbacksAwaitingPull = String(input.awaitingPull.postbacks);
    vars.postbacksAwaitingPullOrders = String(input.awaitingPull.orders);
    vars.postbacksAwaitingPullConfirmed =
      input.awaitingPull.confirmed === null
        ? COULD_NOT_READ
        : String(input.awaitingPull.confirmed);
  } else if (input.awaitingPull === null) {
    vars.postbacksAwaitingPull = COULD_NOT_READ;
  }

  // 6. #3100: approved member purchases still without their GGQ points.
  // Counts and the job's mode only; never a row in the table.
  if (input.pointsOwed) {
    vars.pointsOwed = String(input.pointsOwed.overdue);
    vars.pointsOwedTooOld = String(input.pointsOwed.tooOld);
    vars.pointsJob = DAILY_REPORT_POINTS_JOB[input.pointsOwed.job];
  } else if (input.pointsOwed === null) {
    vars.pointsOwed = COULD_NOT_READ;
  }

  // 7. #6645: erased members' analytics deletions that are waiting, closed
  // without proof, or failed. Counts and one age only; never a row in the
  // table. The waiting count is always given, so a quiet day reads as 0; the
  // rest only when there is something to say.
  if (input.privacyDeletions) {
    const p = input.privacyDeletions;
    vars.privacyDeletionsWaiting = String(p.waiting);
    if (p.waiting > 0) {
      if (p.oldestDays !== null) {
        vars.privacyDeletionsOldestDays = String(p.oldestDays);
      }
      vars.privacyDeletionsOver14 = String(p.olderThan14Days);
      vars.privacyDeletionsWithErrors = String(p.withErrors);
      vars.privacyDeletionsNotAsked = String(p.notAsked);
      if (p.withoutRequestedAt > 0) {
        vars.privacyDeletionsNoDate = String(p.withoutRequestedAt);
      }
    }
    if (p.noPersonFound > 0) {
      vars.privacyDeletionsNoPerson = String(p.noPersonFound);
    }
    if (p.personAbsentEventsUnverified > 0) {
      vars.privacyDeletionsEventsUnverified = String(
        p.personAbsentEventsUnverified,
      );
    }
    if (p.unchecked > 0) vars.privacyDeletionsUnchecked = String(p.unchecked);
    if (p.failed > 0) vars.privacyDeletionsFailed = String(p.failed);
    if (p.other > 0) vars.privacyDeletionsOther = String(p.other);
  } else if (input.privacyDeletions === null) {
    vars.privacyDeletionsWaiting = COULD_NOT_READ;
  }

  if (table.length > MAX_TABLE_ROWS) {
    vars.overflowCount = String(table.length - MAX_TABLE_ROWS);
  }
  return { vars, table: table.slice(0, MAX_TABLE_ROWS) };
}

/**
 * The 06:00 daily ops report (#2878). REPORT ONLY: it reads missing-order
 * claims, offers, tap records, (#3133) the order-notice log, (#3107 D36) the
 * status of each order a waiting postback names, and (#3100)
 * approved purchases still without their GGQ points, counted, never listed, and
 * (#6645) the privacy-deletion queue, counted. It
 * writes nothing but the delivery ledger row `OpsAlertService` keeps for every
 * alert.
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
    // #3133 C1 — read only: the notice totals for yesterday.
    private readonly partnerNotices: PartnerOrderNoticeService,
    // #6645 — read only: the privacy-deletion queue, in counts.
    private readonly deletions: PosthogPersonDeletionPort,
  ) {}

  async sendDailyReport(
    now: Date = new Date(),
  ): Promise<{ status: 'sent' | 'skipped' | 'failed' }> {
    const window = bangkokDayWindow(now);
    const [
      claims,
      claimsDue,
      claimsNoAnswer,
      refresh,
      failedTaps,
      droppedTaps,
      involveNotices,
      awaitingPull,
      pointsOwed,
      privacyDeletions,
    ] = await Promise.all([
      this.section('unsent claims', () => this.readUnsentClaims()),
      this.section('claims near the partner deadline', () =>
        this.readClaimsDue(now),
      ),
      this.section('claims with no partner answer', () =>
        this.readClaimsNoAnswer(now),
      ),
      this.section('multi-partner refresh', () =>
        this.readRefresh(window.todayStart),
      ),
      this.section('failed taps', () =>
        this.taps.failedTaps({
          from: window.yesterdayStart,
          to: window.todayStart,
        }),
      ),
      this.section('dropped taps', () =>
        this.taps.droppedTaps(window.yesterdayStart),
      ),
      this.section('involve notices', () =>
        this.partnerNotices.totalsBetween(
          INVOLVE_NOTICE_PARTNER,
          window.yesterdayStart,
          window.todayStart,
        ),
      ),
      this.section('postbacks awaiting the pull', () =>
        this.readAwaitingPull(window.yesterdayStart, window.todayStart),
      ),
      this.section('purchases owed points', () => this.readPointsOwed(now)),
      this.section('privacy deletions', () => this.readPrivacyDeletions(now)),
    ]);

    const { vars, table } = buildOpsDailyReport({
      claims,
      claimsDue,
      claimsNoAnswer,
      refresh,
      failedTaps,
      droppedTaps,
      involveNotices,
      awaitingPull,
      pointsOwed,
      privacyDeletions,
      partnerRecordSync: partnerRecordSyncMode(),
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
   * #3115 — claims still at New (`pending`) whose partner deadline falls
   * within the next `MISSING_ORDER_DEADLINE_ALERT_DAYS` days, grouped per
   * shop. A claim whose order the partner already reported (a linked partner
   * record) is left out: it must not be sent again. Never a member field.
   */
  private async readClaimsDue(now: Date): Promise<ClaimsDueSection> {
    const range = missingOrderDeadlineAlertPurchaseRange(now);
    const rows = (await this.offerModel.db
      .collection(MISSION_ORDER_COLLECTION)
      .aggregate([
        {
          $match: {
            status: 'pending',
            purchase_date: { $gte: range.from, $lt: range.to },
            partner_record_status: null,
          },
        },
        {
          $group: {
            _id: '$offer_id',
            count: { $sum: 1 },
            firstPurchase: { $min: '$purchase_date' },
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
            firstPurchase: 1,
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
        { $sort: { firstPurchase: 1, count: -1 } },
      ])
      .toArray()) as unknown as ClaimDueGroupRow[];

    const shops: ClaimDueShop[] = rows.map((r) => ({
      shop:
        String(r.snapshotName || r.offerName || '').trim() || 'Unknown shop',
      source: String(r.snapshotSource || r.offerSource || ''),
      count: r.count,
      firstDeadline:
        r.firstPurchase instanceof Date
          ? missingOrderPartnerDeadline(r.firstPurchase)
          : undefined,
    }));
    const firstDeadline = shops
      .map((s) => s.firstDeadline)
      .filter((d): d is Date => d instanceof Date)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    return {
      total: shops.reduce((sum, s) => sum + s.count, 0),
      firstDeadline,
      shops,
    };
  }

  /**
   * #3115 (D27): claims sent to the partner at least
   * MISSING_ORDER_PARTNER_ANSWER_DAYS ago that still have no partner record
   * (missingOrderNoAnswerFilter, the admin list's filter), grouped per shop
   * with the oldest send. Never a member field.
   */
  private async readClaimsNoAnswer(now: Date): Promise<ClaimsNoAnswerSection> {
    const rows = (await this.offerModel.db
      .collection(MISSION_ORDER_COLLECTION)
      .aggregate([
        { $match: missingOrderNoAnswerFilter(now) },
        {
          $group: {
            _id: '$offer_id',
            count: { $sum: 1 },
            oldestSent: { $min: '$partner_submitted_at' },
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
            oldestSent: 1,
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
        { $sort: { oldestSent: 1, count: -1 } },
      ])
      .toArray()) as unknown as ClaimNoAnswerGroupRow[];

    const shops: ClaimNoAnswerShop[] = rows.map((r) => ({
      shop:
        String(r.snapshotName || r.offerName || '').trim() || 'Unknown shop',
      source: String(r.snapshotSource || r.offerSource || ''),
      count: r.count,
      oldestSent: r.oldestSent ?? undefined,
    }));
    const oldestSent = shops
      .map((s) => s.oldestSent)
      .filter((d): d is Date => d instanceof Date)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    return {
      total: shops.reduce((sum, s) => sum + s.count, 0),
      oldestSent,
      shops,
    };
  }

  /**
   * Reads what the 05:00 refresh (#2834) saved on each link it owns. The links
   * are found with the refresh's own query and grouping (`multiLinkBrands`
   * over live, grouped partner links), so the report covers exactly the links
   * the job refreshes. Today starts at Bangkok midnight.
   */
  private async readRefresh(todayStart: Date): Promise<RefreshSection> {
    const offers = (await this.offerModel
      .find({
        ...ACTIVE_OFFER_FILTER,
        source: { $in: [...MULTI_LINK_PARTNER_SOURCES] },
        brand_id: { $ne: null },
      })
      .select(REFRESH_FIELDS)
      .lean()
      .exec()) as unknown as RefreshCandidate[];

    const brands = multiLinkBrands(offers);
    const rows: RefreshRow[] = brands.flatMap((brand) =>
      (brand.offers as RefreshCandidate[]).map((link) => {
        const result = refreshResultOf(link, todayStart);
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

  /**
   * #3100: approved member purchases still without their GGQ points, counted
   * twice. `overdue` is approved more than `POINTS_OWED_GRACE_DAYS` ago; `tooOld`
   * is outside the nightly job's 90-day reach. Both are an upper bound: this read
   * does not check the retired job's points ledger, so they may include purchases
   * already paid. Counts only, never a member. The
   * conversions collection is reached through the Offer model's connection, as
   * the claims read does, so no constructor change is needed.
   */
  private async readPointsOwed(now: Date): Promise<PointsOwedSection> {
    const conversions = this.offerModel.db.collection('conversions');
    const countOutside = (windowDays: number) =>
      conversions.countDocuments(
        {
          $and: [
            memberPurchasePointsOwedFilter(),
            { $nor: [purchaseAwardWindow({ now, windowDays })] },
          ],
        },
        { maxTimeMS: POINTS_OWED_MAX_TIME_MS },
      );
    const [overdue, tooOld] = await Promise.all([
      countOutside(POINTS_OWED_GRACE_DAYS),
      countOutside(PURCHASE_PAYOUT_REPAIR_WINDOW_DAYS),
    ]);
    return {
      overdue,
      tooOld,
      job: purchasePayoutRepairMode({
        cronEnabled: isLegacyCronEnabled(),
        repair: process.env.PURCHASE_PAYOUT_REPAIR,
      }),
    };
  }

  /**
   * #6645: the privacy-deletion queue through its port, one read. The port
   * reads no identifying field; the age is in whole days, rounded down, from
   * this run's clock (the script `posthog-deletion-queue-state` counts the same
   * way).
   */
  private async readPrivacyDeletions(
    now: Date,
  ): Promise<PrivacyDeletionsSection> {
    const queue = await this.deletions.summarize(now);
    const oldest = queue.waiting.oldestRequestedAt;
    return {
      waiting: queue.waiting.count,
      oldestDays: oldest
        ? Math.max(0, Math.floor((now.getTime() - oldest.getTime()) / DAY_MS))
        : null,
      olderThan14Days: queue.waiting.olderThan14Days,
      withErrors: queue.waiting.withErrors,
      notAsked: queue.waiting.notAsked,
      withoutRequestedAt: queue.waiting.withoutRequestedAt,
      noPersonFound: queue.closed.noPersonFound,
      personAbsentEventsUnverified: queue.closed.personAbsentEventsUnverified,
      unchecked: queue.closed.unchecked,
      failed: queue.failed,
      other: queue.other,
    };
  }

  /**
   * #3107 D36: yesterday's Involve postbacks that waited for the daily pull
   * (the order-notice log's `dropped` / `postback_awaits_pull` rows), the
   * orders they name, and how many of those orders the re-read has confirmed
   * since. Counts only: no order id or member reaches the email.
   */
  private async readAwaitingPull(
    from: Date,
    to: Date,
  ): Promise<AwaitingPullSection> {
    const notices = await this.partnerNotices.awaitingPullBetween(
      INVOLVE_NOTICE_PARTNER,
      from,
      to,
    );
    return {
      postbacks: notices.postbacks,
      orders: notices.orders.length,
      confirmed: await this.countConfirmedSincePostback(notices.orders),
    };
  }

  /**
   * #3107 D36: of the orders the waiting postbacks name, how many the re-read
   * has confirmed since (`confirmedSincePostback`). One read, with a time
   * limit, of the Involve and no-source rows under those conversion ids: the
   * identity the postback path itself uses. An id that is not a positive whole
   * number is never queried and counts as not confirmed; an order stored under
   * one id more than once counts only when every row is confirmed. `null` when
   * the read fails, so the other counts still go out.
   */
  private async countConfirmedSincePostback(
    orders: AwaitingPullNotices['orders'],
  ): Promise<number | null> {
    const latestById = new Map<number, Date>();
    for (const order of orders) {
      const id = Number(order.conversion_id);
      if (Number.isSafeInteger(id) && id > 0) {
        latestById.set(id, order.latest_at);
      }
    }
    if (latestById.size === 0) return 0;
    try {
      const rows = (await this.offerModel.db
        .collection('conversions')
        .find(
          {
            conversion_id: { $in: [...latestById.keys()] },
            source: { $in: ['involve', null] },
          },
          {
            projection: AWAITING_PULL_FIELDS,
            maxTimeMS: AWAITING_PULL_MAX_TIME_MS,
          },
        )
        .toArray()) as unknown as Record<string, unknown>[];
      const confirmedById = new Map<number, boolean>();
      for (const row of rows) {
        const id = Number(row.conversion_id);
        const latestAt = latestById.get(id);
        if (!latestAt) continue;
        confirmedById.set(
          id,
          (confirmedById.get(id) ?? true) &&
            confirmedSincePostback(row, latestAt),
        );
      }
      return [...confirmedById.values()].filter(Boolean).length;
    } catch (error) {
      this.logger.error(
        'Daily ops report: the orders named by waiting postbacks could not be read.',
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }
}
