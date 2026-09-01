import { describe, expect, it } from "vitest";

import {
  OFFER_STATUS_FILTER_OPTIONS,
  brandsListHref,
  hasInvalidOfferStatusParam,
  parseOfferStatusFilter,
  pathWithOfferStatus,
} from "./offerStatusFilter";

describe("parseOfferStatusFilter", () => {
  it.each(["pending_review", "approved", "rejected"])(
    "accepts the schema status %s",
    (value) => {
      expect(parseOfferStatusFilter(value)).toBe(value);
    },
  );

  it("normalises padding and case the way the withdraw filter does", () => {
    expect(parseOfferStatusFilter("  Pending_Review ")).toBe("pending_review");
  });

  it.each([undefined, null, "", "   ", "live", "hidden", "pending"])(
    "drops %p rather than folding it to a status we can filter by",
    (value) => {
      expect(parseOfferStatusFilter(value)).toBeUndefined();
    },
  );
});

describe("hasInvalidOfferStatusParam", () => {
  it("is false for an absent or blank param, so an unfiltered load never rewrites the URL", () => {
    expect(hasInvalidOfferStatusParam(undefined)).toBe(false);
    expect(hasInvalidOfferStatusParam("")).toBe(false);
    expect(hasInvalidOfferStatusParam("  ")).toBe(false);
  });

  it("is true for a value the console cannot filter by", () => {
    expect(hasInvalidOfferStatusParam("pending")).toBe(true);
  });

  it("is false for a value it can", () => {
    expect(hasInvalidOfferStatusParam("pending_review")).toBe(false);
  });
});

describe("pathWithOfferStatus", () => {
  it("writes the status onto the current query string", () => {
    expect(pathWithOfferStatus("/brands", "", "pending_review")).toBe(
      "/brands?status=pending_review",
    );
  });

  it("preserves the other params, so status composes with market and tab", () => {
    expect(
      pathWithOfferStatus("/brands", "market=TH&tab=offers", "approved"),
    ).toBe("/brands?market=TH&tab=offers&status=approved");
  });

  it("clears the param entirely for the all-statuses choice", () => {
    expect(
      pathWithOfferStatus("/brands", "status=rejected&market=TH", undefined),
    ).toBe("/brands?market=TH");
  });

  it("returns a bare path when nothing is left in the query", () => {
    expect(pathWithOfferStatus("/brands", "status=rejected", undefined)).toBe(
      "/brands",
    );
  });

  it("resets pagination — page 3 of the catalogue is not page 3 of the filtered list", () => {
    expect(
      pathWithOfferStatus("/brands", "page=3&market=TH", "pending_review"),
    ).toBe("/brands?market=TH&status=pending_review");
  });

  it("accepts a leading ? and a URLSearchParams alike", () => {
    expect(pathWithOfferStatus("/brands", "?market=VN", "approved")).toBe(
      "/brands?market=VN&status=approved",
    );
    expect(
      pathWithOfferStatus(
        "/brands",
        new URLSearchParams("market=VN"),
        "approved",
      ),
    ).toBe("/brands?market=VN&status=approved");
  });
});

describe("brandsListHref", () => {
  it("is the URL the offers ops-alert CTA opens", () => {
    expect(brandsListHref("pending_review")).toBe(
      "/brands?status=pending_review",
    );
  });

  it("falls back to the plain catalogue with no status", () => {
    expect(brandsListHref()).toBe("/brands");
  });
});

describe("OFFER_STATUS_FILTER_OPTIONS", () => {
  it("leads with an all-statuses choice whose value clears the param", () => {
    expect(OFFER_STATUS_FILTER_OPTIONS[0]).toEqual({
      value: "",
      label: "All review statuses",
    });
  });

  it("labels the awaiting-review status in operator words, not the column value", () => {
    const pending = OFFER_STATUS_FILTER_OPTIONS.find(
      (option) => option.value === "pending_review",
    );
    expect(pending?.label).toBe("Awaiting review");
  });

  it("offers every status the parser accepts", () => {
    expect(OFFER_STATUS_FILTER_OPTIONS.map((option) => option.value)).toEqual([
      "",
      "pending_review",
      "approved",
      "rejected",
    ]);
  });
});
