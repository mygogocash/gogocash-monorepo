// Supported mobile locales (jp is web-only). vi shipped with the VN launch
// (M2, SEA expansion): full catalog + mobile overlay, Claude-translated with
// placeholder-integrity verification and a human pass on money screens.
export const SUPPORTED_LOCALES = ["en", "th", "vi"] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";

// Derived from the array so adding a locale cannot silently miss the guard
// (the old hand-written `=== "en" || === "th"` was exactly that trap).
export function isSupportedLocale(value: string | null | undefined): value is Locale {
  return (
    typeof value === "string" &&
    (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

// Map a device/browser locale tag (e.g. "th-TH", "en-US") to a supported locale, else default.
export function resolveLocale(tag: string | null | undefined): Locale {
  if (!tag) {
    return DEFAULT_LOCALE;
  }
  const base = tag.toLowerCase().split("-")[0];
  return isSupportedLocale(base) ? base : DEFAULT_LOCALE;
}
