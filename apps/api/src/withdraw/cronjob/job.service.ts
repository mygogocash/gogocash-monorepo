import { HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { InvolveService } from 'src/involve/involve.service';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { OptimiseService } from 'src/optimise/optimise.service';
import { AccesstradeService } from 'src/accesstrade/accesstrade.service';
import {
  ImpactService,
  type ImpactReadReport,
} from 'src/impact/impact.service';
import { isImpactEnabled } from 'src/impact/impact.provider';
import { AnalyticsService } from 'src/analytics/analytics.service';
import {
  Conversion,
  ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';
import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { WriteFenceLostError } from 'src/common/scheduler-lock/scheduler-fence';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import {
  isInvolveReconciliationEnabled,
  isInvolveRereadUntilPaidEnabled,
} from 'src/withdraw/involve-reconciliation-enabled';
import {
  MissionOrder,
  type MissionOrderDocument,
} from 'src/offer/schemas/missing-order.schema';
import {
  CONFIRMED_CONVERSION_STATUSES,
  CONFIRMED_REREAD_DAYS,
  INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
  INVOLVE_RECONCILIATION_BOUNDS,
  OPEN_CLAIM_STATUSES,
  REJECTED_CONVERSION_STATUSES,
  REJECTED_REREAD_DAYS,
  awaitingPartnerPaymentMongoMatch,
  decideInvolveReRead,
  finalStatusWindowOpen,
  hasOpenTakeBackDate,
  involveCohortRange,
  involveCohortsBetween,
  isAwaitingPartnerPayment,
  isInvolveCohort,
  openNotPendingConversionMongoMatch,
  pickOlderPendingCohorts,
  recentInvolveCohorts,
  rereadWindowStart,
  selectStatusBasedReconciliationCohorts,
  type InvolveReReadDecision,
} from './involve-reconciliation-cohorts';

/**
 * The admin "Refresh from partner" screen (#2889) imports the month range
 * from here; it now lives with the other pure cohort rules.
 */
export { involveCohortRange };

/** Options for {@link JobService.reconcileInvolveHistoricalCohorts} (#3098). */
export type ReconcileInvolveHistoricalCohortsOptions = {
  /**
   * Always-pulled recent window in calendar months (default 4, at most 24).
   * Confirmed/Rejected rows older than this are not re-read.
   */
  monthsBack?: number;
  /**
   * When true (the nightly cron), also pull older months that still have at
   * least one Pending Involve conversion, however old, within the per-run
   * limits below. #3107: unless INVOLVE_REREAD_UNTIL_PAID_ENABLED=false, such a
   * run also reads older months with an open row that is not exactly Pending or
   * an approved row still waiting for Involve's payment, and passes those
   * waiting rows on.
   */
  includeAllPending?: boolean;
  /**
   * #3110, the owner's status rule on top of the Pending months: an older
   * month also joins when it holds a Confirmed row changed in the last 30
   * days, a Rejected row changed in the last 90 days, or the purchase of an
   * open missing-order claim. Those months share the older-month limits and
   * rotation, and in them a final row is re-read while its own window is open
   * (statuses still only move forward). The nightly cron asks for this only
   * when PARTNER_REREAD_BY_STATUS_ENABLED=1.
   */
  includeByStatus?: boolean;
  /**
   * Explicit cohort list (`YYYY-MM`) for a one-off re-read. Replaces the
   * recent window and the Pending discovery; months older than `monthsBack`
   * still follow the older-month rules and the time budget.
   */
  cohorts?: string[];
  /**
   * #3107: Admin Refresh from partner (and its preview) re-reads an order
   * with an open take-back at any age. The nightly cron and the CLI do not
   * set this, so an old take-back still leaves the until-paid pass after 90
   * days. A plain final row in the same month stays outside the lookback.
   */
  reReadOpenTakeBack?: boolean;
  /** Overrides {@link INVOLVE_RECONCILIATION_BOUNDS.maxOlderCohortsPerRun}. */
  maxOlderCohorts?: number;
  /** Overrides {@link INVOLVE_RECONCILIATION_BOUNDS.maxPagesPerCohort}. */
  maxPagesPerCohort?: number;
  /** Overrides {@link INVOLVE_RECONCILIATION_BOUNDS.olderCohortsBudgetMs}. */
  olderCohortsBudgetMs?: number;
};

export type InvolveCohortReconciliation = {
  cohort: string;
  start: string;
  end: string;
  /** Partner rows passed to the ingest path without an error. */
  ingested: number;
  /** Final rows in a month older than the lookback, left alone. */
  skippedFinal: number;
  /** Partner rows that would have moved a final row back to open. */
  skippedBackwards: number;
  /** #4157: rows we have never stored, in a month before the floor. */
  skippedNeverStoredBeforeFloor: number;
  /** Rows the ingest path threw on; retried by the next run. */
  failedRows: number;
  /** Set when the month stopped early at the page cap or the time budget. */
  truncated?: 'page_cap' | 'budget';
};

export type ReconcileInvolveHistoricalCohortsResult = {
  cohorts: InvolveCohortReconciliation[];
  totalIngested: number;
  skipped?: boolean;
  /** Every month chosen for this run, oldest first. */
  selectedCohorts?: string[];
  /** Months whose partner read failed; retried by the next run. */
  failedCohorts?: string[];
  /** Older Pending months left for a later run by the per-run limits. */
  deferredCohorts?: string[];
  /**
   * #3110: a month lookup failed, so some older months may be missing from
   * this run. The rest still ran; the cron counts the run as failed.
   */
  discoveryFailed?: boolean;
  /**
   * #6358 Q3 legacy review: the partner ids of the rows the ingest threw on
   * (`failedRows`), in every month of the run, also one that failed later.
   * Present only when a row failed. The nightly cron hands them to the
   * partner health, as the 12-hour pull does, so an order that keeps
   * failing is named in the stuck-orders email.
   */
  failedConversionIds?: string[];
  /**
   * #6358 review of #6559: the partner ids of the rows the ingest saved, in
   * every month of the run. Present only when a row saved. The nightly cron
   * hands them to the partner health, so an order that recovered is no
   * longer named as stuck.
   */
  savedConversionIds?: string[];
};

/**
 * #6358 review of #6559: a re-read run as a person reads it (the break-glass
 * route `GET /tasks/reconcile-conversions/:id` and the backlog CLI
 * `reconcile-involve-pending-cohorts.ts`). `savedConversionIds` names every
 * row the run saved, across every month read, and exists only for the
 * partner health; the output carries `savedCount` instead. A run the switch
 * skipped is answered as it was.
 */
export function rereadRunForOutput(
  run: ReconcileInvolveHistoricalCohortsResult,
): Omit<ReconcileInvolveHistoricalCohortsResult, 'savedConversionIds'> & {
  savedCount?: number;
} {
  const { savedConversionIds, ...rest } = run;
  if (run.skipped) return rest;
  return { ...rest, savedCount: savedConversionIds?.length ?? 0 };
}

/** Networks other than Involve that the nightly re-read can cover (#3110; Impact #3111). */
export type OtherRereadNetwork = 'optimise' | 'accesstrade' | 'impact';

/**
 * #3110: per-run limits for the Optimise / AccessTrade re-read, so a partner
 * that keeps answering cannot make one run unbounded.
 */
const OTHER_NETWORK_REREAD_BOUNDS = {
  /** Whole months re-read per run: the window that covers 30 and 90 days. */
  months: INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
  /** Partner pages per month (Optimise answers 50 rows a page, AccessTrade 20, Impact the 500 we ask for). */
  maxPagesPerMonth: { optimise: 50, accesstrade: 250, impact: 20 },
  /** Wall-clock budget per network, checked before each month. */
  budgetMs: 20 * 60 * 1000,
  /** Consecutive row failures that end a month (likely a systemic fault). */
  maxConsecutiveRowFailures: 20,
} as const;

/** What {@link JobService.reconcileOtherNetworkCohorts} did for one network. */
export type OtherNetworkReRead = {
  network: OtherRereadNetwork;
  /** False when the network's ingestion switch is off or it is not wired. */
  ran: boolean;
  /** Months chosen for this run, oldest first. */
  months: string[];
  /** Partner rows passed to the ingest path without an error. */
  ingested: number;
  /** Rows the ingest path threw on; retried by the next run. */
  failedRows: number;
  /** Months whose partner read failed; nothing was written for them. */
  failedMonths: string[];
  /**
   * #6358 review of #6550: the partner ids of the rows the ingest threw on
   * (`failedRows`), also in a month that failed later. Present only when a
   * row failed. The nightly cron hands them to this partner's health, so an
   * order that keeps failing is named in this partner's stuck-orders email.
   */
  failedConversionIds?: string[];
  /**
   * #6358 review of #6559: the partner ids of the rows the ingest saved.
   * Present only when a row saved. An order that recovered then leaves this
   * partner's stuck list.
   */
  savedConversionIds?: string[];
  /**
   * The closed causes of the failed months (#3111), distinct, joined by `; `.
   * Set only when a failure carried a code, such as Impact's upstream status.
   */
  failureReason?: string;
  /** Impact Actions dropped for a missing currency this run: a count (#3111). */
  droppedNoCurrency: number;
  /** Months left for the next run by the time budget. */
  deferredMonths: string[];
};

/** One partner row in a read-only month preview (#2889). */
export type InvolveCohortPreviewRow = {
  row: Record<string, unknown>;
  /** Our stored status, or undefined when we have never stored the row. */
  storedStatus: unknown;
  /** What the re-read would do with the row, by the apply's own rule. */
  decision: InvolveReReadDecision;
};

/** What {@link JobService.previewInvolveCohortReRead} read. Writes nothing. */
export type InvolveCohortPreview = {
  cohort: string;
  start: string;
  end: string;
  /** Inside the final-status lookback, as the apply would judge it. */
  cohortInLookback: boolean;
  rows: InvolveCohortPreviewRow[];
  pagesRead: number;
  /** Set when the preview stopped at its own page cap. */
  truncated?: 'page_cap';
};

/** #4157: the most conversion IDs the floor-skip email lists; the rest are counted. */
const FLOOR_ALERT_MAX_IDS = 20;

/** Involve rows only; legacy Involve rows have no `source`. */
const INVOLVE_SOURCE_MATCH = { $in: ['involve', null] };

/** Our stored row for one Involve `conversion_id`, as the re-read needs it. */
type StoredInvolveRow = {
  status: unknown;
  changedAt: unknown;
  /** #3107: approved and still waiting for Involve's payment (false when the run does not re-read waiting rows). */
  awaitingPayment: boolean;
  /** #3107: `partner_reversal_open_at` is a real Date. A string marker does not count. */
  openTakeBack: boolean;
};

/**
 * The stored-row map key for an Involve `conversion_id`: the same `Number()`
 * the lookup query uses, so a partner id sent as `" 123"` or `"123.0"` still
 * finds our row. #4157 skips a row it believes we have never stored. A blank
 * id gets a key no stored row has: `Number('')` and `Number(null)` are 0.
 */
function storedRowKey(conversionId: unknown): string {
  const text = String(conversionId ?? '').trim();
  return text === '' ? '' : String(Number(text));
}

/**
 * #6358 Part 2 A4: why a pulled row failed, for the log: the error's closed
 * code or type, and for a database error its code and code name
 * (`MongoServerError code=121 codeName=DocumentValidationFailure`). Never
 * the message, which can carry a stored value (a duplicate key names it).
 */
function rowFailureReason(err: unknown): string {
  const kind =
    closedFailureCode(err) ??
    (err instanceof Error ? err.name : 'UnknownError');
  const { code, codeName } = (err ?? {}) as {
    code?: unknown;
    codeName?: unknown;
  };
  return [
    kind,
    ...(Number.isSafeInteger(code) ? [`code=${String(code)}`] : []),
    ...(typeof codeName === 'string' && /^[A-Za-z]+$/.test(codeName)
      ? [`codeName=${codeName}`]
      : []),
  ].join(' ');
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * #6358 review of #6559: a pulled row's partner id, as the partner health
 * keys it, or null when the row names none.
 */
function partnerRowId(row: Record<string, unknown>): string | null {
  return String(row.conversion_id ?? '').trim() || null;
}

/** A bare error code: upper case words joined by `_`, so no free text fits. */
const CLOSED_CODE = /^[A-Z][A-Z0-9_]*$/;

/**
 * The closed cause of a failed partner read (#3111): the error's code, with
 * the upstream HTTP status when the error carries one. Never a message, body,
 * header or URL, so it is safe in logs and in the health record.
 */
function closedFailureCode(err: unknown): string | undefined {
  if (err instanceof HttpException) {
    const body = err.getResponse();
    if (!body || typeof body !== 'object') return undefined;
    const { code, upstreamStatusCode } = body as {
      code?: unknown;
      upstreamStatusCode?: unknown;
    };
    if (typeof code !== 'string' || !CLOSED_CODE.test(code)) return undefined;
    return typeof upstreamStatusCode === 'number'
      ? `${code} upstream_status=${upstreamStatusCode}`
      : code;
  }
  const message = errorMessage(err);
  return CLOSED_CODE.test(message) ? message : undefined;
}

@Injectable()
export class JobService {
  private readonly logger = new Logger(JobService.name);
  private start_date = new Date().setDate(new Date().getDate() - 30);
  private end_date = new Date().setDate(new Date().getDate());
  private start: string;
  private end: string;

  constructor(
    private readonly involveService: InvolveService,
    private readonly conversionIngestService: ConversionIngestService,
    private readonly analytics: AnalyticsService,
    @Optional() private readonly optimiseService?: OptimiseService,
    @Optional() private readonly accesstradeService?: AccesstradeService,
    /**
     * #3098 — finds the months that still have Pending rows and reads our
     * stored status before a re-read passes a partner row on. Every module
     * that provides JobService registers this model; @Optional() only keeps
     * the many test constructions that do not need it working.
     */
    @Optional()
    @InjectModel(Conversion.name)
    private readonly conversionModel?: Model<ConversionDocument>,
    /**
     * #3110: finds the purchase months of open missing-order claims. Only
     * the status-based re-read reads it; without it that lookup is skipped.
     */
    @Optional()
    @InjectModel(MissionOrder.name)
    private readonly missionOrderModel?: Model<MissionOrderDocument>,
    /**
     * #4157: the ops email for a partner row the never-stored floor skipped
     * while it names a member. Required in Nest: every module that provides
     * JobService imports OpsAlertModule, and the route inventory's preview boot
     * checks constructor dependencies, so a missing import fails CI. The `?`
     * only keeps hand-built test constructions compiling; for those, a tagged
     * skip logs status=not_wired.
     */
    private readonly opsAlerts?: OpsAlertService,
    /**
     * #3111: the Impact order read for the nightly re-read. @Optional() like
     * the Optimise and AccessTrade services: only WithdrawModule, which runs
     * the re-read, imports ImpactModule (impact.module.spec.ts guards it).
     */
    @Optional() private readonly impactService?: ImpactService,
  ) {
    this.start = new Date(this.start_date).toISOString().split('T')[0];
    this.end = new Date(this.end_date).toISOString().split('T')[0];
  }

  async syncConversion(
    conversion_ids?: string,
    dateRange?: { start_date: string; end_date: string },
  ) {
    const defaultStart = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .split('T')[0];
    const defaultEnd = new Date().toISOString().split('T')[0];
    const start = dateRange?.start_date || defaultStart;
    const end = dateRange?.end_date || defaultEnd;
    const allOffers = await this.involveService.getConversionRange(
      {
        page: 1,
        limit: 100,
      },
      {
        start_date: start,
        end_date: end,
      },
      conversion_ids ? { conversion_id: conversion_ids } : undefined,
    );

    let allConversions = allOffers?.data?.data || [];
    let currentPage = 1;

    while (allOffers?.data?.nextPage) {
      currentPage++;
      const nextConversions = await this.involveService.getConversionRange(
        {
          page: currentPage,
          limit: 100,
        },
        {
          start_date: start,
          end_date: end,
        },
        conversion_ids ? { conversion_id: conversion_ids } : undefined,
      );
      if (nextConversions?.data?.data) {
        allConversions = allConversions.concat(nextConversions.data.data);
      }
      if (allOffers?.data) {
        allOffers.data.nextPage = nextConversions?.data?.nextPage;
      }
    }
    this.logger.log(
      `allConversions count [${start}..${end}]: ${allConversions?.length}`,
    );

    if (allConversions?.length === 0) return { ingested: 0 };
    const run = await this.ingestPulledRows(allConversions);
    this.logger.log(`done: ${allConversions?.length}`);
    return run;
  }

  /**
   * #6358 Part 2 A4 (A3 review M1): the pulled Involve rows, passed to the
   * ingest one at a time, as the nightly re-read does. A row whose write
   * fails no longer stops every row after it, on every run: a notice held
   * because its cashback lock could not be written (founder decision Q3,
   * `cashback_lock_failed ... notice=delayed`) or any other persistent
   * error is logged by id and error name, named in the result for the
   * partner health (which emails ops once when the same order fails again,
   * `PartnerRereadHealthService`), and tried again on the next run. Only a
   * refused write fence ends the run, since every later write would be
   * refused too, and, as in the re-read, a run of failures in a row, which
   * is an outage rather than one bad order. `ingested` counts the rows
   * written; the ids are present only when a row failed.
   */
  private async ingestPulledRows(
    rows: ReadonlyArray<Record<string, unknown>>,
  ): Promise<{
    ingested: number;
    failedConversionIds?: string[];
    savedConversionIds?: string[];
  }> {
    let ingested = 0;
    let inARow = 0;
    const failed: string[] = [];
    // Review of #6559: the rows saved, so the partner health can clear an
    // order that recovered.
    const saved: string[] = [];
    for (const row of rows) {
      try {
        await this.conversionIngestService.upsertFromAuthoritativePull(
          row,
          'involve',
        );
        ingested += 1;
        inARow = 0;
        const savedId = partnerRowId(row);
        if (savedId) saved.push(savedId);
      } catch (err) {
        if (err instanceof WriteFenceLostError) throw err;
        inARow += 1;
        const id = partnerRowId(row) ?? '(no id)';
        failed.push(id);
        this.logger.error(
          `involve_pull_row_failed conversion_id=${id} reason=${rowFailureReason(err)}`,
        );
        if (inARow >= INVOLVE_RECONCILIATION_BOUNDS.maxConsecutiveRowFailures) {
          throw new Error(`INVOLVE_PULL_ROW_FAILURES: ${inARow} in a row`);
        }
      }
    }
    return {
      ingested,
      ...(failed.length > 0 ? { failedConversionIds: failed } : {}),
      ...(saved.length > 0 ? { savedConversionIds: saved } : {}),
    };
  }

  /**
   * Sub-day incremental conversion sync using Involve Publisher API v2
   * `POST /conversions/data-range` (`YYYY-MM-DD HH:MM:SS`).
   * Defaults to a 48-hour rolling window to account for Involve's ~24h
   * conversion settlement lag without re-scanning a full 30-day window.
   */
  async syncConversionDataRange(
    dateTimeRange?: { start_date: string; end_date: string },
    conversion_ids?: string,
  ) {
    const formatTimestamp = (d: Date) =>
      d.toISOString().replace('T', ' ').slice(0, 19);
    const now = new Date();
    const defaultStart = formatTimestamp(
      new Date(now.getTime() - 48 * 60 * 60 * 1000),
    );
    const defaultEnd = formatTimestamp(now);
    const start = dateTimeRange?.start_date || defaultStart;
    const end = dateTimeRange?.end_date || defaultEnd;
    const filter = conversion_ids
      ? { conversion_id: conversion_ids }
      : undefined;

    const firstPage = await this.involveService.getConversionDataRange(
      { page: 1, limit: 100 },
      { start_date: start, end_date: end },
      filter,
    );
    let allConversions = firstPage?.data?.data || [];
    let currentPage = 1;

    while (firstPage?.data?.nextPage) {
      currentPage++;
      const nextConversions = await this.involveService.getConversionDataRange(
        { page: currentPage, limit: 100 },
        { start_date: start, end_date: end },
        filter,
      );
      if (nextConversions?.data?.data) {
        allConversions = allConversions.concat(nextConversions.data.data);
      }
      if (firstPage?.data) {
        firstPage.data.nextPage = nextConversions?.data?.nextPage;
      }
    }
    this.logger.log(
      `allConversions data-range count [${start}..${end}]: ${allConversions?.length}`,
    );

    if (!allConversions || allConversions.length === 0) {
      return { ingested: 0 };
    }
    return this.ingestPulledRows(allConversions);
  }

  /**
   * Distinct `YYYY-MM` months (UTC, the calendar the cohort pull uses) that
   * still hold Pending Involve conversions, oldest first (#3098). Negative
   * conversion ids are our own synthetic payout rows, never a partner record,
   * so they cannot keep a month open.
   */
  async listInvolvePendingCohorts(): Promise<string[]> {
    if (!this.conversionModel) {
      this.logger.warn(
        'listInvolvePendingCohorts: Conversion model unavailable; older Pending months skipped',
      );
      return [];
    }
    const rows = await this.conversionModel
      .aggregate<{ _id: unknown }>([
        {
          $match: {
            conversion_status: 'pending',
            source: INVOLVE_SOURCE_MATCH,
            conversion_id: { $gt: 0 },
            datetime_conversion: { $type: 'date' },
          },
        },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m', date: '$datetime_conversion' },
            },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return rows
      .map((row) => String(row._id ?? '').trim())
      .filter(isInvolveCohort);
  }

  /**
   * #3110: distinct `YYYY-MM` months holding an Involve row in one of
   * `statuses` whose last write is at or after `changedSince`, oldest first.
   * Same guards as the Pending lookup (Involve rows only, real partner ids,
   * a real purchase date).
   */
  private async listInvolveRecentFinalCohorts(
    statuses: readonly string[],
    changedSince: Date,
  ): Promise<string[]> {
    if (!this.conversionModel) return [];
    const rows = await this.conversionModel
      .aggregate<{ _id: unknown }>([
        {
          $match: {
            conversion_status: { $in: [...statuses] },
            source: INVOLVE_SOURCE_MATCH,
            conversion_id: { $gt: 0 },
            datetime_conversion: { $type: 'date' },
            updatedAt: { $gte: changedSince },
          },
        },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m', date: '$datetime_conversion' },
            },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return rows
      .map((row) => String(row._id ?? '').trim())
      .filter(isInvolveCohort);
  }

  /**
   * #3107: distinct `YYYY-MM` purchase months (UTC) of the Involve rows `match`
   * finds, oldest first. `match` is one of the fresh filters from
   * involve-reconciliation-cohorts.ts.
   */
  private async listInvolveCohortsMatching(
    match: Record<string, unknown>,
  ): Promise<string[]> {
    if (!this.conversionModel) return [];
    const rows = await this.conversionModel
      .aggregate<{ _id: unknown }>([
        { $match: match as never },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m', date: '$datetime_conversion' },
            },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return rows
      .map((row) => String(row._id ?? '').trim())
      .filter(isInvolveCohort);
  }

  /**
   * #3110: purchase months (UTC) of missing-order claims still waiting for
   * the partner, oldest first, so a late partner record for an old purchase
   * is read in and the claim can be decided (#3115). A claim filed before
   * `purchase_date` existed carries only the text `purchaseDate`. A partner
   * row we have never stored is still imported only from 2026-01 on (#4157).
   */
  private async listOpenClaimCohorts(): Promise<string[]> {
    if (!this.missionOrderModel) return [];
    const rows = await this.missionOrderModel
      .aggregate<{ _id: unknown }>([
        { $match: { status: { $in: [...OPEN_CLAIM_STATUSES] } } },
        {
          $project: {
            purchase: {
              $ifNull: [
                '$purchase_date',
                {
                  $dateFromString: {
                    dateString: '$purchaseDate',
                    onError: null,
                    onNull: null,
                  },
                },
              ],
            },
          },
        },
        { $match: { purchase: { $type: 'date' } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m', date: '$purchase' } },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return rows
      .map((row) => String(row._id ?? '').trim())
      .filter(isInvolveCohort);
  }

  /**
   * The older-month candidates for one run, from each lookup in turn (one
   * query at a time, so the nightly run never stacks them on the database).
   * A failed lookup is logged and reported; the run goes on without it.
   * #3107: with `untilPaid`, also the open-not-pending and awaiting-payment lookups.
   */
  private async discoverOlderCohorts(
    byStatus: boolean,
    untilPaid: boolean,
    now: Date,
  ): Promise<{ cohorts: string[]; discoveryFailed: boolean }> {
    let discoveryFailed = false;
    const lookup = async (
      name: string,
      run: () => Promise<string[]>,
    ): Promise<string[]> => {
      try {
        return await run();
      } catch (err) {
        discoveryFailed = true;
        this.logger.error(
          `involve_reconciliation_${name}_lookup_failed reason=${errorMessage(err)}`,
        );
        return [];
      }
    };
    const pendingCohorts = await lookup('pending', () =>
      this.listInvolvePendingCohorts(),
    );
    // #3107: months the pull must keep reading until their orders settle or
    // are paid. Skipped entirely with the brake on, so that run is today's.
    const openCohorts = untilPaid
      ? await lookup('open', () =>
          this.listInvolveCohortsMatching(openNotPendingConversionMongoMatch()),
        )
      : [];
    const awaitingPaymentCohorts = untilPaid
      ? await lookup('awaiting_payment', () =>
          this.listInvolveCohortsMatching(
            awaitingPartnerPaymentMongoMatch(now),
          ),
        )
      : [];
    if (untilPaid) {
      this.logger.log(
        `involve_reconciliation_until_paid_months open=${openCohorts.length}` +
          ` awaiting_payment=${awaitingPaymentCohorts.length}`,
      );
    }
    if (!byStatus) {
      return {
        cohorts: untilPaid
          ? selectStatusBasedReconciliationCohorts({
              pendingCohorts,
              confirmedRecentCohorts: [],
              rejectedRecentCohorts: [],
              openClaimCohorts: [],
              openCohorts,
              awaitingPaymentCohorts,
            })
          : pendingCohorts,
        discoveryFailed,
      };
    }
    const confirmedRecentCohorts = await lookup('confirmed', () =>
      this.listInvolveRecentFinalCohorts(
        CONFIRMED_CONVERSION_STATUSES,
        rereadWindowStart(now, CONFIRMED_REREAD_DAYS),
      ),
    );
    const rejectedRecentCohorts = await lookup('rejected', () =>
      this.listInvolveRecentFinalCohorts(
        REJECTED_CONVERSION_STATUSES,
        rereadWindowStart(now, REJECTED_REREAD_DAYS),
      ),
    );
    const openClaimCohorts = await lookup('open_claim', () =>
      this.listOpenClaimCohorts(),
    );
    this.logger.log(
      `involve_reconciliation_status_months pending=${pendingCohorts.length}` +
        ` confirmed=${confirmedRecentCohorts.length}` +
        ` rejected=${rejectedRecentCohorts.length}` +
        ` open_claims=${openClaimCohorts.length}`,
    );
    return {
      cohorts: selectStatusBasedReconciliationCohorts({
        pendingCohorts,
        confirmedRecentCohorts,
        rejectedRecentCohorts,
        openClaimCohorts,
        openCohorts,
        awaitingPaymentCohorts,
      }),
      discoveryFailed,
    };
  }

  /**
   * Reconciles Involve conversions across monthly cohorts (#2092, #3098).
   *
   * A number keeps the old meaning: a fixed recent window of that many months.
   * The nightly cron passes `{ monthsBack: 4, includeAllPending: true }`: the
   * 4-month window first, then older months that still have Pending rows,
   * where only rows still open locally (or never stored) are passed on. In
   * every month, a row we have never stored is passed on only from 2026-01 on
   * (#4157, `INVOLVE_NEVER_STORED_FLOOR_COHORT`).
   *
   * Every write goes through `ConversionIngestService.upsertFromAuthoritativePull`.
   * A partner row that would move a final row back to an open status is not
   * passed on. A failed month or row is logged and retried by the next run;
   * it never ends the run.
   *
   * Per-run limits ({@link INVOLVE_RECONCILIATION_BOUNDS}): at most 24 recent
   * months, at most 6 older Pending months (rotating by day), at most 500
   * pages per month, and a 30-minute budget for the older months.
   *
   * #3110: with `includeByStatus` the older months also come from the
   * Confirmed (30 days), Rejected (90 days) and open-claim lookups, under the
   * same limits; see the option.
   *
   * #3107: see INVOLVE_REREAD_UNTIL_PAID_ENABLED; the until-paid months share the same limits.
   */
  async reconcileInvolveHistoricalCohorts(
    monthsBackOrOptions:
      | number
      | ReconcileInvolveHistoricalCohortsOptions = INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
  ): Promise<ReconcileInvolveHistoricalCohortsResult> {
    if (!isInvolveReconciliationEnabled()) {
      this.logger.log(
        'Involve historical reconciliation disabled via INVOLVE_RECONCILIATION_ENABLED=false',
      );
      return { cohorts: [], totalIngested: 0, skipped: true };
    }

    const options: ReconcileInvolveHistoricalCohortsOptions =
      typeof monthsBackOrOptions === 'number'
        ? { monthsBack: monthsBackOrOptions }
        : monthsBackOrOptions;
    const bounds = {
      maxOlderCohorts:
        options.maxOlderCohorts ??
        INVOLVE_RECONCILIATION_BOUNDS.maxOlderCohortsPerRun,
      maxPagesPerCohort:
        options.maxPagesPerCohort ??
        INVOLVE_RECONCILIATION_BOUNDS.maxPagesPerCohort,
      olderCohortsBudgetMs:
        options.olderCohortsBudgetMs ??
        INVOLVE_RECONCILIATION_BOUNDS.olderCohortsBudgetMs,
    };
    const now = new Date();
    const lookback = recentInvolveCohorts(
      now,
      options.monthsBack ?? INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
    );
    const inLookback = new Set(lookback);

    let recent: string[];
    let older: string[] = [];
    let deferred: string[] = [];
    let discoveryFailed = false;
    const byStatus = options.includeByStatus === true;
    // #3107: the until-paid months and rows join only a run that discovers
    // its months (the nightly cron, the CLI's --include-all-pending), never an
    // explicit month list, so the admin preview still matches its apply.
    const untilPaid =
      !(options.cohorts && options.cohorts.length > 0) &&
      (options.includeAllPending === true || byStatus) &&
      isInvolveRereadUntilPaidEnabled();
    if (options.cohorts && options.cohorts.length > 0) {
      const explicit = [...new Set(options.cohorts)].sort();
      if (
        explicit.length > INVOLVE_RECONCILIATION_BOUNDS.maxLookbackMonths ||
        !explicit.every(isInvolveCohort)
      ) {
        throw new Error(
          `INVALID_COHORT_RANGE: expected at most ${INVOLVE_RECONCILIATION_BOUNDS.maxLookbackMonths} YYYY-MM months`,
        );
      }
      recent = explicit.filter((cohort) => inLookback.has(cohort));
      older = explicit.filter((cohort) => !inLookback.has(cohort));
    } else {
      recent = lookback;
      if (options.includeAllPending || byStatus) {
        const found = await this.discoverOlderCohorts(byStatus, untilPaid, now);
        discoveryFailed = found.discoveryFailed;
        const picked = pickOlderPendingCohorts(
          found.cohorts.filter((cohort) => cohort < lookback[0]),
          bounds.maxOlderCohorts,
          now,
        );
        older = picked.selected;
        deferred = picked.deferred;
      }
    }

    const results: InvolveCohortReconciliation[] = [];
    const failedCohorts: string[] = [];
    const failedConversionIds: string[] = [];
    const savedConversionIds: string[] = [];
    let totalIngested = 0;
    const runCohort = async (
      cohort: string,
      cohortInLookback: boolean,
      deadline?: number,
    ) => {
      try {
        const result = await this.reconcileInvolveCohort(cohort, {
          cohortInLookback,
          maxPages: bounds.maxPagesPerCohort,
          deadline,
          // #3110: in an older month, a final row whose own status window
          // is open is re-read too. The recent window re-reads every row.
          statusWindowsAt: byStatus && !cohortInLookback ? now : undefined,
          // #3107: in an older month, an approved row still waiting for
          // Involve's payment is re-read too, judged at the run's instant.
          awaitingPaymentAt: untilPaid && !cohortInLookback ? now : undefined,
          // #3107: Refresh opts in. The nightly cron and the CLI do not, so
          // an old take-back still leaves the until-paid pass after 90 days.
          reReadOpenTakeBack: options.reReadOpenTakeBack === true,
          failedConversionIds,
          savedConversionIds,
        });
        results.push(result);
        totalIngested += result.ingested;
        if (result.truncated === 'budget') deferred.push(cohort);
      } catch (err) {
        // #6358 Part 2 A4: the run's write fence was refused (another process
        // holds the scheduler lock now). Not a failed month: the run ends.
        if (err instanceof WriteFenceLostError) throw err;
        failedCohorts.push(cohort);
        this.logger.error(
          `Failed to reconcile cohort ${cohort}: ${errorMessage(err)}`,
        );
      }
    };

    for (const cohort of recent) {
      await runCohort(cohort, true);
    }
    const deadline = Date.now() + bounds.olderCohortsBudgetMs;
    for (const cohort of older) {
      if (Date.now() >= deadline) {
        deferred.push(cohort);
        continue;
      }
      await runCohort(cohort, false, deadline);
    }

    deferred = [...new Set(deferred)].sort();
    if (deferred.length > 0) {
      this.logger.warn(
        `involve_reconciliation_deferred cohorts=${deferred.join(',')}`,
      );
    }
    this.logger.log(
      `Involve historical reconciliation completed: ${totalIngested} conversions ingested across ${results.length} cohorts (failed=${failedCohorts.length}, deferred=${deferred.length}).`,
    );
    return {
      cohorts: results,
      totalIngested,
      selectedCohorts: [...recent, ...older].sort(),
      failedCohorts: failedCohorts.sort(),
      deferredCohorts: deferred,
      ...(discoveryFailed ? { discoveryFailed: true } : {}),
      ...(failedConversionIds.length > 0 ? { failedConversionIds } : {}),
      ...(savedConversionIds.length > 0 ? { savedConversionIds } : {}),
    };
  }

  /**
   * One-off inclusive month range re-read (CLI apply path), e.g. the
   * Jan-May 2026 Pending backlog (#3098).
   */
  async reconcileInvolveCohortRange(
    fromCohort: string,
    toCohort: string,
  ): Promise<ReconcileInvolveHistoricalCohortsResult> {
    return this.reconcileInvolveHistoricalCohorts({
      cohorts: involveCohortsBetween(fromCohort, toCohort),
    });
  }

  /**
   * Read-only preview of what `reconcileInvolveHistoricalCohorts({ cohorts:
   * [cohort] })` would pass on for one month (#2889, the admin "Refresh from
   * partner" screen). It uses the same partner read, the same lookback and the
   * same per-row rule ({@link decideInvolveReRead}), so a row the apply would
   * skip as a backwards move, or as never stored before the floor (#4157), is
   * reported as skipped here too. An order with an open take-back is
   * classified as the Refresh apply classifies it: re-read at any age, while
   * a plain final row in an older month stays outside the lookback. Nothing is
   * written. At most `maxPages` pages of 100 rows are read; a preview that
   * stopped there says so.
   */
  async previewInvolveCohortReRead(
    cohort: string,
    options: { maxPages: number },
  ): Promise<InvolveCohortPreview> {
    const { start_date: start, end_date: end } = involveCohortRange(cohort);
    const cohortInLookback = recentInvolveCohorts(
      new Date(),
      INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
    ).includes(cohort);
    const preview: InvolveCohortPreview = {
      cohort,
      start,
      end,
      cohortInLookback,
      rows: [],
      pagesRead: 0,
    };
    for (let page = 1; ; page += 1) {
      if (page > options.maxPages) {
        preview.truncated = 'page_cap';
        break;
      }
      const response = await this.involveService.getConversionRange(
        { page, limit: 100 },
        { start_date: start, end_date: end },
        undefined,
      );
      preview.pagesRead = page;
      const rows: Array<Record<string, unknown>> = Array.isArray(
        response?.data?.data,
      )
        ? response.data.data
        : [];
      const stored = await this.storedInvolveRows(rows, cohortInLookback);
      for (const row of rows) {
        const storedRow = stored.get(storedRowKey(row.conversion_id));
        const storedStatus = storedRow?.status;
        preview.rows.push({
          row,
          storedStatus,
          decision: decideInvolveReRead(
            storedStatus,
            row.conversion_status,
            cohortInLookback || storedRow?.openTakeBack === true,
            this.neverStoredCohort(storedRow, cohort),
          ),
        });
      }
      if (!response?.data?.nextPage) break;
    }
    return preview;
  }

  /**
   * Re-reads one month from Involve page by page, so the pages already read
   * stay ingested when a later page fails. Throws only for a partner read
   * failure or a run of row failures; the caller records the month as failed.
   */
  private async reconcileInvolveCohort(
    cohort: string,
    limits: {
      cohortInLookback: boolean;
      maxPages: number;
      deadline?: number;
      /** #3110: judge each final row's own status window at this instant. */
      statusWindowsAt?: Date;
      /** #3107: also re-read a final row that is approved and still waiting for Involve's payment, judged at this instant. */
      awaitingPaymentAt?: Date;
      /** #3107: Refresh re-reads an open take-back at any age. Nightly and CLI leave this unset. */
      reReadOpenTakeBack?: boolean;
      /**
       * #6358 Q3 legacy review: the run's list of failed rows. Each row the
       * ingest throws on adds its partner id, so a month that fails later
       * still names them.
       */
      failedConversionIds?: string[];
      /** Review of #6559: the run's list of rows the ingest saved. */
      savedConversionIds?: string[];
    },
  ): Promise<InvolveCohortReconciliation> {
    const { start_date: start, end_date: end } = involveCohortRange(cohort);
    const result: InvolveCohortReconciliation = {
      cohort,
      start,
      end,
      ingested: 0,
      skippedFinal: 0,
      skippedBackwards: 0,
      skippedNeverStoredBeforeFloor: 0,
      failedRows: 0,
    };
    this.logger.log(
      `Reconciling Involve cohort ${cohort} [${start}..${end}]...`,
    );
    let consecutiveRowFailures = 0;
    // #4157: the conversion ids the floor skipped while they name a member, and
    // whether the month was read to its last page.
    const floorTagIds: string[] = [];
    let finished = false;
    try {
      for (let page = 1; ; page += 1) {
        if (page > limits.maxPages) {
          result.truncated = 'page_cap';
          this.logger.error(
            `involve_reconciliation_page_cap cohort=${cohort} pages=${limits.maxPages}`,
          );
          break;
        }
        if (limits.deadline !== undefined && Date.now() >= limits.deadline) {
          result.truncated = 'budget';
          this.logger.warn(
            `involve_reconciliation_budget_spent cohort=${cohort} page=${page}`,
          );
          break;
        }
        const response = await this.involveService.getConversionRange(
          { page, limit: 100 },
          { start_date: start, end_date: end },
          undefined,
        );
        const rows: Array<Record<string, unknown>> = Array.isArray(
          response?.data?.data,
        )
          ? response.data.data
          : [];
        const stored = await this.storedInvolveRows(
          rows,
          limits.cohortInLookback,
          limits.awaitingPaymentAt,
        );
        for (const row of rows) {
          const storedRow = stored.get(storedRowKey(row.conversion_id));
          const statusWindowsAt = limits.statusWindowsAt;
          const decision = decideInvolveReRead(
            storedRow?.status,
            row.conversion_status,
            limits.cohortInLookback ||
              (statusWindowsAt !== undefined &&
                finalStatusWindowOpen(
                  storedRow?.status,
                  storedRow?.changedAt,
                  statusWindowsAt,
                )) ||
              (limits.awaitingPaymentAt !== undefined &&
                storedRow?.awaitingPayment === true) ||
              (limits.reReadOpenTakeBack === true &&
                storedRow?.openTakeBack === true),
            this.neverStoredCohort(storedRow, cohort),
          );
          if (decision === 'skip_never_stored_before_floor') {
            result.skippedNeverStoredBeforeFloor += 1;
            // Tripwire: the legacy rows the floor is for name no member, so a
            // member-tagged row here would be a member's order. Expected: never.
            if (
              parseUserIdFromAffSub1(
                typeof row.aff_sub1 === 'string' ? row.aff_sub1 : undefined,
              )
            ) {
              floorTagIds.push(
                String(row.conversion_id ?? '').trim() || '(no id)',
              );
              this.logger.warn(
                `involve_reconciliation_floor_skipped_member_tag cohort=${cohort} conversion_id=${String(row.conversion_id)}`,
              );
            }
            continue;
          }
          if (decision === 'skip_final_outside_lookback') {
            result.skippedFinal += 1;
            continue;
          }
          if (decision === 'skip_backwards') {
            result.skippedBackwards += 1;
            this.logger.warn(
              `involve_reconciliation_backwards_ignored cohort=${cohort} conversion_id=${String(row.conversion_id)}`,
            );
            continue;
          }
          try {
            await this.conversionIngestService.upsertFromAuthoritativePull(
              row,
              'involve',
            );
            result.ingested += 1;
            consecutiveRowFailures = 0;
            const savedId = partnerRowId(row);
            if (savedId) limits.savedConversionIds?.push(savedId);
          } catch (err) {
            // #6358 Part 2 A4: a refused write fence is not a failed row.
            if (err instanceof WriteFenceLostError) throw err;
            result.failedRows += 1;
            consecutiveRowFailures += 1;
            // #6358 Q3 legacy review: named for the partner health, and
            // logged as the 12-hour pull logs it: the id and the error's
            // type and code, never its message.
            const id = partnerRowId(row) ?? '(no id)';
            limits.failedConversionIds?.push(id);
            this.logger.error(
              `involve_reconciliation_row_failed cohort=${cohort} conversion_id=${id} reason=${rowFailureReason(err)}`,
            );
            if (
              consecutiveRowFailures >=
              INVOLVE_RECONCILIATION_BOUNDS.maxConsecutiveRowFailures
            ) {
              throw new Error(
                `INVOLVE_RECONCILIATION_ROW_FAILURES: ${consecutiveRowFailures} in a row`,
              );
            }
          }
        }
        if (!response?.data?.nextPage) break;
      }
      finished = true;
    } finally {
      await this.alertFloorSkippedMemberTags(
        cohort,
        floorTagIds,
        !finished || Boolean(result.truncated),
      );
    }
    this.logger.log(
      `Involve cohort ${cohort}: ingested=${result.ingested} skipped_final=${result.skippedFinal} skipped_backwards=${result.skippedBackwards} skipped_never_stored_before_floor=${result.skippedNeverStoredBeforeFloor} failed_rows=${result.failedRows}`,
    );
    return result;
  }

  /**
   * #4157: one ops email per month per Bangkok day, listing up to
   * FLOOR_ALERT_MAX_IDS of the member-tagged rows the floor skipped. Called from
   * a finally so a month that fails part-way still reports what it found;
   * `partial` (the read threw, or stopped at the page cap or time budget) tells
   * the reader more rows may follow. dispatch() never throws. A duplicate means
   * an earlier run today already claimed this month's email; if that send
   * reached the claim and failed, it was logged then, and the next try is the
   * next Bangkok day the month is read.
   */
  private async alertFloorSkippedMemberTags(
    cohort: string,
    ids: readonly string[],
    partial: boolean,
  ): Promise<void> {
    if (ids.length === 0) return;
    if (!this.opsAlerts) {
      this.logger.error(
        `involve_reconciliation_floor_alert_failed cohort=${cohort} status=not_wired`,
      );
      return;
    }
    const now = new Date();
    const listed = ids.slice(0, FLOOR_ALERT_MAX_IDS);
    const alert = await this.opsAlerts.dispatch({
      event: 'ops.conversion.floor_skipped_member_tag',
      occurrenceId: `floor_skipped_member_tag:${bangkokDayKey(now)}:${cohort}`,
      vars: {
        cohort,
        count: String(ids.length),
        items: listed.join(', '),
        ...(ids.length > listed.length
          ? { overflowCount: String(ids.length - listed.length) }
          : {}),
        ...(partial ? { partial: 'yes' } : {}),
        occurredAt: now.toISOString(),
      },
      batchSize: ids.length,
    });
    if (alert.status !== 'sent' && alert.status !== 'skipped_duplicate') {
      this.logger.error(
        `involve_reconciliation_floor_alert_failed cohort=${cohort} status=${alert.status}`,
      );
    }
  }

  /**
   * Our stored status (and, for the #3110 status windows, when the row last
   * changed; for #3107, whether it is approved and still waiting for Involve's
   * payment) per Involve `conversion_id` for one page of partner rows.
   * Without the model the recent window behaves as before #3098 (every row
   * passed on); an older month cannot be read safely and fails instead.
   */
  private async storedInvolveRows(
    rows: ReadonlyArray<Record<string, unknown>>,
    cohortInLookback: boolean,
    awaitingPaymentAt?: Date,
  ): Promise<Map<string, StoredInvolveRow>> {
    const statuses = new Map<string, StoredInvolveRow>();
    if (!this.conversionModel) {
      if (!cohortInLookback) {
        throw new Error('INVOLVE_RECONCILIATION_CONVERSION_MODEL_UNAVAILABLE');
      }
      return statuses;
    }
    const ids = [
      ...new Set(
        rows
          .map((row) => Number(row.conversion_id))
          .filter((id) => Number.isSafeInteger(id)),
      ),
    ];
    if (ids.length === 0) return statuses;
    const stored = await this.conversionModel
      .find(
        { conversion_id: { $in: ids }, source: INVOLVE_SOURCE_MATCH },
        {
          conversion_id: 1,
          conversion_status: 1,
          updatedAt: 1,
          source: 1,
          datetime_conversion: 1,
          partner_approved_at: 1,
          partner_paid_at: 1,
          partner_status: 1,
          // #3107: payouts GoGoCash minted are never waiting for Involve.
          offer_name: 1,
          quest_synthetic_reward: 1,
          // #3107 D3-B: an old take-back leaves the until-paid re-read.
          partner_reversal_open_at: 1,
        },
      )
      .lean<Array<Record<string, unknown>>>()
      .exec();
    for (const row of stored) {
      statuses.set(storedRowKey(row.conversion_id), {
        status: row.conversion_status,
        changedAt: row.updatedAt,
        awaitingPayment:
          awaitingPaymentAt !== undefined &&
          isAwaitingPartnerPayment(row, awaitingPaymentAt),
        openTakeBack: hasOpenTakeBackDate(row.partner_reversal_open_at),
      });
    }
    return statuses;
  }

  /**
   * #4157: the month to judge against the never-stored floor, or undefined when
   * we hold the row or could not look it up (no Conversion model), so the floor
   * only ever skips a row we know we have never stored.
   */
  private neverStoredCohort(
    storedRow: StoredInvolveRow | undefined,
    cohort: string,
  ): string | undefined {
    return storedRow || !this.conversionModel ? undefined : cohort;
  }

  async syncConversionByConversionId(conversionId?: string) {
    const target = String(conversionId ?? '').trim();
    if (!target) {
      throw new Error('INVOLVE_CONVERSION_SYNC_ID_REQUIRED');
    }
    const filter = { conversion_id: target };
    const allConversions: Array<Record<string, unknown>> = [];
    let page = 1;
    let nextPage = true;
    while (nextPage && page <= 3) {
      const response = await this.involveService.getConversionAll(
        { page, limit: 10 },
        filter,
      );
      const rows = Array.isArray(response?.data?.data)
        ? response.data.data
        : [];
      if (
        rows.some(
          (conversion: Record<string, unknown>) =>
            String(conversion.conversion_id ?? '').trim() !== target,
        )
      ) {
        throw new Error('INVOLVE_CONVERSION_SYNC_IDENTITY_MISMATCH');
      }
      allConversions.push(...rows);
      nextPage = Boolean(response?.data?.nextPage);
      page += 1;
    }
    if (nextPage) {
      throw new Error('INVOLVE_CONVERSION_SYNC_PAGE_LIMIT_EXCEEDED');
    }
    this.logger.log(
      `involve_conversion_id_sync count=${allConversions.length}`,
    );

    if (allConversions.length !== 1) {
      throw new Error('INVOLVE_CONVERSION_SYNC_CARDINALITY_MISMATCH');
    }
    for (const conversion of allConversions) {
      await this.conversionIngestService.upsertFromAuthoritativePull(
        conversion,
        'involve',
      );
    }
    return { fetched: allConversions.length };
  }

  async syncOptimiseConversions(startDate?: string, endDate?: string) {
    if (process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION !== 'true') {
      return;
    }
    if (!this.optimiseService) return;

    const start =
      startDate ||
      new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
        .toISOString()
        .split('T')[0];
    const end = endDate || new Date().toISOString().split('T')[0];

    const conversions = await this.optimiseService.getConversions(start, end);
    this.logger.log(`Optimise conversions found: ${conversions.length}`);
    for (const conversion of conversions) {
      await this.conversionIngestService.upsertFromAuthoritativePull(
        conversion,
        'optimise',
      );
    }
  }

  async syncAccesstradeConversions(startDate?: string, endDate?: string) {
    if (process.env.ENABLE_ACCESSTRADE_CONVERSION_INGESTION !== 'true') {
      return;
    }
    if (!this.accesstradeService) return;

    const start =
      startDate ||
      new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
        .toISOString()
        .split('T')[0];
    const end = endDate || new Date().toISOString().split('T')[0];

    const conversions = await this.accesstradeService.getConversions(
      start,
      end,
    );
    this.logger.log(`Accesstrade conversions found: ${conversions.length}`);
    for (const conversion of conversions) {
      await this.conversionIngestService.upsertFromAuthoritativePull(
        conversion,
        'accesstrade',
      );
    }
  }

  /**
   * #3110: the nightly re-read for Optimise and AccessTrade, which had none.
   * Whole months over the 4-month window (it covers the 30-day Confirmed and
   * 90-day Rejected windows), oldest first; each month is pulled page-capped
   * and passed row by row to the same ingest path as every partner notice,
   * whose lifecycle keeps statuses moving forward and makes a repeated row a
   * no-op. A month whose partner read fails writes nothing and is retried by
   * the next run. A network runs only while its own ingestion switch is on.
   * #3111: Impact too, behind ENABLE_IMPACT_CONVERSION_INGESTION and isImpactEnabled().
   *
   * Not covered yet: their Pending rows older than the window, which first
   * need a collision-free identity for these networks' rows.
   */
  async reconcileOtherNetworkCohorts(
    options: { budgetMs?: number } = {},
  ): Promise<OtherNetworkReRead[]> {
    const now = new Date();
    const months = recentInvolveCohorts(
      now,
      OTHER_NETWORK_REREAD_BOUNDS.months,
    );
    const today = now.toISOString().slice(0, 10);
    const networks: Array<{
      network: OtherRereadNetwork;
      enabled: boolean;
      service?: OptimiseService | AccesstradeService | ImpactService;
    }> = [
      {
        network: 'optimise',
        enabled: process.env.ENABLE_OPTIMISE_CONVERSION_INGESTION === 'true',
        service: this.optimiseService,
      },
      {
        network: 'accesstrade',
        enabled: process.env.ENABLE_ACCESSTRADE_CONVERSION_INGESTION === 'true',
        service: this.accesstradeService,
      },
      {
        network: 'impact',
        // #3111: Impact also needs its credentials and the Active-contract
        // gate (isImpactEnabled), like every other Impact production path.
        enabled:
          process.env.ENABLE_IMPACT_CONVERSION_INGESTION === 'true' &&
          isImpactEnabled(),
        service: this.impactService,
      },
    ];
    const results: OtherNetworkReRead[] = [];
    for (const { network, enabled, service } of networks) {
      const result: OtherNetworkReRead = {
        network,
        ran: false,
        months: [],
        ingested: 0,
        failedRows: 0,
        failedMonths: [],
        deferredMonths: [],
        droppedNoCurrency: 0,
      };
      results.push(result);
      if (!enabled || !service) continue;
      result.ran = true;
      result.months = [...months];
      const deadline =
        Date.now() + (options.budgetMs ?? OTHER_NETWORK_REREAD_BOUNDS.budgetMs);
      const causes = new Set<string>();
      for (const month of months) {
        if (Date.now() >= deadline) {
          result.deferredMonths.push(month);
          continue;
        }
        try {
          await this.reReadOtherNetworkMonth(
            network,
            service,
            month,
            today,
            result,
          );
        } catch (err) {
          // #6358 Part 2 A4: a refused write fence ends the run.
          if (err instanceof WriteFenceLostError) throw err;
          result.failedMonths.push(month);
          const cause = closedFailureCode(err);
          if (cause) causes.add(cause);
          this.logger.error(
            `partner_reread_month_failed network=${network} month=${month} reason=${cause ?? errorMessage(err)}`,
          );
        }
      }
      if (causes.size > 0) result.failureReason = [...causes].join('; ');
      this.logger.log(
        `partner_reread_done network=${network} ingested=${result.ingested}` +
          ` failed_rows=${result.failedRows}` +
          ` failed_months=${result.failedMonths.length}` +
          ` deferred_months=${result.deferredMonths.length}`,
      );
    }
    return results;
  }

  private async reReadOtherNetworkMonth(
    network: OtherRereadNetwork,
    service: OptimiseService | AccesstradeService | ImpactService,
    month: string,
    today: string,
    result: OtherNetworkReRead,
  ): Promise<void> {
    const { start_date: start, end_date: monthEnd } = involveCohortRange(month);
    // The current month ends today: never ask a partner for future days.
    const end = monthEnd > today ? today : monthEnd;
    // #3111: Impact also reports the Actions it dropped for a missing currency.
    // The count is kept even when the month fails.
    const report: ImpactReadReport = { droppedNoCurrency: 0 };
    const rows = await service
      .getConversions(start, end, {
        maxPages: OTHER_NETWORK_REREAD_BOUNDS.maxPagesPerMonth[network],
        ...(network === 'impact' ? { report } : {}),
      })
      .finally(() => {
        result.droppedNoCurrency += report.droppedNoCurrency;
      });
    let consecutiveRowFailures = 0;
    for (const row of rows) {
      try {
        await this.conversionIngestService.upsertFromAuthoritativePull(
          row,
          network,
        );
        result.ingested += 1;
        consecutiveRowFailures = 0;
        const savedId = partnerRowId(row);
        if (savedId) (result.savedConversionIds ??= []).push(savedId);
      } catch (err) {
        // #6358 Part 2 A4: a refused write fence is not a failed row.
        if (err instanceof WriteFenceLostError) throw err;
        result.failedRows += 1;
        consecutiveRowFailures += 1;
        // #6358 review of #6550: named for this partner's health, and logged
        // as the Involve re-read logs it: the id and the error's type and
        // code, never its message.
        const id = partnerRowId(row) ?? '(no id)';
        (result.failedConversionIds ??= []).push(id);
        this.logger.error(
          `partner_reread_row_failed network=${network} month=${month} conversion_id=${id} reason=${rowFailureReason(err)}`,
        );
        if (
          consecutiveRowFailures >=
          OTHER_NETWORK_REREAD_BOUNDS.maxConsecutiveRowFailures
        ) {
          throw new Error(
            `PARTNER_REREAD_ROW_FAILURES: ${consecutiveRowFailures} in a row`,
          );
        }
      }
    }
  }
}
