import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/*
 * Money-path seam for the v2 (Gojek-pattern) GoGoLink sheet.
 *
 * Paste, resolve, mint, the consent wall, the auth redirect and analytics all
 * stay in CustomerGoLinkScreen. v2 is presentation only: one gated early
 * return hands a typed view model of the screen's EXISTING state, handlers and
 * overlays to GoLinkSheetV2. These source scans keep it that way:
 *   - exactly one gate, after every hook, so the rules of hooks hold and both
 *     presentations run the same effects (resolution, overlay motion);
 *   - the gate adds no side effects: no await, navigation, analytics, haptics,
 *     logging or state setter of its own;
 *   - the Shop Now closure, the guide and the consent wall exist ONCE and both
 *     presentations render that single copy, so the money path cannot drift
 *     between them;
 *   - the v2 result sheet gets the screen's own rate formatter and terms panel,
 *     so the rate string keeps one source.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(testDir, "../..");
const read = (relative: string) => fs.readFileSync(path.join(appRoot, relative), "utf8");

const screenSource = read("src/screens/CustomerGoLinkScreen.tsx");
const componentStart = screenSource.indexOf("export function CustomerGoLinkScreen(");
const componentEnd = screenSource.indexOf("\nexport function GoLinkGuidelineDialog(");
const component = screenSource.slice(componentStart, componentEnd);

const GATE = 'if (shellVariant === "v2" && !isDesktop && !isHomeSheet) {';
const GATE_RETURN = "return <GoLinkSheetV2 vm={vm} />;";
const LEGACY_RETURN = /return \(\s*<View\s+style=\{\[\s*styles\.viewport,/;
const LAST_HOOK = "useDismissableOverlayMotion(";

function gateBlock(): string {
  const gateAt = component.indexOf(GATE);
  const gateReturnAt = component.indexOf(GATE_RETURN, gateAt);
  return component.slice(gateAt, gateReturnAt + GATE_RETURN.length);
}

function occurrences(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

describe("golink v2 seam (presentation only)", () => {
  it("CustomerGoLinkScreen > the component slice is found", () => {
    expect(componentStart).toBeGreaterThan(-1);
    expect(componentEnd).toBeGreaterThan(componentStart);
  });

  it("CustomerGoLinkScreen > imports the shell variant hook and the v2 views", () => {
    expect(screenSource).toContain(
      'import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";',
    );
    expect(screenSource).toContain(
      'import { GoLinkSheetV2 } from "@mobile/screens/v2/golink/GoLinkSheetV2";',
    );
    expect(screenSource).toContain(
      'import { type GoLinkSheetV2ViewModel } from "@mobile/screens/v2/golink/goLinkSheetV2ViewModel";',
    );
    expect(screenSource).toContain(
      'import { GoLinkResultSheetV2 } from "@mobile/screens/v2/golink/GoLinkResultSheetV2";',
    );
  });

  it("CustomerGoLinkScreen > reads the shell variant once, unconditionally, before the gate", () => {
    expect(occurrences(component, "useCustomerShellVariant()")).toBe(1);
    expect(component).toContain("const shellVariant = useCustomerShellVariant();");
    expect(component.indexOf("useCustomerShellVariant()")).toBeLessThan(component.indexOf(GATE));
  });

  it("CustomerGoLinkScreen > has exactly one v2 gate, after the last hook and before the legacy return", () => {
    expect(occurrences(screenSource, 'shellVariant === "v2"')).toBe(1);
    const gateAt = component.indexOf(GATE);
    const lastHookAt = component.lastIndexOf(LAST_HOOK);
    const legacyReturnAt = component.search(LEGACY_RETURN);

    expect(gateAt).toBeGreaterThan(-1);
    expect(lastHookAt).toBeGreaterThan(-1);
    expect(legacyReturnAt).toBeGreaterThan(-1);
    expect(gateAt).toBeGreaterThan(lastHookAt);
    expect(gateAt).toBeLessThan(legacyReturnAt);
    // Rules of hooks: nothing from the gate to the end of the component may
    // call a hook, or the two presentations would run different hook lists.
    expect(component.slice(gateAt).match(/\buse[A-Z]\w*\(/g)).toBeNull();
  });

  it("CustomerGoLinkScreen > the gate only builds the view model from existing values and returns the v2 view", () => {
    const block = gateBlock();
    expect(block.length).toBeGreaterThan(GATE.length);

    for (const wiring of [
      "const vm: GoLinkSheetV2ViewModel = {",
      "pastedText: goLinkInput,",
      "errorKey: goLinkError,",
      "onPasteAndGo: handlePasteAndGo,",
      "onOpenGuide: openGoLinkGuide,",
      "onClose: () => runExitAnimation(),",
      "isClosing,",
      "backdropOpacity,",
      "sheetTranslateY,",
      "{guidelineOverlay}",
      "{goLinkResultOpen && goLinkResultHref ? (",
      "<GoLinkResultSheetV2",
      "apiUrl={env.apiUrl}",
      "formatCashbackLabel={goLinkCashbackLabel}",
      "href={goLinkResultHref}",
      "live={liveGoLink}",
      "match={goLinkMatch}",
      "onClose={closeGoLinkResult}",
      "onShopNow={shopNowFromGoLinkResult}",
      "productPreview={goLinkProductPreview}",
      "TermsPanel={GoLinkTermsPanel}",
      "{consentWallOverlay}",
    ]) {
      expect(block, wiring).toContain(wiring);
    }

    // The overlays keep the legacy stacking order: guide, result, consent wall.
    const guideAt = block.indexOf("{guidelineOverlay}");
    const resultAt = block.indexOf("<GoLinkResultSheetV2");
    const wallAt = block.indexOf("{consentWallOverlay}");
    expect(guideAt).toBeLessThan(resultAt);
    expect(resultAt).toBeLessThan(wallAt);
  });

  it("CustomerGoLinkScreen > the gate adds no side effects of its own", () => {
    const block = gateBlock();
    expect(block).not.toMatch(/\bawait\b/);
    expect(block).not.toContain("router.");
    expect(block).not.toMatch(/\btrack[A-Z]/);
    expect(block).not.toContain("haptics.");
    expect(block).not.toContain("console.");
    expect(block).not.toMatch(/\bset[A-Z]\w*\(/);
    // It never reaches the mint, the clipboard or the auth redirect directly.
    expect(block).not.toContain("openGoLinkTracked");
    expect(block).not.toContain("readClipboard");
    expect(block).not.toContain("buildLoginRedirectWithCallback");
    expect(block).not.toContain("requestLegalAcceptancePrompt");
  });

  it("CustomerGoLinkScreen > the money path, guide and consent wall exist exactly once", () => {
    for (const needle of [
      "<ShopRedirectOverlay",
      "<GoLinkResultDialog",
      "<GoLinkResultSheetV2",
      "<GoLinkGuidelineDialog",
      'buildLoginRedirectWithCallback("/golink")',
      "openGoLinkTracked(",
      "openGoLinkTrackedUrl(offer, pastedUrl)",
      "const shopNowFromGoLinkResult = () => {",
      "const closeGoLinkResult = () => {",
      "const openGoLinkGuide = () => {",
      "const guidelineOverlay = ",
      "const consentWallOverlay = ",
    ]) {
      expect(occurrences(component, needle), needle).toBe(1);
    }
    expect(screenSource.match(/if \(!liveGoLink\) \{\s*router\.push\(goLinkShopNowRoute\)/g)).toHaveLength(1);
  });

  it("CustomerGoLinkScreen > both presentations render the same shared handlers and overlays", () => {
    const legacy = component.slice(component.search(LEGACY_RETURN));
    expect(legacy).toContain("onPress={openGoLinkGuide}");
    expect(legacy).toContain("{guidelineOverlay}");
    expect(legacy).toContain("onClose={closeGoLinkResult}");
    expect(legacy).toContain("onShopNow={shopNowFromGoLinkResult}");
    expect(legacy).toContain("{consentWallOverlay}");
    expect(occurrences(component, "{guidelineOverlay}")).toBe(2);
    expect(occurrences(component, "{consentWallOverlay}")).toBe(2);
    expect(occurrences(component, "onShopNow={shopNowFromGoLinkResult}")).toBe(2);
    expect(occurrences(component, "onClose={closeGoLinkResult}")).toBe(2);
  });

  it("CustomerGoLinkScreen > the shared Shop Now closure keeps the legacy order: clear, fixtures, offer, auth, mint", () => {
    const start = component.indexOf("const shopNowFromGoLinkResult = () => {");
    const body = component.slice(start, component.indexOf("\n  };", start));
    const order = [
      "const pastedUrl = goLinkResultHref;",
      "const offer = goLinkMatch.offer;",
      "setGoLinkResultOpen(false);",
      'setGoLinkResultHref("");',
      "router.push(goLinkShopNowRoute);",
      "if (!offer) {",
      "if (!isAuthed) {",
      'router.push(buildLoginRedirectWithCallback("/golink") as never);',
      "void openGoLinkTrackedUrl(offer, pastedUrl);",
    ].map((step) => body.indexOf(step));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("CustomerGoLinkScreen > the consent wall keeps its #1390 props and never offers a retry", () => {
    const start = component.indexOf("const consentWallOverlay = ");
    const wall = component.slice(start, component.indexOf("/>", start) + 2);
    expect(wall).toContain("brand={goLinkConsentWallBrand(consentWallOffer)}");
    expect(wall).toContain('failureKind="consent"');
    expect(wall).toContain("logoUri={resolvePublicOfferLogo(consentWallOffer)}");
    expect(wall).toContain("onCancel={() => setConsentWallOffer(null)}");
    expect(wall).toContain("onReviewTerms={reviewTermsForConsentWall}");
    expect(wall).not.toContain("onRetry");
  });

  it("the route and the desktop shell stay untouched by the v2 seam", () => {
    const route = read("app/golink.tsx");
    expect(route).not.toContain("screens/v2/golink");
    expect(route).not.toContain("useCustomerShellVariant");
  });
});
