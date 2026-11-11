/**
 * #5708 S18 slice 2 (founder decision Q7, 7 Nov 2026): one withdrawal
 * request, redacted, for the read tool `get_withdrawal_detail`. The admin's
 * in-page WebMCP agent and the remote Admin MCP share it. No admin page
 * reads it. The queue page stays `GET /admin/withdraw-all`.
 *
 * Reads only. `viewer` and up, no custom role, Admin MCP readable, the
 * agent budget and 60 a minute. Country admins and region leads read a
 * request in their own markets; a missing market counts as Thailand. A
 * request outside those markets gets the missing-id 404. One access-log entry
 * (`ADMIN_V2_WITHDRAWAL_DETAIL_READ_ACTION`) per call, before the answer.
 *
 * `adminV2WithdrawalDetail` copies only the fields below. Account numbers,
 * names, phone, email, national id, addresses, slip files, tokens and free
 * text never leave, even when the stored row carries them. Money is cut to
 * 2 decimals, never rounded. Days are Bangkok calendar days.
 */
import { bangkokDayKey } from "./bangkok-day.ts";
import { cutMoney2 } from "./money-cut.ts";
import { isWithdrawRejectionCode } from "./withdraw-rejection-code.ts";

/** `GET /admin/withdrawals/:id`. */
export const ADMIN_V2_WITHDRAWAL_DETAIL_PATH = "/admin/withdrawals";

/** The access-log action of one withdrawal-detail read. */
export const ADMIN_V2_WITHDRAWAL_DETAIL_READ_ACTION = "withdraw.detail_viewed";

/** 400 when the id is not a 24-character hex withdrawal id. */
export const ADMIN_V2_WITHDRAWAL_DETAIL_ID_MESSAGE =
  "id must be a 24-character withdrawal id";

/** 404 when no parent withdrawal request has that id. */
export const ADMIN_V2_WITHDRAWAL_DETAIL_NOT_FOUND_MESSAGE =
  "No withdrawal with that id.";

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;
const CURRENCY = /^[A-Za-z0-9]{2,8}$/;

/**
 * Stored `withdraws.status` values. Copied from
 * `apps/api/src/withdraw/withdraw-status.ts` `WITHDRAW_KNOWN_STATUSES`
 * (reserved plus released). Exact match: a digit string is not a status.
 */
const WITHDRAWAL_DETAIL_STATUSES = new Set([
  "pending",
  "awaiting_payout_details",
  "approved",
  "paid",
  "completed",
  "rejected",
  "returned",
]);

/**
 * Method strings the withdraw service writes itself:
 * `bank_transfer`, `minipay_manual`, the on-chain default `on_chain`, and
 * `SIGNATURE_RESERVATION_METHOD` (`on_chain_signature`), plus the older
 * labels still found on stored rows (`bank`, `crypto`, `metamask`,
 * `coinbase`, `minipay`, `minipay_auto`). The schema leaves `method` an open
 * string, so any other stored label becomes `unknown`.
 */
