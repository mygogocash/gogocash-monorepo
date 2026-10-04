/**
 * Moves the Shopee TH merchant row from offer 5030 to 5031 (#2214 follow-up).
 *
 * 5030 is a KOL-only variant GoGoCash is not enrolled in, so its 18.13 headline
 * rate was never earnable. 5031 is the general TH CPS programme. The founder
 * took that decision on 2026-09-01 and `default-gototrack-merchants.ts` already
 * carries the new pair — but the seed script deliberately never `$set`s
 * `offer_id`/`network_merchant_id` on an existing row (see
 * `gototrack-merchant-seed-script.spec.ts`), so the catalogue edit changes
 * nothing that is already deployed. This script is what makes it real.
 *
 * Run:
 *   npm run migrate:gototrack-shopee-offer:dry
 *   npm run migrate:gototrack-shopee-offer:apply -- --confirm-target=<hosts>/<db>
 *
 * The rate is derived from the live 5031 offer at run time, never hardcoded: a
 * stale or corrected `commission_store` must reach the row as it actually is.
 * If the catalogue read fails, the migration refuses rather than writing an
 * empty rate over a working one — that laundering of an infra fault into
 * missing data is exactly what #2214 was about.
 */
import 'dotenv/config';
import { deriveCashbackRate } from './map-gototrack-merchants';
import { defaultGototrackMerchants } from '../src/gototrack/seeds/default-gototrack-merchants';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

export const SHOPEE_BRAND_SLUG = 'shopee';

/**
 * The state being migrated FROM. A literal by necessity — it is the historical
 * pair, no longer present in any catalogue to read it out of.
 */
export const SHOPEE_FROM = {
  offer_id: 5030,
  network_merchant_id: 103876,
} as const;

/**
 * The state being migrated TO, read from the seed catalogue rather than
 * re-typed, so a later revision of the founder's decision moves this with it.
 */
export const SHOPEE_TO: { offer_id: number; network_merchant_id: number } =
  (() => {
    const seed = defaultGototrackMerchants.find(
      (merchant) => merchant.brand_slug === SHOPEE_BRAND_SLUG,
    );
    if (!seed) {
      throw new Error(
        `No '${SHOPEE_BRAND_SLUG}' row in defaultGototrackMerchants; cannot derive the migration target.`,
      );
    }
    return {
      offer_id: seed.offer_id,
      network_merchant_id: seed.network_merchant_id,
    };
  })();

export type ShopeeMerchantRow = {
  brand_slug?: string;
  offer_id?: number;
  network_merchant_id?: number;
  cashback_rate?: string;
};

export type ShopeeLiveOffer = {
  offer_id?: number;
  commission_store?: number;
  commissions?: unknown[];
};

export type ShopeeMigrationPlan =
  | {
      action: 'migrate';
      set: {
        offer_id: number;
        network_merchant_id: number;
        cashback_rate: string;
      };
    }
  | { action: 'skip'; reason: 'already_migrated' }
  | {
      action: 'refuse';
      reason:
        | 'row_absent'
        | 'unexpected_identity'
        | 'offer_unresolved'
        | 'rate_underivable'
        | 'rate_conflict';
    };

/**
 * Pure. One known state to one known state: anything else refuses rather than
 * guessing, because this row decides what customers are told they earn.
 */
export function planShopeeMigration(
  row: ShopeeMerchantRow | null | undefined,
  liveOffer: ShopeeLiveOffer | null | undefined,
  assertedRate: string | null = null,
): ShopeeMigrationPlan {
  if (!row) return { action: 'refuse', reason: 'row_absent' };

  if (
    row.offer_id === SHOPEE_TO.offer_id &&
    row.network_merchant_id === SHOPEE_TO.network_merchant_id
  ) {
    return { action: 'skip', reason: 'already_migrated' };
  }

  if (
    row.offer_id !== SHOPEE_FROM.offer_id ||
    row.network_merchant_id !== SHOPEE_FROM.network_merchant_id
  ) {
    // Someone else has moved this row. Refuse: a blind overwrite here would
    // silently discard whatever decision put it where it is.
    return { action: 'refuse', reason: 'unexpected_identity' };
  }

  if (!liveOffer) return { action: 'refuse', reason: 'offer_unresolved' };

  // Involve publishes Shopee's commission only as prose in the offer
  // description, so `deriveCashbackRate` legitimately returns nothing here and
  // the founder asserts the rate instead. The assertion fills a void; it never
  // overrules live data, because a disagreement means one of the two is stale
  // and picking a winner silently would bury that.
  const derivedRate = deriveCashbackRate(liveOffer);
  if (derivedRate && assertedRate && derivedRate !== assertedRate) {
    return { action: 'refuse', reason: 'rate_conflict' };
  }

  const cashbackRate = derivedRate || assertedRate;
  if (!cashbackRate) return { action: 'refuse', reason: 'rate_underivable' };

  return {
    action: 'migrate',
    set: {
      offer_id: SHOPEE_TO.offer_id,
      network_merchant_id: SHOPEE_TO.network_merchant_id,
      cashback_rate: cashbackRate,
    },
  };
}

export type ShopeeMigrationOptions = {
  dryRun: boolean;
  apply: boolean;
  confirmTarget: string | null;
  cashbackRate: string | null;
};

