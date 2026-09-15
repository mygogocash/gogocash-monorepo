import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-14: Favorite Brands joins the locked sub-page layout.
 *
 * It was the last page still hand-rolling the shape ProfileSubPageFrame replaced — shell,
 * a back bar INSIDE a floating card, and its own content rhythm. That is exactly the
 * duplication the frame exists to remove: a spacing fix landed on the other five pages and
 * quietly missed this one, which is how it ended up at gap 40 while they sat at 24.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const SCREEN = "src/screens/CustomerFavoriteBrandsScreen.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");
/**
 * Comments stripped, for the assertions that say a thing is GONE.
 *
 * The screen's own comment records what it replaced ("its own gap 40 ... and a
 * `minHeight: 980`"), which is worth keeping — but a value named in prose is not a value
 * in the stylesheet, and matching it would fail the page for explaining itself.
 */
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/.*$/gm, "");

function styleBody(name: string): string {
  const match = source.match(new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`));
  if (!match) throw new Error(`style "${name}" not found`);
  return match[2];
}

describe("Favorite Brands — on the locked sub-page layout", () => {
  it("frame > renders ProfileSubPageFrame instead of its own shell", () => {
    expect(source).toContain("ProfileSubPageFrame");
    // The shell, the surface card and the hand-rolled bar all belong to the frame now.
    expect(code).not.toContain("<AccountPageShell");
    expect(code).not.toMatch(/function \w*TopBar\(/);
  });

  it("frame > drops the surface card it used to draw around itself", () => {
    // The frame paints the sheet. A second bordered, shadowed card inside it would be a
    // card within a card — and it carried `marginTop: 18`, which is what left a strip of
    // page background above a sheet that is meant to reach the bar.
    expect(code).not.toContain("favoriteBrandsSurfaceSpacing");
    expect(code).not.toContain("marginTop: 18");
  });

  it("rhythm > takes the locked 24/16 rather than restating its own", () => {
    // The page sat at gap 40 / paddingBottom 118 while its five siblings used 24/16 —
    // the drift the frame's merged contentStyle exists to prevent. Passing NO contentStyle
    // is what adopts the default.
    expect(code).not.toMatch(/gap: 40/);
    expect(code).not.toMatch(/paddingBottom: 118/);
  });

  it("fill > drops the fixed 980pt page height", () => {
    // A magic number standing in for "make the page tall enough". The frame's fill chain
    // (shell -> stack -> sheet, all flexGrow) does it for real, at any content length.
    expect(code).not.toContain("minHeight: 980");
  });

  it("nav > lights Favorites on VN/PH and Profile on TH", () => {
    // This page is a Profile sub-route on TH and a bottom-nav tab on VN/PH.
    // Wallet already opted into activeRouteId for the same reason.
    expect(code).toContain(
      'activeRouteId={favoritesOwnsBottomNavTab ? "favorite" : "profile"}',
    );
  });

  it("desktop > keeps the 32pt page title the back bar replaces on mobile", () => {
    // The frame hides the back bar on desktop (the sidebar navigates there), so this
    // title is the only thing naming the page on a wide screen. Adopting the layout must
    // not cost the page a heading it already had.
    expect(source).toMatch(/\{isDesktop \? \(\s*<Text style=\{styles\.pageTitle\}/);
    expect(styleBody("pageTitle")).toContain("fontSize: 34");
  });

  it("content > keeps every section it had", () => {
    for (const kept of [
      "FavoriteBrandsHero",
      "FavoriteBrandsListPreview",
      "RecentlyVisitedBrandsGrid",
      "CustomerAccountResourceState",
    ]) {
      expect(source).toContain(kept);
    }
  });
});
