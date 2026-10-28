/**
 * Ingest Impact My Brands Active contracts as `source=impact` Offers.
 *
 * Default is dry-run / seed-write. Mongo writes require `--apply --confirm`
 * and `MONGO_URI`. New rows are `pending_review` + `disabled: true` so they
 * cannot mint or appear on the customer catalogue until an admin Live toggle.
 * Re-runs never overwrite status, disabled, a rate, or an existing tracking_link.
 *
 * #3112: each row stores the partner's percent as the partner's terms
 * (`commissions`) and a member rate (`commission_store`) of the low end of
 * the first percent the payout text states, x (1 - Fee Structure system fee),
 * cut to 2 decimals. A payout whose later percent is lower, or that states a
 * non-zero fixed amount before its first percent, seeds no member rate (see
 * impact-offer-seed.ts). The dry run and --write-seed read no database and
 * use the 30% default fee; --apply reads Fee Structure first and logs the fee
 * it used.
 *
 *   npm run ingest:impact-active -- --write-seed
 *   MONGO_URI='…' npm run ingest:impact-active:dry
 *   MONGO_URI='…' npm run ingest:impact-active:apply
 */

import 'dotenv/config';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mongoose, { Model } from 'mongoose';

import {
  impactSeedsAtStoredFee,
  impactSeedUpsert,
  parseImpactIngestCliOptions,
  seedImpactOffersFromCsv,
  type ImpactOfferSeedDoc,
} from '../src/impact/impact-offer-seed';
import { DEFAULT_SYSTEM_FEE_PERCENT } from '../src/offer/member-rate-rule';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import { FeeRate, FeeRateSchema } from '../src/withdraw/schemas/feeRate.schema';

const REPO_ROOT = resolve(__dirname, '../../..');
const CSV_PATH = resolve(
  REPO_ROOT,
  'docs/ops/exports/impact-my-brands-2026-09-06.csv',
);
const SEED_PATH = resolve(
  REPO_ROOT,
  'docs/ops/exports/impact-active-offers-seed-2026-09-06.json',
);

function loadSeed(
  feePercent: number,
): ReturnType<typeof seedImpactOffersFromCsv> {
  const csvText = readFileSync(CSV_PATH, 'utf8');
  return seedImpactOffersFromCsv(csvText, feePercent);
}

async function applySeeds(
  OfferModel: Model<Offer>,
  offers: ImpactOfferSeedDoc[],
): Promise<{ inserted: number; existing: number }> {
  let inserted = 0;
  let existing = 0;
  for (const offer of offers) {
    const { filter, update } = impactSeedUpsert(offer, new Date());
    const result = await OfferModel.updateOne(filter, update, { upsert: true });
    if (result.upsertedCount && result.upsertedCount > 0) {
      inserted += 1;
    } else {
      existing += 1;
    }
  }
  return { inserted, existing };
}

async function main(): Promise<void> {
  const opts = parseImpactIngestCliOptions(process.argv.slice(2));
  const { offers, skipped } = loadSeed(DEFAULT_SYSTEM_FEE_PERCENT);

  console.log(
    JSON.stringify(
      {
        csv: CSV_PATH,
        offerCount: offers.length,
        skippedCount: skipped.length,
        skippedReasons: skipped.reduce<Record<string, number>>((acc, row) => {
          acc[row.reason] = (acc[row.reason] ?? 0) + 1;
          return acc;
        }, {}),
        sample: offers[0] ?? null,
        memberRate: {
          rule: 'low end of the first percent x (1 - fee), cut to 2 decimals; none when a later percent is lower or a fixed amount comes first (#3112)',
          feePercent: DEFAULT_SYSTEM_FEE_PERCENT,
          feeSource:
            'preview at the 30% default: this summary reads no database. --apply reads Fee Structure and logs the fee it uses before writing',
        },
        liveGate: {
          status: 'pending_review',
          disabled: true,
          note: 'Admin approve + Live toggle required before customer mint',
        },
      },
      null,
      2,
    ),
  );

  if (opts.writeSeed) {
    writeFileSync(SEED_PATH, `${JSON.stringify(offers, null, 2)}\n`);
    console.error(`[ingest-impact-active] wrote seed ${SEED_PATH}`);
  }

  if (!opts.apply) {
    console.error(
      '[ingest-impact-active] dry-run — no Mongo writes. Re-run with --apply --confirm after review.',
    );
    return;
  }

  if (!opts.confirm) {
    console.error('Refusing --apply without --confirm');
    process.exit(1);
  }

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  await mongoose.connect(mongoUri);
  const OfferModel = (mongoose.models[Offer.name] ??
    mongoose.model(Offer.name, OfferSchema)) as Model<Offer>;
  const FeeRateModel = (mongoose.models[FeeRate.name] ??
    mongoose.model(FeeRate.name, FeeRateSchema)) as Model<FeeRate>;
  try {
    // #3112: the member rate uses Fee Structure's system fee, as payouts do.
    // Read-only; the 30% default applies when no usable fee is stored.
    const fee = (await FeeRateModel.findOne().select('system').lean()) as {
      system?: unknown;
    } | null;
    const { feePercent, offers: seedsAtFee } = impactSeedsAtStoredFee(
      readFileSync(CSV_PATH, 'utf8'),
      fee,
    );
    console.error(
      `[ingest-impact-active] member rate fee ${feePercent}% (Fee Structure system: ${String(fee?.system)})`,
    );
    const result = await applySeeds(OfferModel, seedsAtFee);
    console.error(
      `[ingest-impact-active] apply inserted=${result.inserted} existing=${result.existing}`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
