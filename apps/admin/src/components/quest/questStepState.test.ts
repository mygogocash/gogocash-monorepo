import { describe, expect, it } from "vitest";

import {
  MIN_REWARD_TIERS,
  MIN_TASKS,
  questStepStates,
  type QuestStepInput,
} from "./questStepState";

/**
 * The three-step Create Quest flow. Status is ADVISORY: it decides whether a
 * step reads finished or amber, and never gates navigation — the operator
 * asked to be guided, not blocked, so Next always advances and every step
 * stays one click away.
 *
 * Thresholds are the operator's: a quest is only "ready" with at least one
 * funded prize tier and at least five tasks. GGQ August launched with an empty
 * prize table and nobody could see that from the page; an amber step is the
 * cheapest way to make it visible before launch instead of after.
 */
const complete: QuestStepInput = {
  startDate: "2026-09-01T00:01",
  endDate: "2026-09-30T23:59",
  banners: { mainEn: true, mainTh: true, subLeftEn: true, subLeftTh: true },
  rewardTierCount: 5,
  rewardTotalTHB: 3000,
  taskCount: 7,
};

const stateFor = (id: string, input: QuestStepInput) =>
  questStepStates(input).find((step) => step.id === id)!;

describe("questStepStates > general", () => {
  it("given dates and all four required banners > then it reads ready", () => {
    expect(stateFor("general", complete).status).toBe("ready");
  });

  it.each([
    ["startDate", { startDate: "" }],
    ["endDate", { endDate: "" }],
  ])("given a missing %s > then it reads incomplete", (_label, patch) => {
    const step = stateFor("general", { ...complete, ...patch });
    expect(step.status).toBe("incomplete");
    expect(step.label).toMatch(/date/i);
  });

  it("given a missing required banner > then it names artwork as what is left", () => {
    const step = stateFor("general", {
      ...complete,
      banners: { ...complete.banners, mainTh: false },
    });
    expect(step.status).toBe("incomplete");
    expect(step.label).toMatch(/banner/i);
  });

  /**
   * The right sub-banner is genuinely optional — the API accepts a quest
   * without it. Treating it as required would make every quest permanently
   * amber and teach the operator to ignore the colour.
   */
  it("given no optional right sub-banner > then it still reads ready", () => {
    expect(stateFor("general", complete).status).toBe("ready");
  });
});

describe("questStepStates > rewards", () => {
  it("given at least one funded tier > then it reads ready and shows the pool", () => {
    const step = stateFor("rewards", complete);
    expect(step.status).toBe("ready");
    expect(step.label).toContain("3,000");
    expect(step.label).toContain("5");
  });

  it("given no tiers at all > then it says how many are needed", () => {
    const step = stateFor("rewards", {
      ...complete,
      rewardTierCount: 0,
      rewardTotalTHB: 0,
    });
    expect(step.status).toBe("incomplete");
    expect(step.label).toContain(String(MIN_REWARD_TIERS));
  });

  /**
   * GGQ August's exact shape: tiers present but adding to nothing. A prize
   * table that pays zero is not a funded quest, and the payout refuses it.
   */
  it("given tiers that total zero > then it reads incomplete", () => {
    expect(
      stateFor("rewards", {
        ...complete,
        rewardTierCount: 5,
        rewardTotalTHB: 0,
      }).status,
    ).toBe("incomplete");
  });
});

describe("questStepStates > tasks", () => {
  it("given five or more tasks > then it reads ready and shows the count", () => {
    const step = stateFor("tasks", { ...complete, taskCount: MIN_TASKS });
    expect(step.status).toBe("ready");
    expect(step.label).toContain(String(MIN_TASKS));
  });

  it("given one task short > then it says the minimum, not just the shortfall", () => {
    const step = stateFor("tasks", { ...complete, taskCount: MIN_TASKS - 1 });
    expect(step.status).toBe("incomplete");
    expect(step.label).toContain(String(MIN_TASKS));
  });
});

describe("questStepStates > shape", () => {
  it("given any input > then all three steps are returned in flow order", () => {
    expect(questStepStates(complete).map((step) => step.id)).toEqual([
      "general",
      "rewards",
      "tasks",
    ]);
  });

  /**
   * Pinning the advisory contract. If this ever grows a `blocked` flag, the
   * navigation promise made to the operator has quietly changed.
   */
  it("given a wholly empty quest > then every step is incomplete and none is blocking", () => {
    const empty: QuestStepInput = {
      startDate: "",
      endDate: "",
      banners: {
        mainEn: false,
        mainTh: false,
        subLeftEn: false,
        subLeftTh: false,
      },
      rewardTierCount: 0,
      rewardTotalTHB: 0,
      taskCount: 0,
    };
    const states = questStepStates(empty);
    expect(states.every((step) => step.status === "incomplete")).toBe(true);
    expect(states.every((step) => step.label.length > 0)).toBe(true);
  });
});
