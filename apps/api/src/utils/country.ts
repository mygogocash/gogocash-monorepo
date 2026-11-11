import mongoose from 'mongoose';
/**
 * Server-side country canonicalisation. Mirrors `gogocash_app`'s
 * `lib/countries/canonical.ts` but lives outside any React/Next runtime
 * so it's safe to import from controllers, services, and the migration
 * script.
 *
 * Storage contract: ISO-3166-1 alpha-2, uppercase. Keep `LABEL_TO_ISO2`
 * in sync with the customer-app map when adding a new market.
 */

const LABEL_TO_ISO2: Readonly<Record<string, string>> = {
  thailand: 'TH',
  singapore: 'SG',
  malaysia: 'MY',
  indonesia: 'ID',
  philippines: 'PH',
  vietnam: 'VN',
  japan: 'JP',
  taiwan: 'TW',
  'hong kong': 'HK',
  china: 'CN',
  india: 'IN',
  australia: 'AU',
  'new zealand': 'NZ',
  'united states': 'US',
  'united states of america': 'US',
  'united kingdom': 'GB',
  cambodia: 'KH',
  laos: 'LA',
  myanmar: 'MM',
  'south korea': 'KR',
  'korea, republic of': 'KR',
};

/**
 * Every label the table knows. Exported so a property test can assert the
 * write-side tokeniser and the read-side regex agree on all of them.
 */
export const KNOWN_COUNTRY_LABELS: readonly string[] =
  Object.keys(LABEL_TO_ISO2);

/**
 * Labels containing the very character a country LIST uses as its separator
 * (today only `korea, republic of`). Derived from the table rather than
 * hardcoded, so adding another comma-bearing label cannot silently
 * reintroduce #1910. Longest first: a longer label must win before a shorter
 * one can consume its prefix.
 */
const COMMA_BEARING_LABELS: readonly string[] = KNOWN_COUNTRY_LABELS.filter(
  (label) => label.includes(','),
).sort((a, b) => b.length - a.length);

/**
 * Comma-free stand-in used while splitting. Contains no comma, so it survives
 * the split intact, and no real country label can collide with it.
 */
const COMMA_LABEL_PLACEHOLDER_PREFIX = '__gogocash_country_label__';

/**
 * Split a comma-separated country list into entries WITHOUT shredding a label
 * that itself contains a comma.
 *
 * `'Thailand, Korea, Republic of'` → `['Thailand', 'Korea, Republic of']`, not
 * `['Thailand', 'Korea', 'Republic of']`. A naive `split(',')` produced the
 * latter, so `countries_iso` was written as `['TH','KOREA','REPUBLIC OF']` and
 * disagreed with `countryFilterRegex` on the same document (#1910).
 *
 * Single splitter for country lists — `legacyRouteCountries` in
 * `brand.service.ts` delegates here instead of keeping its own Korea regex.
 */
export function splitCountryList(value: string | null | undefined): string[] {
  const raw = String(value ?? '');
  if (!raw.trim()) return [];

  // Swap each known comma-bearing label for a comma-free placeholder, split on
  // the separator, then restore. The ORIGINAL matched text is restored, not the
  // table key, so this stays a pure splitter: callers that persist the label
  // (brand_routes.country) keep their casing, and callers that canonicalise
  // (countriesToIso2Tokens) map it afterwards as they always did.
  // Case-insensitive and tolerant of feed spacing ('Korea,Republic of').
  const originals: string[] = [];
  let masked = raw;
  for (const label of COMMA_BEARING_LABELS) {
    const pattern = new RegExp(
      label
        .split(',')
        .map((segment) => escapeRegexToken(segment.trim()))
        .join('\\s*,\\s*'),
      'gi',
    );
    masked = masked.replace(pattern, (match) => {
      const index = originals.push(match) - 1;
      return `${COMMA_LABEL_PLACEHOLDER_PREFIX}${index}`;
    });
  }

  return masked
    .split(',')
    .map((part) => {
      const trimmed = part.trim();
      if (!trimmed.startsWith(COMMA_LABEL_PLACEHOLDER_PREFIX)) return trimmed;
      const index = Number(
        trimmed.slice(COMMA_LABEL_PLACEHOLDER_PREFIX.length),
      );
      return Number.isInteger(index) && originals[index] !== undefined
        ? originals[index]
        : trimmed;
    })
    .filter((part) => Boolean(part));
}

