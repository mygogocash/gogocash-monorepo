import { describe, expect, it } from "vitest";

import type { BrandListRow } from "@/types/brandPages";
import {
  brandCountryTabs,
  brandPageHref,
  countryLabel,
  partnerLabel,
  formatRate,
  programmeStateLabel,
} from "./brandPageDisplay";

const ROW = { brand_id: "b1", offer_id: null, kind: "brand" } as BrandListRow;

describe("brandCountryTabs", () => {
  it("given an HQ admin > then every country and Global", () => {
    expect(brandCountryTabs("all").map((t) => t.label)).toEqual([
      "TH",
      "SG",
      "MY",
      "ID",
      "PH",
      "VN",
      "Global",
    ]);
  });

  it("given an admin covering Thailand and Vietnam > then only those, and no Global", () => {
    expect(brandCountryTabs(["VN", "TH"]).map((t) => t.code)).toEqual([
      "TH",
      "VN",
    ]);
  });
});

describe("brandPageHref", () => {
  it("given a brand > then its country page", () => {
    expect(brandPageHref(ROW, "TH")).toBe("/brands/brand/b1/TH");
  });

  it("given a brand opened from the Global tab > then its All tab", () => {
    expect(brandPageHref(ROW, "GLOBAL")).toBe("/brands/brand/b1/ALL");
  });

  it("given a loose link > then its own programme page", () => {
    expect(
      brandPageHref(
        { ...ROW, kind: "programme", brand_id: null, offer_id: "o1" },
        "TH",
      ),
    ).toBe("/brands/o1");
  });
});

describe("formatRate", () => {
  it.each([
    [0.29, "0.29%"],
    [18.13, "18.13%"],
    [3.5, "3.50%"],
    [null, "—"],
    // #3106: cut, never rounded.
    [24.958, "24.95%"],
    [0.1 + 0.2, "0.30%"],
    [97.87000000000012, "97.87%"],
  ])("given %s > then %s", (value, label) => {
    expect(formatRate(value)).toBe(label);
  });
});

describe("countryLabel", () => {
  it.each([
    ["TH", "Thailand"],
    ["GLOBAL", "Global"],
    ["ALL", "All countries"],
    ["XX", "XX"],
  ])("given %s > then %s", (code, label) => {
    expect(countryLabel(code)).toBe(label);
  });
});

describe("programmeStateLabel", () => {
  it.each([
    ["live", "Live"],
    ["inactive", "Inactive"],
    ["hidden_by_partner", "Hidden by partner"],
    ["pending_review", "Waiting for review"],
    ["rejected", "Rejected"],
    ["cashback_not_allowed", "Cashback not allowed"],
  ] as const)("given %s > then %s", (state, label) => {
    expect(programmeStateLabel(state)).toBe(label);
  });
});

describe("partnerLabel", () => {
  it.each([
    ["involve", "Involve Asia"],
    ["accesstrade", "AccessTrade"],
    ["manual", "Manual link"],
    [undefined, "Manual link"],
  ])("given %s > then %s", (source, label) => {
    expect(partnerLabel(source)).toBe(label);
  });
});
