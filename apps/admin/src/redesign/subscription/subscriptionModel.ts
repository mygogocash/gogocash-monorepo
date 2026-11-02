/**
 * Page 27 · Subscription (#4213): the words, numbers and checks the page
 * draws, kept out of the components so each rule has its own test.
 *
 * The page reads the typed client in `@/lib/api/adminModulesApi` (stats,
 * plans, the subscriptions list, one subscription, the cancel action), the
 * same calls the classic page makes. Money is cut to 2 decimals, never
 * rounded (`cutMoney2`, #3106), and nothing here adds amounts up.
 *
 * Every helper is total: the Nest API serves plans and rows in shapes the
 * typed client does not describe yet (snake_case, `_id`, no plan status), so
 * a missing field draws as the empty value or "Unknown …", never a crash and
 * never the word "undefined". A fact the server does not send (auto-renew)
 * is null, which the page draws as "Waiting on the server", never a guess.
 */
import { cutMoney2 } from "@gogocash/contracts";

import type { getSubscriptionStats } from "@/lib/api/adminModulesApi";
import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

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

function isCycle(value: unknown): value is BillingCycle {
  return typeof value === "string" && Object.hasOwn(CYCLES, value);
}

/** "every month", for "Cashback Pro · every month". */
export function cycleWords(cycle: string): string {
  return isCycle(cycle) ? CYCLES[cycle].running : sentenceCase(cycle);
}

/**
 * Pick a cycle: a plan read with a cycle the page does not know (the API's
 * "yearly") opens on this, never on a cycle the plan does not have.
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

/**
 * The plan's currency. The Nest plan carries `currency` (THB by default),
 * which the typed client does not describe yet (#5286); a plan with no
 * readable code is THB, the server's default.
 */
