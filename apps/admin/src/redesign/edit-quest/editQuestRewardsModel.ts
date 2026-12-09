/**
 * Edit quest, Rewards step (board 4, step 3): the rules the step draws and
 * the body its save sends.
 *
 * The save is `PATCH /point/admin-quest/:id/rewards` (`@Roles('superadmin')`)
 * with the body the Rank prizes page and the classic editor send
 * (`rankPrizesSavePayload`, built on `buildQuestRewardSavePayload`). The
 * locks are the Rank prizes page's own (`rankPrizesStage`, `lockedRanks`),
 * so the two pages never disagree about what a quest lets you change.
 */
import type { RewardDistributionDraft } from "@/components/quest/questRewardEditor";
import { DEFAULT_REWARD_DELAY_DAYS } from "@/components/quest/questWinnerGate";
import type {
  QuestMutationCapabilities,
  QuestRewardDistributionMode,
  QuestReward,
  QuestRewardSavePayload,
  ResponseQuestDate,
} from "@/types/quest";

import {
  MAX_RANK,
  distributionFromQuest,
  lockedRanks,
  parseDelayDays,
  parsePrize,
  payoutSummary,
  poolWords,
  prizeCurrency,
  rankPrizesSavePayload,
  rankPrizesStage,
  sortedPrizes,
  type RankPrizesStage,
} from "../rank-prizes/rankPrizesModel";
import { questMoved } from "./editQuestModel";

/** One rank as typed. `stored` is the amount the quest saved, if any. */
export type RewardRow = {
  rank: number;
  text: string;
  currency: string;
  stored: number | null;
};

export type EditQuestRewards = {
  rows: RewardRow[];
  mode: QuestRewardDistributionMode;
  delayText: string;
};

export const PAYOUT_MODES: {
  value: QuestRewardDistributionMode;
  label: string;
}[] = [
  { value: "after_days", label: "Some days after the quest ends" },
  { value: "campaign_end", label: "When the quest ends" },
  { value: "manual", label: "By hand" },
];

/** The amount as the box shows it: the stored number, never re-cut. */
function storedText(amount: number): string {
  return String(amount);
}

export function rewardsFromQuest(quest: ResponseQuestDate): EditQuestRewards {
  const distribution = distributionFromQuest(quest);
  return {
    rows: sortedPrizes(quest.rewards).map((prize) => {
      // The stored amount travels as it came: the API sends a JSON number,
      // and it is never re-parsed or re-cut (Money Rule; #7489 review).
      const amount = prize.reward;
      return {
        rank: Number(prize.rank),
        text: storedText(amount),
        currency: prizeCurrency(prize.currency),
        stored: amount,
      };
    }),
    mode: distribution.mode,
    // A quest paid some days after the end keeps its days; any other way of
    // paying starts the box at the default, should the admin switch to it.
    delayText: String(
      distribution.mode === "after_days"
        ? distribution.delayDays
        : DEFAULT_REWARD_DELAY_DAYS,
    ),
  };
}

/**
 * The amount a row sends. A saved prize whose box still holds its stored
 * text travels exactly as stored: the server compares saved prizes exactly
 * and refuses any change once the quest runs. Null when the text is not a
 * prize.
 */
function rowAmount(row: RewardRow): number | null {
  // The stored number's own written form counts too, "1e-7" included: a
  // saved prize left as it was must never block the save (#7489 review).
  if (
    row.stored !== null &&
    (row.text.trim() === storedText(row.stored) ||
      sameDecimal(row.text, storedText(row.stored)))
  ) {
    return row.stored;
  }
  const parsed = parsePrize(row.text, row.currency);
  return "amount" in parsed ? parsed.amount : null;
}

/**
 * A decimal reduced to its digits: no grouping, no leading zeros, no
 * trailing fraction zeros. Null when it is not a plain decimal.
 */
