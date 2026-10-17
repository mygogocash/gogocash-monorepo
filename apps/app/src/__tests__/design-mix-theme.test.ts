import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "followPhoneTheme";
  (globalThis as { __DEV__?: boolean }).__DEV__ = true;
});

import { DEFAULT_THEME_PREFERENCE, parseThemePreference } from "@mobile/theme/themePreference";

describe("local design mix: light/dark follows the phone, like the live app", () => {
  it("parseThemePreference > given no stored choice and the mix piece on > then the app follows the phone", () => {
    // Owner, 2026-10-07: the live app (26 Sep) followed the phone's setting;
    // the v2 work (#2843) made it always light.
    expect(DEFAULT_THEME_PREFERENCE).toBe("system");
    expect(parseThemePreference(undefined)).toBe("system");
  });
});
