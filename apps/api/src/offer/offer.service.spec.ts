import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import sharp from 'sharp';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Types } from 'mongoose';
import { MISSING_ORDER_CLAIM_MAX_AGE_DAYS } from './offer.service';
import { OfferService } from './offer.service';
import { Offer } from './schemas/offer.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Category } from './schemas/category.schema';
import { Coupon } from './schemas/coupon.schema';
import { FavoriteOffer } from './schemas/favorite-offer.schema';
import { Banner } from './schemas/banner.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from './schemas/specific-page-banner.schema';
import { TopBrandConfig } from './schemas/top-brand-config.schema';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';
import { MissionOrder } from './schemas/missing-order.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User } from 'src/user/schemas/user.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { Quest } from 'src/point/schemas/quest.schema';
import { FeaturedSearchTerm } from 'src/admin/search/schemas/featured-term.schema';
import { SearchBoostRule } from 'src/admin/search/schemas/boost-rule.schema';
import { SearchBlacklist } from 'src/admin/search/schemas/blacklist.schema';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { buildMissionOrderDedupeKey } from './mission-order.contract';

/**
 * A chainable Mongoose query stub. Each builder method returns `this` so that
 * `.find().skip().limit().exec()` / `.lean()` / `.sort()` chains resolve to the
 * configured terminal value. `result` is what `exec`/`lean` resolve to.
 */
function makeQuery(result: unknown) {
  const q: Record<string, jest.Mock> = {};
  for (const m of [
    'find',
    'skip',
    'limit',
    'populate',
    'sort',
    'select',
    'session',
    'read',
  ]) {
    q[m] = jest.fn().mockReturnValue(q);
  }
  q.exec = jest.fn().mockResolvedValue(result);
  q.lean = jest.fn().mockResolvedValue(result);
  return q;
}

/**
 * #3130 — like `makeQuery`, but `.select()` is applied the way Mongo applies a
 * projection string: all `-field` tokens exclude, otherwise the listed fields
 * (plus `_id`) are kept. `makeQuery` hands rows back untouched, which cannot
 * prove that a projection keeps a field out of a public response.
 */
function makeProjectingQuery(
  result: Record<string, unknown>[] | Record<string, unknown> | null,
) {
  const q = makeQuery(null);
  let projection = '';
  q.select = jest.fn((value: unknown) => {
    projection = String(value ?? '');
    return q;
  });
  const project = (row: Record<string, unknown>) => {
    const tokens = projection.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return { ...row };
    if (tokens.every((token) => token.startsWith('-'))) {
      const kept = { ...row };
      for (const token of tokens) delete kept[token.slice(1)];
      return kept;
    }
    const kept: Record<string, unknown> = {};
    for (const field of ['_id', ...tokens]) {
      if (row[field] !== undefined) kept[field] = row[field];
    }
    return kept;
  };
  const resolve = async () =>
    Array.isArray(result) ? result.map(project) : result && project(result);
  q.exec = jest.fn(resolve);
  q.lean = jest.fn(resolve);
  return q;
}

/**
 * #1433 — a purchase date inside the claim window, computed rather than pinned.
 *
 * These fixtures used absolute dates ('2026-01-01'), which silently aged past
 * the 90-day window the service now enforces and started failing tests that
 * have nothing to do with date policy. Relative keeps them honest.
 */
const RECENT_PURCHASE_DATE_ISO = new Date(
  Date.now() - 7 * 24 * 60 * 60 * 1000,
).toISOString();

/**
 * Computed ONCE at module load, not per call: tests use this both as the input
 * and as the expected persisted value, and a fresh `Date.now()` per call
 * differs by milliseconds between the two.
 */
function recentPurchaseDateIso(): string {
  return RECENT_PURCHASE_DATE_ISO;
}

