import { afterEach, describe, expect, it, vi } from "vitest";

import { gtagPageFields } from "@mobile/analytics/destinations/gtagLoader";

/**
 * #5031: gtagPageFields names the page for each GA4 hit. The sign-in, reset and
 * invite parameters and the fragment must not reach Google, and a clean page
 * must come back unchanged. No existing test covered gtagPageFields, so this
 * file stubs the address and the referrer as globals (node environment).
 */
function landOn(href: string, referrer = ""): void {
  vi.stubGlobal("window", { location: { href } });
  vi.stubGlobal("document", { referrer });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("gtagPageFields > sign-in, reset and invite parameters never reach GA4 (#5031)", () => {
  it("R-GA1: page_location loses the codes and the fragment and keeps the rest of the address", () => {
    landOn(
      "https://app.gogocash.co/auth/callback?code=GA4CODE&state=GA4STATE&keep=1#tgWebAppData=GA4TG",
    );

    const { page_location } = gtagPageFields();
    expect(page_location).toBeDefined();
    for (const value of ["GA4CODE", "GA4STATE", "GA4TG", "#"]) {
      expect(page_location).not.toContain(value);
    }
    expect(page_location).toContain("keep=1");
    expect(page_location).toContain("/auth/callback");
  });

  it("R-GA2: page_location keeps none of the reset, token and contact values", () => {
    landOn(
      "https://app.gogocash.co/auth/callback?oobCode=GA4OOB&referral_id=GA4REF&token=GA4TOK&access_token=GA4AT&id_token=GA4ID&email=a%40b.c&phone=0812345678",
    );

    const { page_location } = gtagPageFields();
    expect(page_location).toBeDefined();
    for (const value of [
      "GA4OOB",
      "GA4REF",
      "GA4TOK",
      "GA4AT",
      "GA4ID",
      "a%40b.c",
      "a@b.c",
      "0812345678",
    ]) {
      expect(page_location).not.toContain(value);
    }
  });

  it("R-GA3: page_referrer drops a code the referrer carried", () => {
    landOn(
      "https://app.gogocash.co/shops",
      "https://app.gogocash.co/?code=GA4REFCODE",
    );

    const { page_referrer } = gtagPageFields();
    expect(page_referrer).toBeDefined();
    expect(page_referrer).not.toContain("GA4REFCODE");
  });

  it("PIN-GA1: a clean address and a clean referrer come back unchanged", () => {
    landOn("https://app.gogocash.co/shops?q=shoes", "https://app.gogocash.co/");

    expect(gtagPageFields()).toStrictEqual({
      page_location: "https://app.gogocash.co/shops?q=shoes",
    });
  });

  it("PIN-GA2: a chat link's context and raw src are still removed when a sensitive parameter is present too", () => {
    landOn(
      "https://app.gogocash.co/wallet/support?context=missing_order:abc123&src=ga4probe&code=GA4CODE2&keep=1",
    );

    const { page_location } = gtagPageFields();
    expect(page_location).not.toContain("context=");
    expect(page_location).not.toContain("src=");
    expect(page_location).toContain("keep=1");
  });
});
