import {
  getBrandColorsForTheme,
  parseThemePreference,
  readThemePreferenceFromCookieHeader,
  resolveTheme,
  type ResolvedTheme,
  type ThemePreference,
} from '@gogocash/brand-shell'

function resolveLearnThemePreference(
  cookieHeader: string | null | undefined,
): ThemePreference {
  return readThemePreferenceFromCookieHeader(cookieHeader) ?? parseThemePreference(null)
}

export function resolveLearnTheme(
  cookieHeader: string | null | undefined,
  systemScheme: 'light' | 'dark' | null = null,
): ResolvedTheme {
  return resolveTheme(resolveLearnThemePreference(cookieHeader), systemScheme)
}

/** CSS custom-property block for :root / :root[data-theme="dark"]. */
export function brandColorsToCssVariables(resolved: ResolvedTheme): Record<string, string> {
  const colors = getBrandColorsForTheme(resolved)
  return {
    '--background': colors.background,
    '--surface': colors.card,
    '--surface-soft': colors.primarySoft,
    '--ink': colors.ink,
    '--ink-strong': resolved === 'dark' ? colors.ink : '#17352d',
    '--muted': colors.muted,
    '--line': colors.border,
    '--primary': colors.primary,
    '--primary-dark': colors.primaryDark,
    '--primary-soft': colors.primarySoft,
    '--accent': colors.accent,
    '--field': colors.field,
    '--field-muted': colors.fieldMuted,
    '--link': colors.link,
    '--danger': colors.danger,
    '--warning-soft': colors.warningSoft,
    '--white': colors.white,
  }
}
