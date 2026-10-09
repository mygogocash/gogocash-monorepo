import type { ThemePreference } from "@gogocash/brand-shell";

import { isDesignMixOn } from "@mobile/design/designMix";

export type { ThemePreference } from "@gogocash/brand-shell";

/**
 * Customer app default: day mode. A member with nothing stored sees the light
 * theme whatever the OS scheme; an explicitly stored "system" or "dark" choice
 * is still honoured. This deliberately overrides brand-shell's shared default
 * ("system").
 *
 * Local design mix (designMix.ts): follow the phone, as the live app did
 * before #2843 (owner, 2026-10-07).
 */
export const DEFAULT_THEME_PREFERENCE: ThemePreference = isDesignMixOn("followPhoneTheme")
  ? "system"
  : "light";

const THEME_PREFERENCES: readonly ThemePreference[] = [
  "system",
  "light",
  "dark",
];

/**
 * Stored value → preference. Unknown or empty values are not a member's choice,
 * so they fall back to the app default rather than brand-shell's "system".
 */
export function parseThemePreference(
  value: string | null | undefined,
): ThemePreference {
  if (value && (THEME_PREFERENCES as readonly string[]).includes(value)) {
    return value as ThemePreference;
  }
  return DEFAULT_THEME_PREFERENCE;
}

/** `<meta name="color-scheme">` content. System stays `light dark` so UA chrome follows OS. */
export function colorSchemeMetaContent(
  preference: ThemePreference,
): "light" | "dark" | "light dark" {
  return preference === "system" ? "light dark" : preference;
}
