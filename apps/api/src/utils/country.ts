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
 * Token-anchored `$regex` source for filtering the comma-separated
 * `offer.countries` field by a user-supplied country (ISO-2 or full English
 * name). Returns `null` for blank input (no filter).
 *
 * Field bug 2026-07-10: the customer app sends ISO-2 (`country=MY`) but
 * Involve-synced offers store full names, so the old substring regex matched
 * only TH/PH by accident and could false-match IN inside "INdonesia". This
 * expands the input to every known spelling and anchors each to a whole list
 * token: `(^|,)\s*(MY|malaysia)\s*(,|$)`.
 *
 * ROLLBACK FALLBACK (#1891 switch phase): the offer/brand read paths now
 * filter through the indexed `countries_iso` `$in` (see `countryIsoInTokens`)
 * instead of this regex. Retained for one release so a rollback can restore
 * the regex shape by reverting the service diffs alone; the contract-phase PR
 * deletes it.
 */
export function countryFilterRegex(
  value: string | null | undefined,
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }

  // #728: a legacy `International` / `Global` offer is available in every market,
  // so it must match any country browse (e.g. Ninja Wifi is `International` but
  // must appear on the TH/SEA category pages). Always include those tokens.
  const alternation = [
    ...new Set([...countryMatchTokens(trimmed), 'international', 'global']),
  ]
    .map(escapeRegexToken)
    .join('|');
  return `(^|,)\\s*(${alternation})\\s*(,|$)`;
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
 * The regex arm is unindexed and slow. That is the deliberate cost of
 * correctness until the backfill lands. Delete it — and this helper — once the
 * coverage audit reports zero tagged offers missing `countries_iso`, which is
 * the contract phase the ticket describes.
 *
 * Returns `null` for blank input (no country filter at all), matching the blank
 * gating of both `countryIsoInTokens` and `countryFilterRegex`.
 */
export function countryEligibilityClause(
  value: string | null | undefined,
): { $or: Record<string, unknown>[] } | null {
  const tokens = countryIsoInTokens(value);
  if (!tokens) {
    return null;
  }
  const legacyRegex = countryFilterRegex(value);
  return {
    $or: [
      { countries_iso: { $in: tokens } },
      ...(legacyRegex
        ? [{ countries: { $regex: legacyRegex, $options: 'i' } }]
        : []),
    ],
  };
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
