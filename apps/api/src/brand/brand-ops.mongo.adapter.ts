import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model, QueryFilter, Types } from 'mongoose';
import type { Pool } from 'pg';

import { BrandGrouping } from 'src/admin/brand-grouping/brand-grouping.schema';
import {
  mongoCaseInsensitiveRegex,
  mongoSetUpdate,
  requireObjectIdValue,
  requireOneOf,
  requirePlainString,
  sanitizeMongoRecord,
} from 'src/common/mongo-query';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { CatalogProduct } from '../catalog/schemas/catalog-product.schema';
import {
  manualFeeFlagBefore,
  manualFeeFlagPercent,
} from '../offer/program-fee-mode';
import { Offer, type OfferDocument } from '../offer/schemas/offer.schema';
import { BrandTermsVersion } from '../withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import { PostgresBrandOpsAdapter } from './brand-ops.postgres.adapter';
import {
  type ActiveGroupingRow,
  BrandOpsPort,
  type GroupingMovingOutRow,
} from './brand-ops.port';
import type { UpdateBrandDto } from './dto/update-brand.dto';
import {
  AffiliateProductImport,
  type AffiliateProductImportDocument,
} from './schemas/affiliate-product-import.schema';
import {
  Brand,
  type BrandDocument,
  type BrandSwitchedOff,
} from './schemas/brand.schema';

const MANAGED_SOURCES = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
] as const;

/**
 * MongoDB implementation of `BrandOpsPort`: holds the remaining Mongoose
 * models used by `BrandService` (`Brand`, `Offer`, `AffiliateProductImport`,
 * `CatalogProduct`, `FeeRate`, `BrandGrouping`, and optional `BrandTermsVersion`).
 */
@Injectable()
export class MongoBrandOpsAdapter extends BrandOpsPort {
  constructor(
    @InjectModel(Brand.name) private readonly brandModel: Model<BrandDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(AffiliateProductImport.name)
    private readonly productImportModel: Model<AffiliateProductImportDocument>,
    @InjectModel(CatalogProduct.name)
    private readonly catalogProductModel: Model<CatalogProduct>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
    @InjectModel(BrandGrouping.name)
    private readonly brandGroupingModel: Model<BrandGrouping>,
    @Optional()
    @InjectModel(BrandTermsVersion.name)
    private readonly brandTermsVersionModel?: Model<BrandTermsVersion>,
  ) {
    super();
  }

  private sessionOf(tx?: TransactionToken): ClientSession | undefined {
    return tx ? mongoSessionOf(tx) : undefined;
  }

  readManualFeeFlagPercent(): Promise<number | undefined> {
    return manualFeeFlagPercent(this.feeRateModel);
  }

