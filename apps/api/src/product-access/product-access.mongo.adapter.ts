import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type {
  ProductAccessMode,
  ProductAccessProduct,
} from './can-use-product';
import {
  ProductAccessPort,
  type NewestGrantsQuery,
  type ProductAccessInsert,
  type StoredProductAccess,
  type StoredProductAccessGrant,
} from './product-access.port';
import {
  ProductAccessGrant,
  type ProductAccessGrantDocument,
} from './schemas/product-access-grant.schema';
import {
  ProductAccess,
  type ProductAccessDocument,
} from './schemas/product-access.schema';

/**
 * `ProductAccessPort` on MongoDB (#6396 Part 2). The commands are the ones
 * `ProductAccessService` sent before the move. Reads are lean. The mode
 * write is `findOneAndUpdate` with `returnDocument: 'after'`. Grant inserts
 * are `updateOne` upserts with `$setOnInsert`. The product seed uses
 * `create`. Nothing here catches a store error.
 */
@Injectable()
export class MongoProductAccessAdapter extends ProductAccessPort {
  constructor(
    @InjectModel(ProductAccess.name)
    private readonly accessModel: Model<ProductAccessDocument>,
    @InjectModel(ProductAccessGrant.name)
    private readonly grantModel: Model<ProductAccessGrantDocument>,
  ) {
    super();
  }

  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.accessModel.createIndexes(),
      this.grantModel.createIndexes(),
    ]);
  }

  async findAccess(
    product: ProductAccessProduct,
  ): Promise<StoredProductAccess | null> {
    const row = await this.accessModel.findOne({ product }).lean();
    if (!row) return null;
    return { mode: row.mode };
  }

  async listGrantUserIds(product: ProductAccessProduct): Promise<string[]> {
    const grants = await this.grantModel
      .find({ product })
      .select({ user_id: 1 })
      .lean();
    return grants.map((grant) => idString(grant.user_id));
  }

  async listGrantUserIdsBounded(
    product: ProductAccessProduct,
    maxTimeMS: number,
  ): Promise<string[]> {
    const grants = await this.grantModel
      .find({ product })
      .select({ user_id: 1 })
      .maxTimeMS(maxTimeMS)
      .lean();
    return grants.map((grant) => idString(grant.user_id));
  }

  async findNewestGrants(
    query: NewestGrantsQuery,
  ): Promise<StoredProductAccessGrant[]> {
    const userIds = query.userIds?.map((id) => new Types.ObjectId(id));
    const filter = userIds
      ? { product: query.product, user_id: { $in: userIds } }
      : { product: query.product };
    const rows = await this.grantModel
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(query.limit)
      .maxTimeMS(query.maxTimeMS)
      .lean();
    return rows.map((row) => grantOf(row));
  }

  async upsertMode(
    product: ProductAccessProduct,
    mode: ProductAccessMode,
    updatedBy: string,
  ): Promise<void> {
    await this.accessModel.findOneAndUpdate(
      { product },
      {
        $set: { mode, updated_by: updatedBy },
        $setOnInsert: { product },
      },
      { upsert: true, returnDocument: 'after' },
    );
  }

  async insertGrantIfAbsent(
    product: ProductAccessProduct,
    userId: string,
    grantedBy: string,
  ): Promise<void> {
    const userOid = new Types.ObjectId(userId);
    await this.grantModel.updateOne(
      { product, user_id: userOid },
      {
        $setOnInsert: {
          product,
          user_id: userOid,
          granted_by: grantedBy,
        },
      },
      { upsert: true },
    );
  }

  async deleteGrant(
    product: ProductAccessProduct,
    userId: string,
  ): Promise<void> {
    await this.grantModel.deleteOne({
      product,
      user_id: new Types.ObjectId(userId),
    });
  }

  async deleteGrantsForUser(userId: string): Promise<void> {
    await this.grantModel.deleteMany({
      user_id: new Types.ObjectId(userId),
    });
  }

  async upsertCompareOff(updatedBy: string): Promise<void> {
    await this.accessModel.updateOne(
      { product: 'compare' },
      {
        $setOnInsert: {
          product: 'compare',
          mode: 'off',
          updated_by: updatedBy,
        },
      },
      { upsert: true },
    );
  }

  async insertAccess(row: ProductAccessInsert): Promise<void> {
    await this.accessModel.create({
      product: row.product,
      mode: row.mode,
      updated_by: row.updatedBy,
    });
  }
}

/** The product-access port, on MongoDB, for the module's providers. */
export const PRODUCT_ACCESS_PORT_PROVIDER: Provider = {
  provide: ProductAccessPort,
  useClass: MongoProductAccessAdapter,
};

function idString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null) {
    const toHex = (value as { toHexString?: unknown }).toHexString;
    if (typeof toHex === 'function') {
      const hex = (toHex as () => unknown).call(value);
      if (typeof hex === 'string') return hex;
    }
  }
  return String(value);
}

function grantOf(row: {
  user_id?: unknown;
  granted_by?: unknown;
  createdAt?: unknown;
}): StoredProductAccessGrant {
  const grantedBy = row.granted_by;
  const grant: StoredProductAccessGrant = {
    user_id: idString(row.user_id),
    granted_by: typeof grantedBy === 'string' ? grantedBy : '',
  };
  if (row.createdAt instanceof Date) grant.createdAt = row.createdAt;
  return grant;
}
