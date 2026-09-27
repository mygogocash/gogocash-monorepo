import type mongoose from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../src/test-support/local-mongo-uri';

/**
 * The guard every opt-in real-Mongo suite added with v2 engagement runs
 * behind (`daily-checkin-*`, `flash-sale-stress`, `floating-widget-stress`,
 * `home-feed-stress`, `point-ledger-keyed-writes`).
 *
 * - `MONGO_URI` must be a loopback `mongodb://` URI (`optionalLocalMongoUri`).
 *   Unset, unparseable, `mongodb+srv://` or any other host leaves the suite
 *   SKIPPED, so a hosted or shared cluster is never written to.
 * - Each suite then runs in a database of its own, named per run
 *   (`perRunDatabaseUri`), never the database named in `MONGO_URI`, and drops
 *   it in `afterAll` (`dropPerRunDatabase`). A run that dies before `afterAll`
 *   (watchdog kill, `forceExit`) leaves only an `e2e_*` database behind, not
 *   test rows in a real collection.
 */
const LOCAL_MONGO_BASE_URI = optionalLocalMongoUri(process.env.MONGO_URI);

export const describeLocalMongo: jest.Describe = LOCAL_MONGO_BASE_URI
  ? describe
  : describe.skip;

const PER_RUN_PREFIX = 'e2e_';
const LABEL_PATTERN = /^[a-z0-9_]{1,24}$/;

/** A loopback URI for a fresh database that only this run uses. */
export function perRunDatabaseUri(label: string): string {
  if (!LOCAL_MONGO_BASE_URI) {
    throw new Error('perRunDatabaseUri: MONGO_URI is not a loopback URI');
  }
  if (!LABEL_PATTERN.test(label)) {
    throw new Error('perRunDatabaseUri: label must match [a-z0-9_]{1,24}');
  }
  const database = `${PER_RUN_PREFIX}${label}_${process.pid}_${Date.now().toString(36)}`;
  return localMongoDatabaseUri(LOCAL_MONGO_BASE_URI, database);
}

/**
 * Drops the connection's database, and only when it is a per-run one: a
 * connection opened on any other database is left alone.
 */
export async function dropPerRunDatabase(
  connection: mongoose.Connection | undefined,
): Promise<void> {
  const db = connection?.db;
  if (!db || !db.databaseName.startsWith(PER_RUN_PREFIX)) return;
  await db.dropDatabase();
}
