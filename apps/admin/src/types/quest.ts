import type { Offer } from "@/types/api";

export type QuestTaskType =
  "brand_purchase" | "friend_referral" | "spend_target" | "partner_action";

export type QuestRewardModel = "legacy_v1" | "task_v2";

export interface QuestManagementCapabilities {
  revision_workflow_enabled: boolean;
  direct_create_enabled: boolean;
}

export type QuestAudience =
  { kind: "all" } | { kind: "membership_tiers"; tier_ids: string[] };

export interface QuestRewardCaps {
  max_awards_per_user: number | null;
  max_referrals_per_user: number | null;
}

export interface QuestTask {
  task_key: string;
  task_type: QuestTaskType;
  points: number;
  sort_order: number;
  enabled: boolean;
  offer?: string | Offer;
  offer_id?: number;
  merchant_id?: number;
  extra_point?: number;
  completion_rule?: "account_created" | "first_earning_conversion";
  spend_scope?: "any_shop_via_ggc";
  target_thb_minor?: number;
  /** Only meaningful when task_type === "partner_action". See {@link PartnerActionQuestTaskPayload}. */
  partner_key?: string;
  /** Only meaningful when task_type === "partner_action". See {@link PartnerActionQuestTaskPayload}. */
  action_key?: string;
  wording?: string;
  wording_en?: string;
  wording_th?: string;
  notes?: string;
}

interface QuestTaskPayloadBase {
  task_key?: string;
  task_type: QuestTaskType;
  points: number;
  enabled: boolean;
  wording: string;
  wording_en: string;
  wording_th: string;
  notes: string;
}

export interface BrandPurchaseQuestTaskPayload extends QuestTaskPayloadBase {
  task_type: "brand_purchase";
  offer: string;
}

export interface FriendReferralQuestTaskPayload extends QuestTaskPayloadBase {
  task_type: "friend_referral";
  completion_rule: "account_created" | "first_earning_conversion";
}

export interface SpendTargetQuestTaskPayload extends QuestTaskPayloadBase {
  task_type: "spend_target";
  spend_scope: "any_shop_via_ggc";
  target_thb_minor: number;
}

/**
 * Partner-attested action (#1060). The customer opens the partner via a
 * whitelisted deeplink; completion is minted ONLY by a partner S2S event
 * arriving at `POST /partner/v1/events`, never by the click itself. The
 * admin editor collects `partner_key` (registered `PartnerAppConfig`) and
 * `action_key` (one of that partner's `PartnerAction.action_key`s) so the
 * task engine can join client progress to that partner event source.
 */
export interface PartnerActionQuestTaskPayload extends QuestTaskPayloadBase {
  task_type: "partner_action";
  partner_key: string;
  action_key: string;
}

export type QuestTaskPayload =
  | BrandPurchaseQuestTaskPayload
  | FriendReferralQuestTaskPayload
  | SpendTargetQuestTaskPayload
  | PartnerActionQuestTaskPayload;

export interface QuestTaskConfigSavePayload {
  reward_model: QuestRewardModel;
  expected_config_revision: number;
  timezone: "Asia/Bangkok";
  audience: QuestAudience;
  reward_caps: QuestRewardCaps;
  tasks: QuestTaskPayload[];
  /** Backup brands switched off. Always sent whole, like `tasks`. */
  hidden_backup_offer_ids: string[];
}

export interface QuestTaskDeeplinkSummary {
  offer: string;
  offer_id: number;
  merchant_id: number;
  offer_name: string;
  extra_point: number;
  sort_order: number;
  wording?: string;
  tracking_link: string;
  customer_path: string;
  generated_count: number;
  latest_click: string | null;
  sample_deeplink: string;
}

export interface QuestTaskDeeplinkSummaryResponse {
  data: QuestTaskDeeplinkSummary[];
}

/** Per-task first-party click/view insights from GET /point/quest-tasks/:id/insights */
export interface QuestTaskInsightRow {
  taskKey: string;
  taskType: string | null;
  clicks: number;
  clickPeople: number;
  clickPeopleAuthed: number;
  views: number;
  viewPeople: number;
  clickThroughRatePct: number | null;
}

export interface QuestTaskInsightsTotals {
  clicks: number;
  clickPeople: number;
  clickPeopleAuthed: number;
  views: number;
  viewPeople: number;
  clickThroughRatePct: number | null;
}

export interface QuestTaskInsightsResponse {
  tasks: QuestTaskInsightRow[];
  totals: QuestTaskInsightsTotals;
}

/**
 * #2586 — GET /point/quest-tasks/:questId/referral-earnings. Mirrors
 * QuestReferralEarningsResponse in apps/api/src/quest-task-engine/
 * quest-referral-earnings.service.ts.
 */
export type QuestReferralHalfState =
  "paid" | "reversed" | "refused_cap" | "refused_no_cap" | "pending" | "none";

export interface QuestReferralEarningsFriend {
  friend_id: string;
  friend_name: string | null;
  joined: { state: QuestReferralHalfState; points: number };
  purchased: { state: QuestReferralHalfState; points: number };
}

