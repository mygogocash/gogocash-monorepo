/**
 * Credit score, redesign page 25 (#4211): the pure rules behind the page.
 * The scoring set-up is read in the API's own shape (four 0-1 weights,
 * `min_score` / `max_score` tiers) and in the admin mock's older shape (three
 * percent weights, `min` / `max` tiers), and each saves back in the shape it
 * was read in.
 */
import { describe, expect, it } from "vitest";

import {
  canChangeScore,
  canEditScoring,
  checkDraft,
  configBody,
  creditListQuery,
  creditPageFromApi,
  creditSummaryQuery,
  draftFrom,
  emptyWords,
  historyLines,
  newScoreCheck,
  savedNote,
  scoreParts,
  scoreRange,
  scoringConfigFromApi,
  tierFrames,
  tierWords,
  type ScoringConfig,
} from "./creditScoreModel";

/** `GET /admin/credit-scores/config` as the API answers it (toPublicConfig). */
const API_CONFIG = {
  tiers: [
    {
      name: "Bronze",
      min_score: 0,
      max_score: 200,
      color: "#CD7F32",
      benefits: ["Basic cashback"],
      benefit_keys: ["cashback_every_purchase"],
    },
    { name: "Silver", min_score: 201, max_score: 500, color: "#C0C0C0" },
    { name: "Gold", min_score: 501, max_score: 800, color: "#FFD700" },
    { name: "Platinum", min_score: 801, max_score: 1000, color: "#E5E4E2" },
  ],
  weights: {
    conversion_count: 0.4,
    total_spend: 0.1,
    referral_count: 0.3,
    account_age_days: 0.2,
  },
  max_score: 1000,
};

/** The admin mock's older answer (mockAdminFeatures.ts `scoringConfig`). */
const MOCK_CONFIG = {
  transactionWeight: 40,
  referralWeight: 35,
  membershipWeight: 25,
  tiers: [
    { name: "bronze", min: 0, max: 299 },
    { name: "silver", min: 300, max: 599 },
    { name: "gold", min: 600, max: 799 },
    { name: "platinum", min: 800, max: 1000 },
  ],
};

function apiConfig(): ScoringConfig {
  const config = scoringConfigFromApi(API_CONFIG);
  if (!config) throw new Error("API config did not parse");
  return config;
}

function mockConfig(): ScoringConfig {
  const config = scoringConfigFromApi(MOCK_CONFIG);
  if (!config) throw new Error("mock config did not parse");
  return config;
}

/** A set-up whose top score is 800, so a check against a fixed 1,000 shows. */
function topAt800(): ScoringConfig {
  const config = scoringConfigFromApi({
    ...API_CONFIG,
    tiers: [
      { name: "Bronze", min_score: 0, max_score: 200, color: "#CD7F32" },
      { name: "Silver", min_score: 201, max_score: 450, color: "#C0C0C0" },
      { name: "Gold", min_score: 451, max_score: 650, color: "#FFD700" },
      { name: "Platinum", min_score: 651, max_score: 800, color: "#E5E4E2" },
    ],
    max_score: 800,
  });
  if (!config) throw new Error("800 config did not parse");
  return config;
}

