import { describe, expect, it } from "vitest";

import { FIXTURE_OFFERS, FIXTURE_TOP_BRANDS_1A } from "./topBrandsFixtures";
import {
  draftRows,
  MAX_TOP_BRANDS,
  ordersEqual,
  pickerRows,
  toSaveEntries,
} from "./topBrandsModel";

describe("topBrandsModel", () => {
  it("keeps the 30-brand cap", () => {
    expect(MAX_TOP_BRANDS).toBe(30);
  });

  it("compares order lists by id sequence", () => {
    expect(ordersEqual(["a", "b"], ["a", "b"])).toBe(true);
    expect(ordersEqual(["a", "b"], ["b", "a"])).toBe(false);
    expect(ordersEqual(["a"], ["a", "b"])).toBe(false);
  });

  it("builds draft rows from order + offer map", () => {
    const map = new Map(FIXTURE_OFFERS.map((offer) => [offer._id, offer]));
    const rows = draftRows(FIXTURE_TOP_BRANDS_1A.order ?? [], map);
    expect(rows.map((row) => row.label)).toEqual([
      "Shopee TH",
      "Lazada TH",
      "Banana Store",
    ]);
    expect(rows[0]?.logo).toContain("o-shopee");
  });

  it("skips unknown ids in draft rows", () => {
    const map = new Map(FIXTURE_OFFERS.map((offer) => [offer._id, offer]));
    expect(draftRows(["missing", "o-shopee"], map)).toHaveLength(1);
  });

  it("saves only active offers as TopBrandConfigEntry rows", () => {
    const map = new Map(FIXTURE_OFFERS.map((offer) => [offer._id, offer]));
    const entries = toSaveEntries(["o-shopee", "o-quiet", "o-lazada"], map);
    expect(entries.map((entry) => entry.offerId)).toEqual([
      "o-shopee",
      "o-lazada",
    ]);
    expect(entries.every((entry) => typeof entry.cashback === "string")).toBe(
      true,
    );
  });

  it("marks picker rows Added or disabled", () => {
    const listed = new Set(["o-shopee"]);
    const rows = pickerRows(FIXTURE_OFFERS, listed);
    expect(rows.find((row) => row.id === "o-shopee")?.added).toBe(true);
    expect(rows.find((row) => row.id === "o-lazada")?.added).toBe(false);
    expect(rows.find((row) => row.id === "o-quiet")?.disabled).toBe(true);
    expect(rows.find((row) => row.id === "o-banana")?.disabled).toBe(false);
  });
});
