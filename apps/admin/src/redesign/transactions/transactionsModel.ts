/**
 * Transactions (page 16, #4199): the pure helpers behind the page. The list,
 * its filters and the flag note follow the contract in
 * `packages/contracts/src/admin-v2-money-home.ts` (BE-31 and BE-31b, #4195).
 */
import {
  ADMIN_V2_TRANSACTIONS_MAX_LIMIT,
  bangkokDayKey,
  cutMoney2,
  type AdminV2ActivityEvent,
  type AdminV2TransactionRange,
  type AdminV2TransactionRow,
  type AdminV2TransactionType,
  type AdminV2TransactionsQuery,
} from "@gogocash/contracts";

import { formatWithdrawAmount } from "@/components/withdraw/withdrawAmountBreakdown";
import { meetsApiRoleFloor, type Permission } from "@/lib/rbac";
import { isPayoutDetailsExpired } from "@/lib/withdrawRowDisplay";

import { EMPTY_VALUE, formatMoney } from "../format";
import type { FiledRange } from "../ui/RangeToggle";
import type { StatusName, StatusTone } from "../ui/statusTones";

/** The react-query root of this page's reads; a flag write re-reads all of them. */
export const TRANSACTIONS_QUERY_ROOT = ["transactions", "v2"] as const;

/** What the API keeps with a flag: the note trimmed, at most 500 characters. */
export const FLAG_NOTE_MAX = 500;

/** The export reads the list through the same route, which never sends more than this. */
const EXPORT_ROW_CAP = ADMIN_V2_TRANSACTIONS_MAX_LIMIT;

const COUNT = new Intl.NumberFormat("en-US");

/* ---------- Filters ---------- */

export type TypeFilter = "" | AdminV2TransactionType;

export type TransactionFilters = {
  /** As typed; trimmed when sent. */
  search: string;
  type: TypeFilter;
  /** A stored status, or "" for every status. */
  status: string;
  /** The drawn chips 7D, 30D, 90D, or All (no `range` sent). */
  range: FiledRange;
  flaggedOnly: boolean;
};

export const NO_FILTERS: TransactionFilters = {
  search: "",
  type: "",
  status: "",
  range: "All",
  flaggedOnly: false,
};

export const TYPE_OPTIONS = [
  { value: "", label: "All types" },
  { value: "conversion", label: "Cashback conversions" },
  { value: "withdrawal", label: "Withdrawals" },
] as const;

/**
 * Every status the route stores, in the guide's words. On conversions the API
 * reads `approved` and `paid` as one; the withdrawal-only statuses match no
 * conversion.
 */
export const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "pending", label: "Pending" },
  { value: "awaiting_payout_details", label: "Awaiting details" },
  { value: "approved", label: "Approved" },
  { value: "paid", label: "Paid" },
  { value: "rejected", label: "Rejected" },
  { value: "returned", label: "Returned" },
] as const;

export const FLAG_OPTIONS = [
  { value: "", label: "All transactions" },
  { value: "true", label: "Flagged only" },
] as const;

const RANGE_PARAM: Record<FiledRange, AdminV2TransactionRange | undefined> = {
  "7D": "7d",
  "30D": "30d",
  "90D": "90d",
  All: undefined,
};

export function isFiltered(filters: TransactionFilters): boolean {
  return Boolean(
    filters.search.trim() ||
    filters.type ||
    filters.status ||
    filters.range !== "All" ||
    filters.flaggedOnly,
  );
}

/**
 * The filters as the API reads them. A key with no value is left out, never
 * sent empty: the pipe refuses `flagged=false` and an unknown `range`.
 */
export function exportQuery(
  filters: TransactionFilters,
): Omit<AdminV2TransactionsQuery, "page" | "limit"> {
  const query: Omit<AdminV2TransactionsQuery, "page" | "limit"> = {};
  const search = filters.search.trim();
  if (search) query.search = search;
  if (filters.type) query.type = filters.type;
  if (filters.status) query.status = filters.status;
  const range = RANGE_PARAM[filters.range];
  if (range) query.range = range;
  if (filters.flaggedOnly) query.flagged = "true";
  return query;
}

