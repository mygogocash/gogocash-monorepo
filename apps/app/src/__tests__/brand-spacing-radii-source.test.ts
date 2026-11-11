import { describe, expect, it, vi } from "vitest";

import { radii, spacing } from "@mobile/theme/tokens";

type BrandShell = typeof import("@gogocash/brand-shell");

/*
 * brand-shell is the only source of the spacing and corner radii it shares
 * with the app theme (#3347 slice 2). tokens.ts reads those keys off
 * brandSpacing and brandRadii, so this test swaps every value those objects
 * hand out for a marker naming its group and key, then loads the theme. A
 * shared key read from brand-shell comes back as its marker. A key typed in
 * tokens.ts comes back as a number and fails, even when the number is right.
 *
 * Spacing is not a full copy. brand-shell also has `section` and `shell`,
 * which the app theme has never exported, and the app keeps `homeStackGap`
 * between `sm` and `md`. The key list below is that shape: same keys, same
 * order. Radii match brand-shell key for key, so those keys are read from
 * brandRadii rather than listed here.
 */
const { marker, marked } = vi.hoisted(() => {
  const marker = (group: string, key: string) => `brand-shell:${group}:${key}`;
  const marked = (source: object, group: string) =>
    Object.fromEntries(
      Object.keys(source).map((key) => [key, marker(group, key)]),
    );
  return { marker, marked };
});

vi.mock("@gogocash/brand-shell", async (importOriginal) => {
  const actual = await importOriginal<BrandShell>();
  return {
    ...actual,
    brandSpacing: marked(actual.brandSpacing, "spacing"),
    brandRadii: marked(actual.brandRadii, "radii"),
  };
});

/** App theme spacing, including the one app-only key, in export order. */
const SPACING_KEYS = ["xs", "sm", "homeStackGap", "md", "lg", "xl"] as const;

/** The brand-shell spacing keys the app theme reads. Not `section` or `shell`. */
const SHARED_SPACING_KEYS = ["xs", "sm", "md", "lg", "xl"] as const;

describe("brand-shell is the only source of the app theme's shared spacing and radii", () => {
  it("spacing keys > given the app theme > then the key list and order stay xs, sm, homeStackGap, md, lg, xl", async () => {
    const actual = await vi.importActual<BrandShell>("@gogocash/brand-shell");
    expect(Object.keys(spacing)).toEqual([...SPACING_KEYS]);
    expect(
      SHARED_SPACING_KEYS.filter((key) => key in actual.brandSpacing),
    ).toEqual([...SHARED_SPACING_KEYS]);
    // A spread of brandSpacing would publish section and shell and move
    // homeStackGap. Those keys stay out of the theme.
    for (const key of Object.keys(actual.brandSpacing)) {
      if (!(SHARED_SPACING_KEYS as readonly string[]).includes(key)) {
        expect(spacing).not.toHaveProperty(key);
      }
    }
  });

  it("shared spacing > given brand-shell's spacing > then each shared key is read from it, none typed in tokens.ts", () => {
    // Widen off the numeric token type. The marker is a string, and a key
    // still typed as a number in tokens.ts fails the comparison below.
    const values: Readonly<Record<string, unknown>> = spacing;
    const notFromBrandShell = SHARED_SPACING_KEYS.filter(
      (key) => values[key] !== marker("spacing", key),
    );
    // Each key listed does not read its own brand-shell spacing value: it is
    // typed in tokens.ts, or read from another key. Change shared spacing in
    // packages/brand-shell/src/tokens.ts.
    expect(notFromBrandShell).toEqual([]);
  });

  it("homeStackGap > given the app-only key > then it stays 24 and is not a brand-shell spacing key", async () => {
    const actual = await vi.importActual<BrandShell>("@gogocash/brand-shell");
    expect(actual.brandSpacing).not.toHaveProperty("homeStackGap");
    expect(spacing.homeStackGap).toBe(24);
  });

  it("radii > given brand-shell's radii > then each key is read from it, in brand-shell's order", async () => {
    const actual = await vi.importActual<BrandShell>("@gogocash/brand-shell");
    const keys = Object.keys(actual.brandRadii);
    // Pinned so a key dropped from brand-shell, which would let a local copy
    // of it escape the check below, fails here instead.
    expect(keys).toEqual(["sm", "md", "lg", "xl", "chip"]);
    expect(Object.keys(radii)).toEqual(keys);
    const values: Readonly<Record<string, unknown>> = radii;
    const notFromBrandShell = keys.filter(
      (key) => values[key] !== marker("radii", key),
    );
    // Each key listed does not read its own brand-shell radius. Change shared
    // radii in packages/brand-shell/src/tokens.ts.
    expect(notFromBrandShell).toEqual([]);
  });
});