describe("scoringConfigFromApi", () => {
  it("reads the API's four 0-1 weights as percents, in the order the server sums them", () => {
    const config = apiConfig();
    expect(config.shape).toBe("api");
    expect(config.weights).toEqual([
      { key: "conversion_count", label: "Transactions", percent: 40 },
      { key: "total_spend", label: "Spend", percent: 10 },
      { key: "referral_count", label: "Referrals", percent: 30 },
      { key: "account_age_days", label: "Account age", percent: 20 },
    ]);
    expect(config.maxScore).toBe(1000);
    expect(config.tiers.map((tier) => [tier.name, tier.min, tier.max])).toEqual(
      [
        ["Bronze", 0, 200],
        ["Silver", 201, 500],
        ["Gold", 501, 800],
        ["Platinum", 801, 1000],
      ],
    );
    expect(config.tiers[0].color).toBe("#CD7F32");
  });

  it("uses the server's 0.25 for a weight the stored set-up leaves out", () => {
    const config = scoringConfigFromApi({ ...API_CONFIG, weights: undefined });
    expect(config?.weights.map((weight) => weight.percent)).toEqual([
      25, 25, 25, 25,
    ]);
  });

  it("orders the tiers by their lowest score, whatever order they are stored in", () => {
    const config = scoringConfigFromApi({
      ...API_CONFIG,
      tiers: [...API_CONFIG.tiers].reverse(),
    });
    expect(config?.tiers.map((tier) => tier.name)).toEqual([
      "Bronze",
      "Silver",
      "Gold",
      "Platinum",
    ]);
  });

  it("reads the admin mock's three percent weights and min / max tiers", () => {
    const config = mockConfig();
    expect(config.shape).toBe("legacy");
    expect(config.weights).toEqual([
      { key: "transactionWeight", label: "Transactions", percent: 40 },
      { key: "referralWeight", label: "Referrals", percent: 35 },
      { key: "membershipWeight", label: "Membership", percent: 25 },
    ]);
    expect(config.maxScore).toBe(1000);
    expect(config.tiers[2]).toMatchObject({ name: "gold", min: 600, max: 799 });
  });

  it("answers null for an answer it cannot read", () => {
    expect(scoringConfigFromApi(null)).toBeNull();
    expect(scoringConfigFromApi("nope")).toBeNull();
    expect(scoringConfigFromApi({ tiers: [] })).toBeNull();
  });
});

