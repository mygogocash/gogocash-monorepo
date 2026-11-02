import { describe, expect, it } from "vitest";

import type { ResCategoryList } from "@/types/category";

import {
  TERMS_EMPTY_MESSAGE,
  TERMS_MAX_CHARACTERS,
  activeTermsCategories,
  buildTermsRows,
  buildTermsSavePlan,
  draftChangeCount,
  draftFromPolicy,
  filterTermsRows,
  firstTooLong,
  languagesLine,
  savedLanguagesLine,
  termsAfterSave,
  termsFrameCounts,
  termsNameProblem,
  type CategoryPolicyEntry,
  type TermsDraft,
} from "./termsModel";

function category(
  id: string,
  name: string,
  extra: Partial<ResCategoryList> = {},
): ResCategoryList {
  return {
    _id: id,
    name,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    ...extra,
  };
}

const FASHION = category("cat-fashion", "Fashion");
const TRAVEL = category("cat-travel", "Travel");
const SPORTS = category("cat-sports", "Sports");

const FASHION_POLICY: CategoryPolicyEntry = {
  category_id: "cat-fashion",
  terms: {
    primary_locale: "en",
    translations: {
      en: "Rewards need advertiser approval. Keep your receipt.",
      th: "ต้องรอร้านค้าอนุมัติ",
    },
  },
  banner: { primary_locale: "en", translations: { en: "Shop and earn" } },
  updatedAt: "2026-10-18T09:30:00.000Z",
};

function draft(partial: Partial<TermsDraft> = {}): TermsDraft {
  return {
    terms: { th: "", en: "" },
    banner: { th: "", en: "" },
    bannerFile: null,
    ...partial,
  };
}

describe("termsModel: the list (board 1A)", () => {
  it("keeps active and legacy categories and drops retired ones", () => {
    const rows = activeTermsCategories([
      FASHION,
      { ...TRAVEL, lifecycle_status: "active" },
      { ...SPORTS, lifecycle_status: "retired" },
    ]);
    expect(rows.map((row) => row._id)).toEqual(["cat-fashion", "cat-travel"]);
  });

  it("builds one row per category: written with words, last update and languages", () => {
    const rows = buildTermsRows([FASHION, TRAVEL], [FASHION_POLICY]);
    expect(rows).toHaveLength(2);
    const [fashion, travel] = rows;
    expect(fashion).toMatchObject({
      id: "cat-fashion",
      name: "Fashion",
      written: true,
      words: 7,
      updatedAt: "2026-10-18T09:30:00.000Z",
    });
    expect(languagesLine(fashion.languages)).toBe("English, Thai");
    expect(travel).toMatchObject({
      id: "cat-travel",
      written: false,
      words: 0,
      updatedAt: null,
      languages: [],
    });
  });

  it("counts the words of the language written first", () => {
    const rows = buildTermsRows(
      [FASHION],
      [
        {
          category_id: "cat-fashion",
          terms: {
            primary_locale: "th",
            translations: { th: "หนึ่ง สอง", en: "one two three four" },
          },
        },
      ],
    );
    expect(rows[0].words).toBeGreaterThan(0);
    expect(rows[0].words).toBeLessThan(4);
  });

  it("a policy with a banner and no terms text is not written yet", () => {
    const rows = buildTermsRows(
      [TRAVEL],
      [
        {
          category_id: "cat-travel",
          banner: { primary_locale: "th", translations: { th: "โปร" } },
          terms: { primary_locale: "th", translations: { th: "   " } },
        },
      ],
    );
    expect(rows[0].written).toBe(false);
    expect(rows[0].languages).toEqual([]);
  });

  it("names every stored language, not only the ones this page edits", () => {
    const rows = buildTermsRows(
      [FASHION],
      [
        {
          category_id: "cat-fashion",
          terms: {
            primary_locale: "en",
            translations: { en: "Terms", ja: "規約" },
          },
        },
      ],
    );
    expect(languagesLine(rows[0].languages)).toBe("English, Japanese");
  });

  it("counts the two frames over every category", () => {
    const rows = buildTermsRows([FASHION, TRAVEL, SPORTS], [FASHION_POLICY]);
    expect(termsFrameCounts(rows)).toEqual({ written: 1, notWritten: 2 });
  });

  it("filters by frame and by a part of the category name", () => {
    const rows = buildTermsRows([FASHION, TRAVEL, SPORTS], [FASHION_POLICY]);
    expect(
      filterTermsRows(rows, { frame: "written", search: "" }).map((r) => r.id),
    ).toEqual(["cat-fashion"]);
    expect(
      filterTermsRows(rows, { frame: "notWritten", search: "" }).map(
        (r) => r.id,
      ),
    ).toEqual(["cat-travel", "cat-sports"]);
    expect(
      filterTermsRows(rows, { frame: null, search: "  tRav " }).map(
        (r) => r.id,
      ),
    ).toEqual(["cat-travel"]);
    expect(
      filterTermsRows(rows, { frame: "written", search: "travel" }),
    ).toEqual([]);
  });
});

