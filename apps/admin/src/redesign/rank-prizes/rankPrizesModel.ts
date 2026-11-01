/**
 * Page 62 · Rank prizes (#4252): the rules the page draws and the body a save
 * sends. Boards live on the private canvas; the ticket writes them out.
 *
 * A save sends exactly what the classic rewards editor sends
 * (`buildQuestRewardSavePayload` in `components/quest/questRewardEditor.ts`):
 * the whole prize list, how prizes are paid, the config revision the page
 * read, and `acknowledge_live_reward_change` only after the admin agreed in
 * the ask-first dialog. The server stays the authority on locks
 * (`savedRewardLockViolation`); the page mirrors it so an admin never types
 * into a box the server will refuse.
 */
import { cutMoney2, sumMoneyLines } from "@gogocash/contracts";

import {
  buildQuestRewardSavePayload,
  type RewardDistributionDraft,
} from "@/components/quest/questRewardEditor";
import { lockedRewardRanks } from "@/components/quest/questRewardLock";
import { DEFAULT_REWARD_DELAY_DAYS } from "@/components/quest/questWinnerGate";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { deriveQuestStatus, type QuestStatus } from "@/lib/questStatus";
import type {
  QuestMutationCapabilities,
  QuestReward,
  QuestRewardSavePayload,
  ResponseQuestDate,
} from "@/types/quest";

import { EMPTY_VALUE, formatMoney } from "../format";

/** Decision 1 (27 Oct): no currency box; prizes use the country's money. */
const PRIZE_CURRENCY = "THB";
/** The server takes prize places 1 to 100 ("Prize place must be between 1 and 100."). */
export const MAX_RANK = 100;
const MAX_PRIZE = 1_000_000;
const MAX_DELAY_DAYS = 365;
const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Before the start, while it runs, or after its earning window closed. */
export type RankPrizesStage = "before" | "running" | "ended";

export function sortedPrizes(
  rewards: readonly QuestReward[] | null | undefined,
): QuestReward[] {
  return [...(rewards ?? [])].sort((a, b) => Number(a.rank) - Number(b.rank));
}

/**
 * A new rank always goes after the highest one. Inserting in the middle would
 * renumber every rank after it, which the server refuses once the quest runs.
 */
export function nextRank(prizes: readonly QuestReward[]): number {
  let highest = 0;
  for (const prize of prizes) {
    const rank = Number(prize.rank);
    if (Number.isFinite(rank) && rank > highest) highest = rank;
  }
  return highest + 1;
}

/** The pool: each prize cut to 2 decimals, added in whole satang. */
export function prizePool(prizes: readonly QuestReward[]): number {
  return sumMoneyLines(prizes.map((prize) => Number(prize.reward)));
}

/** `1,290.00 THB`, cut to 2 decimals, never rounded. */
export function prizeWords(amount: number): string {
  return formatMoney(cutMoney2(amount).toFixed(2), PRIZE_CURRENCY);
}

/** A typed prize in THB, cut to 2 decimals; commas and spaces are ignored. */
export function parsePrize(
  text: string,
): { amount: number } | { error: string } {
  const clean = text.replace(/[\s,]/g, "");
  if (!clean) return { error: "Type the prize in THB." };
  if (!/^\d+(?:\.\d+)?$/.test(clean)) {
    return { error: "The prize must be a number, 0 or more." };
  }
  const amount = cutMoney2(Number(clean));
  if (amount > MAX_PRIZE) {
    return { error: "The prize can be at most 1,000,000.00 THB." };
  }
  return { amount };
}

/**
 * Every saved prize travels exactly as stored, with its own currency: the
 * server compares saved prizes exactly and refuses any change once the quest
 * runs, so a re-cut or re-labelled saved amount would read as a change.
 */
export function withAddedRank(
  prizes: readonly QuestReward[],
  amount: number,
): QuestReward[] {
  return [
    ...prizes,
    { rank: nextRank(prizes), reward: amount, currency: PRIZE_CURRENCY },
  ];
}

export function withPrize(
  prizes: readonly QuestReward[],
  rank: number,
  amount: number,
): QuestReward[] {
  return prizes.map((prize) =>
    prize.rank === rank
      ? { rank, reward: amount, currency: PRIZE_CURRENCY }
      : prize,
  );
}

export function withoutRank(
  prizes: readonly QuestReward[],
  rank: number,
): QuestReward[] {
  return prizes.filter((prize) => prize.rank !== rank);
}

/**
 * How a saved quest pays, as the classic editor reads it
 * (`makeRewardDistributionDraft`): no mode means "when the quest ends"; a
 * delay is at least 1 day and 7 when none was saved.
 */
