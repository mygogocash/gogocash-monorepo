import { formatDate } from "@/lib/dateFormat";
import {
  historyFromScorePoints,
  scoreHistoryQuery,
  type ScoreRange,
} from "@/lib/scoreHistoryRange";
import { CYCLE_LABEL, planCycle } from "@/lib/subscriptionCycle";
import type {
  CreditScore,
  CreditTier,
  MembershipTier,
  ScoringConfig,
  Subscription,
  SubscriptionPlan,
  UserMembership,
} from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeParts, formatMoney } from "../format";
import {
  ADMIN_ROLE_WORDS,
  type AdminRoleKey,
  type StatusTone,
} from "../ui/statusTones";

export type { ScoreRange };
export { historyFromScorePoints, scoreHistoryQuery };

/**
 * Board 3A, "Benefits and scoring" (MemberC, benefits view): the cards, the
 * billing rows, the score chart's drawing and the audit lines, from the same
 * reads the classic Benefits tab uses.
 */

export type BenefitRow = { label: string; value: string; info?: boolean };

export type BenefitCardModel = {
  title: string;
  sub: string;
  pill: { label: string; tone: StatusTone } | null;
  /** The card's 2px frame: plus for GoGoPass Plus, info or violet by cycle. */
  frame: "plus" | "info" | "violet" | "line";
  rows: readonly BenefitRow[];
  rows2: readonly BenefitRow[];
  admin: { href: string; label: string };
  empty: string | null;
  /** The date Add days moves, as stored. */
  nextBilling: string;
};

const STATUS_PILL: Record<string, { label: string; tone: StatusTone }> = {
  active: { label: "Active", tone: "positive" },
  trialing: { label: "Trialing", tone: "info" },
  pending: { label: "Pending", tone: "warning" },
  past_due: { label: "Past due", tone: "warning" },
  paused: { label: "Paused", tone: "neutral" },
  expired: { label: "Expired", tone: "neutral" },
  cancelled: { label: "Cancelled", tone: "danger" },
};

function statusPill(status: string) {
  return STATUS_PILL[status] ?? { label: status, tone: "neutral" as const };
}

function period(from: string, to: string): string {
  return `${formatDate(from)} to ${formatDate(to)}`;
}

function autoRenew(on: boolean): BenefitRow {
  return on
    ? { label: "Auto-renew", value: "Yes", info: true }
    : { label: "Auto-renew", value: "No" };
}

const isPlus = (name: string | undefined) => /plus/i.test(name ?? "");

export function membershipCard(
  m: UserMembership | null,
  tier?: MembershipTier,
): BenefitCardModel {
  const admin = { href: "/membership", label: "Open membership admin" };
  if (!m) {
    return {
      title: "Membership",
      sub: "Membership",
      pill: null,
      frame: "line",
      rows: [],
      rows2: [],
      admin,
      empty: "No membership.",
      nextBilling: "",
    };
  }
  return {
    title: m.tierName,
    sub: "Membership",
    pill: statusPill(m.status),
    frame: isPlus(m.tierName) ? "plus" : "line",
    rows: [
      { label: "Period", value: period(m.startDate, m.expiryDate) },
      {
        label: "Next billing",
        value: m.autoRenew ? formatDate(m.expiryDate) : "—",
      },
      autoRenew(m.autoRenew),
    ],
    rows2: tier
      ? [
          { label: "Cashback", value: `${tier.cashbackRate}%` },
          {
            label: "Monthly cap",
            value: formatMoney(tier.maxCashbackPerMonth),
          },
        ]
      : [],
    admin,
    empty: null,
    nextBilling: m.expiryDate,
  };
}

/**
 * Trial use from the billing read (#4069). Only `used` is a positive fact.
 * Every other value, including a payload that already says "not used", is
 * `unknown`: the ledger starts the day it is switched on, so absence is not
 * proof the member never trialled.
 */
function trialLineValue(
  trialDays: number | null | undefined,
  status: unknown,
): string {
  const word = status === "used" ? "used" : "unknown";
  const days =
    typeof trialDays === "number" &&
    Number.isInteger(trialDays) &&
    trialDays >= 0
      ? trialDays
      : null;
  return days === null ? word : `${days} days (${word})`;
}

