import { describe, expect, it } from "vitest";

import {
  MARKET_FILTER_OPTIONS,
  marketCellLabel,
  parseMarketFilter,
  pathWithMarket,
} from "./marketFilter";

describe("parseMarketFilter", () => {
  it("accepts every launched market, case-insensitively and padded", () => {
    expect(parseMarketFilter("TH")).toBe("TH");
    expect(parseMarketFilter("vn")).toBe("VN");
    expect(parseMarketFilter(" ph ")).toBe("PH");
    expect(parseMarketFilter("La")).toBe("LA");
  });

  // Mirrors the API: an unparseable `?market=` is DROPPED, not folded to TH and
  // not turned into an empty list. A bookmarked URL for a market we no longer
  // list must still show the operator a full, visibly unfiltered table.
  it("ignores unknown, unlaunched and empty values", () => {
    for (const value of ["", "   ", null, undefined, "SG", "MY", "SEA", "xx"]) {
      expect(parseMarketFilter(value)).toBeUndefined();
    }
  });
});

describe("MARKET_FILTER_OPTIONS", () => {
  it("leads with an All option whose value is empty", () => {
    expect(MARKET_FILTER_OPTIONS[0]).toEqual({
      value: "",
      label: "All markets",
    });
  });

  it("offers exactly the four launched markets after All", () => {
    expect(MARKET_FILTER_OPTIONS.slice(1).map((o) => o.value)).toEqual([
      "TH",
      "VN",
      "PH",
      "LA",
    ]);
  });
});

describe("pathWithMarket", () => {
  it("adds the market to the current query without dropping other filters", () => {
    expect(pathWithMarket("/withdraw", "?status=pending", "VN")).toBe(
      "/withdraw?status=pending&market=VN",
    );
  });

  it("removes the param entirely when the market is cleared", () => {
    expect(pathWithMarket("/withdraw", "?status=pending&market=VN", undefined))
      .toBe("/withdraw?status=pending");
  });

  // Changing the market must restart paging: page 3 of the TH list is not
  // page 3 of the VN list, and keeping it lands the operator on an empty page
  // that reads as "this market has nothing".
  it("resets pagination when the market changes", () => {
    expect(pathWithMarket("/users", "?page=3", "PH")).toBe(
      "/users?market=PH",
    );
  });

  it("returns a bare path when no params remain", () => {
    expect(pathWithMarket("/users", "", undefined)).toBe("/users");
  });
});

describe("marketCellLabel", () => {
  // A row written before the market field existed has none. It must render as
  // an explicit dash, never as "TH" — the table would then be asserting a
  // market the record never carried.
  it("renders unmarked rows as a dash rather than guessing TH", () => {
    expect(marketCellLabel(undefined)).toBe("—");
    expect(marketCellLabel(null)).toBe("—");
    expect(marketCellLabel("")).toBe("—");
  });

  it("renders a launched market as its ISO-2 code", () => {
    expect(marketCellLabel("VN")).toBe("VN");
    expect(marketCellLabel("vn")).toBe("VN");
  });

  // An unexpected stored value is shown verbatim, not hidden: seeing 'SG' in
  // the column is how an operator finds out something is writing a market we
  // never launched.
  it("shows an unrecognised stored value verbatim", () => {
    expect(marketCellLabel("SG")).toBe("SG");
  });
});
