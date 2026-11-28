import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, QueryFilter, Model, Types } from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import {
  requireObjectId,
  mongoSetUpdate,
  mongoCaseInsensitiveRegex,
} from 'src/common/mongo-query';
import {
  countriesToIso2Tokens,
  countryEligibilityClause,
  countryIsoInTokens,
  splitCountryList,
} from 'src/utils/country';
import {
  Brand,
  BrandDocument,
  type BrandSwitchedOff,
} from './schemas/brand.schema';
import { Offer, OfferDocument } from '../offer/schemas/offer.schema';
import {
  ACTIVE_OFFER_FILTER,
  isActiveOffer,
} from '../offer/active-offer-filter';
import {
  assertCashbackAllowedAnswered,
  cashbackAllowedAnswerToSave,
} from '../offer/cashback-allowed';
import {
  assertMemberRateForGoLive,
  hasMemberRate,
  memberRateCheck,
  resolveMemberRateFeePercent,
} from '../offer/member-rate-rule';
import {
  enforceMemberRateCeiling,
  memberRateRefuseMode,
  type MemberRateRefuseMode,
  type MemberRateSavePath,
} from '../offer/member-rate-refusal';
import {
  flagManualMemberRateAfterPartnerSync,
  isProgramManualFeeEnabled,
  manualFeeFlagBefore,
  manualFeeFlagPercent,
} from '../offer/program-fee-mode';
import { ProgrammeRulesService } from '../programme-rules/programme-rules.service';
import { BrandRoute, BrandRouteDocument } from './schemas/brand-route.schema';
import {
  AffiliateProductImport,
  AffiliateProductImportDocument,
} from './schemas/affiliate-product-import.schema';
import { CatalogProduct } from '../catalog/schemas/catalog-product.schema';
import { CatalogService } from '../catalog/catalog.service';
import type { CreateCatalogProductDto } from '../catalog/dto/catalog.dto';
import { CreateBrandDto } from './dto/create-brand.dto';
import { UpdateBrandDto } from './dto/update-brand.dto';
import { ListBrandsDto } from './dto/list-brands.dto';
import {
  CreateAffiliateIntegrationDto,
  UpdateAffiliateIntegrationDto,
  UpsertBrandRouteDto,
} from './dto/affiliate-integration.dto';
import {
  ReviewAffiliateProductImportDto,
  StageAffiliateProductImportDto,
} from './dto/affiliate-product-import.dto';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import {
  PolicyMediaWriteService,
  policyMediaWritePayloadHash,
  type PolicyMediaWriteAssets,
} from 'src/policy/policy-media-write.service';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { assertSafeTrackingLink } from '../offer/safe-tracking-link';
import { assertMaxCapNotNegative } from '../offer/negative-max-cap';
import {
  projectBrandPresentation,
  projectIntegrationWithBrandPresentation,
} from './brand-presentation';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { BrandGrouping } from 'src/admin/brand-grouping/brand-grouping.schema';
import {
  involveDuplicateFilter,
  rowsSplitFromDuplicates,
  type InvolveRow,
} from 'src/admin/brand-grouping/involve-duplicate';
import {
  AFFILIATE_COMMERCIAL_SYNC_FIELDS,
  buildManagedAffiliateRefreshPatch,
  type ManagedAffiliateSource,
} from 'src/affiliate/affiliate-commercial-sync';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { PARTNER_HIDDEN_CLEARED } from 'src/affiliate/catalogue-visibility';
import {
  accesstradeLinkRefused,
  assertGoLiveLinkCarriesMemberTag,
} from 'src/affiliate/member-tag';
import { isAccesstradeTrackingLink } from 'src/affiliate/tracking-link-authority';
import {
  isValidImpactTrackingLink,
  parseImpactClickPath,
} from 'src/impact/impact-tracking-link';
import type { BulkAttachTrackingDto } from './dto/bulk-attach-tracking.dto';
import {
  buildBulkCommissionPatch,
  parseBulkCommissionIntent,
  resolveBulkFeePercent,
  type BulkCommissionIntent,
} from './bulk-attach-commission';
import {
  lookupStemFromBrand,
  brandSlugConflictMessage,
  brandSlugTakenFilter,
  normalizeBrandSlugInput,
  shopSlugConflictMessage,
  shopSlugTakenFilter,
  slugifyBrandName,
} from './brand-slug';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import { BrandTermsVersion } from '../withdraw/schemas/brand-terms-version.schema';
import { capCurrencyGuardMode } from 'src/affiliate/cap-currency-guard';
import {
  capCurrencySavePatch,
  type StoredCaps,
} from 'src/offer/program-cap-currency-save';
import { offerTermsVersionRecord } from '../withdraw/brand-terms-versions';
import {
  HQ_ACCESS,
  activityGeoMetadata,
  assertBrandMutable,
  assertBrandReadable,
  ADMIN_GEO_OUT_OF_SCOPE,
  ADMIN_GEO_WORLDWIDE_COVER_REFUSED,
  assertCanMutateGlobal,
  assertInScope,
  brandIsReadable,
  brandMediaEditRights,
  clampRequestedCountry,
  countrySetInClause,
  isHqCountrySet,
  offerIsReadable,
  tokensFromOffer,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { pickPublicOfferDetail } from 'src/offer/public-offer-fields';
import { toPublicBrand, type PublicBrand } from './public-brand';
import { BrandCategoryResolver } from './brand-category-resolver';
import {
  ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH,
  ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE,
  type AdminV2BrandSwitchedOff,
  type AdminV2BrandSwitchRequest,
  type AdminV2BrandSwitchResponse,
} from '@gogocash/contracts';

/**
 * `GET /brand/resolve/:slug` is unauthenticated, so its variant passes the
 * same public-field allowlist as `GET /offer/:id` — the raw Offer carries
 * admin identities, competitor rates, partner sync errors and the raw partner
 * links (#3130).
 */
function publicVariant(brand: BrandLean, variant: VariantLean): VariantLean {
  return pickPublicOfferDetail(
    projectIntegrationWithBrandPresentation(brand, variant),
  ) as VariantLean;
}

/**
 * Plain-object shapes used by the controller. Kept explicit so the
 * inferred Mongoose return types don't leak through public APIs.
 */
interface BrandLean extends Brand {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
}
export interface VariantLean extends Offer {
  _id: Types.ObjectId;
}
export interface BrandRouteLean extends BrandRoute {
  _id: Types.ObjectId;
}
export type BrandMediaFiles = {
  logo?: Express.Multer.File[];
  logo_circle?: Express.Multer.File[];
  banner?: Express.Multer.File[];
};
export interface BrandWithVariants extends Omit<BrandLean, 'switched_off'> {
  /** #3981: while the brand is switched off; never the program ids. */
  switched_off?: AdminV2BrandSwitchedOff;
  variants: VariantLean[];
  routes?: BrandRouteLean[];
}
export interface BrandListResponse {
  data: BrandWithVariants[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}
export interface BrandResolveResponse {
  /** Public allowlist only: this route needs no login (see public-brand.ts). */
  brand: PublicBrand;
  variant: VariantLean;
}

/** Authenticated administrator responsible for a money-path mutation. */
export type BrandMutationActor = {
  id: string;
  label: string;
};

export type AffiliateIntegrationSyncResponse = {
  integration_id: string;
  source: ManagedAffiliateSource;
  partner_availability: 'unknown' | 'available' | 'unavailable';
  partner_last_synced_at: Date;
  partner_last_sync_state: 'succeeded' | 'failed';
  partner_last_sync_error: string | null;
  commercial_fields_updated: string[];
};

export type BulkAttachTrackingRowStatus =
  | 'matched'
  | 'unmatched'
  | 'already-has-link'
  | 'commission-update'
  | 'invalid_link'
  | 'invalid_commission'
  | 'slug_blocked_visible'
  | 'slug_conflict';

export type BulkAttachTrackingPreviewRow = {
  row_index: number;
  brand_name: string;
  campaign_id: number;
  tracking_link: string;
  match_confidence?: string;
  status: BulkAttachTrackingRowStatus;
  brand_id?: string;
  existing_integration_id?: string;
  reason?: string;
  current_shop_slug?: string;
  proposed_shop_slug?: string;
  shop_visible?: boolean;
  will_attach_tracking?: boolean;
  will_update_slug?: boolean;
  will_update_commission?: boolean;
  commission_type?: 'percent' | 'flat';
  proposed_commission_store?: number;
  proposed_commissions?: Array<{ Commission: string }>;
  /** CSV max_rate — preview metadata only; not written into Offer.commissions. */
  proposed_max_rate?: number;
  /** Present for flat rows — admin must set commission_store by hand. */
  commission_note?: 'flat – manual';
  fee_percent?: number;
  /**
   * #4969: with PROGRAM_MANUAL_FEE_ENABLED=1, the program is Manual, so the
   * re-run writes the partner rate only and keeps the typed member rate (no
   * `proposed_commission_store`).
   */
  member_rate_kept?: true;
};

export type BulkAttachTrackingPreviewResponse = {
  matched: BulkAttachTrackingPreviewRow[];
  unmatched: BulkAttachTrackingPreviewRow[];
  already_has_link: BulkAttachTrackingPreviewRow[];
  /** Already-attached Impact link; CSV only updates commission (no re-attach). */
  commission_update: BulkAttachTrackingPreviewRow[];
  invalid: BulkAttachTrackingPreviewRow[];
  slug_blocked_visible: BulkAttachTrackingPreviewRow[];
  slug_conflict: BulkAttachTrackingPreviewRow[];
  summary: {
    total: number;
    matched: number;
    unmatched: number;
    already_has_link: number;
    commission_update: number;
    invalid: number;
    slug_blocked_visible: number;
    slug_conflict: number;
    slug_updates: number;
  };
};

export type BulkAttachTrackingCommitResponse = {
  preview: BulkAttachTrackingPreviewResponse;
  attached: Array<{
    brand_id: string;
    brand_name: string;
    integration_id: string;
    campaign_id: number;
    tracking_link: string;
  }>;
  slug_updated: Array<{
    brand_id: string;
    brand_name: string;
    previous_shop_slug?: string;
    shop_slug: string;
  }>;
  commission_updated: Array<{
    brand_id: string;
    brand_name: string;
    integration_id: string;
    commission_type: 'percent' | 'flat';
    commission_store?: number;
    commissions: Array<{ Commission: string }>;
    note?: 'flat – manual';
    /** #4969: a Manual program kept its typed member rate. */
    member_rate_kept?: true;
  }>;
  /**
   * Rows that did not get a write this commit. Excludes `slug_blocked_visible`
   * rows that still attached tracking (those appear only under `attached`).
   */
  skipped: BulkAttachTrackingPreviewRow[];
  /** Per-row failures that did not abort the rest of the batch. */
  errors: Array<{
    row_index: number;
    brand_id?: string;
    brand_name: string;
    reason: string;
  }>;
};

/** @see slugifyBrandName — kebab-case URL slug for brand_slug / shop_slug. */
function slugifyBrand(name: string): string {
  return slugifyBrandName(name);
}

function normalizedCountries(value: string[] | undefined): string[] {
  const countries = [
    ...new Set((value ?? []).map((country) => country.trim())),
  ].filter(Boolean);
  if (countries.length === 0) {
    throw new BadRequestException(
      'At least one country route is required for an affiliate integration.',
    );
  }
  return countries;
}

/** Legacy Offer rows store a comma-separated country list. `splitCountryList`
 * protects every comma-containing country label while converting that list to
 * routes — it is the single splitter shared with the `countries_iso` write
 * path, so the two representations can no longer disagree (#1910). */
function legacyRouteCountries(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return [...new Set(splitCountryList(value))];
}

/**
 * #1891 switch — shared post-flip matcher for in-memory document sets: does
 * the document's canonical country token set (its dual-written
 * `countries_iso`, or a tokenised route country) intersect the requested
 * market's `$in` tokens? Variant resolution and the list filter stay on one
 * matcher so the two paths cannot disagree.
 */
function countryTokensMatch(
  documentTokens: readonly string[] | null | undefined,
  requestedTokens: readonly string[] | null,
): boolean {
  if (!requestedTokens) {
    return false;
  }
  return (documentTokens ?? []).some((token) =>
    requestedTokens.includes(token),
  );
}

const LEGACY_ROUTE_PRIORITY = 1000;
const BRAND_AFFILIATE_INDEXES_READY_ENV = 'BRAND_AFFILIATE_INDEXES_READY';

/**
 * Whether affiliate integrations, routes and product imports may be written:
 * only once the audited index migration ran and the variable is exactly
 * `true`. Also read by the admin feature-status view (#2886).
 */
export function isBrandAffiliateRoutingEnabled(): boolean {
  return process.env[BRAND_AFFILIATE_INDEXES_READY_ENV] === 'true';
}
const MANAGED_AFFILIATE_SOURCES = new Set<ManagedAffiliateSource>([
  'involve',
  'optimise',
  'accesstrade',
]);

function managedAffiliateSource(value: unknown): ManagedAffiliateSource | null {
  return typeof value === 'string' &&
    MANAGED_AFFILIATE_SOURCES.has(value as ManagedAffiliateSource)
    ? (value as ManagedAffiliateSource)
    : null;
}

function manualIntegrationNumericId(ownerId: Types.ObjectId): number {
  // Twelve hex chars are below Number.MAX_SAFE_INTEGER and collision-resistant
  // because the Mongo ObjectId is generated once for this integration.
  return Number.parseInt(ownerId.toHexString().slice(0, 12), 16);
}

function sameObjectId(left: unknown, right: unknown): boolean {
  return String(left) === String(right);
}

function uploadedFileIdentity(file: Express.Multer.File | undefined) {
  if (!file) return null;
  return {
    original_name: String(file.originalname ?? ''),
    content_type: String(file.mimetype ?? ''),
    size: Number.isFinite(file.size) ? file.size : null,
    ...(Buffer.isBuffer(file.buffer)
      ? { sha256: createHash('sha256').update(file.buffer).digest('hex') }
      : {}),
  };
}

/** Brand media is command-owned R2 state, never a caller-supplied URL. */
function assertNoDirectBrandMedia(dto: {
  logo?: unknown;
  logo_circle?: unknown;
  banner?: unknown;
}): void {
  if (
    dto.logo !== undefined ||
    dto.logo_circle !== undefined ||
    dto.banner !== undefined
  ) {
    throw new BadRequestException(
      'Brand media must be uploaded through the R2 media endpoint; direct media URLs are not accepted.',
    );
  }
}

/** "Changed the brand logo and cover" — what a media save replaced. */
function brandMediaSummary(changed: {
  logo: boolean;
  logoCircle: boolean;
  cover: boolean;
}): string {
  const parts = [
    ...(changed.logo ? ['logo'] : []),
    ...(changed.logoCircle ? ['round logo'] : []),
    ...(changed.cover ? ['cover'] : []),
  ];
  const listed =
    parts.length > 1
      ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
      : parts[0];
  return `Changed the brand ${listed}`;
}

/**
 * Mutation queries return hydrated Mongoose documents, whereas the public
 * presentation projector deliberately operates on plain JSON-shaped records.
 * Keep all Brand API responses behind the same R2-origin boundary as reads.
 */
function projectBrandMutationResponse(brand: Brand | BrandDocument): Brand {
  const candidate = brand as Brand & { toObject?: () => Brand };
  return projectBrandPresentation(
    typeof candidate.toObject === 'function' ? candidate.toObject() : candidate,
  );
}

/**
 * Integration mutations retain the Offer-shaped compatibility contract, but
 * visible media must always be projected from the canonical Brand just like
 * customer/admin read endpoints.
 */
function projectIntegrationMutationResponse(
  brand: Brand,
  integration: Offer | OfferDocument,
): VariantLean {
  const candidate = integration as Offer & { toObject?: () => Offer };
  return projectIntegrationWithBrandPresentation(
    brand,
    typeof candidate.toObject === 'function' ? candidate.toObject() : candidate,
  ) as VariantLean;
}

@Injectable()
export class BrandService {
  constructor(
    @InjectModel(Brand.name) private readonly brandModel: Model<BrandDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(BrandRoute.name)
    private readonly brandRouteModel: Model<BrandRouteDocument>,
    @InjectModel(AffiliateProductImport.name)
    private readonly productImportModel: Model<AffiliateProductImportDocument>,
    @InjectModel(CatalogProduct.name)
    private readonly catalogProductModel: Model<CatalogProduct>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
    private readonly catalogService: CatalogService,
    private readonly categoryIntegrity: CategoryIntegrityService,
    private readonly mediaRegistry: PolicyMediaAssetRegistryService,
    private readonly policyMediaWrite: PolicyMediaWriteService,
    private readonly adminActivity: AdminActivityService,
    private readonly affiliateProviders: AffiliateProviderRegistry,
    @InjectModel(BrandGrouping.name)
    private readonly brandGroupingModel: Model<BrandGrouping>,
    // #3130 slice D: going live needs the programme's rules record.
    private readonly programmeRules: ProgrammeRulesService,
    // #3106: the brand-terms history a Max cap or member rate save appends to.
    // Optional so specs that build the service without it keep working;
    // production registers it in BrandModule.
    @Optional()
    @InjectModel(BrandTermsVersion.name)
    private readonly brandTermsVersionModel?: Model<BrandTermsVersion>,
    // #4365: brand writes take categories from the category list. Without a
    // provider (specs), a write that needs the list fails closed (503).
    @Optional()
    private readonly categoryResolver: BrandCategoryResolver = new BrandCategoryResolver(),
  ) {}

  /** Fee Structure `system` % with the same 30% fallback as admin offer forms. */
  private async loadBulkPlatformFeePercent(): Promise<number> {
    const fee = await this.feeRateModel.findOne().select('system').lean();
    return resolveBulkFeePercent(fee?.system);
  }

  /**
   * #3112 S4: Fee Structure's `system` percent for the member-rate rule, with
   * the 30% fallback (members get 70%).
   */
  private async loadMemberRateFeePercent(): Promise<number> {
    const fee = await this.feeRateModel.findOne().select('system').lean();
    return resolveMemberRateFeePercent(fee?.system);
  }

  private assertBrandCreateAccess(
    dto: Pick<CreateBrandDto, 'is_global' | 'default_country'>,
    access: AdminGeoAccess,
  ): void {
    if (dto.is_global) assertCanMutateGlobal(access);
    if (dto.default_country) {
      assertInScope([dto.default_country], access.countrySet);
    }
  }

  private async assertExistingBrandMutable(
    id: string,
    access: AdminGeoAccess,
  ): Promise<void> {
    if (isHqCountrySet(access.countrySet)) return;
    const brandId = requireObjectId(id, 'brand id');
    const brand = await this.brandModel.findById(brandId).lean();
    if (!brand) throw new NotFoundException('Brand not found.');
    const variants = await this.offerModel
      .find({ brand_id: brand._id })
      .select('countries_iso countries')
      .lean();
    assertBrandMutable({
      isGlobal: brand.is_global,
      defaultCountry: brand.default_country,
      variantTokens: variants.flatMap((variant) => tokensFromOffer(variant)),
      access,
    });
  }

  /**
   * Brand-wide media (#2876): a country team may replace the logo of a
   * worldwide brand sold in its country, but not the cover.
   */
  private async assertExistingBrandMediaMutable(
    id: string,
    access: AdminGeoAccess,
    changes: { cover: boolean },
  ): Promise<void> {
    if (isHqCountrySet(access.countrySet)) return;
    const brandId = requireObjectId(id, 'brand id');
    const brand = await this.brandModel.findById(brandId).lean();
    if (!brand) throw new NotFoundException('Brand not found.');
    const variants = await this.offerModel
      .find({ brand_id: brand._id })
      .select('countries_iso countries')
      .lean();
    const rights = brandMediaEditRights({
      isGlobal: brand.is_global,
      defaultCountry: brand.default_country,
      variantTokens: variants.flatMap((variant) => tokensFromOffer(variant)),
      access,
    });
    if (!rights.logo) throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    if (changes.cover && !rights.cover) {
      throw new ForbiddenException(ADMIN_GEO_WORLDWIDE_COVER_REFUSED);
    }
  }

  private requireMutationActor(actor: BrandMutationActor): BrandMutationActor {
    const id = actor?.id?.trim();
    if (!id) {
      throw new BadRequestException(
        'An authenticated administrator is required for this mutation.',
      );
    }
    return { id, label: actor.label?.trim() || id };
  }

  private integrationActivity(
    actor: BrandMutationActor,
    action: string,
    integrationId: unknown,
    brandId: unknown,
    summary: string,
    metadata: Record<string, unknown> = {},
  ) {
    return {
      actor_type: 'admin' as const,
      actor_id: actor.id,
      actor_label: actor.label,
      action,
      entity_type: 'affiliate_integration',
      entity_id: String(integrationId),
      summary,
      metadata: { brand_id: String(brandId), ...metadata },
    };
  }

  /**
   * The route/product indexes are applied by an explicit, audited migration.
   * Do not let a newly deployed binary create fallback routes against a
   * half-migrated production index catalogue.
   */
  private assertBrandAffiliateIndexesReady(): void {
    if (!isBrandAffiliateRoutingEnabled()) {
      throw new ServiceUnavailableException(
        'Brand affiliate routing is not enabled. Complete the index migration and set BRAND_AFFILIATE_INDEXES_READY=true.',
      );
    }
  }

  /** Empty / whitespace → undefined (leave unset). Non-empty → kebab slug. */
  private normalizedOptionalShopSlug(
    value: string | undefined | null,
  ): string | undefined {
    if (value === undefined || value === null) return undefined;
    const normalized = normalizeBrandSlugInput(value);
    return normalized || undefined;
  }

  /**
   * Fail closed when brand_slug or shop_slug would collide. Checks all brands
   * (including disabled) so preview and commit cannot disagree. Pass only the
   * fields being written; omit undefined to skip that check.
   *
   * Concurrent writers are also blocked by the sparse unique indexes on
   * `brand_slug` and `shop_slug` in `brand.schema.ts`.
   */
  private async assertSlugAvailability(
    brandSlug: string | undefined,
    shopSlug: string | undefined,
    excludeBrandId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    if (brandSlug) {
      let query = this.brandModel.findOne(
        brandSlugTakenFilter(brandSlug, excludeBrandId),
      );
      if (session) query = query.session(session);
      const existing = await query.lean();
      if (existing) {
        throw new ConflictException(brandSlugConflictMessage(brandSlug));
      }
    }
    if (shopSlug) {
      let query = this.brandModel.findOne(
        shopSlugTakenFilter(shopSlug, excludeBrandId),
      );
      if (session) query = query.session(session);
      const existing = await query.lean();
      if (existing) {
        throw new ConflictException(shopSlugConflictMessage(shopSlug));
      }
    }
  }

  /** Create a new parent brand. Auto-generates `brand_slug` if omitted. */
  async create(
    dto: CreateBrandDto,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: BrandMutationActor,
  ): Promise<BrandDocument> {
    this.assertBrandCreateAccess(dto, access);
    assertNoDirectBrandMedia(dto);
    const slug = (dto.brand_slug || slugifyBrand(dto.brand_name)).trim();
    if (!slug) {
      throw new BadRequestException(
        'Could not derive a brand_slug from the supplied name; pass `brand_slug` explicitly.',
      );
    }
    const shopSlug = this.normalizedOptionalShopSlug(dto.shop_slug);
    if (dto.is_global && !dto.default_country) {
      throw new BadRequestException(
        'Global brands must specify a `default_country` so customers without a dedicated variant can be routed to it.',
      );
    }
    const categories = await this.categoryResolver.resolveForWrite(
      dto.categories,
    );
    const createPayload = {
      ...dto,
      brand_slug: slug,
      ...(shopSlug !== undefined ? { shop_slug: shopSlug } : {}),
      ...(categories !== undefined ? { categories } : {}),
    };
    const created = await this.categoryIntegrity.withNormalWrite({
      legacy: async () => {
        await this.assertSlugAvailability(slug, shopSlug);
        return this.brandModel.create(createPayload);
      },
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation(async (session) => {
          await this.assertSlugAvailability(slug, shopSlug, undefined, session);
          for (const url of new Set(
            [dto.logo, dto.logo_circle, dto.banner].filter(
              (value): value is string =>
                typeof value === 'string' && Boolean(value.trim()),
            ),
          )) {
            await this.mediaRegistry.touchAttachInSession(url, session);
          }
          const created = await this.brandModel.create([createPayload], {
            session,
          });
          return created[0]!;
        }),
    });
    await this.recordBrandWriteActivity(
      actor,
      'brand.created',
      created,
      access,
      'Created brand',
    );
    return created;
  }

  /**
   * Brand-first multipart creation. Uploaded assets are written to the GoGo
   * media origin and stored with durable ownership proofs on the Brand itself.
   */
  async createWithMedia(
    dto: CreateBrandDto,
    files: BrandMediaFiles = {},
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: BrandMutationActor,
  ): Promise<BrandDocument> {
    this.assertBrandCreateAccess(dto, access);
    assertNoDirectBrandMedia(dto);
    const logoFile = files.logo?.[0];
    const logoCircleFile = files.logo_circle?.[0];
    const bannerFile = files.banner?.[0];
    if (!logoFile && !logoCircleFile && !bannerFile) {
      return this.create(dto, access, actor);
    }

    const slug = (dto.brand_slug || slugifyBrand(dto.brand_name)).trim();
    if (!slug) {
      throw new BadRequestException(
        'Could not derive a brand_slug from the supplied name; pass `brand_slug` explicitly.',
      );
    }
    const shopSlug = this.normalizedOptionalShopSlug(dto.shop_slug);
    if (dto.is_global && !dto.default_country) {
      throw new BadRequestException(
        'Global brands must specify a `default_country` so customers without a dedicated variant can be routed to it.',
      );
    }
    const categories = await this.categoryResolver.resolveForWrite(
      dto.categories,
    );
    const ownerId = new Types.ObjectId();
    const requestKey = `brand-create:${ownerId.toHexString()}:${randomUUID()}`;
    const uploads = [
      ...(logoFile
        ? [{ role: 'logo', file: logoFile, folder: MEDIA_FOLDER.BRANDS }]
        : []),
      ...(logoCircleFile
        ? [
            {
              role: 'logo_circle',
              file: logoCircleFile,
              folder: MEDIA_FOLDER.BRANDS,
            },
          ]
        : []),
      ...(bannerFile
        ? [
            {
              role: 'banner',
              file: bannerFile,
              folder: MEDIA_FOLDER.BRAND_BANNERS,
            },
          ]
        : []),
    ];
    const created = await this.policyMediaWrite.execute({
      requestKey,
      payloadHash: policyMediaWritePayloadHash({
        request_key: requestKey,
        brand_name: dto.brand_name,
        brand_slug: slug,
        default_country: dto.default_country ?? null,
        categories: categories ?? [],
        uploads: {
          logo: uploadedFileIdentity(logoFile),
          logo_circle: uploadedFileIdentity(logoCircleFile),
          banner: uploadedFileIdentity(bannerFile),
        },
      }),
      ownerType: 'brand',
      ownerId,
      operation: 'brand-create',
      uploads,
      commit: async (assets: PolicyMediaWriteAssets, session) => {
        await this.assertSlugAvailability(slug, shopSlug, undefined, session);
        const created = await this.brandModel.create(
          [
            {
              ...dto,
              _id: ownerId,
              brand_slug: slug,
              ...(shopSlug !== undefined ? { shop_slug: shopSlug } : {}),
              ...(categories !== undefined ? { categories } : {}),
              ...(assets.logo
                ? { logo: assets.logo.url, logo_asset: assets.logo }
                : {}),
              ...(assets.logo_circle
                ? {
                    logo_circle: assets.logo_circle.url,
                    logo_circle_asset: assets.logo_circle,
                  }
                : {}),
              ...(assets.banner
                ? { banner: assets.banner.url, banner_asset: assets.banner }
                : {}),
            } as unknown as Brand,
          ],
          { session },
        );
        return created[0]!;
      },
      readCommittedOwner: () =>
        this.brandModel.findById(ownerId).read('primary').exec(),
    });
    await this.recordBrandWriteActivity(
      actor,
      'brand.created',
      created,
      access,
      'Created brand',
    );
    return created;
  }

  /** R2-only media replacement for an existing Brand. */
  async updateMedia(
    id: string,
    files: BrandMediaFiles = {},
    idempotencyKey?: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: BrandMutationActor,
  ): Promise<Brand> {
    const logoFile = files.logo?.[0];
    const logoCircleFile = files.logo_circle?.[0];
    const bannerFile = files.banner?.[0];
    await this.assertExistingBrandMediaMutable(id, access, {
      cover: Boolean(bannerFile),
    });
    const brandId = requireObjectId(id, 'brand id');
    if (!logoFile && !logoCircleFile && !bannerFile) {
      throw new BadRequestException(
        'At least one Brand media file is required.',
      );
    }
    const requestKey = idempotencyKey?.trim()
      ? `brand-media:${brandId.toHexString()}:${idempotencyKey.trim()}`
      : `brand-media:${brandId.toHexString()}:${randomUUID()}`;
    const uploads = [
      ...(logoFile
        ? [{ role: 'logo', file: logoFile, folder: MEDIA_FOLDER.BRANDS }]
        : []),
      ...(logoCircleFile
        ? [
            {
              role: 'logo_circle',
              file: logoCircleFile,
              folder: MEDIA_FOLDER.BRANDS,
            },
          ]
        : []),
      ...(bannerFile
        ? [
            {
              role: 'banner',
              file: bannerFile,
              folder: MEDIA_FOLDER.BRAND_BANNERS,
            },
          ]
        : []),
    ];
    const updated = await this.policyMediaWrite.execute({
      requestKey,
      payloadHash: policyMediaWritePayloadHash({
        request_key: requestKey,
        brand_id: String(brandId),
        uploads: {
          logo: uploadedFileIdentity(logoFile),
          logo_circle: uploadedFileIdentity(logoCircleFile),
          banner: uploadedFileIdentity(bannerFile),
        },
      }),
      ownerType: 'brand',
      ownerId: brandId,
      operation: 'brand-update',
      uploads,
      commit: async (assets: PolicyMediaWriteAssets, session) => {
        const updated = await this.brandModel.findByIdAndUpdate(
          brandId,
          {
            $set: {
              ...(assets.logo
                ? { logo: assets.logo.url, logo_asset: assets.logo }
                : {}),
              ...(assets.logo_circle
                ? {
                    logo_circle: assets.logo_circle.url,
                    logo_circle_asset: assets.logo_circle,
                  }
                : {}),
              ...(assets.banner
                ? { banner: assets.banner.url, banner_asset: assets.banner }
                : {}),
            },
          },
          { returnDocument: 'after', runValidators: true, session },
        );
        if (!updated) throw new NotFoundException('Brand not found.');
        return updated;
      },
      readCommittedOwner: () =>
        this.brandModel.findById(brandId).read('primary').exec(),
    });
    await this.recordBrandWriteActivity(
      actor,
      'brand.media.updated',
      updated as Brand & { _id?: unknown },
      access,
      brandMediaSummary({
        logo: Boolean(logoFile),
        logoCircle: Boolean(logoCircleFile),
        cover: Boolean(bannerFile),
      }),
    );
    return projectBrandMutationResponse(updated as BrandDocument);
  }

  /**
   * Paginated brand list with each brand's country variants (offer rows) embedded.
   * The admin grouped table calls this once and renders both layers without extra queries.
   */
  async list(
    dto: ListBrandsDto,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<BrandListResponse> {
    const page = dto.page ?? 1;
    const limit = Math.min(dto.limit ?? 20, 200);
    const filter: QueryFilter<Brand> = { disabled: false };
    if (dto.search) {
      filter.brand_name = mongoCaseInsensitiveRegex(dto.search);
    }
    if (dto.is_global === 'true') filter.is_global = true;
    if (dto.is_global === 'false') filter.is_global = false;

    const withoutOfferFilter =
      dto.without_offer === 'true'
        ? true
        : dto.without_offer === 'false'
          ? false
          : null;

    // Brand parents with no Offer never appear on the /brands offer table.
    // `without_offer=true` surfaces Create-Brand-only / draft-shop parents so
    // ops can attach tracking links without inventing a second catalog.
    let brandIdsWithOffers: Types.ObjectId[] | null = null;
    if (withoutOfferFilter !== null) {
      brandIdsWithOffers = (await this.offerModel.distinct('brand_id', {
        brand_id: { $exists: true, $ne: null },
      })) as Types.ObjectId[];
      if (withoutOfferFilter === true) {
        filter._id = { $nin: brandIdsWithOffers };
      } else if (brandIdsWithOffers.length === 0) {
        return { data: [], page, limit, total: 0, totalPages: 1 };
      } else {
        filter._id = { $in: brandIdsWithOffers };
      }
    }

    const countryClamp = clampRequestedCountry(dto.country, access.countrySet);
    if (countryClamp.kind === 'empty') {
      return { data: [], page, limit, total: 0, totalPages: 1 };
    }
    if (!isHqCountrySet(access.countrySet) && access.countrySet.length === 0) {
      return { data: [], page, limit, total: 0, totalPages: 1 };
    }
    const listCountry =
      countryClamp.kind === 'value' ? countryClamp.value : undefined;

    // Resolve country eligibility before pagination. Filtering only the rows on
    // a fetched Brand page makes total/page counts lie when matches land later.
    // #1891 switch — the indexed `countries_iso` $in (canonical iso2 plus the
    // International/Global wildcards) replaces the unindexable `countries`
    // regex.
    // Offer-less parents have no variants: country filter uses Brand.default_country.
    const variantCountryTokens = countryIsoInTokens(listCountry);
    const countryClause = countryEligibilityClause(listCountry);
    if (withoutOfferFilter === true) {
      if (listCountry) {
        filter.default_country = listCountry;
      }
    } else if (countryClause) {
      // Both arms, never `countries_iso` alone. This `distinct` runs against
      // the SAME offers collection, so an un-backfilled catalogue yields an
      // empty id list and the early return below reports `total: 0` for every
      // brand in the market — see `countryEligibilityClause`.
      const eligibleBrandIds = await this.offerModel.distinct(
        'brand_id',
        countryClause,
      );
      if (eligibleBrandIds.length === 0) {
        return { data: [], page, limit, total: 0, totalPages: 1 };
      }
      if (withoutOfferFilter === false && brandIdsWithOffers) {
        const withOfferSet = new Set(brandIdsWithOffers.map(String));
        const intersection = eligibleBrandIds.filter((id) =>
          withOfferSet.has(String(id)),
        );
        if (intersection.length === 0) {
          return { data: [], page, limit, total: 0, totalPages: 1 };
        }
        filter._id = { $in: intersection };
      } else {
        filter._id = { $in: eligibleBrandIds };
      }
    } else if (!isHqCountrySet(access.countrySet)) {
      const scopeClause = countrySetInClause(access.countrySet);
      const eligibleBrandIds = scopeClause
        ? await this.offerModel.distinct('brand_id', scopeClause)
        : [];
      filter.$or = [
        { is_global: true },
        ...(eligibleBrandIds.length > 0
          ? [{ _id: { $in: eligibleBrandIds } }]
          : []),
      ];
    }

    const [brandsRaw, totalAll] = await Promise.all([
      this.brandModel
        .find(filter)
        .sort({ brand_name: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.brandModel.countDocuments(filter),
    ]);

    const ids = brandsRaw.map((b) => b._id);
    const variantFilter: QueryFilter<Offer> = { brand_id: { $in: ids } };
    // Same OR as the eligibility pass above: filtering variants on
    // `countries_iso` alone would drop every variant of an un-backfilled brand,
    // leaving a brand card with no offers behind it.
    if (countryClause) {
      variantFilter.$and = [countryClause];
    }
    const variants = await this.offerModel
      .find(variantFilter)
      .select(
        '_id brand_id offer_name offer_name_display countries currency commission_store disabled tracking_link logo logo_circle banner extra_store',
      )
      .lean();

    const variantsByBrand = new Map<string, Offer[]>();
    for (const v of variants) {
      const key = String(v.brand_id);
      if (!variantsByBrand.has(key)) variantsByBrand.set(key, []);
      variantsByBrand.get(key)!.push(v);
    }

    // The pre-pagination ID filter guarantees this has no empty groups in
    // country mode; retain the guard as protection from concurrent deletes.
    // Offer-less parents intentionally have zero variants — do not drop them.
    // The list never holds a disabled brand, so no row here was deleted
    // after a switch-off.
    const brands: BrandWithVariants[] = brandsRaw
      .map((b) => ({
        ...adminBrandView(projectBrandPresentation(b as BrandLean)),
        variants: (variantsByBrand.get(String(b._id)) ?? []).map((variant) =>
          projectIntegrationWithBrandPresentation(
            b as BrandLean,
            variant as VariantLean,
          ),
        ) as VariantLean[],
      }))
      .filter((b) =>
        withoutOfferFilter === true
          ? true
          : variantCountryTokens
            ? b.variants.length > 0
            : true,
      )
      .map((b) =>
        isHqCountrySet(access.countrySet)
          ? b
          : {
              ...b,
              variants: b.variants.filter((variant) =>
                offerIsReadable(tokensFromOffer(variant), access.countrySet),
              ),
            },
      )
      .filter((b) =>
        brandIsReadable({
          isGlobal: b.is_global,
          defaultCountry: b.default_country,
          variantTokens: b.variants.flatMap((variant) =>
            tokensFromOffer(variant),
          ),
          countrySet: access.countrySet,
        }),
      );

    // Country mode is defined by the APPLIED filter (null for blank/whitespace
    // input), so the zero-variant drop and totals can't diverge from it.
    return {
      data: brands,
      page,
      limit,
      total: totalAll,
      totalPages: Math.max(1, Math.ceil(totalAll / limit)),
    };
  }

  /** Single brand with all variants populated (for the admin edit drawer). */
  async findOne(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<BrandWithVariants> {
    if (!Types.ObjectId.isValid(id))
      throw new BadRequestException('Invalid brand id.');
    const brand = await this.brandModel.findById(id).lean();
    if (!brand) throw new NotFoundException('Brand not found.');
    const [variants, routes] = await Promise.all([
      this.offerModel.find({ brand_id: brand._id }).lean(),
      this.brandRouteModel
        .find({ brand_id: brand._id })
        .sort({ country: 1, priority: 1, createdAt: 1 })
        .lean(),
    ]);
    const variantTokens = variants.flatMap((variant) =>
      tokensFromOffer(variant),
    );
    assertBrandReadable({
      isGlobal: brand.is_global,
      defaultCountry: brand.default_country,
      variantTokens,
      countrySet: access.countrySet,
    });
    const visibleVariants = isHqCountrySet(access.countrySet)
      ? variants
      : variants.filter((variant) =>
          offerIsReadable(tokensFromOffer(variant), access.countrySet),
        );
    const deleted = await this.deletedAfterSwitchOff([brand as SwitchRead]);
    return {
      ...adminBrandView(
        projectBrandPresentation(brand as BrandLean),
        deleted.has(String(brand._id)),
      ),
      variants: visibleVariants.map((variant) =>
        projectIntegrationWithBrandPresentation(
          brand as BrandLean,
          variant as VariantLean,
        ),
      ) as VariantLean[],
      routes: routes as BrandRouteLean[],
    };
  }

  /**
   * Resolve the customer-facing variant for a brand and a given user country.
   * Mirrors the customer-app helper but server-side so deep-links (e.g. `/open/brand/apple`)
   * pick the right variant without a client round-trip. Signed-out route: the
   * variant never carries a raw partner link (#3130); Shop Now mints one.
   */
  async resolveVariant(
    brandSlug: string,
    userCountry: string | null,
  ): Promise<BrandResolveResponse> {
    const rawBrand = await this.brandModel
      .findOne({
        disabled: false,
        $or: [{ brand_slug: brandSlug }, { former_slugs: brandSlug }],
      })
      .lean();
    if (!rawBrand) throw new NotFoundException('Brand not found.');
    const brand = rawBrand as BrandLean;
    if (brand.route_mode === 'route-priority') {
      const variant = await this.resolveRoutedVariant(brand, userCountry);
      return {
        brand: toPublicBrand(brand),
        variant: publicVariant(brand, variant),
      };
    }
    const variants = await this.offerModel
      .find({
        brand_id: brand._id,
        ...ACTIVE_OFFER_FILTER,
      })
      .lean();
    if (variants.length === 0) {
      throw new NotFoundException('Brand has no active variants.');
    }
    // Reproduces lib/offer/offerVisibility.ts pickBrandVariant priority on the
    // server. Variant matching reuses the SAME token set as the list filter so
    // the two paths cannot disagree (#1891): the dual-written `countries_iso`
    // derives comma-containing spellings ("Korea, Republic of") through the
    // shared splitter — the exact drift class the old review find pinned.
    const matches = (v: Offer, tokens: readonly string[]) =>
      countryTokensMatch(v.countries_iso, tokens);

    const brandLean = brand as BrandLean;
    const requestedTokens = countryIsoInTokens(userCountry);
    if (requestedTokens) {
      const variant = variants.find((v) =>
        matches(v as Offer, requestedTokens),
      );
      if (variant) {
        return {
          brand: toPublicBrand(brandLean),
          variant: publicVariant(brandLean, variant as VariantLean),
        };
      }
    }
    const defaultTokens = countryIsoInTokens(brand.default_country);
    if (defaultTokens) {
      const variant = variants.find((v) => matches(v as Offer, defaultTokens));
      if (variant) {
        return {
          brand: toPublicBrand(brandLean),
          variant: publicVariant(brandLean, variant as VariantLean),
        };
      }
    }
    throw new NotFoundException('Brand has no route for this country.');
  }

  /** Route-priority mode intentionally has no arbitrary "first Offer" fallback. */
  private async resolveRoutedVariant(
    brand: BrandLean,
    userCountry: string | null,
  ): Promise<VariantLean> {
    const routes = (await this.brandRouteModel
      .find({ brand_id: brand._id, enabled: true })
      .sort({ priority: 1, createdAt: 1 })
      .lean()) as BrandRouteLean[];
    // brand_routes rows carry one admin-authored country label each — that
    // collection has no derived array — so canonicalise the route country
    // through the same tokenizer the offer writers use (#1891) and intersect
    // it with the requested market's tokens. International/Global routes
    // still match every market, exactly as the old regex fold-in did (#728).
    const requestedTokens = countryIsoInTokens(userCountry);
    const defaultTokens = countryIsoInTokens(brand.default_country);
    const matchingRoutes = (tokens: readonly string[] | null) =>
      tokens
        ? routes.filter((route) =>
            countryTokensMatch(countriesToIso2Tokens(route.country), tokens),
          )
        : [];
    const candidates = [
      ...matchingRoutes(requestedTokens),
      ...matchingRoutes(defaultTokens).filter(
        (route) =>
          !matchingRoutes(requestedTokens).some(
            (requested) => String(requested._id) === String(route._id),
          ),
      ),
    ];
    if (candidates.length === 0) {
      throw new NotFoundException('Brand has no route for this country.');
    }

    const integrations = (await this.offerModel
      .find({
        _id: { $in: candidates.map((route) => route.integration_id) },
        brand_id: brand._id,
        ...ACTIVE_OFFER_FILTER,
      })
      .lean()) as VariantLean[];
    const byId = new Map(integrations.map((row) => [String(row._id), row]));
    for (const route of candidates) {
      const integration = byId.get(String(route.integration_id));
      if (integration) return integration;
    }
    throw new NotFoundException(
      'Brand has no available route for this country.',
    );
  }

  /** Attach a verified managed candidate or create a manual integration. */
  async attachIntegration(
    id: string,
    dto: CreateAffiliateIntegrationDto,
    actor: BrandMutationActor,
  ): Promise<VariantLean> {
    const brandId = requireObjectId(id, 'brand id');
    // #2837: a negative Max cap is refused before any read or write.
    assertMaxCapNotNegative(dto.max_cap, 'Max cap');
    const countries = normalizedCountries(dto.countries);
    const auditActor = this.requireMutationActor(actor);
    this.assertBrandAffiliateIndexesReady();
    const attached = await this.categoryIntegrity.withNormalWrite({
      legacy: async () => {
        const attached = await this.attachIntegrationInSession(
          brandId,
          dto,
          countries,
          undefined,
        );
        await this.adminActivity.append(
          this.integrationActivity(
            auditActor,
            'brand.integration.attached',
            attached.integration._id,
            brandId,
            'Attached affiliate integration to Brand',
            {
              source: attached.integration.source,
              sync_mode: attached.integration.sync_mode,
              // #3112: the "Partner allows cashback" answer this attach saved.
              ...(attached.cashbackAllowedSaved !== undefined
                ? { cashback_allowed: attached.cashbackAllowedSaved }
                : {}),
            },
          ),
        );
        return attached;
      },
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation(async (session) => {
          const attached = await this.attachIntegrationInSession(
            brandId,
            dto,
            countries,
            session,
          );
          await this.adminActivity.appendRequired(
            this.integrationActivity(
              auditActor,
              'brand.integration.attached',
              attached.integration._id,
              brandId,
              'Attached affiliate integration to Brand',
              {
                source: attached.integration.source,
                sync_mode: attached.integration.sync_mode,
                // #3112: the "Partner allows cashback" answer this attach saved.
                ...(attached.cashbackAllowedSaved !== undefined
                  ? { cashback_allowed: attached.cashbackAllowedSaved }
                  : {}),
              },
            ),
            session,
          );
          return attached;
        }),
    });
    return projectIntegrationMutationResponse(
      attached.brand,
      attached.integration,
    );
  }

  /**
   * #5549: holds the candidate's Involve duplicate rows for `brandId` in the
   * caller's write unit; false when a duplicate is held by another brand.
   */
  private async holdInvolveDuplicates(
    candidate: InvolveRow,
    brandId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<boolean> {
    const filter = involveDuplicateFilter([candidate]);
    if (!filter) return true;
    const duplicates = (await this.offerModel
      .find(filter as never)
      .select('_id')
      .session(session ?? null)
      .lean()
      .exec()) as unknown as Array<{ _id: Types.ObjectId }>;
    for (const duplicate of duplicates) {
      const res = await this.offerModel.updateOne(
        { _id: duplicate._id, brand_id: { $in: [null, brandId] } },
        { $set: { updatedAt: new Date() } },
        session ? { session } : undefined,
      );
      if (res.matchedCount !== 1) return false;
    }
    return true;
  }

  private async attachIntegrationInSession(
    brandId: Types.ObjectId,
    dto: CreateAffiliateIntegrationDto,
    countries: string[],
    session?: ClientSession,
  ): Promise<{
    brand: BrandLean;
    integration: OfferDocument;
    /** #3112: the "Partner allows cashback" answer this attach saved. */
    cashbackAllowedSaved?: boolean;
  }> {
    let brandQuery = this.brandModel.findOne({ _id: brandId, disabled: false });
    if (session) brandQuery = brandQuery.session(session);
    const brand = await brandQuery.lean();
    if (!brand) throw new NotFoundException('Brand not found.');

    if (dto.sync_mode === 'manual') {
      if (dto.source === 'impact') {
        return this.attachImpactTrackingLinkInSession(
          brand as BrandLean,
          brandId,
          dto,
          countries,
          session,
        );
      }
      if (dto.source !== 'manual') {
        throw new BadRequestException(
          'A pasted tracking link must remain a manual integration until its provider identity is verified. Select Impact to attach an Impact click URL.',
        );
      }
      if (!dto.tracking_link) {
        throw new BadRequestException(
          'Manual integrations require a tracking_link.',
        );
      }
      const trackingLink = assertSafeTrackingLink(dto.tracking_link);
      // #3808: an AccessTrade link cannot carry the member tag, so refuse it.
      if (isAccesstradeTrackingLink(trackingLink)) {
        throw accesstradeLinkRefused();
      }
      const ownerId = new Types.ObjectId();
      const manualId = manualIntegrationNumericId(ownerId);
      const created = await this.offerModel.create(
        [
          {
            _id: ownerId,
            offer_id: manualId,
            merchant_id: manualId,
            offer_name: `${brand.brand_name} - manual`,
            offer_name_display: brand.brand_name,
            description: brand.description ?? '',
            ...(brand.logo ? { logo: brand.logo } : {}),
            ...(brand.logo_circle ? { logo_circle: brand.logo_circle } : {}),
            ...(brand.banner ? { banner: brand.banner } : {}),
            preview_url: trackingLink,
            currency: dto.currency?.trim().toUpperCase() || 'THB',
            lookup_value: `${lookupStemFromBrand({ brandName: brand.brand_name, brandSlug: brand.brand_slug })}_manual_${manualId}`,
            validation_terms: 0,
            payment_terms: 0,
            datetime_updated: new Date(),
            datetime_created: new Date(),
            marketplace_store_offer: false,
            categories: (brand.categories ?? []).join(', '),
            countries: countries.join(', '),
            countries_iso: countriesToIso2Tokens(countries.join(', ')),
            commissions: [],
            special_commissions: [],
            tracking_link: trackingLink,
            commission_tracking: 'manual',
            tracking_type: 'link',
            directory_page: trackingLink,
            // Paste-attached offers stay hidden until an admin flips Live.
            disabled: true,
            commission_store: dto.commission_store ?? 0,
            max_cap: dto.max_cap ?? 0,
            product_type: [],
            source: 'manual',
            sync_mode: 'manual',
            affiliate_network_id: dto.affiliate_network_id?.trim() || null,
            status: 'pending_review',
            partner_availability: 'available',
            partner_last_sync_state: 'never',
            brand_id: brandId,
            is_global: Boolean(brand.is_global),
            default_country: brand.default_country,
          } as unknown as Offer,
        ],
        session ? { session } : {},
      );
      const integration = created[0]!;
      await this.writeRoutesInSession(
        brandId,
        integration._id,
        countries,
        dto.priority ?? 100,
        dto.route_enabled ?? true,
        session,
        brand.route_mode ?? 'legacy',
      );
      return { brand: brand as BrandLean, integration };
    }

    if (dto.source === 'manual' || !dto.integration_id) {
      throw new BadRequestException(
        'Managed integrations require a discovered non-manual integration_id.',
      );
    }
    const integrationId = requireObjectId(dto.integration_id, 'integration id');
    let candidateQuery = this.offerModel.findOne({
      _id: integrationId,
      source: dto.source,
    });
    if (session) candidateQuery = candidateQuery.session(session);
    const candidate = await candidateQuery.lean();
    if (!candidate) {
      throw new NotFoundException(
        'The selected partner campaign was not discovered for this provider.',
      );
    }
    if (candidate.brand_id && !sameObjectId(candidate.brand_id, brandId)) {
      throw new ConflictException(
        'This affiliate integration is already attached to another Brand.',
      );
    }
    if (candidate.sync_mode === 'manual') {
      throw new ConflictException(
        'A manual integration cannot be converted into a managed provider binding.',
      );
    }
    if (candidate.partner_availability === 'unavailable') {
      throw new BadRequestException(
        'This partner campaign is unavailable and cannot be attached.',
      );
    }
    if (!candidate.brand_id && candidate.status !== 'pending_review') {
      throw new ConflictException(
        'Only a pending partner candidate can be attached to a Brand.',
      );
    }
    const providerExternalId =
      candidate.provider_external_id ?? String(candidate.offer_id ?? '');
    if (!providerExternalId) {
      throw new BadRequestException(
        'The discovered campaign has no verified provider identity.',
      );
    }
    if (!candidate.tracking_link) {
      throw new BadRequestException(
        'The discovered campaign has no verified tracking link.',
      );
    }
    const trackingLink = assertSafeTrackingLink(candidate.tracking_link);
    const previewUrl = candidate.preview_url
      ? assertSafeTrackingLink(candidate.preview_url, 'preview_url')
      : trackingLink;
    // #3112: attaching approves the programme and switches it on, so the
    // admin must have answered "Partner allows cashback" on it first, stored
    // or sent with this attach. A sent answer is saved only while the
    // candidate is unanswered (409 when a different one is stored). A link
    // already live on this brand is not put live again by a re-attach.
    const cashbackAllowed = cashbackAllowedAnswerToSave(
      candidate.cashback_allowed,
      dto.cashback_allowed,
    );
    if (candidate.status !== 'approved' || candidate.disabled === true) {
      // #3808: an AccessTrade link cannot go live on a non-AccessTrade row.
      assertGoLiveLinkCarriesMemberTag(candidate);
      assertCashbackAllowedAnswered(
        cashbackAllowed ?? candidate.cashback_allowed,
      );
      // #3112 S4: and a member rate, or customers see the partner's full
      // rate. The attach writes no rate; set it on the campaign first.
      assertMemberRateForGoLive(candidate);
      // #3130 slice D: and a rules record that allows cashback.
      await this.programmeRules.assertGoLiveAllowed(integrationId);
    }
    // #5549: Involve can store a campaign twice (the synced row and a
    // legacy row with no source). The two are never in two brands: the
    // duplicate must be in no brand or in this one. In a transaction the
    // write holds it, so a grouping or join of it racing this Attach
    // conflicts. Without one (before integrity v2) it is only a check, so
    // the duplicate is checked again after this Attach's write, below.
    if (!(await this.holdInvolveDuplicates(candidate, brandId, session))) {
      throw new ConflictException(
        'Another row of the same Involve campaign is in another Brand, so this one cannot be attached here.',
      );
    }
    const attachSet: Record<string, unknown> = {
      brand_id: brandId,
      sync_mode: 'managed',
      provider_external_id: providerExternalId,
      offer_name: brand.brand_name,
      offer_name_display: brand.brand_name,
      description: brand.description ?? '',
      categories: (brand.categories ?? []).join(', '),
      ...(brand.logo ? { logo: brand.logo } : {}),
      ...(brand.logo_circle ? { logo_circle: brand.logo_circle } : {}),
      ...(brand.banner ? { banner: brand.banner } : {}),
      lookup_value: lookupStemFromBrand({
        brandName: brand.brand_name,
        brandSlug: brand.brand_slug,
      }),
      tracking_link: trackingLink,
      preview_url: previewUrl,
      directory_page: trackingLink,
      status: 'approved',
      disabled: false,
      is_global: Boolean(brand.is_global),
      default_country: brand.default_country,
      countries: countries.join(', '),
      countries_iso: countriesToIso2Tokens(countries.join(', ')),
      ...(cashbackAllowed !== undefined
        ? { cashback_allowed: cashbackAllowed }
        : {}),
    };
    const updated = await this.offerModel.findOneAndUpdate(
      {
        _id: integrationId,
        source: dto.source,
        sync_mode: { $ne: 'manual' },
        partner_availability: { $ne: 'unavailable' },
        $or: [
          { brand_id: { $exists: false } },
          { brand_id: null },
          { brand_id: brandId },
        ],
        // Saving the answer claims only a still-unanswered row (null also
        // matches a missing field), so an answer stored meanwhile wins.
        ...(cashbackAllowed !== undefined ? { cashback_allowed: null } : {}),
      },
      { $set: attachSet },
      {
        returnDocument: 'after',
        runValidators: true,
        ...(session ? { session } : {}),
      },
    );
    if (!updated) {
      throw new ConflictException(
        'The affiliate integration changed ownership, availability or its "Partner allows cashback" answer while it was being attached.',
      );
    }
    if (!session) {
      // #5549 review: without a transaction a grouping or join may have put
      // the duplicate in another brand between the check above and this
      // write (each of them checks after its own write, so one of the two
      // always sees the other). Look again; if so, put this row back as it
      // was read, only while it is still as this Attach left it, and
      // refuse before any route is written.
      const duplicateFilter = involveDuplicateFilter([candidate]);
      const split = rowsSplitFromDuplicates(
        [candidate],
        duplicateFilter
          ? ((await this.offerModel
              .find(duplicateFilter as never)
              .select('offer_id brand_id')
              .lean()
              .exec()) as unknown as Array<{
              offer_id?: unknown;
              brand_id?: unknown;
            }>)
          : [],
        brandId,
      );
      if (split.size > 0) {
        const $set: Record<string, unknown> = {};
        const $unset: Record<string, 1> = {};
        for (const field of Object.keys(attachSet)) {
          const value = (candidate as unknown as Record<string, unknown>)[
            field
          ];
          if (value === undefined || value === null) $unset[field] = 1;
          else $set[field] = value;
        }
        // Only the exact state this Attach left (its `updatedAt`), so a
        // concurrent edit (countries, a partner sync's link) is never
        // reverted; a put-back that finds the row changed leaves it, logged.
        const back = await this.offerModel.updateOne(
          {
            _id: integrationId,
            brand_id: brandId,
            status: 'approved',
            disabled: false,
            updatedAt: (updated as { updatedAt?: unknown }).updatedAt,
          },
          {
            ...(Object.keys($set).length ? { $set } : {}),
            ...(Object.keys($unset).length ? { $unset } : {}),
          },
        );
        if (back.matchedCount !== 1) {
          new Logger('BrandService').warn(
            `Attach put-back matched nothing at attach of offer ${String(integrationId)} to brand ${String(brandId)} (another writer changed it meanwhile); the row is left as that writer left it.`,
          );
        }
        throw new ConflictException(
          'Another row of the same Involve campaign is in another Brand, so this one cannot be attached here.',
        );
      }
    }
    await this.writeRoutesInSession(
      brandId,
      integrationId,
      countries,
      dto.priority ?? 100,
      dto.route_enabled ?? true,
      session,
      brand.route_mode ?? 'legacy',
    );
    return {
      brand: brand as BrandLean,
      integration: updated,
      cashbackAllowedSaved: cashbackAllowed,
    };
  }

  /**
   * #3112: approving a pending or rejected link, or switching an off link on,
   * puts it live, so "Partner allows cashback" must be answered first.
   */
  private async assertIntegrationGoLiveAnswered(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    dto: UpdateAffiliateIntegrationDto,
  ): Promise<void> {
    const current = await this.offerModel
      .findOne({ _id: integrationId, brand_id: brandId })
      .select(
        'status disabled cashback_allowed commission_store product_type partner_availability source tracking_link',
      )
      .lean();
    if (!current)
      throw new NotFoundException('Affiliate integration not found.');
    const approves =
      dto.approved === true &&
      (current.status === 'pending_review' || current.status === 'rejected');
    const switchesOn = dto.enabled === true && current.disabled === true;
    if (approves || switchesOn) {
      assertCashbackAllowedAnswered(current.cashback_allowed);
    }
    // #3112 S4: a link that is live after this write and was not before
    // needs a member rate, stored or sent with it. Approving a link that
    // stays off is not live yet; its switch-on is checked when it happens.
    // #3825: "live" is the serving rule (`isActiveOffer`), so showing a hidden
    // link (partner_availability) is a go-live as well.
    const before = {
      disabled: current.disabled,
      status: current.status,
      partner_availability: current.partner_availability,
      cashback_allowed: current.cashback_allowed,
    };
    const nextDisabled =
      dto.enabled !== undefined ? !dto.enabled : current.disabled === true;
    const nextStatus =
      dto.approved !== undefined
        ? dto.approved
          ? 'approved'
          : 'pending_review'
        : current.status;
    // A sent null is the value null (#3825), not "left out": `??` would read
    // it as the stored value.
    const after = {
      ...before,
      disabled: nextDisabled,
      status: nextStatus,
      partner_availability:
        dto.partner_availability !== undefined
          ? dto.partner_availability
          : current.partner_availability,
    };
    if (isActiveOffer(after) && !isActiveOffer(before)) {
      // #3808: an AccessTrade link cannot go live on a non-AccessTrade row.
      assertGoLiveLinkCarriesMemberTag({
        source: current.source,
        tracking_link:
          dto.tracking_link !== undefined
            ? dto.tracking_link
            : current.tracking_link,
      });
      assertMemberRateForGoLive({
        commission_store:
          dto.commission_store !== undefined
            ? dto.commission_store
            : current.commission_store,
        product_type: current.product_type,
      });
      // #3130 slice D: and a rules record that allows cashback.
      await this.programmeRules.assertGoLiveAllowed(integrationId);
    }
  }

  /**
   * #3112 S4: flags a saved member rate above partner x (1 - fee), cut to 2
   * decimals, in the admin activity log, with the same action as the brand
   * page editor's save. Reads the link as saved. It never blocks: a raise is
   * refused earlier, and only while the #4939 switch is `1`.
   */
  private async flagMemberRateAbovePartner(
    actor: BrandMutationActor,
    saved: unknown,
    brandId: Types.ObjectId,
    feePercent: number,
    /** #4939: the save went through only because the refusal is at `dry-run`. */
    wouldRefuse = false,
  ): Promise<void> {
    const row = (
      saved && typeof (saved as { toObject?: unknown }).toObject === 'function'
        ? (saved as { toObject: () => unknown }).toObject()
        : saved
    ) as Parameters<typeof memberRateCheck>[0] & { _id?: unknown };
    const check = memberRateCheck(row, feePercent);
    if (!check.above_partner) return;
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'offer.member_rate.above_partner',
      entity_type: 'offer',
      entity_id: String(row._id),
      summary: `Saved a member rate above partner x ${check.member_share_percent}% (${check.status})`,
      metadata: {
        brand_id: String(brandId),
        fee_percent: check.fee_percent,
        status: check.status,
        percent_ceiling: check.percent_ceiling,
        amount_ceilings: check.amount_ceilings,
        findings: check.findings
          .filter((finding) => finding.ceiling !== null)
          .map(({ field, member, ceiling }) => ({ field, member, ceiling })),
        ...(wouldRefuse ? { would_refuse: true } : {}),
      },
    });
  }

  /**
   * #4939: the stored rates against the rates a write leaves (the stored row
   * with `patch` applied), by the shared rule, before the write. Throws 409
   * `MEMBER_RATE_ABOVE_PARTNER` at `1`; returns true at `dry-run` when the
   * write would be refused. A missing row is left to the caller's not-found
   * answer.
   */
  private async checkMemberRateCeiling(input: {
    filter: Record<string, unknown>;
    patch: Record<string, unknown>;
    feePercent: number;
    mode: MemberRateRefuseMode;
    offerId: string;
    path: MemberRateSavePath;
  }): Promise<boolean> {
    const stored = await this.offerModel
      .findOne(input.filter)
      .select(
        'source offer_id commission_store commissions product_type upsize_special_commission upsize_product_types',
      )
      .lean();
    if (!stored) return false;
    return enforceMemberRateCeiling({
      mode: input.mode,
      before: stored,
      after: { ...stored, ...input.patch },
      feePercent: input.feePercent,
      offerId: input.offerId,
      path: input.path,
    });
  }

  /**
   * Paste an Impact click URL onto an existing Brand parent. Creates a hidden
   * (`pending_review` + `disabled`) Impact Offer + BrandRoutes. Idempotent on
   * the same brand + tracking_link (or same campaign/program id).
   */
  private async attachImpactTrackingLinkInSession(
    brand: BrandLean,
    brandId: Types.ObjectId,
    dto: CreateAffiliateIntegrationDto,
    countries: string[],
    session?: ClientSession,
  ): Promise<{ brand: BrandLean; integration: OfferDocument }> {
    if (!dto.tracking_link) {
      throw new BadRequestException(
        'Impact integrations require a tracking_link.',
      );
    }
    const trackingLink = assertSafeTrackingLink(dto.tracking_link);
    if (!isValidImpactTrackingLink(trackingLink)) {
      throw new BadRequestException(
        'Tracking link is not a trusted Impact click URL for this account.',
      );
    }
    const clickPath = parseImpactClickPath(trackingLink);
    const campaignId = clickPath?.programId;
    if (!campaignId) {
      throw new BadRequestException(
        'Impact tracking link must include /c/{partnerId}/{adId}/{campaignId}.',
      );
    }

    let existingQuery = this.offerModel.findOne({
      brand_id: brandId,
      source: 'impact',
      $or: [
        { tracking_link: trackingLink },
        { provider_external_id: String(campaignId) },
        { offer_id: campaignId },
      ],
    });
    if (session) existingQuery = existingQuery.session(session);
    const existing = await existingQuery;
    if (existing) {
      return { brand, integration: existing };
    }

    const ownerId = new Types.ObjectId();
    const created = await this.offerModel.create(
      [
        {
          _id: ownerId,
          offer_id: campaignId,
          merchant_id: campaignId,
          provider_external_id: String(campaignId),
          offer_name: brand.brand_name,
          offer_name_display: brand.brand_name,
          partner_display_name: brand.brand_name,
          description: brand.description ?? '',
          ...(brand.logo ? { logo: brand.logo } : {}),
          ...(brand.logo_circle ? { logo_circle: brand.logo_circle } : {}),
          ...(brand.banner ? { banner: brand.banner } : {}),
          preview_url: trackingLink,
          currency: dto.currency?.trim().toUpperCase() || 'USD',
          lookup_value: `${lookupStemFromBrand({ brandName: brand.brand_name, brandSlug: brand.brand_slug })}_impact_${campaignId}`,
          validation_terms: 0,
          payment_terms: 0,
          datetime_updated: new Date(),
          datetime_created: new Date(),
          marketplace_store_offer: false,
          categories: (brand.categories ?? []).join(', '),
          countries: countries.join(', '),
          countries_iso: countriesToIso2Tokens(countries.join(', ')),
          commissions: [],
          special_commissions: [],
          tracking_link: trackingLink,
          commission_tracking: 'impact',
          tracking_type: 'link',
          directory_page: trackingLink,
          disabled: true,
          commission_store: dto.commission_store ?? 0,
          max_cap: dto.max_cap ?? 0,
          product_type: [],
          source: 'impact',
          sync_mode: 'manual',
          affiliate_network_id: 'impact',
          status: 'pending_review',
          partner_availability: 'available',
          partner_last_sync_state: 'never',
          brand_id: brandId,
          is_global: Boolean(brand.is_global),
          default_country: brand.default_country,
        } as unknown as Offer,
      ],
      session ? { session } : {},
    );
    const integration = created[0]!;
    await this.writeRoutesInSession(
      brandId,
      integration._id,
      countries,
      dto.priority ?? 100,
      dto.route_enabled ?? true,
      session,
      brand.route_mode ?? 'legacy',
    );
    return { brand, integration };
  }

  /**
   * Dry-run preview for Impact CSV bulk attach (+ optional shop_slug). Exact
   * brand_name match; classifies each row for tracking and/or slug changes.
   */
  async previewBulkImpactAttach(
    dto: BulkAttachTrackingDto,
  ): Promise<BulkAttachTrackingPreviewResponse> {
    this.assertBrandAffiliateIndexesReady();
    return this.classifyBulkImpactRows(dto);
  }

  /**
   * Commit Impact CSV bulk attach for matched rows. Idempotent on tracking
   * links. Optional `slug` updates `shop_slug` only when allowed — never on
   * Visible shops unless `confirm_visible_slug_overwrite` is true.
   */
  async commitBulkImpactAttach(
    dto: BulkAttachTrackingDto,
    actor: BrandMutationActor,
  ): Promise<BulkAttachTrackingCommitResponse> {
    this.assertBrandAffiliateIndexesReady();
    const auditActor = this.requireMutationActor(actor);
    const preview = await this.classifyBulkImpactRows(dto);
    const attached: BulkAttachTrackingCommitResponse['attached'] = [];
    const slug_updated: BulkAttachTrackingCommitResponse['slug_updated'] = [];
    const commission_updated: BulkAttachTrackingCommitResponse['commission_updated'] =
      [];
    const errors: BulkAttachTrackingCommitResponse['errors'] = [];
    const countriesFallback = (dto.countries ?? [])
      .map((c) => c.trim())
      .filter(Boolean);
    // #4939: behind MEMBER_RATE_CEILING_REFUSE_ENABLED, a row that would raise
    // a member rate above the limit goes to `errors` with its rate unwritten;
    // the other rows go on. The rule's fee is read once, after the preview.
    const memberRateRefuse = memberRateRefuseMode();
    const memberRateFee =
      memberRateRefuse !== 'off'
        ? await this.loadMemberRateFeePercent()
        : undefined;
    // #4969: with PROGRAM_MANUAL_FEE_ENABLED=1 a Manual program keeps the
    // member rate its admin typed; Fee Structure's fee for its flag is read
    // once, and only while the switch is on.
    const keepManualRate = isProgramManualFeeEnabled();
    const manualFeePercent = await manualFeeFlagPercent(this.feeRateModel);

    // Matched (new attach / slug) + commission-update (already-attached) rows.
    // Re-running commission-only never calls attachIntegration again.
    const rowsToWrite = [...preview.matched, ...preview.commission_update];

    for (const row of rowsToWrite) {
      if (!row.brand_id) continue;

      try {
        let integrationId = row.existing_integration_id;

        if (row.will_attach_tracking && row.tracking_link) {
          const brandCountries =
            countriesFallback.length > 0 ? countriesFallback : undefined;
          const brand = await this.brandModel
            .findById(row.brand_id)
            .select('default_country')
            .lean();
          const countries =
            brandCountries && brandCountries.length > 0
              ? brandCountries
              : [brand?.default_country?.trim() || 'Thailand'];
          const result = await this.attachIntegration(
            row.brand_id,
            {
              source: 'impact',
              sync_mode: 'manual',
              tracking_link: row.tracking_link,
              countries,
              priority: dto.priority ?? 100,
              route_enabled: true,
              affiliate_network_id: 'impact',
            },
            auditActor,
          );
          integrationId = String(result._id);
          attached.push({
            brand_id: row.brand_id,
            brand_name: row.brand_name,
            integration_id: integrationId,
            campaign_id: row.campaign_id,
            tracking_link: row.tracking_link,
          });
        }

        if (
          row.will_update_commission &&
          integrationId &&
          row.proposed_commissions &&
          row.commission_type
        ) {
          const patch: Record<string, unknown> = {
            commissions: row.proposed_commissions,
          };
          if (
            row.commission_type === 'percent' &&
            row.proposed_commission_store !== undefined
          ) {
            patch.commission_store = row.proposed_commission_store;
          }
          if (memberRateFee !== undefined && 'commission_store' in patch) {
            await this.checkMemberRateCeiling({
              filter: {
                _id: requireObjectId(integrationId, 'integration id'),
                brand_id: requireObjectId(row.brand_id, 'brand id'),
                source: 'impact',
              },
              patch,
              feePercent: memberRateFee,
              mode: memberRateRefuse,
              offerId: integrationId,
              path: 'bulk-commit',
            });
          }
          const integrationFilter = {
            _id: requireObjectId(integrationId, 'integration id'),
            brand_id: requireObjectId(row.brand_id, 'brand id'),
            source: 'impact' as const,
          };
          // #4969: with PROGRAM_MANUAL_FEE_ENABLED=1 a member rate is written
          // only while the program is still not Manual. One set to Manual
          // since the preview keeps its typed rate and takes the partner rate
          // alone (below), so the import never overwrites a Manual rate.
          const pinned = keepManualRate && 'commission_store' in patch;
          let written = patch;
          // #4554: the write returns the link as it found it, so the terms
          // version below names the values this row replaced, even when
          // another save lands at the same moment. Read raw, as the brand-page
          // save reads its before.
          let replaced = await this.offerModel
            .findOneAndUpdate(
              pinned
                ? { ...integrationFilter, fee_mode: { $ne: 'manual' } }
                : integrationFilter,
              { $set: patch },
              { returnDocument: 'before', runValidators: true },
            )
            .lean();
          if (!replaced && pinned) {
            const { commission_store: _typedRateKept, ...partnerOnly } = patch;
            replaced = await this.offerModel
              .findOneAndUpdate(
                { ...integrationFilter, fee_mode: 'manual' },
                { $set: partnerOnly },
                { returnDocument: 'before', runValidators: true },
              )
              .lean();
            written = partnerOnly;
          }
          if (!replaced) {
            throw new NotFoundException(
              'Impact integration not found for commission update.',
            );
          }
          // Kept: the preview found the program Manual, or it turned Manual
          // before the pinned write.
          const memberRateKept =
            row.member_rate_kept === true ||
            (pinned && !('commission_store' in written));
          // #4554: a member rate the import moved is a brand-terms version, as
          // a brand-page save is. The import writes no Max cap, so the cap
          // after the write is the cap it found. A version that cannot be
          // written is logged and the row stands (recordBrandTermsVersion).
          await this.recordBrandTermsVersion(
            replaced,
            {
              max_cap: replaced.max_cap,
              commission_store:
                'commission_store' in written
                  ? written.commission_store
                  : replaced.commission_store,
            },
            auditActor,
          );
          await this.adminActivity.append(
            this.integrationActivity(
              auditActor,
              'brand.integration.updated',
              replaced._id,
              row.brand_id,
              'Updated affiliate integration commercial state',
              {
                fields: Object.keys(written).sort(),
                source: 'impact_bulk_csv',
              },
            ),
          );
          // #4969: a new partner rate above a Manual program's typed rate is
          // flagged for ops. It never throws, so the row stands.
          await flagManualMemberRateAfterPartnerSync(this.adminActivity, {
            actor: {
              type: 'admin',
              id: auditActor.id,
              label: auditActor.label,
            },
            before: replaced as unknown as Record<string, unknown>,
            afterPatch: written,
            feePercent: manualFeePercent,
            now: new Date(),
            trigger: 'impact_bulk_csv',
          });
          commission_updated.push({
            brand_id: row.brand_id,
            brand_name: row.brand_name,
            integration_id: integrationId,
            commission_type: row.commission_type,
            ...(row.proposed_commission_store !== undefined &&
            'commission_store' in written
              ? { commission_store: row.proposed_commission_store }
              : {}),
            commissions: row.proposed_commissions,
            ...(row.commission_note ? { note: row.commission_note } : {}),
            ...(memberRateKept ? { member_rate_kept: true as const } : {}),
          });
        }

        if (row.will_update_slug && row.proposed_shop_slug) {
          const previous = row.current_shop_slug;
          await this.update(
            row.brand_id,
            { shop_slug: row.proposed_shop_slug } as never,
            HQ_ACCESS,
            auditActor,
          );
          slug_updated.push({
            brand_id: row.brand_id,
            brand_name: row.brand_name,
            ...(previous ? { previous_shop_slug: previous } : {}),
            shop_slug: row.proposed_shop_slug,
          });
        }
      } catch (error) {
        const reason =
          error instanceof Error ? error.message : 'bulk_row_commit_failed';
        errors.push({
          row_index: row.row_index,
          brand_id: row.brand_id,
          brand_name: row.brand_name,
          reason,
        });
      }
    }

    // Rows that got a write this commit must not also appear under skipped
    // (e.g. slug-blocked + commission-update was previously double-reported).
    const writtenRowIndexes = new Set(
      rowsToWrite
        .filter((row) => {
          if (!row.brand_id) return false;
          const brandId = row.brand_id;
          return (
            attached.some((a) => a.brand_id === brandId) ||
            commission_updated.some((c) => c.brand_id === brandId) ||
            slug_updated.some((s) => s.brand_id === brandId)
          );
        })
        .map((row) => row.row_index),
    );
    const slugBlockedSkipped = preview.slug_blocked_visible.filter(
      (row) =>
        !row.will_attach_tracking &&
        !row.will_update_commission &&
        !writtenRowIndexes.has(row.row_index),
    );

    return {
      preview,
      attached,
      slug_updated,
      commission_updated,
      skipped: [
        ...preview.unmatched,
        ...preview.already_has_link,
        ...preview.invalid,
        ...slugBlockedSkipped,
        ...preview.slug_conflict,
      ].filter((row) => !writtenRowIndexes.has(row.row_index)),
      errors,
    };
  }

  private async classifyBulkImpactRows(
    dto: BulkAttachTrackingDto,
  ): Promise<BulkAttachTrackingPreviewResponse> {
    const matched: BulkAttachTrackingPreviewRow[] = [];
    const unmatched: BulkAttachTrackingPreviewRow[] = [];
    const already_has_link: BulkAttachTrackingPreviewRow[] = [];
    const commission_update: BulkAttachTrackingPreviewRow[] = [];
    const invalid: BulkAttachTrackingPreviewRow[] = [];
    const slug_blocked_visible: BulkAttachTrackingPreviewRow[] = [];
    const slug_conflict: BulkAttachTrackingPreviewRow[] = [];
    const allowVisibleSlug = Boolean(dto.confirm_visible_slug_overwrite);
    const feePercent = await this.loadBulkPlatformFeePercent();
    // #4969: with PROGRAM_MANUAL_FEE_ENABLED=1 a re-run on a Manual program
    // proposes the partner rate only and keeps its typed member rate.
    const keepManualRate = isProgramManualFeeEnabled();

    const names = [
      ...new Set(dto.rows.map((row) => row.brand_name.trim()).filter(Boolean)),
    ];
    const brands =
      names.length === 0
        ? []
        : await this.brandModel
            .find({
              disabled: false,
              brand_name: { $in: names },
            })
            .select('_id brand_name default_country shop_slug shop_visible')
            .lean();
    const brandByExactName = new Map(
      brands.map((brand) => [brand.brand_name, brand]),
    );

    const brandIds = brands.map((brand) => brand._id);
    const existingImpact =
      brandIds.length === 0
        ? []
        : await this.offerModel
            .find({
              brand_id: { $in: brandIds },
              source: 'impact',
            })
            .select(
              '_id brand_id tracking_link provider_external_id offer_id fee_mode',
            )
            .lean();

    const proposedSlugsInBatch = new Map<string, number>();

    const commissionFields = (
      intent: BulkCommissionIntent | null,
    ): Partial<BulkAttachTrackingPreviewRow> => {
      if (!intent) return { will_update_commission: false };
      const built = buildBulkCommissionPatch(intent, feePercent);
      if (!built.ok) return { will_update_commission: false };
      return {
        will_update_commission: true,
        commission_type: built.type,
        proposed_commissions: built.commissions,
        fee_percent: built.fee_percent,
        ...(built.max_rate != null
          ? { proposed_max_rate: built.max_rate }
          : {}),
        ...(built.type === 'percent'
          ? { proposed_commission_store: built.commission_store }
          : { commission_note: built.note }),
      };
    };

    for (let rowIndex = 0; rowIndex < dto.rows.length; rowIndex++) {
      const row = dto.rows[rowIndex]!;
      const brandName = row.brand_name.trim();
      const trackingLink = (row.tracking_link ?? '').trim();
      const campaignId = row.campaign_id ?? 0;
      const proposedSlugRaw = (row.slug ?? '').trim();
      const proposedSlug = proposedSlugRaw
        ? normalizeBrandSlugInput(proposedSlugRaw)
        : '';
      const base: BulkAttachTrackingPreviewRow = {
        row_index: rowIndex,
        brand_name: brandName,
        campaign_id: campaignId,
        tracking_link: trackingLink,
        ...(row.match_confidence
          ? { match_confidence: row.match_confidence }
          : {}),
        status: 'unmatched',
        will_attach_tracking: false,
        will_update_slug: false,
        will_update_commission: false,
      };

      const parsedCommission = parseBulkCommissionIntent({
        commission_type: row.commission_type,
        default_rate: row.default_rate,
        currency: row.currency,
        max_rate: row.max_rate,
      });
      if (parsedCommission.ok === false) {
        invalid.push({
          ...base,
          status: 'invalid_commission',
          reason: parsedCommission.reason,
        });
        continue;
      }
      const commissionIntent = parsedCommission.intent;
      let commissionPatch = commissionFields(commissionIntent);

      if (!trackingLink && !proposedSlugRaw && !commissionIntent) {
        invalid.push({
          ...base,
          status: 'invalid_link',
          reason: 'row_needs_tracking_link_or_slug',
        });
        continue;
      }

      if (trackingLink) {
        if (!isValidImpactTrackingLink(trackingLink)) {
          invalid.push({
            ...base,
            status: 'invalid_link',
            reason: 'untrusted_or_malformed_impact_url',
          });
          continue;
        }
        const clickPath = parseImpactClickPath(trackingLink);
        if (!clickPath || clickPath.programId !== campaignId) {
          invalid.push({
            ...base,
            status: 'invalid_link',
            reason: 'campaign_id_mismatch_or_unparseable_path',
          });
          continue;
        }
      }

      if (proposedSlugRaw && !proposedSlug) {
        invalid.push({
          ...base,
          status: 'invalid_link',
          reason: 'empty_or_invalid_slug',
        });
        continue;
      }

      const brand = brandByExactName.get(brandName);
      if (!brand) {
        unmatched.push({ ...base, status: 'unmatched' });
        continue;
      }

      const currentShopSlug = (brand.shop_slug ?? '').trim() || undefined;
      const shopVisible = Boolean(brand.shop_visible);
      let willAttach = false;
      let willUpdateSlug = false;
      let status: BulkAttachTrackingRowStatus = 'matched';
      let existingIntegrationId: string | undefined;
      let existingFeeMode: unknown;

      if (trackingLink) {
        const existing = existingImpact.find((offer) => {
          if (String(offer.brand_id) !== String(brand._id)) return false;
          if (offer.tracking_link === trackingLink) return true;
          if (String(offer.provider_external_id ?? '') === String(campaignId))
            return true;
          if (Number(offer.offer_id) === campaignId) return true;
          return false;
        });
        if (existing) {
          existingIntegrationId = String(existing._id);
          existingFeeMode = existing.fee_mode;
          status = 'already-has-link';
        } else {
          willAttach = true;
        }
      } else if (commissionIntent && campaignId > 0) {
        // Commission-only re-run: match existing Impact by campaign id.
        const existing = existingImpact.find((offer) => {
          if (String(offer.brand_id) !== String(brand._id)) return false;
          if (String(offer.provider_external_id ?? '') === String(campaignId))
            return true;
          if (Number(offer.offer_id) === campaignId) return true;
          return false;
        });
        if (existing) {
          existingIntegrationId = String(existing._id);
          existingFeeMode = existing.fee_mode;
          status = 'already-has-link';
        }
      }
      // #4969: a Manual program keeps the member rate its admin typed; the
      // re-run writes the partner rate only.
      if (
        keepManualRate &&
        existingFeeMode === 'manual' &&
        commissionPatch.proposed_commission_store !== undefined
      ) {
        const { proposed_commission_store: _typedRateKept, ...partnerOnly } =
          commissionPatch;
        commissionPatch = { ...partnerOnly, member_rate_kept: true };
      }

      if (proposedSlug && proposedSlug !== currentShopSlug) {
        const priorInBatch = proposedSlugsInBatch.get(proposedSlug);
        if (priorInBatch !== undefined && priorInBatch !== rowIndex) {
          slug_conflict.push({
            ...base,
            status: 'slug_conflict',
            brand_id: String(brand._id),
            current_shop_slug: currentShopSlug,
            proposed_shop_slug: proposedSlug,
            shop_visible: shopVisible,
            reason: 'duplicate_slug_in_csv_batch',
          });
          continue;
        }
        // Same universe as assertSlugAvailability: include disabled brands so
        // dry-run and commit cannot disagree on conflicts.
        const conflict = await this.brandModel
          .findOne({
            shop_slug: proposedSlug,
            _id: { $ne: brand._id },
          })
          .select('_id')
          .lean();
        if (conflict) {
          slug_conflict.push({
            ...base,
            status: 'slug_conflict',
            brand_id: String(brand._id),
            current_shop_slug: currentShopSlug,
            proposed_shop_slug: proposedSlug,
            shop_visible: shopVisible,
            reason: 'shop_slug_already_used',
          });
          continue;
        }
        if (shopVisible && !allowVisibleSlug) {
          slug_blocked_visible.push({
            ...base,
            status: 'slug_blocked_visible',
            brand_id: String(brand._id),
            current_shop_slug: currentShopSlug,
            proposed_shop_slug: proposedSlug,
            shop_visible: true,
            will_attach_tracking: willAttach,
            reason: 'visible_shop_requires_confirm_visible_slug_overwrite',
          });
          // Still allow tracking attach / commission update without the slug
          // change. Matched-only for the attach path so commit does not also
          // list it under skipped.
          if (!willAttach && status === 'already-has-link') {
            if (commissionIntent && existingIntegrationId) {
              commission_update.push({
                ...base,
                status: 'commission-update',
                brand_id: String(brand._id),
                existing_integration_id: existingIntegrationId,
                current_shop_slug: currentShopSlug,
                proposed_shop_slug: proposedSlug,
                shop_visible: true,
                ...commissionPatch,
              });
            } else {
              already_has_link.push({
                ...base,
                status: 'already-has-link',
                brand_id: String(brand._id),
                existing_integration_id: existingIntegrationId,
                current_shop_slug: currentShopSlug,
                proposed_shop_slug: proposedSlug,
                shop_visible: true,
              });
            }
          } else if (willAttach) {
            matched.push({
              ...base,
              status: 'matched',
              brand_id: String(brand._id),
              current_shop_slug: currentShopSlug,
              proposed_shop_slug: proposedSlug,
              shop_visible: true,
              will_attach_tracking: true,
              will_update_slug: false,
              reason: 'slug_blocked_visible_tracking_still_attachable',
              ...commissionPatch,
            });
          }
          continue;
        }
        willUpdateSlug = true;
        proposedSlugsInBatch.set(proposedSlug, rowIndex);
      }

      if (!willAttach && !willUpdateSlug) {
        if (status === 'already-has-link' && existingIntegrationId) {
          if (commissionIntent) {
            commission_update.push({
              ...base,
              status: 'commission-update',
              brand_id: String(brand._id),
              existing_integration_id: existingIntegrationId,
              current_shop_slug: currentShopSlug,
              ...(proposedSlug ? { proposed_shop_slug: proposedSlug } : {}),
              shop_visible: shopVisible,
              ...commissionPatch,
            });
          } else {
            already_has_link.push({
              ...base,
              status: 'already-has-link',
              brand_id: String(brand._id),
              existing_integration_id: existingIntegrationId,
              current_shop_slug: currentShopSlug,
              ...(proposedSlug ? { proposed_shop_slug: proposedSlug } : {}),
              shop_visible: shopVisible,
            });
          }
        } else if (!trackingLink && proposedSlug === currentShopSlug) {
          // Slug already correct — no-op row.
          already_has_link.push({
            ...base,
            status: 'already-has-link',
            brand_id: String(brand._id),
            current_shop_slug: currentShopSlug,
            proposed_shop_slug: proposedSlug,
            shop_visible: shopVisible,
            reason: 'slug_unchanged',
          });
        } else if (
          !trackingLink &&
          commissionIntent &&
          !existingIntegrationId
        ) {
          unmatched.push({
            ...base,
            status: 'unmatched',
            reason: 'no_existing_impact_for_commission_update',
          });
        } else {
          unmatched.push({ ...base, status: 'unmatched' });
        }
        continue;
      }

      // Already-attached + slug (and optional commission) stays a matched write
      // when slug changes; commission-only already-attached is handled above.
      if (
        status === 'already-has-link' &&
        !willAttach &&
        commissionIntent &&
        !willUpdateSlug
      ) {
        commission_update.push({
          ...base,
          status: 'commission-update',
          brand_id: String(brand._id),
          existing_integration_id: existingIntegrationId,
          current_shop_slug: currentShopSlug,
          shop_visible: shopVisible,
          ...commissionPatch,
        });
        continue;
      }

      matched.push({
        ...base,
        status: 'matched',
        brand_id: String(brand._id),
        current_shop_slug: currentShopSlug,
        ...(proposedSlug ? { proposed_shop_slug: proposedSlug } : {}),
        shop_visible: shopVisible,
        will_attach_tracking: willAttach,
        will_update_slug: willUpdateSlug,
        ...(existingIntegrationId
          ? { existing_integration_id: existingIntegrationId }
          : {}),
        ...commissionPatch,
      });
    }

    const slugUpdates =
      matched.filter((row) => row.will_update_slug).length +
      commission_update.filter((row) => row.will_update_slug).length;
    return {
      matched,
      unmatched,
      already_has_link,
      commission_update,
      invalid,
      slug_blocked_visible,
      slug_conflict,
      summary: {
        total: dto.rows.length,
        matched: matched.length,
        unmatched: unmatched.length,
        already_has_link: already_has_link.length,
        commission_update: commission_update.length,
        invalid: invalid.length,
        slug_blocked_visible: slug_blocked_visible.length,
        slug_conflict: slug_conflict.length,
        slug_updates: slugUpdates,
      },
    };
  }

  async updateIntegration(
    id: string,
    integrationIdValue: string,
    dto: UpdateAffiliateIntegrationDto,
    actor: BrandMutationActor,
  ): Promise<VariantLean> {
    const brandId = requireObjectId(id, 'brand id');
    const integrationId = requireObjectId(integrationIdValue, 'integration id');
    // #2837: a negative Max cap is refused before any read or write.
    assertMaxCapNotNegative(dto.max_cap, 'Max cap');
    const auditActor = this.requireMutationActor(actor);
    const brand = await this.brandModel.findById(brandId).lean();
    if (!brand) throw new NotFoundException('Brand not found.');
    const patch: Record<string, unknown> = {};
    if (dto.tracking_link !== undefined) {
      patch.tracking_link = assertSafeTrackingLink(dto.tracking_link);
    }
    if (dto.partner_availability !== undefined) {
      patch.partner_availability = dto.partner_availability;
      // #4108: every write of availability clears all five saved-reason fields.
      // A hide then carries no automatic reason, so the auto-return never revives
      // an admin hide, and a link shown again (or 'unknown', which is live too)
      // starts with none, as the auto-return leaves it.
      Object.assign(patch, PARTNER_HIDDEN_CLEARED);
    }
    if (dto.commission_store !== undefined) {
      patch.commission_store = dto.commission_store;
    }
    if (dto.max_cap !== undefined) patch.max_cap = dto.max_cap;
    if (dto.approved !== undefined) {
      patch.status = dto.approved ? 'approved' : 'pending_review';
    }
    if (dto.enabled !== undefined) patch.disabled = !dto.enabled;
    if (Object.keys(patch).length === 0) {
      throw new BadRequestException(
        'No editable integration fields were supplied.',
      );
    }
    // #3808: only an AccessTrade integration can take an AccessTrade link (any
    // other cannot carry the member tag). The row is read only for an AccessTrade
    // link, and before any write. A missing row is left to the not-found answer.
    if (isAccesstradeTrackingLink(patch.tracking_link)) {
      const row = await this.offerModel
        .findOne({ _id: integrationId, brand_id: brandId })
        .select('source')
        .lean();
      if (row && row.source !== 'accesstrade') {
        throw accesstradeLinkRefused();
      }
    }
    // #3825: the check works out the before and after state itself, so any
    // liveness change goes through it (approve, switch, or any availability).
    if (
      dto.approved !== undefined ||
      dto.enabled !== undefined ||
      dto.partner_availability !== undefined
    ) {
      await this.assertIntegrationGoLiveAnswered(brandId, integrationId, dto);
    }
    // #3112 S4: a member rate above partner x (1 - fee) is flagged; the fee
    // is read before anything is written.
    const memberRateFee =
      dto.commission_store !== undefined
        ? await this.loadMemberRateFeePercent()
        : undefined;
    // #4939: behind MEMBER_RATE_CEILING_REFUSE_ENABLED, raising it above the
    // limit is refused here, before anything is written.
    const memberRateRefuse = memberRateRefuseMode();
    const memberRateWouldRefuse =
      memberRateFee !== undefined && memberRateRefuse !== 'off'
        ? await this.checkMemberRateCeiling({
            filter: { _id: integrationId, brand_id: brandId },
            patch: { commission_store: dto.commission_store },
            feePercent: memberRateFee,
            mode: memberRateRefuse,
            offerId: String(integrationId),
            path: 'integration-patch',
          })
        : false;
    // #3106: the stored Max cap and member rate before the write, read with the
    // same filter, so a change to either appends a brand-terms version.
    // #5438 slice 2 (review round 2, N5): also the program's currency and
    // the currency its caps were typed in, for the version and for the same
    // caps' currency rule the program save applies.
    const sendsCap =
      patch.max_cap !== undefined || patch.upsize_max_cap !== undefined;
    const termsBefore =
      this.brandTermsVersionModel || sendsCap
        ? await this.offerModel
            .findOne({ _id: integrationId, brand_id: brandId })
            .select(
              'source offer_id max_cap commission_store currency cap_currency upsize_max_cap',
            )
            .lean()
        : null;
    // Refused while the guard is 1 on a program whose caps keep another
    // currency; off and dry-run save and clear the record.
    const capPatch = capCurrencySavePatch(
      termsBefore as StoredCaps | null,
      patch,
      capCurrencyGuardMode(),
    );
    const updated = await this.offerModel.findOneAndUpdate(
      { _id: integrationId, brand_id: brandId },
      { $set: { ...patch, ...capPatch } },
      { returnDocument: 'after', runValidators: true },
    );
    if (!updated)
      throw new NotFoundException('Affiliate integration not found.');
    // #4785: the after is the raw row read above plus the fields this save
    // writes, as the Impact import and the Fee Structure save build theirs.
    // The document the write returns is cast to the schema's numbers, so a
    // rate or Max cap stored as text ("5") would read as a change nobody made.
    await this.recordBrandTermsVersion(
      termsBefore,
      { ...termsBefore, ...patch, ...capPatch },
      auditActor,
    );
    await this.adminActivity.append(
      this.integrationActivity(
        auditActor,
        'brand.integration.updated',
        updated._id,
        brandId,
        'Updated affiliate integration commercial state',
        { fields: Object.keys(patch).sort() },
      ),
    );
    if (memberRateFee !== undefined) {
      await this.flagMemberRateAbovePartner(
        auditActor,
        updated,
        brandId,
        memberRateFee,
        memberRateWouldRefuse,
      );
    }
    return projectIntegrationMutationResponse(brand as BrandLean, updated);
  }

  /**
   * #3106: a brand-integration save that moves the Max cap or member rate
   * appends a terms version, effective now, naming the admin. The save runs
   * outside a transaction, so a failed write is logged and the save stands,
   * as the admin save does outside one.
   */
  private async recordBrandTermsVersion(
    before: {
      _id?: unknown;
      source?: unknown;
      offer_id?: unknown;
      max_cap?: unknown;
      commission_store?: unknown;
    } | null,
    after: { max_cap?: unknown; commission_store?: unknown },
    actor: BrandMutationActor,
  ): Promise<void> {
    if (!this.brandTermsVersionModel) return;
    const record = offerTermsVersionRecord({
      before,
      after,
      effectiveFrom: new Date(),
      actor,
    });
    if (!record) return;
    try {
      await this.brandTermsVersionModel.create([record]);
    } catch (error) {
      new Logger('BrandService').error(
        `brand_terms_version_not_recorded offer=${String(before?._id)} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }

  /**
   * Refresh one already-approved managed integration. It deliberately uses the
   * provider's single-campaign lookup rather than the whole-network sync, then
   * writes only the shared commercial allowlist.
   */
  async syncIntegration(
    id: string,
    integrationIdValue: string,
    actor: BrandMutationActor,
  ): Promise<AffiliateIntegrationSyncResponse> {
    const brandId = requireObjectId(id, 'brand id');
    const integrationId = requireObjectId(integrationIdValue, 'integration id');
    const auditActor = this.requireMutationActor(actor);
    const integration = await this.offerModel
      .findOne({ _id: integrationId, brand_id: brandId })
      .lean();
    if (!integration) {
      throw new NotFoundException('Affiliate integration not found.');
    }
    const source = managedAffiliateSource(integration.source);
    if (integration.sync_mode !== 'managed' || !source) {
      throw new BadRequestException(
        'Only verified managed affiliate integrations can be synced.',
      );
    }
    const provider = this.affiliateProviders.providerFor(source);
    if (!provider || !provider.isEnabled()) {
      return this.persistIntegrationSyncOutcome(
        brandId,
        integrationId,
        source,
        auditActor,
        'failed',
        'provider_not_configured',
      );
    }

    try {
      const refreshed = await provider.refreshOffer(
        integration as unknown as Record<string, unknown>,
      );
      if (!refreshed) {
        return this.persistIntegrationSyncOutcome(
          brandId,
          integrationId,
          source,
          auditActor,
          'failed',
          'provider_no_confirmed_commercial_data',
        );
      }
      const commercialPatch = buildManagedAffiliateRefreshPatch(refreshed);
      // #4969: the Manual fee flag compares with the program as this write
      // finds it, read by the write's own filter just before the write, not
      // the copy loaded before the partner call: a scheduled sync or a
      // second click may have saved the same partner rate meanwhile, or an
      // admin set it to Manual. Both reads happen only while the switch is
      // on, and neither throws, so neither can fail this sync.
      const manualFeePercent = await manualFeeFlagPercent(this.feeRateModel);
      const manualBefore = await manualFeeFlagBefore(
        this.offerModel,
        { _id: integrationId, brand_id: brandId, sync_mode: 'managed' },
        manualFeePercent,
      );
      const outcome = await this.persistIntegrationSyncOutcome(
        brandId,
        integrationId,
        source,
        auditActor,
        'succeeded',
        null,
        commercialPatch,
      );
      // #4969: a new partner rate above a Manual program's typed rate is
      // flagged for ops, as a scheduled resync flags it. It never throws, so
      // the flag cannot turn this sync into a failed one.
      await flagManualMemberRateAfterPartnerSync(this.adminActivity, {
        actor: { type: 'admin', id: auditActor.id, label: auditActor.label },
        before: manualBefore,
        afterPatch: commercialPatch,
        feePercent: manualFeePercent,
        now: new Date(),
      });
      return outcome;
    } catch {
      // Provider adapters already keep upstream credentials out of errors. Do
      // not retain even a sanitized transport object in Mongo/audit metadata.
      return this.persistIntegrationSyncOutcome(
        brandId,
        integrationId,
        source,
        auditActor,
        'failed',
        'provider_request_failed',
      );
    }
  }

  private async persistIntegrationSyncOutcome(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    source: ManagedAffiliateSource,
    actor: BrandMutationActor,
    state: 'succeeded' | 'failed',
    failureCode: string | null,
    commercialPatch: Record<string, unknown> = {},
  ): Promise<AffiliateIntegrationSyncResponse> {
    const syncedAt = new Date();
    const commercialFields = Object.keys(commercialPatch).filter((field) =>
      (AFFILIATE_COMMERCIAL_SYNC_FIELDS as readonly string[]).includes(field),
    );
    const patch: Record<string, unknown> = {
      ...commercialPatch,
      partner_last_synced_at: syncedAt,
      partner_last_sync_state: state,
      partner_last_sync_error: failureCode,
    };
    const activity = this.integrationActivity(
      actor,
      `brand.integration.sync_${state}`,
      integrationId,
      brandId,
      state === 'succeeded'
        ? 'Synced affiliate integration commercial data'
        : 'Affiliate integration sync did not confirm current commercial data',
      {
        source,
        commercial_fields: commercialFields.sort(),
        ...(failureCode ? { failure_code: failureCode } : {}),
      },
    );
    const persist = async (session?: ClientSession) => {
      const updated = await this.offerModel.findOneAndUpdate(
        { _id: integrationId, brand_id: brandId, sync_mode: 'managed' },
        { $set: patch },
        {
          returnDocument: 'after',
          runValidators: true,
          ...(session ? { session } : {}),
        },
      );
      if (!updated) {
        throw new NotFoundException('Affiliate integration not found.');
      }
      return updated;
    };
    const updated = await this.categoryIntegrity.withNormalWrite({
      legacy: async () => {
        const result = await persist();
        await this.adminActivity.append(activity);
        return result;
      },
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation(async (session) => {
          const result = await persist(session);
          await this.adminActivity.appendRequired(activity, session);
          return result;
        }),
    });
    return {
      integration_id: String(updated._id),
      source,
      // What the row stores after this write. A sync never sets availability,
      // so a row the partner hid still reports unavailable.
      partner_availability: updated.partner_availability ?? 'unknown',
      partner_last_synced_at: updated.partner_last_synced_at ?? syncedAt,
      partner_last_sync_state:
        updated.partner_last_sync_state === 'succeeded' ||
        updated.partner_last_sync_state === 'failed'
          ? updated.partner_last_sync_state
          : state,
      partner_last_sync_error: updated.partner_last_sync_error ?? failureCode,
      commercial_fields_updated: commercialFields.sort(),
    };
  }

  async upsertRoute(
    id: string,
    dto: UpsertBrandRouteDto,
    actor: BrandMutationActor,
  ): Promise<BrandRoute> {
    const brandId = requireObjectId(id, 'brand id');
    const integrationId = requireObjectId(dto.integration_id, 'integration id');
    const country = dto.country.trim();
    const auditActor = this.requireMutationActor(actor);
    this.assertBrandAffiliateIndexesReady();
    if (!country) throw new BadRequestException('Route country is required.');
    const integration = await this.offerModel
      .findOne({ _id: integrationId, brand_id: brandId })
      .lean();
    if (!integration)
      throw new NotFoundException('Affiliate integration not found.');
    return this.categoryIntegrity.withNormalWrite({
      legacy: async () => {
        const route = await this.upsertRouteInSession(
          brandId,
          integrationId,
          country,
          dto.priority,
          dto.enabled ?? true,
          undefined,
        );
        await this.adminActivity.append(
          this.integrationActivity(
            auditActor,
            'brand.route.upserted',
            (route as BrandRouteLean)._id,
            brandId,
            'Updated Brand country route',
            {
              integration_id: String(integrationId),
              country,
              priority: dto.priority,
            },
          ),
        );
        return route;
      },
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation(async (session) => {
          const route = await this.upsertRouteInSession(
            brandId,
            integrationId,
            country,
            dto.priority,
            dto.enabled ?? true,
            session,
          );
          await this.adminActivity.appendRequired(
            this.integrationActivity(
              auditActor,
              'brand.route.upserted',
              (route as BrandRouteLean)._id,
              brandId,
              'Updated Brand country route',
              {
                integration_id: String(integrationId),
                country,
                priority: dto.priority,
              },
            ),
            session,
          );
          return route;
        }),
    });
  }

  private async writeRoutesInSession(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    countries: string[],
    priority: number,
    enabled: boolean,
    session?: ClientSession,
    routeMode?: Brand['route_mode'],
  ) {
    await this.backfillLegacyRouteCoverageInSession(
      brandId,
      routeMode,
      session,
    );
    for (const country of countries) {
      await this.brandRouteModel
        .findOneAndUpdate(
          { brand_id: brandId, integration_id: integrationId, country },
          {
            $set: { priority, enabled },
            $setOnInsert: {
              brand_id: brandId,
              integration_id: integrationId,
              country,
            },
          },
          {
            upsert: true,
            returnDocument: 'after',
            ...(session ? { session } : {}),
          },
        )
        .exec();
    }
    await this.syncIntegrationRouteCountries(brandId, integrationId, session);
    await this.brandModel
      .findByIdAndUpdate(
        brandId,
        { $set: { route_mode: 'route-priority' } },
        { returnDocument: 'after', ...(session ? { session } : {}) },
      )
      .exec();
  }

  /**
   * Legacy Brand rows have no BrandRoute documents. Before their first route
   * edit moves them to route-priority mode, materialize every currently active
   * legacy Offer country so no country silently falls through to another one.
   */
  private async backfillLegacyRouteCoverageInSession(
    brandId: Types.ObjectId,
    knownRouteMode: Brand['route_mode'] | undefined,
    session?: ClientSession,
  ): Promise<void> {
    let routeMode = knownRouteMode;
    if (!routeMode) {
      let brandQuery = this.brandModel.findById(brandId).select('route_mode');
      if (session) brandQuery = brandQuery.session(session);
      const brand = await brandQuery.lean();
      if (!brand) throw new NotFoundException('Brand not found.');
      routeMode = brand.route_mode;
    }
    if (routeMode === 'route-priority') return;

    let variantsQuery = this.offerModel
      .find({
        brand_id: brandId,
        disabled: false,
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
      })
      .select('_id countries');
    if (session) variantsQuery = variantsQuery.session(session);
    const variants = await variantsQuery.lean();
    for (const variant of variants) {
      const integrationId = (variant as VariantLean)._id;
      for (const country of legacyRouteCountries(
        (variant as VariantLean).countries,
      )) {
        await this.brandRouteModel
          .findOneAndUpdate(
            { brand_id: brandId, integration_id: integrationId, country },
            {
              $setOnInsert: {
                brand_id: brandId,
                integration_id: integrationId,
                country,
                priority: LEGACY_ROUTE_PRIORITY,
                enabled: true,
              },
            },
            {
              upsert: true,
              returnDocument: 'after',
              ...(session ? { session } : {}),
            },
          )
          .exec();
      }
    }
  }

  /**
   * `BrandRoute` is authoritative. Keep the legacy Offer country string in
   * sync only after an admin route action so existing country-filtered browse
   * endpoints remain compatible while partner synchronizers stay unable to
   * change routing.
   */
  private async syncIntegrationRouteCountries(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    let routesQuery = this.brandRouteModel
      .find({ brand_id: brandId, integration_id: integrationId, enabled: true })
      .select('country');
    if (session) routesQuery = routesQuery.session(session);
    const routes = await routesQuery.lean();
    const countries = [
      ...new Set(
        routes
          .map((route) => String(route.country ?? '').trim())
          .filter(Boolean),
      ),
    ];
    await this.offerModel.findOneAndUpdate(
      { _id: integrationId, brand_id: brandId },
      {
        $set: {
          countries: countries.join(', '),
          countries_iso: countriesToIso2Tokens(countries.join(', ')),
        },
      },
      { returnDocument: 'after', ...(session ? { session } : {}) },
    );
  }

  private async upsertRouteInSession(
    brandId: Types.ObjectId,
    integrationId: Types.ObjectId,
    country: string,
    priority: number,
    enabled: boolean,
    session?: ClientSession,
  ): Promise<BrandRoute> {
    await this.backfillLegacyRouteCoverageInSession(
      brandId,
      undefined,
      session,
    );
    const route = await this.brandRouteModel
      .findOneAndUpdate(
        { brand_id: brandId, integration_id: integrationId, country },
        {
          $set: { priority, enabled },
          $setOnInsert: {
            brand_id: brandId,
            integration_id: integrationId,
            country,
          },
        },
        {
          upsert: true,
          returnDocument: 'after',
          ...(session ? { session } : {}),
        },
      )
      .exec();
    if (!route) throw new ConflictException('Could not save Brand route.');
    await this.syncIntegrationRouteCountries(brandId, integrationId, session);
    await this.brandModel
      .findByIdAndUpdate(
        brandId,
        { $set: { route_mode: 'route-priority' } },
        { returnDocument: 'after', ...(session ? { session } : {}) },
      )
      .exec();
    return route;
  }

  async listProductImports(
    id: string,
    status?: 'pending_review' | 'approved' | 'rejected',
  ): Promise<AffiliateProductImport[]> {
    const brandId = requireObjectId(id, 'brand id');
    return this.productImportModel
      .find({ brand_id: brandId, ...(status ? { status } : {}) })
      .sort({ updatedAt: -1 })
      .lean();
  }

  /** Private review queue for provider campaigns that have not been linked. */
  async listIntegrationCandidates(source?: string, search?: string) {
    const managedSources = [
      'involve',
      'optimise',
      'accesstrade',
      'impact',
    ] as const;
    if (
      source &&
      !managedSources.includes(source as (typeof managedSources)[number])
    ) {
      throw new BadRequestException('Unknown managed affiliate source.');
    }
    const filter: QueryFilter<Offer> = {
      $and: [{ $or: [{ brand_id: { $exists: false } }, { brand_id: null }] }],
      source: source
        ? (source as (typeof managedSources)[number])
        : { $in: [...managedSources] },
      sync_mode: { $ne: 'manual' },
      status: 'pending_review',
      partner_availability: { $ne: 'unavailable' },
    };
    if (search?.trim()) {
      const matcher = mongoCaseInsensitiveRegex(search);
      const numericId = Number(search.trim());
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
    const rows = await this.offerModel
      .find(filter)
      .select(
        // #3112: cashback_allowed lets the Create Brand form show a stored
        // "Partner allows cashback" answer and ask only when it is unanswered.
        // #3112 S4: commission_store and product_type answer has_member_rate
        // (attaching puts the campaign live, which needs a member rate) and
        // are not returned.
        '_id source offer_id merchant_id provider_external_id partner_display_name offer_name offer_name_display countries preview_url partner_availability partner_last_synced_at status disabled cashback_allowed commission_store product_type',
      )
      .sort({ partner_display_name: 1, offer_name: 1, _id: 1 })
      .limit(500)
      .lean();
    return rows.map(({ commission_store, product_type, ...row }) => ({
      ...row,
      partner_display_name:
        row.partner_display_name ||
        row.offer_name_display ||
        row.offer_name ||
        undefined,
      has_member_rate: hasMemberRate({ commission_store, product_type }),
    }));
  }

  /**
   * Partner adapters call this seam once their official product-feed contract
   * is enabled. It has no customer-facing side effect and never writes a
   * CatalogProduct.
   */
  async stageProductImport(
    id: string,
    dto: StageAffiliateProductImportDto,
  ): Promise<AffiliateProductImport> {
    const brandId = requireObjectId(id, 'brand id');
    const integrationId = requireObjectId(dto.integration_id, 'integration id');
    this.assertBrandAffiliateIndexesReady();
    const integration = await this.offerModel
      .findOne({ _id: integrationId, brand_id: brandId })
      .lean();
    if (!integration)
      throw new NotFoundException('Affiliate integration not found.');
    const externalProductId = dto.external_product_id.trim();
    if (!externalProductId) {
      throw new BadRequestException('external_product_id is required.');
    }
    const destinationUrl = dto.destination_url
      ? assertSafeTrackingLink(dto.destination_url, 'destination_url')
      : undefined;
    const candidate = await this.productImportModel
      .findOneAndUpdate(
        {
          brand_id: brandId,
          integration_id: integrationId,
          external_product_id: externalProductId,
        },
        {
          $set: {
            partner_title: dto.partner_title.trim(),
            ...(dto.partner_description !== undefined
              ? { partner_description: dto.partner_description.trim() }
              : {}),
            ...(destinationUrl ? { destination_url: destinationUrl } : {}),
            ...(dto.partner_currency !== undefined
              ? { partner_currency: dto.partner_currency.trim().toUpperCase() }
              : {}),
            ...(dto.partner_price_amount !== undefined
              ? { partner_price_amount: dto.partner_price_amount }
              : {}),
            partner_availability: dto.partner_availability ?? 'unknown',
            partner_last_synced_at: new Date(),
            partner_last_sync_state: 'succeeded',
            ...(dto.partner_payload_hash !== undefined
              ? { partner_payload_hash: dto.partner_payload_hash.trim() }
              : {}),
          },
          $setOnInsert: {
            brand_id: brandId,
            integration_id: integrationId,
            external_product_id: externalProductId,
            status: 'pending_review',
          },
        },
        { upsert: true, returnDocument: 'after', runValidators: true },
      )
      .lean();
    if (!candidate) {
      throw new ConflictException('Could not stage affiliate product import.');
    }
    return candidate as AffiliateProductImport;
  }

  async reviewProductImport(
    id: string,
    importIdValue: string,
    dto: ReviewAffiliateProductImportDto,
    actor: BrandMutationActor,
  ): Promise<AffiliateProductImport> {
    const brandId = requireObjectId(id, 'brand id');
    const importId = requireObjectId(importIdValue, 'product import id');
    const auditActor = this.requireMutationActor(actor);
    this.assertBrandAffiliateIndexesReady();
    return this.categoryIntegrity.withNormalWrite({
      legacy: async () => {
        const reviewed = await this.reviewProductImportInSession(
          brandId,
          importId,
          dto,
          auditActor.id,
          undefined,
        );
        await this.adminActivity.append(
          this.integrationActivity(
            auditActor,
            `brand.product_import.${dto.action}d`,
            (reviewed as AffiliateProductImportDocument)._id,
            brandId,
            `${dto.action === 'approve' ? 'Approved' : 'Rejected'} affiliate product import`,
            {
              import_id: String(
                (reviewed as AffiliateProductImportDocument)._id,
              ),
            },
          ),
        );
        return reviewed;
      },
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation(async (session) => {
          const reviewed = await this.reviewProductImportInSession(
            brandId,
            importId,
            dto,
            auditActor.id,
            session,
          );
          await this.adminActivity.appendRequired(
            this.integrationActivity(
              auditActor,
              `brand.product_import.${dto.action}d`,
              (reviewed as AffiliateProductImportDocument)._id,
              brandId,
              `${dto.action === 'approve' ? 'Approved' : 'Rejected'} affiliate product import`,
              {
                import_id: String(
                  (reviewed as AffiliateProductImportDocument)._id,
                ),
              },
            ),
            session,
          );
          return reviewed;
        }),
    });
  }

  private async reviewProductImportInSession(
    brandId: Types.ObjectId,
    importId: Types.ObjectId,
    dto: ReviewAffiliateProductImportDto,
    actorId: string | undefined,
    session?: ClientSession,
  ): Promise<AffiliateProductImport> {
    let importQuery = this.productImportModel.findOne({
      _id: importId,
      brand_id: brandId,
    });
    if (session) importQuery = importQuery.session(session);
    const candidate = await importQuery.lean();
    if (!candidate)
      throw new NotFoundException('Affiliate product import not found.');
    if (candidate.status !== 'pending_review') {
      throw new ConflictException(
        'Affiliate product import was already reviewed.',
      );
    }

    if (dto.action === 'reject') {
      const rejected = await this.productImportModel.findOneAndUpdate(
        { _id: importId, brand_id: brandId, status: 'pending_review' },
        {
          $set: {
            status: 'rejected',
            rejection_reason: dto.rejection_reason?.trim() || undefined,
            reviewed_by: actorId,
            reviewed_at: new Date(),
          },
        },
        { returnDocument: 'after', ...(session ? { session } : {}) },
      );
      if (!rejected)
        throw new ConflictException(
          'Affiliate product import was already reviewed.',
        );
      return rejected;
    }

    let catalogProductId: Types.ObjectId;
    if (dto.catalog_product_id) {
      catalogProductId = requireObjectId(
        dto.catalog_product_id,
        'catalog product id',
      );
      let productQuery = this.catalogProductModel.findOne({
        _id: catalogProductId,
        brand_id: brandId,
      });
      if (session) productQuery = productQuery.session(session);
      const product = await productQuery.lean();
      if (!product) {
        throw new BadRequestException(
          'The selected canonical product must belong to this Brand.',
        );
      }
    } else if (dto.catalog_product) {
      const canonical = dto.catalog_product;
      if (canonical.publish) {
        throw new BadRequestException(
          'Affiliate import approval creates a draft product only. Publish it through the Admin Catalog workflow after review.',
        );
      }
      const created = await this.catalogService.createProductInSession(
        {
          title: canonical.title.trim(),
          slug: canonical.slug.trim(),
          description: canonical.description?.trim() || undefined,
          brand_id: String(brandId),
          offer_id: String(candidate.integration_id),
          default_sku: canonical.default_sku.trim(),
          price_amount: canonical.price_amount,
          currency: canonical.currency.trim().toUpperCase(),
          inventory_quantity: canonical.inventory_quantity,
          status: 'draft',
        } as CreateCatalogProductDto,
        { userId: actorId },
        session,
      );
      catalogProductId = created._id as Types.ObjectId;
    } else {
      throw new BadRequestException(
        'Approval requires a canonical catalog_product_id or GoGo-owned catalog_product fields.',
      );
    }

    const approved = await this.productImportModel.findOneAndUpdate(
      { _id: importId, brand_id: brandId, status: 'pending_review' },
      {
        $set: {
          status: 'approved',
          approved_catalog_product_id: catalogProductId,
          reviewed_by: actorId,
          reviewed_at: new Date(),
        },
        $unset: { rejection_reason: 1 },
      },
      { returnDocument: 'after', ...(session ? { session } : {}) },
    );
    if (!approved)
      throw new ConflictException(
        'Affiliate product import was already reviewed.',
      );
    return approved;
  }

  async update(
    id: string,
    dto: UpdateBrandDto,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: BrandMutationActor,
  ): Promise<Brand> {
    await this.assertExistingBrandMutable(id, access);
    const brandId = requireObjectId(id, 'brand id');
    assertNoDirectBrandMedia(dto);
    const needsExistingForSlug =
      dto.brand_slug !== undefined ||
      dto.shop_slug !== undefined ||
      // #4365: categories the brand already has are kept as stored.
      (dto.categories?.length ?? 0) > 0;
    const needsExistingForScope =
      !isHqCountrySet(access.countrySet) &&
      (dto.is_global !== undefined || dto.default_country !== undefined);
    const existing =
      needsExistingForSlug || needsExistingForScope
        ? await this.brandModel.findById(brandId).lean()
        : null;
    if (needsExistingForScope) {
      if (existing?.is_global || dto.is_global === true) {
        assertCanMutateGlobal(access);
      }
      if (dto.default_country) {
        assertInScope([dto.default_country], access.countrySet);
      }
    }
    if (dto.is_global === true && dto.default_country === '') {
      throw new BadRequestException(
        'Cannot enable is_global without a default_country. Set the fallback country first.',
      );
    }
    const patch: Partial<UpdateBrandDto> = {};
    if (dto.brand_name !== undefined) patch.brand_name = dto.brand_name;
    if (dto.brand_slug !== undefined) {
      const raw = dto.brand_slug.trim();
      const current = (existing?.brand_slug ?? '').trim();
      // Re-sending an unchanged legacy slug (e.g. adguard_vpn) must not rewrite
      // it to kebab — only normalize when the admin is actually changing it.
      if (raw !== current) {
        const nextBrandSlug = normalizeBrandSlugInput(raw);
        if (!nextBrandSlug) {
          throw new BadRequestException('brand_slug cannot be empty.');
        }
        patch.brand_slug = nextBrandSlug;
        // #3980 — keep the old slug so customer links still resolve, and so
        // nobody else can take it. Drop the new slug from the retained list.
        const retained = [
          ...new Set(
            [
              ...((existing as { former_slugs?: string[] } | null)
                ?.former_slugs ?? []),
              current,
            ]
              .map((s) => s.trim())
              .filter((s) => s && s !== nextBrandSlug),
          ),
        ];
        (patch as { former_slugs?: string[] }).former_slugs = retained;
      }
    }
    if (dto.default_country !== undefined)
      patch.default_country = dto.default_country;
    if (dto.is_global !== undefined) patch.is_global = dto.is_global;
    if (dto.logo !== undefined) patch.logo = dto.logo;
    if (dto.logo_circle !== undefined) patch.logo_circle = dto.logo_circle;
    if (dto.banner !== undefined) patch.banner = dto.banner;
    if (dto.description !== undefined) patch.description = dto.description;
    if (dto.categories !== undefined) {
      patch.categories = await this.categoryResolver.resolveForWrite(
        dto.categories,
        (existing?.categories ?? []).filter(
          (value): value is string => typeof value === 'string',
        ),
      );
    }
    if (dto.shop_slug !== undefined) {
      const raw = dto.shop_slug.trim();
      const current = (existing?.shop_slug ?? '').trim();
      if (raw !== current) {
        const nextShopSlug = normalizeBrandSlugInput(raw);
        if (!nextShopSlug) {
          throw new BadRequestException(
            'shop_slug must contain at least one letter or digit.',
          );
        }
        patch.shop_slug = nextShopSlug;
      }
    }
    if (dto.shop_status !== undefined) patch.shop_status = dto.shop_status;
    if (dto.shop_visible !== undefined) patch.shop_visible = dto.shop_visible;
    if (dto.fulfillment_owner !== undefined) {
      patch.fulfillment_owner = dto.fulfillment_owner;
    }
    if (dto.support_email !== undefined)
      patch.support_email = dto.support_email;
    if (dto.support_url !== undefined) patch.support_url = dto.support_url;
    if (dto.return_policy !== undefined)
      patch.return_policy = dto.return_policy;
    if (dto.shipping_policy !== undefined) {
      patch.shipping_policy = dto.shipping_policy;
    }

    const updated = await this.categoryIntegrity.withNormalWrite({
      legacy: async () => {
        await this.assertSlugAvailability(
          patch.brand_slug,
          patch.shop_slug,
          brandId,
        );
        const updated = await this.brandModel.findByIdAndUpdate(
          brandId,
          mongoSetUpdate(patch),
          { returnDocument: 'after', runValidators: true },
        );
        if (!updated) throw new NotFoundException('Brand not found.');
        const variantPatch: Partial<Offer> = {};
        if (dto.is_global !== undefined) variantPatch.is_global = dto.is_global;
        if (dto.default_country !== undefined) {
          variantPatch.default_country = dto.default_country;
        }
        if (Object.keys(variantPatch).length > 0) {
          await this.offerModel.updateMany(
            { brand_id: updated._id },
            { $set: variantPatch },
          );
        }
        return updated;
      },
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation(async (session) => {
          await this.assertSlugAvailability(
            patch.brand_slug,
            patch.shop_slug,
            brandId,
            session,
          );
          for (const url of new Set(
            [dto.logo, dto.logo_circle, dto.banner].filter(
              (value): value is string =>
                typeof value === 'string' && Boolean(value.trim()),
            ),
          )) {
            await this.mediaRegistry.touchAttachInSession(url, session);
          }
          const updated = await this.brandModel.findByIdAndUpdate(
            brandId,
            mongoSetUpdate(patch),
            { returnDocument: 'after', runValidators: true, session },
          );
          if (!updated) throw new NotFoundException('Brand not found.');

          const variantPatch: Partial<Offer> = {};
          if (dto.is_global !== undefined)
            variantPatch.is_global = dto.is_global;
          if (dto.default_country !== undefined)
            variantPatch.default_country = dto.default_country;
          if (Object.keys(variantPatch).length > 0) {
            await this.offerModel.updateMany(
              { brand_id: updated._id },
              { $set: variantPatch },
              { session },
            );
          }
          return updated;
        }),
    });
    await this.recordBrandWriteActivity(
      actor,
      'brand.updated',
      updated,
      access,
      'Updated brand',
    );
    return projectBrandMutationResponse(updated as BrandDocument);
  }

  /**
   * Soft-delete: marks the brand `disabled=true` and disables every variant.
   * Variants stay in the offers collection so historical orders/conversions remain valid.
   *
   * #2875 — refused (409 `BRAND_DELETE_BLOCKED`) while the brand still has
   * linked offers or an active (not undone) grouping record, because the
   * delete would switch every one of those links off. The admin undoes the
   * grouping or unlinks first. `force` (superadmin only, checked by the
   * controller) deletes anyway; the forced delete is recorded before any
   * write, in the same transaction when one is available.
   */
  async softDelete(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: BrandMutationActor,
    options: { force?: boolean } = {},
  ): Promise<{ id: string; disabled: true; forced?: true }> {
    await this.assertExistingBrandMutable(id, access);
    const brandId = requireObjectId(id, 'brand id');
    const force = options.force === true;
    if (force && !actor?.id?.trim()) {
      throw new ForbiddenException(
        'A forced brand delete must come from a signed-in superadmin so it can be recorded.',
      );
    }
    let forced = false;
    const guard = async (session?: ClientSession) => {
      const blockers = await this.brandDeleteBlockers(brandId, session);
      if (!blockers) return;
      if (!force) {
        throw new ConflictException(brandDeleteBlockedBody(blockers));
      }
      forced = true;
      const target = (await this.brandModel
        .findById(
          brandId,
          'brand_name is_global default_country',
          session ? { session } : {},
        )
        .lean()) as {
        brand_name?: string;
        is_global?: boolean;
        default_country?: string;
      } | null;
      await this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor!.id,
          actor_label: actor!.label || actor!.id,
          action: 'brand.disabled.forced',
          entity_type: 'brand',
          entity_id: String(brandId),
          summary: `Force-deleted brand with ${plural(blockers.linkedOffers, 'link')} and ${plural(blockers.activeGroupings.length, 'active grouping')}`,
          metadata: {
            ...activityGeoMetadata(
              target?.is_global ? [] : [target?.default_country ?? ''],
              access,
            ),
            brand_name: target?.brand_name,
            linked_offer_count: blockers.linkedOffers,
            live_linked_offer_count: blockers.liveLinkedOffers,
            active_grouping_ids: blockers.activeGroupings.map(
              (grouping) => grouping.id,
            ),
          },
        },
        session,
      );
    };
    const result = await this.categoryIntegrity.withNormalWrite({
      legacy: async () => {
        await guard();
        const brand = await this.brandModel.findById(brandId);
        if (!brand) throw new NotFoundException('Brand not found.');
        brand.disabled = true;
        // #3981: a deleted brand keeps no switch-off record, so it can never
        // be switched on again.
        brand.switched_off = undefined;
        await brand.save();
        await this.offerModel.updateMany(
          { brand_id: brand._id },
          { $set: { disabled: true } },
        );
        return { id: String(brand._id), disabled: true };
      },
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation(async (session) => {
          await guard(session);
          const brand = await this.brandModel.findByIdAndUpdate(
            brandId,
            { $set: { disabled: true }, $unset: { switched_off: 1 } },
            { returnDocument: 'after', session },
          );
          if (!brand) throw new NotFoundException('Brand not found.');
          await this.offerModel.updateMany(
            { brand_id: brand._id },
            { $set: { disabled: true } },
            { session },
          );
          return { id: String(brand._id), disabled: true };
        }),
    });
    if (actor?.id?.trim()) {
      const disabled = await this.brandModel.findById(brandId).lean();
      await this.recordBrandWriteActivity(
        actor,
        'brand.disabled',
        disabled ?? { _id: result.id },
        access,
        forced ? 'Disabled brand (forced)' : 'Disabled brand',
      );
    }
    return forced
      ? { id: result.id, disabled: true, forced: true }
      : { id: result.id, disabled: true };
  }

  /**
   * #3981: switch a brand off with a recorded reason, or back on.
   *
   * Member reads hide a program by its own `disabled` flag (browse, shop
   * detail and the mint path), not by the brand's, so switching off switches
   * off every program of the brand that is on and records exactly which ones
   * on the brand, with the reason and the admin. Switching on shows those
   * programs again, only while they are still linked to this brand and still
   * off, and removes the record. Links (`brand_id`), main links, review
   * status, partner state, conversions and missing-conversion claims are not
   * written. Unlike `softDelete`, nothing blocks it: the programs are kept.
   *
   * Same scope as the delete. Each switch is one admin activity event, in the
   * same transaction as the writes once integrity v2 is active.
   */
  async switchBrand(
    id: string,
    input: AdminV2BrandSwitchRequest,
    access: AdminGeoAccess,
    actor: BrandMutationActor,
  ): Promise<AdminV2BrandSwitchResponse> {
    const brandId = requireObjectId(id, 'brand id');
    const admin = this.requireMutationActor(actor);
    const on = input.on === true;
    const reason = switchReason(input.reason, on);
    await this.assertExistingBrandMutable(id, access);
    const brand = (await this.brandModel
      .findById(
        brandId,
        'brand_name is_global default_country disabled switched_off',
      )
      .lean()) as SwitchTarget | null;
    if (!brand) throw new NotFoundException('Brand not found.');
    const name = brand.brand_name?.trim() || 'This brand';
    const geo = activityGeoMetadata(
      brand.is_global ? [] : [brand.default_country ?? ''],
      access,
    );
    const event = {
      actor_type: 'admin' as const,
      actor_id: admin.id,
      actor_label: admin.label,
      entity_type: 'brand',
      entity_id: String(brandId),
    };

    if (!on) {
      if (brand.disabled === true || brand.switched_off) {
        throw new ConflictException(brandAlreadyOffBody(name));
      }
      const record: BrandSwitchedOff = {
        reason,
        by_id: admin.id,
        by: admin.label,
        at: new Date(),
        offer_ids: [],
      };
      const switchOff = async (session?: ClientSession) => {
        const options = session ? { session } : {};
        const live = (await this.offerModel
          .find({ brand_id: brandId, disabled: { $ne: true } }, '_id', options)
          .lean()) as unknown as Array<{ _id: Types.ObjectId }>;
        record.offer_ids = (live ?? []).map((row) => row._id);
        // The event first, as the forced delete does: before integrity v2
        // there is no transaction, and a switch must never land unrecorded.
        await this.adminActivity.appendRequired(
          {
            ...event,
            action: 'brand.switched_off',
            summary: `Switched the brand off: ${reason}`,
            metadata: {
              ...geo,
              brand_name: brand.brand_name,
              reason,
              program_count: record.offer_ids.length,
            },
          },
          session,
        );
        // Then the brand, with the record, before any program: two admins
        // switching it off at once cannot both record a hidden set, and if
        // hiding the programs fails the record still names every one of them
        // (switching on and off again finishes it).
        const claimed = await this.brandModel
          .findOneAndUpdate(
            {
              _id: brandId,
              disabled: { $ne: true },
              switched_off: { $exists: false },
            },
            { $set: { disabled: true, switched_off: record } },
            { returnDocument: 'after', ...options },
          )
          .lean();
        if (!claimed) throw new ConflictException(brandAlreadyOffBody(name));
        if (record.offer_ids.length > 0) {
          await this.offerModel.updateMany(
            {
              _id: { $in: record.offer_ids },
              brand_id: brandId,
              disabled: { $ne: true },
            },
            { $set: { disabled: true } },
            options,
          );
        }
      };
      await this.categoryIntegrity.withNormalWrite({
        legacy: () => switchOff(),
        enforced: () =>
          this.categoryIntegrity.withIntegrityMutation((session) =>
            switchOff(session),
          ),
      });
      return {
        id: String(brandId),
        on: false,
        programs: record.offer_ids.length,
        switched_off: switchedOffView(record),
      };
    }

    if (!brand.switched_off) {
      throw new ConflictException(brandNotSwitchedOffBody(name, brand));
    }
    const switchOn = async (session?: ClientSession) => {
      const options = session ? { session } : {};
      // Read again in the write (and on every retry of it): another switch
      // or a delete may have landed since the read above.
      const current = (await this.brandModel
        .findById(brandId, 'disabled switched_off', options)
        .lean()) as SwitchTarget | null;
      const cleared = current?.switched_off;
      if (!cleared) {
        throw new ConflictException(
          brandNotSwitchedOffBody(name, current ?? brand),
        );
      }
      // DELETE /brand/:id now clears the record, but a brand deleted before
      // it did still carries one, so a delete since the switch-off is also
      // read from the events the delete records. Switching on must not bring
      // a deleted brand back.
      if (await this.deletedSince(brandId, cleared.at)) {
        throw new ConflictException(brandDeletedAfterSwitchOffBody(name));
      }
      // Exactly the programs the switch-off hid that are still this brand's
      // and still off.
      const hidden = cleared.offer_ids ?? [];
      const restorable =
        hidden.length > 0
          ? ((await this.offerModel
              .find(
                { _id: { $in: hidden }, brand_id: brandId, disabled: true },
                '_id',
                options,
              )
              .lean()) as unknown as Array<{ _id: Types.ObjectId }>)
          : [];
      const ids = (restorable ?? []).map((row) => row._id);
      await this.adminActivity.appendRequired(
        {
          ...event,
          action: 'brand.switched_on',
          summary: reason
            ? `Switched the brand on again: ${reason}`
            : 'Switched the brand on again',
          metadata: {
            ...geo,
            brand_name: brand.brand_name,
            ...(reason ? { reason } : {}),
            program_count: ids.length,
            switched_off_program_count: hidden.length,
            switched_off_reason: cleared.reason,
            switched_off_by: cleared.by,
            switched_off_at: cleared.at,
          },
        },
        session,
      );
      // The programs before the record: if this fails part-way before
      // integrity v2, the record is still there and a retry restores the rest.
      if (ids.length > 0) {
        await this.offerModel.updateMany(
          { _id: { $in: ids }, brand_id: brandId, disabled: true },
          { $set: { disabled: false } },
          options,
        );
      }
      const switchedOn = await this.brandModel
        .findOneAndUpdate(
          { _id: brandId, 'switched_off.at': cleared.at },
          { $set: { disabled: false }, $unset: { switched_off: 1 } },
          { returnDocument: 'after', ...options },
        )
        .lean();
      if (!switchedOn) {
        // Before integrity v2 only: another request switched it since the
        // read above. Say what it is now.
        const now = (await this.brandModel
          .findById(brandId, 'disabled switched_off', options)
          .lean()) as SwitchTarget | null;
        throw new ConflictException(
          now?.switched_off
            ? brandAlreadyOffBody(name)
            : brandNotSwitchedOffBody(name, now ?? brand),
        );
      }
      return ids.length;
    };
    const programs = await this.categoryIntegrity.withNormalWrite({
      legacy: () => switchOn(),
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation((session) =>
          switchOn(session),
        ),
    });
    return { id: String(brandId), on: true, programs, switched_off: null };
  }

  /**
   * #3981: the brands among `rows` deleted after they were switched off. They
   * still carry the record (DELETE predates the switch), but an admin read
   * must show them as deleted, not as switched off. Only a disabled row with
   * a record is checked.
   */
  private async deletedAfterSwitchOff(
    rows: readonly SwitchRead[],
  ): Promise<Set<string>> {
    const deleted = new Set<string>();
    for (const row of rows) {
      const at = row.switched_off?.at;
      if (row.disabled !== true || !at || row._id == null) continue;
      const id = new Types.ObjectId(String(row._id));
      if (await this.deletedSince(id, at)) deleted.add(String(row._id));
    }
    return deleted;
  }

  /**
   * #3981: whether DELETE /brand/:id ran on this brand at or after `since`,
   * read from the events `softDelete` records. Head office access: any delete
   * counts, whatever the markets of the admin asking.
   */
  private async deletedSince(
    brandId: Types.ObjectId,
    since: Date,
  ): Promise<boolean> {
    for (const action of BRAND_DELETE_ACTIONS) {
      const { total } = await this.adminActivity.list(
        {
          entity_type: 'brand',
          entity_id: String(brandId),
          action,
          from: new Date(since).toISOString(),
          limit: 1,
        },
        HQ_ACCESS,
      );
      if (total > 0) return true;
    }
    return false;
  }

  /**
   * What a delete of this brand would cost without blocking it (#2875 slice
   * B): an applied grouping that moved links out of this brand puts them
   * back here on Undo, but Undo never puts a link into a deleted brand, so
   * after a delete that Undo leaves them where they are and the brand cannot
   * be restored exactly. The admin sees this before confirming the delete.
   */
  async deleteWarnings(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<{ warnings: string[] }> {
    const brandId = requireObjectId(id, 'brand id');
    await this.assertExistingBrandMutable(id, access);
    const groupings = (await this.brandGroupingModel
      .find(
        { status: 'applied', 'links.before_brand_id': brandId },
        '_id country brand_after links',
      )
      .sort({ applied_at: -1 })
      .limit(20)
      .lean()) as unknown as Array<{
      country?: unknown;
      brand_after?: { brand_name?: unknown } | null;
      links?: Array<{ before_brand_id?: unknown }>;
    }> | null;
    const warnings = (groupings ?? []).map((grouping) => {
      const moved = (grouping.links ?? []).filter(
        (link) => String(link.before_brand_id ?? '') === String(brandId),
      ).length;
      const name = grouping.brand_after?.brand_name;
      const into =
        typeof name === 'string' && name.trim() ? name.trim() : 'a brand';
      const country =
        typeof grouping.country === 'string' && grouping.country
          ? ` (${grouping.country})`
          : '';
      return `Grouping into ${into}${country} moved ${plural(moved, 'link')} out of this brand. If you delete this brand, undoing that grouping leaves ${moved === 1 ? 'that link' : 'those links'} in ${into}, so this brand cannot be put back exactly.`;
    });
    return { warnings };
  }

  /**
   * What a delete of this brand would break (#2875): its linked offers (all
   * of them are switched off) and its grouping records that were not undone.
   * `null` when nothing blocks the delete.
   */
  private async brandDeleteBlockers(
    brandId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<BrandDeleteBlockers | null> {
    const options = session ? { session } : {};
    // Sequential, not Promise.all: operations inside one transaction session
    // must not run concurrently.
    const linkedOffers = await this.offerModel.countDocuments(
      { brand_id: brandId },
      options,
    );
    const liveLinkedOffers = linkedOffers
      ? await this.offerModel.countDocuments(
          { brand_id: brandId, disabled: { $ne: true } },
          options,
        )
      : 0;
    const groupings = await this.brandGroupingModel
      .find({ brand_id: brandId, status: 'applied' }, '_id country', options)
      .sort({ applied_at: -1 })
      .limit(20)
      .lean();
    const activeGroupings = (
      (groupings ?? []) as Array<{ _id: unknown; country?: unknown }>
    ).map((row) => ({
      id: String(row._id),
      country: typeof row.country === 'string' ? row.country : '',
    }));
    if (linkedOffers === 0 && activeGroupings.length === 0) return null;
    return { linkedOffers, liveLinkedOffers, activeGroupings };
  }

  private async recordBrandWriteActivity(
    actor: BrandMutationActor | undefined,
    action: string,
    brand: {
      _id?: unknown;
      brand_name?: string;
      is_global?: boolean;
      default_country?: string;
    },
    access: AdminGeoAccess,
    summary: string,
  ) {
    if (!actor?.id?.trim()) return;
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label || actor.id,
      action,
      entity_type: 'brand',
      entity_id: String(brand._id ?? ''),
      summary,
      metadata: {
        ...activityGeoMetadata(
          brand.is_global ? [] : [brand.default_country ?? ''],
          access,
        ),
        brand_name: brand.brand_name,
      },
    });
  }
}

type BrandDeleteBlockers = {
  linkedOffers: number;
  liveLinkedOffers: number;
  activeGroupings: Array<{ id: string; country: string }>;
};

/** A stored brand as the admin reads see it (#3981). */
type SwitchRead = {
  _id?: unknown;
  disabled?: boolean;
  switched_off?: BrandSwitchedOff | null;
};

/** The fields `switchBrand` reads (#3981). */
type SwitchTarget = {
  brand_name?: string;
  is_global?: boolean;
  default_country?: string;
  disabled?: boolean;
  switched_off?: BrandSwitchedOff | null;
};

/**
 * The trimmed reason (#3981): required to switch off, optional to switch on.
 * `SwitchBrandDto` checks the same over HTTP; this keeps any other caller
 * from switching a brand off without one.
 */
function switchReason(value: unknown, on: boolean): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (!on && !reason) {
    throw new BadRequestException(
      ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE,
    );
  }
  if ([...reason].length > ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH) {
    throw new BadRequestException(
      `reason must be shorter than or equal to ${ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH} characters`,
    );
  }
  return reason;
}

/** What an admin may see of a switch-off record: never the program ids. */
function switchedOffView(record: BrandSwitchedOff): AdminV2BrandSwitchedOff {
  return {
    reason: record.reason,
    by: record.by,
    at: new Date(record.at).toISOString(),
    program_count: record.offer_ids?.length ?? 0,
  };
}

/**
 * An admin brand read (#3981): a switch-off record is shown as who, when, why
 * and how many programs; the program ids stay server-side. A brand deleted
 * after it was switched off shows no record: it is deleted.
 */
function adminBrandView<T extends { switched_off?: BrandSwitchedOff | null }>(
  brand: T,
  deletedAfterSwitchOff = false,
): Omit<T, 'switched_off'> & { switched_off?: AdminV2BrandSwitchedOff } {
  const { switched_off: record, ...rest } = brand;
  return record && !deletedAfterSwitchOff
    ? { ...rest, switched_off: switchedOffView(record) }
    : rest;
}

/** The actions `softDelete` records for a delete (#2875), forced or not. */
const BRAND_DELETE_ACTIONS = ['brand.disabled.forced', 'brand.disabled'];

function brandDeletedAfterSwitchOffBody(name: string) {
  return {
    code: 'BRAND_DELETED_AFTER_SWITCH_OFF',
    message: `${name} was deleted after it was switched off, so it cannot be switched on again here.`,
  };
}

function brandAlreadyOffBody(name: string) {
  return {
    code: 'BRAND_ALREADY_OFF',
    message: `${name} is already switched off.`,
  };
}

function brandNotSwitchedOffBody(name: string, brand: SwitchTarget) {
  return {
    code: 'BRAND_NOT_SWITCHED_OFF',
    message:
      brand.disabled === true
        ? `${name} was deleted, not switched off, so there is no record of which programs to switch back on.`
        : `${name} is already on.`,
  };
}

/** Machine code of the 409 a blocked brand delete returns (#2875). */
const BRAND_DELETE_BLOCKED = 'BRAND_DELETE_BLOCKED';

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/**
 * The 409 body: a sentence the admin can act on (the admin shows `message`
 * as is), plus the counts behind it.
 */
function brandDeleteBlockedBody(blockers: BrandDeleteBlockers) {
  const reasons: string[] = [];
  if (blockers.activeGroupings.length > 0) {
    const countries = [
      ...new Set(
        blockers.activeGroupings
          .map((grouping) => grouping.country)
          .filter(Boolean),
      ),
    ];
    reasons.push(
      `It was made with the grouping tool (${plural(
        blockers.activeGroupings.length,
        'active grouping',
      )}${countries.length ? ` in ${countries.join(', ')}` : ''}). Undo the grouping in Brands > Group links first.`,
    );
  }
  if (blockers.linkedOffers > 0) {
    reasons.push(
      `It still has ${plural(blockers.linkedOffers, 'link')} (${blockers.liveLinkedOffers} live), and deleting it would switch every one of them off. Unlink them from this brand first.`,
    );
  }
  return {
    code: BRAND_DELETE_BLOCKED,
    message: `This brand cannot be deleted. ${reasons.join(' ')} A superadmin can still delete it with force, which switches all its links off.`,
    linked_offer_count: blockers.linkedOffers,
    live_linked_offer_count: blockers.liveLinkedOffers,
    active_grouping_ids: blockers.activeGroupings.map(
      (grouping) => grouping.id,
    ),
  };
}
