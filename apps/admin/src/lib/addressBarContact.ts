/**
 * #5816 / #5887: a typed email or phone must not sit in the page address.
 *
 * The handoff helpers (`linkedSearchHandoff`) park non-ID text under `?ref=`.
 * These predicates name the same contact shapes the linked-search client uses
 * (`isLinkedSearchQuery`), so a sweep or a unit test can say a query value is
 * contact-shaped without re-deriving the rule.
 */

/** An exact record ID that may stay in the address (`?search=` / `?q=`). */
const ID_ONLY = /^(?:t_)?[0-9a-f]{24}$/i;

/** Same email shape as `isLinkedSearchQuery` in `universalSearchApi.ts`. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * A phone-shaped run: optional `+`, digits with spaces or dashes, 8–15 digits
 * in total. Matches the linked-search phone arm.
 */
const PHONE_SHAPE = /^\+?[\d\s-]+$/;

export function looksLikeEmailOrPhone(raw: string): boolean {
  const value = raw.trim();
  if (!value || ID_ONLY.test(value)) return false;
  if (value.includes("@")) return EMAIL_SHAPE.test(value);
  const digits = value.replace(/\D/g, "").length;
  return PHONE_SHAPE.test(value) && digits >= 8 && digits <= 15;
}

/**
 * Query values from a page href (path + search, or a bare `?…` / search
 * string) that look like an email or a phone. Empty when the address is safe.
 */
export function contactShapedQueryValues(hrefOrSearch: string): string[] {
  const trimmed = hrefOrSearch.trim();
  if (!trimmed) return [];
  const url = trimmed.includes("://")
    ? new URL(trimmed)
    : new URL(trimmed, "http://admin.test");
  const hits: string[] = [];
  for (const value of url.searchParams.values()) {
    if (looksLikeEmailOrPhone(value)) hits.push(value);
  }
  return hits;
}
