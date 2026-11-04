import { describe, it, expect } from "vitest";
import {
  OFFER_MOCK_TERMS,
  CATEGORY_MOCK_TERMS,
  memberShownCategoryTerms,
  memberShownTermsMapFromCategoryList,
  resolveGoGoCashCategory,
  resolveOfferGoGoCashCategoryName,
  resolveOfferPolicyBaseTerms,
  templateTermsToStore,
} from "./offerPolicyTerms";

describe("resolveOfferGoGoCashCategoryName (#724/#734 brand category wins)", () => {
  it("prefers the GoGoCash brand category over the partner feed", () => {
    // TikTok Shop: partner "Marketplace", GoGoCash override "Shopping Platform".
    expect(
      resolveOfferGoGoCashCategoryName("Shopping Platform", "Marketplace"),
    ).toBe("Shopping Platform");
  });

  it("falls back to the partner feed when no brand category is set", () => {
    expect(resolveOfferGoGoCashCategoryName("", "Marketplace")).toBe(
      "Marketplace",
    );
    expect(resolveOfferGoGoCashCategoryName(null, "  Electronics ")).toBe(
      "Electronics",
    );
  });

  it("returns empty when neither is set", () => {
    expect(resolveOfferGoGoCashCategoryName("", "")).toBe("");
    expect(resolveOfferGoGoCashCategoryName(undefined, undefined)).toBe("");
  });
});

describe("automatic policy follows the GoGoCash brand category (#734)", () => {
  const cats = [
    { _id: "mkt", name: "Marketplace" },
    { _id: "shop", name: "Shopping Platform" },
  ];
  const policies = {
    mkt: "Marketplace T&C",
    shop: "Shopping Platform T&C",
  };

  it("uses the GoGoCash brand category's policy, not the partner category", () => {
    // The forms pass resolveOfferGoGoCashCategoryName(brand, partner) as the
    // automatic ("") policy category name.
    const name = resolveOfferGoGoCashCategoryName(
      "Shopping Platform",
      "Marketplace",
    );
    expect(resolveOfferPolicyBaseTerms("", name, cats, policies)).toBe(
      "Shopping Platform T&C",
    );
  });

  it("falls back to the partner category policy when no override is set", () => {
    const name = resolveOfferGoGoCashCategoryName("", "Marketplace");
    expect(resolveOfferPolicyBaseTerms("", name, cats, policies)).toBe(
      "Marketplace T&C",
    );
  });
});

describe("resolveGoGoCashCategory (#724 partner→GoGoCash match)", () => {
  const cats = [
    { _id: "cat1", name: "Shopping" },
    { _id: "digi", name: "Digital Services" },
  ];

  it("matches the partner category name case-insensitively (trimmed)", () => {
    expect(resolveGoGoCashCategory("  digital services ", cats)?._id).toBe(
      "digi",
    );
    expect(resolveGoGoCashCategory("Shopping", cats)?.name).toBe("Shopping");
  });

  it("returns null for no match, empty, or nullish input", () => {
    expect(resolveGoGoCashCategory("Travel", cats)).toBeNull();
    expect(resolveGoGoCashCategory("", cats)).toBeNull();
    expect(resolveGoGoCashCategory(null, cats)).toBeNull();
    expect(resolveGoGoCashCategory(undefined, cats)).toBeNull();
  });
});

describe("resolveOfferPolicyBaseTerms", () => {
  const cats = [
    { _id: "cat1", name: "Shopping" },
    { _id: "elec", name: "Electronics" },
  ];

  it("given custom mode > returns empty so the admin writes their own", () => {
    expect(
      resolveOfferPolicyBaseTerms("custom", "Electronics", cats, {
        cat1: "x",
      }),
    ).toBe("");
  });

  it("given a pinned category with configured text > returns that text", () => {
    expect(
      resolveOfferPolicyBaseTerms("cat1", "Electronics", cats, {
        cat1: "Shopping terms",
      }),
    ).toBe("Shopping terms");
  });

  it("given automatic + offer category matches a configured policy > returns it", () => {
    expect(
      resolveOfferPolicyBaseTerms("", "Electronics", cats, {
        elec: "Elec terms",
      }),
    ).toBe("Elec terms");
  });

  it("given a pinned category with no configured text > returns that category's default sample", () => {
    expect(resolveOfferPolicyBaseTerms("cat1", "Electronics", cats, {})).toBe(
      CATEGORY_MOCK_TERMS.shopping,
    );
  });

  it("given automatic + offer category has a known default > returns that category default", () => {
    expect(resolveOfferPolicyBaseTerms("", "Electronics", cats, {})).toBe(
      CATEGORY_MOCK_TERMS.electronics,
    );
  });

  it("given an unknown category with nothing configured > falls back to the generic sample", () => {
    expect(resolveOfferPolicyBaseTerms("", "Unknown", cats, {})).toBe(
      OFFER_MOCK_TERMS,
    );
  });

  it("every known category has a multi-line default sample", () => {
    for (const text of Object.values(CATEGORY_MOCK_TERMS)) {
      expect(text.split("\n").length).toBeGreaterThanOrEqual(4);
    }
  });
});

