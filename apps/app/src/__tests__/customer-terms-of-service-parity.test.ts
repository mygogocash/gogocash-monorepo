import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source-signal parity for the sole canonical Terms of Service page.
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => readFileSync(resolve(mobileRoot, relativePath), "utf8");
const screenSource = read("src/screens/CustomerTermsOfServiceScreen.tsx");
const designSource = read("src/design/webDesignParity.ts");
const routeSource = read("app/terms-of-service.tsx");

describe("Terms of Service page parity (/terms-of-service)", () => {
  it("uses the canonical Terms of Service markdown source", () => {
    // The text arrives through the runtime document, on demand (#3929).
    expect(screenSource).toContain('useRuntimeLegalDocument("terms-of-service")');
    expect(screenSource).not.toContain("currentTermsOfServiceMarkdown");
    expect(screenSource).toContain("parseLegalMarkdown");
  });

  it("uses its own display metadata (Terms of Service title)", () => {
    expect(screenSource).toContain("webTermsOfServicePage");
    expect(designSource).toContain('title: "Terms of Service"');
    expect(designSource).toContain('articleLabel: "Terms of Service"');
  });

  it("renders inside the standard app shell (header + bottom nav + scrollable article)", () => {
    expect(screenSource).toContain("CustomerDesktopHeader");
    expect(screenSource).toContain("CustomerMobileBottomNav");
    expect(screenSource).toContain("ScrollView");
  });

  it("renders inside the profile rail when opened from the profile on desktop while logged in", () => {
    expect(screenSource).toContain("useMobileSessionSnapshot");
    expect(screenSource).toContain("AccountPageShell");
    expect(screenSource).toContain("showProfileRail");
  });

  it("mounts the screen through the Expo Router entry", () => {
    expect(routeSource).toContain("CustomerTermsOfServiceScreen");
  });

  it("uses the shared legalMarkdown renderer (not a private copy)", () => {
    expect(screenSource).toContain("LegalMarkdownBlockView");
    expect(screenSource).toContain("@mobile/legal/legalMarkdown");
  });

  it("carries the canonical accessibility and e2e article id", () => {
    expect(screenSource).toContain('testID="terms-of-service-article"');
  });

  /*
   * Owner call 2026-08-15, after opening the page from the Missing Orders shortcut
   * card and finding no way back.
   *
   * The page keeps its PUBLIC chrome — it is reachable signed-out from the sign-in
   * consent link, and `desktop-shell-parity` lists it as a self-chrome route — so it
   * gains the back row on its own rather than moving onto ProfileSubPageFrame, whose
   * bar links to the protected /profile and whose shell would strip this page's
   * header and bottom nav.
   */
  it("back control > given a member opened the page from somewhere > then it returns there", () => {
    expect(screenSource).toContain("ProfileSubPageTopBar");
    expect(screenSource).toContain("router.back()");
    // The BAR only — mounting the frame itself would swallow this page's own header
    // and bottom nav. (The bar is imported from the frame's module, so this checks
    // for the element, not the filename.)
    expect(screenSource).not.toMatch(/<ProfileSubPageFrame[\s>]/);
  });

  /*
   * Owner-reported, 2026-08-15: the chevron did nothing when the page was opened
   * directly (a refresh, a deep link, or the sign-in consent link on a cold start).
   * `router.back()` is a no-op with no history to pop — the same trap Wallet and the
   * money pages already document on their own `goBackToOrigin`.
   */
  it("back control > given no history to pop > then it falls back instead of doing nothing", () => {
    expect(screenSource).toContain("router.canGoBack()");
    // This page is PUBLIC. A signed-out reader must not be dropped on /profile,
    // which is behind the auth guard and would bounce them to the sign-in screen.
    expect(screenSource).toMatch(/router\.replace\(session \? "\/profile" : "\/"\)/);
  });

  /*
   * Owner-reported, 2026-08-15: "white background is invisible" — the document sat
   * straight on the grey page wash while every other sub-page floats its content on
   * a white sheet. The desktop-with-session branch already had its card; the mobile
   * and signed-out branches had nothing.
   */
  /*
   * Owner call 2026-08-15: match Personal Information exactly. Its shape comes from
   * ProfileSubPageFrame — a full-width sheet that rounds only its TOP corners and
   * grows to the bottom of the screen, with the back row above it inside the same
   * scroller. A floating all-round card inset from the edges is the wrong shape.
   */
  it("content surface > given the mobile page > then it is Personal Information's sheet", () => {
    expect(screenSource).toMatch(/articleSheet:\s*\{[^}]*backgroundColor:\s*colors\.card/);
    // Top corners only — the sheet meets the bottom of the screen, so rounding the
    // bottom would draw a corner in the middle of the page.
    expect(screenSource).toMatch(/articleSheet:\s*\{[^}]*borderTopLeftRadius:\s*34/);
    expect(screenSource).toMatch(/articleSheet:\s*\{[^}]*borderTopRightRadius:\s*34/);
    expect(screenSource).not.toMatch(/articleSheet:\s*\{[^}]*[^p]borderRadius:/);
    // Full width and growing: the frame's `sheet` is flexGrow 1, width 100%.
    expect(screenSource).toMatch(/articleSheet:\s*\{[^}]*flexGrow:\s*1/);
    expect(screenSource).toMatch(/articleSheet:\s*\{[^}]*width:\s*"100%"/);
    expect(screenSource).toContain("styles.articleSheet");
  });

  it("content surface > given the phone > then the sheet runs edge to edge like the reference", () => {
    // Measured against /profile/info: its sheet sits at left 0 / right 0 and spans the
    // full viewport. A page gutter on the scroller would inset this one by 16 either
    // side and the two pages would not line up.
    expect(screenSource).not.toContain("publicLegalPageMobile");
  });

  it("content rhythm > given the sheet > then it carries the frame's own padding and gap", () => {
    // ProfileSubPageFrame.defaultContent — one rhythm across every sub-page.
    expect(screenSource).toMatch(/articleSheetContent:\s*\{[^}]*gap:\s*spacing\.lg/);
    expect(screenSource).toMatch(/articleSheetContent:\s*\{[^}]*padding:\s*spacing\.md/);
  });

  it("back row > given the mobile page > then it scrolls with the sheet like the reference", () => {
    // In the frame the back row sits INSIDE the scroller, above the sheet, so it
    // travels with the content instead of pinning to the top of the viewport.
    expect(screenSource).toMatch(
      /<ScrollView[\s\S]*?<ProfileSubPageTopBar[\s\S]*?<\/ScrollView>/,
    );
  });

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

  it("language switch > given the document carries both languages > then a member reads one at a time", () => {
    expect(screenSource).toContain("splitBilingualLegalDocument");
    expect(screenSource).toContain("CustomerSectionTabs");
    // Endonyms straight from the locale panel — they need no translation, and they
    // are what a member of either language recognises.
    expect(screenSource).toContain("webLocaleRegionPanel");
    // The switch is document-only: it must not reset the whole app's language.
    expect(screenSource).not.toContain("setLocale");
  });
});
