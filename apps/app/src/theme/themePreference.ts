import type { ThemePreference } from "@gogocash/brand-shell";

export {
  DEFAULT_THEME_PREFERENCE,
  parseThemePreference,
  type ThemePreference,
} from "@gogocash/brand-shell";

/** `<meta name="color-scheme">` content. System stays `light dark` so UA chrome follows OS. */
export function colorSchemeMetaContent(
  preference: ThemePreference,
): "light" | "dark" | "light dark" {
  return preference === "system" ? "light dark" : preference;
}
