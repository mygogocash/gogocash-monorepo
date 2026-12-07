import { Injectable, Optional, type Provider } from '@nestjs/common';
import {
  InjectConnection,
  InjectModel,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import type { ClientSession, Connection, Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { mongoEq, mongoFilter } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { PostgresCommerceOrdersAdapter } from './commerce-orders.postgres.adapter';

import type { InventoryReservationItem } from './catalog-products.port';
import type { StoredOrderHistoryEntry } from './commerce-order-history';
import {
  CommerceOrdersPort,
  type AdminOrdersFilter,
  type CommerceOrderRow,
  type NewCommerceOrder,
  type NewInventoryReservation,
  type NewPaymentAttempt,
  type PaymentAttemptRecord,
  type PaymentAttemptRow,
} from './commerce-orders.port';
import { InventoryReservation } from './schemas/inventory-reservation.schema';
import {
  CommerceOrder,
  type CommercePaymentStatus,
} from './schemas/order.schema';
import { PaymentAttempt } from './schemas/payment-attempt.schema';

@Injectable()
export class MongoCommerceOrdersAdapter extends CommerceOrdersPort {
  constructor(
    @InjectModel(CommerceOrder.name)
    private readonly orderModel: Model<CommerceOrder>,
    @InjectModel(InventoryReservation.name)
    private readonly reservationModel: Model<InventoryReservation>,
    @InjectModel(PaymentAttempt.name)
    private readonly paymentAttemptModel: Model<PaymentAttempt>,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User>,
    @Optional() @InjectConnection() private readonly connection?: Connection,
  ) {
    super();
  }

  async findPaymentAttemptByIdempotencyKeyAndUser(
    idempotencyKey: string,
    userId: string,
  ): Promise<PaymentAttemptRow | null> {
    return (await this.paymentAttemptModel
      .findOne(
        mongoFilter({
          idempotency_key: mongoEq(idempotencyKey),
          user_id: mongoEq(userId),
        }),
      )
      .lean()
      .exec()) as PaymentAttemptRow | null;
  }

  async findPaymentAttemptByIdempotencyKeyOtherUser(
    idempotencyKey: string,
    userId: string,
  ): Promise<PaymentAttemptRow | null> {
    return (await this.paymentAttemptModel
      .findOne(
        mongoFilter({
          idempotency_key: mongoEq(idempotencyKey),
          user_id: { $ne: userId },
        }),
      )
      .lean()
      .exec()) as PaymentAttemptRow | null;
  }

  async findReusablePendingAttempt(
    orderId: Types.ObjectId,
    userId: string,
  ): Promise<PaymentAttemptRow | null> {
    return (await this.paymentAttemptModel
      .findOne({
        order_id: orderId,
        user_id: userId,
        status: { $in: ['created', 'pending'] },
        checkout_url: { $exists: true, $ne: '' },
      })
      .sort({ createdAt: -1 })
      .lean()
      .exec()) as PaymentAttemptRow | null;
  }

  async findPaymentAttemptByProviderSession(
    providerSessionId: string,
  ): Promise<PaymentAttemptRecord | null> {
    return (await this.paymentAttemptModel
      .findOne({ provider_session_id: providerSessionId })
      .exec()) as PaymentAttemptRecord | null;
  }

  async savePaymentAttempt(attempt: PaymentAttemptRecord): Promise<void> {
    const savable = attempt as unknown as {
      save?: () => Promise<unknown>;
    };
    if (typeof savable.save === 'function') {
      await savable.save();
    }
  }

  async createPaymentAttempt(input: NewPaymentAttempt): Promise<void> {
    await this.paymentAttemptModel.create(input);
  }

  async markPaymentAttemptsRefunded(orderId: Types.ObjectId): Promise<void> {
    await this.paymentAttemptModel
      .updateMany(
        {
          order_id: orderId,
          status: { $in: ['created', 'pending', 'succeeded'] },
        },
        { status: 'refunded' },
      )
      .exec();
  }

  async countPendingOrders(
    userId: string,
    pendingPaymentStatuses: readonly CommercePaymentStatus[],
  ): Promise<number> {
    return await this.orderModel.countDocuments({
      user_id: userId,
      status: 'pending_payment',
      payment_status: { $in: [...pendingPaymentStatuses] },
    });
  }

  async findLatestPendingOrder(
    userId: string,
    pendingPaymentStatuses: readonly CommercePaymentStatus[],
  ): Promise<CommerceOrderRow | null> {
    return (await this.orderModel
      .findOne({
        user_id: userId,
        status: 'pending_payment',
        payment_status: { $in: [...pendingPaymentStatuses] },
      })
      .sort({ createdAt: -1 })
      .lean()
      .exec()) as CommerceOrderRow | null;
  }

  async createOrder(input: NewCommerceOrder): Promise<CommerceOrderRow> {
    return (await this.orderModel.create(input)) as unknown as CommerceOrderRow;
  }

  async setOrderCheckoutSession(
    orderId: Types.ObjectId,
    checkoutSessionId: string,
  ): Promise<void> {
    await this.orderModel
      .findByIdAndUpdate(orderId, { checkout_session_id: checkoutSessionId })
      .exec();
  }

  async findCustomerOrders(
    userId: string,
    limit: number,
  ): Promise<CommerceOrderRow[]> {
    return ((await this.orderModel
      .find({ user_id: userId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec()) ?? []) as CommerceOrderRow[];
  }

  async findAdminOrders(
    filter: AdminOrdersFilter,
    limit: number,
  ): Promise<CommerceOrderRow[]> {
    const query: Record<string, unknown> = {};
    if (filter.status !== undefined) {
      query.status = filter.status;
    }
    if (filter.userIds !== undefined) {
      query.user_id = { $in: filter.userIds };
    }
    return ((await this.orderModel
      .find(mongoFilter(query))
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec()) ?? []) as CommerceOrderRow[];
  }

  async findOrderById(
    orderId: Types.ObjectId,
  ): Promise<CommerceOrderRow | null> {
    return (await this.orderModel
      .findById(orderId)
      .lean()
      .exec()) as CommerceOrderRow | null;
  }

  async commitOrderStatusUpdate(
    input: {
      orderId: Types.ObjectId;
      patch: Record<string, unknown>;
      historyStep: StoredOrderHistoryEntry;
    },
    onUpdated?: (txContext?: unknown) => Promise<void>,
  ): Promise<CommerceOrderRow | null> {
    const run = async (session?: ClientSession) => {
      const update = this.orderModel.findByIdAndUpdate(
        input.orderId,
        {
          $set: input.patch,
          $push: { history: input.historyStep },
        },
        { returnDocument: 'after', ...(session ? { session } : {}) },
      );
      const updated = (await update.lean().exec()) as CommerceOrderRow | null;
      if (!updated) return null;
      if (onUpdated) {
        await onUpdated(session);
      }
      return updated;
    };

    if (!this.connection?.startSession) {
      return run();
    }
    const session = await this.connection.startSession();
    try {
      let result: CommerceOrderRow | null = null;
      await session.withTransaction(async () => {
        result = await run(session);
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  async markOrderPaid(
    orderId: Types.ObjectId,
    paidAt: Date,
    historyStep: StoredOrderHistoryEntry,
  ): Promise<void> {
    await this.orderModel.findByIdAndUpdate(orderId, {
      $set: {
        status: 'paid',
        payment_status: 'paid',
        paid_at: paidAt,
      },
      $push: {
        history: historyStep,
      },
    });
  }

  async markOrderCancelled(
    orderId: Types.ObjectId,
    historyStep: StoredOrderHistoryEntry,
  ): Promise<void> {
    await this.orderModel.findByIdAndUpdate(orderId, {
      $set: {
        status: 'cancelled',
        payment_status: 'failed',
      },
      $push: {
        history: historyStep,
      },
    });
  }

  async insertReservations(
    reservations: NewInventoryReservation[],
  ): Promise<void> {
    await this.reservationModel.insertMany(reservations);
  }

  async claimNextActiveReservation(
    orderId: Types.ObjectId,
    status: 'committed' | 'released',
  ): Promise<InventoryReservationItem | null> {
    const reservation = await this.reservationModel
      .findOneAndUpdate(
        { order_id: orderId, status: 'active' },
        { status },
        { returnDocument: 'before' },
      )
      .lean()
      .exec();
    if (!reservation) return null;
    return {
      product_id: reservation.product_id as Types.ObjectId,
      variant_sku: reservation.variant_sku,
      quantity: reservation.quantity,
    };
  }

  async findUsernamesByIds(
    userIds: readonly string[],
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
}

/** Registers `CommerceOrdersPort` for the active data store. */
export const COMMERCE_ORDERS_PORT_PROVIDER: Provider = {
  provide: CommerceOrdersPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(CommerceOrder.name), optional: true },
    { token: getModelToken(InventoryReservation.name), optional: true },
    { token: getModelToken(PaymentAttempt.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getConnectionToken(), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    orderModel: Model<CommerceOrder> | undefined,
    reservationModel: Model<InventoryReservation> | undefined,
    paymentAttemptModel: Model<PaymentAttempt> | undefined,
    userModel: Model<User> | undefined,
    connection: Connection | undefined,
  ): CommerceOrdersPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresCommerceOrdersAdapter(pool);
    }
    if (!orderModel || !reservationModel || !paymentAttemptModel) {
      throw new Error('CommerceOrder models are not registered');
    }
    return new MongoCommerceOrdersAdapter(
      orderModel,
      reservationModel,
      paymentAttemptModel,
      userModel,
      connection,
    );
  },
};
