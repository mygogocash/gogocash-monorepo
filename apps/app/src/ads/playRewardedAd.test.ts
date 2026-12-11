import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@mobile/api/client";

import { playRewardedAd } from "./playRewardedAd";
import type { RewardedAdPlatformClient } from "./rewardedAdClient.types";

function client(
  overrides?: Partial<RewardedAdPlatformClient>,
): RewardedAdPlatformClient {
  return {
    supportsRewardedAd: true,
    configure: vi.fn(async () => undefined),
    load: vi.fn(async () => undefined),
    show: vi.fn(async () => ({
      outcome: "rewarded" as const,
      grantId: "permit-1",
    })),
    ...overrides,
  };
}

// Grant times are written against a frozen clock, so a slow run never makes them look old.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-11T10:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("playRewardedAd", () => {
  it("mints only when server status shows a new grant, not the client outcome", async () => {
    const api = {
      requestPermit: vi.fn(async () => ({
        permitId: "permit-1",
        remainingToday: 4,
        expiresAt: "2026-09-02T10:15:00.000Z",
      })),
      getStatus: vi.fn(async () => ({
        remainingToday: 4,
        lastGrantAt: new Date().toISOString(),
        dailyCap: 5,
      })),
    };
    const platform = client();
    await expect(
      playRewardedAd({
        api,
        client: platform,
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
      }),
    ).resolves.toEqual({
      minted: true,
      remainingToday: 4,
      permitId: "permit-1",
    });
    expect(api.requestPermit).toHaveBeenCalledWith({
      placementId: "daily_bonus",
    });
    expect(platform.load).toHaveBeenCalledWith({ permitId: "permit-1" });
    expect(platform.show).toHaveBeenCalledWith({
      expectedUserId: "user-1",
      placementId: "daily_bonus",
      permitId: "permit-1",
    });
  });

  it("treats a client rewarded outcome without a server grant as reconciliation pending", async () => {
    const api = {
      requestPermit: vi.fn(async () => ({
        permitId: "permit-1",
        remainingToday: 4,
        expiresAt: "2026-09-02T10:15:00.000Z",
      })),
      getStatus: vi.fn(async () => ({
        remainingToday: 4,
        lastGrantAt: null,
        dailyCap: 5,
      })),
    };
    await expect(
      playRewardedAd({
        api,
        client: client(),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
      }),
    ).resolves.toEqual({
      minted: false,
      reason: "reconciliation_pending",
      permitId: "permit-1",
    });
  });

  it("does not claim a mint when the user dismissed early", async () => {
    const api = {
      requestPermit: vi.fn(async () => ({
        permitId: "permit-1",
        remainingToday: 4,
        expiresAt: "2026-09-02T10:15:00.000Z",
      })),
      getStatus: vi.fn(async () => ({
        remainingToday: 4,
        lastGrantAt: null,
        dailyCap: 5,
      })),
    };
    await expect(
      playRewardedAd({
        api,
        client: client({
          show: vi.fn(async () => ({
            outcome: "dismissed_early" as const,
          })),
        }),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
      }),
    ).resolves.toEqual({
      minted: false,
      reason: "dismissed_early",
      permitId: "permit-1",
    });
  });

  it("asks for a double_reward permit naming the grant, and shows the ad on that placement", async () => {
    const api = {
      requestPermit: vi.fn(async () => ({
        permitId: "permit-9",
        remainingToday: 2,
        expiresAt: "2026-10-24T10:15:00.000Z",
      })),
      getStatus: vi.fn(async () => ({
        remainingToday: 2,
        lastGrantAt: new Date().toISOString(),
        dailyCap: 5,
      })),
    };
    const platform = client();
    const grant = { source: "daily_checkin" as const };
    await expect(
      playRewardedAd({
        api,
        client: platform,
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
        placementId: "double_reward",
        grant,
      }),
    ).resolves.toMatchObject({ minted: true, permitId: "permit-9" });
    expect(api.requestPermit).toHaveBeenCalledWith({ placementId: "double_reward", grant });
    expect(platform.show).toHaveBeenCalledWith(expect.objectContaining({ placementId: "double_reward" }));
  });

  it("reads the status once by default, so a caller that does not ask never waits", async () => {
    const api = sessionApi([{ lastGrantAt: null }]);
    const wait = vi.fn(async () => undefined);
    await expect(
      playRewardedAd({ api, client: client(), userId: "user-1", adUnitId: "ca-app-pub-test/1", wait }),
    ).resolves.toMatchObject({ minted: false, reason: "reconciliation_pending" });
    expect(api.getStatus).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });
});

/** A session API whose status answers are given in order; the last one repeats. */
function sessionApi(
  answers: ReadonlyArray<
    | { lastGrantAt: string | null; pointsPerAd?: number; remainingToday?: number; earnedPoints?: number }
    | Error
  >,
) {
  let reads = 0;
  return {
    requestPermit: vi.fn(async () => ({
      permitId: "permit-1",
      remainingToday: 4,
      expiresAt: "2026-12-11T10:15:00.000Z",
    })),
    getStatus: vi.fn(async () => {
      const answer = answers[Math.min(reads, answers.length - 1)];
      reads += 1;
      if (answer instanceof Error) throw answer;
      return { remainingToday: 4, dailyCap: 5, ...answer };
    }),
  };
}

