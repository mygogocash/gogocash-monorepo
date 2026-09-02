import { describe, expect, it } from "vitest";

import { resolveQuestRewardModel } from "./questRewardModel";

/**
 * Which scoring model a quest saves with.
 *
 * This used to be an inline expression in the save handler. It moved out
 * because a sponsor quest now has a hard requirement on the answer, and a rule
 * that decides whether a quest has a leaderboard of its own should be readable
 * and tested rather than buried in a 4,000-line component.
 */
const base = {
  questType: "ggq" as const,
  hasAdvancedTasks: false,
  hasNarrowAudience: false,
  hasRewardCaps: false,
  isInitialCreate: false,
  committedRewardModel: undefined,
  campaignRewardModel: undefined,
};

describe("resolveQuestRewardModel", () => {
  it("given a sponsor quest > then it always scores per quest", () => {
    // Founder call 2026-09-02. A sponsor quest runs alongside the monthly
    // campaign; legacy scoring counts points by date with no quest attached,
    // so the two would share one leaderboard.
    expect(resolveQuestRewardModel({ ...base, questType: "sponsor" })).toBe(
      "task_v2",
    );
  });

  it("given a sponsor quest with only simple tasks > then it still scores per quest", () => {
    expect(
      resolveQuestRewardModel({
        ...base,
        questType: "sponsor",
        isInitialCreate: true,
      }),
    ).toBe("task_v2");
  });

  it("given a new GoGoQuest with only brand tasks > then it stays on the old model", () => {
    // Every quest in the catalogue is legacy_v1. Changing the default for
    // GoGoQuest would move the monthly campaign's scoring, which nobody asked
    // for.
    expect(resolveQuestRewardModel({ ...base, isInitialCreate: true })).toBe(
      "legacy_v1",
    );
  });

  it("given referral or spend-target tasks > then it needs the newer model", () => {
    expect(
      resolveQuestRewardModel({
        ...base,
        hasAdvancedTasks: true,
        isInitialCreate: true,
      }),
    ).toBe("task_v2");
  });

  it("given a narrowed audience or per-user caps > then it needs the newer model", () => {
    expect(resolveQuestRewardModel({ ...base, hasNarrowAudience: true })).toBe(
      "task_v2",
    );
    expect(resolveQuestRewardModel({ ...base, hasRewardCaps: true })).toBe(
      "task_v2",
    );
  });

  it("given an existing quest > then it keeps the model it already saved with", () => {
    expect(
      resolveQuestRewardModel({ ...base, committedRewardModel: "task_v2" }),
    ).toBe("task_v2");
    expect(
      resolveQuestRewardModel({ ...base, campaignRewardModel: "task_v2" }),
    ).toBe("task_v2");
  });

  it("given nothing known about an existing quest > then it falls back to the old model", () => {
    expect(resolveQuestRewardModel(base)).toBe("legacy_v1");
  });
});
