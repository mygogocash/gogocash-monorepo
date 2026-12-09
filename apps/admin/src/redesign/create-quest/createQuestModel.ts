import {
  clearedQuestBanners,
  hasCompleteQuestBannerSet,
  type QuestCampaignBannerDraft,
} from "@/components/quest/questCampaignFormData";
import { defaultQuestName } from "@/components/quest/questDefaultName";
import { MIN_REWARD_TIERS, MIN_TASKS } from "@/components/quest/questStepState";
import type { RewardDistributionDraft } from "@/components/quest/questRewardEditor";
import { DEFAULT_REWARD_DELAY_DAYS } from "@/components/quest/questWinnerGate";
import type { TaskDraft } from "@/components/quest/questTaskEditor";
import { cryptoRandomBase36 } from "@/lib/securityPrimitives";

export type CreateQuestStepId = "about" | "tasks" | "prizes" | "launch";

export const CREATE_QUEST_STEPS: readonly {
  id: CreateQuestStepId;
  title: string;
}[] = [
  { id: "about", title: "About the quest" },
  { id: "tasks", title: "Tasks" },
  { id: "prizes", title: "Prizes" },
  { id: "launch", title: "Check and launch" },
] as const;

export type CreateQuestKind = "ggq" | "sponsor";

export type CreateQuestAudience =
  { kind: "all" } | { kind: "membership_tiers"; tier_ids: string[] };

export type CreateQuestPrize = {
  clientId: string;
  rank: number;
  reward: number;
  currency: string;
};

export type CreateQuestDraft = {
  kind: CreateQuestKind;
  name: string;
  /** Card line — Thai. */
  cardTh: string;
  /** Card line — English. */
  cardEn: string;
  /** Bangkok datetime-local values. */
  startDate: string;
  endDate: string;
  audience: CreateQuestAudience;
  facebookPage: string;
  facebookPost: string;
  line: string;
  banners: QuestCampaignBannerDraft;
  tasks: TaskDraft[];
  prizes: CreateQuestPrize[];
  distribution: RewardDistributionDraft;
};

export const CARD_LINE_MAX = 160;

export function emptyCreateQuestDraft(
  now: Date = new Date(),
): CreateQuestDraft {
  const start = defaultStartInput(now);
  return {
    kind: "ggq",
    name: defaultQuestName(start) || "",
    cardTh: "",
    cardEn: "",
    startDate: start,
    endDate: defaultEndInput(now),
    audience: { kind: "all" },
    facebookPage: "",
    facebookPost: "",
    line: "",
    banners: clearedQuestBanners(),
    tasks: [],
    prizes: [
      {
        clientId: "prize-1",
        rank: 1,
        reward: 1200,
        currency: "THB",
      },
    ],
    distribution: {
      mode: "after_days",
      delayDays: DEFAULT_REWARD_DELAY_DAYS,
    },
  };
}

/** First of next month 00:00 Bangkok-shaped datetime-local. */
function defaultStartInput(now: Date): string {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const next = new Date(Date.UTC(y, m + 1, 1, 0, 0));
  return toLocalInput(next);
}

function defaultEndInput(now: Date): string {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  // 23:59 on the last day of next month. The form reads this string as Bangkok
  // time (toLocalInput prints UTC fields as-is), so do not shift it to UTC.
  const end = new Date(Date.UTC(y, m + 2, 0, 23, 59));
  return toLocalInput(end);
}

function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

/** Keep the team name in sync with the start month while it still matches the suggestion. */
export function nameAfterStartChange(
  draft: CreateQuestDraft,
  nextStart: string,
): string {
  const previousSuggestion = defaultQuestName(draft.startDate) || "";
  const nextSuggestion = defaultQuestName(nextStart) || "";
  if (!draft.name.trim() || draft.name.trim() === previousSuggestion) {
    return nextSuggestion;
  }
  return draft.name;
}

function requiredPicturesReady(banners: QuestCampaignBannerDraft): boolean {
  return hasCompleteQuestBannerSet(banners);
}

export function missingRequiredPictureLabels(
  banners: QuestCampaignBannerDraft,
): string[] {
  const labels: string[] = [];
  if (!banners.bannerTh) labels.push("Main · Thai");
  if (!banners.bannerEn) labels.push("Main · English");
  if (!banners.subBannerTh) labels.push("Left · Thai");
  if (!banners.subBannerEn) labels.push("Left · English");
  return labels;
}

export function aboutStepReady(draft: CreateQuestDraft): boolean {
  return Boolean(
    draft.name.trim() &&
    draft.startDate.trim() &&
    draft.endDate.trim() &&
    requiredPicturesReady(draft.banners),
  );
}

export function tasksStepReady(draft: CreateQuestDraft): boolean {
  const enabled = draft.tasks.filter((task) => task.enabled !== false);
  return enabled.length >= MIN_TASKS;
}

export function prizesStepReady(draft: CreateQuestDraft): boolean {
  const funded = draft.prizes.filter(
    (prize) => Number(prize.reward) > 0 && Number(prize.rank) >= 1,
  );
  return funded.length >= MIN_REWARD_TIERS;
}

export function canLaunch(draft: CreateQuestDraft): boolean {
  return (
    aboutStepReady(draft) && tasksStepReady(draft) && prizesStepReady(draft)
  );
}

export function prizePoolThb(prizes: readonly CreateQuestPrize[]): number {
  return prizes.reduce((sum, prize) => sum + (Number(prize.reward) || 0), 0);
}

export function stepStateFor(
  stepId: CreateQuestStepId,
  current: CreateQuestStepId,
  draft: CreateQuestDraft,
): "done" | "current" | "todo" {
  const order = CREATE_QUEST_STEPS.map((step) => step.id);
  const stepIndex = order.indexOf(stepId);
  const currentIndex = order.indexOf(current);
  if (stepId === current) return "current";
  if (stepIndex < currentIndex) {
    if (stepId === "about" && aboutStepReady(draft)) return "done";
    if (stepId === "tasks" && tasksStepReady(draft)) return "done";
    if (stepId === "prizes" && prizesStepReady(draft)) return "done";
    return "done";
  }
  return "todo";
}

export function emptyBrandTask(index: number): TaskDraft {
  return {
    clientId: `task-${index}-${cryptoRandomBase36(6)}`,
    task_type: "brand_purchase",
    points: 100,
    sort_order: index,
    enabled: true,
    wording_en: "",
    wording_th: "",
    offer: "",
  };
}

export { MIN_TASKS };
