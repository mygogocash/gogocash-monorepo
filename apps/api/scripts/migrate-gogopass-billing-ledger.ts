/**
 * GoGoPass billing ledger expand migration: creates the exact
 * `gogopass_billing_events` indexes plus the reconciliation/console support
 * indexes (memberships.provider_app_user_id, webhook inbox status/updatedAt,
 * gogopass_trial_waiver_claims.withdraw_id),
 * and backfills integer satang on `gogopass_benefit_redemptions`. Dry-run is
 * the default. Apply never drops an index, never rewrites a float field, and
 * never rounds an amount that is not exact in satang (those rows are
 * quarantined: counted in `satang.needsReview` and left for review).
 *
 * Exit code: 0 when `ready` (every index exists and every convertible row has
 * satang; quarantined rows never block this). 1 when apply still has work to
 * do (a dry-run with missing indexes or convertible rows), an index needs a
 * reviewed repair (`conflict` / `duplicates`), a convertible row is still
 * missing satang after apply (`blocked`), or the run failed.
 *
 * Run:
 *   npm run migrate:gogopass-billing-ledger -w gogocash-api
 *   npm run migrate:gogopass-billing-ledger -w gogocash-api -- \
 *     --apply --confirm-audit-reviewed --confirm-target=<hosts>/<database>
 *
 * Output: sanitized target (no credentials), per-index actions and satang
 * counts only. No document contents are printed.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  migrateGoGoPassBillingLedger,
  type GoGoPassBillingLedgerMigrationDatabase,
} from '../src/customer-billing/gogopass-billing-ledger.migration';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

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

  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('migrate-gogopass-billing-ledger'),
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
    const report = await migrateGoGoPassBillingLedger(
      database as unknown as GoGoPassBillingLedgerMigrationDatabase,
      { apply },
    );
    console.log(
      JSON.stringify(
        {
          database: database.databaseName,
          mode: apply ? 'apply' : 'dry-run',
          target: expectedTarget,
          ...report,
        },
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