export function subscriptionCard(
  s: Subscription | null,
  plan?: SubscriptionPlan,
  trialStatus: unknown = "unknown",
): BenefitCardModel {
  const admin = { href: "/subscription", label: "Open subscription admin" };
  if (!s) {
    return {
      title: "Subscription",
      sub: "Subscription",
      pill: null,
      frame: "line",
      rows: [],
      rows2: [],
      admin,
      empty: "No subscription.",
      nextBilling: "",
    };
  }
  // The plan's own cycle when the read carries it; else the name's (#5286).
  const cycle = s.billingCycle ?? planCycle(s.planName);
  return {
    title: CYCLE_LABEL[cycle],
    sub: "Subscription",
    pill: s.status ? statusPill(s.status) : null,
    frame: cycle === "annual" ? "violet" : "info",
    // No auto-renew and no grace days: the API stores neither (#5286).
    rows: [
      { label: "Period", value: period(s.startDate, s.nextBillingDate) },
      { label: "Next billing", value: formatDate(s.nextBillingDate) },
    ],
    rows2: [
      {
        label: "Trial",
        value: trialLineValue(plan?.trialDays, trialStatus),
      },
    ],
    admin,
    empty: null,
    nextBilling: s.nextBillingDate,
  };
}

export type BillingLine = {
  id: string;
  date: string;
  benefit: string;
  benefitTone: StatusTone;
  amount: string;
  method: string;
  status: string;
  statusTone: StatusTone;
};

/**
 * Membership and subscription dates are not payments. The history table reads
 * the billing ledger only (#4069); these arguments stay so a caller cannot
 * quietly rebuild the old invented rows.
 */
export function billingLines(
  _m: UserMembership | null,
  _tier: MembershipTier | undefined,
  _s: Subscription | null,
): BillingLine[] {
  return [];
}

/** Shown when the ledger is off or has no rows for this member (#4069). */
export const BILLING_EMPTY_STATE = "No billing records yet.";

const BILLING_EVENT_TYPES = [
  "initial",
  "renewal",
  "product_change",
  "cancel",
  "uncancel",
  "billing_issue",
  "expiration",
  "refund",
  "refund_reversed",
  "transfer",
] as const;

type BillingEventType = (typeof BILLING_EVENT_TYPES)[number];

const BILLING_EVENT_TYPE_SET: ReadonlySet<string> = new Set(
  BILLING_EVENT_TYPES,
);

const STORE_LABEL: Readonly<Record<string, string>> = {
  app_store: "App Store",
  mac_app_store: "Mac App Store",
  play_store: "Play Store",
  stripe: "Stripe",
  promotional: "Promotional",
  amazon: "Amazon",
  rc_billing: "Web",
};

const CURRENCY_CODE = /^[A-Z]{3}$/;

/**
 * Same exponents as `toMinorUnits` in
 * `apps/api/src/customer-billing/gogopass-billing-ledger.money.ts`.
 * A 3-decimal currency is not shown: the money helper prints two places and
 * would round the third.
 */
const ZERO_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "PYG",
  "RWF",
  "UGX",
  "UYI",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);

const THREE_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
  "BHD",
  "IQD",
  "JOD",
  "KWD",
  "LYD",
  "OMR",
  "TND",
]);

function currencyExponent(code: string): 0 | 2 | 3 {
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
}

/** Exact decimal text for `formatMoney`, or null when showing it would round. */
function minorDecimal(priceMinor: number, exponent: 0 | 2 | 3): string | null {
  switch (exponent) {
    case 0:
      return String(priceMinor);
    case 2: {
      const negative = priceMinor < 0;
      const abs = negative ? -priceMinor : priceMinor;
      const whole = Math.trunc(abs / 100);
      const fraction = String(abs % 100).padStart(2, "0");
      return `${negative ? "-" : ""}${whole}.${fraction}`;
    }
    case 3:
      return null;
    default: {
      const unreachable: never = exponent;
      return unreachable;
    }
  }
}

