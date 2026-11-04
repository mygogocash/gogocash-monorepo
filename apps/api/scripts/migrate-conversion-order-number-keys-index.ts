/**
 * Audits and creates the #3132 order-number key index on conversions
 * (conversion_order_number_keys_v1). Dry run is the default and never changes
 * indexes. ConversionSchema sets `autoIndex: false`, so an API deploy never
 * builds this index; this script is the only path that creates it.
 *
 * Run:
 *   npm run migrate:conversion-order-number-keys-index -w gogocash-api
 *   npm run migrate:conversion-order-number-keys-index -w gogocash-api -- \
 *     --apply \
 *     --confirm-target=<hosts>/<database>
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  migrateConversionOrderNumberKeysIndex,
  type ConversionOrderNumberKeysIndexDatabase,
} from '../src/withdraw/conversion-order-number-keys-index.migration';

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
    const report = await migrateConversionOrderNumberKeysIndex(
      database as unknown as ConversionOrderNumberKeysIndexDatabase,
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
