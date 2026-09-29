import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCustomerShopDetailSources } from "../test-support/customerShopDetailSource";

/*
 * UX-05 — Thai screens must not retain hard-coded English action sentences.
 * Source-confirmed class: merchant accessibility strings bypassing tc().
 * tc() reverse-resolves the web ICU catalogs and falls back to the English
 * source, so routing every accessible label through it is strictly safer.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shopDetail = () =>
  readCustomerShopDetailSources(path.resolve(root, ".."));

describe("CustomerShopDetailScreen accessible labels (UX-05-AC01)", () => {
  it("has no hard-coded accessibilityLabel literals", () => {
    const literals = shopDetail().match(/accessibilityLabel="[A-Za-z][^"]*"/g) ?? [];
    expect(literals).toEqual([]);
  });

  it("has no hard-coded placeholder literals", () => {
    const literals = shopDetail().match(/placeholder="[A-Za-z][^"]*"/g) ?? [];
    expect(literals).toEqual([]);
  });

  it("routes the highlights row label through the catalog", () => {
    expect(shopDetail()).toContain('tc("Offer highlights")');
  });
});
