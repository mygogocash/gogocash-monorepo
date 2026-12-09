import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  type InvolveDuplicateRead,
  type InvolveRow,
  involveDuplicateFilter,
  rowsSplitFromDuplicateOf,
} from 'src/admin/brand-grouping/involve-duplicate';
import {
  requireObjectIdValue,
  requirePlainString,
  sanitizeMongoRecord,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { Offer } from '../offer/schemas/offer.schema';
import {
  type BrandDefaultCountryRow,
  type BrandRouteKey,
  type BrandRouteModeRow,
  type BrandRouteSettings,
  BrandRoutesPort,
  type BulkImpactProgramRow,
  type BulkImportBrandRow,
  type EnabledRouteCountryRow,
  type ImpactLinkRef,
  type ImpactProgramRatesRef,
  type LiveProgramCountriesRow,
  type NewProgramRow,
  type ProgramClaim,
  type ProgramCountriesMirror,
  type ProgramGoLiveRow,
  type ProgramMemberRatesRow,
  type ProgramOfBrandRef,
  type ProgramRestore,
  type ProgramSourceRow,
  type ProgramTermsRow,
  type StoredBrandRouteRow,
  type LiveBrandRow,
  type StoredProgramRow,
  type WholeBrandRow,
} from './brand-routes.port';
import { PostgresBrandRoutesAdapter } from './brand-routes.postgres.adapter';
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

/**
 * A written offer as a plain row: its `toObject()` (#6464 Part 10). A row
 * that is plain already (a unit spec's model stand-in) passes unchanged.
 * `BrandService` turned the document into this same object before it
 * answered (`projectIntegrationMutationResponse`), so the attach answers the
 * same body.
 */
function plainRow<T>(document: unknown): T {
  const candidate = document as { toObject?: () => unknown };
  return (
    typeof candidate.toObject === 'function' ? candidate.toObject() : document
  ) as T;
}

/** The session option the service spread before the move: none without a run. */
function sessionOption(tx: TransactionToken | null) {
  return tx ? { session: mongoSessionOf(tx) } : {};
}

/**
 * `BrandRoutesPort` on MongoDB (#6464 Parts 8 to 13). Each method sends the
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
 * #6464 Part 10 adds the attach's calls, each as `attachIntegrationInSession`
 * and the Involve helpers of `involve-duplicate.ts` sent it:
 *
 * - the live brand is `brandModel.findOne({ _id, disabled: false })
 *   [.session(session)].lean()`;
 * - the manual program is `offerModel.create([program], { session? })`,
 *   answered as its `toObject()`;
 * - the managed candidate is `offerModel.findOne({ _id, source })
 *   [.session(session)].lean()`;
 * - the claim is `offerModel.findOneAndUpdate({ _id, source, sync_mode:
 *   { $ne: 'manual' }, partner_availability: { $ne: 'unavailable' }, $or:
 *   [{ brand_id: { $exists: false } }, { brand_id: null }, { brand_id }],
 *   cashback_allowed?: null }, { $set }, { returnDocument: 'after',
 *   runValidators: true, session? })`, awaited without `.exec()` and
 *   answered as its `toObject()`;
 * - the put-back is `offerModel.updateOne({ _id, brand_id, status:
 *   'approved', disabled: false, updatedAt }, { $set?, $unset? })`, with no
 *   options (it runs only without a transaction);
 * - the Involve duplicate read is `offerModel.find(filter)
 *   .select('offer_id brand_id').lean().exec()`, and the hold
 *   `offerModel.find(filter).select('_id').session(session ?? null).lean()
 *   .exec()`, then `offerModel.updateOne({ _id, brand_id: { $in: [null,
 *   brandId] } }, { $set: { updatedAt } }, { session } or undefined)` for
 *   each duplicate. `involve-duplicate.ts` keeps the filter
 *   (`involveDuplicateFilter`) and the decision (`rowsSplitFromDuplicateOf`).
 *
 * #6464 Part 11 adds the Attach helpers' reads, each as the service sent it:
 *
 * - the go-live state is `offerModel.findOne({ _id, brand_id }).select('status
 *   disabled cashback_allowed commission_store product_type
 *   partner_availability source tracking_link').lean()`, outside any run;
 * - the member rates are `offerModel.findOne({ _id, brand_id, source? })
 *   .select('source offer_id commission_store commissions product_type
 *   upsize_special_commission upsize_product_types').lean()`, outside any
 *   run;
 * - the Impact program a pasted link already has is `offerModel.findOne({
 *   brand_id, source: 'impact', $or: [{ tracking_link }, {
 *   provider_external_id }, { offer_id }] })[.session(session)]`, awaited
 *   hydrated (not lean) and answered as its `toObject()`, which is what the
 *   service projected before (`projectIntegrationMutationResponse`), schema
 *   defaults included. The new Impact program is stored through
 *   `createProgram`.
 *
 * #6464 Part 12 adds the Impact CSV bulk import's calls, each as
 * `classifyBulkImpactRows` and `commitBulkImpactAttach` sent it, all
 * outside any run:
 *
 * - the live brands are `brandModel.find({ disabled: false, brand_name:
 *   { $in: names } }).select('_id brand_name default_country shop_slug
 *   shop_visible').lean()`;
 * - their Impact programs are `offerModel.find({ brand_id: { $in: brandIds },
 *   source: 'impact' }).select('_id brand_id tracking_link
 *   provider_external_id offer_id fee_mode').lean()`;
 * - a matched brand's default country is `brandModel.findById(brandId)
 *   .select('default_country').lean()`;
 * - the shop slug check is `brandModel.findOne({ shop_slug: slug, _id:
 *   { $ne: brandId } }).select('_id').lean()`, answered as a boolean;
 * - the commission write is `offerModel.findOneAndUpdate({ _id, brand_id,
 *   source: 'impact', fee_mode? }, { $set }, { returnDocument: 'before',
 *   runValidators: true }).lean()`, where `fee_mode` is `{ $ne: 'manual' }`
 *   for the pinned write and `'manual'` for its partner-only retry.
 *
 * #6464 Part 13 adds the integration save's calls, each as
 * `updateIntegration` sent it, all outside any run:
 *
 * - the brand is `brandModel.findById(brandId).lean()`, read whole;
 * - the program's source (read for an AccessTrade link only) is
 *   `offerModel.findOne({ _id, brand_id }).select('source').lean()`;
 * - the program's terms before the save are `offerModel.findOne({ _id,
 *   brand_id }).select('source offer_id max_cap commission_store currency
 *   cap_currency upsize_max_cap').lean()`, so each value stays as stored;
 * - the save is `offerModel.findOneAndUpdate({ _id, brand_id }, { $set },
 *   { returnDocument: 'after', runValidators: true })`, awaited without
 *   `.exec()`, hydrated (not lean) and answered as its `toObject()`, which
 *   is what `projectIntegrationMutationResponse` and the member-rate flag
 *   turned the document into before the move.
 *
 * `session` is in the options (or `.session()` is chained) only when a
 * token is given, as the service spread `...(session ? { session } : {})`
 * and chained `if (session) query = query.session(session)`; the hold's
 * read chains `.session(null)` without one, as the helper did. A store
 * error is not caught.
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

  async findLiveBrand(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<LiveBrandRow | null> {
    let brandQuery = this.brandModel.findOne({ _id: brandId, disabled: false });
    if (tx) brandQuery = brandQuery.session(mongoSessionOf(tx));
    return (await brandQuery.lean()) as LiveBrandRow | null;
  }

  async createProgram(
    program: NewProgramRow,
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow> {
    const created = await this.offerModel.create([program], sessionOption(tx));
    return plainRow<StoredProgramRow>(created[0]);
  }

  async findProgramOfSource(
    programId: Types.ObjectId,
    source: Offer['source'],
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow | null> {
    const safeProgramId = requireObjectIdValue(programId, 'program id');
    const safeSource =
      source === null || source === undefined
        ? source
        : requirePlainString(source, 'source');
    let candidateQuery = this.offerModel.findOne({
      _id: safeProgramId,
      source: safeSource as Offer['source'],
    });
    if (tx) candidateQuery = candidateQuery.session(mongoSessionOf(tx));
    return (await candidateQuery.lean()) as StoredProgramRow | null;
  }

  async claimProgram(
    claim: ProgramClaim,
    set: Record<string, unknown>,
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow | null> {
    const safeProgramId = requireObjectIdValue(claim.programId, 'program id');
    const safeBrandId = requireObjectIdValue(claim.brandId, 'brand id');
    const safeSource =
      claim.source === null || claim.source === undefined
        ? claim.source
        : requirePlainString(claim.source, 'source');
    const safeSet = sanitizeMongoRecord(set, 'claim update');
    const updated = await this.offerModel.findOneAndUpdate(
      {
        _id: safeProgramId,
        source: safeSource as Offer['source'],
        sync_mode: { $ne: 'manual' },
        partner_availability: { $ne: 'unavailable' },
        $or: [
          { brand_id: { $exists: false } },
          { brand_id: null },
          { brand_id: safeBrandId },
        ],
        ...(claim.onlyWithoutCashbackAnswer ? { cashback_allowed: null } : {}),
      },
      { $set: safeSet },
      {
        returnDocument: 'after',
        runValidators: true,
        ...sessionOption(tx),
      },
    );
    return updated ? plainRow<StoredProgramRow>(updated) : null;
  }

  async restoreClaimedProgram(
    programId: Types.ObjectId,
    brandId: Types.ObjectId,
    claimedUpdatedAt: unknown,
    restore: ProgramRestore,
  ): Promise<boolean> {
    const $unset: Record<string, 1> = {};
    for (const field of restore.unset) $unset[field] = 1;
    const back = await this.offerModel.updateOne(
      {
        _id: programId,
        brand_id: brandId,
        status: 'approved',
        disabled: false,
        updatedAt: claimedUpdatedAt,
      } as never,
      {
        ...(Object.keys(restore.set).length ? { $set: restore.set } : {}),
        ...(Object.keys($unset).length ? { $unset } : {}),
      },
    );
    return back.matchedCount === 1;
  }

  async programsSplitFromInvolveDuplicate(
    rows: readonly InvolveRow[],
    brandId: Types.ObjectId,
  ): Promise<Set<string>> {
    const filter = involveDuplicateFilter(rows);
    if (!filter) return new Set();
    const duplicates = (await this.offerModel
      .find(filter as never)
      .select('offer_id brand_id')
      .lean()
      .exec()) as unknown as InvolveDuplicateRead[];
    return rowsSplitFromDuplicateOf(rows, duplicates, brandId);
  }

  async holdInvolveDuplicates(
    rows: readonly InvolveRow[],
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const filter = involveDuplicateFilter(rows);
    if (!filter) return true;
    const session = tx ? mongoSessionOf(tx) : null;
    const duplicates = (await this.offerModel
      .find(filter as never)
      .select('_id')
      .session(session)
      .lean()
      .exec()) as unknown as Array<{ _id: Types.ObjectId }>;
    for (const duplicate of duplicates) {
      const res = await this.offerModel.updateOne(
        { _id: duplicate._id, brand_id: { $in: [null, brandId] } } as never,
        { $set: { updatedAt: new Date() } },
        session ? { session } : undefined,
      );
      if (res.matchedCount !== 1) return false;
    }
    return true;
  }

  async findProgramGoLiveState(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
  ): Promise<ProgramGoLiveRow | null> {
    return (await this.offerModel
      .findOne({ _id: programId, brand_id: brandId })
      .select(
        'status disabled cashback_allowed commission_store product_type partner_availability source tracking_link',
      )
      .lean()) as ProgramGoLiveRow | null;
  }

  async findProgramMemberRates(
    ref: ProgramOfBrandRef,
  ): Promise<ProgramMemberRatesRow | null> {
    return (await this.offerModel
      .findOne({
        _id: ref.programId,
        brand_id: ref.brandId,
        ...(ref.source !== undefined ? { source: ref.source } : {}),
      })
      .select(
        'source offer_id commission_store commissions product_type upsize_special_commission upsize_product_types',
      )
      .lean()) as ProgramMemberRatesRow | null;
  }

  async findImpactProgramForLink(
    brandId: Types.ObjectId,
    link: ImpactLinkRef,
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow | null> {
    let existingQuery = this.offerModel.findOne({
      brand_id: brandId,
      source: 'impact',
      $or: [
        { tracking_link: link.trackingLink },
        { provider_external_id: String(link.campaignId) },
        { offer_id: link.campaignId },
      ],
    });
    if (tx) existingQuery = existingQuery.session(mongoSessionOf(tx));
    const existing = await existingQuery;
    return existing ? plainRow<StoredProgramRow>(existing) : null;
  }

  async listLiveBrandsNamed(
    names: readonly string[],
  ): Promise<BulkImportBrandRow[]> {
    return (await this.brandModel
      .find({
        disabled: false,
        brand_name: { $in: [...names] },
      })
      .select('_id brand_name default_country shop_slug shop_visible')
      .lean()) as BulkImportBrandRow[];
  }

  async listImpactProgramsOfBrands(
    brandIds: readonly Types.ObjectId[],
  ): Promise<BulkImpactProgramRow[]> {
    return (await this.offerModel
      .find({
        brand_id: { $in: [...brandIds] },
        source: 'impact',
      })
      .select(
        '_id brand_id tracking_link provider_external_id offer_id fee_mode',
      )
      .lean()) as BulkImpactProgramRow[];
  }

  async findBrandDefaultCountry(
    brandId: Types.ObjectId,
  ): Promise<BrandDefaultCountryRow | null> {
    return (await this.brandModel
      .findById(brandId)
      .select('default_country')
      .lean()) as BrandDefaultCountryRow | null;
  }

  async isShopSlugHeldByAnother(
    slug: string,
    brandId: Types.ObjectId,
  ): Promise<boolean> {
    const holder = await this.brandModel
      .findOne({ shop_slug: slug, _id: { $ne: brandId } })
      .select('_id')
      .lean();
    return Boolean(holder);
  }

  async setImpactProgramRates(
    ref: ImpactProgramRatesRef,
    set: Record<string, unknown>,
  ): Promise<StoredProgramRow | null> {
    const filter = {
      _id: ref.programId,
      brand_id: ref.brandId,
      source: 'impact' as const,
    };
    return (await this.offerModel
      .findOneAndUpdate(
        ref.feeMode === 'not-manual'
          ? { ...filter, fee_mode: { $ne: 'manual' } }
          : ref.feeMode === 'manual'
            ? { ...filter, fee_mode: 'manual' }
            : filter,
        { $set: set },
        { returnDocument: 'before', runValidators: true },
      )
      .lean()) as StoredProgramRow | null;
  }

  async findWholeBrand(brandId: Types.ObjectId): Promise<WholeBrandRow | null> {
    return (await this.brandModel
      .findById(brandId)
      .lean()) as WholeBrandRow | null;
  }

  async findProgramSource(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
  ): Promise<ProgramSourceRow | null> {
    return (await this.offerModel
      .findOne({ _id: programId, brand_id: brandId })
      .select('source')
      .lean()) as ProgramSourceRow | null;
  }

  async findProgramTerms(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
  ): Promise<ProgramTermsRow | null> {
    return (await this.offerModel
      .findOne({ _id: programId, brand_id: brandId })
      .select(
        'source offer_id max_cap commission_store currency cap_currency upsize_max_cap',
      )
      .lean()) as ProgramTermsRow | null;
  }

  async setProgramOfBrand(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
    set: Record<string, unknown>,
  ): Promise<StoredProgramRow | null> {
    const updated = await this.offerModel.findOneAndUpdate(
      { _id: programId, brand_id: brandId },
      { $set: set },
      { returnDocument: 'after', runValidators: true },
    );
    return updated ? plainRow<StoredProgramRow>(updated) : null;
  }
}

/**
 * The brand routes port, switching on `DATA_STORE` (`mongo` default,
 * `postgres` fail-closed when `POSTGRES_POOL` is missing).
 */
export const BRAND_ROUTES_PORT_PROVIDER: Provider = {
  provide: BrandRoutesPort,
  useFactory: (
    pool?: Pool | null,
    brandRouteModel?: Model<BrandRoute>,
    brandModel?: Model<Brand>,
    offerModel?: Model<Offer>,
  ): BrandRoutesPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresBrandRoutesAdapter(pool);
    }
    if (!brandRouteModel || !brandModel || !offerModel) {
      throw new Error(
        'BrandRoutesPort requires BrandRoute, Brand, and Offer models on MongoDB.',
      );
    }
    return new MongoBrandRoutesAdapter(brandRouteModel, brandModel, offerModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(BrandRoute.name), optional: true },
    { token: getModelToken(Brand.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
  ],
};
