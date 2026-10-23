// Maps the real customer quest endpoints (verified live on api-beta 2026-07-22) onto the
// shapes the Quest screen already renders. Pure functions, no I/O — mirrors questTaskMapper.
//
// Endpoints (served by the shared apps/api; proven by the prod gogocash_app contract):
//   GET /point/get-quest-open              -> active quest window (dates + banners), public
//   GET /point/check-points/:start/:end    -> leaderboard rows sorted desc by point, public
//   GET /point/my-quest-list/:start/:end   -> current user's rank + points + breakdown, auth
//   GET /point/get-my-point-sum-all-month  -> per-quest-window point totals for the authed user
import { formatQuestPeriodYearMonth } from "./questHistoryPeriods";

export const questWindowEndpoint = "/point/get-quest-open";
export const questLeaderboardEndpoint = "/point/check-points";
export const questMyRankEndpoint = "/point/my-quest-list";
export const questMyPointSumEndpoint = "/point/get-my-point-sum-all-month";

/**
 * The same two reads, addressed by quest instead of by date.
 *
 * The dated routes above answer "the quest covering these dates", and the
 * server pins that to GoGoQuest deliberately: a sponsor quest covering the same
 * dates is usually newer and would otherwise take the monthly campaign's board.
 * Once more than one quest can be live, a screen showing a NAMED quest has to
 * ask for it by name or it gets someone else's numbers.
 */
export const questLeaderboardByQuestEndpoint = "/point/quest-leaderboard";
export const questRankByQuestEndpoint = "/point/quest-rank";

/**
 * Expo static files under `app/quest/` (`history`, `leaderboard`) share a
 * folder with `[questId]`. Those path segments are not Mongo ids and must
 * never become `/point/quest-leaderboard/:questId`.
 */
const RESERVED_CUSTOMER_QUEST_ROUTE_IDS = new Set(["history", "leaderboard"]);

export function namedCustomerQuestId(
  value: string | undefined | null,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  if (!id) return undefined;
  if (RESERVED_CUSTOMER_QUEST_ROUTE_IDS.has(id.toLowerCase())) return undefined;
  return id;
}

export function questLeaderboardByQuestPath(questId: string): string {
  return `${questLeaderboardByQuestEndpoint}/${encodeURIComponent(questId)}`;
}

export function questRankByQuestPath(questId: string): string {
  return `${questRankByQuestEndpoint}/${encodeURIComponent(questId)}`;
}

// The compact desktop side-rail renders a small top-N glance; the leaderboard TAB shows
// every participant (mapper returns all rows unless an explicit topN is passed).
export const QUEST_LEADERBOARD_TOP_N = 5;

export type QuestLeaderboardRow = {
  key: string;
  name: string;
  /** Display string — grouped thousands, e.g. "1,250". */
  points: string;
  /**
   * The same score as a number.
   *
   * Kept alongside rather than parsed back out of `points`: `formatCount` groups thousands,
   * so reading the number off the display string breaks on the first four-figure score —
   * and it breaks by producing 1, not by throwing.
   */
  pointsAmount: number;
};

export type QuestWindow = {
  startPath: string;
  endPath: string;
  /**
   * Live quest Mongo id when the payload carried one.
   *
   * The board is addressed by this id (`/point/quest-leaderboard/:questId`).
   * Date-only reads remain for history windows that are not a live quest.
   */
  questId?: string;
  bannerEn?: string;
  bannerTh?: string;
  subBannerEn?: string;
  subBannerTh?: string;
  subBannerRightEn?: string;
  subBannerRightTh?: string;
  /**
   * The quest card on the list screen. Absent on every quest that predates the
   * slot — the card falls back to the hero banner, which is 16:9 and crops
   * into the card's cover frame.
   */
  cardBannerEn?: string;
  cardBannerTh?: string;
  scoring?: QuestScoring | null;
  /**
   * The quest's own cash prize per rank (`rewards`), the list the payout pays
   * from. Absent when the quest carries none: the page then shows no prize
   * rather than an invented one.
   */
  prizes?: readonly QuestPrize[];
};

/** One paid rank of a quest, in whole baht. */
export type QuestPrize = { rank: number; reward: number };

export type QuestScoringState = "shadow" | "live" | "frozen";

/**
 * Public, customer-safe scoring policy metadata supplied by the active Quest.
 *
 * This decoder is intentionally exact and fail-closed. Unknown policies, states,
 * or incomplete timing windows must preserve the legacy customer experience
 * rather than making a provisional-points claim the API did not authorize.
 */
