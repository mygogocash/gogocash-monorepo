/**
 * Page 60 · Quest tasks (#4250) view helpers. Boards live on the private
 * canvas; copy and rules are pinned here from the ticket.
 */

import type {
  QuestTask,
  QuestTaskDeeplinkSummary,
  QuestTaskInsightRow,
  QuestTaskType,
  ResponseQuestDate,
} from "@/types/quest";

import { formatDateTimeLine } from "../format";

/** Bangkok calendar day gap between two instants (UTC+7, no DST). */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Advisory floor for brand-purchase tasks on a draft or pre-start quest. */
export const MIN_BRAND_TASKS = 5;

/** Amber "No taps yet" after this many Bangkok days without a tap (D1). */
export const NO_TAPS_AFTER_DAYS = 3;

export const TASK_KIND_OPTIONS: readonly {
  value: QuestTaskType;
  label: string;
}[] = [
  { value: "brand_purchase", label: "Push on brand" },
  { value: "spend_target", label: "Reach spend amount" },
  { value: "friend_referral", label: "Friend referral" },
  { value: "partner_action", label: "Partner action" },
] as const;

export function taskKindLabel(type: QuestTaskType | null | undefined): string {
  if (!type) return "Choose a kind";
  return TASK_KIND_OPTIONS.find((row) => row.value === type)?.label ?? type;
}

export function brandTaskCount(tasks: readonly QuestTask[]): number {
  return tasks.filter(
    (task) => task.enabled !== false && task.task_type === "brand_purchase",
  ).length;
}

export function brandCountWords(count: number, min = MIN_BRAND_TASKS): string {
  if (count >= min) {
    return `${count} brands earning points`;
  }
  return `${count} brands earning points, needs at least ${min}`;
}

export function questPickerLabel(quest: ResponseQuestDate): string {
  const name = quest.name?.trim();
  return name || quest._id;
}

/** People / last-tap line for one task row. */
export type TaskTapSummary = {
  people: number | null;
  lastTapIso: string | null;
  /** Amber warning after 3 Bangkok days with no tap. */
  noTapsYet: boolean;
  lastTapWords: string;
};

function bangkokDayIndex(isoOrMs: string | number): number {
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (Number.isNaN(ms)) return Number.NaN;
  return Math.floor((ms + BANGKOK_OFFSET_MS) / MS_PER_DAY);
}

export function bangkokDaysSince(
  lastTapIso: string | null | undefined,
  nowMs: number,
): number | null {
  if (!lastTapIso) return null;
  const last = bangkokDayIndex(lastTapIso);
  const now = bangkokDayIndex(nowMs);
  if (Number.isNaN(last) || Number.isNaN(now)) return null;
  return Math.max(0, now - last);
}

export function taskTapSummary(
  task: QuestTask,
  args: {
    nowMs: number;
    insight?: QuestTaskInsightRow | null;
    deeplink?: QuestTaskDeeplinkSummary | null;
  },
): TaskTapSummary {
  const people =
    typeof args.insight?.clickPeople === "number"
      ? args.insight.clickPeople
      : null;
  // Brand tasks carry deeplink last-tap; other kinds do not get the amber
  // “No taps yet” warning (ticket job: spot a brand task nobody taps).
  const lastTapIso =
    task.task_type === "brand_purchase"
      ? (args.deeplink?.latest_click ?? null)
      : null;
  const days = bangkokDaysSince(lastTapIso, args.nowMs);
  const noTapsYet =
    task.task_type === "brand_purchase" &&
    (!lastTapIso || (days !== null && days >= NO_TAPS_AFTER_DAYS));
  return {
    people,
    lastTapIso,
    noTapsYet,
    lastTapWords: lastTapIso
      ? formatDateTimeLine(lastTapIso)
      : task.task_type === "brand_purchase"
        ? "No taps yet"
        : "—",
  };
}

export function memberFacingTitle(task: QuestTask): string {
  const th = task.wording_th?.trim();
  const en = task.wording_en?.trim() || task.wording?.trim();
  if (th && en && th !== en) return `${th} / ${en}`;
  return th || en || "Untitled task";
}

export function brandOrGoalWords(
  task: QuestTask,
  offerName?: string | null,
): string {
  switch (task.task_type) {
    case "brand_purchase":
      return offerName?.trim() || "Brand";
    case "spend_target": {
      const minor = task.target_thb_minor;
      if (typeof minor === "number" && Number.isFinite(minor)) {
        return `Spend ${(minor / 100).toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })} THB`;
      }
      return "Spend target";
    }
    case "friend_referral":
      return task.completion_rule === "first_earning_conversion"
        ? "Friend’s first earning"
        : "Friend joins";
    case "partner_action":
      return task.partner_key?.trim() || "Partner";
    default: {
      const _exhaustive: never = task.task_type;
      return _exhaustive;
    }
  }
}

export function sortedTasks(tasks: readonly QuestTask[]): QuestTask[] {
  return [...tasks].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
}

export function capsWords(quest: ResponseQuestDate): {
  awards: string;
  referrals: string;
} {
  const awards = quest.reward_caps?.max_awards_per_user;
  const referrals = quest.reward_caps?.max_referrals_per_user;
  return {
    awards:
      typeof awards === "number"
        ? `${awards} times a member can earn each task`
        : "No limit on times a member can earn each task",
    referrals:
      typeof referrals === "number"
        ? `${referrals} friends a member can invite for points`
        : "No limit on friends a member can invite for points",
  };
}
