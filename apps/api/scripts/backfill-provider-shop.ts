/**
 * #2835 — give stored Involve Shopee TH orders Shopee's shop from their stored
 * `adv_sub5` (shop id, shop type, same-shop flag). See
 * `src/involve/provider-shop-backfill.ts` for what is selected and how each
 * write is guarded. Bookkeeping only: no status, amount or payout is read or
 * written.
 *
 * Run (dry run is the DEFAULT):
 *   npm run backfill:provider-shop -w gogocash-api
 *   npm run backfill:provider-shop -w gogocash-api -- \
 *     --apply --confirm-target=<hosts>/<database>
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed),
 * --confirm-target (required with --apply). Reads MONGO_URI from the
 * environment. Take a mongodump before APPLY. Prints counts only.
 */
import 'dotenv/config';
import mongoose, { Model } from 'mongoose';

import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';
import {
  assertProviderShopApplyTarget,
  parseProviderShopBackfillOptions,
  runProviderShopBackfill,
  type ProviderShopBackfillConversionModel,
} from '../src/involve/provider-shop-backfill';
import { createMongoProviderShopBackfillStore } from '../src/involve/provider-shop-backfill.mongo.adapter';

const log = (message: string) =>
  console.log(`[backfill-provider-shop] ${message}`);

async function main() {
  const argv = process.argv.slice(2);
  const options = parseProviderShopBackfillOptions(argv);
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');

  // Throws before any connection when an apply lacks its confirmed target.
  const target = assertProviderShopApplyTarget(uri, argv);

  log(
    options.apply ? 'mode: APPLY (writes)' : 'mode: DRY RUN (writes nothing)',
  );
  await mongoose.connect(uri);
  try {
    const conversionModel = (mongoose.models[Conversion.name] ??
      mongoose.model(Conversion.name, ConversionSchema)) as Model<Conversion>;

    const report = await runProviderShopBackfill(
      {
        store: createMongoProviderShopBackfillStore(
          conversionModel as unknown as ProviderShopBackfillConversionModel,
        ),
      },
      options,
    );
    console.log(JSON.stringify({ target, ...report }, null, 2));
    if (!options.apply) {
      log('dry run complete: nothing was written.');
    }
    if (report.errors > 0) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      `[backfill-provider-shop] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
