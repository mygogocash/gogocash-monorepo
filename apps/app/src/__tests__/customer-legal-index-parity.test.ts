import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => readFileSync(resolve(mobileRoot, relativePath), "utf8");
const screenSource = read("src/screens/CustomerLegalIndexScreen.tsx");

/**
 * The Legal documents index, brought onto the locked sub-page layout (owner call
 * 2026-08-15) alongside Terms of Service and Privacy Notice, so the three legal
 * pages read as one set.
 *
 * It is a LIST, not a document, so the sheet holds rows rather than an article —
 * and the rows had to stop being white cards, because a white card on a white
 * sheet leaves nothing but a faint outline.
 */
describe("Legal documents index (/legal)", () => {
  it("contract > given the route catalog > then the landmarks other suites pin are intact", () => {
    // frontend-user-flow-parity pins both of these; they must survive any restyle.
    expect(screenSource).toContain('testID="legal-document-index"');
    expect(screenSource).toContain("useLegalDocumentIndex");
  });

  it("back control > given a member opened the page > then it returns there, and never dead-ends", () => {
    /*
     * The page now mounts the FRAME, not just its bar.
     *
     * This assertion used to end `not.toMatch(/<ProfileSubPageFrame[\s>]/)`,
     * reasoning that "the frame itself would trip subpage-content-rhythm and
     * strip this page's own chrome". Neither held once it was tried:
     * `subpage-content-rhythm` accounts for a page on the frame rather than
     * rejecting it — that is what its FRAME_PAGES list is for — and the chrome
     * the frame supplies is the chrome this page was hand-rolling.
     *
     * The back contract is unchanged and still pinned: public route, so a
     * signed-out reader is never pushed at the guarded /profile.
     */
    expect(screenSource).toMatch(/<ProfileSubPageFrame[\s>]/);
    expect(screenSource).toContain("router.canGoBack()");
    expect(screenSource).toMatch(/router\.replace\(session \? "\/profile" : "\/"\)/);
    expect(screenSource).toContain("onBackPress={goBackFromIndex}");
  });

  it("content surface > given the phone > then it is the same sheet as its siblings", () => {
    /*
     * It IS the siblings' sheet now, rather than a copy of it declared here.
     * `listSheet` re-stated `colors.card`, a 34pt top radius and `flexGrow: 1`
     * — the frame's `sheet`, value for value — so a change to the real one
     * silently missed this page. The copy is gone; what is pinned is that the
     * page no longer keeps one.
     */
    expect(screenSource).not.toContain("listSheet");
    expect(screenSource).not.toMatch(/borderTopLeftRadius:\s*34/);
  });

  it("rows > given a white sheet > then rows are separated by rules, not by white cards", () => {
    // The old rows painted colors.card on a colors.background page. On the sheet that
    // is white on white: the card disappears and only its 1px outline survives.
    expect(screenSource).not.toMatch(/row:\s*\{[^}]*backgroundColor:\s*colors\.card/);
    expect(screenSource).toMatch(/row:\s*\{[^}]*borderBottomWidth/);
    // Row idiom the legal MENU already uses: a 56pt target with a trailing chevron.
    expect(screenSource).toMatch(/row:\s*\{[^}]*minHeight:\s*56/);
    expect(screenSource).toContain("ChevronRightIcon");
  });

  it("chrome > given the page was bare > then it carries what its siblings carry", () => {
    /*
     * Still carried — by the frame, which mounts the bottom nav through its
     * shell and owns the safe-area insets. The page declaring them itself is
     * what made it a clone.
     */
    const frame = read("src/components/ProfileSubPageFrame.tsx");
    expect(frame).toContain("useSafeAreaInsets");
    expect(screenSource).not.toContain("CustomerMobileBottomNav");
  });

  it("chrome > given the route chrome already mounts a header > then this page does not mount a second", () => {
    /*
     * This assertion used to read `toContain("CustomerDesktopHeader")`, added so
     * the page would carry "what its siblings carry". The siblings do self-mount
     * — but /privacy-notice and /terms-of-service are in
     * `desktopSelfChromePathnames`, so CustomerDesktopRouteChrome skips them and
     * their own header is the only one. /legal is NOT on that list, so the route
     * chrome mounts one for it and the copied self-mount made two, stacked, on
     * every desktop visit.
     *
     * The general rule now lives in desktop-header-single-mount.test.ts, which
     * derives it from the route table instead of from this pairwise comparison.
     */
    expect(screenSource).not.toContain("CustomerDesktopHeader");
  });

  it("copy > given a Thai member > then the page speaks Thai through the catalog", () => {
    // It used to branch on the raw locale and inline both languages, which no catalog
    // or coverage suite can see. tc() is how every other screen resolves copy.
    expect(screenSource).toContain("useCopy");
    expect(screenSource).not.toMatch(/locale === "th" \?/);
    expect(translateCopy("Legal documents", "th")).not.toBe("Legal documents");
    expect(
      translateCopy(
        "Review the current terms, privacy notice, and other published policies.",
        "th",
      ),
    ).not.toBe("Review the current terms, privacy notice, and other published policies.");
  });

  /*
   * Caught in the browser, not by a test: the rows crashed the whole route with
   * "[expo-router]: You are passing an array of styles to a child of <Slot>".
   * `Link asChild` clones its child, and a raw style array blanks the page — the
   * same trap ProfileSubPageFrame documents on its back row. A source pin, because
   * only a real expo-router Slot reproduces it.
   */
  it("row styles > given Link asChild clones the row > then the style is flattened", () => {
    expect(screenSource).toMatch(/style=\{StyleSheet\.flatten\(\[/);
    expect(screenSource).not.toMatch(/<Pressable[\s\S]{0,200}?style=\{\[\s*styles\.row/);
  });

  it("version line > given a published document > then the date is readable, not an ISO stamp", () => {
    // Shipped as "v2.2 • 2026-08-01T17:00:00.000Z".
    expect(screenSource).not.toMatch(/\$\{document\.effectiveAt\}/);
    expect(screenSource).toContain("formatLegalEffectiveDate");
  });
});