/** A bare percent, so a typo cannot reach the field customers read. */
const ASSERTED_RATE_PATTERN = /^\d+(?:\.\d+)?%$/;

export function parseShopeeMigrationOptions(
  argv: string[],
): ShopeeMigrationOptions {
  const dryRun = argv.includes('--dry-run');
  const apply = argv.includes('--apply');

  if (dryRun && apply) {
    throw new Error('--dry-run and --apply are mutually exclusive.');
  }
  if (!dryRun && !apply) {
    throw new Error('Pass exactly one of --dry-run or --apply.');
  }

  const prefix = '--confirm-target=';
  const confirmTarget =
    argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) ??
    null;

  // Deliberately checked here and not only at the Mongo boundary, so an
  // operator learns the command is wrong before anything connects.
  if (apply && !confirmTarget) {
    throw new Error(
      'Apply requires --confirm-target=<hosts>/<db> naming the database you intend to write to.',
    );
  }

  const ratePrefix = '--cashback-rate=';
  const rateArg = argv.find((value) => value.startsWith(ratePrefix));
  const cashbackRate =
    rateArg === undefined ? null : rateArg.slice(ratePrefix.length);
  if (cashbackRate !== null && !ASSERTED_RATE_PATTERN.test(cashbackRate)) {
    throw new Error(
      `--cashback-rate must be a bare percent such as 0.29%, received ${JSON.stringify(cashbackRate)}.`,
    );
  }

  const known = new Set(['--dry-run', '--apply']);
  const unknown = argv.find(
    (value) =>
      !known.has(value) &&
      !value.startsWith(prefix) &&
      !value.startsWith(ratePrefix),
  );
  if (unknown) throw new Error(`Unknown argument: ${unknown}`);

  return { dryRun, apply, confirmTarget, cashbackRate };
}

/**
 * Same parser as `migrate-mycashback-link-index.ts`. Credentials are dropped:
 * only hosts and database are ever printed or compared.
 */
export function sanitizedMongoTarget(uri: string): {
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

export type ShopeeMigrationPort = {
  findShopeeMerchant(): Promise<ShopeeMerchantRow | null>;
  findInvolveOffer(offerId: number): Promise<ShopeeLiveOffer | null>;
  applyMigration(set: {
    offer_id: number;
    network_merchant_id: number;
    cashback_rate: string;
  }): Promise<{ matchedCount: number; modifiedCount: number }>;
};

export type ShopeeMigrationReport = {
  plan: ShopeeMigrationPlan;
  applied: boolean;
  matchedCount: number;
  modifiedCount: number;
  exitCode: number;
};

export async function runShopeeMigration(
  port: ShopeeMigrationPort,
  options: ShopeeMigrationOptions,
): Promise<ShopeeMigrationReport> {
  const row = await port.findShopeeMerchant();
  const liveOffer = await port.findInvolveOffer(SHOPEE_TO.offer_id);
  const plan = planShopeeMigration(row, liveOffer, options.cashbackRate);

  if (plan.action !== 'migrate') {
    // A refusal is a non-zero exit so an operator's `&&` chain stops; an
    // already-migrated row is a successful no-op.
    return {
      plan,
      applied: false,
      matchedCount: 0,
      modifiedCount: 0,
      exitCode: plan.action === 'skip' ? 0 : 1,
    };
  }

  if (!options.apply) {
    return {
      plan,
      applied: false,
      matchedCount: 0,
      modifiedCount: 0,
      exitCode: 0,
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
  const options = parseShopeeMigrationOptions(argv);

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
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('migrate-gototrack-shopee-offer'),
  );
  try {
    // AppModule's MongooseModule.forRoot reads MONGO_APP_NAME when app.module
    // is first loaded, so its connection announces this script's name too
    // (#3015).
    process.env.MONGO_APP_NAME =
      'gogocash-script-migrate-gototrack-shopee-offer';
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

      const port: ShopeeMigrationPort = {
        findShopeeMerchant: () =>
          merchants.findOne({ brand_slug: SHOPEE_BRAND_SLUG }),
        async findInvolveOffer(offerId) {
          // One catalogue read, and a genuine miss is distinguishable from a
          // fault only because a throw propagates instead of becoming null.
          const index = await involve.loadOfferIndex();
          const row = index.get(offerId) ?? null;
          return row && Number(row.offer_id) === offerId ? row : null;
        },
        async applyMigration(set) {
          const result = await merchants.updateOne(
            {
              brand_slug: SHOPEE_BRAND_SLUG,
              offer_id: SHOPEE_FROM.offer_id,
              network_merchant_id: SHOPEE_FROM.network_merchant_id,
            },
            { $set: set },
          );
          return {
            matchedCount: result.matchedCount ?? 0,
            modifiedCount: result.modifiedCount ?? 0,
          };
        },
      };

      const report = await runShopeeMigration(port, options);
      console.table({
        Target: expectedTarget,
        Mode: options.apply ? 'apply' : 'dry-run',
        Action: report.plan.action,
        Applied: report.applied,
        Modified: report.modifiedCount,
      });
      console.log(
        JSON.stringify(
          { target: expectedTarget, from: SHOPEE_FROM, ...report },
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
    : process.argv[1]?.endsWith('migrate-gototrack-shopee-offer.ts');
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
