import { describe, expect, it } from "vitest";

import {
  listQueryFor,
  NOT_TRANSFERRED_STATUSES,
  parseWithdrawFilters,
  parseWithdrawPageSize,
  parseWithdrawView,
  withdrawHref,
  withdrawPageSizeParam,
} from "./withdrawView";

const params = (query: string) => new URLSearchParams(query);

describe("parseWithdrawView", () => {
  it("reads the overview, the Pending tabs and the Transferred tabs", () => {
    expect(parseWithdrawView(params(""))).toEqual({ view: "overview" });
    expect(parseWithdrawView(params("view=pending"))).toEqual({
      view: "pending",
      tab: "review",
    });
    expect(parseWithdrawView(params("view=pending&tab=awaiting"))).toEqual({
      view: "pending",
      tab: "awaiting",
    });
    expect(parseWithdrawView(params("view=transferred&tab=promptpay"))).toEqual(
      { view: "transferred", tab: "promptpay" },
    );
    expect(parseWithdrawView(params("view=transferred&tab=nope"))).toEqual({
      view: "transferred",
      tab: "all",
    });
  });

  it("ignores filter values it does not know instead of guessing", () => {
    expect(
      parseWithdrawFilters(params("status=done&method=cash&market=thailand")),
    ).toEqual({ status: undefined, method: undefined, market: undefined });
    expect(
      parseWithdrawFilters(params("status=pending&method=crypto&market=th")),
    ).toEqual({ status: "pending", method: "crypto", market: "TH" });
  });
});

describe("withdrawHref", () => {
  it("drops a filter the view does not use", () => {
    expect(withdrawHref({ view: "overview" })).toBe("/withdraw");
    expect(
      withdrawHref(
        { view: "transferred", tab: "bank" },
        { status: "pending", method: "crypto", market: "TH" },
      ),
    ).toBe("/withdraw?view=transferred&tab=bank&market=TH");
    expect(
      withdrawHref(
        { view: "pending", tab: "review" },
        { status: "approved", method: "promptpay" },
      ),
    ).toBe("/withdraw?view=pending&tab=review&method=promptpay");
  });

  it("carries the Show size after the filters, and never the default 25 (#5812 review round 5, M1)", () => {
    expect(withdrawHref({ view: "overview" }, {}, 50)).toBe(
      "/withdraw?size=50",
    );
    expect(
      withdrawHref({ view: "pending", tab: "awaiting" }, { market: "TH" }, 10),
    ).toBe("/withdraw?view=pending&tab=awaiting&market=TH&size=10");
    expect(withdrawHref({ view: "overview" }, {}, 25)).toBe("/withdraw");
    expect(withdrawHref({ view: "overview" }, {}, 7)).toBe("/withdraw");
  });
});

describe("the Show size in the address (#5812 review round 5, M1)", () => {
  it("reads only 10, 25 and 50, written exactly; anything else, or none, is 25", () => {
    expect(parseWithdrawPageSize(params("size=10"))).toBe(10);
    expect(parseWithdrawPageSize(params("size=25"))).toBe(25);
    expect(parseWithdrawPageSize(params("size=50"))).toBe(50);
    for (const bad of ["", "7", "abc", "1000", "050", "50.0", " 50", "5e1"]) {
      expect(
        parseWithdrawPageSize(params(`size=${encodeURIComponent(bad)}`)),
      ).toBe(25);
    }
    expect(parseWithdrawPageSize(params(""))).toBe(25);
  });

  it("writes 10 and 50, and nothing for 25 or a size Show does not offer", () => {
    expect(withdrawPageSizeParam(10)).toBe(10);
    expect(withdrawPageSizeParam(50)).toBe(50);
    expect(withdrawPageSizeParam(25)).toBeNull();
    expect(withdrawPageSizeParam(7)).toBeNull();
    expect(withdrawPageSizeParam(100)).toBeNull();
  });
});

describe("listQueryFor", () => {
  it("To review is pending, oldest first (#3524)", () => {
    expect(
      listQueryFor({ view: "pending", tab: "review" }, { method: "bank" }),
    ).toEqual({
      status: "pending",
      method: "bank",
      market: undefined,
      sort: "oldest",
    });
  });

  it("Transferred is everything but the unsettled states, by method tab", () => {
    expect(
      listQueryFor({ view: "transferred", tab: "crypto" }, { market: "TH" }),
    ).toEqual({
      excludeStatus: NOT_TRANSFERRED_STATUSES.join(","),
      method: "crypto",
      market: "TH",
    });
    expect(
      listQueryFor({ view: "transferred", tab: "all" }, {}).method,
    ).toBeUndefined();
  });

  it("the overview passes the filter row as it is", () => {
    expect(
      listQueryFor(
        { view: "overview" },
        { status: "returned", method: "promptpay", market: "TH" },
      ),
    ).toEqual({ status: "returned", method: "promptpay", market: "TH" });
  });
});
