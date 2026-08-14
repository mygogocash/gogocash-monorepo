import { describe, expect, it, vi } from "vitest";

import {
  fetchMyQuestPointSumPayload,
  fetchMyQuestRankPayload,
  fetchQuestLeaderboardPayload,
  fetchQuestLiveRankPayload,
  fetchQuestWindowPayload,
  fixtureQuestLeaderboardRows,
  QUEST_LIVE_REFRESH_INTERVAL_MS,
  questLiveRefetchInterval,
  questLiveResumeRefetchAllowed,
  questLeaderboardPath,
  questLiveRankQueryKey,
  questLiveRankPath,
  questMyPointSumPath,
  questMyRankPath,
  questWindowPath,
  resolveQuestSessionScope,
  signedOutMyQuestRank,
} from "@mobile/quest/questRankResource";

const window = { startPath: "2026-07-01", endPath: "2026-07-31" };
const requestIdentity = { accessToken: "token-a", accountId: "user-a" };

describe("quest rank resource", () => {
  it("builds windowed paths for the verified customer endpoints", () => {
    expect(questWindowPath()).toBe("/point/get-quest-open");
    expect(questLeaderboardPath(window)).toBe(
      "/point/check-points/2026-07-01/2026-07-31",
    );
    expect(questMyRankPath(window)).toBe(
      "/point/my-quest-list/2026-07-01/2026-07-31",
    );
    expect(questLiveRankPath(window)).toBe(
      "/point/quest-live-rank/2026-07-01/2026-07-31",
    );
    expect(questLiveRankQueryKey("https://api.test", window, "user-1")).toEqual(
      [
        "quest-live-rank",
        "https://api.test",
        "2026-07-01",
        "2026-07-31",
        "user-1",
      ],
    );
    expect(questMyPointSumPath()).toBe("/point/get-my-point-sum-all-month");
  });

  it("requires an identity-bearing session scope for private Quest queries", () => {
    const jwt = [
      "header",
      Buffer.from(JSON.stringify({ sub: "jwt-user-1" })).toString("base64url"),
      "signature",
    ].join(".");

    expect(resolveQuestSessionScope(null)).toBeNull();
    expect(resolveQuestSessionScope({})).toBeNull();
    expect(resolveQuestSessionScope({ _id: " user-1 " })).toBe("user-1");
    expect(resolveQuestSessionScope({ access_token: jwt })).toBe(
      "jwt-sub:jwt-user-1",
    );
    expect(resolveQuestSessionScope({ access_token: "token-1" })).toBeNull();
  });

  it("fetch helpers call the client with the built paths", async () => {
    const get = vi.fn().mockResolvedValue("payload");
    const client = { get };
    await expect(fetchQuestWindowPayload(client)).resolves.toBe("payload");
    await fetchQuestLeaderboardPayload(client, window);
    await fetchMyQuestRankPayload(client, window, requestIdentity);
    await fetchQuestLiveRankPayload(client, window, requestIdentity);
    await fetchMyQuestPointSumPayload(client, requestIdentity);
    expect(get).toHaveBeenNthCalledWith(1, "/point/get-quest-open");
    expect(get).toHaveBeenNthCalledWith(
      2,
      "/point/check-points/2026-07-01/2026-07-31",
    );
    expect(get).toHaveBeenNthCalledWith(
      3,
      "/point/my-quest-list/2026-07-01/2026-07-31",
      { expectedSessionIdentity: requestIdentity },
    );
    expect(get).toHaveBeenNthCalledWith(
      4,
      "/point/quest-live-rank/2026-07-01/2026-07-31",
      { expectedSessionIdentity: requestIdentity },
    );
    expect(get).toHaveBeenNthCalledWith(
      5,
      "/point/get-my-point-sum-all-month",
      { expectedSessionIdentity: requestIdentity },
    );
  });

  it("derives the design-mode leaderboard fixture from webDesignParity ({key,name,points}, no email)", () => {
    expect(fixtureQuestLeaderboardRows.length).toBeGreaterThan(0);
    for (const row of fixtureQuestLeaderboardRows) {
      expect(Object.keys(row).sort()).toEqual(["key", "name", "points", "pointsAmount"]);
      expect(JSON.stringify(row)).not.toContain("@");
    }
  });

  it("signed-out My Rank is honest zeros, never a fabricated rank", () => {
    expect(signedOutMyQuestRank).toEqual({
      rankValue: "-",
      pointsValue: "0",
      spendingValue: "0",
      specialTasksValue: "0",
      // rank 0 is UNRANKED. `resolveQuestRankProgress` rejects it, so a signed-out member
      // is never shown a distance to a place they do not hold.
      rank: 0,
      points: 0,
    });
  });

  it("enables the 30-second cadence only for a visible live tracked-pending Quest", () => {
    const live = {
      policy: "tracked_pending_v1" as const,
      state: "live" as const,
      projectionVersion: 1,
      windowStartAt: "2026-07-01T00:00:00.000Z",
      windowEndExclusiveAt: "2026-08-01T00:00:00.000Z",
      arrivalGraceEndAt: "2026-08-08T00:00:00.000Z",
      frozenAt: null,
    };

    expect(questLiveRefetchInterval(live, true)).toBe(
      QUEST_LIVE_REFRESH_INTERVAL_MS,
    );
    expect(questLiveRefetchInterval(live, false)).toBe(false);
    expect(questLiveRefetchInterval({ ...live, state: "shadow" }, true)).toBe(
      false,
    );
    expect(
      questLiveRefetchInterval(
        { ...live, state: "frozen", frozenAt: "2026-08-08T00:00:00.000Z" },
        true,
      ),
    ).toBe(false);
    expect(questLiveRefetchInterval(null, true)).toBe(false);
  });

  it("allows the first foreground refresh immediately, then throttles focus thrashing", () => {
    const firstResumeAt = 1_000;
    expect(questLiveResumeRefetchAllowed(0, firstResumeAt)).toBe(true);
    expect(
      questLiveResumeRefetchAllowed(
        firstResumeAt,
        firstResumeAt + QUEST_LIVE_REFRESH_INTERVAL_MS - 1,
      ),
    ).toBe(false);
    expect(
      questLiveResumeRefetchAllowed(
        firstResumeAt,
        firstResumeAt + QUEST_LIVE_REFRESH_INTERVAL_MS,
      ),
    ).toBe(true);

    const resumeAttemptAt = firstResumeAt + QUEST_LIVE_REFRESH_INTERVAL_MS;
    for (const repeatedFocusAt of [
      resumeAttemptAt + 1_000,
      resumeAttemptAt + 5_000,
      resumeAttemptAt + 29_999,
    ]) {
      expect(
        questLiveResumeRefetchAllowed(resumeAttemptAt, repeatedFocusAt),
      ).toBe(false);
    }
  });
});