export type MemberBillingRead = {
  /** Raw rows. The member link is read only to drop another member's row. */
  rows: readonly unknown[];
  trialStatus: unknown;
  recording: boolean;
};

/**
 * The admin billing page, allowlisted. Amounts stay integer minor units.
 * A body that is not the page shape reads as an empty ledger.
 */
export function readMemberBillingPayload(body: unknown): MemberBillingRead {
  const page =
    body && typeof body === "object"
      ? (body as Record<string, unknown>)
      : undefined;
  const trial =
    page?.trial && typeof page.trial === "object"
      ? (page.trial as Record<string, unknown>).status
      : undefined;
  return {
    rows: Array.isArray(page?.data) ? page.data : [],
    trialStatus: trial,
    recording: page?.recording === true,
  };
}

/**
 * Integer minor units, then the redesign money helper. The scale is the
 * currency's own exponent (satang for THB, whole yen for JPY). No float
 * division and no new rounding: 4900 THB is "49.00", 4950 THB is "49.50",
 * 1200 JPY is "1,200.00". A 3-decimal currency prints the empty value,
 * because the helper would round the third digit. Anything that is not a
 * safe integer, or a currency that is not a 3-letter code, does the same.
 */
export function formatBillingAmount(
  priceMinor: unknown,
  currency: unknown,
): string {
  if (typeof priceMinor !== "number" || !Number.isSafeInteger(priceMinor)) {
    return EMPTY_VALUE;
  }
  const code =
    typeof currency === "string" ? currency.trim().toUpperCase() : "";
  if (!CURRENCY_CODE.test(code)) return EMPTY_VALUE;
  const decimal = minorDecimal(priceMinor, currencyExponent(code));
  return decimal === null ? EMPTY_VALUE : formatMoney(decimal, code);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function safeText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let stripped = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) continue;
    stripped += value.charAt(i);
  }
  const trimmed = stripped.trim();
  if (!trimmed || trimmed.length > 120) return null;
  return trimmed;
}

function linkedMemberId(row: Record<string, unknown>): string | null {
  const linked = row.user_id ?? row.userId;
  return typeof linked === "string" && linked.trim() ? linked.trim() : null;
}

function isBillingEventType(value: string): value is BillingEventType {
  return BILLING_EVENT_TYPE_SET.has(value);
}

function eventPresentation(type: BillingEventType): {
  label: string;
  tone: StatusTone;
} {
  switch (type) {
    case "initial":
      return { label: "Initial", tone: "positive" };
    case "renewal":
      return { label: "Renewal", tone: "positive" };
    case "product_change":
      return { label: "Plan change", tone: "info" };
    case "cancel":
      return { label: "Cancelled", tone: "neutral" };
    case "uncancel":
      return { label: "Reactivated", tone: "positive" };
    case "billing_issue":
      return { label: "Billing issue", tone: "warning" };
    case "expiration":
      return { label: "Expired", tone: "neutral" };
    case "refund":
      return { label: "Refund", tone: "danger" };
    case "refund_reversed":
      return { label: "Refund reversed", tone: "warning" };
    case "transfer":
      return { label: "Transfer", tone: "neutral" };
    default: {
      const unreachable: never = type;
      return unreachable;
    }
  }
}

function statusOf(
  eventType: unknown,
  sandbox: boolean,
): { label: string; tone: StatusTone } {
  const known =
    typeof eventType === "string" && isBillingEventType(eventType)
      ? eventPresentation(eventType)
      : { label: "Unknown", tone: "neutral" as const };
  if (!sandbox) return known;
  return { label: `${known.label} · Sandbox`, tone: known.tone };
}

function methodOf(store: unknown): string {
  const raw = safeText(store);
  if (!raw) return "Unknown";
  return STORE_LABEL[raw] ?? raw.replace(/_/g, " ");
}

function benefitOf(row: Record<string, unknown>, eventType: unknown): string {
  const product = safeText(row.product_id);
  const next = safeText(row.new_product_id);
  if (eventType === "product_change" && product && next) {
    return `${product} → ${next}`;
  }
  if (product) return product;
  return "GoGoPass";
}

