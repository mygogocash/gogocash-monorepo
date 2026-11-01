import { describe, expect, it, vi } from "vitest";

import {
  CAPS_BEFORE,
  CAPS_ENDED,
  CAPS_RUNNING,
  FIXTURE_NOW_MS,
  FIXTURE_PRIZES,
  FIXTURE_QUEST_BEFORE,
  FIXTURE_QUEST_ENDED,
  FIXTURE_QUEST_RUNNING,
} from "./rankPrizesFixtures";
import {
  MAX_RANK,
  distributionFromQuest,
  lockedRanks,
  nextRank,
  parseDelayDays,
  parsePrize,
  payoutAt,
  payoutSummary,
  prizePool,
  prizeWords,
  questPickerLabel,
  rankPrizesSaveError,
  rankPrizesSavePayload,
  rankPrizesStage,
  rankPrizesStageNow,
  sortedPrizes,
  withAddedRank,
  withPrize,
  withoutRank,
} from "./rankPrizesModel";

describe("rank prizes > the prize list", () => {
  it("given saved prizes out of order > then they read by rank", () => {
    const shuffled = [FIXTURE_PRIZES[2], FIXTURE_PRIZES[0], FIXTURE_PRIZES[1]];
    expect(sortedPrizes(shuffled).map((p) => p.rank)).toEqual([1, 2, 3]);
    expect(sortedPrizes(undefined)).toEqual([]);
  });

  it("given five ranks > then the next rank is 6; an empty list starts at 1; a gap appends after the highest", () => {
    expect(nextRank(FIXTURE_PRIZES)).toBe(6);
    expect(nextRank([])).toBe(1);
    expect(
      nextRank([
        { rank: 1, reward: 10, currency: "THB" },
        { rank: 3, reward: 5, currency: "THB" },
      ]),
    ).toBe(4);
    // The server takes places 1 to 100.
    expect(MAX_RANK).toBe(100);
  });

  it("given the live admin's five ranks > then the pool is 3,000.00 THB", () => {
    expect(prizePool(FIXTURE_PRIZES)).toBe(3000);
    expect(prizeWords(prizePool(FIXTURE_PRIZES))).toBe("3,000.00 THB");
  });

  it("given an amount with more than 2 decimals > then it is cut, never rounded", () => {
    expect(prizeWords(24.958)).toBe("24.95 THB");
    expect(prizeWords(0.1 + 0.2)).toBe("0.30 THB");
    expect(prizePool([{ rank: 1, reward: 0.1 + 0.2, currency: "THB" }])).toBe(
      0.3,
    );
  });
});

describe("rank prizes > typing a prize", () => {
  it("given a typed prize > then it is read in THB and cut to 2 decimals", () => {
    expect(parsePrize("150")).toEqual({ amount: 150 });
    expect(parsePrize(" 1,250.509 ")).toEqual({ amount: 1250.5 });
    expect(parsePrize("0")).toEqual({ amount: 0 });
  });

  it("given an empty, negative, unreadable or too large prize > then a sentence says what is allowed", () => {
    expect(parsePrize("")).toEqual({ error: "Type the prize in THB." });
    expect(parsePrize("-1")).toEqual({
      error: "The prize must be a number, 0 or more.",
    });
    expect(parsePrize("abc")).toEqual({
      error: "The prize must be a number, 0 or more.",
    });
    expect(parsePrize("1000000.01")).toEqual({
      error: "The prize can be at most 1,000,000.00 THB.",
    });
  });

  it("given a new rank > then it is appended in THB and every saved prize is sent exactly as stored", () => {
    // A stored amount with more than 2 decimals must travel unchanged: the
    // server compares saved prizes exactly and refuses any change once the
    // quest runs.
    const saved = [
      { rank: 1, reward: 100.555, currency: "thb" },
      { rank: 2, reward: 50, currency: "THB" },
    ];
    expect(withAddedRank(saved, 25)).toEqual([
      { rank: 1, reward: 100.555, currency: "thb" },
      { rank: 2, reward: 50, currency: "THB" },
      { rank: 3, reward: 25, currency: "THB" },
    ]);
    expect(withPrize(saved, 2, 75)).toEqual([
      { rank: 1, reward: 100.555, currency: "thb" },
      { rank: 2, reward: 75, currency: "THB" },
    ]);
    expect(withoutRank(saved, 2)).toEqual([
      { rank: 1, reward: 100.555, currency: "thb" },
    ]);
  });
});

