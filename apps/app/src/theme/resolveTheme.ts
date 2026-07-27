import type { ColorSchemeName } from "react-native";

import {
  resolveTheme as resolveBrandTheme,
  type ResolvedTheme,
  type ThemePreference,
} from "@gogocash/brand-shell";

export type { ResolvedTheme };

export function resolveTheme(
  preference: ThemePreference,
  systemScheme: ColorSchemeName | null | undefined,
): ResolvedTheme {
  const scheme =
    systemScheme === "dark" || systemScheme === "light" ? systemScheme : null;
  return resolveBrandTheme(preference, scheme);
}
