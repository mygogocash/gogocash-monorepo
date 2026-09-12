import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { elevationCss, type ElevationLevel } from "@mobile/theme/elevation";
import {
  readSpendSources,
  scanSpendFigures,
  styleBlocks,
  SPEND_STYLE_SHEETS,
} from "../test-support/spendFigureStyles";

/*
 * GoGoSpend had two depths — flat bordered blocks, and one gradient-washed
 * panel — so nothing on any of the three tabs was ever in front of anything.
 * theme/elevation.ts shipped the four-level ladder in piece 1 with no
 * consumer at all; this is what holds the consumers to it.
 *
 * These are SOURCE pins, for the reason spend-uiux-round.test.ts already
 * states about the amount field: happy-dom has no font metrics and
 * react-native-web paints no shadow under it, so NO mounted test can see a
 * shadow. What a test can hold is that the screens read their depth from the
 * one ladder instead of hand-tuned numbers, that the level named is one that
 * actually draws something, and that no figure ever gets any.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const sources = readSpendSources(mobileRoot);
const spendStyles = sources["src/spend/spendStyles.ts"];
const scan = scanSpendFigures(sources);

/** The level a style block names, e.g. `floating` from `elevationCss(colors, "floating")`. */
function levelOf(styles: string, name: string): ElevationLevel {
  const match = /elevationCss\(colors, "(\w+)"\)/.exec(
    styleBlocks(styles).get(name) ?? "",
  );
  if (!match) throw new Error(`${name} reads no level from the elevation ladder`);
  return match[1] as ElevationLevel;
}

describe("the add button is the one floating surface on the overview", () => {
  /*
   * Seen on the iPhone 17 Pro simulator: the FAB is absolute over a scrolling
   * list of cards (CustomerSpendScreen.tsx:1565) with nothing but its own
   * primary fill to say it is in front. Over a pale card in light theme the
   * edge disappears entirely.
   */
  it("gives addFab the ladder's top level, not a hand-rolled shadow", () => {
    expect(styleBlocks(spendStyles).get("addFab")).toContain(
      'boxShadow: elevationCss(colors, "floating")',
    );
  });

  it("names a level that actually draws a shadow in both themes", () => {
    const level = levelOf(spendStyles, "addFab");
    for (const colors of [lightColors, darkColors]) {
      expect(elevationCss(colors, level)).not.toBe("none");
    }
  });
});

/*
 * The non-negotiable rule, extended from colour to depth. A drop shadow
 * under a baht total makes it a badge; the figures stay flat text on a
 * surface that is lifted around them.
 *
 * The subjects are DERIVED (scanSpendFigures), not a hand-kept list — the
 * list this replaced was exactly the kind of thing that goes stale, per
 * spendFigureStyles.ts's own history. Two of the four scanned sheets
 * (CustomerSpendImportScreen.tsx, spendSharedControlStyles.ts) legitimately
 * derive an EMPTY figure scan, so the floor below is pinned on the total
 * across every sheet, not on any one sheet's count: spend-figures-stay-
 * monochrome.test.ts already found more than 15 figures across more than one
 * sheet with this exact scan, so a derivation that quietly matched zero here
 * would be a regression in the scanner, not a passing guard.
 *
 * A container/panel style — `addPanel` in spendStyles.ts, say — is a
 * SURFACE, not a figure, so it never enters this derivation: it is not
 * applied to a rendered baht amount, does not declare tabular digits, and no
 * other sheet declares a style by that name (D1/D2/D3 all miss it). That
 * means `addPanel`'s existing deprecated per-prop shadow
 * (`elevation`/`shadowColor`/`shadowOffset`/`shadowOpacity`/`shadowRadius`)
 * is invisible to this guard, deliberately — it is Task 15's ("one shadow
 * API in the spend stylesheet") to fix, not a hole in this one.
 */
const everyFigure = [...scan].flatMap(([sheet, found]) =>
  [...found.all].sort().map((name) => [sheet, name] as const),
);

describe("depth attaches to surfaces, never to a figure", () => {
  it("has figures to check, across more than one sheet", () => {
    expect(everyFigure.length).toBeGreaterThan(15);
    expect(new Set(everyFigure.map(([sheet]) => sheet)).size).toBeGreaterThan(1);
    // Every sheet the scanner knows about is represented in `sources`.
    for (const sheet of SPEND_STYLE_SHEETS) {
      expect(sources[sheet]).toBeDefined();
    }
  });

  it.each(everyFigure)("%s / %s carries no shadow of any kind", (sheet, name) => {
    const body = styleBlocks(sources[sheet]).get(name)!;
    expect(body).not.toContain("boxShadow");
    expect(body).not.toContain("elevationCss");
    expect(body).not.toMatch(/\bshadow(Color|Offset|Opacity|Radius):/);
    expect(body).not.toMatch(/^\s*elevation: \d/m);
  });
});
