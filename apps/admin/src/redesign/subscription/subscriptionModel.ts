/**
 * Page 27 · Subscription (#4213): the words, numbers and checks the page
 * draws, kept out of the components so each rule has its own test.
 *
 * The page reads the typed client in `@/lib/api/adminModulesApi` (stats,
 * plans, the subscriptions list, one subscription, the cancel action), the
 * same calls the classic page makes. Nothing here does money arithmetic:
 * amounts are printed as the server sent them.
 */
import type { getSubscriptionStats } from "@/lib/api/adminModulesApi";
import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeParts, formatMoney } from "../format";
import type { FilterBarOption } from "../ui/FilterBar";
import type { StatusName, StatusTone } from "../ui/statusTones";
import type { SummaryTotal } from "../ui/SummaryFrames";

/** Shared with the classic page, so a save on either refreshes both. */
export const SUBSCRIPTION_QUERY_ROOT = ["admin", "subscription"] as const;

export const SUBSCRIPTION_PAGE_SIZE = 10;

/**
 * The Active frame's free-trial line. Decided 1 Nov 2026 (owner question 5
 * on #4361, option A): subscription records carry no trial marker, so there
 * is nothing to count and no request is made for it.
 */
export const FREE_TRIAL_NOT_AVAILABLE = "On a free trial: Not available";

/** What `getSubscriptionStats` resolves to. */
type SubscriptionStats = Awaited<ReturnType<typeof getSubscriptionStats>>;

type Payment = { date: string; amount: number; status: string };

export type SubscriptionPill =
  { status: StatusName } | { label: string; tone: StatusTone };

/* ---------- Status words (decision 2, 27 Oct) ---------- */

const STATUS_PILLS: Record<Subscription["status"], SubscriptionPill> = {
  active: { status: "Active" },
  trialing: { status: "Free trial" },
  past_due: { status: "Payment failed" },
  paused: { status: "Paused" },
  // No kit name for Cancelled; the board draws it in the danger pair.
  cancelled: { label: "Cancelled", tone: "danger" },
};

function isKnownStatus(value: string): value is Subscription["status"] {
  return Object.hasOwn(STATUS_PILLS, value);
}

