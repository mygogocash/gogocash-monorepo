/**
 * #1898 — seed `market_availability` from the CURRENT environment variables.
 *
 * The launch allowlist and the per-market payout brakes moved from env into
 * Mongo. Until this runs, the collection is empty — and an empty collection
 * resolves to "only the home market is open". Switching the withdraw gate and
 * registration onto the database before seeding would therefore CLOSE every
 * market that env has open right now, silently reversing a launch. This script
 * is the backfill phase that has to complete, and be verified, first.
 *
 * Run (dry run is the DEFAULT — this decides which markets are open):
 *   npm run backfill:market-availability:dry     # reports only, writes nothing
 *   npm run backfill:market-availability:apply   # writes
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed).
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 *
 * ## It never overwrites an operator's decision
 *
 * Rows are inserted only where none exists. A market already recorded is left
 * exactly as it is and reported as `skipped`, because by then the admin panel is
 * the authority and a re-run must not undo somebody's edit. That also makes the
 * script idempotent: a completed run reports zero inserts.
 *
 * ## Drift is the point of the dry run
 *
 * Where a recorded row disagrees with what env currently enforces, the run
 * reports it as `drift` and exits non-zero. That is the pre-cutover check: the
 * database and the environment must agree on every market BEFORE the consumers
 * switch, or the switch changes behaviour. Drift is not repaired automatically —
 * the operator decides which side is right.
 *
 * ## Why the env parsers live here
 *
 * `launchedMarkets` below is the parser registration read before the cutover,
 * moved into this file when its last runtime caller went away (#1953). Keeping
 * it verbatim is what makes the seed trustworthy: it states what production
 * actually enforced, rather than a fresh reading of the same variable. The
 * brake rule is inlined for the same reason — the pre-cutover gate compared
 * against the LITERAL string 'false', so anything else, unset included, left
 * payouts running. Re-deriving that as a truthiness check would have seeded a
 * brake nobody asked for.
 *
 * Nothing under `src/` reads `LAUNCHED_MARKETS` or
 * `WITHDRAWAL_REQUESTS_ENABLED_<MARKET>` any longer. These parsers exist to
 * audit the migration, not to run the product.
 */

import 'dotenv/config';
import mongoose from 'mongoose';

import {
  COMPILED_COUNTRY_CODES,
  type MarketAvailabilityRowLike,
  resolveMarketAvailability,
  WITHDRAW_MARKETS,
} from '@gogocash/contracts';

import {
  MarketAvailabilityEntry,
  MarketAvailabilityEntrySchema,
} from '../src/market-availability/schemas/market-availability.schema';
import {
  DEFAULT_MARKET,
  type Market,
  parseMarketListFilter,
} from '../src/utils/market';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

export type MarketAvailabilityBackfillOptions = { apply: boolean };

export function parseMarketAvailabilityBackfillOptions(
  argv: readonly string[],
): MarketAvailabilityBackfillOptions {
  // `--dry-run` beats `--apply`: an operator who passes both is contradicting
  // themselves, and ambiguity must not resolve to the writing reading.
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

export type EnvMarketState = {
  market: string;
  launched: boolean;
  withdrawals_enabled: boolean;
};

/** Comma-separated list of markets open for business, e.g. `TH,VN`. */
const LAUNCHED_MARKETS_ENV_KEY = 'LAUNCHED_MARKETS';

/**
 * The markets the environment opened, as `LAUNCHED_MARKETS` defined it (#1922).
 *
 * This parser lives HERE, in the migration tool, and deliberately not in
 * `src/utils/market.ts` where it started. Once the gate and registration read
 * `market_availability`, this is the only consumer left — and leaving an
 * env-backed launch parser sitting in a shared utils module is an invitation to
 * reintroduce the environment as a second source of truth. Nothing under
 * `src/` reads `LAUNCHED_MARKETS` any more, and that is meant to stay true.
 *
 * The semantics are frozen as production ran them, because this function's
 * whole job is to say what the environment WAS enforcing so the recorded rows
 * can be compared against it:
 *
 * - DEFAULT_MARKET is always included. Every unplaceable account falls back
 *   there, so configuration could never switch it off.
 * - Unset means "only the home market is open" — the correct posture for a
 *   market that has not launched.
 * - Strict parse, never `toMarket`: folding an unrecognised region to TH
 *   would make the allowlist claim a market that does not exist. The live
 *   list filter now accepts any ISO-2; this seed parser still only honours
 *   the compiled four, which is what production env actually launched.
 */
export function launchedMarkets(
  env: NodeJS.ProcessEnv = process.env,
): readonly Market[] {
  const raw = env[LAUNCHED_MARKETS_ENV_KEY];
  const compiled = new Set<string>(COMPILED_COUNTRY_CODES);
  const declared =
    typeof raw === 'string'
      ? raw
          .split(',')
          .map((entry) => parseMarketListFilter(entry))
          .filter(
            (market): market is Market =>
              market !== undefined && compiled.has(market),
          )
      : [];

  return [
    DEFAULT_MARKET,
    ...new Set(declared.filter((market) => market !== DEFAULT_MARKET)),
  ];
}

/**
 * What the environment currently enforces, per market.
 *
 * Launch state comes from `launchedMarkets` above — the parser registration
 * used before the cutover. The brake mirrors the pre-cutover withdraw gate
 * exactly: only the literal string 'false' paused a market.
 */
export function marketAvailabilityFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): EnvMarketState[] {
  const launched = launchedMarkets(env) as readonly string[];
  return WITHDRAW_MARKETS.map((market) => ({
    market,
    launched: launched.includes(market),
    withdrawals_enabled:
      env[`WITHDRAWAL_REQUESTS_ENABLED_${market}`] !== 'false',
  }));
}