describe('OfferService', () => {
  let service: OfferService;

  // Mongoose model mocks — partial jest.fn() objects, no real DB.
  let offerModel: any;
  let brandModel: any;
  let deeplinkModel: any;
  let userModel: any;
  let categoryModel: any;
  let couponModel: any;
  let favoriteOfferModel: any;
  let bannerModel: any;
  let allBrandBannerModel: any;
  let specificPageBannerModel: any;
  let topBrandConfigModel: any;
  let landingRailConfigModel: any;
  let conversionModel: any;
  let cacheManager: any;
  let missionOrderModel: any;
  let trackingTapModel: any;
  let questModel: any;
  let featuredSearchModel: any;
  let searchBoostModel: any;
  let searchBlacklistModel: any;
  let storedMediaService: { upload: jest.Mock; deleteStored: jest.Mock };
  let policyMediaWrite: { execute: jest.Mock };
  let policyMediaRegistry: { touchAttachInSession: jest.Mock };
  let policyMediaCleanup: {
    journalCommandOwnedAssets: jest.Mock;
    processRequest: jest.Mock;
  };
  let categoryIntegrity: {
    withNormalWrite: jest.Mock;
    assertPolicyCategoryAssignmentReady: jest.Mock;
    withPolicyCategoryAssignment: jest.Mock;
    withIntegrityMutation: jest.Mock;
    policyCategoryAssignmentInSession: jest.Mock;
  };
  let analytics: { capture: jest.Mock };

  beforeEach(async () => {
    analytics = { capture: jest.fn().mockResolvedValue(undefined) };
    offerModel = {
      find: jest.fn().mockReturnValue(makeQuery([])),
      findById: jest.fn(),
      findByIdAndDelete: jest.fn(),
      // createAdminOffer rolls extra_store back via .findByIdAndUpdate(...).exec()
      // when the curated Top brands list rejects the offer (#475).
      findByIdAndUpdate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      }),
      findOneAndDelete: jest.fn().mockResolvedValue({ _id: 'deleted-offer' }),
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      findOne: jest.fn(),
      create: jest.fn().mockResolvedValue([{ _id: 'created-offer' }]),
      countDocuments: jest.fn().mockResolvedValue(0),
      collection: {
        indexes: jest.fn().mockResolvedValue([]),
        dropIndex: jest.fn().mockResolvedValue(undefined),
      },
    };
    brandModel = { find: jest.fn().mockReturnValue(makeQuery([])) };
    // `exists` defaults to "no row": the #3112 delete guard reads it.
    deeplinkModel = {
      find: jest.fn().mockReturnValue(makeQuery([])),
      exists: jest.fn().mockReturnValue(makeQuery(null)),
    };
    userModel = { findOne: jest.fn() };
    categoryModel = { find: jest.fn().mockReturnValue(makeQuery([])) };
    couponModel = {
      find: jest.fn().mockReturnValue(makeQuery([])),
      countDocuments: jest.fn().mockResolvedValue(0),
      findByIdAndUpdate: jest.fn().mockResolvedValue({}),
      findOneAndUpdate: jest.fn().mockResolvedValue({}),
      exists: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    };
    favoriteOfferModel = {
      findOne: jest.fn(),
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
      find: jest.fn().mockReturnValue(makeQuery([])),
      countDocuments: jest.fn().mockResolvedValue(0),
    };
    bannerModel = { findOne: jest.fn() };
    allBrandBannerModel = { findOne: jest.fn() };
    specificPageBannerModel = { findOne: jest.fn() };
    // #498 — default: no conversions → the Top Brands fill produces nothing, so
    // fully/short-curated tests keep asserting only the admin brands.
    conversionModel = {
      aggregate: jest.fn().mockResolvedValue([]),
      exists: jest.fn().mockReturnValue(makeQuery(null)),
    };
    trackingTapModel = { exists: jest.fn().mockReturnValue(makeQuery(null)) };
    cacheManager = {
      get: jest.fn().mockResolvedValue(undefined),
      set: jest.fn().mockResolvedValue(undefined),
    };
    topBrandConfigModel = {
      // syncOfferTopBrandMembership calls .findOne().lean().exec(); default to
      // "no curated config yet". makeQuery() is not reusable here because its
      // .lean() resolves rather than returning an exec-able chain.
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        }),
      }),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    landingRailConfigModel = {
      find: jest.fn().mockReturnValue(makeQuery([])),
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        }),
      }),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
    };
    // missionOrderModel is used BOTH as a constructor (`new this.missionOrderModel(...)`)
    // and as a static query holder (`this.missionOrderModel.find(...)`), so the
    // mock must be a callable with static query methods attached.
    missionOrderModel = jest.fn();
    missionOrderModel.find = jest.fn().mockReturnValue(makeQuery([]));
    missionOrderModel.countDocuments = jest.fn().mockResolvedValue(0);
    missionOrderModel.exists = jest.fn().mockReturnValue(makeQuery(null));
    questModel = { findOne: jest.fn().mockReturnValue(makeQuery(null)) };
    featuredSearchModel = {
      find: jest.fn().mockReturnValue({
        sort: jest
          .fn()
          .mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      }),
    };
    searchBoostModel = {
      find: jest
        .fn()
        .mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
    };
    searchBlacklistModel = {
      find: jest
        .fn()
        .mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
    };
    storedMediaService = {
      upload: jest
        .fn()
        .mockResolvedValue(
          'https://storage.googleapis.com/gogocash-catalog-staging/brands/logo.png',
        ),
      deleteStored: jest.fn().mockResolvedValue(undefined),
    };
    categoryIntegrity = {
      withNormalWrite: jest.fn(({ enforced }) => enforced()),
      assertPolicyCategoryAssignmentReady: jest
        .fn()
        .mockResolvedValue(undefined),
      withPolicyCategoryAssignment: jest.fn(
        (policyCategoryId, rawCategory, writer) =>
          writer(
            {
              ...(String(policyCategoryId ?? '').trim()
                ? { policy_category_id: String(policyCategoryId).trim() }
                : {}),
              categories_normalized:
                String(rawCategory ?? '')
                  .trim()
                  .toLowerCase() || null,
            },
            undefined,
          ),
      ),
      withIntegrityMutation: jest.fn((writer) =>
        writer({ id: 'integrity-session' }),
      ),
      policyCategoryAssignmentInSession: jest.fn(
        async (policyCategoryId, rawCategory) =>
          categoryIntegrity.withPolicyCategoryAssignment(
            policyCategoryId,
            rawCategory,
            (assignment) => assignment,
          ),
      ),
    };
    policyMediaRegistry = {
      touchAttachInSession: jest.fn().mockResolvedValue({ tracked: false }),
    };
    policyMediaCleanup = {
      journalCommandOwnedAssets: jest
        .fn()
        .mockResolvedValue([{ _id: 'offer-cleanup' }]),
      processRequest: jest.fn().mockResolvedValue({ deleted: 1, pending: 0 }),
    };
    policyMediaWrite = {
      execute: jest.fn(async (input) => {
        const assets: Record<string, any> = {};
        for (const upload of input.uploads) {
          const url = await storedMediaService.upload(
            upload.file,
            upload.folder,
          );
          assets[upload.role] = { url };
        }
        return categoryIntegrity.withIntegrityMutation((session) =>
          input.commit(assets, session),
        );
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        OfferService,
        // Admin reads resolve mintability's provider half through this registry.
        // A stub returning null for every source is the honest default here:
        // these tests assert catalogue filtering, not affiliate dispatch, and a
        // null provider is exactly what a `source: 'manual'` row hits in
        // production.
        {
          provide: AffiliateProviderRegistry,
          useValue: { providerFor: () => null },
        },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(Brand.name), useValue: brandModel },
        { provide: getModelToken(Deeplink.name), useValue: deeplinkModel },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Category.name), useValue: categoryModel },
        { provide: getModelToken(Coupon.name), useValue: couponModel },
        {
          provide: getModelToken(FavoriteOffer.name),
          useValue: favoriteOfferModel,
        },
        { provide: getModelToken(Banner.name), useValue: bannerModel },
        {
          provide: getModelToken('AllBrandBanner'),
          useValue: allBrandBannerModel,
        },
        {
          provide: getModelToken(SPECIFIC_PAGE_BANNER_MODEL),
          useValue: specificPageBannerModel,
        },
        {
          provide: getModelToken(TopBrandConfig.name),
          useValue: topBrandConfigModel,
        },
        {
          provide: getModelToken(LandingRailConfig.name),
          useValue: landingRailConfigModel,
        },
        {
          provide: getModelToken(MissionOrder.name),
          useValue: missionOrderModel,
        },
        { provide: getModelToken(Quest.name), useValue: questModel },
        {
          provide: getModelToken(FeaturedSearchTerm.name),
          useValue: featuredSearchModel,
        },
        {
          provide: getModelToken(SearchBoostRule.name),
          useValue: searchBoostModel,
        },
        {
          provide: getModelToken(SearchBlacklist.name),
          useValue: searchBlacklistModel,
        },
        { provide: StoredMediaService, useValue: storedMediaService },
        { provide: CategoryIntegrityService, useValue: categoryIntegrity },
        { provide: PolicyMediaWriteService, useValue: policyMediaWrite },
        {
          provide: PolicyMediaAssetRegistryService,
          useValue: policyMediaRegistry,
        },
        { provide: PolicyMediaCleanupService, useValue: policyMediaCleanup },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        {
          provide: getModelToken(TrackingTap.name),
          useValue: trackingTapModel,
        },
        { provide: CACHE_MANAGER, useValue: cacheManager },
        { provide: AnalyticsService, useValue: analytics },
      ],
    }).compile();

    service = moduleRef.get<OfferService>(OfferService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll (public listing)', () => {
    /**
     * The customer country filter, pulled out of `$and`.
     *
     * Now the indexed `countries_iso` `$in` ALONE. History worth keeping: it was
     * briefly this shape before the production backfill ran, which emptied the
     * catalogue on 2026-08-16 (0 of 262 offers carried the derived field, so
     * `GET /offer?country=TH` returned `total: 0` against 187 live offers).
     * #1943 added a legacy `countries` regex OR arm as the stopgap; the #1891
     * contract phase removed it once the backfill hit 262/262, both shapes were
     * shown to return an identical 144 rows, and the last writer that could
     * produce an un-tokenised offer was fixed.
     */
    function countryClause(callIndex = 0) {
      const filter = offerModel.find.mock.calls[callIndex][0];
      return (filter.$and ?? []).find((clause: any) =>
        JSON.stringify(clause).includes('countries_iso'),
      );
    }

    /**
     * The tokens the indexed filter matches on. Since the #2186 expand phase
     * the clause is an `$or` of the `is_global` flag and the token `$in`, so
     * the token arm is picked out rather than read off the top level.
     */
    function countryIsoTokens(callIndex = 0): string[] {
      const clause = countryClause(callIndex);
      return (clause.$or ?? []).find((arm: any) => arm.countries_iso)
        .countries_iso.$in;
    }

    // The customer app must never surface disabled, unavailable, or unreviewed
    // offers. This is the core visibility contract for the storefront.
    it('findAll > given a public call > then disabled, unavailable, and pending/rejected offers are filtered out', async () => {
      await service.findAll(1, 10, '', '');

      const filter = offerModel.find.mock.calls[0][0];
      expect(filter.disabled).toEqual({ $ne: true });
      expect(filter.status).toEqual({ $nin: ['pending_review', 'rejected'] });
      expect(filter.partner_availability).toEqual({ $ne: 'unavailable' });
    });

    it('findAll > projects linked Brand R2 presentation onto the Offer row', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'offer-acme',
            brand_id: 'brand-acme',
            offer_id: 44,
            offer_name: 'Partner Acme campaign',
            tracking_link: 'https://partner.example/track',
            logo: 'https://partner.example/acme.png',
            logo_desktop: 'https://partner.example/desktop.png',
            banner: 'https://partner.example/banner.png',
          },
        ]),
      );
      offerModel.countDocuments.mockResolvedValue(1);
      brandModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'brand-acme',
            brand_name: 'Acme',
            logo: 'https://media.gogocash.co/brands/acme.png',
            logo_asset: {
              url: 'https://media.gogocash.co/brands/acme.png',
            },
          },
        ]),
      );

      const result = await service.findAll(1, 10, '', '');

      expect(result.data).toEqual([
        expect.objectContaining({
          _id: 'offer-acme',
          logo: 'https://media.gogocash.co/brands/acme.png',
          logo_desktop: 'https://media.gogocash.co/brands/acme.png',
          logo_mobile: 'https://media.gogocash.co/brands/acme.png',
        }),
      ]);
      expect(JSON.stringify(result.data)).not.toContain('partner.example/acme');
    });

    // #2839 — customers see the shop's name, not the partner programme text.
    it('findAll > given a public call > then offer_name_display is the customer name and offer_name stays raw', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'offer-adidas',
            offer_id: 4751,
            offer_name: 'Adidas MY - CPS',
            offer_name_display: 'Adidas MY - CPS',
          },
          {
            _id: 'offer-gother',
            offer_id: 4942,
            offer_name: 'Gother (TH) - CPS',
            offer_name_display: '',
          },
        ]),
      );

      const result = await service.findAll(1, 10, '', '');

      expect(result.data).toEqual([
        expect.objectContaining({
          offer_name_display: 'Adidas',
          offer_name: 'Adidas MY - CPS',
        }),
        expect.objectContaining({
          offer_name_display: 'Gother',
          offer_name: 'Gother (TH) - CPS',
        }),
      ]);
    });

    it('findAll > given an admin call > then the stored display name is shown unchanged', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'offer-adidas',
            offer_id: 4751,
            offer_name: 'Adidas MY - CPS',
            offer_name_display: 'Adidas MY - CPS',
          },
        ]),
      );

      const result = await service.findAll(1, 10, '', '', undefined, true);

      expect(result.data).toEqual([
        expect.objectContaining({ offer_name_display: 'Adidas MY - CPS' }),
      ]);
    });

    // #2839 — one card per shop per market; the losing programme is excluded in
    // the query so pages and totals stay consistent.
    it('findAll > given a market with the same shop twice > then the losing programme is excluded from the page and the total', async () => {
      const kol = {
        _id: 'offer-kol',
        offer_id: 5030,
        merchant_id: 103876,
        source: 'involve',
        offer_name: 'Shopee TH (KOL) - CPS',
        offer_name_display: 'Shopee TH (KOL) - CPS',
        commission_store: 18.13,
      };
      const main = {
        _id: 'offer-main',
        offer_id: 5031,
        merchant_id: 103877,
        source: 'involve',
        offer_name: 'Shopee TH - CPS',
        offer_name_display: 'Shopee',
        commission_store: 0.29,
      };
      offerModel.find
        .mockReturnValueOnce(makeQuery([kol, main]))
        .mockReturnValueOnce(makeQuery([main]));
      offerModel.countDocuments.mockResolvedValue(1);

      const result = await service.findAll(1, 10, '', '', 'TH');

      const [dedupeFilter] = offerModel.find.mock.calls[0];
      const [pageFilter] = offerModel.find.mock.calls[1];
      expect(dedupeFilter._id).toBeUndefined();
      expect(pageFilter._id).toEqual({ $nin: ['offer-kol'] });
      expect(offerModel.countDocuments).toHaveBeenCalledWith(pageFilter);
      expect(result.data.map((o: any) => o._id)).toEqual(['offer-main']);
    });

    it('findAll > given no market > then nothing is deduplicated', async () => {
      await service.findAll(1, 10, '', '');

      expect(offerModel.find).toHaveBeenCalledTimes(1);
      expect(offerModel.find.mock.calls[0][0]._id).toBeUndefined();
    });

    it('findAll > given an admin call with a market > then nothing is deduplicated', async () => {
      await service.findAll(1, 10, '', '', 'TH', true);

      expect(offerModel.find).toHaveBeenCalledTimes(1);
    });

    // #1093 — the Missing Conversions claim form needs the opposite visibility
    // rule from browse: a claim is filed against a past purchase, so a brand that
    // has since been disabled must still be selectable.
    it('listClaimBrandOptions > given a claim-form call > then non-live brands are NOT filtered out', async () => {
      await service.listClaimBrandOptions();

      const filter = offerModel.find.mock.calls[0][0];
      expect(filter.disabled).toBeUndefined();
      expect(filter.status).toBeUndefined();
    });

    it('listClaimBrandOptions > given offers > then it returns name-only options with a live flag', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([
          { _id: 'a', offer_name_display: 'Lazada', disabled: false },
          { _id: 'b', offer_name_display: 'Shopee', disabled: true },
          { _id: 'c', offer_name: 'Zalora', status: 'pending_review' },
        ]),
      );

      const result = await service.listClaimBrandOptions();

      expect(result.data).toEqual([
        { id: 'a', brand: 'Lazada', live: true },
        { id: 'b', brand: 'Shopee', live: false },
        { id: 'c', brand: 'Zalora', live: false },
      ]);
    });

    it('listClaimBrandOptions > given a name-only projection > then no tracking or commission fields ship', async () => {
      const query = makeQuery([]);
      offerModel.find.mockReturnValue(query);

      await service.listClaimBrandOptions();

      expect(query.select).toHaveBeenCalledWith(
        'offer_name_display offer_name disabled status brand_id',
      );
      // Browse's arbitrary page-1 slice is what hid Shopee/Lazada — the claim
      // list is ordered and unpaginated instead.
      expect(query.sort).toHaveBeenCalledWith({
        offer_name_display: 1,
        offer_name: 1,
      });
      expect(query.limit).not.toHaveBeenCalled();
      expect(query.skip).not.toHaveBeenCalled();
    });

    it('listClaimBrandOptions > given several country variants of one brand > then the live one wins a single row', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([
          { _id: 'retired', offer_name_display: 'Shopee', disabled: true },
          { _id: 'live', offer_name_display: 'shopee', disabled: false },
        ]),
      );

      const result = await service.listClaimBrandOptions();

      expect(result.data).toEqual([
        { id: 'live', brand: 'shopee', live: true },
      ]);
    });

    it('listClaimBrandOptions > given partner programme names > then options use the shop name customers see (#2839)', async () => {
      const brandId = new Types.ObjectId();
      offerModel.find.mockReturnValue(
        makeQuery([
          { _id: 'adidas-my', offer_name: 'Adidas MY - CPS', disabled: false },
          { _id: 'adidas', offer_name_display: 'Adidas', disabled: true },
          {
            _id: 'shopee-kol',
            offer_name_display: 'Shopee TH (KOL) - CPS',
            brand_id: brandId,
            disabled: false,
          },
          { _id: 'blibli', offer_name: 'Blibli (ID) - CPS', disabled: false },
        ]),
      );
      brandModel.find.mockReturnValue(
        makeQuery([{ _id: brandId, brand_name: 'Shopee Official' }]),
      );

      const result = await service.listClaimBrandOptions();

      // One row per shop, the live link wins, sorted by the shown name.
      expect(result.data).toEqual([
        { id: 'adidas-my', brand: 'Adidas', live: true },
        { id: 'blibli', brand: 'Blibli', live: true },
        { id: 'shopee-kol', brand: 'Shopee Official', live: true },
      ]);
    });

    it('listClaimBrandOptions > given the country the app sends > then it filters like browse does', async () => {
      await service.listClaimBrandOptions('TH');

      // The same indexed filter browse uses — which is exactly why the backfill
      // had to reach 262/262 before the fallback was removed: a member with a
      // real missing order would otherwise have nothing to select.
      expect(countryIsoTokens()).toEqual(['TH', 'INTERNATIONAL', 'GLOBAL']);
    });

    it('findAll > given a public call > then hop and liveness fields are excluded from the list projection', async () => {
      const query = makeQuery([]);
      offerModel.find.mockReturnValue(query);

      await service.findAll(1, 10, '', '');

      const select = String(query.select.mock.calls[0][0]);
      for (const field of [
        'tracking_hop_class',
        'tracking_hop_host',
        'tracking_liveness_applied_by_label',
        'tracking_liveness_skip_auto_hide',
      ]) {
        expect(select).toContain(`-${field}`);
      }
    });

    it('findAll > given a public call > then the admin-only Shop now page is excluded from the list projection (#3054)', async () => {
      const query = makeQuery([]);
      offerModel.find.mockReturnValue(query);

      await service.findAll(1, 10, '', '');

      expect(String(query.select.mock.calls[0][0])).toContain('-shop_now_url');
    });

    // #3130 — the raw partner link (and the fields that copy it) carry no
    // member tag, so the signed-out list must not hand them out.
    it('findAll > given a public call > then raw partner link fields are excluded from the projection (#3130)', async () => {
      const query = makeQuery([]);
      offerModel.find.mockReturnValue(query);

      await service.findAll(1, 10, '', '');

      const select = String(query.select.mock.calls[0][0]).split(' ');
      expect(select).toEqual(
        expect.arrayContaining([
          '-tracking_link',
          '-directory_page',
          '-preview_url',
        ]),
      );
    });

    it('findAllExtra > then raw partner link fields are excluded from the projection (#3130)', async () => {
      const query = makeQuery([]);
      offerModel.find.mockReturnValue(query);

      await service.findAllExtra();

      const select = String(query.select.mock.calls[0][0]).split(' ');
      expect(select).toEqual(
        expect.arrayContaining([
          '-tracking_link',
          '-directory_page',
          '-preview_url',
        ]),
      );
    });

    it('getOfferExtraPoint > then raw partner link fields are excluded from the projection (#3130)', async () => {
      const query = makeQuery([]);
      offerModel.find.mockReturnValue(query);

      await service.getOfferExtraPoint();

      const select = String(query.select.mock.calls[0][0]).split(' ');
      expect(select).toEqual(
        expect.arrayContaining([
          '-tracking_link',
          '-directory_page',
          '-preview_url',
        ]),
      );
    });

    it('findAll > given a public call > then internal tracking and provider identity are excluded from the projection', async () => {
      const query = makeQuery([]);
      offerModel.find.mockReturnValue(query);

      await service.findAll(1, 10, '', '');

      expect(query.select).toHaveBeenCalledWith(
        '-tracking_link -directory_page -preview_url -app_deeplink -tracking_period_mode -tracking_mode -confirm_mode -tracking_days -confirm_days -flow_type -tracking_subtitle -confirm_subtitle -provider_offer_id -provider_merchant_id -manual_policy_reserved_by_offer_id -merchant_domains -shop_now_url -tracking_hop_class -tracking_hop_probed_at -tracking_hop_status -tracking_hop_host -tracking_hop_error -tracking_hop_remap_previous_offer_id -tracking_hop_remap_next_offer_id -tracking_relinked_at -tracking_relink_from_offer_id -tracking_relink_to_offer_id -tracking_liveness_applied_by_type -tracking_liveness_applied_by_id -tracking_liveness_applied_by_label -tracking_liveness_applied_at -tracking_liveness_unhide_override_reason -tracking_liveness_skip_auto_hide -competitor_rates',
      );
    });

    it('findAll > given search/category/country terms > then they become case-insensitive regex filters', async () => {
      await service.findAll(1, 10, 'shopee', 'fashion', 'Thailand');

      const filter = offerModel.find.mock.calls[0][0];
      expect(filter.$or).toEqual([
        { offer_name: { $regex: 'shopee', $options: 'i' } },
        { offer_name_display: { $regex: 'shopee', $options: 'i' } },
        { categories: { $regex: 'shopee', $options: 'i' } },
        { lookup_value: { $regex: 'shopee', $options: 'i' } },
        { countries: { $regex: 'shopee', $options: 'i' } },
      ]);
      // #438 — category matches partner feed OR enabled admin brand-category
      // override. Membership, not the whole array: the country clause shares
      // `$and` with it.
      expect(filter.$and).toEqual(
        expect.arrayContaining([
          {
            $or: [
              { categories: { $regex: 'fashion', $options: 'i' } },
              {
                'offer_display_tags.brand_category_enabled': true,
                'offer_display_tags.brand_category_label': {
                  $regex: 'fashion',
                  $options: 'i',
                },
              },
            ],
          },
        ]),
      );
      // #1891 — the indexed filter carries the requested market's canonical
      // ISO-2 (a full English name like "Thailand" still canonicalises through
      // toIso2Server) plus both availability wildcards.
      expect(countryIsoTokens()).toEqual(['TH', 'INTERNATIONAL', 'GLOBAL']);
    });

    it('findAll > given the ISO-2 country the app sends > then matches offers listing the full country name', async () => {
      // Field bug 2026-07-10: the customer app sends `country=MY` but Involve
      // offers store "Australia, Malaysia, Singapore, ..." — the old substring
      // regex matched nothing for MY/SG/JP/VN/TW/CN (only TH/PH by accident).
      await service.findAll(1, 10, '', '', 'MY');

      // MY canonicalises from either spelling, and substring-matching Myanmar
      // the way the pre-2026-07-10 regex could is now structurally impossible:
      // the filter compares whole tokens for equality with no regex in the path.
      expect(countryIsoTokens()).toEqual(['MY', 'INTERNATIONAL', 'GLOBAL']);
      expect(countryIsoTokens()).not.toContain('MM');
    });

    it.each(['TH', 'PH'])(
      'findAll > given market iso2 %s > then the countries_iso $in covers the market plus both wildcards',
      async (market) => {
        await service.findAll(1, 10, '', '', market);

        // Acceptance (#1891): an International/Global offer must still match
        // EVERY market, so the wildcards ride along with any market's iso2 —
        // on both arms, since such an offer may be un-backfilled too.
        expect(countryIsoTokens()).toEqual(
          expect.arrayContaining([market, 'INTERNATIONAL', 'GLOBAL']),
        );
        // The wildcards are query-side tokens now, so an offer stamped
        // `['INTERNATIONAL']` or `['GLOBAL']` intersects any market's filter —
        // the same #728 guarantee the legacy regex arm used to provide.
        expect(countryIsoTokens()).toContain('INTERNATIONAL');
        expect(countryIsoTokens()).toContain('GLOBAL');
      },
    );

    it('findAll > given a numeric offer id search > then matches offer_id', async () => {
      await service.findAll(1, 10, '803', '', '', true);

      const filter = offerModel.find.mock.calls[0][0];
      expect(filter.$or).toEqual(expect.arrayContaining([{ offer_id: 803 }]));
    });

    it('findAll > given regex metacharacters in filters > then user input is escaped literally', async () => {
      await service.findAll(1, 10, 'a.*', 'fashion+', 'Thailand?');

      const filter = offerModel.find.mock.calls[0][0];
      expect(filter.$or).toEqual([
        { offer_name: { $regex: 'a\\.\\*', $options: 'i' } },
        { offer_name_display: { $regex: 'a\\.\\*', $options: 'i' } },
        { categories: { $regex: 'a\\.\\*', $options: 'i' } },
        { lookup_value: { $regex: 'a\\.\\*', $options: 'i' } },
        { countries: { $regex: 'a\\.\\*', $options: 'i' } },
      ]);
      // `$and` now carries the country clause alongside the category one, so
      // this asserts membership rather than the whole array.
      expect(filter.$and).toEqual(
        expect.arrayContaining([
          {
            $or: [
              { categories: { $regex: 'fashion\\+', $options: 'i' } },
              {
                'offer_display_tags.brand_category_enabled': true,
                'offer_display_tags.brand_category_label': {
                  $regex: 'fashion\\+',
                  $options: 'i',
                },
              },
            ],
          },
        ]),
      );
      // The indexed arm canonicalises to an exact token, so an unknown
      // spelling uppercases into one literal with no regex left to escape.
      expect(countryIsoTokens()).toEqual([
        'THAILAND?',
        'INTERNATIONAL',
        'GLOBAL',
      ]);
      // No regex is built from the country input at all any more (#1891
      // contract phase), so a metacharacter cannot become a quantifier: the
      // token is compared for equality. That is the structural version of what
      // the old escaping assertion was protecting.
      expect(JSON.stringify(countryClause())).not.toContain('$regex');
    });

    it('findAll > given category only > then matches admin brand-category display override (#438)', async () => {
      await service.findAll(1, 10, '', 'Electronics');

      const filter = offerModel.find.mock.calls[0][0];
      expect(filter.$and).toEqual([
        {
          $or: [
            { categories: { $regex: 'Electronics', $options: 'i' } },
            {
              'offer_display_tags.brand_category_enabled': true,
              'offer_display_tags.brand_category_label': {
                $regex: 'Electronics',
                $options: 'i',
              },
            },
          ],
        },
      ]);
    });

    it('findAll > given a blacklisted search query > then returns no ranked results', async () => {
      searchBlacklistModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([{ term: 'banned' }]),
      });
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'offer-1',
            offer_name: 'Banned Shop',
            offer_name_display: 'Banned Shop',
          },
        ]),
      );

      const result = await service.findAll(1, 10, 'banned shop', '');

      expect(result.data).toEqual([]);
    });

    it('findAll > given boost rules > then boosted offers sort ahead of others', async () => {
      searchBlacklistModel.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      });
      searchBoostModel.find.mockReturnValue({
        lean: jest
          .fn()
          .mockResolvedValue([{ offer_id: 'offer-b', boost_weight: 5 }]),
      });
      featuredSearchModel.find.mockReturnValue({
        sort: jest
          .fn()
          .mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
      });
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'offer-a',
            offer_name: 'Alpha Market',
            offer_name_display: 'Alpha Market',
          },
          {
            _id: 'offer-b',
            offer_name: 'Beta Market',
            offer_name_display: 'Beta Market',
          },
        ]),
      );

      const result = await service.findAll(1, 10, 'market', '');

      expect(result.data.map((offer) => String(offer._id))).toEqual([
        'offer-b',
        'offer-a',
      ]);
    });

    it('findAll > given total and limit > then it paginates and computes totalPages', async () => {
      offerModel.find.mockReturnValue(makeQuery([{ _id: 'a' }, { _id: 'b' }]));
      offerModel.countDocuments.mockResolvedValue(25);

      const result = await service.findAll(2, 10, '', '');

      const query = offerModel.find.mock.results[0].value;
      // page 2, limit 10 => skip the first 10 documents.
      expect(query.skip).toHaveBeenCalledWith(10);
      expect(query.limit).toHaveBeenCalledWith(10);
      expect(result.total).toBe(25);
      expect(result.totalPages).toBe(3); // ceil(25/10)
      expect(result.data).toHaveLength(2);
    });

    // #2841 — without a sort, each page was an arbitrary slice of natural
    // order, so paging could skip or repeat offers and All Brands lost shops.
    it('findAll > given a public call > then it sorts by _id so pages are stable', async () => {
      await service.findAll(1, 80, '', '', 'TH');

      expect(offerModel.find.mock.results[0].value.sort).toHaveBeenCalledWith({
        _id: 1,
      });
    });
  });

  describe('findAll (admin listing)', () => {
    // Admins curate the full catalogue: the public status/disabled guard must
    // NOT be applied, otherwise pending offers would be invisible to reviewers.
    it('findAll > given admin=true with no filters > then the public visibility guard is not applied', async () => {
      await service.findAll(1, 10, '', '', undefined, true);

      const filter = offerModel.find.mock.calls[0][0];
      expect(filter.disabled).toBeUndefined();
      expect(filter.status).toBeUndefined();
      expect(offerModel.find.mock.results[0].value.sort).toHaveBeenCalledWith({
        datetime_created: -1,
        offer_name_display: 1,
        offer_name: 1,
      });
    });

    it('findAll > given admin filters > then status and source narrow the query', async () => {
      await service.findAll(1, 10, '', '', undefined, true, {
        status: 'pending_review',
        source: 'optimise',
      });

      const filter = offerModel.find.mock.calls[0][0];
      expect(filter.status).toBe('pending_review');
      expect(filter.source).toBe('optimise');
    });

    // #1890 — the shared admin market scope. Offers have no `market` field of
    // their own: an offer belongs to a market by the countries it lists, so the
    // scope resolves against `countries_iso` (the indexed multikey) with the
    // legacy `countries` string kept as a fallback for rows the M2 backfill has
    // not reached yet. Dropping that fallback would empty the catalogue view.
    describe('market filter', () => {
      function marketClause() {
        const filter = offerModel.find.mock.calls[0][0];
        return (filter.$and ?? []).find((clause: any) =>
          JSON.stringify(clause).includes('countries_iso'),
        );
      }

      it('findAll > given an admin market > then it matches the indexed countries_iso alone', async () => {
        await service.findAll(1, 10, '', '', undefined, true, {
          market: 'VN',
        });

        const clause = marketClause();
        expect(clause).toBeDefined();
        // Availability markers ride along: an `International` offer is sold in
        // every market and must not disappear when one is selected (#728).
        expect(clause.countries_iso.$in).toEqual(
          expect.arrayContaining(['VN', 'INTERNATIONAL', 'GLOBAL']),
        );
        // The legacy `countries` regex arm is gone (#1891 contract phase), so
        // the admin scope is a single indexed predicate like the customer one.
        expect(JSON.stringify(clause)).not.toContain('$regex');
        expect(clause.countries_iso.$in).not.toContain('TH');
      });

      it('findAll > given a lowercase admin market > then it canonicalises before matching', async () => {
        await service.findAll(1, 10, '', '', undefined, true, {
          market: ' ph ',
        });

        expect(marketClause().countries_iso.$in).toContain('PH');
      });

      it('findAll > given an admin market alongside status > then both narrow the query', async () => {
        await service.findAll(1, 10, '', '', undefined, true, {
          status: 'pending_review',
          market: 'VN',
        });

        expect(offerModel.find.mock.calls[0][0].status).toBe('pending_review');
        expect(marketClause()).toBeDefined();
      });

      it.each([undefined, '', '   '])(
        'findAll > given no admin market %p > then the filter is byte-identical to the legacy admin query',
        async (market) => {
          await service.findAll(1, 10, '', '', undefined, true, { market });

          expect(offerModel.find.mock.calls[0][0]).toEqual({});
        },
      );

      it.each(['SG', 'MY'])(
        'findAll > given admin ISO-2 %p > then it filters that market, not TH',
        async (market) => {
          await service.findAll(1, 10, '', '', undefined, true, { market });

          expect(marketClause().countries_iso.$in).toEqual(
            expect.arrayContaining([market, 'INTERNATIONAL', 'GLOBAL']),
          );
          expect(marketClause().countries_iso.$in).not.toContain('TH');
        },
      );

      it.each(['SEA', 'not-a-place'])(
        'findAll > given non-ISO-2 admin market %p > then the filter is ignored, not folded to TH',
        async (market) => {
          await service.findAll(1, 10, '', '', undefined, true, { market });

          expect(offerModel.find.mock.calls[0][0]).toEqual({});
        },
      );

      // The scope is an OPERATOR tool. Leaking it onto the customer browse path
      // would silently re-filter a catalogue the app already scopes with its own
      // `country` param.
      it('findAll > given a market on a public call > then it is ignored', async () => {
        await service.findAll(1, 10, '', '', undefined, false, {
          market: 'VN',
        });

        expect(marketClause()).toBeUndefined();
      });
    });
  });

  describe('getCategoryList', () => {
    it('getCategoryList > given regex metacharacters > then search is escaped literally', async () => {
      await service.getCategoryList('food+');

      const filter = categoryModel.find.mock.calls[0][0];
      expect(filter).toEqual({
        $or: [
          { lifecycle_status: 'active' },
          { lifecycle_status: { $exists: false } },
        ],
        name: { $regex: 'food\\+', $options: 'i' },
      });
    });

    describe('stored category records', () => {
      const originalPublicBaseUrl = process.env.R2_PUBLIC_BASE_URL;
      const originalExtraOrigins = process.env.R2_TRUSTED_EXTRA_ORIGINS;
      const uploadedAt = new Date('2026-01-01T00:00:00Z');
      const storedAsset = (url: string) => ({
        provider: 'r2',
        ownership: 'command-owned',
        owner_key: 'owner-key',
        owner_attempt_token: 'attempt-token',
        url,
        bucket: 'gogocash-catalog-production',
        object_key: 'categories/cover.webp',
        sha256: 'abc123',
        original_name: 'cover.png',
        content_type: 'image/webp',
        uploaded_at: uploadedAt,
      });
      // The exact shape production returned on 27 Sep 2026 (#2842), plus the
      // Mongoose timestamps a newer record carries.
      const storedCategories = () => [
        {
          _id: new Types.ObjectId('6946b2abe1e210338c1d2b35'),
          name: 'Shopping Platform',
          name_normalized: 'shopping platform',
          icon_key: 'shopping',
          lifecycle_status: 'active',
          revision: 3,
          image: 'https://media.gogocash.co/categories/icon.webp',
          image_asset: storedAsset(
            'https://media.gogocash.co/categories/icon.webp',
          ),
          banner: 'https://media-staging.gogocash.co/categories/cover.webp',
          banner_asset: storedAsset(
            'https://media-staging.gogocash.co/categories/cover.webp',
          ),
          createdAt: uploadedAt,
          updatedAt: uploadedAt,
          __v: 0,
        },
        {
          _id: new Types.ObjectId('6946b2abe1e210338c1d2b36'),
          name: 'Travel',
          image: 'https://media-staging.gogocash.co/categories/travel.webp',
        },
        { _id: new Types.ObjectId('6946b2abe1e210338c1d2b37'), name: 'Others' },
      ];

      beforeEach(() => {
        // Production: the bucket origin is media.gogocash.co, no extras.
        delete process.env.R2_PUBLIC_BASE_URL;
        delete process.env.R2_TRUSTED_EXTRA_ORIGINS;
      });

      afterEach(() => {
        if (originalPublicBaseUrl === undefined) {
          delete process.env.R2_PUBLIC_BASE_URL;
        } else {
          process.env.R2_PUBLIC_BASE_URL = originalPublicBaseUrl;
        }
        if (originalExtraOrigins === undefined) {
          delete process.env.R2_TRUSTED_EXTRA_ORIGINS;
        } else {
          process.env.R2_TRUSTED_EXTRA_ORIGINS = originalExtraOrigins;
        }
      });

      it('getCategoryList > given stored records > then returns only the allowlisted public fields', async () => {
        categoryModel.find.mockReturnValueOnce(makeQuery(storedCategories()));

        const result = await service.getCategoryList('');

        expect(result).toEqual([
          {
            _id: '6946b2abe1e210338c1d2b35',
            name: 'Shopping Platform',
            icon_key: 'shopping',
            image: 'https://media.gogocash.co/categories/icon.webp',
          },
          { _id: '6946b2abe1e210338c1d2b36', name: 'Travel' },
          { _id: '6946b2abe1e210338c1d2b37', name: 'Others' },
        ]);
        const body = JSON.stringify(result);
        for (const field of [
          'banner',
          'banner_asset',
          'image_asset',
          'name_normalized',
          'lifecycle_status',
          'revision',
          'createdAt',
          'updatedAt',
          '__v',
          'owner_key',
          'owner_attempt_token',
          'bucket',
          'object_key',
          'sha256',
          'original_name',
          'provider',
          'ownership',
        ]) {
          expect(body).not.toContain(`"${field}"`);
        }
        expect(body).not.toContain('media-staging.gogocash.co');
      });

      it('getCategoryList > given the staging API (bucket origin is media-staging) > then its own images still show', async () => {
        process.env.R2_PUBLIC_BASE_URL = 'https://media-staging.gogocash.co';
        categoryModel.find.mockReturnValueOnce(makeQuery(storedCategories()));

        const result = await service.getCategoryList('');

        expect(result[1]).toEqual({
          _id: '6946b2abe1e210338c1d2b36',
          name: 'Travel',
          image: 'https://media-staging.gogocash.co/categories/travel.webp',
        });
      });

      it('getCategoryList > given an unknown icon_key or a non-string name > then neither is echoed', async () => {
        categoryModel.find.mockReturnValueOnce(
          makeQuery([
            {
              _id: new Types.ObjectId('6946b2abe1e210338c1d2b38'),
              name: 'Finance',
              icon_key: 'not-a-key',
            },
            { _id: new Types.ObjectId('6946b2abe1e210338c1d2b39'), name: 42 },
          ]),
        );

        const result = await service.getCategoryList('');

        expect(result).toEqual([
          { _id: '6946b2abe1e210338c1d2b38', name: 'Finance' },
        ]);
      });

      it('getAdminCategoryList > given stored records > then keeps the admin shape but strips storage material', async () => {
        categoryModel.find.mockReturnValueOnce(makeQuery(storedCategories()));

        const result = await service.getAdminCategoryList('');

        expect(result[0]).toMatchObject({
          name: 'Shopping Platform',
          name_normalized: 'shopping platform',
          icon_key: 'shopping',
          lifecycle_status: 'active',
          revision: 3,
          image: 'https://media.gogocash.co/categories/icon.webp',
          // Admin sees the stored staging cover so the owner can replace it.
          banner: 'https://media-staging.gogocash.co/categories/cover.webp',
          createdAt: uploadedAt,
          updatedAt: uploadedAt,
        });
        expect(result[0].image_asset).toEqual({
          url: 'https://media.gogocash.co/categories/icon.webp',
          content_type: 'image/webp',
          uploaded_at: uploadedAt,
        });
        expect(result[0].banner_asset).toEqual({
          url: 'https://media-staging.gogocash.co/categories/cover.webp',
          content_type: 'image/webp',
          uploaded_at: uploadedAt,
        });
        expect(result[2].image_asset).toBeUndefined();
        expect(result[2].banner_asset).toBeUndefined();
        const body = JSON.stringify(result);
        for (const field of [
          'owner_key',
          'owner_attempt_token',
          'bucket',
          'object_key',
          'sha256',
          'original_name',
          'provider',
          'ownership',
        ]) {
          expect(body).not.toContain(`"${field}"`);
        }
      });

      it('getAdminCategoryList > given regex metacharacters > then uses the same active, escaped filter', async () => {
        await service.getAdminCategoryList('food+');

        expect(categoryModel.find.mock.calls[0][0]).toEqual({
          $or: [
            { lifecycle_status: 'active' },
            { lifecycle_status: { $exists: false } },
          ],
          name: { $regex: 'food\\+', $options: 'i' },
        });
      });
    });
  });

  describe('getCoupon', () => {
    it('getCoupon > given regex metacharacters > then search is escaped literally', async () => {
      await service.getCoupon(1, 10, 'save.*');

      const filter = couponModel.find.mock.calls[0][0];
      expect(filter).toEqual({
        archived_at: { $exists: false },
        $or: [
          { name: { $regex: 'save\\.\\*', $options: 'i' } },
          { code: { $regex: 'save\\.\\*', $options: 'i' } },
        ],
      });
    });
  });

  describe('archiveCoupon', () => {
    it('soft-archives the coupon with operator evidence instead of deleting usage history', async () => {
      const couponId = new Types.ObjectId().toHexString();
      couponModel.findOneAndUpdate.mockResolvedValue({ _id: couponId });

      await expect(
        service.archiveCoupon(couponId, {
          adminEmail: 'approver@gogocash.co',
          adminId: 'admin-42',
        }),
      ).resolves.toEqual({
        alreadyArchived: false,
        archived: true,
        id: couponId,
        message: 'Coupon deleted successfully.',
      });

      expect(couponModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(couponId),
          archived_at: { $exists: false },
        },
        {
          $set: {
            archived_at: expect.any(Date),
            archived_by_admin_email: 'approver@gogocash.co',
            archived_by_admin_id: 'admin-42',
            disabled: true,
          },
        },
        { returnDocument: 'after' },
      );
      expect(couponModel.exists).not.toHaveBeenCalled();
    });

    it('is idempotent for an already archived coupon', async () => {
      const couponId = new Types.ObjectId().toHexString();
      couponModel.findOneAndUpdate.mockResolvedValue(null);
      couponModel.exists.mockResolvedValue({ _id: couponId });

      await expect(
        service.archiveCoupon(couponId, { adminId: 'admin-42' }),
      ).resolves.toEqual({
        alreadyArchived: true,
        archived: true,
        id: couponId,
        message: 'Coupon was already deleted.',
      });
    });

    it('rejects an unknown coupon id without creating archive evidence', async () => {
      const couponId = new Types.ObjectId().toHexString();
      couponModel.findOneAndUpdate.mockResolvedValue(null);
      couponModel.exists.mockResolvedValue(null);

      await expect(
        service.archiveCoupon(couponId, { adminId: 'admin-42' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('getCouponId (public merchant coupons)', () => {
    it('getCouponId > given an invalid offer id > then rejects before querying Mongo', async () => {
      await expect(
        service.getCouponId('not-an-object-id'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(couponModel.find).not.toHaveBeenCalled();
    });

    it('getCouponId > given mixed coupon states > then returns only active coupons with remaining inventory', async () => {
      const offerId = new Types.ObjectId().toHexString();
      const query = makeQuery([
        {
          _id: 'love-u',
          name: 'Love U',
          code: '',
          offer_id: { _id: offerId, offer_name: 'GoDaddy - CPS' },
          start_date: '2026-07-10',
          start_time: '09:30',
          end_date: '2026-07-22',
          end_time: '22:15',
          discount: 10,
          discount_type: 'cash',
          discount_currency: 'THB',
          code_enabled: false,
          eligibility: 'members',
          min_spend: '100',
          min_spend_currency: 'THB',
          max_cap: 500,
          max_cap_enabled: true,
          max_cap_currency: 'THB',
          one_time_use_enabled: false,
          usage_per_user: 3,
          terms_and_conditions: 'Valid for members only.',
          quantity: 0,
          quantity_used: null,
          disabled: false,
        },
        {
          _id: 'disabled',
          name: 'Disabled deal',
          start_date: '2026-07-10',
          end_date: '2026-07-22',
          quantity: 0,
          disabled: true,
        },
        {
          _id: 'future',
          name: 'Future deal',
          start_date: '2026-07-16',
          end_date: '2026-07-22',
          quantity: 0,
          disabled: false,
        },
        {
          _id: 'expired',
          name: 'Expired deal',
          start_date: '2026-07-01',
          end_date: '2026-07-14',
          quantity: 0,
          disabled: false,
        },
        {
          _id: 'exhausted',
          name: 'Exhausted deal',
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 5,
          quantity_used: 5,
          disabled: false,
        },
        {
          _id: 'remaining',
          name: 'Still available',
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 5,
          quantity_used: 4,
          disabled: false,
        },
        {
          _id: 'explicitly-empty-limited',
          name: 'No codes left',
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 0,
          quantity_used: 0,
          unlimited_amount_enabled: false,
          disabled: false,
        },
      ]);
      couponModel.find.mockReturnValue(query);

      const result = await service.getCouponId(
        offerId,
        new Date('2026-07-15T12:00:00.000Z'),
      );

      expect(couponModel.find).toHaveBeenCalledWith({
        archived_at: { $exists: false },
        offer_id: new Types.ObjectId(offerId),
      });
      expect(query.populate).toHaveBeenCalledWith('offer_id', [
        'offer_name',
        'offer_name_display',
        'tracking_link',
        'brand_id',
      ]);
      expect(result.map((coupon) => coupon._id)).toEqual([
        'love-u',
        'remaining',
      ]);
      expect(result[0]).toEqual(
        expect.objectContaining({
          code: '',
          discount: 10,
          min_spend: '100',
          name: 'Love U',
          code_enabled: false,
          discount_type: 'cash',
          discount_currency: 'THB',
          eligibility: 'members',
          min_spend_currency: 'THB',
          start_time: '09:30',
          end_time: '22:15',
          max_cap: 500,
          one_time_use_enabled: false,
          terms_and_conditions: 'Valid for members only.',
        }),
      );
      expect(result[0]).not.toHaveProperty('disabled');
      expect(result[0]).not.toHaveProperty('quantity_used');
      expect(result[0]).toHaveProperty('remaining_quantity', null);
      expect(result[1]).toHaveProperty('remaining_quantity', 1);
    });

    it('getCouponId > enforces configured start and end times in Bangkok time', async () => {
      const offerId = new Types.ObjectId().toHexString();
      couponModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'timed-coupon',
            name: 'Timed coupon',
            start_date: '2026-07-15',
            start_time: '22:00',
            end_date: '2026-07-16',
            end_time: '09:30',
            quantity: 0,
            disabled: false,
          },
        ]),
      );

      await expect(
        service.getCouponId(
          offerId,
          new Date('2026-07-15T14:59:59.000Z'), // 21:59:59 Bangkok
        ),
      ).resolves.toEqual([]);
      await expect(
        service.getCouponId(
          offerId,
          new Date('2026-07-15T15:00:00.000Z'), // 22:00 Bangkok
        ),
      ).resolves.toHaveLength(1);
      await expect(
        service.getCouponId(
          offerId,
          new Date('2026-07-16T02:30:00.000Z'), // 09:30 Bangkok
        ),
      ).resolves.toHaveLength(1);
      await expect(
        service.getCouponId(
          offerId,
          new Date('2026-07-16T02:30:01.000Z'), // 09:30:01 Bangkok
        ),
      ).resolves.toEqual([]);
    });

    it('getCouponId > given a hidden legacy code > then it does not expose that code publicly', async () => {
      const offerId = new Types.ObjectId().toHexString();
      couponModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'hidden-code',
            name: 'Link-only deal',
            code: 'INTERNAL20',
            code_enabled: false,
            offer_id: { _id: offerId, offer_name: 'Merchant' },
            start_date: '2026-07-01',
            end_date: '2026-07-31',
            quantity: 0,
            disabled: false,
          },
        ]),
      );

      const result = await service.getCouponId(
        offerId,
        new Date('2026-07-15T12:00:00.000Z'),
      );

      expect(result[0]).toMatchObject({ code: '', code_enabled: false });
    });

    it('getCouponId > says a link is available without publishing the partner URL (#3130)', async () => {
      const offerId = new Types.ObjectId().toHexString();
      couponModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'link-only',
            name: 'Link-only deal',
            link: 'https://legacy-coupon.example/unsafe',
            offer_id: {
              _id: offerId,
              offer_name: 'Merchant',
              tracking_link: ' https://track.example/exact?aff=1 ',
            },
            start_date: '2026-07-01',
            end_date: '2026-07-31',
            quantity: 0,
            disabled: false,
          },
        ]),
      );

      const result = await service.getCouponId(
        offerId,
        new Date('2026-07-15T12:00:00.000Z'),
      );

      expect(result[0]).toMatchObject({
        link_available: true,
        offer_id: { _id: offerId, offer_name: 'Merchant' },
      });
      expect(result[0]).not.toHaveProperty('destination_url');
      expect(result[0].offer_id).not.toHaveProperty('tracking_link');
      expect(result[0]).not.toHaveProperty('link');
      expect(JSON.stringify(result)).not.toContain('track.example');
    });

    it.each([
      'https://coupon-user@track.example/exact',
      'https://:coupon-secret@track.example/exact',
    ])(
      'getCouponId > rejects a destination containing URL credentials: %s',
      async (trackingLink) => {
        const offerId = new Types.ObjectId().toHexString();
        couponModel.find.mockReturnValue(
          makeQuery([
            {
              _id: 'credentialed-link',
              name: 'Credentialed link',
              offer_id: {
                _id: offerId,
                offer_name: 'Merchant',
                tracking_link: trackingLink,
              },
              start_date: '2026-07-01',
              end_date: '2026-07-31',
              quantity: 0,
              disabled: false,
            },
          ]),
        );

        const [coupon] = await service.getCouponId(
          offerId,
          new Date('2026-07-15T12:00:00.000Z'),
        );

        expect(coupon).not.toHaveProperty('destination_url');
        expect(coupon).toHaveProperty('link_available', false);
      },
    );

    it('getCouponId > leaves invalid or missing destinations unavailable and preserves sparse money fields', async () => {
      const offerId = new Types.ObjectId().toHexString();
      couponModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'legacy-sparse',
            name: 'Legacy sparse deal',
            offer_id: {
              _id: offerId,
              offer_name: 'Merchant',
              tracking_link: 'javascript:alert(1)',
            },
            start_date: '2026-07-01',
            end_date: '2026-07-31',
            quantity: 0,
            disabled: false,
          },
        ]),
      );

      const [coupon] = await service.getCouponId(
        offerId,
        new Date('2026-07-15T12:00:00.000Z'),
      );

      expect(coupon).not.toHaveProperty('destination_url');
      expect(coupon).not.toHaveProperty('discount_type');
      expect(coupon).not.toHaveProperty('discount_currency');
      expect(coupon).not.toHaveProperty('max_cap_enabled');
      expect(coupon).not.toHaveProperty('max_cap_currency');
    });
  });

  describe('findOne (public detail)', () => {
    it('findOne > given a live offer id > then it returns customer-safe fields and never the raw partner link (#3130)', async () => {
      const offerId = new Types.ObjectId().toHexString();
      const query = makeQuery({
        _id: offerId,
        offer_name: 'Nike',
        tracking_link: 'https://track.example/nike',
        directory_page: 'https://app.involve.asia/nike',
        preview_url: 'https://track.example/nike-preview',
        is_platform: true,
        offer_display_tags: {
          brand_category_enabled: true,
          brand_category_label: 'Digital Services',
          extra_cashback_tag: false,
          grab_coupon_tag: false,
          expire_in_days_enabled: false,
          expire_in_days: null,
        },
        reviewed_by: 'admin-1',
        reviewed_at: new Date('2026-01-01T00:00:00.000Z'),
        rejection_reason: 'old reason',
      });
      offerModel.findOne.mockReturnValue(query);

      const result = await service.findOne(offerId);

      expect(offerModel.findOne).toHaveBeenCalledWith({
        _id: offerId,
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
        cashback_allowed: { $ne: false },
        source: { $ne: 'manual' },
        offer_id: { $type: 'number', $gt: 0 },
        merchant_id: { $type: 'number', $gt: 0 },
      });
      const detailSelect = String(query.select.mock.calls[0][0]).split(' ');
      expect(detailSelect).not.toContain('tracking_link');
      expect(detailSelect).not.toContain('directory_page');
      expect(detailSelect).not.toContain('preview_url');
      expect(query.select).toHaveBeenCalledWith(
        expect.stringContaining('offer_display_tags'),
      );
      expect(query.select).toHaveBeenCalledWith(
        expect.stringContaining('note_to_user'),
      );
      // #503 — platform flag surfaced to the customer detail payload.
      expect(query.select).toHaveBeenCalledWith(
        expect.stringContaining('is_platform'),
      );
      expect(result).toEqual(
        expect.objectContaining({
          _id: offerId,
          offer_name: 'Nike',
          is_platform: true,
          offer_display_tags: {
            brand_category_enabled: true,
            brand_category_label: 'Digital Services',
            extra_cashback_tag: false,
            grab_coupon_tag: false,
            expire_in_days_enabled: false,
            expire_in_days: null,
          },
        }),
      );
      expect(result).not.toHaveProperty('reviewed_by');
      expect(result).not.toHaveProperty('reviewed_at');
      expect(result).not.toHaveProperty('rejection_reason');
      expect(result).not.toHaveProperty('tracking_link');
      expect(result).not.toHaveProperty('directory_page');
      expect(result).not.toHaveProperty('preview_url');
    });

    // #2839 — the shop page shows the same customer name as the list card.
    it('findOne > given a partner programme name > then offer_name_display is the customer name', async () => {
      const offerId = new Types.ObjectId().toHexString();
      offerModel.findOne.mockReturnValue(
        makeQuery({
          _id: offerId,
          offer_id: 4942,
          merchant_id: 103788,
          offer_name: 'Gother (TH) - CPS',
          offer_name_display: '',
          tracking_link: 'https://track.example/gother',
        }),
      );

      const result = await service.findOne(offerId);

      expect(result).toEqual(
        expect.objectContaining({
          offer_name_display: 'Gother',
          offer_name: 'Gother (TH) - CPS',
        }),
      );
      expect(result).not.toHaveProperty('tracking_link');
    });

    it('findOne > given an invalid offer id > then it returns null without querying Mongo', async () => {
      await expect(service.findOne('not-an-objectid')).resolves.toBeNull();

      expect(offerModel.findOne).not.toHaveBeenCalled();
    });

    it('findOne > given a manual tracking-period offer > then the payload carries derived tracking_period and never the raw fields', async () => {
      const offerId = new Types.ObjectId().toHexString();
      const query = makeQuery({
        _id: offerId,
        offer_name: 'Nike',
        tracking_period_mode: 'manual',
        tracking_days: 7,
        confirm_days: 45,
        validation_terms: 15,
      });
      offerModel.findOne.mockReturnValue(query);

      const result = await service.findOne(offerId);

      expect(result).toEqual(
        expect.objectContaining({
          tracking_period: {
            tracking_days: 7,
            confirm_days: 45,
            source: 'manual',
            tracking_source: 'manual',
            confirm_source: 'manual',
            flow_type: 'three_step',
            tracking_subtitle: 'from the following month',
            confirm_subtitle: 'after validation',
          },
        }),
      );
      // Raw config/partner fields stay private to admin surfaces.
      expect(result).not.toHaveProperty('tracking_period_mode');
      expect(result).not.toHaveProperty('tracking_mode');
      expect(result).not.toHaveProperty('confirm_mode');
      expect(result).not.toHaveProperty('payment_terms');
      expect(result).not.toHaveProperty('tracking_days');
      expect(result).not.toHaveProperty('confirm_days');
      expect(result).not.toHaveProperty('validation_terms');
      expect(result).not.toHaveProperty('flow_type');
      expect(result).not.toHaveProperty('tracking_subtitle');
      expect(result).not.toHaveProperty('confirm_subtitle');
      expect(result).not.toHaveProperty('competitor_rates');
    });

    it('findOne > given competitor_rates on the document > then public detail omits them and exposes competitor_rate_labels', async () => {
      const offerId = new Types.ObjectId().toHexString();
      const query = makeQuery({
        _id: offerId,
        offer_name: 'Shopee',
        competitor_rates: [
          {
            platform: 'shopback',
            net_rate_percent: 8,
            as_of: '2026-08-31',
            caveat: 'in_app_only',
          },
        ],
      });
      offerModel.findOne.mockReturnValue(query);

      const result = await service.findOne(offerId);

      expect(result).toMatchObject({ offer_name: 'Shopee' });
      expect(result).not.toHaveProperty('competitor_rates');
      expect(result).toMatchObject({
        competitor_rate_labels: [
          {
            platform: 'shopback',
            net_rate_percent: 8,
            as_of: '2026-08-31',
            caveat: 'in_app_only',
          },
        ],
      });
    });

    it('findOne > given a stored two_step flow with custom subtitles > then the derived tracking_period carries them', async () => {
      const offerId = new Types.ObjectId().toHexString();
      const query = makeQuery({
        _id: offerId,
        offer_name: 'Nike',
        tracking_period_mode: 'manual',
        tracking_days: 7,
        confirm_days: 45,
        flow_type: 'two_step',
        tracking_subtitle: 'after the return window closes',
        confirm_subtitle: 'once the store approves',
      });
      offerModel.findOne.mockReturnValue(query);

      const result = await service.findOne(offerId);

      expect(query.select).toHaveBeenCalledWith(
        expect.stringContaining('flow_type'),
      );
      expect(result).toEqual(
        expect.objectContaining({
          tracking_period: {
            tracking_days: 7,
            confirm_days: 45,
            source: 'manual',
            tracking_source: 'manual',
            confirm_source: 'manual',
            flow_type: 'two_step',
            tracking_subtitle: 'after the return window closes',
            confirm_subtitle: 'once the store approves',
          },
        }),
      );
    });

    it('findOne > given an involve offer in auto mode > then each window mirrors its own partner field', async () => {
      const offerId = new Types.ObjectId().toHexString();
      const query = makeQuery({
        _id: offerId,
        offer_name: 'Lazada',
        validation_terms: 15,
        payment_terms: 60,
      });
      offerModel.findOne.mockReturnValue(query);

      const result = await service.findOne(offerId);

      // Both partner fields must be SELECTED here. Omitting payment_terms
      // resolved confirm_days to the 30-day default on this endpoint while the
      // admin preview showed 60 — customer and operator reading different
      // promises off the same offer.
      expect(query.select).toHaveBeenCalledWith(
        expect.stringContaining('validation_terms'),
      );
      expect(query.select).toHaveBeenCalledWith(
        expect.stringContaining('payment_terms'),
      );
      expect(result).toEqual(
        expect.objectContaining({
          tracking_period: {
            tracking_days: 15,
            confirm_days: 60,
            source: 'partner',
            tracking_source: 'partner',
            confirm_source: 'partner',
            flow_type: 'three_step',
            tracking_subtitle: 'from the following month',
            confirm_subtitle: 'after validation',
          },
        }),
      );
    });
  });

  describe('findOneAdmin (authenticated editor detail)', () => {
    it('returns the saved merchant allowlist that the public detail intentionally omits', async () => {
      const offerId = new Types.ObjectId().toHexString();
      const adminOffer = {
        _id: offerId,
        offer_name: 'Shopee',
        merchant_domains: ['shopee.co.th', 'seller.shopee.co.th'],
      };
      offerModel.findById.mockReturnValue(makeQuery(adminOffer));

      // The admin detail route also carries `mintability`, because the brand edit
      // screen fetches this route rather than the list. Asserted by exact shape
      // rather than objectContaining so an accidental future addition to an admin
      // payload still fails here. `no_provider_for_source` is what the stub
      // registry yields, mirroring a real `source: 'manual'` row.
      await expect(service.findOneAdmin(offerId)).resolves.toEqual({
        ...adminOffer,
        mintability: {
          can_mint: false,
          reason: 'no_provider_for_source',
          // #1835 — this fixture DOES configure merchant_domains, so it reports a
          // reviewed authority. The 262 production rows report the fallback.
          product_authority: 'reviewed',
        },
      });
      expect(offerModel.findById).toHaveBeenCalledWith(offerId);
    });

    it('rejects a malformed id without querying Mongo', async () => {
      await expect(service.findOneAdmin('not-an-objectid')).resolves.toBeNull();
      expect(offerModel.findById).not.toHaveBeenCalled();
    });
  });

  describe('removeOffer', () => {
    const ownedAsset = (ownerKey: string) => ({
      provider: 'r2',
      ownership: 'command-owned',
      owner_key: ownerKey,
      owner_attempt_token: 'offer-delete-attempt',
      url: `https://media.example/${ownerKey}.png`,
      bucket: 'media',
      object_key: `brands/${ownerKey}/offer-delete-attempt/${'a'.repeat(64)}.png`,
      sha256: 'a'.repeat(64),
      original_name: `${ownerKey}.png`,
      content_type: 'image/png',
    });

    it('removeOffer > before activation > preserves the standalone legacy delete', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      const id = new Types.ObjectId().toHexString();
      // #3112: the legacy path reads the row first for the history guard.
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: new Types.ObjectId(id), offer_id: 4242 }),
      );

      await expect(service.removeOffer(id)).resolves.toEqual({
        message: 'Offer deleted successfully',
      });

      expect(favoriteOfferModel.deleteMany).toHaveBeenCalledWith({
        offer_id: new Types.ObjectId(id),
      });
      expect(topBrandConfigModel.updateOne).toHaveBeenCalledWith(
        {},
        {
          $pull: {
            brands: { offerId: id },
            brandsDesktop: { offerId: id },
            brandsMobile: { offerId: id },
          },
        },
      );
      expect(searchBoostModel.deleteMany).toHaveBeenCalledWith({
        offer_id: id,
      });
      expect(offerModel.findOneAndDelete).toHaveBeenCalledWith({
        _id: new Types.ObjectId(id),
        $nor: [
          {
            source: 'manual',
            provider_offer_id: { $type: 'number' },
            provider_merchant_id: { $type: 'number' },
          },
        ],
      });
      expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
      expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
    });

    it('removeOffer > refuses to free a provider identity while manual receipts may still exist', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      const id = new Types.ObjectId().toHexString();
      offerModel.findOneAndDelete.mockResolvedValue(null);
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: id,
          source: 'manual',
          provider_offer_id: 4648,
          provider_merchant_id: 103494,
        }),
      );

      await expect(service.removeOffer(id)).rejects.toThrow(
        'Provider-bound manual offers must be disabled, not deleted',
      );
      // #3112: the row is read first, so the refusal now comes before any
      // write (the delete filter still fences the race).
      expect(offerModel.findOneAndDelete).not.toHaveBeenCalled();
      expect(favoriteOfferModel.deleteMany).not.toHaveBeenCalled();
      expect(topBrandConfigModel.updateOne).not.toHaveBeenCalled();
      expect(searchBoostModel.deleteMany).not.toHaveBeenCalled();
    });

    it('removeOffer > journals tracked media and removes every owner reference in one transaction before cleanup', async () => {
      const id = new Types.ObjectId().toHexString();
      const logoAsset = ownedAsset('offer-delete-logo');
      const bannerAsset = ownedAsset('offer-delete-banner');
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: id,
          logo: logoAsset.url,
          logo_asset: logoAsset,
          banner: bannerAsset.url,
          banner_asset: bannerAsset,
        }),
      );

      await expect(service.removeOffer(id)).resolves.toEqual({
        message: 'Offer deleted successfully',
      });

      expect(offerModel.findById).toHaveBeenCalledWith(id);
      expect(policyMediaCleanup.journalCommandOwnedAssets).toHaveBeenCalledWith(
        expect.objectContaining({
          owner_type: 'offer',
          owner_id: new Types.ObjectId(id),
          request_key: `offer-delete:${id}:v1`,
          attempt_token: `offer-delete:${id}:v1`,
          reason: 'content-delete',
          assets: [logoAsset, bannerAsset],
        }),
        { id: 'integrity-session' },
      );
      expect(favoriteOfferModel.deleteMany).toHaveBeenCalledWith(
        { offer_id: new Types.ObjectId(id) },
        { session: { id: 'integrity-session' } },
      );
      expect(topBrandConfigModel.updateOne).toHaveBeenCalledWith(
        {},
        {
          $pull: {
            brands: { offerId: id },
            brandsDesktop: { offerId: id },
            brandsMobile: { offerId: id },
          },
        },
        { session: { id: 'integrity-session' } },
      );
      expect(searchBoostModel.deleteMany).toHaveBeenCalledWith(
        { offer_id: id },
        { session: { id: 'integrity-session' } },
      );
      expect(offerModel.deleteOne).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(id),
          $nor: [
            {
              source: 'manual',
              provider_offer_id: { $type: 'number' },
              provider_merchant_id: { $type: 'number' },
            },
          ],
        },
        { session: { id: 'integrity-session' } },
      );
      expect(policyMediaCleanup.processRequest).toHaveBeenCalledWith(
        `offer-delete:${id}:v1`,
      );
    });

    it('removeOffer > replays a valid already-absent delete through the same cleanup key', async () => {
      const id = new Types.ObjectId().toHexString();
      offerModel.findById.mockReturnValue(makeQuery(null));

      await expect(service.removeOffer(id)).resolves.toEqual({
        message: 'Offer deleted successfully',
      });

      expect(offerModel.deleteOne).not.toHaveBeenCalled();
      expect(favoriteOfferModel.deleteMany).not.toHaveBeenCalled();
      expect(policyMediaCleanup.processRequest).toHaveBeenCalledWith(
        `offer-delete:${id}:v1`,
      );
    });

    it('removeOffer > resolves an unknown committed transaction from primary before cleanup', async () => {
      const id = new Types.ObjectId().toHexString();
      const transactionError = new Error('commit response lost');
      categoryIntegrity.withIntegrityMutation.mockImplementationOnce(
        async (writer) => {
          await writer({ id: 'integrity-session' });
          throw transactionError;
        },
      );
      offerModel.findById
        .mockReturnValueOnce(makeQuery({ _id: id }))
        .mockReturnValueOnce(makeQuery(null));

      await expect(service.removeOffer(id)).resolves.toEqual({
        message: 'Offer deleted successfully',
      });
      expect(policyMediaCleanup.processRequest).toHaveBeenCalledWith(
        `offer-delete:${id}:v1`,
      );
    });

    it('removeOffer > refuses cleanup when an unknown transaction still has its owner on primary', async () => {
      const id = new Types.ObjectId().toHexString();
      const transactionError = new Error('transaction rolled back');
      categoryIntegrity.withIntegrityMutation.mockImplementationOnce(
        async (writer) => {
          await writer({ id: 'integrity-session' });
          throw transactionError;
        },
      );
      offerModel.findById
        .mockReturnValueOnce(makeQuery({ _id: id }))
        .mockReturnValueOnce(makeQuery({ _id: id }));

      await expect(service.removeOffer(id)).rejects.toThrow(
        'transaction rolled back',
      );
      expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
    });

    it('removeOffer > refuses cleanup when the authoritative primary reread fails', async () => {
      const id = new Types.ObjectId().toHexString();
      categoryIntegrity.withIntegrityMutation.mockImplementationOnce(
        async (writer) => {
          await writer({ id: 'integrity-session' });
          throw new Error('commit response lost');
        },
      );
      const primaryFailure = makeQuery(null);
      primaryFailure.lean.mockRejectedValueOnce(new Error('primary offline'));
      offerModel.findById
        .mockReturnValueOnce(makeQuery({ _id: id }))
        .mockReturnValueOnce(primaryFailure);

      await expect(service.removeOffer(id)).rejects.toMatchObject({
        status: 503,
        response: expect.objectContaining({
          code: 'OFFER_DELETE_OUTCOME_UNCERTAIN',
        }),
      });
      expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
    });

    it('removeOffer > keeps globally referenced media as explicit cleanup debt', async () => {
      const id = new Types.ObjectId().toHexString();
      offerModel.findById.mockReturnValue(
        makeQuery({ _id: id, logo_asset: ownedAsset('shared-logo') }),
      );
      policyMediaCleanup.processRequest.mockResolvedValueOnce({
        deleted: 0,
        pending: 1,
      });

      await expect(service.removeOffer(id)).resolves.toEqual({
        message: 'Offer deleted successfully',
        media_cleanup_pending: true,
        media_cleanup_request_key: `offer-delete:${id}:v1`,
      });
    });

    /*
     * #3112 — a programme with history is switched Off, never deleted. Deleting
     * it rewrote old orders, blocked claims, and the next partner sync brought
     * the row back. Orders, Shop now taps and missing-order claims each block.
     */
    describe('given the programme has history (#3112)', () => {
      const involveOffer = (id: string) => ({
        _id: new Types.ObjectId(id),
        source: 'involve',
        offer_id: 4242,
        merchant_id: 909,
      });
      const blocked = (what: string) => ({
        status: 409,
        response: expect.objectContaining({
          code: 'OFFER_DELETE_BLOCKED',
          message: expect.stringContaining(what),
        }),
      });

      function expectNothingDeleted() {
        expect(offerModel.deleteOne).not.toHaveBeenCalled();
        expect(offerModel.findOneAndDelete).not.toHaveBeenCalled();
        expect(favoriteOfferModel.deleteMany).not.toHaveBeenCalled();
        expect(topBrandConfigModel.updateOne).not.toHaveBeenCalled();
        expect(searchBoostModel.deleteMany).not.toHaveBeenCalled();
        expect(
          policyMediaCleanup.journalCommandOwnedAssets,
        ).not.toHaveBeenCalled();
        expect(policyMediaCleanup.processRequest).not.toHaveBeenCalled();
      }

      it('removeOffer > given one order > refuses with 409 OFFER_DELETE_BLOCKED and deletes nothing', async () => {
        const id = new Types.ObjectId().toHexString();
        offerModel.findById.mockReturnValue(makeQuery(involveOffer(id)));
        conversionModel.exists.mockReturnValue(makeQuery({ _id: 'order-1' }));

        await expect(service.removeOffer(id)).rejects.toMatchObject(
          blocked('orders'),
        );

        // Legacy Involve orders carry no source, so null must match too.
        expect(conversionModel.exists).toHaveBeenCalledWith({
          offer_id: 4242,
          source: { $in: ['involve', null] },
        });
        expectNothingDeleted();
      });

      it('removeOffer > given one Shop now tap > refuses with 409 and deletes nothing', async () => {
        const id = new Types.ObjectId().toHexString();
        offerModel.findById.mockReturnValue(makeQuery(involveOffer(id)));
        trackingTapModel.exists.mockReturnValue(makeQuery({ _id: 'tap-1' }));

        await expect(service.removeOffer(id)).rejects.toMatchObject(
          blocked('Shop now taps'),
        );

        expect(trackingTapModel.exists).toHaveBeenCalledWith({
          offer_id: 4242,
          partner: 'involve',
        });
        expectNothingDeleted();
      });

      it('removeOffer > given a saved tracking link from before the tap log > refuses with 409 and deletes nothing', async () => {
        // `deeplinks` is the tap record older than tracking_taps (90-day TTL):
        // one row per member link, with every tap time in click_date.
        const id = new Types.ObjectId().toHexString();
        offerModel.findById.mockReturnValue(makeQuery(involveOffer(id)));
        deeplinkModel.exists.mockReturnValue(makeQuery({ _id: 'link-1' }));

        await expect(service.removeOffer(id)).rejects.toMatchObject(
          blocked('Shop now taps'),
        );

        expect(deeplinkModel.exists).toHaveBeenCalledWith({
          offer_id: 4242,
          source: { $in: ['involve', null, 'involve_xtra_click'] },
        });
        expectNothingDeleted();
      });

      it('removeOffer > given one missing-order claim > refuses with 409 and deletes nothing', async () => {
        const id = new Types.ObjectId().toHexString();
        offerModel.findById.mockReturnValue(makeQuery(involveOffer(id)));
        missionOrderModel.exists.mockReturnValue(makeQuery({ _id: 'claim-1' }));

        await expect(service.removeOffer(id)).rejects.toMatchObject(
          blocked('missing-order claims'),
        );

        expect(missionOrderModel.exists).toHaveBeenCalledWith({
          offer_id: new Types.ObjectId(id),
        });
        expectNothingDeleted();
      });

      it('removeOffer > given orders, taps and claims > names all three and tells the admin to switch it Off', async () => {
        const id = new Types.ObjectId().toHexString();
        offerModel.findById.mockReturnValue(makeQuery(involveOffer(id)));
        conversionModel.exists.mockReturnValue(makeQuery({ _id: 'order-1' }));
        trackingTapModel.exists.mockReturnValue(makeQuery({ _id: 'tap-1' }));
        missionOrderModel.exists.mockReturnValue(makeQuery({ _id: 'claim-1' }));

        await expect(service.removeOffer(id)).rejects.toMatchObject({
          status: 409,
          response: {
            code: 'OFFER_DELETE_BLOCKED',
            message:
              'This programme cannot be deleted because it has orders, Shop now taps and missing-order claims. Deleting it would break those records. Switch it Off instead: members stop seeing it and its history stays.',
          },
        });
        expectNothingDeleted();
      });

      it('removeOffer > given no orders, taps or claims > checks each and deletes as before', async () => {
        const id = new Types.ObjectId().toHexString();
        offerModel.findById.mockReturnValue(makeQuery(involveOffer(id)));

        await expect(service.removeOffer(id)).resolves.toEqual({
          message: 'Offer deleted successfully',
        });

        const session = { id: 'integrity-session' };
        for (const model of [
          conversionModel,
          trackingTapModel,
          deeplinkModel,
          missionOrderModel,
        ]) {
          expect(model.exists).toHaveBeenCalledTimes(1);
          expect(
            model.exists.mock.results[0].value.session,
          ).toHaveBeenCalledWith(session);
        }
        expect(offerModel.deleteOne).toHaveBeenCalledTimes(1);
      });

      it('removeOffer > before activation > the legacy delete refuses a programme with an order too', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        const id = new Types.ObjectId().toHexString();
        offerModel.findById.mockReturnValue(makeQuery(involveOffer(id)));
        conversionModel.exists.mockReturnValue(makeQuery({ _id: 'order-1' }));

        await expect(service.removeOffer(id)).rejects.toMatchObject(
          blocked('orders'),
        );
        expectNothingDeleted();
      });

      it('removeOffer > given a manual programme > matches orders by its catalogue identity', async () => {
        const id = new Types.ObjectId().toHexString();
        offerModel.findById.mockReturnValue(
          makeQuery({
            _id: new Types.ObjectId(id),
            source: 'manual',
            offer_id: 900001,
          }),
        );
        conversionModel.exists.mockReturnValue(makeQuery({ _id: 'order-1' }));

        await expect(service.removeOffer(id)).rejects.toMatchObject(
          blocked('orders'),
        );

        expect(conversionModel.exists).toHaveBeenCalledWith({
          catalog_offer_source: 'manual',
          catalog_offer_id: 900001,
        });
        expect(trackingTapModel.exists).toHaveBeenCalledWith({
          offer_id: 900001,
          partner: 'manual',
        });
        expectNothingDeleted();
      });
    });
  });

  describe('createAdminOffer', () => {
    it('createAdminOffer > before activation > preserves the standalone legacy create', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      offerModel.create.mockResolvedValue({ _id: 'legacy-offer' });

      await expect(
        service.createAdminOffer({
          brand_name: 'Legacy Brand',
          affiliate_tracking_link: 'https://track.example/legacy',
          policy_category_id: '507f1f77bcf86cd799439011',
        }),
      ).resolves.toEqual({ _id: 'legacy-offer' });

      expect(offerModel.create.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          offer_name: 'Legacy Brand - CPS',
          policy_category_id: '507f1f77bcf86cd799439011',
        }),
      );
      expect(Array.isArray(offerModel.create.mock.calls[0][0])).toBe(false);
      expect(
        categoryIntegrity.assertPolicyCategoryAssignmentReady,
      ).not.toHaveBeenCalled();
      expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
      expect(policyMediaWrite.execute).not.toHaveBeenCalled();
    });

    it('createAdminOffer > before activation upload failure > preserves the field-specific 500 message', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      storedMediaService.upload.mockRejectedValue(
        new Error('storage unavailable'),
      );

      await expect(
        service.createAdminOffer(
          {
            brand_name: 'Legacy Brand',
            affiliate_tracking_link: 'https://track.example/legacy',
          },
          {
            logo_desktop: [{ originalname: 'logo.png' } as Express.Multer.File],
          },
        ),
      ).rejects.toMatchObject({
        status: 500,
        message: 'Failed to upload logo (desktop): storage unavailable',
      });
    });

    it('createAdminOffer > given brand form data > then creates an approved manual offer with tracking_link', async () => {
      const result = await service.createAdminOffer({
        brand_name: 'Orbit Airways',
        affiliate_tracking_link: ' https://track.example/orbit ',
        countries: 'Thailand',
        currency: 'THB',
        disabled: 'false',
        extra_store: 'true',
        commission_store: '7.5',
        max_cap: '500',
        is_global: 'true',
        is_platform: 'true',
        default_country: 'Thailand',
        note_to_user: '  Book through GoGoCash for eligible cashback.  ',
        policy_category_id: '507f1f77bcf86cd799439011',
        custom_terms: '  New customers only.  ',
        product_types: JSON.stringify([
          {
            name: 'Flights',
            commission_info: '7.5%',
            deeplink: 'https://gogocash.app/open/orbit',
          },
        ]),
      });

      expect(offerModel.create.mock.calls[0][0][0]).toEqual(
        expect.objectContaining({
          offer_name: 'Orbit Airways - CPS',
          offer_name_display: 'Orbit Airways',
          tracking_link: 'https://track.example/orbit',
          preview_url: 'https://track.example/orbit',
          directory_page: 'https://track.example/orbit',
          disabled: false,
          extra_store: true,
          commission_store: 7.5,
          max_cap: 500,
          status: 'approved',
          source: 'manual',
          is_global: true,
          is_platform: true,
          default_country: 'Thailand',
          note_to_user: 'Book through GoGoCash for eligible cashback.',
          policy_category_id: '507f1f77bcf86cd799439011',
          custom_terms: 'New customers only.',
          product_type: [
            {
              name: 'Flights',
              commission_info: '7.5%',
              deeplink: 'https://gogocash.app/open/orbit',
            },
          ],
        }),
      );
      expect(result).toEqual({ _id: 'created-offer' });
    });

    it('createAdminOffer > given max_cap "0" > then the new offer starts with Max cap Off (no cap), not a cap of 0 (#2837)', async () => {
      await service.createAdminOffer({
        brand_name: 'Orbit Airways',
        affiliate_tracking_link: 'https://track.example/orbit',
        countries: 'Thailand',
        currency: 'THB',
        max_cap: '0',
      });

      expect(offerModel.create.mock.calls[0][0][0].max_cap).toBeNull();
    });

    it('createAdminOffer > rejects provider identity outside the guarded binding command', async () => {
      await expect(
        service.createAdminOffer({
          brand_name: 'Unsafe Manual Brand',
          affiliate_tracking_link: 'https://track.example/manual',
          provider_offer_id: '4648',
          provider_merchant_id: '103494',
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(offerModel.create).not.toHaveBeenCalled();
    });

    it('createAdminOffer > given custom-writing mode > then persists the sentinel for mode inference', async () => {
      await service.createAdminOffer({
        brand_name: 'Custom Policy Brand',
        affiliate_tracking_link: 'https://track.example/custom-policy',
        policy_category_id: 'custom',
        custom_terms: 'A deliberately authored custom policy.',
      });

      expect(offerModel.create.mock.calls[0][0][0]).toEqual(
        expect.objectContaining({
          policy_category_id: 'custom',
          custom_terms: 'A deliberately authored custom policy.',
        }),
      );
    });

    it('createAdminOffer > given manual tracking period FormData > then persists mode, days, flow_type, and subtitles', async () => {
      await service.createAdminOffer({
        brand_name: 'Tracking Period Brand',
        affiliate_tracking_link: 'https://track.example/tracking-period',
        tracking_period_mode: 'manual',
        tracking_days: '21',
        confirm_days: '45',
        flow_type: 'two_step',
        tracking_subtitle: '  after the return window closes  ',
        confirm_subtitle: '  once partner validates  ',
      });

      expect(offerModel.create.mock.calls[0][0][0]).toEqual(
        expect.objectContaining({
          tracking_period_mode: 'manual',
          tracking_days: 21,
          confirm_days: 45,
          flow_type: 'two_step',
          tracking_subtitle: 'after the return window closes',
          confirm_subtitle: 'once partner validates',
        }),
      );
    });

    // The admin UPDATE path (coerceOptionalDayCount) rejects an out-of-range or
    // non-integer day count with 400. Create silently dropped it and persisted
    // mode:'manual' with no days, so the offer fell back to defaults and the
    // admin was told the save succeeded with numbers they never chose.
    it.each([
      ['tracking_days', '0'],
      ['tracking_days', '400'],
      ['confirm_days', 'abc'],
      ['confirm_days', '2.5'],
    ])(
      'createAdminOffer > given manual mode with invalid %s=%s > then rejects instead of silently defaulting',
      async (field, value) => {
        await expect(
          service.createAdminOffer({
            brand_name: 'Tracking Period Brand',
            affiliate_tracking_link: 'https://track.example/tp',
            tracking_period_mode: 'manual',
            [field]: value,
          }),
        ).rejects.toThrow(/whole number of days/i);
        expect(offerModel.create).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['custom_terms', 'x'.repeat(50_001)],
      ['note_to_user', 'x'.repeat(2_001)],
    ])(
      'createAdminOffer > given oversized %s > then rejects before persistence',
      async (field, value) => {
        await expect(
          service.createAdminOffer(
            {
              brand_name: 'Oversized Brand',
              affiliate_tracking_link: 'https://track.example/oversized',
              [field]: value,
            },
            {
              logo_desktop: [
                { originalname: 'logo.png' } as Express.Multer.File,
              ],
            },
          ),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(offerModel.create).not.toHaveBeenCalled();
      },
    );

    it('createAdminOffer > given app_deeplink > then persists it on the offer', async () => {
      await service.createAdminOffer({
        brand_name: 'Deeplink Brand',
        affiliate_tracking_link: 'https://track.example/deeplink',
        app_deeplink: 'https://gogocash.app/open/deeplink-brand?bestRate=5',
      });

      expect(offerModel.create.mock.calls[0][0][0]).toEqual(
        expect.objectContaining({
          app_deeplink: 'https://gogocash.app/open/deeplink-brand?bestRate=5',
        }),
      );
    });

    it('createAdminOffer > given a failing media upload > then surfaces a clear asset-specific error', async () => {
      storedMediaService.upload.mockRejectedValueOnce(
        new Error('gcs quota exceeded'),
      );
      await expect(
        service.createAdminOffer(
          {
            brand_name: 'Logo Brand',
            affiliate_tracking_link: 'https://track.example/x',
          },
          { logo_desktop: [{} as any] },
        ),
      ).rejects.toThrow('gcs quota exceeded');
      expect(offerModel.create).not.toHaveBeenCalled();
    });

    it('createAdminOffer > second upload fails > delegates recovery to the durable media command', async () => {
      storedMediaService.upload
        .mockResolvedValueOnce('stored-logo')
        .mockRejectedValueOnce(new Error('banner upload failed'));

      await expect(
        service.createAdminOffer(
          {
            brand_name: 'Partial Upload Brand',
            affiliate_tracking_link: 'https://track.example/partial',
          },
          {
            logo_desktop: [{} as Express.Multer.File],
            banner: [{} as Express.Multer.File],
          },
        ),
      ).rejects.toThrow('banner upload failed');
      expect(storedMediaService.deleteStored).not.toHaveBeenCalled();
      expect(policyMediaWrite.execute).toHaveBeenCalledTimes(1);
      expect(offerModel.create).not.toHaveBeenCalled();
    });

    it('createAdminOffer > category fence rejects > leaves recovery to the durable media command', async () => {
      storedMediaService.upload
        .mockResolvedValueOnce('stored-logo')
        .mockResolvedValueOnce('stored-banner');
      categoryIntegrity.withPolicyCategoryAssignment.mockRejectedValueOnce(
        new ConflictException('Category changed; refresh and try again.'),
      );

      await expect(
        service.createAdminOffer(
          {
            brand_name: 'Racing Category Brand',
            affiliate_tracking_link: 'https://track.example/race',
            policy_category_id: new Types.ObjectId().toHexString(),
          },
          {
            logo_desktop: [{} as Express.Multer.File],
            banner: [{} as Express.Multer.File],
          },
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(storedMediaService.deleteStored).not.toHaveBeenCalled();
      expect(offerModel.create).not.toHaveBeenCalled();
    });

    it('createAdminOffer > given canonical media > then uploads two files once and aliases their stored references', async () => {
      storedMediaService.upload
        .mockResolvedValueOnce('stored-logo')
        .mockResolvedValueOnce('stored-banner');

      await service.createAdminOffer(
        {
          brand_name: 'Two Asset Brand',
          affiliate_tracking_link: 'https://track.example/two-assets',
        },
        {
          logo_desktop: [{ originalname: 'logo.png' } as Express.Multer.File],
          banner: [{ originalname: 'banner.png' } as Express.Multer.File],
        },
      );

      expect(storedMediaService.upload).toHaveBeenCalledTimes(2);
      expect(offerModel.create.mock.calls[0][0][0]).toEqual(
        expect.objectContaining({
          logo: 'stored-logo',
          logo_desktop: 'stored-logo',
          logo_mobile: 'stored-logo',
          banner: 'stored-banner',
          banner_mobile: 'stored-banner',
          logo_circle: 'stored-logo',
        }),
      );
    });

    it('createAdminOffer > given duplicated legacy media fields > then uploads each physical asset only once', async () => {
      const logo = { originalname: 'logo.png' } as Express.Multer.File;
      const banner = { originalname: 'banner.png' } as Express.Multer.File;

      await service.createAdminOffer(
        {
          brand_name: 'Legacy Media Brand',
          affiliate_tracking_link: 'https://track.example/legacy-media',
        },
        {
          logo_desktop: [logo],
          logo_mobile: [logo],
          banner: [banner],
          banner_mobile: [banner],
          logo_circle: [banner],
        },
      );

      expect(storedMediaService.upload).toHaveBeenCalledTimes(2);
      expect(
        storedMediaService.upload.mock.calls.map(([file]) => file),
      ).toEqual([logo, banner]);
    });

    it('createAdminOffer > lost-response retry reuses the exact request-owned Offer identity and payload hash', async () => {
      const requestKey = 'offer-create:admin-retry-0001';
      const file = { originalname: 'logo.png' } as Express.Multer.File;

      await service.createAdminOffer(
        {
          request_key: requestKey,
          brand_name: 'Replay Brand',
          affiliate_tracking_link: 'https://track.example/replay',
          custom_terms: 'Original terms',
        },
        { logo_desktop: [file] },
      );
      await service.createAdminOffer(
        {
          request_key: requestKey,
          brand_name: 'Replay Brand',
          affiliate_tracking_link: 'https://track.example/replay',
          custom_terms: 'Original terms',
        },
        { logo_desktop: [file] },
      );

      const [first, replay] = policyMediaWrite.execute.mock.calls.map(
        ([input]) => input,
      );
      expect(String(replay.ownerId)).toBe(String(first.ownerId));
      expect(replay.payloadHash).toBe(first.payloadHash);
      expect(replay.requestKey).toBe(requestKey);
    });

    it('createAdminOffer > zero-file retry returns the committed Offer once and changed payload conflicts', async () => {
      const requestKey = 'offer-create:admin-zero-file-retry-0001';
      let committed:
        { ownerId: string; payloadHash: string; offer: unknown } | undefined;
      policyMediaWrite.execute.mockImplementation(async (input) => {
        if (committed) {
          expect(String(input.ownerId)).toBe(committed.ownerId);
          if (input.payloadHash !== committed.payloadHash) {
            throw new ConflictException(
              'request_key was already used for another media payload',
            );
          }
          return committed.offer;
        }
        const offer = await categoryIntegrity.withIntegrityMutation((session) =>
          input.commit({}, session),
        );
        committed = {
          ownerId: String(input.ownerId),
          payloadHash: input.payloadHash,
          offer,
        };
        return offer;
      });
      const body = {
        request_key: requestKey,
        brand_name: 'Zero File Replay Brand',
        affiliate_tracking_link: 'https://track.example/zero-file-replay',
        custom_terms: 'Original zero-file terms',
      };

      const created = await service.createAdminOffer(body);
      const replayed = await service.createAdminOffer(body);

      expect(replayed).toBe(created);
      expect(offerModel.create).toHaveBeenCalledTimes(1);
      expect(policyMediaWrite.execute).toHaveBeenCalledTimes(2);
      const [first, replay] = policyMediaWrite.execute.mock.calls.map(
        ([input]) => input,
      );
      expect(first.uploads).toEqual([]);
      expect(replay.uploads).toEqual([]);
      expect(String(replay.ownerId)).toBe(String(first.ownerId));
      expect(replay.payloadHash).toBe(first.payloadHash);

      await expect(
        service.createAdminOffer({
          ...body,
          custom_terms: 'Changed zero-file terms',
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(offerModel.create).toHaveBeenCalledTimes(1);
      expect(policyMediaWrite.execute).toHaveBeenCalledTimes(3);
    });

    it('createAdminOffer > reused request key with changed terms > keeps the owner identity but conflicts on payload', async () => {
      const requestKey = 'offer-create:admin-conflict-0001';
      const file = { originalname: 'logo.png' } as Express.Multer.File;
      let firstIdentity: { ownerId: string; payloadHash: string } | undefined;
      policyMediaWrite.execute.mockImplementation(async (input) => {
        if (!firstIdentity) {
          firstIdentity = {
            ownerId: String(input.ownerId),
            payloadHash: input.payloadHash,
          };
          return { _id: input.ownerId };
        }
        expect(String(input.ownerId)).toBe(firstIdentity.ownerId);
        if (input.payloadHash !== firstIdentity.payloadHash) {
          throw new ConflictException(
            'request_key was already used for another media payload',
          );
        }
        return { _id: input.ownerId };
      });

      await service.createAdminOffer(
        {
          request_key: requestKey,
          brand_name: 'Conflict Brand',
          affiliate_tracking_link: 'https://track.example/conflict',
          custom_terms: 'Original terms',
        },
        { logo_desktop: [file] },
      );
      await expect(
        service.createAdminOffer(
          {
            request_key: requestKey,
            brand_name: 'Conflict Brand',
            affiliate_tracking_link: 'https://track.example/conflict',
            custom_terms: 'Changed terms',
          },
          { logo_desktop: [file] },
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('createAdminOffer > given no tracking link > then it rejects without creating an offer', async () => {
      await expect(
        service.createAdminOffer({ brand_name: 'Missing Link' }),
      ).rejects.toMatchObject({ status: 400 });

      expect(offerModel.create).not.toHaveBeenCalled();
    });

    it('createAdminOffer > given a javascript: tracking link > then it rejects without creating an offer', async () => {
      await expect(
        service.createAdminOffer({
          brand_name: 'Hostile Brand',
          affiliate_tracking_link: 'javascript:alert(1)',
        }),
      ).rejects.toMatchObject({ status: 400 });

      expect(offerModel.create).not.toHaveBeenCalled();
    });

    it('createAdminOffer > given a relative tracking link > then it rejects without creating an offer', async () => {
      await expect(
        service.createAdminOffer({
          brand_name: 'Hostile Brand',
          affiliate_tracking_link: '/relative/path',
        }),
      ).rejects.toMatchObject({ status: 400 });

      expect(offerModel.create).not.toHaveBeenCalled();
    });

    it('createAdminOffer > given a tracking link with embedded credentials > then it rejects without creating an offer', async () => {
      await expect(
        service.createAdminOffer({
          brand_name: 'Hostile Brand',
          affiliate_tracking_link: 'https://user:pw@invol.co/aff_m',
        }),
      ).rejects.toMatchObject({ status: 400 });

      expect(offerModel.create).not.toHaveBeenCalled();
    });
  });

  describe('getOfferExtraPoint', () => {
    it('getOfferExtraPoint > given open quest tasks > then it returns enabled approved offers in quest order', async () => {
      const offerA = new Types.ObjectId();
      const offerB = new Types.ObjectId();
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(),
          status: 'open',
          tasks: [
            {
              offer: offerB,
              offer_id: 202,
              merchant_id: 2002,
              extra_point: 25,
              sort_order: 1,
              enabled: true,
            },
            {
              offer: offerA,
              offer_id: 101,
              merchant_id: 1001,
              extra_point: 50,
              sort_order: 0,
              enabled: true,
              wording: 'Make an order on A',
            },
            {
              offer: new Types.ObjectId(),
              offer_id: 303,
              merchant_id: 3003,
              extra_point: 75,
              sort_order: 2,
              enabled: false,
            },
          ],
        }),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: offerB,
            offer_id: 202,
            merchant_id: 2002,
            offer_name: 'B',
            disabled: false,
            status: 'approved',
          },
          {
            _id: offerA,
            offer_id: 101,
            merchant_id: 1001,
            offer_name: 'A',
            disabled: false,
            status: 'approved',
          },
        ]),
      );

      const result = await service.getOfferExtraPoint();

      expect(questModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          publication_status: { $ne: 'draft' },
          status: { $ne: 'close' },
          $and: expect.arrayContaining([
            expect.objectContaining({ $or: expect.any(Array) }),
            expect.objectContaining({ $or: expect.any(Array) }),
          ]),
        }),
      );
      expect(offerModel.find).toHaveBeenCalledWith({
        _id: { $in: [offerA, offerB] },
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
        cashback_allowed: { $ne: false },
      });
      expect(result).toEqual([
        expect.objectContaining({
          _id: offerA,
          extra_point: 50,
          quest_task_sort_order: 0,
          quest_task_wording: 'Make an order on A',
        }),
        expect.objectContaining({
          _id: offerB,
          extra_point: 25,
          quest_task_sort_order: 1,
        }),
      ]);
      expect(result[0]).not.toHaveProperty('competitor_rates');
    });

    it('getOfferExtraPoint > given competitor_rates on the document > then the public payload omits them', async () => {
      const offerA = new Types.ObjectId();
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(),
          status: 'open',
          tasks: [
            {
              offer: offerA,
              offer_id: 101,
              merchant_id: 1001,
              extra_point: 50,
              sort_order: 0,
              enabled: true,
            },
          ],
        }),
      );
      const query = makeQuery([
        {
          _id: offerA,
          offer_id: 101,
          merchant_id: 1001,
          offer_name: 'A',
          competitor_rates: [
            {
              platform: 'shopback',
              net_rate_percent: 8,
              as_of: '2026-08-31',
              caveat: 'in_app_only',
            },
          ],
        },
      ]);
      offerModel.find.mockReturnValue(query);

      const result = await service.getOfferExtraPoint();

      expect(query.select).toHaveBeenCalledWith(
        expect.stringContaining('-competitor_rates'),
      );
      expect(result[0]).not.toHaveProperty('competitor_rates');
      expect(result[0]).not.toHaveProperty('competitor_rate_labels');
    });

    it('getOfferExtraPoint > given no quest tasks > then it falls back to the legacy extra_point query with active-offer filters', async () => {
      questModel.findOne.mockReturnValue(makeQuery({ _id: 'q1', tasks: [] }));

      await service.getOfferExtraPoint();

      expect(offerModel.find).toHaveBeenCalledWith({
        extra_point: { $gt: 1 },
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
        cashback_allowed: { $ne: false },
      });
    });

    it('getOfferExtraPoint > given a task_v2 referral/spend-only quest > then it returns no brand bonuses and never falls back globally', async () => {
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(),
          reward_model: 'task_v2',
          tasks: [
            {
              task_key: 'task_referral_key_1234',
              task_type: 'friend_referral',
              completion_rule: 'account_created',
              points: 50,
              enabled: true,
            },
            {
              task_key: 'task_spend_key_12345678',
              task_type: 'spend_target',
              spend_scope: 'any_shop_via_ggc',
              target_thb_minor: 100_000,
              points: 75,
              enabled: true,
            },
          ],
        }),
      );

      await expect(service.getOfferExtraPoint()).resolves.toEqual([]);
      expect(offerModel.find).not.toHaveBeenCalled();
    });

    it('getOfferExtraPoint > given mixed task_v2 tasks > then it projects only brand_purchase using canonical points', async () => {
      const offer = new Types.ObjectId();
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(),
          reward_model: 'task_v2',
          tasks: [
            {
              task_key: 'task_referral_key_1234',
              task_type: 'friend_referral',
              completion_rule: 'account_created',
              points: 500,
              enabled: true,
            },
            {
              task_key: 'task_brand_key_1234567',
              task_type: 'brand_purchase',
              offer,
              offer_id: 101,
              merchant_id: 1001,
              points: 75,
              sort_order: 1,
              enabled: true,
            },
          ],
        }),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: offer,
            offer_name: 'Canonical Brand',
            disabled: false,
            status: 'approved',
          },
        ]),
      );

      const result = await service.getOfferExtraPoint();

      expect(offerModel.find).toHaveBeenCalledWith({
        _id: { $in: [offer] },
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
        cashback_allowed: { $ne: false },
      });
      expect(result).toEqual([
        expect.objectContaining({
          _id: offer,
          extra_point: 75,
          quest_task_sort_order: 1,
        }),
      ]);
    });
  });

  describe('findMyOffer', () => {
    // An invalid/unknown user id must fail loudly rather than silently
    // returning another user's deeplinks.
    it('findMyOffer > given an unknown user > then it throws "User not found"', async () => {
      userModel.findOne.mockResolvedValue(null);

      await expect(
        service.findMyOffer(new Types.ObjectId().toHexString(), {
          page: 1,
          limit: 10,
        }),
      ).rejects.toThrow('User not found');
      expect(deeplinkModel.find).not.toHaveBeenCalled();
    });

    it('findMyOffer > given a known user > then each deeplink is enriched with its offer_name', async () => {
      const userId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userId });
      deeplinkModel.find.mockReturnValue(
        makeQuery([{ offer_id: 101, user_id: userId }]),
      );
      offerModel.find.mockReturnValue(
        makeQuery([{ offer_id: 101, offer_name: 'Shopee' }]),
      );

      const result = await service.findMyOffer(userId.toHexString(), {
        page: 1,
        limit: 10,
      });

      expect(result).toEqual([
        { offer_id: 101, user_id: userId, offer_name: 'Shopee' },
      ]);
    });

    // Code-health audit 2026-09: the page used to run one un-lean
    // `offerModel.findOne` per deeplink — and `offer_id` has no index of its
    // own, so each was a collection scan. One `$in` query replaces all of them.
    it('findMyOffer > given a page of deeplinks > then offer names come from ONE lean $in query with a projection', async () => {
      const userId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userId });
      deeplinkModel.find.mockReturnValue(
        makeQuery([
          { offer_id: 3, user_id: userId },
          { offer_id: 1, user_id: userId },
          { offer_id: 3, user_id: userId },
        ]),
      );
      const offerQuery = makeQuery([
        { offer_id: 1, offer_name: 'Lazada' },
        { offer_id: 3, offer_name: 'Shopee' },
      ]);
      offerModel.find.mockReturnValue(offerQuery);

      await service.findMyOffer(userId.toHexString(), { page: 1, limit: 10 });

      expect(offerModel.findOne).not.toHaveBeenCalled();
      expect(offerModel.find).toHaveBeenCalledTimes(1);
      expect(offerModel.find).toHaveBeenCalledWith(
        { offer_id: { $in: [3, 1] } },
        { _id: 0, offer_id: 1, offer_name: 1 },
      );
      expect(offerQuery.lean).toHaveBeenCalledTimes(1);
    });

    it('findMyOffer > given offers returned in a different order > then rows keep deeplink order and shape, and an unknown offer keeps an undefined offer_name', async () => {
      const userId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userId });
      const rows = [
        { _id: 'd3', offer_id: 3, user_id: userId, deeplink: 'https://a' },
        { _id: 'd2', offer_id: 2, user_id: userId, deeplink: 'https://b' },
        { _id: 'd1', offer_id: 1, user_id: userId, deeplink: 'https://c' },
      ];
      deeplinkModel.find.mockReturnValue(makeQuery(rows));
      offerModel.find.mockReturnValue(
        makeQuery([
          { offer_id: 1, offer_name: 'Lazada' },
          { offer_id: 3, offer_name: 'Shopee' },
        ]),
      );

      const result = await service.findMyOffer(userId.toHexString(), {
        page: 1,
        limit: 10,
      });

      expect(result).toEqual([
        { ...rows[0], offer_name: 'Shopee' },
        { ...rows[1], offer_name: undefined },
        { ...rows[2], offer_name: 'Lazada' },
      ]);
      // Same keys as the per-row version: offer_name is present even when no
      // offer matched, so the serialized JSON is unchanged.
      expect(Object.keys(result[1])).toEqual([
        '_id',
        'offer_id',
        'user_id',
        'deeplink',
        'offer_name',
      ]);
    });

    it('findMyOffer > given two offers sharing an offer_id (different sources) > then the first one returned wins, like findOne did', async () => {
      const userId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userId });
      deeplinkModel.find.mockReturnValue(
        makeQuery([{ offer_id: 7, user_id: userId }]),
      );
      const offerQuery = makeQuery([
        { offer_id: 7, offer_name: 'Oldest' },
        { offer_id: 7, offer_name: 'Newer' },
      ]);
      offerModel.find.mockReturnValue(offerQuery);

      const result = await service.findMyOffer(userId.toHexString(), {
        page: 1,
        limit: 10,
      });

      expect(offerQuery.sort).toHaveBeenCalledWith({ _id: 1 });
      expect(result).toEqual([
        { offer_id: 7, user_id: userId, offer_name: 'Oldest' },
      ]);
    });

    it('findMyOffer > given paging > then deeplinks are sorted newest first by _id before skip/limit', async () => {
      const userId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userId });
      const deeplinkQuery = makeQuery([]);
      deeplinkModel.find.mockReturnValue(deeplinkQuery);

      await service.findMyOffer(userId.toHexString(), { page: 3, limit: 20 });

      expect(deeplinkModel.find).toHaveBeenCalledWith({ user_id: userId });
      expect(deeplinkQuery.sort).toHaveBeenCalledWith({ _id: -1 });
      expect(deeplinkQuery.skip).toHaveBeenCalledWith(40);
      expect(deeplinkQuery.limit).toHaveBeenCalledWith(20);
    });

    it('findMyOffer > given no deeplinks > then it returns [] without querying offers', async () => {
      const userId = new Types.ObjectId();
      userModel.findOne.mockResolvedValue({ _id: userId });
      deeplinkModel.find.mockReturnValue(makeQuery([]));

      await expect(
        service.findMyOffer(userId.toHexString(), { page: 1, limit: 10 }),
      ).resolves.toEqual([]);
      expect(offerModel.find).not.toHaveBeenCalled();
      expect(offerModel.findOne).not.toHaveBeenCalled();
    });
  });

  describe('favoriteOfferByUser (heart toggle)', () => {
    const idUser = new Types.ObjectId().toHexString();
    const idOffer = new Types.ObjectId().toHexString();

    // Toggling a favourite that already exists must REMOVE it and report the
    // un-favourited state (null) — this is the contract the heart icon relies on.
    it('favoriteOfferByUser > given an existing favorite > then it is deleted and null returned', async () => {
      favoriteOfferModel.findOne.mockResolvedValue({ _id: 'fav-1' });

      const result = await service.favoriteOfferByUser(idUser, idOffer);

      expect(favoriteOfferModel.deleteOne).toHaveBeenCalledTimes(1);
      expect(result).toBeNull();
    });

    // Toggling a brand-new favourite must PERSIST it and return the saved doc.
    it('favoriteOfferByUser > given no existing favorite > then a new favorite is saved and returned', async () => {
      favoriteOfferModel.findOne.mockResolvedValue(null);
      const saved = { _id: 'fav-new' };
      const save = jest.fn().mockResolvedValue(saved);
      // The service does `new this.favoriteOfferModel({...})` then `.save()`.
      const ctor: any = jest.fn().mockImplementation(() => ({ save }));
      ctor.findOne = favoriteOfferModel.findOne;
      ctor.deleteOne = favoriteOfferModel.deleteOne;
      (service as any).favoriteOfferModel = ctor;

      const result = await service.favoriteOfferByUser(idUser, idOffer);

      expect(save).toHaveBeenCalledTimes(1);
      expect(ctor.deleteOne).not.toHaveBeenCalled();
      expect(result).toBe(saved);
    });
  });

  describe('updateCoupon', () => {
    const baseBody = (): any => ({
      name: 'TENOFF',
      code: 'TEN',
      offer_id: new Types.ObjectId().toHexString(),
    });

    const optionalFields = [
      'description',
      'code',
      'code_enabled',
      'start_time',
      'end_time',
      'eligibility',
      'min_spend',
      'min_spend_currency',
      'max_cap',
      'max_cap_enabled',
      'max_cap_currency',
      'discount',
      'discount_type',
      'discount_currency',
      'id',
      'disabled',
      'quantity',
      'unlimited_amount_enabled',
      'one_time_use_enabled',
      'usage_per_user',
      'link',
      'terms_and_conditions',
    ] as const;

    it.each(
      optionalFields.flatMap((field) =>
        [null, [], {}].map((value) => [field, value] as const),
      ),
    )(
      'updateCoupon > given malformed direct optional %s=%p > then rejects before every write',
      async (field, value) => {
        await expect(
          service.updateCoupon({ ...baseBody(), [field]: value }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(couponModel.create).not.toHaveBeenCalled();
        expect(couponModel.findByIdAndUpdate).not.toHaveBeenCalled();
      },
    );

    // Coupon money/quantity arrive as strings from the form; they must be
    // coerced to real numbers (and a missing discount must default to 0, not NaN)
    // before being persisted, or downstream cashback math breaks.
    it('updateCoupon > given numeric strings > then discount/quantity are coerced to numbers', async () => {
      const body = { ...baseBody(), discount: '15', quantity: '100' };

      await service.updateCoupon(body);

      const created = couponModel.create.mock.calls[0][0];
      expect(created.discount).toBe(15);
      expect(created.quantity).toBe(100);
      expect(typeof created.discount).toBe('number');
    });

    it('updateCoupon > given a missing discount > then it defaults to 0 (never NaN)', async () => {
      const body = { ...baseBody() };

      await service.updateCoupon(body);

      const created = couponModel.create.mock.calls[0][0];
      expect(created.discount).toBe(0);
      expect(created.quantity).toBe(0);
    });

    it('updateCoupon > given the string "true" for disabled > then it becomes a real boolean', async () => {
      const enabled = await service.updateCoupon({
        ...baseBody(),
        disabled: 'false',
      });
      void enabled;
      const created1 = couponModel.create.mock.calls[0][0];
      expect(created1.disabled).toBe(false);

      couponModel.create.mockClear();
      await service.updateCoupon({ ...baseBody(), disabled: 'true' });
      const created2 = couponModel.create.mock.calls[0][0];
      expect(created2.disabled).toBe(true);
    });

    // No id => create a new coupon. An id => update in place and never carry a
    // stale `id` field. These are two distinct write paths.
    it('updateCoupon > given no id > then a new coupon is created', async () => {
      await service.updateCoupon(baseBody());

      expect(couponModel.create).toHaveBeenCalledTimes(1);
      expect(couponModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateCoupon > given an id > then the existing coupon is updated with returnDocument after', async () => {
      const id = new Types.ObjectId().toHexString();
      await service.updateCoupon({ ...baseBody(), id });

      expect(couponModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
      expect(couponModel.create).not.toHaveBeenCalled();
      const opts = couponModel.findByIdAndUpdate.mock.calls[0][2];
      expect(opts).toEqual({ returnDocument: 'after' });
    });

    it('updateCoupon > given link and eligibility > then they are persisted on create', async () => {
      await service.updateCoupon({
        ...baseBody(),
        link: 'https://example.com/promo',
        eligibility: 'all users',
        min_spend: '500',
      });

      const created = couponModel.create.mock.calls[0][0];
      expect(created.link).toBe('https://example.com/promo');
      expect(created.eligibility).toBe('all users');
      expect(created.min_spend).toBe('500');
    });

    it('updateCoupon > given customer display settings > then they are persisted', async () => {
      await service.updateCoupon({
        ...baseBody(),
        code_enabled: false,
        one_time_use_enabled: false,
        usage_per_user: 3,
        unlimited_amount_enabled: false,
        max_cap: 500,
        max_cap_enabled: true,
        max_cap_currency: 'THB',
        min_spend_currency: 'THB',
        discount_type: 'cash',
        discount_currency: 'THB',
        start_time: '09:30',
        end_time: '22:15',
        terms_and_conditions: 'Valid for members only.',
      });

      expect(couponModel.create.mock.calls[0][0]).toMatchObject({
        code_enabled: false,
        one_time_use_enabled: false,
        usage_per_user: 3,
        unlimited_amount_enabled: false,
        max_cap: 500,
        max_cap_enabled: true,
        max_cap_currency: 'THB',
        min_spend_currency: 'THB',
        discount_type: 'cash',
        discount_currency: 'THB',
        start_time: '09:30',
        end_time: '22:15',
        terms_and_conditions: 'Valid for members only.',
      });
    });
    it('updateCoupon > given a sparse legacy update > then money semantics stay absent', async () => {
      const id = new Types.ObjectId().toHexString();

      await service.updateCoupon({ ...baseBody(), id });

      const update = couponModel.findByIdAndUpdate.mock.calls[0][1];
      expect(update.$set).not.toHaveProperty('discount_type');
      expect(update.$set).not.toHaveProperty('discount_currency');
      expect(update.$set).not.toHaveProperty('min_spend_currency');
      expect(update.$set).not.toHaveProperty('max_cap');
      expect(update.$set).not.toHaveProperty('max_cap_enabled');
      expect(update.$set).not.toHaveProperty('max_cap_currency');
      expect(update.$set).not.toHaveProperty('terms_and_conditions');
      expect(update.$set).not.toHaveProperty('one_time_use_enabled');
      expect(update.$set).not.toHaveProperty('usage_per_user');
    });

    it('updateCoupon > given a new sparse coupon > then applies the documented one-time defaults', async () => {
      await service.updateCoupon(baseBody());

      expect(couponModel.create.mock.calls[0][0]).toMatchObject({
        one_time_use_enabled: true,
        usage_per_user: 1,
      });
    });

    it('updateCoupon > given explicit edit redemption settings > then persists only the supplied settings', async () => {
      const id = new Types.ObjectId().toHexString();

      await service.updateCoupon({
        ...baseBody(),
        id,
        one_time_use_enabled: false,
        usage_per_user: 3,
      });

      expect(couponModel.findByIdAndUpdate.mock.calls[0][1].$set).toMatchObject(
        {
          one_time_use_enabled: false,
          usage_per_user: 3,
        },
      );
    });

    it('updateCoupon > given a legacy usage value without a one-time flag > then preserves that explicit usage value', async () => {
      const id = new Types.ObjectId().toHexString();

      await service.updateCoupon({
        ...baseBody(),
        id,
        usage_per_user: 3,
      });

      const update = couponModel.findByIdAndUpdate.mock.calls[0][1].$set;
      expect(update).not.toHaveProperty('one_time_use_enabled');
      expect(update.usage_per_user).toBe(3);
    });
  });

  describe('getMissingOrder', () => {
    // Search text is interpolated into a Mongo $regex. Unescaped regex
    // metacharacters are a ReDoS / injection vector — they MUST be escaped so a
    // payload like ".*" matches literally, not as a wildcard.
    it('getMissingOrder > given regex metacharacters in search > then they are escaped before the $regex query', async () => {
      const userId = new Types.ObjectId().toHexString();

      await service.getMissingOrder(1, 10, '.*(', userId);

      const filter = missionOrderModel.find.mock.calls[0][0];
      expect(filter.$or[0].order_id.$regex).toBe('\\.\\*\\(');
      expect(filter.$or[1].orderId.$regex).toBe('\\.\\*\\(');
    });

    it('getMissingOrder > given a null search > then it does not throw and queries an empty regex', async () => {
      const userId = new Types.ObjectId().toHexString();

      await service.getMissingOrder(1, 10, null as never, userId);

      const filter = missionOrderModel.find.mock.calls[0][0];
      expect(filter.$or[0].order_id.$regex).toBe('');
      expect(filter.$or[1].orderId.$regex).toBe('');
    });

    it('getMissingOrder > given a user id > then results are scoped to that user', async () => {
      const userId = new Types.ObjectId();
      missionOrderModel.find.mockReturnValue(makeQuery([{ _id: 'm1' }]));
      missionOrderModel.countDocuments = jest.fn().mockResolvedValue(1);

      const result = await service.getMissingOrder(
        1,
        10,
        '',
        userId.toHexString(),
      );

      const filter = missionOrderModel.find.mock.calls[0][0];
      expect(filter.user_id).toBeInstanceOf(Types.ObjectId);
      expect(filter.user_id.toHexString()).toBe(userId.toHexString());
      expect(result.total).toBe(1);
    });

    /*
     * Founder call 2026-08-14: the claim list gains Status and Date Range filters, to match
     * the wallet's. They are applied in the QUERY, not to a fetched page — filtering after
     * pagination would return a short page and a total that disagreed with it.
     *
     * These are filters on a money-adjacent record, so each test below pins the boundary:
     * the caller's own scope is never widened, and no caller-supplied value reaches the
     * query without validation.
     */
    it('getMissingOrder > given a known status > then the query filters on it', async () => {
      const userId = new Types.ObjectId().toHexString();

      await service.getMissingOrder(1, 10, '', userId, {
        status: 'approved',
      });

      expect(missionOrderModel.find.mock.calls[0][0].status).toBe('approved');
    });

    it('getMissingOrder > given Pending > then it also returns claims already sent to the partner', async () => {
      // Owner call 2026-09-26: a claim sent to the partner (under_review) still
      // reads "Pending" to the customer, so the Pending filter must include it.
      const userId = new Types.ObjectId().toHexString();

      await service.getMissingOrder(1, 10, '', userId, {
        status: 'pending',
      });

      expect(missionOrderModel.find.mock.calls[0][0].status).toEqual({
        $in: ['pending', 'under_review'],
      });
    });

    it('getMissingOrder > given an unknown status > then it is ignored rather than queried', async () => {
      const userId = new Types.ObjectId().toHexString();

      await service.getMissingOrder(1, 10, '', userId, {
        status: 'not-a-status' as never,
      });

      expect(missionOrderModel.find.mock.calls[0][0].status).toBeUndefined();
    });

    it('getMissingOrder > given a date range > then the query bounds purchase_date', async () => {
      const userId = new Types.ObjectId().toHexString();

      await service.getMissingOrder(1, 10, '', userId, {
        dateFrom: '2026-07-01T00:00:00.000Z',
        dateTo: '2026-07-31T00:00:00.000Z',
      });

      const range = missionOrderModel.find.mock.calls[0][0].purchase_date;
      expect(range.$gte).toEqual(new Date('2026-07-01T00:00:00.000Z'));
      expect(range.$lte).toEqual(new Date('2026-07-31T00:00:00.000Z'));
    });

    it('getMissingOrder > given an unparseable date > then it is dropped instead of reaching the query', async () => {
      // An Invalid Date in a Mongo comparison matches nothing, so a typo would silently
      // empty the member's list rather than being ignored.
      const userId = new Types.ObjectId().toHexString();

      await service.getMissingOrder(1, 10, '', userId, {
        dateFrom: 'yesterday-ish',
      });

      expect(
        missionOrderModel.find.mock.calls[0][0].purchase_date,
      ).toBeUndefined();
    });

    it('getMissingOrder > given filters > then they never widen the user scope', async () => {
      const userId = new Types.ObjectId();

      await service.getMissingOrder(1, 10, '', userId.toHexString(), {
        status: 'approved',
        dateFrom: '2026-07-01T00:00:00.000Z',
      });

      const filter = missionOrderModel.find.mock.calls[0][0];
      expect(filter.user_id.toHexString()).toBe(userId.toHexString());
    });

    it('getMissingOrder > given a canonical claim > then returns the explicit customer DTO without Admin or migration fields', async () => {
      const userId = new Types.ObjectId();
      const claimId = new Types.ObjectId();
      const offerId = new Types.ObjectId();
      missionOrderModel.find.mockReturnValue(
        makeQuery([
          {
            _id: claimId,
            user_id: userId,
            offer_id: offerId,
            offer_snapshot: { name: 'Example Store' },
            order_id: 'ORDER-9',
            order_amount: 1299.5,
            currency: 'THB',
            purchase_date: new Date('2026-07-01T00:00:00.000Z'),
            remarks: 'Tracking was missing',
            status: 'investigating',
            createdAt: new Date('2026-07-02T00:00:00.000Z'),
            resolved_at: null,
            assigned_to: 'internal-admin-id',
            notes: [{ admin_id: 'internal-admin-id', text: 'private note' }],
            legacy_collection: 'missingorders',
            migration_checksum: 'private-checksum',
          },
        ]),
      );
      missionOrderModel.countDocuments = jest.fn().mockResolvedValue(1);

      const result = await service.getMissingOrder(
        1,
        10,
        'ORDER-9',
        userId.toHexString(),
      );

      expect(result.data).toEqual([
        {
          id: claimId.toHexString(),
          merchantName: 'Example Store',
          orderId: 'ORDER-9',
          orderAmount: 1299.5,
          currency: 'THB',
          purchaseDate: '2026-07-01T00:00:00.000Z',
          remarks: 'Tracking was missing',
          status: 'under_review',
          submittedDate: '2026-07-02T00:00:00.000Z',
          resolvedAt: null,
        },
      ]);
      expect(JSON.stringify(result.data)).not.toMatch(
        /assigned_to|admin_id|legacy_collection|migration_checksum/,
      );
      const filter = missionOrderModel.find.mock.calls[0][0];
      expect(filter.$or).toEqual([
        { order_id: { $regex: 'ORDER-9', $options: 'i' } },
        { orderId: { $regex: 'ORDER-9', $options: 'i' } },
      ]);
    });
  });

  describe('getDisplayTopBrands', () => {
    const initialR2PublicBaseUrl = process.env.R2_PUBLIC_BASE_URL;

    afterEach(() => {
      if (initialR2PublicBaseUrl === undefined) {
        delete process.env.R2_PUBLIC_BASE_URL;
      } else {
        process.env.R2_PUBLIC_BASE_URL = initialR2PublicBaseUrl;
      }
    });

    it('getDisplayTopBrands > given no config > then returns an empty list and skips the offer lookup', async () => {
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });

      await expect(service.getDisplayTopBrands()).resolves.toEqual({
        data: [],
        dataDesktop: [],
        dataMobile: [],
      });
      expect(offerModel.find).not.toHaveBeenCalled();
    });

    it('getDisplayTopBrands > given VN with only TH curation > then returns empty and never loads TH', async () => {
      topBrandConfigModel.findOne.mockImplementation(
        (filter: { market?: unknown }) => ({
          exec: jest
            .fn()
            .mockResolvedValue(
              filter?.market === 'TH'
                ? { brands: [{ offerId: 'th-only', cashback: '10%' }] }
                : null,
            ),
        }),
      );

      await expect(service.getDisplayTopBrands('VN')).resolves.toEqual({
        data: [],
        dataDesktop: [],
        dataMobile: [],
      });
      expect(topBrandConfigModel.findOne).not.toHaveBeenCalledWith({
        market: 'TH',
      });
      expect(offerModel.find).not.toHaveBeenCalled();
      expect(conversionModel.aggregate).not.toHaveBeenCalled();
    });

    it('getDisplayTopBrands > given saved entries > then resolves saved order with live offer cashback', async () => {
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [
            { offerId: 'id2', cashback: '10.0%' },
            { offerId: 'id1', cashback: '12.5%' },
          ],
        }),
      });
      // Returned out of order on purpose: the admin-saved order must win.
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'id1',
            offer_id: 1,
            offer_name: 'Alpha',
            logo: 'a.png',
            commission_store: 12.5,
          },
          {
            _id: 'id2',
            offer_id: 2,
            offer_name: 'Bravo',
            logo: 'b.png',
            commission_store: 10,
          },
        ]),
      );

      const result = await service.getDisplayTopBrands();

      expect(offerModel.find).toHaveBeenCalledWith({
        _id: { $in: ['id2', 'id1'] },
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
        cashback_allowed: { $ne: false },
      });
      const expected = [
        {
          _id: 'id2',
          offer_id: 2,
          brand: 'Bravo',
          logo: '',
          cashback: '10%',
        },
        {
          _id: 'id1',
          offer_id: 1,
          brand: 'Alpha',
          logo: '',
          cashback: '12.5%',
        },
      ];
      expect(result).toEqual({
        data: expected,
        dataDesktop: expected,
        dataMobile: expected,
      });
    });

    it('getDisplayTopBrands > given a legacy Mongoose document > then preserves its offer name in the public card', async () => {
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [{ offerId: 'legacy-offer', cashback: '' }],
        }),
      });
      // Mongoose exposes selected fields through document accessors. They are
      // readable directly but do not survive an object spread until toObject()
      // converts the document to a plain row.
      const legacyOfferDocument = Object.create({
        _id: 'legacy-offer',
        offer_id: 4648,
        offer_name: 'Lazada Talent (TH)',
        logo: 'https://media.gogocash.co/brands/lazada.png',
      }) as {
        _id: string;
        offer_id: number;
        offer_name: string;
        logo: string;
        toObject: jest.Mock;
      };
      legacyOfferDocument.toObject = jest.fn().mockReturnValue({
        _id: 'legacy-offer',
        offer_id: 4648,
        offer_name: 'Lazada Talent (TH)',
        logo: 'https://media.gogocash.co/brands/lazada.png',
      });
      offerModel.find.mockReturnValue(makeQuery([legacyOfferDocument]));

      await expect(service.getDisplayTopBrands()).resolves.toMatchObject({
        data: [
          {
            _id: 'legacy-offer',
            offer_id: 4648,
            // #2839 — the card shows the shop name without the market tag.
            brand: 'Lazada Talent',
          },
        ],
      });
      expect(legacyOfferDocument.toObject).toHaveBeenCalledTimes(1);
    });

    it('getDisplayTopBrands > projects a linked Brand name and R2 logo without changing saved Offer order', async () => {
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [{ offerId: 'offer-acme', cashback: '' }],
        }),
      });
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'offer-acme',
            brand_id: 'brand-acme',
            offer_id: 44,
            offer_name: 'Partner Acme campaign',
            logo: 'https://partner.example/acme.png',
            commission_store: 5,
          },
        ]),
      );
      brandModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'brand-acme',
            brand_name: 'Acme',
            logo: 'https://media.gogocash.co/brands/acme.png',
            logo_asset: {
              url: 'https://media.gogocash.co/brands/acme.png',
            },
          },
        ]),
      );

      await expect(service.getDisplayTopBrands()).resolves.toEqual({
        data: [
          {
            _id: 'offer-acme',
            offer_id: 44,
            brand: 'Acme',
            logo: 'https://media.gogocash.co/brands/acme.png',
            cashback: '5%',
          },
        ],
        dataDesktop: [
          {
            _id: 'offer-acme',
            offer_id: 44,
            brand: 'Acme',
            logo: 'https://media.gogocash.co/brands/acme.png',
            cashback: '5%',
          },
        ],
        dataMobile: [
          {
            _id: 'offer-acme',
            offer_id: 44,
            brand: 'Acme',
            logo: 'https://media.gogocash.co/brands/acme.png',
            cashback: '5%',
          },
        ],
      });
      expect(brandModel.find).toHaveBeenCalledWith({
        _id: { $in: ['brand-acme'] },
        disabled: { $ne: true },
      });
    });

    it('getDisplayTopBrands > given divergent device orders > then returns independent desktop and mobile lists', async () => {
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [{ offerId: 'id1', cashback: '' }],
          brandsDesktop: [
            { offerId: 'id1', cashback: '' },
            { offerId: 'id2', cashback: '' },
          ],
          brandsMobile: [
            { offerId: 'id2', cashback: '' },
            { offerId: 'id1', cashback: '' },
          ],
        }),
      });
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'id1',
            offer_id: 1,
            offer_name: 'Alpha',
            logo: 'a.png',
            commission_store: 5,
          },
          {
            _id: 'id2',
            offer_id: 2,
            offer_name: 'Bravo',
            logo: 'b.png',
            commission_store: 10,
          },
        ]),
      );

      const result = await service.getDisplayTopBrands();

      expect(result.dataDesktop.map((row) => row._id)).toEqual(['id1', 'id2']);
      expect(result.dataMobile.map((row) => row._id)).toEqual(['id2', 'id1']);
      expect(result.data).toEqual(result.dataDesktop);
    });

    it('getDisplayTopBrands > given stale saved cashback > then uses the live offer rate', async () => {
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [{ offerId: 'id1', cashback: 'Up to 2.02%' }],
        }),
      });
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'id1',
            offer_id: 1,
            offer_name: 'Lazada',
            logo: 'a.png',
            commission_store: 2.02,
          },
        ]),
      );

      const expected = [
        {
          _id: 'id1',
          offer_id: 1,
          brand: 'Lazada',
          logo: '',
          cashback: '2.02%',
        },
      ];
      await expect(service.getDisplayTopBrands()).resolves.toEqual({
        data: expected,
        dataDesktop: expected,
        dataMobile: expected,
      });
    });

    it('getDisplayTopBrands > given desktop square upload + distinct circle > then prefers the desktop square logo for card tiles', async () => {
      process.env.R2_PUBLIC_BASE_URL = 'https://media-staging.gogocash.co';
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [{ offerId: 'id1', cashback: '5%' }],
        }),
      });
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'id1',
            offer_id: 5031,
            offer_name: 'Shopee TH - CPS',
            offer_name_display: 'Shopee',
            logo: 'https://involve/legacy.png',
            logo_desktop: 'https://media-staging.gogocash.co/shopee-square.png',
            logo_circle: 'https://media-staging.gogocash.co/shopee-circle.png',
            commission_store: 5,
          },
        ]),
      );

      const result = await service.getDisplayTopBrands();

      expect(result.data).toEqual([
        {
          _id: 'id1',
          offer_id: 5031,
          brand: 'Shopee',
          logo: 'https://media-staging.gogocash.co/shopee-square.png',
          cashback: '5%',
        },
      ]);
    });

    it('getDisplayTopBrands > given banner-mirrored circle > then uses https desktop square upload', async () => {
      process.env.R2_PUBLIC_BASE_URL = 'https://media-staging.gogocash.co';
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [{ offerId: 'id1', cashback: '5%' }],
        }),
      });
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'id1',
            offer_id: 5031,
            offer_name: 'Shopee TH - CPS',
            offer_name_display: 'Shopee',
            logo: 'https://involve/legacy.png',
            logo_desktop: 'https://media-staging.gogocash.co/shopee-square.png',
            logo_circle: 'https://media-staging.gogocash.co/shopee-banner.png',
            banner: 'https://media-staging.gogocash.co/shopee-banner.png',
            commission_store: 5,
          },
        ]),
      );

      const result = await service.getDisplayTopBrands();

      expect(result.data).toEqual([
        {
          _id: 'id1',
          offer_id: 5031,
          brand: 'Shopee',
          logo: 'https://media-staging.gogocash.co/shopee-square.png',
          cashback: '5%',
        },
      ]);
    });

    it('getDisplayTopBrands > given circle logo without desktop > then falls back to circle then legacy', async () => {
      process.env.R2_PUBLIC_BASE_URL = 'https://media-staging.gogocash.co';
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [{ offerId: 'id1', cashback: '5%' }],
        }),
      });
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'id1',
            offer_id: 5031,
            offer_name: 'Shopee TH - CPS',
            offer_name_display: 'Shopee',
            logo: 'https://involve/legacy.png',
            logo_circle: 'https://media-staging.gogocash.co/shopee-circle.png',
            commission_store: 5,
          },
        ]),
      );

      const result = await service.getDisplayTopBrands();

      expect(result.data).toEqual([
        {
          _id: 'id1',
          offer_id: 5031,
          brand: 'Shopee',
          logo: 'https://media-staging.gogocash.co/shopee-circle.png',
          cashback: '5%',
        },
      ]);
    });

    it('getDisplayTopBrands > given a saved id with no matching offer > then drops that entry', async () => {
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [
            { offerId: 'missing', cashback: '5%' },
            { offerId: 'id1', cashback: '12.5%' },
          ],
        }),
      });
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'id1',
            offer_id: 1,
            offer_name: 'Alpha',
            logo: 'a.png',
            commission_store: 12.5,
          },
        ]),
      );

      const result = await service.getDisplayTopBrands();

      expect(result.data).toEqual([
        {
          _id: 'id1',
          offer_id: 1,
          brand: 'Alpha',
          logo: '',
          cashback: '12.5%',
        },
      ]);
    });

    // #498 — auto-fill up to 10 with highest-conversion brands.
    it('getDisplayTopBrands > given <10 curated + conversions > then fills to 10 by conversion rank, admin order first, deduped', async () => {
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [
            { offerId: 'id2', cashback: '10%' },
            { offerId: 'id1', cashback: '12.5%' },
          ],
        }),
      });
      // Ranked by conversions: offer_id 1 belongs to curated id1 (must be
      // de-duped/skipped); 101..108 are the fresh fill candidates.
      conversionModel.aggregate.mockResolvedValue(
        [1, 101, 102, 103, 104, 105, 106, 107, 108].map((id) => ({ _id: id })),
      );
      const curatedOffers = [
        { _id: 'id2', offer_id: 2, offer_name: 'Bravo', logo: 'b.png' },
        { _id: 'id1', offer_id: 1, offer_name: 'Alpha', logo: 'a.png' },
      ];
      const fillOffers = [
        { _id: 'id1', offer_id: 1, offer_name: 'Alpha', logo: 'a.png' },
        ...[101, 102, 103, 104, 105, 106, 107, 108].map((offerId, i) => ({
          _id: `fill${i + 1}`,
          offer_id: offerId,
          offer_name: `Fill ${i + 1}`,
          logo: `f${i + 1}.png`,
        })),
      ];
      offerModel.find
        .mockReturnValueOnce(makeQuery(curatedOffers))
        .mockReturnValueOnce(makeQuery(fillOffers));

      const result = await service.getDisplayTopBrands();

      expect(conversionModel.aggregate).toHaveBeenCalledTimes(1);
      // Reaches the minimum of 10.
      expect(result.dataDesktop).toHaveLength(10);
      // Admin-curated brands come first, in saved order.
      expect(result.dataDesktop[0]._id).toBe('id2');
      expect(result.dataDesktop[1]._id).toBe('id1');
      // Curated id1 (offer_id 1) appears once — the conversion-ranked duplicate
      // is skipped.
      expect(result.dataDesktop.filter((c) => c._id === 'id1')).toHaveLength(1);
      // Remaining 8 slots are the fill candidates in conversion-rank order.
      expect(result.dataDesktop.slice(2).map((c) => c._id)).toEqual([
        'fill1',
        'fill2',
        'fill3',
        'fill4',
        'fill5',
        'fill6',
        'fill7',
        'fill8',
      ]);
      // Ranking cached for reuse.
      expect(cacheManager.set).toHaveBeenCalled();
    });

    it('getDisplayTopBrands > given a cached fill ranking > then skips the conversion aggregation', async () => {
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [{ offerId: 'id1', cashback: '12.5%' }],
        }),
      });
      cacheManager.get.mockResolvedValue([201]);
      offerModel.find
        .mockReturnValueOnce(
          makeQuery([
            { _id: 'id1', offer_id: 1, offer_name: 'Alpha', logo: 'a.png' },
          ]),
        )
        .mockReturnValueOnce(
          makeQuery([
            { _id: 'fillA', offer_id: 201, offer_name: 'FillA', logo: 'x.png' },
          ]),
        );

      const result = await service.getDisplayTopBrands();

      expect(conversionModel.aggregate).not.toHaveBeenCalled();
      expect(result.dataDesktop.map((c) => c._id)).toEqual(['id1', 'fillA']);
    });
  });

  describe('getDisplayLandingRails', () => {
    it('getDisplayLandingRails > given no rails > then returns empty and skips the offer lookup', async () => {
      landingRailConfigModel.find.mockReturnValue(makeQuery([]));

      await expect(service.getDisplayLandingRails()).resolves.toEqual({
        data: [],
      });
      expect(offerModel.find).not.toHaveBeenCalled();
    });

    it('getDisplayLandingRails > given VN with only TH rails > then returns empty and never loads TH', async () => {
      landingRailConfigModel.find.mockImplementation(
        (filter: { market?: unknown }) =>
          makeQuery(
            filter?.market === 'TH'
              ? [
                  {
                    railId: 'th-rail',
                    title: 'Thai only',
                    enabled: true,
                    brands: [{ offerId: 'th1', cashback: '5%' }],
                  },
                ]
              : [],
          ),
      );

      await expect(service.getDisplayLandingRails('VN')).resolves.toEqual({
        data: [],
      });
      expect(landingRailConfigModel.find).not.toHaveBeenCalledWith(
        expect.objectContaining({ market: 'TH' }),
      );
      expect(offerModel.find).not.toHaveBeenCalled();
    });

    it('getDisplayLandingRails > given enabled rails > then returns rails ordered by position with live cashback', async () => {
      landingRailConfigModel.find.mockReturnValue(
        makeQuery([
          {
            railId: 'travel',
            title: 'Travel Deals are Here!',
            emoji: '✈️',
            link: '/category/Travel',
            cardVariant: 'brandLogoBadge',
            position: 1,
            brandsDesktop: [{ offerId: 'id2', cashback: 'stale' }],
            brandsMobile: [{ offerId: 'id2', cashback: 'stale' }],
          },
          {
            railId: 'trending',
            title: 'Trending Brands',
            link: '/brand',
            position: 0,
            brandsDesktop: [{ offerId: 'id1', cashback: 'stale' }],
            brandsMobile: [],
          },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'id1',
            offer_id: 1,
            offer_name: 'Alpha',
            logo: 'a.png',
            commission_store: 12.5,
          },
          {
            _id: 'id2',
            offer_id: 2,
            offer_name: 'Bravo',
            logo: 'b.png',
            commission_store: 10,
          },
        ]),
      );

      const result = await service.getDisplayLandingRails();

      // position ⇒ trending (0) before travel (1)
      expect(result.data.map((r: { railId: string }) => r.railId)).toEqual([
        'trending',
        'travel',
      ]);
      const [trending, travel] = result.data;
      expect(trending).toEqual({
        railId: 'trending',
        title: 'Trending Brands',
        emoji: '',
        link: '/brand',
        cardVariant: 'brandLogoBadge',
        position: 0,
        data: [
          {
            _id: 'id1',
            offer_id: 1,
            brand: 'Alpha',
            logo: '',
            cashback: '12.5%',
          },
        ],
        dataDesktop: [
          {
            _id: 'id1',
            offer_id: 1,
            brand: 'Alpha',
            logo: '',
            cashback: '12.5%',
          },
        ],
        dataMobile: [],
      });
      expect(travel.emoji).toBe('✈️');
      expect(travel.dataDesktop).toEqual([
        {
          _id: 'id2',
          offer_id: 2,
          brand: 'Bravo',
          logo: '',
          cashback: '10%',
        },
      ]);
      expect(travel.dataMobile).toEqual([
        {
          _id: 'id2',
          offer_id: 2,
          brand: 'Bravo',
          logo: '',
          cashback: '10%',
        },
      ]);
    });

    it('getDisplayLandingRails > given a rail whose offers are all inactive > then returns the rail with empty cards', async () => {
      landingRailConfigModel.find.mockReturnValue(
        makeQuery([
          {
            railId: 'trending',
            title: 'Trending Brands',
            position: 0,
            brandsDesktop: [{ offerId: 'gone', cashback: '' }],
            brandsMobile: [{ offerId: 'gone', cashback: '' }],
          },
        ]),
      );
      // Active-offer filter drops it ⇒ no offers returned.
      offerModel.find.mockReturnValue(makeQuery([]));

      const result = await service.getDisplayLandingRails();
      expect(result.data).toHaveLength(1);
      expect(result.data[0].dataDesktop).toEqual([]);
      expect(result.data[0].dataMobile).toEqual([]);
    });
  });

  describe('getBannerHome', () => {
    const thBanner = {
      image_1: 'banner-1',
      link_1: 'https://a.com',
      enabled_1: true,
      start_date_1: '2026-06-01',
      end_date_1: '2026-06-30',
      start_date: '2025-01-01',
      end_date: '2025-12-31',
      start_date_2: '2026-07-01',
      end_date_2: '2026-07-31',
    };

    it('getBannerHome > given a banner doc > then it returns a lean object with per-slot schedule fields', async () => {
      bannerModel.findOne.mockImplementation((filter: { market?: unknown }) =>
        makeQuery(filter?.market === 'TH' ? null : thBanner),
      );

      const result = await service.getBannerHome();

      expect(bannerModel.findOne).toHaveBeenCalledWith({ market: 'TH' });
      expect(bannerModel.findOne).toHaveBeenCalledWith({
        market: { $exists: false },
      });
      expect(result).toEqual(
        expect.objectContaining({
          image_1: 'banner-1',
          link_1: 'https://a.com',
          enabled_1: true,
          start_date_1: '2026-06-01',
          end_date_1: '2026-06-30',
          start_date: '2025-01-01',
          end_date: '2025-12-31',
          start_date_2: '2026-07-01',
          end_date_2: '2026-07-31',
        }),
      );
    });

    it('getBannerHome > given country VN and no VN doc > then returns null not the TH banner', async () => {
      bannerModel.findOne.mockImplementation((filter: { market?: unknown }) =>
        makeQuery(filter?.market === 'VN' ? null : thBanner),
      );

      await expect(service.getBannerHome('VN')).resolves.toBeNull();
      expect(bannerModel.findOne).toHaveBeenCalledWith({ market: 'VN' });
      expect(bannerModel.findOne).not.toHaveBeenCalledWith({
        market: { $exists: false },
      });
    });

    it('getBannerHome > given country SG and no SG doc > then keeps the Thai public read', async () => {
      bannerModel.findOne.mockImplementation((filter: { market?: unknown }) =>
        makeQuery(
          filter?.market === 'SG'
            ? null
            : filter?.market === 'TH'
              ? thBanner
              : null,
        ),
      );
      await expect(service.getBannerHome('SG')).resolves.toEqual(
        expect.objectContaining({ image_1: 'banner-1' }),
      );
      expect(bannerModel.findOne).toHaveBeenCalledWith({ market: 'SG' });
      expect(bannerModel.findOne).toHaveBeenCalledWith({ market: 'TH' });
    });

    it('getBannerHome > given country US in the live registry and no US doc > then keeps the Thai public read', async () => {
      Object.assign(service, {
        countries: {
          listIso2Codes: async () => ['TH', 'US', 'VN'],
        },
      });
      bannerModel.findOne.mockImplementation((filter: { market?: unknown }) =>
        makeQuery(
          filter?.market === 'US'
            ? null
            : filter?.market === 'TH'
              ? thBanner
              : null,
        ),
      );

      await expect(service.getBannerHome('US')).resolves.toEqual(
        expect.objectContaining({ image_1: 'banner-1' }),
      );
      expect(bannerModel.findOne).toHaveBeenCalledWith({ market: 'US' });
      expect(bannerModel.findOne).toHaveBeenCalledWith({ market: 'TH' });
    });

    it('getBannerHome > given country MM and no MM doc > then returns null not the TH banner', async () => {
      bannerModel.findOne.mockImplementation((filter: { market?: unknown }) =>
        makeQuery(filter?.market === 'MM' ? null : thBanner),
      );
      await expect(service.getBannerHome('MM')).resolves.toBeNull();
      expect(bannerModel.findOne).toHaveBeenCalledWith({ market: 'MM' });
      expect(bannerModel.findOne).not.toHaveBeenCalledWith({
        market: { $exists: false },
      });
    });

    it('getBannerHome > given country ID and no ID doc > then returns null not the TH banner', async () => {
      bannerModel.findOne.mockImplementation((filter: { market?: unknown }) =>
        makeQuery(filter?.market === 'ID' ? null : thBanner),
      );
      await expect(service.getBannerHome('ID')).resolves.toBeNull();
      expect(bannerModel.findOne).toHaveBeenCalledWith({ market: 'ID' });
      expect(bannerModel.findOne).not.toHaveBeenCalledWith({ market: 'TH' });
    });
  });

  describe('specific page banners', () => {
    it('getSpecificPageBanner > given a configured target > then reads only that keyed document', async () => {
      const banner = {
        target: 'product-discovery',
        image_1: 'discovery.png',
      };
      specificPageBannerModel.findOne.mockImplementation(
        (filter: { market?: unknown }) =>
          makeQuery(filter?.market === 'TH' ? banner : null),
      );

      await expect(
        service.getSpecificPageBanner('product-discovery'),
      ).resolves.toEqual(banner);

      expect(specificPageBannerModel.findOne).toHaveBeenCalledWith({
        target: 'product-discovery',
        market: 'TH',
      });
      expect(allBrandBannerModel.findOne).not.toHaveBeenCalled();
      expect(bannerModel.findOne).not.toHaveBeenCalled();
    });

    it('getSpecificPageBanner > given country VN and no VN doc > then returns null not the TH banner', async () => {
      specificPageBannerModel.findOne.mockImplementation(
        (filter: { market?: unknown }) =>
          makeQuery(filter?.market === 'VN' ? null : { image_1: 'th.png' }),
      );

      await expect(
        service.getSpecificPageBanner('all-shops', 'VN'),
      ).resolves.toBeNull();
      expect(specificPageBannerModel.findOne).toHaveBeenCalledWith({
        target: 'all-shops',
        market: 'VN',
      });
      expect(specificPageBannerModel.findOne).not.toHaveBeenCalledWith({
        target: 'all-shops',
        market: { $exists: false },
      });
    });

    it('getSpecificPageBanner > given country US in the live registry and no US doc > then keeps the Thai public read', async () => {
      Object.assign(service, {
        countries: {
          listIso2Codes: async () => ['TH', 'US', 'VN'],
        },
      });
      specificPageBannerModel.findOne.mockImplementation(
        (filter: { market?: unknown }) =>
          makeQuery(
            filter?.market === 'US'
              ? null
              : filter?.market === 'TH'
                ? { image_1: 'th.png' }
                : null,
          ),
      );
      await expect(
        service.getSpecificPageBanner('all-shops', 'US'),
      ).resolves.toEqual({ image_1: 'th.png' });
      expect(specificPageBannerModel.findOne).toHaveBeenCalledWith({
        target: 'all-shops',
        market: 'US',
      });
      expect(specificPageBannerModel.findOne).toHaveBeenCalledWith({
        target: 'all-shops',
        market: 'TH',
      });
    });

    it('getSpecificPageBanner > given country SG and no SG doc > then keeps the Thai public read', async () => {
      specificPageBannerModel.findOne.mockImplementation(
        (filter: { market?: unknown }) =>
          makeQuery(
            filter?.market === 'SG'
              ? null
              : filter?.market === 'TH'
                ? { image_1: 'th.png' }
                : null,
          ),
      );
      await expect(
        service.getSpecificPageBanner('all-shops', 'SG'),
      ).resolves.toEqual({ image_1: 'th.png' });
      expect(specificPageBannerModel.findOne).toHaveBeenCalledWith({
        target: 'all-shops',
        market: 'SG',
      });
      expect(specificPageBannerModel.findOne).toHaveBeenCalledWith({
        target: 'all-shops',
        market: 'TH',
      });
    });

    it('getAllBrandBanner > legacy alias prefers keyed storage', async () => {
      const banner = { target: 'all-brands', image_1: 'new.png' };
      specificPageBannerModel.findOne.mockReturnValue(makeQuery(banner));

      await expect(service.getAllBrandBanner()).resolves.toEqual(banner);

      expect(allBrandBannerModel.findOne).not.toHaveBeenCalled();
    });

    it('getAllBrandBanner > when keyed storage is empty > falls back to legacy storage', async () => {
      const legacy = { image_1: 'legacy.png' };
      specificPageBannerModel.findOne.mockReturnValue(makeQuery(null));
      allBrandBannerModel.findOne.mockReturnValue(makeQuery(legacy));

      await expect(service.getAllBrandBanner()).resolves.toEqual(legacy);
    });

    it('getSpecificPageBanner > given a non-legacy target is empty > then it returns null without cross-target fallback', async () => {
      specificPageBannerModel.findOne.mockReturnValue(makeQuery(null));

      await expect(
        service.getSpecificPageBanner('all-shops'),
      ).resolves.toBeNull();

      expect(allBrandBannerModel.findOne).not.toHaveBeenCalled();
      expect(bannerModel.findOne).not.toHaveBeenCalled();
    });

    it('getSpecificPageBanner > given an unknown target > then returns a 400 error', async () => {
      await expect(service.getSpecificPageBanner('homepage')).rejects.toThrow(
        'Unknown specific page banner target',
      );
      expect(specificPageBannerModel.findOne).not.toHaveBeenCalled();
    });
  });

  describe('saveMissingOrder', () => {
    const userId = new Types.ObjectId().toHexString();
    const offerId = new Types.ObjectId().toHexString();
    const payload = {
      offer_id: offerId,
      orderId: 'ORD-1',
      purchaseDate: recentPurchaseDateIso(),
      note: 'missing cashback',
      amount: '1200',
    };

    function wireMissionOrderCtor() {
      let captured: any;
      const save = jest.fn().mockImplementation(async () => ({
        ...captured,
        _id: 'mo-1',
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
      }));
      const ctor: any = jest.fn().mockImplementation((doc: any) => {
        captured = doc;
        return { save };
      });
      ctor.find = missionOrderModel.find;
      ctor.findOne = missionOrderModel.findOne;
      (service as any).missionOrderModel = ctor;
      return { save, getCaptured: () => captured };
    }

    beforeEach(() => {
      // #3094 — the repeat-claim lookups: by default the member has no
      // conversion and no open claim for the order.
      conversionModel.find = jest.fn().mockReturnValue(makeQuery([]));
      missionOrderModel.findOne = jest.fn().mockReturnValue(makeQuery(null));
      offerModel.findById.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(offerId),
          source: 'involve',
          offer_id: 5031,
          offer_name: 'Example Store',
        }),
      );
      userModel.findOne.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(userId),
          username: 'Claim Seeker',
          email: 'seeker@example.com',
          mobile: '+66812345678',
        }),
      );
    });

    // A new claim is a workflow record only. It must persist normalized money
    // data and immutable snapshots without crediting any financial balance.
    it('saveMissingOrder > given a claim > then it persists the canonical MissionOrder contract', async () => {
      const { save, getCaptured } = wireMissionOrderCtor();

      const result = await service.saveMissingOrder(userId, payload, []);

      expect(save).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        id: 'mo-1',
        merchantName: 'Example Store',
        orderId: 'ORD-1',
        orderAmount: 1200,
        currency: 'THB',
        purchaseDate: recentPurchaseDateIso(),
        remarks: 'missing cashback',
        status: 'pending',
        submittedDate: '2026-01-02T03:04:05.000Z',
        resolvedAt: null,
      });
      expect(result).not.toHaveProperty('user_id');
      expect(result).not.toHaveProperty('customer_snapshot');
      expect(result).not.toHaveProperty('dedupe_key');
      const doc = getCaptured();
      expect(doc).toEqual({
        user_id: new Types.ObjectId(userId),
        offer_id: new Types.ObjectId(offerId),
        customer_snapshot: {
          name: 'Claim Seeker',
          email: 'seeker@example.com',
          phone: '+66812345678',
        },
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 5031,
          name: 'Example Store',
        },
        evidence_refs: [],
        order_id: 'ORD-1',
        purchase_date: new Date(recentPurchaseDateIso()),
        remarks: 'missing cashback',
        order_amount: 1200,
        currency: 'THB',
        status: 'pending',
        notes: [],
        schema_version: 2,
        dedupe_key: buildMissionOrderDedupeKey(userId, offerId, 'ORD-1'),
      });
      expect(JSON.stringify(doc)).not.toMatch(
        /wallet|cashback_credited|point/i,
      );
      expect(analytics.capture).toHaveBeenCalledWith(
        'missing_conversion_reported',
        expect.objectContaining({
          userId,
          distinctId: userId,
          platform: 'api',
        }),
        expect.objectContaining({
          brand_id: offerId,
          has_receipt: false,
          days_since_purchase: expect.any(Number),
        }),
      );
    });

    it('saveMissingOrder > given evidence files > then fails closed before database or storage I/O', async () => {
      const { save } = wireMissionOrderCtor();
      const files = [
        { originalname: 'r1.png' },
        { originalname: 'r2.png' },
      ] as Express.Multer.File[];

      await expect(
        service.saveMissingOrder(userId, payload, files),
      ).rejects.toMatchObject({
        status: 503,
        message:
          'Secure evidence uploads are temporarily unavailable. Submit this claim without attachments.',
      });

      expect(offerModel.findById).not.toHaveBeenCalled();
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(storedMediaService.upload).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });

    /**
     * #1861 slice 1 — evidence uploads behind MISSING_ORDER_EVIDENCE_ENABLED.
     *
     * Founder call 2026-08-15: safety is DECODE + RE-ENCODE, not AV scanning.
     * With the flag '1', every attached file must pass magic-byte + decode and
     * is stored as a freshly encoded WebP; any failure rejects the whole claim
     * (all-or-nothing — per-file partials are slice 3). With the flag anything
     * else, the 503 fence is byte-for-byte today's behaviour.
     */
    describe('#1861 evidence uploads (flag-gated)', () => {
      afterEach(() => {
        delete process.env.MISSING_ORDER_EVIDENCE_ENABLED;
      });

      async function makeEvidenceFiles() {
        const pngBuffer = await sharp({
          create: {
            width: 24,
            height: 24,
            channels: 4,
            background: { r: 12, g: 140, b: 80, alpha: 0.6 },
          },
        })
          .png()
          .toBuffer();
        const jpegBuffer = await sharp({
          create: {
            width: 24,
            height: 24,
            channels: 3,
            background: { r: 210, g: 30, b: 30 },
          },
        })
          .jpeg()
          .toBuffer();
        const png = {
          originalname: 'receipt-1.png',
          mimetype: 'image/png',
          size: pngBuffer.length,
          buffer: pngBuffer,
        } as Express.Multer.File;
        const jpeg = {
          originalname: 'receipt-2.jpg',
          mimetype: 'image/jpeg',
          size: jpegBuffer.length,
          buffer: jpegBuffer,
        } as Express.Multer.File;
        return { png, jpeg };
      }

      it.each([
        ['unset', undefined],
        ["'0'", '0'],
        ["'true'", 'true'],
      ])(
        'flag %s > evidence still hits the 503 fence before any I/O',
        async (_label, value) => {
          if (value === undefined) {
            delete process.env.MISSING_ORDER_EVIDENCE_ENABLED;
          } else {
            process.env.MISSING_ORDER_EVIDENCE_ENABLED = value;
          }
          const { save } = wireMissionOrderCtor();
          const { png } = await makeEvidenceFiles();

          await expect(
            service.saveMissingOrder(userId, payload, [png]),
          ).rejects.toMatchObject({
            status: 503,
            message:
              'Secure evidence uploads are temporarily unavailable. Submit this claim without attachments.',
          });

          expect(offerModel.findById).not.toHaveBeenCalled();
          expect(userModel.findOne).not.toHaveBeenCalled();
          expect(storedMediaService.upload).not.toHaveBeenCalled();
          expect(save).not.toHaveBeenCalled();
        },
      );

      it('flag ON > two valid images > both are RE-ENCODED (never the member bytes) and their keys land in evidence_refs', async () => {
        process.env.MISSING_ORDER_EVIDENCE_ENABLED = '1';
        const { save, getCaptured } = wireMissionOrderCtor();
        storedMediaService.upload
          .mockResolvedValueOnce('stored/missing-orders/receipt-1.webp')
          .mockResolvedValueOnce('stored/missing-orders/receipt-2.webp');
        const { png, jpeg } = await makeEvidenceFiles();

        const result = await service.saveMissingOrder(userId, payload, [
          png,
          jpeg,
        ]);

        expect(storedMediaService.upload).toHaveBeenCalledTimes(2);
        const originals = [png, jpeg];
        for (const [index, original] of originals.entries()) {
          const [uploadedFile, folder] =
            storedMediaService.upload.mock.calls[index];
          expect(folder).toBe('missing-orders');
          expect(uploadedFile.mimetype).toBe('image/webp');
          expect(uploadedFile.originalname).toMatch(/\.webp$/);
          // The decisive assertion: the stored buffer is a fresh encode, not
          // the bytes the member sent.
          expect(uploadedFile.buffer.equals(original.buffer)).toBe(false);
        }
        expect(getCaptured().evidence_refs).toEqual([
          'stored/missing-orders/receipt-1.webp',
          'stored/missing-orders/receipt-2.webp',
        ]);
        expect(save).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ id: 'mo-1', status: 'pending' });
        expect(analytics.capture).toHaveBeenCalledWith(
          'missing_conversion_reported',
          expect.any(Object),
          expect.objectContaining({ has_receipt: true }),
        );
      });

      it('flag ON > text bytes labelled image/jpeg > 400 naming the file, nothing stored, no claim written', async () => {
        process.env.MISSING_ORDER_EVIDENCE_ENABLED = '1';
        const { save } = wireMissionOrderCtor();
        const { png } = await makeEvidenceFiles();
        const forged = {
          originalname: 'payload.jpg',
          mimetype: 'image/jpeg',
          size: 64,
          buffer: Buffer.from('<script>alert(1)</script> not an image'),
        } as Express.Multer.File;

        await expect(
          service.saveMissingOrder(userId, payload, [png, forged]),
        ).rejects.toMatchObject({
          status: 400,
          message: expect.stringContaining('payload.jpg'),
        });

        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
      });

      it('flag ON > an undecodable body behind a valid PNG header > 400, nothing stored, no claim written', async () => {
        process.env.MISSING_ORDER_EVIDENCE_ENABLED = '1';
        const { save } = wireMissionOrderCtor();
        const pngMagic = Buffer.from([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        ]);
        const corrupt = {
          originalname: 'corrupt.png',
          mimetype: 'image/png',
          size: 32,
          buffer: Buffer.concat([pngMagic, Buffer.from('not-a-real-png-body')]),
        } as Express.Multer.File;

        await expect(
          service.saveMissingOrder(userId, payload, [corrupt]),
        ).rejects.toMatchObject({
          status: 400,
          message: expect.stringContaining('corrupt.png'),
        });

        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
      });

      it('flag ON > forged bytes > the 400 payload is machine-parseable: code, file, reason (#1861 slice 3)', async () => {
        process.env.MISSING_ORDER_EVIDENCE_ENABLED = '1';
        const { save } = wireMissionOrderCtor();
        const forged = {
          originalname: 'payload.jpg',
          mimetype: 'image/jpeg',
          size: 64,
          buffer: Buffer.from('<script>alert(1)</script> not an image'),
        } as Express.Multer.File;

        await expect(
          service.saveMissingOrder(userId, payload, [forged]),
        ).rejects.toMatchObject({
          status: 400,
          // The human message is untouched; the structure rides beside it so
          // the client maps `reason` kinds to copy instead of parsing prose.
          response: {
            message: expect.stringContaining('payload.jpg'),
            code: 'EVIDENCE_FILE_REJECTED',
            file: 'payload.jpg',
            reason: 'mime_mismatch',
          },
        });

        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
      });

      /*
       * #1861 slice 3 — orphan cleanup. Uploads run as a batch; when one of
       * them fails after siblings already stored, every stored object must be
       * best-effort deleted so a mid-batch R2 failure leaves nothing
       * unreferenced: the claim is never written, so an undeleted object would
       * be invisible to every admin surface forever.
       */
      it('flag ON > upload fails on file 2 of 3 > stored siblings are deleted, the original failure surfaces, no claim written', async () => {
        process.env.MISSING_ORDER_EVIDENCE_ENABLED = '1';
        const { save } = wireMissionOrderCtor();
        const { png, jpeg } = await makeEvidenceFiles();
        const third = {
          ...png,
          originalname: 'receipt-3.png',
        } as Express.Multer.File;
        const outage = new Error('r2 mid-batch outage');
        storedMediaService.upload
          .mockResolvedValueOnce('stored/missing-orders/receipt-1.webp')
          .mockRejectedValueOnce(outage)
          .mockResolvedValueOnce('stored/missing-orders/receipt-3.webp');

        await expect(
          service.saveMissingOrder(userId, payload, [png, jpeg, third]),
        ).rejects.toBe(outage);

        expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
          'stored/missing-orders/receipt-1.webp',
        );
        expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
          'stored/missing-orders/receipt-3.webp',
        );
        expect(storedMediaService.deleteStored).toHaveBeenCalledTimes(2);
        expect(save).not.toHaveBeenCalled();
      });

      it('flag ON > the cleanup delete itself fails > the ORIGINAL upload failure still surfaces, never the cleanup error', async () => {
        process.env.MISSING_ORDER_EVIDENCE_ENABLED = '1';
        const { save } = wireMissionOrderCtor();
        const { png, jpeg } = await makeEvidenceFiles();
        const outage = new Error('r2 mid-batch outage');
        storedMediaService.upload
          .mockResolvedValueOnce('stored/missing-orders/receipt-1.webp')
          .mockRejectedValueOnce(outage);
        storedMediaService.deleteStored.mockRejectedValueOnce(
          new Error('delete also failed'),
        );

        await expect(
          service.saveMissingOrder(userId, payload, [png, jpeg]),
        ).rejects.toBe(outage);

        expect(storedMediaService.deleteStored).toHaveBeenCalledWith(
          'stored/missing-orders/receipt-1.webp',
        );
        expect(save).not.toHaveBeenCalled();
      });

      it('flag ON > one file past the count ceiling > 400 from the service-level re-check, before any decode or upload', async () => {
        process.env.MISSING_ORDER_EVIDENCE_ENABLED = '1';
        const { save } = wireMissionOrderCtor();
        const { png } = await makeEvidenceFiles();
        const six = Array.from({ length: 6 }, (_, i) => ({
          ...png,
          originalname: `receipt-${i}.png`,
        })) as Express.Multer.File[];

        await expect(
          service.saveMissingOrder(userId, payload, six),
        ).rejects.toMatchObject({
          status: 400,
          message: 'Attach at most 5 images.',
        });

        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
      });

      it('flag ON > an oversize file > 413 from the service-level re-check (the shipped constraint contract), before decode or upload', async () => {
        process.env.MISSING_ORDER_EVIDENCE_ENABLED = '1';
        const { save } = wireMissionOrderCtor();
        const { png } = await makeEvidenceFiles();
        const oversize = {
          ...png,
          size: 5 * 1024 * 1024 + 1,
        } as Express.Multer.File;

        await expect(
          service.saveMissingOrder(userId, payload, [oversize]),
        ).rejects.toMatchObject({ status: 413 });

        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
      });
    });

    it('saveMissingOrder > given a forged array-like files object > then rejects before database or storage I/O', async () => {
      const { save } = wireMissionOrderCtor();
      const malformedFiles = {
        length: 0,
        0: { originalname: 'receipt.png' },
      } as unknown as Express.Multer.File[];

      await expect(
        service.saveMissingOrder(userId, payload, malformedFiles),
      ).rejects.toMatchObject({
        status: 400,
        message: 'Evidence files must be provided as an array.',
      });

      expect(offerModel.findById).not.toHaveBeenCalled();
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(storedMediaService.upload).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });

    it('saveMissingOrder > given no files value > then preserves the attachment-free claim flow', async () => {
      const { save } = wireMissionOrderCtor();

      await expect(
        service.saveMissingOrder(userId, payload, undefined),
      ).resolves.toMatchObject({
        id: 'mo-1',
        orderId: 'ORD-1',
        status: 'pending',
      });

      expect(offerModel.findById).toHaveBeenCalledTimes(1);
      expect(userModel.findOne).toHaveBeenCalledTimes(1);
      expect(storedMediaService.upload).not.toHaveBeenCalled();
      expect(save).toHaveBeenCalledTimes(1);
    });

    it('saveMissingOrder > given an unknown canonical offer > then rejects before uploading evidence', async () => {
      offerModel.findById.mockReturnValue(makeQuery(null));
      const { save } = wireMissionOrderCtor();

      await expect(
        service.saveMissingOrder(userId, payload, []),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(storedMediaService.upload).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });

    it('saveMissingOrder > given invalid claim money/date fields > then rejects before lookup or upload', async () => {
      const { save } = wireMissionOrderCtor();

      await expect(
        service.saveMissingOrder(
          userId,
          { ...payload, amount: 'not-money', purchaseDate: 'not-a-date' },
          [{ originalname: 'receipt.png' } as Express.Multer.File],
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(offerModel.findById).not.toHaveBeenCalled();
      expect(storedMediaService.upload).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });

    /*
     * #1433 — the claim window is enforced HERE, not only in the picker.
     *
     * The date field used to open on 1 Jan BE 2543 (2000 CE) with no floor, and
     * this endpoint accepted whatever it was sent, so a claim could be filed for
     * a purchase decades past the point where partner-network conversion data
     * still exists to check it against. A client-only cap would leave that door
     * open to any direct caller.
     */
    it('#1433 > saveMissingOrder > given a purchase older than the claim window > then rejects before lookup or upload', async () => {
      const { save } = wireMissionOrderCtor();
      const tooOld = new Date(
        Date.now() -
          (MISSING_ORDER_CLAIM_MAX_AGE_DAYS + 1) * 24 * 60 * 60 * 1000,
      ).toISOString();

      await expect(
        service.saveMissingOrder(
          userId,
          { ...payload, purchaseDate: tooOld },
          [],
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(offerModel.findById).not.toHaveBeenCalled();
      expect(storedMediaService.upload).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });

    it('#1433 > saveMissingOrder > given a future purchase date > then rejects it too', async () => {
      const { save } = wireMissionOrderCtor();
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      await expect(
        service.saveMissingOrder(
          userId,
          { ...payload, purchaseDate: tomorrow },
          [],
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(save).not.toHaveBeenCalled();
    });

    it('#1433 > saveMissingOrder > given a purchase just inside the window > then it is accepted', async () => {
      const { save } = wireMissionOrderCtor();
      const justInside = new Date(
        Date.now() -
          (MISSING_ORDER_CLAIM_MAX_AGE_DAYS - 1) * 24 * 60 * 60 * 1000,
      ).toISOString();

      await expect(
        service.saveMissingOrder(
          userId,
          { ...payload, purchaseDate: justInside },
          [],
        ),
      ).resolves.toBeDefined();

      expect(save).toHaveBeenCalledTimes(1);
    });

    /**
     * #3094 — block repeat claims. A claim for an order the member already
     * has as a conversion (any status), or already claimed under another
     * programme of the shop, is refused with a coded 409 before anything is
     * stored. Every lookup is scoped to the claimant: another member's
     * conversion or claim for the same order number never blocks and never
     * leaks.
     */
    describe('#3094 repeat claims', () => {
      const trackedOrder = '260224GR68U4U3';
      const otherUserId = new Types.ObjectId().toHexString();

      /**
       * A tiny conversion store that answers the service's filter the way
       * Mongo would: user_id equality plus the per-field regexes.
       */
      function conversionStore(rows: Record<string, unknown>[]) {
        conversionModel.find = jest.fn((filter: any) => {
          const matches = rows.filter(
            (row) =>
              String(row.user_id) === String(filter.user_id) &&
              (filter.$or as Record<string, any>[]).some((clause) => {
                const [field, value] = Object.entries(clause)[0];
                return (
                  typeof row[field] === 'string' &&
                  new RegExp(value.$regex, value.$options).test(
                    row[field] as string,
                  )
                );
              }),
          );
          return makeQuery(matches);
        });
      }

      async function conflictOf(promise: Promise<unknown>) {
        const error = await promise.then(
          () => {
            throw new Error('expected a 409');
          },
          (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(ConflictException);
        return (error as ConflictException).getResponse() as Record<
          string,
          unknown
        >;
      }

      it('given the member already has the order as an approved conversion (checkout | order) > then 409 ALREADY_TRACKED with its status, nothing stored', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([
          {
            user_id: new Types.ObjectId(userId),
            conversion_id: 676970821,
            adv_sub1: `99 | ${trackedOrder}`,
            conversion_status: 'approved',
          },
        ]);

        const body = await conflictOf(
          service.saveMissingOrder(
            userId,
            { ...payload, orderId: trackedOrder },
            [],
          ),
        );

        expect(body).toEqual({
          code: 'MISSING_ORDER_ALREADY_TRACKED',
          tracked_status: 'approved',
          message: expect.stringMatching(/already tracked/i),
        });
        // The member is told the status, never the partner's conversion id.
        expect(JSON.stringify(body)).not.toContain('676970821');
        expect(save).not.toHaveBeenCalled();
        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(analytics.capture).not.toHaveBeenCalled();
        const filter = conversionModel.find.mock.calls[0][0];
        expect(String(filter.user_id)).toBe(userId);
      });

      it('given the order number typed in lower case with spaces > then it still blocks', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([
          {
            user_id: new Types.ObjectId(userId),
            adv_sub2: trackedOrder,
            conversion_status: 'pending',
          },
        ]);

        const body = await conflictOf(
          service.saveMissingOrder(
            userId,
            { ...payload, orderId: `  ${trackedOrder.toLowerCase()} ` },
            [],
          ),
        );

        expect(body.tracked_status).toBe('pending');
        expect(save).not.toHaveBeenCalled();
      });

      it('given the tracked conversion was cancelled by the shop > then it still blocks, as rejected', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([
          {
            user_id: new Types.ObjectId(userId),
            adv_sub1: `55 | 26062512H5C9R3`,
            conversion_status: 'cancelled',
          },
        ]);

        const body = await conflictOf(
          service.saveMissingOrder(
            userId,
            { ...payload, orderId: '26062512H5C9R3' },
            [],
          ),
        );

        expect(body).toMatchObject({
          code: 'MISSING_ORDER_ALREADY_TRACKED',
          tracked_status: 'rejected',
        });
        expect(save).not.toHaveBeenCalled();
      });

      it('given evidence uploads are on > then a tracked order is refused before any evidence is stored', async () => {
        process.env.MISSING_ORDER_EVIDENCE_ENABLED = '1';
        try {
          const { save } = wireMissionOrderCtor();
          conversionStore([
            {
              user_id: new Types.ObjectId(userId),
              adv_sub2: trackedOrder,
              conversion_status: 'approved',
            },
          ]);
          const pngBuffer = await sharp({
            create: {
              width: 8,
              height: 8,
              channels: 3,
              background: { r: 10, g: 20, b: 30 },
            },
          })
            .png()
            .toBuffer();
          const png = {
            originalname: 'receipt.png',
            mimetype: 'image/png',
            size: pngBuffer.length,
            buffer: pngBuffer,
          } as Express.Multer.File;

          await conflictOf(
            service.saveMissingOrder(
              userId,
              { ...payload, orderId: trackedOrder },
              [png],
            ),
          );

          expect(storedMediaService.upload).not.toHaveBeenCalled();
          expect(save).not.toHaveBeenCalled();
        } finally {
          delete process.env.MISSING_ORDER_EVIDENCE_ENABLED;
        }
      });

      it('given another member owns a conversion with the same order number > then the claim is saved and nothing about them is read', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([
          {
            user_id: new Types.ObjectId(otherUserId),
            adv_sub2: trackedOrder,
            conversion_status: 'approved',
          },
        ]);

        const result = await service.saveMissingOrder(
          userId,
          { ...payload, orderId: trackedOrder },
          [],
        );

        expect(save).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ orderId: trackedOrder });
        expect(result).not.toHaveProperty('trackedConversions');
        for (const [filter] of conversionModel.find.mock.calls) {
          expect(String(filter.user_id)).toBe(userId);
        }
      });

      it('given the member has an open claim for the order under another programme > then 409 ALREADY_CLAIMED, nothing stored', async () => {
        const { save } = wireMissionOrderCtor();
        missionOrderModel.findOne.mockReturnValue(
          makeQuery({ _id: 'mo-0', status: 'under_review' }),
        );

        const body = await conflictOf(
          service.saveMissingOrder(
            userId,
            { ...payload, orderId: '2604063ENPVNCS' },
            [],
          ),
        );

        expect(body).toEqual({
          code: 'MISSING_ORDER_ALREADY_CLAIMED',
          message: expect.stringMatching(/already filed a claim/i),
        });
        expect(save).not.toHaveBeenCalled();
        const filter = missionOrderModel.findOne.mock.calls[0][0];
        expect(String(filter.user_id)).toBe(userId);
        expect(filter.status).toEqual({ $ne: 'rejected' });
        // Any programme of the shop: the lookup is not narrowed to this offer.
        expect(filter).not.toHaveProperty('offer_id');
      });

      it('given the order is already tracked > then logs the block with code, status, matched field and offer source, never the order number or the member', async () => {
        wireMissionOrderCtor();
        const log = jest.spyOn((service as any).logger, 'log');
        conversionStore([
          {
            user_id: new Types.ObjectId(userId),
            conversion_id: 676970821,
            adv_sub1: `99 | ${trackedOrder}`,
            conversion_status: 'paid',
          },
        ]);

        await conflictOf(
          service.saveMissingOrder(
            userId,
            { ...payload, orderId: trackedOrder },
            [],
          ),
        );

        expect(log).toHaveBeenCalledWith({
          event: 'missing_order_claim_blocked',
          code: 'MISSING_ORDER_ALREADY_TRACKED',
          tracked_status: 'approved',
          matched_field: 'adv_sub1',
          offer_source: 'involve',
        });
        const logged = JSON.stringify(log.mock.calls);
        expect(logged).not.toContain(trackedOrder);
        expect(logged).not.toContain(userId);
        expect(logged).not.toContain('676970821');
      });

      it('given the member already claimed the order > then logs the block with its code and offer source only', async () => {
        wireMissionOrderCtor();
        const log = jest.spyOn((service as any).logger, 'log');
        missionOrderModel.findOne.mockReturnValue(
          makeQuery({ _id: 'mo-0', status: 'pending' }),
        );

        await conflictOf(
          service.saveMissingOrder(
            userId,
            { ...payload, orderId: '2604063ENPVNCS' },
            [],
          ),
        );

        expect(log).toHaveBeenCalledWith({
          event: 'missing_order_claim_blocked',
          code: 'MISSING_ORDER_ALREADY_CLAIMED',
          offer_source: 'involve',
        });
        const logged = JSON.stringify(log.mock.calls);
        expect(logged).not.toContain('2604063ENPVNCS');
        expect(logged).not.toContain(userId);
      });

      it('given a claim that goes through > then no block is logged', async () => {
        wireMissionOrderCtor();
        const log = jest.spyOn((service as any).logger, 'log');

        await service.saveMissingOrder(
          userId,
          { ...payload, orderId: trackedOrder },
          [],
        );

        expect(log).not.toHaveBeenCalledWith(
          expect.objectContaining({ event: 'missing_order_claim_blocked' }),
        );
      });

      it('given an order number with a control character inside > then no regex lookup runs and the claim is saved, not a 500', async () => {
        // Mongo refuses a regex with an embedded NUL byte (a 500 if reached).
        const refuseNul = jest.fn((filter: unknown) => {
          if (JSON.stringify(filter).includes('\\u0000')) {
            throw new Error(
              'Regular expression cannot contain an embedded null byte',
            );
          }
          return makeQuery([]);
        });
        conversionModel.find = refuseNul;
        missionOrderModel.findOne = jest.fn((filter: unknown) => {
          if (JSON.stringify(filter).includes('\\u0000')) {
            throw new Error(
              'Regular expression cannot contain an embedded null byte',
            );
          }
          return makeQuery(null);
        });
        const { save } = wireMissionOrderCtor();

        await service.saveMissingOrder(
          userId,
          { ...payload, orderId: '260224\u0000GR68U4U3' },
          [],
        );

        expect(refuseNul).not.toHaveBeenCalled();
        expect(missionOrderModel.findOne).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalledTimes(1);
      });

      it('given an order number shorter than 6 characters > then no lookup runs and the claim is saved as before', async () => {
        const { save } = wireMissionOrderCtor();

        await service.saveMissingOrder(
          userId,
          { ...payload, orderId: 'ORD-1' },
          [],
        );

        expect(conversionModel.find).not.toHaveBeenCalled();
        expect(missionOrderModel.findOne).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('onApplicationBootstrap (index migration)', () => {
    const runMigration = () =>
      (
        service as unknown as {
          migrateLegacyOfferIndex: () => Promise<void>;
        }
      ).migrateLegacyOfferIndex();

    // The legacy single-field unique index must be dropped exactly once so
    // Mongoose can build the new compound index. Idempotent thereafter.
    it('onApplicationBootstrap > given the legacy offer_id_1 index exists > then it is dropped', async () => {
      offerModel.collection.indexes.mockResolvedValue([
        { name: 'offer_id_1' },
        { name: '_id_' },
      ]);

      service.onApplicationBootstrap();
      await runMigration();

      expect(offerModel.collection.dropIndex).toHaveBeenCalledWith(
        'offer_id_1',
      );
    });

    it('onApplicationBootstrap > given the legacy index is absent > then it is a no-op', async () => {
      offerModel.collection.indexes.mockResolvedValue([{ name: '_id_' }]);

      service.onApplicationBootstrap();
      await runMigration();

      expect(offerModel.collection.dropIndex).not.toHaveBeenCalled();
    });

    // Bootstrap must never crash app startup if the index check fails.
    it('onApplicationBootstrap > given indexes() rejects > then the error is swallowed (no throw)', async () => {
      offerModel.collection.indexes.mockRejectedValue(new Error('no perms'));

      service.onApplicationBootstrap();
      await expect(runMigration()).resolves.toBeUndefined();
      expect(offerModel.collection.dropIndex).not.toHaveBeenCalled();
    });
  });

  /**
   * #2611 — the customer-side coupon browse. Same public contract as
   * `getCouponId`, widened from one offer to every brand, because a member who
   * does not already have a brand in mind cannot reach a coupon today.
   */
  describe('getPublicCoupons (cross-brand browse)', () => {
    const NOW = new Date('2026-07-15T12:00:00.000Z');

    it('given coupons across brands > then queries every non-archived coupon, not one offer', async () => {
      const query = makeQuery([]);
      couponModel.find.mockReturnValue(query);

      await service.getPublicCoupons(NOW);

      expect(couponModel.find).toHaveBeenCalledWith({
        archived_at: { $exists: false },
      });
      // No `offer_id` key at all — scoping to one brand is the bug this fixes.
      expect(
        Object.keys(couponModel.find.mock.calls[0][0] as object),
      ).not.toContain('offer_id');
    });

    it('given a cross-brand list > then populates the brand mark the list needs to render', async () => {
      const query = makeQuery([]);
      couponModel.find.mockReturnValue(query);

      await service.getPublicCoupons(NOW);

      // `logo_circle` is the one field a browse needs and a brand page does
      // not: on a shop page the member already knows whose coupon it is.
      expect(query.populate).toHaveBeenCalledWith('offer_id', [
        'offer_name',
        'offer_name_display',
        'tracking_link',
        'logo_circle',
        'brand_id',
      ]);
    });

    it('given partner programme names > then each coupon names its shop like the shop page (#2839)', async () => {
      const brandId = new Types.ObjectId();
      couponModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'cleaned',
            name: 'Cleaned',
            offer_id: {
              _id: 'offer-1',
              offer_name: 'Adidas MY - CPS',
              offer_name_display: 'Adidas MY - CPS',
            },
            start_date: '2026-07-01',
            end_date: '2026-07-31',
            quantity: 0,
            disabled: false,
          },
          {
            _id: 'branded',
            name: 'Branded',
            offer_id: {
              _id: 'offer-2',
              offer_name: 'Shopee TH (KOL) - CPS',
              brand_id: brandId,
            },
            start_date: '2026-07-01',
            end_date: '2026-07-31',
            quantity: 0,
            disabled: false,
          },
        ]),
      );
      brandModel.find.mockReturnValue(
        makeQuery([{ _id: brandId, brand_name: 'Shopee' }]),
      );

      const [cleaned, branded] = await service.getPublicCoupons(NOW);

      expect(cleaned.offer_id.offer_name_display).toBe('Adidas');
      expect(branded.offer_id.offer_name_display).toBe('Shopee');
      // The stored partner name is still what `offer_name` carries.
      expect(branded.offer_id.offer_name).toBe('Shopee TH (KOL) - CPS');
      // Only enabled Brands can name a shop, and the link never leaks.
      expect(brandModel.find).toHaveBeenCalledWith({
        _id: { $in: [brandId.toHexString()] },
        disabled: { $ne: true },
      });
      expect(branded.offer_id).not.toHaveProperty('brand_id');
    });

    /**
     * Asserting the `populate` call alone proves nothing — `pickPublicCoupon`
     * projects the offer down to an explicit field list, so a populated field
     * that is missing from that list is fetched and then silently dropped.
     * This pins the brand mark in the RESPONSE, which is what the list renders.
     */
    it('given a populated brand > then the brand mark survives into the response', async () => {
      const query = makeQuery([
        {
          _id: 'live',
          name: 'Live coupon',
          offer_id: {
            _id: 'brand-1',
            offer_name: 'Brand One',
            offer_name_display: 'Brand One Display',
            logo_circle: 'https://cdn.example.com/brand-one-circle.png',
          },
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 0,
          disabled: false,
        },
      ]);
      couponModel.find.mockReturnValue(query);

      const [coupon] = await service.getPublicCoupons(NOW);

      expect(coupon.offer_id).toMatchObject({
        _id: 'brand-1',
        offer_name_display: 'Brand One Display',
        logo_circle: 'https://cdn.example.com/brand-one-circle.png',
      });
    });

    it('given mixed coupon states > then applies the same eligibility rules as the shop page', async () => {
      const brandA = new Types.ObjectId().toHexString();
      const brandB = new Types.ObjectId().toHexString();
      const query = makeQuery([
        {
          _id: 'live-a',
          name: 'Live on brand A',
          offer_id: { _id: brandA, offer_name: 'Brand A' },
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 0,
          disabled: false,
        },
        {
          _id: 'live-b',
          name: 'Live on brand B',
          offer_id: { _id: brandB, offer_name: 'Brand B' },
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 5,
          quantity_used: 4,
          disabled: false,
        },
        {
          _id: 'disabled',
          name: 'Disabled',
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 0,
          disabled: true,
        },
        {
          _id: 'future',
          name: 'Not started',
          start_date: '2026-07-16',
          end_date: '2026-07-22',
          quantity: 0,
          disabled: false,
        },
        {
          _id: 'expired',
          name: 'Expired',
          start_date: '2026-07-01',
          end_date: '2026-07-14',
          quantity: 0,
          disabled: false,
        },
        {
          _id: 'exhausted',
          name: 'Exhausted',
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 5,
          quantity_used: 5,
          disabled: false,
        },
      ]);
      couponModel.find.mockReturnValue(query);

      const result = await service.getPublicCoupons(NOW);

      expect(result.map((coupon) => coupon._id)).toEqual(['live-a', 'live-b']);
    });

    it('given many live coupons > then soonest to expire is listed first', async () => {
      const query = makeQuery([]);
      couponModel.find.mockReturnValue(query);

      await service.getPublicCoupons(NOW);

      expect(query.sort).toHaveBeenCalledWith({ end_date: 1, createdAt: -1 });
    });

    /**
     * Volume is under fifty today, so the cap never bites. It exists because an
     * uncapped unauthenticated list endpoint is what bites later, and by then
     * there is no operator standing between the catalogue and the response.
     */
    it('given an unauthenticated public endpoint > then the result set is capped', async () => {
      const query = makeQuery([]);
      couponModel.find.mockReturnValue(query);

      await service.getPublicCoupons(NOW);

      expect(query.limit).toHaveBeenCalledWith(200);
    });

    it('given a coupon whose code is hidden > then browse does not expose it either', async () => {
      const query = makeQuery([
        {
          _id: 'hidden-code',
          name: 'Hidden code',
          code: 'SECRET-CODE',
          code_enabled: false,
          offer_id: { _id: 'brand', offer_name: 'Brand' },
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 0,
          disabled: false,
        },
      ]);
      couponModel.find.mockReturnValue(query);

      const [coupon] = await service.getPublicCoupons(NOW);

      expect(coupon.code).toBe('');
      expect(coupon.code_enabled).toBe(false);
      expect(JSON.stringify(coupon)).not.toContain('SECRET-CODE');
    });
  });

  /**
   * #3130 — the lasting defence. Every signed-out offer/coupon read is fed rows
   * that carry raw partner links in every field that can hold one, through a
   * stub that applies the real projection, and the serialised response must
   * not contain any of them. The public list projection is a denylist, so a new
   * raw-URL field leaks by default; this is what catches it.
   */
  describe('public responses never carry a raw partner link (#3130)', () => {
    const RAW_LINK = /invl\.(me|us)|invol\.co/;
    const RAW_LINK_KEY =
      /"(tracking_link|directory_page|preview_url|destination_url|trackingLink|shop_now_url|app_deeplink|merchant_domains)"/;
    const NOW = new Date('2026-07-15T12:00:00.000Z');
    const offerId = new Types.ObjectId().toHexString();

    function rawOffer(): Record<string, unknown> {
      return {
        _id: offerId,
        offer_id: 101,
        merchant_id: 1001,
        offer_name: 'Raw Link Shop',
        offer_name_display: 'Raw Link Shop',
        source: 'involve',
        commissions: [{ Commission: '5%' }],
        extra_store: true,
        extra_point: 5,
        tracking_link: 'https://invl.me/x',
        directory_page: 'https://invl.us/y',
        // Admin-created rows copy the affiliate link into preview_url.
        preview_url: 'https://invol.co/z',
        shop_now_url: 'https://invl.me/shop',
        // Admin-writable to any URL, so a pasted partner link must not leak.
        app_deeplink: 'https://invl.me/app',
        merchant_domains: ['shopee.co.th'],
      };
    }

    function rawCoupon(): Record<string, unknown> {
      return {
        _id: 'coupon-raw',
        name: 'Raw link deal',
        code_enabled: false,
        offer_id: {
          _id: offerId,
          offer_name: 'Raw Link Shop',
          tracking_link: 'https://invl.me/x',
        },
        start_date: '2026-07-01',
        end_date: '2026-07-31',
        quantity: 0,
        disabled: false,
      };
    }

    function expectNoRawLink(response: unknown) {
      const json = JSON.stringify(response);
      expect(json).not.toMatch(RAW_LINK);
      expect(json).not.toMatch(RAW_LINK_KEY);
    }

    it('GET /offer (public list)', async () => {
      offerModel.find.mockReturnValue(makeProjectingQuery([rawOffer()]));
      offerModel.countDocuments.mockResolvedValue(1);

      const result = await service.findAll(1, 10, '', '');

      expect(result.data).toHaveLength(1);
      expectNoRawLink(result);
    });

    it('GET /offer/:id (public detail)', async () => {
      offerModel.findOne.mockReturnValue(makeProjectingQuery(rawOffer()));

      const result = await service.findOne(offerId);

      expect(result).toMatchObject({ _id: offerId, offer_id: 101 });
      expectNoRawLink(result);
    });

    it('GET /offer/extra', async () => {
      offerModel.find.mockReturnValue(makeProjectingQuery([rawOffer()]));

      const result = await service.findAllExtra();

      expect(result).toHaveLength(1);
      expectNoRawLink(result);
    });

    it('GET /offer/extra-point', async () => {
      offerModel.find.mockReturnValue(makeProjectingQuery([rawOffer()]));

      const result = await service.getOfferExtraPoint();

      expect(result).toHaveLength(1);
      expectNoRawLink(result);
    });

    it('GET /offer/get-coupon-id/:offerId', async () => {
      couponModel.find.mockReturnValue(makeProjectingQuery([rawCoupon()]));

      const result = await service.getCouponId(offerId, NOW);

      expect(result).toEqual([
        expect.objectContaining({ _id: 'coupon-raw', link_available: true }),
      ]);
      expectNoRawLink(result);
    });

    it('GET /offer/public-coupons', async () => {
      couponModel.find.mockReturnValue(makeProjectingQuery([rawCoupon()]));

      const result = await service.getPublicCoupons(NOW);

      expect(result).toEqual([
        expect.objectContaining({ _id: 'coupon-raw', link_available: true }),
      ]);
      expectNoRawLink(result);
    });

    // Operators still edit and audit the partner link, so the admin reads are
    // the one place it must keep appearing.
    it('the admin list and detail still return the partner link fields', async () => {
      offerModel.find.mockReturnValue(makeProjectingQuery([rawOffer()]));
      offerModel.countDocuments.mockResolvedValue(1);
      offerModel.findById.mockReturnValue(makeQuery(rawOffer()));

      const list = await service.findAll(1, 10, '', '', undefined, true);
      const detail = await service.findOneAdmin(offerId);

      expect(list.data[0]).toMatchObject({
        tracking_link: 'https://invl.me/x',
        directory_page: 'https://invl.us/y',
        preview_url: 'https://invol.co/z',
        merchant_domains: ['shopee.co.th'],
        shop_now_url: 'https://invl.me/shop',
        app_deeplink: 'https://invl.me/app',
      });
      expect(detail).toMatchObject({
        tracking_link: 'https://invl.me/x',
        directory_page: 'https://invl.us/y',
        merchant_domains: ['shopee.co.th'],
      });
    });
  });
});
