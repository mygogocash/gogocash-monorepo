/**
 * #3106 — report (and, only when told to, save) brand terms on purchases
 * stored before purchases carried them.
 *
 * Owner decision (2 Oct 2026): an order is paid on the brand terms in force
 * at its purchase time, cut to 2 decimals. New purchases are stamped at
 * ingest. Older ones keep the live Fee Structure and Max cap, uncut, so
 * nothing a member already has moves. There is no dated history of past
 * terms, so stamping them can only freeze TODAY's terms on them, and the cut
 * lowers a line by less than one satang. Whether to do that is the founder's
 * call.
 *
 * DRY RUN BY DEFAULT. Without a flag it only reports: how many purchases a
 * stamp would cover and skip (and why), and per currency how many amounts the
 * cut would lower and by how much in total — for every status and for
 * approved purchases (the ones in Available) on their own.
 *
 *   --apply   saves the terms on the purchases the report counted. Write-once:
 *             a purchase that already has terms is never changed, and the
 *             stored payout, every withdrawal and every paid bonus are never
 *             touched. Take a mongodump of `conversions` first.
 *
 * Run (from apps/api, with MONGO_URI set):
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-purchase-terms-snapshot.ts
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-purchase-terms-snapshot.ts --apply
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import {
  CONVERSION_CAP_IDENTITY_FIELDS,
  loadOfferMaxCapIndex,
} from '../src/withdraw/conversion-offer-identity.util';
import {
  addPurchaseTermsBackfillReport,
  emptyPurchaseTermsBackfillReport,
  planPurchaseTermsBackfill,
  type BackfillRow,
} from '../src/withdraw/purchase-terms-backfill';
import { resolveMaxCapEnforceFrom } from '../src/withdraw/withdraw-conversion-cap';

const TAG = '[backfill-purchase-terms-snapshot]';
/** Rows planned per offers read. */
const BATCH_SIZE = 1000;

const PROJECTION = {
  _id: 1,
  payout: 1,
  currency: 1,
  original_currency: 1,
  conversion_status: 1,
  createdAt: 1,
  offer_name: 1,
  quest_synthetic_reward: 1,
  catalog_currency: 1,
  catalog_policy_version: 1,
  terms_fee_percent: 1,
  ...Object.fromEntries(
    CONVERSION_CAP_IDENTITY_FIELDS.map((field) => [field, 1 as const]),
  ),
};

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error(`${TAG} MONGO_URI is not set. Aborting.`);
    process.exit(1);
  }
  // Purchases stored after this moment are stamped at ingest.
  const runStartedAt = new Date();

  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  if (!db) {
    console.error(`${TAG} No database handle after connect. Aborting.`);
    process.exit(1);
  }
  const conversions = db.collection('conversions');
  const offers = db.collection('offers');

  const fee = (await db
    .collection('feerates')
    .findOne({}, { projection: { system: 1, max_cap: 1 } })) as {
    system?: unknown;
    max_cap?: unknown;
  } | null;
  const offerReader = {
    find: (filter: Record<string, unknown>, projection: Record<string, 1>) => ({
      lean: () => offers.find(filter, { projection }).toArray(),
    }),
  };
  const cutoff = resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM);

  const report = emptyPurchaseTermsBackfillReport();
  let modified = 0;
  let planned = 0;
  const cursor = conversions.find(
    {
      terms_fee_percent: { $exists: false },
      // Stored before this run; a row with no createdAt is older still.
      $or: [
        { createdAt: { $lt: runStartedAt } },
        { createdAt: { $exists: false } },
      ],
    },
    { projection: PROJECTION, batchSize: BATCH_SIZE },
  );
  let batch: BackfillRow[] = [];
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const offerMaxCaps = await loadOfferMaxCapIndex(offerReader, batch);
    const plan = planPurchaseTermsBackfill(batch, {
      fee,
      offerMaxCaps,
      cutoff,
      now: runStartedAt,
    });
    addPurchaseTermsBackfillReport(report, plan.report);
    planned += plan.writes.length;
    if (apply) {
      for (const write of plan.writes) {
        const result = await conversions.updateOne(
          { _id: write._id as never, terms_fee_percent: { $exists: false } },
          { $set: write.snapshot },
        );
        modified += result.modifiedCount;
      }
    }
    batch = [];
  };
  for await (const row of cursor) {
    batch.push(row as unknown as BackfillRow);
    if (batch.length >= BATCH_SIZE) await flush();
  }
  await flush();

  // The denominator, so "0 to stamp" cannot read as a clean result when the
  // query simply reached an empty database.
  const conversionsTotal = await conversions.estimatedDocumentCount();

  console.log(
    JSON.stringify({
      mode: apply ? 'apply' : 'dry_run',
      run_started_at: runStartedAt.toISOString(),
      conversions_total_estimate: conversionsTotal,
      fee_system_percent: fee?.system ?? null,
      fee_max_cap: fee?.max_cap ?? null,
      ...report,
    }),
  );

  if (apply) {
    console.log(
      JSON.stringify({ applied: 'purchase_terms', planned, modified }),
    );
  } else {
    console.log(`${TAG} DRY RUN: nothing written.`);
  }
  await mongoose.disconnect();
}

main().catch((error: unknown) => {
  console.error(
    `${TAG} failed:`,
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
});
