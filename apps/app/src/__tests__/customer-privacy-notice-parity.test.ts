import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source-signal parity for the Privacy Notice legal page (/privacy-notice), which previously
// had NO test. A full render-mount isn't practical under the happy-dom render harness — the
// markdown legal chain pulls in RN internals (EventEmitter) not available there — but the
// screen IS verified live (desktop + mobile). These assertions lock that its legal copy +
// dates come from the shared parity sources (webPrivacyNoticePage + privacyNoticeMarkdown)
// and that it renders inside the standard app shell, matching the Next.js privacy-policy page.
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => readFileSync(resolve(mobileRoot, relativePath), "utf8");
const screenSource = read("src/screens/CustomerPrivacyNoticeScreen.tsx");
const designSource = read("src/design/webDesignParity.ts");

describe("Privacy Notice page parity (/privacy-notice)", () => {
  it("draws its legal copy from the shared parity module + markdown source (not inline strings)", () => {
    expect(screenSource).toContain("webPrivacyNoticePage");
    // The text arrives through the runtime document, on demand (#3929).
    expect(screenSource).toContain('useRuntimeLegalDocument("privacy-notice")');
    expect(screenSource).not.toContain("currentPrivacyNoticeMarkdown");
  });

  it("renders inside the standard app shell (header + bottom nav + scrollable article)", () => {
    expect(screenSource).toContain("CustomerDesktopHeader");
    expect(screenSource).toContain("CustomerMobileBottomNav");
    expect(screenSource).toContain("ScrollView");
  });

  it("renders inside the profile rail when opened from the profile on desktop while logged in", () => {
    // Authenticated desktop entry from the profile rail shows it as a profile subpage (rail visible);
    // logged-out / public / mobile keep the standalone public legal page.
    expect(screenSource).toContain("useMobileSessionSnapshot");
    expect(screenSource).toContain("AccountPageShell");
    expect(screenSource).toContain("showProfileRail");
  });

  it("keeps the PDPA legal metadata in webDesignParity", () => {
    expect(designSource).toContain('articleLabel: "Privacy Notice"');
    expect(designSource).toContain('effectiveDate: "Effective Date: 2 August 2026"');
    expect(designSource).toContain('lastUpdated: "Last Updated: 2 August 2026"');
    expect(designSource).toContain('openingCompany: "GOGO HOLDING Thailand Limited Partnership"');
    expect(designSource).toContain(
      'intentIntro: \'This Privacy Notice ("Notice") explains how\'',
    );
  });

  /*
   * Owner call 2026-08-15: this page is the Terms page's structural twin, so it takes
   * the same locked layout — the back row inside the scroller, then a full-width sheet
   * rounded only at the TOP that grows to the bottom of the screen. Fixing one and
   * leaving the other is what made the pair look unfinished.
   *
   * It keeps its own public chrome (header, bottom nav) rather than moving onto
   * ProfileSubPageFrame, for the same reasons as Terms: the route is public and the
   * frame's back row links to the protected /profile.
   */
  it("back control > given a member opened the page > then it returns there, and never dead-ends", () => {
    expect(screenSource).toContain("ProfileSubPageTopBar");
    expect(screenSource).toContain("router.canGoBack()");
    // Public route: a signed-out reader must not be dropped on the guarded /profile.
    expect(screenSource).toMatch(/router\.replace\(session \? "\/profile" : "\/"\)/);
    expect(screenSource).not.toMatch(/<ProfileSubPageFrame[\s>]/);
  });

  it("content surface > given the phone > then it is the same sheet as Terms", () => {
    expect(screenSource).toMatch(/articleSheet:\s*\{[^}]*backgroundColor:\s*colors\.card/);
    expect(screenSource).toMatch(/articleSheet:\s*\{[^}]*borderTopLeftRadius:\s*34/);
    expect(screenSource).toMatch(/articleSheet:\s*\{[^}]*borderTopRightRadius:\s*34/);
    expect(screenSource).toMatch(/articleSheet:\s*\{[^}]*flexGrow:\s*1/);
    // Edge to edge: no page gutter on the phone scroller.
    expect(screenSource).not.toContain("publicLegalPageMobile");
  });

  /*
   * The Privacy Notice carries BOTH languages end to end, like the Terms — English,
   * then the whole notice again in Thai from character 26,500. Without the picker a
   * Thai member scrolls past the entire English notice to reach their own.
   */
  it("language switch > given the document metadata > then the picker sits below the version line", () => {
    // Owner call 2026-08-15: title and version identify the document, so they read
    // ABOVE the picker; the sections it actually switches read below it.
    expect(screenSource).toContain("splitLegalPreambleBlocks");
    const preambleAt = screenSource.indexOf("{preamble.map(");
    const pickerAt = screenSource.indexOf("bilingual.th === null ? null : (");
    const sectionsAt = screenSource.indexOf("{sectionBlocks.map(");
    expect(preambleAt).toBeGreaterThan(-1);
    expect(pickerAt).toBeGreaterThan(preambleAt);
    expect(sectionsAt).toBeGreaterThan(pickerAt);
  });

  it("language switch > given the notice carries both languages > then a member reads one at a time", () => {
    expect(screenSource).toContain("splitBilingualLegalDocument");
    expect(screenSource).toContain("CustomerSectionTabs");
    expect(screenSource).toContain("webLocaleRegionPanel");
    // Document-only: it must never reset the whole app's language.
    expect(screenSource).not.toContain("setLocale");
  });
});
