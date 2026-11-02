import { defaultQuestName } from "@/components/quest/questDefaultName";
import { deriveQuestStatus } from "@/lib/questStatus";
import type {
  QuestLeaderboardResponse,
  QuestReward,
  QuestTask,
  ResponseQuestDate,
} from "@/types/quest";
import type { AdminV2QuestLiveScoring } from "@gogocash/contracts";

import type { StatusName } from "../ui/statusTones";

const BANGKOK = "Asia/Bangkok";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** Bangkok calendar parts for a clock instant. */
function bangkokParts(nowMs: number): {
  year: number;
  month: number;
  day: number;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BANGKOK,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(new Date(nowMs));
  const num = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? NaN);
  return { year: num("year"), month: num("month"), day: num("day") };
}

export function questDisplayName(quest: ResponseQuestDate): string {
  const named = quest.name?.trim();
  if (named) return named;
  const start =
    typeof quest.start_date === "string"
      ? quest.start_date
      : new Date(quest.start_date).toISOString();
  return defaultQuestName(start) || "Untitled quest";
}

/** Status words for the home card (kit StatusPill names). */
export function questHomeStatusWord(
  quest: ResponseQuestDate,
  nowMs: number,
): StatusName {
  const derived = deriveQuestStatus(
    quest.start_date,
    quest.end_date,
    new Date(nowMs),
  );
  if (derived === "open") return "Running";
  if (derived === "scheduled") return "Starts later";
  return "Ended";
}

export function daysLeftLabel(end: Date | string, nowMs: number): string {
  const endMs = new Date(end).getTime();
  if (!Number.isFinite(endMs)) return "—";
  const msLeft = endMs - nowMs;
  if (msLeft <= 0) return "0 days left";
  const days = Math.ceil(msLeft / (24 * 60 * 60 * 1000));
  return days === 1 ? "1 day left" : `${days} days left`;
}

export function prizePoolTotal(
  rewards: readonly QuestReward[] | undefined,
): number {
  if (!rewards?.length) return 0;
  return rewards.reduce((sum, row) => sum + (Number(row.reward) || 0), 0);
}

export function prizePoolCurrency(
  rewards: readonly QuestReward[] | undefined,
): string {
  return rewards?.[0]?.currency?.trim() || "THB";
}

/** Brands that earn points: enabled brand_purchase tasks. */
export function brandsEarningPoints(
  tasks: readonly QuestTask[] | undefined,
): number {
  if (!tasks?.length) return 0;
  return tasks.filter(
    (task) => task.enabled !== false && task.task_type === "brand_purchase",
  ).length;
}

export type LeaderboardHomeStats = {
  membersWithPoints: number;
  pointsOnBoard: number;
  top5: QuestLeaderboardResponse["data"];
};

export function leaderboardHomeStats(
  board: QuestLeaderboardResponse | null | undefined,
): LeaderboardHomeStats {
  const rows = board?.data ?? [];
  const withPoints = rows.filter((row) => (row.point ?? 0) > 0);
  return {
    membersWithPoints: withPoints.length,
    pointsOnBoard: withPoints.reduce((sum, row) => sum + (row.point || 0), 0),
    top5: rows.slice(0, 5),
  };
}

/**
 * Pick the quest that covers "this month" for the home card: overlapping now.
 * Prefer publication_status published / absence of draft when several overlap.
 */
export function pickCurrentQuest(
  quests: readonly ResponseQuestDate[],
  nowMs: number,
): ResponseQuestDate | null {
  const live = quests.filter((quest) => {
    if (quest.publication_status === "draft") return false;
    const start = new Date(quest.start_date).getTime();
    const end = new Date(quest.end_date).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
    return start <= nowMs && nowMs <= end;
  });
  if (live.length === 0) return null;
  live.sort(
    (a, b) =>
      new Date(b.start_date).getTime() - new Date(a.start_date).getTime(),
  );
  return live[0] ?? null;
}

/** Quest whose Bangkok start month is the calendar month after `now`. */
export function pickNextMonthQuest(
  quests: readonly ResponseQuestDate[],
  nowMs: number,
): ResponseQuestDate | null {
  const { year, month } = bangkokParts(nowMs);
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const matches = quests.filter((quest) => {
    if (quest.publication_status === "draft") return false;
    const startMs = new Date(quest.start_date).getTime();
    if (!Number.isFinite(startMs)) return false;
    const parts = bangkokParts(startMs);
    return parts.year === nextYear && parts.month === nextMonth;
  });
  matches.sort(
    (a, b) =>
      new Date(a.start_date).getTime() - new Date(b.start_date).getTime(),
  );
  return matches[0] ?? null;
}

/** Other quests: not the current home card, still open or next. */
export function otherQuestsRunningOrNext(
  quests: readonly ResponseQuestDate[],
  currentId: string | null,
  nowMs: number,
): ResponseQuestDate[] {
  return quests
    .filter((quest) => {
      if (quest._id === currentId) return false;
      if (quest.publication_status === "draft") return false;
      const status = deriveQuestStatus(
        quest.start_date,
        quest.end_date,
        new Date(nowMs),
      );
      return status === "open" || status === "scheduled";
    })
    .sort(
      (a, b) =>
        new Date(a.start_date).getTime() - new Date(b.start_date).getTime(),
    );
}

/** From the 25th (Bangkok), warn when next month's quest is missing. */
export function shouldWarnNextMonthMissing(
  nowMs: number,
  hasNextMonthQuest: boolean,
): boolean {
  if (hasNextMonthQuest) return false;
  return bangkokParts(nowMs).day >= 25;
}

export function nextMonthName(nowMs: number): string {
  const { month } = bangkokParts(nowMs);
  const next = month === 12 ? 1 : month + 1;
  return MONTHS[next - 1]!;
}

export function isLiveScoringOn(
  scoring: AdminV2QuestLiveScoring | null | undefined,
): boolean {
  return scoring?.live === true;
}
