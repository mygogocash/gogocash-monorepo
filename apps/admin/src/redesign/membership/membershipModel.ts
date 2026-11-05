/**
 * Words and request shapes for the Membership page (#4212). Pure: no React,
 * no requests.
 *
 * The tier read is raw documents. The API answers snake_case with `_id`
 * (`price`, `cashback_bonus_percent`, `is_active`, `benefits` as strings) and
 * no member count; the admin mock answers camelCase with `id` and a count. A
 * fact the read does not carry is null here, so the page draws it as
 * "Waiting on the server", never as 0. A tier write sends the API's own
 * fields only: the API refuses any other field (`forbidNonWhitelisted`).
 */
import {
  cutMoney2,
  type AdminV2MembershipSummary,
  type AdminV2SummaryQuery,
} from "@gogocash/contracts";

import { formatDate } from "@/lib/dateFormat";
import type { UserMembership } from "@/types/adminModules";

import { EMPTY_VALUE, formatMoney } from "../format";
import type { FilterBarOption } from "../ui/FilterBar";
import type { StatusTone } from "../ui/statusTones";
import type { SummaryTotal } from "../ui/SummaryFrames";

/** The members list asks for 20 rows a page, the API's own default. */
export const MEMBERSHIP_PAGE_SIZE = 20;

const NUMBER = new Intl.NumberFormat("en-US");
const PERCENT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

/** One tier as the page draws it. */
export type TierRow = {
  id: string;
  name: string;
  /** On: members can buy it in the app. */
  isOn: boolean;
  /** What it gives, one benefit a line. */
  gives: string[];
  /** Major units a month; null when the read has no readable price. */
  monthlyPrice: number | null;
  currency: string;
  cashbackPercent: number | null;
  /** Members on the tier; null when the read has no count (the API sends none). */
  members: number | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteOrNull(...values: unknown[]): number | null {
  for (const value of values) {
    if (value === undefined) continue;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }
  return null;
}

function benefitLines(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((benefit) => {
    const text =
      typeof benefit === "string"
        ? benefit
        : isRecord(benefit) && typeof benefit.label === "string"
          ? benefit.label
          : "";
    const trimmed = text.trim();
    return trimmed ? [trimmed] : [];
  });
}

function tierRowFromApi(value: unknown): TierRow | null {
  if (!isRecord(value)) return null;
  const rawId = value._id ?? value.id;
  const id = typeof rawId === "string" ? rawId.trim() : "";
  if (!id) return null;
  // The API's field first: a mock write merges it next to the mock's own.
  const isOn =
    typeof value.is_active === "boolean"
      ? value.is_active
      : value.isActive === true;
  const currency =
    typeof value.currency === "string" && value.currency.trim()
      ? value.currency.trim().toUpperCase()
      : "THB";
  return {
    id,
    name: typeof value.name === "string" ? value.name.trim() : "",
    isOn,
    gives: benefitLines(value.benefits),
    monthlyPrice: finiteOrNull(value.price, value.monthlyPrice),
    currency,
    cashbackPercent: finiteOrNull(
      value.cashback_bonus_percent,
      value.cashbackRate,
    ),
    members: finiteOrNull(value.memberCount),
  };
}

/** GET /admin/membership/tiers: a list, or `{ data }` from the mock. */
export function tierRowsFromApi(payload: unknown): TierRow[] {
  const list = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.data)
      ? payload.data
      : [];
  return list.flatMap((value) => {
    const row = tierRowFromApi(value);
    return row ? [row] : [];
  });
}

/** Money is cut to 2 decimals, never rounded (#3106): 49.995 is 49.99. */
export function tierPriceWords(row: TierRow): string {
  if (row.monthlyPrice === null) return EMPTY_VALUE;
  return `${formatMoney(cutMoney2(row.monthlyPrice), row.currency)} a month`;
}

export function tierCashbackWords(percent: number | null): string {
  return percent === null ? EMPTY_VALUE : `+${PERCENT.format(percent)}%`;
}

/* ---------- The tier pop-up (board 1B) ---------- */

