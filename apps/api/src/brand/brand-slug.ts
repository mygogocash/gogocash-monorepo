import mongoose from 'mongoose';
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
 *
 * #3980 / #4365 — collision filters and conflict copy live here so the brand
 * page slug save and the shop-slug check share one rule: a slug is taken when
 * it is another brand's current `brand_slug` / `shop_slug`, or a retained
 * `former_slugs` entry (so old customer links keep working and no brand can
 * reclaim another brand's retired slug).
 */

import type { Types } from 'mongoose';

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

/** Mongo filter: slug is this brand's current or retained former URL slug. */
export function brandSlugTakenFilter(
  slug: string,
  excludeBrandId?: Types.ObjectId,
): Record<string, unknown> {
  return {
    $or: [{ brand_slug: slug }, { former_slugs: slug }],
    ...(excludeBrandId
      ? { _id: mongoose.trusted({ $ne: excludeBrandId }) }
      : {}),
  };
}

/**
 * #4365: the shop slug format, lowercase letters, numbers and single hyphens
 * with none at either end. What `slugifyBrandName` always produces, and what
 * the shop slug check asks of a typed slug (it does not fold).
 */
export function isShopSlugFormat(slug: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}

/** Mongo filter: shop slug is already on another brand. */
export function shopSlugTakenFilter(
  slug: string,
  excludeBrandId?: Types.ObjectId,
): Record<string, unknown> {
  return {
    shop_slug: slug,
    ...(excludeBrandId
      ? { _id: mongoose.trusted({ $ne: excludeBrandId }) }
      : {}),
  };
}

export function brandSlugConflictMessage(slug: string): string {
  return `A brand with slug "${slug}" already exists. Pass a different brand_slug or update the existing record.`;
}

export function shopSlugConflictMessage(slug: string): string {
  return `Shop slug "${slug}" is already used by another brand.`;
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
