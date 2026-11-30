/**
 * #4365 (BE-26): give each brand that never had a country list one from its
 * programs (`Brand.countries`). Expand, backfill, switch readers, contract:
 * this is the backfill. Nothing customer-facing reads the list yet, so a run
 * changes nothing members see. See `src/brand/brand-countries-backfill.ts`
 * for what each brand gets and how each write is guarded.
 *
 * Apply writes one field on each brand with none, and one Platform activity
 * row (`brand.countries.updated`, with the run id) in the same transaction,
 * so it needs a replica set (Atlas is one).
 *
 * Run (dry run is the DEFAULT):
 *   npm run backfill:brand-countries -w gogocash-api
 *   npm run backfill:brand-countries -w gogocash-api -- \
 *     --apply --confirm-target=<hosts>/<database>
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed),
 * --confirm-target (required with --apply). Reads MONGO_URI from the
 * environment. Dry run on a copy first, and take a mongodump before APPLY.
 */
import 'dotenv/config';
import mongoose, { Model } from 'mongoose';

import { MongoBrandCountriesAdapter } from '../src/brand/brand-countries.mongo.adapter';
import { Brand, BrandSchema } from '../src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import {
  CountryEntry,
  CountryEntrySchema,
} from '../src/countries/schemas/country.schema';
import {
  countryRegistryFromRows,
  parseBrandCountriesBackfillOptions,
  runBrandCountriesBackfill,
  type BrandCountriesBackfillDeps,
} from '../src/brand/brand-countries-backfill';

const log = (message: string) =>
  console.log(`[backfill-brand-countries] ${message}`);

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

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

function model<T>(name: string, schema: mongoose.Schema): Model<T> {
  return (mongoose.models[name] ?? mongoose.model(name, schema)) as Model<T>;
}

async function main() {
  const options = parseBrandCountriesBackfillOptions(process.argv.slice(2));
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
    if (argument('confirm-target') !== expectedTarget) {
      throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
    }
  }

  log(
    options.apply ? 'mode: APPLY (writes)' : 'mode: DRY RUN (writes nothing)',
  );
  await mongoose.connect(uri);
  try {
    const brandModel = model<Brand>(Brand.name, BrandSchema);
    const offerModel = model<Offer>(Offer.name, OfferSchema);
    const countryModel = model<CountryEntry>(
      CountryEntry.name,
      CountryEntrySchema,
    );
    // The registry as `CountriesService.list` reads it: the seeded countries
    // until the collection has rows (`countryRegistryFromRows`).
    const registry = countryRegistryFromRows(
      (await countryModel.find({}, { iso2: 1 }).lean().exec()) as Array<{
        iso2?: unknown;
      }>,
    );

    // Each written brand records one Platform activity event in the same
    // transaction as its guarded write.
    const at = new Date();
    const run = {
      id: `brand-countries-${at.toISOString().replace(/[-:.]/g, '')}`,
      at,
    };
    const activity = mongoose.connection.collection('admin_activity_events');
    const runInTransaction = async (
      work: (session: mongoose.ClientSession) => Promise<void>,
    ) => {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(() => work(session));
      } finally {
        await session.endSession();
      }
    };

    const report = await runBrandCountriesBackfill(
      {
        // The brand reads and the guarded write go through the port (#6464
        // Part 3); the activity insert still takes the session.
        port: new MongoBrandCountriesAdapter(
          brandModel as never,
          offerModel as never,
        ),
        activity,
        runInTransaction,
        registry,
        run,
      } as unknown as BrandCountriesBackfillDeps,
      options,
    );
    console.log(
      JSON.stringify(
        {
          target: expectedTarget,
          ...(options.apply ? { run_id: run.id } : {}),
          ...report,
        },
        null,
        2,
      ),
    );
    if (!options.apply) log('dry run complete: nothing was written.');
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      `[backfill-brand-countries] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
