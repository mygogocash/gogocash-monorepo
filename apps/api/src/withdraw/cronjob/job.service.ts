import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { InvolveService } from 'src/involve/involve.service';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { OptimiseService } from 'src/optimise/optimise.service';
import { AccesstradeService } from 'src/accesstrade/accesstrade.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import {
  Conversion,
  ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';
import {
  MissionOrder,
  type MissionOrderDocument,
} from 'src/offer/schemas/missing-order.schema';
import {
  CONFIRMED_CONVERSION_STATUSES,
  CONFIRMED_REREAD_DAYS,
  INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
  OPEN_CLAIM_STATUSES,
  REJECTED_CONVERSION_STATUSES,
  REJECTED_REREAD_DAYS,
  involveCohortRange,
  involveCohortsBetween,
  recentInvolveCohorts,
  rereadWindowStart,
  selectStatusBasedReconciliationCohorts,
} from './involve-reconciliation-cohorts';
import { PartnerRereadHealthService } from './partner-reread-health.service';

/** @deprecated import from `./involve-reconciliation-cohorts` — kept for admin callers. */
export { involveCohortRange };

/** Options for {@link JobService.reconcileInvolveHistoricalCohorts} (#3098, #3110). */
export type ReconcileInvolveHistoricalCohortsOptions = {
  /**
   * Legacy fixed recent window in calendar months. Used when status-based
   * selection is off. Default 4.
   */
  monthsBack?: number;
  /**
   * #3098 synonym for status-based selection. Prefer `includeByStatus`.
   * When true (cron default via includeByStatus), Pending is always re-read,
   * Confirmed for 30 days, Rejected for 90 days, plus open-claim months.
   */
  includeAllPending?: boolean;
  /**
   * #3110 status-based cohort selection (Pending always / Confirmed 30d /
   * Rejected 90d / open claims). Cron default.
   */
  includeByStatus?: boolean;
  /**
   * Explicit cohort list (`YYYY-MM`). When set, skips discovery and pulls
   * exactly these months (one-off Jan–May backfill).
   */
  cohorts?: string[];
  /**
   * When true (cron default), also pull Optimise / AccessTrade for the same
   * status window when their ENABLE_* ingestion flags are on.
   */
  includeOtherNetworks?: boolean;
};

