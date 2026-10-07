/**
 * Involve Asia pending conversion cohort reconciliation runner (#2092, #3098).
 *
 * Pulls authoritative conversion statuses from Involve Asia for historical
 * monthly cohorts that contain conversions stuck in `pending` status.
 *
 * In --dry-run mode (default), executes the read-only audit across target cohorts
 * and reports the number of pending rows, dormancy, and locked THB amounts.
 * With --from/--to, dry-run scopes the audit preview to that inclusive range
 * (e.g. Jan–May 2026 for #3098) without writing.
 *
 * In --apply mode (requires --confirm), boots the NestJS application context
 * and executes JobService reconciliation:
 *   - `--from=YYYY-MM --to=YYYY-MM` → exact inclusive cohort range
 *   - `--months=N` → fixed recent window (legacy)
 *   - default apply → status-based selection (#3110): Pending always,
 *     Confirmed 30d, Rejected 90d, open-claim months (--include-all-pending)
 *
 * Usage:
 *   # Preview only (writes nothing):
 *   npm run reconcile:involve-pending-cohorts
 *   npm run reconcile:involve-pending-cohorts -- --dry-run
 *
 *   # Preview Jan–May 2026 backlog (#3098) — also covers #3094's 58 old claims
 *   # once those months are re-read after #3098 lands:
 *   npm run reconcile:involve-pending-cohorts -- --dry-run --from=2026-01 --to=2026-05
 *
 *   # Apply reconciliation across past 4 months (legacy fixed window):
 *   MONGO_URI='<uri>' npm run reconcile:involve-pending-cohorts -- --apply --confirm --months=4
 *
 *   # Apply Jan–May 2026 one-off (founder-authorized production only):
 *   MONGO_URI='<uri>' npm run reconcile:involve-pending-cohorts -- --apply --confirm --from=2026-01 --to=2026-05
 *
 *   # Apply status-based nightly rule (#3110; --include-all-pending is the synonym):
 *   MONGO_URI='<uri>' npm run reconcile:involve-pending-cohorts -- --apply --confirm --include-all-pending
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import { NestFactory } from '@nestjs/core';
import { JobService } from '../src/withdraw/cronjob/job.service';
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
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function parseCliArgs(): {
  isApply: boolean;
  isConfirmed: boolean;
  asJson: boolean;
  months: number | undefined;
  fromCohort: string | undefined;
  toCohort: string | undefined;
  includeAllPending: boolean;
} {
  const args = process.argv.slice(2);
  const isApply = args.includes('--apply');
  const isConfirmed = args.includes('--confirm');
  const asJson = args.includes('--json');
  const includeAllPending = args.includes('--include-all-pending');

  let months: number | undefined;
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
      `[reconcile-involve-pending-cohorts] REFUSED: invalid cohort range "${fromCohort}".."${toCohort}".`,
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
      `[reconcile-involve-pending-cohorts] Scoped preview: ${range.from}..${range.to} (#3098 Jan–May one-off; also note #3094 58 claims).`,
    );
  }
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('reconcile-involve-pending-cohorts'),
  );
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
            note_3094:
              'After #3098 re-read lands, re-check the 58 old missing-order claims from #3094 for the same months.',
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
        console.log(
          'Also note #3094: 58 old missing-order claims in these months may clear after the same re-read.',
        );
      } else {
        console.log(
          '\nTo apply pending-aware reconciliation (4 months + every Pending month):\n  --apply --confirm --include-all-pending',
        );
        console.log(
          'One-off Jan–May 2026 (#3098):\n  --dry-run --from=2026-01 --to=2026-05',
        );
      }
    }
  } finally {
    await mongoose.disconnect();
  }
}

async function runApply(options: {
  months?: number;
  range?: { from: string; to: string };
  includeAllPending: boolean;
}): Promise<void> {
  const label = options.range
    ? `cohorts ${options.range.from}..${options.range.to}`
    : options.includeAllPending
      ? 'status-based (#3110 Pending / Confirmed 30d / Rejected 90d / open claims)'
      : `past ${options.months ?? 4} months`;
  console.log(
    `[reconcile-involve-pending-cohorts] Starting APPLY reconciliation for ${label}...`,
  );

  // AppModule's MongooseModule.forRoot reads MONGO_APP_NAME when app.module is
  // first loaded, so name this script's connection before requiring it (#3015).
  process.env.MONGO_APP_NAME =
    'gogocash-script-reconcile-involve-pending-cohorts';
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded after the line above
  const { AppModule } =
    require('../src/app.module') as typeof import('../src/app.module');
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
      : options.includeAllPending
        ? await jobService.reconcileInvolveHistoricalCohorts({
            includeByStatus: true,
            includeOtherNetworks: true,
          })
        : await jobService.reconcileInvolveHistoricalCohorts(
            options.months ?? 4,
          );

    console.log('[reconcile-involve-pending-cohorts] Reconciliation complete:');
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await app.close();
  }
}

async function main(): Promise<void> {
  const mongoUri = process.env.MONGO_URI || process.env.DATABASE_URL;
  if (!mongoUri) {
    console.error(
      '[reconcile-involve-pending-cohorts] ERROR: MONGO_URI or DATABASE_URL is required.',
    );
    process.exit(1);
  }

  const {
    isApply,
    isConfirmed,
    asJson,
    months,
    fromCohort,
    toCohort,
    includeAllPending,
  } = parseCliArgs();
  const range = assertCohortRange(fromCohort, toCohort);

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
    await runApply({
      months: months ?? 4,
      range,
      includeAllPending,
    });
  } else {
    await runDryRun(mongoUri, asJson, range);
  }
}

void main().catch((error) => {
  console.error('[reconcile-involve-pending-cohorts] FATAL:', error);
  process.exit(1);
});
