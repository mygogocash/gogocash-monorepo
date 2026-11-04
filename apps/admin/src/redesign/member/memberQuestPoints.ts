import { questListName } from "@/components/quest/questListFilter";
import { deriveQuestStatus } from "@/lib/questStatus";
import type {
  QuestLeaderboardResponse,
  ResponseQuestDate,
} from "@/types/quest";

/**
 * What the quest-points row of Profile details can show (#4068). `loading` and
 * `error` describe the two reads; `none` means no GGQ is running right now.
 */
export type QuestPointsRead =
  | { state: "loading" }
  | { state: "error" }
  | { state: "none" }
  | { state: "ready"; quest: string; points: number };

const POINTS = new Intl.NumberFormat("en-US");

/**
 * The live GGQ, by the same rule the customer read uses, so the admin row and
 * the app agree on which quest is running. The rule is `getQuestOpen` in
 * apps/api/src/point/point.service.ts, with `activeQuestFilter` in
 * apps/api/src/point/quest-active-filter.ts. The customer read strips the
 * name, so the label comes from the admin list instead.
 */
export function liveGgqQuest(
  quests: readonly ResponseQuestDate[],
  now = new Date(),
): ResponseQuestDate | null {
  let best: ResponseQuestDate | null = null;
  for (const quest of quests) {
    if (!isLiveGgq(quest, now)) continue;
    if (best === null || ranksAbove(quest, best)) best = quest;
  }
  return best;
}

function isLiveGgq(quest: ResponseQuestDate, now: Date): boolean {
  return (
    quest.quest_type !== "sponsor" &&
    quest.publication_status !== "draft" &&
    quest.status !== "close" &&
    deriveQuestStatus(quest.start_date, quest.end_date, now) === "open"
  );
}

/** The API sorts `{ start_date: -1, _id: -1 }`: the later start, then the larger _id. */
function ranksAbove(a: ResponseQuestDate, b: ResponseQuestDate): boolean {
  const startA = startKey(a);
  const startB = startKey(b);
  if (startA !== startB) return startA > startB;
  return a._id > b._id;
}

/** An unreadable start sorts last, as a null start does in the API's descending sort. */
function startKey(quest: ResponseQuestDate): number {
  const time = new Date(quest.start_date).getTime();
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

/**
 * This member's points on a board the API has already filtered to them (#4068).
 * A board borrowed from another month (`latest_available`) belongs to a
 * different quest, so it counts as 0, and so does a member with no row.
 */
export function memberBoardPoints(
  board: QuestLeaderboardResponse,
  userId: string,
): number {
  if (board.data_source === "latest_available") return 0;
  const row = (board.data ?? []).find((item) => item.user_id === userId);
  return row && Number.isFinite(row.point) ? row.point : 0;
}

/**
 * The quest-points read, in the order it can resolve: the list first, then the
 * live quest, then the board, which cannot be asked for before the quest is
 * known.
 */
export function questPointsRead(input: {
  list: { isError: boolean; data?: readonly ResponseQuestDate[] };
  live: ResponseQuestDate | null;
  board: { isError: boolean; data?: QuestLeaderboardResponse };
  userId: string;
}): QuestPointsRead {
  if (!input.list.data) {
    return input.list.isError ? { state: "error" } : { state: "loading" };
  }
  if (!input.live) return { state: "none" };
  if (!input.board.data) {
    return input.board.isError ? { state: "error" } : { state: "loading" };
  }
  return {
    state: "ready",
    quest: questListName(input.live),
    points: memberBoardPoints(input.board.data, input.userId),
  };
}

/** The words the quest-points row shows for each read. */
export function questPointsText(read: QuestPointsRead): string {
  if (read.state === "loading") return "…";
  if (read.state === "error") return "Unavailable";
  if (read.state === "none") return "No GGQ running";
  const noun = read.points === 1 ? "point" : "points";
  return `${read.quest} · ${POINTS.format(read.points)} ${noun}`;
}
