import { SEEDED_COUNTRY_CODES } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  MARKET_FILTERS,
  MARKET_FILTER_OPTIONS,
  buildMarketFilterOptions,
  hasInvalidMarketParam,
  marketCellLabel,
  marketDisplayName,
  orderedMarketCodes,
  parseMarketFilter,
  pathWithMarket,
} from "./marketFilter";

describe("MARKET_FILTERS", () => {
  // #1890 review finding: this list was a FOURTH hand-written copy of the
  // market vocabulary (apps/api/src/utils/market.ts, the contracts package and
  // the app mirror being the other three). A copy cannot drift-fail: adding a
  // fifth launch market in contracts would leave admin silently unable to
  // filter by it, with nothing red anywhere. It is now the contracts list
  // itself, so divergence is impossible rather than merely tested for.
  it("is the seeded merchandising vocabulary, not a local copy", () => {
    expect(MARKET_FILTERS).toBe(SEEDED_COUNTRY_CODES);
  });
});

describe("marketDisplayName", () => {
  it("uses the seeded name, else the ISO-2", () => {
    expect(marketDisplayName("TH")).toBe("Thailand");
    expect(marketDisplayName("ID")).toBe("Indonesia");
    expect(marketDisplayName("MM")).toBe("Myanmar");
    expect(marketDisplayName("TW")).toBe("TW");
  });
});

describe("orderedMarketCodes", () => {
  it("keeps compiled seed first, then extra ISO-2s", () => {
    expect(orderedMarketCodes(["ID", "VN", "TH"])).toEqual(["TH", "VN", "ID"]);
  });
});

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
  it("accepts any ISO-2 without folding it to TH", () => {
    expect(parseMarketFilter("SG")).toBe("SG");
    expect(parseMarketFilter("ID")).toBe("ID");
    expect(parseMarketFilter("MM")).toBe("MM");
  });

  it("ignores empty and non-ISO-2 values", () => {
    for (const value of ["", "   ", null, undefined, "SEA", "TH1"]) {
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

  it("offers seeded merchandising markets after All", () => {
    expect(MARKET_FILTER_OPTIONS.slice(1).map((o) => o.value)).toEqual([
      "TH",
      "VN",
      "PH",
      "LA",
      "ID",
      "SG",
      "MY",
      "MM",
    ]);
  });
});

describe("buildMarketFilterOptions", () => {
  it("keeps seeded order and appends Create-country codes", () => {
    const options = buildMarketFilterOptions([
      { iso2: "BR", name: "Brazil" },
      { iso2: "TH", name: "Thailand" },
      { iso2: "VN", name: "Vietnam" },
    ]);
    expect(options.map((o) => o.value)).toEqual(["", "TH", "VN", "BR"]);
    expect(options.find((o) => o.value === "BR")?.label).toBe("BR — Brazil");
  });
});

describe("pathWithMarket", () => {
  it("adds the market to the current query without dropping other filters", () => {
    expect(pathWithMarket("/withdraw", "?status=pending", "VN")).toBe(
      "/withdraw?status=pending&market=VN",
    );
  });

  it("removes the param entirely when the market is cleared", () => {
    expect(
      pathWithMarket("/withdraw", "?status=pending&market=VN", undefined),
    ).toBe("/withdraw?status=pending");
  });

  // Changing the market must restart paging: page 3 of the TH list is not
  // page 3 of the VN list, and keeping it lands the operator on an empty page
  // that reads as "this market has nothing".
  it("resets pagination when the market changes", () => {
    expect(pathWithMarket("/users", "?page=3", "PH")).toBe("/users?market=PH");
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

describe("hasInvalidMarketParam", () => {
  // #1890 review finding: an unparseable `?market=` was parsed away but left
  // sitting in the address bar, so the table showed an unfiltered list under a
  // URL that claims a filter — and copying that URL propagates the lie. The
  // same component already strips an unknown `?status=` for this reason; this
  // is the market predicate that lets it do the equivalent.
  it("flags a market the console cannot filter by", () => {
    for (const value of ["SEA", "TH1"]) {
      expect(hasInvalidMarketParam(value)).toBe(true);
    }
  });

  it("does not flag a valid ISO-2 even if it is not yet launched", () => {
    expect(hasInvalidMarketParam("SG")).toBe(false);
    expect(hasInvalidMarketParam("ID")).toBe(false);
  });

  // An absent param is not "invalid" — nothing to strip, and a redirect here
  // would fire a router.replace on every unfiltered page load.
  it("does not flag an absent or blank param", () => {
    for (const value of ["", "   ", null, undefined]) {
      expect(hasInvalidMarketParam(value)).toBe(false);
    }
  });

  it("does not flag a launched market in any casing or padding", () => {
    for (const value of ["TH", "vn", " ph ", "La"]) {
      expect(hasInvalidMarketParam(value)).toBe(false);
    }
  });
});
