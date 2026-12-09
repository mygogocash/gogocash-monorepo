/**
 * Involve Asia pending conversion cohort reconciliation runner (#2092, #3098, #3110).
 *
 * Pulls authoritative conversion statuses from Involve Asia for historical
 * monthly cohorts that contain conversions stuck in `pending` status.
 *
 * In --dry-run mode (default), executes the read-only audit across target cohorts
 * and reports the number of pending rows, dormancy, and locked THB amounts.
 * With --from/--to, the dry run scopes the report to that inclusive month
 * range (e.g. Jan-May 2026 for #3098) and writes nothing.
 *
 * In --apply mode (requires --confirm), boots the NestJS application context
 * and runs JobService reconciliation, which fetches authoritative statuses
 * from the Involve API and ingests them through
 * `ConversionIngestService.upsertFromAuthoritativePull()`:
 *   - `--from=YYYY-MM --to=YYYY-MM` -> exact inclusive month range
 *   - `--include-all-pending` -> the nightly rule (4 months + older Pending)
 *   - `--by-status` (with `--include-all-pending`) -> also the #3110 status
 *     months: Confirmed changed in 30 days, Rejected in 90, open claims
 *   - `--months=N` (or no flag) -> fixed recent window (legacy)
 * Months older than the 4-month window only re-read rows still Pending (or
 * never stored), within the same per-run limits as the nightly cron. A row
 * never stored is passed on only from 2026-01 on, in every month (#4157).
 *
 * Usage:
 *   # Preview only (writes nothing):
 *   npm run reconcile:involve-pending-cohorts
 *   npm run reconcile:involve-pending-cohorts -- --dry-run
 *
 *   # Preview the Jan-May 2026 backlog (#3098):
 *   npm run reconcile:involve-pending-cohorts -- --dry-run --from=2026-01 --to=2026-05
 *
 *   # Apply reconciliation across past 4 months (fixed window):
 *   MONGO_URI='<uri>' npm run reconcile:involve-pending-cohorts -- --apply --confirm --months=4
 *
 *   # Apply an exact month range (founder-authorized production only):
 *   MONGO_URI='<uri>' npm run reconcile:involve-pending-cohorts -- --apply --confirm --from=2026-01 --to=2026-05
 *
 *   # Apply the nightly rule (4 months + every older Pending month):
 *   MONGO_URI='<uri>' npm run reconcile:involve-pending-cohorts -- --apply --confirm --include-all-pending
 *
 *   # Same, plus the #3110 status months (what PARTNER_REREAD_BY_STATUS_ENABLED=1 runs nightly):
 *   MONGO_URI='<uri>' npm run reconcile:involve-pending-cohorts -- --apply --confirm --include-all-pending --by-status
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import type { Pool } from 'pg';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import {
  JobService,
  rereadRunForOutput,
} from '../src/withdraw/cronjob/job.service';
import {
  involveCohortsBetween,
  isInvolveCohort,
} from '../src/withdraw/cronjob/involve-reconciliation-cohorts';
import {
  buildCohortAggregationPipeline,
  compileAuditSummary,
  formatCohortAuditReport,
  CohortAuditStats,
} from '../src/involve/involve-pending-audit.util';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsDate,
  pgAsNumber,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';

function parseCliArgs(): {
  isApply: boolean;
  isConfirmed: boolean;
  asJson: boolean;
  months: number;
  fromCohort: string | undefined;
  toCohort: string | undefined;
  includeAllPending: boolean;
  byStatus: boolean;
} {
  const args = process.argv.slice(2);
  const isApply = args.includes('--apply');
  const isConfirmed = args.includes('--confirm');
  const asJson = args.includes('--json');
  const includeAllPending = args.includes('--include-all-pending');
  const byStatus = args.includes('--by-status');

  let months = 4;
  let fromCohort: string | undefined;
  let toCohort: string | undefined;
  for (const arg of args) {
    if (arg.startsWith('--months=')) {
      const parsed = parseInt(arg.split('=')[1], 10);
      if (!isNaN(parsed) && parsed > 0) {
        months = parsed;
      }
    }
    if (arg.startsWith('--from=')) {
      fromCohort = arg.slice('--from='.length).trim();
    }
    if (arg.startsWith('--to=')) {
      toCohort = arg.slice('--to='.length).trim();
    }
  }

  return {
    isApply,
    isConfirmed,
    asJson,
    months,
    fromCohort,
    toCohort,
    includeAllPending,
    byStatus,
  };
}

function assertCohortRange(
  fromCohort: string | undefined,
  toCohort: string | undefined,
): { from: string; to: string } | undefined {
  if (!fromCohort && !toCohort) return undefined;
  if (!fromCohort || !toCohort) {
    console.error(
      '[reconcile-involve-pending-cohorts] REFUSED: --from and --to must be used together (YYYY-MM).',
    );
    process.exit(1);
  }
  if (!isInvolveCohort(fromCohort) || !isInvolveCohort(toCohort)) {
    console.error(
      `[reconcile-involve-pending-cohorts] REFUSED: invalid month range "${fromCohort}".."${toCohort}".`,
    );
    process.exit(1);
  }
  return { from: fromCohort, to: toCohort };
}

async function runDryRun(
  mongoUri: string,
  asJson: boolean,
  range?: { from: string; to: string },
): Promise<void> {
  console.log(
    '[reconcile-involve-pending-cohorts] Running in DRY-RUN mode (read-only)...',
  );
  if (range) {
    console.log(
      `[reconcile-involve-pending-cohorts] Scoped preview: ${range.from}..${range.to}.`,
    );
  }
  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  if (!db) {
    console.error(
      '[reconcile-involve-pending-cohorts] ERROR: Failed to obtain database handle.',
    );
    process.exit(1);
  }

  try {
    const pipeline = buildCohortAggregationPipeline({ source: 'involve' });
    const rawResults = await db
      .collection('conversions')
      .aggregate(pipeline)
      .toArray();

    let statsList: CohortAuditStats[] = rawResults.map((doc) => ({
      cohort: String(doc._id),
      totalCount: Number(doc.totalCount ?? 0),
      pendingCount: Number(doc.pendingCount ?? 0),
      approvedCount: Number(doc.approvedCount ?? 0),
      paidCount: Number(doc.paidCount ?? 0),
      rejectedCount: Number(doc.rejectedCount ?? 0),
      quarantinedCount: Number(doc.quarantinedCount ?? 0),
      pendingPayoutThb: Number(doc.pendingPayoutThb ?? 0),
      newestUpdatedAt: doc.newestUpdatedAt
        ? new Date(doc.newestUpdatedAt)
        : null,
    }));

    if (range) {
      const allowed = new Set(involveCohortsBetween(range.from, range.to));
      statsList = statsList.filter((row) => allowed.has(row.cohort));
    }

    const summary = compileAuditSummary(statsList);

    if (asJson) {
      console.log(
        JSON.stringify(
          {
            ...summary,
            scope: range
              ? { from: range.from, to: range.to }
              : { all_cohorts: true },
          },
          null,
          2,
        ),
      );
    } else {
      console.log(formatCohortAuditReport(summary));
      if (range) {
        console.log(
          `\nScoped dry-run ${range.from}..${range.to}. To apply (founder-authorized):\n  --apply --confirm --from=${range.from} --to=${range.to}`,
        );
      } else {
        console.log(
          '\nTo apply the nightly rule (4 months + every older Pending month):\n  --apply --confirm --include-all-pending',
        );
      }
    }
  } finally {
    await mongoose.disconnect();
  }
}

export async function readInvolveCohortStatsPostgres(
  pool: Pool,
  range?: { from: string; to: string },
  schema?: string,
): Promise<CohortAuditStats[]> {
  const conversionsTable = pgScriptTable('conversions', schema);
  const { rows } = await pool.query<{
    cohort: string;
    totalCount: number;
    pendingCount: number;
    approvedCount: number;
    paidCount: number;
    rejectedCount: number;
    quarantinedCount: number;
    pendingPayoutThb: unknown;
    newestUpdatedAt: unknown;
  }>(
    `SELECT to_char(datetime_conversion AT TIME ZONE 'UTC', 'YYYY-MM') AS cohort,
            COUNT(*)::int AS "totalCount",
            COUNT(*) FILTER (WHERE conversion_status = 'pending')::int AS "pendingCount",
            COUNT(*) FILTER (WHERE conversion_status = 'approved')::int AS "approvedCount",
            COUNT(*) FILTER (WHERE conversion_status = 'paid')::int AS "paidCount",
            COUNT(*) FILTER (WHERE conversion_status = 'rejected')::int AS "rejectedCount",
            COUNT(*) FILTER (WHERE conversion_status = 'quarantined')::int AS "quarantinedCount",
            COALESCE(
              SUM(TRUNC(payout::numeric, 2))
              FILTER (WHERE conversion_status = 'pending' AND payout IS NOT NULL),
              0
            )::double precision AS "pendingPayoutThb",
            MAX(updated_at) FILTER (WHERE conversion_status = 'pending') AS "newestUpdatedAt"
     FROM ${conversionsTable}
     WHERE (source = 'involve' OR source IS NULL)
       AND datetime_conversion IS NOT NULL
       AND conversion_id > 0
     GROUP BY 1
     ORDER BY 1 ASC`,
  );

  let statsList: CohortAuditStats[] = rows.map((row) => ({
    cohort: row.cohort,
    totalCount: Number(row.totalCount ?? 0),
    pendingCount: Number(row.pendingCount ?? 0),
    approvedCount: Number(row.approvedCount ?? 0),
    paidCount: Number(row.paidCount ?? 0),
    rejectedCount: Number(row.rejectedCount ?? 0),
    quarantinedCount: Number(row.quarantinedCount ?? 0),
    pendingPayoutThb: pgAsNumber(row.pendingPayoutThb) ?? 0,
    newestUpdatedAt: pgAsDate(row.newestUpdatedAt),
  }));

  if (range) {
    const allowed = new Set(involveCohortsBetween(range.from, range.to));
    statsList = statsList.filter((row) => allowed.has(row.cohort));
  }
  return statsList;
}

export async function runInvolvePendingCohortsDryRunPostgres(
  pool: Pool,
  range?: { from: string; to: string },
  now: Date = new Date(),
  schema?: string,
) {
  const statsList = await readInvolveCohortStatsPostgres(pool, range, schema);
  return compileAuditSummary(statsList, now);
}

async function runDryRunPostgres(
  pool: Pool,
  asJson: boolean,
  range?: { from: string; to: string },
): Promise<void> {
  console.log(
    '[reconcile-involve-pending-cohorts] Running in Postgres DRY-RUN mode (read-only)...',
  );
  if (range) {
    console.log(
      `[reconcile-involve-pending-cohorts] Scoped preview: ${range.from}..${range.to}.`,
    );
  }
  const summary = await runInvolvePendingCohortsDryRunPostgres(pool, range);
  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ...summary,
          scope: range
            ? { from: range.from, to: range.to }
            : { all_cohorts: true },
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log(formatCohortAuditReport(summary));
  if (range) {
    console.log(
      `\nScoped dry-run ${range.from}..${range.to}. To apply (founder-authorized):\n  --apply --confirm --from=${range.from} --to=${range.to}`,
    );
  } else {
    console.log(
      '\nTo apply the nightly rule (4 months + every older Pending month):\n  --apply --confirm --include-all-pending',
    );
  }
}

async function runApply(options: {
  months: number;
  range?: { from: string; to: string };
  includeAllPending: boolean;
  byStatus: boolean;
}): Promise<void> {
  const label = options.range
    ? `months ${options.range.from}..${options.range.to}`
    : options.includeAllPending
      ? options.byStatus
        ? 'the nightly rule with the status months (4 months + older Pending, recent Confirmed/Rejected and open-claim months)'
        : 'the nightly rule (4 months + older Pending months)'
      : `past ${options.months} months`;
  console.log(
    `[reconcile-involve-pending-cohorts] Starting APPLY reconciliation for ${label}...`,
  );

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const jobService = app.get(JobService);
    const result = options.range
      ? await jobService.reconcileInvolveCohortRange(
          options.range.from,
          options.range.to,
        )
      : await jobService.reconcileInvolveHistoricalCohorts(
          options.includeAllPending
            ? {
                monthsBack: options.months,
                includeAllPending: true,
                ...(options.byStatus ? { includeByStatus: true } : {}),
              }
            : options.months,
        );

    console.log('[reconcile-involve-pending-cohorts] Reconciliation complete:');
    // #6358 review of #6559: the count of saved orders, not one line each.
    console.log(JSON.stringify(rereadRunForOutput(result), null, 2));
    if (result.deferredCohorts && result.deferredCohorts.length > 0) {
      console.log(
        `[reconcile-involve-pending-cohorts] Left for a later run by the per-run limits: ${result.deferredCohorts.join(', ')}. Re-run with --from/--to for those months.`,
      );
    }
  } finally {
    await app.close();
  }
}

async function main(): Promise<void> {
  const {
    isApply,
    isConfirmed,
    asJson,
    months,
    fromCohort,
    toCohort,
    includeAllPending,
    byStatus,
  } = parseCliArgs();
  const range = assertCohortRange(fromCohort, toCohort);

  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    if (isApply) {
      if (!isConfirmed) {
        await opened.pool.end().catch(() => undefined);
        console.error(
          '[reconcile-involve-pending-cohorts] REFUSED: --apply requires explicit --confirm flag.',
        );
        process.exit(1);
      }
      if (range && includeAllPending) {
        await opened.pool.end().catch(() => undefined);
        console.error(
          '[reconcile-involve-pending-cohorts] REFUSED: use either --from/--to or --include-all-pending, not both.',
        );
        process.exit(1);
      }
      if (byStatus && !includeAllPending) {
        await opened.pool.end().catch(() => undefined);
        console.error(
          '[reconcile-involve-pending-cohorts] REFUSED: --by-status adds to --include-all-pending; pass both.',
        );
        process.exit(1);
      }
      await opened.pool.end().catch(() => undefined);
      await runApply({ months, range, includeAllPending, byStatus });
      return;
    }
    try {
      await runDryRunPostgres(opened.pool, asJson, range);
      return;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const mongoUri = process.env.MONGO_URI || process.env.DATABASE_URL;
  if (!mongoUri) {
    console.error(
      '[reconcile-involve-pending-cohorts] ERROR: MONGO_URI or DATABASE_URL is required.',
    );
    process.exit(1);
  }

  if (isApply) {
    if (!isConfirmed) {
      console.error(
        '[reconcile-involve-pending-cohorts] REFUSED: --apply requires explicit --confirm flag.',
      );
      process.exit(1);
    }
    if (range && includeAllPending) {
      console.error(
        '[reconcile-involve-pending-cohorts] REFUSED: use either --from/--to or --include-all-pending, not both.',
      );
      process.exit(1);
    }
    if (byStatus && !includeAllPending) {
      console.error(
        '[reconcile-involve-pending-cohorts] REFUSED: --by-status adds to --include-all-pending; pass both.',
      );
      process.exit(1);
    }
    await runApply({ months, range, includeAllPending, byStatus });
  } else {
    await runDryRun(mongoUri, asJson, range);
  }
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(
      '[reconcile-involve-pending-cohorts] FATAL:',
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        process.env.POSTGRES_URL,
      ),
    );
    process.exit(1);
  });
}
