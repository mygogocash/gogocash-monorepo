/**
 * One-shot idempotent backfill: stamp `offers.ops_alerted_at` on every offer that
 * is ALREADY `pending_review`, so the new ops-alert sweep treats the existing
 * backlog as already announced.
 *
 * IMPORTANT — run this BEFORE the first sync after deploying the
 * pending-review ops alert (`OfferPendingReviewAlertService.sweepAndAlert`).
 * That sweep announces every `pending_review` offer with no `ops_alerted_at`.
 * Without this backfill, the first cron pass emails the ops mailbox about the
 * entire pre-existing catalogue backlog — which is noise, not a signal, and
 * teaches the recipients to ignore the alert.
 *
 * Idempotent: the filter excludes rows already stamped, so re-running is a no-op.
 * Only ever ADDS a field to `pending_review` rows — no status is changed, nothing
 * is deleted, and `approved` / `rejected` offers are untouched.
 *
 * Run:
 *   npm run backfill:offer-ops-alerted:dry   # preview, writes nothing
 *   npm run backfill:offer-ops-alerted       # apply
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 */

import 'dotenv/config';
import mongoose, { Model } from 'mongoose';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  console.log(
    `[backfill-offer-ops-alerted] connecting (${dryRun ? 'DRY RUN' : 'APPLY'})…`,
  );
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('backfill-offer-ops-alerted'),
  );

  const OfferModel = (mongoose.models[Offer.name] ??
    mongoose.model(Offer.name, OfferSchema)) as Model<Offer>;

  // Exactly the sweep's predicate: pending review, never announced. Annotated so
  // the `status` literal is not widened to `string` (mongoose 9 renamed
  // FilterQuery to QueryFilter — see scripts/seed-top-brands.ts).
  const filter: mongoose.QueryFilter<Offer> = {
    status: 'pending_review',
    ops_alerted_at: { $exists: false },
  };
  const toUpdate = await OfferModel.countDocuments(filter);

  if (dryRun) {
    console.log(
      `[backfill-offer-ops-alerted] done — would-update=${toUpdate} (dry run, nothing written)`,
    );
    console.log(
      `[backfill-offer-ops-alerted] without this backfill, the first sync would email ops about ${toUpdate} offer(s).`,
    );
    await mongoose.disconnect();
    return;
  }

  const result = await OfferModel.updateMany(filter, {
    $set: { ops_alerted_at: new Date() },
  });

  console.log(
    `[backfill-offer-ops-alerted] done — matched=${toUpdate} updated=${
      result.modifiedCount ?? 0
    }`,
  );
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
