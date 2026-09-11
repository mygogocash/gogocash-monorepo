import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/*
 * Founder call 2026-08-14: the selected period chip ("This round") gets a WHITE label.
 *
 * White on the chip's old fill — primaryDark #00AA80 — is 2.97:1. The label is 13pt
 * semibold, which WCAG counts as normal text and holds to 4.5:1, so white alone would have
 * shipped a chip that is hard to read in daylight. The fill therefore deepens one step to
 * the brand's own dark green (`accent` #005D46), where white lands at 7.91:1.
 *
 * Same colour family, same shape, same everything else — only dark enough to carry the
 * label the founder asked for.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const source = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerQuestScreen.tsx"),
  "utf8",
);

function relativeLuminance(hex: string): number {
  const normalized = hex.replace("#", "");
  const channels = [0, 2, 4]
    .map((index) => parseInt(normalized.slice(index, index + 2), 16) / 255)
    .map((value) =>
      value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(first: string, second: string): number {
  const [lighter, darker] = [
    relativeLuminance(first),
    relativeLuminance(second),
  ].sort((left, right) => right - left);
  return (lighter + 0.05) / (darker + 0.05);
}

function styleBody(name: string): string {
  const match = source.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`style "${name}" not found`);
  return match[2];
}

/** 13pt semibold is NORMAL text under WCAG — the large-text 3:1 relaxation does not apply. */
const AA_NORMAL_TEXT = 4.5;

/*
 * BRAND ALIGNMENT, 2026-09-12 — supersedes the split recorded above.
 *
 * This file used to guard a per-theme split: light deepened the selected chip to `accent`
 * so white sat on it at 7.91:1, and dark kept a near-black label because no dark-palette
 * green carries white. The founder has since asked for ONE brand-green button across the
 * app, so the chip is `colors.primary` + `colors.onPrimary` in BOTH themes.
 *
 * The label-token rule moved to `on-primary-label`, which now lists
 * `historyChipTextActive`. What stays here: the fill is the brand token, the border tracks
 * it, and the contrast cost of that choice is recorded rather than hidden.
 */
describe("Quest period chip — one brand green, both themes", () => {
  it("the selected chip is filled with the brand token, border tracking fill", () => {
    const active = styleBody("historyChipActive");
    expect(active).toContain("backgroundColor: colors.primary");
    expect(active).toContain("borderColor: colors.primary");
    // A leftover edge in the old accent would ring the chip and read as a rendering fault.
    expect(active).not.toContain("colors.accent");
  });

  it("records what the brand green costs, rather than pretending it clears AA", () => {
    /*
     * A FACT about the chosen pair, not a threshold — the same shape `on-primary-label`
     * uses. White on #00CC99 is 2.08:1, under the 4.5:1 normal-text bar. If the brand green
     * is ever retuned this figure moves and the assertion fails, which is the moment to
     * re-ask the question rather than quietly inherit the old answer.
     */
    for (const colors of [lightColors, darkColors]) {
      expect(contrast(colors.onPrimary, colors.primary)).toBeCloseTo(2.08, 1);
    }
  });

  it("the deeper green it replaced would have carried white", () => {
    // Kept so the cost stays visible, and reversible in one line.
    expect(
      contrast(lightColors.white, lightColors.accent),
    ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });
});
