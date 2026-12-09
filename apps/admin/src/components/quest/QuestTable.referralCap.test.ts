import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  buildTaskConfigPayload,
  makeTaskConfigDraft,
  questTaskSaveErrorMessage,
  revisionBlockerLabel,
  syncReferralCapForTasks,
  validateTaskConfig,
} from "./QuestTable";
import { resolveQuestRewardModel } from "./questRewardModel";
import { questTaskErrors, type TaskDraft } from "./questTaskEditor";

/**
 * #2819 (owner decision D1): referral points are capped per inviter again.
 *
 * The API refuses to save an enabled friend referral task without a positive
 * `reward_caps.max_referrals_per_user` (QUEST_REFERRAL_CAP_REQUIRED) and
 * refuses a second enabled referral task (QUEST_REFERRAL_TASK_DUPLICATE). When
 * #2565 removed the input, every save of a quest with a referral task became
 * impossible: the form had no way to send a cap. These tests pin the input's
 * return and make the form refuse the same shapes the API refuses, before the
 * request rather than after it.
 *
 * Replaces QuestTable.referralCapRemoved.source.test.ts, which asserted the
 * opposite and whose premise (the engine ignores the cap) no longer holds.
 */

const here = dirname(fileURLToPath(import.meta.url));
const questTableSource = readFileSync(resolve(here, "QuestTable.tsx"), "utf8");
const apiPointDir = resolve(
  here,
  "..",
  "..",
  "..",
  "..",
  "api",
  "src",
  "point",
);
const pointServiceSource = readFileSync(
  resolve(apiPointDir, "point.service.ts"),
  "utf8",
);
const readinessSource = readFileSync(
  resolve(apiPointDir, "quest-revision-readiness.ts"),
  "utf8",
);

function configDraft(maxReferralsPerUser: string, maxAwardsPerUser = "") {
  return {
    ...makeTaskConfigDraft(null),
    maxAwardsPerUser,
    maxReferralsPerUser,
  };
}

function referralTask(overrides: Partial<TaskDraft> = {}): TaskDraft {
  return {
    clientId: "referral-a",
    task_type: "friend_referral",
    completion_rule: "account_created",
    points: 100,
    enabled: true,
    wording_en: "Invite a friend",
    wording_th: "",
    notes: "",
    ...overrides,
  };
}

/** The shape the shared axios client rejects with: the AxiosResponse itself (lib/axios/client.ts). */
function apiError(code: string, status: number, message = "server message") {
  return { status, data: { code, message } };
}

