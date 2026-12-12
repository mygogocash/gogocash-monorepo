import { describe, expect, it } from "vitest";

import {
  QUEST_LEADERBOARD_TOP_N,
  mapMyQuestPointSumMonths,
  mapMyQuestRank,
  mapQuestLeaderboardRows,
  questLiveRankLeaderboardPayload,
  questLiveRankMyRankPayload,
  mapQuestScoring,
  mapQuestWindow,
  questLeaderboardEndpoint,
  questMyPointSumEndpoint,
  questMyRankEndpoint,
  questWindowEndpoint,
  namedCustomerQuestId,
  questLeaderboardByQuestPath,
  questRankByQuestPath,
  questWindowForQuestId,
} from "@mobile/quest/questRankMapper";

// Real /point/check-points row shape (verified against api-beta 2026-07-22): each row
// carries user_id, username, email, point, and sometimes the breakdown fields. NO rank
// field (rank = sort index). Email must NEVER be surfaced to the UI.
const leaderboardPayload = [
  {
    _id: "69701fc66e498fea442c9e17",
    user_id: "69701fc66e498fea442c9e17",
    username: "Jobjob 3",
    email: "member3@example.com",
    point: 56477,
    extra_point_received: 50,
    bonus_over_300_received: 50,
  },
  {
    user_id: "u2",
    username: "จารุวัฒน์ ตันติเตชานันท์",
    email: "leak@example.com",
    point: 54912,
  },
  { user_id: "u3", username: "Ann", email: "a@b.co", point: 900 },
  { user_id: "u4", username: "Zarawut Piromrit", email: "z@z.co", point: 800 },
  { user_id: "u5", username: "Neo", email: "n@n.co", point: 700 },
  { user_id: "u6", username: "Overflow", email: "o@o.co", point: 10 },
];

describe("mapQuestLeaderboardRows", () => {
  it("maps real rows to {key,name,points}, truncates like prod, and never leaks email", () => {
    const rows = mapQuestLeaderboardRows(leaderboardPayload);

    // The leaderboard tab shows EVERY ranked participant — mapping keeps all rows by
    // default (the compact desktop rail asks for a top-N slice explicitly, see below).
    expect(rows).toHaveLength(leaderboardPayload.length); // all 6, NOT capped to top-5
    // The 6th row (dropped by the old default top-5 cap) is now surfaced.
    // `pointsAmount` joined `points` on 2026-08-14: the My Rank card measures the gap to
    // the place above, and reading a number back off a grouped display string ("56,477")
    // silently yields 56.
    expect(rows[5]).toEqual({
      key: "u6",
      name: "Ove...low",
      points: "10",
      pointsAmount: 10,
    }); // "Overflow" (8)
    // Prod truncation: len<=11 -> slice(0,3)+"..."+slice(-3); len>11 -> slice(0,6)+"..."+slice(-6).
    expect(rows[0]).toEqual({
      key: "69701fc66e498fea442c9e17",
      name: "Job...b 3", // "Jobjob 3" (8 chars)
      points: "56,477",
      pointsAmount: 56477,
    });
    // Thai name (>11 code units): truncated 6+6 with an ellipsis, exact UTF-16 slice
    // left unpinned (combining marks make it fragile) — but it must be shortened.
    expect(rows[1].name).toContain("...");
    expect(rows[1].name).not.toBe("จารุวัฒน์ ตันติเตชานันท์");
    expect(rows[3].name).toBe("Zarawu...romrit"); // "Zarawut Piromrit" (16 chars) -> 6+6

    // No object anywhere carries an email field. The key set is pinned EXACTLY, so a new
    // field cannot arrive unnoticed — `pointsAmount` was added deliberately on 2026-08-14
    // and had to be declared here to land.
    for (const row of rows) {
      expect(Object.keys(row)).toEqual(["key", "name", "points", "pointsAmount"]);
      expect(JSON.stringify(row)).not.toContain("@");
    }
  });

  it("returns [] for a non-array payload", () => {
    expect(mapQuestLeaderboardRows(null)).toEqual([]);
    expect(mapQuestLeaderboardRows({ data: [] })).toEqual([]);
  });

  it("honors an explicit topN (the compact desktop rail asks for QUEST_LEADERBOARD_TOP_N)", () => {
    expect(mapQuestLeaderboardRows(leaderboardPayload, 2)).toHaveLength(2);
    expect(
      mapQuestLeaderboardRows(leaderboardPayload, QUEST_LEADERBOARD_TOP_N),
    ).toHaveLength(QUEST_LEADERBOARD_TOP_N); // 5
  });
});

