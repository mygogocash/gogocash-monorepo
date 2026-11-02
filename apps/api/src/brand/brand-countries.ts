/**
 * #4365 (BE-26): a brand's country list, `Brand.countries` (ISO-2 codes).
 * An empty list means worldwide, as `is_global` does today.
 *
 * Expand phase: `PUT /brand/:id/countries` writes the field and
 * `scripts/backfill-brand-countries.ts` fills it for brands that never had
 * it; nothing customer-facing reads it yet.
 */

/** Trim and upper-case each code, drop a repeat, keep the order. */
export function normalizeBrandCountryCodes(
  values: readonly unknown[],
  registry: ReadonlySet<string>,
): string[] | null {
  const codes: string[] = [];
  for (const value of values) {
    if (typeof value !== 'string') return null;
    const code = value.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code) || !registry.has(code)) return null;
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

/** The stored list, or null when the brand has none yet (before backfill). */
export function storedBrandCountries(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((code): code is string => typeof code === 'string');
}

export function sameBrandCountries(
  a: readonly string[] | null,
  b: readonly string[],
): boolean {
  return a !== null && a.length === b.length && a.every((c, i) => c === b[i]);
}

function describe(countries: readonly string[] | null): string {
  if (countries === null) return 'not set';
  return countries.length === 0 ? 'worldwide' : countries.join(', ');
}

/** "Set the brand countries to TH, VN (was TH)". */
export function brandCountriesSummary(
  after: readonly string[],
  before: readonly string[] | null,
): string {
  return `Set the brand countries to ${describe(after)} (was ${describe(before)})`;
}

/** Codes in one list and not the other, both ways. */
export function changedBrandCountries(
  before: readonly string[],
  after: readonly string[],
): string[] {
  return [
    ...after.filter((code) => !before.includes(code)),
    ...before.filter((code) => !after.includes(code)),
  ];
}
