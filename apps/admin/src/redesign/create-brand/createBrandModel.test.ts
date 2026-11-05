import {
  ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE,
  ADMIN_V2_BRAND_JOIN_REQUEST_ID_PATTERN,
  adminV2BrandJoinCountryLeftOutMessage,
} from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { CASHBACK_ALLOWED_ATTACH_REASON } from "@/lib/cashbackAllowed";
import { MEMBER_RATE_ATTACH_REASON } from "@/lib/memberRate";
import type { Offer } from "@/types/api";

import {
  andList,
  brandSlugFrom,
  groupBar,
  joinRefusal,
  newRequestId,
  partnerRatePrefill,
  programDraftFrom,
  programDraftProblem,
  programPatchBody,
  regionsInMarkets,
  toggleBrandPick,
  toggleCountry,
  toggleCreateNew,
  toggleRegion,
  toggleWorldwide,
  type BrandPick,
  type GroupChoice,
} from "./createBrandModel";

const NAMES: Record<string, string> = {
  TH: "Thailand",
  SG: "Singapore",
  MY: "Malaysia",
};
const nameOf = (code: string) => NAMES[code] ?? code;

function pick(country: string, brandId: string, name: string): BrandPick {
  return { country, brandId, name, logo: "" };
}

describe("andList", () => {
  it("joins names in plain words", () => {
    expect(andList([])).toBe("");
    expect(andList(["Thailand"])).toBe("Thailand");
    expect(andList(["Thailand", "Singapore"])).toBe("Thailand and Singapore");
    expect(andList(["Thailand", "Singapore", "Malaysia"])).toBe(
      "Thailand, Singapore and Malaysia",
    );
  });
});

describe("brandSlugFrom (4E: made from the brand name, plus the country for one)", () => {
  it("folds case, accents and punctuation into hyphens", () => {
    expect(brandSlugFrom("Shopee", [])).toBe("shopee");
    expect(brandSlugFrom("  Café  du Monde! ", [])).toBe("cafe-du-monde");
  });
  it("adds the country code when only one country is picked", () => {
    expect(brandSlugFrom("Shopee", ["TH"])).toBe("shopee-th");
    expect(brandSlugFrom("Shopee", ["TH", "SG"])).toBe("shopee");
  });
  it("is empty for a name with no letters or digits", () => {
    expect(brandSlugFrom("!!!", ["TH"])).toBe("");
  });
});

describe("4B picks: one brand per country, Create new stands alone", () => {
  it("a new pick replaces the other pick in its country", () => {
    let choice: GroupChoice = { kind: "brands", picks: [] };
    choice = toggleBrandPick(choice, pick("TH", "b1", "Shopee"));
    choice = toggleBrandPick(choice, pick("SG", "b1", "Shopee"));
    choice = toggleBrandPick(choice, pick("TH", "b2", "Shopee Mall"));
    expect(choice).toEqual({
      kind: "brands",
      picks: [pick("SG", "b1", "Shopee"), pick("TH", "b2", "Shopee Mall")],
    });
  });
  it("picking the same row again takes it out", () => {
    let choice: GroupChoice = { kind: "brands", picks: [] };
    choice = toggleBrandPick(choice, pick("TH", "b1", "Shopee"));
    choice = toggleBrandPick(choice, pick("TH", "b1", "Shopee"));
    expect(choice).toEqual({ kind: "brands", picks: [] });
  });
  it("Create new clears the brand picks, and a brand pick clears Create new", () => {
    let choice: GroupChoice = {
      kind: "brands",
      picks: [pick("TH", "b1", "Shopee")],
    };
    choice = toggleCreateNew(choice);
    expect(choice).toEqual({ kind: "new" });
    choice = toggleBrandPick(choice, pick("SG", "b1", "Shopee"));
    expect(choice).toEqual({
      kind: "brands",
      picks: [pick("SG", "b1", "Shopee")],
    });
    expect(toggleCreateNew({ kind: "new" })).toEqual({
      kind: "brands",
      picks: [],
    });
  });
});

