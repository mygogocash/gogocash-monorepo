import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  MemberSummaryPort,
  type MemberConversionTotal,
  type MemberWithdrawalTotal,
} from './member-summary.port';
import { PostgresMemberSummaryAdapter } from './member-summary.postgres.adapter';

const MAX_TIME_MS = 5_000;

/** The member's rows: the id as an ObjectId, or its canonical lowercase text (#6829). */
function memberMatch(memberId: string) {
  const canonical = memberId.toLowerCase();
  return { $in: [new Types.ObjectId(canonical), canonical] };
}

/**
 * #6402 Part 6: the MongoDB side of `MemberSummaryPort`, and the only file of
 * `admin/member-summary` that injects a model. The two aggregations are the
 * ones `MemberSummaryService` sent before the move, stage for stage, with
 * their keys in the same order, the same 5-second `maxTimeMS` option and
 * `.exec()`.
 *
 * Neither method is `async`: each calls its model at once and returns the
 * read's promise, so a read that cannot even be built throws at once, as the
 * service's `Promise.all` array threw before the move, and the other read is
 * never started.
 */
@Injectable()
export class MongoMemberSummaryAdapter extends MemberSummaryPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
  ) {
    super();
  }

  conversionTotals(memberId: string): Promise<MemberConversionTotal[]> {
    return this.conversionModel
      .aggregate<MemberConversionTotal>([
        {
          $match: {
            user_id: memberMatch(memberId),
            conversion_status: { $ne: 'rejected' },
          },
        },
        {
          $group: {
            _id: { $ifNull: ['$currency', 'THB'] },
            count: { $sum: 1 },
            cashback_total: { $sum: { $ifNull: ['$locked_cashback', 0] } },
          },
        },
      ])
      .option({ maxTimeMS: MAX_TIME_MS })
      .exec();
  }

  withdrawalTotals(memberId: string): Promise<MemberWithdrawalTotal[]> {
    return this.withdrawModel
      .aggregate<MemberWithdrawalTotal>([
        {
          $match: {
            user_id: memberMatch(memberId),
            status: { $nin: ['rejected', 'returned'] },
            $or: [
              { parent_withdraw_id: null },
              { parent_withdraw_id: { $exists: false } },
            ],
          },
        },
        {
          $group: {
            _id: { $ifNull: ['$currency', 'THB'] },
            count: { $sum: 1 },
            withdrawn_total: { $sum: { $ifNull: ['$amount_net', 0] } },
          },
        },
      ])
      .option({ maxTimeMS: MAX_TIME_MS })
      .exec();
  }
}

export const MEMBER_SUMMARY_PORT_PROVIDER: Provider = {
  provide: MemberSummaryPort,
  useFactory: (
    pool: Pool | null | undefined,
    conversionModel: Model<Conversion> | undefined,
    withdrawModel: Model<Withdraw> | undefined,
  ): MemberSummaryPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresMemberSummaryAdapter(pool);
    }
    if (!conversionModel || !withdrawModel) {
      throw new Error(
        'Conversion and Withdraw Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoMemberSummaryAdapter(conversionModel, withdrawModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
  ],
};