function billingLineFromRow(row: unknown, userId: string): BillingLine | null {
  const record = asRecord(row);
  if (!record) return null;
  const linked = linkedMemberId(record);
  if (linked && linked !== userId) return null;
  const id = safeText(record.id);
  if (!id) return null;
  const occurred =
    typeof record.occurred_at === "string" ? record.occurred_at : "";
  const benefit = benefitOf(record, record.event_type);
  const status = statusOf(record.event_type, record.environment === "sandbox");
  return {
    id,
    date: formatDate(occurred),
    benefit,
    benefitTone: /plus/i.test(benefit) ? "plus" : "info",
    amount: formatBillingAmount(record.price_minor, record.currency),
    method: methodOf(record.store),
    status: status.label,
    statusTone: status.tone,
  };
}

/**
 * Ledger rows for one member (#4069). An anonymized account shows nothing,
 * even if a row arrived. A row whose member link names someone else is
 * dropped. Membership dates are not an input: there is nothing to invent.
 */
export function billingHistoryLines(
  rows: readonly unknown[],
  options: { userId: string; anonymized: boolean },
): BillingLine[] {
  if (options.anonymized) return [];
  const lines: BillingLine[] = [];
  for (const row of rows) {
    const line = billingLineFromRow(row, options.userId);
    if (line) lines.push(line);
  }
  return lines;
}

export type BillingFilter = {
  benefit: string;
  status: string;
  method: string;
  search: string;
};

export function filterBillingLines(
  lines: readonly BillingLine[],
  filter: BillingFilter,
): BillingLine[] {
  const search = filter.search.trim().toLowerCase();
  return lines.filter(
    (line) =>
      (!filter.benefit || line.benefit === filter.benefit) &&
      (!filter.status || line.status === filter.status) &&
      (!filter.method || line.method === filter.method) &&
      (!search ||
        line.benefit.toLowerCase().includes(search) ||
        line.amount.toLowerCase().includes(search)),
  );
}

export type ScoreChartModel = {
  note: string;
  label: string;
  yLabels: string[];
  xLabels: string[];
  gridPath: string;
  areaPath: string;
  linePath: string;
  dotPath: string;
};

const RANGE: Record<ScoreRange, { note: string; months: number | null }> = {
  "3M": { note: "Last 3 months", months: 3 },
  "6M": { note: "Last 6 months", months: 6 },
  "1Y": { note: "Last 12 months", months: 12 },
  All: { note: "Since the account opened", months: null },
};

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * The board's score drawing, 600 by 180: one point per month, gridlines every
 * 50 points with 10 points of room, the area under the line in accent-soft.
 * When `alreadyRanged` is set, the rows already match the pressed window
 * (from `getScoreHistory`) and are not sliced again.
 */
export function scoreChart(
  history: CreditScore["history"],
  range: ScoreRange,
  options?: { alreadyRanged?: boolean },
): ScoreChartModel | null {
  const sorted = [...history].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
  );
  const { note, months } = RANGE[range];
  const shown =
    options?.alreadyRanged || !months ? sorted : sorted.slice(-months);
  if (shown.length < 2) return null;
  const vals = shown.map((point) => point.score);
  const lo = Math.floor((Math.min(...vals) - 10) / 50) * 50;
  const hi = Math.ceil((Math.max(...vals) + 10) / 50) * 50;
  const ticks: number[] = [];
  for (let v = hi; v >= lo; v -= 50) ticks.push(v);
  const px = (i: number) => 8 + i * (584 / (shown.length - 1));
  const py = (score: number) => 170 - ((score - lo) / (hi - lo)) * 160;
  const pts = shown.map(
    (point, i) => [px(i).toFixed(1), py(point.score).toFixed(1)] as const,
  );
  const linePath = `M${pts.map(([x, y]) => `${x} ${y}`).join("L")}`;
  const first = pts[0] as readonly [string, string];
  const last = pts[pts.length - 1] as readonly [string, string];
  return {
    note,
    label: `Credit score, ${note.toLowerCase()}: from ${vals[0]} to ${vals[vals.length - 1]}`,
    yLabels: ticks.map(String),
    xLabels: shown.map((point) => {
      const date = new Date(point.date);
      const month = MONTHS[date.getUTCMonth()] ?? "";
      return shown.length > 12
        ? `${month} ${String(date.getUTCFullYear() % 100).padStart(2, "0")}`
        : month;
    }),
    gridPath: ticks.map((v) => `M0 ${py(v).toFixed(1)}H600`).join(""),
    linePath,
    areaPath: `${linePath}L${last[0]} 170L${first[0]} 170Z`,
    dotPath: pts
      .map(
        ([x, y]) =>
          `M${(Number(x) - 3.5).toFixed(1)} ${y}a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0`,
      )
      .join(""),
  };
}