describe("checkDraft: Save weights", () => {
  it("is off while nothing changed, even at 100%", () => {
    const config = apiConfig();
    const check = checkDraft(config, draftFrom(config));
    expect(check.totalHundredths).toBe(10000);
    expect(check.dirty).toBe(false);
    expect(check.canSave).toBe(false);
  });

  it("stays off until the weights add up to 100%", () => {
    const config = mockConfig();
    const draft = draftFrom(config);
    draft.weights.membershipWeight = "20";
    const short = checkDraft(config, draft);
    expect(short.totalHundredths).toBe(9500);
    expect(short.canSave).toBe(false);

    draft.weights.transactionWeight = "45";
    const whole = checkDraft(config, draft);
    expect(whole.totalHundredths).toBe(10000);
    expect(whole.canSave).toBe(true);
  });

  it("adds two-decimal percents exactly", () => {
    const config = mockConfig();
    const draft = draftFrom(config);
    draft.weights = {
      transactionWeight: "33.33",
      referralWeight: "33.33",
      membershipWeight: "33.34",
    };
    expect(checkDraft(config, draft).totalHundredths).toBe(10000);
    expect(checkDraft(config, draft).canSave).toBe(true);
  });

  it("refuses a weight that is not a number from 0 to 100", () => {
    const config = mockConfig();
    const draft = draftFrom(config);
    draft.weights.transactionWeight = "-5";
    const check = checkDraft(config, draft);
    expect(check.weightErrors.transactionWeight).toBe(
      "A number from 0 to 100.",
    );
    expect(check.totalHundredths).toBeNull();
    expect(check.canSave).toBe(false);

    draft.weights.transactionWeight = "101";
    expect(checkDraft(config, draft).weightErrors.transactionWeight).toBe(
      "A number from 0 to 100.",
    );
  });

  // Review L4 on #5252: a stored 1/3, 1/3, 1/3, 0 reads 33.33 x3 + 0, so a
  // tier-only change must not be judged (or sent) on the rounded weights.
  it("a tier-only change saves on stored weights that read 99.99%; the 100% rule waits for a weight change", () => {
    const config = scoringConfigFromApi({
      ...API_CONFIG,
      weights: {
        conversion_count: 1 / 3,
        total_spend: 1 / 3,
        referral_count: 1 / 3,
        account_age_days: 0,
      },
    }) as ScoringConfig;
    expect(config.weights.map((weight) => weight.percent)).toEqual([
      33.33, 33.33, 33.33, 0,
    ]);
    const draft = draftFrom(config);
    draft.limits = ["250", "500", "800"];
    const tierOnly = checkDraft(config, draft);
    expect(tierOnly.totalHundredths).toBe(9999);
    expect(tierOnly.weightsDirty).toBe(false);
    expect(tierOnly.canSave).toBe(true);

    draft.weights.account_age_days = "0.01";
    const weighted = checkDraft(config, draft);
    expect(weighted.weightsDirty).toBe(true);
    expect(weighted.totalHundredths).toBe(10000);
    expect(weighted.canSave).toBe(true);

    draft.weights.account_age_days = "0.02";
    expect(checkDraft(config, draft).canSave).toBe(false);
  });

  it("keeps each tier limit above the one before and below the top score", () => {
    const config = apiConfig();
    const draft = draftFrom(config);
    expect(draft.limits).toEqual(["200", "500", "800"]);

    draft.limits = ["200", "150", "800"];
    const out = checkDraft(config, draft);
    expect(out.limitErrors).toEqual([null, "Must be above 200.", null]);
    expect(out.canSave).toBe(false);

    draft.limits = ["200", "500", "1000"];
    expect(checkDraft(config, draft).limitErrors[2]).toBe(
      "Must be below 1,000.",
    );

    draft.limits = ["2.5", "500", "800"];
    expect(checkDraft(config, draft).limitErrors[0]).toBe(
      "Use a whole number.",
    );

    draft.limits = ["250", "500", "800"];
    const moved = checkDraft(config, draft);
    expect(moved.limitErrors).toEqual([null, null, null]);
    expect(moved.dirty).toBe(true);
    expect(moved.canSave).toBe(true);
  });

  // Review M1 on #5252 (round 2): a tier from 201 to 200 holds no score.
  it("refuses a tier limit equal to the one before", () => {
    const config = apiConfig();
    const draft = draftFrom(config);
    draft.limits = ["200", "200", "800"];
    const out = checkDraft(config, draft);
    expect(out.limitErrors).toEqual([null, "Must be above 200.", null]);
    expect(out.canSave).toBe(false);
  });

  // Review M1 on #5252 (round 2): every other fixture tops out at 1,000.
  it("judges the limits against the stored top score, not a fixed 1,000", () => {
    const config = topAt800();
    const draft = draftFrom(config);
    expect(draft.limits).toEqual(["200", "450", "650"]);

    draft.limits = ["200", "450", "800"];
    expect(checkDraft(config, draft).limitErrors[2]).toBe("Must be below 800.");
    draft.limits = ["200", "450", "900"];
    expect(checkDraft(config, draft).limitErrors[2]).toBe("Must be below 800.");

    draft.limits = ["200", "450", "799"];
    const held = checkDraft(config, draft);
    expect(held.limitErrors).toEqual([null, null, null]);
    expect(held.canSave).toBe(true);
    const body = configBody(config, draft) as {
      tiers: { name: string; min_score: number; max_score: number }[];
    };
    expect(body.tiers[3]).toMatchObject({
      name: "Platinum",
      min_score: 800,
      max_score: 800,
    });
  });

  // Review L4 on #5252 (round 3): 100 is inside "a number from 0 to 100".
  it("one weight at 100% and the rest at 0 is a whole set-up", () => {
    const config = apiConfig();
    const draft = draftFrom(config);
    draft.weights = {
      conversion_count: "100",
      total_spend: "0",
      referral_count: "0",
      account_age_days: "0",
    };
    const check = checkDraft(config, draft);
    expect(check.weightErrors).toEqual({});
    expect(check.totalHundredths).toBe(10000);
    expect(check.canSave).toBe(true);
    expect(configBody(config, draft)).toEqual({
      weights: {
        conversion_count: 1,
        total_spend: 0,
        referral_count: 0,
        account_age_days: 0,
      },
    });
  });

  // Review L2 on #5252 (round 3): the confirmation names what was saved.
  it("says whether the weights, the tier limits, or both changed", () => {
    const config = apiConfig();
    const draft = draftFrom(config);
    const none = checkDraft(config, draft);
    expect([none.weightsDirty, none.limitsDirty]).toEqual([false, false]);

    draft.limits = ["250", "500", "800"];
    const limits = checkDraft(config, draft);
    expect([limits.weightsDirty, limits.limitsDirty]).toEqual([false, true]);

    draft.weights.conversion_count = "45";
    draft.weights.account_age_days = "15";
    const both = checkDraft(config, draft);
    expect([both.weightsDirty, both.limitsDirty]).toEqual([true, true]);

    draft.limits = ["200", "500", "800"];
    const weights = checkDraft(config, draft);
    expect([weights.weightsDirty, weights.limitsDirty]).toEqual([true, false]);
  });
});

