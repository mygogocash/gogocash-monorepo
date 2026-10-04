/**
 * #2215 follow-up — make the screenshot-job TTL from #2234 actually exist.
 *
 * #2234 replaced the prop-level `index: true` on `expires_at` with a real TTL
 * index (`ttl_gototrack_screenshot_job`, `expireAfterSeconds: 0`). That is
 * correct for a fresh database and wrong for every database that had already
 * run the old schema: those already carry `expires_at_1` over the SAME key
 * pattern `{ expires_at: 1 }`.
 *
 * MongoDB refuses a second index on one key pattern under a different name with
 * IndexOptionsConflict, and Mongoose's autoIndex logs that failure and carries
 * on rather than crashing the process. So the deploy looked healthy, the TTL was
 * never created, and expired screenshot jobs were never swept. Verified against
 * production after #2234 shipped: `expires_at_1` present, TTL absent.
 *
 * That is the whole failure mode — a silent no-op that looks like a fix.
 *
 * This script drops the legacy index and creates the TTL. It touches index
 * metadata only: no document is read, modified or deleted. Dropping
 * `expires_at_1` is safe because the TTL that replaces it indexes the same key,
 * so every query that used the old index keeps an index to use.
 *
 * Run (dry run is the DEFAULT):
 *
 *   npm run migrate:gototrack-screenshot-job-index:dry     # reports, writes nothing
 *   npm run migrate:gototrack-screenshot-job-index:apply   # drops + creates
 *
 * Reads MONGO_URI from the environment. Production Mongo is private-network
 * only, so run it through `railway ssh`, not `railway run`.
 *
 * Idempotent: if the TTL is already correct the script reports and exits without
 * writing. Safe to re-run per environment.
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

export const SCREENSHOT_JOB_COLLECTION = 'gogosense_screenshot_jobs';
export const TTL_INDEX_NAME = 'ttl_gototrack_screenshot_job';

type IndexRow = {
  name?: string;
  key?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

export type IndexPlan = {
  /** Indexes over exactly { expires_at: 1 } that must be dropped first. */
  drop: string[];
  /** True when a correct TTL index is already present. */
  ttlPresent: boolean;
};

const isExpiresAtOnly = (key?: Record<string, unknown>) =>
  !!key && Object.keys(key).length === 1 && Object.keys(key)[0] === 'expires_at';

/**
 * Pure planner, so the decision is unit-testable without a live database.
 *
 * Anything indexing exactly { expires_at: 1 } occupies the key pattern the TTL
 * needs. A correctly-named index that still lacks `expireAfterSeconds` is also
 * a conflict — same pattern, wrong options — so it is dropped and rebuilt
 * rather than trusted.
 */
export const planIndexRepair = (indexes: IndexRow[]): IndexPlan => {
  const onKey = indexes.filter((index) => isExpiresAtOnly(index.key));

  const correct = onKey.filter(
    (index) => index.name === TTL_INDEX_NAME && index.expireAfterSeconds === 0,
  );

  if (correct.length === 1 && onKey.length === 1) {
    return { drop: [], ttlPresent: true };
  }

  return {
    drop: onKey
      .map((index) => index.name)
      .filter((name): name is string => typeof name === 'string'),
    ttlPresent: false,
  };
};

const log = (message: string) =>
  console.log(`[migrate-gototrack-screenshot-job-index] ${message}`);

async function main() {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGO_URI ?? process.env.MONGODB_URI;

  if (!uri) {
    throw new Error('MONGO_URI is not set');
  }

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('migrate-gototrack-screenshot-job-index'),
  );
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('mongoose connected without a database handle');
  }
  const collection = db.collection(SCREENSHOT_JOB_COLLECTION);

  const before = (await collection.indexes()) as IndexRow[];
  log(
    `existing indexes: ${before.map((index) => index.name ?? '?').join(', ')}`,
  );

  const plan = planIndexRepair(before);

  if (plan.ttlPresent) {
    log(`${TTL_INDEX_NAME} already present and correct — nothing to do`);
    await mongoose.disconnect();
    return;
  }

  log(`will drop: ${plan.drop.join(', ') || '(none)'}`);
  log(`will create: ${TTL_INDEX_NAME} { expires_at: 1 } expireAfterSeconds=0`);

  if (!apply) {
    log('DRY RUN — nothing written. Re-run with --apply to make the change.');
    await mongoose.disconnect();
    return;
  }

  for (const name of plan.drop) {
    await collection.dropIndex(name);
    log(`dropped ${name}`);
  }

  await collection.createIndex(
    { expires_at: 1 },
    { name: TTL_INDEX_NAME, expireAfterSeconds: 0 },
  );
  log(`created ${TTL_INDEX_NAME}`);

  const after = (await collection.indexes()) as IndexRow[];
  const verified = planIndexRepair(after);
  if (!verified.ttlPresent) {
    throw new Error(
      `verification failed — TTL still not present. Indexes: ${after
        .map((index) => index.name ?? '?')
        .join(', ')}`,
    );
  }
  log('verified: TTL index present. Mongo sweeps roughly once a minute.');

  await mongoose.disconnect();
  log('done');
}

// Only run when executed directly, so the spec can import the pure helpers.
if (require.main === module) {
  main().catch((error) => {
    console.error('[migrate-gototrack-screenshot-job-index] failed', error);
    process.exit(1);
  });
}