describe("groupBar (the 4B bar follows the board)", () => {
  it("nothing picked", () => {
    expect(groupBar({ kind: "brands", picks: [] }, nameOf).title).toBe(
      "Pick a brand, or Create new",
    );
  });
  it("Create new", () => {
    expect(groupBar({ kind: "new" }, nameOf)).toEqual({
      title: "Create new",
      line: "Next, fill in the new brand.",
    });
  });
  it("one brand in two countries", () => {
    expect(
      groupBar(
        {
          kind: "brands",
          picks: [pick("TH", "b1", "Shopee"), pick("SG", "b1", "Shopee")],
        },
        nameOf,
      ),
    ).toEqual({
      title: "Join Shopee in 2 countries",
      line: "Thailand and Singapore. Next, check the partner's info.",
    });
  });
  it("one country", () => {
    expect(
      groupBar({ kind: "brands", picks: [pick("TH", "b1", "Shopee")] }, nameOf)
        .title,
    ).toBe("Join Shopee in 1 country");
  });
});

describe("joinRefusal (#5550: one link, one brand, every country)", () => {
  it("refuses picks that name different brands, in the API's words", () => {
    expect(
      joinRefusal(
        [pick("TH", "b1", "Shopee"), pick("SG", "b2", "Shopee Mall")],
        ["TH", "SG"],
        nameOf,
      ),
    ).toBe(ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE);
  });
  it("names the countries left out, in the API's words", () => {
    expect(
      joinRefusal([pick("TH", "b1", "Shopee")], ["TH", "SG", "MY"], nameOf),
    ).toBe(adminV2BrandJoinCountryLeftOutMessage(["Singapore", "Malaysia"]));
  });
  it("one brand in every country is fine", () => {
    expect(
      joinRefusal(
        [pick("TH", "b1", "Shopee"), pick("SG", "b1", "Shopee")],
        ["TH", "SG"],
        nameOf,
      ),
    ).toBeNull();
  });
});

describe("countries (4E, board 6.5)", () => {
  const REGIONS = [
    {
      slug: "sea",
      label: "Southeast Asia",
      countries: [
        { iso2: "TH", name: "Thailand" },
        { iso2: "SG", name: "Singapore" },
        { iso2: "MY", name: "Malaysia" },
      ],
    },
    {
      slug: "other",
      label: "Other countries",
      countries: [{ iso2: "JP", name: "Japan" }],
    },
  ];

  it("keeps only the admin's markets, and drops an empty region", () => {
    expect(regionsInMarkets(REGIONS, "all")).toEqual(REGIONS);
    expect(regionsInMarkets(REGIONS, ["TH", "MY"])).toEqual([
      {
        slug: "sea",
        label: "Southeast Asia",
        countries: [
          { iso2: "TH", name: "Thailand" },
          { iso2: "MY", name: "Malaysia" },
        ],
      },
    ]);
  });

  it("Worldwide stands alone", () => {
    const some = { worldwide: false, codes: ["TH"] };
    expect(toggleWorldwide(some)).toEqual({ worldwide: true, codes: [] });
    expect(toggleCountry({ worldwide: true, codes: [] }, "SG")).toEqual({
      worldwide: false,
      codes: ["SG"],
    });
    expect(toggleWorldwide({ worldwide: true, codes: [] })).toEqual({
      worldwide: false,
      codes: [],
    });
  });

  it("Select all per region, then Clear", () => {
    const codes = ["TH", "SG", "MY"];
    const all = toggleRegion({ worldwide: false, codes: ["SG"] }, codes);
    expect(all).toEqual({ worldwide: false, codes: ["SG", "TH", "MY"] });
    expect(toggleRegion(all, codes)).toEqual({ worldwide: false, codes: [] });
  });
});