export interface QuestReferralEarningsInviter {
  inviter_id: string;
  inviter_name: string | null;
  friends_counted: number;
  points_active: number;
  friends: QuestReferralEarningsFriend[];
}

export interface QuestReferralEarningsResponse {
  quest_id: string;
  has_referral_task: boolean;
  rules: {
    referral_v2_enabled: boolean;
    referral_v2_started_at: string | null;
    completion_rule: "account_created" | "first_earning_conversion" | null;
    points: number;
    joined_points: number;
    purchased_points: number;
    max_referrals_per_user: number | null;
  };
  totals: {
    inviters: number;
    friends_counted: number;
    points_active: number;
    friends_awaiting_phone: number | null;
  };
  inviters: QuestReferralEarningsInviter[];
  truncated: boolean;
}

export type QuestEffectiveTaskCatalogSource =
  "canonical" | "legacy_compatibility" | "none";

export type QuestEffectiveTaskSource =
  "quest_task" | "legacy_offer_fallback" | "legacy_system_rule";

export type QuestEffectiveTaskKind = QuestTaskType | "points_threshold_bonus";

export type QuestEffectiveTaskTarget =
  | { kind: "purchase"; required_purchases: 1 }
  | {
      kind: "referral";
      completion_rule: "account_created" | "first_earning_conversion";
    }
  | {
      kind: "spend_thb_minor";
      spend_scope: "any_shop_via_ggc";
      target_thb_minor: number;
    }
  | { kind: "quest_points_threshold"; threshold_points: number };

export interface QuestEffectiveTaskOffer {
  id: string;
  name: string;
  logo_uri?: string;
  href?: string;
}

export interface QuestMutationCapabilities {
  can_edit_campaign_economics: boolean;
  can_edit_task_economics: boolean;
  /**
   * Task economics may move while a campaign RUNS — the settlement fence
   * alone. Optional because a server that predates it simply omits the field,
   * and the reader must then fall back to the stricter flag.
   */
  can_edit_task_economics_live?: boolean;
  can_edit_rewards: boolean;
  /** As above, but a live change also needs `acknowledge_live_reward_change`. */
  can_edit_rewards_live?: boolean;
  can_edit_presentation: boolean;
  can_create_revision: boolean;
  freeze_reason:
    | "QUEST_ALREADY_STARTED"
    | "QUEST_HAS_EFFECTS"
    | "QUEST_REVISION_PUBLISHED"
    // The settlement fence. Present in the API since #1313; the admin union
    // omitted it, so it rendered as the raw enum string.
    | "QUEST_ECONOMICS_WINDOW_CLOSED"
    | null;
}

export interface QuestRevisionWorkflowReadiness {
  workflow_enabled: boolean;
  task_v2_enabled: boolean;
  publish_ready: boolean;
  can_create_revision: boolean;
  can_publish: boolean;
  blockers: string[];
}

/**
 * Sanitized task definition that the customer currently sees.
 *
 * This deliberately stays separate from `QuestTask`: compatibility rows can
 * come from a legacy Offer or a server-owned system rule and are not
 * necessarily persisted in `quest.tasks`.
 */
export interface QuestEffectiveTask {
  task_key: string;
  task_kind: QuestEffectiveTaskKind;
  points: number;
  sort_order: number;
  wording_en: string;
  wording_th: string;
  target?: QuestEffectiveTaskTarget;
  offer?: QuestEffectiveTaskOffer;
  source: QuestEffectiveTaskSource;
  editable_fields: string[];
}

export interface QuestEffectiveTasksResponse {
  contract_version: 1;
  quest_id: string;
  config_revision: number;
  catalog_source: QuestEffectiveTaskCatalogSource;
  stored_task_count: number;
  effective_task_count: number;
  capabilities: QuestMutationCapabilities;
  revision_workflow: QuestRevisionWorkflowReadiness;
  tasks: QuestEffectiveTask[];
}

export interface CreateQuestRevisionPayload {
  request_key: string;
  expected_campaign_revision: number;
  expected_config_revision: number;
  start_date: string;
  end_date: string;
  reason: string;
}

export interface PublishQuestRevisionPayload {
  request_key: string;
  expected_campaign_revision: number;
  expected_config_revision: number;
}

export interface QuestRevisionWarning {
  code: string;
  message: string;
}

export interface QuestRevisionResponse {
  quest: ResponseQuestDate;
  revision_workflow: QuestRevisionWorkflowReadiness;
  warnings: QuestRevisionWarning[];
  blocked_decisions: string[];
}

export interface PublishQuestRevisionResponse {
  quest: ResponseQuestDate;
  published: true;
  revision_workflow: QuestRevisionWorkflowReadiness;
}

export interface QuestReward {
  rank: number;
  reward: number;
  currency: string;
}

export interface QuestRewardPayload {
  rank: number;
  reward: number;
  currency: string;
}

export type QuestRewardDistributionMode =
  "manual" | "campaign_end" | "after_days";

