/**
 * Moves the Trip.com merchant row from retired offer 4216 to live offer 5103
 * (#3668 step 3). Modelled on `migrate-gototrack-shopee-offer.ts`.
 *
 * Involve retired Trip.com local offer 4216 / merchant 103062 on 2026-08-22, and
 * `default-gototrack-merchants.ts` was re-linked to offer 5103 the same day. The
 * seed script deliberately never `$set`s `offer_id`/`network_merchant_id` on an
 * existing row (see `gototrack-merchant-seed-script.spec.ts`), so the live row
 * still points at the retired pair. This script is what makes the re-link real.
 *
 * Run:
 *   npm run migrate:gototrack-tripcom-offer:dry
 *   npm run migrate:gototrack-tripcom-offer:apply -- --confirm-target=<hosts>/<db>
 *
 * Differences from the Shopee migration, each deliberate:
 * - The seed carries Trip.com's `offer_id` (5103) but leaves
 *   `network_merchant_id` at its 0 placeholder, as every non-Shopee seed row
 *   does — `map-gototrack-merchants.ts` derives it from the offer. So the target
 *   offer comes from the seed and the target merchant id comes from the live
 *   5103 offer at run time, exactly as the mapper would derive it. Neither half
 *   is re-typed here.
 * - All `trip-com` rows are read, not `findOne`: zero or several rows refuse,
 *   because a single-row update would pick one arbitrarily.
 *
 * Like the Shopee migration, `enabled` is never touched. Switching Trip.com on
 * is a separate founder step (#3668 step 4) after this has been verified.
 *
 * The rate is derived from the live offer at run time, never hardcoded, and a
 * failed catalogue read refuses rather than writing an empty rate (#2214).
 */
import 'dotenv/config';
import { deriveCashbackRate } from './map-gototrack-merchants';
import {
  parseShopeeMigrationOptions,
  sanitizedMongoTarget,
  type ShopeeMigrationOptions,
} from './migrate-gototrack-shopee-offer';
import { defaultGototrackMerchants } from '../src/gototrack/seeds/default-gototrack-merchants';

export const TRIPCOM_BRAND_SLUG = 'trip-com';

/**
 * The state being migrated FROM. A literal by necessity — it is the retired
 * pair, no longer present in any catalogue to read it out of.
 */
export const TRIPCOM_FROM = {
  offer_id: 4216,
  network_merchant_id: 103062,
} as const;

/** Read from the seed catalogue so a later re-link moves this with it. */
export const TRIPCOM_TO_OFFER_ID: number = (() => {
  const seed = defaultGototrackMerchants.find(
    (merchant) => merchant.brand_slug === TRIPCOM_BRAND_SLUG,
  );
  if (!seed || !(seed.offer_id > 0)) {
    throw new Error(
      `No '${TRIPCOM_BRAND_SLUG}' row with an offer_id in defaultGototrackMerchants; cannot derive the migration target.`,
    );
  }
  return seed.offer_id;
})();

export type TripcomMerchantRow = {
  brand_slug?: string;
  offer_id?: number;
  network_merchant_id?: number;
  cashback_rate?: string;
};

export type TripcomLiveOffer = {
  offer_id?: unknown;
  merchant_id?: unknown;
  commission_store?: number;
  product_type?: unknown;
};

export type TripcomMigrationSet = {
  offer_id: number;
  network_merchant_id: number;
  cashback_rate: string;
};

export type TripcomMigrationPlan =
  | { action: 'migrate'; set: TripcomMigrationSet }
  | { action: 'skip'; reason: 'already_migrated' }
  | {
      action: 'refuse';
      reason:
        | 'row_absent'
        | 'row_ambiguous'
        | 'unexpected_identity'
        | 'offer_unresolved'
        | 'merchant_unresolved'
        | 'rate_underivable'
        | 'rate_conflict';
    };

/**
 * Pure. One known state to one known state: anything else refuses rather than
 * guessing, because this row decides what customers are told they earn.
 */