describe("termsModel: the draft (boards 1B and 1C)", () => {
  it("starts from the saved Thai and English text", () => {
    expect(draftFromPolicy(FASHION_POLICY)).toEqual({
      terms: {
        th: "ต้องรอร้านค้าอนุมัติ",
        en: "Rewards need advertiser approval. Keep your receipt.",
      },
      banner: { th: "", en: "Shop and earn" },
      bannerFile: null,
    });
    expect(draftFromPolicy(undefined)).toEqual(draft());
  });

  it("counts each changed box and a picked banner picture as one change", () => {
    const base = draftFromPolicy(FASHION_POLICY);
    expect(draftChangeCount(base, base)).toBe(0);
    const edited: TermsDraft = {
      ...base,
      terms: { ...base.terms, th: `${base.terms.th} เพิ่ม` },
      banner: { ...base.banner, en: "Shop more" },
      bannerFile: new File(["x"], "banner.png", { type: "image/png" }),
    };
    expect(draftChangeCount(edited, base)).toBe(3);
  });
});

describe("termsModel: too long (board 1E) uses the server's measure", () => {
  it("allows exactly 50,000 JavaScript characters", () => {
    expect(TERMS_MAX_CHARACTERS).toBe(50_000);
    expect(
      firstTooLong(draft({ terms: { th: "a".repeat(50_000), en: "" } })),
    ).toBeNull();
  });

  it("refuses 50,001 and names the language and the length", () => {
    expect(
      firstTooLong(draft({ terms: { th: "", en: "a".repeat(50_001) } })),
    ).toEqual({ field: "terms", locale: "en", length: 50_001 });
  });

  it("counts a Thai mark as the server does, not as a reader sees it", () => {
    // "กิ" is one character to a reader and two to String.length.
    const thai = "กิ".repeat(25_001);
    expect(thai.length).toBe(50_002);
    expect(firstTooLong(draft({ terms: { th: thai, en: "" } }))).toEqual({
      field: "terms",
      locale: "th",
      length: 50_002,
    });
  });

  it("checks the banner text too", () => {
    expect(
      firstTooLong(draft({ banner: { th: "a".repeat(50_001), en: "" } })),
    ).toEqual({ field: "banner", locale: "th", length: 50_001 });
  });
});

