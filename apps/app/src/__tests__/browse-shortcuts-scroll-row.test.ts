import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { mobileShellLayout } from "@mobile/design/webDesignParity";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const component = readFileSync(resolve(root, "screens/home/BrowseShortcuts.tsx"), "utf8");
const styles = readFileSync(resolve(root, "screens/home/customerHomeStyles.ts"), "utf8");

/** Read the hitSlop constant the component applies to every pill. */
function hitSlopValues(): {
  bottom: number;
  left: number;
  right: number;
  top: number;
} {
  const literal = component.match(/SHORTCUT_PILL_HIT_SLOP\s*=\s*\{([^}]*)\}/);
  if (!literal) throw new Error("SHORTCUT_PILL_HIT_SLOP literal not found");
  const side = (name: string) =>
    Number(literal[1].match(new RegExp(`${name}:\\s*(\\d+)`))?.[1] ?? NaN);
  return {
    bottom: side("bottom"),
    left: side("left"),
    right: side("right"),
    top: side("top"),
  };
}

function styleBlock(key: string): string {
  const match = styles.match(new RegExp(`\\n\\s*${key}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`, "m"));
  if (!match) throw new Error(`style "${key}" not found`);
  return match[1];
}

/**
 * Owner call 2026-08-06 — the explore bar becomes ONE horizontally scrolling row
 * (design option B of three reviewed).
 *
 * The wrapped layout put seven pills at `flexGrow: 1` across four lines: the last line
 * held a single pill stretched full width, and because each line stretched its own
 * pills to fill, no two lines shared a column edge. It also cost 176pt of vertical
 * space above the fold.
 *
 * Trade-off accepted by the owner and recorded here rather than hidden: only about
 * three pills are visible at a phone width, so the remaining categories now sit
 * behind a horizontal swipe. The home self-link has since been removed (#1540),
 * leaving six useful destinations.
 */
describe("browse shortcuts explore bar", () => {
  it("component > given the explore bar > then it is one horizontally scrolling row", () => {
    expect(component).toContain("ScrollView");
    expect(component).toMatch(/horizontal/);
    expect(component).toMatch(/showsHorizontalScrollIndicator=\{false\}/);
  });

  it("row style > given the scroll row > then it no longer wraps to a second line", () => {
    const row = styleBlock("shortcutRow");
    expect(row).toContain('flexDirection: "row"');
    expect(row).not.toMatch(/flexWrap:\s*"wrap"/);
  });

  it("scroll cue > given a phone viewport > then the viewport is flush while the row keeps its inset", () => {
    const viewport = styleBlock("mobileTabletExploreBar");
    const row = styleBlock("shortcutRow");

    // Padding on the viewport hides the trailing pill. Moving the same inset to
    // the content row preserves first-pill alignment but lets the next pill clip
    // at the sheet edge, which is the affordance that the rail continues.
    expect(viewport).not.toMatch(/paddingHorizontal:/);
    expect(row).toMatch(/paddingHorizontal:\s*16/);
  });

  it("pill style > given the scroll row > then pills size to their label instead of stretching", () => {
    const pill = styleBlock("shortcutPill");
    // flexGrow was what stretched one orphan pill across the whole last line.
    expect(pill).not.toMatch(/flexGrow:\s*1/);
    // Without this the pills would be squeezed instead of scrolling.
    expect(pill).toMatch(/flexShrink:\s*0/);
  });

  /**
   * The 38pt pill height is a WEB-PARITY constant (web-design-parity.test.ts pins
   * mobileShellLayout wholesale), so the touch target is raised with hitSlop rather
   * than by growing the pill — the same approach the pagination buttons, GoLink
   * close button and brand-card heart already use.
   */
  it("parity > given the pill height > then the shared constant is untouched", () => {
    expect(mobileShellLayout.shortcutPillHeight).toBe(38);
  });

  it("tap target > given a 38pt pill > then vertical hitSlop lifts it past 44pt", () => {
    const hitSlop = hitSlopValues();
    const { bottom, top } = hitSlop;
    expect(
      mobileShellLayout.shortcutPillHeight + top + bottom,
      "vertical touch target",
    ).toBeGreaterThanOrEqual(44);
  });

  it("tap target > given an 8pt gap between pills > then horizontal slop cannot overlap a neighbour", () => {
    const { left, right } = hitSlopValues();
    const gap = Number(styleBlock("shortcutRow").match(/gap:\s*(\d+)/)?.[1]);

    expect(left + right, "slop between two adjacent pills").toBeLessThanOrEqual(gap);
  });
});
