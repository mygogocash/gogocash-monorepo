import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/**
 * The empty withdrawal-methods illustration, traced from the owner's
 * GoGoCash_Empty_Withdraw_Method_Illustration.svg (2026-08-12).
 *
 * Light keeps every grey from the file. Dark lifts them, because the file was
 * drawn for a white page: its greys sit at ~2:1 there and would be all but
 * invisible on the dark card. The owner picked "lighten the strokes in dark",
 * so the dark value is chosen to land at the SAME contrast against its own
 * surface rather than to look arbitrarily brighter.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(
  path.resolve(testDir, "../components/WithdrawMethodEmptyIllustration.tsx"),
  "utf8",
);

const FILE_GREYS = ["#b9b9b9", "#b7b7b7", "#b6b6b6", "#b4b4b4", "#b3b3b3"] as const;
const DARK_STROKE = "#4A5250";

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("empty-state illustration — the owner's drawing, verbatim in light", () => {
  it("keeps every grey from the file", () => {
    for (const grey of FILE_GREYS) {
      expect(source, `${grey} missing`).toContain(`"${grey}"`);
    }
  });

  it("keeps the drawing's own shapes, not a redrawn approximation", () => {
    // A sample from each group. If the art is re-traced these change.
    expect(source).toContain("M474 526c14 21 33 27 66 27h326"); // wallet fold
    expect(source).toContain("M644 454l41-41 41 41"); // arrow head
    expect(source).toContain("translate(956 831) rotate(30)"); // leaning coin
    expect(source).toContain('cx="815"'); // clasp
  });

  it("drops the file's white page rect so the card shows through", () => {
    expect(source).not.toContain("#ffffff");
    expect(source).not.toContain('width="1536"');
  });

  it("crops the viewBox to the art instead of keeping the 1536x1024 canvas", () => {
    // 40 units of margin around the drawing's own bounds. A 10-unit crop was
    // tried first and ran the ground shadow into the bottom edge.
    expect(source).toContain('"111 93 1182 895"');
    expect(source).not.toContain('"0 0 1536 1024"');
  });
});

describe("empty-state illustration — dark lifts the strokes", () => {
  it("routes every stroke through the theme rather than hardcoding one value", () => {
    expect(source).toContain("pickThemed(colors, light, DARK_STROKE)");
    expect(source).toContain(`const DARK_STROKE = "${DARK_STROKE}"`);
  });

  it("lands the dark stroke at the same contrast the file has on white", () => {
    const lightRange = FILE_GREYS.map((grey) => ratio(grey, lightColors.white));
    const darkRatio = ratio(DARK_STROKE, darkColors.card);

    expect(Math.min(...lightRange)).toBeGreaterThan(1.9);
    expect(darkRatio).toBeGreaterThanOrEqual(Math.min(...lightRange));
    expect(darkRatio).toBeLessThanOrEqual(Math.max(...lightRange) + 0.15);
  });

  it("themes the ground shadow too, so it is not a light blob on the dark card", () => {
    expect(source).toContain('pickThemed(colors, "#efefef", "#242A28")');
    expect(ratio("#242A28", darkColors.card)).toBeLessThan(1.25);
  });
});

describe("empty-state illustration — how it is presented", () => {
  it("is decorative: the copy beside it carries the meaning", () => {
    expect(source).toContain("accessibilityElementsHidden");
    expect(source).toContain('importantForAccessibility="no-hide-descendants"');
    expect(source).not.toContain("accessibilityLabel");
  });

  it("keeps its aspect ratio when sized", () => {
    expect(source).toContain("const ASPECT_RATIO = 1182 / 895");
    expect(source).toContain("Math.round(width / ASPECT_RATIO)");
  });
});
