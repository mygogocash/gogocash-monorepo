import { describe, expect, it } from "vitest";

import {
  DEFAULT_THEME_PREFERENCE,
  getBrandColorsForTheme,
  parseThemePreference,
  resolveTheme,
  THEME_PREFERENCE_COOKIE_NAME,
} from "../theme";
import { brandColors } from "../tokens";

describe("brand-shell theme contract", () => {
  it("parseThemePreference > given invalid or empty > then defaults to system", () => {
    expect(parseThemePreference(undefined)).toBe(DEFAULT_THEME_PREFERENCE);
    expect(parseThemePreference(null)).toBe("system");
    expect(parseThemePreference("nope")).toBe("system");
    expect(parseThemePreference("dark")).toBe("dark");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("system")).toBe("system");
  });

  it("resolveTheme > given preference and system scheme > then matches Expo truth table", () => {
    expect(resolveTheme("light", "dark")).toBe("light");
    expect(resolveTheme("dark", "light")).toBe("dark");
    expect(resolveTheme("system", "dark")).toBe("dark");
    expect(resolveTheme("system", "light")).toBe("light");
    expect(resolveTheme("system", null)).toBe("light");
    expect(resolveTheme("system", undefined)).toBe("light");
  });

  it("getBrandColorsForTheme > given light or dark > then returns brand palette hexes", () => {
    const light = getBrandColorsForTheme("light");
    const dark = getBrandColorsForTheme("dark");

    expect(light.primary).toBe(brandColors.primary);
    expect(light.background).toBe(brandColors.background);
    expect(light.ink).toBe(brandColors.ink);
    expect(light.white).toBe(brandColors.white);

    expect(dark.background).toBe(brandColors.dark.background);
    expect(dark.ink).toBe(brandColors.dark.ink);
    expect(dark.primary).toBe(brandColors.dark.primary);
    expect(dark.white).toBe(brandColors.white);
  });

  it("theme cookie name > given shared contract > then is gogocash_theme", () => {
    expect(THEME_PREFERENCE_COOKIE_NAME).toBe("gogocash_theme");
  });
});
