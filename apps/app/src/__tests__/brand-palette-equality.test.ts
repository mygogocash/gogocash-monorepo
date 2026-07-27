import { describe, expect, it } from "vitest";

import { getBrandColorsForTheme } from "@gogocash/brand-shell";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

const SHARED_HEX_KEYS = [
  "background",
  "border",
  "borderStrong",
  "card",
  "field",
  "fieldMuted",
  "ink",
  "muted",
  "link",
  "primary",
  "primaryDark",
  "primarySoft",
  "accent",
  "accentSoft",
  "textSoft",
  "warningSoft",
  "danger",
  "white",
] as const;

describe("brand-shell ↔ apps/app palette equality", () => {
  it("shared hex keys > given light palette > then brand-shell matches apps/app per key", () => {
    const brand = getBrandColorsForTheme("light");
    for (const key of SHARED_HEX_KEYS) {
      expect(brand[key], key).toBe(lightColors[key]);
    }
  });

  it("shared hex keys > given dark palette > then brand-shell matches apps/app per key", () => {
    const brand = getBrandColorsForTheme("dark");
    for (const key of SHARED_HEX_KEYS) {
      expect(brand[key], key).toBe(darkColors[key]);
    }
  });
});