describe("rank prizes > how prizes are paid", () => {
  it("given a saved quest > then the draft matches what the classic editor starts from", () => {
    expect(distributionFromQuest(FIXTURE_QUEST_BEFORE)).toEqual({
      mode: "after_days",
      delayDays: 7,
    });
    expect(
      distributionFromQuest({
        ...FIXTURE_QUEST_BEFORE,
        reward_distribution_mode: undefined,
      }),
    ).toEqual({ mode: "campaign_end", delayDays: 0 });
    expect(
      distributionFromQuest({
        ...FIXTURE_QUEST_BEFORE,
        reward_distribution_delay_days: undefined,
      }),
    ).toEqual({ mode: "after_days", delayDays: 7 });
    expect(
      distributionFromQuest({
        ...FIXTURE_QUEST_BEFORE,
        reward_distribution_mode: "manual",
      }),
    ).toEqual({ mode: "manual", delayDays: 0 });
  });

  it("given 7 days after a 31 Dec end > then the payout is 07/01/2027 at 09:00 Bangkok", () => {
    const at = payoutAt(FIXTURE_QUEST_BEFORE.end_date, {
      mode: "after_days",
      delayDays: 7,
    });
    expect(at?.toISOString()).toBe("2027-01-07T02:00:00.000Z");
  });

  it("given an end at Bangkok midnight > then that end belongs to the day before", () => {
    const at = payoutAt("2026-12-01T00:00:00+07:00", {
      mode: "after_days",
      delayDays: 7,
    });
    expect(at?.toISOString()).toBe("2026-12-07T02:00:00.000Z");
  });

  it("given paid by hand > then no payout time; paid when the quest ends > then the end itself", () => {
    expect(
      payoutAt(FIXTURE_QUEST_BEFORE.end_date, { mode: "manual", delayDays: 0 }),
    ).toBeNull();
    expect(
      payoutAt(FIXTURE_QUEST_BEFORE.end_date, {
        mode: "campaign_end",
        delayDays: 0,
      })?.toISOString(),
    ).toBe("2026-12-31T16:59:59.000Z");
    expect(
      payoutAt("not a date", { mode: "after_days", delayDays: 7 }),
    ).toBeNull();
  });

  it("given each way of paying > then the words the page shows", () => {
    expect(
      payoutSummary(FIXTURE_QUEST_BEFORE.end_date, {
        mode: "after_days",
        delayDays: 7,
      }),
    ).toEqual({
      paid: "By itself into wallets",
      when: "7 days after the end",
      at: "07/01/2027 · 09:00",
    });
    expect(
      payoutSummary(FIXTURE_QUEST_BEFORE.end_date, {
        mode: "after_days",
        delayDays: 1,
      }).when,
    ).toBe("1 day after the end");
    expect(
      payoutSummary(FIXTURE_QUEST_BEFORE.end_date, {
        mode: "campaign_end",
        delayDays: 0,
      }),
    ).toEqual({
      paid: "By itself into wallets",
      when: "When the quest ends",
      at: "31/12/2026 · 23:59",
    });
    expect(
      payoutSummary(FIXTURE_QUEST_BEFORE.end_date, {
        mode: "manual",
        delayDays: 0,
      }),
    ).toEqual({
      paid: "By hand",
      when: "No set day: you send the prizes",
      at: "—",
    });
  });

  it("given typed days > then a whole number from 1 to 365", () => {
    expect(parseDelayDays("7")).toEqual({ days: 7 });
    expect(parseDelayDays("365")).toEqual({ days: 365 });
    for (const bad of ["", "0", "366", "1.5", "seven"]) {
      expect(parseDelayDays(bad)).toEqual({
        error: "Days after the end must be a whole number from 1 to 365.",
      });
    }
  });
});

