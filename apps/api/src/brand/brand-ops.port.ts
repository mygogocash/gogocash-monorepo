import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { Offer, OfferDocument } from '../offer/schemas/offer.schema';
import type { UpdateBrandDto } from './dto/update-brand.dto';
import type { AffiliateProductImport } from './schemas/affiliate-product-import.schema';
import type { BrandDocument, BrandSwitchedOff } from './schemas/brand.schema';

export type GroupingMovingOutRow = {
  country?: unknown;
  brand_after?: { brand_name?: unknown } | null;
  links?: Array<{ before_brand_id?: unknown }>;
};

export type ActiveGroupingRow = {
  _id: unknown;
  country?: unknown;
};

/**
 * Store reads and writes owned by `BrandService` beyond `BrandReadPort`,
 * `BrandWritePort`, `BrandRoutesPort`, `BrandCountriesPort`, and
 * `BrandCategoryListPort` (Wave 4D-2).
 */
export abstract class BrandOpsPort {
  abstract readManualFeeFlagPercent(): Promise<number | undefined>;
  abstract readManualFeeFlagBeforeForIntegration(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null>;

  abstract hasBrandTermsHistory(): boolean;
  abstract createBrandTermsVersion(
    record: Record<string, unknown>,
  ): Promise<void>;

  abstract findIntegrationOfBrand(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
  ): Promise<Offer | null>;

  abstract updateManagedIntegrationSyncOutcome(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    patch: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<OfferDocument | null>;

  abstract listProductImports(
    brandId: Types.ObjectId,
    status?: 'pending_review' | 'approved' | 'rejected',
  ): Promise<AffiliateProductImport[]>;

  abstract findUnlinkedIntegrationCandidates(input: {
    source?: string;
    search?: string;
  }): Promise<Array<Record<string, unknown>>>;

  abstract upsertStagedProductImport(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    externalProductId: string,
    setFields: Record<string, unknown>,
  ): Promise<AffiliateProductImport | null>;

  abstract findProductImportForReview(
    brandId: Types.ObjectId,
    importId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<AffiliateProductImport | null>;

  abstract rejectProductImport(
    brandId: Types.ObjectId,
    importId: Types.ObjectId,
    patch: {
      rejection_reason?: string;
      reviewed_by?: string;
      reviewed_at: Date;
    },
    tx?: TransactionToken,
  ): Promise<AffiliateProductImport | null>;

  abstract existsCatalogProductForBrand(
    brandId: Types.ObjectId,
    catalogProductId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean>;

  abstract approveProductImport(
    brandId: Types.ObjectId,
    importId: Types.ObjectId,
    patch: {
      approved_catalog_product_id: Types.ObjectId;
      reviewed_by?: string;
      reviewed_at: Date;
    },
    tx?: TransactionToken,
  ): Promise<AffiliateProductImport | null>;

  abstract findBrandLeanById(
    brandId: Types.ObjectId,
    projection?: string,
    tx?: TransactionToken,
  ): Promise<Record<string, unknown> | null>;

  abstract updateBrandById(
    brandId: Types.ObjectId,
    patch: Partial<UpdateBrandDto>,
    tx?: TransactionToken,
  ): Promise<BrandDocument | null>;

  abstract mirrorBrandFieldsToOffers(
    brandId: Types.ObjectId,
    patch: Partial<Offer>,
    tx?: TransactionToken,
  ): Promise<void>;

  abstract disableBrandLegacy(
    brandId: Types.ObjectId,
  ): Promise<{ _id: Types.ObjectId } | null>;

  abstract disableBrandInTx(
    brandId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<{ _id: Types.ObjectId } | null>;

  abstract disableBrandOffers(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<void>;

  abstract findLiveBrandOfferIds(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<Types.ObjectId[]>;

  abstract claimBrandSwitchOff(
    brandId: Types.ObjectId,
    record: BrandSwitchedOff,
    tx?: TransactionToken,
  ): Promise<Record<string, unknown> | null>;

  abstract disableBrandOffersByIds(
    brandId: Types.ObjectId,
    offerIds: readonly Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<void>;

  abstract findRestorableBrandOfferIds(
    brandId: Types.ObjectId,
    offerIds: readonly Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<Types.ObjectId[]>;

  abstract enableBrandOffersByIds(
    brandId: Types.ObjectId,
    offerIds: readonly Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<void>;

  abstract clearBrandSwitchOff(
    brandId: Types.ObjectId,
    switchedOffAt: Date,
    tx?: TransactionToken,
  ): Promise<Record<string, unknown> | null>;

  abstract findAppliedGroupingsMovingOut(
    brandId: Types.ObjectId,
  ): Promise<GroupingMovingOutRow[]>;

  abstract countBrandOffers(
    brandId: Types.ObjectId,
    options?: { liveOnly?: boolean },
    tx?: TransactionToken,
  ): Promise<number>;

  abstract findAppliedGroupingsOnBrand(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<ActiveGroupingRow[]>;
}
