/**
 * #4430: counts, per sign-in field the admin contact save compares, how many
 * members hold a value that is neither a string nor null. Each such member
 * gets 409 on every admin contact save (#4543), so the founder runs this
 * before that save reaches production.
 *
 * READ ONLY: it never writes, and it refuses --apply, --dry-run and every
 * flag but the two below. It prints counts only (no ids, names or values).
 *
 * Run:
 *   MONGO_URI='<read-only uri naming its database>' \
 *     npm run audit:sign-in-field-non-strings -w gogocash-api -- \
 *     --confirm-target=<hosts>/<database>
 * A count that timed out: add --max-time-ms=600000.
 */
import 'dotenv/config';
import mongoose from 'mongoose';

import {
  countSignInFieldNonStrings,
  parseSignInFieldCountArgs,
  type SignInFieldCountDb,
} from '../src/audit/sign-in-field-non-strings';

const TAG = '[count-sign-in-field-non-strings]';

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
  const options = parseSignInFieldCountArgs(process.argv.slice(2));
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
    const report = await countSignInFieldNonStrings(
      db as unknown as SignInFieldCountDb,
      options,
    );
    console.log(JSON.stringify({ target: expected, ...report }, null, 2));
    console.log(
      report.found
        ? `${TAG} members with a non-string sign-in field: ${report.membersWithAnyNonString}; timed out: ${report.timeouts}`
        : `${TAG} no users collection in ${expected}`,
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
