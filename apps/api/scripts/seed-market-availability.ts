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
 *
 * ## It also refuses to run on an UNGOVERNED or STALE denylist
 *
 * Once the list has entries it must name an `owner`, a `review_cadence_days`,
 * and the `last_reviewed_at` date it was last reviewed, and every entry must
 * carry a `legal_basis` alongside its operator-facing reason. A list past its
 * cadence is refused outright, with no override flag: a stale hold list is an
 * unreviewed legal claim, so it is treated exactly as the empty list is.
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
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

/** Written to `updated_by` so an audit reader can tell the seed from an admin. */
export const MARKET_AVAILABILITY_SEED_ACTOR = 'seed:market-availability';

export const EMPTY_DENYLIST_MESSAGE =
  'sanctions-denylist.json is empty. Seeding now would open account placement in ' +
  'every ISO-2 code, sanctioned jurisdictions included. Author the list first ' +
  '(see SANCTIONS.md).';

export const MALFORMED_DENYLIST_MESSAGE =
  'sanctions-denylist.json has an entry that is not a valid ISO-2 + legal_basis + ' +
  'reason. Refusing to seed: dropping a hold would open account placement in that ' +
  'market, and a hold with no legal basis is a claim no auditor can defend.';

export const MISSING_DENYLIST_OWNER_MESSAGE =
  'sanctions-denylist.json has entries but no `owner`. Refusing to seed: a hold ' +
  'list nobody owns is a legal claim with no author, and there would be no one to ' +
  'ask when a market is wrongly closed or wrongly opened.';

export const INVALID_DENYLIST_CADENCE_MESSAGE =
  'sanctions-denylist.json needs `review_cadence_days` as a positive whole number ' +
  'of days. Refusing to seed: without a stated cadence the list can never be ' +
  'called stale, and an unreviewed hold list silently drifts from the real ' +
  'sanctions regime.';

export const INVALID_DENYLIST_REVIEW_DATE_MESSAGE =
  'sanctions-denylist.json needs `last_reviewed_at` as a real past-or-present ' +
  'YYYY-MM-DD date. Refusing to seed: an absent, malformed, or future review date ' +
  'cannot prove the list was ever reviewed, so its holds are unverified.';

export const STALE_DENYLIST_MESSAGE =
  'sanctions-denylist.json is past its review cadence. Refusing to seed: a stale ' +
  'list is an unreviewed legal claim — it may hold a market that should be open, ' +
  'or open one that counsel has since closed. Have counsel re-review it and update ' +
  '`last_reviewed_at`. There is no override flag on purpose (see SANCTIONS.md).';

/** One market counsel holds closed, and the authority they hold it under. */
export type DenylistHold = { reason: string; legalBasis: string };

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

/**
 * The operator- and auditor-facing hold text written to `hold_reason`.
 *
 * The admin panel's `provenance()` renders `hold_reason` verbatim, and the
 * ticket's requirement is that the recorded reason is what a future operator or
 * auditor reads. The legal basis is therefore composed INTO the same string
 * rather than kept beside it: the schema has one free-form `hold_reason` field
 * and no length cap, so a basis stored anywhere else would never reach the
 * person asking why this market is closed.
 */
export function composeHoldReason(hold: DenylistHold): string {
  return `${hold.reason} — basis: ${hold.legalBasis}`;
}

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
 * Read the denylist into ISO-2 → hold.
 *
 * An empty or absent `entries` array is valid input and returns an empty map
 * WITHOUT checking the governance metadata — `main` then refuses to seed with
 * `EMPTY_DENYLIST_MESSAGE`. That ordering is deliberate: while the list is
 * unauthored, "author the list first" is the actionable error, and complaining
 * about a missing `owner` on a file with nothing in it would send the operator
 * after the wrong problem.
 *
 * Once there IS an entry, the metadata is load-bearing and every rule below
 * fails closed. A present entry that is missing a valid ISO-2, a legal basis, or
 * a reason is not dropped: dropping it would seed that market as launched. The
 * whole parse fails instead.
 *
 * `now` is injectable so the staleness rule is testable without fake timers.
 */
export function parseDenylist(
  raw: unknown,
  now: Date = new Date(),
): Map<string, DenylistHold> {
  const root =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const entries = Array.isArray(root.entries)
    ? (root.entries as unknown[])
    : [];

  const map = new Map<string, DenylistHold>();
  if (entries.length === 0) return map;

  const owner = String(root.owner ?? '').trim();
  if (!owner) throw new Error(MISSING_DENYLIST_OWNER_MESSAGE);

  const cadence = root.review_cadence_days;
  if (
    typeof cadence !== 'number' ||
    !Number.isInteger(cadence) ||
    cadence <= 0
  ) {
    throw new Error(INVALID_DENYLIST_CADENCE_MESSAGE);
  }

  const reviewedRaw = String(root.last_reviewed_at ?? '').trim();
  if (!ISO_DATE_PATTERN.test(reviewedRaw)) {
    throw new Error(INVALID_DENYLIST_REVIEW_DATE_MESSAGE);
  }
  const reviewedAt = new Date(`${reviewedRaw}T00:00:00.000Z`);
  if (
    Number.isNaN(reviewedAt.getTime()) ||
    // Round-trip guard: `2025-02-31` parses to March 3, so a date that does not
    // print back identically was never a real calendar day.
    reviewedAt.toISOString().slice(0, 10) !== reviewedRaw
  ) {
    throw new Error(INVALID_DENYLIST_REVIEW_DATE_MESSAGE);
  }
  if (reviewedAt.getTime() > now.getTime()) {
    throw new Error(INVALID_DENYLIST_REVIEW_DATE_MESSAGE);
  }
  if (reviewedAt.getTime() + cadence * MS_PER_DAY < now.getTime()) {
    throw new Error(STALE_DENYLIST_MESSAGE);
  }

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') {
      throw new Error(MALFORMED_DENYLIST_MESSAGE);
    }
    const record = entry as {
      iso2?: unknown;
      reason?: unknown;
      legal_basis?: unknown;
    };
    const iso2 = parseIso2(record.iso2);
    const reason = String(record.reason ?? '').trim();
    const legalBasis = String(record.legal_basis ?? '').trim();
    if (!iso2 || !reason || !legalBasis) {
      throw new Error(MALFORMED_DENYLIST_MESSAGE);
    }
    map.set(iso2, { reason, legalBasis });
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
 * - Denylisted → `launched: false` with the recorded reason AND its legal basis.
 * - Every other country → `launched: true`.
 * - Every row pauses payouts (`withdrawals_enabled: false`).
 * - The home market is skipped: `resolveMarketAvailability` launches it anyway,
 *   and a brake row could pause the market that runs payouts today.
 */
export function buildMarketAvailabilitySeedPlan(
  codes: readonly string[],
  denylist: ReadonlyMap<string, DenylistHold>,
): SeedRow[] {
  const rows: SeedRow[] = [];
  for (const code of codes) {
    const market = parseIso2(code);
    if (!market || market === HOME_MARKET) continue;
    const hold = denylist.get(market);
    rows.push(
      hold
        ? {
            market,
            launched: false,
            withdrawals_enabled: false,
            hold_reason: composeHoldReason(hold),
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

  let denylist: Map<string, DenylistHold>;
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

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('seed-market-availability'),
  );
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
