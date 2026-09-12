import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { elevationCss, type ElevationLevel } from "@mobile/theme/elevation";
import {
  readSpendSources,
  scanSpendFigures,
  styleBlocks,
  styleBody,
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
// Both already loaded by readSpendSources: they are SPEND_STYLE_SHEETS entries,
// each keeping its own stylesheet rather than importing spendStyles.
const allScreen = sources["src/screens/CustomerSpendAllScreen.tsx"];
const importScreen = sources["src/screens/CustomerSpendImportScreen.tsx"];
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
 * other sheet declares a style by that name (D1/D2/D3 all miss it). Task 15
 * ("one shadow API in the spend stylesheet") converted `addPanel` off the
 * deprecated per-prop form (`elevation`/`shadowColor`/`shadowOffset`/
 * `shadowOpacity`/`shadowRadius`) onto `elevationCss(colors, "floating")`;
 * the "one shadow API" describe block below guards that directly, so this
 * derivation staying figure-only is a scope boundary, not a gap left behind.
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

describe("the add sheet is a material, not a flat card behind a scrim", () => {
  /*
   * The survey called this sheet "lifted only by a scrim". True, and the
   * scrim is the problem: sheetBackdrop was `#00000099` on LIGHT (60% black —
   * heavier than dark's `#00000066`, and no comment ever said why). A drop
   * shadow under a pane resting on 60% black is invisible, and so is a blur,
   * because 60% black leaves nothing behind the pane to blur. So depth alone
   * was never going to fix this surface; the scrim had to come down with it.
   */
  it("gives the sheet the glass fallback colour, not a flat card fill", () => {
    const body = styleBody(spendStyles, "sheet");
    expect(body).toContain("backgroundColor: materialGlass(colors).backgroundColor");
    expect(body).not.toContain("backgroundColor: colors.card");
    // A radius with no clip lets the blur layer paint square corners over it.
    expect(body).toContain('overflow: "hidden"');
  });

  it("lifts the sheet to floating as well", () => {
    expect(styleBody(spendStyles, "sheet")).toContain(
      'boxShadow: elevationCss(colors, "floating")',
    );
    expect(levelOf(spendStyles, "sheet")).toBe("floating");
  });

  it("leaves the scrim light enough for the glass to have something to do", () => {
    /*
     * A `not.toContain` on the two OLD literals (`#00000099` / `#00000066`)
     * would pass for `#000000EE` just as happily as for the real fix — it
     * forbids two specific strings, not the property (low opacity) they
     * happened to violate. This parses the alpha `pickThemed` actually reads
     * and pins a CEILING instead, so any hex string that pushes past it
     * fails, not just the two this task already knows about.
     */
    const body = styleBody(spendStyles, "sheetBackdrop");
    const match = /pickThemed\(colors, "(#[0-9a-fA-F]{8})", "(#[0-9a-fA-F]{8})"\)/.exec(
      body,
    );
    if (!match) {
      throw new Error("sheetBackdrop reads no pickThemed(light, dark) scrim pair");
    }
    const [, light, dark] = match;
    /** The `AA` alpha byte of an `#RRGGBBAA` literal, e.g. 89 for `#00000059`. */
    const alphaOf = (hex: string) => parseInt(hex.slice(-2), 16);
    /*
     * 0x59 (89/255 ≈ 35%) is the alpha THIS TASK shipped for the light
     * scrim — the heavier of the two values below, exactly as `#00000099`
     * was the heavier of the pair it replaced. Any hex string alpha above it
     * is a step back toward the opaque scrim that left nothing behind the
     * sheet for the blur or the `floating` shadow to draw against, no
     * matter which literal produces it.
     */
    const SCRIM_ALPHA_CEILING = 0x59;
    expect(alphaOf(light), `light scrim ${light}`).toBeLessThanOrEqual(
      SCRIM_ALPHA_CEILING,
    );
    expect(alphaOf(dark), `dark scrim ${dark}`).toBeLessThanOrEqual(
      SCRIM_ALPHA_CEILING,
    );
  });

  it("drives web frost with backdrop-filter, not expo-blur's web build", () => {
    /*
     * CustomerMobileBottomNav.tsx:452-459 learned this the hard way:
     * expo-blur's web build ties a ~0.7 darkening scrim to `intensity`, which
     * is heavier than the tint and buries the blur it just produced. Web gets
     * a bare backdrop-filter at materialGlass's own px value instead.
     */
    const body = styleBody(spendStyles, "sheetGlassWeb");
    expect(body).toContain("materialGlass(colors).blurCssPx");
    expect(body).toContain("WebkitBackdropFilter");
    // Style, not the deprecated prop — web-style-deprecation-parity guards it.
    expect(body).toContain('pointerEvents: "none"');
  });
});

describe("one shadow API in the spend stylesheet", () => {
  /*
   * react-native-web 0.21 deprecates the per-prop shadow* form and warns once
   * per prop — the whole point of web-style-deprecation-parity.test.ts. It is
   * also precisely the shape `elevationFor` returns, which is why these
   * screens read `elevationCss` (theme/elevation.ts:132) instead, and why
   * `elevationFor` has no consumer on any of the three tabs.
   *
   * All of `SPEND_STYLE_SHEETS`, not just `spendStyles.ts`: the shared
   * control module and both screens that keep their own stylesheet are each
   * as able to grow a stray shadow* prop as the front page is.
   */
  it.each(SPEND_STYLE_SHEETS)("keeps no per-prop RN shadow anywhere in %s", (sheet) => {
    const source = sources[sheet];
    expect(source).not.toMatch(/\bshadowColor:/);
    expect(source).not.toMatch(/\bshadowOffset:/);
    expect(source).not.toMatch(/\bshadowOpacity:/);
    expect(source).not.toMatch(/\bshadowRadius:/);
    expect(source).not.toMatch(/^\s*elevation: \d/m);
  });

  it("puts the add panel on the same floating rung as the sheet", () => {
    expect(levelOf(spendStyles, "addPanel")).toBe("floating");
  });

  it("leaves historyCard's borrowed banner shadow alone", () => {
    /*
     * Already the right API, and its numbers are FavoriteBrandsHero's — a
     * green-tinted shadow the ladder does not model. Converting it would
     * break a deliberate copy to satisfy a tidiness the rule never asked for.
     */
    expect(styleBody(spendStyles, "historyCard")).toContain(
      'boxShadow: "0 4px 16px rgba(16, 53, 34, 0.10)"',
    );
  });
});

describe("menus read as a layer over the block that opened them", () => {
  /*
   * None of these four float — slipMenu says so in its own comment, and both
   * monthMenus follow their dropdown in the flow. `raised` is still the right
   * level: it is what distinguishes a menu that OPENED from the card it
   * opened inside, which a 1px border on a near-identical fill does not.
   */
  it.each([
    ["slipMenu", () => spendStyles],
    ["monthMenu", () => spendStyles],
  ] as const)("%s on ภาพรวม takes raised", (name, source) => {
    expect(levelOf(source(), name)).toBe("raised");
  });

  it("monthMenu on รายการ takes raised", () => {
    expect(levelOf(allScreen, "monthMenu")).toBe("raised");
  });

  it("selectMenu on เพิ่ม takes raised", () => {
    expect(levelOf(importScreen, "selectMenu")).toBe("raised");
  });

  it("selectMenu also gains the ground its shadow needs", () => {
    /*
     * Survey gap: selectMenu (CustomerSpendImportScreen.tsx) has NO
     * backgroundColor at all — border and overflow only. A shadow around a
     * transparent box draws a halo with the page showing through the middle.
     */
    expect(styleBody(importScreen, "selectMenu")).toContain(
      "backgroundColor: colors.card",
    );
  });
});

describe("resting cards sit on the ladder, nested tiles do not", () => {
  it.each(["card"] as const)("%s on ภาพรวม takes the card level", (name) => {
    expect(levelOf(spendStyles, name)).toBe("card");
  });

  it.each(["filterCard", "card", "addCard"] as const)(
    "%s on รายการ takes the card level",
    (name) => {
      expect(levelOf(allScreen, name)).toBe("card");
    },
  );

  it.each(["offerCard", "card"] as const)(
    "%s on เพิ่ม takes the card level",
    (name) => {
      expect(levelOf(importScreen, name)).toBe("card");
    },
  );

  it("cashbackCard and summaryHeroCard add no depth of their own", () => {
    /*
     * Survey correction: neither is a surface. cashbackCard is `{ gap }` and
     * summaryHeroCard is `{ borderColor, gap }` — both are applied as
     * [styles.card, styles.<mod>] (CustomerSpendScreen.tsx:1074, 1113, 1131)
     * and inherit fill, border, radius AND now depth from `card`. A shadow
     * here would stack a second one on the same box.
     */
    for (const name of ["cashbackCard", "summaryHeroCard"]) {
      expect(styleBody(spendStyles, name)).not.toContain("boxShadow");
    }
  });

  it("does not raise a tile nested inside a card, or a list row", () => {
    /*
     * frameCard (CustomerSpendAllScreen.tsx) holds `frameValue`, a figure,
     * and sits INSIDE filterCard. A card-within-a-card with its own shadow
     * reads as a rendering fault. rowDivider is a hairline, not a surface.
     */
    for (const name of ["frameCard", "rowDivider", "rowBlock"]) {
      expect(styleBody(allScreen, name)).not.toContain("boxShadow");
    }
    expect(styleBody(importScreen, "bankSlot")).not.toContain("boxShadow");
  });
});