export type TierDraft = {
  name: string;
  isOn: boolean;
  /** One benefit a line. */
  gives: string;
  monthlyPrice: string;
  cashbackPercent: string;
};

/** The API's tier fields (CreateMembershipTierDto, UpdateMembershipTierDto). */
export type TierWriteBody = {
  name: string;
  price: number;
  currency?: "THB";
  benefits: string[];
  cashback_bonus_percent: number;
  is_active: boolean;
};

export type TierDraftField = "name" | "monthlyPrice" | "cashbackPercent";

export type TierDraftCheck =
  | { ok: true; body: TierWriteBody }
  | { ok: false; errors: Partial<Record<TierDraftField, string>> };

export function emptyTierDraft(): TierDraft {
  return {
    name: "",
    isOn: true,
    gives: "",
    monthlyPrice: "",
    cashbackPercent: "",
  };
}

export function tierDraftFrom(row: TierRow): TierDraft {
  return {
    name: row.name,
    isOn: row.isOn,
    gives: row.gives.join("\n"),
    monthlyPrice: row.monthlyPrice === null ? "" : String(row.monthlyPrice),
    cashbackPercent:
      row.cashbackPercent === null ? "" : String(row.cashbackPercent),
  };
}

// A plain decimal with at most 2 places: no sign, no exponent, no spaces.
const DECIMAL_2 = /^\d+(?:\.\d{1,2})?$/;

/**
 * Money or a percent as the API can store it: at most 2 places, and a finite
 * number (a price of 309 digits passes the pattern, and `Number` makes it
 * Infinity, which JSON sends as null).
 */
function isAmountText(text: string): boolean {
  return DECIMAL_2.test(text) && Number.isFinite(Number(text));
}

