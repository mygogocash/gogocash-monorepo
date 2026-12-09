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
  defaultQuestId,
  distributionFromQuest,
  frozenWords,
  lockedRanks,
  nextRank,
  nextStageChangeAt,
  parseDelayDays,
  parsePrize,
  payoutAt,
  payoutSummary,
  pickerQuests,
  poolWords,
  prizesFrozenBy,
  prizeWords,
  questPickerLabel,
  questStartLine,
  questTitle,
  rankPrizesSaveError,
  rankPrizesSavePayload,
  rankPrizesStage,
  rankPrizesStageNow,
  rankRemoval,
  saveWasRefused,
  savedPrizeKey,
  sortedPrizes,
  withAddedRank,
  withPrize,
  withoutRank,
} from "./rankPrizesModel";

describe("rank prizes > the prize list", () => {
  it("given the same amount in another currency > then the saved prize reads as changed (review round 4)", () => {
    const thb = { rank: 3, reward: 500, currency: "THB" };
    expect(savedPrizeKey({ ...thb, currency: "USD" })).not.toBe(
      savedPrizeKey(thb),
    );
    expect(savedPrizeKey({ ...thb, reward: 550 })).not.toBe(savedPrizeKey(thb));
    expect(savedPrizeKey({ ...thb, rank: 4 })).toBe(savedPrizeKey(thb));
  });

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
    expect(poolWords(FIXTURE_PRIZES)).toBe("3,000.00 THB");
    expect(poolWords([])).toBe("0.00 THB");
  });

  it("given an amount with more than 2 decimals > then it is cut, never rounded", () => {
    expect(prizeWords(24.958)).toBe("24.95 THB");
    expect(prizeWords(0.1 + 0.2)).toBe("0.30 THB");
    expect(poolWords([{ rank: 1, reward: 0.1 + 0.2, currency: "THB" }])).toBe(
      "0.30 THB",
    );
  });

  it("given a prize saved in another currency > then it prints in its own currency and the pool adds up per currency", () => {
    // The classic editor took a free-text currency; the server stores it
    // upper-cased. A USD prize is never printed or added up as THB.
    expect(prizeWords(100, "USD")).toBe("100.00 USD");
    expect(prizeWords(100, " usd ")).toBe("100.00 USD");
    expect(prizeWords(100, "")).toBe("100.00 THB");
    expect(
      poolWords([
        { rank: 1, reward: 100, currency: "USD" },
        { rank: 2, reward: 50, currency: "THB" },
        { rank: 3, reward: 25.5, currency: "usd" },
      ]),
    ).toBe("125.50 USD + 50.00 THB");
  });
});

