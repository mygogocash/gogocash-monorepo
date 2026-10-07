import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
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
import { Brand, BrandDocument } from './schemas/brand.schema';
import { Offer, OfferDocument } from '../offer/schemas/offer.schema';
import { ACTIVE_OFFER_FILTER } from '../offer/active-offer-filter';
import {
  assertCashbackAllowedAnswered,
  cashbackAllowedAnswerToSave,
} from '../offer/cashback-allowed';
import { PUBLIC_LIST_EXCLUDED_FIELDS_SELECT } from '../offer/public-offer-projection';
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
import {
  projectBrandPresentation,
  projectIntegrationWithBrandPresentation,
} from './brand-presentation';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { BrandGrouping } from 'src/admin/brand-grouping/brand-grouping.schema';
import {
  AFFILIATE_COMMERCIAL_SYNC_FIELDS,
  buildManagedAffiliateRefreshPatch,
  type ManagedAffiliateSource,
} from 'src/affiliate/affiliate-commercial-sync';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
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
export interface BrandWithVariants extends BrandLean {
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
  brand: BrandLean;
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

/**
 * Slugify a brand name into a URL-safe identifier.
 * - lowercase, ASCII-folded (drop diacritics)
 * - non-alphanumerics collapsed to single underscore
 * - trim leading/trailing underscores
 *
 * Mirrors the customer-app `slugifyBrandForLookup` so generated slugs line up
 * with `lookup_value` stems used for the dedupe heuristic.
 */
function slugifyBrand(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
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

/**
 * Mutation queries return hydrated Mongoose documents, whereas the public
 * presentation projector deliberately operates on plain JSON-shaped records.
 * Keep all Brand API responses behind the same R2-origin boundary as reads.
 */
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
    private readonly catalogService: CatalogService,
    private readonly categoryIntegrity: CategoryIntegrityService,
    private readonly mediaRegistry: PolicyMediaAssetRegistryService,
    private readonly policyMediaWrite: PolicyMediaWriteService,
    private readonly adminActivity: AdminActivityService,
    private readonly affiliateProviders: AffiliateProviderRegistry,
    @InjectModel(BrandGrouping.name)
    private readonly brandGroupingModel: Model<BrandGrouping>,
  ) {}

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
    if (dto.is_global && !dto.default_country) {
      throw new BadRequestException(
        'Global brands must specify a `default_country` so customers without a dedicated variant can be routed to it.',
      );
    }
    const created = await this.categoryIntegrity.withNormalWrite({
      legacy: async () => {
        const existing = await this.brandModel
          .findOne({ brand_slug: slug })
          .lean();
        if (existing) {
          throw new ConflictException(
            `A brand with slug "${slug}" already exists. Pass a different brand_slug or update the existing record.`,
          );
        }
        return this.brandModel.create({ ...dto, brand_slug: slug });
      },
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutation(async (session) => {
          const existing = await this.brandModel
            .findOne({ brand_slug: slug })
            .session(session)
            .lean();
          if (existing) {
            throw new ConflictException(
              `A brand with slug "${slug}" already exists. Pass a different brand_slug or update the existing record.`,
            );
          }
          for (const url of new Set(
            [dto.logo, dto.logo_circle, dto.banner].filter(
              (value): value is string =>
                typeof value === 'string' && Boolean(value.trim()),
            ),
          )) {
            await this.mediaRegistry.touchAttachInSession(url, session);
          }
          const created = await this.brandModel.create(
            [{ ...dto, brand_slug: slug }],
            { session },
          );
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
    if (dto.is_global && !dto.default_country) {
      throw new BadRequestException(
        'Global brands must specify a `default_country` so customers without a dedicated variant can be routed to it.',
      );
    }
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
        categories: dto.categories ?? [],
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
        const existing = await this.brandModel
          .findOne({ brand_slug: slug })
          .session(session)
          .lean();
        if (existing) {
          throw new ConflictException(
            `A brand with slug "${slug}" already exists. Pass a different brand_slug or update the existing record.`,
          );
        }
        const created = await this.brandModel.create(
          [
            {
              ...dto,
              _id: ownerId,
              brand_slug: slug,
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
    const variantCountryTokens = countryIsoInTokens(listCountry);
    const countryClause = countryEligibilityClause(listCountry);
    if (countryClause) {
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
      filter._id = { $in: eligibleBrandIds };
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
    const brands: BrandWithVariants[] = brandsRaw
      .map((b) => ({
        ...projectBrandPresentation(b as BrandLean),
        variants: (variantsByBrand.get(String(b._id)) ?? []).map((variant) =>
          projectIntegrationWithBrandPresentation(
            b as BrandLean,
            variant as VariantLean,
          ),
        ) as VariantLean[],
      }))
      .filter((b) => (variantCountryTokens ? b.variants.length > 0 : true))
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
    return {
      ...projectBrandPresentation(brand as BrandLean),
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
      .findOne({ brand_slug: brandSlug, disabled: false })
      .lean();
    if (!rawBrand) throw new NotFoundException('Brand not found.');
    const brand = rawBrand as BrandLean;
    if (brand.route_mode === 'route-priority') {
      const variant = await this.resolveRoutedVariant(brand, userCountry);
      return {
        brand: projectBrandPresentation(brand),
        variant: projectIntegrationWithBrandPresentation(brand, variant),
      };
    }
    // #3130 — signed-out route: never return the raw partner link.
    const variants = await this.offerModel
      .find({
        brand_id: brand._id,
        ...ACTIVE_OFFER_FILTER,
      })
      .select(PUBLIC_LIST_EXCLUDED_FIELDS_SELECT)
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
          brand: projectBrandPresentation(brandLean),
          variant: projectIntegrationWithBrandPresentation(
            brandLean,
            variant as VariantLean,
          ),
        };
      }
    }
    const defaultTokens = countryIsoInTokens(brand.default_country);
    if (defaultTokens) {
      const variant = variants.find((v) => matches(v as Offer, defaultTokens));
      if (variant) {
        return {
          brand: projectBrandPresentation(brandLean),
          variant: projectIntegrationWithBrandPresentation(
            brandLean,
            variant as VariantLean,
          ),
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
      // #3130 — feeds the signed-out resolve route; no raw partner link.
      .select(PUBLIC_LIST_EXCLUDED_FIELDS_SELECT)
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
      if (dto.source !== 'manual') {
        throw new BadRequestException(
          'A pasted tracking link must remain a manual integration until its provider identity is verified.',
        );
      }
      if (!dto.tracking_link) {
        throw new BadRequestException(
          'Manual integrations require a tracking_link.',
        );
      }
      const trackingLink = assertSafeTrackingLink(dto.tracking_link);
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
            description: '',
            preview_url: trackingLink,
            currency: dto.currency?.trim().toUpperCase() || 'THB',
            lookup_value: `${brand.brand_slug}_manual_${manualId}`,
            validation_terms: 0,
            payment_terms: 0,
            datetime_updated: new Date(),
            datetime_created: new Date(),
            marketplace_store_offer: false,
            categories: '',
            countries: countries.join(', '),
            countries_iso: countriesToIso2Tokens(countries.join(', ')),
            commissions: [],
            special_commissions: [],
            tracking_link: trackingLink,
            commission_tracking: 'manual',
            tracking_type: 'link',
            directory_page: trackingLink,
            disabled: false,
            commission_store: dto.commission_store ?? 0,
            max_cap:
              typeof dto.max_cap === 'number' && dto.max_cap > 0
                ? dto.max_cap
                : null,
            product_type: [],
            source: 'manual',
            sync_mode: 'manual',
            affiliate_network_id: dto.affiliate_network_id?.trim() || null,
            status: 'approved',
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
      assertCashbackAllowedAnswered(
        cashbackAllowed ?? candidate.cashback_allowed,
      );
    }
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
      {
        $set: {
          brand_id: brandId,
          sync_mode: 'managed',
          provider_external_id: providerExternalId,
          offer_name: brand.brand_name,
          offer_name_display: brand.brand_name,
          description: brand.description ?? '',
          categories: (brand.categories ?? []).join(', '),
          lookup_value: brand.brand_slug,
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
        },
      },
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
      .select('status disabled cashback_allowed')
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
  }

  async updateIntegration(
    id: string,
    integrationIdValue: string,
    dto: UpdateAffiliateIntegrationDto,
    actor: BrandMutationActor,
  ): Promise<VariantLean> {
    const brandId = requireObjectId(id, 'brand id');
    const integrationId = requireObjectId(integrationIdValue, 'integration id');
    const auditActor = this.requireMutationActor(actor);
    const brand = await this.brandModel.findById(brandId).lean();
    if (!brand) throw new NotFoundException('Brand not found.');
    const patch: Record<string, unknown> = {};
    if (dto.tracking_link !== undefined) {
      patch.tracking_link = assertSafeTrackingLink(dto.tracking_link);
    }
    if (dto.partner_availability !== undefined) {
      patch.partner_availability = dto.partner_availability;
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
    if (dto.approved === true || dto.enabled === true) {
      await this.assertIntegrationGoLiveAnswered(brandId, integrationId, dto);
    }
    const updated = await this.offerModel.findOneAndUpdate(
      { _id: integrationId, brand_id: brandId },
      { $set: patch },
      { returnDocument: 'after', runValidators: true },
    );
    if (!updated)
      throw new NotFoundException('Affiliate integration not found.');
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
    return projectIntegrationMutationResponse(brand as BrandLean, updated);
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
      return this.persistIntegrationSyncOutcome(
        brandId,
        integrationId,
        source,
        auditActor,
        'succeeded',
        null,
        buildManagedAffiliateRefreshPatch(refreshed),
      );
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
      ...(state === 'succeeded' ? { partner_availability: 'available' } : {}),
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
      partner_availability:
        updated.partner_availability ??
        (state === 'succeeded' ? 'available' : 'unknown'),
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
      brand_id: { $exists: false },
      source: source
        ? (source as (typeof managedSources)[number])
        : { $in: [...managedSources] },
      sync_mode: { $ne: 'manual' },
    };
    if (search?.trim()) {
      const matcher = mongoCaseInsensitiveRegex(search);
      filter.$or = [
        { partner_display_name: matcher },
        { offer_name: matcher },
        { provider_external_id: matcher },
      ];
    }
    return this.offerModel
      .find(filter)
      .select(
        // #3112: cashback_allowed lets the Create Brand form show a stored
        // "Partner allows cashback" answer and ask only when it is unanswered.
        '_id source offer_id merchant_id provider_external_id partner_display_name partner_availability partner_last_synced_at status disabled cashback_allowed',
      )
      .sort({ partner_display_name: 1, offer_name: 1, _id: 1 })
      .limit(100)
      .lean();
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
    if (
      !isHqCountrySet(access.countrySet) &&
      (dto.is_global !== undefined || dto.default_country !== undefined)
    ) {
      const existing = await this.brandModel.findById(brandId).lean();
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
    if (dto.brand_slug !== undefined) patch.brand_slug = dto.brand_slug;
    if (dto.default_country !== undefined)
      patch.default_country = dto.default_country;
    if (dto.is_global !== undefined) patch.is_global = dto.is_global;
    if (dto.logo !== undefined) patch.logo = dto.logo;
    if (dto.logo_circle !== undefined) patch.logo_circle = dto.logo_circle;
    if (dto.banner !== undefined) patch.banner = dto.banner;
    if (dto.description !== undefined) patch.description = dto.description;
    if (dto.categories !== undefined) patch.categories = dto.categories;
    if (dto.shop_slug !== undefined) patch.shop_slug = dto.shop_slug;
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
        if (dto.brand_slug) {
          const slug = dto.brand_slug.trim();
          const conflict = await this.brandModel
            .findOne({ brand_slug: slug, _id: { $ne: brandId } })
            .lean();
          if (conflict) {
            throw new ConflictException(
              `Slug "${slug}" is already used by another brand.`,
            );
          }
        }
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
          if (dto.brand_slug) {
            const slug = dto.brand_slug.trim();
            const conflict = await this.brandModel
              .findOne({ brand_slug: slug, _id: { $ne: brandId } })
              .session(session)
              .lean();
            if (conflict) {
              throw new ConflictException(
                `Slug "${slug}" is already used by another brand.`,
              );
            }
          }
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
            { $set: { disabled: true } },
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
