import type {
  CommerceOrder,
  CommerceOrderStatus,
  CommercePaymentStatus,
} from './schemas/order.schema';

/*
 * The only commerce order fields a signed-in member may read about their own
 * orders (`GET /commerce/orders`).
 *
 * The customer app reads these as `CustomerOrder`
 * (apps/app/src/catalog/types.ts) on `CustomerOrdersScreen`.
 * `member-order.contract.spec.ts` keeps the lists in step. Everything else
 * stays server-side: `admin_note` (free text an admin writes when changing the
 * status), `user_id`, payment-provider internals (`payment_provider`,
 * `checkout_session_id`), and audit and bookkeeping fields (`createdAt`,
 * `updatedAt`, `paid_at`, `fulfilled_at`, `__v`). `items`, `subtotal_amount`
 * and `shipping_address` are not read by the app today; add them here on
 * purpose when a screen needs them. Admin commerce routes keep the full record
 * behind admin auth.
 */
export const MEMBER_ORDER_FIELDS = [
  '_id',
  'order_number',
  'status',
  'payment_status',
  'total_amount',
  'currency',
] as const;

export type MemberOrder = {
  _id: string;
  order_number: string;
  status: CommerceOrderStatus;
  payment_status: CommercePaymentStatus;
  total_amount: number;
  currency: string;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Allowlist projection for one stored order. A field added to the order
 * schema later stays private until it is added here on purpose.
 */
export function toMemberOrder(
  order: Partial<CommerceOrder> & { _id?: unknown },
): MemberOrder {
  return {
    _id: order._id == null ? '' : String(order._id),
    order_number: text(order.order_number),
    status: text(order.status) as CommerceOrderStatus,
    payment_status: text(order.payment_status) as CommercePaymentStatus,
    total_amount: finiteNumber(order.total_amount),
    currency: text(order.currency),
  };
}
