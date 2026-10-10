// apps/api/src/utils/strict-cms-market.ts, as the public CMS reads use it
// (app-open popups, the floating widget). Campaign artwork must not leak
// across a border, and old clients that omit the query keep seeing Thailand.
import { SEEDED_COUNTRY_CODES, parseIso2 } from "@gogocash/contracts";

export type StrictCmsRead = { kind: "th" } | { kind: "market"; code: string } | { kind: "empty" };

/** parsePublicCountryQuery, verbatim in behaviour. */
export function parsePublicCountryQuery(
  country: string | undefined,
  registered: readonly string[] = SEEDED_COUNTRY_CODES,
): StrictCmsRead {
  if (country === undefined || country.trim() === "") return { kind: "th" };
  const code = parseIso2(country);
  if (!code || !registered.includes(code)) return { kind: "empty" };
  if (code === "TH") return { kind: "th" };
  return { kind: "market", code };
}
