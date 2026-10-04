/**
 * One-shot idempotent backfill: give every admin row an explicit role, written
 * in one vocabulary. See src/admin/user-admin/admin-role-backfill.migration.ts
 * for the reasoning and the expand -> backfill -> contract sequencing.
 *
 * Run:
 *   npm run backfill:admin-roles          # DRY RUN — writes nothing
 *   npm run backfill:admin-roles -- --apply
 * Reads MONGO_URI from the environment. Take a mongodump before --apply.
 *
 * NOTE THE INVERTED DEFAULT. The other backfill scripts in this directory apply
 * unless given --dry-run. This one is dry unless given --apply, because it
 * rewrites the field that decides who can authorise money movement. A mistyped
 * flag here should do nothing, not something.
 */

import 'dotenv/config';
import mongoose from 'mongoose';

import {
  migrateAdminRoles,
  type AdminRoleBackfillCollection,
} from '../src/admin/user-admin/admin-role-backfill.migration';
import { USER_ADMIN_COLLECTION } from '../src/admin/user-admin/schemas/user-admin.schema';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

async function main() {
  const apply = process.argv.includes('--apply');
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  console.log(
    `[backfill-admin-roles] connecting (${apply ? 'APPLY' : 'DRY RUN'})…`,
  );
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('backfill-admin-roles'),
  );

  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error('No database handle after connect.');

    // Print the target so a run against the wrong database is visible in the
    // output rather than discovered afterwards.
    console.log(`[backfill-admin-roles] database: ${db.databaseName}`);

    const collection = db.collection(
      USER_ADMIN_COLLECTION,
    ) as unknown as AdminRoleBackfillCollection;

    const report = await migrateAdminRoles(collection, { apply });
    console.log(JSON.stringify(report, null, 2));

    if (report.invalid > 0) {
      console.error(
        `[backfill-admin-roles] ${report.invalid} row(s) carry a role in neither vocabulary and were left alone. ` +
          `Resolve them by hand before the contract phase — ids above.`,
      );
    }
    if (!apply) {
      console.log(
        '[backfill-admin-roles] DRY RUN — nothing written. Re-run with --apply.',
      );
    }
    // The contract phase (role required, enum narrowed) is only safe at 0.
    console.log(`[backfill-admin-roles] residual: ${report.residual}`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error('[backfill-admin-roles] failed:', error);
  process.exit(1);
});
