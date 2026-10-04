/**
 * Involve Asia pending conversion cohort reconciliation runner (#2092).
 *
 * Pulls authoritative conversion statuses from Involve Asia for historical
 * monthly cohorts that contain conversions stuck in `pending` status.
 *
 * In --dry-run mode (default), executes the read-only audit across target cohorts
 * and reports the number of pending rows, dormancy, and locked THB amounts.
 *
 * In --apply mode (requires --confirm), boots the NestJS application context
 * and executes `JobService.reconcileInvolveHistoricalCohorts(monthsBack)`, which
 * fetches authoritative statuses from Involve API and ingests them through
 * `ConversionIngestService.upsertFromAuthoritativePull()`.
 *
 * Usage:
 *   # Preview only (writes nothing):
 *   npm run reconcile:involve-pending-cohorts
 *   npm run reconcile:involve-pending-cohorts -- --dry-run
 *
 *   # Apply reconciliation across past 4 months (June - September):
 *   MONGO_URI='<uri>' npm run reconcile:involve-pending-cohorts -- --apply --confirm --months=4
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import { NestFactory } from '@nestjs/core';
import { JobService } from '../src/withdraw/cronjob/job.service';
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
  months: number;
} {
  const args = process.argv.slice(2);
  const isApply = args.includes('--apply');
  const isConfirmed = args.includes('--confirm');
  const asJson = args.includes('--json');

  let months = 4;
  for (const arg of args) {
    if (arg.startsWith('--months=')) {
      const parsed = parseInt(arg.split('=')[1], 10);
      if (!isNaN(parsed) && parsed > 0) {
        months = parsed;
      }
    }
  }

  return { isApply, isConfirmed, asJson, months };
}

async function runDryRun(mongoUri: string, asJson: boolean): Promise<void> {
  console.log(
    '[reconcile-involve-pending-cohorts] Running in DRY-RUN mode (read-only)...',
  );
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

    const statsList: CohortAuditStats[] = rawResults.map((doc) => ({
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

    const summary = compileAuditSummary(statsList);

    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(formatCohortAuditReport(summary));
      console.log(
        '\nTo apply reconciliation, run with: --apply --confirm --months=' +
          summary.frozenCohorts.length,
      );
    }
  } finally {
    await mongoose.disconnect();
  }
}

async function runApply(months: number): Promise<void> {
  console.log(
    `[reconcile-involve-pending-cohorts] Starting APPLY reconciliation for past ${months} months...`,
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
    const result = await jobService.reconcileInvolveHistoricalCohorts(months);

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

  const { isApply, isConfirmed, asJson, months } = parseCliArgs();

  if (isApply) {
    if (!isConfirmed) {
      console.error(
        '[reconcile-involve-pending-cohorts] REFUSED: --apply requires explicit --confirm flag.',
      );
      process.exit(1);
    }
    await runApply(months);
  } else {
    await runDryRun(mongoUri, asJson);
  }
}

void main().catch((error) => {
  console.error('[reconcile-involve-pending-cohorts] FATAL:', error);
  process.exit(1);
});