export function planTripcomMigration(
  rows: TripcomMerchantRow[],
  liveOffer: TripcomLiveOffer | null | undefined,
  assertedRate: string | null = null,
): TripcomMigrationPlan {
  if (rows.length === 0) return { action: 'refuse', reason: 'row_absent' };
  if (rows.length > 1) return { action: 'refuse', reason: 'row_ambiguous' };
  const [row] = rows;

  const atSource =
    row.offer_id === TRIPCOM_FROM.offer_id &&
    row.network_merchant_id === TRIPCOM_FROM.network_merchant_id;
  const atTargetOffer = row.offer_id === TRIPCOM_TO_OFFER_ID;
  if (!atSource && !atTargetOffer) {
    // Someone else has moved this row. A blind overwrite would silently
    // discard whatever decision put it where it is.
    return { action: 'refuse', reason: 'unexpected_identity' };
  }

  // Identity guard: the catalogue index is keyed on offer_id, but what we
  // return is persisted, so prove it rather than assume it.
  if (!liveOffer || Number(liveOffer.offer_id) !== TRIPCOM_TO_OFFER_ID) {
    return { action: 'refuse', reason: 'offer_unresolved' };
  }
  const liveMerchantId = Number(liveOffer.merchant_id);
  if (!Number.isInteger(liveMerchantId) || liveMerchantId <= 0) {
    return { action: 'refuse', reason: 'merchant_unresolved' };
  }

  if (atTargetOffer) {
    return row.network_merchant_id === liveMerchantId
      ? { action: 'skip', reason: 'already_migrated' }
      : { action: 'refuse', reason: 'unexpected_identity' };
  }

  // Same rule as Shopee: an asserted rate fills a void and never overrules a
  // rate the live offer does publish.
  const derivedRate = deriveCashbackRate(liveOffer);
  if (derivedRate && assertedRate && derivedRate !== assertedRate) {
    return { action: 'refuse', reason: 'rate_conflict' };
  }
  const cashbackRate = derivedRate || assertedRate;
  if (!cashbackRate) return { action: 'refuse', reason: 'rate_underivable' };

  return {
    action: 'migrate',
    set: {
      offer_id: TRIPCOM_TO_OFFER_ID,
      network_merchant_id: liveMerchantId,
      cashback_rate: cashbackRate,
    },
  };
}

export type TripcomMigrationOptions = ShopeeMigrationOptions;

/**
 * Identical rails to the Shopee migration (--dry-run | --apply, apply needs
 * --confirm-target, optional --cashback-rate=<n>%), so it is reused verbatim.
 */
export const parseTripcomMigrationOptions: (
  argv: string[],
) => TripcomMigrationOptions = parseShopeeMigrationOptions;

export type TripcomMigrationPort = {
  findTripcomMerchants(): Promise<TripcomMerchantRow[]>;
  /** Must throw on a catalogue fault; null only for a genuine miss. */
  findInvolveOffer(offerId: number): Promise<TripcomLiveOffer | null>;
  applyMigration(
    set: TripcomMigrationSet,
  ): Promise<{ matchedCount: number; modifiedCount: number }>;
};

export type TripcomMigrationReport = {
  plan: TripcomMigrationPlan;
  applied: boolean;
  matchedCount: number;
  modifiedCount: number;
  exitCode: number;
};

/**
 * The write filter. It names the full FROM pair, so the update can only ever
 * land on a row still at the retired identity: a row moved by anyone else in
 * the gap since the read matches nothing and the run reports failure.
 */
export function tripcomMigrationFilter() {
  return {
    brand_slug: TRIPCOM_BRAND_SLUG,
    offer_id: TRIPCOM_FROM.offer_id,
    network_merchant_id: TRIPCOM_FROM.network_merchant_id,
  };
}

export type TripcomMerchantCollection = {
  updateOne(
    filter: Record<string, unknown>,
    update: { $set: TripcomMigrationSet },
  ): Promise<{ matchedCount?: number; modifiedCount?: number }>;
};

/**
 * One `updateOne`, no options: never an upsert, never a multi-row update, and
 * `$set` carries only the three planned fields (never `enabled`).
 */