const now = () => new Date().toISOString();

describe("playRewardedAd > waiting for the server to confirm a watched ad", () => {
  const delays = [10, 20, 30] as const;

  it("reads the status again after each wait until the grant shows, then reports it, never today's rate as the amount", async () => {
    const api = sessionApi([
      { lastGrantAt: null },
      { lastGrantAt: null },
      { lastGrantAt: now(), pointsPerAd: 5, remainingToday: 3 },
    ]);
    const wait = vi.fn(async () => undefined);
    await expect(
      playRewardedAd({
        api,
        client: client(),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
        confirmRetryDelaysMs: delays,
        wait,
      }),
    ).resolves.toEqual({ minted: true, remainingToday: 3, permitId: "permit-1" });
    expect(api.getStatus).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[10], [20]]);
  });

  it("reports pending after the last wait when the grant never shows", async () => {
    const api = sessionApi([{ lastGrantAt: null }]);
    const wait = vi.fn(async () => undefined);
    await expect(
      playRewardedAd({
        api,
        client: client(),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
        confirmRetryDelaysMs: delays,
        wait,
      }),
    ).resolves.toEqual({ minted: false, reason: "reconciliation_pending", permitId: "permit-1" });
    expect(api.getStatus).toHaveBeenCalledTimes(4);
    expect(wait.mock.calls).toEqual([[10], [20], [30]]);
  });

  it("treats a failed re-read as no answer yet, not as a failed ad", async () => {
    const api = sessionApi([
      { lastGrantAt: null },
      new Error("network down"),
      { lastGrantAt: now() },
    ]);
    await expect(
      playRewardedAd({
        api,
        client: client(),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
        confirmRetryDelaysMs: delays,
        wait: async () => undefined,
      }),
    ).resolves.toMatchObject({ minted: true });
    expect(api.getStatus).toHaveBeenCalledTimes(3);
  });

  it("treats a failed first read after a watched ad as no answer yet, and keeps looking", async () => {
    const api = sessionApi([new Error("network down"), { lastGrantAt: now() }]);
    await expect(
      playRewardedAd({
        api,
        client: client(),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
        confirmRetryDelaysMs: delays,
        wait: async () => undefined,
      }),
    ).resolves.toMatchObject({ minted: true });
    expect(api.getStatus).toHaveBeenCalledTimes(2);
  });

  it("reports a watched ad as pending, never as an error, when every read fails", async () => {
    const api = sessionApi([new Error("network down")]);
    await expect(
      playRewardedAd({
        api,
        client: client(),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
        confirmRetryDelaysMs: delays,
        wait: async () => undefined,
      }),
    ).resolves.toEqual({ minted: false, reason: "reconciliation_pending", permitId: "permit-1" });
    expect(api.getStatus).toHaveBeenCalledTimes(4);
  });

  it.each([
    ["the first read", [new ApiError("Not found", 404)], 1],
    ["a re-read", [{ lastGrantAt: null }, new ApiError("Not found", 404)], 2],
  ] as const)(
    "ends a watched ad when %s says ads are off (404), and reads no more: nothing will confirm it",
    async (_, answers, reads) => {
      const api = sessionApi(answers);
      await expect(
        playRewardedAd({
          api,
          client: client(),
          userId: "user-1",
          adUnitId: "ca-app-pub-test/1",
          confirmRetryDelaysMs: delays,
          wait: async () => undefined,
        }),
      ).rejects.toMatchObject({ status: 404 });
      expect(api.getStatus).toHaveBeenCalledTimes(reads);
    },
  );

  it("still fails when the read after an ad that was not watched fails", async () => {
    const api = sessionApi([new Error("network down")]);
    await expect(
      playRewardedAd({
        api,
        client: client({ show: vi.fn(async () => ({ outcome: "dismissed_early" as const })) }),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
        confirmRetryDelaysMs: delays,
        wait: async () => undefined,
      }),
    ).rejects.toThrow("network down");
  });

  it.each(["dismissed_early", "no_fill"] as const)(
    "does not wait after a %s outcome: nothing is on its way",
    async (outcome) => {
      const api = sessionApi([{ lastGrantAt: null }]);
      const wait = vi.fn(async () => undefined);
      await playRewardedAd({
        api,
        client: client({ show: vi.fn(async () => ({ outcome })) }),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
        confirmRetryDelaysMs: delays,
        wait,
      });
      expect(api.getStatus).toHaveBeenCalledTimes(1);
      expect(wait).not.toHaveBeenCalled();
    },
  );

  it("stops reading once nobody needs the answer (the member signed out)", async () => {
    const api = sessionApi([{ lastGrantAt: null }]);
    let abandoned = false;
    const wait = vi.fn(async () => {
      abandoned = true;
    });
    await expect(
      playRewardedAd({
        api,
        client: client(),
        userId: "user-1",
        adUnitId: "ca-app-pub-test/1",
        confirmRetryDelaysMs: delays,
        isAbandoned: () => abandoned,
        wait,
      }),
    ).resolves.toMatchObject({ minted: false, reason: "reconciliation_pending" });
    expect(api.getStatus).toHaveBeenCalledTimes(1);
    expect(wait).toHaveBeenCalledTimes(1);
  });
});