describe("rank prizes > typing a prize", () => {
  it("given a typed prize > then it is read in THB and cut to 2 decimals", () => {
    expect(parsePrize("150")).toEqual({ amount: 150 });
    expect(parsePrize(" 1,250.509 ")).toEqual({ amount: 1250.5 });
    expect(parsePrize("0")).toEqual({ amount: 0 });
    // Cut on the text, before Number() could round it up (#7489 R17).
    expect(parsePrize("6000.9999999999999")).toEqual({ amount: 6000.99 });
    expect(parsePrize("0.0099999999999999999")).toEqual({ amount: 0 });
  });

  it("given hundreds of typed digits > then it is over the limit, never a zero prize", () => {
    const huge = "9".repeat(400);
    expect(Number(huge)).toBe(Infinity);
    expect(parsePrize(huge)).toEqual({
      error: "The prize can be at most 1,000,000.00 THB.",
    });
    expect(parsePrize(`${huge}.5`, "USD")).toEqual({
      error: "The prize can be at most 1,000,000.00 USD.",
    });
  });

  it("given a prize saved in USD > then the words name USD, not THB", () => {
    expect(parsePrize("", "USD")).toEqual({ error: "Type the prize in USD." });
    expect(parsePrize("1000000.01", "USD")).toEqual({
      error: "The prize can be at most 1,000,000.00 USD.",
    });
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
    // An edit keeps the prize's saved currency: it never relabels USD as THB.
    expect(
      withPrize([{ rank: 1, reward: 100, currency: "USD" }], 1, 120),
    ).toEqual([{ rank: 1, reward: 120, currency: "USD" }]);
    expect(withoutRank(saved, 2)).toEqual([
      { rank: 1, reward: 100.555, currency: "thb" },
    ]);
  });

  it("given rank 2 of 5 removed > then 3rd to 5th move up one place, so no place is left with nothing to win", () => {
    // The payout reads prizes by rank (`leaderboard[rank - 1]`): a gap at 2
    // would leave second place with no prize. The classic editor renumbers
    // the same way (`renumberRewards`).
    expect(withoutRank(FIXTURE_PRIZES, 2)).toEqual([
      { rank: 1, reward: 1200, currency: "THB" },
      { rank: 2, reward: 500, currency: "THB" },
      { rank: 3, reward: 300, currency: "THB" },
      { rank: 4, reward: 200, currency: "THB" },
    ]);
    expect(withoutRank(FIXTURE_PRIZES, 5)).toEqual(FIXTURE_PRIZES.slice(0, 4));
  });

  it("given a removal > then the ask says what goes, what moves up and the pool before and after", () => {
    expect(rankRemoval(FIXTURE_PRIZES, 2)).toEqual({
      after: withoutRank(FIXTURE_PRIZES, 2),
      consequence:
        "Rank 2 (800.00 THB) is removed. Ranks 3 to 5 become ranks 2 to 4, so rank 2 now wins 500.00 THB. The prize pool goes from 3,000.00 THB to 2,200.00 THB.",
      done: "Rank 2 removed; ranks 3 to 5 moved up.",
    });
    expect(rankRemoval(FIXTURE_PRIZES, 4)).toMatchObject({
      consequence:
        "Rank 4 (300.00 THB) is removed. Rank 5 becomes rank 4, so rank 4 now wins 200.00 THB. The prize pool goes from 3,000.00 THB to 2,700.00 THB.",
      done: "Rank 4 removed; rank 5 moved up.",
    });
    expect(rankRemoval(FIXTURE_PRIZES, 5)).toMatchObject({
      consequence:
        "Rank 5 (200.00 THB) is removed. The prize pool goes from 3,000.00 THB to 2,800.00 THB.",
      done: "Rank 5 removed.",
    });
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

  it("given 7 days after a 31 Dec 23:59:59 end > then the payout is the end plus 7 full days, as the server stores and pays it", () => {
    // `normalizeQuestRewardDistribution` stores end_date + N x 24h and the
    // payout sweep pays once that moment passes: 07/01/2027 23:59:59, not
    // 09:00 (09:00 is the winners gate, not the payout).
    const at = payoutAt(FIXTURE_QUEST_BEFORE, {
      mode: "after_days",
      delayDays: 7,
    });
    expect(at?.toISOString()).toBe("2027-01-07T16:59:59.000Z");
  });

  it("given an end at Bangkok midnight > then the payout is that midnight N days on", () => {
    const at = payoutAt(
      { ...FIXTURE_QUEST_BEFORE, end_date: "2026-12-01T00:00:00+07:00" },
      { mode: "after_days", delayDays: 7 },
    );
    expect(at?.toISOString()).toBe("2026-12-07T17:00:00.000Z");
  });

  it("given a stored payout time and the same way of paying > then the stored time wins; a changed way of paying > then the arithmetic", () => {
    const saved = {
      ...FIXTURE_QUEST_BEFORE,
      reward_distribution_scheduled_at: "2027-01-15T05:00:00.000Z",
    };
    expect(
      payoutAt(saved, { mode: "after_days", delayDays: 7 })?.toISOString(),
    ).toBe("2027-01-15T05:00:00.000Z");
    expect(
      payoutAt(saved, { mode: "after_days", delayDays: 10 })?.toISOString(),
    ).toBe("2027-01-10T16:59:59.000Z");
    // Paid when the quest ends: the sweep pays at the end, whatever is stored.
    expect(
      payoutAt(
        { ...saved, reward_distribution_mode: "campaign_end" },
        { mode: "campaign_end", delayDays: 0 },
      )?.toISOString(),
    ).toBe("2026-12-31T16:59:59.000Z");
    // An unreadable stored time falls back to the arithmetic.
    expect(
      payoutAt(
        { ...saved, reward_distribution_scheduled_at: "not a date" },
        { mode: "after_days", delayDays: 7 },
      )?.toISOString(),
    ).toBe("2027-01-07T16:59:59.000Z");
  });

  it("given paid by hand > then no payout time; paid when the quest ends > then the end itself", () => {
    expect(
      payoutAt(FIXTURE_QUEST_BEFORE, { mode: "manual", delayDays: 0 }),
    ).toBeNull();
    expect(
      payoutAt(FIXTURE_QUEST_BEFORE, {
        mode: "campaign_end",
        delayDays: 0,
      })?.toISOString(),
    ).toBe("2026-12-31T16:59:59.000Z");
    expect(
      payoutAt(
        { ...FIXTURE_QUEST_BEFORE, end_date: "not a date" },
        { mode: "after_days", delayDays: 7 },
      ),
    ).toBeNull();
  });

  it("given each way of paying > then the words the page shows", () => {
    expect(
      payoutSummary(FIXTURE_QUEST_BEFORE, {
        mode: "after_days",
        delayDays: 7,
      }),
    ).toEqual({
      paid: "By itself, into each winner wallet",
      when: "7 days after the quest ends",
      at: "07/01/2027 · 23:59",
    });
    expect(
      payoutSummary(FIXTURE_QUEST_BEFORE, {
        mode: "after_days",
        delayDays: 1,
      }).when,
    ).toBe("1 day after the quest ends");
    expect(
      payoutSummary(FIXTURE_QUEST_BEFORE, {
        mode: "campaign_end",
        delayDays: 0,
      }),
    ).toEqual({
      paid: "By itself, into each winner wallet",
      when: "When the quest ends",
      at: "31/12/2026 · 23:59",
    });
    expect(
      payoutSummary(FIXTURE_QUEST_BEFORE, {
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
        error:
          "Days after the quest ends must be a whole number from 1 to 365.",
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

  it("given an ended or frozen quest > then every saved rank shows its lock", () => {
    expect([...lockedRanks(FIXTURE_QUEST_ENDED, "ended")]).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect([...lockedRanks(FIXTURE_QUEST_BEFORE, "frozen")]).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  it("given a published revision or recorded effects before the start > then frozen, not running", () => {
    // Before the start the server refuses every prize change for these
    // (`assertEconomicMutationAllowed`), with or without consent.
    for (const freeze_reason of [
      "QUEST_REVISION_PUBLISHED",
      "QUEST_HAS_EFFECTS",
    ] as const) {
      const caps = { ...CAPS_BEFORE, can_edit_rewards: false, freeze_reason };
      expect(rankPrizesStage(FIXTURE_QUEST_BEFORE, caps, FIXTURE_NOW_MS)).toBe(
        "frozen",
      );
    }
    // Once a legacy quest with recorded points runs, the server takes a new
    // rank with consent again.
    expect(
      rankPrizesStage(
        FIXTURE_QUEST_RUNNING,
        { ...CAPS_RUNNING, freeze_reason: "QUEST_HAS_EFFECTS" },
        FIXTURE_NOW_MS,
      ),
    ).toBe("running");
    // The server's clock says started while ours is a moment behind: running.
    expect(
      rankPrizesStage(FIXTURE_QUEST_BEFORE, CAPS_RUNNING, FIXTURE_NOW_MS),
    ).toBe("running");
  });

  it("given a published revision that runs > then still frozen: its save never matches a draft-only write", () => {
    // `updateQuestRewards` adds `publication_status: 'draft'` to the write
    // for a revision, so consent cannot unlock a published one at any stage
    // before the end.
    const published = {
      ...FIXTURE_QUEST_RUNNING,
      revision_of: "q_oct_2026",
      revision_number: 2,
      publication_status: "published" as const,
    };
    const caps = {
      ...CAPS_RUNNING,
      freeze_reason: "QUEST_REVISION_PUBLISHED" as const,
    };
    expect(rankPrizesStage(published, caps, FIXTURE_NOW_MS)).toBe("frozen");
    expect(prizesFrozenBy(published, caps, FIXTURE_NOW_MS)).toBe(
      "QUEST_REVISION_PUBLISHED",
    );
    // Points are recorded too, so the server names effects first; the quest
    // itself still says it is a published revision.
    const withEffects = {
      ...CAPS_RUNNING,
      freeze_reason: "QUEST_HAS_EFFECTS" as const,
    };
    expect(rankPrizesStage(published, withEffects, FIXTURE_NOW_MS)).toBe(
      "frozen",
    );
    expect(prizesFrozenBy(published, withEffects, FIXTURE_NOW_MS)).toBe(
      "QUEST_REVISION_PUBLISHED",
    );
    // A viewer has no lock read; the quest's own fields still say so.
    expect(rankPrizesStage(published, undefined, FIXTURE_NOW_MS)).toBe(
      "frozen",
    );
    // A draft revision is not frozen.
    expect(
      rankPrizesStage(
        { ...published, publication_status: "draft" },
        CAPS_RUNNING,
        FIXTURE_NOW_MS,
      ),
    ).toBe("running");
    // Once it ends, it is ended.
    expect(
      rankPrizesStage(
        { ...published, ...FIXTURE_QUEST_ENDED, revision_of: "q_sep_2026" },
        CAPS_ENDED,
        FIXTURE_NOW_MS,
      ),
    ).toBe("ended");
  });

  it("given a task_v2 quest whose state froze > then frozen while it runs; a legacy quest is not", () => {
    const frozenState = {
      ...FIXTURE_QUEST_RUNNING,
      reward_model: "task_v2" as const,
      task_v2_state_frozen_at: "2026-11-01T01:00:00.000Z",
    };
    const caps = {
      ...CAPS_RUNNING,
      freeze_reason: "QUEST_HAS_EFFECTS" as const,
    };
    expect(rankPrizesStage(frozenState, caps, FIXTURE_NOW_MS)).toBe("frozen");
    expect(prizesFrozenBy(frozenState, caps, FIXTURE_NOW_MS)).toBe(
      "QUEST_HAS_EFFECTS",
    );
    expect(
      rankPrizesStage(
        { ...frozenState, reward_model: "legacy_v1" },
        caps,
        FIXTURE_NOW_MS,
      ),
    ).toBe("running");
    expect(
      prizesFrozenBy(FIXTURE_QUEST_RUNNING, CAPS_RUNNING, FIXTURE_NOW_MS),
    ).toBeNull();
  });

  it("given frozen prizes > then why, and the way out the revision switch allows", () => {
    expect(frozenWords("QUEST_REVISION_PUBLISHED", true, true)).toBe(
      "These prizes are frozen: this quest is a published revision. To change prizes, create a future revision of this quest.",
    );
    expect(frozenWords("QUEST_HAS_EFFECTS", false, true)).toBe(
      "These prizes are frozen: points or payouts are already recorded for this quest. To change prizes, create a new quest.",
    );
  });

  it("given a quest with a name > then the picker shows it with its dates; without one > then its dates; a revision says so", () => {
    expect(questPickerLabel(FIXTURE_QUEST_BEFORE)).toBe(
      "GGQ December 2026 · 01/12/2026 to 31/12/2026",
    );
    expect(questPickerLabel({ ...FIXTURE_QUEST_BEFORE, name: "  " })).toBe(
      "Quest 01/12/2026 to 31/12/2026",
    );
    expect(
      questPickerLabel({
        ...FIXTURE_QUEST_BEFORE,
        revision_of: "q_nov_2026",
        revision_number: 2,
        publication_status: "draft",
      }),
    ).toBe("GGQ December 2026 · Revision 2 · draft · 01/12/2026 to 31/12/2026");
  });

  it("given quests in the server's order > then newest first, and the running quest is the default", () => {
    const mongoOrder = [
      FIXTURE_QUEST_ENDED,
      FIXTURE_QUEST_RUNNING,
      FIXTURE_QUEST_BEFORE,
    ];
    expect(pickerQuests(mongoOrder).map((q) => q._id)).toEqual([
      FIXTURE_QUEST_BEFORE._id,
      FIXTURE_QUEST_RUNNING._id,
      FIXTURE_QUEST_ENDED._id,
    ]);
    expect(defaultQuestId(mongoOrder, FIXTURE_NOW_MS)).toBe(
      FIXTURE_QUEST_RUNNING._id,
    );
    // Nothing running: the next quest to start.
    expect(
      defaultQuestId(
        [FIXTURE_QUEST_ENDED, FIXTURE_QUEST_BEFORE],
        FIXTURE_NOW_MS,
      ),
    ).toBe(FIXTURE_QUEST_BEFORE._id);
    // Two to come: the nearer one, not the furthest.
    const january = {
      ...FIXTURE_QUEST_BEFORE,
      _id: "q_jan_2027",
      start_date: "2027-01-01T00:00:00+07:00",
      end_date: "2027-01-31T23:59:59+07:00",
    };
    expect(
      defaultQuestId(
        [FIXTURE_QUEST_ENDED, FIXTURE_QUEST_BEFORE, january],
        FIXTURE_NOW_MS,
      ),
    ).toBe(FIXTURE_QUEST_BEFORE._id);
    expect(
      defaultQuestId([january, FIXTURE_QUEST_BEFORE], FIXTURE_NOW_MS),
    ).toBe(FIXTURE_QUEST_BEFORE._id);
    // Only ended quests: the newest.
    const september = {
      ...FIXTURE_QUEST_ENDED,
      _id: "q_sep_2026",
      start_date: "2026-09-01T00:00:00+07:00",
      end_date: "2026-09-30T23:59:59+07:00",
    };
    expect(
      defaultQuestId([september, FIXTURE_QUEST_ENDED], FIXTURE_NOW_MS),
    ).toBe(FIXTURE_QUEST_ENDED._id);
    expect(defaultQuestId([], FIXTURE_NOW_MS)).toBe("");
  });

  it("given a page left open > then the stage next moves at the start, then just after the end", () => {
    const start = Date.parse(String(FIXTURE_QUEST_BEFORE.start_date));
    const end = Date.parse(String(FIXTURE_QUEST_BEFORE.end_date));
    expect(nextStageChangeAt(FIXTURE_QUEST_BEFORE, FIXTURE_NOW_MS)).toBe(start);
    expect(nextStageChangeAt(FIXTURE_QUEST_BEFORE, start)).toBe(end + 1);
    expect(nextStageChangeAt(FIXTURE_QUEST_BEFORE, end + 1)).toBeNull();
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
          status: 400,
          data: {
            message:
              "Prize rank 2 cannot be changed once the quest has started — entrants competed for it. You can add a new prize instead.",
          },
        },
        false,
      ),
    ).toBe(
      "Prizes were not saved. Nothing changed. Prize rank 2 cannot be changed once the quest has started — entrants competed for it. You can add a new prize instead.",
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
      "Prizes were not saved. Nothing changed. Quest rewards are frozen once the earning window closes — rank prizes are paid from final standings. To change prizes, create a future revision of this quest.",
    );
    expect(rankPrizesSaveError(frozen, false)).toBe(
      "Prizes were not saved. Nothing changed. Quest rewards are frozen once the earning window closes — rank prizes are paid from final standings. To change prizes, create a new quest.",
    );
  });

  it("given a live change the server wants consent for > then plain words, never the API field name", () => {
    const words = rankPrizesSaveError(
      {
        data: {
          code: "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED",
          message:
            "This campaign is running. Changing reward tiers now changes what entrants are competing for, and the banner artwork will still show the previous amounts. Re-submit with acknowledge_live_reward_change to proceed.",
        },
      },
      false,
    );
    expect(words).not.toContain("acknowledge_live_reward_change");
    expect(words).toBe(
      "Prizes were not saved. Nothing changed. The quest started while you were editing, so its prizes locked. The page has read the saved prizes again.",
    );
  });

  it("given another admin saved first > then the server's words and that the page read the latest prizes", () => {
    expect(
      rankPrizesSaveError(
        {
          data: {
            code: "QUEST_CONFIG_REVISION_CONFLICT",
            message:
              "Quest reward configuration changed. Reload and try again.",
          },
        },
        false,
      ),
    ).toBe(
      "Prizes were not saved. Nothing changed. Quest reward configuration changed. Reload and try again. The page has read the latest prizes: check them, then save again.",
    );
  });

  it("given a refusal with no words > then a plain fallback", () => {
    expect(rankPrizesSaveError({ status: 400, data: {} }, false)).toBe(
      "Prizes were not saved. Nothing changed. Could not save the prizes. Please try again.",
    );
  });
});

describe("rank prizes > review round 3 (#4252)", () => {
  it("L-3 given exactly 1,000,000 > then it is taken, as the server takes it; a satang more is refused", () => {
    expect(parsePrize("1000000")).toEqual({ amount: 1_000_000 });
    expect(parsePrize("1,000,000.00")).toEqual({ amount: 1_000_000 });
    expect(parsePrize("1000000.01")).toEqual({
      error: "The prize can be at most 1,000,000.00 THB.",
    });
  });

  it("L-3 given a saved delay of 0 days > then at least 1 day, as the classic editor reads it", () => {
    const zero = {
      ...FIXTURE_QUEST_BEFORE,
      reward_distribution_delay_days: 0,
    };
    expect(distributionFromQuest(zero)).toEqual({
      mode: "after_days",
      delayDays: 1,
    });
    expect(payoutSummary(zero, distributionFromQuest(zero)).when).toBe(
      "1 day after the quest ends",
    );
  });

  it("M-1 given a quest > then the panel's quest line says when it starts or started (board 1B)", () => {
    expect(questStartLine(FIXTURE_QUEST_BEFORE, FIXTURE_NOW_MS)).toBe(
      "GGQ December 2026 · starts 01/12/2026.",
    );
    expect(questStartLine(FIXTURE_QUEST_RUNNING, FIXTURE_NOW_MS)).toBe(
      "GGQ November 2026 · started 01/11/2026.",
    );
    expect(
      questStartLine(
        { ...FIXTURE_QUEST_BEFORE, start_date: "not a date" },
        FIXTURE_NOW_MS,
      ),
    ).toBe("GGQ December 2026.");
  });

  it("M-1 given a quest with no name > then plain words stand in for it", () => {
    expect(questTitle(FIXTURE_QUEST_BEFORE)).toBe("GGQ December 2026");
    expect(questTitle({ ...FIXTURE_QUEST_BEFORE, name: "  " })).toBe(
      "This quest",
    );
  });

  it("L-1 given a refusal for a quest no longer on screen > then the words name that quest", () => {
    expect(
      rankPrizesSaveError(
        { status: 404, data: { message: "Quest not found" } },
        false,
        "GGQ December 2026",
      ),
    ).toBe(
      "Prizes in GGQ December 2026 were not saved. Nothing changed. Quest not found",
    );
  });
});

describe("rank prizes > review round 5 (#4252)", () => {
  const TIMEOUT = new Error(
    "Request timed out. The server may still be processing the upload — try again or check API connectivity.",
  );
  const UNKNOWN_NEXT =
    "The page reads the saved prizes again: check them before you try again.";

  it("M-2 given a 4xx answer, or a refusal code with no status > then the server refused and nothing changed", () => {
    expect(
      saveWasRefused({ status: 400, data: { message: "Bad prize" } }),
    ).toBe(true);
    expect(saveWasRefused({ status: 409, data: {} })).toBe(true);
    // A raw AxiosError keeps the status under `response`.
    expect(saveWasRefused({ response: { status: 403, data: {} } })).toBe(true);
    // Nest's body names its own status.
    expect(saveWasRefused({ data: { statusCode: 422, message: "No" } })).toBe(
      true,
    );
    expect(
      saveWasRefused({ data: { code: "QUEST_CONFIG_REVISION_CONFLICT" } }),
    ).toBe(true);
  });

  it("M-2 given no answer, a timeout or a 5xx > then the outcome is unknown, never 'nothing changed'", () => {
    expect(saveWasRefused(TIMEOUT)).toBe(false);
    expect(
      saveWasRefused(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      ),
    ).toBe(false);
    expect(
      saveWasRefused({
        status: 500,
        data: { statusCode: 500, message: "Internal server error" },
      }),
    ).toBe(false);
    expect(saveWasRefused({ status: 502, data: "Bad gateway" })).toBe(false);
    // A 5xx is unknown even when its body carries a refusal code.
    expect(
      saveWasRefused({
        status: 500,
        data: { code: "QUEST_CONFIG_REVISION_CONFLICT" },
      }),
    ).toBe(false);
    expect(saveWasRefused({ data: { message: "No status" } })).toBe(false);
    expect(saveWasRefused(undefined)).toBe(false);
  });

  it("M-2 given an unknown outcome > then the words say the prizes may have saved and to check them first", () => {
    expect(rankPrizesSaveError(TIMEOUT, false)).toBe(
      `Prizes may have been saved: no clear answer came back. ${TIMEOUT.message} ${UNKNOWN_NEXT}`,
    );
    expect(
      rankPrizesSaveError(
        {
          status: 500,
          data: { statusCode: 500, message: "Internal server error" },
        },
        false,
      ),
    ).toBe(
      `Prizes may have been saved: no clear answer came back. Internal server error ${UNKNOWN_NEXT}`,
    );
    expect(rankPrizesSaveError({ status: 504 }, false)).toBe(
      `Prizes may have been saved: no clear answer came back. ${UNKNOWN_NEXT}`,
    );
    expect(rankPrizesSaveError(TIMEOUT, false, "GGQ December 2026")).toBe(
      `Prizes in GGQ December 2026 may have been saved: no clear answer came back. ${TIMEOUT.message} ${UNKNOWN_NEXT}`,
    );
  });

  it("L-2 given a viewer > then frozen prizes say why, without a way out they cannot take", () => {
    expect(frozenWords("QUEST_REVISION_PUBLISHED", true, false)).toBe(
      "These prizes are frozen: this quest is a published revision.",
    );
    expect(frozenWords("QUEST_HAS_EFFECTS", false, false)).toBe(
      "These prizes are frozen: points or payouts are already recorded for this quest.",
    );
  });

  it("L-4 (D1) given prizes with sub-satang parts > then each is cut to whole satang before the pool adds them", () => {
    // Added as floats first, the pool would read 201.11 THB.
    expect(
      poolWords([
        { rank: 1, reward: 100.555, currency: "THB" },
        { rank: 2, reward: 100.555, currency: "THB" },
      ]),
    ).toBe("201.10 THB");
  });

  it("L-4 (D3) given a quest with no saved config revision > then the save expects revision 0", () => {
    const payload = rankPrizesSavePayload({
      quest: { ...FIXTURE_QUEST_BEFORE, config_revision: undefined },
      prizes: FIXTURE_PRIZES,
      distribution: { mode: "after_days", delayDays: 7 },
      acknowledgeLive: false,
    });
    expect(payload.expected_config_revision).toBe(0);
  });

  it("L-4 (D7) given a ladder with a gap > then a new rank goes after the highest, never onto a saved rank", () => {
    const gapped = [
      { rank: 1, reward: 100, currency: "THB" },
      { rank: 3, reward: 50, currency: "THB" },
    ];
    expect(withAddedRank(gapped, 25)).toEqual([
      ...gapped,
      { rank: 4, reward: 25, currency: "THB" },
    ]);
  });
});

describe("parsePrize: the cut is made on the typed digits (Money Rule, #7489)", () => {
  it("cuts at two places on the text, whatever a float would round to", () => {
    expect(parsePrize("0.29")).toEqual({ amount: 0.29 });
    expect(parsePrize("19.99")).toEqual({ amount: 19.99 });
    expect(parsePrize("1.005")).toEqual({ amount: 1 });
    expect(parsePrize("4.355")).toEqual({ amount: 4.35 });
    expect(parsePrize("000012.349")).toEqual({ amount: 12.34 });
    expect(parsePrize("999999.9999999999999")).toEqual({ amount: 999999.99 });
    expect(parsePrize("1000000.009")).toEqual({ amount: 1_000_000 });
  });

  it("one decimal place is tenths, never hundredths (#7489 review)", () => {
    expect(parsePrize("12.5")).toEqual({ amount: 12.5 });
    expect(parsePrize("0.5")).toEqual({ amount: 0.5 });
    expect(parsePrize("1500.5", "USD")).toEqual({ amount: 1500.5 });
  });

  it("a whole part longer than any prize is over the limit, never a number", () => {
    expect(parsePrize("10000000")).toEqual({
      error: "The prize can be at most 1,000,000.00 THB.",
    });
    expect(parsePrize("0000001000000")).toEqual({ amount: 1_000_000 });
  });
});