export type QuestScoring = {
  policy: "tracked_pending_v1";
  state: QuestScoringState;
  projectionVersion: number;
  windowStartAt: string;
  windowEndExclusiveAt: string;
  arrivalGraceEndAt: string;
  frozenAt: string | null;
};

export type QuestMyRankValues = {
  rankValue: string;
  pointsValue: string;
  spendingValue: string;
  specialTasksValue: string;
  /** Numeric placement, >= 1. The card needs it to find the row above. */
  rank: number;
  /** Numeric total, for the distance-to-next-place bar. */
  points: number;
};

export type QuestPointSumMonth = {
  key: string;
  label: string;
  points: number;
};

export function mapQuestLeaderboardRows(
  payload: unknown,
  // undefined -> keep EVERY ranked row (the leaderboard tab lists all participants);
  // a number caps the result (e.g. history top-10 views).
  topN?: number,
): QuestLeaderboardRow[] {
  if (!Array.isArray(payload)) return [];
  const ranked =
    typeof topN === "number" ? payload.slice(0, Math.max(0, topN)) : payload;
  return ranked
    .map((raw, index) => {
      if (!isRecord(raw)) return null;
      const name = truncateName(firstText(raw.username) ?? "");
      const point = toFiniteNumber(raw.point) ?? 0;
      // key: prefer a stable id, fall back to index. NEVER surface email.
      const key = firstText(raw.user_id, raw._id) ?? `row-${index}`;
      return { key, name, points: formatCount(point), pointsAmount: point };
    })
    .filter((row): row is QuestLeaderboardRow => row !== null);
}

export function mapMyQuestRank(payload: unknown): QuestMyRankValues | null {
  const row = Array.isArray(payload) ? payload[0] : payload;
  if (!isRecord(row)) return null;
  // The backend returns rank=0 (findIndex(-1)+1) with no point field when the authed user
  // has no qualifying points in the window — i.e. they are UNRANKED. Only a rank >= 1 is a
  // real placement; anything else maps to null so the card shows the honest signed-out
  // zeros ("-"/"0") instead of a fabricated "0th".
  const rank = toFiniteNumber(row.rank);
  if (rank == null || rank < 1) return null;
  const point = toFiniteNumber(row.point);

  const specialTasks =
    (toFiniteNumber(row.extra_point_received) ?? 0) +
    (toFiniteNumber(row.extra_point_referral) ?? 0) +
    (toFiniteNumber(row.bonus_over_300_received) ?? 0) +
    (toFiniteNumber(row.point_social_reward) ?? 0);
  const totalPoints = point ?? 0;
  const spending = totalPoints - specialTasks;

  return {
    rankValue: rank == null ? "-" : ordinal(rank),
    pointsValue: formatCount(totalPoints),
    spendingValue: formatCount(spending),
    specialTasksValue: formatCount(specialTasks),
    rank,
    points: totalPoints,
  };
}

/**
 * What the My Rank card can honestly say about the place above (founder call 2026-08-14).
 *
 * `"30 points to reach 5th"` is a claim about ANOTHER member's score. Every path that
 * cannot prove it returns null and the card draws no bar and no sentence — an estimate
 * here would be a number the member could act on and be wrong about.
 *
 * Null when: the member is unranked, the leaderboard was not fetched, it is too short to
 * contain the place above them, or the row above somehow scores no higher (a mis-sorted
 * payload must not render a negative gap).
 */
export type QuestRankProgress =
  | { kind: "leading" }
  | {
      kind: "chasing";
      /** Points still needed. Always >= 1. */
      gap: number;
      /** Ordinal of the place being chased, e.g. "5th". */
      nextRankLabel: string;
      /** 0-1, my score against theirs — what the bar fills to. */
      progress: number;
    };

export function resolveQuestRankProgress(
  mine: Pick<QuestMyRankValues, "rank" | "points"> | null | undefined,
  leaderboard: readonly QuestLeaderboardRow[],
): QuestRankProgress | null {
  if (!mine || !Number.isFinite(mine.rank) || mine.rank < 1) return null;
  if (mine.rank === 1) return { kind: "leading" };

  // Rank is 1-based, so the place above sits two back in a 0-based array.
  const above = leaderboard[mine.rank - 2];
  if (!above) return null;

  const gap = above.pointsAmount - mine.points;
  // `<= 0` covers both a tie and a payload sorted the wrong way. Neither is a target.
  if (!Number.isFinite(gap) || gap <= 0) return null;

  return {
    kind: "chasing",
    gap,
    nextRankLabel: ordinal(mine.rank - 1),
    progress: above.pointsAmount > 0 ? mine.points / above.pointsAmount : 0,
  };
}