describe("quest task config — the referral cap is back (#2819)", () => {
  it("renders a Max referrals per user input again", () => {
    expect(questTableSource).toContain("Max referrals per user");
    expect(questTableSource).toContain('id="quest-task-max-referrals"');
  });

  it("no longer tells the operator referral points have no cap", () => {
    expect(questTableSource).not.toMatch(/referral points\s+have no cap/i);
    // Max awards per user still skips referral tasks (the engine routes them
    // to the referral cap instead), so that half of the hint stays.
    expect(questTableSource).toMatch(/does not apply to (friend )?referral/i);
  });

  describe("validateTaskConfig", () => {
    it("requires the cap when an enabled friend referral task exists", () => {
      expect(validateTaskConfig(configDraft(""), [referralTask()])).toMatch(
        /Max referrals per user/,
      );
    });

    it("accepts a positive whole number with a referral task", () => {
      expect(validateTaskConfig(configDraft("3"), [referralTask()])).toBeNull();
    });

    it.each(["0", "-1", "1.5", "abc"])(
      "refuses %s as a referral cap",
      (value) => {
        expect(
          validateTaskConfig(configDraft(value), [referralTask()]),
        ).toMatch(/Max referrals per user/);
      },
    );

    it("leaves the cap optional when the quest has no referral task", () => {
      expect(validateTaskConfig(configDraft(""), [])).toBeNull();
    });

    it("warns and names Max referrals per user when a cap remains with no friend referral task (#7323)", () => {
      expect(validateTaskConfig(configDraft("10"), [])).toMatch(
        /Max referrals per user/i,
      );
    });

    it("ignores a switched-off referral task, which pays nothing", () => {
      expect(
        validateTaskConfig(configDraft(""), [referralTask({ enabled: false })]),
      ).toBeNull();
    });

    it("still refuses a malformed optional cap without a referral task", () => {
      expect(validateTaskConfig(configDraft("0"), [])).toBe(
        "Max referrals per user must be a positive whole number or left blank.",
      );
    });

    it("explains the freeze when the quest started without a cap", () => {
      const message = validateTaskConfig(configDraft(""), [referralTask()], {
        capLocked: true,
        revisionsEnabled: true,
      });
      expect(message).toMatch(/started/i);
      expect(message).toMatch(/future revision/i);
      expect(message).toMatch(/remove/i);
    });

    it("points to a new quest, not a switched-off revision, when revisions are off (#2886)", () => {
      const message = validateTaskConfig(configDraft(""), [referralTask()], {
        capLocked: true,
        revisionsEnabled: false,
      });
      expect(message).toMatch(/create a new quest/i);
      expect(message).not.toMatch(/revision/i);
    });

    it("lets a locked quest keep saving when its stored referral task is unchanged", () => {
      // The server only refuses a locked save that adds or reprices referral
      // terms; banner and wording edits on such a quest must still go through.
      const stored = referralTask({ task_key: "referral-1" });
      expect(
        validateTaskConfig(configDraft(""), [{ ...stored }], {
          capLocked: true,
          storedTasks: [stored],
        }),
      ).toBeNull();
    });

    it("still blocks a locked quest that reprices its uncapped referral task", () => {
      const stored = referralTask({ task_key: "referral-1", points: 100 });
      expect(
        validateTaskConfig(configDraft(""), [{ ...stored, points: 200 }], {
          capLocked: true,
          storedTasks: [stored],
        }),
      ).toMatch(/started/i);
    });

    it("still blocks a locked quest that adds a new referral task", () => {
      expect(
        validateTaskConfig(
          configDraft(""),
          [referralTask({ task_key: undefined })],
          {
            capLocked: true,
            storedTasks: [],
            revisionsEnabled: true,
          },
        ),
      ).toMatch(/future revision/i);
    });

    it("does not complain about a locked cap that is already set", () => {
      expect(
        validateTaskConfig(configDraft("5"), [referralTask()], {
          capLocked: true,
        }),
      ).toBeNull();
    });
  });

  describe("one referral task per quest", () => {
    it("flags the second enabled friend referral task, not the first", () => {
      const errors = questTaskErrors([
        referralTask(),
        referralTask({ clientId: "referral-b" }),
      ]);
      expect(errors[0]).toBeNull();
      expect(errors[1]).toMatch(/only one friend referral task/i);
    });

    it("lets a switched-off referral task sit beside the live one", () => {
      expect(
        questTaskErrors([
          referralTask(),
          referralTask({ clientId: "referral-b", enabled: false }),
        ]),
      ).toEqual([null, null]);
    });
  });

  describe("API refusals read as admin copy", () => {
    it("sends a frozen-quest save to revisions only when revisions are on (#2886)", () => {
      const frozen = apiError("QUEST_TASK_CONFIG_FROZEN", 409);
      expect(questTaskSaveErrorMessage(frozen, true)).toMatch(
        /future quest revision/i,
      );
      const off = questTaskSaveErrorMessage(frozen, false);
      expect(off).toMatch(/create a new quest/i);
      expect(off).not.toMatch(/revision/i);
    });

    it("reads a frozen save from the real rejection, not the raw API message", () => {
      const message = questTaskSaveErrorMessage(
        {
          status: 409,
          data: {
            code: "QUEST_TASK_CONFIG_FROZEN",
            message: "Create a new revision with a future window.",
          },
        },
        true,
      );
      expect(message).toMatch(/Only customer wording and notes can be edited/);
      expect(message).not.toMatch(/future window/);
    });

    it("reads a revision conflict from the real rejection, not the raw API message", () => {
      const message = questTaskSaveErrorMessage({
        status: 409,
        data: {
          code: "QUEST_CONFIG_REVISION_CONFLICT",
          message: "Quest config revision is stale.",
        },
      });
      expect(message).toMatch(/changed in another session/i);
      expect(message).not.toMatch(/is stale/);
    });

    it("still reads an AxiosError-shaped rejection under response.data", () => {
      expect(
        questTaskSaveErrorMessage({
          response: {
            data: {
              code: "QUEST_REFERRAL_TASK_DUPLICATE",
              message: "server message",
            },
          },
        }),
      ).toMatch(/only one friend referral task/i);
    });

    it("maps QUEST_REFERRAL_CAP_REQUIRED to the field the admin must set", () => {
      const message = questTaskSaveErrorMessage(
        apiError("QUEST_REFERRAL_CAP_REQUIRED", 400),
      );
      expect(message).toMatch(/Max referrals per user/);
      expect(message).not.toContain("max_referrals_per_user");
    });

    it("maps QUEST_REFERRAL_TASK_DUPLICATE to one referral task per quest", () => {
      expect(
        questTaskSaveErrorMessage(
          apiError("QUEST_REFERRAL_TASK_DUPLICATE", 400),
        ),
      ).toMatch(/only one friend referral task/i);
    });

    it("labels both new publish blockers instead of printing the code", () => {
      for (const code of [
        "QUEST_REVISION_REFERRAL_CAP_REQUIRED",
        "QUEST_REVISION_REFERRAL_TASK_DUPLICATE",
      ]) {
        expect(revisionBlockerLabel(code)).not.toBe(code);
      }
      expect(
        revisionBlockerLabel("QUEST_REVISION_REFERRAL_CAP_REQUIRED"),
      ).toMatch(/Max referrals per user/);
      expect(
        revisionBlockerLabel("QUEST_REVISION_REFERRAL_TASK_DUPLICATE"),
      ).toMatch(/only one friend referral task/i);
    });

    it("maps codes the API actually sends", () => {
      // The admin mapping is keyed by string; a renamed server code would fall
      // through to the raw message silently.
      expect(pointServiceSource).toContain("'QUEST_REFERRAL_CAP_REQUIRED'");
      expect(pointServiceSource).toContain("'QUEST_REFERRAL_TASK_DUPLICATE'");
      expect(readinessSource).toContain(
        "'QUEST_REVISION_REFERRAL_CAP_REQUIRED'",
      );
      expect(readinessSource).toContain(
        "'QUEST_REVISION_REFERRAL_TASK_DUPLICATE'",
      );
    });
  });

  describe("round trip", () => {
    it("sends the typed cap as reward_caps.max_referrals_per_user", () => {
      expect(
        buildTaskConfigPayload(configDraft("4")).reward_caps
          .max_referrals_per_user,
      ).toBe(4);
    });

    it("hydrates a saved cap rather than writing it back as null", () => {
      const payload = buildTaskConfigPayload(
        makeTaskConfigDraft({
          audience: { kind: "all", tier_ids: [] },
          reward_caps: { max_awards_per_user: null, max_referrals_per_user: 5 },
        } as never),
      );
      expect(payload.reward_caps.max_referrals_per_user).toBe(5);
    });

    it("writes null only when the quest genuinely had no cap", () => {
      const payload = buildTaskConfigPayload(
        makeTaskConfigDraft({
          audience: { kind: "all", tier_ids: [] },
          reward_caps: {
            max_awards_per_user: null,
            max_referrals_per_user: null,
          },
        } as never),
      );
      expect(payload.reward_caps.max_referrals_per_user).toBeNull();
    });

    it("leaves Max awards per user independent of the referral cap", () => {
      const payload = buildTaskConfigPayload(
        makeTaskConfigDraft({
          audience: { kind: "all", tier_ids: [] },
          reward_caps: { max_awards_per_user: 3, max_referrals_per_user: null },
        } as never),
      );
      expect(payload.reward_caps.max_awards_per_user).toBe(3);
    });
  });

  describe("auto-filled referral cap cleanup (#7323)", () => {
    function brandTask(): TaskDraft {
      return {
        clientId: "brand-a",
        task_type: "brand_purchase",
        points: 100,
        enabled: true,
        wording_en: "Shop a brand",
        wording_th: "",
        notes: "",
      };
    }

    it("clears the auto-filled 10 when removing the last friend referral task so the save stays legacy_v1", () => {
      const added = syncReferralCapForTasks(
        makeTaskConfigDraft(null),
        false,
        [referralTask()],
        "friend_referral",
      );
      expect(added.draft.maxReferralsPerUser).toBe("10");
      expect(added.autoFilled).toBe(true);

      const afterRemove = syncReferralCapForTasks(
        added.draft,
        added.autoFilled,
        [brandTask()],
      );
      expect(afterRemove.draft.maxReferralsPerUser).toBe("");
      expect(afterRemove.autoFilled).toBe(false);

      const payload = buildTaskConfigPayload(afterRemove.draft);
      const rewardModel = resolveQuestRewardModel({
        questType: "ggq",
        hasAdvancedTasks: false,
        hasNarrowAudience: payload.audience.kind !== "all",
        hasRewardCaps:
          payload.reward_caps.max_awards_per_user !== null ||
          payload.reward_caps.max_referrals_per_user !== null,
        isInitialCreate: true,
      });
      expect(rewardModel).toBe("legacy_v1");
      expect(payload.reward_caps.max_referrals_per_user).toBeNull();
    });

    it("clears the auto-filled 10 when switching the task from friend referral to push on brand", () => {
      const added = syncReferralCapForTasks(
        makeTaskConfigDraft(null),
        false,
        [referralTask()],
        "friend_referral",
      );
      const afterSwitch = syncReferralCapForTasks(
        added.draft,
        added.autoFilled,
        [brandTask()],
        "brand_purchase",
      );
      expect(afterSwitch.draft.maxReferralsPerUser).toBe("");
      expect(afterSwitch.autoFilled).toBe(false);

      const payload = buildTaskConfigPayload(afterSwitch.draft);
      const rewardModel = resolveQuestRewardModel({
        questType: "ggq",
        hasAdvancedTasks: false,
        hasNarrowAudience: payload.audience.kind !== "all",
        hasRewardCaps:
          payload.reward_caps.max_awards_per_user !== null ||
          payload.reward_caps.max_referrals_per_user !== null,
        isInitialCreate: true,
      });
      expect(rewardModel).toBe("legacy_v1");
      expect(payload.reward_caps.max_referrals_per_user).toBeNull();
    });

    it("preserves an operator-typed cap while a friend referral task remains", () => {
      const manualDraft = configDraft("5");
      const synced = syncReferralCapForTasks(
        manualDraft,
        false,
        [referralTask(), brandTask()],
        "brand_purchase",
      );
      expect(synced.draft.maxReferralsPerUser).toBe("5");
      expect(synced.autoFilled).toBe(false);
    });
  });
});
