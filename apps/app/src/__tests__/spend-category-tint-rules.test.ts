import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SPEND_CATEGORY_HUES } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  contrastAgainst,
  luminanceOf,
  parseHex,
} from "@mobile/spend/colourDarkening";
import {
  CATEGORY_HUES_IN_USE,
  spendCategoryLine,
} from "@mobile/spend/spendCategoryLine";
import { spendCategoryPaint } from "@mobile/spend/spendCategoryPaint";

import { stripJsComments, styleProps } from "../test-support/jsxSource";

/*
 * Two rules about a category tint, both of them measured rather than felt.
 *
 * WHAT A TINT IS. A surface, not a filter and not a rounding error on the card.
 * The module's own doc refuses to thin the dark tint down to "the card with a
 * rounding error"; these bounds are that refusal, stated as numbers, plus its
 * mirror — the tint must stay quiet enough that a page of them does not shout
 * over the amounts they sit beside.
 *
 * WHERE A TINT MAY NOT GO. Behind anything drawing a `spendCategoryLine`
 * border. That border was tuned in PR #2634 to clear 3:1 against the CARD; put a
 * tint under it and the surface gets darker while the border does not, so the
 * ratio falls straight through the bar. Measured below.
 *
 * COMPUTED, NOT RENDERED. happy-dom has no font metrics and paints no shadow,
 * so nothing mounted in this suite could ever prove a contrast ratio as it
 * will actually look on a device. Every ratio below is computed straight from
 * the colour modules' own arithmetic — `contrastAgainst`/`luminanceOf` on the
 * hex a module actually emits — which is the only honest measurement this
 * environment can make.
 */
const EVERY_HUE = [
  ...new Set([...CATEGORY_HUES_IN_USE, ...SPEND_CATEGORY_HUES]),
];

/** The two cards a spend row sits on. `theme/colorPalettes.ts` `.card`. */
const LIGHT_CARD = "#FFFFFF";
const DARK_CARD = "#1A1F1D";

/** WCAG 1.4.11 — the bar `panelLine`, `controlLine` and the chip border hold. */
const UI_MINIMUM = 3.05;

/**
 * A tint under this is the card with a rounding error; over it, a colour block.
 * The measured spread across all thirteen hues is 1.0428 (#D6EE8A on white) to
 * 1.1734 (#4E93D9 on white); the dark card's own high end is a separate figure,
 * 1.1517 (#D6EE8A on the dark card), so both ends have room in both themes.
 */
const TINT_VISIBLE = 1.04;
const TINT_QUIET = 1.2;

function ratio(colour: string, surface: string): number {
  const left = parseHex(colour);
  const right = parseHex(surface);
  if (!left || !right) throw new Error(`unparseable: ${colour} / ${surface}`);
  return contrastAgainst(left, luminanceOf(right));
}

describe("both hue lists actually get measured", () => {
  it("covers all thirteen shipped hues", () => {
    // A guard on the guards below: if either palette shrank, `it.each` would
    // just run fewer cases and still show green. Thirteen is the union of the
    // eight built-in `CATEGORY_HUES_IN_USE` and the twelve custom
    // `SPEND_CATEGORY_HUES`, with seven overlapping.
    expect(EVERY_HUE.length).toBe(13);
  });
});

describe("a tint is a surface", () => {
  it.each(EVERY_HUE)("%s tints to a visible, quiet surface in both themes", (hue) => {
    for (const [isDark, card] of [
      [false, LIGHT_CARD],
      [true, DARK_CARD],
    ] as const) {
      const { tint } = spendCategoryPaint(hue, isDark);
      expect(tint).not.toBe(card);
      const against = ratio(tint, card);
      expect(against).toBeGreaterThanOrEqual(TINT_VISIBLE);
      expect(against).toBeLessThanOrEqual(TINT_QUIET);
    }
  });
});

describe("a tint never goes behind the line", () => {
  it.each(EVERY_HUE)("%s: its border loses 3:1 on a tint, on the light card", (hue) => {
    /*
     * The arithmetic, not a taste call. `spendCategoryLine` darkens the hue
     * until it clears 3.05 against a surface of luminance 1.0. A 0.15-weight
     * tint is strictly darker than white, so the numerator drops while the
     * border stays put and the ratio falls below the bar it was tuned to.
     * Measured: 2.6912 (#F2857E) to 2.9411 (#D6EE8A).
     */
    const border = spendCategoryLine(hue, false);
    const { tint } = spendCategoryPaint(hue, false);
    expect(ratio(border, tint)).toBeLessThan(UI_MINIMUM);
    // And the same border against the bare card is fine — so the tint is the
    // thing that broke it, not the border.
    expect(ratio(border, LIGHT_CARD)).toBeGreaterThanOrEqual(UI_MINIMUM);
  });

  it.each(EVERY_HUE)("%s: the dark theme survives it, which is not a licence", (hue) => {
    /*
     * Recorded so nobody re-derives it and concludes the rule is paranoia. On
     * #1A1F1D a 0.06-weight tint is a few RGB units off the card, so the border
     * still clears — 4.3961 to 4.7557. A rule that holds in one theme is not a
     * rule, and the light measurement above is the one that decides.
     */
    const border = spendCategoryLine(hue, true);
    const { tint } = spendCategoryPaint(hue, true);
    expect(ratio(border, tint)).toBeGreaterThanOrEqual(UI_MINIMUM);
  });
});

const testDir = path.dirname(fileURLToPath(import.meta.url));
const screensDir = path.resolve(testDir, "..", "screens");
/*
 * Per screen: a pressed-form control that has to be among the scanned style
 * props, and how many tints the scan must at least reach, so a scan that stops
 * reaching them is a red test. Both screens draw the line once, on a category
 * chip; only the records page draws a tint, on the row tile.
 */
const SPEND_SCREENS = {
  "CustomerSpendScreen.tsx": {
    subject: /\bstyles\.summaryBody\b/,
    minTints: 0,
  },
  "CustomerSpendAllScreen.tsx": { subject: /\bstyles\.row\b/, minTints: 1 },
} as const;

describe("no element takes both a line and a tint", () => {
  it.each(Object.entries(SPEND_SCREENS))(
    "%s never pairs them in one style prop",
    (file, { subject, minTints }) => {
      const source = fs.readFileSync(path.join(screensDir, file), "utf8");
      /*
       * Every `style={...}` in any form (#2666). This was a regex for the
       * array form alone, `style={[...]}`, and it silently lost seven Records
       * subjects — `styles.row` among them, the one element someone would
       * plausibly tint — the day they took the pressed form,
       * `style={({ pressed }) => [...]}`.
       */
      const props = styleProps(source);

      // The scan reached every style prop on the screen, whatever its form:
      // a brace miscount would swallow the ones after it and drop this count.
      expect(props.length).toBeGreaterThan(0);
      expect(props).toHaveLength(
        stripJsComments(source).match(/(?<![\w$])style=\{/g)?.length ?? 0,
      );
      expect(props.some((prop) => subject.test(prop))).toBe(true);
      // And it still finds the elements this rule is about.
      expect(
        props.filter((prop) => prop.includes("spendCategoryLine(")),
      ).toHaveLength(1);
      expect(
        props.filter((prop) => prop.includes("spendCategoryPaint(")).length,
      ).toBeGreaterThanOrEqual(minTints);

      for (const prop of props) {
        const bordered = prop.includes("spendCategoryLine(");
        const tinted = prop.includes("spendCategoryPaint(");
        expect(bordered && tinted, prop).toBe(false);
      }
    },
  );
});
