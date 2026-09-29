import {
  normalizeQuestTaskWordingDraft,
  resolveQuestTaskWording,
} from "@/lib/questTaskWording";
import type { MembershipTier } from "@/types/adminModules";
import type { Offer, OffersQuery } from "@/types/api";
import type {
  QuestEffectiveTask,
  QuestReward,
  QuestTask,
  QuestTaskDeeplinkSummary,
  ResponseQuestDate,
} from "@/types/quest";
import { QUEST_BANNER_FIELDS } from "../questBannerFields";
import { sanitizeQuestCampaignText } from "../questCampaignFormData";
import {
  bangkokDateTimeInputToISOString,
  toBangkokDateTimeInput,
} from "../questDateTime";
import type {
  RewardDistributionDraft,
  RewardDraft,
} from "../questRewardEditor";
import type { QuestStepId } from "../questStepState";
import { type TaskDraft, normalizeQuestTaskPoints } from "../questTaskEditor";
import { DEFAULT_REWARD_DELAY_DAYS } from "../questWinnerGate";

export type CampaignDraft = {
  /** Operator label. Suggested from the start date, never forced. */
  name: string;
  /**
   * GoGoQuest or a sponsor quest. Fixed at creation on the server, so this is
   * only editable while creating — see `quest-type.ts` in the API.
   */
  questType: "ggq" | "sponsor";
  /** One line for the customer's quest card, per language. */
  descriptionEn: string;
  descriptionTh: string;
  startDate: string;
  endDate: string;
  facebookPage: string;
  facebookPost: string;
  line: string;
  bannerEn: File | null;
  bannerTh: File | null;
  subBannerEn: File | null;
  subBannerTh: File | null;
  subBannerRightEn: File | null;
  subBannerRightTh: File | null;
  /** The quest card on the list screen. Facebook cover ratio. */
  cardBannerEn: File | null;
  cardBannerTh: File | null;
};

export const QUEST_BANNERS_REQUIRED_MESSAGE =
  "Upload Banner EN, Banner TH, Sub banner EN, and Sub banner TH before creating the quest.";

export const OFFERS_QUERY: OffersQuery = {
  search: "",
  limit: 300,
  page: 1,
  country: "",
};
export const EMPTY_QUESTS: ResponseQuestDate[] = [];
export const EMPTY_OFFERS: Offer[] = [];
export const EMPTY_MEMBERSHIP_TIERS: MembershipTier[] = [];

/**
 * "general" is the campaign block (dates, banners, links) that used to sit
 * permanently above the tabs. Under the three-step editor it becomes a pane
 * like the others, so the operator meets one decision at a time.
 */
export type QuestDetailTab = "general" | "tasks" | "leaderboard" | "rewards";

/** Flow order for Go back / Next. Leaderboard is not a setup step. */
export const STEPPER_ORDER: QuestStepId[] = ["general", "rewards", "tasks"];

/** Column headers, matching the Brands table. */
export const QUEST_LIST_HEADER_CLASS =
  "px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400";

/** Banner surfaces in the order they appear to a customer. */
export const QUEST_BANNER_SURFACES = [
  ...new Set(QUEST_BANNER_FIELDS.map((field) => field.surface)),
];

export const QUEST_DETAIL_TABS: {
  key: QuestDetailTab;
  label: string;
  description: string;
}[] = [
  {
    key: "tasks",
    label: "Quest tasks",
    description: "Manage brands, points, wording, and deeplink checks.",
  },
  {
    key: "leaderboard",
    label: "Winners",
    description:
      "Who won this round, and whether that answer can be trusted yet.",
  },
  {
    key: "rewards",
    label: "Rewards",
    description: "Configure the payout amount for each winning rank.",
  },
];

function getTaskOfferId(task: QuestTask): string {
  if (!task.offer) return "";
  return typeof task.offer === "string" ? task.offer : task.offer._id;
}

export function getTaskOffer(task: QuestTask): Offer | null {
  if (!task.offer) return null;
  return typeof task.offer === "string" ? null : task.offer;
}

