/**
 * Page 27 · Subscription (#4213): the words, numbers and checks the page
 * draws, kept out of the components so each rule has its own test.
 *
 * The page reads the typed client in `@/lib/api/adminModulesApi` (stats,
 * plans, the subscriptions list, one subscription, the cancel action), the
 * same calls the classic page makes. Money is cut to 2 decimals, never
 * rounded (`cutMoney2`, #3106), and nothing here adds amounts up.
 *
 * The typed client maps the Nest API's snake_case plans and rows to the
 * shapes in `@/types/adminModules` (#5286). Every helper stays total: a field
 * a read did not carry draws as the empty value or "Unknown …", never a crash
 * and never the word "undefined". A fact the server does not store
 * (auto-renew, grace days) is never drawn as a guess: auto-renew waits on the
 * server, and grace days are not shown at all.
 */
import { cutMoney2 } from "@gogocash/contracts";

import type { getSubscriptionStats } from "@/lib/api/adminModulesApi";
import {
  SUBSCRIPTION_STATUSES,
  type Subscription,
  type SubscriptionPlan,
  type SubscriptionPlanInput,
  type SubscriptionPlanStatus,
  type SubscriptionStatus,
} from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeParts, formatMoney } from "../format";
import type { FilterBarOption } from "../ui/FilterBar";
import type { FormFieldOption } from "../ui/FormField";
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

/* ---------- Status words (decision 2, 27 Oct; #5286) ---------- */

/**
 * The four statuses the API stores. Free trial and Payment failed come back
 * when billing records them (founder, 4 Nov 2026, #5286).
 */
const STATUS_PILLS: Record<SubscriptionStatus, SubscriptionPill> = {
  active: { status: "Active" },
  paused: { status: "Paused" },
  // No kit name for Cancelled; the board draws it in the danger pair.
  cancelled: { label: "Cancelled", tone: "danger" },
  expired: { status: "Expired" },
};

function isKnownStatus(value: unknown): value is SubscriptionStatus {
  return typeof value === "string" && Object.hasOwn(STATUS_PILLS, value);
}

/**
 * "on_hold" > "On hold": a status the page does not know, in sentence case.
 * A value that is not text (a field the read did not carry) is "—".
 */
