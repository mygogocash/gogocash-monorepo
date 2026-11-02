/**
 * Words, numbers and request shapes for the Credit score page (#4211). Pure:
 * no React, no requests.
 *
 * The scoring set-up comes in two shapes. The API (credit-scores.service.ts
 * `toPublicConfig`) answers four 0-1 weights that must sum to 1
 * (`assertValidWeights`) and tiers with `min_score` / `max_score` that cover 0
 * to `max_score` with no gap (`assertValidTiers`). The admin mock
 * (mockAdminFeatures.ts) still answers the classic page's older shape: three
 * percent weights and `min` / `max` tiers. The page reads both and saves back
 * in the shape it read, so it works on the mock and on the API alike.
 */
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

/** React Query keys for every read on this page. */
export const CREDIT_QUERY_ROOT = ["admin", "credit-score-v2"] as const;

/** The list asks for 20 rows a page, the API's own default. */
export const CREDIT_PAGE_SIZE = 20;

/** The API's `max_score` when the stored set-up has none. */
export const DEFAULT_MAX_SCORE = 1000;

/**
 * The bonus the API adds to a GoGoPass member's stored score, capped at the
 * top score: `GOGOPASS_BOOST_PERCENT` in
 * `apps/api/src/customer-billing/gogopass-benefits.ts`, applied by
 * `applyGoGoPassRatingBoost`. The admin detail read does not send it yet
 * (#5294), so the page says it in words (review M1 on #5252, round 3).
 */
export const GOGOPASS_BONUS_PERCENT = 20;

/** The reasons an admin picks from when changing a score (board 1C). */
export const SCORE_REASONS = [
  "Goodwill",
  "Fraud review",
  "Support adjustment",
  "Other",
] as const;

/** Decision 1 on #4211: the server's tier names, used when the set-up has not loaded. */
const SERVER_TIERS = ["Bronze", "Silver", "Gold", "Platinum"] as const;

/** The API writes this reason on a score it worked out itself. */
const WORKED_OUT_REASON = "auto_recompute_on_read";

/** The weight the API's `calculateScore` uses for a key the stored set-up leaves out. */
const API_DEFAULT_WEIGHT = 0.25;

const COUNT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** `18,240`; `33.33`. */
export function formatCount(value: number): string {
  return COUNT.format(value);
}

export type WeightPart = { key: string; label: string; percent: number };

export type ScoreTier = {
  name: string;
  min: number;
  max: number;
  /** Stored with each API tier; sent back unchanged when the limits move. */
  color: string | null;
};

export type ScoringConfig = {
  /** `api`: four 0-1 weights; `legacy`: the admin mock's three percents. */
  shape: "api" | "legacy";
  weights: WeightPart[];
  /** Lowest first. */
  tiers: ScoreTier[];
  maxScore: number;
};

/**
 * The API's weights in the order `calculateScore` adds them, with the
 * breakdown key each one fills.
 */
const API_WEIGHTS = [
  {
    key: "conversion_count",
    label: "Transactions",
    part: "weighted_conversion",
  },
  { key: "total_spend", label: "Spend", part: "weighted_spend" },
  { key: "referral_count", label: "Referrals", part: "weighted_referral" },
  { key: "account_age_days", label: "Account age", part: "weighted_age" },
] as const;