  readManualFeeFlagBeforeForIntegration(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null> {
    return manualFeeFlagBefore(
      this.offerModel,
      { _id: integrationId, brand_id: brandId, sync_mode: 'managed' },
      feePercent,
    );
  }

  hasBrandTermsHistory(): boolean {
    return Boolean(this.brandTermsVersionModel);
  }

  async createBrandTermsVersion(
    record: Record<string, unknown>,
  ): Promise<void> {
    if (!this.brandTermsVersionModel) return;
    await this.brandTermsVersionModel.create([record]);
  }

  findIntegrationOfBrand(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
  ): Promise<Offer | null> {
    return this.offerModel
      .findOne({ _id: integrationId, brand_id: brandId })
      .lean() as Promise<Offer | null>;
  }

  updateManagedIntegrationSyncOutcome(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    patch: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<OfferDocument | null> {
    const session = this.sessionOf(tx);
    return this.offerModel.findOneAndUpdate(
      { _id: integrationId, brand_id: brandId, sync_mode: 'managed' },
      { $set: patch },
      {
        returnDocument: 'after',
        runValidators: true,
        ...(session ? { session } : {}),
      },
    ) as Promise<OfferDocument | null>;
  }

  listProductImports(
    brandId: Types.ObjectId,
    status?: 'pending_review' | 'approved' | 'rejected',
  ): Promise<AffiliateProductImport[]> {
    const safeBrandId = requireObjectIdValue(brandId, 'brand id');
    const safeStatus =
      status !== undefined
        ? requireOneOf(
            requirePlainString(status, 'status'),
            ['pending_review', 'approved', 'rejected'] as const,
            'status',
          )
        : undefined;
    return this.productImportModel
      .find({
        brand_id: safeBrandId,
        ...(safeStatus ? { status: safeStatus } : {}),
      })
      .sort({ updatedAt: -1 })
      .lean() as Promise<AffiliateProductImport[]>;
  }

  async findUnlinkedIntegrationCandidates(input: {
    source?: string;
    search?: string;
  }): Promise<Array<Record<string, unknown>>> {
    const safeSource =
      input.source !== undefined
        ? requireOneOf(
            requirePlainString(input.source, 'source'),
            MANAGED_SOURCES,
            'source',
          )
        : undefined;
    const safeSearch =
      input.search !== undefined
        ? requirePlainString(input.search, 'search')
        : undefined;
    const filter: QueryFilter<Offer> = {
      $and: [{ $or: [{ brand_id: { $exists: false } }, { brand_id: null }] }],
      source: safeSource ? safeSource : { $in: [...MANAGED_SOURCES] },
      sync_mode: { $ne: 'manual' },
      status: 'pending_review',
      partner_availability: { $ne: 'unavailable' },
    };
    if (safeSearch?.trim()) {
      const matcher = mongoCaseInsensitiveRegex(safeSearch);
      const numericId = Number(safeSearch.trim());
      const searchOr: QueryFilter<Offer>[] = [
        { partner_display_name: matcher },
        { offer_name: matcher },
        { offer_name_display: matcher },
        { provider_external_id: matcher },
        { countries: matcher },
      ];
      if (Number.isFinite(numericId)) {
        searchOr.push({ offer_id: numericId }, { merchant_id: numericId });
      }
      filter.$and!.push({ $or: searchOr });
    }
    return (await this.offerModel
      .find(filter)
      .select(
        '_id source offer_id merchant_id provider_external_id partner_display_name offer_name offer_name_display countries preview_url partner_availability partner_last_synced_at status disabled cashback_allowed commission_store product_type',
      )
      .sort({ partner_display_name: 1, offer_name: 1, _id: 1 })
      .limit(500)
      .lean()) as unknown as Array<Record<string, unknown>>;
  }

  async upsertStagedProductImport(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    externalProductId: string,
    setFields: Record<string, unknown>,
  ): Promise<AffiliateProductImport | null> {
    const safeBrandId = requireObjectIdValue(brandId, 'brand id');
    const safeIntegrationId = requireObjectIdValue(
      integrationId,
      'integration id',
    );
    const safeExternalProductId = requirePlainString(
      externalProductId,
      'external_product_id',
    );
    const safeSet = sanitizeMongoRecord(setFields, 'product import fields');
    return (await this.productImportModel
      .findOneAndUpdate(
        {
          brand_id: safeBrandId,
          integration_id: safeIntegrationId,
          external_product_id: safeExternalProductId,
        },
        {
          $set: safeSet,
          $setOnInsert: {
            brand_id: safeBrandId,
            integration_id: safeIntegrationId,
            external_product_id: safeExternalProductId,
            status: 'pending_review',
          },
        },
        { upsert: true, returnDocument: 'after', runValidators: true },
      )
      .lean()) as AffiliateProductImport | null;
  }

  async findProductImportForReview(
    brandId: Types.ObjectId,
    importId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<AffiliateProductImport | null> {
    const session = this.sessionOf(tx);
    let query = this.productImportModel.findOne({
      _id: importId,
      brand_id: brandId,
    });
    if (session) query = query.session(session);
    return (await query.lean()) as AffiliateProductImport | null;
  }

  rejectProductImport(
    brandId: Types.ObjectId,
    importId: Types.ObjectId,
    patch: {
      rejection_reason?: string;
      reviewed_by?: string;
      reviewed_at: Date;
    },
    tx?: TransactionToken,
  ): Promise<AffiliateProductImport | null> {
    const session = this.sessionOf(tx);
    return this.productImportModel.findOneAndUpdate(
      { _id: importId, brand_id: brandId, status: 'pending_review' },
      {
        $set: {
          status: 'rejected',
          rejection_reason: patch.rejection_reason,
          reviewed_by: patch.reviewed_by,
          reviewed_at: patch.reviewed_at,
        },
      },
      { returnDocument: 'after', ...(session ? { session } : {}) },
    ) as Promise<AffiliateProductImport | null>;
  }

  async existsCatalogProductForBrand(
    brandId: Types.ObjectId,
    catalogProductId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean> {
    const session = this.sessionOf(tx);
    let query = this.catalogProductModel.findOne({
      _id: catalogProductId,
      brand_id: brandId,
    });
    if (session) query = query.session(session);
    const product = await query.lean();
    return Boolean(product);
  }

  approveProductImport(
    brandId: Types.ObjectId,
    importId: Types.ObjectId,
    patch: {
      approved_catalog_product_id: Types.ObjectId;
      reviewed_by?: string;
      reviewed_at: Date;
    },
    tx?: TransactionToken,
  ): Promise<AffiliateProductImport | null> {
    const session = this.sessionOf(tx);
    return this.productImportModel.findOneAndUpdate(
      { _id: importId, brand_id: brandId, status: 'pending_review' },
      {
        $set: {
          status: 'approved',
          approved_catalog_product_id: patch.approved_catalog_product_id,
          reviewed_by: patch.reviewed_by,
          reviewed_at: patch.reviewed_at,
        },
        $unset: { rejection_reason: 1 },
      },
      { returnDocument: 'after', ...(session ? { session } : {}) },
    ) as Promise<AffiliateProductImport | null>;
  }

  async findBrandLeanById(
    brandId: Types.ObjectId,
    projection?: string,
    tx?: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    const session = this.sessionOf(tx);
    const options = session ? { session } : undefined;
    const query =
      projection !== undefined
        ? this.brandModel.findById(brandId, projection, options)
        : options
          ? this.brandModel.findById(brandId, undefined, options)
          : this.brandModel.findById(brandId);
    return (await query.lean()) as unknown as Record<string, unknown> | null;
  }

  updateBrandById(
    brandId: Types.ObjectId,
    patch: Partial<UpdateBrandDto>,
    tx?: TransactionToken,
  ): Promise<BrandDocument | null> {
    const session = this.sessionOf(tx);
    return this.brandModel.findByIdAndUpdate(brandId, mongoSetUpdate(patch), {
      returnDocument: 'after',
      runValidators: true,
      ...(session ? { session } : {}),
    }) as Promise<BrandDocument | null>;
  }

  async mirrorBrandFieldsToOffers(
    brandId: Types.ObjectId,
    patch: Partial<Offer>,
    tx?: TransactionToken,
  ): Promise<void> {
    const session = this.sessionOf(tx);
    await this.offerModel.updateMany(
      { brand_id: brandId },
      { $set: patch },
      ...(session ? [{ session }] : []),
    );
  }

  async disableBrandLegacy(
    brandId: Types.ObjectId,
  ): Promise<{ _id: Types.ObjectId } | null> {
    const brand = await this.brandModel.findById(brandId);
    if (!brand) return null;
    brand.disabled = true;
    brand.switched_off = undefined;
    await brand.save();
    return { _id: brand._id as Types.ObjectId };
  }

  async disableBrandInTx(
    brandId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<{ _id: Types.ObjectId } | null> {
    const session = this.sessionOf(tx);
    const brand = await this.brandModel.findByIdAndUpdate(
      brandId,
      { $set: { disabled: true }, $unset: { switched_off: 1 } },
      { returnDocument: 'after', ...(session ? { session } : {}) },
    );
    return brand ? { _id: brand._id as Types.ObjectId } : null;
  }

  async disableBrandOffers(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<void> {
    const session = this.sessionOf(tx);
    await this.offerModel.updateMany(
      { brand_id: brandId },
      { $set: { disabled: true } },
      ...(session ? [{ session }] : []),
    );
  }

  async findLiveBrandOfferIds(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<Types.ObjectId[]> {
    const session = this.sessionOf(tx);
    const options = session ? { session } : {};
    const live = (await this.offerModel
      .find({ brand_id: brandId, disabled: { $ne: true } }, '_id', options)
      .lean()) as unknown as Array<{ _id: Types.ObjectId }>;
    return (live ?? []).map((row) => row._id);
  }

  async claimBrandSwitchOff(
    brandId: Types.ObjectId,
    record: BrandSwitchedOff,
    tx?: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    const session = this.sessionOf(tx);
    const options = session ? { session } : {};
    return (await this.brandModel
      .findOneAndUpdate(
        {
          _id: brandId,
          disabled: { $ne: true },
          switched_off: { $exists: false },
        },
        { $set: { disabled: true, switched_off: record } },
        { returnDocument: 'after', ...options },
      )
      .lean()) as unknown as Record<string, unknown> | null;
  }

  async disableBrandOffersByIds(
    brandId: Types.ObjectId,
    offerIds: readonly Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<void> {
    const session = this.sessionOf(tx);
    const options = session ? { session } : {};
    await this.offerModel.updateMany(
      {
        _id: { $in: offerIds },
        brand_id: brandId,
        disabled: { $ne: true },
      },
      { $set: { disabled: true } },
      options,
    );
  }

  async findRestorableBrandOfferIds(
    brandId: Types.ObjectId,
    offerIds: readonly Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<Types.ObjectId[]> {
    const session = this.sessionOf(tx);
    const options = session ? { session } : {};
    const restorable = (await this.offerModel
      .find(
        { _id: { $in: offerIds }, brand_id: brandId, disabled: true },
        '_id',
        options,
      )
      .lean()) as unknown as Array<{ _id: Types.ObjectId }>;
    return (restorable ?? []).map((row) => row._id);
  }

  async enableBrandOffersByIds(
    brandId: Types.ObjectId,
    offerIds: readonly Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<void> {
    const session = this.sessionOf(tx);
    const options = session ? { session } : {};
    await this.offerModel.updateMany(
      { _id: { $in: offerIds }, brand_id: brandId, disabled: true },
      { $set: { disabled: false } },
      options,
    );
  }

  async clearBrandSwitchOff(
    brandId: Types.ObjectId,
    switchedOffAt: Date,
    tx?: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    const session = this.sessionOf(tx);
    const options = session ? { session } : {};
    return (await this.brandModel
      .findOneAndUpdate(
        { _id: brandId, 'switched_off.at': switchedOffAt },
        { $set: { disabled: false }, $unset: { switched_off: 1 } },
        { returnDocument: 'after', ...options },
      )
      .lean()) as unknown as Record<string, unknown> | null;
  }

  async findAppliedGroupingsMovingOut(
    brandId: Types.ObjectId,
  ): Promise<GroupingMovingOutRow[]> {
    return ((await this.brandGroupingModel
      .find(
        { status: 'applied', 'links.before_brand_id': brandId },
        '_id country brand_after links',
      )
      .sort({ applied_at: -1 })
      .limit(20)
      .lean()) ?? []) as unknown as GroupingMovingOutRow[];
  }

  countBrandOffers(
    brandId: Types.ObjectId,
    options?: { liveOnly?: boolean },
    tx?: TransactionToken,
  ): Promise<number> {
    const session = this.sessionOf(tx);
    const queryOptions = session ? { session } : {};
    const filter = options?.liveOnly
      ? { brand_id: brandId, disabled: { $ne: true } }
      : { brand_id: brandId };
    return this.offerModel.countDocuments(filter, queryOptions);
  }

  async findAppliedGroupingsOnBrand(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<ActiveGroupingRow[]> {
    const session = this.sessionOf(tx);
    const options = session ? { session } : {};
    const groupings = (await this.brandGroupingModel
      .find({ brand_id: brandId, status: 'applied' }, '_id country', options)
      .sort({ applied_at: -1 })
      .limit(20)
      .lean()) as Array<{ _id: unknown; country?: unknown }> | null;
    return (groupings ?? []).map((row) => ({
      _id: String(row._id),
      country: typeof row.country === 'string' ? row.country : '',
    }));
  }
}

/**
 * Provider for `BrandOpsPort` in `BrandModule`, switching on `DATA_STORE`
 * (`mongo` default, `postgres` fail-closed when `POSTGRES_POOL` is missing).
 */
export const BRAND_OPS_PORT_PROVIDER: Provider = {
  provide: BrandOpsPort,
  useFactory: (
    pool?: Pool | null,
    brandModel?: Model<BrandDocument>,
    offerModel?: Model<OfferDocument>,
    productImportModel?: Model<AffiliateProductImportDocument>,
    catalogProductModel?: Model<CatalogProduct>,
    feeRateModel?: Model<FeeRate>,
    brandGroupingModel?: Model<BrandGrouping>,
    brandTermsVersionModel?: Model<BrandTermsVersion>,
  ): BrandOpsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresBrandOpsAdapter(pool);
    }
    if (
      !brandModel ||
      !offerModel ||
      !productImportModel ||
      !catalogProductModel ||
      !feeRateModel ||
      !brandGroupingModel
    ) {
      throw new Error(
        'BrandOpsPort requires Brand, Offer, AffiliateProductImport, CatalogProduct, FeeRate, and BrandGrouping models on MongoDB.',
      );
    }
    return new MongoBrandOpsAdapter(
      brandModel,
      offerModel,
      productImportModel,
      catalogProductModel,
      feeRateModel,
      brandGroupingModel,
      brandTermsVersionModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Brand.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(AffiliateProductImport.name), optional: true },
    { token: getModelToken(CatalogProduct.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
    { token: getModelToken(BrandGrouping.name), optional: true },
    { token: getModelToken(BrandTermsVersion.name), optional: true },
  ],
};