describe("savedNote: what Save weights confirms", () => {
  it("names what was saved, and says tier limits wait for each member's next score", () => {
    expect(savedNote({ weights: true, limits: false })).toBe(
      "Weights saved. They apply the next time each member's score is worked out.",
    );
    expect(savedNote({ weights: false, limits: true })).toBe(
      "Tier limits saved. They apply the next time each member's score is worked out; until then each member keeps the tier they hold now.",
    );
    expect(savedNote({ weights: true, limits: true })).toBe(
      "Weights and tier limits saved. They apply the next time each member's score is worked out; until then each member keeps the tier they hold now.",
    );
  });
});

describe("configBody: what Save weights sends", () => {
  it("API shape: 0-1 fractions, and no tiers when no limit moved", () => {
    const config = apiConfig();
    const draft = draftFrom(config);
    draft.weights.conversion_count = "50";
    draft.weights.total_spend = "0";
    expect(configBody(config, draft)).toEqual({
      weights: {
        conversion_count: 0.5,
        total_spend: 0,
        referral_count: 0.3,
        account_age_days: 0.2,
      },
    });
  });

  it("API shape: every tier, contiguous from 0 to the top score, with its stored name and colour; no weights when none changed", () => {
    const config = apiConfig();
    const draft = draftFrom(config);
    draft.limits = ["250", "500", "850"];
    // Review L4 on #5252: untouched weights are not sent, so a tier-only save
    // never rewrites them rounded, nor undoes another admin's weights.
    expect(configBody(config, draft)).toEqual({
      tiers: [
        { name: "Bronze", min_score: 0, max_score: 250, color: "#CD7F32" },
        { name: "Silver", min_score: 251, max_score: 500, color: "#C0C0C0" },
        { name: "Gold", min_score: 501, max_score: 850, color: "#FFD700" },
        {
          name: "Platinum",
          min_score: 851,
          max_score: 1000,
          color: "#E5E4E2",
        },
      ],
    });
  });

  it("API shape: a tier stored with no colour is sent with an empty one, never null (the DTO's @IsString)", () => {
    const config = scoringConfigFromApi({
      ...API_CONFIG,
      tiers: API_CONFIG.tiers.map(({ name, min_score, max_score }) => ({
        name,
        min_score,
        max_score,
      })),
    }) as ScoringConfig;
    expect(config.tiers[0].color).toBeNull();
    const draft = draftFrom(config);
    draft.limits = ["250", "500", "800"];
    const body = configBody(config, draft) as {
      tiers: { color: unknown }[];
    };
    expect(body.tiers.map((tier) => tier.color)).toEqual(["", "", "", ""]);
  });

  it("API shape: a weight change and a moved limit send both", () => {
    const config = apiConfig();
    const draft = draftFrom(config);
    draft.weights.conversion_count = "50";
    draft.weights.total_spend = "0";
    draft.limits = ["250", "500", "800"];
    const body = configBody(config, draft);
    expect(body.weights).toEqual({
      conversion_count: 0.5,
      total_spend: 0,
      referral_count: 0.3,
      account_age_days: 0.2,
    });
    expect(body).toHaveProperty("tiers");
  });

  it("the mock's shape: percents and min / max tiers, as it was read", () => {
    const config = mockConfig();
    const draft = draftFrom(config);
    draft.weights.membershipWeight = "20";
    draft.weights.referralWeight = "40";
    expect(configBody(config, draft)).toEqual({
      transactionWeight: 40,
      referralWeight: 40,
      membershipWeight: 20,
      tiers: [
        { name: "bronze", min: 0, max: 299 },
        { name: "silver", min: 300, max: 599 },
        { name: "gold", min: 600, max: 799 },
        { name: "platinum", min: 800, max: 1000 },
      ],
    });
  });
});

