import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import {
  mapSpendCategoryRow,
  mapSpendTxRow,
  mapSpendWalletRow,
  newSpendTxToDocument,
  spendIdToObjectId,
  spendTxUpdateSet,
} from './spend.mapping';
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
    userId: string,
    txId: string,
  ): Promise<SpendTxRow | null> {
    const row = await this.txModel
      .findOne({
        _id: spendIdToObjectId(txId),
        user_id: spendIdToObjectId(userId),
      })
      .lean();
    return row
      ? mapSpendTxRow(row as unknown as Record<string, unknown>)
      : null;
  }

  async listTxsInMonth(
    userId: string,
    start: string,
    end: string,
  ): Promise<SpendTxRow[]> {
    const rows = await this.txModel
      .find({
        user_id: spendIdToObjectId(userId),
        occurred_on: { $gte: start, $lte: end },
      })
      .lean();
    return rows.map((row) =>
      mapSpendTxRow(row as unknown as Record<string, unknown>),
    );
  }

  async listAllTxsForMember(userId: string): Promise<SpendTxRow[]> {
    const rows = await this.txModel
      .find({ user_id: spendIdToObjectId(userId) })
      .lean();
    return rows.map((row) =>
      mapSpendTxRow(row as unknown as Record<string, unknown>),
    );
  }

  async listTxsInMonthPage(
    userId: string,
    start: string,
    end: string,
    limit: number,
  ): Promise<SpendTxRow[]> {
    const rows = await this.txModel
      .find({
        user_id: spendIdToObjectId(userId),
        occurred_on: { $gte: start, $lte: end },
      })
      .sort({ occurred_on: -1, _id: -1 })
      .limit(limit)
      .lean();
    return rows.map((row) =>
      mapSpendTxRow(row as unknown as Record<string, unknown>),
    );
  }

  async findImportedDupCandidates(
    userId: string,
    occurredOn: string,
    amountMinor: number,
  ): Promise<SpendTxRow[]> {
    const rows = await this.txModel
      .find({
        user_id: spendIdToObjectId(userId),
        occurred_on: occurredOn,
        amount_minor: amountMinor,
        source: { $ne: 'autolog' },
      })
      .lean();
    return rows.map((row) =>
      mapSpendTxRow(row as unknown as Record<string, unknown>),
    );
  }

  async createTx(row: NewSpendTx): Promise<SpendTxRow> {
    try {
      const created = await this.txModel.create(newSpendTxToDocument(row));
      if (!created) {
        throw new Error('spend tx create failed');
      }
      const plain = created.toObject?.() ?? created;
      return mapSpendTxRow(plain as unknown as Record<string, unknown>);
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
    userId: string,
    fingerprint: string,
  ): Promise<SpendTxRow | null> {
    const row = await this.txModel
      .findOne({
        user_id: spendIdToObjectId(userId),
        fingerprint,
      })
      .lean();
    return row
      ? mapSpendTxRow(row as unknown as Record<string, unknown>)
      : null;
  }

  async updateTxFields(
    userId: string,
    txId: string,
    set: Record<string, unknown>,
  ): Promise<void> {
    await this.txModel.updateOne(
      {
        _id: spendIdToObjectId(txId),
        user_id: spendIdToObjectId(userId),
      },
      { $set: spendTxUpdateSet(set) },
    );
  }

  async deleteTxForMember(userId: string, txId: string): Promise<number> {
    const result = await this.txModel.deleteOne({
      _id: spendIdToObjectId(txId),
      user_id: spendIdToObjectId(userId),
    });
    return result?.deletedCount ?? 0;
  }

  async listCategoriesNewestFirst(userId: string): Promise<SpendCategoryRow[]> {
    const rows = await this.categoryModel
      .find({ user_id: spendIdToObjectId(userId) })
      .sort({ createdAt: -1 })
      .lean();
    return rows.map((row) =>
      mapSpendCategoryRow(row as unknown as Record<string, unknown>),
    );
  }

  async findCategoriesByIds(ids: string[]): Promise<SpendCategoryRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.categoryModel
      .find({ _id: { $in: ids.map(spendIdToObjectId) } })
      .lean();
    return rows.map((row) =>
      mapSpendCategoryRow(row as unknown as Record<string, unknown>),
    );
  }

  async findWalletsByIds(ids: string[]): Promise<SpendWalletRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.walletModel
      .find({ _id: { $in: ids.map(spendIdToObjectId) } })
      .lean();
    return rows.map((row) =>
      mapSpendWalletRow(row as unknown as Record<string, unknown>),
    );
  }

  async upsertWalletOnAdd(
    userId: string,
    walletName: string,
  ): Promise<SpendWalletRow> {
    const userOid = spendIdToObjectId(userId);
    const wallet = await this.walletModel.findOneAndUpdate(
      { user_id: userOid, name: walletName },
      {
        $setOnInsert: {
          user_id: userOid,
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
    return mapSpendWalletRow(row as unknown as Record<string, unknown>);
  }

  async upsertCategoryForTx(
    userId: string,
    name: string,
    type: 'expense' | 'income',
  ): Promise<SpendCategoryRow> {
    const userOid = spendIdToObjectId(userId);
    const category = await this.categoryModel.findOneAndUpdate(
      { user_id: userOid, name, type },
      {
        $setOnInsert: {
          user_id: userOid,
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
    return mapSpendCategoryRow(row as unknown as Record<string, unknown>);
  }

  async upsertCategoryManage(
    userId: string,
    name: string,
    type: 'expense' | 'income',
    setFields: Record<string, unknown>,
  ): Promise<SpendCategoryRow> {
    const userOid = spendIdToObjectId(userId);
    const row = await this.categoryModel
      .findOneAndUpdate(
        { user_id: userOid, name, type },
        { $set: setFields, $setOnInsert: { user_id: userOid } },
        { returnDocument: 'after', upsert: true },
      )
      .lean();
    if (!row) {
      throw new Error('spend category upsert failed');
    }
    return mapSpendCategoryRow(row as unknown as Record<string, unknown>);
  }
}

export const SPEND_PORT_PROVIDER: Provider = {
  provide: SpendPort,
  useClass: MongoSpendAdapter,
};
