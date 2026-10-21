import {
  canonicalConversionStatus,
  CANONICAL_APPROVED_CONVERSION_STATUS,
  isFinalConversionStatus,
} from 'src/common/conversion-status';

/**
 * #3109 (flow B2) — how long a tap record is kept, by the status of the orders
 * it led to. Owner decision, 2 Oct 2026:
 *
 * - an order still Pending: keep the tap, however long that takes;
 * - Confirmed: keep it 30 days after the order was Confirmed;
 * - Rejected: keep it 90 days after the order was Rejected;
 * - a tap that never led to an order: 90 days (the claim window; a claim
 *   copies its tap onto itself, see tap-snapshot.ts).
 *
 * Mongo deletes a row once `expires_at` has passed (TTL index with
 * `expireAfterSeconds: 0`). A row with no `expires_at` is never deleted. One
 * tap can lead to several orders (a cart split per shop), so the tap keeps a
 * short list of its orders and is kept while ANY of them is Pending; once all
 * are final it expires at the latest of their deadlines.
 *
 * "Confirmed" and "Rejected" are the stored statuses `isFinalConversionStatus`
 * calls final (#3107): `approved` (and legacy `paid`) is Confirmed, every other
 * final status is Rejected. Anything else (pending, a quarantined hold, an
 * unknown value) reads as Pending to the member, so the tap is kept.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export const TAP_RETENTION_NO_ORDER_MS = 90 * DAY_MS;
export const TAP_RETENTION_CONFIRMED_MS = 30 * DAY_MS;
export const TAP_RETENTION_REJECTED_MS = 90 * DAY_MS;

/**
 * Orders one tap may list. A tap linked to more than this many orders is
 * kept for good (`retention_hold`) rather than tracked further: the list stays
 * small, and an unexpected case keeps data instead of losing it.
 */
export const TAP_RETENTION_MAX_ORDERS = 50;

export type TapOrderState = 'open' | 'confirmed' | 'rejected';

export type TapRetentionOrder = {
  /** The order's canonical conversion identity (source:account:id). */
  key: string;
  state: TapOrderState;
  /** When this tap first saw the order in `state`. */
  at: Date;
};

export type TapRetentionUpdate = {
  key: string;
  /**
   * The order's state as stored after this write, or `null` when this write
   * does not say (the notice was stale, held or ignored). `null` leaves an
   * order the tap already lists as it is, and lists a new one as open.
   */
  state: TapOrderState | null;
};

export type TapRetentionNext = {
  orders: TapRetentionOrder[];
  hold: boolean;
  /** `null` = keep (no `expires_at`). */
  expiresAt: Date | null;
  changed: boolean;
};

const STATES: readonly TapOrderState[] = ['open', 'confirmed', 'rejected'];

/** A stored conversion status as a tap order state. */
export function tapOrderStateForStatus(status: unknown): TapOrderState {
  if (!isFinalConversionStatus(status)) return 'open';
  return canonicalConversionStatus(status) ===
    CANONICAL_APPROVED_CONVERSION_STATUS
    ? 'confirmed'
    : 'rejected';
}

/** The deadline written on every new tap row: 90 days, until an order links. */
export function noOrderTapExpiresAt(occurredAt: Date): Date {
  return new Date(occurredAt.getTime() + TAP_RETENTION_NO_ORDER_MS);
}

function deadlineOf(order: TapRetentionOrder): number {
  return (
    order.at.getTime() +
    (order.state === 'confirmed'
      ? TAP_RETENTION_CONFIRMED_MS
      : TAP_RETENTION_REJECTED_MS)
  );
}

function storedOrders(raw: unknown): {
  orders: TapRetentionOrder[];
  malformed: boolean;
} {
  if (raw === undefined || raw === null)
    return { orders: [], malformed: false };
  if (!Array.isArray(raw)) return { orders: [], malformed: true };
  const orders: TapRetentionOrder[] = [];
  let malformed = false;
  for (const entry of raw) {
    const record = entry as Partial<TapRetentionOrder> | null;
    const at =
      record?.at instanceof Date ? record.at : new Date(String(record?.at));
    if (
      typeof record?.key !== 'string' ||
      !record.key ||
      !STATES.includes(record.state as TapOrderState) ||
      Number.isNaN(at.getTime())
    ) {
      malformed = true;
      continue;
    }
    const existing = orders.findIndex((order) => order.key === record.key);
    const order = { key: record.key, state: record.state!, at };
    if (existing === -1) orders.push(order);
    else if (order.at.getTime() >= orders[existing].at.getTime()) {
      orders[existing] = order;
    }
  }
  return { orders, malformed };
}

/**
 * Pure: the tap's order list and deadline after one order write.
 *
 * Fails closed: a list that cannot be read, a hold, or any open order keeps
 * the tap (`expiresAt: null`). An order that keeps its state keeps the time it
 * reached that state, so a repeated notice never moves the deadline.
 */
export function nextTapRetention(
  current: { orders?: unknown; hold?: unknown },
  update: TapRetentionUpdate,
  now: Date = new Date(),
): TapRetentionNext {
  const read = storedOrders(current.orders);
  const orders = read.orders;
  let hold = current.hold === true || read.malformed;
  let changed = hold !== (current.hold === true);

  const index = orders.findIndex((order) => order.key === update.key);
  if (index === -1) {
    if (orders.length >= TAP_RETENTION_MAX_ORDERS) {
      if (!hold) changed = true;
      hold = true;
    } else {
      orders.push({ key: update.key, state: update.state ?? 'open', at: now });
      changed = true;
    }
  } else if (update.state !== null && orders[index].state !== update.state) {
    orders[index] = { key: update.key, state: update.state, at: now };
    changed = true;
  }

  const keep =
    hold ||
    orders.length === 0 ||
    orders.some((order) => order.state === 'open');
  const expiresAt = keep
    ? null
    : new Date(Math.max(...orders.map((order) => deadlineOf(order))));
  return { orders, hold, expiresAt, changed };
}