const INVOLVE_SOURCE_MATCH = {
  $or: [
    { source: 'involve' },
    { source: { $exists: false } },
    { source: null },
  ],
};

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
    @Optional()
    @InjectModel(Conversion.name)
    private readonly conversionModel?: Model<ConversionDocument>,
    @Optional()
    @InjectModel(MissionOrder.name)
    private readonly missionOrderModel?: Model<MissionOrderDocument>,
    @Optional()
    private readonly partnerRereadHealth?: PartnerRereadHealthService,
  ) {
    this.start = new Date(this.start_date).toISOString().split('T')[0];
    this.end = new Date(this.end_date).toISOString().split('T')[0];
  }

  /**
   * Every Involve conversion reported for a date range, all pages. Read-only:
   * the admin "Refresh from partner" preview (#2889) diffs this against stored
   * rows before anything is written, and `syncConversion` ingests it.
   */
  async fetchInvolveConversionRange(
    range: { start_date: string; end_date: string },
    conversion_ids?: string,
  ): Promise<Array<Record<string, unknown>>> {
    const { start_date: start, end_date: end } = range;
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
    return allConversions;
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
    const allConversions = await this.fetchInvolveConversionRange(
      { start_date: start, end_date: end },
      conversion_ids,
    );

    if (allConversions?.length === 0) return { ingested: 0 };
    for (const conversion of allConversions) {
      await this.conversionIngestService.upsertFromAuthoritativePull(
        conversion,
        'involve',
      );
    }
    this.logger.log(`done: ${allConversions?.length}`);
    return { ingested: allConversions.length };
  }

  /**
   * Distinct `YYYY-MM` cohorts that still have Pending Involve conversions.
   * Used so old Pending rows keep being re-read until final (#3098, #3110).
   */
  async listInvolvePendingCohorts(): Promise<string[]> {
    return this.listInvolveCohortsByStatus(['pending']);
  }

  /**
   * Purchase months of Confirmed conversions updated inside the 30-day window.
   */
  async listInvolveConfirmedRecentCohorts(
    now: Date = new Date(),
  ): Promise<string[]> {
    return this.listInvolveCohortsByStatus(
      [...CONFIRMED_CONVERSION_STATUSES],
      rereadWindowStart(now, CONFIRMED_REREAD_DAYS),
    );
  }

  /**
   * Purchase months of Rejected conversions updated inside the 90-day window.
   */
  async listInvolveRejectedRecentCohorts(
    now: Date = new Date(),
  ): Promise<string[]> {
    return this.listInvolveCohortsByStatus(
      [...REJECTED_CONVERSION_STATUSES],
      rereadWindowStart(now, REJECTED_REREAD_DAYS),
    );
  }

  /**
   * Purchase months of open missing-order claims (#3110 — oldest open claim).
   */
  async listOpenClaimCohorts(): Promise<string[]> {
    if (!this.missionOrderModel) {
      this.logger.warn(
        'listOpenClaimCohorts: MissionOrder model unavailable; open-claim lookback skipped',
      );
      return [];
    }
    const rows = await this.missionOrderModel
      .aggregate<{ _id: string }>([
        {
          $match: {
            status: { $in: [...OPEN_CLAIM_STATUSES] },
            $or: [
              { purchase_date: { $exists: true, $ne: null } },
              {
                purchaseDate: {
                  $exists: true,
                  $nin: [null, ''],
                },
              },
            ],
          },
        },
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
        { $match: { purchase: { $ne: null } } },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m',
                date: '$purchase',
              },
            },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return rows
      .map((row) => String(row._id ?? '').trim())
      .filter((cohort) => cohort.length > 0);
  }

  private async listInvolveCohortsByStatus(
    statuses: string[],
    updatedSince?: Date,
  ): Promise<string[]> {
    if (!this.conversionModel) {
      this.logger.warn(
        'listInvolveCohortsByStatus: Conversion model unavailable; lookback skipped',
      );
      return [];
    }
    const match: Record<string, unknown> = {
      conversion_status: { $in: statuses },
      datetime_conversion: { $exists: true, $ne: null },
      ...INVOLVE_SOURCE_MATCH,
    };
    if (updatedSince) {
      match.updatedAt = { $gte: updatedSince };
    }
    const rows = await this.conversionModel
      .aggregate<{ _id: string }>([
        { $match: match },
        {
          $group: {
            _id: {
              $dateToString: {
                format: '%Y-%m',
                date: '$datetime_conversion',
              },
            },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return rows
      .map((row) => String(row._id ?? '').trim())
      .filter((cohort) => cohort.length > 0);
  }

  /**
   * Reconciles Involve conversions across monthly cohorts (#2092, #3098, #3110).
   *
   * Accepts a legacy numeric `monthsBack` (fixed recent window) or an options
   * object. Cron uses `{ includeByStatus: true, includeOtherNetworks: true }`
   * so Pending is always re-read, Confirmed for 30 days, Rejected for 90 days,
   * and open-claim months are included. A failed month fails the whole run.
   */
  async reconcileInvolveHistoricalCohorts(
    monthsBackOrOptions:
      | number
      | ReconcileInvolveHistoricalCohortsOptions = INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS,
  ): Promise<{
    cohorts: Array<{
      cohort: string;
      start: string;
      end: string;
      ingested: number;
    }>;
    totalIngested: number;
    skipped?: boolean;
    selectedCohorts?: string[];
  }> {
    if (process.env.INVOLVE_RECONCILIATION_ENABLED === 'false') {
      this.logger.log(
        'Involve historical reconciliation disabled via INVOLVE_RECONCILIATION_ENABLED=false',
      );
      await this.partnerRereadHealth?.recordRun({ kind: 'skipped' });
      return { cohorts: [], totalIngested: 0, skipped: true };
    }

    const options: ReconcileInvolveHistoricalCohortsOptions =
      typeof monthsBackOrOptions === 'number'
        ? { monthsBack: monthsBackOrOptions, includeAllPending: false }
        : monthsBackOrOptions;

    const monthsBack =
      options.monthsBack ?? INVOLVE_FINAL_STATUS_LOOKBACK_MONTHS;
    const now = new Date();
    const byStatus =
      options.includeByStatus === true || options.includeAllPending === true;

    let cohortKeys: string[];
    try {
      if (options.cohorts && options.cohorts.length > 0) {
        cohortKeys = [...options.cohorts];
      } else if (byStatus) {
        const [
          pendingCohorts,
          confirmedRecentCohorts,
          rejectedRecentCohorts,
          openClaimCohorts,
        ] = await Promise.all([
          this.listInvolvePendingCohorts(),
          this.listInvolveConfirmedRecentCohorts(now),
          this.listInvolveRejectedRecentCohorts(now),
          this.listOpenClaimCohorts(),
        ]);
        cohortKeys = selectStatusBasedReconciliationCohorts({
          pendingCohorts,
          confirmedRecentCohorts,
          rejectedRecentCohorts,
          openClaimCohorts,
        });
        this.logger.log(
          `Involve status-based cohorts (#3110): ${cohortKeys.join(', ') || '(none)'} (pending=${pendingCohorts.length} confirmedRecent=${confirmedRecentCohorts.length} rejectedRecent=${rejectedRecentCohorts.length} openClaims=${openClaimCohorts.length})`,
        );
      } else {
        cohortKeys = recentInvolveCohorts(now, monthsBack);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await this.partnerRereadHealth?.recordRun({
        kind: 'failed',
        reason: `cohort discovery: ${reason}`,
      });
      throw err;
    }

    const results: Array<{
      cohort: string;
      start: string;
      end: string;
      ingested: number;
    }> = [];
    let totalIngested = 0;

    try {
      for (const cohort of cohortKeys) {
        const { start_date: start, end_date: end } = involveCohortRange(cohort);

        this.logger.log(
          `Reconciling Involve cohort ${cohort} [${start}..${end}]...`,
        );
        // Failed month = failed run (#3110): do not swallow and continue.
        const syncResult = await this.syncConversion(undefined, {
          start_date: start,
          end_date: end,
        });
        const count = syncResult?.ingested ?? 0;
        results.push({ cohort, start, end, ingested: count });
        totalIngested += count;
      }

      if (options.includeOtherNetworks) {
        await this.syncOtherNetworksForStatusWindow(cohortKeys, now);
      }

      await this.partnerRereadHealth?.recordRun({
        kind: 'ok',
        ingested: totalIngested,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.error(`Involve historical reconciliation failed: ${reason}`);
      await this.partnerRereadHealth?.recordRun({ kind: 'failed', reason });
      throw err;
    }

    this.logger.log(
      `Involve historical reconciliation completed: ${totalIngested} conversions ingested across ${results.length} cohorts.`,
    );
    return { cohorts: results, totalIngested, selectedCohorts: cohortKeys };
  }

  /**
   * Optimise / AccessTrade share the same status windows when their worker
   * flags are on (#3110 C5). Date range = oldest selected Involve cohort
   * through today, or the Rejected 90-day window when no Involve cohorts.
   */
  private async syncOtherNetworksForStatusWindow(
    involveCohorts: readonly string[],
    now: Date,
  ): Promise<void> {
    const end = now.toISOString().split('T')[0];
    let start: string;
    if (involveCohorts.length > 0) {
      start = involveCohortRange(involveCohorts[0]).start_date;
    } else {
      start = rereadWindowStart(now, REJECTED_REREAD_DAYS)
        .toISOString()
        .split('T')[0];
    }
    await this.syncOptimiseConversions(start, end);
    await this.syncAccesstradeConversions(start, end);
  }

  /**
   * One-off inclusive cohort range pull (dry-run helper / CLI apply path).
   * Example: Jan–May 2026 stuck Pending backlog (#3098).
   */
  async reconcileInvolveCohortRange(
    fromCohort: string,
    toCohort: string,
  ): Promise<{
    cohorts: Array<{
      cohort: string;
      start: string;
      end: string;
      ingested: number;
    }>;
    totalIngested: number;
    skipped?: boolean;
    selectedCohorts?: string[];
  }> {
    return this.reconcileInvolveHistoricalCohorts({
      cohorts: involveCohortsBetween(fromCohort, toCohort),
    });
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
}

/** Re-export cohort helpers used by admin money-ops / CLI (stable import paths). */
export {
  involveCohortsBetween,
  selectInvolveReconciliationCohorts,
  selectStatusBasedReconciliationCohorts,
} from './involve-reconciliation-cohorts';
