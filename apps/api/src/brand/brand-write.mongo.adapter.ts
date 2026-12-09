import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { mongoSetUpdate } from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  POSTGRES_POOL_MISSING_MESSAGE,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  type BrandMediaFields,
  type BrandShopFields,
  BrandWritePort,
  type NewBrandFields,
  type StoredBrandRow,
} from './brand-write.port';
import { Brand } from './schemas/brand.schema';

/**
 * A written or read document as a plain row: its `toObject()`. A row that is
 * plain already (a unit spec's model stand-in) passes unchanged. The brand
 * schema has no `Map`, getter, virtual in its output or transform, so the
 * row's JSON is the document's JSON byte for byte, and the routes answer the
 * same body.
 */
function plainBrand(document: unknown): StoredBrandRow {
  const candidate = document as { toObject?: () => unknown };
  return (
    typeof candidate.toObject === 'function' ? candidate.toObject() : document
  ) as StoredBrandRow;
}

/**
 * `BrandWritePort` on MongoDB (#6464 Part 5). Each method sends the Mongoose
 * call `BrandService` made before the move, and nothing else:
 *
 * - the legacy create is `create(fields)`: one document, no options
 *   argument, so no session;
 * - the fenced create and the media create's owner commit are
 *   `create([fields], { session })` with the run's session: the array form,
 *   because `create(doc, options)` with one document reads the options as a
 *   second document;
 * - the media update's owner commit is `findByIdAndUpdate(id, { $set },
 *   { returnDocument: 'after', runValidators: true, session })`, hydrated;
 * - the committed-owner read is a hydrated `findById(id).read('primary')
 *   .exec()`;
 * - the catalog's shop save (#6464 Part K5) is `findByIdAndUpdate(id,
 *   { $set }, { returnDocument: 'after' }).lean().exec()`, as
 *   `CatalogService.updateShop` sent it: no session, no validators, lean.
 *
 * Each answer but the shop save's is the document Mongoose answered, as
 * `toObject()` (the created document itself, never a read-back, so its keys
 * keep the order Mongoose built them in); the shop save's is the lean row. A store error is not caught: a duplicate key
 * leaves as the store's own error, which the session-form callers hand on
 * (see the port).
 */
@Injectable()
export class MongoBrandWriteAdapter extends BrandWritePort {
  constructor(
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
  ) {
    super();
  }

  async createBrand(
    fields: NewBrandFields,
    tx: TransactionToken | null,
  ): Promise<StoredBrandRow> {
    if (!tx) {
      return plainBrand(await this.brandModel.create(fields as never));
    }
    const created = await this.brandModel.create([fields as never], {
      session: mongoSessionOf(tx),
    });
    return plainBrand(created[0]);
  }

  async setBrandMedia(
    brandId: Types.ObjectId,
    fields: BrandMediaFields,
    tx: TransactionToken,
  ): Promise<StoredBrandRow | null> {
    const updated = await this.brandModel.findByIdAndUpdate(
      brandId,
      { $set: fields },
      {
        returnDocument: 'after',
        runValidators: true,
        session: mongoSessionOf(tx),
      },
    );
    return updated ? plainBrand(updated) : null;
  }

  async setShopFields(
    brandId: Types.ObjectId,
    fields: BrandShopFields,
  ): Promise<StoredBrandRow | null> {
    return (await this.brandModel
      .findByIdAndUpdate(brandId, mongoSetUpdate(fields), {
        returnDocument: 'after',
      })
      .lean()
      .exec()) as StoredBrandRow | null;
  }

  async committedBrand(
    brandId: Types.ObjectId,
  ): Promise<StoredBrandRow | null> {
    const document = await this.brandModel
      .findById(brandId)
      .read('primary')
      .exec();
    return document ? plainBrand(document) : null;
  }
}

/** The brand write port, switching between MongoDB and Postgres on `DATA_STORE`. */
export const BRAND_WRITE_PORT_PROVIDER: Provider = {
  provide: BrandWritePort,
  useFactory: (
    pool: Pool | null | undefined,
    brandModel: Model<Brand> | undefined,
  ): BrandWritePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      const { PostgresBrandWriteAdapter } =
        require('./brand-write.postgres.adapter') as typeof import('./brand-write.postgres.adapter');
      return new PostgresBrandWriteAdapter(pool);
    }
    if (!brandModel) {
      throw new Error('Brand model is required when DATA_STORE is mongo');
    }
    return new MongoBrandWriteAdapter(brandModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Brand.name), optional: true },
  ],
};
