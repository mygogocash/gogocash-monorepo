import enCatalog from "@gogocash/i18n/messages/en.json";
import overlayEn from "@mobile/messages/mobile-overlay.en.json";
import type { Locale } from "@mobile/i18n/locales";

export type FlatMessages = Record<string, string>;

// The synced next-intl catalogs are mostly flat but include a few nested namespaces
// (e.g. "membership", "subscription"). react-intl wants a flat id->string map, so flatten
// nested objects into dot-notation keys — matching how next-intl addresses them ("membership.title").
function flattenMessages(catalog: Record<string, unknown>, prefix = ""): FlatMessages {
  const out: FlatMessages = {};
  for (const [key, value] of Object.entries(catalog)) {
    const id = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      out[id] = value;
    } else if (value && typeof value === "object") {
      Object.assign(out, flattenMessages(value as Record<string, unknown>, id));
    }
  }
  return out;
}

type CatalogPair = {
  readonly base: unknown;
  readonly overlay: unknown;
};

// Web catalogs are synced read-only from the Next.js app (single source of truth); `sync:i18n`
// overwrites them. Mobile-only copy that has no web equivalent (back buttons, image alts, native-only
// states) lives in `mobile-overlay.{en,th,vi}.json` and is merged on TOP here so it survives the sync.
// Overlay keys are spread last; the reverse index below is first-key-wins, so any web value still
// takes precedence over an overlay duplicate.
//
// Cold start: the six catalogs are ~850 KB of JSON, and parsing plus flattening all of them at module
// load made every launch pay for two locales nobody was reading. `en` is imported statically because
// it is always needed (it is the fallback and feeds the reverse index). `th` and `vi` are required
// and flattened the first time something asks for them, then cached. `require` is synchronous, so a
// locale switch still renders its new copy in the same commit. Keep the require paths literal: Metro
// bundles by static analysis and would not bundle a computed path at all.
const CATALOG_LOADERS: Record<Locale, () => CatalogPair> = {
  en: () => ({ base: enCatalog, overlay: overlayEn }),
  th: () => ({
    base: require("@gogocash/i18n/messages/th.json"),
    overlay: require("../messages/mobile-overlay.th.json"),
  }),
  // vi is in the shared chooser (#1896). Until apps/landing is imported,
  // packages/i18n/messages/vi.json is the catalog this repo owns; sync:i18n
  // will copy landing's vi.json over it the moment that source exists.
  vi: () => ({
    base: require("@gogocash/i18n/messages/vi.json"),
    overlay: require("../messages/mobile-overlay.vi.json"),
  }),
};

const loadedMessages: Partial<Record<Locale, FlatMessages>> = {};

/**
 * The flat id -> string map for one locale. The first call for a locale loads
 * and flattens its catalogs; later calls return the cached map. Synchronous by
 * design: `LocaleProvider` calls it during render, so a locale switch never
 * paints a frame in the previous language.
 */
export function getLocaleMessages(locale: Locale): FlatMessages {
  const cached = loadedMessages[locale];
  if (cached) {
    return cached;
  }
  const { base, overlay } = CATALOG_LOADERS[locale]();
  const flat: FlatMessages = {
    ...flattenMessages(base as Record<string, unknown>),
    ...flattenMessages(overlay as Record<string, unknown>),
  };
  loadedMessages[locale] = flat;
  return flat;
}

/** Whether a locale's catalogs have been loaded yet. Lets tests pin the lazy path. */
export function isLocaleMessagesLoaded(locale: Locale): boolean {
  return loadedMessages[locale] !== undefined;
}

// Kept for callers that index by locale (`MESSAGES.th[key]`). Each property is a
// getter over `getLocaleMessages`, so reading one locale never loads another.
export const MESSAGES: Readonly<Record<Locale, FlatMessages>> = Object.defineProperties(
  {} as Record<Locale, FlatMessages>,
  {
    en: { enumerable: true, get: () => getLocaleMessages("en") },
    th: { enumerable: true, get: () => getLocaleMessages("th") },
    vi: { enumerable: true, get: () => getLocaleMessages("vi") },
  },
);

// Reverse index (English value -> first catalog key) so screens can reuse the web translations by
// looking up a shared English string instead of hand-authoring per-string ids. ~92% of catalog values
// are unique; ambiguous ones resolve to the same Thai for display, so first-key-wins is safe here.
export const EN_VALUE_TO_KEY: ReadonlyMap<string, string> = (() => {
  const index = new Map<string, string>();
  for (const [key, value] of Object.entries(getLocaleMessages("en"))) {
    if (!index.has(value)) {
      index.set(value, key);
    }
  }
  return index;
})();

export type CopyValues = Readonly<Record<string, string | number>>;

/**
 * Fill `{placeholder}` tokens in an already-translated string.
 *
 * #2245 — the reason this exists rather than callers doing their own template
 * literal: `tc(`Send again in ${n}s`)` looks translated and cannot be. The
 * lookup is keyed by the English text, so an interpolated value produces a
 * distinct key per value ("Send again in 59s", "…58s", …) and none of them are
 * in any catalog. Every one silently rendered English.
 *
 * Substitution happens AFTER the lookup, so the translator controls where the
 * value lands. Thai and Vietnamese do not put a name where English puts it, and
 * "{name} invited you" is exactly the sentence that breaks if the placeholder
 * cannot move.
 *
 * One pass, not repeated `replace` calls: a value that itself looks like a
 * placeholder must be inserted, never re-substituted. An unsupplied key is left
 * as-is — a visible `{name}` is a bug report, `undefined` is a mystery.
 */
/**
 * Substitute `{token}` values WITHOUT looking anything up.
 *
 * Public because some copy is already resolved before it reaches the screen —
 * an operator's own referral wording, served per locale by the API. Sending
 * that through `translateCopy` would search the catalogue for the sentence they
 * typed, and a phrase that happens to collide with an entry written for
 * something else renders that entry's translation instead: fluent, confident,
 * and about a different subject.
 */
export function formatCopyValues(text: string, values: CopyValues): string {
  return text.replace(/\{([a-zA-Z0-9_]+)\}/g, (token, key: string) => {
    const value = values[key];
    return value === undefined ? token : String(value);
  });
}

// Pure reverse-lookup translation (no React, no ICU formatting): shared English copy -> catalog key
// -> active-locale value, falling back to the input English when nothing matches. `useCopy` is a thin
// hook wrapper around this; keeping the logic pure lets the source suite test it without rendering.
export function translateCopy(
  english: string,
  locale: Locale,
  values?: CopyValues,
): string {
  const id = EN_VALUE_TO_KEY.get(english);
  const resolved = id ? (getLocaleMessages(locale)[id] ?? english) : english;
  return values ? formatCopyValues(resolved, values) : resolved;
}
