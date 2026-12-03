import { describe, expect, it } from "vitest";

import type { ResponseQuestDate } from "@/types/quest";

import {
  changeTaskType,
  tasksChanged,
  tasksFromQuest,
  tasksLocks,
  tasksProblems,
  tasksSaveInput,
} from "./editQuestTasksModel";

function quest(over: Partial<ResponseQuestDate> = {}): ResponseQuestDate {
  return {
    _id: "q1",
    config_revision: 4,
    reward_model: "legacy_v1",
    quest_type: "ggq",
    tasks: [
      {
        task_key: "k1",
        task_type: "brand_purchase",
        points: 120,
        sort_order: 0,
        enabled: true,
        offer: "o1",
        wording_en: "Shop at Lazada",
      },
    ],
    ...over,
  } as ResponseQuestDate;
}

const NO_OFFERS = new Map();

describe("editQuestTasksModel", () => {
  it("a re-read draft is unchanged, whatever its row ids", () => {
    const draft = tasksFromQuest(quest());
    draft.tasks = draft.tasks.map((task) => ({ ...task, clientId: "other" }));
    expect(tasksChanged(draft, quest())).toBe(false);
    draft.maxAwards = "5";
    expect(tasksChanged(draft, quest())).toBe(true);
  });

  it("keeps a legacy quest legacy while it has brand tasks only", () => {
    const input = tasksSaveInput(quest(), tasksFromQuest(quest()), NO_OFFERS);
    expect(input.reward_model).toBe("legacy_v1");
    expect(input.expected_config_revision).toBe(4);
  });

  it("moves to per-quest scoring for a spend task, a cap, a tier list, or a sponsor", () => {
    const draft = tasksFromQuest(quest());
    const spend = {
      ...draft,
      tasks: [...draft.tasks, changeTaskType(draft.tasks[0]!, "spend_target")],
    };
    expect(tasksSaveInput(quest(), spend, NO_OFFERS).reward_model).toBe(
      "task_v2",
    );
    expect(
      tasksSaveInput(quest(), { ...draft, maxAwards: "3" }, NO_OFFERS)
        .reward_model,
    ).toBe("task_v2");
    expect(
      tasksSaveInput(
        quest(),
        { ...draft, audience: "membership_tiers", tierIds: ["gold"] },
        NO_OFFERS,
      ).reward_model,
    ).toBe("task_v2");
    expect(
      tasksSaveInput(quest({ quest_type: "sponsor" }), draft, NO_OFFERS)
        .reward_model,
    ).toBe("task_v2");
  });

  it("a new task type drops the old key: it is a new task to the server", () => {
    const [task] = tasksFromQuest(quest()).tasks;
    const next = changeTaskType(task!, "friend_referral");
    expect(next.task_key).toBeUndefined();
    expect(next.completion_rule).toBe("account_created");
    expect(changeTaskType(task!, "brand_purchase")).toBe(task);
  });

  it("checks caps as the API does: blank, or 1 to 1,000,000", () => {
    const draft = tasksFromQuest(quest());
    for (const bad of ["0", "-1", "1.5", "1000001", "ten"]) {
      expect(
        tasksProblems({ ...draft, maxAwards: bad }, NO_OFFERS).fields,
        bad,
      ).toHaveLength(1);
    }
    for (const good of ["", " ", "1", "1000000"]) {
      expect(
        tasksProblems({ ...draft, maxReferrals: good }, NO_OFFERS).fields,
        good,
      ).toHaveLength(0);
    }
  });

  it("locks: tasks open while running, the audience and caps only before; nothing without an answer", () => {
    expect(
      tasksLocks({
        can_edit_task_economics: false,
        can_edit_task_economics_live: true,
      } as never),
    ).toEqual({ tasks: false, eligibility: true });
    expect(tasksLocks({ can_edit_task_economics: true } as never)).toEqual({
      tasks: false,
      eligibility: false,
    });
    expect(tasksLocks(null)).toEqual({ tasks: true, eligibility: true });
  });
});