// #4968 (founder decision, 1 Nov 2026): a brand on a category's terms follows
// the category, so the form stores no copy of the category's own text.
describe("templateTermsToStore (#4968 brands follow the category)", () => {
  const categoryTerms = "1. Category rule\n2. Second rule";

  it("stores nothing when the text is the category's own terms", () => {
    expect(templateTermsToStore(categoryTerms, categoryTerms)).toBe("");
  });

  it("ignores surrounding space and Windows line ends when comparing", () => {
    expect(
      templateTermsToStore(
        "  1. Category rule\r\n2. Second rule \n",
        categoryTerms,
      ),
    ).toBe("");
  });

  it("keeps edited text exactly as typed: the brand's own terms", () => {
    const edited = "1. Category rule\n2. Second rule\n3. Brand rule";
    expect(templateTermsToStore(edited, categoryTerms)).toBe(edited);
  });

  it("keeps text when the category has no terms to follow", () => {
    expect(templateTermsToStore("Brand terms", "")).toBe("Brand terms");
    expect(templateTermsToStore("Brand terms", "   ")).toBe("Brand terms");
  });

  it("stores nothing for blank text", () => {
    expect(templateTermsToStore("   ", categoryTerms)).toBe("");
    expect(templateTermsToStore("", "")).toBe("");
  });

  it("keeps the preview when the app shows the category differently (H1)", () => {
    expect(templateTermsToStore("ไทย\n\nเพิ่มเติม", "Travel terms")).toBe(
      "ไทย\n\nเพิ่มเติม",
    );
  });
});

// #4968 H1: what the member app shows once a brand stores no text
// (apps/app/src/account/policyResource.ts, called with no language, so "en").
// The API's twin is pinned by the same cases in
// apps/api/src/offer/category-terms.spec.ts.
describe("memberShownCategoryTerms (#4968 H1, the app's reading)", () => {
  it("shows the English text first, trimmed, whatever the primary language", () => {
    expect(
      memberShownCategoryTerms({
        primary_locale: "th",
        translations: { th: "ไทย", en: "  English terms  " },
      }),
    ).toBe("English terms");
  });

  it("else the first language with text, in stored order", () => {
    expect(
      memberShownCategoryTerms({
        translations: { th: "   ", ja: "日本", zh: "中文" },
      }),
    ).toBe("日本");
  });

  it("never adds the extra terms", () => {
    expect(
      memberShownCategoryTerms({
        translations: { en: "Base" },
        additional_terms: { en: "Extra" },
      }),
    ).toBe("Base");
  });

  it.each([
    null,
    undefined,
    "legacy text",
    {},
    { translations: null },
    { translations: {} },
    { translations: { en: "  " } },
    { translations: ["x"] },
  ])("is empty when the app shows no category text (%j)", (terms) => {
    expect(memberShownCategoryTerms(terms)).toBe("");
  });

  it("is empty when the app would fail on a value that is not text", () => {
    expect(memberShownCategoryTerms({ translations: { en: 5 } })).toBe("");
    expect(
      memberShownCategoryTerms({ translations: { th: null, ja: "J" } }),
    ).toBe("");
  });
});

describe("memberShownTermsMapFromCategoryList (#4968 H1)", () => {
  it("maps each listed category to the text the app shows for it", () => {
    expect(
      memberShownTermsMapFromCategoryList([
        {
          category_id: " travel ",
          terms: {
            primary_locale: "th",
            translations: { th: "ไทย", en: "Travel terms" },
            additional_terms: { th: "เพิ่มเติม" },
          },
        },
        { category_id: "blank", terms: { translations: { en: "  " } } },
        { category_id: "", terms: { translations: { en: "No id" } } },
        null,
      ]),
    ).toEqual({ travel: "Travel terms" });
  });

  it("reads nothing from an older string map, so nothing is blanked against it", () => {
    expect(
      memberShownTermsMapFromCategoryList({ travel: "Travel terms" }),
    ).toEqual({});
  });
});
