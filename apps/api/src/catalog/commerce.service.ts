import { adminV2MemberName } from '@gogocash/contracts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { Types } from 'mongoose';
import { UserReadPort } from 'src/user/user-read.port';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  assertInScope,
  isEmptyCountryAssignment,
  isHqCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { requireObjectId, requireOneOf } from 'src/common/mongo-query';

import {
  COMMERCE_PAYMENT_PROVIDER,
  CommercePaymentProvider,
  CommerceWebhookEvent,
} from './providers/commerce-payment.provider';
import {
  CreateCheckoutSessionDto,
  UpsertCartItemDto,
  UpdateOrderStatusDto,
} from './dto/catalog.dto';
import {
  CatalogProductsPort,
  type InventoryReservationItem,
} from './catalog-products.port';
import { CommerceCartPort } from './commerce-cart.port';
import {
  CommerceOrdersPort,
  type CommerceOrderRow,
  type PaymentAttemptRecord,
} from './commerce-orders.port';
import { buildCheckoutRedirectUrls } from './commerce-checkout-urls';
import {
  orderHistoryEntryForStatus,
  presentOrderHistory,
  type StoredOrderHistoryEntry,
} from './commerce-order-history';
import { validateAdminOrderStatusTransition } from './commerce-order-status';
import { toMemberOrder, type MemberOrder } from './member-order';
import type { CommerceOrderStatus } from './schemas/order.schema';

const PENDING_PAYMENT_STATUSES = ['pending', 'unpaid'] as const;

const ORDER_NUMBER_SUFFIX_LENGTH = 6;
const ORDER_NUMBER_SUFFIX_SPACE = 36 ** ORDER_NUMBER_SUFFIX_LENGTH;

@Injectable()
export class CommerceService {
  constructor(
    @Inject(COMMERCE_PAYMENT_PROVIDER)
    private readonly paymentProvider: CommercePaymentProvider,
    // #6464 Part K6: the member's cart, the product a cart line is put for,
    // and the order owner's market go through the data-access layer.
    private readonly carts: CommerceCartPort,
    private readonly products: CatalogProductsPort,
    private readonly orders: CommerceOrdersPort,
    @Optional() private readonly users?: UserReadPort,
    @Optional() private readonly adminActivity?: AdminActivityService,
  ) {}

  private async assertOrderInScope(
    userId: string,
    access: AdminGeoAccess,
  ): Promise<void> {
    if (isHqCountrySet(access.countrySet)) return;
    if (isEmptyCountryAssignment(access.countrySet)) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    if (!this.users) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    const user = await this.users.findConversionOwnerMarketById(userId);
    const market = typeof user?.market === 'string' ? user.market : '';
    if (!market) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    assertInScope([market], access.countrySet);
  }

  getCart(userId: string) {
    return this.getOrCreateActiveCart(userId);
  }

  async upsertCartItem(userId: string, dto: UpsertCartItemDto) {
    const product = await this.products.findPublishedById({
      now: new Date(),
      id: requireObjectId(String(dto.product_id), 'product id'),
    });
    if (!product) throw new NotFoundException('Product not found');

    const variant = product.variants?.find(
      (v) => v.sku === dto.variant_sku && v.active,
    ) || {
      sku: product.default_sku,
      price_amount: product.price_amount,
      currency: product.currency,
      inventory_quantity: product.inventory_quantity,
      reserved_quantity: product.reserved_quantity,
      image_url: product.images?.[0],
    };
    if (variant.sku !== dto.variant_sku)
      throw new BadRequestException('Product variant not found');

    const available = Math.max(
      0,
      (variant.inventory_quantity ?? 0) - (variant.reserved_quantity ?? 0),
    );
    if (available < dto.quantity) {
      throw new BadRequestException('Insufficient inventory');
    }

    const cart = await this.getOrCreateActiveCart(userId);
    const item = {
      product_id: requireObjectId(String(dto.product_id), 'product id'),
      variant_sku: dto.variant_sku,
      quantity: dto.quantity,
      unit_amount: variant.price_amount,
      currency: variant.currency.toUpperCase(),
      title: product.title,
      image_url: variant.image_url || product.images?.[0],
    };
    return this.carts.putLine(
      cart._id,
      { productId: dto.product_id, variantSku: dto.variant_sku },
      item,
    );
  }

