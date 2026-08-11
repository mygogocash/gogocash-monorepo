/**
 * Theme resolution, thin wrapper over the shared contract.
 *
 * The preference vocabulary and the system → light|dark rule both live in
 * `@gogocash/brand-shell` so admin, the customer app and Learn cannot disagree
 * about what "system" means. This file exists only to widen React Native's
 * `ColorSchemeName` (`"light" | "dark" | null | undefined`) onto that contract,
 * the same shape `apps/app/src/theme/resolveTheme.ts` uses.
 *
 * Note `resolveTheme` treats system as dark ONLY when the platform scheme is
 * explicitly "dark" — an absent signal resolves light, never dark.
 */

import {
  DEFAULT_THEME_PREFERENCE,
  parseThemePreference,
  resolveTheme as resolveSharedTheme,
  type ResolvedTheme,
  type ThemePreference,
} from "@gogocash/brand-shell";

export type { ResolvedTheme, ThemePreference };
export { DEFAULT_THEME_PREFERENCE, parseThemePreference };

/**
 * React Native's `ColorSchemeName`, restated without importing RN so this module
 * stays free of the test stub's alias.
 *
 * `"unspecified"` is not padding: Android reports it when the system expresses no
 * preference at all. It must resolve to light, which is exactly what the shared
 * resolver does — it treats system as dark ONLY when the scheme is explicitly
 * "dark". Narrowing this type to `"light" | "dark" | null` compiles until someone
 * runs it on Android.
 */
export type PlatformColorScheme =
  | "light"
  | "dark"
  | "unspecified"
  | null
  | undefined;

export function resolveAdminTheme(
  preference: ThemePreference,
  systemScheme: PlatformColorScheme,
): ResolvedTheme {
  // The shared contract only distinguishes "dark"; everything else is light.
  return resolveSharedTheme(
    preference,
    systemScheme === "dark" ? "dark" : "light",
  );
}
