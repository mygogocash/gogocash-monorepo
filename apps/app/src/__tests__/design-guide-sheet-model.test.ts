import { describe, expect, it } from "vitest";

import { guideSheetOpenFrom } from "@mobile/design/guide/guideSheetModel";

// A sheet slides up from below the screen every time it opens (founder option
// B, 2026-10-23). Found on web 2026-10-23: a sheet mounted closed started its
// panel at 0, so the "slide" ran from 0 to 0 and the sheet popped in.
describe("guideSheetOpenFrom", () => {
  it("guideSheetOpenFrom > given a sheet opening from closed > then the panel starts below the screen by its height", () => {
    expect(guideSheetOpenFrom({ mounted: false, panelHeight: 420, windowHeight: 844 })).toBe(420);
  });

  it("guideSheetOpenFrom > given its height is not measured yet > then it starts a whole window down", () => {
    expect(guideSheetOpenFrom({ mounted: false, panelHeight: 0, windowHeight: 844 })).toBe(844);
  });

  it("guideSheetOpenFrom > given it reopens while still sliding out > then it carries on from where it is", () => {
    expect(guideSheetOpenFrom({ mounted: true, panelHeight: 420, windowHeight: 844 })).toBeNull();
  });
});

/*
 * Device review (Android, Reduce Motion on, 2026-10-23): a guide sheet showed
 * its first frame about 75 dp too high, then dropped into place. The Modal's
 * window was not edge to edge until a frame after it opened, while the panel's
 * bottom padding already assumed it was; with motion on, the slide-up hid it.
 * The window must cover the status and navigation bars from its first frame.
 */
describe("GuideSheet Modal window (Android)", () => {
  it("GuideSheet > given its Modal > then the window is edge to edge from the first frame", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const source = readFileSync(resolve(__dirname, "../design/guide/GuideSheet.tsx"), "utf8");
    const modal = source.slice(source.indexOf("<Modal"), source.indexOf(">", source.indexOf("visible={sheetMotion.mounted}")));
    expect(modal).toMatch(/\bstatusBarTranslucent\b/);
    expect(modal).toMatch(/\bnavigationBarTranslucent\b/);
  });
});
