import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { Offer } from '../offer/schemas/offer.schema';
import {
  type BrandRouteKey,
  type BrandRouteModeRow,
  type BrandRouteSettings,
  BrandRoutesPort,
  type EnabledRouteCountryRow,
  type LiveProgramCountriesRow,
  type ProgramCountriesMirror,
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
 * `BrandRoutesPort` on MongoDB (#6464 Parts 8 and 9). Each method sends the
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
 * #6464 Part 9 adds the route coverage helpers' calls, each as
 * `backfillLegacyRouteCoverageInSession` and `syncIntegrationRouteCountries`
 * sent it:
 *
 * - the brand's route mode is `brandModel.findById(brandId)
 *   .select('route_mode')[.session(session)].lean()`;
 * - the live programs are `offerModel.find({ brand_id, disabled: false,
 *   status: { $nin: ['pending_review', 'rejected'] }, partner_availability:
 *   { $ne: 'unavailable' } }).select('_id countries')[.session(session)]
 *   .lean()`;
 * - the coverage route is `brandRouteModel.findOneAndUpdate({ brand_id,
 *   integration_id, country }, { $setOnInsert: { brand_id, integration_id,
 *   country, priority, enabled } }, { upsert: true, returnDocument:
 *   'after', session? }).exec()`, whose answer the service never read;
 * - the enabled routes are `brandRouteModel.find({ brand_id,
 *   integration_id, enabled: true }).select('country')[.session(session)]
 *   .lean()`;
 * - the country mirror is `offerModel.findOneAndUpdate({ _id, brand_id },
 *   { $set: { countries, countries_iso } }, { returnDocument: 'after',
 *   session? })`, awaited without `.exec()`, whose answer the service never
 *   read.
 *
 * `session` is in the options (or `.session()` is chained) only when a
 * token is given, as the service spread `...(session ? { session } : {})`
 * and chained `if (session) query = query.session(session)`. A store error
 * is not caught.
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
  async findRouteModeOfBrand(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<BrandRouteModeRow | null> {
    let brandQuery = this.brandModel.findById(brandId).select('route_mode');
    if (tx) brandQuery = brandQuery.session(mongoSessionOf(tx));
    return (await brandQuery.lean()) as BrandRouteModeRow | null;
  }

  async listLiveProgramCountries(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<LiveProgramCountriesRow[]> {
    let variantsQuery = this.offerModel
      .find({
        brand_id: brandId,
        disabled: false,
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
      })
      .select('_id countries');
    if (tx) variantsQuery = variantsQuery.session(mongoSessionOf(tx));
    return (await variantsQuery.lean()) as LiveProgramCountriesRow[];
  }

  async addRouteIfMissing(
    key: BrandRouteKey,
    settings: BrandRouteSettings,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.brandRouteModel
      .findOneAndUpdate(
        {
          brand_id: key.brandId,
          integration_id: key.programId,
          country: key.country,
        },
        {
          $setOnInsert: {
            brand_id: key.brandId,
            integration_id: key.programId,
            country: key.country,
            priority: settings.priority,
            enabled: settings.enabled,
          },
        },
        {
          upsert: true,
          returnDocument: 'after',
          ...sessionOption(tx),
        },
      )
      .exec();
  }

  async listEnabledRouteCountries(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<EnabledRouteCountryRow[]> {
    let routesQuery = this.brandRouteModel
      .find({ brand_id: brandId, integration_id: programId, enabled: true })
      .select('country');
    if (tx) routesQuery = routesQuery.session(mongoSessionOf(tx));
    return (await routesQuery.lean()) as EnabledRouteCountryRow[];
  }

  async mirrorProgramCountries(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
    mirror: ProgramCountriesMirror,
    tx: TransactionToken | null,
  ): Promise<void> {
    await this.offerModel.findOneAndUpdate(
      { _id: programId, brand_id: brandId },
      {
        $set: {
          countries: mirror.countries,
          countries_iso: mirror.countries_iso,
        },
      },
      { returnDocument: 'after', ...sessionOption(tx) },
    );
  }
}

/** The brand routes port, on MongoDB, for BrandModule's providers. */
export const BRAND_ROUTES_PORT_PROVIDER: Provider = {
  provide: BrandRoutesPort,
  useClass: MongoBrandRoutesAdapter,
};
