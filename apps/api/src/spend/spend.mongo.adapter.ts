import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import { SpendCategory } from './schemas/spend-category.schema';
import { SpendTx } from './schemas/spend-tx.schema';
import { SpendWallet } from './schemas/spend-wallet.schema';
import {
  SpendPort,
  type NewSpendTx,
  type SpendCategoryRow,
  type SpendTxRow,
  type SpendWalletRow,
} from './spend.port';

/**
 * `SpendPort` on MongoDB (#6404 Part 3).
 */
@Injectable()
export class MongoSpendAdapter extends SpendPort {
  constructor(
    @InjectModel(SpendWallet.name)
    private readonly walletModel: Model<SpendWallet>,
    @InjectModel(SpendCategory.name)
    private readonly categoryModel: Model<SpendCategory>,
    @InjectModel(SpendTx.name)
    private readonly txModel: Model<SpendTx>,
  ) {
    super();
  }

  async findTxForMember(
    userId: Types.ObjectId,
    txId: Types.ObjectId,
  ): Promise<SpendTxRow | null> {
    const row = await this.txModel
      .findOne({ _id: txId, user_id: userId })
      .lean();
    return (row as SpendTxRow | null) ?? null;
  }

  listTxsInMonth(
    userId: Types.ObjectId,
    start: string,
    end: string,
  ): Promise<SpendTxRow[]> {
    return this.txModel
      .find({
        user_id: userId,
        occurred_on: { $gte: start, $lte: end },
      })
      .lean() as Promise<SpendTxRow[]>;
  }

  listAllTxsForMember(userId: Types.ObjectId): Promise<SpendTxRow[]> {
    return this.txModel.find({ user_id: userId }).lean() as Promise<
      SpendTxRow[]
    >;
  }

  listTxsInMonthPage(
    userId: Types.ObjectId,
    start: string,
    end: string,
    limit: number,
  ): Promise<SpendTxRow[]> {
    return this.txModel
      .find({
        user_id: userId,
        occurred_on: { $gte: start, $lte: end },
      })
      .sort({ occurred_on: -1, _id: -1 })
      .limit(limit)
      .lean() as Promise<SpendTxRow[]>;
  }

  findImportedDupCandidates(
    userId: Types.ObjectId,
    occurredOn: string,
    amountMinor: number,
  ): Promise<SpendTxRow[]> {
    return this.txModel
      .find({
        user_id: userId,
        occurred_on: occurredOn,
        amount_minor: amountMinor,
        source: { $ne: 'autolog' },
      })
      .lean() as Promise<SpendTxRow[]>;
  }

  async createTx(row: NewSpendTx): Promise<SpendTxRow> {
    try {
      const created = await this.txModel.create(row);
      if (!created) {
        throw new Error('spend tx create failed');
      }
      return (created.toObject?.() ?? created) as SpendTxRow;
    } catch (error) {
      if (isMongoDuplicateKey(error)) {
        throw new DuplicateKeyError('spend tx fingerprint duplicate', {
          cause: error,
        });
      }
      throw error;
    }
  }

  async findTxByFingerprint(
    userId: Types.ObjectId,
    fingerprint: string,
  ): Promise<SpendTxRow | null> {
    const row = await this.txModel
      .findOne({ user_id: userId, fingerprint })
      .lean();
    return (row as SpendTxRow | null) ?? null;
  }

  async updateTxFields(
    userId: Types.ObjectId,
    txId: Types.ObjectId,
    set: Record<string, unknown>,
  ): Promise<void> {
    await this.txModel.updateOne({ _id: txId, user_id: userId }, { $set: set });
  }

  async deleteTxForMember(
    userId: Types.ObjectId,
    txId: Types.ObjectId,
  ): Promise<number> {
    const result = await this.txModel.deleteOne({ _id: txId, user_id: userId });
    return result?.deletedCount ?? 0;
  }

  async listCategoriesNewestFirst(
    userId: Types.ObjectId,
  ): Promise<SpendCategoryRow[]> {
    const rows = await this.categoryModel
      .find({ user_id: userId })
      .sort({ createdAt: -1 })
      .lean();
    return rows as SpendCategoryRow[];
  }

  async findCategoriesByIds(
    ids: Types.ObjectId[],
  ): Promise<SpendCategoryRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.categoryModel.find({ _id: { $in: ids } }).lean();
    return rows as SpendCategoryRow[];
  }

  async findWalletsByIds(ids: Types.ObjectId[]): Promise<SpendWalletRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.walletModel.find({ _id: { $in: ids } }).lean();
    return rows as SpendWalletRow[];
  }

  async upsertWalletOnAdd(
    userId: Types.ObjectId,
    walletName: string,
  ): Promise<SpendWalletRow> {
    const wallet = await this.walletModel.findOneAndUpdate(
      { user_id: userId, name: walletName },
      {
        $setOnInsert: {
          user_id: userId,
          name: walletName,
          kind: 'cash',
          currency: 'THB',
          source: 'manual',
          import_id: null,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (!wallet) {
      throw new Error('spend wallet upsert failed');
    }
    const row = wallet.toObject ? wallet.toObject() : wallet;
    return row as SpendWalletRow;
  }

  async upsertCategoryForTx(
    userId: Types.ObjectId,
    name: string,
    type: 'expense' | 'income',
  ): Promise<SpendCategoryRow> {
    const category = await this.categoryModel.findOneAndUpdate(
      { user_id: userId, name, type },
      {
        $setOnInsert: {
          user_id: userId,
          name,
          type,
          source: 'manual',
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (!category) {
      throw new Error('spend category upsert failed');
    }
    const row = category.toObject ? category.toObject() : category;
    return row as SpendCategoryRow;
  }

  async upsertCategoryManage(
    userId: Types.ObjectId,
    name: string,
    type: 'expense' | 'income',
    setFields: Record<string, unknown>,
  ): Promise<SpendCategoryRow> {
    const row = await this.categoryModel
      .findOneAndUpdate(
        { user_id: userId, name, type },
        { $set: setFields, $setOnInsert: { user_id: userId } },
        { returnDocument: 'after', upsert: true },
      )
      .lean();
    if (!row) {
      throw new Error('spend category upsert failed');
    }
    return row as SpendCategoryRow;
  }
}

export const SPEND_PORT_PROVIDER: Provider = {
  provide: SpendPort,
  useClass: MongoSpendAdapter,
};