export function offerLabel(offer: Offer | null | undefined): string {
  if (!offer) return "Unknown brand";
  return (
    offer.offer_name_display || offer.offer_name || `Offer ${offer.offer_id}`
  );
}

export function offerLogo(offer: Offer | null | undefined): string {
  return (
    offer?.logo_circle ||
    offer?.logo_mobile ||
    offer?.logo_desktop ||
    offer?.logo ||
    ""
  );
}

export function customerTaskWording(
  task: Pick<TaskDraft, "wording" | "wording_en" | "wording_th">,
  offer: Offer | null | undefined,
  locale: "en" | "th" = "en",
) {
  return resolveQuestTaskWording(task, offer, locale);
}

export function makeCampaignDraft(
  quest?: ResponseQuestDate | null,
): CampaignDraft {
  return {
    name: quest?.name ?? "",
    questType: quest?.quest_type === "sponsor" ? "sponsor" : "ggq",
    descriptionEn: quest?.description_en ?? "",
    descriptionTh: quest?.description_th ?? "",
    startDate: toBangkokDateTimeInput(quest?.start_date),
    endDate: toBangkokDateTimeInput(quest?.end_date),
    facebookPage: sanitizeQuestCampaignText(quest?.facebook_page),
    facebookPost: sanitizeQuestCampaignText(quest?.facebook_post),
    line: sanitizeQuestCampaignText(quest?.line),
    bannerEn: null,
    bannerTh: null,
    subBannerEn: null,
    subBannerTh: null,
    subBannerRightEn: null,
    subBannerRightTh: null,
    cardBannerEn: null,
    cardBannerTh: null,
  };
}

export function makeTaskDrafts(quest?: ResponseQuestDate | null): TaskDraft[] {
  return [...(quest?.tasks ?? [])]
    .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))
    .map((task, index) => {
      const offer = getTaskOffer(task);
      const wording = normalizeQuestTaskWordingDraft(task);
      return {
        clientId: task.task_key || `${task.task_type}-${index}`,
        task_key: task.task_key,
        task_type: task.task_type ?? "brand_purchase",
        points: normalizeQuestTaskPoints(
          Number(task.points ?? task.extra_point),
          offer,
        ),
        sort_order: index,
        enabled: task.enabled !== false,
        wording_en: wording.wording_en,
        wording_th: wording.wording_th,
        notes: task.notes ?? "",
        ...(task.task_type === "friend_referral"
          ? { completion_rule: task.completion_rule ?? "account_created" }
          : {}),
        ...(task.task_type === "spend_target"
          ? {
              spend_scope: "any_shop_via_ggc" as const,
              target_thb_minor: Number(task.target_thb_minor ?? 0),
            }
          : {}),
        ...(task.task_type === "partner_action"
          ? {
              partner_key: task.partner_key ?? "",
              action_key: task.action_key ?? "",
            }
          : {}),
        ...(task.task_type === "brand_purchase" || !task.task_type
          ? {
              offer: getTaskOfferId(task),
              offer_id: Number(task.offer_id),
              merchant_id: Number(task.merchant_id),
            }
          : {}),
      };
    });
}

export function makeRewardDrafts(
  quest?: ResponseQuestDate | null,
): RewardDraft[] {
  return [...(quest?.rewards ?? [])]
    .sort((a, b) => Number(a.rank ?? 0) - Number(b.rank ?? 0))
    .map((reward, index) => ({
      clientId: `reward-${reward.rank}-${index}`,
      rank: Number(reward.rank),
      reward: Number(reward.reward),
      currency: reward.currency || "THB",
    }));
}

/*
 * A new quest defaults to paying seven days after it ends. The constant lives
 * with the winner gate now, because the same seven days decide both when the
 * money moves and when the winner list may be read as final — see
 * `questWinnerGate.ts` for why that number is the month-end rhythm rather than
 * a round number.
 */

