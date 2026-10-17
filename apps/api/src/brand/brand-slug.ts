/**
 * Auto-generate a URL slug from a brand or shop name.
 *
 * Lowercase kebab-case: punctuation (`&`, `.`, `()`, …) becomes a hyphen,
 * diacritics fold, and leading/trailing hyphens are stripped.
 * Example: `AdGuard VPN` → `adguard-vpn`, `Sand & Sky` → `sand-sky`.
 *
 * Does NOT rewrite existing live slugs — only used when creating or when an
 * admin/CSV explicitly supplies a new value.
 */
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

/** Normalize an admin/CSV-supplied slug the same way auto-generation does. */
export function normalizeBrandSlugInput(raw: string): string {
  return slugifyBrandName(raw);
}
