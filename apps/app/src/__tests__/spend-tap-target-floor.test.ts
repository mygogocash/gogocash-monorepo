import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { CONTROL_HEIGHT } from "@mobile/spend/spendLayout";
import {
  MINIMUM_TAP_TARGET,
  TAP_TARGET_HIT_SLOP,
} from "@mobile/theme/tapTarget";

import {
  readSpendSources,
  SPEND_STYLE_SHEETS,
  styleBlocks,
  styleBody,
} from "../test-support/spendFigureStyles";

/*
 * The records tab declared a 44pt floor and broke it. happy-dom has no font
 * metrics and paints no shadow, so no mounted test can prove a rendered hit
 * area's true pixel size — every assertion below is a SOURCE assertion over
 * the stylesheet text, not a render measurement, and is written to stay one.
 *
 * The standard is the one `tapTarget.ts` writes down, not a flat 44: a painted
 * MINIMUM_TAP_TARGET (24, WCAG 2.2 SC 2.5.8, which web honours because
 * react-native-web ignores hitSlop) and hitSlop on top to reach Apple's 44 on
 * native. Measured against that:
 *
 *   · monthMenuItem painted 40 with no slop
 *   · chip painted 32 with no slop
 *   · the record row painted 42 — no minHeight at all, just its 42pt emoji
 *     tile, and it is the biggest control on the page
 *   · rowRef painted 16: a bare caption-sized Text with onPress, which fails
 *     even the 24 floor. RN 0.86's Text takes no hitSlop (pressRetentionOffset
 *     only) and it cannot become a Pressable — the row around it already is
 *     one, and nesting buttons broke web hydration. So the painted box is the
 *     whole lever, and 24 is what it can honestly reach.
 *   · segmentButton painted 40 with no slop — declared once, in
 *     `spend/spendSharedControlStyles.ts`, and spread into BOTH tabs'
 *     stylesheets. Full-width flex, one of three in a row, so nothing else
 *     competes for the extra 4pt: raised outright, the same treatment as
 *     monthMenuItem and row, not bought back with hitSlop the way the
 *     compact, wrapping category chip is.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const all = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerSpendAllScreen.tsx"),
  "utf8",
);
/** The module both tabs spread into their own stylesheet; segmentButton lives here. */
const sharedControls = fs.readFileSync(
  path.join(mobileRoot, "src/spend/spendSharedControlStyles.ts"),
  "utf8",
);

function blockIn(source: string, name: string) {
  const opensAt = source.indexOf(`    ${name}: {`);
  expect(opensAt, `${name} is missing`).toBeGreaterThan(-1);
  return source.slice(opensAt, source.indexOf("\n    },", opensAt));
}

function styleBlock(name: string) {
  return blockIn(all, name);
}

/** Every control local to this screen whose painted box must clear the button floor outright. */
const PAINTS_THE_FLOOR = [
  "addToggle",
  "deleteButton",
  "input",
  "monthDropdown",
  "monthMenuItem",
  "primaryButton",
  "row",
];