export function listQuery(
  filters: TransactionFilters,
  page: number,
  limit: number,
): AdminV2TransactionsQuery {
  return { page, limit, ...exportQuery(filters) };
}

/**
 * One frame's count: the list's other filters with the frame's own type, one
 * row read for its `meta.total`. Picking a type in the list never zeroes the
 * other frame.
 */
export function countQuery(
  filters: TransactionFilters,
  type: AdminV2TransactionType,
): AdminV2TransactionsQuery {
  return { page: 1, limit: 1, ...exportQuery({ ...filters, type }) };
}

/* ---------- Export ---------- */

/** What the page says beside Export when the file cannot hold every match. */
export function exportNote(total: number): string | null {
  if (total <= EXPORT_ROW_CAP) return null;
  return `Export holds only the newest ${EXPORT_ROW_CAP} of ${COUNT.format(total)} matching rows. Narrow the filters to get the rest.`;
}

/** The toast line after an export the cap cut, or null when it holds every match. */
export function exportCutLine(total: number): string | null {
  if (total <= EXPORT_ROW_CAP) return null;
  return `The newest ${EXPORT_ROW_CAP} of ${COUNT.format(total)} matching rows.`;
}

export function exportFileName(now: Date): string {
  return `transactions-${bangkokDayKey(now) ?? "undated"}.csv`;
}

/* ---------- Row words ---------- */

/**
 * `1,290.00 THB` in the row's own currency, cut and never rounded. A
 * conversion (the partner's commission) is cut to 2 decimals, as the contract
 * asks. A withdrawal reads as the Withdraw, Member and Linked records pages
 * show it (#3106 owner call 3): 2 decimals, or up to 6 for USD, USDT, USDC
 * and cUSD, so support comparing a disputed withdrawal sees one amount.
 * Amounts in different currencies are never added anywhere on this page.
 */
export function transactionMoney(
  row: Pick<AdminV2TransactionRow, "amount" | "currency" | "type">,
): string {
  const { amount } = row;
  if (typeof amount !== "number" || !Number.isFinite(amount)) {
    return EMPTY_VALUE;
  }
  const currency = row.currency.trim() || "THB";
  if (row.type === "withdrawal") {
    return `${formatWithdrawAmount(amount, currency)} ${currency}`;
  }
  return formatMoney(cutMoney2(amount), currency);
}

export function typeWord(
  type: AdminV2TransactionType,
): "Cashback conversion" | "Withdrawal" {
  return type === "withdrawal" ? "Withdrawal" : "Cashback conversion";
}

/** A conversion by its shop's name; a withdrawal as one. */
export function transactionWhat(row: AdminV2TransactionRow): string {
  if (row.type === "withdrawal") return "Withdrawal";
  return row.offer_name?.trim() || "Cashback conversion";
}

export type TransactionStatusPill =
  | { kind: "named"; status: StatusName }
  | { kind: "free"; label: string; tone: StatusTone };

const STATUS_WORDS: Record<string, StatusName> = {
  pending: "Pending",
  awaiting_payout_details: "Awaiting details",
  approved: "Approved",
  paid: "Paid",
  rejected: "Rejected",
  returned: "Returned",
};

/** The status in the guide's words; one the guide does not name keeps its own. */
export function transactionStatusPill(
  row: AdminV2TransactionRow,
): TransactionStatusPill {
  if (
    row.type === "withdrawal" &&
    isPayoutDetailsExpired(row.status, row.rejection_code)
  ) {
    return { kind: "named", status: "Expired" };
  }
  const stored = String(row.status ?? "")
    .trim()
    .toLowerCase();
  const named = STATUS_WORDS[stored];
  if (named) return { kind: "named", status: named };
  if (!stored) return { kind: "free", label: "No status", tone: "neutral" };
  const words = stored.replace(/_+/g, " ");
  return {
    kind: "free",
    label: `${words.charAt(0).toUpperCase()}${words.slice(1)}`,
    tone: "neutral",
  };
}

