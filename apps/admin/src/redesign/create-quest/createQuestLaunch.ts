import {
  buildQuestCampaignFormData,
  nextQuestCampaignRequest,
  questCampaignFingerprint,
  validateQuestCreateSchedule,
  type QuestCampaignFormInput,
} from "@/components/quest/questCampaignFormData";
import { bangkokDateTimeInputToISOString } from "@/components/quest/questDateTime";
import {
  buildQuestRewardSavePayload,
  type RewardDraft,
} from "@/components/quest/questRewardEditor";
import { resolveQuestRewardModel } from "@/components/quest/questRewardModel";
import { buildQuestTaskPayloads } from "@/components/quest/questTaskEditor";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import {
  saveQuestCampaign,
  saveQuestRewards,
  saveQuestTasks,
} from "./createQuestApi";
import type { CreateQuestDraft } from "./createQuestModel";

/**
 * Build the same multipart campaign FormData the classic create posts at Launch.
 * Exported so a test can compare redesign → classic builder parity.
 */
export function buildCreateQuestCampaignFormData(
  draft: CreateQuestDraft,
  {
    requestKey = "quest-media:test",
  }: {
    requestKey?: string;
  } = {},
): FormData {
  return buildQuestCampaignFormData(toCampaignFormInput(draft, requestKey));
}

export function toCampaignFormInput(
  draft: CreateQuestDraft,
  requestKey: string,
): QuestCampaignFormInput {
  return {
    requestKey,
    campaignRevision: 0,
    configRevision: 0,
    questId: null,
    name: draft.name.trim(),
    startDate: bangkokDateTimeInputToISOString(draft.startDate),
    endDate: bangkokDateTimeInputToISOString(draft.endDate),
    questType: draft.kind,
    descriptionEn: draft.cardEn,
    descriptionTh: draft.cardTh,
    facebookPage: draft.facebookPage,
    facebookPost: draft.facebookPost,
    line: draft.line,
    ...draft.banners,
  };
}

export function validateCreateQuestForLaunch(
  draft: CreateQuestDraft,
  now: Date = new Date(),
): string | null {
  const schedule = validateQuestCreateSchedule(
    bangkokDateTimeInputToISOString(draft.startDate),
    bangkokDateTimeInputToISOString(draft.endDate),
    now,
  );
  if (schedule) return schedule;
  return null;
}

/** Classic three-stage launch: campaign → tasks → rewards. */
export async function launchCreateQuest(draft: CreateQuestDraft): Promise<{
  questId: string;
}> {
  const scheduleError = validateCreateQuestForLaunch(draft);
  if (scheduleError) throw new Error(scheduleError);

  const campaignInput = toCampaignFormInput(draft, "pending");
  const fingerprint = questCampaignFingerprint(campaignInput);
  const request = nextQuestCampaignRequest(null, fingerprint);
  const formData = buildQuestCampaignFormData({
    ...campaignInput,
    requestKey: request.requestKey,
  });

  let campaign;
  try {
    campaign = await saveQuestCampaign(formData);
  } catch (error) {
    throw new Error(getApiErrorMessage(error, "Could not create the quest"));
  }

  const taskPayloads = buildQuestTaskPayloads(draft.tasks);
  const rewardModel = resolveQuestRewardModel({
    questType: draft.kind,
    hasAdvancedTasks: draft.tasks.some(
      (task) =>
        task.task_type === "friend_referral" ||
        task.task_type === "spend_target",
    ),
    hasNarrowAudience: draft.audience.kind !== "all",
    hasRewardCaps: false,
    isInitialCreate: true,
  });

  let afterTasks;
  try {
    afterTasks = await saveQuestTasks(campaign._id, {
      reward_model: rewardModel,
      expected_config_revision: Number(campaign.config_revision ?? 0),
      timezone: "Asia/Bangkok",
      audience:
        draft.audience.kind === "membership_tiers"
          ? {
              kind: "membership_tiers",
              tier_ids: [...draft.audience.tier_ids],
            }
          : { kind: "all" },
      reward_caps: {
        max_awards_per_user: null,
        max_referrals_per_user: null,
      },
      tasks: taskPayloads,
      hidden_backup_offer_ids: [],
    });
  } catch (error) {
    throw new Error(getApiErrorMessage(error, "Could not save quest tasks"));
  }

  const rewardDrafts: RewardDraft[] = draft.prizes.map((prize) => ({
    clientId: prize.clientId,
    rank: prize.rank,
    reward: prize.reward,
    currency: prize.currency,
  }));
  const rewardsBody = buildQuestRewardSavePayload(
    rewardDrafts,
    draft.distribution,
  );

  try {
    await saveQuestRewards(campaign._id, {
      ...rewardsBody,
      expected_config_revision: Number(afterTasks.config_revision ?? 0),
    });
  } catch (error) {
    throw new Error(getApiErrorMessage(error, "Could not save quest prizes"));
  }

  return { questId: campaign._id };
}

/** FormData entries as a stable map for parity tests (files → name+size). */
export function formDataSnapshot(form: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  form.forEach((value, key) => {
    if (typeof File !== "undefined" && value instanceof File) {
      out[key] = `file:${value.name}:${value.size}:${value.type}`;
    } else {
      out[key] = String(value);
    }
  });
  return out;
}
