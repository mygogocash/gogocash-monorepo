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
import {
  countryLabel,
  parseIso2,
  SEEDED_COUNTRIES,
  SEEDED_COUNTRY_CODES,
} from "@gogocash/contracts";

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
/**
 * Merchandising chips: compiled launch markets plus identity tenants
 * (ID/SG/MY/MM). Money-path lists still send any ISO-2; WITHDRAW_MARKETS
 * stays the payout vocabulary.
 */
export const MARKET_FILTERS = SEEDED_COUNTRY_CODES;

export type MarketFilter = string;

export const MARKET_LABEL: Record<string, string> = Object.fromEntries(
  SEEDED_COUNTRIES.map((country) => [country.iso2, country.name]),
);

/** Compiled name, else the ISO-2 itself. Never fold an unknown code to TH. */
export function marketDisplayName(iso2: string): string {
  return MARKET_LABEL[iso2] ?? countryLabel(iso2);
}

/**
 * Compiled seed first, then any extra ISO-2 the registry added, so a
 * created country appears after TH/VN/PH/LA rather than wherever Object.keys
 * happened to iterate.
 */
export function orderedMarketCodes(codes: Iterable<string>): string[] {
  const set = new Set(codes);
  const ordered: string[] = [];
  for (const code of MARKET_FILTERS) {
    if (set.has(code)) ordered.push(code);
  }
  for (const code of set) {
    if (!ordered.includes(code)) ordered.push(code);
  }
  return ordered;
}

/** Options for the shared market <select>. Empty value means "no filter". */
export type MarketFilterOption = { value: string; label: string };

export const MARKET_FILTER_OPTIONS: readonly MarketFilterOption[] = [
  { value: "", label: "All markets" },
  ...MARKET_FILTERS.map((value) => ({
    value,
    label: `${value} — ${MARKET_LABEL[value]}`,
  })),
];

/**
 * Build market filter options from a live country registry (or any list).
 * Seeded codes stay first via `orderedMarketCodes`.
 */
export function buildMarketFilterOptions(
  countries: readonly { iso2: string; name: string }[],
): MarketFilterOption[] {
  const byIso2 = new Map(
    countries.map((country) => [country.iso2, country.name] as const),
  );
  const codes = orderedMarketCodes(byIso2.keys());
  return [
    { value: "", label: "All markets" },
    ...codes.map((value) => ({
      value,
      label: `${value} — ${byIso2.get(value) ?? marketDisplayName(value)}`,
    })),
  ];
}

export function parseMarketFilter(
  value: string | null | undefined,
): MarketFilter | undefined {
  return parseIso2(value);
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
