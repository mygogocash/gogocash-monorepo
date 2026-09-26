import { describe, expect, it } from "vitest";

import { safeHttpsUrl, safeHttpUrl } from "@mobile/api/safeHttpUrl";

/**
 * Backend-supplied click-out URLs open over https: a plain-http value is
 * upgraded, and only the scheme changes so tracking parameters survive intact.
 */
describe("safeHttpsUrl", () => {
  it("https > given an https url > then it is returned unchanged", () => {
    expect(safeHttpsUrl("https://invol.co/aff_m?offer_id=1&aff_id=2&sub_id=x#t")).toBe(
      "https://invol.co/aff_m?offer_id=1&aff_id=2&sub_id=x#t",
    );
  });

  it("http > given a plain-http url > then only the scheme is upgraded", () => {
    expect(
      safeHttpsUrl("http://invol.co/aff_m?offer_id=1&aff_id=2&url=http%3A%2F%2Fshop.example%2Fp"),
    ).toBe(
      "https://invol.co/aff_m?offer_id=1&aff_id=2&url=http%3A%2F%2Fshop.example%2Fp",
    );
  });

  it("http > given an upper-case scheme > then it is upgraded to https", () => {
    expect(safeHttpsUrl("HTTP://Partner.Example/Promo")).toBe(
      "https://Partner.Example/Promo",
    );
    expect(safeHttpsUrl("HTTPS://partner.example/promo")).toBe(
      "https://partner.example/promo",
    );
  });

  it("whitespace > given surrounding spaces > then the trimmed url is returned", () => {
    expect(safeHttpsUrl("  http://partner.example/x  ")).toBe(
      "https://partner.example/x",
    );
  });

  it.each([
    ["userinfo", "http://user:pw@partner.example/"],
    ["intent scheme", "intent://scan/#Intent;scheme=zxing;end"],
    ["javascript scheme", "javascript:alert(1)"],
    ["app scheme", "shopeeth://product/1"],
    ["relative path", "/quest"],
    ["empty", "   "],
  ])("refused > given %s > then null", (_label, value) => {
    expect(safeHttpsUrl(value)).toBeNull();
  });

  it("refused > given a non-string > then null", () => {
    expect(safeHttpsUrl(undefined)).toBeNull();
    expect(safeHttpsUrl(42)).toBeNull();
  });

  it("safeHttpUrl > given plain http > then existing callers still receive the value unchanged", () => {
    // GoLink mint targets and the tracking-link fallback keep their contract.
    expect(safeHttpUrl("http://lazada.co.th/item/456")).toBe(
      "http://lazada.co.th/item/456",
    );
  });
});
