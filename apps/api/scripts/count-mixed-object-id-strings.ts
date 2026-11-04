/**
 * #2867: counts, per Mixed id path, how many stored values are strings.
 *
 * READ ONLY: it never writes, and it refuses --apply and --dry-run. It prints
 * counts only (no ids, names or values). The founder runs it once against
 * production with a read-only user so each collection can be switched to a
 * real ObjectId path, one at a time, knowing whether it holds string ids.
 *
 * Run:
 *   MONGO_URI='<read-only uri naming its database>' \
 *     npm run audit:mixed-object-id-strings -w gogocash-api -- \
 *     --confirm-target=<hosts>/<database>
 * A collection whose count timed out: add --collection=<name> --max-time-ms=600000.
 */
import 'dotenv/config';
import mongoose from 'mongoose';

import { MIXED_OBJECT_ID_PATHS } from '../src/audit/mixed-object-id-paths';
import {
  countMixedObjectIdStrings,
  parseMixedIdCountArgs,
  type MixedIdCountDb,
} from '../src/audit/mixed-object-id-strings';

const TAG = '[count-mixed-object-id-strings]';

function sanitizedMongoTarget(uri: string): {
  hosts: string;
  database: string | null;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

async function main(): Promise<void> {
  const options = parseMixedIdCountArgs(process.argv.slice(2));
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const target = sanitizedMongoTarget(uri);
  if (!target.database) {
    throw new Error('MONGO_URI must name its database explicitly.');
  }
  const expected = `${target.hosts}/${target.database}`;
  if (options.confirmTarget !== expected) {
    throw new Error(`Run with --confirm-target=${expected}.`);
  }
  console.log(`${TAG} mode: READ ONLY (this script never writes)`);
  await mongoose.connect(uri);
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error('The Mongo connection has no database handle.');
    const report = await countMixedObjectIdStrings(
      db as unknown as MixedIdCountDb,
      MIXED_OBJECT_ID_PATHS,
      options,
    );
    console.log(JSON.stringify({ target: expected, ...report }, null, 2));
    console.log(
      `${TAG} paths with string ids: ${report.pathsWithStrings}; paths with other values: ${report.pathsWithOther}; timed out: ${report.timeouts}; collections not found: ${report.missingCollections}`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      `${TAG} ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
