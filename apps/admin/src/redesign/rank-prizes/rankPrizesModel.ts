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

/** Decision 1 (27 Oct): no currency box; a new prize uses the country's money. */
const PRIZE_CURRENCY = "THB";
/** The server takes prize places 1 to 100 ("Prize place must be between 1 and 100."). */
export const MAX_RANK = 100;
const MAX_PRIZE = 1_000_000;
const MAX_DELAY_DAYS = 365;
const MS_PER_DAY = 86_400_000;

/**
 * Before the start, frozen (a published revision or a frozen task state at
 * any stage before the end, or points already recorded before the start),
 * while it runs, or after its earning window closed.
 */
export type RankPrizesStage = "before" | "frozen" | "running" | "ended";

export function sortedPrizes(
  rewards: readonly QuestReward[] | null | undefined,
): QuestReward[] {
  return [...(rewards ?? [])].sort((a, b) => Number(a.rank) - Number(b.rank));
}

/**
 * The currency a prize is paid in, read the way the server stores it
 * (`normalizeQuestRewards`: trimmed, upper-cased, THB when blank). The classic
 * editor took any currency, so a saved prize is not always THB.
 */
export function prizeCurrency(currency: string | null | undefined): string {
  return (String(currency ?? "").trim() || PRIZE_CURRENCY).toUpperCase();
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

/** `1,290.00 THB`, cut to 2 decimals, never rounded, in the prize's currency. */
export function prizeWords(amount: number, currency?: string | null): string {
  return formatMoney(cutMoney2(amount).toFixed(2), prizeCurrency(currency));
}

/**
 * The pool in words. Each prize is cut to 2 decimals and added in whole
 * satang, one total per currency: `3,000.00 THB`, or `125.50 USD + 50.00 THB`
 * when saved prizes use more than one. Money in two currencies is never added
 * into one figure.
 */
export function poolWords(prizes: readonly QuestReward[]): string {
  const byCurrency = new Map<string, number[]>();
  for (const prize of prizes) {
    const currency = prizeCurrency(prize.currency);
    const lines = byCurrency.get(currency) ?? [];
    lines.push(Number(prize.reward));
    byCurrency.set(currency, lines);
  }
  if (byCurrency.size === 0) return prizeWords(0);
  return [...byCurrency]
    .map(([currency, lines]) => prizeWords(sumMoneyLines(lines), currency))
    .join(" + ");
}

/**
 * What a saved prize holds, as one value: an open edit compares it with the
 * list read again, so a prize that changed under it is never saved blind.
 */
export function savedPrizeKey(prize: QuestReward): string {
  return `${Number(prize.reward)} ${prizeCurrency(prize.currency)}`;
}

const MAX_PRIZE_MINOR = MAX_PRIZE * 100;

/**
 * Plain decimal digits ("6000.9999") as whole minor units, cut toward zero
 * at 2 places on the text itself (600099). Null when the whole part has more
 * digits than any prize allowed, so no integer here is ever inexact.
 */
function typedPrizeMinor(clean: string): number | null {
  const [rawWhole = "", fraction = ""] = clean.split(".");
  const whole = rawWhole.replace(/^0+(?=\d)/, "");
  if (whole.length > String(MAX_PRIZE).length) return null;
  const cents = fraction.slice(0, 2).padEnd(2, "0");
  return Number.parseInt(whole, 10) * 100 + Number.parseInt(cents, 10);
}

/** A typed prize, cut to 2 decimals; commas and spaces are ignored. */
export function parsePrize(
  text: string,
  currency: string = PRIZE_CURRENCY,
): { amount: number } | { error: string } {
  const unit = prizeCurrency(currency);
  const clean = text.replace(/[\s,]/g, "");
  if (!clean) return { error: `Type the prize in ${unit}.` };
  if (!/^\d+(?:\.\d+)?$/.test(clean)) {
    return { error: "The prize must be a number, 0 or more." };
  }
  // The cut is made on the typed digits, never on a float: the text becomes
  // whole minor units (satang), and only that integer becomes the amount
  // (Money Rule; #7489 review). Hundreds of digits are over the limit, never
  // a zero prize.
  const minor = typedPrizeMinor(clean);
  if (minor === null || minor > MAX_PRIZE_MINOR) {
    return { error: `The prize can be at most 1,000,000.00 ${unit}.` };
  }
  return { amount: minor / 100 };
}

/**
 * Every saved prize travels exactly as stored, with its own currency: the
 * server compares saved prizes exactly and refuses any change once the quest
 * runs, so a re-cut or re-labelled saved amount would read as a change. A new
 * rank is THB (decision 1); an edited prize keeps the currency it was saved in.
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
      ? { rank, reward: amount, currency: prize.currency || PRIZE_CURRENCY }
      : prize,
  );
}

/**
 * The list without one rank, renumbered so the ladder has no gap, as the
 * classic editor does (`renumberRewards`): removing 2nd place moves 3rd up to
 * 2nd. The payout reads prizes by rank (`leaderboard[rank - 1]`), so a gap at
 * 2 would leave second place with nothing to win, and Add a rank (which
 * appends) could never fill it again. Amounts and currencies travel as stored.
 */
export function withoutRank(
  prizes: readonly QuestReward[],
  rank: number,
): QuestReward[] {
  return sortedPrizes(prizes)
    .filter((prize) => Number(prize.rank) !== rank)
    .map((prize, index) => ({ ...prize, rank: index + 1 }));
}

/** `rank 3`, `ranks 3 and 4`, `ranks 3 to 5`, or `ranks 3, 5 and 6`. */
function ranksWords(ranks: readonly number[]): string {
  if (ranks.length === 1) return `rank ${ranks[0]}`;
  const last = ranks[ranks.length - 1];
  const inARow = ranks.every((rank, index) => rank === ranks[0] + index);
  if (inARow && ranks.length > 2) return `ranks ${ranks[0]} to ${last}`;
  return `ranks ${ranks.slice(0, -1).join(", ")} and ${last}`;
}

function sentence(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Removing a rank saves at once, so the page asks first: what goes, which
 * ranks move up and what the freed place now wins, and the pool before and
 * after. `done` is the confirmation once it saved.
 */
export function rankRemoval(
  prizes: readonly QuestReward[],
  rank: number,
): { after: QuestReward[]; consequence: string; done: string } {
  const before = sortedPrizes(prizes);
  const removed = before.find((prize) => Number(prize.rank) === rank);
  const kept = before.filter((prize) => Number(prize.rank) !== rank);
  const after = withoutRank(before, rank);
  const from: number[] = [];
  const to: number[] = [];
  kept.forEach((prize, index) => {
    if (Number(prize.rank) !== after[index].rank) {
      from.push(Number(prize.rank));
      to.push(after[index].rank);
    }
  });

  const gone = removed
    ? `Rank ${rank} (${prizeWords(Number(removed.reward), removed.currency)}) is removed.`
    : `Rank ${rank} is removed.`;
  let moves = "";
  if (from.length > 0) {
    const takesOver = after.find((prize) => prize.rank === rank);
    const wins = takesOver
      ? `, so rank ${rank} now wins ${prizeWords(Number(takesOver.reward), takesOver.currency)}`
      : "";
    moves = ` ${sentence(ranksWords(from))} ${from.length === 1 ? "becomes" : "become"} ${ranksWords(to)}${wins}.`;
  }
  return {
    after,
    consequence: `${gone}${moves} The prize pool goes from ${poolWords(before)} to ${poolWords(after)}.`,
    done:
      from.length === 0
        ? `Rank ${rank} removed.`
        : `Rank ${rank} removed; ${ranksWords(from)} moved up.`,
  };
}

/**
 * How a saved quest pays, as the classic editor reads it
 * (`makeRewardDistributionDraft`): no mode means "when the quest ends"; a
 * delay is at least 1 day and 7 when none was saved.
 */
export function distributionFromQuest(
  quest: Pick<
    ResponseQuestDate,
    "reward_distribution_mode" | "reward_distribution_delay_days"
  >,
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
      error: "Days after the quest ends must be a whole number from 1 to 365.",
    };
  }
  return { days };
}