export function factorBars(
  factors: CreditScore["factors"],
): { name: string; meta: string; pct: string }[] {
  const max = Math.max(1, ...factors.map((factor) => factor.contribution));
  return factors.map((factor) => ({
    name: factor.name,
    meta: `weight ${Math.round(factor.weight * 100)}% · +${Math.round(factor.contribution)} pts`,
    pct: `${Math.round((factor.contribution / max) * 100)}%`,
  }));
}

// The API's default bands (#959), when the configuration has not loaded.
const DEFAULT_BANDS: Record<CreditTier, [number, number]> = {
  bronze: [0, 200],
  silver: [201, 500],
  gold: [501, 800],
  platinum: [801, 1000],
};

const capitalise = (text: string) =>
  text ? `${text[0]?.toUpperCase()}${text.slice(1)}` : text;

export function tierStat(
  tier: CreditTier | undefined,
  config: ScoringConfig | undefined,
): { value: string; sub: string } {
  const key = tier ?? "bronze";
  const name = capitalise(key);
  const band = config?.tiers.find((entry) => entry.name.toLowerCase() === key);
  // #4070: the live detail now carries the stored tier, which can sit outside
  // the four bands (the API's "none" for a member never scored, or a renamed
  // band). With no band to quote, show the name alone instead of crashing.
  const bounds: readonly [number, number] | undefined = band
    ? [band.min, band.max]
    : DEFAULT_BANDS[key];
  if (!bounds) return { value: name, sub: "" };
  const [min, max] = bounds;
  return { value: name, sub: `${name} is ${min} to ${max}` };
}

export type AuditEntry = {
  adminId: string;
  /**
   * #4070: the acting admin's name and role, stored on each override from
   * this change on. Older rows carry only the admin id.
   */
  adminLabel?: string;
  adminRole?: string;
  fromScore: number;
  toScore: number;
  reason: string;
  timestamp: string;
};

export type AuditLine = {
  id: string;
  date: string;
  time: string;
  change: string;
  reason: string;
  by: string;
  /**
   * #4070: the stored admin id, shown under the name because an admin can
   * change their display name. Set only when the row carries a name.
   */
  byId?: string;
};

/**
 * "nok.s · Approver" as board 3A draws it (#4070). An older row shows its
 * stored admin id and no role; a row no admin made (an automatic recompute)
 * shows the empty value.
 */
const auditBy = (entry: AuditEntry) => {
  const who = entry.adminLabel || entry.adminId || EMPTY_VALUE;
  const stored = (entry.adminRole ?? "").trim();
  // Super Admin has one spelling on every pill (ADMIN_ROLE_WORDS).
  const role =
    ADMIN_ROLE_WORDS[stored.replace(/_/g, "") as AdminRoleKey] ??
    capitalise(stored.replace(/_/g, " "));
  return role ? `${who} · ${role}` : who;
};

export function auditLines(audit: readonly AuditEntry[]): AuditLine[] {
  return audit.map((entry, index) => {
    const when = formatDateTimeParts(entry.timestamp);
    return {
      id: String(index),
      date: when.date,
      time: when.time,
      change: `${entry.fromScore} → ${entry.toScore}`,
      reason: capitalise(entry.reason.replace(/_/g, " ")),
      by: auditBy(entry),
      byId: entry.adminLabel && entry.adminId ? entry.adminId : undefined,
    };
  });
}
