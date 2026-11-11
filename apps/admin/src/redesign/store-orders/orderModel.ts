/**
 * Store orders redesign (#4261 / page 70): status words, filters, next-step
 * actions, and money/member cells. Copy follows the canvas boards, not the
 * classic CatalogManagementClient snake_case pills.
 */
import type {
  AdminV2CommerceOrder,
  AdminV2CommerceOrderAdminStatus,
  AdminV2CommerceOrderStatus,
  AdminV2OrderHistoryEntry,
  AdminV2OrderHistoryStep,
} from "@gogocash/contracts";

import { EMPTY_VALUE, formatDateTimeLine, formatMoney } from "../format";
import type { StatusTone } from "../ui/statusTones";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

/** List filter values drawn on board 1A. */
export const ORDER_STATUS_FILTERS = [
  { value: "all", label: "All" },
  { value: "to_pack", label: "To pack" },
  { value: "waiting_for_payment", label: "Waiting for payment" },
  { value: "sent", label: "Sent" },
  { value: "cancelled_or_refunded", label: "Cancelled or refunded" },
] as const;

export type OrderStatusFilter = (typeof ORDER_STATUS_FILTERS)[number]["value"];

export type OrderListStatusWord =
  | "To pack"
  | "Packing"
  | "Waiting for payment"
  | "Sent"
  | "Cancelled or refunded";

const LIST_STATUS_TONE: Record<OrderListStatusWord, StatusTone> = {
  "To pack": "warning",
  Packing: "warning",
  "Waiting for payment": "warning",
  Sent: "positive",
  "Cancelled or refunded": "neutral",
};

/** Guide words for the list status column. */
export function orderListStatusWord(
  status: AdminV2CommerceOrderStatus,
): OrderListStatusWord {
  switch (status) {
    case "pending_payment":
      return "Waiting for payment";
    case "paid":
      return "To pack";
    case "processing":
      return "Packing";
    case "fulfilled":
      return "Sent";
    case "cancelled":
    case "refunded":
      return "Cancelled or refunded";
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
}

export function orderListStatusTone(word: OrderListStatusWord): StatusTone {
  return LIST_STATUS_TONE[word];
}

/** True when the list should show a red payment-failed line under the status. */
export function paymentFailedLine(
  row: Pick<AdminV2CommerceOrder, "payment_status">,
): string | null {
  return row.payment_status === "failed" ? "Payment failed" : null;
}

export type OrderNextAction = {
  label: "Start packing" | "Mark as sent" | "Cancel order" | "Mark as refunded";
  status: AdminV2CommerceOrderAdminStatus;
  /** Refund needs payments:refund; others need orders:manage. */
  needsRefundPermission?: boolean;
  tone?: "primary" | "danger" | "secondary";
};

/**
 * The one next-step button on the list row (board 1A). Panel may show more.
 */
export function listNextAction(
  row: Pick<AdminV2CommerceOrder, "status" | "payment_status">,
): OrderNextAction | null {
  if (row.status === "paid" && row.payment_status === "paid") {
    return { label: "Start packing", status: "processing", tone: "primary" };
  }
  if (row.status === "processing" && row.payment_status === "paid") {
    return { label: "Mark as sent", status: "fulfilled", tone: "primary" };
  }
  if (
    row.status === "pending_payment" &&
    ["unpaid", "pending", "failed"].includes(row.payment_status)
  ) {
    return { label: "Cancel order", status: "cancelled", tone: "danger" };
  }
  return null;
}

/**
 * Footer actions on the open-order panel (board 1B). Only transitions the
 * server accepts today (commerce-order-status.ts). Cancel is unpaid-only;
 * paid exits use Mark as refunded (records + restocks; Stripe refund is manual).
 */
export function panelActions(
  row: Pick<AdminV2CommerceOrder, "status" | "payment_status">,
): OrderNextAction[] {
  const actions: OrderNextAction[] = [];
  const next = listNextAction(row);
  if (next) actions.push(next);

  const paidPath =
    row.payment_status === "paid" &&
    (row.status === "paid" ||
      row.status === "processing" ||
      row.status === "fulfilled");

  if (paidPath && !actions.some((a) => a.status === "refunded")) {
    actions.push({
      label: "Mark as refunded",
      status: "refunded",
      needsRefundPermission: true,
      tone: "danger",
    });
  }

  return actions;
}

export function matchesStatusFilter(
  row: Pick<AdminV2CommerceOrder, "status">,
  filter: OrderStatusFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "to_pack":
      return row.status === "paid" || row.status === "processing";
    case "waiting_for_payment":
      return row.status === "pending_payment";
    case "sent":
      return row.status === "fulfilled";
    case "cancelled_or_refunded":
      return row.status === "cancelled" || row.status === "refunded";
    default: {
      const unreachable: never = filter;
      return unreachable;
    }
  }
}

