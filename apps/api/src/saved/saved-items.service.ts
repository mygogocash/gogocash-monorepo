import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { ExploreService } from 'src/involve-xtra/explore.service';
import {
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
} from 'src/involve-xtra/schemas/involve-shop.schema';

import {
  SavedItem,
  type SavedItemDocument,
  type SavedItemKind,
} from './schemas/saved-item.schema';

/** Mongo duplicate-key (11000 / 11001): the unique index already holds this save. */
function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  const code = (error as { code?: unknown }).code;
  return code === 11000 || code === 11001;
}

/**
 * At most this many saved items per member per kind. Saving a NEW item past it
 * answers 409; re-saving one already saved still answers 200.
 *
 * A soft ceiling against abuse, not an invariant: two first-time saves racing
 * at 499 can both pass the count and land 501. The per-member rate limit
 * bounds how far that can go, and nothing reads the cap as exact.
 */
export const SAVED_ITEMS_PER_KIND_CAP = 500;

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 100;
const NEWEST_FIRST = { createdAt: -1, _id: -1 } as const;
const SHOP_REF = /^[1-9]\d*$/;

export type SavedItemResult = {
  saved: boolean;
  kind: SavedItemKind;
  ref: string;
};

export type SavedPage<T> = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  data: T[];
};

type SavedRow = { ref: string; createdAt: Date };

/**
 * A member's saved shops and saved products (`saved_items`).
 *
 * The member is always the token subject. PUT and DELETE are idempotent: a
 * PUT on a saved item and a DELETE on an unsaved one both answer the state the
 * caller asked for. A shop ref is `String(InvolveShop.shopId)`, Involve's id,
 * which survives re-syncs; a product ref is not checked against anything,
 * because there is no product table yet.
 */
@Injectable()
export class SavedItemsService {
  constructor(
    @InjectModel(SavedItem.name)
    private readonly savedModel: Model<SavedItemDocument>,
    @InjectModel(InvolveShop.name)
    private readonly shopModel: Model<InvolveShop>,
    private readonly explore: ExploreService,
  ) {}

  async saveShop(userId: string, shopId: number): Promise<SavedItemResult> {
    const userOid = toUserOid(userId);
    const known = await this.shopModel.exists({
      source: INVOLVE_SHOP_SOURCE,
      shopId,
    });
    if (!known) throw new NotFoundException('Shop not found.');
    return this.save(userOid, 'shop', String(shopId));
  }

  async unsaveShop(userId: string, shopId: number): Promise<SavedItemResult> {
    return this.unsave(toUserOid(userId), 'shop', String(shopId));
  }

  async listShops(
    userId: string,
    query: { country?: string; page?: number; limit?: number },
    now: Date = new Date(),
  ): Promise<SavedPage<Record<string, unknown>>> {
    const { rows, ...envelope } = await this.page(
      toUserOid(userId),
      'shop',
      query,
    );
    const savedAtByShopId = new Map<number, string>();
    for (const row of rows) {
      if (!SHOP_REF.test(row.ref)) continue;
      savedAtByShopId.set(Number(row.ref), row.createdAt.toISOString());
    }
    const shops = await this.explore.listShopsByIds(
      [...savedAtByShopId.keys()],
      query.country,
      now,
    );
    return {
      ...envelope,
      data: shops.map((shop) => ({
        ...shop,
        savedAt: savedAtByShopId.get(shop.shopId as number),
      })),
    };
  }

  async saveProduct(userId: string, ref: string): Promise<SavedItemResult> {
    return this.save(toUserOid(userId), 'product', ref);
  }

  async unsaveProduct(userId: string, ref: string): Promise<SavedItemResult> {
    return this.unsave(toUserOid(userId), 'product', ref);
  }

  async listProducts(
    userId: string,
    query: { page?: number; limit?: number },
  ): Promise<SavedPage<{ ref: string; savedAt: string }>> {
    const { rows, ...envelope } = await this.page(
      toUserOid(userId),
      'product',
      query,
    );
    return {
      ...envelope,
      data: rows.map((row) => ({
        ref: row.ref,
        savedAt: row.createdAt.toISOString(),
      })),
    };
  }

  private async save(
    userOid: Types.ObjectId,
    kind: SavedItemKind,
    ref: string,
  ): Promise<SavedItemResult> {
    const key = { user_id: userOid, kind, ref };
    const result: SavedItemResult = { saved: true, kind, ref };
    if (await this.savedModel.exists(key)) return result;

    const held = await this.savedModel.countDocuments({
      user_id: userOid,
      kind,
    });
    if (held >= SAVED_ITEMS_PER_KIND_CAP) {
      throw new ConflictException(
        `You can save up to ${SAVED_ITEMS_PER_KIND_CAP} items. Remove one to save another.`,
      );
    }

    try {
      await this.savedModel.updateOne(
        key,
        { $setOnInsert: key },
        { upsert: true },
      );
    } catch (error) {
      // A double tap: the other request inserted the same row first.
      if (!isDuplicateKeyError(error)) throw error;
    }
    return result;
  }

  private async unsave(
    userOid: Types.ObjectId,
    kind: SavedItemKind,
    ref: string,
  ): Promise<SavedItemResult> {
    await this.savedModel.deleteOne({ user_id: userOid, kind, ref });
    return { saved: false, kind, ref };
  }

  private async page(
    userOid: Types.ObjectId,
    kind: SavedItemKind,
    query: { page?: number; limit?: number },
  ): Promise<Omit<SavedPage<never>, 'data'> & { rows: SavedRow[] }> {
    const page = query.page ?? DEFAULT_PAGE;
    const limit = query.limit ?? DEFAULT_LIMIT;
    const filter = { user_id: userOid, kind };
    const [total, rows] = await Promise.all([
      this.savedModel.countDocuments(filter),
      this.savedModel
        .find(filter)
        .select('ref createdAt')
        .sort(NEWEST_FIRST)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
    ]);
    return {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      rows: rows as unknown as SavedRow[],
    };
  }
}

function toUserOid(userId: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(userId)) {
    throw new UnauthorizedException(
      'Your session has expired. Please sign in again.',
    );
  }
  return new Types.ObjectId(userId);
}
