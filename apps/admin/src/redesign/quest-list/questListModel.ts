import {
  filterQuestList,
  paginateQuestList,
  questListName,
  type QuestListStatusFilter,
} from "@/components/quest/questListFilter";
import {
  questHasReferralPurchaseTask,
  questWinnerGate,
  type QuestWinnerGateState,
} from "@/components/quest/questWinnerGate";
import { deriveQuestStatus } from "@/lib/questStatus";
import type { ResponseQuestDate } from "@/types/quest";

import { formatDateTimeLine } from "../format";
import type { StatusName, StatusTone } from "../ui/statusTones";

/** UI status filter words (board 1A). */
export type QuestListStatusUi = "" | "running" | "starts_later" | "ended";

/** Kind filter: Monthly = GoGoQuest, Sponsor = sponsor quest. */
export type QuestListKindUi = "" | "monthly" | "sponsor";

export type QuestKindLabel = "Monthly" | "Sponsor";

const STATUS_TO_CLASSIC: Record<
  Exclude<QuestListStatusUi, "">,
  QuestListStatusFilter
> = {
  running: "open",
  starts_later: "scheduled",
  ended: "close",
};

export function questKindLabel(quest: ResponseQuestDate): QuestKindLabel {
  return quest.quest_type === "sponsor" ? "Sponsor" : "Monthly";
}

function questMatchesKind(
  quest: ResponseQuestDate,
  kind: QuestListKindUi,
): boolean {
  if (!kind) return true;
  if (kind === "sponsor") return quest.quest_type === "sponsor";
  return quest.quest_type !== "sponsor";
}

/** Status words on the row (kit StatusPill names). */
export function questListStatusWord(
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

export type WinnersWords =
  | { kind: "status"; status: StatusName; sub?: string }
  | { kind: "label"; label: string; tone: StatusTone; sub?: string };

/**
 * Winners column words from the board: Not started, Not final,
 * Locked until a date, Prizes sent.
 */
export function winnersWords(
  quest: ResponseQuestDate,
  nowMs: number,
): WinnersWords {
  const gate = questWinnerGate({
    startDate: quest.start_date,
    endDate: quest.end_date,
    rewardDistributionDelayDays: quest.reward_distribution_delay_days,
    rewardDistributionScheduledAt: quest.reward_distribution_scheduled_at,
    rewardStatus: quest.reward_status,
    hasReferralPurchaseTask: questHasReferralPurchaseTask(quest),
    now: new Date(nowMs),
  });
  return winnersWordsFromState(gate.state, gate.opensAt);
}

export function winnersWordsFromState(
  state: QuestWinnerGateState,
  opensAt: Date | null,
): WinnersWords {
  switch (state) {
    case "not_started":
      return { kind: "label", label: "Not started", tone: "neutral" };
    case "running":
      return { kind: "status", status: "Not final" };
    case "settling":
      return {
        kind: "status",
        status: "Locked",
        sub: opensAt ? `until ${formatDateTimeLine(opensAt)}` : undefined,
      };
    case "paid":
      return { kind: "status", status: "Prizes sent" };
    case "final":
      return { kind: "label", label: "Ready", tone: "positive" };
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

export function enabledTaskCount(quest: ResponseQuestDate): number {
  const tasks = quest.tasks;
  if (!tasks?.length) return 0;
  return tasks.filter((task) => task.enabled !== false).length;
}

export function filterQuestListRows(
  quests: readonly ResponseQuestDate[],
  input: {
    search: string;
    status: QuestListStatusUi;
    kind: QuestListKindUi;
    nowMs: number;
  },
): ResponseQuestDate[] {
  const classicStatus: QuestListStatusFilter = input.status
    ? STATUS_TO_CLASSIC[input.status]
    : "";
  const byStatus = filterQuestList(
    quests,
    input.search,
    classicStatus,
    new Date(input.nowMs),
  );
  return byStatus.filter((quest) => questMatchesKind(quest, input.kind));
}

export { paginateQuestList, questListName };

/**
 * A quest's card heading below 768px (#5707): its name and its start, as the
 * Runs column shows it, so two quests with one name read apart. It also
 * names the card's action group and More details.
 */
export function questCardTitle(quest: ResponseQuestDate): string {
  return `Quest ${questListName(quest)}, starts ${formatDateTimeLine(quest.start_date)}`;
}

export const QUEST_LIST_STATUS_OPTIONS: readonly {
  value: QuestListStatusUi;
  label: string;
}[] = [
  { value: "", label: "All" },
  { value: "running", label: "Running" },
  { value: "starts_later", label: "Starts later" },
  { value: "ended", label: "Ended" },
];

export const QUEST_LIST_KIND_OPTIONS: readonly {
  value: QuestListKindUi;
  label: string;
}[] = [
  { value: "", label: "All" },
  { value: "monthly", label: "Monthly" },
  { value: "sponsor", label: "Sponsor" },
];