describe("live rank bundle selectors", () => {
  it("selects leaderboard and My Rank from one authenticated response", () => {
    const payload = {
      leaderboard: leaderboardPayload,
      my_rank: { ...leaderboardPayload[1], rank: 2 },
    };

    expect(questLiveRankLeaderboardPayload(payload)).toBe(payload.leaderboard);
    expect(questLiveRankMyRankPayload(payload)).toBe(payload.my_rank);
    expect(questLiveRankLeaderboardPayload(null)).toBeUndefined();
    expect(questLiveRankMyRankPayload([])).toBeUndefined();
  });
});

describe("mapMyQuestRank", () => {
  it("computes rank ordinal, points, and the prod spending/special-tasks split", () => {
    // specialTasks = extra_point_received + extra_point_referral + bonus_over_300_received
    //              + point_social_reward ; spending = point - specialTasks.
    const mapped = mapMyQuestRank({
      rank: 12,
      point: 1250,
      extra_point_received: 100,
      extra_point_referral: 50,
      bonus_over_300_received: 50,
      point_social_reward: 100,
    });
    expect(mapped).toEqual({
      rankValue: "12th",
      pointsValue: "1,250",
      spendingValue: "950",
      specialTasksValue: "300",
      rank: 12,
      points: 1250,
    });
  });

  it("defaults missing breakdown fields to 0", () => {
    const mapped = mapMyQuestRank({
      rank: 4,
      point: 800,
      extra_point_received: 50,
    });
    expect(mapped).toEqual({
      rankValue: "4th",
      pointsValue: "800",
      spendingValue: "750",
      specialTasksValue: "50",
      rank: 4,
      points: 800,
    });
  });

  it("accepts an array payload (uses the first row)", () => {
    expect(mapMyQuestRank([{ rank: 1, point: 100 }])?.rankValue).toBe("1st");
  });

  it("mirrors prod's ordinal (1/2/3 -> st/nd/rd, everything else -> th)", () => {
    expect(mapMyQuestRank({ rank: 1, point: 1 })?.rankValue).toBe("1st");
    expect(mapMyQuestRank({ rank: 2, point: 1 })?.rankValue).toBe("2nd");
    expect(mapMyQuestRank({ rank: 3, point: 1 })?.rankValue).toBe("3rd");
    expect(mapMyQuestRank({ rank: 13, point: 1 })?.rankValue).toBe("13th");
  });

  it("returns null for an unusable payload", () => {
    expect(mapMyQuestRank(null)).toBeNull();
    expect(mapMyQuestRank({})).toBeNull();
  });

  it("treats an unranked user as no-rank (never a fabricated '0th')", () => {
    // The backend's getMyQuestRankListOfPoint returns { rank: 0 } (findIndex(-1)+1) with
    // NO point field when the authed user has no qualifying points in the window — i.e. they
    // are unranked. That must map to null (-> honest signed-out zeros), not "0th".
    expect(mapMyQuestRank({ rank: 0 })).toBeNull();
    expect(
      mapMyQuestRank({ rank: 0, point: 0, extra_point_received: 0 }),
    ).toBeNull();
    expect(mapMyQuestRank({ rank: -1, point: 5 })).toBeNull();
  });
});

