import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  MINIMUM_TAP_TARGET,
  TAP_TARGET_HIT_SLOP,
} from "@mobile/theme/tapTarget";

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
 *
 * segmentButton is NOT pinned here. The brief that drove this task assumed it
 * was still a local style in this screen, but `refactor(spend): one
 * declaration for the controls both tabs draw` (db201daa, already landed)
 * moved it into `spend/spendSharedControlStyles.ts`, shared with
 * CustomerSpendScreen.tsx's Overview tab — a file outside this task's owned
 * paths (and one another agent has open right now). Raising it there is a
 * separate, cross-screen change; see the task report for task 26.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const all = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerSpendAllScreen.tsx"),
  "utf8",
);

function styleBlock(name: string) {
  const opensAt = all.indexOf(`    ${name}: {`);
  expect(opensAt, `${name} is missing`).toBeGreaterThan(-1);
  return all.slice(opensAt, all.indexOf("\n    },", opensAt));
}

/**
 * Every control local to this screen whose painted box must clear the button
 * floor outright. (`segmentButton` lives elsewhere now — see above.)
 */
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
     */
    const heightLiterals = [...all.matchAll(/^\s*(?:min)?[Hh]eight: (\d+),/gm)];
    /*
     * Floor of 1, not 0: after the fixes above, `rowChip`'s `height: 42,` (the
     * emoji tile, explicitly excluded below — it is decorative, not a
     * control) is the ONLY literal numeric height/minHeight left in this
     * file; everything else now names CONTROL_HEIGHT or CHIP_HEIGHT instead
     * of a bare number. Without this floor, a regex that quietly stopped
     * matching anything (a rename, a reformat, the last literal migrating to
     * a constant) would make the loop below run zero times and pass over zero
     * subjects — proving nothing while looking green, the same trap the
     * figure-scanner floors in `spend-figure-scanner.test.ts` guard against.
     */
    expect(heightLiterals.length).toBeGreaterThanOrEqual(1);
    for (const [raw, value] of heightLiterals) {
      if (raw.includes("42")) continue; // rowChip's emoji tile, not a control.
      expect(Number(value), raw).toBeGreaterThanOrEqual(MINIMUM_TAP_TARGET);
    }
  });
});

/** CONTROL_HEIGHT as the screen itself declares it. */
function CONTROL_HEIGHT_FROM_SOURCE() {
  const match = all.match(/const CONTROL_HEIGHT = (\d+);/);
  expect(match, "CONTROL_HEIGHT is missing").toBeTruthy();
  return Number(match![1]);
}