function sentenceCase(value: unknown): string {
  if (typeof value !== "string") return EMPTY_VALUE;
  const words = value.replace(/_/g, " ").trim().toLowerCase();
  if (!words) return EMPTY_VALUE;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A status the admin does not know (none is stored today) draws as "—". */
export function subscriptionStatusPill(
  status: string | null,
): SubscriptionPill {
  if (isKnownStatus(status)) return STATUS_PILLS[status];
  return { label: sentenceCase(status), tone: "neutral" };
}

export function subscriptionStatusWords(status: string | null): string {
  const pill = subscriptionStatusPill(status);
  return "status" in pill ? pill.status : pill.label;
}

export type StatusFilter = "" | SubscriptionStatus;

/** Only the statuses the API stores and its list filter accepts (#5286). */
export const STATUS_FILTER_OPTIONS: readonly FilterBarOption[] = [
  { value: "", label: "Any status" },
  ...SUBSCRIPTION_STATUSES.map((value) => ({
    value,
    label: subscriptionStatusWords(value),
  })),
];

export function parseStatusFilter(value: string): StatusFilter {
  return isKnownStatus(value) ? value : "";
}

/* ---------- Frames ---------- */

const COUNT = new Intl.NumberFormat("en-US");

function membersUnit(count: number): string {
  return count === 1 ? "member" : "members";
}

/**
 * "79.99 THB": cut to 2 decimals, never rounded (#3106), so 79.999 is 79.99.
 * An amount that is not a finite number is "—", never "0.00 THB".
 */
function moneyWords(amount: unknown, currency = "THB"): string {
  return typeof amount === "number" && Number.isFinite(amount)
    ? formatMoney(cutMoney2(amount), currency)
    : EMPTY_VALUE;
}

/** "66,518.00": the money format's number, the currency drawn as the unit. */
function amountFigure(amount: number): string {
  const text = moneyWords(amount, "THB");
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

type BillingCycle = NonNullable<SubscriptionPlan["billingCycle"]>;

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

function isCycle(value: unknown): value is BillingCycle {
  return typeof value === "string" && Object.hasOwn(CYCLES, value);
}

/** "every month", for "Cashback Pro · every month". */
export function cycleWords(cycle: string | null): string {
  return isCycle(cycle) ? CYCLES[cycle].running : sentenceCase(cycle);
}

/**
 * Pick a cycle: a plan read with a cycle the page does not know opens on
 * this, never on a cycle the plan does not have.
 */
const NO_CYCLE_OPTION: FormFieldOption = {
  value: "",
  label: "Pick a cycle",
  disabled: true,
};

/** The pop-up's Billing choices for the draft's cycle. */
export function billingOptionsFor(
  cycle: BillingCycle | "",
): readonly FormFieldOption[] {
  return cycle === "" ? [NO_CYCLE_OPTION, ...BILLING_OPTIONS] : BILLING_OPTIONS;
}

const CURRENCY_CODE = /^[A-Z]{3}$/;

/** A readable ISO 4217 code, else THB, the server's default. */
function currencyCode(code: unknown): string {
  return typeof code === "string" && CURRENCY_CODE.test(code) ? code : "THB";
}

/** The plan's currency; a plan with no readable code is THB. */
export function planCurrency(plan: SubscriptionPlan | undefined): string {
  return currencyCode(plan?.currency);
}

/** "79.00 THB a month"; "—" alone when the price cannot be read. */
export function priceWords(plan: SubscriptionPlan): string {
  const money = moneyWords(plan.price, planCurrency(plan));
  if (money === EMPTY_VALUE) return EMPTY_VALUE;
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

/** Active or Inactive, from the plan's `is_active` (founder, 4 Nov 2026). */
export function planStatusPill(
  status: SubscriptionPlanStatus,
): SubscriptionPill {
  return status === "active" ? { status: "Active" } : { status: "Inactive" };
}

/** The empty value of the Plan filter. */
export const PLAN_FILTER_ALL = "";

/**
 * The Plan filter: each plan by name, in plan order. The list call sends the
 * plan's ID as `planId`, the one plan filter the API takes (#5286). A plan
 * read with no ID has nothing to filter by and is left out.
 */
export function planFilterOptions(
  plans: readonly SubscriptionPlan[],
): FilterBarOption[] {
  return [
    { value: PLAN_FILTER_ALL, label: "All plans" },
    ...plans
      .filter((plan) => plan.id)
      .map((plan) => ({ value: plan.id, label: plan.name || plan.id })),
  ];
}

/* ---------- The subscriptions list ---------- */

export type SubscriptionsFilters = {
  page: number;
  search: string;
  status: StatusFilter;
  planId: string;
};

/** The `getSubscriptions` call: only the filters that are set. */
export function subscriptionsQuery({
  page,
  search,
  status,
  planId,
}: SubscriptionsFilters) {
  return {
    page,
    limit: SUBSCRIPTION_PAGE_SIZE,
    ...(search ? { search } : {}),
    ...(status ? { status } : {}),
    ...(planId ? { planId } : {}),
  };
}

function dateWords(value: string | Date | null): string {
  return formatDateTimeParts(value).date;
}

/** The row's plan. A row with no plan ID has none (never `undefined === undefined`). */
function planOf(
  row: Pick<Subscription, "planId">,
  plans: readonly SubscriptionPlan[],
): SubscriptionPlan | undefined {
  if (!row.planId) return undefined;
  return plans.find((plan) => plan.id === row.planId);
}

/**
 * The line under Started. An active row has none: the API stores no
 * auto-renew, so Renews or Ends would be a guess. A paused row says when it
 * paused; a cancelled one when its period ends; an expired one when it ended.
 */
export function startedSubLine(row: Subscription): string | null {
  switch (row.status) {
    case "paused": {
      const paused = dateWords(row.pausedAt);
      return paused === EMPTY_VALUE ? null : `Paused ${paused}`;
    }
    case "cancelled":
    case "expired": {
      const end = dateWords(row.nextBillingDate);
      if (end === EMPTY_VALUE) return null;
      return row.status === "cancelled" ? `Ends ${end}` : `Ended ${end}`;
    }
    default:
      return null;
  }
}

function trimmedText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** D3: the username, else the user ID, else "Unknown member". Never the email. */
export function memberWords(row: Pick<Subscription, "userName" | "userId">) {
  return (
    trimmedText(row.userName) || trimmedText(row.userId) || "Unknown member"
  );
}

/** The plan's name as the row carries it, else "Unknown plan". */
export function planNameWords(row: Pick<Subscription, "planName">): string {
  return trimmedText(row.planName) || "Unknown plan";
}

/** A read the server refused (403): trying again cannot change the answer. */
export function readRefused(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { status?: unknown }).status === 403
  );
}

/* ---------- One subscriber ---------- */

const PAYMENT_WORDS: Record<string, string> = {
  paid: "paid",
  failed: "declined",
  declined: "declined",
  scheduled: "scheduled",
  trial: "free trial",
  trialing: "free trial",
};

/** "79.00 THB · declined", in the plan's currency. */
export function paymentLine(payment: Payment, currency = "THB"): string {
  const words = Object.hasOwn(PAYMENT_WORDS, payment.status)
    ? PAYMENT_WORDS[payment.status]
    : sentenceCase(payment.status).toLowerCase();
  return `${moneyWords(payment.amount, currency)} · ${words}`;
}

/**
 * The payments in one subscription's read, or null when the read carries
 * none. The Nest API serves no payment history yet (#5286), so a read
 * without it is a part with no server yet, never "no payment".
 */
export function paymentHistory(detail: unknown): Payment[] | null {
  if (typeof detail !== "object" || detail === null) return null;
  const history = (detail as { billingHistory?: unknown }).billingHistory;
  return Array.isArray(history) ? (history as Payment[]) : null;
}

/**
 * The row the panel draws: the open row as the list reads it now, so a
 * change shows once the list is read again. A row the list no longer holds
 * (a Status filter hides it after a cancel) stays as it was opened, and a
 * cancel the server confirmed is never undone by a list read from before it
 * (or one that failed). A row with no ID stays itself, never the first other
 * row that has no ID either.
 */
export function panelRowOf(
  open: Subscription | null,
  rows: readonly Subscription[],
): Subscription | null {
  if (!open?.id) return open;
  const listed = rows.find((row) => row.id === open.id);
  if (!listed) return open;
  if (open.status === "cancelled" && listed.status !== "cancelled") return open;
  return listed;
}

const CANCELLABLE: ReadonlySet<SubscriptionStatus | null> = new Set([
  "active",
  "paused",
]);

/**
 * Cancel subscription is offered for a live subscription with an ID. Never
 * for a cancelled or expired one, one the page does not know, or a row with
 * no ID, whose action would go to `/subscriptions/undefined`.
 */
export function canCancelSubscription(row: Subscription): boolean {
  return Boolean(row.id) && CANCELLABLE.has(row.status);
}

/** Under the panel's name: "Cashback Pro · payment failed". */
export function panelSubLine(row: Subscription): string {
  return `${planNameWords(row)} · ${subscriptionStatusWords(row.status).toLowerCase()}`;
}

/**
 * "Cashback Pro · every month": the cycle the row's plan carries, else the
 * plan list's; the name alone when neither knows one.
 */
export function planLine(
  row: Subscription,
  plans: readonly SubscriptionPlan[],
): string {
  const cycle = row.billingCycle ?? planOf(row, plans)?.billingCycle ?? null;
  return cycle
    ? `${planNameWords(row)} · ${cycleWords(cycle)}`
    : planNameWords(row);
}

/**
 * The panel's Next payment row. The API stores no auto-renew (#5286), so an
 * active row claims neither a payment nor an end: its value is null, drawn
 * as "Waiting on the server". A paused row pays nothing while paused; a
 * cancelled or expired row, or one whose status the page does not know,
 * shows when its period ends.
 */
export function nextPaymentItem(row: Subscription): {
  label: string;
  value: string | null;
} {
  if (row.status === "paused") {
    return { label: "Next payment", value: "Not while paused" };
  }
  if (row.status === "active") return { label: "Next payment", value: null };
  return { label: "Ends", value: dateWords(row.nextBillingDate) };
}

/** A subscription's currency: the plan list's, else the row's own (THB by default). */
export function rowCurrency(
  row: Pick<Subscription, "planId" | "currency">,
  plans: readonly SubscriptionPlan[],
): string {
  const plan = planOf(row, plans);
  return plan ? planCurrency(plan) : currencyCode(row.currency);
}

/** The pop-up's line under "Edit plan: …"; null when the count is unknown. */
export function subscribersLine(count: number | null): string | null {
  if (!finiteNumber(count)) return null;
  if (count === 0) return "No active subscribers.";
  return `${COUNT.format(count)} active ${count === 1 ? "subscriber" : "subscribers"}.`;
}

/* ---------- The plan pop-up (board 1B) ---------- */

export type PlanDraft = {
  name: string;
  description: string;
  status: SubscriptionPlanStatus;
  /** "" when the plan as read has no cycle the page knows. */
  billingCycle: BillingCycle | "";
  price: string;
  trialDays: string;
};

export const PLAN_STATUS_OPTIONS: readonly {
  value: SubscriptionPlanStatus;
  label: string;
}[] = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
];

