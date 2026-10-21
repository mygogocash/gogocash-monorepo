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

  it("given a pool with satang > then the whole-baht pool is cut, never rounded up (#3106)", () => {
    const step = stateFor("rewards", { ...complete, rewardTotalTHB: 2999.99 });
    expect(step.label).toContain("฿2,999");
    expect(step.label).not.toContain("3,000");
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

/**
 * The server enforces five tasks ONLY before a quest starts. Once it is
 * running the floor drops to one, because six existing quests hold fewer than
 * five and a flat rule would have made every one of them permanently
 * unsaveable. Once it has ended nothing is enforced at all.
 *
 * The rail must not claim a requirement the server does not have. A step that
 * says "needs at least 5" beside a Save that succeeds anyway is how an
 * operator learns to disbelieve the colour — which is the one thing that made
 * GGQ September's empty prize table invisible in the first place.
 */
describe("questStepStates > tasks across the quest lifecycle", () => {
  it("given a quest that has not started > then five is still the bar", () => {
    const step = stateFor("tasks", {
      ...complete,
      questStatus: "scheduled",
      taskCount: 2,
    });
    expect(step.status).toBe("incomplete");
    expect(step.label).toContain(String(MIN_TASKS));
  });

  it("given a running quest holding fewer than five > then it does not demand five", () => {
    const step = stateFor("tasks", {
      ...complete,
      questStatus: "open",
      taskCount: 2,
    });
    expect(step.status).toBe("ready");
    expect(step.label).not.toMatch(/at least 5|needs/i);
    expect(step.label).toContain("2");
  });

  it("given a running quest with no tasks at all > then it says so and stays amber", () => {
    const step = stateFor("tasks", {
      ...complete,
      questStatus: "open",
      taskCount: 0,
    });
    expect(step.status).toBe("incomplete");
    expect(step.label).toMatch(/one task/i);
  });

  it("given a quest that has ended > then nothing is demanded of it", () => {
    const step = stateFor("tasks", {
      ...complete,
      questStatus: "close",
      taskCount: 0,
    });
    expect(step.status).toBe("ready");
  });

  it("given no status at all > then it holds the pre-start bar", () => {
    // Creating a quest passes no status yet, and a quest being drafted has not
    // started. Defaulting the other way would silently drop the five-task rule
    // on the one screen it exists for.
    const step = stateFor("tasks", { ...complete, taskCount: 2 });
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
