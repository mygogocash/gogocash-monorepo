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
  for (const part of String(countries ?? '').split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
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