/** "on_hold" > "On hold": a status the page does not know, in sentence case. */
function sentenceCase(value: string): string {
  const words = value.replace(/_/g, " ").trim().toLowerCase();
  if (!words) return EMPTY_VALUE;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function subscriptionStatusPill(status: string): SubscriptionPill {
  if (isKnownStatus(status)) return STATUS_PILLS[status];
  return { label: sentenceCase(status), tone: "neutral" };
}

/** The status in words: never "Trialing" or "Past due". */
export function subscriptionStatusWords(status: string): string {
  const pill = subscriptionStatusPill(status);
  return "status" in pill ? pill.status : pill.label;
}

export type StatusFilter = "" | Subscription["status"];

export const STATUS_FILTER_OPTIONS: readonly FilterBarOption[] = [
  { value: "", label: "Any status" },
  ...(["active", "trialing", "past_due", "paused", "cancelled"] as const).map(
    (value) => ({ value, label: subscriptionStatusWords(value) }),
  ),
];

export function parseStatusFilter(value: string): StatusFilter {
  return isKnownStatus(value) ? value : "";
}

/* ---------- Frames ---------- */

const COUNT = new Intl.NumberFormat("en-US");

function membersUnit(count: number): string {
  return count === 1 ? "member" : "members";
}

/** "66,518.00": the money format's number, the currency drawn as the unit. */
function amountFigure(amount: number): string {
  const text = formatMoney(amount, "THB");
  return text === EMPTY_VALUE ? EMPTY_VALUE : text.replace(/ THB$/, "");
}

export function subscriptionFrames(stats: SubscriptionStats): SummaryTotal[] {
  return [
    {
      label: "Active subscriptions",
      value: COUNT.format(stats.activeSubscriptions),
      unit: membersUnit(stats.activeSubscriptions),
      foot: FREE_TRIAL_NOT_AVAILABLE,
    },
    {
      label: "Cancelled",
      value: COUNT.format(stats.cancelledSubscriptions),
      unit: membersUnit(stats.cancelledSubscriptions),
      foot: "Since the plans started",
    },
    {
      label: "Value of active plans",
      value: amountFigure(stats.activePlanValue),
      unit: "THB",
      foot: "Each active plan at its price",
    },
  ];
}

/* ---------- Plans ---------- */

type BillingCycle = SubscriptionPlan["billingCycle"];

const CYCLES: Record<
  BillingCycle,
  { option: string; running: string; price: string }
> = {
  monthly: { option: "Every month", running: "every month", price: "a month" },
  quarterly: {
    option: "Every 3 months",
    running: "every 3 months",
    price: "every 3 months",
  },
  annual: { option: "Every year", running: "every year", price: "a year" },
};

export const BILLING_OPTIONS: readonly FilterBarOption[] = (
  ["monthly", "quarterly", "annual"] as const
).map((value) => ({ value, label: CYCLES[value].option }));

function isCycle(value: string): value is BillingCycle {
  return Object.hasOwn(CYCLES, value);
}

/** "every month", for "Cashback Pro · every month". */
export function cycleWords(cycle: string): string {
  return isCycle(cycle) ? CYCLES[cycle].running : sentenceCase(cycle);
}

/** "79.00 THB a month". */
export function priceWords(plan: SubscriptionPlan): string {
  const money = formatMoney(plan.price);
  return isCycle(plan.billingCycle)
    ? `${money} ${CYCLES[plan.billingCycle].price}`
    : money;
}

/** "7 days", "1 day", or "None" for 0. */
export function daysWords(days: number): string {
  if (!Number.isFinite(days)) return EMPTY_VALUE;
  if (days === 0) return "None";
  return `${COUNT.format(days)} ${days === 1 ? "day" : "days"}`;
}

export function planStatusPill(status: string): SubscriptionPill {
  if (status === "active") return { label: "On", tone: "positive" };
  if (status === "draft") return { status: "Draft" };
  if (status === "archived") return { status: "Archived" };
  return { label: sentenceCase(status), tone: "neutral" };
}

/** The empty value of the Plan filter. */
export const PLAN_FILTER_ALL = "";

/**
 * The Plan filter. The list call filters by billing cycle (`plan=monthly`),
 * as the classic page's Plan filter does, so the choices are the cycles the
 * plans use, each once, in plan order.
 */
export function planFilterOptions(
  plans: readonly SubscriptionPlan[],
): FilterBarOption[] {
  const seen = new Set<BillingCycle>();
  const options: FilterBarOption[] = [
    { value: PLAN_FILTER_ALL, label: "All plans" },
  ];
  for (const plan of plans) {
    if (!isCycle(plan.billingCycle) || seen.has(plan.billingCycle)) continue;
    seen.add(plan.billingCycle);
    options.push({
      value: plan.billingCycle,
      label: CYCLES[plan.billingCycle].option,
    });
  }
  return options;
}

/* ---------- The subscriptions list ---------- */

export type SubscriptionsFilters = {
  page: number;
  search: string;
  status: StatusFilter;
  plan: string;
};

/** The `getSubscriptions` call: only the filters that are set. */
export function subscriptionsQuery({
  page,
  search,
  status,
  plan,
}: SubscriptionsFilters) {
  return {
    page,
    limit: SUBSCRIPTION_PAGE_SIZE,
    ...(search ? { search } : {}),
    ...(status ? { status } : {}),
    ...(plan ? { plan } : {}),
  };
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

/**
 * A date some days later. A date-only string stays date-only on its calendar
 * day; a timestamp moves by whole days. Unreadable input gives null.
 */
export function addDays(value: string, days: number): string | Date | null {
  const dateOnly = DATE_ONLY.exec(value);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    return new Date(
      Date.UTC(Number(year), Number(month) - 1, Number(day) + days),
    )
      .toISOString()
      .slice(0, 10);
  }
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time + days * DAY_MS);
}

function dateWords(value: string | Date | null): string {
  return formatDateTimeParts(value).date;
}

