/**
 * Utility functions for the Involve pending conversion cohort audit (#2092).
 *
 * Provides pure classification logic, pipeline generation, and report formatting
 * to audit conversions stuck in `pending` status across historical monthly cohorts.
 */

import mongoose from 'mongoose';
import {
  cutMoney2,
  cutMoney2Expression,
  sumMoneyLines,
} from '../withdraw/cut-money';

export type CohortVerdict = 'FROZEN' | 'SETTLING' | 'RESOLVED';

export interface CohortAuditStats {
  cohort: string; // 'YYYY-MM'
  totalCount: number;
  pendingCount: number;
  approvedCount: number;
  paidCount: number;
  rejectedCount: number;
  quarantinedCount: number;
  pendingPayoutThb: number;
  newestUpdatedAt: Date | null;
}

export interface EvaluatedCohortAuditRow extends CohortAuditStats {
  daysSinceCohortEnd: number;
  daysSinceLastTouch: number;
  verdict: CohortVerdict;
  pendingRatio: number;
}

export interface AuditSummaryReport {
  rows: EvaluatedCohortAuditRow[];
  totalConversions: number;
  totalPending: number;
  totalFrozenPending: number;
  totalLockedPayoutThb: number;
  frozenCohorts: string[];
}

/**
 * Calculates end date for a given YYYY-MM cohort string.
 */
export function getCohortEndUtc(cohort: string): Date {
  const match = /^(\d{4})-(\d{2})$/.exec(cohort.trim());
  if (!match) {
    throw new Error(`INVALID_COHORT_FORMAT: expected YYYY-MM, got "${cohort}"`);
  }
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  if (month < 1 || month > 12) {
    throw new Error(`INVALID_COHORT_MONTH: ${month}`);
  }
  // Start of next month in UTC minus 1 millisecond
  const nextMonth = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
  return new Date(nextMonth.getTime() - 1);
}

/**
 * Classifies the operational health of a monthly conversion cohort.
 *
 * Rules:
 * - RESOLVED: 0 pending rows, or pending is < 2% of cohort (negligible residual).
 * - FROZEN: Cohort ended > 30 days ago, has pending rows, and newest pending
 *   update was >= 14 days ago (meaning the 30-day sliding pull window has passed
 *   and rows have stopped receiving updates).
 * - SETTLING: Cohort is recent (ended <= 30 days ago) or has had active updates
 *   in the last 14 days.
 */
export function classifyCohortHealth(
  stats: CohortAuditStats,
  now: Date = new Date(),
): {
  daysSinceCohortEnd: number;
  daysSinceLastTouch: number;
  verdict: CohortVerdict;
  pendingRatio: number;
} {
  const { cohort, totalCount, pendingCount, newestUpdatedAt } = stats;

  if (totalCount === 0 || pendingCount === 0) {
    return {
      daysSinceCohortEnd: 0,
      daysSinceLastTouch: 0,
      verdict: 'RESOLVED',
      pendingRatio: 0,
    };
  }

  const pendingRatio = totalCount > 0 ? pendingCount / totalCount : 0;
  const cohortEnd = getCohortEndUtc(cohort);
  const nowMs = now.getTime();
  const cohortEndMs = cohortEnd.getTime();

  const daysSinceCohortEnd = Math.max(
    0,
    Math.floor((nowMs - cohortEndMs) / (24 * 60 * 60 * 1000)),
  );

  const daysSinceLastTouch = newestUpdatedAt
    ? Math.max(
        0,
        Math.floor((nowMs - newestUpdatedAt.getTime()) / (24 * 60 * 60 * 1000)),
      )
    : daysSinceCohortEnd;

  let verdict: CohortVerdict = 'SETTLING';

  if (pendingRatio < 0.02) {
    verdict = 'RESOLVED';
  } else if (daysSinceCohortEnd > 30 && daysSinceLastTouch >= 14) {
    verdict = 'FROZEN';
  } else if (daysSinceCohortEnd > 60 && pendingCount > 10) {
    verdict = 'FROZEN';
  }

  return {
    daysSinceCohortEnd,
    daysSinceLastTouch,
    verdict,
    pendingRatio,
  };
}

/**
 * Builds the MongoDB aggregation pipeline to group conversions by monthly cohort.
 */