export async function applyTripcomMigrationTo(
  collection: TripcomMerchantCollection,
  set: TripcomMigrationSet,
): Promise<{ matchedCount: number; modifiedCount: number }> {
  const result = await collection.updateOne(tripcomMigrationFilter(), {
    $set: {
      offer_id: set.offer_id,
      network_merchant_id: set.network_merchant_id,
      cashback_rate: set.cashback_rate,
    },
  });
  return {
    matchedCount: result.matchedCount ?? 0,
    modifiedCount: result.modifiedCount ?? 0,
  };
}

export async function runTripcomMigration(
  port: TripcomMigrationPort,
  options: TripcomMigrationOptions,
): Promise<TripcomMigrationReport> {
  const rows = await port.findTripcomMerchants();
  const liveOffer = await port.findInvolveOffer(TRIPCOM_TO_OFFER_ID);
  const plan = planTripcomMigration(rows, liveOffer, options.cashbackRate);

  if (plan.action !== 'migrate' || !options.apply) {
    // A refusal is a non-zero exit so an operator's `&&` chain stops; an
    // already-migrated row and a clean dry run are successful no-ops.
    return {
      plan,
      applied: false,
      matchedCount: 0,
      modifiedCount: 0,
      exitCode: plan.action === 'refuse' ? 1 : 0,
    };
  }

  const result = await port.applyMigration(plan.set);
  return {
    plan,
    applied: true,
    matchedCount: result.matchedCount,
    modifiedCount: result.modifiedCount,
    exitCode: result.modifiedCount === 1 ? 0 : 1,
  };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const options = parseTripcomMigrationOptions(argv);

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) throw new Error('MONGO_URI is not set. Aborting.');

  const target = sanitizedMongoTarget(mongoUri);
  if (options.apply && !target.database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
    );
  }
  const expectedTarget = `${target.hosts}/${target.database ?? 'test'}`;
  if (options.apply && options.confirmTarget !== expectedTarget) {
    throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
  }

  /* eslint-disable @typescript-eslint/no-var-requires */
  const mongoose = require('mongoose');
  /* eslint-enable @typescript-eslint/no-var-requires */
  await mongoose.connect(mongoUri);
  try {
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { NestFactory } = require('@nestjs/core');
    const { AppModule } = require('../src/app.module');
    const { InvolveService } = require('../src/involve/involve.service');
    /* eslint-enable @typescript-eslint/no-var-requires */
    const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
    });
    try {
      const involve = app.get(InvolveService);
      /* eslint-disable @typescript-eslint/no-explicit-any */
      const merchants: any = mongoose.connection.db!.collection(
        'gogosense_merchants',
      );
      /* eslint-enable @typescript-eslint/no-explicit-any */

      const port: TripcomMigrationPort = {
        findTripcomMerchants: () =>
          merchants.find({ brand_slug: TRIPCOM_BRAND_SLUG }).toArray(),
        async findInvolveOffer(offerId) {
          // One catalogue read; a throw propagates so a fault is never
          // mistaken for a miss.
          const index = await involve.loadOfferIndex();
          const row = index.get(offerId) ?? null;
          return row && Number(row.offer_id) === offerId ? row : null;
        },
        applyMigration: (set) => applyTripcomMigrationTo(merchants, set),
      };

      const report = await runTripcomMigration(port, options);
      console.table({
        Target: expectedTarget,
        Mode: options.apply ? 'apply' : 'dry-run',
        Action: report.plan.action,
        Applied: report.applied,
        Modified: report.modifiedCount,
      });
      console.log(
        JSON.stringify(
          { target: expectedTarget, from: TRIPCOM_FROM, ...report },
          null,
          2,
        ),
      );
      return report.exitCode;
    } finally {
      await app.close();
    }
  } finally {
    await mongoose.disconnect();
  }
}

const directExecution =
  typeof require !== 'undefined' && typeof module !== 'undefined'
    ? require.main === module
    : process.argv[1]?.endsWith('migrate-gototrack-tripcom-offer.ts');
if (directExecution) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
