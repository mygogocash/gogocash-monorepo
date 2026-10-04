/**
 * Audits and creates partner-program indexes (#1060). Schemas set
 * `autoIndex: false`; without this script unique money-path pins never land.
 * Dry-run is the default and never changes indexes.
 *
 * Run:
 *   npm run migrate:partner-indexes -w gogocash-api
 *   npm run migrate:partner-indexes -w gogocash-api -- \
 *     --apply \
 *     --confirm-target=<hosts>/<database>
 *
 * Also run `migrate:user-identity-index` before MiniPay SIWE / link flows —
 * that unique partial index is owned by a separate migration.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  migratePartnerIndexes,
  type PartnerIndexDatabase,
} from '../src/partner/partner-index.migration';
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
    scriptMongoAppNameOption('migrate-partner-indexes'),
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
    const report = await migratePartnerIndexes(
      database as unknown as PartnerIndexDatabase,
      { apply },
    );
    console.log(
      JSON.stringify(
        { target: expectedTarget, database: database.databaseName, ...report },
        null,
        2,
      ),
    );
    if (!report.ready) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
