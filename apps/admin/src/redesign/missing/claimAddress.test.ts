import { describe, expect, it } from "vitest";

import {
  claimFilterPatch,
  claimListHref,
  claimViewCorrection,
  PAGE_SIZE_KEY,
  parseClaimListView,
  parseClaimPageSize,
  parseLegacyClaimId,
  claimPageSizeParam,
} from "./claimAddress";

const params = (query: string) => new URLSearchParams(query);
const SENT_ID = "66f1c2a9e4b07d3a1c5e8f11";

describe("parseClaimListView", () => {
  it("reads a known stage, partner and filed range, and ignores the rest", () => {
    expect(parseClaimListView(params(""))).toEqual({
      stage: "",
      partner: "",
      range: "All",
    });
    expect(
      parseClaimListView(
        params("stage=rejected&partner=impact&filed=30d&page=2&size=50"),
      ),
    ).toEqual({ stage: "rejected", partner: "impact", range: "30D" });
    expect(parseClaimListView(params("filed=7d"))).toMatchObject({
      range: "7D",
    });
    expect(parseClaimListView(params("filed=90d"))).toMatchObject({
      range: "90D",
    });
  });

  it("accepts the same words with different case or surrounding spaces", () => {
    expect(
      parseClaimListView(
        params("stage=%20Rejected%20&partner=IMPACT&filed=30D"),
      ),
    ).toEqual({ stage: "rejected", partner: "impact", range: "30D" });
  });

  it("ignores a stage, partner or filed range it does not know", () => {
    expect(
      parseClaimListView(params("stage=done&partner=cash&filed=1y&filed=nope")),
    ).toEqual({ stage: "", partner: "", range: "All" });
    // The last `filed` wins, and it is still not a range.
    expect(parseClaimListView(params("filed=nope")).range).toBe("All");
  });
});

describe("the claims list address", () => {
  it("writes the view and drops defaults, including the Show size 25", () => {
    expect(claimListHref({ stage: "", partner: "", range: "All" })).toBe(
      "/missing-orders",
    );
    expect(
      claimListHref({ stage: "rejected", partner: "impact", range: "30D" }, 50),
    ).toBe("/missing-orders?stage=rejected&partner=impact&filed=30d&size=50");
    expect(
      claimListHref({ stage: "to_send", partner: "", range: "All" }, 10),
    ).toBe("/missing-orders?stage=to_send&size=10");
    expect(
      claimListHref({ stage: "paid", partner: "manual", range: "All" }, 25),
    ).toBe("/missing-orders?stage=paid&partner=manual");
    expect(claimListHref({ stage: "", partner: "", range: "All" }, 7)).toBe(
      "/missing-orders",
    );
  });

  it("a filter patch keeps the Show size and clears the page and the open claim", () => {
    expect(
      claimFilterPatch(
        { stage: "submitted", partner: "involve", range: "7D" },
        50,
      ),
    ).toEqual({
      stage: "submitted",
      partner: "involve",
      filed: "7d",
      [PAGE_SIZE_KEY]: 50,
      page: null,
      open: null,
    });
    expect(
      claimFilterPatch({ stage: "", partner: "", range: "All" }, 25),
    ).toEqual({
      stage: null,
      partner: null,
      filed: null,
      [PAGE_SIZE_KEY]: null,
      page: null,
      open: null,
    });
  });
});

describe("the Show size in the claims address", () => {
  it("reads only 10, 25 and 50, written exactly; anything else, or none, is 25", () => {
    expect(parseClaimPageSize(params("size=10"))).toBe(10);
    expect(parseClaimPageSize(params("size=25"))).toBe(25);
    expect(parseClaimPageSize(params("size=50"))).toBe(50);
    for (const bad of ["", "7", "abc", "1000", "050", "50.0", " 50", "5e1"]) {
      expect(
        parseClaimPageSize(params(`size=${encodeURIComponent(bad)}`)),
      ).toBe(25);
    }
    expect(parseClaimPageSize(params(""))).toBe(25);
  });

  it("writes 10 and 50, and nothing for 25 or a size Show does not offer", () => {
    expect(claimPageSizeParam(10)).toBe(10);
    expect(claimPageSizeParam(50)).toBe(50);
    expect(claimPageSizeParam(25)).toBeNull();
    expect(claimPageSizeParam(7)).toBeNull();
    expect(claimPageSizeParam(100)).toBeNull();
  });
});

describe("parseLegacyClaimId", () => {
  it("reads a 24-hex claim id and nothing else", () => {
    expect(parseLegacyClaimId(SENT_ID)).toBe(SENT_ID);
    expect(parseLegacyClaimId(`  ${SENT_ID.toUpperCase()}  `)).toBe(
      SENT_ID.toUpperCase(),
    );
    for (const bad of [
      "",
      "   ",
      "../../admin",
      SENT_ID.slice(0, 23),
      `${SENT_ID}ff`,
      "not-an-id",
    ]) {
      expect(parseLegacyClaimId(bad)).toBeNull();
    }
    expect(parseLegacyClaimId(null)).toBeNull();
  });
});

describe("claimViewCorrection", () => {
  it("leaves a canonical view alone", () => {
    expect(
      claimViewCorrection(
        params("stage=rejected&partner=impact&filed=30d&size=50"),
      ),
    ).toEqual({});
  });

  it("strips unknown words and the default size, and rewrites a sloppy value to the canonical one", () => {
    expect(
      claimViewCorrection(params("stage=done&partner=cash&filed=1y&size=7")),
    ).toEqual({
      stage: null,
      partner: null,
      filed: null,
      [PAGE_SIZE_KEY]: null,
    });
    expect(claimViewCorrection(params("size=25"))).toEqual({
      [PAGE_SIZE_KEY]: null,
    });
    expect(
      claimViewCorrection(params("stage=%20Rejected%20&filed=30D")),
    ).toEqual({
      stage: "rejected",
      filed: "30d",
    });
  });

  it("always drops a legacy claim param and never writes the open id itself", () => {
    expect(claimViewCorrection(params(`claim=${SENT_ID}`))).toEqual({
      claim: null,
    });
    expect(claimViewCorrection(params("claim=../../admin"))).toEqual({
      claim: null,
    });
    expect(claimViewCorrection(params(`open=${SENT_ID}`))).toEqual({});
  });
});
