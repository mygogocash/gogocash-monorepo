import { describe, expect, it } from "vitest";

import {
  heldFilterPatch,
  heldListHref,
  heldPageSizeParam,
  heldViewCorrection,
  PAGE_SIZE_KEY,
  parseHeldPageSize,
  parseHeldReason,
  parseHeldRecordId,
} from "./heldAddress";

const params = (query: string) => new URLSearchParams(query);

describe("parseHeldReason", () => {
  it("reads a known hold and ignores the rest", () => {
    expect(parseHeldReason(params(""))).toBeNull();
    expect(
      parseHeldReason(params("reason=predates_mint&page=2&size=50&open=90401")),
    ).toBe("predates_mint");
    expect(parseHeldReason(params("reason=unmatched_attribution"))).toBe(
      "unmatched_attribution",
    );
    expect(parseHeldReason(params("reason=unconfirmed_first_approval"))).toBe(
      "unconfirmed_first_approval",
    );
  });

  it("accepts the same word with different case or surrounding spaces", () => {
    expect(parseHeldReason(params("reason=%20Predates_Mint%20"))).toBe(
      "predates_mint",
    );
  });

  it("ignores a reason it does not know", () => {
    expect(parseHeldReason(params("reason=nope"))).toBeNull();
    expect(parseHeldReason(params("reason=rejected"))).toBeNull();
  });
});

describe("the held queue address", () => {
  it("writes the reason and drops defaults, including the Show size 25", () => {
    expect(heldListHref(null)).toBe("/conversion/held");
    expect(heldListHref("predates_mint", 50)).toBe(
      "/conversion/held?reason=predates_mint&size=50",
    );
    expect(heldListHref("unmatched_attribution", 10)).toBe(
      "/conversion/held?reason=unmatched_attribution&size=10",
    );
    expect(heldListHref("unconfirmed_first_approval", 25)).toBe(
      "/conversion/held?reason=unconfirmed_first_approval",
    );
    expect(heldListHref(null, 7)).toBe("/conversion/held");
  });

  it("a filter patch keeps the Show size and clears the page and the open conversion", () => {
    expect(heldFilterPatch("predates_mint", 50)).toEqual({
      reason: "predates_mint",
      [PAGE_SIZE_KEY]: 50,
      page: null,
      open: null,
    });
    expect(heldFilterPatch(null, 25)).toEqual({
      reason: null,
      [PAGE_SIZE_KEY]: null,
      page: null,
      open: null,
    });
  });
});

describe("the Show size in the held address", () => {
  it("reads only 10, 25 and 50, written exactly; anything else, or none, is 25", () => {
    expect(parseHeldPageSize(params("size=10"))).toBe(10);
    expect(parseHeldPageSize(params("size=25"))).toBe(25);
    expect(parseHeldPageSize(params("size=50"))).toBe(50);
    for (const bad of ["", "7", "abc", "1000", "050", "50.0", " 50", "5e1"]) {
      expect(parseHeldPageSize(params(`size=${encodeURIComponent(bad)}`))).toBe(
        25,
      );
    }
    expect(parseHeldPageSize(params(""))).toBe(25);
  });

  it("writes 10 and 50, and nothing for 25 or a size Show does not offer", () => {
    expect(heldPageSizeParam(10)).toBe(10);
    expect(heldPageSizeParam(50)).toBe(50);
    expect(heldPageSizeParam(25)).toBeNull();
    expect(heldPageSizeParam(7)).toBeNull();
    expect(heldPageSizeParam(100)).toBeNull();
  });
});

describe("parseHeldRecordId", () => {
  it("reads a partner conversion id, a decimal string, and nothing else", () => {
    // The held queue's open record is conversion_id (90401), not a Mongo id.
    expect(parseHeldRecordId("90401")).toBe("90401");
    expect(parseHeldRecordId("  90401  ")).toBe("90401");
    const mongoId = "66f1c2a9e4b07d3a1c5e8f11";
    for (const bad of [
      "",
      "   ",
      "../../admin",
      mongoId,
      "90401a",
      "not-an-id",
      "w5",
      "90401.0",
    ]) {
      expect(parseHeldRecordId(bad)).toBeNull();
    }
    expect(parseHeldRecordId(null)).toBeNull();
  });
});

describe("heldViewCorrection", () => {
  it("leaves a canonical view alone", () => {
    expect(
      heldViewCorrection(params("reason=predates_mint&size=50&open=90401")),
    ).toEqual({});
  });

  it("strips an unknown reason and the default size, and rewrites a sloppy reason", () => {
    expect(heldViewCorrection(params("reason=nope&size=7"))).toEqual({
      reason: null,
      [PAGE_SIZE_KEY]: null,
    });
    expect(heldViewCorrection(params("size=25"))).toEqual({
      [PAGE_SIZE_KEY]: null,
    });
    expect(heldViewCorrection(params("reason=%20Predates_Mint%20"))).toEqual({
      reason: "predates_mint",
    });
  });

  it("drops an open id that is not a conversion id, and leaves a conversion id", () => {
    expect(heldViewCorrection(params("open=../../admin"))).toEqual({
      open: null,
    });
    expect(heldViewCorrection(params("open=66f1c2a9e4b07d3a1c5e8f11"))).toEqual(
      { open: null },
    );
    expect(heldViewCorrection(params("open=90401"))).toEqual({});
  });
});
