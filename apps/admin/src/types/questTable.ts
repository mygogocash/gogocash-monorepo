/**
 * Task-type vocabulary of the legacy admin QuestTable UI (mock data + Quest
 * details modal). Distinct from the canonical `QuestTaskType` in
 * `@/types/quest` (`brand_purchase | friend_referral | spend_target`), which
 * drives the real quest task pipeline. This rename disambiguates the two so
 * a future importer cannot pull the legacy shape by mistake — the API-side
 * partner-program work (#1060) is adding a `partner_action` kind and the
 * two enums must stay separate.
 */
export type LegacyQuestTableTaskType = "offer" | "merchant";
export type QuestCompletionLimit = "once" | "multiple";

export interface QuestTaskCondition {
  operator: "<" | ">" | "=" | ">=" | "<=";
  metric: "sale" | "conversion";
  amount: number;
  currency: string;
}

/** Task summary for display in Quest details (no logo/file fields) */
export interface QuestTaskDisplay {
  /** Stable client id used as the React key while editing (reorder/remove). */
  id?: string;
  taskType: LegacyQuestTableTaskType;
  offerId?: string;
  merchantId?: string;
  offerName?: string;
  merchantName?: string;
  points: number;
  completionLimit: QuestCompletionLimit;
  condition: QuestTaskCondition | null;
  link: string;
}

/** Quest with optional links and tasks for details modal */
export interface QuestDetails extends Record<string, unknown> {
  id: string;
  startDate: string;
  endDate: string;
  status: string;
  rewardStatus: string;
  facebookPage: string;
  facebookPost: string;
  line: string;
  bannerEn: string;
  bannerTh: string;
  subBannerEn: string;
  subBannerTh: string;
  facebookPageLink?: string;
  facebookPostLink?: string;
  lineLink?: string;
  tasks?: QuestTaskDisplay[];
}
