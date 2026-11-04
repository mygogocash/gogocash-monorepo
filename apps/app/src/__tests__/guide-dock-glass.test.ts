import { describe, expect, it } from "vitest";

import { guideDockGlass } from "@mobile/design/guide/guideDockGlass";

// The drawing's glass is white 52% over an 18px blur. Only the web can blur behind a view:
// React Native has no backdrop-filter, so on a phone the 52% tint alone let the page's own
// text read straight through the dock (device review, 2026-10-23).
describe("guideDockGlass", () => {
  it("given the web > then the drawing's glass: a 52% tint over a backdrop blur", () => {
    expect(guideDockGlass("web", false)).toMatchObject({ backdropFilter: "blur(18px) saturate(150%)", backgroundColor: "rgba(255, 255, 255, 0.52)" });
    expect(guideDockGlass("web", true)).toMatchObject({ backdropFilter: "blur(18px) saturate(150%)", backgroundColor: "rgba(26, 31, 29, 0.72)" });
  });

  it.each(["android", "ios"] as const)("given %s, which cannot blur > then a near-solid surface, so the page never shows through", (platform) => {
    const day = guideDockGlass(platform, false);
    const night = guideDockGlass(platform, true);
    expect(day).not.toHaveProperty("backdropFilter");
    expect(night).not.toHaveProperty("backdropFilter");
    expect(day.backgroundColor).toBe("rgba(255, 255, 255, 0.94)");
    expect(night.backgroundColor).toBe("rgba(26, 31, 29, 0.94)");
  });
});