export interface QuestRewardSavePayload {
  expected_config_revision: number;
  rewards: QuestRewardPayload[];
  reward_distribution_mode: QuestRewardDistributionMode;
  reward_distribution_delay_days: number;
  /**
   * Required by the API only while the campaign is running. The revision CAS
   * stops a lost update; this stops an unconsidered one — entrants are already
   * competing for these amounts and the banner artwork still shows the old ones.
   */
  acknowledge_live_reward_change?: boolean;
}

export type QuestRankPayoutStatus = "paid" | "unpaid" | "not_funded";

export interface QuestLeaderboardRow {
  rank: number;
  user_id: string;
  username: string;
  email: string;
  point: number;
  extra_point_received: number;
  extra_point_referral: number;
  point_social_reward: number;
  bonus_over_300_received: number;
  reward: number;
  currency: string;
  payout_status?: QuestRankPayoutStatus;
  payout_conversion_id?: string | null;
  payout_conversion_number?: number | null;
}

export interface QuestLeaderboardResponse {
  data_source?: "quest_range" | "latest_available";
  empty_range_end_date?: string;
  empty_range_start_date?: string;
  quest: {
    _id: string;
    start_date: Date | string;
    end_date: Date | string;
    status: string;
    reward_status?: boolean;
    reward_distribution_mode?: QuestRewardDistributionMode;
    reward_distribution_delay_days?: number;
    reward_distribution_scheduled_at?: Date | string | null;
  };
  rewards: QuestReward[];
  source_end_date?: string;
  source_start_date?: string;
  data: QuestLeaderboardRow[];
}

/**
 * A problem the API found on a quest that is ALREADY running, one entry per
 * problem. Advisory: the API blocks nothing here, because a live quest cannot
 * be un-launched — the point is that the operator finds out from the page
 * instead of from a customer.
 *
 * Absent on a server that predates the field, so a reader must treat "missing"
 * as "no warnings" rather than assuming the list is always present.
 */
export interface QuestConfigWarning {
  code:
    | "QUEST_LIVE_WITHOUT_TASKS"
    | "QUEST_LIVE_WITHOUT_REWARDS"
    | "QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING";
  message: string;
}

export interface ResponseQuestDate {
  _id: string;
  /**
   * Operator label, e.g. "GGQ August 2026". Admin only — the API keeps it out
   * of the customer payload. Absent on every quest created before the field
   * existed, so never assume it is set.
   */
  name?: string;
  revision_of?: string | { _id: string };
  revision_number?: number;
  revision_reason?: string;
  publication_status?: "draft" | "published";
  published_at?: Date | string;
  blocked_decisions?: string[];
  campaign_revision?: number;
  config_revision?: number;
  reward_model?: QuestRewardModel;
  /**
   * GoGoQuest or a sponsor quest. Absent means GoGoQuest — every quest that
   * predates the field is one.
   */
  quest_type?: "ggq" | "sponsor";
  /** One line for the customer's quest card, per language. */
  description_en?: string;
  description_th?: string;
  timezone?: "Asia/Bangkok";
  audience?: QuestAudience;
  reward_caps?: QuestRewardCaps;
  task_v2_state_frozen_at?: Date | string;
  task_v2_state_frozen_revision?: number;
  task_v2_state_frozen_reason?: "outbox" | "progress" | "award";
  status: string;
  reward_status?: boolean;
  reward_distribution_mode?: QuestRewardDistributionMode;
  reward_distribution_delay_days?: number;
  reward_distribution_scheduled_at?: Date | string | null;
  __v: number;
  createdAt: Date | string;
  end_date: Date | string;
  start_date: Date | string;
  updatedAt: Date | string;
  facebook_page: string;
  facebook_post: string;
  line: string;
  banner_en: string;
  banner_th: string;
  sub_banner_en: string;
  sub_banner_th: string;
  sub_banner_right_en?: string;
  sub_banner_right_th?: string;
  /** The quest card on the list screen. Absent falls back to the hero banner. */
  card_banner_en?: string;
  card_banner_th?: string;
  banner_asset_provenance?: QuestBannerAssetProvenance;
  tasks?: QuestTask[];
  /**
   * Backup brands this quest switches off. See `questBackupTasks.ts`: a backup
   * row is computed from the shop catalogue rather than stored in `tasks`, so
   * removing one is a suppression list rather than a delete.
   */
  hidden_backup_offer_ids?: string[];
  rewards?: QuestReward[];
  config_warnings?: QuestConfigWarning[];
}

/**
 * What the API records about a managed banner upload. Projected from the
 * quest's `banner_assets`, which is never sent to the client — the ownership
 * and object-storage fields on it stay server-side for CAS and cleanup.
 */
export interface QuestBannerAssetProvenance {
  [slotKey: string]:
    | {
        sha256?: string;
        original_name?: string;
        content_type?: string;
        uploaded_at?: Date | string;
      }
    | undefined;
}

export interface ResponseQuestCreateForm {
  start_date: string;
  end_date: string;
  facebook_page: string;
  facebook_post: string;
  line: string;
  banner_en: File | null;
  banner_th: File | null;
  sub_banner_en: File | null;
  sub_banner_th: File | null;
  sub_banner_right_en: File | null;
  sub_banner_right_th: File | null;
}