export type PlanDraftField = "name" | "description" | "price" | "trialDays";

export type PlanDraftProblems = Partial<Record<PlanDraftField, string>>;

const PRICE_TEXT = /^\d{1,9}(?:\.\d{1,2})?$/;
const DAYS_TEXT = /^\d{1,4}$/;

function priceRule(currency: string): string {
  return `A price in ${currency}, 0 or more, up to 2 decimals, no commas.`;
}
const DAYS_RULE = "Whole days, 0 or more.";

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Add a plan opens empty and Inactive (not offered until an admin sets it
 * Active); Edit opens the plan's own values. The price opens cut to 2
 * decimals (79.995 opens "79.99", never "80.00"); a field the read did not
 * carry opens empty.
 */
export function planDraftFrom(plan: SubscriptionPlan | null): PlanDraft {
  if (!plan) {
    return {
      name: "",
      description: "",
      status: "inactive",
      billingCycle: "monthly",
      price: "",
      trialDays: "0",
    };
  }
  return {
    name: typeof plan.name === "string" ? plan.name : "",
    description: typeof plan.description === "string" ? plan.description : "",
    status: plan.status === "inactive" ? "inactive" : "active",
    billingCycle: isCycle(plan.billingCycle) ? plan.billingCycle : "",
    price: finiteNumber(plan.price) ? cutMoney2(plan.price).toFixed(2) : "",
    trialDays: finiteNumber(plan.trialDays) ? String(plan.trialDays) : "",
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

/**
 * The body for `putSubscriptionPlan`: only the fields the admin changed, so a
 * field nobody touched (a stored 79.995 price, a feature list) is never
 * rewritten. Empty when nothing changed.
 */
export function planChanges(
  draft: PlanDraft,
  original: PlanDraft,
): Partial<SubscriptionPlanInput> {
  const changes: Partial<SubscriptionPlanInput> = {};
  // Name and description are sent trimmed, so spaces around them are no change.
  if (draft.name.trim() !== original.name.trim()) {
    changes.name = draft.name.trim();
  }
  if (draft.description.trim() !== original.description.trim()) {
    changes.description = draft.description.trim();
  }
  if (draft.status !== original.status) {
    changes.status = draft.status;
  }
  if (draft.billingCycle && draft.billingCycle !== original.billingCycle) {
    changes.billingCycle = draft.billingCycle;
  }
  if (!sameNumber(draft.price, original.price)) {
    changes.price = Number(draft.price.trim());
  }
  if (!sameNumber(draft.trialDays, original.trialDays)) {
    changes.trialDays = Number(draft.trialDays.trim());
  }
  return changes;
}

/** Something differs from the plan as it opened: Save plan turns on. */
export function planDraftChanged(draft: PlanDraft, original: PlanDraft) {
  return Object.keys(planChanges(draft, original)).length > 0;
}

/**
 * The form's problems; the price is in the plan's currency (THB for a new
 * plan). The API needs a description on every plan.
 */
export function planDraftProblems(
  draft: PlanDraft,
  currency = "THB",
): PlanDraftProblems {
  const problems: PlanDraftProblems = {};
  if (!draft.name.trim()) problems.name = "Give the plan a name.";
  if (!draft.description.trim()) {
    problems.description = "Say in a few words what the plan gives.";
  }
  if (!PRICE_TEXT.test(draft.price.trim())) {
    problems.price = priceRule(currency);
  }
  if (!DAYS_TEXT.test(draft.trialDays.trim())) problems.trialDays = DAYS_RULE;
  return problems;
}

/**
 * The body for `postSubscriptionPlan`: only what the create DTO takes. The
 * server names the plan, sets its currency (THB) and starts it with no
 * features. Add a plan opens monthly and its controls only pick known
 * values, so the cycle fallback is never reached.
 */
export function newPlanBody(draft: PlanDraft): SubscriptionPlanInput {
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    billingCycle: draft.billingCycle || "monthly",
    price: Number(draft.price.trim()),
    trialDays: Number(draft.trialDays.trim()),
    status: draft.status,
  };
}
