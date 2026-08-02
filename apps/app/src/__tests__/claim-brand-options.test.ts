import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const resourceSource = fs.readFileSync(
  path.join(mobileRoot, "src/account/useClaimBrandOptions.ts"),
  "utf8",
);

/**
 * #1093 — the Missing Conversions brand dropdown had two defects: no search, and
 * an incomplete list (Shopee and Lazada absent). The list now comes from
 * `GET /offer/claim-brands`, which returns every brand — live or not — in name
 * order and unpaginated.
 */
describe("claim brand options resource (#1093)", () => {
  it("calls the dedicated claim-brand route, not public browse", () => {
    expect(resourceSource).toContain("/offer/claim-brands");
    expect(resourceSource).not.toContain("buildOfferSearchPath");
    expect(resourceSource).not.toContain("CATEGORY_OFFER_BROWSE_LIMIT");
  });

  it("requests no page or limit — the whole list ships so search is local", () => {
    // Assert the built path, not the file text: the docblock explains the
    // `limit=80` slice this replaced and would match a naive regex.
    const builtPaths = [...resourceSource.matchAll(/`(\/offer\/[^`]*)`/g)].map(
      (match) => match[1],
    );

    expect(builtPaths.length).toBeGreaterThan(0);
    for (const builtPath of builtPaths) {
      expect(builtPath).not.toContain("limit=");
      expect(builtPath).not.toContain("page=");
    }
  });

  it("region-filters the same way browse does", () => {
    expect(resourceSource).toContain("resolveApiCountryParam");
    expect(resourceSource).toContain(
      "`/offer/claim-brands?country=${encodeURIComponent(country)}`",
    );
  });

  it("drops rows that are not shaped like a brand option", () => {
    expect(resourceSource).toContain("isClaimBrandOptionsResponse");
    expect(resourceSource).toContain('typeof (row as MissingOrderBrandOption).id === "string"');
  });

  it("translates the combobox copy to Thai", () => {
    for (const copy of [
      "Search brands",
      "No brands match your search.",
      "No longer live",
    ]) {
      expect(translateCopy(copy, "th")).not.toBe(copy);
    }
  });
});
