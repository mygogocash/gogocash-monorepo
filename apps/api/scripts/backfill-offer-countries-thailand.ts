/**
 * One-shot idempotent backfill (M0.4, SEA expansion): tag every offer with an
 * absent/empty `countries` field as `Thailand`.
 *
 * Why
 * ───
 * `countries` is admin-authored (fenced from affiliate syncs), so most synced
 * offers were created with no value at all. An empty `countries` can never
 * match `countryFilterRegex`, which makes the row invisible to every
 * country-filtered browse — today that is masked by the client-side
 * untagged-offer fallback (`regionCatalogFilter.ts:63-66`, "untagged legacy
 * offers stay visible"). The moment a second market opens, that fallback
 * would leak the entire untagged TH catalog into VN/PH/LA. Tagging the
 * backlog `Thailand` (the only market ever operated pre-expansion) closes
 * the leak; new synced offers are born tagged via the credential market in
 * `buildManagedAffiliateSyncUpdate`.
 *
 * The dry run prints the distinct existing `countries` values first — audit
 * that list before applying: if anything other than empty/absent shows up
 * unexpectedly, stop and investigate rather than assume.
 *
 * Run:
 *   npm run backfill:offer-countries:dry   # audit only, writes nothing
 *   npm run backfill:offer-countries       # apply
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 */

import 'dotenv/config';
import mongoose, { Model } from 'mongoose';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import { countriesToIso2Tokens } from '../src/utils/country';

const UNTAGGED_FILTER = {
  $or: [
    { countries: { $exists: false } },
    { countries: null },
    { countries: '' },
    // Whitespace-only values also never match the anchored filter regex.
    { countries: /^\s+$/ },
  ],
};

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  console.log(
    `[backfill-offer-countries] connecting (${dryRun ? 'DRY RUN' : 'APPLY'})…`,
  );
  await mongoose.connect(mongoUri);

  const OfferModel = (mongoose.models[Offer.name] ??
    mongoose.model(Offer.name, OfferSchema)) as Model<Offer>;

  // Audit first: every distinct tagged value, so an unexpected non-TH value
  // is seen BEFORE anything is written.
  const distinct = await OfferModel.distinct('countries');
  console.log(
    `[backfill-offer-countries] distinct countries values (${distinct.length}):`,
  );
  for (const value of distinct) {
    console.log(`  ${JSON.stringify(value)}`);
  }

  const toUpdate = await OfferModel.countDocuments(UNTAGGED_FILTER);
  if (dryRun) {
    console.log(
      `[backfill-offer-countries] done — would-tag=${toUpdate} as 'Thailand' (dry run, nothing written)`,
    );
    await mongoose.disconnect();
    return;
  }

  const result = await OfferModel.updateMany(UNTAGGED_FILTER, {
    $set: { countries: 'Thailand', countries_iso: ['TH'] },
  });
  console.log(
    `[backfill-offer-countries] done — matched=${toUpdate} updated=${
      result.modifiedCount ?? 0
    }`,
  );

  // Phase 2 (M2): stamp `countries_iso` on every already-tagged row so the
  // country filter can switch from $regex to the indexed $in. Idempotent —
  // only rows still missing the derived field are touched.
  const isoMissing = await OfferModel.find(
    { countries: { $type: 'string', $ne: '' }, countries_iso: { $exists: false } },
    { countries: 1 },
  ).lean();
  console.log(
    `[backfill-offer-countries] countries_iso missing on ${isoMissing.length} tagged rows`,
  );
  let isoStamped = 0;
  for (const row of isoMissing) {
    const tokens = countriesToIso2Tokens(String(row.countries ?? ''));
    if (tokens.length === 0) continue;
    await OfferModel.updateOne(
      { _id: row._id },
      { $set: { countries_iso: tokens } },
    );
    isoStamped += 1;
  }
  console.log(`[backfill-offer-countries] countries_iso stamped=${isoStamped}`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
