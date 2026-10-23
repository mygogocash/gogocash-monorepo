import type { QuestPrize, QuestWindow } from "@mobile/quest/questRankMapper";
import { cutMoney2 } from "@gogocash/contracts";
import type { QuestTaskRow } from "@mobile/quest/questTaskMapper";
import { motion } from "@mobile/theme/motion";

/**
 * Quest pages from the design guide (owner approved 2026-10-08). Owner rule:
 * GoGoQuest runs in monthly rounds and tasks reset once a month.
 */
export type QuestRound = { end: Date; start: Date };

/**
 * A leaderboard row as the page draws it. gogocash-v2 imports this shape from its
 * split-out screens/customerQuest/QuestRankRows.tsx; production's Quest page keeps
 * the same type inside CustomerQuestScreen.tsx, so the guide holds its own copy.
 */
export type QuestRankDisplayRow = { key: string; name: string; points: string };

const DAY_MS = 86_400_000;

function fromPath(path: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(path);
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
}

/** The live window's dates when there is one; otherwise this calendar month. */
export function questRound(window: Pick<QuestWindow, "endPath" | "startPath"> | null, now: Date): QuestRound {
  const start = window ? fromPath(window.startPath) : null;
  const end = window ? fromPath(window.endPath) : null;
  if (start && end) return { end, start };
  return { end: new Date(now.getFullYear(), now.getMonth() + 1, 0), start: new Date(now.getFullYear(), now.getMonth(), 1) };
}

/**
 * Whole days from today to the round's last day (the end date counts): 0 on the
 * last day, below 0 once the round is over — the same cases the team's Quest
 * page tells apart (formatQuestDaysLeft).
 */
export function questDaysLeft(round: QuestRound, now: Date): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((round.end.getTime() - today.getTime()) / DAY_MS);
}

/**
 * The band's days-left line, as English copy for tc() plus its values. Same
 * cases as the team's Quest page (formatQuestDaysLeft): over, last day, one
 * day, many — so the last day never reads "0 days left".
 */
export function questDaysLeftLine(daysLeft: number): { text: string; values?: { days: number } } {
  if (daysLeft < 0) return { text: "GoGoQuest · This round has ended" };
  if (daysLeft === 0) return { text: "GoGoQuest · Last day of this round" };
  if (daysLeft === 1) return { text: "GoGoQuest · 1 day left" };
  return { text: "GoGoQuest · {days} days left", values: { days: daysLeft } };
}

/** How far along the round today is (0–1), for the start → end line. */
export function questRoundProgress(round: QuestRound, now: Date): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const span = round.end.getTime() - round.start.getTime();
  if (span <= 0) return 1;
  return Math.min(1, Math.max(0, (today - round.start.getTime()) / span));
}

/**
 * The drawing's prizes (the round's rules picture), for the design preview
 * build only: it has no quest to read a prize list from. A real build shows
 * the quest's own `rewards`, which is what the payout pays.
 */
export const QUEST_GUIDE_SAMPLE_PRIZES: readonly QuestPrize[] = [
  { rank: 1, reward: 1500 },
  { rank: 2, reward: 1000 },
  { rank: 3, reward: 700 },
  { rank: 4, reward: 400 },
  { rank: 5, reward: 400 },
  { rank: 6, reward: 200 },
  { rank: 7, reward: 200 },
  { rank: 8, reward: 200 },
  { rank: 9, reward: 200 },
  { rank: 10, reward: 200 },
];

/** The prizes the page shows: the drawing's in the design preview, otherwise only the quest's own (none when it has none). */
export function questGuidePrizes(sample: boolean, window: QuestWindow | null | undefined): readonly QuestPrize[] {
  if (sample) return QUEST_GUIDE_SAMPLE_PRIZES;
  return window?.prizes ?? [];
}

/** The cash prize for one rank, or null when that rank wins nothing. */
export function questPrizeForRank(prizes: readonly QuestPrize[], rank: number): number | null {
  return prizes.find((prize) => prize.rank === rank)?.reward ?? null;
}

/**
 * The N in "finish in the top N": the unbroken run of paid ranks from 1st, so a
 * gap is never promised cash (1-3 and 10 paid -> 3). 0 when 1st wins nothing.
 */
export function questPrizeTopRank(prizes: readonly QuestPrize[]): number {
  const paid = new Set(prizes.map((prize) => prize.rank));
  let top = 0;
  while (paid.has(top + 1)) top += 1;
  return top;
}

/** Prizes grouped for display: consecutive ranks paying the same amount share one band ("4–5", "6–10"). */
export function questPrizeBands(prizes: readonly QuestPrize[]): Array<{ label: string; prize: number }> {
  const bands: Array<{ first: number; last: number; prize: number }> = [];
  for (const { rank, reward } of [...prizes].sort((a, b) => a.rank - b.rank)) {
    const previous = bands[bands.length - 1];
    if (previous && previous.prize === reward && previous.last === rank - 1) previous.last = rank;
    else bands.push({ first: rank, last: rank, prize: reward });
  }
  return bands.map(({ first, last, prize }) => ({ label: first === last ? String(first) : `${first}–${last}`, prize }));
}

/** "12th" → 12, "1,250" → 1250; anything without a number → null. */
export function readQuestNumber(text: string | null | undefined): number | null {
  const digits = String(text ?? "").replace(/[^\d]/g, "");
  return digits ? Number(digits) : null;
}

