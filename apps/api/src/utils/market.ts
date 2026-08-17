import { isMarketLaunched, type MarketAvailability } from '@gogocash/contracts';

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

/**
 * Canonicalise a client-declared market and hold it to the markets operators
 * have actually opened (#1922) — the write-side entry point registration uses.
 *
 * `market` reaches the server as a plain optional field on the registration
 * payload, and so does `country` — one client-supplied value cannot vouch for
 * another, so residence is not a usable check here. The recorded availability
 * is the server-controlled half: whatever a client declares, an account only
 * lands in a market operators have opened. A declared market that is merely
 * *supported* is not enough, because the choice selects the withdraw fee-region
 * rule and the USD ledger lane — accepting an unlaunched claim would let a
 * caller pick its own fee treatment.
 *
 * Unlaunched, unknown and absent values all land on DEFAULT_MARKET, so
 * registration still never fails on this field. DEFAULT_MARKET itself can never
 * be closed (`resolveMarketAvailability` applies that last, so no recorded row
 * can win against it), which is the invariant this fallback depends on.
 *
 * `availability` is the resolved `market_availability` state and is REQUIRED.
 * The launch allowlist used to be the `LAUNCHED_MARKETS` environment variable,
 * which made it operator-only; Mongo is the source of truth now, so the value
 * has to be read asynchronously by a caller that has a service to read it with.
 * Deliberately no default: a placement is permanent for the life of the account
 * — removing a market does not move accounts already in it — so guessing on an
 * unreadable state would mint a mis-placed account that only a support action
 * can fix. Let the read throw and let the registration be retried instead.
 */
export function toLaunchedMarket(
  value: unknown,
  availability: MarketAvailability,
): Market {
  const canonical = toMarket(value);
  return isMarketLaunched(availability, canonical) ? canonical : DEFAULT_MARKET;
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
