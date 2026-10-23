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