export function questLiveRankLeaderboardPayload(payload: unknown): unknown {
  return isRecord(payload) ? payload.leaderboard : undefined;
}

export function questLiveRankMyRankPayload(payload: unknown): unknown {
  return isRecord(payload) ? payload.my_rank : undefined;
}

export function mapQuestWindow(payload: unknown): QuestWindow | null {
  const row = Array.isArray(payload) ? payload[0] : payload;
  if (!isRecord(row)) return null;
  const scoring = mapQuestScoring(row);
  // The tracked-pending policy defines instants in Asia/Bangkok business time.
  // Its July window begins at 2026-06-30T17:00Z, which is July 1 in Bangkok;
  // formatting that instant as UTC would query the wrong day. The end is
  // exclusive, so the inclusive route date is the Bangkok date immediately
  // before that boundary.
  const startPath = scoring
    ? formatBangkokQuestDate(scoring.windowStartAt)
    : formatQuestDate(row.start_date);
  const endPath = scoring
    ? formatBangkokQuestDate(scoring.windowEndExclusiveAt, -1)
    : formatQuestDate(row.end_date);
  if (!startPath || !endPath) return null;
  return {
    startPath,
    endPath,
    ...optional("questId", namedCustomerQuestId(firstText(row._id))),
    ...optional("bannerEn", firstText(row.banner_en)),
    ...optional("bannerTh", firstText(row.banner_th)),
    ...optional("subBannerEn", firstText(row.sub_banner_en)),
    ...optional("subBannerTh", firstText(row.sub_banner_th)),
    ...optional("subBannerRightEn", firstText(row.sub_banner_right_en)),
    ...optional("subBannerRightTh", firstText(row.sub_banner_right_th)),
    ...optional("cardBannerEn", firstText(row.card_banner_en)),
    ...optional("cardBannerTh", firstText(row.card_banner_th)),
    scoring,
    ...prizesOf(row.rewards),
  };
}

/**
 * The quest's `rewards` as prizes, ordered by rank. Fail-closed: a row that is
 * not a whole rank from 1 with a positive baht amount is dropped, and so is a
 * second row for a rank already seen, so the page never shows a prize the quest
 * does not pay. A row with no currency is the baht default.
 */
function prizesOf(raw: unknown): { prizes: readonly QuestPrize[] } | Record<string, never> {
  if (!Array.isArray(raw)) return {};
  const byRank = new Map<number, number>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const { currency, rank, reward } = entry;
    if (typeof rank !== "number" || !Number.isInteger(rank) || rank < 1) continue;
    if (typeof reward !== "number" || !Number.isFinite(reward) || reward <= 0) continue;
    // As the payout reads it: case and spacing do not change the currency.
    if (currency !== undefined && String(currency).trim().toUpperCase() !== "THB") continue;
    if (!byRank.has(rank)) byRank.set(rank, reward);
  }
  if (byRank.size === 0) return {};
  const prizes = [...byRank.entries()].sort(([a], [b]) => a - b).map(([rank, reward]) => ({ rank, reward }));
  return { prizes };
}

/**
 * The window for ONE named quest, taken from the live quest list.
 *
 * `get-quest-open` answers "THE quest" and the server picks it — pinned to
 * GoGoQuest, so a sponsor page asking that question is handed the monthly
 * campaign's dates and banner. `quests-live` carries every running quest, so
 * the page that knows which quest it is showing selects its own row.
 *
 * Null rather than a fallback when the id is missing from the list: a page
 * built from another quest's window would show the wrong dates, the wrong
 * banner and the wrong board, and look entirely convincing doing it.
 */
export function questWindowForQuestId(
  payload: unknown,
  questId: string | undefined,
): QuestWindow | null {
  if (!questId || !Array.isArray(payload)) return null;
  const row = payload.find(
    (entry) =>
      isRecord(entry) &&
      String((entry as Record<string, unknown>)._id) === questId,
  );
  return row ? mapQuestWindow(row) : null;
}