export type BackfillPlan = {
  insert: EnvMarketState[];
  skipped: string[];
  drift: {
    market: string;
    recorded: { launched: boolean; withdrawals_enabled: boolean };
    env: { launched: boolean; withdrawals_enabled: boolean };
  }[];
};

/**
 * Compare env against what is recorded, without writing anything.
 *
 * The recorded side is resolved through `resolveMarketAvailability` rather than
 * by re-deriving its defaults here. That matters because this comparison IS the
 * pre-cutover gate: if it applied its own copy of "absent means closed unless
 * home" and the resolver's copy later changed, the gate would compare against
 * the wrong rule and report a clean run on rows the API resolves differently —
 * a false all-clear on the one check standing between a deploy and a silently
 * reversed market launch.
 */
export function planMarketAvailabilityBackfill(
  envStates: readonly EnvMarketState[],
  recorded: readonly MarketAvailabilityRowLike[],
): BackfillPlan {
  const plan: BackfillPlan = { insert: [], skipped: [], drift: [] };
  // What the API would enforce for these rows, defaults and the home-market
  // override included.
  const resolved = resolveMarketAvailability(recorded);

  for (const state of envStates) {
    const row = recorded.find(
      (candidate) =>
        String(candidate.market ?? '').toUpperCase() === state.market,
    );
    if (!row) {
      plan.insert.push(state);
      continue;
    }
    plan.skipped.push(state.market);

    const resolvedState = resolved[state.market as keyof typeof resolved];
    const recordedState = {
      launched: resolvedState.launched,
      withdrawals_enabled: resolvedState.withdrawalsEnabled,
    };
    if (
      recordedState.launched !== state.launched ||
      recordedState.withdrawals_enabled !== state.withdrawals_enabled
    ) {
      plan.drift.push({
        market: state.market,
        recorded: recordedState,
        env: {
          launched: state.launched,
          withdrawals_enabled: state.withdrawals_enabled,
        },
      });
    }
  }

  return plan;
}

async function main(): Promise<void> {
  const { apply } = parseMarketAvailabilityBackfillOptions(
    process.argv.slice(2),
  );
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is not set. Refusing to guess a database.');
    process.exit(1);
  }

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('backfill-market-availability'),
  );
  const model = mongoose.model(
    MarketAvailabilityEntry.name,
    MarketAvailabilityEntrySchema,
  );

  try {
    const envStates = marketAvailabilityFromEnv();
    const recorded = (await model
      .find()
      .lean()
      .exec()) as MarketAvailabilityRowLike[];
    const plan = planMarketAvailabilityBackfill(envStates, recorded);

    console.log(`mode=${apply ? 'APPLY' : 'DRY RUN'}`);
    console.log('env currently enforces:');
    for (const state of envStates) {
      console.log(
        `  ${state.market}: ${state.launched ? 'open' : 'closed'}, withdrawals ${
          state.withdrawals_enabled ? 'running' : 'PAUSED'
        }`,
      );
    }
    console.log(
      `insert=${plan.insert.length} skipped=${plan.skipped.length} drift=${plan.drift.length}`,
    );
    for (const item of plan.drift) {
      console.error(
        `DRIFT ${item.market}: recorded launched=${item.recorded.launched} withdrawals=${item.recorded.withdrawals_enabled} ` +
          `but env launched=${item.env.launched} withdrawals=${item.env.withdrawals_enabled}`,
      );
    }

    if (apply && plan.insert.length > 0) {
      const now = new Date();
      await model.bulkWrite(
        plan.insert.map((state) => ({
          updateOne: {
            filter: { market: state.market },
            // $setOnInsert only: a row that appeared between the read and the
            // write belongs to whoever wrote it, not to this backfill.
            update: {
              $setOnInsert: {
                market: state.market,
                launched: state.launched,
                withdrawals_enabled: state.withdrawals_enabled,
                updated_at: now,
                updated_by: 'backfill:market-availability',
              },
            },
            upsert: true,
          },
        })),
      );
      console.log(`inserted ${plan.insert.length} row(s)`);
    } else if (!apply) {
      console.log('dry run — nothing written. Re-run with --apply to write.');
    }

    if (plan.drift.length > 0) {
      console.error(
        'Database and environment disagree. Resolve every drift row BEFORE switching the withdraw gate onto the database.',
      );
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

// Only run when invoked directly, so the spec can import the pure helpers.
if (process.argv[1]?.includes('backfill-market-availability')) {
  void main();
}
