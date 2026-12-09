import type { Types } from 'mongoose';

import type { StoredOrderHistoryEntry } from './commerce-order-history';
import type { InventoryReservationItem } from './catalog-products.port';
import type {
  CommerceOrderStatus,
  CommercePaymentStatus,
} from './schemas/order.schema';
import type { PaymentAttemptStatus } from './schemas/payment-attempt.schema';

export type CommerceOrderItemRow = {
  product_id: Types.ObjectId;
  variant_sku: string;
  quantity: number;
  unit_amount: number;
  currency: string;
  title: string;
  image_url?: string;
};

export type CommerceOrderRow = {
  _id: Types.ObjectId;
  order_number: string;
  user_id: string;
  items: CommerceOrderItemRow[];
  currency: string;
  subtotal_amount: number;
  total_amount: number;
  status: CommerceOrderStatus;
  payment_status: CommercePaymentStatus;
  payment_provider?: string;
  checkout_session_id?: string;
  shipping_address?: Record<string, unknown>;
  admin_note?: string;
  paid_at?: Date;
  fulfilled_at?: Date;
  history?: StoredOrderHistoryEntry[];
  createdAt?: Date;
  updatedAt?: Date;
};

export type PaymentAttemptRow = {
  _id: Types.ObjectId;
  order_id: Types.ObjectId;
  user_id: string;
  provider: string;
  provider_session_id: string;
  checkout_url?: string;
  idempotency_key: string;
  amount: number;
  currency: string;
  status: PaymentAttemptStatus;
  provider_event_ids: string[];
};

export type PaymentAttemptRecord = PaymentAttemptRow;

export type NewCommerceOrder = {
  order_number: string;
  user_id: string;
  items: CommerceOrderItemRow[];
  currency: string;
  subtotal_amount: number;
  total_amount: number;
  payment_status: CommercePaymentStatus;
  shipping_address: Record<string, unknown>;
  history: StoredOrderHistoryEntry[];
};

export type NewPaymentAttempt = {
  order_id: Types.ObjectId;
  user_id: string;
  provider: string;
  provider_session_id: string;
  checkout_url: string;
  idempotency_key: string;
  amount: number;
  currency: string;
  status: PaymentAttemptStatus;
};

export type NewInventoryReservation = {
  product_id: Types.ObjectId;
  order_id: Types.ObjectId;
  user_id: string;
  variant_sku: string;
  quantity: number;
  expires_at: Date;
};

export type AdminOrdersFilter = {
  status?: CommerceOrderStatus;
  userIds?: string[];
};

/**
 * Port for commerce orders, payment attempts, inventory reservations, and
 * buyer display usernames (`CommerceService` Stage 1 extraction).
 */
export abstract class CommerceOrdersPort {
  abstract findPaymentAttemptByIdempotencyKeyAndUser(
    idempotencyKey: string,
    userId: string,
  ): Promise<PaymentAttemptRow | null>;

  abstract findPaymentAttemptByIdempotencyKeyOtherUser(
    idempotencyKey: string,
    userId: string,
  ): Promise<PaymentAttemptRow | null>;

  abstract findReusablePendingAttempt(
    orderId: Types.ObjectId,
    userId: string,
  ): Promise<PaymentAttemptRow | null>;

  abstract findPaymentAttemptByProviderSession(
    providerSessionId: string,
  ): Promise<PaymentAttemptRecord | null>;

  abstract savePaymentAttempt(attempt: PaymentAttemptRecord): Promise<void>;

  abstract createPaymentAttempt(input: NewPaymentAttempt): Promise<void>;

  abstract markPaymentAttemptsRefunded(orderId: Types.ObjectId): Promise<void>;

  abstract countPendingOrders(
    userId: string,
    pendingPaymentStatuses: readonly CommercePaymentStatus[],
  ): Promise<number>;

  abstract findLatestPendingOrder(
    userId: string,
    pendingPaymentStatuses: readonly CommercePaymentStatus[],
  ): Promise<CommerceOrderRow | null>;

  abstract createOrder(input: NewCommerceOrder): Promise<CommerceOrderRow>;

  abstract setOrderCheckoutSession(
    orderId: Types.ObjectId,
    checkoutSessionId: string,
  ): Promise<void>;

  abstract findCustomerOrders(
    userId: string,
    limit: number,
  ): Promise<CommerceOrderRow[]>;

  abstract findAdminOrders(
    filter: AdminOrdersFilter,
    limit: number,
  ): Promise<CommerceOrderRow[]>;

  abstract findOrderById(
    orderId: Types.ObjectId,
  ): Promise<CommerceOrderRow | null>;

  abstract commitOrderStatusUpdate(
    input: {
      orderId: Types.ObjectId;
      patch: Record<string, unknown>;
      historyStep: StoredOrderHistoryEntry;
    },
    onUpdated?: (txContext?: unknown) => Promise<void>,
  ): Promise<CommerceOrderRow | null>;

  abstract markOrderPaid(
    orderId: Types.ObjectId,
    paidAt: Date,
    historyStep: StoredOrderHistoryEntry,
  ): Promise<void>;

  abstract markOrderCancelled(
    orderId: Types.ObjectId,
    historyStep: StoredOrderHistoryEntry,
  ): Promise<void>;

  abstract insertReservations(
    reservations: NewInventoryReservation[],
  ): Promise<void>;

  abstract claimNextActiveReservation(
    orderId: Types.ObjectId,
    status: 'committed' | 'released',
  ): Promise<InventoryReservationItem | null>;

  abstract findUsernamesByIds(
    userIds: readonly string[],
  ): Promise<Map<string, string>>;
}
