import { describe, expect, it } from "vitest";

import { typography } from "@mobile/theme/tokens";

/*
 * The shipped scale stops at `pageTitle` 32/40, which is a HEADING size.
 * Editorial numbers need a size that cannot be mistaken for a title.
 *
 * THAI LEADING IS A CORRECTNESS REQUIREMENT, not a refinement. Anuphan carries
 * marks above and below the line that DM Sans has no equivalent for, so a line
 * box measured against Latin clips them. This is the same failure as #2630,
 * where a 36px amount field with no line box of its own clipped the top of its
 * own digits on iOS and the placeholder nought rendered as a bare "u" — and
 * happy-dom lays text out with NO font metrics, so no render test can ever
 * catch it. Display sizes make that failure bigger, not smaller.
 */
const DISPLAY_STEPS = ["display", "displayLg"] as const;

describe("the display scale", () => {
  it.each(DISPLAY_STEPS)("%s sits above the heading scale", (step) => {
    expect(typography[step].size).toBeGreaterThan(typography.pageTitle);
  });

  it.each(DISPLAY_STEPS)("%s carries a Thai leading above its Latin one", (step) => {
    const { line, lineTh } = typography[step];
    expect(lineTh).toBeGreaterThan(line);
    // Anuphan needs roughly 1.12x; below 1.08 the marks start to clip.
    expect(lineTh / line).toBeGreaterThanOrEqual(1.08);
  });

  it.each(DISPLAY_STEPS)("%s gives its type room to breathe", (step) => {
    const { size, line } = typography[step];
    expect(line).toBeGreaterThan(size);
  });

  it("changes nothing in the shipped scale", () => {
    // Additive only — 149 files import this module.
    expect(typography.pageTitle).toBe(32);
    expect(typography.pageTitleLineHeight).toBe(40);
    expect(typography.headline).toBe(28);
    expect(typography.title).toBe(20);
    expect(typography.titleLineHeight).toBe(28);
    expect(typography.body).toBe(15);
  });
});