describe("mapQuestWindow", () => {
  it("derives the inclusive route window from tracked-pending instants in Asia/Bangkok", () => {
    const win = mapQuestWindow({
      _id: "6a43f952106c296bf96389be",
      status: "open",
      // Legacy dates are deliberately different: valid scoring metadata is
      // authoritative for leaderboard and My Rank route parameters.
      start_date: "2026-06-01T00:00:00.000Z",
      end_date: "2026-07-31T00:00:00.000Z",
      banner_en: "1j5ZVzJtHTAwP0XNrWWU70QxZs7Kld2Ns",
      banner_th: "1Wj9OZaA4lDjrL8LziP-xMLxHsNy_4drV",
      sub_banner_en: "1C0dfMXsu_OENLX1mqA61efAao4vFHlV3",
      sub_banner_th: "1VTiRsCi5Eg-pQvYp49WPrKL0z2M1skfk",
      scoring: {
        policy: "tracked_pending_v1",
        state: "live",
        projection_version: 7,
        // July 1 and August 1 at midnight in Asia/Bangkok.
        window_start_at: "2026-06-30T17:00:00.000Z",
        window_end_exclusive_at: "2026-07-31T17:00:00.000Z",
        arrival_grace_end_at: "2026-08-08T00:00:00.000Z",
        frozen_at: null,
      },
    });
    expect(win).toMatchObject({
      startPath: "2026-07-01",
      endPath: "2026-07-31",
      questId: "6a43f952106c296bf96389be",
    });
    expect(win?.bannerEn).toBe("1j5ZVzJtHTAwP0XNrWWU70QxZs7Kld2Ns");
    expect(win?.scoring).toEqual({
      policy: "tracked_pending_v1",
      state: "live",
      projectionVersion: 7,
      windowStartAt: "2026-06-30T17:00:00.000Z",
      windowEndExclusiveAt: "2026-07-31T17:00:00.000Z",
      arrivalGraceEndAt: "2026-08-08T00:00:00.000Z",
      frozenAt: null,
    });
  });

  it("returns null when there is no valid open window", () => {
    expect(mapQuestWindow(null)).toBeNull();
    expect(mapQuestWindow({ start_date: "not-a-date" })).toBeNull();
    expect(mapQuestWindow({ start_date: "2026-07-01T00:00:00Z" })).toBeNull(); // no end_date
  });

  it("falls back to legacy UTC route dates when scoring metadata is malformed", () => {
    expect(
      mapQuestWindow({
        start_date: "2026-07-01T00:00:00.000Z",
        end_date: "2026-07-31T00:00:00.000Z",
        scoring: {
          policy: "tracked_pending_v1",
          state: "live",
          projection_version: 3,
          window_start_at: "not-an-instant",
          window_end_exclusive_at: "2026-07-31T17:00:00.000Z",
          arrival_grace_end_at: "2026-08-08T00:00:00.000Z",
          frozen_at: null,
        },
      }),
    ).toMatchObject({
      startPath: "2026-07-01",
      endPath: "2026-07-31",
      scoring: null,
    });
  });
});

describe("mapQuestScoring", () => {
  const liveScoring = {
    policy: "tracked_pending_v1",
    state: "live",
    projection_version: 3,
    window_start_at: "2026-07-01T00:00:00.000Z",
    window_end_exclusive_at: "2026-08-01T00:00:00.000Z",
    arrival_grace_end_at: "2026-08-08T00:00:00.000Z",
    frozen_at: null,
  };

  it("decodes scoring from an object or the first My Rank array row", () => {
    expect(mapQuestScoring({ scoring: liveScoring })?.state).toBe("live");
    expect(
      mapQuestScoring([{ rank: 1, scoring: liveScoring }])?.projectionVersion,
    ).toBe(3);
  });

  it("accepts a fully populated frozen contract", () => {
    expect(
      mapQuestScoring({
        scoring: {
          ...liveScoring,
          state: "frozen",
          frozen_at: "2026-08-08T00:00:00.000Z",
        },
      }),
    ).toMatchObject({
      policy: "tracked_pending_v1",
      state: "frozen",
      frozenAt: "2026-08-08T00:00:00.000Z",
    });
  });

  it("fails closed for absent, shadow-compatible-but-invalid, or unknown metadata", () => {
    expect(mapQuestScoring({ rank: 1 })).toBeNull();
    expect(
      mapQuestScoring({
        scoring: { ...liveScoring, state: "enabled" },
      }),
    ).toBeNull();
    expect(
      mapQuestScoring({
        scoring: { ...liveScoring, policy: "future_policy" },
      }),
    ).toBeNull();
    expect(
      mapQuestScoring({
        scoring: { ...liveScoring, projection_version: -1 },
      }),
    ).toBeNull();
    expect(
      mapQuestScoring({
        scoring: { ...liveScoring, projection_version: 0 },
      }),
    ).toBeNull();
    expect(
      mapQuestScoring({
        scoring: { ...liveScoring, arrival_grace_end_at: null },
      }),
    ).toBeNull();
    expect(
      mapQuestScoring({
        scoring: { ...liveScoring, window_start_at: "not-an-instant" },
      }),
    ).toBeNull();
    expect(
      mapQuestScoring({
        scoring: {
          ...liveScoring,
          window_start_at: "2026-09-01T00:00:00.000Z",
        },
      }),
    ).toBeNull();
    expect(
      mapQuestScoring({
        scoring: {
          ...liveScoring,
          arrival_grace_end_at: liveScoring.window_end_exclusive_at,
        },
      }),
    ).toBeNull();
    expect(
      mapQuestScoring({
        scoring: { ...liveScoring, state: "frozen", frozen_at: null },
      }),
    ).toBeNull();
    expect(
      mapQuestScoring({
        scoring: {
          ...liveScoring,
          state: "live",
          frozen_at: "2026-08-08T00:00:00.000Z",
        },
      }),
    ).toBeNull();
  });
});

