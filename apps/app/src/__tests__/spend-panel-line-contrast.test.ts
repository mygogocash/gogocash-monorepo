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
 * `panelLine` is the replacement. The owner was shown three strengths on an
 * artifact and picked B, the one that clears 3:1 without the outlines starting
 * to compete with the Save button. #2523 put the money in/out track on the
 * same line so it is not the one leftover hairline in the panel.
 *
 * Deliberately NOT changed: the panel's own outer border, the calendar card,
 * and decorative card/list hairlines. Field outlines elsewhere use
 * `controlLine` (#2524 Option 3), not this token.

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

/*
 * The screen's markup and its stylesheet now live in two files — the styles
 * moved to `spend/spendStyles.ts` when the 2,549-line screen was split. These
 * assertions are about the spend screen as a whole, so they read both. Nothing
 * about what they assert changed; only where the source sits.
 */
const screen = [
  read("src/screens/CustomerSpendScreen.tsx"),
  read("src/spend/spendStyles.ts"),
].join("\n");
const picker = read("src/components/SpendDatePicker.tsx");

function mix(first: string, second: string, amount: number): string {
  const channels = [0, 2, 4].map((index) => {
    const from = parseInt(first.replace("#", "").slice(index, index + 2), 16);
    const to = parseInt(second.replace("#", "").slice(index, index + 2), 16);
    return Math.round(from + (to - from) * amount);
  });
  return `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The wash a given fraction down the panel — its stops are 0, 0.62 and 1.
 *
 * Sampling beats taking the darkest stop. The panel's top band only exists in
 * the first few percent. `panelLine` against that stop is ~2.7:1 / ~2.9:1 —
 * better than `border`, still under 3:1. Testing against it would force the
 * token brighter than the owner allowed (they rejected the step that competes
 * with Save). The 3:1 pin stays on the band the four pointed-at controls
 * actually occupy; the switch uses the same token for family, not a new one.
 */
function washAt(fraction: number, theme: "dark" | "light"): string {
  const wash = spendPanelGradient(theme);
  return fraction <= 0.62
    ? mix(wash.from, wash.mid, fraction / 0.62)
    : mix(wash.mid, wash.to, (fraction - 0.62) / 0.38);
}

/*
 * Where the four live, read off the rendered panel: the date field is the
 * highest at about a quarter down, the note field the lowest at about
 * four-fifths. A margin either side covers the panel growing and shrinking as
 * the category chips wrap.
 */
const HIGHEST_LINE = 0.2;
const LOWEST_LINE = 0.85;

describe("panelLine — a line that survives the add panel's wash", () => {
  it.each(["dark", "light"] as const)(
    "%s > then the line reads everywhere a panel control can sit",
    (theme) => {
      const line =
        theme === "dark" ? darkColors.panelLine : lightColors.panelLine;
      for (let at = HIGHEST_LINE; at <= LOWEST_LINE; at += 0.05) {
        expect(
          contrast(line, washAt(at, theme)),
          `${theme} at ${at.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(VISIBLE_EDGE);
      }
    },
  );

  it("given the greys it replaced > then neither of them could have done this", () => {
    // The reason the token exists rather than a nudge to the old ones.
    for (const [colors, theme] of [
      [darkColors, "dark"],
      [lightColors, "light"],
    ] as const) {
      for (const grey of [colors.border, colors.borderStrong]) {
        expect(
          contrast(grey, washAt(HIGHEST_LINE, theme)),
          grey,
        ).toBeLessThan(VISIBLE_EDGE);
      }
    }
  });

  it("given the owner's fade > then it is a nudge, not a return to invisible", () => {
    /*
     * Owner call 2026-09-07: "make all 4 fade down about 10%", once the lines
     * worked and read louder than the rest of the panel. Dark took the full
     * 10%; light took 4%, which is as far as it goes while still clearing the
     * bar behind the highest of the four. Pinned so a later tidy walks it
     * neither way.
     */
    for (const [colors, theme] of [
      [darkColors, "dark"],
      [lightColors, "light"],
    ] as const) {
      expect(
        contrast(colors.panelLine, washAt(HIGHEST_LINE, theme)),
        theme,
      ).toBeLessThan(3.6);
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

  it("given the money in/out switch > then its track is the same line (#2523)", () => {
    expect(styleBody(screen, "segment")).toContain(
      "borderColor: colors.panelLine",
    );
    expect(styleBody(screen, "segment")).not.toContain(
      "borderColor: colors.border",
    );
  });
});

describe("What the owner did NOT ask to change", () => {
  it("given the panel's own edge > then it is left exactly as it was", () => {
    expect(styleBody(screen, "addPanel")).toContain(
      'borderColor: pickThemed(colors, colors.borderStrong, "#34544A")',
    );
  });

  it("given the calendar card > then it is not wearing the panel's line either", () => {
    /*
     * The calendar became a card floating over the screen later the same day,
     * and its edge is the brand green it shares with the open field. What this
     * still guards is the point of the whole describe: `panelLine` belongs to
     * the panel controls that sit on the wash, and this card does not sit on
     * the panel's wash at all.
     */
    expect(styleBody(picker, "card")).not.toContain("panelLine");
    expect(styleBody(picker, "card")).toContain("colors.primary");
  });
});
