/**
 * Creates the unique index that binds one Telegram identity to at most one user
 * (#620B). Dry-run by default.
 *
 * Run:
 *   npm run migrate:telegram-id-index
 *   npm run migrate:telegram-id-index -- --apply --confirm-target=<hosts>/<db>
 *
 * Exits non-zero when a Telegram id is already bound to more than one user — a
 * genuine, correctly-signed Telegram login would sign into an arbitrary one of
 * them, and an operator must decide which user keeps the identity before the
 * index can build.
 *
 * RUN THE DRY RUN BEFORE DEPLOYING. `UserSchema` leaves Mongoose `autoIndex` at
 * its default, so the API will try to build this index by itself on boot; if the
 * data still holds a duplicate, that build fails where nobody is reading. This
 * script is how you find out first, and it names the users to fix.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  formatTelegramIdConflicts,
  migrateTelegramIdIndex,
} from '../src/user/telegram-id-index.migration';
import type { TelegramIdIndexDatabase } from '../src/user/telegram-id-index.migration';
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
    scriptMongoAppNameOption('migrate-telegram-id-index'),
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
    const report = await migrateTelegramIdIndex(
      database as unknown as TelegramIdIndexDatabase,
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
        `\n${report.conflicts.length} Telegram identity(ies) are bound to more than one user. A verified Telegram login would sign into an arbitrary one of them. Resolve every one before applying:\n${formatTelegramIdConflicts(report.conflicts)}`,
      );
      process.exitCode = 1;
      return;
    }
    // A plain dry run reporting `missing` is informational and exits 0, matching
    // the MyCashback sibling. `conflict` is not: it means a same-named index is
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
