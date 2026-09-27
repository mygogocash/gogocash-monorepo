import { describe, expect, it } from "vitest";

import { DEFAULT_THEME_PREFERENCE as SHARED_DEFAULT_THEME_PREFERENCE } from "@gogocash/brand-shell";
import {
  colorSchemeMetaContent,
  DEFAULT_THEME_PREFERENCE,
  parseThemePreference,
  type ThemePreference,
} from "@mobile/theme/themePreference";
import { resolveTheme } from "@mobile/theme/resolveTheme";

describe("parseThemePreference", () => {
  it("given null > then defaults to light (day mode)", () => {
    expect(parseThemePreference(null)).toBe("light");
    expect(parseThemePreference(undefined)).toBe("light");
  });

  it("given invalid value > then defaults to light, not system", () => {
    expect(parseThemePreference("auto")).toBe("light");
    expect(parseThemePreference("")).toBe("light");
  });

  it("given explicit preference > then returns it", () => {
    const values: ThemePreference[] = ["system", "light", "dark"];
    for (const value of values) {
      expect(parseThemePreference(value)).toBe(value);
    }
  });
});

describe("DEFAULT_THEME_PREFERENCE", () => {
  it("is light: the customer app opens in day mode when nothing is stored", () => {
    expect(DEFAULT_THEME_PREFERENCE).toBe("light");
  });

  it("given the light default and a dark OS > then resolves light", () => {
    expect(resolveTheme(DEFAULT_THEME_PREFERENCE, "dark")).toBe("light");
  });

  it("overrides only the customer app: brand-shell's shared default stays system for admin-native", () => {
    expect(SHARED_DEFAULT_THEME_PREFERENCE).toBe("system");
  });
});

describe("colorSchemeMetaContent", () => {
  it("given system > then light dark so UA chrome follows the OS", () => {
    expect(colorSchemeMetaContent("system")).toBe("light dark");
  });

  it("given a pinned preference > then that scheme only", () => {
    expect(colorSchemeMetaContent("light")).toBe("light");
    expect(colorSchemeMetaContent("dark")).toBe("dark");
  });
});

describe("resolveTheme", () => {
  it("given light preference > then resolves light regardless of system", () => {
    expect(resolveTheme("light", "dark")).toBe("light");
    expect(resolveTheme("light", "light")).toBe("light");
    expect(resolveTheme("light", null)).toBe("light");
  });

  it("given dark preference > then resolves dark regardless of system", () => {
    expect(resolveTheme("dark", "light")).toBe("dark");
    expect(resolveTheme("dark", "dark")).toBe("dark");
    expect(resolveTheme("dark", null)).toBe("dark");
  });

  it("given system preference > then follows system scheme", () => {
    expect(resolveTheme("system", "dark")).toBe("dark");
    expect(resolveTheme("system", "light")).toBe("light");
  });

  it("given system preference and unknown system > then defaults to light", () => {
    expect(resolveTheme("system", null)).toBe("light");
  });
});
