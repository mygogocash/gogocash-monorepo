/**
 * Shared theme preference contract for Expo web and Learn (Next).
 * Framework-neutral — no DOM, React Native, or storage I/O here.
 */

import { brandColors } from "./tokens";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const DEFAULT_THEME_PREFERENCE: ThemePreference = "system";

export const THEME_PREFERENCE_COOKIE_NAME = "gogocash_theme";
export const THEME_PREFERENCE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

const THEME_PREFERENCES: readonly ThemePreference[] = [
  "system",
  "light",
  "dark",
];

export function parseThemePreference(
  value: string | null | undefined,
): ThemePreference {
  if (value && (THEME_PREFERENCES as readonly string[]).includes(value)) {
    return value as ThemePreference;
  }
  return DEFAULT_THEME_PREFERENCE;
}

/**
 * Resolve preference + system scheme → light | dark.
 * Ported from apps/app resolveTheme — system prefers dark only when
 * the platform scheme is explicitly "dark"; everything else → light.
 */
export function resolveTheme(
  preference: ThemePreference,
  systemScheme: "light" | "dark" | null | undefined,
): ResolvedTheme {
  if (preference === "light") {
    return "light";
  }
  if (preference === "dark") {
    return "dark";
  }
  if (systemScheme === "dark") {
    return "dark";
  }
  return "light";
}

export type BrandThemeColors = {
  readonly background: string;
  readonly border: string;
  readonly borderStrong: string;
  readonly card: string;
  readonly field: string;
  readonly fieldMuted: string;
  readonly ink: string;
  readonly muted: string;
  readonly link: string;
  readonly primary: string;
  readonly primaryDark: string;
  readonly primarySoft: string;
  readonly accent: string;
  readonly accentSoft: string;
  readonly textSoft: string;
  readonly warningSoft: string;
  readonly danger: string;
  readonly white: string;
};

function lightBrandColors(): BrandThemeColors {
  return {
    background: brandColors.background,
    border: brandColors.border,
    borderStrong: brandColors.borderStrong,
    card: brandColors.card,
    field: brandColors.field,
    fieldMuted: brandColors.fieldMuted,
    ink: brandColors.ink,
    muted: brandColors.muted,
    link: brandColors.link,
    primary: brandColors.primary,
    primaryDark: brandColors.primaryDark,
    primarySoft: brandColors.primarySoft,
    accent: brandColors.accent,
    accentSoft: brandColors.accentSoft,
    textSoft: brandColors.textSoft,
    warningSoft: brandColors.warningSoft,
    danger: brandColors.danger,
    white: brandColors.white,
  };
}

function darkBrandColors(): BrandThemeColors {
  return {
    ...brandColors.dark,
    white: brandColors.white,
  };
}

export function getBrandColorsForTheme(
  resolved: ResolvedTheme,
): BrandThemeColors {
  return resolved === "dark" ? darkBrandColors() : lightBrandColors();
}