function planOf(
  row: Pick<Subscription, "planId">,
  plans: readonly SubscriptionPlan[],
): SubscriptionPlan | undefined {
  return plans.find((plan) => plan.id === row.planId);
}

/**
 * When the grace after a failed payment ends: the due date plus the plan's
 * grace days. Null when the plan or the date is unknown.
 */
function graceEnds(
  dueDate: string,
  plan: SubscriptionPlan | undefined,
): string | null {
  if (!plan || !Number.isFinite(plan.gracePeriodDays)) return null;
  const end = addDays(dueDate, plan.gracePeriodDays);
  return end === null ? null : dateWords(end);
}

/**
 * The line under Started. A paused subscription has no date for when it
 * paused in this read, so it has no second line.
 */
export function startedSubLine(
  row: Subscription,
  plans: readonly SubscriptionPlan[],
): string | null {
  const next = dateWords(row.nextBillingDate);
  switch (row.status) {
    case "active":
      return row.autoRenew ? `Renews ${next}` : `Ends ${next}`;
    case "trialing":
      return `Trial ends ${next}`;
    case "past_due": {
      const until = graceEnds(row.nextBillingDate, planOf(row, plans));
      return until ? `Retry until ${until}` : `Payment due ${next}`;
    }
    case "cancelled":
      return `Ends ${next}`;
    default:
      return null;
  }
}

export function renewalWords(autoRenew: boolean): string {
  return autoRenew ? "Auto-renew on" : "Auto-renew off";
}

/** D3: the username, else the user ID. Never the email. */
export function memberWords(row: Pick<Subscription, "userName" | "userId">) {
  const name = typeof row.userName === "string" ? row.userName.trim() : "";
  return name || row.userId;
}

/* ---------- One subscriber ---------- */

const FAILED_PAYMENT = new Set(["failed", "declined"]);

const PAYMENT_WORDS: Record<string, string> = {
  paid: "paid",
  failed: "declined",
  declined: "declined",
  scheduled: "scheduled",
  trial: "free trial",
  trialing: "free trial",
};

/** The latest failed payment in the history, or null. */
export function failedPayment(history: readonly Payment[]): Payment | null {
  let latest: Payment | null = null;
  for (const payment of history) {
    if (!FAILED_PAYMENT.has(payment.status)) continue;
    if (!latest || Date.parse(payment.date) > Date.parse(latest.date)) {
      latest = payment;
    }
  }
  return latest;
}

/** "79.00 THB · declined". */
export function paymentLine(payment: Payment): string {
  const words =
    PAYMENT_WORDS[payment.status] ??
    payment.status.replace(/_/g, " ").trim().toLowerCase();
  return `${formatMoney(payment.amount)} · ${words}`;
}

/** Under the panel's name: "Cashback Pro · payment failed". */
export function panelSubLine(row: Subscription): string {
  return `${row.planName} · ${subscriptionStatusWords(row.status).toLowerCase()}`;
}

/** "Cashback Pro · every month", or the name alone for an unknown plan. */
export function planLine(
  row: Subscription,
  plans: readonly SubscriptionPlan[],
): string {
  const plan = planOf(row, plans);
  return plan
    ? `${row.planName} · ${cycleWords(plan.billingCycle)}`
    : row.planName;
}

/** The panel's Next payment row, or Ends for a plan that will not renew. */
export function nextPaymentItem(row: Subscription): {
  label: string;
  value: string;
} {
  const date = dateWords(row.nextBillingDate);
  if (row.status === "paused") {
    return { label: "Next payment", value: "Not while paused" };
  }
  if (
    row.status === "cancelled" ||
    (row.status === "active" && !row.autoRenew)
  ) {
    return { label: "Ends", value: date };
  }
  return {
    label: "Next payment",
    value: `${date} · ${formatMoney(row.amount)}`,
  };
}

/**
 * The Payment failed note. The failed payment's date comes from the history
 * once it has loaded, else the due date; the grace end needs the plan.
 */
export function failedNotice(
  row: Subscription,
  history: readonly Payment[] | null,
  plans: readonly SubscriptionPlan[],
): string {
  const due =
    (history ? failedPayment(history)?.date : null) ?? row.nextBillingDate;
  const failed = `The payment on ${dateWords(due)} failed.`;
  const until = graceEnds(due, planOf(row, plans));
  return until
    ? `${failed} Grace ends ${until}; then the plan pauses.`
    : failed;
}

