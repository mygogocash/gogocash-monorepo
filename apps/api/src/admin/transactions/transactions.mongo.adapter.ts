import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { mongoSetUpdate } from 'src/common/mongo-query';
import {
  ADMIN_FLAG_SOURCE,
  systemFlagMongoMatch,
} from 'src/common/transaction-flag-source';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminActivityEvent } from '../activity/schemas/admin-activity-event.schema';
import { TRANSACTION_FLAG_MARKET_BACKFILL_FILTER } from './transaction-flag-market-backfill';
import {
  TransactionsPort,
  type ConversionPeopleRow,
  type MyCashbackAccountRow,
  type TransactionFlagEvent,
  type TransactionIdRow,
  type TransactionKind,
  type TransactionMarketRow,
  type TransactionRow,
  type TransactionsFilter,
  type WithdrawalPeopleRow,
} from './transactions.port';
import { PostgresTransactionsAdapter } from './transactions.postgres.adapter';

/**
 * The reads and writes that take either kind of row. A structural type, so
 * one path serves the conversion and the withdrawal model, as
 * `flagTransaction` and the backfill's row read did before the move.
 */
type KindModel = {
  findById(
    id: Types.ObjectId,
    projection?: Record<string, 1>,
  ): { lean(): { exec(): Promise<TransactionRow | null> } };
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: { returnDocument: 'after' },
  ): { lean(): { exec(): Promise<TransactionRow | null> } };
};

/** Every write answers the row as it is after the write. */
const AFTER = { returnDocument: 'after' } as const;

/**
 * The note fields an admin's Flag or Remove flag writes: the `flagged` value
 * it sends, its note in `admin_flag_reason` (never the system's
 * `flag_reason`, #1714) and the `flagged` value the note was sent with
 * (#5305), in the order the route wrote them.
 */
function noteOf(flagged: boolean, reason: string) {
  return {
    flagged,
    admin_flag_reason: reason,
    admin_flag_reason_flagged: flagged,
  };
}

/**
 * #6405 Part 2: `TransactionsPort` on MongoDB, the only file of
 * `admin/transactions` that holds a model. Every call is the one
 * `TransactionsService` and the backfill sent before the move: the same
 * filter, update, projection, sort, bound and options, and the same `lean()`,
 * `exec()` and `cursor()`.
 */
