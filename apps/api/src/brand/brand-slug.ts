/**
 * URL slug vs lookup stem.
 *
 * - `slugifyBrandName` / `normalizeBrandSlugInput` → kebab-case for
 *   `brand_slug` / `shop_slug` (public catalog paths).
 * - `slugifyBrandForLookup` → underscore stems for `lookup_value` / offer
 *   dedupe (must stay in sync with admin `createBrandLookupSlug` and the
 *   customer-app haystack that matches on those stems).
 *
 * Never mass-rewrite existing live URL slugs; only auto-gen on create or when
 * an admin/CSV explicitly supplies a *new* value.
 */

/** Lowercase kebab-case URL slug. Punctuation → hyphen; diacritics fold. */
export function slugifyBrandName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Underscore lookup stem (e.g. `bangkok_airways`). Used for offer
 * `lookup_value`, not for public shop URLs.
 */
export function slugifyBrandForLookup(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

/** Normalize an admin/CSV-supplied *new* URL slug the same way auto-gen does. */
export function normalizeBrandSlugInput(raw: string): string {
  return slugifyBrandName(raw);
}

/**
 * Derive a lookup stem from a brand name, falling back to converting an
 * existing URL slug's hyphens to underscores so kebab `brand_slug` still
 * produces underscore-compatible `lookup_value` strings.
 */
export function lookupStemFromBrand(args: {
  brandName?: string | null;
  brandSlug?: string | null;
}): string {
  const fromName = args.brandName ? slugifyBrandForLookup(args.brandName) : '';
  if (fromName) return fromName;
  const slug = (args.brandSlug ?? '').trim().toLowerCase();
  if (!slug) return '';
  return slug.replace(/-/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}