describe("mapMyQuestPointSumMonths", () => {
  it("mapMyQuestPointSumMonths > given get-my-point-sum-all-month > then it keeps each sumPoint value for value", () => {
    const rows = mapMyQuestPointSumMonths({
      point: [
        { start: "2026-03-01", end: "2026-03-31", sumPoint: 520 },
        { start: "2026-02-01", end: "2026-02-28", sumPoint: 0 },
        { start: "2026-01-01", end: "2026-01-31", sumPoint: 210 },
      ],
    });
    // Labels became [year][month] on 2026-08-14 (founder call): the bar axis does not need
    // the days, and the full range was truncating in the label column. The picker keeps
    // the spelled-out range — `quest-monthly-label-year-month` holds both halves.
    expect(rows).toEqual([
      { key: "2026-03-01_2026-03-31", label: "2026 March", points: 520 },
      { key: "2026-02-01_2026-02-28", label: "2026 February", points: 0 },
      { key: "2026-01-01_2026-01-31", label: "2026 January", points: 210 },
    ]);
  });

  it("mapMyQuestPointSumMonths > given a hostile or empty payload > then it returns no fabricated rows", () => {
    expect(mapMyQuestPointSumMonths(null)).toEqual([]);
    expect(mapMyQuestPointSumMonths({})).toEqual([]);
    expect(mapMyQuestPointSumMonths({ point: "nope" })).toEqual([]);
    expect(
      mapMyQuestPointSumMonths({
        point: [{ start: "bad", end: "also-bad", sumPoint: 99 }],
      }),
    ).toEqual([]);
  });
});

describe("endpoint constants", () => {
  it("point at the verified customer quest routes", () => {
    expect(questWindowEndpoint).toBe("/point/get-quest-open");
    expect(questLeaderboardEndpoint).toBe("/point/check-points");
    expect(questMyRankEndpoint).toBe("/point/my-quest-list");
    expect(questMyPointSumEndpoint).toBe("/point/get-my-point-sum-all-month");
  });
});

/**
 * Reads addressed by quest rather than by date.
 *
 * The dated routes answer "the quest covering these dates", which the server
 * pins to GoGoQuest on purpose. A screen showing a NAMED quest has to ask for
 * it by name or it gets the monthly campaign's numbers under someone else's
 * banner.
 */
describe("quest reads addressed by quest id", () => {
  it("given a quest id > then each read addresses that quest", () => {
    expect(questLeaderboardByQuestPath("quest-1")).toBe(
      "/point/quest-leaderboard/quest-1",
    );
    expect(questRankByQuestPath("quest-1")).toBe("/point/quest-rank/quest-1");
  });

  /**
   * Prod 4 Sep 2026: guest GET /quest/leaderboard bound Expo [questId] to the
   * path segment "leaderboard", then called /point/quest-leaderboard/leaderboard
   * and got 400 Invalid quest id. Reserved route words are not quest ids.
   */
  it("given the reserved leaderboard path segment > then it is not a quest id", () => {
    expect(namedCustomerQuestId("leaderboard")).toBeUndefined();
    expect(namedCustomerQuestId("Leaderboard")).toBeUndefined();
    expect(namedCustomerQuestId("history")).toBeUndefined();
    expect(namedCustomerQuestId("6007b9532f1833859a76be24")).toBe(
      "6007b9532f1833859a76be24",
    );
    expect(namedCustomerQuestId("quest-1")).toBe("quest-1");
  });

  it("given an id carrying url characters > then they are escaped rather than injected", () => {
    expect(questLeaderboardByQuestPath("a/b?c")).toBe(
      "/point/quest-leaderboard/a%2Fb%3Fc",
    );
    expect(questRankByQuestPath("a/b?c")).toBe("/point/quest-rank/a%2Fb%3Fc");
  });
});