describe("rank prizes > where the quest stands", () => {
  it("given the quest's dates and the server's locks > then before, running or ended", () => {
    expect(
      rankPrizesStage(FIXTURE_QUEST_BEFORE, CAPS_BEFORE, FIXTURE_NOW_MS),
    ).toBe("before");
    expect(
      rankPrizesStage(FIXTURE_QUEST_RUNNING, CAPS_RUNNING, FIXTURE_NOW_MS),
    ).toBe("running");
    expect(
      rankPrizesStage(FIXTURE_QUEST_ENDED, CAPS_ENDED, FIXTURE_NOW_MS),
    ).toBe("ended");
  });

  it("given the server says started while the dates say not yet > then running (the stricter one wins)", () => {
    expect(
      rankPrizesStage(FIXTURE_QUEST_BEFORE, CAPS_RUNNING, FIXTURE_NOW_MS),
    ).toBe("running");
    expect(
      rankPrizesStage(FIXTURE_QUEST_RUNNING, CAPS_BEFORE, FIXTURE_NOW_MS),
    ).toBe("running");
  });

  it("given a page left open across the start > then the click reads the clock again", () => {
    const spy = vi.spyOn(Date, "now");
    spy.mockReturnValue(Date.parse("2026-11-30T10:00:00+07:00"));
    expect(rankPrizesStageNow(FIXTURE_QUEST_BEFORE, undefined)).toBe("before");
    spy.mockReturnValue(Date.parse("2026-12-01T00:00:01+07:00"));
    expect(rankPrizesStageNow(FIXTURE_QUEST_BEFORE, undefined)).toBe("running");
    spy.mockRestore();
  });

  it("given no lock read > then the dates alone", () => {
    expect(
      rankPrizesStage(FIXTURE_QUEST_BEFORE, undefined, FIXTURE_NOW_MS),
    ).toBe("before");
    expect(
      rankPrizesStage(FIXTURE_QUEST_ENDED, undefined, FIXTURE_NOW_MS),
    ).toBe("ended");
  });

  it("given a quest that started > then every saved rank is locked; before it starts > then none", () => {
    expect([...lockedRanks(FIXTURE_QUEST_RUNNING, "running")]).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(lockedRanks(FIXTURE_QUEST_BEFORE, "before").size).toBe(0);
  });

  it("given a quest with a name > then the picker shows it; without one > then its dates", () => {
    expect(questPickerLabel(FIXTURE_QUEST_BEFORE)).toBe("GGQ December 2026");
    expect(questPickerLabel({ ...FIXTURE_QUEST_BEFORE, name: "  " })).toBe(
      "Quest 01/12/2026 to 31/12/2026",
    );
  });
});

describe("rank prizes > what a save sends", () => {
  it("given a rank added before the start > then the classic rewards body, with no consent", () => {
    const payload = rankPrizesSavePayload({
      quest: FIXTURE_QUEST_BEFORE,
      prizes: withAddedRank(FIXTURE_PRIZES, 150),
      distribution: { mode: "after_days", delayDays: 7 },
      acknowledgeLive: false,
    });
    expect(payload).toEqual({
      rewards: [...FIXTURE_PRIZES, { rank: 6, reward: 150, currency: "THB" }],
      reward_distribution_mode: "after_days",
      reward_distribution_delay_days: 7,
      expected_config_revision: 4,
    });
    expect("acknowledge_live_reward_change" in payload).toBe(false);
  });

  it("given a rank added to a running quest after the admin agreed > then consent travels with it", () => {
    const payload = rankPrizesSavePayload({
      quest: FIXTURE_QUEST_RUNNING,
      prizes: withAddedRank(FIXTURE_PRIZES, 150),
      distribution: { mode: "after_days", delayDays: 7 },
      acknowledgeLive: true,
    });
    expect(payload.acknowledge_live_reward_change).toBe(true);
    expect(payload.expected_config_revision).toBe(9);
  });

  it("given paid by hand > then no delay is sent, as the classic editor does", () => {
    const payload = rankPrizesSavePayload({
      quest: FIXTURE_QUEST_BEFORE,
      prizes: FIXTURE_PRIZES,
      distribution: { mode: "manual", delayDays: 7 },
      acknowledgeLive: false,
    });
    expect(payload.reward_distribution_mode).toBe("manual");
    expect(payload.reward_distribution_delay_days).toBe(0);
  });
});

describe("rank prizes > a refused save", () => {
  it("given the server's words > then they show as they came", () => {
    expect(
      rankPrizesSaveError(
        {
          data: {
            message:
              "Prize rank 2 cannot be changed once the quest has started — entrants competed for it. You can add a new prize instead.",
          },
        },
        false,
      ),
    ).toBe(
      "Prize rank 2 cannot be changed once the quest has started — entrants competed for it. You can add a new prize instead.",
    );
  });

  it("given frozen prizes > then the next step follows the server's revision switch", () => {
    const frozen = {
      response: {
        data: {
          code: "QUEST_TASK_CONFIG_FROZEN",
          message:
            "Quest rewards are frozen once the earning window closes — rank prizes are paid from final standings.",
        },
      },
    };
    expect(rankPrizesSaveError(frozen, true)).toBe(
      "Quest rewards are frozen once the earning window closes — rank prizes are paid from final standings. To change prizes, create a future revision of this quest.",
    );
    expect(rankPrizesSaveError(frozen, false)).toBe(
      "Quest rewards are frozen once the earning window closes — rank prizes are paid from final standings. To change prizes, create a new quest.",
    );
  });

  it("given no words from the server > then a plain fallback", () => {
    expect(rankPrizesSaveError(new Error(""), false)).toBe(
      "Could not save the prizes. Please try again.",
    );
  });
});
