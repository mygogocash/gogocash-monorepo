import { cutMoney2 } from "@gogocash/contracts";

import { formatDate } from "@/lib/dateFormat";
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

import { formatDateTimeParts, formatMoney } from "../format";
import type { StatusTone } from "../ui/statusTones";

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
  const admin = { href: "/membership", label: "Open membership admin →" };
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
            value: `${tier.maxCashbackPerMonth.toLocaleString("en-US")} THB`,
          },
        ]
      : [],
    admin,
    empty: null,
    nextBilling: m.expiryDate,
  };
}

export function subscriptionCard(
  s: Subscription | null,
  plan?: SubscriptionPlan,
): BenefitCardModel {
  const admin = { href: "/subscription", label: "Open subscription admin →" };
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
  const cycle = planCycle(s.planName);
  return {
    title: CYCLE_LABEL[cycle],
    sub: "Subscription",
    pill: statusPill(s.status),
    frame: cycle === "annual" ? "violet" : "info",
    rows: [
      { label: "Period", value: period(s.startDate, s.nextBillingDate) },
      { label: "Next billing", value: formatDate(s.nextBillingDate) },
      autoRenew(s.autoRenew),
    ],
    rows2: plan
      ? [
          { label: "Trial", value: `${plan.trialDays} days` },
          { label: "Grace period", value: `${plan.gracePeriodDays} days` },
        ]
      : [],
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

const METHOD_LABEL: Record<string, string> = {
  card: "Card",
  promptpay: "PromptPay",
  wallet: "Wallet",
};

const BILLING_STATUS: Record<string, { label: string; tone: StatusTone }> = {
  paid: { label: "Paid", tone: "positive" },
  scheduled: { label: "Scheduled", tone: "info" },
  failed: { label: "Failed", tone: "danger" },
};

type RawBilling = {
  date: string;
  amount: number;
  status: "paid" | "scheduled";
  method: string;
  benefit: string;
  benefitTone: StatusTone;
};

/**
 * The classic tab's combined history: each benefit's start (paid) and its
 * next date (scheduled). No billing record is read; see the server ticket.
 */
export function billingLines(
  m: UserMembership | null,
  tier: MembershipTier | undefined,
  s: Subscription | null,
): BillingLine[] {
  const raw: RawBilling[] = [];
  if (m) {
    const amount = tier?.monthlyPrice ?? 0;
    const benefit = m.tierName || "Membership";
    const benefitTone: StatusTone = isPlus(benefit) ? "plus" : "neutral";
    raw.push(
      {
        date: m.startDate,
        amount,
        status: "paid",
        method: "Credit card",
        benefit,
        benefitTone,
      },
      {
        date: m.expiryDate,
        amount,
        status: "scheduled",
        method: "Cash",
        benefit,
        benefitTone,
      },
    );
  }
  if (s) {
    const cycle = planCycle(s.planName);
    const benefit = `${CYCLE_LABEL[cycle]} Sub`;
    const benefitTone: StatusTone = cycle === "annual" ? "violet" : "info";
    raw.push(
      {
        date: s.startDate,
        amount: s.amount,
        status: "paid",
        method: s.paymentMethod,
        benefit,
        benefitTone,
      },
      {
        date: s.nextBillingDate,
        amount: s.amount,
        status: "scheduled",
        method: s.paymentMethod,
        benefit,
        benefitTone,
      },
    );
  }
  return raw
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        new Date(b.row.date).getTime() - new Date(a.row.date).getTime() ||
        a.index - b.index,
    )
    .map(({ row, index }) => {
      const status = BILLING_STATUS[row.status] ?? {
        label: row.status,
        tone: "neutral" as const,
      };
      return {
        id: String(index),
        date: formatDate(row.date),
        benefit: row.benefit,
        benefitTone: row.benefitTone,
        amount: formatMoney(cutMoney2(row.amount).toFixed(2)),
        method: METHOD_LABEL[row.method.toLowerCase()] ?? row.method,
        status: status.label,
        statusTone: status.tone,
      };
    });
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

export type ScoreRange = "3M" | "6M" | "1Y" | "All";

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
 */
export function scoreChart(
  history: CreditScore["history"],
  range: ScoreRange,
): ScoreChartModel | null {
  const sorted = [...history].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
  );
  const { note, months } = RANGE[range];
  const shown = months ? sorted.slice(-months) : sorted;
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
  const [min, max] = band ? [band.min, band.max] : DEFAULT_BANDS[key];
  return { value: name, sub: `${name} is ${min} to ${max}` };
}

export type AuditEntry = {
  adminId: string;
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
      by: entry.adminId,
    };
  });
}
