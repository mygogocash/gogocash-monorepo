/**
 * Audits, and only then creates, the indexes the two money collections
 * (`withdraws`, `conversions`) declare but no longer build themselves.
 *
 * `withdraw.schema.ts` and `conversion.schema.ts` both carry
 * `autoIndex: false`, so a deployment can never start an index build over live
 * payout data on its own. This script is the sole controlled path.
 *
 * DRY RUN IS THE DEFAULT and doubles as the readiness check: it changes
 * nothing, prints a per-index `ready | missing | conflict` report, and exits
 * non-zero when the deployed collections do not match what the schemas
 * declare.
 *
 * Additive-only: it can only CREATE. A live index that shares a name but not a
 * definition is reported as a conflict and refused — nothing is dropped.
 *
 * Run:
 *   npm run migrate:money-collection-indexes
 *   npm run migrate:money-collection-indexes -- \
 *     --apply \
 *     --confirm-audit-reviewed \
 *     --confirm-target=<hosts>/<database>
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  migrateMoneyCollectionIndexes,
  type MoneyCollectionIndexDatabase,
} from '../src/withdraw/schemas/money-collection-index.migration';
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
    scriptMongoAppNameOption('migrate-money-collection-indexes'),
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
    const report = await migrateMoneyCollectionIndexes(
      database as unknown as MoneyCollectionIndexDatabase,
      { apply },
    );
    console.log(
      JSON.stringify(
        { target: expectedTarget, database: database.databaseName, ...report },
        null,
        2,
      ),
    );
    // The readiness signal: a dry run that finds anything missing or in
    // conflict is a deployment whose declared indexes do not exist.
    if (!report.ready) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