/**
 * Convert any country string (ISO-2, full English name, mixed case, padded
 * whitespace) to canonical ISO-2 uppercase.
 *
 *   - `null` / empty / whitespace-only → `''`.
 *   - Already 2 chars → upper-cased and returned as-is.
 *   - Mapped full English name → ISO-2 from the table.
 *   - Anything else → trimmed-uppercase fallback (so equal strings still equal).
 *
 * Used as defence-in-depth on every server-side write path: even if a client
 * sends a stale full English name, we persist the canonical form.
 */
export function toIso2Server(value: string | null | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length === 2) return trimmed.toUpperCase();
  const mapped = LABEL_TO_ISO2[trimmed.toLowerCase()];
  if (mapped) return mapped;
  return trimmed.toUpperCase();
}

const ISO2_TO_LABELS: Readonly<Record<string, readonly string[]>> =
  Object.entries(LABEL_TO_ISO2).reduce<Record<string, string[]>>(
    (acc, [label, iso2]) => {
      (acc[iso2] ??= []).push(label);
      return acc;
    },
    {},
  );

function escapeRegexToken(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Every lowercase spelling a user-supplied country may appear as inside the
 * comma-separated `offer.countries` field: the raw input, its ISO-2 code, and
 * all known full English names. Empty array for blank input. Internal —
 * callers match through `countryFilterRegex` so every path shares one matcher.
 */
function countryMatchTokens(
  value: string | null | undefined,
): readonly string[] {
  const trimmed = value?.trim();
  if (!trimmed) {
    return [];
  }

  const iso2 = toIso2Server(trimmed);
  return [
    ...new Set(
      [trimmed, iso2, ...(ISO2_TO_LABELS[iso2] ?? [])]
        .filter(Boolean)
        .map((token) => token.toLowerCase()),
    ),
  ];
}

/**
 * ISO-2 token list derived from a comma-separated `offer.countries` value
 * (M2, SEA expansion): each list entry canonicalises through `toIso2Server`;
 * the `International`/`Global` availability markers survive as uppercase
 * tokens of their own. Deduplicated, order-preserving. This is the write-side
 * companion of `countryFilterRegex` — dual-written into `offer.countries_iso`
 * so the country filter can become an indexed `$in` once the backfill lands.
 */
export function countriesToIso2Tokens(
  countries: string | null | undefined,
): string[] {
  const tokens: string[] = [];
  for (const trimmed of splitCountryList(countries)) {
    const lowered = trimmed.toLowerCase();
    const token =
      lowered === 'international' || lowered === 'global'
        ? trimmed.toUpperCase()
        : toIso2Server(trimmed);
    if (token && !tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}

/**
 * Read-side `$in` tokens for the indexed `offer.countries_iso` field (#1891
 * switch phase) — the indexed replacement for the `countryFilterRegex` query
 * shape, which `brand_country_lookup`/`countries_iso_multikey` equality could
 * never serve.
 *
 * Canonicalises the user-supplied country (ISO-2, full English name, mixed
 * case, padded whitespace) through `toIso2Server` — the same normaliser every
 * `countries` writer applies when dual-writing `countries_iso` — and folds in
 * the `INTERNATIONAL`/`GLOBAL` availability markers so those offers still
 * match every market (#728). Returns `null` for blank input (no filter),
 * mirroring `countryFilterRegex`'s blank gating.
 */
export function countryIsoInTokens(
  value: string | null | undefined,
): string[] | null {
  const iso2 = toIso2Server(value);
  if (!iso2) {
    return null;
  }
  // #728: a legacy `International` / `Global` offer is available in every
  // market, so it must match any country browse. Always include those tokens.
  return [...new Set([iso2, 'INTERNATIONAL', 'GLOBAL'])];
}

/**
 * The shape every country-scoped `offers` read resolves through: a document is
 * eligible when it is flagged `is_global`, OR when its `countries_iso` tokens
 * include the requested market (or a legacy `INTERNATIONAL` / `GLOBAL`
 * wildcard token).
 *
 * EXPAND PHASE, #2186. `is_global` is the intended floor for worldwide offers,
 * but public browse never read it — it read the wildcard tokens alone. Setting
 * the flag and dropping the tokens in one step would have emptied every market
 * exactly like the 2026-08-16 incident. Both arms are read for the whole
 * migration window; a later contract PR drops the wildcard tokens only after a
 * live parity receipt.
 *
 * Both arms are indexed (`is_global_flag`, `countries_iso_multikey`), which is
 * the shape #1891 established as acceptable — that COLLSCAN came from the
 * unindexable `countries` REGEX arm, not from an `$or` as such.
 *
 * Callers must compose this with `$and` (or spread it into a filter that has no
 * `$or` of its own). Spreading it beside another `$or` silently drops one of
 * the two.
 */
export function globalOrCountryIsoClause(tokens: readonly string[]): {
  $or: [{ is_global: true }, { countries_iso: { $in: readonly string[] } }];
} {
  return {
    $or: [
      { is_global: true },
      { countries_iso: mongoose.trusted({ $in: tokens }) },
    ],
  };
}

/**
 * Country eligibility clause for `offers`, spanning BOTH the derived
 * `countries_iso` tokens and the legacy `countries` list.
 *
 * WHY AN OR AND NOT THE INDEXED FIELD ALONE: #1891 sequences the production
 * backfill BEFORE the read switch, because reading `countries_iso` alone while
 * rows are un-backfilled does not return a slower answer — it returns an EMPTY
 * one. That is not hypothetical: production carried 0 of 262 offers with
 * `countries_iso`, and every country-filtered query returned `total: 0`
 * (`GET /offer?country=TH` on the live API, 2026-08-16).
 *
 * CONTRACT PHASE, 2026-08-17 (#1891). The legacy `countries` regex arm is gone
 * and this is now the indexed `$in` alone. Four things had to hold first, and
 * all were verified rather than assumed:
 *
 *  1. Data: the production backfill stamped 262/262 offers (audit in #1892).
 *  2. Parity: the `$or` and the bare `$in` returned an identical 144 rows on
 *     live data, so removing the arm changes no result set.
 *  3. Plan: with the arm present the SUBPLAN fell back to a COLLSCAN and the
 *     index was never reached (`keysExamined: 0`); the `$in` alone selects
 *     `countries_iso_multikey`. The flip only starts paying once the arm goes.
 *  4. Writers: every path that writes `countries` also derives `countries_iso`.
 *     `createAdminOffer` had one branch that did not, which would have made new
 *     offers invisible the moment this arm disappeared — fixed in the same PR.
 *
 * Every read path here resolves against the `offers` collection, brand route
 * variants included (`brand.service.ts` queries `offerModel` for both its
 * eligibility `distinct` and the variants themselves), so one backfill covered
 * all of them.
 *
 * EXPAND PHASE, #2186. The clause is no longer the bare `$in`: it is the
 * `is_global` / `countries_iso` `$or` built by `globalOrCountryIsoClause`, so
 * an offer promoted to the flag stays reachable once the wildcard tokens are
 * eventually dropped. Both arms are indexed; the arm removed in #1891 was the
 * unindexable legacy `countries` regex, which stays gone.
 *
 * Returns `null` for blank input (no country filter at all), matching the blank
 * gating of `countryIsoInTokens`.
 */
export function countryEligibilityClause(
  value: string | null | undefined,
): ReturnType<typeof globalOrCountryIsoClause> | null {
  const tokens = countryIsoInTokens(value);
  if (!tokens) {
    return null;
  }
  return globalOrCountryIsoClause(tokens);
}

/**
 * Whole-string `$regex` source matching a single-value country field (e.g.
 * `involve_shops.country`, which stores the provider's full English name) by
 * a user-supplied country in ANY known spelling: `^(vn|vietnam)$`. Returns
 * `null` for blank input. Same expansion as `countryFilterRegex`, anchored to
 * the whole value instead of a comma-list token — the customer app sends
 * ISO-2 while provider rows store full names, the exact mismatch that broke
 * offer browsing on 2026-07-10 and lived on unfixed in the Xtra explore.
 */
export function countryExactMatchRegex(
  value: string | null | undefined,
): string | null {
  const tokens = countryMatchTokens(value);
  if (tokens.length === 0) {
    return null;
  }
  return `^(${tokens.map(escapeRegexToken).join('|')})$`;
}

export { LABEL_TO_ISO2 };
