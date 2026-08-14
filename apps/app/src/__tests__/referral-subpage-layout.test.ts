import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-14: Referral joins the locked sub-page layout.
 *
 * Same hand-rolled shape the frame replaced on its siblings — AccountPageShell, a back bar
 * INSIDE a floating card, its own ScrollView, and its own rhythm (gap 26 / paddingBottom 118
 * on mobile, gap 32 on desktop) against the locked 24/16.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const SCREEN = "src/screens/CustomerReferralScreen.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");
// Line comments first — a `/*` inside one would open a fake block comment and swallow the
// code behind it.
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

describe("Referral — on the locked sub-page layout", () => {
  it("frame > renders ProfileSubPageFrame instead of shell plus a hand-rolled bar", () => {
    expect(code).toContain("<ProfileSubPageFrame");
    expect(code).not.toContain("<AccountPageShell");
    expect(code).not.toMatch(/function \w*TopBar\(/);
    expect(code).not.toContain("styles.topBar");
  });

  it("frame > draws no second back link", () => {
    // Two links to /profile would be two back controls announced to a screen reader.
    expect(code).not.toContain('href="/profile"');
  });

  it("frame > drops the surface card and the shell it used to draw around itself", () => {
    expect(code).not.toContain("styles.surface");
    expect(code).not.toContain("referralShell");
  });

  it("frame > owns the scrolling, so the page no longer nests its own", () => {
    // A ScrollView inside the frame's ScrollView gives the page two scroll areas, and on
    // narrow screens the inner one is what clipped this page's content before (#referral
    // narrow screen). The frame's scroll is the only one now.
    expect(code).not.toContain("<ScrollView");
  });

  it("rhythm > declares none of its own", () => {
    // gap 26 / paddingBottom 118 / paddingTop 24 were this page's private answer to the
    // locked 24/16, and the desktop branch had a third answer at gap 32.
    expect(code).not.toContain("contentStyle=");
    expect(code).not.toMatch(/gap: 26/);
    expect(code).not.toMatch(/paddingBottom: 118/);
    expect(code).not.toContain("referralContentDesktop");
    // A 1040pt floor stood in for the fill chain the frame already owns.
    expect(code).not.toMatch(/minHeight: 1040/);
  });

  it("nav > keeps the Profile tab lit without restating it", () => {
    expect(code).not.toContain("activeRouteId");
  });

  it("refresh > pull-to-refresh survives, on the frame's own control", () => {
    // The page fetches referral activity, so losing this would strand a member on stale
    // rows with no way to reload short of leaving the screen.
    expect(code).toMatch(/onRefresh=\{referralResource\.retry\}/);
    expect(code).not.toContain("<RefreshControl");
  });

  it("content > every section survives the move", () => {
    for (const section of [
      "<ReferralEarnCard",
      "<ReferralInvitationPanel",
      "<ReferralStepsSection",
      "<ReferralFaqsSection",
    ]) {
      expect(code, `${section} should still render`).toContain(section);
    }
  });

  it("content > the sections are direct children of the frame, not wrapped", () => {
    // A single gapless wrapper swallows the frame's locked 24 — the defect that shipped on
    // Privacy Center and had to be measured in the browser to find.
    const body = code.slice(code.indexOf("<ProfileSubPageFrame"));

    expect(body).toMatch(/<ProfileSubPageFrame[\s\S]{0,400}<ReferralEarnCard/);
  });

  it("explore > the other-shops rail is gone from this page", () => {
    /*
     * Founder call 2026-08-14. Referral ends on its FAQs now.
     *
     * Removed from THIS page only — the section is shared with Quest, which still renders
     * it, so the component stays. The width maths went with it: `contentWidth` existed
     * solely to size that grid.
     */
    expect(code).not.toContain("<ExploreOtherShopsSection");
    expect(code).not.toContain("contentWidth");
  });
});