describe("playRewardedAd > what a daily ad added", () => {
  const delays = [10, 20, 30] as const;

  function play(api: ReturnType<typeof sessionApi>, overrides?: Partial<RewardedAdPlatformClient>) {
    return playRewardedAd({
      api,
      client: client(overrides),
      userId: "user-1",
      adUnitId: "ca-app-pub-test/1",
      confirmRetryDelaysMs: delays,
      measurePointsAdded: true,
      wait: async () => undefined,
    });
  }

  it("reads the total before the ad shows, and names what it grew by, never today's rate", async () => {
    const api = sessionApi([
      { lastGrantAt: null, earnedPoints: 30, pointsPerAd: 10 },
      { lastGrantAt: now(), earnedPoints: 31, pointsPerAd: 10, remainingToday: 3 },
    ]);
    const show = vi.fn(async () => ({ outcome: "rewarded" as const, grantId: "permit-1" }));
    await expect(play(api, { show })).resolves.toEqual({
      minted: true,
      remainingToday: 3,
      permitId: "permit-1",
      pointsAdded: 1,
    });
    expect(api.getStatus).toHaveBeenCalledTimes(2);
    expect(api.getStatus.mock.invocationCallOrder[0]).toBeLessThan(show.mock.invocationCallOrder[0]);
  });

  it("keeps looking while the grant time has moved but the total has not grown yet", async () => {
    const api = sessionApi([
      { lastGrantAt: null, earnedPoints: 30 },
      { lastGrantAt: now(), earnedPoints: 30 },
      { lastGrantAt: now(), earnedPoints: 40, remainingToday: 3 },
    ]);
    await expect(play(api)).resolves.toEqual({
      minted: true,
      remainingToday: 3,
      permitId: "permit-1",
      pointsAdded: 10,
    });
    expect(api.getStatus).toHaveBeenCalledTimes(3);
  });

  it("hands a pending ad the total from before the ad, for the later re-check", async () => {
    const api = sessionApi([{ lastGrantAt: null, earnedPoints: 30 }]);
    await expect(play(api)).resolves.toEqual({
      minted: false,
      reason: "reconciliation_pending",
      permitId: "permit-1",
      earnedPointsBefore: 30,
    });
  });

  it("falls back to the last read's total when the read before the ad fails", async () => {
    const api = sessionApi([new Error("network down"), { lastGrantAt: null, earnedPoints: 30 }]);
    await expect(play(api)).resolves.toMatchObject({
      reason: "reconciliation_pending",
      earnedPointsBefore: 30,
    });
  });

  // A grant a second before this ad started still looks new (the 5 s clock
  // slack). The read that saw it ended before the ad showed, so it holds an
  // earlier ad's points, never this one's.
  const justBefore = () => new Date(Date.now() - 1_000).toISOString();

  it("keeps the total from a read that ended before the ad showed, even when its grant looks new: an unchanged total confirms nothing", async () => {
    const api = sessionApi([{ lastGrantAt: justBefore(), earnedPoints: 30 }]);
    await expect(play(api)).resolves.toEqual({
      minted: false,
      reason: "reconciliation_pending",
      permitId: "permit-1",
      earnedPointsBefore: 30,
    });
  });

  it("names what the total grew by when the read before the ad showed an earlier ad's fresh grant", async () => {
    const api = sessionApi([
      { lastGrantAt: justBefore(), earnedPoints: 30 },
      { lastGrantAt: now(), earnedPoints: 31, remainingToday: 3 },
    ]);
    await expect(play(api)).resolves.toEqual({
      minted: true,
      remainingToday: 3,
      permitId: "permit-1",
      pointsAdded: 1,
    });
  });

  it("takes no total from a read answered only once the ad is showing: it may already hold this ad's points", async () => {
    const api = sessionApi([{ lastGrantAt: now(), earnedPoints: 31, remainingToday: 3 }]);
    let answerReadBefore: (status: { remainingToday: number; dailyCap: number; lastGrantAt: string | null; earnedPoints: number }) => void = () => undefined;
    api.getStatus.mockImplementationOnce(
      () => new Promise((resolve) => {
        answerReadBefore = resolve;
      }),
    );
    // The read before the ad answers during it: its grant time is from before
    // this ad's points were written, its total from after (the server's reads
    // share no snapshot).
    const show = vi.fn(async () => {
      answerReadBefore({ remainingToday: 4, dailyCap: 5, lastGrantAt: null, earnedPoints: 31 });
      return { outcome: "rewarded" as const, grantId: "permit-1" };
    });
    await expect(play(api, { show })).resolves.toEqual({ minted: true, remainingToday: 3, permitId: "permit-1" });
  });
});
