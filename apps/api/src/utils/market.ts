import { toIso2Server } from './country';

/**
 * Launch-market canonicalisation.
 *
 * A user's `market` is the commercial market their account settles in —
 * it selects the catalog default, the fee region rule, and (for non-TH
 * markets) the USD ledger lane. It is distinct from two neighbours it must
 * never be conflated with:
 *
 * - `user.country` — the dial-code-derived residence signal captured at
 *   registration (ISO-2, see `utils/country.ts`).
 * - the client display region — a browse filter the user may flip freely
 *   (e.g. a traveller browsing another market's offers).
 *
 * Storage contract: one of SUPPORTED_MARKETS, uppercase, set at
 * registration. Unknown or absent input canonicalises to DEFAULT_MARKET —
 * registration must never fail because a client sent a region we have not
 * launched (e.g. 'SG', 'SEA' pseudo-region, or an old app version sending
 * nothing); those users get the TH experience until their market opens.
 */
export const SUPPORTED_MARKETS = ['TH', 'VN', 'PH', 'LA'] as const;

export type Market = (typeof SUPPORTED_MARKETS)[number];

export const DEFAULT_MARKET: Market = 'TH';

export function isSupportedMarket(value: unknown): value is Market {
  return (
    typeof value === 'string' &&
    (SUPPORTED_MARKETS as readonly string[]).includes(value)
  );
}

/**
 * Canonicalise any client-supplied market/region value to a supported
 * Market. Accepts ISO-2 in any case, padded whitespace, and full English
 * country names (via the same `toIso2Server` table the country field uses),
 * so `"vietnam"` and `"vn"` both canonicalise to `'VN'`. Everything else —
 * unlaunched regions, pseudo-regions, empty, non-string — falls back to
 * DEFAULT_MARKET rather than throwing.
 */
export function toMarket(value: unknown): Market {
  if (typeof value !== 'string') return DEFAULT_MARKET;
  const iso2 = toIso2Server(value);
  return isSupportedMarket(iso2) ? iso2 : DEFAULT_MARKET;
}

/** Comma-separated list of markets open for business, e.g. `TH,VN`. */
const LAUNCHED_MARKETS_ENV_KEY = 'LAUNCHED_MARKETS';

/**
 * The markets an account may actually be placed in (#1922).
 *
 * `market` reaches the server as a plain optional field on the registration
 * payload, and so does `country` — one client-supplied value cannot vouch for
 * another, so residence is not a usable check here. This allowlist is the
 * server-controlled half: whatever a client declares, an account only lands in
 * a market operators have opened.
 *
 * DEFAULT_MARKET is always included. It is where every unplaceable account
 * goes, so allowing configuration to switch it off would strand registration
 * itself. Unset env therefore means "only the home market is open", which is
 * the correct posture for a market that has not launched — see also the
 * withdraw gate, which refuses payout intake for an unlaunched market.
 */
export function launchedMarkets(
  env: NodeJS.ProcessEnv = process.env,
): readonly Market[] {
  const raw = env[LAUNCHED_MARKETS_ENV_KEY];
  const declared =
    typeof raw === 'string'
      ? raw
          .split(',')
          // Strict parse, not `toMarket`: folding an unrecognised region to TH
          // would make the allowlist claim a market that does not exist.
          .map((entry) => parseMarketListFilter(entry))
          .filter((market): market is Market => market !== undefined)
      : [];

  return [
    DEFAULT_MARKET,
    ...new Set(declared.filter((market) => market !== DEFAULT_MARKET)),
  ];
}

/** Whether a canonical market is open for business in this environment. */
export function isLaunchedMarket(
  value: unknown,
  env: NodeJS.ProcessEnv = process.env,
): value is Market {
  return (
    isSupportedMarket(value) &&
    (launchedMarkets(env) as readonly string[]).includes(value)
  );
}

/**
 * Canonicalise a client-declared market and hold it to the launched set — the
 * write-side entry point registration uses.
 *
 * A declared market that is merely *supported* is not enough: it selects the
 * withdraw fee-region rule and the USD ledger lane, so accepting an unlaunched
 * claim would let a caller choose its own fee treatment. Unlaunched, unknown
 * and absent values all land on DEFAULT_MARKET, so registration still never
 * fails on this field.
 */
export function toLaunchedMarket(
  value: unknown,
  env: NodeJS.ProcessEnv = process.env,
): Market {
  const canonical = toMarket(value);
  return isLaunchedMarket(canonical, env) ? canonical : DEFAULT_MARKET;
}

/**
 * Parse an admin list `?market=` filter (#1890). READ side — the mirror image
 * of `toMarket`, and deliberately not a call to it.
 *
 * `toMarket` is the WRITE canonicaliser: it must never throw, so it folds
 * anything unrecognised to TH. Reusing it here would turn `?market=SG` into
 * the Thai list and present it to the operator as Singapore's — a filter that
 * lies is worse than one that is ignored. An unparseable value therefore
 * yields `undefined`, and the caller drops the clause so the operator sees the
 * full (visibly unfiltered) list instead of a plausible wrong one or an empty
 * one.
 *
 * Strict ISO-2 only: the admin `<select>` emits nothing else, so full country
 * names stay a write-side affordance.
 */
export function parseMarketListFilter(value: unknown): Market | undefined {
  if (typeof value !== 'string') return undefined;
  const code = value.trim().toUpperCase();
  return isSupportedMarket(code) ? code : undefined;
}

/**
 * Mongo match for a denormalised `market` field, for use as
 * `{ market: marketListFilterMatch(m) }`.
 *
 * DEFAULT_MARKET also matches null and MISSING. Rows written before the field
 * existed carry no `market`, and by the storage contract
 * (`toMarket(undefined) === DEFAULT_MARKET`) those rows ARE TH rows — so the
 * TH view must include them. Without this, picking the home market would make
 * the entire pre-#1890 history of users, withdrawals and conversions vanish,
 * which is exactly the kind of silent under-count an operator would act on.
 */
export function marketListFilterMatch(
  market: Market,
): Market | { $in: (Market | null)[] } {
  return market === DEFAULT_MARKET ? { $in: [DEFAULT_MARKET, null] } : market;
}
