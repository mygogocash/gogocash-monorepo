/**
 * Audits and then creates the unique `token` index on `pushdevices`.
 *
 * `PushDevice` ships with `autoIndex: false`, so a deploy NEVER creates this
 * index. Until this command has been applied, "one row per device" is enforced
 * only by the register upsert, and a concurrent double-register can leave two
 * rows for one token — which sends a member the same notification twice.
 *
 * Dry-run is the default and never changes records or indexes.
 *
 * Run:
 *   npm run migrate:push-device-token-index -w gogocash-api
 *   npm run migrate:push-device-token-index -w gogocash-api -- \
 *     --apply \
 *     --confirm-audit-reviewed \
 *     --confirm-target=<hosts>/<database>
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  formatPushDeviceTokenConflicts,
  migratePushDeviceTokenIndex,
  type PushDeviceIndexDatabase,
} from '../src/notification/push-device-index.migration';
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
  // Credentials are dropped before this string is ever printed.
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
  if (apply && !process.argv.includes('--confirm-audit-reviewed')) {
    throw new Error(
      'Apply requires a reviewed dry run and --confirm-audit-reviewed.',
    );
  }
  const expectedTarget = `${configuredTarget.hosts}/${configuredTarget.database ?? 'test'}`;
  if (apply && argument('confirm-target') !== expectedTarget) {
    throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
  }

  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('migrate-push-device-index'),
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
    const report = await migratePushDeviceTokenIndex(
      database as unknown as PushDeviceIndexDatabase,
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
        `\nDuplicate push device tokens require manual review; this command never removes or changes records:\n${formatPushDeviceTokenConflicts(report.conflicts)}`,
      );
      process.exitCode = 1;
      return;
    }
    if (report.index.action === 'conflict') process.exitCode = 1;
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
