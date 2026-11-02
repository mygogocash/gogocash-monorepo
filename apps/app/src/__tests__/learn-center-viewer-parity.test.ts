import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import overlayEn from "../messages/mobile-overlay.en.json";
import overlayTh from "../messages/mobile-overlay.th.json";
import { learnCenterGuideLinks } from "@mobile/design/webDesignParity";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/**
 * Owner decision (2026-08-15): the two Missing Orders guide cards open the
 * public Learn Center INSIDE the app — bottom sheet on mobile (design B),
 * centered card on desktop (design C) — with an "Open in browser" escape
 * hatch. The LINE support card keeps opening the LINE app externally.
 */
describe("learn center in-app viewer", () => {
  it("guide links > given the shopping and guide cards > then they target the public Learn Center", () => {
    expect(learnCenterGuideLinks.shopping).toBe(
      "https://gogocash.gitbook.io/doc/learn-center/how-to-shopping",
    );
    expect(learnCenterGuideLinks.guide).toBe("https://docs.gogocash.co/");
  });

  it("missing orders > given the cashback card > then it opens the in-app viewer", () => {
    const screen = readMobileFile("src/screens/CustomerMissingOrdersScreen.tsx");

    expect(screen).toContain("LearnCenterViewer");
    expect(screen).toMatch(/learnCenterGuideLinks\.shopping/);
    expect(screen).toMatch(/<ShortcutCard[\s\S]*?onPress=\{/);
    // The guide-hub link left this screen when the second card became Terms &
    // Conditions (owner, 2026-08-15). It is a route push now, not a viewer URL —
    // see shortcut-card-destinations.test.ts.
    expect(screen).not.toMatch(/learnCenterGuideLinks\.guide/);
  });

  it("viewer > given a phone width > then it is design B: a bottom sheet with grabber and 26pt top corners", () => {
    const viewer = readMobileFile("src/components/LearnCenterViewer.tsx");

    expect(viewer).toMatch(/viewerSheet:\s*\{[^}]*borderTopLeftRadius:\s*26/);
    expect(viewer).toMatch(/viewerSheet:\s*\{[^}]*borderTopRightRadius:\s*26/);
    expect(viewer).toMatch(/viewerSheet:\s*\{[^}]*height:\s*"88%"/);
    expect(viewer).toContain("viewerGrabber");
  });

  it("viewer > given a desktop width > then it is design C: a centered card with 24pt corners", () => {
    const viewer = readMobileFile("src/components/LearnCenterViewer.tsx");

    expect(viewer).toContain("mobileShellLayout.desktopBreakpoint");
    expect(viewer).toMatch(/viewerModalCard:\s*\{[^}]*borderRadius:\s*24/);
    expect(viewer).toMatch(/viewerModalCard:\s*\{[^}]*height:\s*"86%"/);
    expect(viewer).toMatch(/viewerModalCard:\s*\{[^}]*maxWidth:/);
  });

  it("viewer > given the locked design system > then close is a 40pt circle and the escape hatch is an underlined link", () => {
    const viewer = readMobileFile("src/components/LearnCenterViewer.tsx");

    expect(viewer).toMatch(
      /viewerCloseButton:\s*\{[^}]*borderRadius:\s*radii\.chip[^}]*height:\s*40[^}]*width:\s*40/,
    );
    expect(viewer).toMatch(/viewerEscapeLink:\s*\{[^}]*textDecorationLine:\s*"underline"/);
    expect(viewer).toContain("openExternalUrl(");
    // Android back must close the Modal instead of dead-ending (repo convention).
    expect(viewer).toMatch(/onRequestClose=\{onClose\}/);
  });

  it("viewer web content > given plain-http dev hosting > then it falls back instead of a blank blocked iframe", () => {
    const web = readMobileFile("src/components/GuideWebContent.tsx");

    // GitBook only allows https ancestors (frame-ancestors https:), so the
    // http dev preview must show the fallback panel, not a silently dead frame.
    expect(web).toContain('protocol === "https:"');
    expect(web).toContain("<iframe");
  });

  it("viewer native content > given the phone app > then it renders the real WebView in a private data store", () => {
    const native = readMobileFile("src/components/GuideWebContent.native.tsx");

    expect(native).toContain('from "react-native-webview"');
    // App Review 5.1.2(i): the guide keeps no cookies or website data after
    // it closes.
    // Only a bare `incognito` prop or `incognito={true}` passes.
    expect(native).toMatch(
      /<WebView\b(?:(?!\/>)[\s\S])*?\n\s*incognito(?:=\{true\})?(?=\s|\/?>)/,
    );
  });

  it("external links > given two openers existed > then both cards and LINE share one helper", () => {
    const support = readMobileFile("src/components/ContactSupportSection.tsx");

    expect(support).toContain('from "@mobile/components/openExternalUrl"');
    expect(support).not.toContain("function openExternalUrl");
  });

  it("copy > given the viewer strings > then Thai translations ship with the English", () => {
    const en = overlayEn as Record<string, string>;
    const th = overlayTh as Record<string, string>;
    const thaiScript = /[฀-๿]/;

    expect(en.learnCenterViewerTitle).toBe("Learn Center");
    expect(en.learnCenterOpenInBrowser).toBe("Open in browser");
    expect(en.learnCenterCloseGuide).toBe("Close guide");
    expect(th.learnCenterViewerTitle).toMatch(thaiScript);
    expect(th.learnCenterOpenInBrowser).toMatch(thaiScript);
    expect(th.learnCenterCloseGuide).toMatch(thaiScript);
  });
});
