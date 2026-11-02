import type {
  QuestEffectiveTasksResponse,
  QuestMutationCapabilities,
  QuestReward,
  ResponseQuestDate,
} from "@/types/quest";

/** 1 Nov 2026, 10:00 Bangkok. */
export const FIXTURE_NOW_MS = Date.parse("2026-11-01T10:00:00+07:00");

/** The live admin on 27 Oct: five ranks, 3,000 THB in all. */
export const FIXTURE_PRIZES: QuestReward[] = [
  { rank: 1, reward: 1200, currency: "THB" },
  { rank: 2, reward: 800, currency: "THB" },
  { rank: 3, reward: 500, currency: "THB" },
  { rank: 4, reward: 300, currency: "THB" },
  { rank: 5, reward: 200, currency: "THB" },
];

const BASE_QUEST: ResponseQuestDate = {
  _id: "q_dec_2026",
  name: "GGQ December 2026",
  status: "scheduled",
  config_revision: 4,
  reward_model: "legacy_v1",
  reward_status: false,
  reward_distribution_mode: "after_days",
  reward_distribution_delay_days: 7,
  reward_distribution_scheduled_at: null,
  __v: 0,
  createdAt: "2026-10-20T03:00:00.000Z",
  updatedAt: "2026-10-28T03:00:00.000Z",
  start_date: "2026-12-01T00:00:00+07:00",
  end_date: "2026-12-31T23:59:59+07:00",
  facebook_page: "",
  facebook_post: "",
  line: "",
  banner_en: "",
  banner_th: "",
  sub_banner_en: "",
  sub_banner_th: "",
  tasks: [],
  rewards: FIXTURE_PRIZES,
};

/** Starts 1 Dec: nothing is locked yet. */
export const FIXTURE_QUEST_BEFORE: ResponseQuestDate = BASE_QUEST;

/** Runs through November: saved prizes are locked. */
export const FIXTURE_QUEST_RUNNING: ResponseQuestDate = {
  ...BASE_QUEST,
  _id: "q_nov_2026",
  name: "GGQ November 2026",
  status: "open",
  config_revision: 9,
  start_date: "2026-11-01T00:00:00+07:00",
  end_date: "2026-11-30T23:59:59+07:00",
};

/** Ended in October: prizes are settled. */
export const FIXTURE_QUEST_ENDED: ResponseQuestDate = {
  ...BASE_QUEST,
  _id: "q_oct_2026",
  name: "GGQ October 2026",
  status: "close",
  config_revision: 12,
  start_date: "2026-10-01T00:00:00+07:00",
  end_date: "2026-10-31T23:59:59+07:00",
};

export const CAPS_BEFORE: QuestMutationCapabilities = {
  can_edit_campaign_economics: true,
  can_edit_task_economics: true,
  can_edit_task_economics_live: true,
  can_edit_rewards: true,
  can_edit_rewards_live: true,
  can_edit_presentation: true,
  can_create_revision: true,
  freeze_reason: null,
};

export const CAPS_RUNNING: QuestMutationCapabilities = {
  ...CAPS_BEFORE,
  can_edit_campaign_economics: false,
  can_edit_task_economics: false,
  can_edit_rewards: false,
  freeze_reason: "QUEST_ALREADY_STARTED",
};

export const CAPS_ENDED: QuestMutationCapabilities = {
  ...CAPS_RUNNING,
  can_edit_task_economics_live: false,
  can_edit_rewards_live: false,
  freeze_reason: "QUEST_ECONOMICS_WINDOW_CLOSED",
};

export function effectiveTasks(
  questId: string,
  capabilities: QuestMutationCapabilities,
  workflowEnabled = false,
): QuestEffectiveTasksResponse {
  return {
    contract_version: 1,
    quest_id: questId,
    config_revision: 0,
    catalog_source: "canonical",
    stored_task_count: 0,
    effective_task_count: 0,
    capabilities,
    revision_workflow: {
      workflow_enabled: workflowEnabled,
      task_v2_enabled: false,
      publish_ready: false,
      can_create_revision: workflowEnabled,
      can_publish: false,
      blockers: [],
    },
    tasks: [],
  };
}