/**
 * The note the admin sent with the last Flag or Remove flag, trimmed; null
 * when none is stored. On a row that is not flagged it is why the flag was
 * removed. On a flagged row it is why only when the newest flag event was an
 * admin's (`flagSource`): the system flags a row without touching it, so a
 * system flag after an admin's removal keeps the removal note.
 */
export function flagNote(row: AdminV2TransactionRow): string | null {
  const note =
    typeof row.admin_flag_reason === "string"
      ? row.admin_flag_reason.trim()
      : "";
  return note || null;
}

/** Why the note cannot be sent yet, or null when it can. */
export function flagNoteProblem(note: string): string | null {
  const trimmed = note.trim();
  if (!trimmed) return "Write a note. The server keeps it with the flag.";
  if (trimmed.length > FLAG_NOTE_MAX) {
    return `At most ${FLAG_NOTE_MAX} characters.`;
  }
  return null;
}

/* ---------- Permissions ---------- */

/**
 * Flag and Remove flag (`PUT /admin/transactions/:id/flag`) are `approver`
 * with conversion:manage on the API. A custom role passes on the permission.
 */
export function canFlagTransactions(
  apiRole: unknown,
  can: (permission: Permission) => boolean,
): boolean {
  return (
    meetsApiRoleFloor(apiRole, "approver", () => can("conversion:manage")) &&
    can("conversion:manage")
  );
}

/** The export (`GET /admin/transactions/export`) is `support` and up. */
export function canExportTransactions(apiRole: unknown): boolean {
  return meetsApiRoleFloor(apiRole, "support");
}

/* ---------- Platform activity ---------- */

export type FlaggedBy = { by: string; at: string };

/**
 * Who flagged it and when: the newest `transaction.flag` event, when that
 * event says it set the flag. An event that removed it, one that does not
 * say, or none at all, names nobody: the flag then came from somewhere
 * Platform activity does not record.
 */
export function lastFlagBy(
  events: readonly AdminV2ActivityEvent[],
): FlaggedBy | null {
  const newest = events.find((event) => event.action === "transaction.flag");
  if (!newest || newest.metadata?.flagged !== true) return null;
  const by = newest.actor_label?.trim() || newest.actor_id?.trim() || "";
  if (!by) return null;
  return { by, at: newest.occurred_at };
}

/**
 * Where a flag came from, which decides whether this page may remove it.
 *
 * - `admin`: the newest `transaction.flag` event set it, so an admin disputed
 *   the row, and Remove flag (with a note and a yes) undoes that.
 * - `system`: no admin flag is the newest event, so the system held the row
 *   (postback and ingest integrity holds, on-chain withdrawal records). The
 *   row does not say which, and clearing it here would skip the Held page's
 *   reviewed release, so this page never offers Remove flag.
 * - `hidden`: a country-scoped admin who sees no flag event at all. Platform
 *   activity shows those admins only events stamped with one of their
 *   markets, and flag events carry none yet, so the source is unknown and
 *   Remove flag stays off.
 *
 * The row itself carries no flag source yet; #5305 adds one on the server.
 */
export type FlagSource =
  ({ kind: "admin" } & FlaggedBy) | { kind: "system" } | { kind: "hidden" };

export function flagSource(
  events: readonly AdminV2ActivityEvent[],
  isHq: boolean,
): FlagSource {
  const by = lastFlagBy(events);
  if (by) return { kind: "admin", ...by };
  const seen = events.some((event) => event.action === "transaction.flag");
  return seen || isHq ? { kind: "system" } : { kind: "hidden" };
}

/* ---------- After a flag write ---------- */

function isRowFor(value: unknown, id: string): value is AdminV2TransactionRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<AdminV2TransactionRow>;
  return row._id === id && typeof row.flagged === "boolean";
}

/**
 * The row to show once the server accepted a Flag or Remove flag: the row it
 * answered with, or, when the answer is not this row, the row with what the
 * server stores (the flag and the trimmed note).
 */
export function savedRow(
  answer: unknown,
  sent: AdminV2TransactionRow,
  flagged: boolean,
  note: string,
): AdminV2TransactionRow {
  if (isRowFor(answer, sent._id)) return answer;
  return { ...sent, flagged, admin_flag_reason: note.trim() };
}
