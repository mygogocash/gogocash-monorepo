import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { SPEND_IMPORT_APPS } from "@mobile/spend/spendImportApps";
import { typography } from "@mobile/theme/tokens";

import { stripJsComments } from "../test-support/jsxSource";

/*
 * The add tab draws a brand monogram in three places: the shelf, the bank
 * row, and the select's option list. The first two were brought onto one
 * treatment on 2026-09-11; the third was missed, and kept the white box with
 * coloured lettering that `shelfSlot`'s own comment records as a mistake — at
 * `fontSize: 8`, the smallest type on the whole GoGoSpend surface.
 *
 * happy-dom has no font metrics, so no mounted test can prove a glyph fits its
 * box. These read the source, the same way the #2630 amount-field pins do
 * elsewhere in this suite (spend-tabular-figures.test.ts, display-type-scale.test.ts).
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/** One entry of a `StyleSheet.create` object, by name. */
function styleBlock(source: string, name: string) {
  const opensAt = source.indexOf(`    ${name}: {`);
  expect(opensAt, `${name} is missing`).toBeGreaterThan(-1);
  const closesAt = source.indexOf("\n    },", opensAt);
  return source.slice(opensAt, closesAt);
}

/**
 * The one JSX `style={[...]}` array that carries `token` as an entry —
 * as opposed to `styleBlock`, which reads a *definition* out of
 * `StyleSheet.create`, this reads the *usage* site, whatever else shares
 * that array with it, in whatever order, wrapped however it is wrapped.
 */
function styleArrayContaining(source: string, token: string) {
  const at = source.indexOf(token);
  expect(at, `${token} is missing`).toBeGreaterThan(-1);
  const opensAt = source.lastIndexOf("style={[", at);
  expect(opensAt, `no enclosing style={[ before ${token}`).toBeGreaterThan(-1);
  const closesAt = source.indexOf("]}", at);
  expect(closesAt, `no closing ]} after ${token}`).toBeGreaterThan(-1);
  return source.slice(opensAt, closesAt).replace(/\s+/g, " ");
}

/**
 * Every `fontSize` in `source`, in points: a literal as written, a
 * `typography.<key>` through the token it names. Throws on any other
 * expression, and on a `fontSize` it did not read at all, so a size this does
 * not understand is a red test instead of one the floor below walks past.
 */
function fontSizes(source: string): { entry: string; points: number }[] {
  const code = stripJsComments(source);
  const sizes = [...code.matchAll(/\bfontSize:\s*([^,\n}]+)/g)].map(
    ([entry, expression]) => {
      const value = expression.trim();
      const token = /^typography\.(\w+)$/.exec(value)?.[1];
      const points = /^\d+(?:\.\d+)?$/.test(value)
        ? Number(value)
        : token === undefined
          ? undefined
          : (typography as Record<string, unknown>)[token];
      if (typeof points !== "number") throw new Error(`cannot read ${entry}`);
      return { entry: entry.trim(), points };
    },
  );
  const mentions = code.match(/\bfontSize\b/g)?.length ?? 0;
  if (sizes.length !== mentions) {
    throw new Error(`read ${sizes.length} of ${mentions} fontSize entries`);
  }
  return sizes;
}

const IMPORT = "src/screens/CustomerSpendImportScreen.tsx";
const importScreen = read(IMPORT);

/** The smallest type anywhere on GoGoSpend. Below this nothing is readable. */
const TYPE_FLOOR = 11;

