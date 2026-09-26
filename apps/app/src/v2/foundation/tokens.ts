/**
 * GoGoCash 2.0 mobile design tokens.
 *
 * Keep these structural tokens brand-agnostic. Theme-aware colors continue to
 * come from ThemeProvider so light/dark modes and existing GoGoCash palette
 * decisions remain the source of truth.
 */
export const v2Spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 40,
} as const;

export const v2Radius = {
  control: 12,
  card: 16,
  hero: 20,
  sheet: 24,
  pill: 999,
} as const;

export const v2Layout = {
  screenPadding: 16,
  sectionGap: 24,
  sectionHeaderGap: 12,
  cardGap: 12,
  touchTarget: 44,
  quickActionIconSize: 48,
  merchantCardWidth: 168,
  bottomNavHeight: 72,
  bottomNavMaxWidth: 448,
} as const;

export const v2Typography = {
  eyebrow: 13,
  body: 15,
  bodyEmphasis: 16,
  title: 22,
  sectionTitle: 20,
  money: 32,
} as const;

export const v2Motion = {
  pressScale: 0.98,
  quick: 140,
  standard: 220,
} as const;
