import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX once, at import, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "thaiSystemFont";
  (globalThis as { __DEV__?: boolean }).__DEV__ = true;
});

import { resolveUiFontFamily } from "@mobile/theme/uiFontFamily";

describe("local design mix: Thai in the device's built-in font", () => {
  it("resolveUiFontFamily > given Thai and the mix piece on > then Thai text uses the device font", () => {
    // "System" is React Native's name for the device font; react-native-web expands
    // it to the same stack the new design's unstyled text falls back to.
    expect(resolveUiFontFamily("th")).toBe("System");
  });

  it("resolveUiFontFamily > given English and the mix piece on > then English keeps DM Sans with no Anuphan", () => {
    const latin = resolveUiFontFamily("en");
    expect(latin.startsWith('"DM Sans"')).toBe(true);
    expect(latin).not.toContain("Anuphan");
  });
});