describe("newRequestId", () => {
  it("matches the join's request id pattern", () => {
    const pattern = new RegExp(ADMIN_V2_BRAND_JOIN_REQUEST_ID_PATTERN);
    expect(pattern.test(newRequestId())).toBe(true);
  });
});

describe("partnerRatePrefill (#3890: never guessed)", () => {
  it("takes a single plain rate", () => {
    expect(partnerRatePrefill("5%")).toBe("5");
    expect(partnerRatePrefill("8.57 %")).toBe("8.57");
  });
  it("leaves anything else empty", () => {
    expect(partnerRatePrefill("")).toBe("");
    expect(partnerRatePrefill("Up to 8.57%")).toBe("");
    expect(partnerRatePrefill("2%, 5%")).toBe("");
    expect(partnerRatePrefill("50 THB")).toBe("");
  });
});

describe("the program sections (4C, 4E)", () => {
  const found = {
    rate: "5%",
    tracking_days: 7,
    confirm_days: 45,
    cashback_rule: "allowed" as const,
    max_cap: 500,
  };

  it("open filled from the partner", () => {
    const draft = programDraftFrom(found);
    expect(draft.rateText).toBe("5");
    expect(draft.maxCap).toBe("500");
    expect(draft.feeMode).toBe("auto");
    expect(draft.cashbackAllowed).toBe(true);
    expect(draft.trackingDays).toBe("7");
    expect(draft.confirmDays).toBe("45");
  });

  it("a value the partner did not give stays empty", () => {
    const draft = programDraftFrom({
      rate: "",
      tracking_days: null,
      confirm_days: null,
      cashback_rule: null,
    });
    expect(draft.rateText).toBe("");
    expect(draft.maxCap).toBe("");
    expect(draft.cashbackAllowed).toBeNull();
    expect(draft.trackingDays).toBe("");
    expect(draft.confirmDays).toBe("");
  });

  it("refuses before anything is written: no member rate, no cashback answer", () => {
    const draft = programDraftFrom(found);
    expect(programDraftProblem(draft)).toBeNull();
    expect(programDraftProblem({ ...draft, rateText: "" })).toBe(
      MEMBER_RATE_ATTACH_REASON,
    );
    expect(programDraftProblem({ ...draft, cashbackAllowed: null })).toBe(
      CASHBACK_ALLOWED_ATTACH_REASON,
    );
    expect(programDraftProblem({ ...draft, rateText: "1.234" })).toMatch(
      /2 decimals/,
    );
    expect(programDraftProblem({ ...draft, maxCap: "abc" })).toMatch(
      /2 decimals/,
    );
  });

  it("one PATCH body: Auto takes the fee off, cut to 2 decimals", () => {
    const stored = {
      _id: "p1",
      cashback_allowed: null,
      product_types: [],
      competitor_rates: [],
    } as unknown as Offer;
    const body = programPatchBody(
      { ...programDraftFrom(found), rateText: "8.57" },
      30,
      stored,
    );
    expect(body.get("commission_store")).toBe("5.99");
    expect(body.get("max_cap")).toBe("500");
    expect(body.get("all_product_types")).toBe("true");
    expect(body.get("fee_mode")).toBeNull();
    expect(body.get("cashback_allowed")).toBe("true");
    expect(body.get("tracking_period_mode")).toBe("auto");
  });

  it("Manual sends the typed rate and the mode; a stored answer is not sent again", () => {
    const stored = {
      _id: "p1",
      cashback_allowed: false,
      fee_mode: "auto",
    } as unknown as Offer;
    const body = programPatchBody(
      { ...programDraftFrom(found), feeMode: "manual", rateText: "4.2" },
      30,
      stored,
    );
    expect(body.get("commission_store")).toBe("4.2");
    expect(body.get("fee_mode")).toBe("manual");
    expect(body.get("cashback_allowed")).toBeNull();
  });
});
