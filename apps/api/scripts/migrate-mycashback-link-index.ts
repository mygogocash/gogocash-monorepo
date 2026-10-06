/**
 * Creates the unique index that makes one MyCashback account linkable to at most
 * one user (#810 follow-up). Dry-run by default.
 *
 * Run:
 *   npm run migrate:mycashback-link-index
 *   npm run migrate:mycashback-link-index -- --apply --confirm-target=<hosts>/<db>
 *
 * Exits non-zero when a MyCashback account is already linked to more than one
 * user — each such account can be withdrawn against twice, and an operator must
 * decide which user keeps the link before the index can build.
 *
 * RUN THE DRY RUN BEFORE DEPLOYING. `UserSchema` leaves Mongoose `autoIndex` at
 * its default, so the API will try to build this index by itself on boot; if the
 * data still holds a duplicate, that build fails where nobody is reading. This
 * script is how you find out first, and it names the users to fix.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  formatMyCashbackLinkConflicts,
  migrateMyCashbackLinkIndex,
} from '../src/user/mycashback-link-index.migration';
import type { MyCashbackLinkIndexDatabase } from '../src/user/mycashback-link-index.migration';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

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

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');

  const apply = process.argv.includes('--apply');
  const configuredTarget = sanitizedMongoTarget(uri);
  if (apply && !configuredTarget.database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
    );
  }
  const expectedTarget = `${configuredTarget.hosts}/${configuredTarget.database ?? 'test'}`;
  if (apply && argument('confirm-target') !== expectedTarget) {
    throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
  }
  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('migrate-mycashback-link-index'),
  );
  await client.connect();
  try {
    const database = client.db();
    if (
      configuredTarget.database &&
      configuredTarget.database !== database.databaseName
    ) {
      throw new Error(
        'Connected database does not match the explicit MONGO_URI database.',
      );
    }
    const report = await migrateMyCashbackLinkIndex(
      database as unknown as MyCashbackLinkIndexDatabase,
      { apply },
    );
    console.log(
      JSON.stringify(
        { target: expectedTarget, database: database.databaseName, ...report },
        null,
        2,
      ),
    );
    if (report.conflicts.length > 0) {
      console.error(
        `\n${report.conflicts.length} MyCashback account(s) are linked to more than one user. Real money can be withdrawn twice against each. Resolve every one before applying:\n${formatMyCashbackLinkConflicts(report.conflicts)}`,
      );
      process.exitCode = 1;
      return;
    }
    // A plain dry run reporting `missing` is informational and exits 0, matching
    // the dashboard sibling. `conflict` is not: it means a same-named index is
    // present that does NOT enforce uniqueness, so someone must look at it.
    if (report.index.action === 'conflict') process.exitCode = 1;
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
