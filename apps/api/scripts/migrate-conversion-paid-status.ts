/**
 * Backfill every non-canonical spelling of the approved state — `paid`, `Paid`,
 * `PAID`, `Approved`, `APPROVED`, padded variants — to the canonical
 * `'approved'`. Scope is derived from the same matcher the read paths use, so a
 * row the balance counts as approved today cannot be left behind for the
 * contract phase to strand.
 *
 * This rewrites `conversion_status`, which drives withdrawable balances, quest
 * ranks and purchase-point awards. It is a money-path write, so it carries the
 * repo's strictest runner gates rather than the lighter index-migration ones.
 *
 * ORDER MATTERS. Run the authoritative lifecycle pass FIRST
 * (GET /tasks/update-conversions-paid-to-approved/:id), which re-ingests each
 * row through ConversionIngestService and records the quest transition + outbox
 * event. This script writes the status bytes directly; a row it canonicalises
 * without that prior pass loses its quest progress irrecoverably, because it
 * then no longer matches changeConversionPaid()'s non-canonical filter. Treat
 * this migration as the SWEEPER for rows the lifecycle pass could not upsert.
 *
 * Run:
 *   npm run migrate:conversion-paid-status:dry
 *   npm run migrate:conversion-paid-status -- \
 *     --apply \
 *     --confirm-audit-reviewed \
 *     --confirm-lifecycle-swept \
 *     --confirm-target=<hosts>/<database>
 *
 * Dry run is the default and never writes.
 *
 * Record the printed `affected_ids` — it is the rollback set. Rolling back means
 * restoring each id's prior value; a blind reverse update would flip
 * genuinely-approved rows. Prior values are not all `paid` (mixed-case and
 * padded `Approved` rows are folded too), so capture them first if an exact
 * revert matters.
 *
 * The contract-phase gate is `residual_non_canonical: 0` on production.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  migrateConversionPaidStatus,
  type PaidStatusLifecycleCollection,
  type PaidStatusMigrationCollection,
} from '../src/withdraw/conversion-paid-status.migration';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

/**
 * Host(s) + database from the URI, with any credentials stripped so the target
 * can be echoed and confirmed without leaking a password.
 *
 * The database is returned as null when the URI omits it: `client.db()` would
 * then silently fall back to MongoDB's `test` default, and a confirmation value
 * naming that default would "pass" while pointing somewhere unintended.
 */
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
  // Ordering gate. This script writes conversion_status directly, whereas
  // changeConversionPaid() re-ingests each row through the authoritative
  // lifecycle and records the quest transition + outbox event that carry the
  // purchase into v2 quest progress. Canonicalising first destroys that
  // opportunity permanently: the row becomes exactly 'approved' and no longer
  // matches changeConversionPaid()'s non-canonical filter, so it can never be
  // routed through the lifecycle afterwards.
  if (apply && !process.argv.includes('--confirm-lifecycle-swept')) {
    throw new Error(
      'Apply requires --confirm-lifecycle-swept. Run the authoritative lifecycle ' +
        'pass FIRST (GET /tasks/update-conversions-paid-to-approved/:id), then use ' +
        'this migration only as the sweeper for rows it could not upsert. Applying ' +
        'before that sweep silently drops those rows out of quest progress and ' +
        'rewards, and they cannot be recovered through the normal tooling.',
    );
  }
  // Host-qualified on purpose: a bare database name is satisfied by any cluster
  // that happens to use it, so staging and production would confirm identically.
  const expectedTarget = `${configuredTarget.hosts}/${configuredTarget.database ?? 'test'}`;
  if (apply && argument('confirm-target') !== expectedTarget) {
    throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
  }

  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('migrate-conversion-paid-status'),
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
    const report = await migrateConversionPaidStatus(
      database.collection(
        'conversions',
      ) as unknown as PaidStatusMigrationCollection,
      database.collection(
        'quest_conversion_transitions',
      ) as unknown as PaidStatusLifecycleCollection,
      { apply },
    );
    if (report.skipped_missing_lifecycle.length > 0) {
      console.error(
        `\n${report.skipped_missing_lifecycle.length} row(s) have no quest_conversion_transitions entry and were NOT rewritten.\n` +
          'The lifecycle sweep either never reached them or failed non-throwingly ' +
          '(quarantined / duplicate / stale). They still count toward ' +
          'residual_non_canonical, so the contract phase stays blocked until they ' +
          'are reconciled. Re-run the lifecycle sweep and inspect its receipt.',
      );
      process.exitCode = 1;
    }
    console.log(
      JSON.stringify(
        { target: expectedTarget, database: database.databaseName, ...report },
        null,
        2,
      ),
    );
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
