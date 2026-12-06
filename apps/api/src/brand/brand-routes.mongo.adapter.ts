import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { Offer } from '../offer/schemas/offer.schema';
import {
  type BrandRouteKey,
  type BrandRouteSettings,
  BrandRoutesPort,
  type StoredBrandRouteRow,
} from './brand-routes.port';
import { BrandRoute } from './schemas/brand-route.schema';
import { Brand } from './schemas/brand.schema';

/**
 * A written document as a plain row: its `toObject()`. A row that is plain
 * already (a unit spec's model stand-in) passes unchanged. The brand route
 * schema has no `Map`, getter, virtual in its output or transform, so the
 * row's JSON is the document's JSON byte for byte, and the route save
 * answers the same body.
 */
function plainRoute(document: unknown): StoredBrandRouteRow {
  const candidate = document as { toObject?: () => unknown };
  return (
    typeof candidate.toObject === 'function' ? candidate.toObject() : document
  ) as StoredBrandRouteRow;
}

/** The session option the service spread before the move: none without a run. */
function sessionOption(tx: TransactionToken | null) {
  return tx ? { session: mongoSessionOf(tx) } : {};
}

/**
 * `BrandRoutesPort` on MongoDB (#6464 Part 8). Each method sends the
 * Mongoose call `BrandService` made before the move, and nothing else:
 *
 * - the integration check of `upsertRoute` is `offerModel.findOne({ _id,
 *   brand_id }).lean()`, awaited without `.exec()`;
 * - the route write of `writeRoutesInSession` and `upsertRouteInSession` is
 *   `brandRouteModel.findOneAndUpdate({ brand_id, integration_id, country },
 *   { $set: { priority, enabled }, $setOnInsert: { brand_id,
 *   integration_id, country } }, { upsert: true, returnDocument: 'after',
 *   session? }).exec()`, hydrated;
 * - the route-mode write of both is `brandModel.findByIdAndUpdate(brandId,
 *   { $set: { route_mode: 'route-priority' } }, { returnDocument: 'after',
 *   session? }).exec()`, whose answer the service never read.
 *
 * `session` is in the options only when a token is given, as the service
 * spread `...(session ? { session } : {})`. A store error is not caught.
 */
@Injectable()
export class MongoBrandRoutesAdapter extends BrandRoutesPort {
  constructor(
    @InjectModel(BrandRoute.name)
    private readonly brandRouteModel: Model<BrandRoute>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async isProgramOfBrand(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
  ): Promise<boolean> {
    const program = await this.offerModel
      .findOne({ _id: programId, brand_id: brandId })
      .lean();
    return Boolean(program);
  }

  async upsertRoute(
    key: BrandRouteKey,
    settings: BrandRouteSettings,
    tx: TransactionToken | null,
  ): Promise<StoredBrandRouteRow | null> {
    const route = await this.brandRouteModel
      .findOneAndUpdate(
        {
          brand_id: key.brandId,
          integration_id: key.programId,
          country: key.country,
        },
        {
          $set: { priority: settings.priority, enabled: settings.enabled },
          $setOnInsert: {
            brand_id: key.brandId,
            integration_id: key.programId,
            country: key.country,
          },
        },
        {
          upsert: true,
          returnDocument: 'after',
          ...sessionOption(tx),
        },
      )
      .exec();
    return route ? plainRoute(route) : null;
  }

  async setRoutePriorityMode(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.brandModel
      .findByIdAndUpdate(
        brandId,
        { $set: { route_mode: 'route-priority' } },
        { returnDocument: 'after', ...sessionOption(tx) },
      )
      .exec();
  }
}

/** The brand routes port, on MongoDB, for BrandModule's providers. */
export const BRAND_ROUTES_PORT_PROVIDER: Provider = {
  provide: BrandRoutesPort,
  useClass: MongoBrandRoutesAdapter,
};
