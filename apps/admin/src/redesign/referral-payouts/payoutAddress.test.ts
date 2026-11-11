import { describe, expect, it } from "vitest";

import {
  PAGE_SIZE_KEY,
  parsePayoutPageSize,
  parsePayoutRange,
  parsePayoutReason,
  parsePayoutView,
  payoutListHref,
  payoutPageSizeParam,
  payoutRangePatch,
  payoutReasonPatch,
  payoutShowPatch,
  payoutViewCorrection,
} from "./payoutAddress";

const params = (query: string) => new URLSearchParams(query);

describe("parsePayoutView", () => {
  it("reads a frame and treats paid as the default", () => {
    expect(parsePayoutView(params(""))).toBeNull();
    expect(parsePayoutView(params("view=paid"))).toBeNull();
    expect(parsePayoutView(params("view=not_paid"))).toBe("not_paid");
    expect(parsePayoutView(params("view=owed"))).toBe("owed");
  });

  it("accepts the same word with different case or surrounding spaces", () => {
    expect(parsePayoutView(params("view=%20NOT_PAID%20"))).toBe("not_paid");
  });

  it("ignores a frame it does not know", () => {
    expect(parsePayoutView(params("view=nope"))).toBeNull();
    expect(parsePayoutView(params("view=rejected"))).toBeNull();
  });
});

describe("parsePayoutRange", () => {
  it("reads a filed window and treats 30D as the default", () => {
    expect(parsePayoutRange(params(""))).toBe("30D");
    expect(parsePayoutRange(params("range=30D"))).toBe("30D");
    expect(parsePayoutRange(params("range=7D"))).toBe("7D");
    expect(parsePayoutRange(params("range=90D"))).toBe("90D");
    expect(parsePayoutRange(params("range=All"))).toBe("All");
  });

  it("accepts a canonical window with surrounding spaces", () => {
    expect(parsePayoutRange(params("range=%207D%20"))).toBe("7D");
  });

  it("ignores a window it does not know, including a different case", () => {
    expect(parsePayoutRange(params("range=7d"))).toBe("30D");
    expect(parsePayoutRange(params("range=all"))).toBe("30D");
    expect(parsePayoutRange(params("range=nope"))).toBe("30D");
  });
});

describe("parsePayoutReason", () => {
  it("reads a reason and treats none as any reason", () => {
    expect(parsePayoutReason(params(""))).toBe("");
    expect(parsePayoutReason(params("reason=gave_up"))).toBe("gave_up");
    expect(parsePayoutReason(params("reason=stuck"))).toBe("stuck");
    expect(parsePayoutReason(params("reason=rounded_away"))).toBe(
      "rounded_away",
    );
  });

  it("accepts a canonical reason with surrounding spaces", () => {
    expect(parsePayoutReason(params("reason=%20gave_up%20"))).toBe("gave_up");
  });

  it("ignores a reason it does not know", () => {
    expect(parsePayoutReason(params("reason=nope"))).toBe("");
    expect(parsePayoutReason(params("reason=GAVE_UP"))).toBe("");
  });
});

describe("the referral payouts address", () => {
  it("writes the frame, window, reason and size, and drops defaults", () => {
    expect(payoutListHref("paid", "30D", "")).toBe("/referral-payouts");
    expect(payoutListHref("not_paid", "7D", "", 10)).toBe(
      "/referral-payouts?view=not_paid&range=7D&size=10",
    );
    expect(payoutListHref("owed", "30D", "stuck")).toBe(
      "/referral-payouts?view=owed&reason=stuck",
    );
    expect(payoutListHref("paid", "All", "", 50)).toBe(
      "/referral-payouts?range=All&size=50",
    );
    expect(payoutListHref("paid", "30D", "", 25)).toBe("/referral-payouts");
    expect(payoutListHref("not_paid", "30D", "", 7)).toBe(
      "/referral-payouts?view=not_paid",
    );
  });

  it("a window change clears the page and the open record", () => {
    expect(payoutRangePatch("7D")).toEqual({
      range: "7D",
      page: null,
      open: null,
    });
    expect(payoutRangePatch("30D")).toEqual({
      range: null,
      page: null,
      open: null,
    });
  });

  it("a reason change clears the page and the open record", () => {
    expect(payoutReasonPatch("gave_up")).toEqual({
      reason: "gave_up",
      page: null,
      open: null,
    });
    expect(payoutReasonPatch("")).toEqual({
      reason: null,
      page: null,
      open: null,
    });
  });

  it("Show writes 10 or 50, never 25, and clears the page and the open record", () => {
    expect(parsePayoutPageSize(params(""))).toBe(25);
    expect(parsePayoutPageSize(params("size=10"))).toBe(10);
    expect(parsePayoutPageSize(params("size=25"))).toBe(25);
    expect(parsePayoutPageSize(params("size=50"))).toBe(50);
    expect(parsePayoutPageSize(params("size=7"))).toBe(25);
    expect(parsePayoutPageSize(params("size=100"))).toBe(25);
    expect(payoutPageSizeParam(10)).toBe(10);
    expect(payoutPageSizeParam(50)).toBe(50);
    expect(payoutPageSizeParam(25)).toBeNull();
    expect(payoutPageSizeParam(7)).toBeNull();
    expect(payoutShowPatch(50)).toEqual({
      [PAGE_SIZE_KEY]: 50,
      page: null,
      open: null,
    });
    expect(payoutShowPatch(25)).toEqual({
      [PAGE_SIZE_KEY]: null,
      page: null,
      open: null,
    });
  });

  it("leaves a well-formed open id and an inbound search for the page", () => {
    expect(payoutViewCorrection(params("open=pay_1"))).toEqual({});
    expect(payoutViewCorrection(params("open=b1"))).toEqual({});
    expect(
      payoutViewCorrection(params("open=66f1c2a9e4b07d3a1c5e8f11")),
    ).toEqual({});
    expect(payoutViewCorrection(params("search=agoda"))).toEqual({});
    expect(payoutViewCorrection(params("view=not_paid&range=7D"))).toEqual({});
  });

  it("rewrites sloppy filters and strips ones it does not know", () => {
    expect(payoutViewCorrection(params("view=paid"))).toEqual({ view: null });
    expect(payoutViewCorrection(params("view=%20NOT_PAID%20"))).toEqual({
      view: "not_paid",
    });
    expect(payoutViewCorrection(params("view=nope"))).toEqual({ view: null });
    expect(payoutViewCorrection(params("range=30D"))).toEqual({
      range: null,
    });
    expect(payoutViewCorrection(params("range=%207D%20"))).toEqual({
      range: "7D",
    });
    expect(payoutViewCorrection(params("range=7d"))).toEqual({ range: null });
    expect(payoutViewCorrection(params("reason=%20gave_up%20"))).toEqual({
      reason: "gave_up",
    });
    expect(payoutViewCorrection(params("reason=nope"))).toEqual({
      reason: null,
    });
    expect(payoutViewCorrection(params("size=25"))).toEqual({ size: null });
    expect(payoutViewCorrection(params("size=7"))).toEqual({ size: null });
    expect(
      payoutViewCorrection(
        params(
          "view=nope&range=all&reason=nope&size=7&search=agoda&open=pay_1",
        ),
      ),
    ).toEqual({ view: null, range: null, reason: null, size: null });
  });
});