/** The benefits as the API takes them: one a line, trimmed, no blank lines. */
function giveLines(gives: string): string[] {
  return gives
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

const TIER_DRAFT_ERRORS: Record<TierDraftField, string> = {
  name: "Enter the tier name.",
  monthlyPrice: "Enter a price like 49 or 49.50, or 0 for free.",
  cashbackPercent: "Enter a percent like 20 or 12.5, or 0 for none.",
};

/**
 * What the server does with a saved price (founder, 2 Nov 2026: the notice
 * says what the server does). PUT /admin/membership/tiers/:id sets the tier's
 * one `price` in place; a membership keeps only its `tier_id`, so every read
 * shows the new price for current members too. No charge reads it: Stripe
 * checkout uses configured price IDs, and GoGoPass renewals come from the
 * store through RevenueCat. Both tier pop-ups show it (#5547).
 */
export const TIER_PRICE_RULE =
  "A saved price shows at once for everyone on this tier, current members included: the server keeps no price per member. It changes no charge; what members pay is set with the billing provider.";

/**
 * The draft as the API's body, or what is wrong with it. A new tier adds THB,
 * the API's only currency; an edit keeps the tier's own.
 */
export function checkTierDraft(
  draft: TierDraft,
  { create }: { create: boolean },
): TierDraftCheck {
  const name = draft.name.trim();
  const price = draft.monthlyPrice.trim();
  const cashback = draft.cashbackPercent.trim();
  const errors: Partial<Record<TierDraftField, string>> = {};
  if (!name) errors.name = TIER_DRAFT_ERRORS.name;
  if (!isAmountText(price))
    errors.monthlyPrice = TIER_DRAFT_ERRORS.monthlyPrice;
  if (!isAmountText(cashback)) {
    errors.cashbackPercent = TIER_DRAFT_ERRORS.cashbackPercent;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    body: {
      name,
      price: Number(price),
      ...(create ? { currency: "THB" as const } : {}),
      benefits: giveLines(draft.gives),
      cashback_bonus_percent: Number(cashback),
      is_active: draft.isOn,
    },
  };
}

/** True when the draft opened with this amount, as the API would store it. */
function sameAmount(opened: string, value: number): boolean {
  const text = opened.trim();
  return text !== "" && Number(text) === value;
}

function sameLines(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

/**
 * #5547 (house rule 2): an edit sends only what the admin changed, held
 * against the draft the pop-up opened with. A field sent again as it was when
 * the pop-up opened would quietly put back a change another admin saved since
 * (the API sets every field it gets). Values are compared as the API stores
 * them: a trimmed name, numbers, benefit lines. Empty means nothing to send.
 */
export function tierChanges(
  opened: TierDraft,
  body: TierWriteBody,
): Partial<TierWriteBody> {
  const changes: Partial<TierWriteBody> = {};
  if (body.name !== opened.name.trim()) changes.name = body.name;
  if (!sameAmount(opened.monthlyPrice, body.price)) changes.price = body.price;
  if (!sameLines(giveLines(opened.gives), body.benefits)) {
    changes.benefits = body.benefits;
  }
  if (!sameAmount(opened.cashbackPercent, body.cashback_bonus_percent)) {
    changes.cashback_bonus_percent = body.cashback_bonus_percent;
  }
  if (body.is_active !== opened.isOn) changes.is_active = body.is_active;
  return changes;
}

/**
 * A Save with nothing changed sends nothing, and says so (#5547). The name
 * shows trimmed, as `tierChanges` compares it.
 */
export function tierUnchangedWords(name: string): string {
  return `You changed nothing on ${name.trim()}, so nothing was saved.`;
}

/* ---------- Members on a paid tier ---------- */

export type MemberStatusFilter = "" | "active" | "cancelled" | "expired";

const MEMBER_STATUSES = ["active", "cancelled", "expired"] as const;

/** A kit pill by its words, or free words with a tone the kit does not name. */
export type MemberStatusPill =
  | { status: "Active" | "Expired" | "Pending" | "Paused" }
  | { label: string; tone: StatusTone };

const STATUS_PILL: Record<string, MemberStatusPill> = {
  active: { status: "Active" },
  expired: { status: "Expired" },
  // An admin cancel: neutral, as the GoGoPass page draws it.
  cancelled: { label: "Cancelled", tone: "neutral" },
  pending: { status: "Pending" },
  paused: { status: "Paused" },
};

export function memberStatusPill(status: string): MemberStatusPill {
  return STATUS_PILL[status] ?? { label: "Unknown", tone: "neutral" };
}

export function memberStatusWords(status: string): string {
  const pill = memberStatusPill(status);
  return "status" in pill ? pill.status : pill.label;
}

/** The Status filter: Any status, then the three the API filters by. */
export const MEMBER_STATUS_OPTIONS: readonly FilterBarOption[] = [
  { value: "", label: "Any status" },
  ...MEMBER_STATUSES.map((status) => ({
    value: status,
    label: memberStatusWords(status),
  })),
];

export function parseMemberStatus(value: string): MemberStatusFilter {
  return (MEMBER_STATUSES as readonly string[]).includes(value)
    ? (value as MemberStatusFilter)
    : "";
}

type ListInput = { search: string; status: MemberStatusFilter };

/** The summary takes the list's own filters (paging is ignored). */
export function summaryQuery(input: ListInput): AdminV2SummaryQuery {
  const search = input.search.trim();
  return {
    ...(search ? { search } : {}),
    ...(input.status ? { status: input.status } : {}),
  };
}

/** One page of the list: `search` and `status` left out when empty. */
export function membersQuery(input: ListInput & { page: number }): {
  page: number;
  limit: number;
  search?: string;
  status?: string;
} {
  return {
    page: input.page,
    limit: MEMBERSHIP_PAGE_SIZE,
    ...summaryQuery(input),
  } as { page: number; limit: number; search?: string; status?: string };
}

/**
 * "Renews 14/11/2026" while it renews on its own, "Ends …" while the period
 * runs and it will not renew, "Ended …" once the date has passed. A row
 * still marked active and auto-renewing past its date (a late sync) says
 * "Ended", never "Renews" a past date.
 */
export function memberPeriod(
  m: UserMembership,
  now: number,
): { label: "Renews" | "Ends" | "Ended"; date: string } | null {
  const end = Date.parse(m.expiryDate);
  if (!m.expiryDate || Number.isNaN(end)) return null;
  const date = formatDate(m.expiryDate);
  if (end <= now) return { label: "Ended", date };
  return {
    label: m.status === "active" && m.autoRenew ? "Renews" : "Ends",
    date,
  };
}

export function memberPeriodLine(m: UserMembership, now: number): string {
  const period = memberPeriod(m, now);
  return period ? `${period.label} ${period.date}` : "";
}

export function autoRenewWords(on: boolean): string {
  return on ? "Auto-renew on" : "Auto-renew off";
}

/** D3: the username, or null when the account has none (the cell shows the ID). */
export function memberName(m: UserMembership): string | null {
  return m.userName.trim() || null;
}

/**
 * True when the billing provider manages the membership. The API changes or
 * cancels only a `source: admin` row or one with no source, and refuses any
 * other with 409, so the panel offers those rows no change.
 */
export function managedByProvider(m: UserMembership): boolean {
  return m.source !== undefined && m.source !== "admin";
}

/* ---------- The four frames ---------- */

const BANGKOK_MONTH = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok",
  month: "2-digit",
  year: "numeric",
});