/** The pop-up's line under "Edit plan: …". */
export function subscribersLine(count: number): string {
  if (count === 0) return "No active subscribers.";
  return `${COUNT.format(count)} active ${count === 1 ? "subscriber" : "subscribers"}.`;
}

/* ---------- The plan pop-up (board 1B) ---------- */

export type PlanDraft = {
  name: string;
  status: SubscriptionPlan["status"];
  billingCycle: BillingCycle;
  price: string;
  trialDays: string;
  graceDays: string;
};

export const PLAN_STATUS_OPTIONS: readonly {
  value: SubscriptionPlan["status"];
  label: string;
}[] = [
  { value: "draft", label: "Draft" },
  { value: "active", label: "On" },
  { value: "archived", label: "Archived" },
];

export type PlanDraftField = "name" | "price" | "trialDays" | "graceDays";

export type PlanDraftProblems = Partial<Record<PlanDraftField, string>>;

const PRICE_TEXT = /^\d{1,9}(?:\.\d{1,2})?$/;
const DAYS_TEXT = /^\d{1,4}$/;

const PRICE_RULE = "A price in THB, 0 or more, up to 2 decimals, no commas.";
const DAYS_RULE = "Whole days, 0 or more.";

/** Add a plan opens empty as a draft; Edit opens the plan's own values. */
export function planDraftFrom(plan: SubscriptionPlan | null): PlanDraft {
  if (!plan) {
    return {
      name: "",
      status: "draft",
      billingCycle: "monthly",
      price: "",
      trialDays: "0",
      graceDays: "0",
    };
  }
  return {
    name: plan.name,
    status: plan.status,
    billingCycle: plan.billingCycle,
    price: Number.isFinite(plan.price) ? plan.price.toFixed(2) : "",
    trialDays: String(plan.trialDays),
    graceDays: String(plan.gracePeriodDays),
  };
}

/** Numbers compare by value, so "79" and "79.00" are no change. */
function sameNumber(a: string, b: string): boolean {
  if (a.trim() === b.trim()) return true;
  const left = Number(a);
  const right = Number(b);
  return (
    a.trim() !== "" &&
    b.trim() !== "" &&
    Number.isFinite(left) &&
    left === right
  );
}

export function planDraftChanged(draft: PlanDraft, original: PlanDraft) {
  return (
    draft.name !== original.name ||
    draft.status !== original.status ||
    draft.billingCycle !== original.billingCycle ||
    !sameNumber(draft.price, original.price) ||
    !sameNumber(draft.trialDays, original.trialDays) ||
    !sameNumber(draft.graceDays, original.graceDays)
  );
}

export function planDraftProblems(draft: PlanDraft): PlanDraftProblems {
  const problems: PlanDraftProblems = {};
  if (!draft.name.trim()) problems.name = "Give the plan a name.";
  if (!PRICE_TEXT.test(draft.price.trim())) problems.price = PRICE_RULE;
  if (!DAYS_TEXT.test(draft.trialDays.trim())) problems.trialDays = DAYS_RULE;
  if (!DAYS_TEXT.test(draft.graceDays.trim())) problems.graceDays = DAYS_RULE;
  return problems;
}

/**
 * The body for `postSubscriptionPlan` / `putSubscriptionPlan`. An edit keeps
 * the plan's other fields; a new plan sends an empty id (the server names
 * it) and no features.
 */
export function planBodyFrom(
  draft: PlanDraft,
  base: SubscriptionPlan | null,
): SubscriptionPlan {
  const fields = {
    name: draft.name.trim(),
    billingCycle: draft.billingCycle,
    price: Number(draft.price.trim()),
    trialDays: Number(draft.trialDays.trim()),
    gracePeriodDays: Number(draft.graceDays.trim()),
    status: draft.status,
  };
  if (base) return { ...base, ...fields };
  return { id: "", ...fields, features: {}, subscriberCount: 0 };
}
