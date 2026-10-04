/**
 * #2186 — promote the legacy worldwide floor onto the real `is_global` flag.
 *
 * Today an offer is "sold everywhere" because its `countries_iso` carries an
 * `INTERNATIONAL` / `GLOBAL` wildcard token, and browse matched that token.
 * `is_global` existed but nothing on the public read path looked at it. The
 * expand step (`globalOrCountryIsoClause`) made browse read BOTH; this script
 * is the backfill step that makes the flag true wherever the token already
 * says so.
 *
 * ## It writes the flag and nothing else
 *
 * `countries` and `countries_iso` are NOT touched. That is the whole safety
 * property: while the tokens remain, either arm of the eligibility `$or` can
 * carry a market on its own, so a half-finished run cannot empty a catalogue.
 * Dropping the tokens is a separate contract PR, gated on a live parity
 * receipt.
 *
 * ## Brands are written too, on purpose
 *
 * `Offer.is_global` is denormalized from `Brand.is_global`, and
 * `BrandService.update` rewrites every variant from the brand row. Flagging
 * offers alone would mean the next unrelated brand edit flips them back to
 * false while the tokens still claim worldwide — a silent partial revert. So
 * the brand row is stamped as well. `default_country` is only filled when
 * absent, because an operator's existing choice is authoritative.
 *
 * Run (dry run is the DEFAULT):
 *   npm run backfill:offer-is-global:dry     # reports only, writes nothing
 *   npm run backfill:offer-is-global:apply   # writes
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed).
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 */

import 'dotenv/config';
import mongoose, { Model, Types } from 'mongoose';

import { Brand, BrandSchema } from '../src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import { countriesToIso2Tokens } from '../src/utils/country';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

/** Availability markers that mean "every market" in the legacy token contract. */
const WORLDWIDE_TOKENS = ['INTERNATIONAL', 'GLOBAL'] as const;

/** Fallback home market for a global brand that never recorded one. */
const DEFAULT_BRAND_COUNTRY = 'TH';

export type OfferIsGlobalBackfillOptions = { apply: boolean };

export function parseOfferIsGlobalBackfillOptions(
  argv: readonly string[],
): OfferIsGlobalBackfillOptions {
  // `--dry-run` beats `--apply`: an operator passing both is contradicting
  // themselves, and ambiguity must not resolve to the writing reading.
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

/**
 * Rows worth loading. Deliberately WIDER than the real selector: the second arm
 * pulls every country-tagged row whose `countries_iso` was never stamped, so a
 * legacy `countries: 'International'` string is still considered. The precise
 * decision is `offerIsWorldwide` below, in memory, using the same tokenizer the
 * writers use.
 *
 * `is_global: { $ne: true }` rather than `false`: rows predating the field have
 * no key at all, and `$ne` matches absent where an equality check would not.
 */
export const OFFER_IS_GLOBAL_CANDIDATE_FILTER = {
  is_global: { $ne: true },
  $or: [
    { countries_iso: { $in: [...WORLDWIDE_TOKENS] } },
    { countries: { $type: 'string', $ne: '' } },
  ],
};

export type OfferRowLike = {
  _id?: unknown;
  brand_id?: unknown;
  countries?: string | null;
  countries_iso?: readonly string[] | null;
};

/**
 * Whether a row already claims worldwide availability through the legacy token
 * contract — either as a stamped `countries_iso` marker, or as an unstamped
 * `countries` string that tokenizes to one. `countriesToIso2Tokens` is the same
 * write-side tokenizer, so this cannot disagree with what a re-sync would
 * stamp.
 */
export function offerIsWorldwide(row: OfferRowLike): boolean {
  const stamped = (row.countries_iso ?? []).map((token) =>
    String(token).trim().toUpperCase(),
  );
  const derived = countriesToIso2Tokens(row.countries);
  return [...stamped, ...derived].some((token) =>
    (WORLDWIDE_TOKENS as readonly string[]).includes(token),
  );
}

export type OfferIsGlobalPlan = {
  offerIds: unknown[];
  brandIds: string[];
  /** Candidates loaded but rejected — worth printing, not writing. */
  skipped: number;
};

/** Pure selection: which offers get the flag, and which brands they roll up to. */
export function planOfferIsGlobalBackfill(
  rows: readonly OfferRowLike[],
): OfferIsGlobalPlan {
  const offerIds: unknown[] = [];
  const brandIds: string[] = [];
  let skipped = 0;

  for (const row of rows) {
    if (!offerIsWorldwide(row)) {
      skipped += 1;
      continue;
    }
    offerIds.push(row._id);
    const brandId = row.brand_id ? String(row.brand_id) : '';
    if (brandId && !brandIds.includes(brandId)) brandIds.push(brandId);
  }

  return { offerIds, brandIds, skipped };
}

async function main(): Promise<void> {
  const { apply } = parseOfferIsGlobalBackfillOptions(process.argv.slice(2));
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is not set. Refusing to guess a database.');
    process.exit(1);
  }

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('backfill-offer-is-global'),
  );
  const OfferModel = (mongoose.models[Offer.name] ??
    mongoose.model(Offer.name, OfferSchema)) as Model<Offer>;
  const BrandModel = (mongoose.models[Brand.name] ??
    mongoose.model(Brand.name, BrandSchema)) as Model<Brand>;

  try {
    const candidates = (await OfferModel.find(
      OFFER_IS_GLOBAL_CANDIDATE_FILTER as never,
      { _id: 1, brand_id: 1, countries: 1, countries_iso: 1 },
    ).lean()) as OfferRowLike[];
    const plan = planOfferIsGlobalBackfill(candidates);

    console.log(`mode=${apply ? 'APPLY' : 'DRY RUN'}`);
    console.log(
      `candidates=${candidates.length} offers_to_flag=${plan.offerIds.length} ` +
        `brands_to_flag=${plan.brandIds.length} skipped=${plan.skipped}`,
    );
    for (const row of candidates.filter(offerIsWorldwide).slice(0, 10)) {
      console.log(
        `  ${String(row._id)} countries=${JSON.stringify(row.countries ?? null)} ` +
          `countries_iso=${JSON.stringify(row.countries_iso ?? null)}`,
      );
    }

    if (!apply) {
      console.log('dry run — nothing written. Re-run with --apply to write.');
      return;
    }

    if (plan.offerIds.length > 0) {
      // `$set` on the flag alone. No `countries` / `countries_iso` key appears
      // in this update, and that is load-bearing (see header).
      const offerResult = await OfferModel.updateMany(
        { _id: { $in: plan.offerIds } },
        { $set: { is_global: true } },
      );
      console.log(`offers updated=${offerResult.modifiedCount ?? 0}`);
    }

    let brandsUpdated = 0;
    for (const brandId of plan.brandIds) {
      if (!Types.ObjectId.isValid(brandId)) continue;
      const brand = await BrandModel.findById(brandId)
        .select('default_country')
        .lean();
      if (!brand) continue;
      const result = await BrandModel.updateOne(
        { _id: new Types.ObjectId(brandId) },
        {
          $set: {
            is_global: true,
            // Only when absent — an operator's recorded home market wins.
            ...(brand.default_country?.trim()
              ? {}
              : { default_country: DEFAULT_BRAND_COUNTRY }),
          },
        },
      );
      brandsUpdated += result.modifiedCount ?? 0;
    }
    console.log(`brands updated=${brandsUpdated}`);
  } finally {
    await mongoose.disconnect();
  }
}

// Only run when invoked directly, so the spec can import the pure helpers.
if (process.argv[1]?.includes('backfill-offer-is-global')) {
  void main();
}
