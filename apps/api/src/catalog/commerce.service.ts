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
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { randomInt } from 'node:crypto';
import { Connection, Model, QueryFilter, Types } from 'mongoose';
import { User } from 'src/user/schemas/user.schema';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  assertInScope,
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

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
import { Cart } from './schemas/cart.schema';
import { CatalogProduct } from './schemas/catalog-product.schema';
import { CommerceOrder } from './schemas/order.schema';
import { InventoryReservation } from './schemas/inventory-reservation.schema';
import { PaymentAttempt } from './schemas/payment-attempt.schema';
import { ACTIVE_CART_INDEX } from './cart-active-index.migration';
import { buildCheckoutRedirectUrls } from './commerce-checkout-urls';
import {
  orderHistoryEntryForStatus,
  presentOrderHistory,
  type StoredOrderHistoryEntry,
} from './commerce-order-history';
import { validateAdminOrderStatusTransition } from './commerce-order-status';
import { toMemberOrder, type MemberOrder } from './member-order';
import {
  requireObjectId,
  mongoEq,
  mongoFilter,
  requireOneOf,
} from 'src/common/mongo-query';

const PENDING_PAYMENT_STATUSES = ['pending', 'unpaid'] as const;

type ReservationItem = {
  product_id: Types.ObjectId;
  variant_sku: string;
  quantity: number;
};

/**
 * The cart's lines without the given product and variant, as a pipeline
 * expression. It keeps a line when `String(product_id)` or `variant_sku`
 * differs, the same test the service ran in memory before #6464.
 */
function cartItemsExcept(productId: string, variantSku: string) {
  return {
    $filter: {
      input: '$items',
      as: 'line',
      cond: {
        $or: [
          {
            $ne: [{ $toString: '$$line.product_id' }, { $literal: productId }],
          },
          { $ne: ['$$line.variant_sku', { $literal: variantSku }] },
        ],
      },
    },
  };
}

/** The sum of `unit_amount * quantity` over the cart's lines, in line order. */
const CART_SUBTOTAL = {
  $reduce: {
    input: '$items',
    initialValue: 0,
    in: {
      $add: [
        '$$value',
        { $multiply: ['$$this.unit_amount', '$$this.quantity'] },
      ],
    },
  },
};

/** A duplicate-key error raised by the one-active-cart index, and no other. */
function isActiveCartDuplicate(error: unknown): boolean {
  const duplicate = error as {
    code?: unknown;
    keyPattern?: Record<string, unknown>;
  };
  return (
    duplicate?.code === 11000 &&
    JSON.stringify(duplicate.keyPattern ?? null) ===
      JSON.stringify(ACTIVE_CART_INDEX.key)
  );
}

const ORDER_NUMBER_SUFFIX_LENGTH = 6;
const ORDER_NUMBER_SUFFIX_SPACE = 36 ** ORDER_NUMBER_SUFFIX_LENGTH;

@Injectable()
export class CommerceService {
  constructor(
    @InjectModel(Cart.name) private readonly cartModel: Model<Cart>,
    @InjectModel(CatalogProduct.name)
    private readonly productModel: Model<CatalogProduct>,
    @InjectModel(CommerceOrder.name)
    private readonly orderModel: Model<CommerceOrder>,
    @InjectModel(InventoryReservation.name)
    private readonly reservationModel: Model<InventoryReservation>,
    @InjectModel(PaymentAttempt.name)
    private readonly paymentAttemptModel: Model<PaymentAttempt>,
    @Inject(COMMERCE_PAYMENT_PROVIDER)
    private readonly paymentProvider: CommercePaymentProvider,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User>,
    @Optional() private readonly adminActivity?: AdminActivityService,
    @Optional() @InjectConnection() private readonly connection?: Connection,
  ) {}

  private async assertOrderInScope(
    userId: string,
    access: AdminGeoAccess,
  ): Promise<void> {
    if (isHqCountrySet(access.countrySet)) return;
    if (isEmptyCountryAssignment(access.countrySet)) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    if (!this.userModel) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    const user = await this.userModel
      .findById(userId)
      .select('market')
      .lean()
      .exec();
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
    const product = await this.productModel
      .findOne(this.publishedProductFilter({ _id: dto.product_id }))
      .lean()
      .exec();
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
      product_id: new Types.ObjectId(dto.product_id),
      variant_sku: dto.variant_sku,
      quantity: dto.quantity,
      unit_amount: variant.price_amount,
      currency: variant.currency.toUpperCase(),
      title: product.title,
      image_url: variant.image_url || product.images?.[0],
    };
    // Cast the line the way the cart schema casts an update (trim, uppercase,
    // numbers): the pipeline below is not cast by Mongoose.
    const line = new this.cartModel({ items: [item] }).toObject().items[0];

