/**
 * Ingest Impact My Brands Active contracts as `source=impact` Offers.
 *
 * Default is dry-run / seed-write. Mongo writes require `--apply --confirm`
 * and `MONGO_URI`. New rows are `pending_review` + `disabled: true` so they
 * cannot mint or appear on the customer catalogue until an admin Live toggle.
 * Re-runs never overwrite status, disabled, or an existing tracking_link.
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
  parseImpactIngestCliOptions,
  seedImpactOffersFromCsv,
  type ImpactOfferSeedDoc,
} from '../src/impact/impact-offer-seed';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

const REPO_ROOT = resolve(__dirname, '../../..');
const CSV_PATH = resolve(
  REPO_ROOT,
  'docs/ops/exports/impact-my-brands-2026-09-06.csv',
);
const SEED_PATH = resolve(
  REPO_ROOT,
  'docs/ops/exports/impact-active-offers-seed-2026-09-06.json',
);

function loadSeed(): ReturnType<typeof seedImpactOffersFromCsv> {
  const csvText = readFileSync(CSV_PATH, 'utf8');
  return seedImpactOffersFromCsv(csvText);
}

async function applySeeds(
  OfferModel: Model<Offer>,
  offers: ImpactOfferSeedDoc[],
): Promise<{ inserted: number; existing: number }> {
  let inserted = 0;
  let existing = 0;
  for (const offer of offers) {
    const result = await OfferModel.updateOne(
      { source: 'impact', offer_id: offer.offer_id },
      {
        $set: {
          source: 'impact',
          sync_mode: 'managed',
          partner_availability: 'available',
          partner_last_synced_at: new Date(),
          partner_last_sync_state: 'succeeded',
          partner_last_sync_error: null,
          affiliate_network_id: 'impact',
        },
        $setOnInsert: {
          offer_id: offer.offer_id,
          merchant_id: offer.merchant_id,
          offer_name: offer.offer_name,
          provider_external_id: String(offer.offer_id),
          status: 'pending_review',
          disabled: true,
          // #3112: "Partner allows cashback" starts unanswered.
          cashback_allowed: null,
          tracking_link: offer.tracking_link,
          ...(offer.preview_url ? { preview_url: offer.preview_url } : {}),
          ...(offer.merchant_domains
            ? { merchant_domains: offer.merchant_domains }
            : {}),
          categories: offer.categories,
          allows_deep_linking: offer.allows_deep_linking,
          currency: offer.currency,
          partner_display_name: offer.partner_display_name,
          ...(offer.commission_store != null
            ? { commission_store: offer.commission_store }
            : {}),
        },
      },
      { upsert: true },
    );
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
  const { offers, skipped } = loadSeed();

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

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('ingest-impact-active-offers'),
  );
  const OfferModel = (mongoose.models[Offer.name] ??
    mongoose.model(Offer.name, OfferSchema)) as Model<Offer>;
  try {
    const result = await applySeeds(OfferModel, offers);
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
