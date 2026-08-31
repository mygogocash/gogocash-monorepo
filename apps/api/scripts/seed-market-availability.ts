/**
 * #2188 — seed one `market_availability` row per registered ISO-3166 country for
 * the global launch (#2185 Phase 2c). Opens account placement; never opens a
 * payout lane.
 *
 * Run (dry run is the DEFAULT — it writes nothing):
 *   npm run seed:market-availability:dry     # reports only
 *   npm run seed:market-availability:apply   # writes
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed), --confirm
 * (required with --apply). Reads MONGO_URI from the environment. Take a
 * mongodump before APPLY.
 *
 * ## Every row pauses payouts explicitly
 *
 * `resolveMarketAvailability` reads an ABSENT `withdrawals_enabled` as RUNNING,
 * on purpose: a dropped row must never stop a live market. That default inverts
 * the safe choice for a seed. A launched row with no brake resolves to
 * `launched && withdrawalsEnabled === true`, so seeding placement without the
 * brake would OPEN payouts on every country at once — the opposite of the
 * intent. So each row writes `withdrawals_enabled: false`. The founder resumes
 * payouts per market from Admin → Markets → Availability, one market at a time.
 *
 * ## It never overwrites an operator's decision
 *
 * Rows are inserted with `$setOnInsert`, so a market that already has a row is
 * left exactly as it is. That keeps the seed idempotent and stops it from
 * reversing an admin edit — including any market already running payouts, whose
 * live row it must not touch. The home market is excluded for the same reason:
 * it is launched by `resolveMarketAvailability` regardless, and writing a brake
 * for it could pause a market that is running now.
 *
 * ## It refuses to run on an empty denylist
 *
 * `sanctions-denylist.json` names the countries counsel holds closed. While it
 * is empty, every ISO-2 code — sanctioned ones included — would seed
 * `launched: true`, opening account placement in jurisdictions that must stay
 * closed. The seed refuses to run until the list is authored (see SANCTIONS.md).
 */

import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import mongoose from 'mongoose';

import {
  HOME_MARKET,
  ISO3166_ALPHA2_CODES,
  parseIso2,
} from '@gogocash/contracts';

import {
  MarketAvailabilityEntry,
  MarketAvailabilityEntrySchema,
} from '../src/market-availability/schemas/market-availability.schema';

/** Written to `updated_by` so an audit reader can tell the seed from an admin. */
export const MARKET_AVAILABILITY_SEED_ACTOR = 'seed:market-availability';

export const EMPTY_DENYLIST_MESSAGE =
  'sanctions-denylist.json is empty. Seeding now would open account placement in ' +
  'every ISO-2 code, sanctioned jurisdictions included. Author the list first ' +
  '(see SANCTIONS.md).';

export const MALFORMED_DENYLIST_MESSAGE =
  'sanctions-denylist.json has an entry that is not a valid ISO-2 + reason. ' +
  'Refusing to seed: dropping a hold would open account placement in that market.';

export type SeedOptions = { apply: boolean; confirm: boolean };

export function parseSeedOptions(argv: readonly string[]): SeedOptions {
  // `--dry-run` beats `--apply`: an operator who passes both is contradicting
  // themselves, and ambiguity must not resolve to the writing reading.
  return {
    apply: argv.includes('--apply') && !argv.includes('--dry-run'),
    confirm: argv.includes('--confirm'),
  };
}

/**
 * Read the denylist into ISO-2 → reason.
 *
 * An empty `entries` array is valid input and returns an empty map — `main`
 * then refuses to seed. A present entry that is missing a valid ISO-2 or a
 * non-empty reason is not dropped: dropping it would seed that market as
 * launched. The whole parse fails closed instead.
 */
