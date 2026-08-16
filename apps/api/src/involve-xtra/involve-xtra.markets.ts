import { toIso2Server } from 'src/utils/country';

/**
 * ISO-2 → the exact `country` string Involve Xtra expects in `filters[country]`
 * on `/shopeextra/all` and `/campaigns/all`. Launch markets only (M2).
 *
 * This table is also the WRITE contract for `involve_campaigns.country`: the
 * campaign feed carries no country of its own, so the sync stamps whichever of
 * these labels it asked the page for (see `mapCampaignRow`). It therefore
 * doubles as the READ allowlist for `/explore/deals` — keeping both sides on
 * one table is what stops the servable market set from drifting away from the
 * syncable one.
 *
 * Deliberately NOT keyed off `INVOLVE_XTRA_MARKETS`: that env var says which
 * markets we currently PULL, and rows for a market dropped from it are
 * deactivated by the soft-delete sweep rather than made unreadable.
 */
export const XTRA_MARKET_COUNTRY: Readonly<Record<string, string>> = {
  TH: 'Thailand',
  VN: 'Vietnam',
  PH: 'Philippines',
  LA: 'Laos',
};

/**
 * Canonicalise a caller-supplied market to the label Xtra rows are stored
 * under, or `null` when Involve Xtra does not serve that market.
 *
 * Accepts every spelling a client may send — the customer app sends ISO-2
 * (`VN`), Involve spells it out (`Vietnam`), and neither casing nor padding is
 * guaranteed. `null` is a meaningful answer, not an error: a market outside
 * this table has no Xtra catalog at all, so its surface is legitimately empty
 * and must render as such rather than falling back to another market's rows.
 */
export function resolveXtraMarketCountry(
  value: string | null | undefined,
): string | null {
  const iso2 = toIso2Server(value);
  if (!iso2) return null;
  return XTRA_MARKET_COUNTRY[iso2] ?? null;
}