export function buildCohortAggregationPipeline(filter?: {
  source?: string;
  cohort?: string;
}): Array<Record<string, unknown>> {
  const source = filter?.source || 'involve';
  const pipeline: Array<Record<string, unknown>> = [
    {
      $match: {
        $or: [
          { source },
          { source: mongoose.trusted({ $exists: false }) },
          { source: null },
        ],
        datetime_conversion: mongoose.trusted({ $exists: true, $ne: null }),
        // A minted referral bonus carries a negative conversion id and is not an
        // Involve order, so it never counts in a cohort (#3484 S2a). The nightly
        // month discovery applies the same guard.
        conversion_id: mongoose.trusted({ $gt: 0 }),
      },
    },
    {
      $project: {
        cohort: mongoose.trusted({
          $dateToString: {
            format: '%Y-%m',
            date: '$datetime_conversion',
          },
        }),
        conversion_status: 1,
        payout: mongoose.trusted({ $ifNull: ['$payout', 0] }),
        updatedAt: 1,
      },
    },
  ];

  if (filter?.cohort) {
    pipeline.push({
      $match: { cohort: filter.cohort },
    });
  }

  pipeline.push(
    {
      $group: {
        _id: '$cohort',
        totalCount: mongoose.trusted({ $sum: 1 }),
        pendingCount: mongoose.trusted({
          $sum: { $cond: [{ $eq: ['$conversion_status', 'pending'] }, 1, 0] },
        }),
        approvedCount: mongoose.trusted({
          $sum: { $cond: [{ $eq: ['$conversion_status', 'approved'] }, 1, 0] },
        }),
        paidCount: mongoose.trusted({
          $sum: { $cond: [{ $eq: ['$conversion_status', 'paid'] }, 1, 0] },
        }),
        rejectedCount: mongoose.trusted({
          $sum: { $cond: [{ $eq: ['$conversion_status', 'rejected'] }, 1, 0] },
        }),
        quarantinedCount: mongoose.trusted({
          $sum: {
            $cond: [{ $eq: ['$conversion_status', 'quarantined'] }, 1, 0],
          },
        }),
        // #3106: each pending payout is cut to 2 decimals before it is added.
        // A payout that is not a number adds nothing, as `$sum` would skip it.
        pendingPayoutThb: mongoose.trusted({
          $sum: {
            $cond: [
              {
                $and: [
                  { $eq: ['$conversion_status', 'pending'] },
                  { $isNumber: '$payout' },
                ],
              },
              cutMoney2Expression('$payout'),
              0,
            ],
          },
        }),
        newestUpdatedAt: mongoose.trusted({
          $max: {
            $cond: [
              { $eq: ['$conversion_status', 'pending'] },
              '$updatedAt',
              null,
            ],
          },
        }),
      },
    },
    { $sort: { _id: 1 } },
  );

  return pipeline;
}

/**
 * Compiles stats into an evaluated summary report.
 */
export function compileAuditSummary(
  statsList: CohortAuditStats[],
  now: Date = new Date(),
): AuditSummaryReport {
  let totalConversions = 0;
  let totalPending = 0;
  let totalFrozenPending = 0;
  const lockedPayoutLines: number[] = [];
  const frozenCohorts: string[] = [];

  const rows: EvaluatedCohortAuditRow[] = statsList.map((stats) => {
    const evaluated = classifyCohortHealth(stats, now);
    totalConversions += stats.totalCount;
    totalPending += stats.pendingCount;
    lockedPayoutLines.push(stats.pendingPayoutThb);

    if (evaluated.verdict === 'FROZEN') {
      totalFrozenPending += stats.pendingCount;
      frozenCohorts.push(stats.cohort);
    }

    return {
      ...stats,
      ...evaluated,
    };
  });

  return {
    rows,
    totalConversions,
    totalPending,
    totalFrozenPending,
    // #3106: the sum of the cohort lines, each already cut, never rounded.
    totalLockedPayoutThb: sumMoneyLines(lockedPayoutLines),
    frozenCohorts,
  };
}

/**
 * Formats evaluated rows into a clean terminal report string.
 */
export function formatCohortAuditReport(report: AuditSummaryReport): string {
  const pad = (s: unknown, width: number, rightAlign = false) => {
    const str = String(s ?? '');
    return rightAlign ? str.padStart(width) : str.padEnd(width);
  };

  const lines: string[] = [];
  lines.push(
    '========================================================================================================',
  );
  lines.push(
    '  INVOLVE ASIA CONVERSION RECONCILIATION AUDIT (READ-ONLY) — #2092',
  );
  lines.push(
    '========================================================================================================',
  );
  lines.push(
    [
      pad('Cohort', 9),
      pad('Total', 8, true),
      pad('Pending', 9, true),
      pad('Approved', 9, true),
      pad('Paid', 7, true),
      pad('Rej/Quar', 9, true),
      pad('Pending THB', 14, true),
      pad('Last Touched', 13),
      pad('Dormant', 8, true),
      pad('Verdict', 9),
    ].join(' | '),
  );
  lines.push(
    '----------+----------+-----------+-----------+---------+-----------+----------------+---------------+----------+----------',
  );

  for (const row of report.rows) {
    const lastTouchStr = row.newestUpdatedAt
      ? row.newestUpdatedAt.toISOString().split('T')[0]
      : 'never';
    const dormantStr = `${row.daysSinceLastTouch}d`;
    lines.push(
      [
        pad(row.cohort, 9),
        pad(row.totalCount.toLocaleString(), 8, true),
        pad(row.pendingCount.toLocaleString(), 9, true),
        pad(row.approvedCount.toLocaleString(), 9, true),
        pad(row.paidCount.toLocaleString(), 7, true),
        pad(
          (row.rejectedCount + row.quarantinedCount).toLocaleString(),
          9,
          true,
        ),
        pad(cutMoney2(row.pendingPayoutThb).toFixed(2), 14, true),
        pad(lastTouchStr, 13),
        pad(dormantStr, 8, true),
        pad(row.verdict, 9),
      ].join(' | '),
    );
  }

  lines.push(
    '========================================================================================================',
  );
  lines.push(
    `Total Conversions Audited:     ${report.totalConversions.toLocaleString()}`,
  );
  lines.push(
    `Total Pending Conversions:     ${report.totalPending.toLocaleString()}`,
  );
  lines.push(
    `Total Frozen Pending:          ${report.totalFrozenPending.toLocaleString()} (across ${report.frozenCohorts.length} cohorts)`,
  );
  lines.push(
    `Total Locked Pending Payout:   ${report.totalLockedPayoutThb.toLocaleString()} THB`,
  );

  if (report.frozenCohorts.length > 0) {
    lines.push(
      `Recommended Next Step:         Run reconciliation backstop for frozen cohorts: ${report.frozenCohorts.join(', ')}`,
    );
  } else {
    lines.push(
      'Recommended Next Step:         All historical cohorts resolved; no frozen backlog found.',
    );
  }
  lines.push(
    '========================================================================================================',
  );

  return lines.join('\n');
}