/** My points against the leader's: how full the bar is and how many points are left to catch up. */
export function questGap(mine: number, leader: number): { fraction: number; gap: number } {
  if (leader <= 0) return { fraction: 0, gap: 0 };
  return { fraction: Math.min(1, mine / leader), gap: Math.max(0, leader - mine) };
}

/** "1,250" with grouping, for numbers the page works out itself. */
export function groupNumber(value: number): string {
  // #3106: a prize in whole baht is cut, never rounded up (2,999.99 is 2,999).
  // Points are whole numbers already, so they print as before.
  return Math.trunc(cutMoney2(value)).toLocaleString("en-US");
}

/** One task row on the tasks tab (drawing "Quest tasks"). */
export type QuestGuideTask = {
  action: "addFriend" | "invite" | "shop";
  brand: string;
  done: boolean;
  href?: string;
  key: string;
  logoUri?: string;
  once: boolean;
  points: number;
  /** null = the title already reads well on its own (a real task's own title). */
  title: string | null;
  /** The source row, so taps still report what was tapped. */
  row?: QuestTaskRow;
};

const SAMPLE_BRANDS = ["Shopee", "Lazada", "Lotus's", "Klook", "Trip.com", "Traveloka"] as const;

/**
 * The drawing's tasks, for the preview build only: its own task list is
 * made-up brands, so the preview shows what the owner approved instead.
 */
export function questGuideSampleTasks(): QuestGuideTask[] {
  const shops: QuestGuideTask[] = SAMPLE_BRANDS.map((brand, index) => ({
    action: "shop",
    brand,
    done: index === 0,
    key: `sample:${brand}`,
    once: true,
    points: 50,
    title: null,
  }));
  return [...shops, { action: "addFriend", brand: "LINE", done: false, key: "sample:line", once: true, points: 50, title: null }];
}

/** A live task from the server, in the drawing's row shape. */
export function questGuideTaskFromRow(row: QuestTaskRow): QuestGuideTask {
  return {
    action: row.taskType === "friend_referral" ? "invite" : "shop",
    brand: row.title,
    done: row.state === "completed" || row.state === "compensated",
    href: row.href,
    key: row.key,
    logoUri: row.logoUri,
    once: false,
    points: row.pointsValue,
    row,
    title: row.title,
  };
}

/** Points-by-month bars: the biggest month is 120 high, the rest in proportion (rounded down, as drawn). */
export const QUEST_MONTH_BAR_MAX = 120;
export function questMonthBars(points: readonly number[]): Array<{ current: boolean; height: number; points: number }> {
  const top = Math.max(0, ...points);
  return points.map((value, index) => ({
    current: index === points.length - 1,
    height: top > 0 ? Math.floor((Math.max(0, value) / top) * QUEST_MONTH_BAR_MAX) : 0,
    points: value,
  }));
}

/** The chart shows the last four months, as drawn. */
const QUEST_MONTH_BAR_COUNT = 4;

/**
 * Points-by-month bars from the member's per-quest totals (key "<start>_<end>",
 * dates as YYYY-MM-DD). The API sends them in no set order and can send two
 * quests from one month, so: the last four by start date, oldest first; this
 * round's bar found by its own dates, not by being last; one key per bar.
 */
export function questMonthChart(
  rows: ReadonlyArray<{ key: string; points: number }>,
  roundStartPath: string | null,
): Array<{ current: boolean; height: number; key: string; month: number; points: number }> {
  const shown = [...rows].sort((a, b) => a.key.localeCompare(b.key)).slice(-QUEST_MONTH_BAR_COUNT);
  const bars = questMonthBars(shown.map((row) => row.points));
  return shown.map((row, index) => {
    const twinsBefore = shown.slice(0, index).filter((other) => other.key === row.key).length;
    return {
      ...bars[index],
      current: roundStartPath !== null && row.key.startsWith(`${roundStartPath}_`),
      key: twinsBefore > 0 ? `${row.key}#${twinsBefore}` : row.key,
      month: fromPath(row.key.slice(0, 10))?.getMonth() ?? 0,
    };
  });
}

/** How much of the split bar is shopping (the rest is tasks). */
export function questShopShare(shopping: number, tasks: number): number {
  const total = shopping + tasks;
  return total > 0 ? shopping / total : 0;
}

/** Leaderboard avatars show the first letter of the (already shortened) name. */
export function questAvatarLetter(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "?";
}

/**
 * The last days of a round, when the round line hurries (owner ask, 2026-10-18:
 * the line should say "time is ending and continuing"). The last day counts.
 */
export const QUEST_URGENT_DAYS = 3;

export type QuestTimelineMood = "ended" | "running" | "urgent";

/** How the round line feels today: running, hurrying in its last days, or stopped once the round is over. */
export function questTimelineMood(daysLeft: number): QuestTimelineMood {
  if (daysLeft < 0) return "ended";
  return daysLeft <= QUEST_URGENT_DAYS ? "urgent" : "running";
}

/** How often today's dot pulses: the shell's status pulse, the quicker score pulse when urgent, none once over. */
export function questTimelinePulseMs(mood: QuestTimelineMood): number | null {
  if (mood === "ended") return null;
  return mood === "urgent" ? motion.duration.scorePulse : motion.duration.statusPulse;
}

/**
 * Where a Quest page's counting figures remember their last value: per account
 * and per quest. Another account signing in on this phone starts from nothing,
 * so it never counts from (or pops "+N" over) the last member's points.
 */
export function questCountKey(accountId: string | null, questId: string | null): string {
  return `quest:${accountId ?? "guest"}:${questId ?? "open"}`;
}