export function mapQuestScoring(payload: unknown): QuestScoring | null {
  const row = Array.isArray(payload) ? payload[0] : payload;
  if (!isRecord(row) || !isRecord(row.scoring)) return null;

  const scoring = row.scoring;
  const state = scoring.state;
  const projectionVersion = scoring.projection_version;
  const windowStartAt = nonEmptyText(scoring.window_start_at);
  const windowEndExclusiveAt = nonEmptyText(scoring.window_end_exclusive_at);
  const arrivalGraceEndAt = nonEmptyText(scoring.arrival_grace_end_at);
  const frozenAt =
    scoring.frozen_at === null ? null : nonEmptyText(scoring.frozen_at);

  if (
    scoring.policy !== "tracked_pending_v1" ||
    (state !== "shadow" && state !== "live" && state !== "frozen") ||
    typeof projectionVersion !== "number" ||
    !Number.isInteger(projectionVersion) ||
    projectionVersion < 1 ||
    !windowStartAt ||
    !windowEndExclusiveAt ||
    !arrivalGraceEndAt ||
    frozenAt === undefined ||
    !isInstant(windowStartAt) ||
    !isInstant(windowEndExclusiveAt) ||
    !isInstant(arrivalGraceEndAt) ||
    (frozenAt !== null && !isInstant(frozenAt)) ||
    new Date(windowStartAt).getTime() >=
      new Date(windowEndExclusiveAt).getTime() ||
    new Date(windowEndExclusiveAt).getTime() >=
      new Date(arrivalGraceEndAt).getTime() ||
    (state === "frozen") !== (frozenAt !== null)
  ) {
    return null;
  }

  return {
    policy: "tracked_pending_v1",
    state,
    projectionVersion,
    windowStartAt,
    windowEndExclusiveAt,
    arrivalGraceEndAt,
    frozenAt,
  };
}

/**
 * Maps GET /point/get-my-point-sum-all-month. Despite the name, each row is a
 * quest publication window (`start`/`end`/`sumPoint`), not a calendar month.
 * Labels are [year][month] (founder call 2026-08-14); the picker keeps the full range.
 */
export function mapMyQuestPointSumMonths(
  payload: unknown,
): QuestPointSumMonth[] {
  if (!isRecord(payload) || !Array.isArray(payload.point)) return [];
  const rows: QuestPointSumMonth[] = [];
  for (const raw of payload.point) {
    if (!isRecord(raw)) continue;
    const startPath = formatQuestDate(raw.start) ?? firstDatePath(raw.start);
    const endPath = formatQuestDate(raw.end) ?? firstDatePath(raw.end);
    if (!startPath || !endPath) continue;
    const points = toFiniteNumber(raw.sumPoint) ?? 0;
    // [year][month] for the bar axis (founder call 2026-08-14) — NOT the picker's full
    // range, which still spells out the days.
    const label = formatQuestPeriodYearMonth({ startPath, endPath });
    if (!label) continue;
    rows.push({
      key: `${startPath}_${endPath}`,
      label,
      points,
    });
  }
  return rows;
}

/**
 * Mirrors the prod gogocash_app ListRank truncation exactly:
 *   len <= 11 -> slice(0,3) + "..." + slice(-3)
 *   len  > 11 -> slice(0,6) + "..." + slice(-6)   (formatAddress(name, 6, 6))
 */
function truncateName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 11) {
    return `${trimmed.slice(0, 3)}...${trimmed.slice(-3)}`;
  }
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-6)}`;
}

function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(
    value,
  );
}

/**
 * Ordinal suffix — intentionally mirrors prod's naive rule (only exact 1/2/3 get
 * st/nd/rd, everything else -> th) so the beta My Rank string matches app.gogocash.co.
 */
function ordinal(rank: number): string {
  const suffix =
    rank === 1 ? "st" : rank === 2 ? "nd" : rank === 3 ? "rd" : "th";
  return `${rank}${suffix}`;
}

// UTC YYYY-MM-DD. The quest window is defined at T00:00:00.000Z, so UTC yields the
// canonical date and is timezone-safe (these exact params were verified against
// api-beta /point/check-points). Returns null for an unparseable value.
function formatQuestDate(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Asia/Bangkok is UTC+07:00 year-round. Shift the instant before reading UTC
// fields so this remains deterministic in Node, browsers, Hermes, and any host
// timezone. `offsetMs=-1` converts an exclusive midnight boundary to the prior
// inclusive Bangkok calendar date.
function formatBangkokQuestDate(value: string, offsetMs = 0): string | null {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  const bangkok = new Date(instant.getTime() + offsetMs + 7 * 60 * 60 * 1000);
  const year = bangkok.getUTCFullYear();
  const month = String(bangkok.getUTCMonth() + 1).padStart(2, "0");
  const day = String(bangkok.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function optional<K extends string>(
  key: K,
  value: string | undefined,
): Record<K, string> | Record<string, never> {
  return value ? ({ [key]: value } as Record<K, string>) : {};
}

function firstText(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value))
      return String(value);
  }
  return undefined;
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isInstant(value: string): boolean {
  return !Number.isNaN(new Date(value).getTime());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Accept already-canonical YYYY-MM-DD without going through Date parsing. */
function firstDatePath(value: unknown): string | null {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? value
    : null;
}