describe("termsModel: the save (board 1D)", () => {
  it("sends only the terms block when only the terms changed, keeping other languages", () => {
    const policy: CategoryPolicyEntry = {
      category_id: "cat-fashion",
      terms: {
        primary_locale: "en",
        translations: { en: "Old English", th: "Old Thai", ja: "規約" },
        content_source: "template_plus",
        template_id: "minimal",
        additional_terms: { en: "Extra" },
      },
      banner: { primary_locale: "en", translations: { en: "Shop" } },
    };
    const baseline = draftFromPolicy(policy);
    const plan = buildTermsSavePlan({
      categoryId: "cat-fashion",
      policy,
      baseline,
      draft: { ...baseline, terms: { ...baseline.terms, th: "New Thai" } },
    });
    expect(plan).toEqual({
      ok: true,
      payload: {
        category_id: "cat-fashion",
        terms: {
          primary_locale: "en",
          translations: { en: "Old English", th: "New Thai", ja: "規約" },
          content_source: "custom",
          template_id: null,
        },
      },
    });
  });

  it("sends only the banner block when only the banner text changed", () => {
    const baseline = draftFromPolicy(FASHION_POLICY);
    const plan = buildTermsSavePlan({
      categoryId: "cat-fashion",
      policy: FASHION_POLICY,
      baseline,
      draft: { ...baseline, banner: { th: "ช้อปเลย", en: "Shop and earn" } },
    });
    expect(plan).toEqual({
      ok: true,
      payload: {
        category_id: "cat-fashion",
        banner: {
          primary_locale: "en",
          translations: { en: "Shop and earn", th: "ช้อปเลย" },
          content_source: "custom",
          template_id: null,
        },
      },
    });
  });

  it("clears the banner text when every language of it is emptied", () => {
    const baseline = draftFromPolicy(FASHION_POLICY);
    const plan = buildTermsSavePlan({
      categoryId: "cat-fashion",
      policy: FASHION_POLICY,
      baseline,
      draft: { ...baseline, banner: { th: "", en: "  " } },
    });
    expect(plan).toEqual({
      ok: true,
      payload: { category_id: "cat-fashion", clear_banner: true },
    });
  });

  it("moves the first language to one that still has text", () => {
    const baseline = draftFromPolicy(FASHION_POLICY);
    const plan = buildTermsSavePlan({
      categoryId: "cat-fashion",
      policy: FASHION_POLICY,
      baseline,
      draft: { ...baseline, terms: { th: "ไทยใหม่", en: "" } },
    });
    expect(plan.ok && plan.payload.terms?.primary_locale).toBe("th");
    expect(plan.ok && plan.payload.terms?.translations).toEqual({
      th: "ไทยใหม่",
    });
  });

  it("refuses to empty the terms of a written category", () => {
    const baseline = draftFromPolicy(FASHION_POLICY);
    expect(
      buildTermsSavePlan({
        categoryId: "cat-fashion",
        policy: FASHION_POLICY,
        baseline,
        draft: { ...baseline, terms: { th: " ", en: "" } },
      }),
    ).toEqual({ ok: false, message: TERMS_EMPTY_MESSAGE });
  });

  it("a category with no terms yet needs terms before anything else saves", () => {
    const baseline = draftFromPolicy(undefined);
    expect(
      buildTermsSavePlan({
        categoryId: "cat-travel",
        policy: undefined,
        baseline,
        draft: { ...baseline, banner: { th: "โปร", en: "" } },
      }),
    ).toEqual({ ok: false, message: TERMS_EMPTY_MESSAGE });

    const plan = buildTermsSavePlan({
      categoryId: "cat-travel",
      policy: undefined,
      baseline,
      draft: { ...baseline, terms: { th: "", en: "First terms" } },
    });
    expect(plan).toEqual({
      ok: true,
      payload: {
        category_id: "cat-travel",
        terms: {
          primary_locale: "en",
          translations: { en: "First terms" },
          content_source: "custom",
          template_id: null,
        },
      },
    });
  });

  it("words the saved languages for the toast", () => {
    expect(savedLanguagesLine({ th: "a" })).toBe("Thai");
    expect(savedLanguagesLine({ th: "a", en: "b" })).toBe("Thai and English");
    expect(savedLanguagesLine({ en: "b", ja: "c", th: "a" })).toBe(
      "Thai, English and Japanese",
    );
    expect(savedLanguagesLine({})).toBe("");
  });
});

