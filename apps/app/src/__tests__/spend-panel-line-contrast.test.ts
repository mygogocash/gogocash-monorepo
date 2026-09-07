import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { spendPanelGradient } from "@mobile/spend/spendFrontPage";
import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/*
 * Owner call 2026-09-07: the lines in the add panel look invisible.
 *
 * They were. `border` and `borderStrong` were chosen against the app's flat
 * card; the add panel is the only surface with a green wash behind it, and on
 * that wash the four controls the owner pointed at measured between 1.16 and
 * 1.67 — against the 3:1 a visible boundary needs.
 *
 * `panelLine` is the replacement, and it is for those four only. The owner was
 * shown three strengths on an artifact and picked B, the one that clears 3:1
 * without the outlines starting to compete with the Save button.
 *
 * Deliberately NOT changed: the panel's own outer border, the money in/out
 * segment, the calendar card, and every hairline outside this panel. The same
 * two greys draw those, and lifting them app-wide is the owner's separate call.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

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

function styleBody(source: string, name: string): string {
  const match = source.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`style "${name}" not found`);
  return match[2];
}

/** A boundary that has to be seen — WCAG 1.4.11 non-text contrast. */
const VISIBLE_EDGE = 3;

const screen = read("src/screens/CustomerSpendScreen.tsx");
const picker = read("src/components/SpendDatePicker.tsx");

/** Every stop of the wash, because one line can cross more than one. */
function washBands(theme: "dark" | "light"): string[] {
  const wash = spendPanelGradient(theme);
  return [wash.from, wash.mid, wash.to];
}

describe("panelLine — a line that survives the add panel's wash", () => {
  it("given the dark wash > then the line reads against every band of it", () => {
    for (const band of washBands("dark")) {
      expect(
        contrast(darkColors.panelLine, band),
        band,
      ).toBeGreaterThanOrEqual(VISIBLE_EDGE);
    }
  });

  it("given the light wash > then the line reads against every band of it", () => {
    for (const band of washBands("light")) {
      expect(
        contrast(lightColors.panelLine, band),
        band,
      ).toBeGreaterThanOrEqual(VISIBLE_EDGE);
    }
  });

  it("given the greys it replaced > then neither of them could have done this", () => {
    // The reason the token exists rather than a nudge to the old ones.
    for (const [colors, theme] of [
      [darkColors, "dark"],
      [lightColors, "light"],
    ] as const) {
      for (const grey of [colors.border, colors.borderStrong]) {
        for (const band of washBands(theme)) {
          expect(contrast(grey, band), `${grey} on ${band}`).toBeLessThan(
            VISIBLE_EDGE,
          );
        }
      }
    }
  });

  it("given the owner's pick > then it is B, not the heavier C", () => {
    // C measured 4.5 and started competing with Save. Pinned so a later tidy
    // does not quietly walk it up.
    for (const [colors, theme] of [
      [darkColors, "dark"],
      [lightColors, "light"],
    ] as const) {
      expect(contrast(colors.panelLine, washBands(theme)[0])).toBeLessThan(4);
    }
  });
});

describe("The four lines the owner pointed at", () => {
  it("given the date field > then its outline is the new line", () => {
    expect(styleBody(picker, "field")).toContain("colors.panelLine");
  });

  it("given the note field > then its outline is the new line", () => {
    expect(styleBody(screen, "input")).toContain("colors.panelLine");
  });

  it("given the amount > then the rule under it is the new line", () => {
    expect(styleBody(screen, "amountRow")).toContain(
      "borderBottomColor: colors.panelLine",
    );
  });

  it("given the camera button > then its ring is the new line", () => {
    expect(styleBody(screen, "cameraButton")).toContain("colors.panelLine");
  });
});

describe("What the owner did NOT ask to change", () => {
  it("given the panel's own edge > then it is left exactly as it was", () => {
    expect(styleBody(screen, "addPanel")).toContain(
      'borderColor: pickThemed(colors, colors.borderStrong, "#34544A")',
    );
  });

  it("given the calendar card > then its edge is left alone too", () => {
    expect(styleBody(picker, "sheet")).toContain("colors.borderStrong");
    expect(styleBody(picker, "sheet")).not.toContain("panelLine");
  });
});