@Injectable()
export class MongoTransactionsAdapter extends TransactionsPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
    @InjectModel(AdminActivityEvent.name)
    private readonly activityModel: Model<AdminActivityEvent>,
  ) {
    super();
  }

  async listConversions(
    filter: TransactionsFilter,
    limit: number,
  ): Promise<TransactionRow[]> {
    return (await this.conversionModel
      .find(filter)
      .sort({ datetime_conversion: -1 })
      .limit(limit)
      .lean()
      .exec()) as unknown as TransactionRow[];
  }

  async countConversions(filter: TransactionsFilter): Promise<number> {
    return this.conversionModel.countDocuments(filter).exec();
  }

  async listWithdrawals(
    filter: TransactionsFilter,
    limit: number,
  ): Promise<TransactionRow[]> {
    return (await this.withdrawModel
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec()) as unknown as TransactionRow[];
  }

  async countWithdrawals(filter: TransactionsFilter): Promise<number> {
    return this.withdrawModel.countDocuments(filter).exec();
  }

  async findTransaction(
    kind: TransactionKind,
    id: string,
  ): Promise<TransactionRow | null> {
    const model = (kind === 'conversion'
      ? this.conversionModel
      : this.withdrawModel) as unknown as KindModel;
    return model.findById(new Types.ObjectId(id)).lean().exec();
  }

  async findConversionPeople(
    filter: TransactionsFilter,
  ): Promise<ConversionPeopleRow[]> {
    return (await this.conversionModel
      .find(filter, { user_id: 1, aff_sub1: 1 })
      .lean()
      .exec()) as unknown as ConversionPeopleRow[];
  }

  async findWithdrawalPeople(
    filter: TransactionsFilter,
  ): Promise<WithdrawalPeopleRow[]> {
    return (await this.withdrawModel
      .find(filter, { user_id: 1 })
      .lean()
      .exec()) as unknown as WithdrawalPeopleRow[];
  }

  async probeConversions(
    filter: TransactionsFilter,
  ): Promise<TransactionIdRow[]> {
    return (await this.conversionModel
      .find(filter, { _id: 1 })
      .limit(1)
      .lean()
      .exec()) as unknown as TransactionIdRow[];
  }

  async probeWithdrawals(
    filter: TransactionsFilter,
  ): Promise<TransactionIdRow[]> {
    return (await this.withdrawModel
      .find(filter, { _id: 1 })
      .limit(1)
      .lean()
      .exec()) as unknown as TransactionIdRow[];
  }

  async findMyCashbackAccounts(
    buyerIds: readonly string[],
  ): Promise<MyCashbackAccountRow[]> {
    return (await this.myCashbackModel
      .find({ buyerId: { $in: buyerIds } }, { buyerId: 1 })
      .lean()
      .exec()) as unknown as MyCashbackAccountRow[];
  }

  async flagIfNotFlagged(
    kind: TransactionKind,
    id: string,
    reason: string,
  ): Promise<TransactionRow | null> {
    const model = (kind === 'conversion'
      ? this.conversionModel
      : this.withdrawModel) as unknown as KindModel;
    return model
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), flagged: { $ne: true } },
        mongoSetUpdate({
          ...noteOf(true, reason),
          flag_source: ADMIN_FLAG_SOURCE,
        }),
        AFTER,
      )
      .lean()
      .exec();
  }

  async writeFlagNote(
    kind: TransactionKind,
    id: string,
    reason: string,
  ): Promise<TransactionRow | null> {
    const model = (kind === 'conversion'
      ? this.conversionModel
      : this.withdrawModel) as unknown as KindModel;
    return model
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id) },
        mongoSetUpdate(noteOf(true, reason)),
        AFTER,
      )
      .lean()
      .exec();
  }

  async removeFlag(
    kind: TransactionKind,
    id: string,
    reason: string,
    options: { refuseSystemFlag: boolean },
  ): Promise<TransactionRow | null> {
    const model = (kind === 'conversion'
      ? this.conversionModel
      : this.withdrawModel) as unknown as KindModel;
    const objectId = new Types.ObjectId(id);
    return model
      .findOneAndUpdate(
        options.refuseSystemFlag
          ? { _id: objectId, $nor: [systemFlagMongoMatch()] }
          : { _id: objectId },
        {
          ...mongoSetUpdate(noteOf(false, reason)),
          $unset: { flag_source: 1 },
        },
        AFTER,
      )
      .lean()
      .exec();
  }

  async findRowMarket(
    kind: TransactionKind,
    id: string,
  ): Promise<TransactionMarketRow | null> {
    const model = (kind === 'conversion'
      ? this.conversionModel
      : this.withdrawModel) as unknown as KindModel;
    return model.findById(new Types.ObjectId(id), { market: 1 }).lean().exec();
  }

  flagEventsWithoutMarket(): AsyncIterable<TransactionFlagEvent> {
    return this.activityModel
      .find(TRANSACTION_FLAG_MARKET_BACKFILL_FILTER, {
        _id: 1,
        entity_type: 1,
        entity_id: 1,
      })
      .lean()
      .cursor() as unknown as AsyncIterable<TransactionFlagEvent>;
  }

  async stampFlagEventMarket(
    eventId: unknown,
    market: string | string[],
  ): Promise<boolean> {
    const result = await this.activityModel.updateOne(
      { _id: eventId, 'metadata.market': { $exists: false } } as never,
      { $set: { 'metadata.market': market } },
    );
    return result.modifiedCount === 1;
  }
}

/** The module's provider: `TransactionsPort`, selected by `DATA_STORE`. */
export const TRANSACTIONS_PORT_PROVIDER: FactoryProvider<TransactionsPort> = {
  provide: TransactionsPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(UserMyCashback.name), optional: true },
    { token: getModelToken(AdminActivityEvent.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    conversionModel: Model<Conversion> | undefined,
    withdrawModel: Model<Withdraw> | undefined,
    myCashbackModel: Model<UserMyCashback> | undefined,
    activityModel: Model<AdminActivityEvent> | undefined,
  ): TransactionsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresTransactionsAdapter(pool);
    }
    if (
      !conversionModel ||
      !withdrawModel ||
      !myCashbackModel ||
      !activityModel
    ) {
      throw new Error(
        'Transaction models are missing for MongoDB transactions port.',
      );
    }
    return new MongoTransactionsAdapter(
      conversionModel,
      withdrawModel,
      myCashbackModel,
      activityModel,
    );
  },
};
