import { MongoClient } from 'mongodb';
import {
  migrateConversionPaidStatus,
  type PaidStatusMigrationCollection,
} from '../src/withdraw/conversion-paid-status.migration';

/**
 * Backfill every non-canonical spelling of the approved state — `paid`, `Paid`,
 * `PAID`, `Approved`, `APPROVED`, … — to the canonical `'approved'`. Scope is
 * derived from the same matcher the read paths use, so a row the balance counts
 * as approved today cannot be left behind for contraction to strand.
 *
 * Dry-run by default; `--apply` writes and additionally requires
 * `--confirm-database=<name>`.
 *
 *   Dry run: MONGO_URI=... npm run migrate:conversion-paid-status:dry
 *   Apply:   MONGO_URI=... npm run migrate:conversion-paid-status -- \
 *              --apply --confirm-database=<db>
 *
 * Record the printed `affected_ids` — it is the rollback set. Rolling back
 * means restoring each id's prior value; a blind reverse update would flip
 * genuinely-approved rows. Note the prior values are not all `paid` (mixed-case
 * `Approved` rows are folded too), so capture them first if an exact revert
 * matters.
 *
 * The contract-phase gate is `residual_non_canonical: 0` on production.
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