export function planCurrency(plan: SubscriptionPlan | undefined): string {
  const code = (plan as { currency?: unknown } | undefined)?.currency;
  return typeof code === "string" && CURRENCY_CODE.test(code) ? code : "THB";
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

/** The row's plan. A row with no plan ID has none (never `undefined === undefined`). */
function planOf(
  row: Pick<Subscription, "planId">,
  plans: readonly SubscriptionPlan[],
): SubscriptionPlan | undefined {
  if (!row.planId) return undefined;
  return plans.find((plan) => plan.id === row.planId);
}

/**
 * When the grace after a failed payment ends: the day that payment failed
 * plus the plan's grace days (board 1C: declined 02/10, 3 grace days, grace
 * ends 05/10). A Payment failed row's `nextBillingDate` is the next cycle's
 * payment (board 1C: Next payment 02/11), never the one that failed, so it
 * dates no grace (review r4 M1; the meaning is asked on #5286). Null when
 * the plan, its grace days or the date is unknown.
 */
function graceEnds(
  failedOn: string,
  row: Pick<Subscription, "planId">,
  plans: readonly SubscriptionPlan[],
): string | null {
  const plan = planOf(row, plans);
  if (!plan || !Number.isFinite(plan.gracePeriodDays)) return null;
  const end = addDays(failedOn, plan.gracePeriodDays);
  return end === null ? null : dateWords(end);
}

/**
 * Auto-renew as the server sent it, or null: the Nest API serves no
 * auto-renew field yet (#5286), and a field it did not send is never "off".
 */
function autoRenewOf(row: Pick<Subscription, "autoRenew">): boolean | null {
  const value: unknown = row.autoRenew;
  return typeof value === "boolean" ? value : null;
}

/**
 * The line under Started. A paused subscription has no date for when it
 * paused in this read, so it has no second line; nor has a row whose next
 * billing date cannot be read, nor an active row whose auto-renew the
 * server did not send (Renews or Ends would be a guess). Nor has a Payment
 * failed row: the list read carries no failure date, and its next billing
 * date is the next cycle's, so a "Retry until" would be counted from the
 * wrong day (review r4 M1). The panel names the failure from the payments.
 */
export function startedSubLine(row: Subscription): string | null {
  const next = dateWords(row.nextBillingDate);
  if (next === EMPTY_VALUE) return null;
  switch (row.status) {
    case "active": {
      const renews = autoRenewOf(row);
      if (renews === null) return null;
      return renews ? `Renews ${next}` : `Ends ${next}`;
    }
    case "trialing":
      return `Trial ends ${next}`;
    case "cancelled":
      return `Ends ${next}`;
    default:
      return null;
  }
}

/** The Renewal column; null when the server did not send auto-renew. */
export function renewalWords(autoRenew: unknown): string | null {
  if (typeof autoRenew !== "boolean") return null;
  return autoRenew ? "Auto-renew on" : "Auto-renew off";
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

const FAILED_PAYMENT = new Set(["failed", "declined"]);

const PAYMENT_WORDS: Record<string, string> = {
  paid: "paid",
  failed: "declined",
  declined: "declined",
  scheduled: "scheduled",
  trial: "free trial",
  trialing: "free trial",
};

/**
 * The failed payment that started the run of failures: the first one after
 * the latest paid payment. Null when none failed since then, so a failure a
 * later payment settled never dates today's, and a retry that fails again
 * never moves the date. A payment with a date nobody can read is skipped.
 */
export function failedPayment(history: readonly Payment[]): Payment | null {
  let lastPaid = Number.NEGATIVE_INFINITY;
  for (const payment of history) {
    const time = Date.parse(payment.date);
    if (payment.status === "paid" && time > lastPaid) lastPaid = time;
  }
  let first: Payment | null = null;
  let firstTime = Number.POSITIVE_INFINITY;
  for (const payment of history) {
    if (!FAILED_PAYMENT.has(payment.status)) continue;
    const time = Date.parse(payment.date);
    if (time > lastPaid && time < firstTime) {
      first = payment;
      firstTime = time;
    }
  }
  return first;
}

/** "79.00 THB · declined", in the plan's currency. */
export function paymentLine(payment: Payment, currency = "THB"): string {
  const words = Object.hasOwn(PAYMENT_WORDS, payment.status)
    ? PAYMENT_WORDS[payment.status]
    : sentenceCase(payment.status).toLowerCase();
  return `${moneyWords(payment.amount, currency)} · ${words}`;
}

/**
 * The payments in one subscription's read, or null when the read carries
 * none. The Nest API serves no `billingHistory` (only the mock does), so a
 * read without it is a part with no server yet, never "no payment".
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

const CANCELLABLE: ReadonlySet<string> = new Set([
  "active",
  "trialing",
  "past_due",
  "paused",
]);

/**
 * Cancel subscription is offered for a live subscription with an ID. Never
 * for a cancelled one, one the page does not know (the API's `expired`), or
 * a row with no ID, whose action would go to `/subscriptions/undefined`.
 */
export function canCancelSubscription(row: Subscription): boolean {
  return Boolean(row.id) && CANCELLABLE.has(row.status);
}

/** Under the panel's name: "Cashback Pro · payment failed". */
export function panelSubLine(row: Subscription): string {
  return `${planNameWords(row)} · ${subscriptionStatusWords(row.status).toLowerCase()}`;
}

/** "Cashback Pro · every month", or the name alone for an unknown plan. */
export function planLine(
  row: Subscription,
  plans: readonly SubscriptionPlan[],
): string {
  const plan = planOf(row, plans);
  return plan
    ? `${planNameWords(row)} · ${cycleWords(plan.billingCycle)}`
    : planNameWords(row);
}

/**
 * The panel's Next payment row, in the plan's currency. Ends for a plan
 * that will not renew, and for a status the page does not know (the API's
 * `expired`): no payment is claimed that may never come. An active plan
 * whose auto-renew the server did not send has a null value, drawn as
 * "Waiting on the server": neither a payment nor an end is claimed. A
 * Payment failed row's date is the next cycle's payment, as on board 1C.
 */
export function nextPaymentItem(
  row: Subscription,
  plans: readonly SubscriptionPlan[] = [],
): {
  label: string;
  value: string | null;
} {
  const date = dateWords(row.nextBillingDate);
  if (row.status === "paused") {
    return { label: "Next payment", value: "Not while paused" };
  }
  const activeRenews = row.status === "active" ? autoRenewOf(row) : false;
  if (activeRenews === null) return { label: "Next payment", value: null };
  const renews =
    activeRenews || row.status === "trialing" || row.status === "past_due";
  if (!renews) return { label: "Ends", value: date };
  return {
    label: "Next payment",
    value: `${date} · ${moneyWords(row.amount, rowCurrency(row, plans))}`,
  };
}

/** A subscription's currency: its plan's, else THB. */
export function rowCurrency(
  row: Pick<Subscription, "planId">,
  plans: readonly SubscriptionPlan[],
): string {
  return planCurrency(planOf(row, plans));
}

/**
 * The Payment failed note, from the payments: the day the failed payment
 * failed, and the grace counted from that day. Null when the payments are
 * not in hand or name no failure since the last paid one: no date is taken
 * from the next billing date, the next cycle's payment (review r4 M1), so
 * the panel draws the note as waiting on the server, never a guessed day.
 */
export function failedNotice(
  row: Subscription,
  history: readonly Payment[] | null,
  plans: readonly SubscriptionPlan[],
): string | null {
  const failedOn = history ? failedPayment(history)?.date : undefined;
  if (failedOn === undefined) return null;
  const on = dateWords(failedOn);
  if (on === EMPTY_VALUE) return null;
  const failed = `The payment on ${on} failed.`;
  const until = graceEnds(failedOn, row, plans);
  return until
    ? `${failed} Grace ends ${until}; then the plan pauses.`
    : failed;
}

/** The note's shape while the server names no failure: drawn greyed. */
export const FAILED_NOTICE_WAITING = `The payment on ${EMPTY_VALUE} failed. Grace ends ${EMPTY_VALUE}; then the plan pauses.`;

/** The pop-up's line under "Edit plan: …"; null when the count is unknown. */
export function subscribersLine(count: number): string | null {
  if (!finiteNumber(count)) return null;
  if (count === 0) return "No active subscribers.";
  return `${COUNT.format(count)} active ${count === 1 ? "subscriber" : "subscribers"}.`;
}

/* ---------- The plan pop-up (board 1B) ---------- */

export type PlanDraft = {
  name: string;
  /** "" when the plan as read has no status the page knows. */
  status: SubscriptionPlan["status"] | "";
  /** "" when the plan as read has no cycle the page knows. */
  billingCycle: BillingCycle | "";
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

function priceRule(currency: string): string {
  return `A price in ${currency}, 0 or more, up to 2 decimals, no commas.`;
}
const DAYS_RULE = "Whole days, 0 or more.";

function isPlanStatus(value: unknown): value is SubscriptionPlan["status"] {
  return PLAN_STATUS_OPTIONS.some((option) => option.value === value);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Add a plan opens empty as a draft; Edit opens the plan's own values. The
 * price opens cut to 2 decimals (79.995 opens "79.99", never "80.00"); a
 * field the read did not carry opens empty.
 */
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
    name: typeof plan.name === "string" ? plan.name : "",
    status: isPlanStatus(plan.status) ? plan.status : "",
    billingCycle: isCycle(plan.billingCycle) ? plan.billingCycle : "",
    price: finiteNumber(plan.price) ? cutMoney2(plan.price).toFixed(2) : "",
    trialDays: finiteNumber(plan.trialDays) ? String(plan.trialDays) : "",
    graceDays: finiteNumber(plan.gracePeriodDays)
      ? String(plan.gracePeriodDays)
      : "",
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
): Partial<SubscriptionPlan> {
  const changes: Partial<SubscriptionPlan> = {};
  // The name is sent trimmed, so spaces around it are no change.
  if (draft.name.trim() !== original.name.trim()) {
    changes.name = draft.name.trim();
  }
  if (draft.status && draft.status !== original.status) {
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
  if (!sameNumber(draft.graceDays, original.graceDays)) {
    changes.gracePeriodDays = Number(draft.graceDays.trim());
  }
  return changes;
}

/** Something differs from the plan as it opened: Save plan turns on. */
export function planDraftChanged(draft: PlanDraft, original: PlanDraft) {
  return Object.keys(planChanges(draft, original)).length > 0;
}

/** The form's problems; the price is in the plan's currency (THB for a new plan). */
export function planDraftProblems(
  draft: PlanDraft,
  currency = "THB",
): PlanDraftProblems {
  const problems: PlanDraftProblems = {};
  if (!draft.name.trim()) problems.name = "Give the plan a name.";
  if (!PRICE_TEXT.test(draft.price.trim())) {
    problems.price = priceRule(currency);
  }
  if (!DAYS_TEXT.test(draft.trialDays.trim())) problems.trialDays = DAYS_RULE;
  if (!DAYS_TEXT.test(draft.graceDays.trim())) problems.graceDays = DAYS_RULE;
  return problems;
}

/**
 * The body for `postSubscriptionPlan`: a new plan sends an empty id (the
 * server names it) and no features. Add a plan opens as a monthly draft and
 * its controls only pick known values, so the fallbacks are never reached.
 */
export function newPlanBody(draft: PlanDraft): SubscriptionPlan {
  return {
    id: "",
    name: draft.name.trim(),
    billingCycle: draft.billingCycle || "monthly",
    price: Number(draft.price.trim()),
    trialDays: Number(draft.trialDays.trim()),
    gracePeriodDays: Number(draft.graceDays.trim()),
    features: {},
    status: draft.status || "draft",
    subscriberCount: 0,
  };
}
