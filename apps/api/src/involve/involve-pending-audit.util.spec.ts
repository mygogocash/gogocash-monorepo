import {
  buildCohortAggregationPipeline,
  classifyCohortHealth,
  compileAuditSummary,
  formatCohortAuditReport,
  getCohortEndUtc,
  CohortAuditStats,
} from './involve-pending-audit.util';
import { sumAccumulator } from '../test-support/payout-new-evaluator';

describe('involve-pending-audit.util', () => {
  describe('getCohortEndUtc', () => {
    it('returns the last millisecond of the cohort month in UTC', () => {
      const juneEnd = getCohortEndUtc('2026-06');
      expect(juneEnd.toISOString()).toBe('2026-06-30T23:59:59.999Z');

      const decEnd = getCohortEndUtc('2026-12');
      expect(decEnd.toISOString()).toBe('2026-12-31T23:59:59.999Z');

      const febEnd = getCohortEndUtc('2026-02');
      expect(febEnd.toISOString()).toBe('2026-02-28T23:59:59.999Z');
    });

    it('rejects invalid cohort strings', () => {
      expect(() => getCohortEndUtc('2026')).toThrow('INVALID_COHORT_FORMAT');
      expect(() => getCohortEndUtc('2026-13')).toThrow('INVALID_COHORT_MONTH');
      expect(() => getCohortEndUtc('invalid')).toThrow('INVALID_COHORT_FORMAT');
    });
  });

  describe('classifyCohortHealth', () => {
    const fakeNow = new Date('2026-09-03T12:00:00.000Z');

    it('classifies zero pending as RESOLVED', () => {
      const stats: CohortAuditStats = {
        cohort: '2026-04',
        totalCount: 2000,
        pendingCount: 0,
        approvedCount: 1950,
        paidCount: 0,
        rejectedCount: 50,
        quarantinedCount: 0,
        pendingPayoutThb: 0,
        newestUpdatedAt: null,
      };
      const result = classifyCohortHealth(stats, fakeNow);
      expect(result.verdict).toBe('RESOLVED');
      expect(result.pendingRatio).toBe(0);
    });

    it('classifies low residual pending (<2%) as RESOLVED', () => {
      const stats: CohortAuditStats = {
        cohort: '2026-04',
        totalCount: 2000,
        pendingCount: 20, // 1%
        approvedCount: 1900,
        paidCount: 0,
        rejectedCount: 80,
        quarantinedCount: 0,
        pendingPayoutThb: 100,
        newestUpdatedAt: new Date('2026-07-01'),
      };
      const result = classifyCohortHealth(stats, fakeNow);
      expect(result.verdict).toBe('RESOLVED');
    });

    it('classifies aged cohort with dormant pending rows as FROZEN', () => {
      // June 2026: ended 2026-06-30 (>60 days ago), last touched 2026-07-30 (>30 days dormant)
      const stats: CohortAuditStats = {
        cohort: '2026-06',
        totalCount: 2551,
        pendingCount: 2024,
        approvedCount: 527,
        paidCount: 0,
        rejectedCount: 0,
        quarantinedCount: 0,
        pendingPayoutThb: 10214.5,
        newestUpdatedAt: new Date('2026-07-30T10:00:00.000Z'),
      };
      const result = classifyCohortHealth(stats, fakeNow);
      expect(result.verdict).toBe('FROZEN');
      expect(result.daysSinceCohortEnd).toBeGreaterThan(60);
      expect(result.daysSinceLastTouch).toBeGreaterThan(30);
    });

    it('classifies current/recent cohort with recent activity as SETTLING', () => {
      // August 2026: ended 2026-08-31 (~3 days ago), last touched 2026-09-02
      const stats: CohortAuditStats = {
        cohort: '2026-08',
        totalCount: 1704,
        pendingCount: 1669,
        approvedCount: 30,
        paidCount: 0,
        rejectedCount: 5,
        quarantinedCount: 0,
        pendingPayoutThb: 9000,
        newestUpdatedAt: new Date('2026-09-02T10:00:00.000Z'),
      };
      const result = classifyCohortHealth(stats, fakeNow);
      expect(result.verdict).toBe('SETTLING');
      expect(result.daysSinceCohortEnd).toBeLessThanOrEqual(30);
    });
  });

  describe('buildCohortAggregationPipeline', () => {
    it('produces valid pipeline structure with default involve match', () => {
      const pipeline = buildCohortAggregationPipeline();
      expect(pipeline).toBeInstanceOf(Array);
      expect(pipeline.length).toBeGreaterThanOrEqual(3);

      const matchStage = pipeline[0] as {
        $match: { $or: Array<{ source?: string }> };
      };
      expect(matchStage.$match.$or).toContainEqual({ source: 'involve' });
    });

    it('leaves minted referral bonus rows out, which carry a negative conversion id (#3484 S2a)', () => {
      const matchStage = buildCohortAggregationPipeline()[0] as {
        $match: Record<string, unknown>;
      };
      expect(matchStage.$match).toMatchObject({ conversion_id: { $gt: 0 } });
    });

    it('adds cohort filter stage when cohort parameter provided', () => {
      const pipeline = buildCohortAggregationPipeline({ cohort: '2026-07' });
      const cohortMatch = pipeline.find(
        (stage: any) => stage?.$match && 'cohort' in stage.$match,
      );
      expect(cohortMatch).toBeDefined();
    });
  });

  describe('pending payout money is cut, never rounded (#3106)', () => {
    const stats = (
      cohort: string,
      pendingPayoutThb: number,
    ): CohortAuditStats => ({
      cohort,
      totalCount: 10,
      pendingCount: 5,
      approvedCount: 5,
      paidCount: 0,
      rejectedCount: 0,
      quarantinedCount: 0,
      pendingPayoutThb,
      newestUpdatedAt: new Date('2026-09-01T00:00:00.000Z'),
    });

    it('given cohort payouts past 2 decimals > then the row and the total are cut lines', () => {
      const report = compileAuditSummary(
        [stats('2026-05', 24.958), stats('2026-06', 0.999)],
        new Date('2026-09-03T12:00:00.000Z'),
      );

      // 24.95 + 0.99, never a rounding of 25.957.
      expect(report.totalLockedPayoutThb).toBe(25.94);
      const formatted = formatCohortAuditReport(report);
      expect(formatted).toContain('24.95');
      expect(formatted).not.toContain('24.96');
      expect(formatted).toContain('Total Locked Pending Payout:   25.94 THB');
    });

    it('given pending rows past 2 decimals > then the pipeline adds each payout cut', () => {
      const group = buildCohortAggregationPipeline().find(
        (stage) => '$group' in (stage as Record<string, unknown>),
      ) as { $group: Record<string, unknown> };
      const rows = [
        { conversion_status: 'pending', payout: 24.958 },
        { conversion_status: 'pending', payout: 0.999 },
        { conversion_status: 'approved', payout: 5 },
        // A payout that is not a number adds nothing, as $sum skips it.
        { conversion_status: 'pending', payout: 'n/a' },
      ];

      expect(sumAccumulator(group.$group.pendingPayoutThb, rows)).toBeCloseTo(
        25.94,
        9,
      );
    });
  });

  describe('compileAuditSummary & formatCohortAuditReport', () => {
    it('aggregates stats and formats report with recommendations', () => {
      const fakeNow = new Date('2026-09-03T12:00:00.000Z');
      const statsList: CohortAuditStats[] = [
        {
          cohort: '2026-05',
          totalCount: 2000,
          pendingCount: 10,
          approvedCount: 1980,
          paidCount: 0,
          rejectedCount: 10,
          quarantinedCount: 0,
          pendingPayoutThb: 50,
          newestUpdatedAt: new Date('2026-07-24T00:00:00.000Z'),
        },
        {
          cohort: '2026-06',
          totalCount: 2500,
          pendingCount: 2000,
          approvedCount: 500,
          paidCount: 0,
          rejectedCount: 0,
          quarantinedCount: 0,
          pendingPayoutThb: 10000,
          newestUpdatedAt: new Date('2026-07-30T00:00:00.000Z'),
        },
      ];

      const report = compileAuditSummary(statsList, fakeNow);
      expect(report.totalConversions).toBe(4500);
      expect(report.totalPending).toBe(2010);
      expect(report.totalFrozenPending).toBe(2000);
      expect(report.frozenCohorts).toEqual(['2026-06']);

      const formatted = formatCohortAuditReport(report);
      expect(formatted).toContain('2026-06');
      expect(formatted).toContain('FROZEN');
      expect(formatted).toContain('RESOLVED');
      expect(formatted).toContain('Total Frozen Pending:          2,000');
      expect(formatted).toContain(
        'Run reconciliation backstop for frozen cohorts: 2026-06',
      );
    });
  });
});
