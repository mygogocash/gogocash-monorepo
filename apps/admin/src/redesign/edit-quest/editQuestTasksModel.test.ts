import { describe, expect, it } from "vitest";

import type {
  QuestMutationCapabilities,
  ResponseQuestDate,
} from "@/types/quest";

import { defaultQuestTaskWording } from "@/lib/questTaskWording";

import {
  changeTaskType,
  customerWords,
  eligibilityChanged,
  questStage,
  onlyTaskKeysMoved,
  tasksChanged,
  tasksFromQuest,
  tasksLocks,
  tasksOutcome,
  tasksProblems,
  tasksSaveInput,
  tasksSavedWords,
  taskTypeChoices,
  upgradesRunningQuest,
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

describe("editQuestTasksModel: CodeRabbit round on #7485", () => {
  /** Five enabled brand tasks, k1 to k5: enough for a quest not yet started. */
  function five(over: Partial<ResponseQuestDate> = {}): ResponseQuestDate {
    return quest({
      tasks: [1, 2, 3, 4, 5].map((n) => ({
        task_key: `k${n}`,
        task_type: "brand_purchase" as const,
        points: 100,
        sort_order: n - 1,
        enabled: true,
        offer: `o${n}`,
        wording_en: `Shop ${n}`,
      })),
      ...over,
    });
  }
  const offers = new Map(
    [1, 2, 3, 4, 5, 6].map((n) => [
      `o${n}`,
      { _id: `o${n}`, offer_name: `B${n}` },
    ]),
  );
  const listWords = (problems: ReturnType<typeof tasksProblems>) =>
    problems.fields
      .filter((f) => f.field === "taskCount")
      .map((f) => f.message);
  const referralWords = (problems: ReturnType<typeof tasksProblems>) =>
    problems.fields
      .filter((f) => f.field === "maxReferrals")
      .map((f) => f.message);

  it("never offers a partner action as a new type; a stored one keeps its own", () => {
    expect(taskTypeChoices("brand_purchase")).not.toContain("partner_action");
    expect(taskTypeChoices(undefined)).not.toContain("partner_action");
    expect(taskTypeChoices("partner_action")).toContain("partner_action");
    expect(taskTypeChoices("brand_purchase")).toEqual([
      "brand_purchase",
      "spend_target",
      "friend_referral",
    ]);
  });

  it("before the start, needs five switched-on tasks; switched-off ones do not count", () => {
    const base = five();
    const draft = tasksFromQuest(base);
    expect(
      listWords(tasksProblems(draft, offers, { base, started: false })),
    ).toEqual([]);
    draft.tasks[4] = { ...draft.tasks[4]!, enabled: false };
    expect(
      listWords(tasksProblems(draft, offers, { base, started: false })),
    ).toEqual([
      "A quest needs at least 5 tasks switched on before it starts. This list has 4; switched-off tasks do not count.",
    ]);
    // Without the save's context (the old caller), nothing is judged.
    expect(listWords(tasksProblems(draft, offers))).toEqual([]);
  });

  it("once running, needs only one switched-on task", () => {
    const base = five({ reward_model: "task_v2" });
    const draft = tasksFromQuest(base);
    draft.tasks = draft.tasks.slice(0, 1);
    expect(
      listWords(tasksProblems(draft, offers, { base, started: true })),
    ).toEqual([]);
    draft.tasks[0] = { ...draft.tasks[0]!, enabled: false };
    expect(
      listWords(tasksProblems(draft, offers, { base, started: true })),
    ).toEqual(["A running quest must keep at least one task switched on."]);
  });

  it("a referral task needs a referral cap before the start", () => {
    const base = five({ reward_model: "task_v2" });
    const draft = tasksFromQuest(base);
    draft.tasks[0] = changeTaskType(draft.tasks[0]!, "friend_referral");
    draft.maxReferrals = "";
    expect(
      referralWords(tasksProblems(draft, offers, { base, started: false })),
    ).toEqual([
      "A friend referral task needs a limit on how many friends each member can score. Enter 1 or more, or switch the referral task off.",
    ]);
    draft.maxReferrals = "3";
    expect(
      referralWords(tasksProblems(draft, offers, { base, started: false })),
    ).toEqual([]);
    // Switched off, it needs no cap.
    draft.maxReferrals = "";
    draft.tasks[0] = { ...draft.tasks[0]!, enabled: false };
    expect(
      referralWords(tasksProblems(draft, offers, { base, started: false })),
    ).toEqual([]);
  });

  it("before the start, a wording-only save of a stored uncapped referral task needs no cap; an economic one does", () => {
    const base = five({
      reward_model: "task_v2",
      reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
    });
    base.tasks![0] = {
      task_key: "k1",
      task_type: "friend_referral",
      points: 300,
      sort_order: 0,
      enabled: true,
      completion_rule: "account_created",
      wording_en: "Invite a friend",
    };
    const reworded = tasksFromQuest(base);
    reworded.tasks[0] = { ...reworded.tasks[0]!, wording_en: "Bring a friend" };
    expect(
      referralWords(tasksProblems(reworded, offers, { base, started: false })),
    ).toEqual([]);
    const repointed = tasksFromQuest(base);
    repointed.tasks[1] = { ...repointed.tasks[1]!, points: 150 };
    expect(
      referralWords(tasksProblems(repointed, offers, { base, started: false })),
    ).toEqual([
      "A friend referral task needs a limit on how many friends each member can score. Enter 1 or more, or switch the referral task off.",
    ]);
  });

  it("once running, an uncapped referral task stored before may stay; a new one may not", () => {
    const base = five({ reward_model: "task_v2" });
    base.tasks![0] = {
      task_key: "k1",
      task_type: "friend_referral",
      points: 300,
      sort_order: 0,
      enabled: true,
      completion_rule: "account_created",
      wording_en: "Invite a friend",
    };
    const kept = tasksFromQuest(base);
    expect(
      referralWords(tasksProblems(kept, offers, { base, started: true })),
    ).toEqual([]);
    const repriced = tasksFromQuest(base);
    repriced.tasks[0] = { ...repriced.tasks[0]!, points: 400 };
    expect(
      referralWords(tasksProblems(repriced, offers, { base, started: true })),
    ).toEqual([
      "A new or changed friend referral task needs a limit on friends per member, and the limit cannot change once the quest has started. Switch the referral task off or undo its change.",
    ]);
  });

  it("a running brand-only quest cannot take a task that needs task_v2", () => {
    const base = five({ reward_model: "legacy_v1" });
    const draft = tasksFromQuest(base);
    expect(upgradesRunningQuest({ base, started: true }, draft)).toBe(false);
    draft.tasks[1] = changeTaskType(draft.tasks[1]!, "spend_target");
    expect(upgradesRunningQuest({ base, started: true }, draft)).toBe(true);
    // Before the start the save may still move it to task_v2.
    expect(upgradesRunningQuest({ base, started: false }, draft)).toBe(false);
    expect(
      listWords(tasksProblems(draft, offers, { base, started: true })),
    ).toEqual([
      "This quest started with brand tasks only, so it cannot take a spend, referral or partner task, an audience or a cap now. Switch those tasks back to brand tasks or remove them.",
    ]);
    // A task_v2 quest takes it.
    const v2 = five({ reward_model: "task_v2" });
    const onV2 = tasksFromQuest(v2);
    onV2.tasks[1] = changeTaskType(onV2.tasks[1]!, "spend_target");
    expect(upgradesRunningQuest({ base: v2, started: true }, onV2)).toBe(false);
  });

  it("reads the stage from the quest's own dates, never from what its capabilities lock (round 3)", () => {
    const dated = quest({
      start_date: "2027-01-01T00:00:00.000Z",
      end_date: "2027-02-01T00:00:00.000Z",
    } as Partial<ResponseQuestDate>);
    const at = (iso: string) => Date.parse(iso);
    expect(questStage(dated, at("2026-12-31T23:59:59.000Z"))).toEqual({
      started: false,
      ended: false,
      modelLocked: false,
    });
    expect(questStage(dated, at("2027-01-01T00:00:00.000Z"))).toEqual({
      started: true,
      ended: false,
      modelLocked: true,
    });
    expect(questStage(dated, at("2027-02-01T00:00:01.000Z"))).toEqual({
      started: true,
      ended: true,
      modelLocked: true,
    });
  });

  describe("a page clock off from the server's (#7489 review round 5)", () => {
    const dated = quest({
      start_date: "2027-01-01T00:00:00.000Z",
      end_date: "2027-02-01T00:00:00.000Z",
    } as Partial<ResponseQuestDate>);
    const before = Date.parse("2027-01-01T00:00:00.000Z") - 60_000;
    const after = Date.parse("2027-01-01T00:00:00.000Z") + 60_000;
    const caps = (
      over: Partial<QuestMutationCapabilities>,
    ): QuestMutationCapabilities => ({
      can_edit_campaign_economics: false,
      can_edit_task_economics: false,
      can_edit_task_economics_live: true,
      can_edit_rewards: false,
      can_edit_presentation: true,
      can_create_revision: true,
      freeze_reason: null,
      ...over,
    });
    const open = caps({
      can_edit_campaign_economics: true,
      can_edit_task_economics: true,
    });

    it("the server says started, the page clock is 60 s behind > the running rules, never the five-task minimum", () => {
      const stage = questStage(
        dated,
        before,
        caps({ freeze_reason: "QUEST_ALREADY_STARTED" }),
      );
      expect(stage).toEqual({
        started: true,
        ended: false,
        modelLocked: false,
      });
      const two = tasksFromQuest(five({ reward_model: "task_v2" }));
      two.tasks = two.tasks.slice(0, 2);
      expect(
        listWords(tasksProblems(two, offers, { base: dated, ...stage })),
      ).toEqual([]);
    });

    it("the server says before, the page clock is 60 s past > nothing the server might take is blocked; the reward model stays open", () => {
      const stage = questStage(dated, after, open);
      expect(stage).toEqual({
        started: true,
        ended: false,
        modelLocked: false,
      });
      const legacy = five({ reward_model: "legacy_v1" });
      const upgraded = tasksFromQuest(legacy);
      upgraded.tasks[1] = changeTaskType(upgraded.tasks[1]!, "spend_target");
      expect(upgradesRunningQuest({ base: legacy, ...stage }, upgraded)).toBe(
        false,
      );
    });

    it("frozen for effects or a published revision > the dates alone say the stage", () => {
      for (const reason of [
        "QUEST_HAS_EFFECTS",
        "QUEST_REVISION_PUBLISHED",
      ] as const) {
        const frozen = caps({ freeze_reason: reason });
        expect(questStage(dated, before, frozen), reason).toEqual({
          started: false,
          ended: false,
          modelLocked: false,
        });
        expect(questStage(dated, after, frozen), reason).toEqual({
          started: true,
          ended: false,
          modelLocked: true,
        });
      }
      // Not read at all: the dates too.
      expect(questStage(dated, before, null).started).toBe(false);
      // The settlement window closed: started.
      expect(
        questStage(
          dated,
          before,
          caps({ freeze_reason: "QUEST_ECONOMICS_WINDOW_CLOSED" }),
        ).started,
      ).toBe(true);
    });
  });

  it("a partner action as the first task is said too, and every list problem is said, not only the first (round 5)", () => {
    const base = five({ reward_model: "task_v2" });
    base.tasks![0] = {
      task_key: "k1",
      task_type: "partner_action",
      points: 100,
      sort_order: 0,
      enabled: true,
      partner_key: "p",
      action_key: "a",
      wording_en: "Do the thing",
    } as NonNullable<ResponseQuestDate["tasks"]>[number];
    const draft = tasksFromQuest(base);
    draft.tasks[4] = { ...draft.tasks[4]!, enabled: false };
    expect(
      listWords(tasksProblems(draft, offers, { base, started: false })),
    ).toEqual([
      "Task 1 is a partner action, which the server no longer saves. Change its type or remove it. A quest needs at least 5 tasks switched on before it starts. This list has 4; switched-off tasks do not count.",
    ]);
  });

  it("an ended quest has no minimum of tasks switched on (round 3)", () => {
    const base = five({ reward_model: "task_v2" });
    const draft = tasksFromQuest(base);
    draft.tasks = draft.tasks.map((task) => ({ ...task, enabled: false }));
    expect(
      listWords(
        tasksProblems(draft, offers, { base, started: true, ended: true }),
      ),
    ).toEqual([]);
  });

  it("a stored partner action is refused by the task save, so it is said first (round 3)", () => {
    const base = five({ reward_model: "task_v2" });
    base.tasks![2] = {
      task_key: "k3",
      task_type: "partner_action",
      points: 100,
      sort_order: 2,
      enabled: false,
      partner_key: "p",
      action_key: "a",
      wording_en: "Do the thing",
    } as NonNullable<ResponseQuestDate["tasks"]>[number];
    base.tasks!.push({
      ...base.tasks![0]!,
      task_key: "k6",
      sort_order: 5,
      offer: "o6",
    });
    const draft = tasksFromQuest(base);
    expect(
      listWords(tasksProblems(draft, offers, { base, started: false })),
    ).toEqual([
      "Task 3 is a partner action, which the server no longer saves. Change its type or remove it.",
    ]);
    // Without one, nothing is said.
    draft.tasks[2] = changeTaskType(draft.tasks[2]!, "spend_target");
    expect(
      listWords(tasksProblems(draft, offers, { base, started: false })),
    ).not.toContainEqual(expect.stringContaining("partner action"));
  });

  it("a ticked tier switched off is refused on a save that changes what the quest pays, not on a wording one (round 3)", () => {
    const base = five({
      reward_model: "task_v2",
      audience: { kind: "membership_tiers", tier_ids: ["gold", "old"] },
    } as Partial<ResponseQuestDate>);
    const active = new Set(["gold"]);
    const tierWords =
      "A membership tier ticked here is switched off or gone, so the save would be refused. Untick it.";
    const audienceWords = (problems: ReturnType<typeof tasksProblems>) =>
      problems.fields
        .filter((f) => f.field === "audience")
        .map((f) => f.message);
    const reworded = tasksFromQuest(base);
    reworded.tasks[0] = { ...reworded.tasks[0]!, wording_en: "Shop now" };
    expect(
      audienceWords(
        tasksProblems(reworded, offers, {
          base,
          started: false,
          activeTierIds: active,
        }),
      ),
    ).toEqual([]);
    const repriced = tasksFromQuest(base);
    repriced.tasks[0] = { ...repriced.tasks[0]!, points: 999 };
    const context = { base, started: false, activeTierIds: active };
    expect(audienceWords(tasksProblems(repriced, offers, context))).toEqual([
      tierWords,
    ]);
    // Before the tiers are read, nothing is judged.
    expect(
      audienceWords(
        tasksProblems(repriced, offers, { ...context, activeTierIds: null }),
      ),
    ).toEqual([]);
    // With the audience locked, said on the list's line, which takes focus.
    const locked = tasksProblems(repriced, offers, {
      ...context,
      started: true,
      capsLocked: true,
    });
    expect(audienceWords(locked)).toEqual([]);
    // The boxes are locked: say what can still be done (round 5).
    expect(listWords(locked)).toEqual([
      "A membership tier this quest is open to is switched off or gone, and who can join cannot change now, so a save that changes tasks or points would be refused. Switch the tier back on in Membership tiers, or save wording only.",
    ]);
    // Every tier ticked is on: nothing to say.
    expect(
      audienceWords(
        tasksProblems(repriced, offers, {
          ...context,
          activeTierIds: new Set(["gold", "old"]),
        }),
      ),
    ).toEqual([]);
  });

  it("with the caps locked, the referral cap refusal is said on the list's line (round 3)", () => {
    const base = five({ reward_model: "task_v2" });
    const draft = tasksFromQuest(base);
    draft.tasks[0] = changeTaskType(draft.tasks[0]!, "friend_referral");
    const locked = tasksProblems(draft, offers, {
      base,
      started: true,
      capsLocked: true,
    });
    expect(referralWords(locked)).toEqual([]);
    expect(listWords(locked)).toEqual([
      "A new or changed friend referral task needs a limit on friends per member, and the limit cannot change once the quest has started. Switch the referral task off or undo its change.",
    ]);
  });

  it("an unclear save is not in a read that moved only the task keys", () => {
    const base = five();
    const draft = tasksFromQuest(base);
    draft.tasks[0] = { ...draft.tasks[0]!, points: 250 };
    const payload = tasksSaveInput(base, draft, offers);
    const rekeyed = five({
      config_revision: 5,
      tasks: base.tasks!.map((task) => ({
        ...task,
        task_key: `${task.task_key}-r5`,
      })),
    });
    expect(tasksOutcome({ base, payload }, rekeyed)).toBe("notSaved");
  });
});