describe("questWindowForQuestId", () => {
  const rows = [
    {
      _id: "quest-ggq",
      start_date: "2026-08-16T00:00:00.000Z",
      end_date: "2026-09-15T00:00:00.000Z",
      banner_en: "ggq-en.png",
    },
    {
      _id: "quest-sponsor",
      start_date: "2026-09-02T00:00:00.000Z",
      end_date: "2026-09-12T00:00:00.000Z",
      banner_en: "sponsor-en.png",
    },
  ];

  it("given the live list > then it takes the named quest, not the first one", () => {
    // The whole point: the first row is GoGoQuest, and a sponsor page asking
    // for its own window must not be handed it.
    const window = questWindowForQuestId(rows, "quest-sponsor");

    expect(window?.startPath).toBe("2026-09-02");
    expect(window?.endPath).toBe("2026-09-12");
    expect(window?.bannerEn).toBe("sponsor-en.png");
  });

  it("given an id that is not in the list > then there is no window rather than a wrong one", () => {
    expect(questWindowForQuestId(rows, "quest-gone")).toBeNull();
  });

  it("given no id > then there is no window", () => {
    expect(questWindowForQuestId(rows, undefined)).toBeNull();
  });

  it("given a payload that is not a list > then there is no window", () => {
    for (const payload of [null, undefined, {}, "quests"]) {
      expect(questWindowForQuestId(payload, "quest-ggq")).toBeNull();
    }
  });
});

describe("mapQuestWindow > prizes", () => {
  const dates = { end_date: "2026-10-31T00:00:00.000Z", start_date: "2026-10-01T00:00:00.000Z" };

  it("given the quest's rewards > then the window carries them as prizes, ordered by rank", () => {
    const win = mapQuestWindow({
      ...dates,
      rewards: [
        { currency: "THB", rank: 2, reward: 800 },
        { currency: "THB", rank: 1, reward: 1200 },
      ],
    });
    expect(win?.prizes).toEqual([
      { rank: 1, reward: 1200 },
      { rank: 2, reward: 800 },
    ]);
  });

  it("given malformed, duplicate or non-baht rewards > then they are dropped rather than shown as a prize", () => {
    const win = mapQuestWindow({
      ...dates,
      rewards: [
        { currency: "THB", rank: 0, reward: 100 },
        { currency: "THB", rank: 1.5, reward: 100 },
        { currency: "THB", rank: 3, reward: -5 },
        { currency: "THB", rank: 4, reward: "300" },
        { currency: "VND", rank: 5, reward: 300 },
        { rank: 6, reward: 200 },
        { currency: "THB", rank: 6, reward: 999 },
        "not-a-row",
      ],
    });
    // A row with no currency is the baht default; the first row for a rank wins.
    expect(win?.prizes).toEqual([{ rank: 6, reward: 200 }]);
  });

  it("given a baht currency written in another case or with spaces > then it still counts, as it does for the payout", () => {
    const win = mapQuestWindow({
      ...dates,
      rewards: [
        { currency: "thb", rank: 1, reward: 1200 },
        { currency: " THB ", rank: 2, reward: 800 },
      ],
    });
    expect(win?.prizes).toEqual([
      { rank: 1, reward: 1200 },
      { rank: 2, reward: 800 },
    ]);
  });

  it("given no rewards > then the window has no prizes at all", () => {
    expect(mapQuestWindow(dates)).not.toHaveProperty("prizes");
    expect(mapQuestWindow({ ...dates, rewards: [] })).not.toHaveProperty("prizes");
  });
});