const WITHDRAWAL_DETAIL_METHODS = new Set([
  "bank_transfer",
  "minipay_manual",
  "on_chain",
  "on_chain_signature",
  "bank",
  "crypto",
  "metamask",
  "coinbase",
  "minipay",
  "minipay_auto",
]);
const MARKET = /^[A-Za-z]{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Field names an admin may ask a member to correct. The names are not the
 * values: the account number, the name and the bank stay off this read.
 */
const CORRECTION_FIELDS = new Set([
  "account_number",
  "account_name",
  "bank_name",
]);

/** One parent withdrawal, after redaction. Not paged. */
export interface AdminV2WithdrawalDetail {
  /** The withdrawal id, 24 hex characters. */
  id: string;
  /** A status token such as `pending`. Free text is never a status. */
  status: string;
  /**
   * The stored launch market, upper case, or null when the row has none.
   * A null market is Thailand's for country scope.
   */
  market: string | null;
  /** A method token such as `bank_transfer`. Not a wallet address. */
  method: string;
  /** The currency code of the amounts. */
  currency: string;
  /** What the member asked for, major units, cut to 2 decimals. */
  amount_total: number;
  /** What the member receives after the fee, cut to 2 decimals. */
  amount_net: number;
  /** `amount_total` minus `amount_net`, each already cut, then cut again. */
  fee: number;
  /**
   * The live MyCashback companion's `amount_total`, cut to 2 decimals, or
   * null when this request has no live companion.
   */
  mycashback_amount: number | null;
  /** The member id, 24 hex characters. Not a name, email or phone. */
  user_id: string;
  /** When the request was stored, ISO 8601 UTC. */
  created_at: string;
  /** When the request was last stored, ISO 8601 UTC. */
  updated_at: string;
  /** The Bangkok calendar day of `created_at` (`YYYY-MM-DD`, UTC+7). */
  created_day: string;
  /** The Bangkok calendar day of `updated_at`. */
  updated_day: string;
  /** Whether the request is flagged. The flag note stays off this read. */
  flagged: boolean;
  /** A rejection-code token, or null. The free-text reason stays off. */
  rejection_code: string | null;
  /** `manual` or `auto`. */
  withdraw_mode: "auto" | "manual";
  /**
   * The payout-detail fields the member must correct, by name, and the
   * Bangkok day the ask expires. Null when nothing is waiting. The previous
   * account number, name and bank stay off this read.
   */
  payout_correction: {
    fields: string[];
    expires_day: string | null;
  } | null;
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

function knownToken(
  value: unknown,
  allowed: ReadonlySet<string>,
  fallback: string,
): string {
  return typeof value === "string" && allowed.has(value) ? value : fallback;
}

function currencyOf(value: unknown): string {
  return typeof value === "string" && CURRENCY.test(value)
    ? value.toUpperCase()
    : "unknown";
}

function marketOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim();
  return MARKET.test(code) ? code.toUpperCase() : null;
}

function correctionFields(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const kept: string[] = [];
  for (const field of value) {
    if (typeof field !== "string" || !CORRECTION_FIELDS.has(field)) continue;
    if (!kept.includes(field)) kept.push(field);
  }
  return kept;
}

function dayOf(date: Date): string | null {
  const day = bangkokDayKey(date);
  return day && DAY.test(day) ? day : null;
}

/**
 * The redacted detail of one stored withdrawal. `mycashbackAmount` is the
 * live companion's `amount_total`, or null when there is none. Copies only
 * `AdminV2WithdrawalDetail`. Returns null when the row has no withdrawal id,
 * no member id, or no time a Bangkok day can be named from, so a caller
 * refuses instead of sending a partial row.
 */
export function adminV2WithdrawalDetail(
  row: object,
  mycashbackAmount: number | null,
): AdminV2WithdrawalDetail | null {
  const source = row as Record<string, unknown>;
  const id = hexId(source._id ?? source.id);
  const userId = hexId(source.user_id);
  const created = asDate(source.createdAt ?? source.created_at);
  const updated = asDate(source.updatedAt ?? source.updated_at) ?? created;
  if (!id || !userId || !created || !updated) return null;
  const createdDay = dayOf(created);
  const updatedDay = dayOf(updated);
  if (!createdDay || !updatedDay) return null;
  const amountTotal = cutMoney2(asNumber(source.amount_total));
  const amountNet = cutMoney2(asNumber(source.amount_net));
  const fields = correctionFields(source.payout_correction_fields);
  const expires = asDate(source.payout_correction_expires_at);
  return {
    id,
    status: knownToken(source.status, WITHDRAWAL_DETAIL_STATUSES, "unknown"),
    market: marketOf(source.market),
    method: knownToken(source.method, WITHDRAWAL_DETAIL_METHODS, "unknown"),
    currency: currencyOf(source.currency),
    amount_total: amountTotal,
    amount_net: amountNet,
    fee: cutMoney2(amountTotal - amountNet),
    mycashback_amount:
      typeof mycashbackAmount === "number" ? cutMoney2(mycashbackAmount) : null,
    user_id: userId,
    created_at: created.toISOString(),
    updated_at: updated.toISOString(),
    created_day: createdDay,
    updated_day: updatedDay,
    flagged: source.flagged === true,
    rejection_code: isWithdrawRejectionCode(source.rejection_code)
      ? source.rejection_code
      : null,
    withdraw_mode: source.withdraw_mode === "manual" ? "manual" : "auto",
    payout_correction:
      fields.length > 0
        ? { fields, expires_day: expires ? dayOf(expires) : null }
        : null,
  };
}
