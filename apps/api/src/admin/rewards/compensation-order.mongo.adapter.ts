import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  claimedOrderFilter,
  TRACKED_ORDER_PROJECTION,
  trackedOrderFilter,
} from 'src/offer/missing-order-tracked-order';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { orderCompensationFilter } from './compensation-order';
import {
  CompensationOrderPort,
  type CompensationLineRow,
  type CompensationShopOfferRow,
  type CompensationShopSource,
  type OrderClaimRow,
  type TrackedOrderRow,
} from './compensation-order.port';
import { PostgresCompensationOrderAdapter } from './compensation-order.postgres.adapter';

/**
 * `CompensationOrderPort` on MongoDB (#6405 Part 17c): the four reads of
 * `admin/rewards/compensation-order.ts` (at `4592139325`). Each method sends
 * the read the helper sends, call for call, awaited without `exec` as the
 * helper awaits it:
 * - `findShopOffer`: `findOne({ offer_id, source: 'involve' })` or
 *   `findOne({ offer_id, source: { $exists: false } })`, then
 *   `.select('merchant_id offer_name').lean()`, with no session
 *   (`resolveCompensationShop`; the helper keeps the loop and its order);
 * - `findEarliestOrderCompensation`: `findOne(orderCompensationFilter(...))
 *   .sort({ createdAt: 1 }).session(session or null).lean()`;
 * - `findTrackedOrderRows`: `find({ $and: [buildUserConversionScopeFilter(
 *   userId), { $or: trackedOrderFilter(...).$or }] },
 *   TRACKED_ORDER_PROJECTION).session(session or null).lean()`;
 * - `findOpenOrderClaim`: `findOne(claimedOrderFilter(...))
 *   .session(session or null).lean()` (`assertCompensationAllowed`, all
 *   three).
 *
 * The filters come from the same exported builders the helper uses. A
 * refusal read sends `.session(null)` when `tx` is null, as the helper's
 * `session ?? null` does, so the command is the helper's either way (the
 * session is written inline, `mongoSessionOf(tx)`, so the call-site scan
 * counts the three refusal reads as in a transaction, as it counts the
 * helper's). Rows
 * leave as the store answered them (lean). Nothing is caught: a store
 * failure rejects as the store threw it. Each method is `async`, so a call
 * that cannot even be built rejects.
 */
@Injectable()
export class MongoCompensationOrderAdapter extends CompensationOrderPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(MissionOrder.name)
    private readonly missionOrderModel: Model<MissionOrder>,
  ) {
    super();
  }

  async findShopOffer(
    shopOfferId: number,
    source: CompensationShopSource,
  ): Promise<CompensationShopOfferRow | null> {
    const filter =
      source === 'involve'
        ? { offer_id: shopOfferId, source: 'involve' }
        : { offer_id: shopOfferId, source: { $exists: false } };
    const row = await this.offerModel
      .findOne(filter as never)
      .select('merchant_id offer_name')
      .lean();
    return row as unknown as CompensationShopOfferRow | null;
  }

  async findEarliestOrderCompensation(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    orderNumberKey: string,
  ): Promise<CompensationLineRow | null> {
    const row = await this.walletAdjustmentModel
      .findOne(orderCompensationFilter(userId, orderNumberKey) as never)
      .sort({ createdAt: 1 })
      .session(tx ? mongoSessionOf(tx) : null)
      .lean();
    return row as unknown as CompensationLineRow | null;
  }

  async findTrackedOrderRows(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    orderNumberKey: string,
  ): Promise<TrackedOrderRow[]> {
    const rows = await this.conversionModel
      .find(
        {
          $and: [
            buildUserConversionScopeFilter(userId),
            { $or: trackedOrderFilter(userId, orderNumberKey).$or },
          ],
        } as never,
        TRACKED_ORDER_PROJECTION,
      )
      .session(tx ? mongoSessionOf(tx) : null)
      .lean();
    return rows as unknown as TrackedOrderRow[];
  }

  async findOpenOrderClaim(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    orderNumberKey: string,
  ): Promise<OrderClaimRow | null> {
    const row = await this.missionOrderModel
      .findOne(claimedOrderFilter(userId, orderNumberKey) as never)
      .session(tx ? mongoSessionOf(tx) : null)
      .lean();
    return row as unknown as OrderClaimRow | null;
  }
}

export const COMPENSATION_ORDER_PORT_PROVIDER: FactoryProvider = {
  provide: CompensationOrderPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(MissionOrder.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<Offer> | undefined,
    walletAdjustmentModel: Model<WalletAdjustment> | undefined,
    conversionModel: Model<Conversion> | undefined,
    missionOrderModel: Model<MissionOrder> | undefined,
  ): CompensationOrderPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresCompensationOrderAdapter(pool);
    }
    if (
      !offerModel ||
      !walletAdjustmentModel ||
      !conversionModel ||
      !missionOrderModel
    ) {
      throw new Error(
        'Mongo models Offer, WalletAdjustment, Conversion and MissionOrder are required for MongoCompensationOrderAdapter',
      );
    }
    return new MongoCompensationOrderAdapter(
      offerModel,
      walletAdjustmentModel,
      conversionModel,
      missionOrderModel,
    );
  },
};
