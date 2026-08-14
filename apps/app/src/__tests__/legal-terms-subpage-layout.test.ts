import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-14: GoGoCash Terms and Conditions joins the locked sub-page layout.
 *
 * #1423 gave this page a back row because it had none — a member who tapped in could only
 * leave with the OS gesture — and built it "same shape as those screens rather than a new
 * one". That shape is now a shared component, so the copy goes and the original follows.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const SCREEN = "src/screens/CustomerLegalTermsScreen.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");
// Line comments first — a `/*` inside one would open a fake block comment and swallow the
// code behind it.
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

describe("Legal Terms — on the locked sub-page layout", () => {
  it("frame > renders ProfileSubPageFrame instead of shell plus a hand-rolled bar", () => {
    expect(code).toContain("<ProfileSubPageFrame");
    expect(code).not.toContain("<AccountPageShell");
    expect(code).not.toMatch(/function \w*TopBar\(/);
    expect(code).not.toContain("styles.topBar");
  });

  it("frame > the back link is the frame's, not a second one", () => {
    // Two links to /profile would mean two back controls a screen reader announces.
    expect(code).not.toContain('href="/profile"');
  });

  it("nav > keeps the Profile tab lit without restating it", () => {
    expect(code).not.toContain("activeRouteId");
  });

  it("rhythm > declares no spacing of its own", () => {
    expect(code).not.toContain("contentStyle=");
  });

  it("menu > every row survives, with its tap target", () => {
    // These rows are the ONLY route to the legal pages, so the 56pt floor is load-bearing.
    const rowBody = source.match(/\n(\s*)row: \{([\s\S]*?)\n\1\},/);

    expect(rowBody).toBeTruthy();
    expect(rowBody![2]).toContain("minHeight: 56");
    expect(code).toContain("useLegalGroupChildren");
    expect(code).toContain("getProfileMenuIcon");
    expect(code).toContain("ChevronRightIcon");
  });

  it("menu > the group keeps its own card, because it is a list not a page", () => {
    // The sheet is the page surface; this bordered group is what makes four links read as
    // one menu rather than four loose rows.
    expect(code).toContain("styles.group");
  });
});
