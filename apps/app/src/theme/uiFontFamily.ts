import { useSyncExternalStore } from "react";

import { isDesignMixOn } from "@mobile/design/designMix";
import type { Locale } from "@mobile/i18n/locales";

const isNativeRuntime = process.env.EXPO_OS === "ios" || process.env.EXPO_OS === "android";

/**
 * Local design mix (designMix.ts): Thai in the device's built-in font, the way
 * the new design's unstyled text renders (owner, 2026-10-07). "System" is React
 * Native's name for that font; react-native-web expands it to its system stack.
 */
const thaiInSystemFont = isDesignMixOn("thaiSystemFont");

/** Default / English UI stack — DM Sans first (web includes Anuphan as glyph fallback). */
export const LATIN_UI_FONT_FAMILY = isNativeRuntime
  ? "DM Sans"
  : thaiInSystemFont
    ? '"DM Sans", System'
    : '"DM Sans", Anuphan, system-ui, sans-serif';

/** Thai UI stack — Anuphan first so body copy renders with the Thai face. */
export const THAI_UI_FONT_FAMILY = thaiInSystemFont
  ? "System"
  : isNativeRuntime
    ? "Anuphan"
    : 'Anuphan, "DM Sans", system-ui, sans-serif';

let currentFamily = LATIN_UI_FONT_FAMILY;
let version = 0;
let pendingNotify = false;
const listeners = new Set<() => void>();

export function resolveUiFontFamily(locale: Locale): string {
  return locale === "th" ? THAI_UI_FONT_FAMILY : LATIN_UI_FONT_FAMILY;
}

export function getUiFontFamily(): string {
  return currentFamily;
}

export function getUiFontFamilyVersion(): number {
  return version;
}

/**
 * Render-safe half of the sync: records the family for `locale` so readers
 * that render next (`typography.family`) get the right face on their first
 * frame, but notifies nobody. Call `flushUiFontFamily` from an effect to
 * re-render subscribers; notifying them during another component's render is
 * the React "Cannot update a component while rendering" error.
 */
export function primeUiFontFamily(locale: Locale): void {
  const next = resolveUiFontFamily(locale);
  if (next === currentFamily) {
    return;
  }
  currentFamily = next;
  version += 1;
  pendingNotify = true;
}

/** Effect half of the sync: re-renders subscribers after a prime changed the family. */
export function flushUiFontFamily(): void {
  if (!pendingNotify) {
    return;
  }
  pendingNotify = false;
  for (const listener of listeners) {
    listener();
  }
}

/** Prime and flush at once. Never call it from a render body. */
export function syncUiFontFamily(locale: Locale): void {
  primeUiFontFamily(locale);
  flushUiFontFamily();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Subscribe style factories (via useThemedStyles) so locale flips rematerialize fonts. */
export function useUiFontFamilyVersion(): number {
  return useSyncExternalStore(subscribe, getUiFontFamilyVersion, getUiFontFamilyVersion);
}
