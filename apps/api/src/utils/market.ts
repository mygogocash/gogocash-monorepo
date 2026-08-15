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
