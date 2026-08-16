/**
 * #1890 — the launch-market scope shared by every admin list (users,
 * withdrawals, conversions, offers).
 *
 * Mirrors `apps/api/src/utils/market.ts`. Two rules are load-bearing and must
 * stay identical on both sides:
 *
 * 1. An unparseable market is DROPPED, never folded to TH. Folding would answer
 *    `?market=SG` with the Thai list and label it Singapore.
 * 2. A row with no market is NOT displayed as TH. The API's read filter folds
 *    unmarked rows into the TH view (they predate the field), but the cell must
 *    still say "unknown" — the table should not assert a market the record
 *    never carried.
 */
import { WITHDRAW_MARKETS } from "@gogocash/contracts";

/**
 * The launch-market vocabulary, taken from `@gogocash/contracts` rather than
 * written out here.
 *
 * It WAS a literal `["TH", "VN", "PH", "LA"]` — a fourth hand-maintained copy
 * alongside `apps/api/src/utils/market.ts`, the contracts package and the
 * customer-app mirror. A copy cannot fail loudly: adding a fifth launch market
 * upstream would leave the admin console silently unable to filter by it with
 * every test in the repo still green. Deriving removes the drift instead of
 * fencing it — the same move `withdrawStatusFilter.ts` made when it stopped
 * declaring its own settled-status list.
 *
 * apps/admin can import the package directly: it is a declared dependency and
 * `next.config.ts` lists it in `transpilePackages` (source-consumed / JIT), so
 * a parity spec is not needed as a stand-in.
 */
export const MARKET_FILTERS = WITHDRAW_MARKETS;

export type MarketFilter = (typeof MARKET_FILTERS)[number];

const MARKET_LABEL: Record<MarketFilter, string> = {
  TH: "Thailand",
  VN: "Vietnam",
  PH: "Philippines",
  LA: "Laos",
};

/** Options for the shared market <select>. Empty value means "no filter". */
export const MARKET_FILTER_OPTIONS = [
  { value: "", label: "All markets" },
  ...MARKET_FILTERS.map((value) => ({
    value,
    label: `${value} — ${MARKET_LABEL[value]}`,
  })),
] as const;

export function parseMarketFilter(
  value: string | null | undefined,
): MarketFilter | undefined {
  const normalized = value?.trim().toUpperCase();
  return MARKET_FILTERS.includes(normalized as MarketFilter)
    ? (normalized as MarketFilter)
    : undefined;
}

/**
 * Rewrite the current query string with a new market so the filtered view is
 * linkable and survives a refresh.
 *
 * Pagination is reset on purpose: page 3 of the TH list is not page 3 of the VN
 * list, and carrying it over drops the operator onto an empty page that reads
 * as "this market has nothing".
 */
export function pathWithMarket(
  pathname: string,
  currentSearch: string | URLSearchParams,
  market: MarketFilter | undefined,
): string {
  const params =
    typeof currentSearch === "string"
      ? new URLSearchParams(
          currentSearch.startsWith("?")
            ? currentSearch.slice(1)
            : currentSearch,
        )
      : new URLSearchParams(currentSearch);
  if (market) params.set("market", market);
  else params.delete("market");
  params.delete("page");
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

/**
 * Cell text for a row's `market`.
 *
 * An unrecognised stored value is shown verbatim rather than hidden or
 * normalised — seeing 'SG' in this column is how an operator discovers that
 * something is writing a market we never launched.
 */
export function marketCellLabel(value: string | null | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) return "—";
  return parseMarketFilter(trimmed) ?? trimmed;
}

/**
 * True when the URL carries a `market` value this console cannot filter by.
 *
 * The mirror of `hasInvalidWithdrawStatusParam`. `parseMarketFilter` already
 * drops an unparseable value from the QUERY, but the token stayed in the
 * address bar: the operator saw a full, unfiltered table under a URL that
 * claims `?market=SG`, and sharing that link propagates the claim. Every table
 * that reads the param strips it for this reason.
 *
 * An absent or blank param is not invalid — there is nothing to strip, and
 * returning true would fire a `router.replace` on every unfiltered page load.
 */
export function hasInvalidMarketParam(
  value: string | null | undefined,
): boolean {
  const raw = value?.trim();
  if (!raw) return false;
  return parseMarketFilter(raw) === undefined;
}
