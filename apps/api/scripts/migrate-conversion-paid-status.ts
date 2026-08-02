import { MongoClient } from 'mongodb';
import {
  migrateConversionPaidStatus,
  type PaidStatusMigrationCollection,
} from '../src/withdraw/conversion-paid-status.migration';

/**
 * Backfill legacy `conversion_status: 'paid'` rows to the canonical
 * `'approved'`. Dry-run by default; `--apply` writes and additionally requires
 * `--confirm-database=<name>`.
 *
 *   Dry run: MONGO_URI=... npm run migrate:conversion-paid-status:dry
 *   Apply:   MONGO_URI=... npm run migrate:conversion-paid-status -- \
 *              --apply --confirm-database=<db>
 *
 * Record the printed `affected_ids` — it is the rollback set. Rolling back
 * means re-setting `conversion_status: 'paid'` on exactly those ids; a blind
 * reverse update would flip genuinely-approved rows.
 *
 * The Phase-3 contract gate is `residual_paid: 0` on production.
 */

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const apply = process.argv.includes('--apply');

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const database = client.db();
    if (apply && argument('confirm-database') !== database.databaseName) {
      throw new Error(
        `Apply requires --confirm-database=${database.databaseName}.`,
      );
    }
    const report = await migrateConversionPaidStatus(
      database.collection(
        'conversions',
      ) as unknown as PaidStatusMigrationCollection,
      { apply },
    );
    console.log(
      JSON.stringify(
        {
          database: database.databaseName,
          ...report,
        },
        null,
        2,
      ),
    );
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