export function parseDenylist(raw: unknown): Map<string, string> {
  const entries =
    raw &&
    typeof raw === 'object' &&
    'entries' in raw &&
    Array.isArray(raw.entries)
      ? (raw.entries as unknown[])
      : [];
  const map = new Map<string, string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') {
      throw new Error(MALFORMED_DENYLIST_MESSAGE);
    }
    const record = entry as { iso2?: unknown; reason?: unknown };
    const iso2 = parseIso2(record.iso2);
    const reason = String(record.reason ?? '').trim();
    if (!iso2 || !reason) {
      throw new Error(MALFORMED_DENYLIST_MESSAGE);
    }
    map.set(iso2, reason);
  }
  return map;
}

export type SeedRow = {
  market: string;
  launched: boolean;
  withdrawals_enabled: false;
  hold_reason?: string;
};

/**
 * Build one row per ISO-3166 country.
 *
 * - Denylisted → `launched: false` with the recorded reason.
 * - Every other country → `launched: true`.
 * - Every row pauses payouts (`withdrawals_enabled: false`).
 * - The home market is skipped: `resolveMarketAvailability` launches it anyway,
 *   and a brake row could pause the market that runs payouts today.
 */
export function buildMarketAvailabilitySeedPlan(
  codes: readonly string[],
  denylist: ReadonlyMap<string, string>,
): SeedRow[] {
  const rows: SeedRow[] = [];
  for (const code of codes) {
    const market = parseIso2(code);
    if (!market || market === HOME_MARKET) continue;
    const reason = denylist.get(market);
    rows.push(
      reason
        ? {
            market,
            launched: false,
            withdrawals_enabled: false,
            hold_reason: reason,
          }
        : { market, launched: true, withdrawals_enabled: false },
    );
  }
  return rows;
}

async function main(): Promise<void> {
  const { apply, confirm } = parseSeedOptions(process.argv.slice(2));

  if (apply && !confirm) {
    console.error('Refusing --apply without --confirm.');
    process.exit(1);
  }

  let denylist: Map<string, string>;
  try {
    denylist = parseDenylist(
      JSON.parse(
        readFileSync(join(__dirname, 'sanctions-denylist.json'), 'utf8'),
      ),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  if (denylist.size === 0) {
    console.error(EMPTY_DENYLIST_MESSAGE);
    process.exit(1);
  }

  const rows = buildMarketAvailabilitySeedPlan(ISO3166_ALPHA2_CODES, denylist);
  const held = rows.filter((row) => !row.launched);
  const launched = rows.filter((row) => row.launched);

  console.log(`mode=${apply ? 'APPLY' : 'DRY RUN'}`);
  console.log(
    `launched=${launched.length} held=${held.length} (home market ${HOME_MARKET} left untouched)`,
  );
  console.log(
    'every row seeds withdrawals_enabled=false — payouts stay paused',
  );
  for (const row of held) {
    console.log(`  HELD ${row.market}: ${row.hold_reason}`);
  }

  if (!apply) {
    console.log('dry run — nothing written. Re-run with --apply --confirm.');
    return;
  }

  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is not set. Refusing to guess a database.');
    process.exit(1);
  }

  await mongoose.connect(uri);
  const model = mongoose.model(
    MarketAvailabilityEntry.name,
    MarketAvailabilityEntrySchema,
  );
  try {
    const now = new Date();
    const result = await model.bulkWrite(
      rows.map((row) => ({
        updateOne: {
          filter: { market: row.market },
          // $setOnInsert only: a market that already has a row belongs to
          // whoever wrote it — the boot backfill or an operator — not to this
          // seed. That is what keeps a re-run idempotent and payout-safe.
          update: {
            $setOnInsert: {
              ...row,
              updated_at: now,
              updated_by: MARKET_AVAILABILITY_SEED_ACTOR,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
    console.log(
      `inserted ${result.upsertedCount} row(s); the rest already existed`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

// Only run when invoked directly, so the spec can import the pure helpers.
if (process.argv[1]?.includes('seed-market-availability')) {
  void main();
}
