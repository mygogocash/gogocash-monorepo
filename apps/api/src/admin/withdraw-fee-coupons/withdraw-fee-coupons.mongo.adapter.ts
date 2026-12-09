import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import { PostgresWithdrawFeeCouponsAdapter } from './withdraw-fee-coupons.postgres.adapter';
import {
  type NewWithdrawFeeCoupon,
  type WithdrawFeeCouponEdit,
  type WithdrawFeeCouponRecord,
  WithdrawFeeCouponsPort,
  type WithdrawFeeCouponStatusRow,
  type WithdrawFeeCouponUseRow,
  type WithdrawFeeCouponWithdrawalRow,
} from './withdraw-fee-coupons.port';

/**
 * #4361: the coupon list's filter for its search, shared by the rows and
 * the frames so the two cannot drift: trimmed, cut at 100 characters,
 * escaped, any case, in the code or the name.
 */
function couponListFilter(search?: string): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (search?.trim()) {
    const q = escapeRegexLiteral(search.trim().slice(0, 100));
    filter.$or = [
      { code: { $regex: q, $options: 'i' } },
      { name: { $regex: q, $options: 'i' } },
    ];
  }
  return filter;
}

const MODEL_NOT_INJECTED =
  'The fee coupon uses cannot be read: a model is not injected.';

/**
 * `WithdrawFeeCouponsPort` on MongoDB (#6405 Part Q1a, PR B), the only file
 * of the withdrawal fee coupon admin routes that holds their models. Each
 * method is the query `WithdrawFeeCouponsService` sent before the move, call
 * for call, on the same Mongoose methods with the same arguments and chain:
 *
 * - `listNewestFirst`: `find(filter).sort({ createdAt: -1 }).skip(skip)
 *   .limit(limit).lean()`;
 * - `count`: `countDocuments(filter)`;
 * - `findStatusRows`: `find(filter, 'disabled start_at end_at quantity
 *   quantity_used unlimited_quantity').lean().maxTimeMS(5 s).exec()`;
 * - `findUses`: the redemptions' `find({ coupon_id: { $in } }, 'coupon_id
 *   withdraw_id discount_amount createdAt').lean().maxTimeMS(5 s).exec()`;
 * - `findWithdrawalCurrencies`: the withdrawals' `find({ _id: { $in } },
 *   'currency').lean().maxTimeMS(5 s).exec()`;
 * - `insertCoupon`: `create([coupon], { session })` and the document's
 *   `toObject()`;
 * - `editCoupon`: the hydrated `findById(id, null, { session })`, read by
 *   the decision, the decision's fields set on the document in their order,
 *   `save({ session })`, and the document's `toObject()`. The save is the update it was: the
 *   fields that changed and `updatedAt`, with the schema's checks of the
 *   whole row first.
 *
 * The redemption and Withdraw models stay optional, as they were on the
 * service: a hand-built adapter without them refuses the summary before any
 * read, with the service's old message.
 */
@Injectable()
export class MongoWithdrawFeeCouponsAdapter extends WithdrawFeeCouponsPort {
  constructor(
    @InjectModel(WithdrawFeeCoupon.name)
    private readonly couponModel: Model<WithdrawFeeCoupon>,
    @Optional()
    @InjectModel(WithdrawFeeCouponRedemption.name)
    private readonly redemptionModel?: Model<WithdrawFeeCouponRedemption>,
    @Optional()
    @InjectModel(Withdraw.name)
    private readonly withdrawModel?: Model<Withdraw>,
  ) {
    super();
  }

  async listNewestFirst(
    search: string | undefined,
    skip: number,
    limit: number,
  ): Promise<WithdrawFeeCouponRecord[]> {
    const rows = await this.couponModel
      .find(couponListFilter(search))
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();
    return rows as unknown as WithdrawFeeCouponRecord[];
  }

  async count(search: string | undefined): Promise<number> {
    return this.couponModel.countDocuments(couponListFilter(search));
  }

  async findStatusRows(
    search: string | undefined,
  ): Promise<WithdrawFeeCouponStatusRow[]> {
    if (!this.redemptionModel || !this.withdrawModel) {
      throw new Error(MODEL_NOT_INJECTED);
    }
    return (await this.couponModel
      .find(
        couponListFilter(search),
        'disabled start_at end_at quantity quantity_used unlimited_quantity',
      )
      .lean()
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec()) as unknown as WithdrawFeeCouponStatusRow[];
  }

  async findUses(
    couponIds: readonly Types.ObjectId[],
  ): Promise<WithdrawFeeCouponUseRow[]> {
    const redemptionModel = this.redemptionModel;
    if (!redemptionModel) throw new Error(MODEL_NOT_INJECTED);
    return (await redemptionModel
      .find(
        { coupon_id: { $in: couponIds } },
        'coupon_id withdraw_id discount_amount createdAt',
      )
      .lean()
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec()) as unknown as WithdrawFeeCouponUseRow[];
  }

  async findWithdrawalCurrencies(
    withdrawIds: readonly Types.ObjectId[],
  ): Promise<WithdrawFeeCouponWithdrawalRow[]> {
    const withdrawModel = this.withdrawModel;
    if (!withdrawModel) throw new Error(MODEL_NOT_INJECTED);
    return (await withdrawModel
      .find({ _id: { $in: withdrawIds } }, 'currency')
      .lean()
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec()) as unknown as WithdrawFeeCouponWithdrawalRow[];
  }

  async insertCoupon(
    coupon: NewWithdrawFeeCoupon,
    tx: TransactionToken,
  ): Promise<WithdrawFeeCouponRecord> {
    const session = mongoSessionOf(tx);
    try {
      const created = await this.couponModel.create([coupon], { session });
      const doc = Array.isArray(created) ? created[0] : created;
      return doc.toObject() as unknown as WithdrawFeeCouponRecord;
    } catch (error) {
      // A taken code ends the run: the service answers 409 outside it.
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async editCoupon(
    id: string,
    decide: (
      coupon: Readonly<WithdrawFeeCouponRecord>,
    ) => WithdrawFeeCouponEdit,
    tx: TransactionToken,
  ): Promise<WithdrawFeeCouponRecord | null> {
    const session = mongoSessionOf(tx);
    const existing = await this.couponModel.findById(id, null, { session });
    if (!existing) return null;
    // decide reads the loaded document's fields, as the service read them
    // before the move; it returns the fields to set and never sets one.
    const edit = decide(existing as unknown as WithdrawFeeCouponRecord);
    // Each field is set as the service set it, by assignment, in order.
    Object.assign(existing, edit);
    await existing.save({ session });
    return existing.toObject() as unknown as WithdrawFeeCouponRecord;
  }
}

export const WITHDRAW_FEE_COUPONS_PORT_PROVIDER: Provider = {
  provide: WithdrawFeeCouponsPort,
  useFactory: (
    pool?: Pool | null,
    couponModel?: Model<WithdrawFeeCoupon>,
    redemptionModel?: Model<WithdrawFeeCouponRedemption>,
    withdrawModel?: Model<Withdraw>,
  ): WithdrawFeeCouponsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresWithdrawFeeCouponsAdapter(pool);
    }
    if (!couponModel) {
      throw new Error(
        'WithdrawFeeCoupon model is missing for WithdrawFeeCouponsPort',
      );
    }
    return new MongoWithdrawFeeCouponsAdapter(
      couponModel,
      redemptionModel,
      withdrawModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(WithdrawFeeCoupon.name), optional: true },
    {
      token: getModelToken(WithdrawFeeCouponRedemption.name),
      optional: true,
    },
    { token: getModelToken(Withdraw.name), optional: true },
  ],
};
