import mongoose, { Model, Schema } from 'mongoose';

import { defaultGototrackMerchants } from '../src/gototrack/seeds/default-gototrack-merchants';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

type GototrackMerchantSeedDocument = {
  merchant_id: string;
  brand_id: string;
  brand_slug: string;
  merchant_name: string;
  domains: string[];
  android_packages: string[];
  offer_id: number;
  network_merchant_id: number;
  affiliate_network: string;
  cashback_rate: string;
  supported_platforms: string[];
  confidence_threshold: number;
  enabled: boolean;
  supply_status: 'catalog_offer' | 'partner_required';
  supply_blocker: string;
};

type SeedOptions = {
  dryRun: boolean;
  enableFirst: boolean;
  enableSelectors: Set<string>;
  resetEnabled: boolean;
};

type SeedOperation = {
  merchantId: string;
  merchantName: string;
  androidPackages: string[];
  supplyStatus: 'catalog_offer' | 'partner_required';
  enableSelected: boolean;
  willSetEnabled?: boolean;
};

function normalizeSelector(value: string): string {
  return value.trim().toLowerCase();
}

function splitSelectors(value: string): string[] {
  return value.split(',').map(normalizeSelector).filter(Boolean);
}

export function parseSeedOptions(argv: string[]): SeedOptions {
  const options: SeedOptions = {
    dryRun: false,
    enableFirst: false,
    enableSelectors: new Set(),
    resetEnabled: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '--dry-run') {
      options.dryRun = true;
      continue;
    }

    if (arg === '--enable-first') {
      options.enableFirst = true;
      continue;
    }

    if (arg === '--reset-enabled') {
      options.resetEnabled = true;
      continue;
    }

    if (arg === '--enable') {
      const next = argv[index + 1];
      if (!next) {
        throw new Error(
          '--enable requires a merchant id, name, or Android package',
        );
      }
      splitSelectors(next).forEach((selector) =>
        options.enableSelectors.add(selector),
      );
      index += 1;
      continue;
    }

    if (arg.startsWith('--enable=')) {
      splitSelectors(arg.slice('--enable='.length)).forEach((selector) =>
        options.enableSelectors.add(selector),
      );
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return options;
}

function selectorMatchesMerchant(
  selectors: Set<string>,
  merchant: (typeof defaultGototrackMerchants)[number],
): boolean {
  if (selectors.size === 0) {
    return false;
  }

  const merchantSelectors = [
    merchant.merchant_id,
    merchant.merchant_name,
    merchant.brand_slug,
    String(merchant.offer_id),
    String(merchant.network_merchant_id),
    ...merchant.android_packages,
    ...merchant.domains,
  ].map(normalizeSelector);

  return merchantSelectors.some((selector) => selectors.has(selector));
}

export function buildSeedOperations(options: SeedOptions): SeedOperation[] {
  const operations = defaultGototrackMerchants.map((merchant, index) => {
    const enableSelected =
      (options.enableFirst && index === 0) ||
      selectorMatchesMerchant(options.enableSelectors, merchant);
    const willSetEnabled =
      enableSelected || options.resetEnabled ? enableSelected : undefined;

    return {
      merchantId: merchant.merchant_id,
      merchantName: merchant.merchant_name,
      androidPackages: merchant.android_packages,
      supplyStatus: merchant.supply_status,
      enableSelected,
      willSetEnabled,
    };
  });

  // The seed's half of the same guard the map script's enable mode applies.
  //
  // The seed can only ever supply an `offer_id` — `network_merchant_id` and
  // `cashback_rate` are derived by `map-gototrack-merchants.ts` from the offer, so
  // a freshly seeded row is legitimately half-mapped. Publishing one in that state
  // is the ordering hazard: it lists in the customer catalogue, its packages feed
  // the client detection allowlist, `matchMerchant` downgrades it to
  // `manual_review` so no nudge renders, and `resolveMintIdentity` refuses it. The
  // brand reads as supported and can never pay.
  //
  // Throwing rather than warning: this runs before any Mongo write, so a throw
  // means nothing was published. A warning in a script whose default is to write
  // would simply scroll past.
  const unmapped = defaultGototrackMerchants
    .filter((_merchant, index) => operations[index].enableSelected)
    .filter(
      (merchant) =>
        merchant.supply_status === 'partner_required' ||
        !merchant.offer_id ||
        !merchant.network_merchant_id,
    )
    .map(
      (merchant) =>
        `${merchant.merchant_id} (supply_status=${merchant.supply_status}, offer_id=${merchant.offer_id}, network_merchant_id=${merchant.network_merchant_id})`,
    );

  if (unmapped.length > 0) {
    throw new Error(
      `refusing to enable unmapped merchant(s): ${unmapped.join('; ')}. ` +
        `Seed the row, run gototrack:map-merchants to resolve its Involve ids, ` +
        `then enable it.`,
    );
  }

  return operations;
}

/**
 * A2 footgun fix. `offer_id`, `network_merchant_id`, and `brand_id` are
 * the identifiers operators wire in production. Keeping them in the
 * unconditional `$set` clause meant every seed run stomped them back to
 * the hard-coded placeholder zeros, disabling activation for anything an
 * operator had manually mapped. They now live in `$setOnInsert`: written
 * once when a row is first inserted, preserved on subsequent seeds.
 *
 * Catalog-owned copy (name, slug, domains, packages, cashback rate,
 * confidence threshold) stays in `$set` — those are the seed's job to
 * push forward. `enabled` is set explicitly when the operator asked for
 * it (`willSetEnabled` boolean), otherwise falls back to `$setOnInsert`
 * so a subsequent seed run doesn't re-disable a manually-enabled row.
 */
export function buildMerchantUpdate(
  merchant: (typeof defaultGototrackMerchants)[number],
  willSetEnabled: boolean | undefined,
) {
  const $set: Record<string, unknown> = {
    brand_slug: merchant.brand_slug,
    merchant_name: merchant.merchant_name,
    domains: merchant.domains,
    android_packages: merchant.android_packages,
    affiliate_network: merchant.affiliate_network,
    supported_platforms: merchant.supported_platforms,
    confidence_threshold: merchant.confidence_threshold,
    supply_status: merchant.supply_status,
    supply_blocker: merchant.supply_blocker,
  };

  // `cashback_rate` is catalogue-owned and belongs in `$set` — but ONLY when the
  // seed actually has a value. Every seed row ships `''` because the rate is
  // derived from the offer's commissions by `map-gototrack-merchants.ts`, so an
  // unconditional `$set` meant each re-seed silently wiped a mapped rate back to
  // empty, leaving the row activatable but with no rate to show. That is the same
  // footgun the A2 fix closed for the ids, still open for the rate.
  //
  // Not moved to `$setOnInsert`: that would stop the seed pushing a real rate
  // forward, which is the behaviour the comment above intends. Empty means "the
  // seed has no opinion", so it says nothing rather than overwriting.
  if (merchant.cashback_rate) {
    $set.cashback_rate = merchant.cashback_rate;
  }
  const $setOnInsert: Record<string, unknown> = {
    merchant_id: merchant.merchant_id,
    brand_id: merchant.brand_id,
    offer_id: merchant.offer_id,
    network_merchant_id: merchant.network_merchant_id,
  };
  if (willSetEnabled === undefined) {
    $setOnInsert.enabled = merchant.enabled;
  } else {
    $set.enabled = willSetEnabled;
  }
  return { $set, $setOnInsert };
}

function getMerchantModel(): Model<GototrackMerchantSeedDocument> {
  const modelName = 'GototrackMerchant';
  const merchantSchema = new Schema<GototrackMerchantSeedDocument>(
    {
      merchant_id: { type: String, required: true, unique: true },
      brand_id: { type: String, required: true },
      brand_slug: { type: String, required: true },
      merchant_name: { type: String, required: true },
      domains: { type: [String], default: [] },
      android_packages: { type: [String], default: [] },
      offer_id: { type: Number, required: true },
      network_merchant_id: { type: Number, required: true },
      affiliate_network: { type: String, required: true },
      cashback_rate: { type: String, required: true },
      supported_platforms: { type: [String], default: ['android'] },
      confidence_threshold: { type: Number, default: 0.75 },
      enabled: { type: Boolean, default: false },
      supply_status: {
        type: String,
        enum: ['catalog_offer', 'partner_required'],
        default: 'catalog_offer',
      },
      supply_blocker: { type: String, default: '' },
    },
    { collection: 'gogosense_merchants', timestamps: true },
  );

  merchantSchema.index({ enabled: 1 });
  merchantSchema.index({ android_packages: 1 });
  merchantSchema.index({ domains: 1 });

  return (mongoose.models[modelName] ||
    mongoose.model(
      modelName,
      merchantSchema,
    )) as Model<GototrackMerchantSeedDocument>;
}

async function seedGototrackMerchants(options: SeedOptions) {
  const operations = buildSeedOperations(options);
  const selectedCount = operations.filter(
    (operation) => operation.enableSelected,
  ).length;

  if (options.dryRun) {
    console.log(
      `[seed-gototrack-merchants] dry-run defaultMerchants=${operations.length} selectedForEnable=${selectedCount} resetEnabled=${options.resetEnabled}`,
    );
    for (const operation of operations) {
      console.log(
        [
          operation.enableSelected ? 'ENABLE' : 'seed',
          operation.merchantId,
          operation.merchantName,
          operation.androidPackages.join(','),
          `supply=${operation.supplyStatus}`,
          operation.willSetEnabled === undefined
            ? 'enabled=preserve'
            : `enabled=${operation.willSetEnabled}`,
        ].join(' | '),
      );
    }
    return;
  }

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    throw new Error('MONGO_URI is required unless --dry-run is set');
  }

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('seed-gototrack-merchants'),
  );
  const MerchantModel = getMerchantModel();

  let upserted = 0;
  let matched = 0;
  let enabled = 0;

  try {
    for (const merchant of defaultGototrackMerchants) {
      const enableSelected =
        (options.enableFirst &&
          merchant.merchant_id === defaultGototrackMerchants[0].merchant_id) ||
        selectorMatchesMerchant(options.enableSelectors, merchant);
      const setEnabled =
        enableSelected || options.resetEnabled ? enableSelected : undefined;
      const result = await MerchantModel.updateOne(
        { merchant_id: merchant.merchant_id },
        buildMerchantUpdate(merchant, setEnabled),
        { upsert: true },
      );

      upserted += result.upsertedCount ?? 0;
      matched += result.matchedCount ?? 0;
      if (setEnabled) {
        enabled += 1;
      }
    }

    console.log(
      `[seed-gototrack-merchants] upserted=${upserted} matched=${matched} selectedForEnable=${enabled} resetEnabled=${options.resetEnabled}`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  seedGototrackMerchants(parseSeedOptions(process.argv.slice(2))).catch(
    (error) => {
      console.error('[seed-gototrack-merchants]', error.message);
      process.exit(1);
    },
  );
}