describe("termsModel: a save starts from the server's copy (review round 1)", () => {
  // The copy this tab loaded, and the server's copy read again at save time.
  const OLD: CategoryPolicyEntry = {
    category_id: "cat-fashion",
    terms: {
      primary_locale: "en",
      translations: { en: "Old English", th: "Old Thai" },
    },
    banner: { primary_locale: "en", translations: { en: "Shop" } },
  };
  const FRESH: CategoryPolicyEntry = {
    category_id: "cat-fashion",
    terms: {
      primary_locale: "en",
      translations: { en: "Old English", th: "Thai saved since", ja: "規約" },
    },
    banner: { primary_locale: "en", translations: { en: "Shop" } },
  };

  it("lays only the changed languages over the server's copy", () => {
    const baseline = draftFromPolicy(OLD);
    const plan = buildTermsSavePlan({
      categoryId: "cat-fashion",
      policy: FRESH,
      baseline,
      draft: { ...baseline, terms: { ...baseline.terms, en: "New English" } },
    });
    expect(plan.ok && plan.payload.terms?.translations).toEqual({
      en: "New English",
      th: "Thai saved since",
      ja: "規約",
    });
  });

  it("refuses a box the server changed after Edit instead of overwriting it", () => {
    const baseline = draftFromPolicy(OLD);
    expect(
      buildTermsSavePlan({
        categoryId: "cat-fashion",
        policy: FRESH,
        baseline,
        draft: { ...baseline, terms: { ...baseline.terms, th: "My Thai" } },
      }),
    ).toEqual({
      ok: false,
      message:
        "The saved Thai terms changed after you pressed Edit. Copy your text, press Discard, and press Edit again to start from the saved copy.",
    });
  });

  it("refuses banner text the server changed after Edit", () => {
    const baseline = draftFromPolicy(OLD);
    const plan = buildTermsSavePlan({
      categoryId: "cat-fashion",
      policy: {
        ...OLD,
        banner: { primary_locale: "en", translations: { en: "Shop now" } },
      },
      baseline,
      draft: { ...baseline, banner: { ...baseline.banner, en: "Mine" } },
    });
    expect(plan).toEqual({
      ok: false,
      message:
        "The saved English banner text changed after you pressed Edit. Copy your text, press Discard, and press Edit again to start from the saved copy.",
    });
  });

  it("refuses a save after the saved terms were deleted since Edit (review round 2, finding 3)", () => {
    const deleted = {
      ok: false,
      message:
        "The saved terms were deleted after you pressed Edit. Copy your text, press Discard, and press Edit again to start from the saved copy.",
    };
    // Delete content on the classic tab: the server has no policy any more.
    const baseline = draftFromPolicy(OLD);
    expect(
      buildTermsSavePlan({
        categoryId: "cat-fashion",
        policy: undefined,
        baseline,
        draft: { ...baseline, banner: { ...baseline.banner, th: "โปร" } },
      }),
    ).toEqual(deleted);
    // Banner text alone was enough to have something to lose.
    const bannerOnly = draftFromPolicy({
      category_id: "cat-fashion",
      banner: { primary_locale: "en", translations: { en: "Shop" } },
    });
    expect(
      buildTermsSavePlan({
        categoryId: "cat-fashion",
        policy: undefined,
        baseline: bannerOnly,
        draft: { ...bannerOnly, terms: { th: "", en: "First terms" } },
      }),
    ).toEqual(deleted);
  });

  it("a box the server changed to the same text is not a conflict", () => {
    const baseline = draftFromPolicy(OLD);
    const plan = buildTermsSavePlan({
      categoryId: "cat-fashion",
      policy: FRESH,
      baseline,
      draft: {
        ...baseline,
        terms: { ...baseline.terms, th: "Thai saved since" },
      },
    });
    expect(plan.ok).toBe(true);
  });

  it("names the languages the terms are in after the save, from the server's copy", () => {
    const baseline = draftFromPolicy(OLD);
    expect(
      termsAfterSave(FRESH, baseline, {
        ...baseline,
        terms: { ...baseline.terms, en: "New English" },
      }),
    ).toEqual({ en: "New English", th: "Thai saved since", ja: "規約" });
  });

  it("refuses a category name a save would rewrite, and passes a clean one", () => {
    expect(termsNameProblem("Food & Drink")).toBeNull();
    expect(termsNameProblem("Food  &  Drink")).toBe(
      "Saving terms here would rename “Food  &  Drink” to “Food & Drink”. Rename it on Category first.",
    );
    expect(termsNameProblem(" Travel")).toBe(
      "Saving terms here would rename “ Travel” to “Travel”. Rename it on Category first.",
    );
  });
});