  async removeCartItem(userId: string, productId: string, variantSku: string) {
    const cart = await this.getOrCreateActiveCart(userId);
    return this.carts.removeLine(cart._id, { productId, variantSku });
  }

  async createCheckoutSession(
    userId: string,
    dto: CreateCheckoutSessionDto,
    idempotencyKey?: string,
  ) {
    if (!idempotencyKey)
      throw new BadRequestException('Idempotency-Key header is required');

    const validatedUserId = requireObjectId(userId, 'user id').toHexString();

    const ownAttempt =
      await this.orders.findPaymentAttemptByIdempotencyKeyAndUser(
        idempotencyKey,
        validatedUserId,
      );
    if (ownAttempt?.checkout_url) {
      return {
        order_id: String(ownAttempt.order_id),
        checkout_url: ownAttempt.checkout_url,
        provider: ownAttempt.provider,
        reused: true,
      };
    }

    const foreignAttempt =
      await this.orders.findPaymentAttemptByIdempotencyKeyOtherUser(
        idempotencyKey,
        validatedUserId,
      );
    if (foreignAttempt) {
      throw new ConflictException(
        'Idempotency key already used by another user',
      );
    }

    const reusedPending =
      await this.findReusablePendingCheckout(validatedUserId);
    if (reusedPending) return reusedPending;

    const pendingCount = await this.orders.countPendingOrders(
      validatedUserId,
      PENDING_PAYMENT_STATUSES,
    );
    if (pendingCount > 0) {
      throw new BadRequestException(
        'Complete or wait for your pending checkout before starting another',
      );
    }

    const cart = await this.getOrCreateActiveCart(validatedUserId);
    if (!cart.items.length) throw new BadRequestException('Cart is empty');

    const madeAt = new Date();
    const order = await this.orders.createOrder({
      order_number: this.createOrderNumber(),
      user_id: validatedUserId,
      items: cart.items,
      currency: cart.currency,
      subtotal_amount: cart.subtotal_amount,
      total_amount: cart.subtotal_amount,
      payment_status: 'pending',
      shipping_address: dto.shipping_address || {},
      history: [
        orderHistoryEntryForStatus(
          'pending_payment',
          { kind: 'member' },
          null,
          madeAt,
        ),
      ],
    });

    try {
      await this.reserveInventory(order._id, validatedUserId, cart.items);
    } catch (error) {
      // Cancel the newly created pending_payment order when stock reservation fails
      // so the member is not blocked from retrying checkout (#7317).
      await this.orders.markOrderCancelled(
        order._id,
        orderHistoryEntryForStatus(
          'cancelled',
          { kind: 'system' },
          'Inventory reservation failed',
          new Date(),
        ),
      );
      throw error;
    }

    const { successUrl, cancelUrl } = buildCheckoutRedirectUrls(
      String(order._id),
    );
    const checkout = await this.paymentProvider.createCheckoutSession({
      orderId: String(order._id),
      orderNumber: order.order_number,
      userId: validatedUserId,
      amount: order.total_amount,
      currency: order.currency,
      successUrl,
      cancelUrl,
      idempotencyKey,
      lineItems: cart.items.map((item) => ({
        name: item.title,
        quantity: item.quantity,
        unitAmount: item.unit_amount,
        currency: item.currency,
      })),
    });

    await Promise.all([
      this.orders.setOrderCheckoutSession(
        order._id,
        checkout.providerSessionId,
      ),
      this.orders.createPaymentAttempt({
        order_id: order._id,
        user_id: validatedUserId,
        provider: checkout.provider,
        provider_session_id: checkout.providerSessionId,
        checkout_url: checkout.checkoutUrl,
        idempotency_key: idempotencyKey,
        amount: order.total_amount,
        currency: order.currency,
        status: 'pending',
      }),
    ]);

    return {
      order_id: String(order._id),
      order_number: order.order_number,
      checkout_url: checkout.checkoutUrl,
      provider: checkout.provider,
      reused: false,
    };
  }

