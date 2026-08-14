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

describe("Quest period chip — the selected one carries a white label", () => {
  it("light > the label is white, on the deeper brand green that can carry it", () => {
    expect(styleBody("historyChipTextActive")).toContain(
      "pickThemed(colors, colors.white",
    );
    const active = styleBody("historyChipActive");
    // Border tracks the fill; a leftover edge in the old colour would ring the chip and
    // read as a rendering fault.
    expect(active).toContain("backgroundColor: pickThemed(colors, colors.accent");
    expect(active).toContain("borderColor: pickThemed(colors, colors.accent");
  });

  it("light > white on the selected chip clears AA for normal text", () => {
    expect(
      contrast(lightColors.white, lightColors.accent),
    ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });

  it("light > the fill it replaced could NOT have carried white", () => {
    // The reason this suite exists. If primaryDark ever darkens enough to pass, this fails
    // and the chip may go back to it — the constraint is the RATIO, not the token.
    expect(contrast(lightColors.white, lightColors.primaryDark)).toBeLessThan(
      AA_NORMAL_TEXT,
    );
  });

  /*
   * Dark mode deliberately does not follow the white label.
   *
   * Its greens are the mint family, built to sit ON a dark surface — white on them is
   * ~1.5:1. Applying the founder's light-mode call verbatim would have made the chip
   * unreadable for every dark-mode member, so it keeps its near-black label instead.
   */
  it("dark > keeps the near-black label, because white would be unreadable there", () => {
    expect(styleBody("historyChipTextActive")).toContain("colors.onPrimaryDark");
    expect(
      contrast(darkColors.white, darkColors.primaryDark),
    ).toBeLessThan(AA_NORMAL_TEXT);
  });

  it("dark > the pairing it does use still clears AA", () => {
    expect(
      contrast(darkColors.onPrimaryDark, darkColors.primaryDark),
    ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
  });

  it("unselected chips are untouched", () => {
    // Only the SELECTED chip changed. The rest keep the card fill and ink label, which
    // already pass, and re-tinting them would turn a label change into a redesign.
    expect(styleBody("historyChip")).toContain("backgroundColor: colors.card");
    expect(styleBody("historyChipText")).toContain("color: colors.ink");
  });
});