/** "01/11/2026": the first day of the Bangkok month `at` falls in. */
export function monthStartLabel(at: string | Date): string {
  const date = typeof at === "string" ? new Date(at) : at;
  if (Number.isNaN(date.getTime())) return EMPTY_VALUE;
  const parts = BANGKOK_MONTH.formatToParts(date);
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  return `01/${month}/${year}`;
}

function countFrame(label: string, count: number, sub: string): SummaryTotal {
  return {
    label,
    value: NUMBER.format(count),
    unit: count === 1 ? "member" : "members",
    sub,
  };
}

/**
 * Active members and New this month, from GET /admin/membership/stats. The
 * stats count every country and start the month at the server's midnight
 * (UTC), not the Bangkok 1st, so New this month names no date. With no
 * stats (a country-scoped admin) both draw a dash, and the page greys them
 * as "Waiting on the server".
 */
export function memberFrames(
  stats: { totalActiveMembers: number; newThisMonth: number } | null,
): SummaryTotal[] {
  if (!stats) {
    return [
      { label: "Active members", value: EMPTY_VALUE, unit: "" },
      { label: "New this month", value: EMPTY_VALUE, unit: "" },
    ];
  }
  return [
    countFrame(
      "Active members",
      stats.totalActiveMembers,
      "On a paid tier today",
    ),
    countFrame(
      "New this month",
      stats.newThisMonth,
      "Joined this month, still active",
    ),
  ];
}

export const LEFT_THIS_MONTH = "Left this month";

/**
 * Left this month and Paid this month, from the #4361 summary. Paid is null
 * while the GoGoPass billing record is not recording: "Not recorded yet",
 * never 0. With no summary (its route is not live) both draw a dash, and the
 * page greys them as "Waiting on the server".
 */
export function monthFrames(
  summary: AdminV2MembershipSummary | null,
): SummaryTotal[] {
  if (!summary) {
    return [
      { label: LEFT_THIS_MONTH, value: EMPTY_VALUE, unit: "" },
      { label: "Paid this month", value: EMPTY_VALUE, unit: "" },
    ];
  }
  const { left_this_month: left, paid_this_month: paid } = summary.counts;
  return [
    countFrame(LEFT_THIS_MONTH, left, "Cancelled or expired"),
    paid === null
      ? {
          label: "Paid this month",
          value: EMPTY_VALUE,
          unit: "",
          sub: "Not recorded yet",
        }
      : countFrame(
          "Paid this month",
          paid,
          `Charged since ${monthStartLabel(summary.asOf)}`,
        ),
  ];
}

/** The HTTP status the admin client rejects with (it rejects the response). */
export function errorStatus(error: unknown): number | undefined {
  if (!isRecord(error) && !(error instanceof Error)) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

/**
 * The refusal's code from the body the admin client rejects with. The API's
 * filter sends a code only from its allowlist (#4367 OD1:
 * `MEMBERSHIP_TIER_REVENUECAT_MAPPED`).
 */
export function errorCode(error: unknown): string | undefined {
  if (!isRecord(error) || !isRecord(error.data)) return undefined;
  const code = error.data.code;
  return typeof code === "string" ? code : undefined;
}
