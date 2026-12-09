import { describe, expect, it } from "vitest";

import type { ResponseQuestDate } from "@/types/quest";

import { defaultQuestTaskWording } from "@/lib/questTaskWording";

import {
  changeTaskType,
  customerWords,
  eligibilityChanged,
  onlyTaskKeysMoved,
  tasksChanged,
  tasksFromQuest,
  tasksLocks,
  tasksOutcome,
  tasksProblems,
  tasksSaveInput,
  tasksSavedWords,
  withLatestTaskKeys,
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
  it("tells a move of only the task keys from a change to a task (#7485 review)", () => {
    const base = quest();
    const rekeyed = quest({
      config_revision: 5,
      tasks: [{ ...base.tasks![0], task_key: "k1-r5" }],
    });
    expect(onlyTaskKeysMoved(base, rekeyed)).toBe(true);
    expect(
      onlyTaskKeysMoved(
        base,
        quest({ tasks: [{ ...base.tasks![0], task_key: "k1-r5", points: 9 }] }),
      ),
    ).toBe(false);
    expect(
      onlyTaskKeysMoved(
        base,
        quest({
          tasks: [...base.tasks!, { ...base.tasks![0], task_key: "k2" }],
        }),
      ),
    ).toBe(false);
    // The open edit takes the new key; its own changes and row id stay.
    const draft = tasksFromQuest(base);
    draft.tasks[0] = { ...draft.tasks[0]!, points: 300 };
    const carried = withLatestTaskKeys(draft, base, rekeyed);
    expect(carried.tasks[0]).toMatchObject({
      clientId: "k1",
      task_key: "k1-r5",
      points: 300,
    });
  });

  it("a re-read draft is unchanged, whatever its row ids", () => {
    const draft = tasksFromQuest(quest());
    draft.tasks = draft.tasks.map((task) => ({ ...task, clientId: "other" }));
    expect(tasksChanged(draft, quest())).toBe(false);
    draft.maxAwards = "5";
    expect(tasksChanged(draft, quest())).toBe(true);
  });

  it("given a partner key with spaces the save trims > no change; a new key is one (#7485 review)", () => {
    const stored = quest({
      tasks: [
        {
          task_key: "k1",
          task_type: "partner_action",
          points: 120,
          sort_order: 0,
          enabled: true,
          partner_key: "acme",
          action_key: "install",
          wording_en: "Install Acme",
        },
      ],
    } as never);
    const draft = tasksFromQuest(stored);
    const withKey = (action_key: string, partner_key = "acme") => ({
      ...draft,
      tasks: draft.tasks.map((task) => ({ ...task, action_key, partner_key })),
    });
    expect(tasksChanged(draft, stored)).toBe(false);
    expect(tasksChanged(withKey("install "), stored)).toBe(false);
    expect(tasksChanged(withKey("install", " acme"), stored)).toBe(false);
    expect(tasksChanged(withKey("signup"), stored)).toBe(true);
  });

  it("given a cap typed with leading zeros > the same stored cap is no change", () => {
    const stored = quest({
      reward_caps: { max_awards_per_user: 3, max_referrals_per_user: null },
    } as never);
    const draft = tasksFromQuest(stored);
    expect(tasksChanged({ ...draft, maxAwards: "003" }, stored)).toBe(false);
    expect(tasksChanged({ ...draft, maxAwards: " 3 " }, stored)).toBe(false);
    expect(tasksChanged({ ...draft, maxAwards: "30" }, stored)).toBe(true);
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

  it("given a partner action on a brand-only legacy quest > sends task_v2, which the server needs", () => {
    const draft = tasksFromQuest(quest());
    const partner = {
      ...draft,
      tasks: [changeTaskType(draft.tasks[0]!, "partner_action")],
    };
    expect(tasksSaveInput(quest(), partner, NO_OFFERS).reward_model).toBe(
      "task_v2",
    );
  });

  it("given an unclear save > compares the body it sent with what is stored, not the boxes as typed", () => {
    const base = quest();
    const draft = tasksFromQuest(base);
    const typed = {
      ...draft,
      // Typed with a leading zero; sent as the number 3.
      maxAwards: "003",
      tasks: [
        ...draft.tasks,
        // A brand task left blank: the save fills in the brand's own line.
        {
          clientId: "new-1",
          task_type: "brand_purchase" as const,
          points: 40,
          enabled: true,
          wording_en: "",
          wording_th: "",
          notes: "",
          offer: "o2",
        },
      ],
    };
    const offers = new Map([["o2", { _id: "o2", offer_name: "Shopee" }]]);
    const payload = tasksSaveInput(base, typed, offers);
    expect(payload.reward_caps.max_awards_per_user).toBe(3);
    expect(payload.tasks[1]?.wording_en).not.toBe("");
    const stored = {
      ...base,
      config_revision: 5,
      reward_caps: { max_awards_per_user: 3, max_referrals_per_user: null },
      tasks: payload.tasks.map((task, index) => ({
        ...task,
        task_key: task.task_key ?? `server-${index}`,
        sort_order: index,
      })),
    } as ResponseQuestDate;
    expect(tasksOutcome({ base, payload }, stored)).toBe("saved");
    expect(tasksOutcome({ base, payload }, base)).toBe("notSaved");
    expect(
      tasksOutcome({ base, payload }, {
        ...stored,
        reward_caps: { max_awards_per_user: 4, max_referrals_per_user: null },
      } as ResponseQuestDate),
    ).toBe("other");
    // Order counts: the same tasks the other way round are someone else's.
    expect(
      tasksOutcome({ base, payload }, {
        ...stored,
        tasks: stored.tasks!.map((task, index, all) => ({
          ...task,
          sort_order: all.length - 1 - index,
        })),
      } as ResponseQuestDate),
    ).toBe("other");
  });

  it("says how many tasks the quest has, switched-off ones included", () => {
    const one = quest({ name: "GGQ" });
    expect(tasksSavedWords(one)).toBe(
      "GGQ: tasks saved. The quest has 1 task.",
    );
    const two = quest({
      name: "GGQ",
      tasks: [
        ...(one.tasks ?? []),
        { ...one.tasks![0]!, task_key: "k2", enabled: false },
      ],
    });
    expect(tasksSavedWords(two)).toBe(
      "GGQ: tasks saved. The quest has 2 tasks, 1 of them switched off.",
    );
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
    // Both caps, each on its own field (#7485 review).
    for (const field of ["maxAwards", "maxReferrals"] as const) {
      for (const bad of ["0", "-1", "1.5", "1000001", "ten"]) {
        expect(
          tasksProblems({ ...draft, [field]: bad }, NO_OFFERS).fields.map(
            (problem) => problem.field,
          ),
          `${field} ${bad}`,
        ).toEqual([field]);
      }
      for (const good of ["", " ", "1", "1000000"]) {
        expect(
          tasksProblems({ ...draft, [field]: good }, NO_OFFERS).fields,
          `${field} ${good}`,
        ).toHaveLength(0);
      }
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

  it("previews the English line the save sends: a blank one takes the brand default, not the Thai (#7485 review)", () => {
    const shopee = {
      _id: "o2",
      offer_name: "Shopee TH",
      offer_name_display: "Shopee TH",
    };
    const offers = new Map([["o2", shopee]]);
    const task = {
      clientId: "c1",
      task_type: "brand_purchase" as const,
      points: 100,
      enabled: true,
      offer: "o2",
      wording_en: "",
      wording_th: "ช้อปที่ Shopee",
    };
    const english = defaultQuestTaskWording(shopee, "en");
    expect(english).not.toBe("");
    expect(customerWords(task, offers)).toBe(english);
    expect(customerWords({ ...task, wording_en: "Shop now" }, offers)).toBe(
      "Shop now",
    );
  });

  it("a trailing space in the wording is no change; a real edit is (#7485 review)", () => {
    const base = quest();
    const draft = tasksFromQuest(base);
    const spaced = {
      ...draft,
      tasks: draft.tasks.map((task) => ({
        ...task,
        wording_en: `${task.wording_en ?? ""} `,
      })),
    };
    expect(tasksChanged(spaced, base)).toBe(false);
    const edited = {
      ...draft,
      tasks: draft.tasks.map((task) => ({ ...task, wording_en: "Shop more" })),
    };
    expect(tasksChanged(edited, base)).toBe(true);
  });

  it("tiers ticked, then All members again > no audience change (#7485 review)", () => {
    const base = quest({ audience: { kind: "all" } });
    const draft = { ...tasksFromQuest(base), tierIds: ["gold"] };
    expect(eligibilityChanged(draft, base)).toBe(false);
    expect(tasksChanged(draft, base)).toBe(false);
    expect(
      eligibilityChanged({ ...draft, audience: "membership_tiers" }, base),
    ).toBe(true);
  });

  it("changing the type keeps points still being fixed (#7485 review)", () => {
    const task = tasksFromQuest(quest()).tasks[0];
    const next = changeTaskType(
      { ...task!, points: Number.NaN },
      "spend_target",
    );
    expect(Number.isNaN(Number(next.points))).toBe(true);
    expect(
      changeTaskType({ ...task!, points: 75 }, "spend_target").points,
    ).toBe(75);
  });
});