export function distributionFromQuest(
  quest: ResponseQuestDate,
): RewardDistributionDraft {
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

export function parseDelayDays(
  text: string,
): { days: number } | { error: string } {
  const clean = text.trim();
  const days = Number(clean);
  if (
    !/^\d+$/.test(clean) ||
    !Number.isSafeInteger(days) ||
    days < 1 ||
    days > MAX_DELAY_DAYS
  ) {
    return {
      error: "Days after the end must be a whole number from 1 to 365.",
    };
  }
  return { days };
}

/**
 * When the prizes are paid: 09:00 Bangkok on the Bangkok day `delayDays` after
 * the day the quest ended, the same moment the winners gate opens
 * (`questWinnerGate.ts`, #3370). An end at exactly Bangkok midnight belongs to
 * the day before. Paid when the quest ends is the end itself; paid by hand has
 * no time.
 */
export function payoutAt(
  endDate: Date | string,
  distribution: RewardDistributionDraft,
): Date | null {
  if (distribution.mode === "manual") return null;
  const end = new Date(endDate).getTime();
  if (!Number.isFinite(end)) return null;
  const days =
    distribution.mode === "after_days" ? Number(distribution.delayDays) : 0;
  if (!Number.isFinite(days) || days <= 0) return new Date(end);
  const endBangkok = new Date(end - 1 + BANGKOK_UTC_OFFSET_MS);
  return new Date(
    Date.UTC(
      endBangkok.getUTCFullYear(),
      endBangkok.getUTCMonth(),
      endBangkok.getUTCDate() + days,
      2,
      0,
      0,
      0,
    ),
  );
}

const BANGKOK_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** `dd/mm/yyyy · hh:mm` on the Bangkok clock, whatever the viewer's zone. */
function bangkokLine(at: Date): string {
  const parts = BANGKOK_PARTS.formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} · ${get("hour")}:${get("minute")}`;
}

function bangkokDate(value: Date | string): string {
  const at = new Date(value);
  if (!Number.isFinite(at.getTime())) return EMPTY_VALUE;
  return bangkokLine(at).split(" · ")[0];
}

export type PayoutSummary = { paid: string; when: string; at: string };

export function payoutSummary(
  endDate: Date | string,
  distribution: RewardDistributionDraft,
): PayoutSummary {
  if (distribution.mode === "manual") {
    return {
      paid: "By hand",
      when: "No set day: you send the prizes",
      at: EMPTY_VALUE,
    };
  }
  const at = payoutAt(endDate, distribution);
  const days = Number(distribution.delayDays);
  return {
    paid: "By itself into wallets",
    when:
      distribution.mode === "after_days"
        ? `${days} ${days === 1 ? "day" : "days"} after the end`
        : "When the quest ends",
    at: at ? bangkokLine(at) : EMPTY_VALUE,
  };
}

const STAGE_ORDER: Record<RankPrizesStage, number> = {
  before: 0,
  running: 1,
  ended: 2,
};

const STAGE_FROM_STATUS: Record<QuestStatus, RankPrizesStage> = {
  scheduled: "before",
  open: "running",
  close: "ended",
};

/**
 * Where the quest stands for its prizes. The dates and the server's lock read
 * can disagree for a moment around the start; the stricter one wins, so the
 * page asks first rather than meet a refusal. With no lock read (a viewer, or
 * a server that predates it) the dates decide alone.
 */
export function rankPrizesStage(
  quest: ResponseQuestDate,
  capabilities: QuestMutationCapabilities | undefined,
  nowMs: number,
): RankPrizesStage {
  const byDates =
    STAGE_FROM_STATUS[
      deriveQuestStatus(quest.start_date, quest.end_date, new Date(nowMs))
    ];
  if (!capabilities) return byDates;
  const byServer: RankPrizesStage = capabilities.can_edit_rewards
    ? "before"
    : capabilities.can_edit_rewards_live
      ? "running"
      : "ended";
  return STAGE_ORDER[byServer] > STAGE_ORDER[byDates] ? byServer : byDates;
}

/**
 * The stage at the moment of a click, read from the clock then: a page left
 * open across the start still asks first.
 */
export function rankPrizesStageNow(
  quest: ResponseQuestDate,
  capabilities: QuestMutationCapabilities | undefined,
): RankPrizesStage {
  return rankPrizesStage(quest, capabilities, Date.now());
}

const STATUS_FROM_STAGE: Record<RankPrizesStage, QuestStatus> = {
  before: "scheduled",
  running: "open",
  ended: "close",
};

/** The saved ranks nobody may change or remove: all of them once it started. */
export function lockedRanks(
  quest: ResponseQuestDate,
  stage: RankPrizesStage,
): Set<number> {
  return lockedRewardRanks(quest.rewards, STATUS_FROM_STAGE[stage]);
}

export function questPickerLabel(quest: ResponseQuestDate): string {
  const name = quest.name?.trim();
  if (name) return name;
  return `Quest ${bangkokDate(quest.start_date)} to ${bangkokDate(quest.end_date)}`;
}

export function rankPrizesSavePayload({
  quest,
  prizes,
  distribution,
  acknowledgeLive,
}: {
  quest: ResponseQuestDate;
  prizes: readonly QuestReward[];
  distribution: RewardDistributionDraft;
  /** True only after the admin agreed in the ask-first dialog. */
  acknowledgeLive: boolean;
}): QuestRewardSavePayload {
  return {
    ...buildQuestRewardSavePayload(
      prizes.map((prize) => ({ ...prize, clientId: String(prize.rank) })),
      distribution,
    ),
    expected_config_revision: Number(quest.config_revision ?? 0),
    ...(acknowledgeLive ? { acknowledge_live_reward_change: true } : {}),
  };
}

function refusalCode(error: unknown): unknown {
  if (!error || typeof error !== "object") return undefined;
  const response = (error as { response?: { data?: { code?: unknown } } })
    .response;
  if (response?.data && typeof response.data === "object") {
    return response.data.code;
  }
  const data = (error as { data?: { code?: unknown } }).data;
  if (data && typeof data === "object") return data.code;
  return (error as { code?: unknown }).code;
}

/**
 * The server's words as they came. Frozen prizes add the way out, which
 * depends on the server's revision switch, as the classic editor words it
 * (`questTaskSaveErrorMessage`): a future revision while it is on, a new quest
 * while it is off.
 */
export function rankPrizesSaveError(
  error: unknown,
  revisionsEnabled: boolean,
): string {
  const words = getApiErrorMessage(
    error,
    "Could not save the prizes. Please try again.",
  );
  if (refusalCode(error) !== "QUEST_TASK_CONFIG_FROZEN") return words;
  return `${words} ${
    revisionsEnabled
      ? "To change prizes, create a future revision of this quest."
      : "To change prizes, create a new quest."
  }`;
}