/** What a quest saved about its payout, the source for the payout time. */
export type SavedPayout = Pick<
  ResponseQuestDate,
  | "end_date"
  | "reward_distribution_mode"
  | "reward_distribution_delay_days"
  | "reward_distribution_scheduled_at"
>;

/**
 * When the server pays the prizes, never a promise it does not keep.
 *
 * The server stores `reward_distribution_scheduled_at = end_date + N x 24h`
 * (`normalizeQuestRewardDistribution`) and the payout sweep pays a quest paid
 * some days after the end once that moment passes (`tasks.service.ts`
 * `rewardDistributionDueFilter`). So the payout keeps the end's own time of
 * day. That stored moment wins while the way of paying is still the saved
 * one; a way of paying being changed is the same arithmetic, as the classic
 * editor shows it (`rewardDistributionParts`). Paid when the quest ends is the
 * end itself; paid by hand has no time. 09:00 Bangkok is the winners gate
 * (`questWinnerSettleAt`), not the payout.
 */
export function payoutAt(
  saved: SavedPayout,
  distribution: RewardDistributionDraft,
): Date | null {
  if (distribution.mode === "manual") return null;
  const end = new Date(saved.end_date).getTime();
  if (!Number.isFinite(end)) return null;
  if (distribution.mode !== "after_days") return new Date(end);
  const days = Number(distribution.delayDays);
  const current = distributionFromQuest(saved);
  if (
    current.mode === "after_days" &&
    Number(current.delayDays) === days &&
    saved.reward_distribution_scheduled_at
  ) {
    const stored = new Date(saved.reward_distribution_scheduled_at);
    if (Number.isFinite(stored.getTime())) return stored;
  }
  if (!Number.isFinite(days)) return null;
  return new Date(end + days * MS_PER_DAY);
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

/**
 * The classic rank prize editor's warning on a running quest's prize change
 * (`components/quest/QuestTable.tsx`, the live reward-change dialog), word for
 * word. The founder kept it on the running-quest asks (2 Nov 2026): the quest's
 * banners are uploaded pictures, so a saved change never redraws them. In
 * the second batch the same day it went from the "change how prizes are
 * paid" ask, which changes no amount; it stays on the Add a rank ask.
 */
export const BANNER_ARTWORK_WARNING =
  "The banner artwork still shows the previous amounts. Re-upload it separately if the figures are printed on the image.";

/** Board 1A's "Who pays" for a payout the server sends by itself. */
export const PAID_BY_ITSELF = "By itself, into each winner wallet";

/** Board 1A: "Who pays", "When" and "Payout time". */
export type PayoutSummary = { paid: string; when: string; at: string };

export function payoutSummary(
  saved: SavedPayout,
  distribution: RewardDistributionDraft,
): PayoutSummary {
  if (distribution.mode === "manual") {
    return {
      paid: "By hand",
      when: "No set day: you send the prizes",
      at: EMPTY_VALUE,
    };
  }
  const at = payoutAt(saved, distribution);
  const days = Number(distribution.delayDays);
  return {
    paid: PAID_BY_ITSELF,
    when:
      distribution.mode === "after_days"
        ? `${days} ${days === 1 ? "day" : "days"} after the quest ends`
        : "When the quest ends",
    at: at ? bangkokLine(at) : EMPTY_VALUE,
  };
}

type DatedStage = Exclude<RankPrizesStage, "frozen">;

const STAGE_ORDER: Record<DatedStage, number> = {
  before: 0,
  running: 1,
  ended: 2,
};

const STAGE_FROM_STATUS: Record<QuestStatus, DatedStage> = {
  scheduled: "before",
  open: "running",
  close: "ended",
};

/** Why every prize change is refused before the end, consent or not. */
export type PrizesFrozenBy = "QUEST_REVISION_PUBLISHED" | "QUEST_HAS_EFFECTS";

function stageByDates(quest: ResponseQuestDate, nowMs: number): DatedStage {
  return STAGE_FROM_STATUS[
    deriveQuestStatus(quest.start_date, quest.end_date, new Date(nowMs))
  ];
}

/**
 * Why the server refuses every prize change now, whatever the admin agrees
 * to, or null. The page reads the quest itself as well as the lock read,
 * because the server names recorded points before a published revision.
 *
 * - A published revision, at every stage before the end: the save's write
 *   carries `publication_status: 'draft'` for a revision
 *   (`updateQuestRewards`), so it never matches a published one.
 * - A task_v2 quest whose task state froze, at every stage before the end:
 *   the write carries `task_v2_state_frozen_at: null`.
 * - Recorded points or payouts, before the start only
 *   (`assertEconomicMutationAllowed`); once a legacy quest runs, the server
 *   takes a new rank with consent again.
 */
export function prizesFrozenBy(
  quest: ResponseQuestDate,
  capabilities: QuestMutationCapabilities | undefined,
  nowMs: number,
): PrizesFrozenBy | null {
  const freezeReason = capabilities?.freeze_reason;
  if (
    (quest.revision_of && quest.publication_status === "published") ||
    freezeReason === "QUEST_REVISION_PUBLISHED"
  ) {
    return "QUEST_REVISION_PUBLISHED";
  }
  if (quest.reward_model === "task_v2" && quest.task_v2_state_frozen_at) {
    return "QUEST_HAS_EFFECTS";
  }
  if (
    freezeReason === "QUEST_HAS_EFFECTS" &&
    stageByDates(quest, nowMs) === "before"
  ) {
    return "QUEST_HAS_EFFECTS";
  }
  return null;
}

/**
 * Where the quest stands for its prizes. The dates and the server's lock read
 * can disagree for a moment around the start; the stricter one wins, so the
 * page asks first rather than meet a refusal. Until the end, a quest the
 * server refuses every prize change for (`prizesFrozenBy`) is frozen, not
 * before or running. With no lock read (a viewer, or a server that predates
 * it) the dates and the quest's own fields decide.
 */
export function rankPrizesStage(
  quest: ResponseQuestDate,
  capabilities: QuestMutationCapabilities | undefined,
  nowMs: number,
): RankPrizesStage {
  const byDates = stageByDates(quest, nowMs);
  let stricter = byDates;
  if (capabilities) {
    const byServer: DatedStage = capabilities.can_edit_rewards
      ? "before"
      : capabilities.can_edit_rewards_live
        ? "running"
        : "ended";
    if (STAGE_ORDER[byServer] > STAGE_ORDER[byDates]) stricter = byServer;
  }
  if (stricter === "ended") return "ended";
  return prizesFrozenBy(quest, capabilities, nowMs) ? "frozen" : stricter;
}

/**
 * Why the prizes are frozen, and the way out for an admin who can take it
 * (a Super Admin): a viewer cannot create a revision or a quest, so is told
 * only why.
 */
export function frozenWords(
  freezeReason: QuestMutationCapabilities["freeze_reason"] | undefined,
  revisionsEnabled: boolean,
  showWayOut: boolean,
): string {
  const why =
    freezeReason === "QUEST_REVISION_PUBLISHED"
      ? "this quest is a published revision"
      : "points or payouts are already recorded for this quest";
  const frozen = `These prizes are frozen: ${why}.`;
  return showWayOut ? `${frozen} ${changeRoute(revisionsEnabled)}` : frozen;
}

function changeRoute(revisionsEnabled: boolean): string {
  return revisionsEnabled
    ? "To change prizes, create a future revision of this quest."
    : "To change prizes, create a new quest.";
}

/**
 * The next moment the dates move the stage on its own: the start, then just
 * after the end (a quest is open through its end second). Null once ended.
 */
export function nextStageChangeAt(
  quest: Pick<ResponseQuestDate, "start_date" | "end_date">,
  nowMs: number,
): number | null {
  const start = new Date(quest.start_date).getTime();
  const end = new Date(quest.end_date).getTime();
  if (Number.isFinite(start) && nowMs < start) return start;
  if (Number.isFinite(end) && nowMs <= end) return end + 1;
  return null;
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
  // Frozen: the server refuses every saved prize change.
  frozen: "open",
  running: "open",
  ended: "close",
};

/**
 * The saved ranks nobody may change or remove: all of them once it started,
 * ended, or froze.
 */
export function lockedRanks(
  quest: ResponseQuestDate,
  stage: RankPrizesStage,
): Set<number> {
  return lockedRewardRanks(quest.rewards, STATUS_FROM_STAGE[stage]);
}

/**
 * `GGQ December 2026 · 01/12/2026 to 31/12/2026`. A revision says which one
 * and where it stands, as the classic quest list does, so it never reads the
 * same as its original.
 */
export function questPickerLabel(quest: ResponseQuestDate): string {
  const dates = `${bangkokDate(quest.start_date)} to ${bangkokDate(quest.end_date)}`;
  const name = quest.name?.trim();
  const revision = quest.revision_number
    ? `Revision ${quest.revision_number} · ${quest.publication_status ?? "legacy"} · `
    : "";
  if (!name) return `${revision ? `Quest · ${revision}` : "Quest "}${dates}`;
  return `${name} · ${revision}${dates}`;
}

/** The quest's name, or plain words when it has none. */
export function questTitle(quest: Pick<ResponseQuestDate, "name">): string {
  return quest.name?.trim() || "This quest";
}

/**
 * Board 1B's line under the panel title: `GGQ November 2026 · starts
 * 01/11/2026.`, or `started` once the start has passed.
 */
export function questStartLine(
  quest: Pick<ResponseQuestDate, "name" | "start_date">,
  nowMs: number,
): string {
  const title = questTitle(quest);
  const start = new Date(quest.start_date);
  if (!Number.isFinite(start.getTime())) return `${title}.`;
  const verb = start.getTime() > nowMs ? "starts" : "started";
  return `${title} · ${verb} ${bangkokDate(start)}.`;
}

function startMs(quest: ResponseQuestDate): number {
  const start = new Date(quest.start_date).getTime();
  // An unreadable start sorts last.
  return Number.isFinite(start) ? start : 0;
}

/** The picker reads newest first, whatever order the server sent. */
export function pickerQuests(
  quests: readonly ResponseQuestDate[],
): ResponseQuestDate[] {
  return [...quests].sort((a, b) => startMs(b) - startMs(a));
}

/**
 * The quest the page opens on: the one running now, else the next to start,
 * else the newest. The server's own order is its storage order, usually the
 * oldest quest first, which has long ended.
 */
export function defaultQuestId(
  quests: readonly ResponseQuestDate[],
  nowMs: number,
): string {
  const newest = pickerQuests(quests);
  const now = new Date(nowMs);
  const running = newest.find(
    (quest) =>
      deriveQuestStatus(quest.start_date, quest.end_date, now) === "open",
  );
  if (running) return running._id;
  const upcoming = newest.filter(
    (quest) =>
      deriveQuestStatus(quest.start_date, quest.end_date, now) === "scheduled",
  );
  const next = upcoming[upcoming.length - 1];
  return (next ?? newest[0])?._id ?? "";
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

/** The server's refusal code, wherever the client put the body. */
export function refusalCode(error: unknown): unknown {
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

/** Another admin saved first; the page reads the list again. */
export const REVISION_CONFLICT = "QUEST_CONFIG_REVISION_CONFLICT";
/** The quest runs and the save came without the admin's consent. */
export const LIVE_CHANGE_UNCONFIRMED = "QUEST_REWARD_LIVE_CHANGE_UNCONFIRMED";
/** The quest's task state or a published revision froze its prizes. */
const CONFIG_FROZEN = "QUEST_TASK_CONFIG_FROZEN";

/** The refusals the save route answers with before it writes anything. */
const REFUSAL_CODES: ReadonlySet<unknown> = new Set([
  REVISION_CONFLICT,
  LIVE_CHANGE_UNCONFIRMED,
  CONFIG_FROZEN,
]);

/** The HTTP status the server answered with, wherever the client put it. */
function answerStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const response = (error as { response?: { status?: unknown } }).response;
  const status =
    response && typeof response === "object"
      ? response.status
      : (error as { status?: unknown }).status;
  if (typeof status === "number") return status;
  // Nest's error body names its own status.
  const data = (error as { data?: { statusCode?: unknown } }).data;
  if (data && typeof data === "object" && typeof data.statusCode === "number") {
    return data.statusCode;
  }
  return undefined;
}

/**
 * Whether the server answered the save with a refusal, so nothing was
 * written: a 4xx, or (with no status) one of the save route's refusal codes.
 * Anything else leaves the outcome unknown: no answer at all, a timeout, a
 * gateway error, or a 500 raised after the write committed (the legacy write
 * saves first and then records the activity, with no transaction).
 */
export function saveWasRefused(error: unknown): boolean {
  const status = answerStatus(error);
  if (status !== undefined) return status >= 400 && status < 500;
  return REFUSAL_CODES.has(refusalCode(error));
}

/**
 * The words for a save whose outcome is unknown. Never "Nothing changed": the
 * prizes may be saved, so the admin checks the list the page reads again
 * before trying again, and a retry never adds the same prize twice.
 */
function unknownOutcomeWords(error: unknown, questName?: string): string {
  const lead = questName
    ? `Prizes in ${questName} may have been saved: no clear answer came back.`
    : "Prizes may have been saved: no clear answer came back.";
  return [
    lead,
    getApiErrorMessage(error, ""),
    "The page reads the saved prizes again: check them before you try again.",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Board 1D: "Prizes were not saved. Nothing changed.", then the server's
 * words as they came, but only when the server refused the save
 * (`saveWasRefused`); an unknown outcome says the prizes may have saved.
 * Frozen prizes add the way out, which depends on the server's revision
 * switch, as the classic editor words it (`questTaskSaveErrorMessage`): a
 * future revision while it is on, a new quest while it is off. A revision
 * conflict adds that the page read the latest prizes. A missing consent never
 * shows its API wording (it names the request field); the page asks first
 * instead, and the board's words cover the rest, with the page's own re-read
 * in place of the board's Reload button.
 *
 * `questName` names the quest when the refusal is for a quest that is no
 * longer on screen.
 */
export function rankPrizesSaveError(
  error: unknown,
  revisionsEnabled: boolean,
  questName?: string,
): string {
  if (!saveWasRefused(error)) return unknownOutcomeWords(error, questName);
  const lead = questName
    ? `Prizes in ${questName} were not saved. Nothing changed.`
    : "Prizes were not saved. Nothing changed.";
  return `${lead} ${saveRefusalWords(error, revisionsEnabled)}`;
}

function saveRefusalWords(error: unknown, revisionsEnabled: boolean): string {
  const code = refusalCode(error);
  if (code === LIVE_CHANGE_UNCONFIRMED) {
    return "The quest started while you were editing, so its prizes locked. The page has read the saved prizes again.";
  }
  const words = getApiErrorMessage(
    error,
    "Could not save the prizes. Please try again.",
  );
  if (code === REVISION_CONFLICT) {
    return `${words} The page has read the latest prizes: check them, then save again.`;
  }
  if (code !== CONFIG_FROZEN) return words;
  return `${words} ${changeRoute(revisionsEnabled)}`;
}