  /**
   * A member's own orders. Each row goes through `toMemberOrder`, so staff
   * data on the stored order (`admin_note`) never reaches the member.
   */
  async listCustomerOrders(userId: string): Promise<MemberOrder[]> {
    const orders = await this.orders.findCustomerOrders(userId, 50);
    return orders.map((order) => toMemberOrder(order));
  }

  async listAdminOrders(
    query: { status?: string; limit?: number } = {},
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return [];
    }
    const status = query.status
      ? requireOneOf<CommerceOrderStatus>(
          query.status,
          [
            'pending_payment',
            'paid',
            'processing',
            'fulfilled',
            'cancelled',
            'refunded',
          ] as const,
          'status',
        )
      : undefined;
    let userIds: string[] | undefined;
    if (!isHqCountrySet(access.countrySet)) {
      if (!this.users) return [];
      const matchingUsers = await this.users.listMemberIdsInMarketScope(
        access.countrySet,
      );
      userIds = matchingUsers.map((id) => String(id));
    }
    const orders = await this.orders.findAdminOrders(
      { status, userIds },
      Math.min(query.limit || 50, 100),
    );
    return this.withAdminOrderExtras(orders);
  }

  async updateOrderStatus(
    id: string,
    dto: UpdateOrderStatusDto,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    const orderId = requireObjectId(id, 'order id');

    const order = await this.orders.findOrderById(orderId);
    if (!order) throw new NotFoundException('Order not found');
    await this.assertOrderInScope(order.user_id, access);

    validateAdminOrderStatusTransition(
      { status: order.status, payment_status: order.payment_status },
      dto.status as 'processing' | 'fulfilled' | 'cancelled' | 'refunded',
    );

    if (dto.status === 'cancelled') {
      await this.releasePendingOrderInventory(order._id);
    }
    if (dto.status === 'refunded') {
      await this.restoreInventoryForRefund(order);
      await this.orders.markPaymentAttemptsRefunded(order._id);
    }

    const now = new Date();
    const historyStep = orderHistoryEntryForStatus(
      dto.status as 'processing' | 'fulfilled' | 'cancelled' | 'refunded',
      {
        kind: 'admin',
        admin_id: actor?.id ?? null,
        label: actor?.label ?? actor?.id ?? null,
      },
      dto.admin_note,
      now,
    );
    const patch: Record<string, unknown> = {
      status: dto.status,
      admin_note: dto.admin_note,
    };
    if (dto.status === 'fulfilled') patch.fulfilled_at = now;
    if (dto.status === 'refunded') patch.payment_status = 'refunded';
    if (dto.status === 'cancelled') patch.payment_status = 'failed';

    const updated = await this.commitAdminStatusChange({
      orderId,
      patch,
      historyStep,
      actor,
      previousStatus: order.status,
      nextStatus: dto.status,
    });
    const [row] = await this.withAdminOrderExtras([updated]);
    return row;
  }

  /**
   * #4255: status, history step and Platform activity in one transaction when
   * a store transaction is available; otherwise best-effort sequential writes.
   */
  private async commitAdminStatusChange(input: {
    orderId: Types.ObjectId;
    patch: Record<string, unknown>;
    historyStep: StoredOrderHistoryEntry;
    actor?: AdminActor;
    previousStatus: string;
    nextStatus: string;
  }) {
    const updated = await this.orders.commitOrderStatusUpdate(
      {
        orderId: input.orderId,
        patch: input.patch,
        historyStep: input.historyStep,
      },
      async (txContext) => {
        if (this.adminActivity && input.actor?.id) {
          const activity = {
            actor_type: 'admin' as const,
            actor_id: input.actor.id,
            actor_label: input.actor.label || input.actor.id,
            action: 'commerce.order.status_changed',
            entity_type: 'commerce_order',
            entity_id: String(input.orderId),
            summary: `Changed store order status to ${input.nextStatus}`,
            metadata: {
              previous_status: input.previousStatus,
              status: input.nextStatus,
              step: input.historyStep.step,
              ...(input.historyStep.note
                ? { admin_note: input.historyStep.note }
                : {}),
            },
          };
          if (txContext) {
            await this.adminActivity.appendRequired(
              activity,
              txContext as never,
            );
          } else {
            await this.adminActivity.append(activity);
          }
        }
      },
    );
    if (!updated) throw new NotFoundException('Order not found');
    return updated;
  }

  /**
   * #3667 (BE-01) + #4255: every admin commerce order row carries
   * `memberName` and `history` (empty when the order predates history).
   */
  private async withAdminOrderExtras<
    T extends { user_id?: string; history?: unknown },
  >(
    orders: T[],
  ): Promise<
    Array<
      T & {
        memberName: ReturnType<typeof adminV2MemberName>;
        history: ReturnType<typeof presentOrderHistory>;
      }
    >
  > {
    if (orders.length === 0) return [];
    const usernames = await this.usernamesByUserId(
      orders.map((order) => order.user_id),
    );
    return orders.map((order) => ({
      ...order,
      memberName: adminV2MemberName(
        order.user_id ? usernames.get(order.user_id) : undefined,
      ),
      history: presentOrderHistory(order.history),
    }));
  }

  private usernamesByUserId(
    userIds: Array<string | undefined>,
  ): Promise<Map<string, string>> {
    const ids = userIds.filter(
      (id): id is string => typeof id === 'string' && id.length > 0,
    );
    return this.orders.findUsernamesByIds(ids);
  }

  async handleWebhook(payload: unknown, signature?: string) {
    const event = await this.paymentProvider.parseWebhook(payload, signature);
    if (!event.providerSessionId) {
      return { received: true, ignored: true };
    }

    const attempt = await this.orders.findPaymentAttemptByProviderSession(
      event.providerSessionId,
    );
    if (!attempt) {
      return { received: true, ignored: true };
    }
    if (attempt.provider_event_ids.includes(event.id)) {
      return { received: true, duplicate: true };
    }

    attempt.provider_event_ids.push(event.id);
    await this.applyPaymentEvent(attempt, event);
    await this.orders.savePaymentAttempt(attempt);
    return { received: true };
  }

  private async applyPaymentEvent(
    attempt: PaymentAttemptRecord,
    event: CommerceWebhookEvent,
  ) {
    if (
      event.type === 'checkout.session.completed' ||
      event.type === 'payment_intent.succeeded'
    ) {
      attempt.status = 'succeeded';
      const committedReservations = await this.transitionActiveReservations(
        attempt.order_id,
        'committed',
      );
      await this.commitReservedInventory(committedReservations);
      const paidAt = new Date();
      await Promise.all([
        this.orders.markOrderPaid(
          attempt.order_id,
          paidAt,
          orderHistoryEntryForStatus('paid', { kind: 'system' }, null, paidAt),
        ),
      ]);
      const order = await this.orders.findOrderById(attempt.order_id);
      if (order) {
        await this.carts.markActiveConverted(order.user_id);
      }
      return;
    }

    if (
      event.type === 'checkout.session.expired' ||
      event.type === 'payment_intent.payment_failed'
    ) {
      attempt.status =
        event.type === 'checkout.session.expired' ? 'expired' : 'failed';
      const releasedReservations = await this.transitionActiveReservations(
        attempt.order_id,
        'released',
      );
      await this.releaseReservedInventory(releasedReservations);
      const cancelledAt = new Date();
      await Promise.all([
        this.orders.markOrderCancelled(
          attempt.order_id,
          orderHistoryEntryForStatus(
            'cancelled',
            { kind: 'system' },
            null,
            cancelledAt,
          ),
        ),
      ]);
    }
  }

  private async findReusablePendingCheckout(userId: string) {
    const pendingOrder = await this.orders.findLatestPendingOrder(
      userId,
      PENDING_PAYMENT_STATUSES,
    );
    if (!pendingOrder) return null;

    const attempt = await this.orders.findReusablePendingAttempt(
      pendingOrder._id,
      userId,
    );
    if (!attempt?.checkout_url) return null;

    return {
      order_id: String(pendingOrder._id),
      order_number: pendingOrder.order_number,
      checkout_url: attempt.checkout_url,
      provider: attempt.provider,
      reused: true,
    };
  }

  private async releasePendingOrderInventory(orderId: Types.ObjectId) {
    const releasedReservations = await this.transitionActiveReservations(
      orderId,
      'released',
    );
    await this.releaseReservedInventory(releasedReservations);
  }

  private async restoreInventoryForRefund(order: CommerceOrderRow) {
    if (order.payment_status === 'paid') {
      await this.restoreCommittedInventory(order.items);
      return;
    }

    await this.releasePendingOrderInventory(order._id);
  }

  private async restoreCommittedInventory(items: InventoryReservationItem[]) {
    await Promise.all(
      items.map((item) => this.products.restoreCommittedInventoryItem(item)),
    );
  }

  private getOrCreateActiveCart(userId: string) {
    return this.carts.findOrCreateActive(userId);
  }

  private async reserveInventory(
    orderId: Types.ObjectId,
    userId: string,
    items: InventoryReservationItem[],
  ) {
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    const reservedItems: InventoryReservationItem[] = [];
    const reservations = items.map((item) => ({
      product_id: item.product_id,
      order_id: orderId,
      user_id: userId,
      variant_sku: item.variant_sku,
      quantity: item.quantity,
      expires_at: expiresAt,
    }));

    try {
      for (const item of items) {
        const reserved = await this.products.reserveInventoryItem(item);
        if (!reserved) {
          throw new BadRequestException('Insufficient inventory');
        }
        reservedItems.push(item);
      }
      await this.orders.insertReservations(reservations);
    } catch (error) {
      await this.releaseReservedInventory(reservedItems);
      throw error;
    }
  }

  private async transitionActiveReservations(
    orderId: Types.ObjectId,
    status: 'committed' | 'released',
  ): Promise<InventoryReservationItem[]> {
    const reservations: InventoryReservationItem[] = [];

    while (true) {
      const reservation = await this.orders.claimNextActiveReservation(
        orderId,
        status,
      );
      if (!reservation) return reservations;
      reservations.push(reservation);
    }
  }

  private async commitReservedInventory(items: InventoryReservationItem[]) {
    await Promise.all(
      items.map((item) => this.products.commitReservedInventoryItem(item)),
    );
  }

  private async releaseReservedInventory(items: InventoryReservationItem[]) {
    await Promise.all(
      items.map((item) => this.products.releaseReservedInventoryItem(item)),
    );
  }

  private createOrderNumber() {
    // Six base-36 characters drawn from the crypto generator. 36^6 sits under
    // randomInt's 2^48 range cap, so the draw is uniform with no modulo bias.
    const suffix = randomInt(ORDER_NUMBER_SUFFIX_SPACE)
      .toString(36)
      .padStart(ORDER_NUMBER_SUFFIX_LENGTH, '0')
      .toUpperCase();
    return `GGC-${Date.now()}-${suffix}`;
  }
}
