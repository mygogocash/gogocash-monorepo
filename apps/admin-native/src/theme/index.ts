/**
 * The theme's public surface. Screens import from `@admin/theme` and nothing else.
 *
 * Deep imports are not forbidden by tooling, but the colour gate asserts that
 * `useColorScheme` and `Dimensions` appear only under `src/theme/`, which is what
 * keeps theme resolution in one place.
 */

export {
  AA_LARGE_TEXT,
  AA_NON_TEXT,
  AA_TEXT,
  composite,
  contrastRatio,
  contrastRatioRounded,
  flatten,
  parseColor,
  relativeLuminance,
  UnparseableColorError,
  type Rgba,
} from "./contrast";

export {
  dayColors,
  getColorsForTheme,
  nightColors,
  pickThemed,
  type AdminColors,
} from "./palette";

export {
  DEFAULT_THEME_PREFERENCE,
  parseThemePreference,
  resolveAdminTheme,
  type PlatformColorScheme,
  type ResolvedTheme,
  type ThemePreference,
} from "./resolveTheme";

export { control, motion, radii, space, zIndex } from "./tokens";

export { numeric, numericText } from "./numeric";

export { heroMetric, numericType, type } from "./typography";

export {
  classifyDevice,
  layoutFor,
  pickLayout,
  type DeviceClass,
  type HeroScale,
  type Layout,
} from "./breakpoints";

export { getElevation, getScrim, type ElevationLevel } from "./elevation";

export {
  barFillStyle,
  barTrackStyle,
  buttonStyle,
  buttonTextStyle,
  cardStyle,
  dividerStyle,
  insetStyle,
  inputStyle,
  listRowStyle,
  screenContentStyle,
  screenStyle,
  statusChipStyle,
  statusChipTextStyle,
  type ButtonVariant,
  type StatusTone,
} from "./surfaces";

export {
  ThemeProvider,
  ThemeProviderMissingError,
  useTheme,
  type AdminTheme,
} from "./ThemeProvider";

export { useThemedStyles } from "./useThemedStyles";

export { createListScreenStyles } from "./listScreenStyles";

/**
 * `ThemedStack` is deliberately NOT re-exported here.
 *
 * It imports `expo-router`, which the node test environment cannot parse — and a
 * barrel export would pull that into every file importing `@admin/theme`,
 * breaking the whole suite. Import it directly from `@admin/theme/ThemedStack`;
 * its only consumer is `app/_layout.tsx`.
 *
 * The rule generalises: this barrel stays free of framework imports so tokens
 * remain testable in isolation.
 */

export {
  createThemePreferenceStore,
  THEME_PREFERENCE_KEY,
  type ThemePreferenceStore,
  type ThemeStoreDeps,
} from "./themePreferenceStore";

/** On since #1681. See `darkModeFlag.ts` for the precondition and how to re-clamp. */
export { DARK_MODE_ENABLED } from "./darkModeFlag";
