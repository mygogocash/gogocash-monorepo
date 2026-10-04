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
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

export const UNTAGGED_FILTER = {
  $or: [
    { countries: { $exists: false } },
    { countries: null },
    { countries: '' },
    // Whitespace-only values also never match the anchored filter regex.
    { countries: /^\s+$/ },
  ],
};

/**
 * Rows that are country-tagged but carry no usable `countries_iso` tokens.
 *
 * All THREE absent shapes, not just `$exists: false`. An empty array is
 * present, so `$exists: false` skips it — and `[]` is the shape production
 * actually had on 2026-08-16, when 0 of 262 offers carried tokens and every
 * country-filtered query returned `total: 0`. Phase 2 would have selected NONE
 * of them and printed `stamped=0`, which reads identically to "already
 * complete" (#1949).
 *
 * Matches the shapes the coverage audit counts, so the two cannot disagree
 * about whether a row needs stamping.
 */
export const ISO_MISSING_FILTER = {
  countries: { $type: 'string', $ne: '' },
  $or: [
    { countries_iso: { $exists: false } },
    { countries_iso: { $size: 0 } },
    { countries_iso: null },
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
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('backfill-offer-countries-thailand'),
  );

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
  // Counted BEFORE the dry-run return so a dry run covers BOTH phases. It
  // previously returned first, so `--dry-run` could never say anything about
  // `countries_iso` stamping — the only way to learn what phase 2 would do was
  // to run it for real against production, which is how #1949 stayed invisible
  // (#1950).
  const isoMissingPreview = await OfferModel.find(
    ISO_MISSING_FILTER as never,
    { countries: 1 },
  ).lean();

  if (dryRun) {
    console.log(
      `[backfill-offer-countries] would-tag=${toUpdate} as 'Thailand'`,
    );
    console.log(
      `[backfill-offer-countries] would-stamp countries_iso on ${isoMissingPreview.length} tagged row(s)`,
    );
    // Show how the labels actually resolve: a value that yields no tokens is
    // the one that stays invisible after stamping, and it should be seen here
    // rather than discovered later as a missing offer.
    for (const row of isoMissingPreview.slice(0, 10)) {
      const label = String(row.countries ?? '');
      const tokens = countriesToIso2Tokens(label);
      console.log(
        `  ${JSON.stringify(label)} -> ${tokens.length > 0 ? JSON.stringify(tokens) : 'NO TOKENS (would stay untagged)'}`,
      );
    }
    console.log('[backfill-offer-countries] done (dry run, nothing written)');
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
  const isoMissing = isoMissingPreview;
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
  // `stamped=0` is ambiguous on its own — it reads the same whether nothing
  // needed stamping or nothing matched the selector. Say which.
  console.log(
    isoMissing.length === 0
      ? '[backfill-offer-countries] countries_iso stamped=0 (no tagged row was missing tokens)'
      : `[backfill-offer-countries] countries_iso stamped=${isoStamped} of ${isoMissing.length} candidate(s)`,
  );
  const unresolvable = isoMissing.length - isoStamped;
  if (unresolvable > 0) {
    console.log(
      `[backfill-offer-countries] WARNING: ${unresolvable} row(s) yielded no tokens and remain untagged — inspect their countries values`,
    );
  }
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