describe("GoGoSpend records > the 44pt floor is not aspirational", () => {
  it.each(PAINTS_THE_FLOOR)("%s paints CONTROL_HEIGHT", (name) => {
    expect(styleBlock(name)).toContain("minHeight: CONTROL_HEIGHT,");
  });

  it("buys the category chip's floor back with hitSlop", () => {
    expect(all).toContain("const CHIP_HEIGHT = 32;");
    expect(styleBlock("chip")).toContain("height: CHIP_HEIGHT,");
    expect(all).toContain("hitSlop={CHIP_HIT_SLOP}");
    /*
     * (44 - 32) / 2 = 6 vertically, which is exactly chipRow's gap — the
     * neighbouring rows' slop meets, never overlaps, so no tap is ambiguous.
     * Horizontally the same gap is split, 3 a side; the chips are far wider
     * than the floor already.
     */
    expect(all).toContain(
      "const CHIP_HIT_SLOP = { bottom: 6, left: 3, right: 3, top: 6 };",
    );
    expect((CONTROL_HEIGHT_FROM_SOURCE() - 32) / 2).toBe(6);
  });

  it("raises segmentButton in the file BOTH tabs share", () => {
    /*
     * spend/spendSharedControlStyles.ts, not this screen: segmentButton is
     * declared once and spread into both CustomerSpendScreen's Overview
     * stylesheet and this screen's Records one. Fixing it here is not a
     * records-tab-only change — it raises the floor on both tabs' segment
     * control at once.
     */
    expect(blockIn(sharedControls, "segmentButton")).toContain(
      "minHeight: CONTROL_HEIGHT,",
    );
  });

  it("gives the copy-id target the painted minimum, the only lever it has", () => {
    const ref = styleBlock("rowRef");
    expect(ref).toContain("lineHeight: MINIMUM_TAP_TARGET,");
    expect(all).toContain(
      'import { MINIMUM_TAP_TARGET } from "@mobile/theme/tapTarget";',
    );
    // Not a Pressable, and not given a prop RN's Text does not have.
    expect(all).not.toContain("hitSlop={TAP_TARGET_HIT_SLOP}");
    expect(MINIMUM_TAP_TARGET).toBe(24);
    expect(TAP_TARGET_HIT_SLOP).toBe(10);
  });

  it("leaves no short painted control behind", () => {
    /*
     * Anchored to the start of a property line so a bare "height:"/
     * "minHeight:" is what has to match — not any identifier that merely
     * ENDS in "height", e.g. `lineHeight: 14,` on an unrelated caption style.
     * (An unanchored `/height: (\d+),/` over-matches those and turns this
     * into a false alarm on text that was never a control.)
     *
     * Scans both this screen AND the shared control module: segmentButton's
     * fix landed there, not here, and a regression there would be invisible
     * if this guard only ever read `all`.
     */
    const pattern = /^\s*(?:min)?[Hh]eight: (\d+),/gm;
    const heightLiterals = [
      ...all.matchAll(pattern),
      ...sharedControls.matchAll(pattern),
    ];
    /*
     * FLOOR IS 1, not 0, and here is the exact count it is defending: after
     * every fix above, the ONLY literal numeric height/minHeight left across
     * BOTH scanned files is `rowChip`'s `height: 42,` in this screen — the
     * emoji tile, explicitly excluded below because it is decorative, not a
     * control. Every real control now names CONTROL_HEIGHT or CHIP_HEIGHT
     * instead of a bare number, on both files, so the honest count of
     * "literals nothing has migrated off yet" is exactly one.
     *
     * Without this floor, a regex that quietly stopped matching anything (a
     * rename, a reformat, that last literal migrating to a constant too)
     * would make the loop below run zero times and pass over zero subjects —
     * proving nothing while looking green. Do not lower this to 0 to make a
     * future change easier: 0 is exactly the state that turns this test into
     * a no-op, which is the failure mode the floor exists to catch. The same
     * trap the figure-scanner floors in `spend-figure-scanner.test.ts` guard
     * against.
     */
    expect(heightLiterals.length).toBeGreaterThanOrEqual(1);
    for (const [raw, value] of heightLiterals) {
      if (raw.includes("42")) continue; // rowChip's emoji tile, not a control.
      expect(Number(value), raw).toBeGreaterThanOrEqual(MINIMUM_TAP_TARGET);
    }
  });
});

/*
 * The records catch-all above never opened the Overview's stylesheet, and it
 * measures against the painted 24, not 44 — so `slipOpenSettingsButton`
 * shipped at 36 under a green suite (#2669). This one reads every sheet in
 * SPEND_STYLE_SHEETS, one style block at a time, against CONTROL_HEIGHT.
 *
 * Literal numbers only. A named constant under the floor (SAVE_BUTTON_HEIGHT,
 * EDIT_BUTTON_HEIGHT, CHIP_HEIGHT) is outside this scan; each one carries
 * its exception comment where it is declared.
 */
const sources = readSpendSources(mobileRoot);
const HEIGHT_LITERAL = /^\s*(?:min)?[Hh]eight: (\d+),/gm;