const LEGACY_WEIGHTS = [
  { key: "transactionWeight", label: "Transactions" },
  { key: "referralWeight", label: "Referrals" },
  { key: "membershipWeight", label: "Membership" },
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A 0-1 fraction as a percent with at most two decimals: 0.333 is 33.3. */
function fractionToPercent(fraction: number): number {
  return Math.round(fraction * 10_000) / 100;
}

function readTiers(
  raw: unknown,
  minKey: string,
  maxKey: string,
): ScoreTier[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const tiers: ScoreTier[] = [];
  for (const item of raw) {
    if (!isRecord(item)) return null;
    const min = finite(item[minKey]);
    const max = finite(item[maxKey]);
    const name = typeof item.name === "string" ? item.name : "";
    if (min === null || max === null || name.trim() === "") return null;
    tiers.push({
      name,
      min,
      max,
      color: typeof item.color === "string" ? item.color : null,
    });
  }
  return tiers.sort((a, b) => a.min - b.min);
}

/** The scoring set-up from `GET /admin/credit-scores/config`, or null when unreadable. */
export function scoringConfigFromApi(raw: unknown): ScoringConfig | null {
  if (!isRecord(raw)) return null;
  if (LEGACY_WEIGHTS.some((weight) => finite(raw[weight.key]) !== null)) {
    const tiers = readTiers(raw.tiers, "min", "max");
    if (!tiers) return null;
    return {
      shape: "legacy",
      weights: LEGACY_WEIGHTS.map((weight) => ({
        key: weight.key,
        label: weight.label,
        percent: finite(raw[weight.key]) ?? 0,
      })),
      tiers,
      maxScore: tiers[tiers.length - 1].max,
    };
  }
  const tiers = readTiers(raw.tiers, "min_score", "max_score");
  if (!tiers) return null;
  const weights = isRecord(raw.weights) ? raw.weights : {};
  return {
    shape: "api",
    weights: API_WEIGHTS.map((weight) => ({
      key: weight.key,
      label: weight.label,
      percent: fractionToPercent(
        finite(weights[weight.key]) ?? API_DEFAULT_WEIGHT,
      ),
    })),
    tiers,
    maxScore: finite(raw.max_score) ?? DEFAULT_MAX_SCORE,
  };
}

/* ---------- Board 1B: weights on edit mode ---------- */

/** What the admin typed: a percent per weight, and the upper limit of every tier but the top one. */
export type ScoringDraft = {
  weights: Record<string, string>;
  limits: string[];
};

export function draftFrom(config: ScoringConfig): ScoringDraft {
  return {
    weights: Object.fromEntries(
      config.weights.map((weight) => [weight.key, String(weight.percent)]),
    ),
    limits: config.tiers.slice(0, -1).map((tier) => String(tier.max)),
  };
}

const PERCENT = /^\d{1,3}(?:\.\d{1,2})?$/;
const WHOLE = /^\d+$/;

/** A percent in hundredths (33.33 is 3333), or null when it is not 0 to 100 with two decimals at most. */
function percentHundredths(text: string): number | null {
  const trimmed = text.trim();
  if (!PERCENT.test(trimmed)) return null;
  const hundredths = Math.round(Number(trimmed) * 100);
  return hundredths <= 10_000 ? hundredths : null;
}

export type DraftCheck = {
  /** The running total in hundredths of a percent; null while a weight is unreadable. */
  totalHundredths: number | null;
  weightErrors: Record<string, string>;
  /** One per editable limit, in tier order. */
  limitErrors: (string | null)[];
  /** A weight differs from the stored one; only then are the weights judged and sent. */
  weightsDirty: boolean;
  /** A tier limit differs from the stored one. */
  limitsDirty: boolean;
  dirty: boolean;
  /**
   * Save weights: something changed, every limit holds, and, when a weight
   * changed, the weights add up to 100%. Untouched weights are not judged:
   * a stored 1/3, 1/3, 1/3, 0 reads 99.99% and is valid on the API.
   */
  canSave: boolean;
};

function limitValues(draft: ScoringDraft): (number | null)[] {
  return draft.limits.map((text) =>
    WHOLE.test(text.trim()) ? Number(text.trim()) : null,
  );
}

export function checkDraft(
  config: ScoringConfig,
  draft: ScoringDraft,
): DraftCheck {
  const weightErrors: Record<string, string> = {};
  let total: number | null = 0;
  for (const weight of config.weights) {
    const hundredths = percentHundredths(draft.weights[weight.key] ?? "");
    if (hundredths === null) {
      weightErrors[weight.key] = "A number from 0 to 100.";
      total = null;
    } else if (total !== null) {
      total += hundredths;
    }
  }

  const limits = limitValues(draft);
  const limitErrors = limits.map((value, index) => {
    if (value === null) return "Use a whole number.";
    const before = index === 0 ? null : limits[index - 1];
    if (before !== null && value <= before) {
      return `Must be above ${formatCount(before)}.`;
    }
    if (value >= config.maxScore) {
      return `Must be below ${formatCount(config.maxScore)}.`;
    }
    return null;
  });

  const weightsDirty = weightsChanged(config, draft);
  const start = draftFrom(config);
  const limitsDirty = limits.some(
    (value, index) => value !== Number(start.limits[index]),
  );
  const dirty = weightsDirty || limitsDirty;

  return {
    totalHundredths: total,
    weightErrors,
    limitErrors,
    weightsDirty,
    limitsDirty,
    dirty,
    canSave:
      dirty &&
      (!weightsDirty || total === 10_000) &&
      limitErrors.every((error) => error === null),
  };
}

/**
 * What Save weights confirms, named by what the save changed. New tier limits,
 * like new weights, reach a member only when their score is worked out again,
 * so a tier save says members keep their tier until then (review L2 on #5252,
 * round 3).
 */
export function savedNote(changed: {
  weights: boolean;
  limits: boolean;
}): string {
  const what =
    changed.weights && changed.limits
      ? "Weights and tier limits"
      : changed.limits
        ? "Tier limits"
        : "Weights";
  const until = changed.limits
    ? "; until then each member keeps the tier they hold now"
    : "";
  return `${what} saved. They apply the next time each member's score is worked out${until}.`;
}

/** A typed weight differs from the stored one, as the draft started it. */
function weightsChanged(config: ScoringConfig, draft: ScoringDraft): boolean {
  const start = draftFrom(config);
  return config.weights.some(
    (weight) =>
      percentHundredths(draft.weights[weight.key] ?? "") !==
      percentHundredths(start.weights[weight.key]),
  );
}

/** The tiers with the typed limits: each starts one above the last, the top one ends at the top score. */
function draftTiers(config: ScoringConfig, draft: ScoringDraft): ScoreTier[] {
  const limits = limitValues(draft);
  return config.tiers.map((tier, index) => ({
    ...tier,
    min: index === 0 ? 0 : (limits[index - 1] ?? 0) + 1,
    max:
      index === config.tiers.length - 1
        ? config.maxScore
        : (limits[index] ?? tier.max),
  }));
}

/**
 * The `PUT /admin/credit-scores/config` body, in the shape the set-up was read
 * in. The API takes 0-1 fractions and merges a partial update: the weights go
 * only when one changed, so a tier-only save never writes back the rounded
 * percents or undoes another admin's weights. It carries each tier's benefits
 * forward by name, so a tier is sent with its stored name and colour only,
 * and only when a limit moved. Call only when `checkDraft(...).canSave`.
 */
export function configBody(
  config: ScoringConfig,
  draft: ScoringDraft,
): Record<string, unknown> {
  const hundredths = (key: string) =>
    percentHundredths(draft.weights[key] ?? "") ?? 0;
  const tiers = draftTiers(config, draft);
  if (config.shape === "legacy") {
    return {
      ...Object.fromEntries(
        config.weights.map((weight) => [
          weight.key,
          hundredths(weight.key) / 100,
        ]),
      ),
      tiers: tiers.map((tier) => ({
        name: tier.name,
        min: tier.min,
        max: tier.max,
      })),
    };
  }
  const moved = tiers.some(
    (tier, index) =>
      tier.min !== config.tiers[index].min ||
      tier.max !== config.tiers[index].max,
  );
  return {
    ...(weightsChanged(config, draft)
      ? {
          weights: Object.fromEntries(
            config.weights.map((weight) => [
              weight.key,
              hundredths(weight.key) / 10_000,
            ]),
          ),
        }
      : {}),
    ...(moved
      ? {
          tiers: tiers.map((tier) => ({
            name: tier.name,
            min_score: tier.min,
            max_score: tier.max,
            color: tier.color ?? "",
          })),
        }
      : {}),
  };
}

/* ---------- Board 1A: the tier frames ---------- */

/** "Gold" for "gold"; "No tier" for a member the API stores as `none`. */
export function tierWords(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "none") return "No tier";
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export type TierFrame = {
  /** What the list's `tier` filter sends: the tier's name in the set-up. */
  key: string;
  label: string;
  /** Members in the tier; null until the counts load, never 0 for unknown. */
  count: number | null;
  /** "Score 0 to 200"; null without the set-up. */
  range: string | null;
};

/**
 * One frame per tier, lowest first. The counts are keyed by the stored tier
 * name (`GET /admin/credit-scores/summary`); a tier no member holds has no
 * key, so it counts 0. Members with no tier (`none`) have no frame.
 *
 * A frame's count is what its own filter shows. The API's list matches `tier`
 * exactly, so on the API's shape (and before the set-up loads) a count
 * counts only under its exact tier name; a member stored as "gold" under a
 * set-up tier "Gold" is in no frame, as in the list. The admin mock's
 * set-up and rows say "gold" while its counts say "Gold", so the mock's shape
 * matches whatever the case (review L5 on #5252).
 */
export function tierFrames(
  config: ScoringConfig | null,
  counts: Record<string, number> | null,
): TierFrame[] {
  const tiers: { name: string; range: string | null }[] = config
    ? config.tiers.map((tier) => ({
        name: tier.name,
        range: `Score ${formatCount(tier.min)} to ${formatCount(tier.max)}`,
      }))
    : SERVER_TIERS.map((name) => ({ name, range: null }));
  const keys = counts ? Object.keys(counts) : [];
  const anyCase = config?.shape === "legacy";
  return tiers.map(({ name, range }) => {
    const stored =
      keys.find((key) => key === name) ??
      (anyCase
        ? keys.find((key) => key.toLowerCase() === name.toLowerCase())
        : undefined);
    return {
      key: name,
      label: tierWords(name),
      count: counts ? (stored !== undefined ? counts[stored] : 0) : null,
      range,
    };
  });
}

/* ---------- The list ---------- */

export type CreditFilters = {
  search: string;
  /** A tier frame's key, or "" for every tier. */
  tier: string;
  minScore: number | null;
  maxScore: number | null;
};

type Query = Record<string, string | number>;

function filterQuery(filters: CreditFilters, withTier: boolean): Query {
  const query: Query = {};
  if (filters.search) query.search = filters.search;
  if (withTier && filters.tier) query.tier = filters.tier;
  if (filters.minScore !== null) query.minScore = filters.minScore;
  if (filters.maxScore !== null) query.maxScore = filters.maxScore;
  return query;
}

/** `GET /admin/credit-scores`: the filters that are set, highest score first (the API's own order). */
export function creditListQuery(filters: CreditFilters, page: number): Query {
  return { page, limit: CREDIT_PAGE_SIZE, ...filterQuery(filters, true) };
}

/** `GET /admin/credit-scores/summary`: the list's filters except the tier, which each frame sets. */
export function creditSummaryQuery(filters: CreditFilters): Query {
  return filterQuery(filters, false);
}

export type CreditRow = {
  userId: string;
  /** D3: the username; null when the account has none. */
  username: string | null;
  email: string;
  score: number;
  /** As stored: "Gold", or `none`. */
  tier: string;
  /**
   * When the score last changed. The API's list sends no such time (its
   * `createdAt` is when the account was opened), so this is null there.
   */
  updatedAt: string | null;
};

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function creditRowFromApi(raw: unknown): CreditRow {
  const row = isRecord(raw) ? raw : {};
  const username = text(row.username ?? row.userName).trim();
  const updated = text(row.lastUpdated);
  return {
    userId: text(row._id ?? row.userId),
    username: username || null,
    email: text(row.email),
    score: finite(row.credit_score ?? row.currentScore) ?? 0,
    tier: text(row.credit_tier ?? row.tier),
    updatedAt: updated || null,
  };
}

export type CreditPage = {
  rows: CreditRow[];
  total: number;
  /**
   * The answer carries each member's score-change time (`lastUpdated`). The
   * admin mock does; the API's list does not yet (#5279), so the page draws
   * the Updated column as waiting on the server rather than a column of dashes.
   */
  updatedSent: boolean;
};

/** The API answers `{ data, meta: { total } }`; the admin mock `{ data, total }`. */
export function creditPageFromApi(raw: unknown): CreditPage {
  if (!isRecord(raw) || !Array.isArray(raw.data)) {
    return { rows: [], total: 0, updatedSent: false };
  }
  const meta = isRecord(raw.meta) ? raw.meta : raw;
  const rows = raw.data.map(creditRowFromApi);
  return {
    rows,
    total: finite(meta.total) ?? rows.length,
    updatedSent: raw.data.some(
      (item) => isRecord(item) && "lastUpdated" in item,
    ),
  };
}

export type ScoreRange = {
  min: number | null;
  max: number | null;
  fromError: string | null;
  toError: string | null;
};

function wholeScore(textValue: string, maxScore: number): number | null {
  const trimmed = textValue.trim();
  if (!WHOLE.test(trimmed)) return null;
  const value = Number(trimmed);
  return value <= maxScore ? value : null;
}

/** Score from / to: whole numbers from 0 to the top score; a range that ends below its start reads neither end. */
export function scoreRange(
  fromText: string,
  toText: string,
  maxScore: number,
): ScoreRange {
  const rule = `A whole number from 0 to ${formatCount(maxScore)}.`;
  const from = fromText.trim() === "" ? null : wholeScore(fromText, maxScore);
  const to = toText.trim() === "" ? null : wholeScore(toText, maxScore);
  const fromError = fromText.trim() !== "" && from === null ? rule : null;
  const toError = toText.trim() !== "" && to === null ? rule : null;
  if (from !== null && to !== null && to < from) {
    return {
      min: null,
      max: null,
      fromError,
      toError: `Must be ${formatCount(from)} or more.`,
    };
  }
  return { min: from, max: to, fromError, toError };
}

export type EmptyWords = { title: string; text: string; filtered: boolean };

/** Board 1D: what the empty list says, by the filters that emptied it. */
export function emptyWords(
  filters: CreditFilters,
  tierLabel: string | null,
): EmptyWords {
  const ranged = filters.minScore !== null || filters.maxScore !== null;
  const set = [filters.search !== "", filters.tier !== "", ranged].filter(
    Boolean,
  ).length;
  if (set === 0) {
    return {
      title: "No members yet",
      text: "Members show here once they have a credit score.",
      filtered: false,
    };
  }
  if (set > 1) {
    return {
      title: "No member matches these filters",
      text: "Try a wider score range, or clear the filters.",
      filtered: true,
    };
  }
  if (filters.search) {
    return {
      title: "No member matches this search",
      text: "Check the name or email.",
      filtered: true,
    };
  }
  if (filters.tier) {
    return {
      title: "No member in this tier",
      text: `Nobody is in ${tierLabel ?? tierWords(filters.tier)} today.`,
      filtered: true,
    };
  }
  const { minScore, maxScore } = filters;
  const range =
    minScore !== null && maxScore !== null
      ? `${formatCount(minScore)} to ${formatCount(maxScore)}`
      : minScore !== null
        ? `${formatCount(minScore)} or more`
        : `${formatCount(maxScore ?? 0)} or less`;
  return {
    title: "No member in this score range",
    text: `Nobody scores ${range} today.`,
    filtered: true,
  };
}

/* ---------- Board 1C: one member opened ---------- */

export type ScorePart = {
  key: string;
  label: string;
  percent: number;
  /** The part's points out of the top score. */
  points: number;
  /** How full the part is, 0 to 1: the bar. */
  share: number;
};

/**
 * What the score is made of, from the breakdown `GET
 * /admin/credit-scores/:userId` works out now: each weighted part times the
 * top score. Null when the set-up is not the API's or a part is missing.
 */
export function scoreParts(
  config: ScoringConfig,
  breakdown: unknown,
): ScorePart[] | null {
  if (config.shape !== "api" || !isRecord(breakdown)) return null;
  const parts: ScorePart[] = [];
  for (const weight of API_WEIGHTS) {
    const weighted = finite(breakdown[weight.part]);
    const set = config.weights.find((item) => item.key === weight.key);
    if (weighted === null || !set) return null;
    const fraction = set.percent / 100;
    parts.push({
      key: weight.key,
      label: weight.label,
      percent: set.percent,
      points: Math.round(weighted * config.maxScore),
      share: fraction > 0 ? Math.min(1, Math.max(0, weighted / fraction)) : 0,
    });
  }
  return parts;
}

/** One `creditscoreaudits` row as `getCreditScoreAudit` reads it. */
export type ScoreAuditRow = {
  adminId: string;
  adminLabel: string;
  adminRole: string;
  fromScore: number;
  toScore: number;
  reason: string;
  timestamp: string;
};

export type HistoryLine = { key: string; when: string; text: string };

/** History, newest first: the new score, then why and who. */
export function historyLines(rows: readonly ScoreAuditRow[]): HistoryLine[] {
  return rows.map((row, index) => {
    const score = formatCount(row.toScore);
    if (row.reason === WORKED_OUT_REASON) {
      return {
        key: String(index),
        when: row.timestamp,
        text: `${score} · worked out again`,
      };
    }
    const why = row.reason.trim() || "Changed";
    const who = row.adminLabel.trim() || row.adminId.trim();
    return {
      key: String(index),
      when: row.timestamp,
      text: who ? `${score} · ${why} by ${who}` : `${score} · ${why}`,
    };
  });
}

/** New score: a whole number from 0 to the top score; empty is no value and no error yet. */
export function newScoreCheck(
  textValue: string,
  maxScore: number,
): { value: number | null; error: string | null } {
  if (textValue.trim() === "") return { value: null, error: null };
  const value = wholeScore(textValue, maxScore);
  return value === null
    ? {
        value: null,
        error: `A whole number from 0 to ${formatCount(maxScore)}.`,
      }
    : { value, error: null };
}

/* ---------- Who may change what ---------- */

/** `PUT /admin/credit-scores/config` is `@Roles('superadmin')`. */
export function canEditScoring(apiRole: unknown): boolean {
  return meetsApiRoleFloor(apiRole, "superadmin");
}

/** `PUT /admin/credit-scores/:userId/override` is `@Roles('approver')`. */
export function canChangeScore(apiRole: unknown): boolean {
  return meetsApiRoleFloor(apiRole, "approver");
}