describe("GoGoSpend add tab > one brand mark, drawn one way", () => {
  it("fills the option tile with the brand, like the shelf and the bank row", () => {
    const slot = styleBlock(importScreen, "selectOptionSlot");
    // The exact treatment `shelfSlot`'s comment records as removed.
    expect(slot).not.toContain('backgroundColor: "#FFFFFF"');
    expect(slot).not.toContain("borderColor: colors.border");
    // The property, not the markup: the option tile's own style array carries
    // a fill computed from `brandMarkFill(app.hue)`, not a hardcoded colour.
    // Reads the usage site's style array as a whole (via `styleArrayContaining`,
    // whitespace-collapsed) rather than pinning two lines of JSX verbatim, so
    // reindentation, line rewrapping, or an unrelated prop landing on that
    // `View` — the kind of edit Tasks 13/14 are about to make to this same
    // screen — does not trip this the way the literal match on the select
    // bar's `style` prop just did.
    const optionTileStyle = styleArrayContaining(
      importScreen,
      "styles.selectOptionSlot",
    );
    expect(optionTileStyle).toContain(
      "backgroundColor: brandMarkFill(app.hue)",
    );
  });

  it("puts the mark on it in white, not in the brand's own hue", () => {
    expect(styleBlock(importScreen, "selectOptionCode")).toContain(
      'color: "#FFFFFF"',
    );
    expect(importScreen).not.toContain("{ color: app.hue }");
  });

  it("draws no type below the floor the rest of GoGoSpend keeps", () => {
    /*
     * Literals and tokens alike, every one of them (#2666). This was a loop
     * over numeric literals alone: it never saw the `typography.*` sizes, and
     * the day the last literal became a token it would have walked past
     * nothing at all and stayed green.
     */
    const sizes = fontSizes(importScreen);
    expect(sizes.length).toBeGreaterThan(0);
    for (const { entry, points } of sizes) {
      expect(points, entry).toBeGreaterThanOrEqual(TYPE_FLOOR);
    }
  });

  it("reads every form a size can take, and refuses the rest", () => {
    // The reader on a fixed sample, so a change to it cannot quietly narrow
    // what the floor above sees.
    const sample = "a: { fontSize: 15 }, b: { fontSize: typography.caption },";
    expect(fontSizes(sample).map(({ points }) => points)).toEqual([
      15,
      typography.caption,
    ]);
    expect(() => fontSizes("a: { fontSize: SIZE_SMALL },")).toThrow();
    expect(() => fontSizes("a: { fontSize: typography.nope },")).toThrow();
    expect(() => fontSizes("<SvgText fontSize={8} />")).toThrow();
  });

  it("gives the tile room for the four letters it has to hold", () => {
    // MEOW, SPND, MNYL — four glyphs, not the banks' three.
    for (const app of SPEND_IMPORT_APPS) {
      expect(app.code.length, app.name).toBe(4);
    }
    expect(importScreen).toContain("const SELECT_OPTION_SLOT = 36;");
    expect(styleBlock(importScreen, "selectOptionSlot")).toContain(
      "height: SELECT_OPTION_SLOT,",
    );
  });

  it("rounds every brand tile by the same number", () => {
    /*
     * `shelfMore` shipped at 12 while `shelfSlot` beside it shipped at 14, at
     * the identical 67pt — visible drift in a single row. `bankSlot` is a
     * different size (it stretches to a fifth of the card) but the same
     * treatment, so it takes the same corner.
     */
    expect(importScreen).toContain("const BRAND_SLOT_RADIUS = 14;");
    for (const name of ["shelfSlot", "shelfMore", "bankSlot"]) {
      expect(styleBlock(importScreen, name), name).toContain(
        "borderRadius: BRAND_SLOT_RADIUS,",
      );
    }
  });

  it("leaves no bare corner number behind to drift again", () => {
    // Every borderRadius in the file now names a token — BRAND_SLOT_RADIUS or
    // a `radii.*` entry — so no numeric literal should remain at all. This
    // asserts the count directly (not a loop that a zero-match run would
    // silently walk past) so an unrelated future `borderRadius: <n>` is what
    // makes it fail, not a coincidence of what happens to exist today.
    const literalRadii = [
      ...importScreen.matchAll(/borderRadius: (\d+(?:\.\d+)?),/g),
    ].map(([line]) => line);
    expect(literalRadii).toEqual([]);
  });
});

describe("GoGoSpend add tab > the select bar tells the truth about itself", () => {
  it("carries one frame, because a value is always chosen", () => {
    // `appId` is seeded with the first app and can never be emptied, so the
    // "chosen" variant was applied on every render and the base border colour
    // underneath it was never once drawn.
    expect(importScreen).not.toContain("selectBarChosen");
    // The invariant, not the markup: `styles.selectBar` is applied as a bare,
    // unconditional entry — never behind its own `chosen ? … : …` or
    // `chosen && …` gate. Isolating just the one JSX line that uses it (as
    // opposed to the `selectBar: {` style-block definition) and checking it
    // verbatim, rather than pinning the whole `style={...}` prop's exact
    // text, means a legitimate neighbour in that prop — `pressed &&
    // styles.controlPressed`, added when this Pressable gained a pressed
    // state — does not trip this, while a reintroduced conditional wrapped
    // around `styles.selectBar` ITSELF still would.
    const selectBarUsages = importScreen
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^styles\.selectBar\b/.test(line));
    expect(selectBarUsages).toEqual(["styles.selectBar,"]);
    const bar = styleBlock(importScreen, "selectBar");
    expect(bar).toContain("borderColor: colors.primary,");
    expect(bar).not.toContain("colors.controlLine");
  });

  it("does not describe a transition it cannot make", () => {
    expect(importScreen).not.toContain("turns green once something is chosen");
  });

  // That a default is still seeded — the reason the frame is green — is
  // checked on the mounted tab, by what the select says it holds, in
  // spend-add-tab-select-default.render.test.tsx (#2666).
});
