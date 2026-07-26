import { describe, expect, it } from "vitest";

import {
  brandBreakpoints,
  brandColors,
  brandFooterDefinition,
  brandHeaderNavItems,
  brandSocialLinks,
  createBrandShell,
  getCustomerDestinationPath,
  resolveBrandDestination,
  resolveBrandSearchHref,
  resolveBrandShellOrigins,
} from "../index";

describe("@gogocash/brand-shell", () => {
  it("resolves the canonical preview and production origins", () => {
    expect(resolveBrandShellOrigins({ environment: "preview" })).toEqual({
      customer: "https://preview.gogocash.co",
      learn: "https://learn-preview.gogocash.co",
    });
    expect(resolveBrandShellOrigins({ environment: "production" })).toEqual({
      customer: "https://gogocash.co",
      learn: "https://learn.gogocash.co",
    });
  });

  it("supports validated local and Railway origin overrides", () => {
    expect(
      resolveBrandShellOrigins({
        environment: "local",
        customerOrigin: "https://app.dev.gogocash.co/",
        learnOrigin: "https://learn.dev.gogocash.co",
      }),
    ).toEqual({
      customer: "https://app.dev.gogocash.co",
      learn: "https://learn.dev.gogocash.co",
    });

    expect(() =>
      resolveBrandShellOrigins({
        environment: "preview",
        customerOrigin: "javascript:alert(1)",
      }),
    ).toThrow("customerOrigin must use http or https");
    expect(() =>
      resolveBrandShellOrigins({
        environment: "preview",
        learnOrigin: "https://learn-preview.gogocash.co/unsafe/path",
      }),
    ).toThrow("learnOrigin must be an origin");
  });

  it("resolves destination IDs without hardcoded production links", () => {
    const previewConfig = { environment: "preview" } as const;

    expect(resolveBrandDestination("customer-fashion", previewConfig)).toBe(
      "https://preview.gogocash.co/category/Fashion",
    );
    expect(resolveBrandDestination("learn-home", previewConfig)).toBe(
      "https://learn-preview.gogocash.co/",
    );
    expect(resolveBrandDestination("system-status", previewConfig)).toBe(
      "https://status.gogocash.co/",
    );
    expect(getCustomerDestinationPath("customer-privacy-policy")).toBe(
      "/privacy-policy",
    );
  });

  it("encodes customer search input through the shared resolver", () => {
    expect(
      resolveBrandSearchHref("  health & beauty  ", { environment: "preview" }),
    ).toBe("https://preview.gogocash.co/search?q=health+%26+beauty");
    expect(resolveBrandSearchHref("   ", { environment: "production" })).toBe(
      "https://gogocash.co/search",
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
      destinationId: "learn-home",
      href: "https://learn-preview.gogocash.co/",
    });
  });

  it("keeps the brand foundation aligned with the customer CI", () => {
    expect(brandColors.primary).toBe("#00CC99");
    expect(brandColors.ink).toBe("#3B3B3B");
    expect(brandBreakpoints.desktop).toBe(1024);
    expect(brandBreakpoints.wide).toBe(1440);
  });
});