function canonicalDecimal(text: string): string | null {
  const clean = plainDecimal(text.replace(/[\s,]/g, ""));
  const match = /^(\d+)(?:\.(\d+))?$/.exec(clean);
  if (!match) return null;
  const whole = (match[1] ?? "").replace(/^0+(?=\d)/, "");
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/**
 * A number JavaScript wrote in exponent form ("1e-7", "1.5e-8") as plain
 * decimal digits, moved by text, never through a float (#7489 review).
 * Other text is returned as it is.
 */
function plainDecimal(text: string): string {
  const match = /^(\d+)(?:\.(\d+))?e([+-]?\d{1,3})$/i.exec(text);
  if (!match) return text;
  // JavaScript writes no exponent past 324 either way; a longer one is typed
  // text, left as it is so the prize check refuses it (#7489 review).
  if (Math.abs(Number(match[3])) > 324) return text;
  const digits = `${match[1] ?? ""}${match[2] ?? ""}`;
  const point = (match[1] ?? "").length + Number(match[3]);
  if (point <= 0) return `0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return digits + "0".repeat(point - digits.length);
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
}

/**
 * True when the typed text is the stored amount written another way
 * ("500.1290" or "500.129" over a stored 500.129): it still travels exactly
 * as stored, never cut to a lower amount (#7489 review).
 */
function sameDecimal(text: string, stored: string): boolean {
  const typed = canonicalDecimal(text);
  return typed !== null && typed === canonicalDecimal(stored);
}

/**
 * Two amounts compared as the exact decimals they print as, digit by digit,
 * never as floats (Money Rule; #7489 review). A row that is not a prize is
 * never the same as a saved one.
 */
function sameAmount(row: number | null, stored: number): boolean {
  if (row === null) return false;
  const a = canonicalDecimal(storedText(row));
  return a !== null && a === canonicalDecimal(storedText(stored));
}

/** The prizes the draft would save, or null while a row is not a prize. */
export function draftPrizes(draft: EditQuestRewards): QuestReward[] | null {
  const prizes: QuestReward[] = [];
  for (const row of draft.rows) {
    const amount = rowAmount(row);
    if (amount === null) return null;
    prizes.push({ rank: row.rank, reward: amount, currency: row.currency });
  }
  return prizes;
}

/** How the draft pays, or null while the days are not a number. */
export function draftDistribution(
  draft: EditQuestRewards,
): RewardDistributionDraft | null {
  if (draft.mode !== "after_days") return { mode: draft.mode, delayDays: 0 };
  const parsed = parseDelayDays(draft.delayText);
  return "days" in parsed
    ? { mode: "after_days", delayDays: parsed.days }
    : null;
}

/** What a save compares: the prize list and the way of paying, as sent. */
function comparable(draft: EditQuestRewards): string {
  return JSON.stringify({
    rows: draft.rows.map((row) => ({
      rank: row.rank,
      amount: rowAmount(row) ?? row.text.trim(),
      currency: row.currency,
    })),
    mode: draft.mode,
    // The days as sent ("007" goes as 7), or the text while it is not a number.
    days:
      draft.mode === "after_days"
        ? (draftDistribution(draft)?.delayDays ?? draft.delayText.trim())
        : "",
  });
}

export function rewardsChanged(
  draft: EditQuestRewards,
  quest: ResponseQuestDate,
): boolean {
  return comparable(draft) !== comparable(rewardsFromQuest(quest));
}

export type RewardsField = "mode" | "delay" | `rank-${number}` | "list";

export type RewardsProblem = { field: RewardsField; message: string };

/** What stops the save, first problem first, in the order the step draws. */
export function rewardsProblems(draft: EditQuestRewards): RewardsProblem[] {
  const problems: RewardsProblem[] = [];
  if (draft.mode === "after_days") {
    const parsed = parseDelayDays(draft.delayText);
    if ("error" in parsed) {
      problems.push({ field: "delay", message: parsed.error });
    }
  }
  if (draft.rows.length === 0) {
    // The server refuses an empty list: members would compete for nothing.
    problems.push({
      field: "list",
      message: "A quest needs at least one prize. Add a rank before saving.",
    });
  }
  for (const row of draft.rows) {
    // Putting back saved prizes can push a new one past the last rank.
    if (row.rank > MAX_RANK) {
      problems.push({
        field: `rank-${row.rank}`,
        message: `Rank ${row.rank} is past the last rank (${MAX_RANK}). Remove it to save.`,
      });
      continue;
    }
    if (rowAmount(row) !== null) continue;
    const parsed = parsePrize(row.text, row.currency);
    problems.push({
      field: `rank-${row.rank}`,
      message: "error" in parsed ? parsed.error : "Type the prize.",
    });
  }
  return problems;
}

/** A new rank always goes after the highest one, in THB, the box empty. */
export function withNewRank(draft: EditQuestRewards): EditQuestRewards {
  const highest = draft.rows.reduce((max, row) => Math.max(max, row.rank), 0);
  return {
    ...draft,
    rows: [
      ...draft.rows,
      { rank: highest + 1, text: "", currency: "THB", stored: null },
    ],
  };
}

/**
 * Removing a rank moves only the ranks after it up by one. A rank before it
 * keeps its place, even where the saved ladder has a gap: a saved prize
 * never changes place because another rank went (#7489 review).
 */
export function withoutRow(
  draft: EditQuestRewards,
  rank: number,
): EditQuestRewards {
  return {
    ...draft,
    rows: draft.rows
      .filter((row) => row.rank !== rank)
      .map((row) => (row.rank > rank ? { ...row, rank: row.rank - 1 } : row)),
  };
}

export function canAddRank(draft: EditQuestRewards): boolean {
  return draft.rows.every((row) => row.rank < MAX_RANK);
}

/** The pool of what is typed now; a box still being typed counts as 0. */
export function draftPoolWords(draft: EditQuestRewards): string {
  return poolWords(
    draft.rows.map((row) => ({
      rank: row.rank,
      reward: rowAmount(row) ?? 0,
      currency: row.currency,
    })),
  );
}

/**
 * Board 4's Payout date and Payout time, on the Bangkok clock, from the
 * quest's stored end date. Dashes when it pays by hand or the days are not a
 * number yet.
 */
export function payoutWhen(
  quest: ResponseQuestDate,
  draft: EditQuestRewards,
): { date: string; time: string } {
  const distribution = draftDistribution(draft);
  const at = distribution ? payoutSummary(quest, distribution).at : "";
  const [date, time] = at.includes(" · ") ? at.split(" · ") : ["", ""];
  return { date: date || "—", time: time || "—" };
}

/** What the server lets the step change now. */
export type RewardsLocks = {
  stage: RankPrizesStage;
  /** Saved ranks nobody may change or remove. */
  ranks: Set<number>;
  /** Nothing may change: frozen, ended, or no lock read. */
  all: boolean;
};

export function rewardsLocks(
  quest: ResponseQuestDate,
  capabilities: QuestMutationCapabilities | null | undefined,
  nowMs: number,
): RewardsLocks {
  const stage = rankPrizesStage(quest, capabilities ?? undefined, nowMs);
  return {
    stage,
    ranks: lockedRanks(quest, stage),
    all: !capabilities || stage === "frozen" || stage === "ended",
  };
}

export function rewardsSaveInput(
  base: ResponseQuestDate,
  draft: EditQuestRewards,
  acknowledgeLive: boolean,
): QuestRewardSavePayload {
  const prizes = draftPrizes(draft);
  const distribution = draftDistribution(draft);
  if (!prizes || !distribution) {
    throw new Error("The rewards have a problem; check them before saving.");
  }
  return rankPrizesSavePayload({
    quest: base,
    prizes,
    distribution,
    acknowledgeLive,
  });
}

/**
 * What a read made after an unclear save says about it, as in the other
 * steps: `notSaved` when the quest or its prizes have not moved since the
 * save's base, `saved` when they now hold exactly what was sent, `other`
 * when someone else's change is stored.
 */
export function rewardsOutcome(
  sent: { base: ResponseQuestDate; draft: EditQuestRewards },
  latest: ResponseQuestDate,
): "notSaved" | "saved" | "other" {
  const ownMoved =
    comparable(rewardsFromQuest(sent.base)) !==
    comparable(rewardsFromQuest(latest));
  if (!questMoved(sent.base, latest) || !ownMoved) return "notSaved";
  return comparable(sent.draft) === comparable(rewardsFromQuest(latest))
    ? "saved"
    : "other";
}

export function rewardsSavedWords(quest: ResponseQuestDate): string {
  const count = quest.rewards?.length ?? 0;
  return `Rewards saved: ${count} ${count === 1 ? "rank" : "ranks"}, ${poolWords(sortedPrizes(quest.rewards))} in all.`;
}

/**
 * What a Check's read found when it holds the rewards that were sent. It
 * says what is stored, never that this save stored it: another admin could
 * have saved the same terms (#7489 security review).
 */
export function rewardsReadWords(quest: ResponseQuestDate): string {
  const count = quest.rewards?.length ?? 0;
  return `The quest just read has the rewards you sent: ${count} ${count === 1 ? "rank" : "ranks"}, ${poolWords(sortedPrizes(quest.rewards))} in all. A read shows what is stored, not whose save stored it.`;
}

/**
 * A saved rank the draft changed or dropped while it was still open, and
 * which has locked since (the quest started under the edit). The server
 * would refuse the save, so the step says so first.
 */
export function lockedRankProblem(
  draft: EditQuestRewards,
  base: ResponseQuestDate,
  locked: ReadonlySet<number>,
): RewardsProblem | null {
  const saved = new Map(
    sortedPrizes(base.rewards).map((prize) => [
      Number(prize.rank),
      { amount: prize.reward, currency: prizeCurrency(prize.currency) },
    ]),
  );
  for (const rank of [...locked].sort((a, b) => a - b)) {
    const row = draft.rows.find((item) => item.rank === rank);
    const stored = saved.get(rank);
    // The amount and the currency: two locked prizes of the same amount in
    // different currencies must not swap (#7489 review).
    if (
      !row ||
      !stored ||
      !sameAmount(rowAmount(row), stored.amount) ||
      prizeCurrency(row.currency) !== stored.currency
    ) {
      return {
        field: "list",
        message: `The quest has started, so saved ranks can no longer change or be removed. Rank ${rank} differs from what is saved: start again from the saved prizes.`,
      };
    }
  }
  return null;
}

/**
 * The draft with every locked rank put back as saved. New ranks follow the
 * highest saved one, in the order they were added; the way of paying is
 * kept. Saved ranks lock all at once (a quest that runs locks every one),
 * so no unlocked saved rank needs to be carried.
 */
export function withSavedRanksRestored(
  draft: EditQuestRewards,
  base: ResponseQuestDate,
  locked: ReadonlySet<number>,
): EditQuestRewards {
  const saved = rewardsFromQuest(base).rows.filter((row) =>
    locked.has(row.rank),
  );
  const highest = saved.reduce((max, row) => Math.max(max, row.rank), 0);
  const added = draft.rows
    .filter((row) => row.stored === null)
    .map((row, index) => ({ ...row, rank: highest + index + 1 }));
  return { ...draft, rows: [...saved, ...added] };
}
