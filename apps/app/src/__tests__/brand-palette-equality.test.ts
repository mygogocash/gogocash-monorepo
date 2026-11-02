import { getBrandColorsForTheme } from "@gogocash/brand-shell";
import { describe, expect, it, vi } from "vitest";

import {
  darkColors,
  getColorsForTheme,
  lightColors,
  type ThemeColors,
} from "@mobile/theme/colorPalettes";

type BrandShell = typeof import("@gogocash/brand-shell");
type Theme = "light" | "dark";

/*
 * brand-shell is the only source of the colours it shares with the app palette
 * (#3347). colorPalettes.ts reads them through getBrandColorsForTheme, so this
 * test swaps every colour that function hands out for a marker naming its
 * theme and key, then loads the palettes. A shared key read from brand-shell
 * comes back as its marker. A key typed in colorPalettes.ts comes back as a hex
 * value and fails, even when the hex is right: the copy that the old
 * value-for-value equality check could not see.
 *
 * The shared keys are not listed here. They are the keys getBrandColorsForTheme
 * returns, so a colour added to brand-shell joins the check on its own.
 */
const { marker } = vi.hoisted(() => ({
  marker: (theme: string, key: string) => `brand-shell:${theme}:${key}`,
}));

vi.mock("@gogocash/brand-shell", async (importOriginal) => {
  const actual = await importOriginal<BrandShell>();
  return {
    ...actual,
    getBrandColorsForTheme: (theme: Theme) =>
      Object.fromEntries(
        Object.keys(actual.getBrandColorsForTheme(theme)).map((key) => [
          key,
          marker(theme, key),
        ]),
      ),
  };
});

async function sharedKeys(theme: Theme): Promise<string[]> {
  const actual = await vi.importActual<BrandShell>("@gogocash/brand-shell");
  return Object.keys(actual.getBrandColorsForTheme(theme)).sort();
}

const palettes: Record<Theme, ThemeColors> = {
  light: lightColors,
  dark: darkColors,
};

describe("brand-shell is the only source of the app palette's shared colours", () => {
  it("shared keys > given brand-shell's light and dark colours > then both name the same 18 keys, all in the app palette", async () => {
    const light = await sharedKeys("light");
    // Pinned so that a key dropped from brand-shell, which would let a local
    // copy of it escape the check below, fails here instead.
    expect(light).toHaveLength(18);
    expect(await sharedKeys("dark")).toEqual(light);
    for (const key of light) {
      expect(lightColors, key).toHaveProperty(key);
      expect(darkColors, key).toHaveProperty(key);
    }
  });

  it.each(["light", "dark"] as const)(
    "shared keys > given the %s palette > then each one is read from brand-shell, none typed in colorPalettes.ts",
    async (theme) => {
      const palette: Readonly<Record<string, unknown>> = palettes[theme];
      const notFromBrandShell = (await sharedKeys(theme)).filter(
        (key) => palette[key] !== marker(theme, key),
      );
      // Each key listed does not read its own brand-shell colour: it is typed
      // in colorPalettes.ts, or read from the other theme or another key.
      // Change shared colours in packages/brand-shell/src/tokens.ts.
      expect(notFromBrandShell).toEqual([]);
    },
  );

  it.each(["light", "dark"] as const)(
    "shared keys > given the %s theme > then getColorsForTheme hands out the brand-shell colour for each one",
    async (theme) => {
      // ThemeProvider takes its palette from getColorsForTheme, so the check
      // reads through it rather than the exported objects above.
      const resolved: Readonly<Record<string, unknown>> =
        getColorsForTheme(theme);
      const brand: Readonly<Record<string, unknown>> =
        getBrandColorsForTheme(theme);
      const mismatched = (await sharedKeys(theme)).filter(
        (key) => resolved[key] !== brand[key],
      );
      expect(mismatched).toEqual([]);
    },
  );
});
