/**
 * #4970 S1: dry run or apply for the five `admin_point_grants` indexes.
 *
 *   npm run migrate:admin-point-grant-indexes:dry     # reads, writes nothing
 *   npm run migrate:admin-point-grant-indexes:apply -- --confirm-target=<hosts>/<database>
 *
 * Reads MONGO_URI. Apply needs a URI with an explicit database name and
 * --confirm-target. Builds missing indexes only; never drops or rewrites one.
 * Exits 1 when an index conflicts or is not yet built.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';

import {
  migrateAdminPointGrantIndexes,
  resolveAdminPointGrantIndexRun,
} from '../src/point/admin-point-grant-index.migration';

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  const run = resolveAdminPointGrantIndexRun(process.argv.slice(2), uri);
  const client = new MongoClient(uri as string);
  try {
    await client.connect();
    const report = await migrateAdminPointGrantIndexes(client.db(), {
      apply: run.apply,
    });
    console.log(
      JSON.stringify({ mode: run.apply ? 'apply' : 'dry-run', ...report }),
    );
    if (!report.ready) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
