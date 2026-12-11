import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  requireObjectId,
  requirePlainString,
  requireStrictFiniteNumber,
} from 'src/common/mongo-query';
import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';
import {
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
} from 'src/involve-xtra/schemas/involve-shop.schema';

import {
  SavedItemsPort,
  type SavedKey,
  type SavedPageRow,
  type SavedWriteResult,
} from './saved-items.port';
import { SavedItem, type SavedItemKind } from './schemas/saved-item.schema';

const NEWEST_FIRST = { createdAt: -1, _id: -1 } as const;

/**
 * `SavedItemsPort` on MongoDB (#6397 Part 2). Each call is the one
 * SavedItemsService sent before the move: the Involve shop exists check,
 * the member/kind/ref exists check, the per-kind count, the upsert, the
 * delete, and the newest-first page. A duplicate-key refusal is the named
 * result 'duplicate'. Any other store error is rethrown.
 */
@Injectable()
export class MongoSavedItemsAdapter extends SavedItemsPort {
  constructor(
    @InjectModel(SavedItem.name)
    private readonly savedModel: Model<SavedItem>,
    @InjectModel(InvolveShop.name)
    private readonly shopModel: Model<InvolveShop>,
  ) {
    super();
  }

  async shopExists(shopId: number): Promise<boolean> {
    const safeShopId = requireStrictFiniteNumber(shopId, 'shop id');
    const row = await this.shopModel.exists({
      source: INVOLVE_SHOP_SOURCE,
      shopId: safeShopId,
    });
    return row != null;
  }

  async itemExists(key: SavedKey): Promise<boolean> {
    const row = await this.savedModel.exists(storedKey(key));
    return row != null;
  }

  async countKind(userId: string, kind: SavedItemKind): Promise<number> {
    const safeUserId = requireObjectId(userId, 'user id');
    const safeKind = requirePlainString(kind, 'kind') as SavedItemKind;
    return this.savedModel.countDocuments({
      user_id: safeUserId,
      kind: safeKind,
    });
  }

  async insertIfAbsent(key: SavedKey): Promise<SavedWriteResult> {
    const stored = storedKey(key);
    try {
      await this.savedModel.updateOne(
        stored,
        { $setOnInsert: stored },
        { upsert: true },
      );
      return 'inserted';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async deleteOne(key: SavedKey): Promise<void> {
    await this.savedModel.deleteOne(storedKey(key));
  }

  async page(
    userId: string,
    kind: SavedItemKind,
    skip: number,
    limit: number,
  ): Promise<{ total: number; rows: SavedPageRow[] }> {
    const safeUserId = requireObjectId(userId, 'user id');
    const safeKind = requirePlainString(kind, 'kind') as SavedItemKind;
    const filter = { user_id: safeUserId, kind: safeKind };
    const [total, rows] = await Promise.all([
      this.savedModel.countDocuments(filter),
      this.savedModel
        .find(filter)
        .select('ref createdAt')
        .sort(NEWEST_FIRST)
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
    ]);
    return {
      total,
      rows: (rows as unknown as SavedPageRow[]).map((row) => ({
        ref: row.ref,
        createdAt: row.createdAt,
      })),
    };
  }
}

function storedKey(key: SavedKey): {
  user_id: Types.ObjectId;
  kind: SavedItemKind;
  ref: string;
} {
  return {
    user_id: requireObjectId(key.userId, 'user id'),
    kind: requirePlainString(key.kind, 'kind') as SavedItemKind,
    ref: requirePlainString(key.ref, 'ref'),
  };
}

/** The saved-items port, on MongoDB, for the saved module's providers. */
export const SAVED_ITEMS_PORT_PROVIDER: Provider = {
  provide: SavedItemsPort,
  useClass: MongoSavedItemsAdapter,
};