/**
 * Every block allowed a literal height under CONTROL_HEIGHT, keyed by sheet
 * and NAME, never by value: a value skip (the `42` above) waves through any
 * new control that happens to share the number.
 */
const UNDER_THE_FLOOR: Record<
  (typeof SPEND_STYLE_SHEETS)[number],
  Record<string, string>
> = {
  "src/spend/spendStyles.ts": {
    introMark: "the intro's numbered badge, a View",
    pieTrack: "a category bar's track, a View",
    pieBar: "the fill inside pieTrack",
    duoTrack: "the in/out comparison bar's track, a View",
    duoFillIn: "the fill inside duoTrack",
    duoFillOut: "the fill inside duoTrack",
    groupDotIn: "a legend dot beside a group heading",
    groupDotOut: "a legend dot beside a group heading",
    donutDot: "a legend dot beside a donut row",
    historyPill: "a label inside historyCard's target, not the target",
  },
  "src/spend/spendSharedControlStyles.ts": {},
  "src/screens/CustomerSpendAllScreen.tsx": {
    rowChip: "the emoji tile inside row, which paints CONTROL_HEIGHT itself",
  },
  "src/screens/CustomerSpendImportScreen.tsx": {},
};

function literalHeights(body: string) {
  return [...body.matchAll(HEIGHT_LITERAL)].map(([raw, value]) => ({
    raw: raw.trim(),
    value: Number(value),
  }));
}

describe("GoGoSpend overview > the 44pt floor", () => {
  it("slipOpenSettingsButton paints CONTROL_HEIGHT", () => {
    /*
     * The way out of the denied camera/photos panel. The member is already
     * blocked by the OS, so a mis-tap here costs the most.
     */
    expect(
      styleBody(sources["src/spend/spendStyles.ts"], "slipOpenSettingsButton"),
    ).toContain("minHeight: CONTROL_HEIGHT,");
  });

  it.each(SPEND_STYLE_SHEETS)(
    "leaves no unlisted literal height under the floor in %s",
    (sheet) => {
      const blocks = styleBlocks(sources[sheet]);
      const allowed = UNDER_THE_FLOOR[sheet];
      let scanned = 0;
      for (const [name, body] of blocks) {
        for (const { raw, value } of literalHeights(body)) {
          scanned++;
          if (value >= CONTROL_HEIGHT) continue;
          expect(allowed, `${name} — ${raw}`).toHaveProperty(name);
        }
      }
      /*
       * Every literal in the file has to sit in a block the loop above read.
       * If styleBlocks ever stops seeing part of a sheet, the counts part and
       * this fails, rather than the loop passing over nothing.
       */
      expect(scanned).toBe(literalHeights(sources[sheet]).length);
      // A stale entry would shelter the next control given that name.
      for (const name of Object.keys(allowed)) {
        const body = blocks.get(name);
        expect(body, `${name} is listed but gone`).toBeDefined();
        expect(
          literalHeights(body!).some(({ value }) => value < CONTROL_HEIGHT),
          `${name} is listed but no longer under the floor`,
        ).toBe(true);
      }
    },
  );

  it("scans a non-zero number of literals across the sheets", () => {
    /*
     * 14 today: thirteen on the Overview sheet, rowChip on Records; 10 leaves
     * room for a few to move onto named constants. Not 0 — a rename or
     * reformat that left the regex matching nothing would make every sheet
     * above pass over zero subjects and still look green.
     */
    const total = SPEND_STYLE_SHEETS.reduce(
      (sum, sheet) => sum + literalHeights(sources[sheet]).length,
      0,
    );
    expect(total).toBeGreaterThanOrEqual(10);
  });
});

/** CONTROL_HEIGHT as the screen itself declares it. */
function CONTROL_HEIGHT_FROM_SOURCE() {
  const match = all.match(/const CONTROL_HEIGHT = (\d+);/);
  expect(match, "CONTROL_HEIGHT is missing").toBeTruthy();
  return Number(match![1]);
}
