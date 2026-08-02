import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { createBrandShell } from "@gogocash/brand-shell";

import {
  brandFooterDefinition,
  brandHeaderNavItems,
  brandSocialLinks,
  getDesktopFooterHorizontalPadding,
  getDesktopShellOffset,
  getWebLearnCenterHref,
  resolveWebBrandShellEnvironment,
  webDesktopFooter,
  webDesktopHeaderNavItems,
} from "../design/webDesignParity";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("getDesktopFooterHorizontalPadding", () => {
  it("getDesktopFooterHorizontalPadding > given viewport width > then adds inner padding to shell offset", () => {
    const width = 1590;
    expect(getDesktopShellOffset(width)).toBe(75);
    expect(getDesktopFooterHorizontalPadding(width, 16)).toBe(91);
  });
});

describe("CustomerDesktopFooterSlot default breakout", () => {
  it("CustomerDesktopFooterSlot > given no horizontalPadding > then uses shell offset helper", () => {
    const slot = readMobileFile("src/components/CustomerDesktopFooterSlot.tsx");

    expect(slot).toContain("getDesktopFooterHorizontalPadding");
    expect(slot).toContain(
      "horizontalPadding ?? getDesktopFooterHorizontalPadding",
    );
    expect(slot).toContain("CustomerDesktopFooter");
  });
});

describe("webDesktopFooter contract", () => {
  it("CustomerDesktopFooter > merges validated API-managed legal links into Resources", () => {
    const footer = readMobileFile("src/components/CustomerDesktopFooter.tsx");
    expect(footer).toContain("useLegalFooterSections");
    expect(footer).toContain("footerSections.map");
  });

  it("webDesktopFooter > given the shared footer model > then includes all public sections and social links", () => {
    // Aligned with the gogocash-landing-page footer (2026-07-22): "Products" -> "Company"
    // and a new "Agents" column (sitemap.md / llms.txt / skills.md / rss.xml).
    expect(webDesktopFooter.sections.map((section) => section.title)).toEqual([
      "Live on Platform",
      "Company",
      "Resources",
      "Agents",
    ]);
    expect(webDesktopFooter.socialLinks.map((link) => link.label)).toEqual([
      "X",
      "Discord",
      "Telegram",
      "Line",
      "Threads",
      "LinkedIn",
      "GitHub",
      "YouTube",
    ]);
    expect(webDesktopFooter.cloudflare.label).toBe("Secured by");
    expect(webDesktopFooter.disclaimer.length).toBeGreaterThan(20);
  });

  it("Learn Center destination > given preview and production builds > then opens the public GitBook docs", () => {
    expect(resolveWebBrandShellEnvironment({ appEnv: "staging" })).toBe(
      "preview",
    );
    const gitbookDocs = "https://gogocash.gitbook.io/doc";
    expect(
      getWebLearnCenterHref({
        appEnv: "preview",
        frontendUrl: "https://preview.gogocash.co",
      }),
    ).toBe(gitbookDocs);
    expect(
      getWebLearnCenterHref({
        appEnv: "production",
        frontendUrl: "https://gogocash.co",
      }),
    ).toBe(gitbookDocs);
    expect(getWebLearnCenterHref({ appEnv: "local" })).toBe(gitbookDocs);
  });

  it("shared brand shell > given Expo compatibility exports > then header footer and social ordering cannot drift", () => {
    expect(webDesktopHeaderNavItems.map((item) => item.label)).toEqual(
      brandHeaderNavItems.map((item) => item.label),
    );
    expect(webDesktopFooter.sections.map((section) => section.title)).toEqual(
      brandFooterDefinition.sections.map((section) => section.title),
    );
    expect(webDesktopFooter.socialLinks.map((link) => link.label)).toEqual(
      brandSocialLinks.map((link) => link.label),
    );
    expect(
      webDesktopFooter.sections.flatMap((section) =>
        section.items.map((item) => item.label),
      ),
    ).toEqual(
      brandFooterDefinition.sections.flatMap((section) =>
        section.items.map((item) => item.label),
      ),
    );
  });

  it("shared brand shell > given production currentOrigin on app host > then Expo footer hrefs match createBrandShell", () => {
    const shell = createBrandShell({
      environment: "production",
      currentOrigin: "https://app.gogocash.co",
    });

    const expoItems = webDesktopFooter.sections.flatMap((section) =>
      section.items.map((item) => ({
        label: item.label,
        href: item.href,
        external: "external" in item ? Boolean(item.external) : false,
      })),
    );
    const shellItems = shell.footer.sections.flatMap((section) =>
      section.items.map((item) => ({
        label: item.label,
        href: item.href,
        external: Boolean(item.external),
      })),
    );

    expect(expoItems).toEqual(shellItems);
    expect(shell.footer.cloudflare.asset).toBe(
      webDesktopFooter.cloudflare.asset,
    );
    expect(shell.footer.cloudflare.href).toBe(webDesktopFooter.cloudflare.href);
  });
});

describe("desktop footer unification across screens", () => {
  it("self-chrome screens > given desktop footers > then none use horizontalPadding={0}", () => {
    const screens = [
      "src/screens/CustomerPrivacyNoticeScreen.tsx",
      "src/screens/CustomerLinkCashbackScreen.tsx",
      "src/screens/CustomerMyCashbackSignInScreen.tsx",
      "src/screens/CustomerAccountSetupScreen.tsx",
    ];

    for (const screenPath of screens) {
      const source = readMobileFile(screenPath);
      expect(source, screenPath).toContain("CustomerDesktopFooterSlot");
      expect(source, screenPath).not.toContain("horizontalPadding={0}");
    }
  });

  it("public legal screens > given full-width page gutter only > then footer breakout skips shell offset", () => {
    // Same class as auth (#945): ScrollView is viewport-wide with only
    // desktopContentHorizontalPadding. Adding getDesktopShellOffset double-counts
    // the 1440 centering gap and leaves a right-side grey strip.
    const screens = [
      "src/screens/CustomerPrivacyNoticeScreen.tsx",
      "src/screens/CustomerTermsOfServiceScreen.tsx",
    ];

    for (const screenPath of screens) {
      const source = readMobileFile(screenPath);
      expect(source, screenPath).toContain(
        "horizontalPadding={mobileShellLayout.desktopContentHorizontalPadding}",
      );
      expect(source, screenPath).not.toContain(
        "innerPadding={mobileShellLayout.desktopContentHorizontalPadding}",
      );
    }
  });
});