    // One atomic update on the current cart: drop this product and variant's
    // line, append the new line, and total the result. A read-then-replace of
    // the whole array lost a line when two adds arrived together (#6464).
    return this.cartModel
      .findByIdAndUpdate(
        cart._id,
        [
          {
            $set: {
              items: {
                $concatArrays: [
                  cartItemsExcept(dto.product_id, dto.variant_sku),
                  [{ $literal: line }],
                ],
              },
            },
          },
          {
            $set: {
              currency: { $literal: line.currency },
              subtotal_amount: CART_SUBTOTAL,
            },
          },
        ],
        { returnDocument: 'after', updatePipeline: true },
      )
      .lean()
      .exec();
  }

  async removeCartItem(userId: string, productId: string, variantSku: string) {
    const cart = await this.getOrCreateActiveCart(userId);
    // One atomic update on the current cart, so a line another request adds
    // at the same moment is kept (#6464).
    return this.cartModel
      .findByIdAndUpdate(
        cart._id,
        [
          { $set: { items: cartItemsExcept(productId, variantSku) } },
          { $set: { subtotal_amount: CART_SUBTOTAL } },
        ],
        { returnDocument: 'after', updatePipeline: true },
      )
      .lean()
      .exec();
  }

  async createCheckoutSession(
    userId: string,
    dto: CreateCheckoutSessionDto,
    idempotencyKey?: string,
  ) {
    if (!idempotencyKey)
      throw new BadRequestException('Idempotency-Key header is required');

    const validatedUserId = requireObjectId(userId, 'user id').toHexString();

    const ownAttempt = await this.paymentAttemptModel
      .findOne(
        mongoFilter({
          idempotency_key: mongoEq(idempotencyKey),
          user_id: mongoEq(validatedUserId),
        }),
      )
      .lean()
      .exec();
    if (ownAttempt?.checkout_url) {
      return {
        order_id: String(ownAttempt.order_id),
        checkout_url: ownAttempt.checkout_url,
        provider: ownAttempt.provider,
        reused: true,
      };
    }

    const foreignAttempt = await this.paymentAttemptModel
      .findOne(
        mongoFilter({
          idempotency_key: mongoEq(idempotencyKey),
          user_id: { $ne: validatedUserId },
        }),
      )
      .lean()
      .exec();
    if (foreignAttempt) {
      throw new ConflictException(
        'Idempotency key already used by another user',
      );
    }

    const reusedPending =
      await this.findReusablePendingCheckout(validatedUserId);
    if (reusedPending) return reusedPending;

    const pendingCount = await this.orderModel.countDocuments({
      user_id: validatedUserId,
      status: 'pending_payment',
      payment_status: { $in: [...PENDING_PAYMENT_STATUSES] },
    });
    if (pendingCount > 0) {
      throw new BadRequestException(
        'Complete or wait for your pending checkout before starting another',
      );
    }

    const cart = await this.getOrCreateActiveCart(validatedUserId);
    if (!cart.items.length) throw new BadRequestException('Cart is empty');

    const madeAt = new Date();
    const order = await this.orderModel.create({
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

    await this.reserveInventory(
      order._id as Types.ObjectId,
      validatedUserId,
      cart.items,
    );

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
      this.orderModel
        .findByIdAndUpdate(order._id, {
          checkout_session_id: checkout.providerSessionId,
        })
        .exec(),
      this.paymentAttemptModel.create({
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
    const orders = await this.orderModel
      .find({ user_id: userId })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean()
      .exec();
    return (orders ?? []).map((order) => toMemberOrder(order));
  }

  async listAdminOrders(
    query: { status?: string; limit?: number } = {},
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return [];
    }
    const filter: Record<string, unknown> = {};
    if (query.status) {
      filter.status = requireOneOf(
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
      );
    }
    if (!isHqCountrySet(access.countrySet)) {
      if (!this.userModel) return [];
      const matchingUsers = await this.userModel
        .find(mongoFilter(mergeMarketScope({}, access.countrySet)))
        .select('_id')
        .lean()
        .exec();
      filter.user_id = {
        $in: matchingUsers.map((user) => String(user._id)),
      };
    }
    const orders = await this.orderModel
      .find(mongoFilter(filter))
      .sort({ createdAt: -1 })
      .limit(Math.min(query.limit || 50, 100))
      .lean()
      .exec();
    return this.withAdminOrderExtras(orders ?? []);
  }

  async updateOrderStatus(
    id: string,
    dto: UpdateOrderStatusDto,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: AdminActor,
  ) {
    const orderId = requireObjectId(id, 'order id');

    const order = await this.orderModel.findById(orderId).lean().exec();
    if (!order) throw new NotFoundException('Order not found');
    await this.assertOrderInScope(order.user_id, access);

    validateAdminOrderStatusTransition(
      { status: order.status, payment_status: order.payment_status },
      dto.status as 'processing' | 'fulfilled' | 'cancelled' | 'refunded',
    );

    if (dto.status === 'cancelled') {
      await this.releasePendingOrderInventory(order._id as Types.ObjectId);
    }
    if (dto.status === 'refunded') {
      await this.restoreInventoryForRefund(order);
      await this.paymentAttemptModel
        .updateMany(
          {
            order_id: order._id,
            status: { $in: ['created', 'pending', 'succeeded'] },
          },
          { status: 'refunded' },
        )
        .exec();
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
      access,
      previousStatus: order.status,
      nextStatus: dto.status,
    });
    const [row] = await this.withAdminOrderExtras([updated]);
    return row;
  }

  /**
   * #4255: status, history step and Platform activity in one transaction when
   * a Mongo session is available; otherwise best-effort sequential writes.
   */
  private async commitAdminStatusChange(input: {
    orderId: Types.ObjectId;
    patch: Record<string, unknown>;
    historyStep: StoredOrderHistoryEntry;
    actor?: AdminActor;
    access: AdminGeoAccess;
    previousStatus: string;
    nextStatus: string;
  }) {
    const run = async (session?: import('mongoose').ClientSession) => {
      const update = this.orderModel.findByIdAndUpdate(
        input.orderId,
        {
          $set: input.patch,
          $push: { history: input.historyStep },
        },
        { returnDocument: 'after', ...(session ? { session } : {}) },
      );
      const updated = await update.lean().exec();
      if (!updated) throw new NotFoundException('Order not found');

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
        if (session) {
          await this.adminActivity.appendRequired(activity, session);
        } else {
          await this.adminActivity.append(activity);
        }
      }
      return updated;
    };

    if (!this.connection?.startSession) {
      return run();
    }
    const session = await this.connection.startSession();
    try {
      let result: Awaited<ReturnType<typeof run>> | undefined;
      await session.withTransaction(async () => {
        result = await run(session);
      });
      if (!result) throw new NotFoundException('Order not found');
      return result;
    } finally {
      await session.endSession();
    }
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

  private async usernamesByUserId(
    userIds: Array<string | undefined>,
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        userIds.filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        ),
      ),
    ];
    const map = new Map<string, string>();
    if (!this.userModel || ids.length === 0) return map;
    const users = await this.userModel
      .find({ _id: { $in: ids } })
      .select('username')
      .lean()
      .exec();
    for (const user of users ?? []) {
      map.set(
        String(user._id),
        typeof user.username === 'string' ? user.username : '',
      );
    }
    return map;
  }

  async handleWebhook(payload: unknown, signature?: string) {
    const event = await this.paymentProvider.parseWebhook(payload, signature);
    if (!event.providerSessionId) {
      return { received: true, ignored: true };
    }

    const attempt = await this.paymentAttemptModel
      .findOne({ provider_session_id: event.providerSessionId })
      .exec();
    if (!attempt) {
      return { received: true, ignored: true };
    }
    if (attempt.provider_event_ids.includes(event.id)) {
      return { received: true, duplicate: true };
    }

    attempt.provider_event_ids.push(event.id);
    await this.applyPaymentEvent(attempt, event);
    await attempt.save();
    return { received: true };
  }

  private async applyPaymentEvent(
    attempt: PaymentAttempt,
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
        this.orderModel.findByIdAndUpdate(attempt.order_id, {
          $set: {
            status: 'paid',
            payment_status: 'paid',
            paid_at: paidAt,
          },
          $push: {
            history: orderHistoryEntryForStatus(
              'paid',
              { kind: 'system' },
              null,
              paidAt,
            ),
          },
        }),
      ]);
      const order = await this.orderModel
        .findById(attempt.order_id)
        .lean()
        .exec();
      if (order)
        await this.cartModel.updateMany(
          { user_id: order.user_id, status: 'active' },
          { status: 'converted' },
        );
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
        this.orderModel.findByIdAndUpdate(attempt.order_id, {
          $set: {
            status: 'cancelled',
            payment_status: 'failed',
          },
          $push: {
            history: orderHistoryEntryForStatus(
              'cancelled',
              { kind: 'system' },
              null,
              cancelledAt,
            ),
          },
        }),
      ]);
    }
  }

  private async findReusablePendingCheckout(userId: string) {
    const pendingOrder = await this.orderModel
      .findOne({
        user_id: userId,
        status: 'pending_payment',
        payment_status: { $in: [...PENDING_PAYMENT_STATUSES] },
      })
      .sort({ createdAt: -1 })
      .lean()
      .exec();
    if (!pendingOrder) return null;

    const attempt = await this.paymentAttemptModel
      .findOne({
        order_id: pendingOrder._id,
        user_id: userId,
        status: { $in: ['created', 'pending'] },
        checkout_url: { $exists: true, $ne: '' },
      })
      .sort({ createdAt: -1 })
      .lean()
      .exec();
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

  private async restoreInventoryForRefund(order: {
    _id: Types.ObjectId;
    payment_status: CommerceOrder['payment_status'];
    items: ReservationItem[];
  }) {
    if (order.payment_status === 'paid') {
      await this.restoreCommittedInventory(order.items);
      return;
    }

    await this.releasePendingOrderInventory(order._id as Types.ObjectId);
  }

  private async restoreCommittedInventory(items: ReservationItem[]) {
    await Promise.all(
      items.map(async (item) => {
        const variantResult = await this.productModel
          .updateOne(
            { _id: item.product_id, 'variants.sku': item.variant_sku },
            { $inc: { 'variants.$.inventory_quantity': item.quantity } },
          )
          .exec();
        if (variantResult.modifiedCount > 0) return;

        await this.productModel
          .updateOne(
            { _id: item.product_id, default_sku: item.variant_sku },
            { $inc: { inventory_quantity: item.quantity } },
          )
          .exec();
      }),
    );
  }

  private async getOrCreateActiveCart(userId: string) {
    const existing = await this.findActiveCart(userId);
    if (existing) return existing;
    try {
      return await this.cartModel.create({
        user_id: userId,
        items: [],
        subtotal_amount: 0,
        currency: 'THB',
      });
    } catch (error) {
      // Two first reads for one member at the same moment both insert. The
      // partial unique index on the active cart (cart-active-index.migration)
      // refuses the second insert; that request returns the cart that won.
      if (!isActiveCartDuplicate(error)) throw error;
      const winner = await this.findActiveCart(userId);
      if (!winner) throw error;
      return winner;
    }
  }

  private findActiveCart(userId: string) {
    return this.cartModel
      .findOne({ user_id: userId, status: 'active' })
      .lean()
      .exec();
  }

  private async reserveInventory(
    orderId: Types.ObjectId,
    userId: string,
    items: ReservationItem[],
  ) {
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    const reservedItems: ReservationItem[] = [];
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
        await this.reserveItemInventory(item);
        reservedItems.push(item);
      }
      await this.reservationModel.insertMany(reservations);
    } catch (error) {
      await this.releaseReservedInventory(reservedItems);
      throw error;
    }
  }

  private async reserveItemInventory(item: ReservationItem) {
    const variantResult = await this.productModel
      .updateOne(this.availableVariantFilter(item), {
        $inc: { 'variants.$.reserved_quantity': item.quantity },
      })
      .exec();
    if (variantResult.modifiedCount > 0) return;

    const defaultResult = await this.productModel
      .updateOne(this.availableDefaultSkuFilter(item), {
        $inc: { reserved_quantity: item.quantity },
      })
      .exec();
    if (defaultResult.modifiedCount > 0) return;

    throw new BadRequestException('Insufficient inventory');
  }

  private async transitionActiveReservations(
    orderId: Types.ObjectId,
    status: 'committed' | 'released',
  ): Promise<ReservationItem[]> {
    const reservations: ReservationItem[] = [];

    while (true) {
      const reservation = await this.reservationModel
        .findOneAndUpdate(
          { order_id: orderId, status: 'active' },
          { status },
          { returnDocument: 'before' },
        )
        .lean()
        .exec();
      if (!reservation) return reservations;
      reservations.push({
        product_id: reservation.product_id as Types.ObjectId,
        variant_sku: reservation.variant_sku,
        quantity: reservation.quantity,
      });
    }
  }

  private async commitReservedInventory(items: ReservationItem[]) {
    await Promise.all(
      items.map(async (item) => {
        const variantResult = await this.productModel
          .updateOne(
            { _id: item.product_id, 'variants.sku': item.variant_sku },
            {
              $inc: {
                'variants.$.inventory_quantity': -item.quantity,
                'variants.$.reserved_quantity': -item.quantity,
              },
            },
          )
          .exec();
        if (variantResult.modifiedCount > 0) return;

        await this.productModel
          .updateOne(
            { _id: item.product_id, default_sku: item.variant_sku },
            {
              $inc: {
                inventory_quantity: -item.quantity,
                reserved_quantity: -item.quantity,
              },
            },
          )
          .exec();
      }),
    );
  }

  private async releaseReservedInventory(items: ReservationItem[]) {
    await Promise.all(
      items.map(async (item) => {
        const variantResult = await this.productModel
          .updateOne(
            { _id: item.product_id, 'variants.sku': item.variant_sku },
            { $inc: { 'variants.$.reserved_quantity': -item.quantity } },
          )
          .exec();
        if (variantResult.modifiedCount > 0) return;

        await this.productModel
          .updateOne(
            { _id: item.product_id, default_sku: item.variant_sku },
            { $inc: { reserved_quantity: -item.quantity } },
          )
          .exec();
      }),
    );
  }

  private availableVariantFilter(item: ReservationItem) {
    return {
      ...this.publishedProductFilter({
        _id: item.product_id,
        variants: { $elemMatch: { sku: item.variant_sku, active: true } },
      }),
      $expr: {
        $gte: [
          {
            $let: {
              vars: {
                variant: {
                  $first: {
                    $filter: {
                      input: '$variants',
                      as: 'variant',
                      cond: {
                        $and: [
                          { $eq: ['$$variant.sku', item.variant_sku] },
                          { $eq: ['$$variant.active', true] },
                        ],
                      },
                    },
                  },
                },
              },
              in: {
                $subtract: [
                  { $ifNull: ['$$variant.inventory_quantity', 0] },
                  { $ifNull: ['$$variant.reserved_quantity', 0] },
                ],
              },
            },
          },
          item.quantity,
        ],
      },
    } as QueryFilter<CatalogProduct>;
  }

  private availableDefaultSkuFilter(item: ReservationItem) {
    return {
      ...this.publishedProductFilter({
        _id: item.product_id,
        default_sku: item.variant_sku,
        variants: {
          $not: { $elemMatch: { sku: item.variant_sku, active: true } },
        },
      }),
      $expr: {
        $gte: [
          {
            $subtract: [
              { $ifNull: ['$inventory_quantity', 0] },
              { $ifNull: ['$reserved_quantity', 0] },
            ],
          },
          item.quantity,
        ],
      },
    } as QueryFilter<CatalogProduct>;
  }

  private publishedProductFilter(
    filter: QueryFilter<CatalogProduct> = {},
  ): QueryFilter<CatalogProduct> {
    const now = new Date();
    const safeFilter = { ...filter };
    if (safeFilter._id !== undefined) {
      safeFilter._id = requireObjectId(String(safeFilter._id), 'product id');
    }
    return mongoFilter({
      ...safeFilter,
      status: 'published',
      $and: [
        {
          $or: [
            { scheduled_start_at: { $exists: false } },
            { scheduled_start_at: { $lte: now } },
          ],
        },
        {
          $or: [
            { scheduled_end_at: { $exists: false } },
            { scheduled_end_at: { $gte: now } },
          ],
        },
      ],
    });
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