function orderSearchHaystack(
  row: Pick<AdminV2CommerceOrder, "order_number" | "user_id" | "memberName">,
): string {
  const name = row.memberName?.displayName?.trim() ?? "";
  return `${row.order_number} ${name} ${row.user_id}`.toLowerCase();
}

export function filterStoreOrders(
  rows: readonly AdminV2CommerceOrder[],
  {
    status,
    search,
  }: {
    status: OrderStatusFilter;
    search: string;
  },
): AdminV2CommerceOrder[] {
  const q = search.trim().toLowerCase();
  return rows.filter((row) => {
    if (!matchesStatusFilter(row, status)) return false;
    if (!q) return true;
    return orderSearchHaystack(row).includes(q);
  });
}

/** Integer minor units → guide money (`1,290.00 THB`). */
export function formatOrderMoney(
  amountMinor: number,
  currency: string,
): string {
  if (!Number.isSafeInteger(amountMinor)) return EMPTY_VALUE;
  const code = currency.trim().toUpperCase() || "THB";
  const negative = amountMinor < 0;
  const abs = negative ? -amountMinor : amountMinor;
  const whole = Math.trunc(abs / 100);
  const fraction = String(abs % 100).padStart(2, "0");
  return formatMoney(`${negative ? "-" : ""}${whole}.${fraction}`, code);
}

export function itemCountLabel(count: number): string {
  return count === 1 ? "1 item" : `${count} items`;
}

/**
 * The member's username (D3, #3667), or null when the account has none. Never
 * a dash or a placeholder: the kit's MemberCell then shows the user ID alone.
 */
export function memberDisplayName(
  row: Pick<AdminV2CommerceOrder, "memberName">,
): string | null {
  return row.memberName?.displayName?.trim() || null;
}

export function paymentProviderLabel(provider: string): string {
  const p = provider.trim().toLowerCase();
  if (p === "stripe" || p === "card") return "Paid by card";
  if (!p) return EMPTY_VALUE;
  return `Paid by ${provider}`;
}

/** Panel timeline labels (Bought / Packing / Sent …). */
export function historyStepLabel(step: AdminV2OrderHistoryStep): string {
  switch (step) {
    case "made":
      return "Bought";
    case "paid":
      return "Paid";
    case "packing":
      return "Packing";
    case "sent":
      return "Sent";
    case "cancelled":
      return "Cancelled";
    case "refunded":
      return "Refunded";
    default: {
      const unreachable: never = step;
      return unreachable;
    }
  }
}

/**
 * Live API still omits `history` until #4255. Missing → Waiting on the server.
 * Mock always sends an array.
 */
export function orderHistoryOrWaiting(
  row: Pick<AdminV2CommerceOrder, "history">,
): { kind: "waiting" } | { kind: "steps"; steps: AdminV2OrderHistoryEntry[] } {
  if (!Array.isArray(row.history)) return { kind: "waiting" };
  return { kind: "steps", steps: row.history };
}

export function historyActorLine(entry: AdminV2OrderHistoryEntry): string {
  const when = formatDateTimeLine(entry.at);
  if (entry.actor.kind === "admin" && entry.actor.label) {
    return `${entry.actor.label} · ${when}`;
  }
  if (entry.actor.kind === "member") return `Member · ${when}`;
  return `System · ${when}`;
}

export function itemSizeLabel(
  item: AdminV2CommerceOrder["items"][number],
): string | null {
  const sku = item.variant_sku?.trim();
  if (!sku) return null;
  return sku;
}

export function pageSlice<T>(
  rows: readonly T[],
  page: number,
  pageSize: number = DEFAULT_PAGE_SIZE,
): T[] {
  const start = Math.max(0, (page - 1) * pageSize);
  return rows.slice(start, start + pageSize);
}

export function pageCount(
  total: number,
  pageSize: number = DEFAULT_PAGE_SIZE,
): number {
  if (total <= 0) return 1;
  return Math.ceil(total / pageSize);
}
