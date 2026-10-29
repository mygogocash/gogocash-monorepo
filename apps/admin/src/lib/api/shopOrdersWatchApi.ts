import client from "@/lib/axios/client";

/*
 * #3133 F2: the shop orders watch, one saved record per run
 * (`GET /admin/shop-orders-watch/runs`, HQ only). Counts, outcome and shop
 * names only. The API sends the partner label, the two rates and the period
 * already worked out; this mapper keeps nothing else, and drops any row that
 * is not well formed.
 */

export type ShopOrdersWatchVerdict = "flagged" | "near_miss" | "ok";

export type ShopOrdersWatchOutcome =
  | "not_enough_history"
  | "taps_unreadable"
  | "noop"
  | "nothing_judged"
  | "dry_run"
  | "sent"
  | "skipped"
  | "failed";

export type ShopOrdersWatchTapReadReason =
  "missing_index" | "timeout" | "other";

const OUTCOMES: readonly string[] = [
  "not_enough_history",
  "taps_unreadable",
  "noop",
  "nothing_judged",
  "dry_run",
  "sent",
  "skipped",
  "failed",
];
const VERDICTS: readonly string[] = ["flagged", "near_miss", "ok"];
const TAP_READ_REASONS: readonly string[] = [
  "missing_index",
  "timeout",
  "other",
];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** One run, without its shops: the row the page lists. */
export type ShopOrdersWatchRunSummary = {
  /** The Bangkok day, yyyy-mm-dd. */
  day: string;
  /** ISO time the run started; empty when the API did not say. */
  ranAt: string;
  mode: "dry-run" | "apply";
  status: ShopOrdersWatchOutcome;
  tapReadReason: ShopOrdersWatchTapReadReason | null;
  programmes: number;
  judged: number;
  flagged: number;
  nearMisses: number;
};

/** One judged shop of a run, with the counts and scores behind its verdict. */
export type ShopOrdersWatchShop = {
  partner: string;
  offerId: number;
  shop: string;
  verdict: ShopOrdersWatchVerdict;
  recentTaps: number;
  recentOrders: number;
  /** Orders per tap in the 14 days before, e.g. `83%`. */
  baselineRate: string;
  /** Orders per tap in the last 7 days, e.g. `63%`. */
  recentRate: string;
  expected: number;
  /** The share of the expected orders that did not arrive. */
  drop: number;
  /** Standard deviations below expected. */
  z: number;
};

/** One run in full: the summary, the period it judged, and its judged shops. */
export type ShopOrdersWatchRunDetail = ShopOrdersWatchRunSummary & {
  /** The last 7 days, `dd-mm-yyyy to dd-mm-yyyy`. */
  period: string;
  shops: ShopOrdersWatchShop[];
  /** Judged shops that were not kept, beyond the first 100. */
  shopsLeftOut: number;
};

export type ShopOrdersWatchReport = {
  /** Days a run is kept; 0 when the API did not say. */
  retentionDays: number;
  /** The newest runs, newest first. */
  runs: ShopOrdersWatchRunSummary[];
  /** The day asked for, else the newest run; null when there is none. */
  run: ShopOrdersWatchRunDetail | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A whole, non-negative count, or null. */
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

/** A finite number, or 0. Scores and drops can be negative. */
function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function oneOf<T extends string>(
  list: readonly string[],
  value: unknown,
): T | null {
  return typeof value === "string" && list.includes(value)
    ? (value as T)
    : null;
}

function toSummary(value: unknown): ShopOrdersWatchRunSummary | null {
  if (!isRecord(value)) return null;
  const day =
    typeof value.day === "string" && DAY.test(value.day) ? value.day : null;
  const status = oneOf<ShopOrdersWatchOutcome>(OUTCOMES, value.status);
  if (!day || !status) return null;
  return {
    day,
    ranAt: text(value.ran_at),
    mode: value.mode === "apply" ? "apply" : "dry-run",
    status,
    tapReadReason: oneOf<ShopOrdersWatchTapReadReason>(
      TAP_READ_REASONS,
      value.tap_read_reason,
    ),
    programmes: count(value.programmes) ?? 0,
    judged: count(value.judged) ?? 0,
    flagged: count(value.flagged) ?? 0,
    nearMisses: count(value.near_misses) ?? 0,
  };
}

function toShop(value: unknown): ShopOrdersWatchShop | null {
  if (!isRecord(value)) return null;
  const shop = text(value.shop).trim();
  const verdict = oneOf<ShopOrdersWatchVerdict>(VERDICTS, value.verdict);
  if (!shop || !verdict) return null;
  return {
    partner: text(value.partner),
    offerId: finite(value.offer_id),
    shop,
    verdict,
    recentTaps: count(value.recent_taps) ?? 0,
    recentOrders: count(value.recent_orders) ?? 0,
    baselineRate: text(value.baseline_rate),
    recentRate: text(value.recent_rate),
    expected: finite(value.expected),
    drop: finite(value.drop),
    z: finite(value.z),
  };
}

function toDetail(value: unknown): ShopOrdersWatchRunDetail | null {
  const summary = toSummary(value);
  if (!summary || !isRecord(value)) return null;
  const shops = Array.isArray(value.shops)
    ? value.shops.flatMap((item): ShopOrdersWatchShop[] => {
        const shop = toShop(item);
        return shop ? [shop] : [];
      })
    : [];
  return {
    ...summary,
    period: text(value.period),
    shops,
    shopsLeftOut: count(value.shops_left_out) ?? 0,
  };
}

/**
 * The saved runs. With no day, the newest run is the one shown; a day asks for
 * that day's run, or `run: null` when there is none.
 */
export async function getShopOrdersWatchRuns(
  day?: string,
): Promise<ShopOrdersWatchReport> {
  const { data } =
    day === undefined
      ? await client.get<unknown>("/admin/shop-orders-watch/runs")
      : await client.get<unknown>("/admin/shop-orders-watch/runs", {
          params: { day },
        });
  const body = isRecord(data) ? data : {};
  const runs = Array.isArray(body.runs)
    ? body.runs.flatMap((item): ShopOrdersWatchRunSummary[] => {
        const run = toSummary(item);
        return run ? [run] : [];
      })
    : [];
  return {
    retentionDays: count(body.retention_days) ?? 0,
    runs,
    run: toDetail(body.run),
  };
}
