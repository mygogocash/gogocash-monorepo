import { Injectable, Logger, Optional } from '@nestjs/common';
import { InvolveService } from 'src/involve/involve.service';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { OptimiseService } from 'src/optimise/optimise.service';
import { AccesstradeService } from 'src/accesstrade/accesstrade.service';
import { AnalyticsService } from 'src/analytics/analytics.service';

/**
 * `YYYY-MM` → the first and last calendar day of that month (UTC), the range
 * the Involve cohort reconciliation pulls. Shared by the monthly backstop and
 * the admin "Refresh from partner" action (#2889) so both pull the same days.
 */
export function involveCohortRange(cohort: string): {
  start_date: string;
  end_date: string;
} {
  const match = /^(\d{4})-(\d{2})$/.exec(cohort);
  const month = match ? Number(match[2]) : 0;
  if (!match || month < 1 || month > 12) {
    throw new Error(`INVALID_COHORT: expected YYYY-MM, got "${cohort}"`);
  }
  const year = Number(match[1]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start_date: `${cohort}-01`,
    end_date: `${cohort}-${String(lastDay).padStart(2, '0')}`,
  };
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
   * Reconciles Involve conversions across historical monthly cohorts (#2092).
   *
   * By default, pulls active monthly cohorts up to `monthsBack` in the past
   * (e.g. 4 months: current month + past 3 months, covering the full 90-120 day
   * e-commerce reconciliation lifecycle).
   */
  async reconcileInvolveHistoricalCohorts(monthsBack = 4): Promise<{
    cohorts: Array<{
      cohort: string;
      start: string;
      end: string;
      ingested: number;
    }>;
    totalIngested: number;
    skipped?: boolean;
  }> {
    if (process.env.INVOLVE_RECONCILIATION_ENABLED === 'false') {
      this.logger.log(
        'Involve historical reconciliation disabled via INVOLVE_RECONCILIATION_ENABLED=false',
      );
      return { cohorts: [], totalIngested: 0, skipped: true };
    }

    const now = new Date();
    const results: Array<{
      cohort: string;
      start: string;
      end: string;
      ingested: number;
    }> = [];
    let totalIngested = 0;

    for (let m = monthsBack - 1; m >= 0; m--) {
      const d = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - m, 1),
      );
      const cohort = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const { start_date: start, end_date: end } = involveCohortRange(cohort);

      this.logger.log(
        `Reconciling Involve cohort ${cohort} [${start}..${end}]...`,
      );
      try {
        const syncResult = await this.syncConversion(undefined, {
          start_date: start,
          end_date: end,
        });
        const count = syncResult?.ingested ?? 0;
        results.push({ cohort, start, end, ingested: count });
        totalIngested += count;
      } catch (err) {
        this.logger.error(
          `Failed to reconcile cohort ${cohort}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.logger.log(
      `Involve historical reconciliation completed: ${totalIngested} conversions ingested across ${results.length} cohorts.`,
    );
    return { cohorts: results, totalIngested };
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
