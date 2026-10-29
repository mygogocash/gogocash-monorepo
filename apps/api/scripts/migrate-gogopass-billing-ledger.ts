/**
 * #4069: audits and creates the GoGoPass billing ledger's own indexes on
 * gogopass_billing_events. Dry-run is the default and apply never drops
 * conflicting indexes or repairs duplicate data. The ledger writes nothing
 * until every one of its indexes is ready.
 *
 * Run:
 *   npm run migrate:gogopass-billing-ledger -w gogocash-api
 *   npm run migrate:gogopass-billing-ledger -w gogocash-api -- \
 *     --apply --confirm-audit-reviewed --confirm-target=<hosts>/<database>
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  migrateGoGoPassBillingLedgerIndexes,
  type GoGoPassIndexDatabase,
} from '../src/customer-billing/gogopass-index.migration';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function sanitizedMongoTarget(uri: string): {
  database: string | null;
  hosts: string;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { database: database || null, hosts };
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

  const client = new MongoClient(uri);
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
    const report = await migrateGoGoPassBillingLedgerIndexes(
      database as unknown as GoGoPassIndexDatabase,
      { apply },
    );
    console.log(
      JSON.stringify(
        { database: database.databaseName, target: expectedTarget, ...report },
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
