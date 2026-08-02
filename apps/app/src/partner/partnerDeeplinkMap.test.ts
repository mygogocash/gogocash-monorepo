import { describe, expect, it } from "vitest";

import {
  isPartnerDeeplinkAllowed,
  listRegisteredPartnerDeeplinkKeys,
  resolvePartnerDeeplinkUrl,
} from "./partnerDeeplinkMap";

describe("partnerDeeplinkMap", () => {
  describe("resolvePartnerDeeplinkUrl", () => {
    it("given a known minipay key > returns the canonical https URL", () => {
      expect(resolvePartnerDeeplinkUrl("minipay")).toBe(
        "https://app.gogocash.co/partner/minipay",
      );
    });

    it("given whitespace or mixed case > still resolves", () => {
      expect(resolvePartnerDeeplinkUrl("  MiniPay ")).toBe(
        "https://app.gogocash.co/partner/minipay",
      );
    });

    it("given an unknown key > returns null (fail-closed)", () => {
      expect(resolvePartnerDeeplinkUrl("evilcoin")).toBeNull();
    });

    it("given empty or non-string input > returns null", () => {
      expect(resolvePartnerDeeplinkUrl("")).toBeNull();
      expect(resolvePartnerDeeplinkUrl("   ")).toBeNull();
      expect(resolvePartnerDeeplinkUrl(null)).toBeNull();
      expect(resolvePartnerDeeplinkUrl(undefined)).toBeNull();
    });
  });

  describe("isPartnerDeeplinkAllowed", () => {
    it("given the canonical https URL > accepts it", () => {
      expect(
        isPartnerDeeplinkAllowed(
          "minipay",
          "https://app.gogocash.co/partner/minipay",
        ),
      ).toBe(true);
    });

    it("given the alternate native gogocash:// URL > accepts it", () => {
      expect(isPartnerDeeplinkAllowed("minipay", "gogocash://minipay")).toBe(
        true,
      );
    });

    it("given a suffixed variant > rejects it (exact match, no prefixes)", () => {
      // A prefix check would let a compromised catalog inject ?next=<attacker>
      // and pass; the whitelist is byte-for-byte.
      expect(
        isPartnerDeeplinkAllowed(
          "minipay",
          "https://app.gogocash.co/partner/minipay?next=https://evil",
        ),
      ).toBe(false);
    });

    it("given the wrong (never-ours) gogocash.app domain > rejects it", () => {
      // Guarding the delivery-mandate footgun explicitly — nobody should
      // introduce this typo without a red test.
      expect(
        isPartnerDeeplinkAllowed(
          "minipay",
          "https://gogocash.app/partner/minipay",
        ),
      ).toBe(false);
    });

    it("given an unknown key > rejects any URL", () => {
      expect(
        isPartnerDeeplinkAllowed(
          "evilcoin",
          "https://app.gogocash.co/partner/minipay",
        ),
      ).toBe(false);
    });

    it("given empty inputs > rejects them", () => {
      expect(isPartnerDeeplinkAllowed("", "https://app.gogocash.co")).toBe(false);
      expect(isPartnerDeeplinkAllowed("minipay", "")).toBe(false);
      expect(isPartnerDeeplinkAllowed("minipay", null)).toBe(false);
    });
  });

  describe("listRegisteredPartnerDeeplinkKeys", () => {
    it("advertises the minipay partner", () => {
      // Not gating navigation with this — just a coverage receipt that the
      // whitelist has the expected members. New partners appended by later
      // phases will need this test extended alongside their entry.
      expect(listRegisteredPartnerDeeplinkKeys()).toEqual(["minipay"]);
    });
  });
});
