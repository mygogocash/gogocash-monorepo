import { describe, expect, it } from "vitest";

import {
  brandAssets,
  brandBreakpoints,
  brandColors,
  brandFooterDefinition,
  brandHeaderNavItems,
  brandLocaleRegion,
  brandSocialLinks,
  brandTokens,
  brandWindowLayout,
  createBrandShell,
  getCustomerDestinationPath,
  LEARN_CENTER_PUBLIC_HREF,
  resolveBrandDestination,
  resolveBrandSearchHref,
  resolveBrandShellOrigins,
} from "../index";

describe("@gogocash/brand-shell", () => {
  it("resolves the canonical preview and production origins", () => {
    expect(resolveBrandShellOrigins({ environment: "preview" })).toEqual({
      customer: "https://preview.gogocash.co",
    });
    expect(resolveBrandShellOrigins({ environment: "production" })).toEqual({
      customer: "https://app.gogocash.co",
    });
  });

  it("supports validated local and Railway origin overrides", () => {
    expect(
      resolveBrandShellOrigins({
        environment: "local",
        customerOrigin: "https://app-staging.gogocash.co/",
      }),
    ).toEqual({
      customer: "https://app-staging.gogocash.co",
    });

    expect(() =>
      resolveBrandShellOrigins({
        environment: "preview",
        customerOrigin: "javascript:alert(1)",
      }),
    ).toThrow("customerOrigin must use http or https");
  });

  it("resolves destination IDs without hardcoded production customer hosts for Learn", () => {
    const previewConfig = { environment: "preview" } as const;

    expect(LEARN_CENTER_PUBLIC_HREF).toBe("https://docs.gogocash.co/");
    expect(resolveBrandDestination("customer-fashion", previewConfig)).toBe(
      "https://preview.gogocash.co/category/Fashion",
    );
    expect(resolveBrandDestination("learn-center", previewConfig)).toBe(
      LEARN_CENTER_PUBLIC_HREF,
    );
    expect(resolveBrandDestination("system-status", previewConfig)).toBe(
      "https://status.gogocash.co/",
    );
    expect(getCustomerDestinationPath("customer-privacy-notice")).toBe(
      "/privacy-notice",
    );
    expect(getCustomerDestinationPath("customer-cookie-settings")).toBe(
      "/privacy-center",
    );
  });

  it("encodes customer search input through the shared resolver", () => {
    expect(
      resolveBrandSearchHref("  health & beauty  ", { environment: "preview" }),
    ).toBe("https://preview.gogocash.co/search?q=health+%26+beauty");
    expect(resolveBrandSearchHref("   ", { environment: "production" })).toBe(
      "https://app.gogocash.co/search",
    );
  });

  it("builds a resolved shell while preserving shared ordering and labels", () => {
    const shell = createBrandShell({ environment: "preview" });

    expect(shell.headerNavItems.map((item) => item.label)).toEqual(
      brandHeaderNavItems.map((item) => item.label),
    );
    expect(shell.footer.sections.map((section) => section.title)).toEqual(
      brandFooterDefinition.sections.map((section) => section.title),
    );
    expect(shell.footer.socialLinks).toEqual(brandSocialLinks);
    expect(
      shell.footer.sections
        .flatMap((section) => section.items)
        .find((item) => item.label === "Learn Center"),
    ).toMatchObject({
      destinationId: "learn-center",
      href: LEARN_CENTER_PUBLIC_HREF,
    });
    expect(
      shell.footer.sections
        .flatMap((section) => section.items)
        .find((item) => item.label === "Help Center"),
    ).toMatchObject({
      destinationId: "line-official",
      href: "https://lin.ee/7om5sAr",
    });
    expect(
      shell.footer.sections
        .flatMap((section) => section.items)
        .find((item) => item.label === "Cookie Settings"),
    ).toMatchObject({
      destinationId: "customer-cookie-settings",
      href: "https://preview.gogocash.co/privacy-center",
    });
    const legalLabels = shell.footer.sections
      .flatMap((section) => section.items)
      .map((item) => item.label)
      .filter((label) => label.startsWith("Terms"));
    expect(legalLabels).toEqual(["Terms of Service"]);
  });

  it("keeps the brand foundation aligned with the customer CI", () => {
    expect(brandColors.primary).toBe("#00CC99");
    expect(brandColors.ink).toBe("#3B3B3B");
    expect(brandBreakpoints.desktop).toBe(1024);
    expect(brandBreakpoints.wide).toBe(1440);
  });

  it("exports brandWindowLayout dual-pane tokens", () => {
    expect(brandWindowLayout.dualPaneMinWidth).toBe(840);
    expect(brandWindowLayout.expandedMinWidth).toBe(1200);
    expect(brandTokens.windowLayout).toEqual(brandWindowLayout);
  });

  it("resolveBrandDestination > given currentOrigin matching destination origin > then returns root-relative path", () => {
    const customerConfig = {
      environment: "production" as const,
      currentOrigin: "https://app.gogocash.co",
    };

    expect(resolveBrandDestination("customer-privacy-notice", customerConfig)).toBe(
      "/privacy-notice",
    );
    expect(resolveBrandDestination("customer-home", customerConfig)).toBe("/");
    expect(resolveBrandDestination("learn-center", customerConfig)).toBe(
      LEARN_CENTER_PUBLIC_HREF,
    );
    expect(
      resolveBrandDestination("customer-cookie-settings", customerConfig),
    ).toBe("/privacy-center");
  });

  it("resolveBrandSearchHref > given currentOrigin on customer > then keeps query and stays relative", () => {
    expect(
      resolveBrandSearchHref("cashback", {
        environment: "production",
        currentOrigin: "https://app.gogocash.co",
      }),
    ).toBe("/search?q=cashback");
  });

  it("brandLocaleRegion > given the shared chooser > then mirrors shipped locale packs only", () => {
    expect(brandLocaleRegion.languages.map((language) => language.code)).toEqual(
      ["en", "th", "vi"],
    );
    expect(brandLocaleRegion.languages.map((language) => language.label)).toEqual(
      ["English", "ไทย", "Tiếng Việt"],
    );
    // Unshipped identity packs (fil/lo/id/ms) stay out of the picker.
    expect(brandLocaleRegion.regions.map((region) => region.code)).toEqual([
      "TH",
      "TW",
      "CN",
      "JP",
      "SG",
      "MY",
      "MM",
      "ID",
      "PH",
      "VN",
      "LA",
      "SEA",
    ]);
    expect(brandLocaleRegion.defaultLanguage).toBe("th");
    expect(createBrandShell({ environment: "preview" }).localeRegion).toBe(
      brandLocaleRegion,
    );
  });

  it("brandAssets > given quest and cloudflare chrome > then declare web sourceHints", () => {
    expect(brandAssets.questHeader.sourceHints.web).toBe(
      "/brand/quest-header.png",
    );
    expect(brandAssets.cloudflareLogo.sourceHints.web).toBe(
      "/brand/cloudflare-logo.png",
    );
  });

  it("production customer origin > given dual-host product > then prefers app.gogocash.co for session continuity", () => {
    expect(resolveBrandShellOrigins({ environment: "production" }).customer).toBe(
      "https://app.gogocash.co",
    );
  });
});
