/**
 * Audits and then creates the `conversions` compound read index
 * `(aff_sub1, conversion_status)` that lets the wallet reads' legacy
 * `aff_sub1` branch seek instead of scanning the collection (see
 * src/withdraw/conversion-aff-sub1-status-index.migration.ts). Dry-run is the
 * default and never changes records or indexes.
 *
 * Additive-only: this never drops an existing index.
 *
 * Run:
 *   npm run migrate:conversion-aff-sub1-status-index
 *   npm run migrate:conversion-aff-sub1-status-index -- \
 *     --apply \
 *     --confirm-audit-reviewed \
 *     --confirm-target=<hosts>/<database>
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  migrateConversionAffSub1StatusIndex,
  type ConversionAffSub1StatusIndexDatabase,
} from '../src/withdraw/conversion-aff-sub1-status-index.migration';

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
    const report = await migrateConversionAffSub1StatusIndex(
      database as unknown as ConversionAffSub1StatusIndexDatabase,
      { apply },
    );
    console.log(
      JSON.stringify(
        { target: expectedTarget, database: database.databaseName, ...report },
        null,
        2,
      ),
    );
    if (
      report.index.action === 'conflict' ||
      report.index.action === 'blocked'
    ) {
      process.exitCode = 1;
    }
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
