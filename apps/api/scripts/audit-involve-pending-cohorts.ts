/**
 * READ-ONLY audit (#2092): Involve Asia pending conversion cohort backlog.
 *
 * Scans MongoDB `conversions` collection for conversions in `pending` status,
 * groups them by monthly conversion cohort (`YYYY-MM`), and determines which
 * cohorts are frozen due to aging past the 30-day sliding pull window.
 *
 * Why this audit is necessary:
 *
 * Involve Asia affiliate conversions settle 30–90 days after purchase.
 * However, the Railway production sync (`JobService.syncConversion`) queries
 * only the last 30 days (`new Date().setDate(new Date().getDate() - 30)`).
 * When older cohorts (e.g. June 2026, July 2026) age past 30 days, they stop
 * receiving status updates unless a reconciliation sweep explicitly queries
 * historical cohorts.
 *
 * This script is strictly READ-ONLY. It writes nothing to the database.
 *
 * Usage:
 *   MONGO_URI='<mongo-uri>' npm run audit:involve-pending-cohorts
 *   MONGO_URI='<mongo-uri>' npm run audit:involve-pending-cohorts -- --json
 *   MONGO_URI='<mongo-uri>' npm run audit:involve-pending-cohorts -- --cohort=2026-06
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import {
  buildCohortAggregationPipeline,
  compileAuditSummary,
  formatCohortAuditReport,
  CohortAuditStats,
} from '../src/involve/involve-pending-audit.util';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function parseCliArgs(): {
  asJson: boolean;
  cohort?: string;
  source: string;
} {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');

  let cohort: string | undefined;
  let source = 'involve';

  for (const arg of args) {
    if (arg.startsWith('--cohort=')) {
      cohort = arg.split('=')[1]?.trim();
    }
    if (arg.startsWith('--source=')) {
      source = arg.split('=')[1]?.trim() || 'involve';
    }
  }

  return { asJson, cohort, source };
}

async function runAudit(): Promise<void> {
  const mongoUri = process.env.MONGO_URI || process.env.DATABASE_URL;
  if (!mongoUri) {
    console.error(
      '[audit-involve-pending-cohorts] ERROR: MONGO_URI or DATABASE_URL is required.',
    );
    process.exit(1);
  }

  const { asJson, cohort, source } = parseCliArgs();

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('audit-involve-pending-cohorts'),
  );
  const db = mongoose.connection.db;
  if (!db) {
    console.error(
      '[audit-involve-pending-cohorts] ERROR: Failed to obtain database handle.',
    );
    process.exit(1);
  }

  try {
    const pipeline = buildCohortAggregationPipeline({ source, cohort });
    const cursor = db.collection('conversions').aggregate(pipeline);
    const rawResults = await cursor.toArray();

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
    }
  } finally {
    await mongoose.disconnect();
  }
}

void runAudit().catch((error) => {
  console.error('[audit-involve-pending-cohorts] FATAL:', error);
  process.exit(1);
});
