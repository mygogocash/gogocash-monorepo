import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { EN_VALUE_TO_KEY, MESSAGES } from "@mobile/i18n/messages";
import {
  resolvePrivacyCenterAcceptAllGrants,
  resolvePrivacyCenterTurnAllOffGrants,
} from "@mobile/pdpa/consentBannerCopy";

/*
 * Founder call 2026-08-14: Privacy Center joins the locked sub-page layout.
 *
 * Same hand-rolled shape the frame replaced on its siblings — shell, a back bar INSIDE a
 * floating card, and its own rhythm (gap 28 / paddingBottom 112 against the locked 24/16).
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const SCREEN = "src/screens/CustomerPrivacyCenterScreen.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");
// Line comments first — a `/*` inside one would open a fake block comment and swallow the
// code behind it.
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

describe("Privacy Center — on the locked sub-page layout", () => {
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

  /*
   * Owner-reported 2026-08-15: "it skips a step". The frame's DEFAULT back row is a
   * fixed Link to /profile, which is right only for a page reached from the Profile
   * menu. This page is also reached from the legal menu's "Consent Preferences" row
   * and from the cookie banner's "Cookie settings" (CustomerCookieConsentBanner.tsx),
   * so the fixed link jumped members over wherever they actually came from.
   *
   * The route is PUBLIC and the cookie banner shows to signed-out visitors, so the
   * no-history fallback has to be session-aware — /profile is behind the auth guard.
   */
  it("frame > given the page was reached from anywhere > then back returns there", () => {
    expect(code).toContain("onBackPress");
    expect(code).toContain("router.canGoBack()");
    expect(code).toMatch(/router\.replace\(session \? "\/profile" : "\/"\)/);
  });

  it("frame > drops the surface card it used to draw around itself", () => {
    expect(code).not.toContain("styles.surface");
  });

  it("rhythm > declares none of its own", () => {
    // gap 28 / paddingBottom 112 were this page's private answer to the locked 24/16.
    expect(code).not.toContain("contentStyle=");
    expect(code).not.toMatch(/gap: 28/);
    expect(code).not.toMatch(/paddingBottom: 112/);
  });

  it("nav > keeps the Profile tab lit without restating it", () => {
    expect(code).not.toContain("activeRouteId");
  });

  /*
   * Founder call 2026-08-14, option 3 of three shown in preview: the consent cards get the
   * switch beside the label they control, and an enabled purpose is tinted.
   *
   * The switch used to sit bottom-right, a description away from its own title, with an
   * "On"/"Off" word beside it repeating what the switch already showed. Every card looked
   * identical whether the member had agreed to it or not — on a screen whose entire job is
   * telling them what they agreed to.
   */
  it("card > the switch sits beside the title it controls", () => {
    expect(code).toContain("styles.optionalHeader");
    const card = code.slice(
      code.indexOf("function OptionalConsentCard("),
      code.indexOf("function UnavailableConsentCard("),
    );
    // Title and switch inside the same row, description after it.
    expect(card.indexOf("styles.optionalHeader")).toBeLessThan(
      card.indexOf("optionalCardDescription"),
    );
  });

  it("card > an enabled purpose is tinted, and its title takes the brand colour", () => {
    expect(code).toContain("optionalCardOn");
    expect(code).toContain("optionalCardTitleOn");
  });

  it("card > state is never carried by colour ALONE", () => {
    // WCAG 1.4.1. The tint is an addition; the switch's thumb POSITION is what actually
    // encodes on/off, and assistive tech reads accessibilityState.
    expect(code).toContain("toggleThumbOn");
    expect(code).toMatch(/accessibilityState=\{\{ checked: enabled \}\}/);
  });

  it("card > loses the 150pt floor and the 24pt padding", () => {
    const body = source.match(/\n(\s*)optionalCard: premiumPanelCardStyle\([\s\S]*?\n\1\}\),/);

    expect(body).toBeTruthy();
    expect(body![0]).not.toContain("minHeight: 150");
    expect(body![0]).not.toContain("padding: spacing.lg");
  });

  it("unavailable > reads as NOT OFFERED, never as a switch turned off", () => {
    // It carries no consent decision. A disabled switch showing "Off" implies the member
    // chose that, which is a claim about consent — the one thing this screen must not fake.
    // Bounded to the FUNCTION — slicing to end-of-file would swallow the stylesheet,
    // where `toggleTrack` is still legitimately defined for the optional cards.
    const start = code.indexOf("function UnavailableConsentCard(");
    const card = code.slice(start, code.indexOf("\nfunction ", start + 1));

    expect(card).toContain("notOfferedTag");
    expect(card).not.toContain("toggleTrack");
    expect(card).not.toContain("offLabel");
  });

  it("unavailable > the tag reaches Thai", () => {
    const key = EN_VALUE_TO_KEY.get("Not offered");

    expect(key, '"Not offered" is not in the catalog').toBeDefined();
    expect(MESSAGES.th[key!]).toBe("ยังไม่เปิดให้ใช้งาน");
  });

  /*
   * Founder call 2026-08-14, option 3 of three shown in preview: the hero states where the
   * member stands, and its single button flips to match.
   *
   * Today it offers one tap to switch everything ON and NO way to switch it back —
   * withdrawing means finding each switch below. Worse, once everything is on the button
   * greys out, so the card becomes a dead end. Easy to grant and harder to withdraw is the
   * asymmetry PDPA exists to prevent.
   */
  it("hero > says how many optional uses are on", () => {
    expect(code).toContain("PRIVACY_HERO_STATE_TEMPLATE");
    expect(code).toContain("enabledCount");
  });

  it("hero > one button that flips, never a disabled dead end", () => {
    const hero = code.slice(
      code.indexOf("function ConsentHeroCard("),
      code.indexOf("function OptionalConsentCard("),
    );

    expect(hero).toContain("allOptionalEnabled ?");
    expect(hero).toContain("onTurnAllOff");
    // The greyed-out state is gone: there is always something the button can do.
    expect(hero).not.toContain("acceptButtonDisabled");
    expect(hero).not.toContain("allEnabledLabel");
  });

  it("hero > keeps the PLATFORM-AWARE disclosure of what gets turned on", () => {
    // Native shows only analytics. A line naming marketing and session replay would tell a
    // native member three things are being enabled when one is — on a consent screen that
    // is not a copy nit, it is a false statement about what they just agreed to.
    expect(code).toContain("resolvePrivacyCenterHeroHint(Platform.OS)");
  });

  it("turn-all-off > grants nothing, on either platform", () => {
    // Accept-all is deliberately platform-scoped so a hidden row cannot be switched ON by a
    // button the member cannot audit. Turning OFF has no such risk, and must never leave a
    // purpose granted.
    for (const platform of ["web", "ios", "android"]) {
      expect(Object.values(resolvePrivacyCenterTurnAllOffGrants(platform))).toEqual([
        false,
        false,
        false,
      ]);
    }
  });

  it("turn-all-off > is the exact inverse shape of accept-all", () => {
    // Same keys, so neither can drift and leave a purpose untouched by one of the two.
    expect(Object.keys(resolvePrivacyCenterTurnAllOffGrants("web")).sort()).toEqual(
      Object.keys(resolvePrivacyCenterAcceptAllGrants("web")).sort(),
    );
  });

  it.each([
    ["Turn all off", "ปิดทั้งหมด"],
    ["{on} of {total} optional uses are on", "เปิดใช้งาน {on} จาก {total} รายการ"],
  ])("hero copy reaches Thai: %s", (english, thai) => {
    const key = EN_VALUE_TO_KEY.get(english);

    expect(key, `"${english}" is not in the catalog`).toBeDefined();
    expect(MESSAGES.th[key!]).toBe(thai);
  });

  /*
   * Founder call 2026-08-14, and a defect this change introduced two steps earlier.
   *
   * Applying the frame removed the page's own `content` style, which had carried gap 28
   * between its sections — but left `privacyTintShell` wrapping all four of them. A single
   * gapless wrapper swallows the frame's locked 24, so the sections rendered FLUSH: measured
   * in the browser, each section began at the exact pixel the previous one ended.
   *
   * Personal Information is the reference: its sections are direct children of the frame and
   * measure 24 apart. These pin the same shape here.
   */
  it("rhythm > the sections are direct children of the frame, not wrapped", () => {
    const screenBody = code.slice(code.indexOf("<ProfileSubPageFrame"));

    // The wrapper is gone entirely, along with the 780pt magic height it carried — the
    // frame's fill chain (shell -> stack -> sheet) is what makes a short page fill.
    expect(code).not.toContain("privacyTintShell");
    expect(code).not.toContain("minHeight: 780");
    // Every section now sits directly under the frame.
    for (const section of [
      "styles.sectionIntro",
      "<ConsentHeroCard",
      "styles.optionalSection",
      "<RequiredConsentCard",
    ]) {
      expect(screenBody, `${section} should be a direct child`).toContain(section);
    }
  });

  it("rhythm > the page still declares no spacing of its own", () => {
    // The fix is to REMOVE a wrapper, not to add a gap back. A gap here would be the page
    // restating a rhythm the frame already owns — the drift `subpage-content-rhythm` exists
    // to stop.
    expect(code).not.toContain("contentStyle=");
  });

  it("content > every consent control survives", () => {
    // This page writes PDPA consent. Losing a control here is a compliance problem, not a
    // layout one, so the pieces are named explicitly.
    // The copy itself lives in webDesignParity; the screen references it by key, so the
    // pieces named here are the ones the SCREEN owns.
    for (const kept of [
      "webPrivacyCenterPage.optionalPurposes",
      "webPrivacyCenterPage.unavailablePurposes",
      "webPrivacyCenterPage.sectionTitle",
    ]) {
      expect(code).toContain(kept);
    }
  });
});
