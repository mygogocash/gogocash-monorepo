/**
 * #5708 S18 slice 3 (founder decision Q7, 7 Nov 2026): one member's
 * summary, redacted, for the read tool `get_member_summary`. The admin's
 * in-page WebMCP agent and the remote Admin MCP share it. No admin page
 * reads it.
 *
 * Reads only. Money totals are cut to 2 decimals once, after lines that
 * share a currency are added. Days are Bangkok calendar days. Name, email,
 * phone, national id, address, bank, account number, wallet address, tokens
 * and device ids never leave, even when the stored member carries them.
 */
import { bangkokDayKey } from "./bangkok-day.ts";
import { cutMoney2 } from "./money-cut.ts";

/** `GET /admin/members/:id/summary`. */
export const ADMIN_V2_MEMBER_SUMMARY_PATH = "/admin/members";

/** The access-log action of one member-summary read. */
export const ADMIN_V2_MEMBER_SUMMARY_READ_ACTION = "member.summary_viewed";

/** 400 when the id is not a 24-character hex member id. */
export const ADMIN_V2_MEMBER_SUMMARY_ID_MESSAGE =
  "id must be a 24-character member id";

/** 404 when no member has that id, including one outside the admin's markets. */
export const ADMIN_V2_MEMBER_SUMMARY_NOT_FOUND_MESSAGE =
  "No member with that id.";

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;
const MARKET = /^[A-Za-z]{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Stored `users.membership_tier` values that render a badge. Anything else is `none`. */
const MEMBERSHIPS = new Set(["gogopass", "gogopass-pro"]);

/**
 * Currency codes this read will name. A stored label, a digit string, or an
 * account fragment becomes `unknown` and those lines are added together.
 * `cUSD` folds to `CUSD` here. The set is closed on purpose: an 8-character
 * token is not a currency.
 */
const CURRENCIES = new Set([
  "THB",
  "USD",
  "VND",
  "LAK",
  "PHP",
  "MYR",
  "IDR",
  "SGD",
  "KHR",
  "MMK",
  "USDC",
  "USDT",
  "CUSD",
  "ETH",
  "BTC",
]);

/** One member, after redaction. Not paged. */
export interface AdminV2MemberSummary {
  /** The member id, 24 hex characters. */
  id: string;
  /**
   * The stored launch market, upper case, or null when it is not a
   * two-letter code. A null market is Thailand's for country scope.
   */
  market: string | null;
  /** The Bangkok calendar day the member joined (`YYYY-MM-DD`, UTC+7). */
  member_since_day: string;
  /** Derived from the member's flags. A stored status string is never copied. */
  status: "active" | "disabled" | "merged" | "anonymized";
  /** `gogopass`, `gogopass-pro`, or `none`. */
  membership: "none" | "gogopass" | "gogopass-pro";
  /** Whole counts. A fraction or a negative becomes 0. */
  counts: {
    conversions: number;
    withdrawals: number;
  };
  /**
   * One line per currency after lines are added, then cut once. `unknown`
   * holds every code outside the set. Cashback leaves out rejected
   * conversions; withdrawn leaves out rejected and returned payouts.
   */
  money: Array<{
    currency: string;
    cashback_total: number;
    withdrawn_total: number;
  }>;
  flags: {
    wallet_frozen: boolean;
    deletion_scheduled: boolean;
    email_verified: boolean;
    phone_verified: boolean;
    linked_mycashback: boolean;
  };
}

function hexId(value: unknown): string | null {
  if (typeof value === "string" && OBJECT_ID.test(value)) {
    return value.toLowerCase();
  }
  if (!value || typeof value !== "object") return null;
  const withHex = value as { toHexString?: () => string };
  if (typeof withHex.toHexString === "function") {
    return hexId(withHex.toHexString.call(value));
  }
  const record = value as { _id?: unknown; id?: unknown };
  const nested = record._id ?? record.id;
  if (nested && nested !== value) return hexId(nested);
  return null;
}

function asDate(value: unknown): Date | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return Number.NaN;
}

function wholeCount(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : 0;
}

function marketOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim();
  return MARKET.test(code) ? code.toUpperCase() : null;
}

function dayOf(date: Date): string | null {
  const day = bangkokDayKey(date);
  return day && DAY.test(day) ? day : null;
}

function statusOf(
  source: Record<string, unknown>,
): AdminV2MemberSummary["status"] {
  if (source.anonymized_at) return "anonymized";
  if (source.merged_into_user_id) return "merged";
  if (source.disabled === true) return "disabled";
  return "active";
}

function membershipOf(value: unknown): AdminV2MemberSummary["membership"] {
  return typeof value === "string" && MEMBERSHIPS.has(value)
    ? (value as AdminV2MemberSummary["membership"])
    : "none";
}

/** Upper-case a known code. Anything else, including an account fragment, is `unknown`. */
function currencyOf(value: unknown): string {
  if (typeof value !== "string") return "unknown";
  const code = value.trim().toUpperCase();
  return CURRENCIES.has(code) ? code : "unknown";
}

function flag(value: unknown): boolean {
  return value === true;
}

/**
 * The redacted summary of one stored member. Copies only
 * `AdminV2MemberSummary`. Returns null when the row has no member id or no
 * join time a Bangkok day can be named from, so a caller refuses instead of
 * sending a partial row.
 *
 * `money` lines that pin to the same currency are added first. Each total is
 * then cut once. Cutting each line and then adding is a different number.
 */
export function adminV2MemberSummary(row: object): AdminV2MemberSummary | null {
  const source = row as Record<string, unknown>;
  const id = hexId(source._id ?? source.id);
  const created = asDate(source.createdAt ?? source.created_at);
  if (!id || !created) return null;
  const memberSince = dayOf(created);
  if (!memberSince) return null;

  const buckets = new Map<string, { cashback: number; withdrawn: number }>();
  const lines = Array.isArray(source.money) ? source.money : [];
  for (const line of lines) {
    if (!line || typeof line !== "object") continue;
    const entry = line as Record<string, unknown>;
    const code = currencyOf(entry.currency);
    const bucket = buckets.get(code) ?? { cashback: 0, withdrawn: 0 };
    const cashback = asNumber(entry.cashback_total);
    const withdrawn = asNumber(entry.withdrawn_total);
    if (Number.isFinite(cashback)) bucket.cashback += cashback;
    if (Number.isFinite(withdrawn)) bucket.withdrawn += withdrawn;
    buckets.set(code, bucket);
  }
  const money = [...buckets.entries()]
    .map(([currency, bucket]) => ({
      currency,
      cashback_total: cutMoney2(bucket.cashback),
      withdrawn_total: cutMoney2(bucket.withdrawn),
    }))
    .sort((left, right) => {
      if (left.currency === right.currency) return 0;
      if (left.currency === "unknown") return 1;
      if (right.currency === "unknown") return -1;
      return left.currency < right.currency ? -1 : 1;
    });

  return {
    id,
    market: marketOf(source.market),
    member_since_day: memberSince,
    status: statusOf(source),
    membership: membershipOf(source.membership_tier ?? source.membership),
    counts: {
      conversions: wholeCount(source.conversion_count),
      withdrawals: wholeCount(source.withdrawal_count),
    },
    money,
    flags: {
      wallet_frozen: flag(source.wallet_frozen),
      deletion_scheduled: flag(source.deletion_scheduled),
      email_verified: flag(source.email_verified),
      phone_verified: flag(source.phone_verified),
      linked_mycashback: flag(source.linked_mycashback),
    },
  };
}