describe("tierFrames", () => {
  it("one frame per tier with the served count and its range; the filter is the tier's stored name", () => {
    const frames = tierFrames(apiConfig(), {
      Bronze: 9812,
      Silver: 6204,
      Gold: 1930,
      Platinum: 294,
      none: 37,
    });
    expect(frames).toEqual([
      {
        key: "Bronze",
        label: "Bronze",
        count: 9812,
        range: "Score 0 to 200",
      },
      {
        key: "Silver",
        label: "Silver",
        count: 6204,
        range: "Score 201 to 500",
      },
      { key: "Gold", label: "Gold", count: 1930, range: "Score 501 to 800" },
      {
        key: "Platinum",
        label: "Platinum",
        count: 294,
        range: "Score 801 to 1,000",
      },
    ]);
  });

  it("a tier no member holds counts 0; no counts yet is null, never 0", () => {
    expect(tierFrames(apiConfig(), { Bronze: 4 }).map((f) => f.count)).toEqual([
      4, 0, 0, 0,
    ]);
    expect(tierFrames(apiConfig(), null).map((f) => f.count)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it("the mock's shape: matches a count to its tier whatever the case, and filters by the set-up's name", () => {
    // The mock's set-up and rows say "bronze"; its counts say "Bronze".
    const frames = tierFrames(mockConfig(), { Bronze: 950, Gold: 120 });
    expect(frames[0]).toEqual({
      key: "bronze",
      label: "Bronze",
      count: 950,
      range: "Score 0 to 299",
    });
    expect(frames[1]).toMatchObject({ key: "silver", label: "Silver" });
  });

  // Review L5 on #5252 (round 2): the API's list matches `tier` exactly, so
  // a count matched across letter case is one the frame's filter cannot show.
  it("the API's shape: a count counts only under its exact tier name, and the label is the tier in words", () => {
    const frames = tierFrames(apiConfig(), { gold: 7, Gold: 2, Silver: 4 });
    expect(frames[2]).toEqual({
      key: "Gold",
      label: "Gold",
      count: 2,
      range: "Score 501 to 800",
    });
    const onlyLower = tierFrames(apiConfig(), { gold: 7, silver: 4 });
    expect(onlyLower.map((frame) => frame.count)).toEqual([0, 0, 0, 0]);
    expect(onlyLower.map((frame) => frame.label)).toEqual([
      "Bronze",
      "Silver",
      "Gold",
      "Platinum",
    ]);

    const lowerSetUp = scoringConfigFromApi({
      ...API_CONFIG,
      tiers: API_CONFIG.tiers.map((tier) => ({
        ...tier,
        name: tier.name.toLowerCase(),
      })),
    }) as ScoringConfig;
    expect(tierFrames(lowerSetUp, { gold: 7 })[2]).toEqual({
      key: "gold",
      label: "Gold",
      count: 7,
      range: "Score 501 to 800",
    });
  });

  it("without the set-up: the four server tiers, no range", () => {
    expect(tierFrames(null, { Gold: 3 })).toEqual([
      { key: "Bronze", label: "Bronze", count: 0, range: null },
      { key: "Silver", label: "Silver", count: 0, range: null },
      { key: "Gold", label: "Gold", count: 3, range: null },
      { key: "Platinum", label: "Platinum", count: 0, range: null },
    ]);
  });
});

describe("list reads", () => {
  it("sends only the filters that are set", () => {
    expect(
      creditListQuery(
        { search: "", tier: "", minScore: null, maxScore: null },
        1,
      ),
    ).toEqual({ page: 1, limit: 20 });
    expect(
      creditListQuery(
        { search: "ploy", tier: "Gold", minScore: 0, maxScore: 950 },
        3,
      ),
    ).toEqual({
      page: 3,
      limit: 20,
      search: "ploy",
      tier: "Gold",
      minScore: 0,
      maxScore: 950,
    });
  });

  it("the counts take the list's filters except the tier, which each frame sets", () => {
    expect(
      creditSummaryQuery({
        search: "ploy",
        tier: "Gold",
        minScore: 100,
        maxScore: null,
      }),
    ).toEqual({ search: "ploy", minScore: 100 });
  });

  it("reads the API's rows: no score-change time, so Updated is empty, not the account's opening date", () => {
    const page = creditPageFromApi({
      data: [
        {
          _id: "64f2a1c9e3b07d5a1c2e9f40",
          email: "nattaya@example.com",
          username: "nattaya.s",
          credit_score: 912,
          credit_tier: "Platinum",
          createdAt: "2025-01-04T03:00:00.000Z",
        },
        {
          _id: "64a8d27f1b9c03e5d6a7f812",
          email: "x@example.com",
          username: "  ",
          credit_score: 0,
          credit_tier: "none",
        },
      ],
      meta: { total: 18240, page: 1, limit: 20, totalPages: 912 },
    });
    expect(page.total).toBe(18240);
    // Review M1 on #5252: the API sends no score-change time, so the page
    // greys the Updated column as waiting rather than a column of dashes.
    expect(page.updatedSent).toBe(false);
    expect(page.rows).toEqual([
      {
        userId: "64f2a1c9e3b07d5a1c2e9f40",
        username: "nattaya.s",
        email: "nattaya@example.com",
        score: 912,
        tier: "Platinum",
        updatedAt: null,
      },
      {
        userId: "64a8d27f1b9c03e5d6a7f812",
        username: null,
        email: "x@example.com",
        score: 0,
        tier: "none",
        updatedAt: null,
      },
    ]);
  });

  it("reads the admin mock's rows and total", () => {
    const page = creditPageFromApi({
      data: [
        {
          userId: "u1",
          userName: "somchai",
          email: "s@example.com",
          currentScore: 760,
          tier: "gold",
          lastUpdated: "2026-10-24T02:00:00.000Z",
        },
      ],
      page: 1,
      limit: 20,
      total: 80,
      totalPages: 4,
    });
    expect(page.total).toBe(80);
    expect(page.updatedSent).toBe(true);
    expect(page.rows[0]).toEqual({
      userId: "u1",
      username: "somchai",
      email: "s@example.com",
      score: 760,
      tier: "gold",
      updatedAt: "2026-10-24T02:00:00.000Z",
    });
  });

  it("an unreadable answer is no rows", () => {
    expect(creditPageFromApi(null)).toEqual({
      rows: [],
      total: 0,
      updatedSent: false,
    });
  });
});

describe("tierWords", () => {
  it("plain words: the stored name with a capital, and No tier for none", () => {
    expect(tierWords("Gold")).toBe("Gold");
    expect(tierWords("gold")).toBe("Gold");
    expect(tierWords("none")).toBe("No tier");
    expect(tierWords("")).toBe("No tier");
  });
});

describe("scoreRange: Score from / to", () => {
  it("whole numbers from 0 to the top score", () => {
    expect(scoreRange("950", "1000", 1000)).toEqual({
      min: 950,
      max: 1000,
      fromError: null,
      toError: null,
    });
    expect(scoreRange("", "", 1000)).toEqual({
      min: null,
      max: null,
      fromError: null,
      toError: null,
    });
    expect(scoreRange("1001", "", 1000)).toMatchObject({
      min: null,
      fromError: "A whole number from 0 to 1,000.",
    });
    expect(scoreRange("", "2.5", 1000)).toMatchObject({
      max: null,
      toError: "A whole number from 0 to 1,000.",
    });
  });

  // Review L4 on #5252 (round 3): from 690 to 690 is the members on 690.
  it("a range with equal ends reads that one score", () => {
    expect(scoreRange("690", "690", 1000)).toEqual({
      min: 690,
      max: 690,
      fromError: null,
      toError: null,
    });
  });

  it("a range that ends below its start reads neither end", () => {
    expect(scoreRange("800", "200", 1000)).toEqual({
      min: null,
      max: null,
      fromError: null,
      toError: "Must be 800 or more.",
    });
  });
});

describe("emptyWords: 1D No match", () => {
  const none = { search: "", tier: "", minScore: null, maxScore: null };

  it("a score range: the board's words", () => {
    expect(
      emptyWords({ ...none, minScore: 950, maxScore: 1000 }, null),
    ).toEqual({
      title: "No member in this score range",
      text: "Nobody scores 950 to 1,000 today.",
      filtered: true,
    });
    expect(emptyWords({ ...none, minScore: 950 }, null).text).toBe(
      "Nobody scores 950 or more today.",
    );
    expect(emptyWords({ ...none, maxScore: 20 }, null).text).toBe(
      "Nobody scores 20 or less today.",
    );
  });

  it("a tier, a search, or several filters", () => {
    expect(emptyWords({ ...none, tier: "Gold" }, "Gold")).toEqual({
      title: "No member in this tier",
      text: "Nobody is in Gold today.",
      filtered: true,
    });
    expect(emptyWords({ ...none, search: "zz" }, null)).toEqual({
      title: "No member matches this search",
      text: "Check the name or email.",
      filtered: true,
    });
    expect(emptyWords({ ...none, search: "zz", minScore: 1 }, null).title).toBe(
      "No member matches these filters",
    );
  });

  it("no filter at all: nothing to clear", () => {
    expect(emptyWords(none, null)).toEqual({
      title: "No members yet",
      text: "Members show here once they have a credit score.",
      filtered: false,
    });
  });
});

describe("scoreParts: what the score is made of", () => {
  const breakdown = {
    conversion_count: 41,
    total_spend: 1200,
    referral_count: 9,
    account_age_days: 200,
    weighted_conversion: 0.164,
    weighted_spend: 0.0012,
    weighted_referral: 0.054,
    weighted_age: 0.1095890411,
    raw_total: 0.329,
    final_score: 329,
  };

  it("points per part out of the top score, and how full the part is", () => {
    const parts = scoreParts(apiConfig(), breakdown);
    expect(parts?.map(({ share: _share, ...part }) => part)).toEqual([
      {
        key: "conversion_count",
        label: "Transactions",
        percent: 40,
        points: 164,
      },
      { key: "total_spend", label: "Spend", percent: 10, points: 1 },
      { key: "referral_count", label: "Referrals", percent: 30, points: 54 },
      {
        key: "account_age_days",
        label: "Account age",
        percent: 20,
        points: 110,
      },
    ]);
    const shares = parts?.map((part) => part.share) ?? [];
    expect(shares[0]).toBeCloseTo(0.41, 6);
    expect(shares[1]).toBeCloseTo(0.012, 6);
    expect(shares[2]).toBeCloseTo(0.18, 6);
    expect(shares[3]).toBeCloseTo(0.547945, 5);
  });

  it("a part with no weight is empty, and a share never runs past full", () => {
    const config = apiConfig();
    const zero: ScoringConfig = {
      ...config,
      weights: config.weights.map((weight) =>
        weight.key === "total_spend" ? { ...weight, percent: 0 } : weight,
      ),
    };
    const parts = scoreParts(zero, { ...breakdown, weighted_conversion: 0.9 });
    expect(parts?.[0].share).toBe(1);
    expect(parts?.[1].share).toBe(0);
  });

  // Review M1 on #5252 (round 2): every other fixture tops out at 1,000.
  it("points are out of the stored top score, not a fixed 1,000", () => {
    const parts = scoreParts(topAt800(), breakdown);
    expect(parts?.map((part) => part.points)).toEqual([131, 1, 43, 88]);
  });

  it("null when the breakdown or the set-up cannot say", () => {
    expect(scoreParts(apiConfig(), null)).toBeNull();
    expect(
      scoreParts(apiConfig(), { ...breakdown, weighted_age: undefined }),
    ).toBeNull();
    expect(scoreParts(mockConfig(), breakdown)).toBeNull();
  });
});

describe("historyLines: who changed the score and why", () => {
  it("an admin's change names the reason and who; a worked-out score says so", () => {
    expect(
      historyLines([
        {
          adminId: "",
          adminLabel: "",
          adminRole: "",
          fromScore: 640,
          toScore: 690,
          reason: "auto_recompute_on_read",
          timestamp: "2025-12-31T01:00:00.000Z",
        },
        {
          adminId: "66f0c0ffee0000000000a001",
          adminLabel: "ploy.k",
          adminRole: "approver",
          fromScore: 602,
          toScore: 1640,
          reason: "Support adjustment",
          timestamp: "2025-12-15T03:00:00.000Z",
        },
        {
          adminId: "66f0c0ffee0000000000a002",
          adminLabel: "",
          adminRole: "",
          fromScore: 0,
          toScore: 602,
          reason: "  ",
          timestamp: "2025-12-01T03:00:00.000Z",
        },
      ]),
    ).toEqual([
      {
        key: "0",
        when: "2025-12-31T01:00:00.000Z",
        text: "690 · worked out again",
      },
      {
        key: "1",
        when: "2025-12-15T03:00:00.000Z",
        text: "1,640 · Support adjustment by ploy.k",
      },
      {
        key: "2",
        when: "2025-12-01T03:00:00.000Z",
        text: "602 · Changed by 66f0c0ffee0000000000a002",
      },
    ]);
  });
});

describe("newScoreCheck: Change the score", () => {
  it("a whole number from 0 to the top score", () => {
    expect(newScoreCheck("720", 1000)).toEqual({ value: 720, error: null });
    expect(newScoreCheck("0", 1000)).toEqual({ value: 0, error: null });
    expect(newScoreCheck("", 1000)).toEqual({ value: null, error: null });
    expect(newScoreCheck("1001", 1000)).toEqual({
      value: null,
      error: "A whole number from 0 to 1,000.",
    });
    expect(newScoreCheck("7.5", 1000).value).toBeNull();
    expect(newScoreCheck("800", 800)).toEqual({ value: 800, error: null });
    expect(newScoreCheck("801", 800)).toEqual({
      value: null,
      error: "A whole number from 0 to 800.",
    });
  });
});

describe("who may change what (the API's role floors)", () => {
  it("Save weights is the Super Admin's: PUT /admin/credit-scores/config is superadmin", () => {
    expect(canEditScoring("superadmin")).toBe(true);
    expect(canEditScoring("super_admin")).toBe(true);
    expect(canEditScoring("admin")).toBe(false);
    expect(canEditScoring("approver")).toBe(false);
    expect(canEditScoring("viewer")).toBe(false);
    expect(canEditScoring(undefined)).toBe(false);
    expect(canEditScoring("custom-role")).toBe(false);
  });

  it("Change the score is an Admin's and up: the override is approver", () => {
    expect(canChangeScore("superadmin")).toBe(true);
    expect(canChangeScore("approver")).toBe(true);
    expect(canChangeScore("admin")).toBe(true);
    expect(canChangeScore("support")).toBe(false);
    expect(canChangeScore("editor")).toBe(false);
    expect(canChangeScore("viewer")).toBe(false);
    expect(canChangeScore("accountant")).toBe(false);
    expect(canChangeScore(undefined)).toBe(false);
  });
});
