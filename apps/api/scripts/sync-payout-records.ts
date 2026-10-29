/**
 * #3114 slice 2 (D6): fills `payout_records` from the payouts that exist today
 * and reports parity between the source rows and the records.
 *
 * What counts as a payout: conversions whose offer name is
 * `reward_conversion_quest` (Create Reward and quest prizes) or
 * `referral_bonus_conversion`, or that carry `quest_synthetic_reward: true`;
 * and walletadjustments credits that carry a reward kind (giveaway, prize,
 * compensation). Wallet credits without a reward kind and all debits are
 * counted in the report, not recorded.
 *
 * Apply writes only `payout_records`. It inserts a record for each payout that
 * has none, and moves a record's `status` and `kind` to its source's (compare
 * and set). It never changes an amount, a member, a type or a date, and it never
 * deletes a record. It never writes `conversions` or `walletadjustments`.
 *
 * Run (a dry run is the DEFAULT and writes nothing):
 *   npm run sync:payout-records -w gogocash-api
 *   npm run sync:payout-records -w gogocash-api -- \
 *     --apply --confirm-target=<hosts>/<database>
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed),
 * --confirm-target (required with --apply). Reads MONGO_URI from the
 * environment. A dry run after an apply must print parity: 'equal'.
 * parity: 'blocked' means a skipped payout the partner has not turned down could
 * not be recorded; skippedCountableRows lists its id and reason. parity:
 * 'different' means the records and the source do not match yet, including a
 * status or kind move still to make. A payout ingest holds (conversion_status
 * quarantined) is counted in quarantined and never inserted; a record already
 * written for it moves to quarantined by compare-and-set.
 *
 * Nothing reads `payout_records` until S2c. Two writers: this script and, behind
 * PAYOUT_RECORD_DUAL_WRITE_ENABLED, the payout write paths (#3114 S2b). This script
 * reads the records before the source rows, so a status the dual-write moved
 * meanwhile is never moved back.
 */
import 'dotenv/config';
import mongoose from 'mongoose';

import {
  parsePayoutSyncOptions,
  syncPayoutRecords,
  type PayoutSyncDb,
} from '../src/withdraw/payout-record-sync';

const log = (message: string) =>
  console.log(`[sync-payout-records] ${message}`);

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
  const options = parsePayoutSyncOptions(process.argv.slice(2));
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');

  const target = sanitizedMongoTarget(uri);
  const expectedTarget = `${target.hosts}/${target.database ?? 'test'}`;
  if (options.apply) {
    if (!target.database) {
      throw new Error(
        'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
      );
    }
    if (options.confirmTarget !== expectedTarget) {
      throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
    }
  }

  log(
    options.apply
      ? 'mode: APPLY (writes payout_records only)'
      : 'mode: DRY RUN (writes nothing)',
  );
  await mongoose.connect(uri);
  try {
    const report = await syncPayoutRecords(
      mongoose.connection.db as unknown as PayoutSyncDb,
      { apply: options.apply, now: new Date() },
    );
    console.log(JSON.stringify({ target: expectedTarget, ...report }, null, 2));
    if (!options.apply) {
      log('dry run complete: nothing was written.');
    }
    if (options.apply && report.parity !== 'equal') {
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      `[sync-payout-records] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