export function makeRewardDistributionDraft(
  quest?: ResponseQuestDate | null,
): RewardDistributionDraft {
  if (!quest) {
    return {
      mode: "after_days",
      delayDays: DEFAULT_REWARD_DELAY_DAYS,
    };
  }
  const mode = quest.reward_distribution_mode ?? "campaign_end";
  return {
    mode,
    delayDays:
      mode === "after_days"
        ? Math.max(
            1,
            Number(
              quest.reward_distribution_delay_days ?? DEFAULT_REWARD_DELAY_DAYS,
            ),
          )
        : 0,
  };
}

/**
 * The payout instant, split into the date and the time an operator reads
 * separately.
 *
 * Both are derived, never entered. The server computes the instant as
 * `end_date + N days` and the time component comes from the campaign's own end
 * time — there is no field for an arbitrary one. A typed time would therefore
 * display a promise the payout cron does not keep, which on a prize is the one
 * disagreement that must never exist.
 */
export function rewardDistributionParts(
  endDateInput: string,
  distribution: RewardDistributionDraft,
): { date: string; time: string; note: string | null } {
  if (distribution.mode === "manual") {
    return { date: "—", time: "—", note: "No schedule: you distribute these." };
  }
  const endDateIso = bangkokDateTimeInputToISOString(endDateInput);
  const endTime = new Date(endDateIso).getTime();
  if (!endDateIso || Number.isNaN(endTime)) {
    return {
      date: "—",
      time: "—",
      note: "Set the campaign end date first.",
    };
  }
  const delayDays =
    distribution.mode === "after_days" ? Number(distribution.delayDays) : 0;
  const at = new Date(endTime + delayDays * 86_400_000);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(at);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    date: `${get("day")}/${get("month")}/${get("year")}`,
    time: `${get("hour")}:${get("minute")}`,
    note: null,
  };
}

export function rewardForRank(
  rewards: QuestReward[] | undefined,
  rank: number,
): QuestReward {
  return (
    rewards?.find((reward) => Number(reward.rank) === rank) ?? {
      rank,
      reward: 0,
      currency: "THB",
    }
  );
}

export function formatReward(amount: number, currency: string): string {
  return `${Number(amount || 0).toLocaleString()} ${currency || "THB"}`;
}

export function summaryForTask(
  summaries: QuestTaskDeeplinkSummary[],
  task: TaskDraft,
): QuestTaskDeeplinkSummary | undefined {
  if (task.task_type !== "brand_purchase") return undefined;
  return summaries.find(
    (s) => s.offer_id === task.offer_id && s.merchant_id === task.merchant_id,
  );
}

export function effectiveTaskLabel(task: QuestEffectiveTask): string {
  if (task.offer?.name.trim()) return task.offer.name.trim();
  if (task.source === "legacy_system_rule") {
    return task.wording_en.trim() || "Legacy bonus rule";
  }
  if (task.task_kind === "friend_referral") return "Invite a friend";
  if (
    task.task_kind === "spend_target" &&
    task.target?.kind === "spend_thb_minor"
  ) {
    const target = Number(task.target.target_thb_minor ?? 0) / 100;
    return target > 0
      ? `Spend ${target.toLocaleString()} THB through GoGoCash`
      : "Spend through GoGoCash";
  }
  return task.task_key;
}

/** Prize pool across every rank, in the currency the tiers already carry. */
export function sumRewardTotal(
  rewards: readonly { reward: number; currency: string }[],
): string {
  if (rewards.length === 0) return "—";
  const total = rewards.reduce(
    (sum, entry) => sum + Number(entry.reward ?? 0),
    0,
  );
  return `${total.toLocaleString()} ${rewards[0]?.currency ?? "THB"}`;
}

/**
 * A collision-proof id for a draft row's React key.
 *
 * Date.now() was not one: two clicks of Add task inside the same millisecond
 * produced the same key, and React responds by duplicating or dropping a row.
 * Easy to hit now that adding is a single wide button rather than a small one
 * in the panel header.
 */
export function uniqueDraftId(): string {
  return typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export type QuestTableView = "list" | "create" | "edit";
