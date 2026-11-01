/**
 * #3111 (review of #4566): counts the stored Impact programmes the catalogue
 * refresh would rewrite although an admin attached them by hand (the Impact
 * CSV seed set them to managed; see src/impact/impact-refresh-admin-rows.ts).
 * The founder runs it before IMPACT_CATALOGUE_REFRESH_ENABLED=1
 * (knowledge/delivery/kill-switches.md).
 *
 * READ ONLY: it never writes, and it refuses --apply, --dry-run and every
 * flag but --confirm-target. It prints counts only (no ids, names or rates).
 *
 * Run on gogocash-worker, over `railway ssh`. npm is removed from that image
 * (apps/api/Dockerfile), so run node directly from /app/apps/api, the
 * container's working directory, with no npm-style `--` before the flags:
 *   railway ssh --environment production --service gogocash-worker -- 'node -r ./scripts/register-swc-runtime.cjs scripts/count-impact-refresh-admin-rows.ts --confirm-target=<hosts>/<database>'
 * Production migrations used mongodb.railway.internal:27017/gogocash
 * (docs/mongo-index-baseline.md). On a local checkout, the npm form works:
 *   npm run audit:impact-refresh-admin-rows -w gogocash-api -- --confirm-target=<hosts>/<database>
 */
import 'dotenv/config';
import mongoose from 'mongoose';

import {
  countImpactRefreshAdminRows,
  parseImpactRefreshAdminRowsArgs,
  type ImpactRefreshAdminRowsDb,
} from '../src/impact/impact-refresh-admin-rows';
import { describeMongoTarget, redactSecrets } from './read-only-audit-cli';

const TAG = '[count-impact-refresh-admin-rows]';

async function main(): Promise<void> {
  const options = parseImpactRefreshAdminRowsArgs(process.argv.slice(2));
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const target = describeMongoTarget(uri);
  if (!target) {
    throw new Error(
      'MONGO_URI is not a MongoDB URI this count can describe safely.',
    );
  }
  if (!target.database) {
    throw new Error('MONGO_URI must name its database explicitly.');
  }
  const expected = `${target.hosts.join(',')}/${target.database}`;
  if (options.confirmTarget !== expected) {
    throw new Error(`Run with --confirm-target=${expected}.`);
  }
  console.log(`${TAG} mode: READ ONLY (this script never writes)`);
  const connection = await mongoose
    .createConnection(uri, {
      readPreference: 'secondaryPreferred',
      appName: 'count-impact-refresh-admin-rows',
    })
    .asPromise();
  try {
    const db = connection.db;
    if (!db) throw new Error('The Mongo connection has no database handle.');
    const report = await countImpactRefreshAdminRows(
      db as unknown as ImpactRefreshAdminRowsDb,
    );
    console.log(JSON.stringify({ target: expected, ...report }, null, 2));
    console.log(
      report.found
        ? `${TAG} admin_attached=${report.admin_attached} admin_attached_with_terms=${report.admin_attached_with_terms} refreshed=${report.refreshed} impact=${report.impact}`
        : `${TAG} no offers collection in ${expected}`,
    );
  } finally {
    await connection.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `${TAG} ${redactSecrets(message, process.env.MONGO_URI ?? '')}`,
    );
    process.exitCode = 1;
  });
}
