/**
 * One-shot idempotent backfill (#728 / #724): enable the GoGoCash brand category
 * on existing offers that already carry a category label but were never marked
 * `brand_category_enabled`.
 *
 * Why: the customer category browse (and the policy auto-link) key off the
 * GoGoCash brand category, and the API only counts it when
 * `offer_display_tags.brand_category_enabled === true`. Operators set a Brand
 * category (e.g. Ninja Wifi → "Digital Services") without flipping the separate
 * "Active Tags" toggle, so the brand never appeared on its category page. The
 * admin forms now auto-enable on pick (single rule: enabled ⟺ label set); this
 * script applies that same rule to the docs already in the database so the fix
 * lands without a manual re-save of every brand.
 *
 * Rule: any offer whose `brand_category_label` has a non-whitespace value and
 * whose `brand_category_enabled` is not already `true` → set it `true`.
 * Offers with a blank/absent label are left untouched (they use the partner
 * feed). Fully idempotent: re-running matches nothing once applied.
 *
 * Run:
 *   npm run backfill:brand-category-enabled:dry   # preview, writes nothing
 *   npm run backfill:brand-category-enabled       # apply
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 */

import 'dotenv/config';
import mongoose, { Model } from 'mongoose';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

// A label with at least one non-whitespace char — mirrors the admin
// normalizeBrandCategoryTags rule (enabled ⟺ label set) exactly.
const BRAND_CATEGORY_BACKFILL_FILTER = {
  'offer_display_tags.brand_category_label': { $regex: /\S/ },
  'offer_display_tags.brand_category_enabled': { $ne: true },
} as const;

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  console.log(
    `[backfill-brand-category-enabled] connecting (${dryRun ? 'DRY RUN' : 'APPLY'})…`,
  );
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('backfill-brand-category-enabled'),
  );

  const OfferModel = (mongoose.models[Offer.name] ??
    mongoose.model(Offer.name, OfferSchema)) as Model<Offer>;

  const matched = await OfferModel.countDocuments(
    BRAND_CATEGORY_BACKFILL_FILTER,
  ).exec();
  console.log(
    `[backfill-brand-category-enabled] ${matched} offer(s) have a brand_category_label but brand_category_enabled !== true.`,
  );

  if (matched > 0 && !dryRun) {
    const sample = await OfferModel.find(BRAND_CATEGORY_BACKFILL_FILTER)
      .select('offer_name offer_display_tags.brand_category_label')
      .limit(20)
      .lean()
      .exec();
    for (const doc of sample) {
      const tags = (
        doc as { offer_display_tags?: { brand_category_label?: string } }
      ).offer_display_tags;
      console.log(
        `  - ${(doc as { offer_name?: string }).offer_name ?? '(unnamed)'} → "${tags?.brand_category_label ?? ''}"`,
      );
    }

    const result = await OfferModel.updateMany(BRAND_CATEGORY_BACKFILL_FILTER, {
      $set: { 'offer_display_tags.brand_category_enabled': true },
    }).exec();
    console.log(
      `[backfill-brand-category-enabled] APPLIED — modified ${result.modifiedCount} offer(s).`,
    );
  } else if (dryRun) {
    console.log(
      '[backfill-brand-category-enabled] DRY RUN — no writes. Re-run without --dry-run to apply.',
    );
  } else {
    console.log('[backfill-brand-category-enabled] Nothing to backfill.');
  }

  await mongoose.disconnect();
}

main().catch((error) => {
  console.error('[backfill-brand-category-enabled] failed:', error);
  process.exit(1);
});
