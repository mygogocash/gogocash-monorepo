import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/**
 * The empty withdrawal-methods illustration.
 *
 * Owner reference image, 2026-08-12. The accompanying
 * GoGoCash_Empty_Withdraw_Method_Illustration.svg was traced first and rejected
 * on sight: that file is a rough approximation of the reference rather than a
 * vector of it. Rendered raw and untouched it reproduces exactly what the owner
 * saw on screen — a floating coin drawn as offset ovals that reads as a
 * scribble, a clasp inside the wallet body instead of on its edge, and a coin
 * stack tangled into the leaning coin.
 *
 * The geometry is therefore authored against the picture. The file's palette and
 * decoration positions are kept, so the colour and theming assertions below are
 * unchanged from the traced version.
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

describe("empty-state illustration — the shapes the reference shows", () => {
  it("draws the floating coin as a face, a rim and a back-edge crescent", () => {
    expect(source).toContain('<Circle cx="713" cy="296" r="118" />'); // face
    expect(source).toContain('<Circle cx="713" cy="296" r="89" />'); // rim
    expect(source).toContain('d="M781 187A118 118 0 0 1 781 405"'); // back edge
  });

  it("puts the clasp on the wallet's right edge, protruding past it", () => {
    // Body spans x 502..939; the clasp runs to 949, so it breaks the edge.
    expect(source).toContain('width="437" x="502"');
    expect(source).toContain('width="151" x="798"');
    const bodyRight = 502 + 437;
    const claspRight = 798 + 151;
    expect(claspRight).toBeGreaterThan(bodyRight);
  });

  it("gives the wallet its fold line", () => {
    expect(source).toContain('d="M508 556c8 12 22 18 42 18h335"');
  });

  it("draws the stack as three discs with a flat top and a capped base", () => {
    expect(source).toContain('<Ellipse cx="826" cy="790" rx="95" ry="32" />');
    for (const seam of [828, 866, 904]) {
      expect(source, `seam at ${seam} missing`).toContain(`d="M731 ${seam}a95 32 0 0 0 190 0"`);
    }
  });

  it("leans the loose coin to the right of the stack, not through it", () => {
    expect(source).toContain('transform="translate(986 833) rotate(20)"');
    expect(source).toContain('<Ellipse cx="0" cy="0" rx="64" ry="98" />');
    expect(source).toContain('<Ellipse cx="0" cy="0" rx="44" ry="74" />');
  });

  it("keeps the arrow clear of the coin above it", () => {
    // Coin's lowest point is 296 + 118 = 414; the arrow tip stops at 436.
    expect(source).toContain('d="M719 529V436"');
    expect(296 + 118).toBeLessThan(436);
  });
});

describe("empty-state illustration — the source file's faults must not return", () => {
  it("does not reinstate the file's offset-oval coin", () => {
    // Two rx103/ry113 ovals 28 units apart, plus two stray connecting arcs.
    expect(source).not.toContain('rx="103" ry="113"');
    expect(source).not.toContain("M728 148c32 7 49 20 66 36");
    expect(source).not.toContain("M727 354c30-8 51-21 67-41");
  });

  it("does not reinstate the file's wallet, whose clasp sat inside the body", () => {
    expect(source).not.toContain("M802 627h104c12 0 21 9 21 21v77");
    expect(source).not.toContain("M474 526c14 21 33 27 66 27h326");
  });

  it("does not reinstate the file's tangled stack and coin", () => {
    expect(source).not.toContain("M691 865c0-17 42-31 94-31s94 14 94 31");
    expect(source).not.toContain("translate(956 831) rotate(30)");
  });
});

describe("empty-state illustration — palette and canvas", () => {
  it("keeps the reference palette's five greys", () => {
    for (const grey of FILE_GREYS) {
      expect(source, `${grey} missing`).toContain(`"${grey}"`);
    }
  });

  it("has no white page rect, so the card shows through", () => {
    expect(source).not.toContain("#ffffff");
    expect(source).not.toContain('width="1536"');
  });

  it("crops the viewBox to the art plus a margin", () => {
    expect(source).toContain('"162 133 1109 848"');
    expect(source).not.toContain('"0 0 1536 1024"');
  });
});

describe("empty-state illustration — dark lifts the strokes", () => {
  it("routes every stroke through the theme rather than hardcoding one value", () => {
    expect(source).toContain("pickThemed(colors, light, DARK_STROKE)");
    expect(source).toContain(`const DARK_STROKE = "${DARK_STROKE}"`);
  });

  it("lands the dark stroke at the same contrast the greys have on white", () => {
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
    expect(source).toContain("const ASPECT_RATIO = 1109 / 848");
    expect(source).toContain("Math.round(width / ASPECT_RATIO)");
  });
});
