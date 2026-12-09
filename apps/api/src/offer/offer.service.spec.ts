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
import { OFFER_BROWSE_READ_PORT_PROVIDER } from './offer-browse-read.mongo.adapter';
import { OFFER_CATALOGUE_READ_PORT_PROVIDER } from './offer-catalogue-read.mongo.adapter';
import { OFFER_CATEGORY_READ_PORT_PROVIDER } from './offer-category-read.mongo.adapter';
import { OFFER_COUPON_READ_PORT_PROVIDER } from './offer-coupon-read.mongo.adapter';
import { OFFER_COUPON_WRITE_PORT_PROVIDER } from './offer-coupon-write.mongo.adapter';
import { OFFER_CREATE_PORT_PROVIDER } from './offer-create.mongo.adapter';
import { OFFER_DELETE_PORT_PROVIDER } from './offer-delete.mongo.adapter';
import { OFFER_PUBLIC_CMS_READ_PORT_PROVIDER } from './offer-public-cms-read.mongo.adapter';
import { OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER } from './offer-search-catalogue-read.mongo.adapter';
import { BRAND_NAME_LOOKUP_PORT_PROVIDER } from './brand-name-lookup.mongo.adapter';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import {
  MongoOfferFavoriteAdapter,
  OFFER_FAVORITE_PORT_PROVIDER,
} from './offer-favorite.mongo.adapter';
import { MISSING_ORDER_CLAIM_PORT_PROVIDER } from './missing-order-claim.mongo.adapter';
import { OFFER_STORAGE_PORT_PROVIDER } from './offer-storage.mongo.adapter';
import { MISSING_ORDER_CLAIM_MAX_AGE_DAYS } from './offer.service';
import { OfferService } from './offer.service';
import { Offer } from './schemas/offer.schema';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';
import { BrandReadPort } from 'src/brand/brand-read.port';
import { Category } from './schemas/category.schema';
import { Coupon } from './schemas/coupon.schema';
import { FavoriteOffer } from './schemas/favorite-offer.schema';
import { Banner } from './schemas/banner.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from './schemas/specific-page-banner.schema';
import { TopBrandConfig } from './schemas/top-brand-config.schema';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from './schemas/missing-order.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User } from 'src/user/schemas/user.schema';
import { UserReadPort } from 'src/user/user-read.port';
import { StoredMediaService } from 'src/media/stored-media.service';
import { Quest } from 'src/point/schemas/quest.schema';
import { activeQuestFilter } from 'src/point/quest-active-filter';
import { FeaturedSearchTerm } from 'src/admin/search/schemas/featured-term.schema';
import { SearchBoostRule } from 'src/admin/search/schemas/boost-rule.schema';
import { SearchBlacklist } from 'src/admin/search/schemas/blacklist.schema';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { buildMissionOrderDedupeKey } from './mission-order.contract';
import { memberCashbackRate } from './member-cashback-rate';
import { memberRateCheck } from './member-rate-rule';
import { PUBLIC_OFFER_LIST_SELECT } from './public-offer-fields';
import {
  internalMediaFieldsIn,
  storedMediaAsset,
} from 'src/test-support/stored-media-asset';
import { taskBrandsOnlyAt } from 'src/quest-provisional-score/quest-merchant-bonus-overlay';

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
    'maxTimeMS',
  ]) {
    q[m] = jest.fn().mockReturnValue(q);
  }
  q.exec = jest.fn().mockResolvedValue(result);
  q.lean = jest.fn().mockResolvedValue(result);
  return q;
}

/**
 * A document as Mongoose's `create` or a hydrated read answers it, for the
 * real create adapter over the offer stand-in (#6463 Part 16): `toObject()`
 * is the row, a fresh copy each time.
 */
function createdDocument(row: Record<string, unknown>) {
  return { toObject: jest.fn(() => ({ ...row })) };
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

/**
 * With no current quest, `GET /offer/extra-point` is decided by the clock
 * (`taskBrandsOnlyAt`): from 1 Jan 2027 00:00 Bangkok it lists no brand's own
 * extra_point. A test that expects the legacy brand list with no quest pins
 * the clock before that switch, or it starts failing on that date. Only the
 * clock is faked: `Date`, and with it `Intl` and `Temporal`, which jest 30
 * fakes whenever `Date` is faked (`doNotFake` has no entry for them).
 * Promises and the Nest module's timers run as usual.
 */
const BEFORE_TASK_BRANDS_ONLY = new Date('2026-11-15T05:00:00.000Z');

function pinClockBeforeTaskBrandsOnly(): void {
  beforeEach(() => {
    jest.useFakeTimers({
      now: BEFORE_TASK_BRANDS_ONLY,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('runs before the January 2027 switch, so no quest still means the legacy brand list', () => {
    expect(new Date()).toEqual(BEFORE_TASK_BRANDS_ONLY);
    expect(taskBrandsOnlyAt(new Date())).toBe(false);
  });
}

describe('OfferService', () => {
  let service: OfferService;

  // Mongoose model mocks — partial jest.fn() objects, no real DB.
  let offerModel: any;
  let brandModel: any;
  let deeplinkModel: any;
  let userModel: any;
  // The member check of findMyOffer reads through UserReadPort (#6463 Part 11).
  let userRead: { existsById: jest.Mock };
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
  let policyMediaWrite: { executeWithTx: jest.Mock };
  let policyMediaRegistry: { touchAttach: jest.Mock };
  let policyMediaCleanup: {
    journalCommandOwnedAssets: jest.Mock;
    processRequest: jest.Mock;
  };
  let categoryIntegrity: {
    withNormalWrite: jest.Mock;
    assertPolicyCategoryAssignmentReady: jest.Mock;
    withPolicyCategoryAssignment: jest.Mock;
    withIntegrityMutation: jest.Mock;
    withIntegrityMutationWithTx: jest.Mock;
    policyCategoryAssignment: jest.Mock;
  };
  // #6463 Part 17: the programme delete's run takes a token. Its session is
  // the stand-in `{ id: 'integrity-session' }`: the transaction methods the
  // token's adapter calls are not enumerable, so the expectations written for
  // the session form (`{ session: { id: 'integrity-session' } }`) still name
  // it. Each run's token is kept, in order.
  let integrityTokens: TransactionToken[];
  const integritySession = Object.defineProperties(
    { id: 'integrity-session' },
    {
      withTransaction: {
        value: async (work: () => Promise<unknown>) => work(),
      },
      endSession: { value: async () => undefined },
    },
  );
  const integrityRun = (fn: (tx: TransactionToken) => Promise<unknown>) =>
    new MongoTransactionAdapter({
      startSession: async () => integritySession,
    } as never).run(async (tx) => {
      integrityTokens.push(tx);
      return fn(tx);
    });
  let analytics: { capture: jest.Mock };
  let adminActivity: {
    append: jest.Mock;
    appendRequiredInTx: jest.Mock;
  };
  let recordedCouponSessions: unknown[];
  // #3960: coupon saves and their event share one transaction.
  let couponSession: {
    withTransaction: jest.Mock;
    endSession: jest.Mock;
  };

  beforeEach(async () => {
    integrityTokens = [];
    recordedCouponSessions = [];
    analytics = { capture: jest.fn().mockResolvedValue(undefined) };
    adminActivity = {
      append: jest.fn().mockResolvedValue(undefined),
      appendRequiredInTx: jest.fn(
        async (_entry: unknown, tx: TransactionToken) => {
          recordedCouponSessions.push(mongoSessionOf(tx));
        },
      ),
    };
    couponSession = {
      withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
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
      // #6463 Part 16: the real create adapter runs over this stand-in and
      // answers `toObject()` of what `create` returns, a document per row.
      create: jest.fn(async (docs: unknown) =>
        Array.isArray(docs)
          ? docs.map(() => createdDocument({ _id: 'created-offer' }))
          : createdDocument({ _id: 'created-offer' }),
      ),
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
    userModel = {
      findOne: jest.fn(),
      find: jest.fn().mockReturnValue(makeQuery([])),
    };
    // Unknown until a test says otherwise, as the model's `findOne` was.
    userRead = { existsById: jest.fn().mockResolvedValue(false) };
    categoryModel = { find: jest.fn().mockReturnValue(makeQuery([])) };
    couponModel = {
      db: { startSession: jest.fn().mockResolvedValue(couponSession) },
      find: jest.fn().mockReturnValue(makeQuery([])),
      countDocuments: jest.fn().mockResolvedValue(0),
      // updateCoupon reads before via
      // .findById().session().lean().exec() for activity.
      findById: jest.fn(() => {
        const chain = {
          session: jest.fn(() => chain),
          lean: jest.fn(() => chain),
          exec: jest.fn().mockResolvedValue({}),
        };
        return chain;
      }),
      // An edit answers with the saved document, as Mongoose does.
      findByIdAndUpdate: jest.fn(
        async (_id: unknown, update: { $set: Record<string, unknown> }) => ({
          ...update.$set,
          toObject: () => ({ ...update.$set }),
        }),
      ),
      findOneAndUpdate: jest.fn().mockResolvedValue({}),
      // archiveCoupon reads it in the session: .exists().session().
      exists: jest.fn(() => ({ session: jest.fn().mockResolvedValue(null) })),
      // create([doc], { session }) answers with the created documents.
      create: jest.fn(async (docs: Array<Record<string, unknown>>) =>
        docs.map((doc) => ({
          _id: new Types.ObjectId(),
          ...doc,
          toObject: () => ({ ...doc }),
        })),
      ),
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
    // The claims port's adapter makes each listed row a document and reads the
    // fields the schema declares (#6463 Part 12).
    missionOrderModel.hydrate = jest.fn((row: unknown) => ({
      toObject: () => ({ ...(row as object) }),
    }));
    missionOrderModel.schema = MissionOrderSchema;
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
      withIntegrityMutationWithTx: jest.fn(integrityRun),
      policyCategoryAssignment: jest.fn(async (policyCategoryId, rawCategory) =>
        categoryIntegrity.withPolicyCategoryAssignment(
          policyCategoryId,
          rawCategory,
          (assignment) => assignment,
        ),
      ),
    };
    policyMediaRegistry = {
      touchAttach: jest.fn().mockResolvedValue({ tracked: false }),
    };
    policyMediaCleanup = {
      journalCommandOwnedAssets: jest
        .fn()
        .mockResolvedValue([{ _id: 'offer-cleanup' }]),
      processRequest: jest.fn().mockResolvedValue({ deleted: 1, pending: 0 }),
    };
    // #6463 Part 16: the durable media write's token form. Its commit runs
    // in a run of the integrity stand-in, so the commit's token names the
    // integrity session, as each fenced run's does.
    policyMediaWrite = {
      executeWithTx: jest.fn(async (input) => {
        const assets: Record<string, any> = {};
        for (const upload of input.uploads) {
          const url = await storedMediaService.upload(
            upload.file,
            upload.folder,
          );
          assets[upload.role] = { url };
        }
        return categoryIntegrity.withIntegrityMutationWithTx((tx) =>
          input.commit(assets, tx),
        );
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        OfferService,
        OFFER_STORAGE_PORT_PROVIDER,
        OFFER_CATEGORY_READ_PORT_PROVIDER,
        OFFER_CATALOGUE_READ_PORT_PROVIDER,
        OFFER_BROWSE_READ_PORT_PROVIDER,
        OFFER_FAVORITE_PORT_PROVIDER,
        MISSING_ORDER_CLAIM_PORT_PROVIDER,
        OFFER_COUPON_READ_PORT_PROVIDER,
        // #6463 Part 15: the coupon writes over the stand-in models, and the
        // transaction port over the coupon model's stand-in connection.
        OFFER_COUPON_WRITE_PORT_PROVIDER,
        // #6463 Part 17: the programme delete over the same model stand-ins.
        OFFER_DELETE_PORT_PROVIDER,
        // #6463 Part 16: the admin offer create over the offer stand-in.
        OFFER_CREATE_PORT_PROVIDER,
        {
          provide: TransactionPort,
          useValue: new MongoTransactionAdapter(couponModel.db as never),
        },
        // #6463 Part 8: the public CMS reads, over the same model stand-ins.
        OFFER_PUBLIC_CMS_READ_PORT_PROVIDER,
        OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER,
        BRAND_NAME_LOOKUP_PORT_PROVIDER,
        { provide: UserReadPort, useValue: userRead },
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
        {
          provide: BrandReadPort,
          useValue: MongoBrandReadAdapter.forPublicReads(brandModel as never),
        },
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
        { provide: AdminActivityService, useValue: adminActivity },
      ],
    }).compile();

    service = moduleRef.get<OfferService>(OfferService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  /**
   * Coupons written with their offer inline, the shape `populate` used to leave
   * (#6463 Part 13). The stores answer the two reads the coupon port sends
   * instead: the coupons, each naming its offer by id, and then the offers.
   */
  function stubCouponReads(rows: Array<Record<string, any>>) {
    const offers = new Map<string, Record<string, any>>();
    const coupons = rows.map((row) => {
      const offer = row.offer_id;
      if (
        !offer ||
        typeof offer !== 'object' ||
        offer instanceof Types.ObjectId
      ) {
        return row;
      }
      offers.set(String(offer._id), offer);
      return { ...row, offer_id: offer._id };
    });
    const couponQuery = makeQuery(coupons);
    const offerQuery = makeQuery([...offers.values()]);
    couponModel.find.mockReturnValue(couponQuery);
    offerModel.find.mockReturnValue(offerQuery);
    return { couponQuery, offerQuery };
  }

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

    it('findAll > given a public call > then a programme the partner forbids cashback on is filtered out (#2874)', async () => {
      await service.findAll(1, 10, '', '');

      expect(offerModel.find.mock.calls[0][0].cashback_allowed).toEqual({
        $ne: false,
      });
    });

    it('findAll > given an admin call > then a programme with cashback_allowed false stays visible to admins', async () => {
      await service.findAll(1, 10, '', '', undefined, true);

      expect(offerModel.find.mock.calls[0][0]).not.toHaveProperty(
        'cashback_allowed',
      );
    });

    it('findAllExtra > given the extra-store list > then it applies the same customer rule, cashback guard included (#2874)', async () => {
      offerModel.find.mockReturnValue(makeQuery([]));

      await service.findAllExtra();

      expect(offerModel.find.mock.calls[0][0]).toEqual({
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
        cashback_allowed: { $ne: false },
        extra_store: true,
      });
    });

    it('findAll > projects linked Brand R2 presentation and never returns the raw partner link (#3130)', async () => {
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
      expect(result.data[0]).not.toHaveProperty('tracking_link');
      expect(JSON.stringify(result.data)).not.toContain('partner.example');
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

    it('findAll > given a public call on a linked Brand > then offer_name_display is the Brand name', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'offer-puma',
            brand_id: 'brand-puma',
            offer_id: 4166,
            offer_name: 'PUMA MY - CPS',
            offer_name_display: 'PUMA MY - CPS',
          },
        ]),
      );
      brandModel.find.mockReturnValue(
        makeQuery([{ _id: 'brand-puma', brand_name: 'PUMA' }]),
      );

      const result = await service.findAll(1, 10, '', '');

      expect(result.data).toEqual([
        expect.objectContaining({
          offer_name_display: 'PUMA',
          offer_name: 'PUMA MY - CPS',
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
        expect.objectContaining({
          offer_name_display: 'Adidas MY - CPS',
          offer_name: 'Adidas MY - CPS',
        }),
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

      expect(offerModel.find).toHaveBeenCalledTimes(2);
      const [dedupeFilter] = offerModel.find.mock.calls[0];
      const [pageFilter] = offerModel.find.mock.calls[1];
      expect(dedupeFilter._id).toBeUndefined();
      expect(pageFilter._id).toEqual({ $nin: ['offer-kol'] });
      expect(offerModel.countDocuments).toHaveBeenCalledWith(pageFilter);
      expect(result.data.map((o: any) => o._id)).toEqual(['offer-main']);
    });

    // #2839 — the dedupe never hides the link members are tracked through: the
    // Brand's main link for the market wins even over the main programme.
    it('findAll > given a market where the Brand main link is the KOL programme > then the KOL link is kept', async () => {
      const kol = {
        _id: 'offer-kol',
        brand_id: 'brand-shopee',
        offer_id: 5030,
        merchant_id: 103876,
        source: 'involve',
        offer_name: 'Shopee TH (KOL) - CPS',
        commission_store: 18.13,
      };
      const main = {
        _id: 'offer-main',
        brand_id: 'brand-shopee',
        offer_id: 5031,
        merchant_id: 103877,
        source: 'involve',
        offer_name: 'Shopee TH - CPS',
        commission_store: 0.29,
      };
      offerModel.find
        .mockReturnValueOnce(makeQuery([kol, main]))
        .mockReturnValueOnce(makeQuery([kol]));
      brandModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'brand-shopee',
            brand_name: 'Shopee',
            main_links: [{ country: 'TH', offer_id: 'offer-kol' }],
          },
        ]),
      );

      await service.findAll(1, 10, '', '', 'TH');

      expect(offerModel.find).toHaveBeenCalledTimes(2);
      const [pageFilter] = offerModel.find.mock.calls[1];
      expect(pageFilter._id).toEqual({ $nin: ['offer-main'] });
      const brandReads = brandModel.find.mock.calls.map(([q]: any[]) => q);
      expect(brandReads[0]).toEqual({
        _id: { $in: ['brand-shopee'] },
        disabled: { $ne: true },
      });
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

    it('findAllExtra > given a partner programme name > then offer_name_display is the customer name', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'offer-uniqlo',
            offer_id: 4134,
            offer_name: 'Uniqlo MY - CPS',
            offer_name_display: '',
          },
        ]),
      );

      const result = await service.findAllExtra();

      expect(result).toEqual([
        expect.objectContaining({
          offer_name_display: 'Uniqlo',
          offer_name: 'Uniqlo MY - CPS',
        }),
      ]);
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

    it('listClaimBrandOptions > given a main and a KOL programme of one shop > then the claim row is the main programme while both are live', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([
          { _id: 'kol', offer_name: 'Shopee TH (KOL) - CPS', disabled: false },
          { _id: 'main', offer_name: 'Shopee TH - CPS', disabled: false },
        ]),
      );

      const result = await service.listClaimBrandOptions();

      expect(result.data).toEqual([
        { id: 'main', brand: 'Shopee', live: true },
      ]);

      // Liveness still decides first: a live KOL beats a retired main programme.
      offerModel.find.mockReturnValue(
        makeQuery([
          { _id: 'kol', offer_name: 'Shopee TH (KOL) - CPS', disabled: false },
          { _id: 'main', offer_name: 'Shopee TH - CPS', disabled: true },
        ]),
      );

      const retired = await service.listClaimBrandOptions();

      expect(retired.data).toEqual([
        { id: 'kol', brand: 'Shopee', live: true },
      ]);
    });

    it('listClaimBrandOptions > given the country the app sends > then it filters like browse does', async () => {
      await service.listClaimBrandOptions('TH');

      // The same indexed filter browse uses — which is exactly why the backfill
      // had to reach 262/262 before the fallback was removed: a member with a
      // real missing order would otherwise have nothing to select.
      expect(countryIsoTokens()).toEqual(['TH', 'INTERNATIONAL', 'GLOBAL']);
    });

    it('findAll > given a public call > then hop and liveness fields are not in the list projection', async () => {
      const query = makeQuery([]);
      offerModel.find.mockReturnValue(query);

      await service.findAll(1, 10, '', '');

      const select = String(query.select.mock.calls[0][0]).split(/\s+/);
      for (const field of [
        'tracking_hop_class',
        'tracking_hop_host',
        'tracking_liveness_applied_by_label',
        'tracking_liveness_skip_auto_hide',
      ]) {
        expect(select).not.toContain(field);
      }
    });

    it('findAll > given a public call > then internal tracking and provider identity are not in the projection', async () => {
      const query = makeQuery([]);
      offerModel.find.mockReturnValue(query);

      await service.findAll(1, 10, '', '');

      // Follow-up to #2842: the projection names the public list fields
      // (`PUBLIC_OFFER_LIST_SELECT`) instead of excluding known-private ones.
      expect(query.select).toHaveBeenCalledWith(PUBLIC_OFFER_LIST_SELECT);
      const select = PUBLIC_OFFER_LIST_SELECT.split(/\s+/);
      for (const field of [
        'tracking_period_mode',
        'tracking_mode',
        'confirm_mode',
        'tracking_days',
        'confirm_days',
        'flow_type',
        'tracking_subtitle',
        'confirm_subtitle',
        'provider_offer_id',
        'provider_merchant_id',
        'manual_policy_reserved_by_offer_id',
        'merchant_domains',
        'tracking_hop_probed_at',
        'tracking_relinked_at',
        'competitor_rates',
        // Review audit and partner sync state are operational, not catalogue.
        'reviewed_by',
        'reviewed_at',
        'partner_last_synced_at',
        'partner_last_sync_state',
        'partner_last_sync_error',
        'mint_circuit_last_failure_at',
        'provider_external_id',
        'sync_mode',
        'consecutive_mint_failures',
        'mint_circuit_updated_at',
        'ops_alerted_at',
        'rejection_reason',
      ]) {
        expect(select).not.toContain(field);
      }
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

  describe('getFavoriteOfferByUser', () => {
    const userId = new Types.ObjectId().toHexString();

    it('caps the page size at the 100 the app requests, so one call cannot pull every favorite', async () => {
      const query = makeQuery([]);
      favoriteOfferModel.find.mockReturnValue(query);

      const result = await service.getFavoriteOfferByUser(userId, 1, 100_000);

      expect(query.limit).toHaveBeenCalledWith(100);
      expect(result.limit).toBe(100);
    });

    it('treats route params as numbers, so "2"/"10" paginates instead of producing NaN', async () => {
      const query = makeQuery([]);
      favoriteOfferModel.find.mockReturnValue(query);

      await service.getFavoriteOfferByUser(
        userId,
        '2' as unknown as number,
        'abc' as unknown as number,
      );

      expect(query.limit).toHaveBeenCalledWith(100);
      expect(query.skip).toHaveBeenCalledWith(100);
    });

    // #3130: favorites are member-visible, so a stored partner link must not reach the list.
    it('#3130 > given a favorited offer with raw partner links on its product types > then the list returns only the public product-type fields', async () => {
      const offerId = new Types.ObjectId();
      const LOGO = 'https://media.gogocash.co/offers/oppo.webp';
      // The list reads the favorites, then the offers they name (it no longer
      // populates), and puts each offer where `offer_id` was (#6463 Part 11).
      favoriteOfferModel.find.mockReturnValue(
        makeQuery([
          {
            _id: new Types.ObjectId(),
            user_id: new Types.ObjectId(userId),
            offer_id: offerId,
          },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          {
            _id: offerId,
            offer_name: 'Oppo',
            logo: LOGO,
            product_type: [
              {
                name: 'Oppo phones',
                commission_info: '14.7',
                deeplink: 'https://invl.us/raw-1',
                tracking_link: 'https://invl.us/raw-1',
                url: 'https://invl.us/raw-1',
                future_internal: 'x',
              },
            ],
          },
        ]),
      );
      favoriteOfferModel.countDocuments.mockResolvedValue(1);

      const result = await service.getFavoriteOfferByUser(userId, 1, 10);

      const json = JSON.stringify(result);
      expect(json).not.toContain('invl.us');
      expect(json).not.toContain('future_internal');
      const [favorite] = result.data;
      const offer = favorite.offer_id as unknown as Record<string, unknown>;
      // The port hands the offer out with a hex-string id: the JSON the route
      // sends is the same as with an ObjectId.
      expect(offer).toEqual(
        expect.objectContaining({
          _id: offerId.toHexString(),
          offer_name: 'Oppo',
          logo: LOGO,
        }),
      );
      expect(offer.product_type).toEqual([
        { name: 'Oppo phones', commission_info: '14.7' },
      ]);
    });
  });

  // Follow-up to #2842: the linked Brand's stored media assets carried their
  // R2 storage and write-ownership fields (owner_attempt_token included) into
  // every public offer list.
  describe('public offer responses with stored media assets', () => {
    const LOGO = 'https://media.gogocash.co/brands/acme.webp';
    const COVER = 'https://media.gogocash.co/brand-banners/acme.webp';

    // `GET /offer/extra-point` below runs with no current quest.
    pinClockBeforeTaskBrandsOnly();

    function offerWithStoredMedia(id: string) {
      return {
        _id: id,
        brand_id: 'brand-acme',
        offer_id: 44,
        merchant_id: 55,
        offer_name: 'Acme',
        tracking_link: 'https://partner.example/track',
        extra_store: true,
        extra_point: 5,
        logo_asset: storedMediaAsset('https://media.gogocash.co/offers/a.webp'),
        banner_asset: storedMediaAsset(
          'https://media.gogocash.co/offers/b.webp',
        ),
      };
    }

    beforeEach(() => {
      brandModel.find.mockReturnValue(
        makeQuery([
          {
            _id: 'brand-acme',
            brand_name: 'Acme',
            logo: LOGO,
            logo_asset: storedMediaAsset(LOGO),
            banner: COVER,
            banner_asset: storedMediaAsset(COVER),
          },
        ]),
      );
    });

    function expectAppFields(offer: unknown) {
      expect(offer).toMatchObject({
        logo: LOGO,
        logo_desktop: LOGO,
        logo_circle: LOGO,
        banner: COVER,
      });
      // #3130 — never the raw partner link.
      expect(offer).not.toHaveProperty('tracking_link');
    }

    it('GET /offer > then the serialised list has no storage, owner or token field and keeps the app fields', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([offerWithStoredMedia('offer-acme')]),
      );
      offerModel.countDocuments.mockResolvedValue(1);

      const result = await service.findAll(1, 10, '', '');

      expect(internalMediaFieldsIn(result)).toEqual([]);
      expectAppFields(result.data[0]);
      expect(result.data[0]).toMatchObject({
        logo_asset: { url: LOGO, content_type: 'image/webp' },
        banner_asset: { url: COVER, content_type: 'image/webp' },
      });
    });

    it('GET /offer/extra > then the serialised list has no storage, owner or token field and keeps the app fields', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([offerWithStoredMedia('offer-acme')]),
      );

      const result = await service.findAllExtra();

      expect(internalMediaFieldsIn(result)).toEqual([]);
      expectAppFields(result[0]);
    });

    it('GET /offer/extra-point > then the serialised list has no storage, owner or token field and keeps the app fields', async () => {
      offerModel.find.mockReturnValue(
        makeQuery([offerWithStoredMedia('offer-acme')]),
      );

      const result = await service.getOfferExtraPoint();

      expect(internalMediaFieldsIn(result)).toEqual([]);
      expectAppFields(result[0]);
    });

    it('GET /offer/:id > then the serialised detail has no storage, owner or token field and keeps the app fields', async () => {
      const id = new Types.ObjectId().toHexString();
      offerModel.findOne.mockReturnValue(makeQuery(offerWithStoredMedia(id)));

      const result = await service.findOne(id);

      expect(internalMediaFieldsIn(result)).toEqual([]);
      expectAppFields(result);
    });
  });

  // Follow-up to #2842: the public offer lists hid private fields with an
  // EXCLUDE projection, so any field added to the Offer schema later became
  // public by default. These assertions run on the serialised JSON.
  describe('public offer lists return an allow-listed shape', () => {
    const MEDIA = 'https://media.gogocash.co/offers';

    // The legacy `GET /offer/extra-point` rows below run with no current quest.
    pinClockBeforeTaskBrandsOnly();

    /** Every field the customer app reads from a list row (see public-offer.contract.spec.ts). */
    const APP_LIST_FIELDS = [
      '_id',
      'offer_id',
      'merchant_id',
      'source',
      'offer_name',
      'offer_name_display',
      'lookup_value',
      'categories',
      'countries',
      'is_global',
      'is_platform',
      'offer_display_tags',
      'commission_store',
      'product_type',
      'logo',
      'logo_desktop',
      'logo_mobile',
      'logo_circle',
      'banner',
      'banner_mobile',
      'extra_store',
      'disabled',
      'status',
    ];

    /** Stored today, never read by the app from a list, and not public. */
    const PRIVATE_FIELDS = {
      // #3130 — the raw partner link carries no member tag.
      tracking_link: 'https://partner.example/track',
      shop_now_url: 'https://partner.example/shop-now',
      brand_id: 'brand-acme',
      description: 'Partner feed description',
      preview_url: 'https://partner.example/preview',
      currency: 'THB',
      payment_terms: 60,
      validation_terms: 15,
      allows_deep_linking: true,
      is_require_approval: false,
      marketplace_store_offer: false,
      categories_normalized: ['fashion'],
      countries_iso: ['TH'],
      special_commissions: [{ name: 'VIP', rate: '9%' }],
      commissions: [{ Commission: '4%' }],
      commission_tracking: '30 days',
      tracking_type: 'cookie',
      directory_page: 'https://partner.example/dir',
      brand_color: '#123456',
      max_cap: 500,
      type: 'cps',
      extra_store_sort: 3,
      upsize_special_commission: 9,
      upsize_max_cap: 800,
      upsize_start_date: '2026-10-01',
      upsize_end_date: '2026-10-31',
      partner_availability: 'available',
      cashback_allowed: true,
      affiliate_network_id: 'network-1',
      deeplink_store_id: 'store-1',
      default_country: 'TH',
      policy_category_id: 'policy-1',
      custom_terms: 'Terms',
      note_to_user: 'Note',
      app_deeplink: 'acme://open',
      all_product_types: true,
      datetime_created: '2026-01-01',
      datetime_updated: '2026-10-01',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-10-01T00:00:00.000Z'),
      __v: 3,
      // Stands for any admin field added to the schema later.
      internal_review_note: 'Staff only: margin is negative',
    };

    function storedOffer(id: string) {
      return {
        _id: id,
        offer_id: 44,
        merchant_id: 55,
        source: 'involve',
        offer_name: 'Acme - CPS',
        offer_name_display: 'Acme',
        lookup_value: 'acme',
        categories: 'Fashion',
        countries: 'Thailand',
        is_global: false,
        is_platform: true,
        offer_display_tags: { grab_coupon_tag: true },
        commission_store: 4,
        product_type: [{ name: 'All', commission_info: '4%' }],
        logo: `${MEDIA}/logo.webp`,
        logo_desktop: `${MEDIA}/logo.webp`,
        logo_mobile: `${MEDIA}/logo.webp`,
        logo_circle: `${MEDIA}/circle.webp`,
        banner: `${MEDIA}/banner.webp`,
        banner_mobile: `${MEDIA}/banner.webp`,
        extra_store: true,
        extra_point: 5,
        disabled: false,
        status: 'approved',
        ...PRIVATE_FIELDS,
      };
    }

    function serialised<T>(value: T): T {
      return JSON.parse(JSON.stringify(value)) as T;
    }

    function expectListRow(row: Record<string, unknown>, extra: string[] = []) {
      expect(Object.keys(row).sort()).toEqual(
        [...APP_LIST_FIELDS, ...extra].sort(),
      );
      for (const field of Object.keys(PRIVATE_FIELDS)) {
        expect(row).not.toHaveProperty(field);
      }
      expect(JSON.stringify(row)).not.toContain('Staff only');
    }

    it('GET /offer > then each row carries exactly the app list fields', async () => {
      offerModel.find.mockReturnValue(makeQuery([storedOffer('offer-acme')]));
      offerModel.countDocuments.mockResolvedValue(1);

      const result = serialised(await service.findAll(1, 10, '', ''));

      expect(result).toEqual(
        expect.objectContaining({ page: 1, limit: 10, total: 1 }),
      );
      expectListRow(result.data[0] as Record<string, unknown>);
    });

    it('GET /offer > given a search term > then ranked rows carry exactly the app list fields', async () => {
      offerModel.find.mockReturnValue(makeQuery([storedOffer('offer-acme')]));
      offerModel.countDocuments.mockResolvedValue(1);

      const result = serialised(await service.findAll(1, 10, 'acme', ''));

      expectListRow(result.data[0] as Record<string, unknown>);
    });

    it('GET /offer/extra > then each row carries exactly the app list fields', async () => {
      offerModel.find.mockReturnValue(makeQuery([storedOffer('offer-acme')]));

      const result = serialised(await service.findAllExtra());

      expectListRow(result[0] as Record<string, unknown>);
    });

    it('GET /offer/extra-point > given open quest tasks > then each row adds only the quest fields', async () => {
      const offerId = new Types.ObjectId();
      questModel.findOne.mockReturnValue(
        makeQuery({
          _id: new Types.ObjectId(),
          status: 'open',
          tasks: [
            {
              offer: offerId,
              offer_id: 44,
              merchant_id: 55,
              extra_point: 50,
              sort_order: 0,
              enabled: true,
            },
          ],
        }),
      );
      offerModel.find.mockReturnValue(
        makeQuery([storedOffer(offerId.toHexString())]),
      );

      const result = serialised(await service.getOfferExtraPoint());

      expectListRow(result[0] as Record<string, unknown>, [
        'extra_point',
        'quest_task_sort_order',
        'quest_task_wording',
        'quest_task_wording_en',
        'quest_task_wording_th',
      ]);
      expect(result[0]).toEqual(expect.objectContaining({ extra_point: 50 }));
    });

    it('GET /offer/extra-point > given no quest tasks > then the legacy rows add only extra_point', async () => {
      offerModel.find.mockReturnValue(makeQuery([storedOffer('offer-acme')]));

      const result = serialised(await service.getOfferExtraPoint());

      expectListRow(result[0] as Record<string, unknown>, ['extra_point']);
      expect(result[0]).toEqual(expect.objectContaining({ extra_point: 5 }));
    });

    it.each([
      ['GET /offer', () => service.findAll(1, 10, '', '')],
      ['GET /offer/extra', () => service.findAllExtra()],
      ['GET /offer/extra-point', () => service.getOfferExtraPoint()],
    ])(
      '%s > then Mongo is asked for named fields only, never an exclusion',
      async (_label, run) => {
        const query = makeQuery([]);
        offerModel.find.mockReturnValue(query);

        await run();

        const projection = String(query.select.mock.calls[0]?.[0] ?? '');
        expect(projection).not.toBe('');
        expect(projection.split(/\s+/).some((f) => f.startsWith('-'))).toBe(
          false,
        );
        expect(projection.split(/\s+/)).not.toContain('internal_review_note');
      },
    );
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

    it('getCategoryList > given sort_order > then placed first, unplaced oldest first (#4216)', async () => {
      categoryModel.find.mockReturnValueOnce(
        makeQuery([
          {
            _id: new Types.ObjectId('6946b2abe1e210338c1d2b35'),
            name: 'Unplaced New',
            createdAt: new Date('2026-03-01T00:00:00.000Z'),
          },
          {
            _id: new Types.ObjectId('6946b2abe1e210338c1d2b36'),
            name: 'Placed Second',
            sort_order: 1,
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
          },
          {
            _id: new Types.ObjectId('6946b2abe1e210338c1d2b37'),
            name: 'Unplaced Old',
            createdAt: new Date('2026-02-01T00:00:00.000Z'),
          },
          {
            _id: new Types.ObjectId('6946b2abe1e210338c1d2b38'),
            name: 'Placed First',
            sort_order: 0,
            createdAt: new Date('2026-04-01T00:00:00.000Z'),
          },
        ]),
      );

      const result = await service.getCategoryList('');
      expect(result.map((row) => row.name)).toEqual([
        'Placed First',
        'Placed Second',
        'Unplaced Old',
        'Unplaced New',
      ]);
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
        { returnDocument: 'after', session: couponSession },
      );
      expect(couponModel.exists).not.toHaveBeenCalled();
    });

    it('is idempotent for an already archived coupon', async () => {
      const couponId = new Types.ObjectId().toHexString();
      couponModel.findOneAndUpdate.mockResolvedValue(null);
      couponModel.exists.mockReturnValue({
        session: jest.fn().mockResolvedValue({ _id: couponId }),
      });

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

      await expect(
        service.archiveCoupon(couponId, { adminId: 'admin-42' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('getCouponId (public merchant coupons)', () => {
    it('given partner programme names > then each coupon names its shop like the shop page (#2839)', async () => {
      const offerId = new Types.ObjectId();
      // Two offers, so each coupon is joined to its own.
      const brandedOfferId = new Types.ObjectId();
      const brandId = new Types.ObjectId();
      stubCouponReads([
        {
          _id: 'cleaned',
          name: 'Cleaned',
          offer_id: {
            _id: offerId,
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
            _id: brandedOfferId,
            offer_name: 'Shopee TH (KOL) - CPS',
            brand_id: brandId,
          },
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 0,
          disabled: false,
        },
      ]);
      brandModel.find.mockReturnValue(
        makeQuery([{ _id: brandId, brand_name: 'Shopee Official' }]),
      );

      const [cleaned, branded] = await service.getCouponId(
        offerId.toHexString(),
        new Date('2026-07-15T12:00:00.000Z'),
      );

      expect(cleaned.offer_id.offer_name_display).toBe('Adidas');
      expect(branded.offer_id.offer_name_display).toBe('Shopee Official');
      // The stored partner name is still what `offer_name` carries.
      expect(branded.offer_id.offer_name).toBe('Shopee TH (KOL) - CPS');
      // Only enabled Brands can name a shop, and the link never leaks.
      expect(brandModel.find).toHaveBeenCalledWith({
        _id: { $in: [brandId.toHexString()] },
        disabled: { $ne: true },
      });
      expect(branded.offer_id).not.toHaveProperty('brand_id');
    });

    it('getCouponId > given an invalid offer id > then rejects before querying Mongo', async () => {
      await expect(
        service.getCouponId('not-an-object-id'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(couponModel.find).not.toHaveBeenCalled();
    });

    it('getCouponId > given mixed coupon states > then returns only active coupons with remaining inventory', async () => {
      const offerId = new Types.ObjectId().toHexString();
      const { couponQuery, offerQuery } = stubCouponReads([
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

      const result = await service.getCouponId(
        offerId,
        new Date('2026-07-15T12:00:00.000Z'),
      );

      expect(couponModel.find).toHaveBeenCalledWith({
        archived_at: { $exists: false },
        offer_id: new Types.ObjectId(offerId),
      });
      expect(couponQuery.sort).toHaveBeenCalledWith({
        end_date: 1,
        createdAt: -1,
      });
      expect(offerQuery.select).toHaveBeenCalledWith(
        'offer_name offer_name_display tracking_link brand_id',
      );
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

    // #3130 — the coupon says whether Use can open, never the partner URL: the
    // offer's tracking link carries no member tag, and Use mints a tagged one.
    it('getCouponId > given a verified offer tracking link > then answers link_available and never the link', async () => {
      const offerId = new Types.ObjectId().toHexString();
      stubCouponReads([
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
      ]);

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

        expect(coupon).toHaveProperty('link_available', false);
        expect(coupon).not.toHaveProperty('destination_url');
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

      expect(coupon).toHaveProperty('link_available', false);
      expect(coupon).not.toHaveProperty('destination_url');
      expect(coupon).not.toHaveProperty('discount_type');
      expect(coupon).not.toHaveProperty('discount_currency');
      expect(coupon).not.toHaveProperty('max_cap_enabled');
      expect(coupon).not.toHaveProperty('max_cap_currency');
    });
  });

  describe('findOne (public detail)', () => {
    it('findOne > given a live offer id > then it returns customer-safe fields and no raw partner link (#3130)', async () => {
      const offerId = new Types.ObjectId().toHexString();
      const query = makeQuery({
        _id: offerId,
        offer_name: 'Nike',
        tracking_link: 'https://track.example/nike',
        directory_page: 'https://track.example/nike-directory',
        preview_url: 'https://track.example/nike-preview',
        shop_now_url: 'https://track.example/nike-shop-now',
        app_deeplink: 'https://track.example/nike-app',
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
      // #3130 — the raw partner links are not even read for this route.
      const selected = String(query.select.mock.calls[0][0]).split(/\s+/);
      for (const field of [
        'tracking_link',
        'directory_page',
        'preview_url',
        'shop_now_url',
        'app_deeplink',
      ]) {
        expect(selected).not.toContain(field);
      }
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
      expect(JSON.stringify(result)).not.toContain('track.example');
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

    // #4968 (founder decision, 1 Nov 2026): a brand with no terms pick follows
    // its own category. The app reads category terms only when
    // `policy_category_id` is set, so the detail names that category.
    describe('terms category (#4968)', () => {
      const TRAVEL_ID = '6946b2abe1e210338c1d2b36';
      const PICKED_ID = '6946b2abe1e210338c1d2b99';

      function liveOffer(overrides: Record<string, unknown>) {
        return {
          _id: new Types.ObjectId().toHexString(),
          offer_id: 77,
          merchant_id: 88,
          offer_name: 'Agoda',
          categories: 'Marketplace',
          ...overrides,
        };
      }

      it('findOne > given no pick and a brand-category label > then policy_category_id names the active category of that label', async () => {
        offerModel.findOne.mockReturnValue(
          makeQuery(
            liveOffer({
              policy_category_id: '',
              custom_terms: '',
              offer_display_tags: {
                brand_category_enabled: false,
                brand_category_label: ' travel ',
              },
            }),
          ),
        );
        const categoryQuery = makeQuery([
          { _id: TRAVEL_ID, name: 'Travel', sort_order: 1 },
        ]);
        categoryModel.find.mockReturnValueOnce(categoryQuery);

        const result = await service.findOne(String(new Types.ObjectId()));

        expect(result).toEqual(
          expect.objectContaining({ policy_category_id: TRAVEL_ID }),
        );
        expect(categoryModel.find).toHaveBeenCalledTimes(1);
        expect(categoryModel.find.mock.calls[0][0]).toEqual({
          $or: [
            { lifecycle_status: 'active' },
            { lifecycle_status: { $exists: false } },
          ],
          name: { $regex: '^\\s*travel\\s*$', $options: 'i' },
        });
        // #4968 F8: a slow read names no category instead of slowing the page.
        expect(categoryQuery.maxTimeMS).toHaveBeenCalledWith(2_000);
      });

      it('findOne > given no pick and a blank label > then the partner feed category decides, first in display order', async () => {
        offerModel.findOne.mockReturnValue(
          makeQuery(
            liveOffer({
              categories: 'Travel',
              offer_display_tags: { brand_category_label: '  ' },
            }),
          ),
        );
        categoryModel.find.mockReturnValueOnce(
          makeQuery([
            { _id: 'later', name: 'travel', sort_order: 9 },
            { _id: TRAVEL_ID, name: 'Travel', sort_order: 2 },
          ]),
        );

        const result = await service.findOne(String(new Types.ObjectId()));

        expect(result).toEqual(
          expect.objectContaining({ policy_category_id: TRAVEL_ID }),
        );
        expect(categoryModel.find.mock.calls[0][0]).toEqual(
          expect.objectContaining({
            name: { $regex: '^\\s*Travel\\s*$', $options: 'i' },
          }),
        );
      });

      it.each([
        ['a picked category', PICKED_ID],
        // #4968 F7: older rows store the pick as an ObjectId.
        [
          'a picked category stored as an ObjectId',
          new Types.ObjectId(PICKED_ID),
        ],
        ['custom terms', 'custom'],
      ])(
        'findOne > given %s > then the stored pick is returned and no category is looked up',
        async (_label, stored) => {
          offerModel.findOne.mockReturnValue(
            makeQuery(
              liveOffer({
                policy_category_id: stored,
                offer_display_tags: { brand_category_label: 'Travel' },
              }),
            ),
          );

          const result = await service.findOne(String(new Types.ObjectId()));

          // The port hands the row out with hex-string ids (#6463 Part 10): the
          // JSON the route sends is the same as with an ObjectId.
          expect(result).toEqual(
            expect.objectContaining({
              policy_category_id:
                stored instanceof Types.ObjectId
                  ? stored.toHexString()
                  : stored,
            }),
          );
          expect(categoryModel.find).not.toHaveBeenCalled();
        },
      );

      it('findOne > given no pick and no active category of that name > then policy_category_id stays unset', async () => {
        offerModel.findOne.mockReturnValue(
          makeQuery(liveOffer({ categories: 'Unknown' })),
        );
        categoryModel.find.mockReturnValueOnce(makeQuery([]));

        const result = await service.findOne(String(new Types.ObjectId()));

        expect(result).not.toBeNull();
        expect(result?.policy_category_id).toBeUndefined();
      });

      it('findOne > given no pick and stored text of its own > then no category is named or looked up (F8)', async () => {
        offerModel.findOne.mockReturnValue(
          makeQuery(
            liveOffer({ categories: 'Travel', custom_terms: 'Own terms' }),
          ),
        );

        const result = await service.findOne(String(new Types.ObjectId()));

        expect(result).toEqual(
          expect.objectContaining({ custom_terms: 'Own terms' }),
        );
        expect(result?.policy_category_id).toBeUndefined();
        expect(categoryModel.find).not.toHaveBeenCalled();
      });

      it('findOne > given no pick and no category at all > then no category is looked up', async () => {
        offerModel.findOne.mockReturnValue(
          makeQuery(liveOffer({ categories: '' })),
        );

        const result = await service.findOne(String(new Types.ObjectId()));

        expect(result?.policy_category_id).toBeUndefined();
        expect(categoryModel.find).not.toHaveBeenCalled();
      });

      it('findOne > given the category read fails > then the shop detail still loads, with no terms category', async () => {
        offerModel.findOne.mockReturnValue(
          makeQuery(liveOffer({ categories: 'Travel' })),
        );
        const failing = makeQuery([]);
        failing.lean = jest.fn().mockRejectedValue(new Error('timeout'));
        categoryModel.find.mockReturnValueOnce(failing);

        const result = await service.findOne(String(new Types.ObjectId()));

        expect(result).toEqual(
          expect.objectContaining({ offer_name: 'Agoda' }),
        );
        expect(result?.policy_category_id).toBeUndefined();
      });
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
      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).not.toHaveBeenCalled();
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
        expect.anything(),
      );
      // The journal takes the run's own token (#6463 Part 17).
      expect(integrityTokens).toHaveLength(1);
      expect(
        policyMediaCleanup.journalCommandOwnedAssets.mock.calls[0][1],
      ).toBe(integrityTokens[0]);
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
      categoryIntegrity.withIntegrityMutationWithTx.mockImplementationOnce(
        async (fn) => {
          await integrityRun(fn);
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
      categoryIntegrity.withIntegrityMutationWithTx.mockImplementationOnce(
        async (fn) => {
          await integrityRun(fn);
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
      categoryIntegrity.withIntegrityMutationWithTx.mockImplementationOnce(
        async (fn) => {
          await integrityRun(fn);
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
      offerModel.create.mockResolvedValue(
        createdDocument({ _id: 'legacy-offer' }),
      );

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
      // One document, and no options argument: no session, no token.
      expect(offerModel.create).toHaveBeenCalledTimes(1);
      expect(offerModel.create.mock.calls[0]).toHaveLength(1);
      expect(
        categoryIntegrity.assertPolicyCategoryAssignmentReady,
      ).not.toHaveBeenCalled();
      expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).not.toHaveBeenCalled();
      expect(policyMediaWrite.executeWithTx).not.toHaveBeenCalled();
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
          // #3830: created off even though the form said `disabled: false`.
          disabled: true,
          // #3830: a new programme is not on Top Brands until it is switched on.
          extra_store: false,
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

    // #3830: a new manual programme has no programme-rules record and no member
    // rate yet, so it is created off on both create paths, whatever the form
    // says. Switching it on goes through the gated editor.
    it('createAdminOffer > given body.disabled false on the legacy path > then creates the programme off (#3830)', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      offerModel.create.mockResolvedValue(
        createdDocument({ _id: 'legacy-offer' }),
      );

      await service.createAdminOffer({
        brand_name: 'Off By Default Brand',
        affiliate_tracking_link: 'https://track.example/off-by-default',
        disabled: false,
      });

      expect(offerModel.create.mock.calls[0][0]).toEqual(
        expect.objectContaining({ disabled: true, status: 'approved' }),
      );
    });

    it('createAdminOffer > given body.disabled false on the category-integrity path > then creates the programme off (#3830)', async () => {
      await service.createAdminOffer({
        brand_name: 'Off By Default Brand',
        affiliate_tracking_link: 'https://track.example/off-by-default',
        disabled: false,
      });

      expect(offerModel.create.mock.calls[0][0][0]).toEqual(
        expect.objectContaining({ disabled: true, status: 'approved' }),
      );
    });

    // #3830: a new programme is created off, and Top Brands lists only live
    // programmes. So the create never stores `extra_store` from the body and
    // never adds the programme to the curated list, on either create path.
    it.each([
      ['legacy', 'legacy'],
      ['category-integrity', 'enforced'],
    ])(
      'createAdminOffer > given extra_store true on the %s path > then stores extra_store false and never touches the Top Brands config (#3830)',
      async (_label, path) => {
        categoryIntegrity.withNormalWrite.mockImplementation(
          ({ legacy, enforced }) => (path === 'legacy' ? legacy() : enforced()),
        );

        await service.createAdminOffer({
          brand_name: 'Top Brand Request',
          affiliate_tracking_link: 'https://track.example/top-brand-request',
          extra_store: true,
        });

        const written = offerModel.create.mock.calls[0][0];
        const doc = path === 'legacy' ? written : written[0];
        expect(doc).toEqual(
          expect.objectContaining({ disabled: true, extra_store: false }),
        );
        expect(topBrandConfigModel.findOne).not.toHaveBeenCalled();
        expect(topBrandConfigModel.updateOne).not.toHaveBeenCalled();
      },
    );

    // #5125: Create Brand used to copy the typed member rate into `commissions`,
    // the partner rate the member-rate rule reads. A 5% member rate then read
    // as a 5% partner rate, a limit of 3.5% after the 30% fee, and every new
    // brand was flagged above it. Create Brand knows no partner rate, so it
    // stores none, as the paste attaches already do. Members still see 5%.
    it.each([
      ['legacy', 'legacy'],
      ['category-integrity', 'enforced'],
    ])(
      'createAdminOffer > given a 5 percent member rate on the %s path > then stores no partner rate and is not flagged above the limit (#5125)',
      async (_label, path) => {
        categoryIntegrity.withNormalWrite.mockImplementation(
          ({ legacy, enforced }) => (path === 'legacy' ? legacy() : enforced()),
        );

        await service.createAdminOffer({
          brand_name: 'Manual Five',
          affiliate_tracking_link: 'https://track.example/manual-five',
          commission_store: '5',
        });

        const written = offerModel.create.mock.calls[0][0];
        const doc = path === 'legacy' ? written : written[0];

        const check = memberRateCheck(doc, 30);
        expect(check.above_partner).toBe(false);
        // No partner rate to compare with: unchecked, not "ok" and not above.
        expect(check.status).toBe('not_checkable');
        expect(check.has_member_rate).toBe(true);
        expect(check.percent_ceiling).toBeNull();
        expect(check.findings).toEqual([
          expect.objectContaining({
            field: 'commission_store',
            member: '5%',
            ceiling: null,
          }),
        ]);
        // What members see is unchanged: the member rate, never a partner rate.
        expect(memberCashbackRate(doc)).toBe('5%');
        expect(doc).toEqual(
          expect.objectContaining({
            source: 'manual',
            commission_store: 5,
            commissions: [],
          }),
        );
      },
    );

    it.each([
      ['legacy', 'legacy'],
      ['category-integrity', 'enforced'],
    ])(
      'createAdminOffer > given no member rate on the %s path > then stores no partner rate either (#5125)',
      async (_label, path) => {
        categoryIntegrity.withNormalWrite.mockImplementation(
          ({ legacy, enforced }) => (path === 'legacy' ? legacy() : enforced()),
        );

        await service.createAdminOffer({
          brand_name: 'Manual Unset',
          affiliate_tracking_link: 'https://track.example/manual-unset',
        });

        const written = offerModel.create.mock.calls[0][0];
        const doc = path === 'legacy' ? written : written[0];
        expect(doc).toEqual(expect.objectContaining({ commissions: [] }));
      },
    );

    // #2837 slice 1: a negative Max cap is refused before anything is written.
    it.each([['-5'], [' -0.5 '], [-5]])(
      'createAdminOffer > given a negative max_cap %j > then rejects before persistence',
      async (maxCap) => {
        const failure = await service
          .createAdminOffer({
            brand_name: 'Orbit Airways',
            affiliate_tracking_link: 'https://track.example/orbit',
            policy_category_id: '507f1f77bcf86cd799439011',
            max_cap: maxCap,
          } as never)
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(BadRequestException);
        expect(failure).toMatchObject({
          message: 'Max cap cannot be negative',
        });
        expect(offerModel.create).not.toHaveBeenCalled();
      },
    );

    it('createAdminOffer > given a negative max_cap with a logo > then rejects before upload or persistence', async () => {
      const failure = await service
        .createAdminOffer(
          {
            brand_name: 'Orbit Airways',
            affiliate_tracking_link: 'https://track.example/orbit',
            policy_category_id: '507f1f77bcf86cd799439011',
            max_cap: '-5',
          },
          {
            logo_desktop: [{ originalname: 'logo.png' } as Express.Multer.File],
          },
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(storedMediaService.upload).not.toHaveBeenCalled();
      expect(policyMediaWrite.executeWithTx).not.toHaveBeenCalled();
      expect(offerModel.create).not.toHaveBeenCalled();
    });

    it.each([
      ['', null],
      ['0', 0],
    ])(
      'createAdminOffer > given max_cap %j > then creates with max_cap %j',
      async (maxCap, stored) => {
        await service.createAdminOffer({
          brand_name: 'Orbit Airways',
          affiliate_tracking_link: 'https://track.example/orbit',
          policy_category_id: '507f1f77bcf86cd799439011',
          max_cap: maxCap,
        });

        expect(offerModel.create.mock.calls[0][0][0]).toEqual(
          expect.objectContaining({ max_cap: stored }),
        );
      },
    );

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

    it.each([
      ['an AccessTrade redirect host', 'https://atth.me/abc123'],
      ['an AccessTrade regional host', 'https://click.accesstrade.in.th/x'],
    ])(
      'createAdminOffer > given %s (#3808) > then refuses it as untaggable before any write',
      async (_label, trackingLink) => {
        await expect(
          service.createAdminOffer({
            brand_name: 'Untaggable Brand',
            affiliate_tracking_link: trackingLink,
            policy_category_id: '507f1f77bcf86cd799439011',
          }),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
        expect(offerModel.create).not.toHaveBeenCalled();
      },
    );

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
      expect(policyMediaWrite.executeWithTx).toHaveBeenCalledTimes(1);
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

      const [first, replay] = policyMediaWrite.executeWithTx.mock.calls.map(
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
      policyMediaWrite.executeWithTx.mockImplementation(async (input) => {
        if (committed) {
          expect(String(input.ownerId)).toBe(committed.ownerId);
          if (input.payloadHash !== committed.payloadHash) {
            throw new ConflictException(
              'request_key was already used for another media payload',
            );
          }
          return committed.offer;
        }
        const offer = await categoryIntegrity.withIntegrityMutationWithTx(
          (tx: TransactionToken) => input.commit({}, tx),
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
      expect(policyMediaWrite.executeWithTx).toHaveBeenCalledTimes(2);
      const [first, replay] = policyMediaWrite.executeWithTx.mock.calls.map(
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
      expect(policyMediaWrite.executeWithTx).toHaveBeenCalledTimes(3);
    });

    it('createAdminOffer > reused request key with changed terms > keeps the owner identity but conflicts on payload', async () => {
      const requestKey = 'offer-create:admin-conflict-0001';
      const file = { originalname: 'logo.png' } as Express.Multer.File;
      let firstIdentity: { ownerId: string; payloadHash: string } | undefined;
      policyMediaWrite.executeWithTx.mockImplementation(async (input) => {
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

    // #6463 Part 16: what the service hands the create port, pinned where CI
    // runs. The real adapter runs over the offer stand-in, so the token each
    // fenced create carries shows as the session of its `create` call: the
    // integrity stand-in's session, which each run's token names.
    describe('on the create port (#6463 Part 16)', () => {
      const LOGO_URL = 'https://media.example/brands/p16-unit-logo.png';
      const body = (extra: Record<string, unknown> = {}) => ({
        brand_name: 'Port Brand',
        affiliate_tracking_link: 'https://track.example/port',
        ...extra,
      });

      it('with no upload and no request key: one run assigns the category, touches each payload URL once and creates the offer, all on its token', async () => {
        const created = await service.createAdminOffer(
          body({ logo: LOGO_URL }),
        );

        expect(created).toEqual({ _id: 'created-offer' });
        expect(
          categoryIntegrity.withIntegrityMutationWithTx,
        ).toHaveBeenCalledTimes(1);
        expect(policyMediaWrite.executeWithTx).not.toHaveBeenCalled();
        expect(integrityTokens).toHaveLength(1);
        const [tx] = integrityTokens;
        expect(
          categoryIntegrity.policyCategoryAssignment,
        ).toHaveBeenCalledTimes(1);
        const [categoryId, rawCategory, assignedIn] =
          categoryIntegrity.policyCategoryAssignment.mock.calls[0];
        expect([categoryId, rawCategory]).toEqual(['', 'Shopping']);
        expect(assignedIn).toBe(tx);
        // Four logo fields hold one URL: one touch, on the run's token.
        expect(policyMediaRegistry.touchAttach).toHaveBeenCalledTimes(1);
        expect(policyMediaRegistry.touchAttach.mock.calls[0][0]).toBe(LOGO_URL);
        expect(policyMediaRegistry.touchAttach.mock.calls[0][1]).toBe(tx);
        expect(offerModel.create).toHaveBeenCalledTimes(1);
        const [docs, options] = offerModel.create.mock.calls[0];
        expect(docs).toHaveLength(1);
        expect(docs[0]).toEqual(
          expect.objectContaining({
            logo: LOGO_URL,
            logo_desktop: LOGO_URL,
            logo_mobile: LOGO_URL,
            logo_circle: LOGO_URL,
            banner: '',
            categories_normalized: 'shopping',
          }),
        );
        expect(Object.keys(options)).toEqual(['session']);
        expect(options.session).toBe(integritySession);
      });

      it('with a request key and no upload: the durable media write, whose commit assigns, touches and creates on its token', async () => {
        await service.createAdminOffer(
          body({ request_key: 'offer-p16-unit-key', logo: LOGO_URL }),
        );

        expect(policyMediaWrite.executeWithTx).toHaveBeenCalledTimes(1);
        const [input] = policyMediaWrite.executeWithTx.mock.calls[0];
        expect(input).toEqual(
          expect.objectContaining({
            requestKey: 'offer-p16-unit-key',
            ownerType: 'offer',
            operation: 'offer-create',
            uploads: [],
          }),
        );
        const [tx] = integrityTokens;
        expect(
          categoryIntegrity.policyCategoryAssignment.mock.calls[0][2],
        ).toBe(tx);
        expect(policyMediaRegistry.touchAttach.mock.calls).toHaveLength(1);
        expect(policyMediaRegistry.touchAttach.mock.calls[0][1]).toBe(tx);
        const [docs, options] = offerModel.create.mock.calls[0];
        expect(String(docs[0]._id)).toBe(String(input.ownerId));
        expect(options.session).toBe(integritySession);
      });

      it.each([
        ['blank', '   '],
        ['not text', 7],
      ])(
        'a request key that is %s is no request key: the run without the media write',
        async (_label, requestKey) => {
          await service.createAdminOffer(body({ request_key: requestKey }));

          expect(policyMediaWrite.executeWithTx).not.toHaveBeenCalled();
          expect(
            categoryIntegrity.withIntegrityMutationWithTx,
          ).toHaveBeenCalledTimes(1);
          expect(offerModel.create).toHaveBeenCalledTimes(1);
        },
      );

      it('a blank request key with an upload takes the durable media write under a request key made for the minted owner', async () => {
        await service.createAdminOffer(body({ request_key: '   ' }), {
          logo_desktop: [{ originalname: 'logo.png' } as Express.Multer.File],
        });

        expect(policyMediaWrite.executeWithTx).toHaveBeenCalledTimes(1);
        const [input] = policyMediaWrite.executeWithTx.mock.calls[0];
        expect(input.requestKey).toMatch(
          new RegExp(
            `^offer-create:${String(input.ownerId)}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`,
          ),
        );
      });

      it('a padded request key is used trimmed', async () => {
        await service.createAdminOffer(
          body({ request_key: '  offer-p16-unit-padded  ' }),
        );
        await service.createAdminOffer(
          body({ request_key: 'offer-p16-unit-padded' }),
        );

        const [padded, trimmed] = policyMediaWrite.executeWithTx.mock.calls.map(
          ([input]) => input,
        );
        expect(padded.requestKey).toBe('offer-p16-unit-padded');
        expect(String(padded.ownerId)).toBe(String(trimmed.ownerId));
        expect(padded.payloadHash).toBe(trimmed.payloadHash);
      });

      it('an upload with no request key takes the durable media write, under a request key made for the minted owner', async () => {
        await service.createAdminOffer(body(), {
          logo_desktop: [{ originalname: 'logo.png' } as Express.Multer.File],
        });

        expect(policyMediaWrite.executeWithTx).toHaveBeenCalledTimes(1);
        const [input] = policyMediaWrite.executeWithTx.mock.calls[0];
        expect(input.requestKey).toMatch(
          new RegExp(
            `^offer-create:${String(input.ownerId)}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`,
          ),
        );
        expect(input.uploads).toEqual([
          expect.objectContaining({ role: 'logo' }),
        ]);
        expect(offerModel.create).toHaveBeenCalledTimes(1);
      });

      it('a banner upload alone fills the banner fields from its asset and keeps the logo fields from the request', async () => {
        storedMediaService.upload.mockResolvedValueOnce('stored-banner');

        await service.createAdminOffer(body({ logo: LOGO_URL }), {
          banner: [{ originalname: 'banner.png' } as Express.Multer.File],
        });

        const [doc] = offerModel.create.mock.calls[0][0];
        expect(doc).toEqual(
          expect.objectContaining({
            logo: LOGO_URL,
            logo_desktop: LOGO_URL,
            banner: 'stored-banner',
            banner_mobile: 'stored-banner',
            banner_asset: { url: 'stored-banner' },
          }),
        );
        expect(doc).not.toHaveProperty('logo_asset');
        expect(
          policyMediaRegistry.touchAttach.mock.calls.map(([url]) => url),
        ).toEqual([LOGO_URL, 'stored-banner']);
      });

      it('a logo upload alone fills the logo fields from its asset and stores no banner asset', async () => {
        storedMediaService.upload.mockResolvedValueOnce('stored-logo');

        await service.createAdminOffer(body(), {
          logo_desktop: [{ originalname: 'logo.png' } as Express.Multer.File],
        });

        const [doc] = offerModel.create.mock.calls[0][0];
        expect(doc).toEqual(
          expect.objectContaining({
            logo: 'stored-logo',
            logo_desktop: 'stored-logo',
            logo_mobile: 'stored-logo',
            logo_circle: 'stored-logo',
            logo_asset: { url: 'stored-logo' },
            banner: '',
            banner_mobile: '',
          }),
        );
        expect(doc).not.toHaveProperty('banner_asset');
        expect(
          policyMediaRegistry.touchAttach.mock.calls.map(([url]) => url),
        ).toEqual(['stored-logo']);
      });

      it('the owner read goes through the port: the owner id, read hydrated from the primary', async () => {
        await service.createAdminOffer(
          body({ request_key: 'offer-p16-unit-owner' }),
        );
        const [input] = policyMediaWrite.executeWithTx.mock.calls[0];
        const read = jest.fn().mockReturnValue({
          exec: jest
            .fn()
            .mockResolvedValue(
              createdDocument({ _id: input.ownerId, offer_name: 'Owner' }),
            ),
        });
        offerModel.findById.mockReturnValue({ read });

        await expect(input.readCommittedOwner()).resolves.toEqual({
          _id: input.ownerId,
          offer_name: 'Owner',
        });
        expect(offerModel.findById).toHaveBeenCalledTimes(1);
        const [id] = offerModel.findById.mock.calls[0];
        expect(id).toBeInstanceOf(Types.ObjectId);
        expect(String(id)).toBe(String(input.ownerId));
        expect(read).toHaveBeenCalledWith('primary');
      });

      it('the owner read answers null when no offer has the id', async () => {
        await service.createAdminOffer(
          body({ request_key: 'offer-p16-unit-missing' }),
        );
        const [input] = policyMediaWrite.executeWithTx.mock.calls[0];
        offerModel.findById.mockReturnValue({
          read: () => ({ exec: jest.fn().mockResolvedValue(null) }),
        });

        await expect(input.readCommittedOwner()).resolves.toBeNull();
      });

      // The checks before any read, upload or write, each alone (#6463 Part
      // 16's gate table): each refuses, and nothing is created or uploaded.
      it.each([['provider_offer_id'], ['provider_merchant_id']])(
        'a provider identity field alone (%s) is refused with 400 before any write',
        async (field) => {
          await expect(
            service.createAdminOffer(body({ [field]: '4648' }), {
              logo_desktop: [
                { originalname: 'logo.png' } as Express.Multer.File,
              ],
            }),
          ).rejects.toMatchObject({
            status: 400,
            message:
              'Provider identity must be configured through the reviewed manual-offer binding command',
          });
          expect(storedMediaService.upload).not.toHaveBeenCalled();
          expect(offerModel.create).not.toHaveBeenCalled();
        },
      );

      it('a missing brand name is refused with 400 before any write', async () => {
        await expect(
          service.createAdminOffer({
            affiliate_tracking_link: 'https://track.example/no-brand',
          }),
        ).rejects.toMatchObject({
          status: 400,
          message: 'brand_name is required',
        });
        expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
        expect(offerModel.create).not.toHaveBeenCalled();
      });

      it('a policy category the readiness check refuses stops the create before any upload or write', async () => {
        const refused = new BadRequestException(
          'policy_category_id is invalid',
        );
        categoryIntegrity.assertPolicyCategoryAssignmentReady.mockRejectedValueOnce(
          refused,
        );

        await expect(
          service.createAdminOffer(
            body({
              request_key: 'offer-p16-unit-category',
              policy_category_id: 'not-an-object-id',
            }),
            {
              logo_desktop: [
                { originalname: 'logo.png' } as Express.Multer.File,
              ],
            },
          ),
        ).rejects.toBe(refused);
        expect(
          categoryIntegrity.assertPolicyCategoryAssignmentReady,
        ).toHaveBeenCalledWith('not-an-object-id');
        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(policyMediaWrite.executeWithTx).not.toHaveBeenCalled();
        expect(offerModel.create).not.toHaveBeenCalled();
      });

      it('a missing tracking link is refused with its own message, before the link check', async () => {
        await expect(
          service.createAdminOffer({ brand_name: 'No Link Brand' }),
        ).rejects.toMatchObject({
          status: 400,
          message: 'affiliate_tracking_link is required',
        });
        expect(offerModel.create).not.toHaveBeenCalled();
      });

      it('a country admin creating outside their countries is refused with 403 before any write', async () => {
        const failure = await service
          .createAdminOffer(
            body({ countries: 'Vietnam' }),
            {
              logo_desktop: [
                { originalname: 'logo.png' } as Express.Multer.File,
              ],
            },
            {
              scope: { kind: 'country', countryCodes: ['TH'] },
              countrySet: ['TH'],
            } as never,
          )
          .catch((error: unknown) => error);

        expect(failure).toMatchObject({ status: 403 });
        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
        expect(offerModel.create).not.toHaveBeenCalled();
      });

      it('the legacy create keeps the request logo text when no logo is uploaded, and uploads nothing', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );

        await service.createAdminOffer(body({ logo: LOGO_URL }));

        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(offerModel.create.mock.calls[0]).toEqual([
          expect.objectContaining({
            logo: LOGO_URL,
            logo_desktop: '',
            logo_mobile: '',
            logo_circle: '',
            banner: '',
            banner_mobile: '',
          }),
        ]);
      });

      it.each([
        ['custom', 'custom'],
        ['an id', '507f1f77bcf86cd799439011'],
        ['not an id', undefined],
      ])(
        'the legacy create stores a policy category that is %s as such',
        async (_label, stored) => {
          categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
            legacy(),
          );

          await service.createAdminOffer(
            body({
              policy_category_id:
                stored === undefined ? 'not-an-object-id' : stored,
            }),
          );

          const [doc] = offerModel.create.mock.calls[0];
          expect(doc.policy_category_id).toBe(stored);
        },
      );

      it.each([
        ['the run without the media write', {}],
        ['the durable media write', { request_key: 'offer-p16-unit-dup' }],
      ])(
        "a store duplicate that ends %s reaches the caller as the store's own error; any other error as it came",
        async (_label, extra) => {
          const storeError = Object.assign(
            new Error('E11000 duplicate key error'),
            { code: 11000 },
          );
          categoryIntegrity.withIntegrityMutationWithTx.mockRejectedValueOnce(
            new DuplicateKeyError(undefined, { cause: storeError }),
          );
          await expect(service.createAdminOffer(body(extra))).rejects.toBe(
            storeError,
          );

          const other = new Error('the store is down');
          categoryIntegrity.withIntegrityMutationWithTx.mockRejectedValueOnce(
            other,
          );
          await expect(service.createAdminOffer(body(extra))).rejects.toBe(
            other,
          );
        },
      );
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
      // The port hands the rows out with hex-string ids (#6463 Part 9): the
      // JSON the route sends is the same as with ObjectIds.
      expect(result).toEqual([
        expect.objectContaining({
          _id: offerA.toHexString(),
          extra_point: 50,
          quest_task_sort_order: 0,
          quest_task_wording: 'Make an order on A',
        }),
        expect.objectContaining({
          _id: offerB.toHexString(),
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

      expect(query.select).toHaveBeenCalledWith(PUBLIC_OFFER_LIST_SELECT);
      expect(PUBLIC_OFFER_LIST_SELECT.split(/\s+/)).not.toContain(
        'competitor_rates',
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

    it('getOfferExtraPoint > given a request > then it reads the live GoGoQuest at the time of the request, the latest start first (#6463 Part 18)', async () => {
      questModel.findOne.mockReturnValue(makeQuery(null));

      const before = Date.now();
      await service.getOfferExtraPoint();
      const after = Date.now();

      expect(questModel.findOne).toHaveBeenCalledTimes(1);
      const [filter] = questModel.findOne.mock.calls[0];
      // The start bound is the time the catalogue port was asked at.
      const at = filter.$and[0].$or[2].start_date.$lte;
      expect(at).toBeInstanceOf(Date);
      expect(at.getTime()).toBeGreaterThanOrEqual(before);
      expect(at.getTime()).toBeLessThanOrEqual(after);
      expect(filter).toEqual(activeQuestFilter(at, { questType: 'ggq' }));
      const query = questModel.findOne.mock.results[0].value;
      expect(query.sort).toHaveBeenCalledWith({ start_date: -1, _id: -1 });
      expect(query.lean).toHaveBeenCalledTimes(1);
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
          _id: offer.toHexString(),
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
      userRead.existsById.mockResolvedValue(false);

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
      userRead.existsById.mockResolvedValue(true);
      deeplinkModel.find.mockReturnValue(
        makeQuery([{ offer_id: 7, user_id: userId }]),
      );
      offerModel.find.mockReturnValue(
        makeQuery([{ offer_id: 7, offer_name: 'Shopee', source: 'involve' }]),
      );

      const result = await service.findMyOffer(userId.toHexString(), {
        page: 1,
        limit: 10,
      });

      // The links port answers plain rows, its ids as hex (#6463 Part 18):
      // the same JSON as the stored ObjectId.
      expect(result).toEqual([
        {
          offer_id: 7,
          user_id: userId.toHexString(),
          offer_name: 'Shopee',
          share_restricted: false,
        },
      ]);
    });

    /*
     * #3130 — the profile's My offers screen shows each link and lets the
     * member copy it. An Xtra click row stores the shop's shared pre-minted
     * link WITHOUT the member tag (registerXtraClick adds the tag only to its
     * own response), so it must never be served as stored.
     */
    it('findMyOffer > given an Xtra click row storing the untagged shop link > then the link carries the member tag', async () => {
      const userId = new Types.ObjectId();
      userRead.existsById.mockResolvedValue(true);
      deeplinkModel.find.mockReturnValue(
        makeQuery([
          {
            offer_id: 7,
            merchant_id: 70,
            user_id: userId,
            source: 'involve_xtra_click',
            deeplink: 'https://invl.me/xtra-shop?shop=2422275',
          },
          {
            offer_id: 9,
            merchant_id: 90,
            user_id: userId,
            source: 'involve',
            deeplink: 'https://invl.me/minted-for-member',
          },
        ]),
      );
      offerModel.find.mockReturnValue(makeQuery([]));

      const result = await service.findMyOffer(userId.toHexString(), {
        page: 1,
        limit: 10,
      });

      const xtra = new URL(String(result[0].deeplink));
      expect(`${xtra.origin}${xtra.pathname}`).toBe(
        'https://invl.me/xtra-shop',
      );
      expect(xtra.searchParams.get('shop')).toBe('2422275');
      expect(xtra.searchParams.get('aff_sub')).toBe(
        `user_id:${userId.toHexString()}`,
      );
      // A minted row is already the provider's member-tagged link.
      expect(result[1].deeplink).toBe('https://invl.me/minted-for-member');
    });

    it('findMyOffer > given an Xtra click row whose stored link is not a safe URL > then the row carries no link', async () => {
      const userId = new Types.ObjectId();
      userRead.existsById.mockResolvedValue(true);
      deeplinkModel.find.mockReturnValue(
        makeQuery([
          {
            offer_id: 7,
            merchant_id: 70,
            user_id: userId,
            source: 'involve_xtra_click',
            deeplink: 'javascript:alert(1)',
          },
        ]),
      );
      offerModel.find.mockReturnValue(makeQuery([]));

      const [row] = await service.findMyOffer(userId.toHexString(), {
        page: 1,
        limit: 10,
      });

      expect(row).toMatchObject({ offer_id: 7, source: 'involve_xtra_click' });
      expect(row).not.toHaveProperty('deeplink');
    });

    /*
     * #3111 — AccessTrade links minted through its quicklink (the old general
     * Shop Now mint) carry no member tag, and those rows are still stored. A
     * row minted as a custom creative carries the member's uid and always
     * stores its landing page; a row without one is the untagged quicklink and
     * must not be served for the member to copy.
     */
    it('findMyOffer > given an AccessTrade quicklink row with no landing page > then the untagged link is left out', async () => {
      const userId = new Types.ObjectId();
      userRead.existsById.mockResolvedValue(true);
      deeplinkModel.find.mockReturnValue(
        makeQuery([
          {
            offer_id: 520,
            merchant_id: 520,
            user_id: userId,
            source: 'accesstrade',
            deeplink: 'https://atth.me/untagged-quicklink',
          },
          {
            offer_id: 520,
            merchant_id: 520,
            user_id: userId,
            source: 'accesstrade',
            destination_url: 'https://lazada.co.th/',
            deeplink: 'https://atth.me/tagged-creative',
          },
        ]),
      );
      offerModel.find.mockReturnValue(makeQuery([]));

      const [quicklink, creative] = await service.findMyOffer(
        userId.toHexString(),
        { page: 1, limit: 10 },
      );

      expect(quicklink).toMatchObject({ offer_id: 520, source: 'accesstrade' });
      expect(quicklink).not.toHaveProperty('deeplink');
      expect(creative.deeplink).toBe('https://atth.me/tagged-creative');
    });

    /*
     * #4938 (founder decision D12): Shopee TH's terms forbid sharing its links
     * in chat apps. A Shopee TH row is marked so the app hides Copy, and its
     * link is left out so no app version can copy it.
     */
    it('findMyOffer > given an Involve Shopee TH row (offer 5031) > then it is marked share_restricted and its link is left out', async () => {
      const userId = new Types.ObjectId();
      userRead.existsById.mockResolvedValue(true);
      deeplinkModel.find.mockReturnValue(
        makeQuery([
          {
            offer_id: 5031,
            merchant_id: 103877,
            user_id: userId,
            source: 'involve',
            deeplink: 'https://invl.me/shopee-th-member',
          },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          { offer_id: 5031, offer_name: 'Shopee TH', source: 'involve' },
        ]),
      );

      const [row] = await service.findMyOffer(userId.toHexString(), {
        page: 1,
        limit: 10,
      });

      expect(row).toMatchObject({
        offer_id: 5031,
        offer_name: 'Shopee TH',
        share_restricted: true,
      });
      expect(row).not.toHaveProperty('deeplink');
    });

    it.each([
      [
        'a row with no source on merchant 103877',
        { offer_id: 6000, merchant_id: 103877 },
      ],
      [
        'an Xtra click row on the Shopee TH programme',
        {
          offer_id: 5031,
          merchant_id: 103877,
          source: 'involve_xtra_click',
          deeplink: 'https://invl.me/xtra-shop?shop=1',
        },
      ],
      [
        'an AccessTrade row whose page is on shopee.co.th',
        {
          offer_id: 520,
          merchant_id: 520,
          source: 'accesstrade',
          destination_url: 'https://shopee.co.th/flash_sale',
          deeplink: 'https://atth.me/tagged-creative',
        },
      ],
      [
        'a row whose page is a Shopee TH share link',
        {
          offer_id: 7,
          merchant_id: 70,
          source: 'involve',
          destination_url: 'https://s.shopee.co.th/abc',
        },
      ],
      [
        'a GoGoTrack row on the Shopee TH KOL programme (offer 5030)',
        { offer_id: 5030, merchant_id: 103876, source: 'involve' },
      ],
      [
        'a row with no source on merchant 103876 alone',
        { offer_id: 6001, merchant_id: 103876 },
      ],
      [
        'offer 5030 alone on Involve',
        { offer_id: 5030, merchant_id: 1, source: 'involve' },
      ],
      [
        'offer 5031 alone, with a null source',
        { offer_id: 5031, merchant_id: 1, source: null },
      ],
      [
        'a page on shopee.co.th written with a trailing dot',
        {
          offer_id: 11,
          merchant_id: 110,
          source: 'accesstrade',
          destination_url: 'https://shopee.co.th./flash_sale',
        },
      ],
    ])(
      'findMyOffer > given %s > then it is marked and carries no link',
      async (_label, stored) => {
        const userId = new Types.ObjectId();
        userRead.existsById.mockResolvedValue(true);
        deeplinkModel.find.mockReturnValue(
          makeQuery([
            {
              user_id: userId,
              deeplink: 'https://invl.me/member-link',
              ...stored,
            },
          ]),
        );
        offerModel.find.mockReturnValue(makeQuery([]));

        const [row] = await service.findMyOffer(userId.toHexString(), {
          page: 1,
          limit: 10,
        });

        expect(row.share_restricted).toBe(true);
        expect(row).not.toHaveProperty('deeplink');
      },
    );

    it.each([
      [
        'a Lazada row',
        {
          offer_id: 9,
          merchant_id: 90,
          source: 'involve',
          destination_url: 'https://www.lazada.co.th/products/x.html',
        },
      ],
      [
        'offer id 5031 on another network',
        { offer_id: 5031, merchant_id: 103877, source: 'optimise' },
      ],
      [
        'a Shopee row in another market',
        {
          offer_id: 8,
          merchant_id: 80,
          source: 'involve',
          destination_url: 'https://shopee.sg/flash_sale',
        },
      ],
      [
        'a look-alike host ending in shopee.co.th',
        {
          offer_id: 12,
          merchant_id: 120,
          source: 'involve',
          destination_url: 'https://notshopee.co.th/x',
        },
      ],
      [
        'a host that only starts with shopee.co.th',
        {
          offer_id: 13,
          merchant_id: 130,
          source: 'involve',
          destination_url: 'https://shopee.co.th.example.com/x',
        },
      ],
      [
        'offer id 5030 on another network',
        { offer_id: 5030, merchant_id: 103876, source: 'optimise' },
      ],
    ])(
      'findMyOffer > given %s > then share_restricted is false and the link is served',
      async (_label, stored) => {
        const userId = new Types.ObjectId();
        userRead.existsById.mockResolvedValue(true);
        deeplinkModel.find.mockReturnValue(
          makeQuery([
            {
              user_id: userId,
              deeplink: 'https://invl.me/member-link',
              ...stored,
            },
          ]),
        );
        offerModel.find.mockReturnValue(makeQuery([]));

        const [row] = await service.findMyOffer(userId.toHexString(), {
          page: 1,
          limit: 10,
        });

        expect(row.share_restricted).toBe(false);
        expect(row.deeplink).toBe('https://invl.me/member-link');
      },
    );

    it('findMyOffer > given many links > then one offer query serves the page, not one per link', async () => {
      const userId = new Types.ObjectId();
      userRead.existsById.mockResolvedValue(true);
      deeplinkModel.find.mockReturnValue(
        makeQuery([
          { offer_id: 7, user_id: userId },
          { offer_id: 7, user_id: userId },
          { offer_id: 9, user_id: userId },
        ]),
      );
      const offerQuery = makeQuery([
        { offer_id: 7, offer_name: 'Shopee', source: 'involve' },
        { offer_id: 9, offer_name: 'Lazada', source: 'involve' },
      ]);
      offerModel.find.mockReturnValue(offerQuery);

      const result = await service.findMyOffer(userId.toHexString(), {
        page: 1,
        limit: 10,
      });

      expect(offerModel.find).toHaveBeenCalledTimes(1);
      expect(offerModel.find).toHaveBeenCalledWith({
        offer_id: { $in: [7, 9] },
      });
      expect(offerQuery.select).toHaveBeenCalledWith(
        'offer_id offer_name source',
      );
      expect(offerQuery.lean).toHaveBeenCalledTimes(1);
      expect(offerModel.findOne).not.toHaveBeenCalled();
      expect(result.map((row: any) => row.offer_name)).toEqual([
        'Shopee',
        'Shopee',
        'Lazada',
      ]);
    });

    it("findMyOffer > given the same offer_id on two networks > then each link gets its own network's name", async () => {
      const userId = new Types.ObjectId();
      userRead.existsById.mockResolvedValue(true);
      deeplinkModel.find.mockReturnValue(
        makeQuery([
          { offer_id: 7, source: 'optimise', user_id: userId },
          { offer_id: 7, user_id: userId },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeQuery([
          { offer_id: 7, offer_name: 'Involve Seven', source: 'involve' },
          { offer_id: 7, offer_name: 'Optimise Seven', source: 'optimise' },
        ]),
      );

      const result = await service.findMyOffer(userId.toHexString(), {
        page: 1,
        limit: 10,
      });

      expect(result.map((row: any) => row.offer_name)).toEqual([
        'Optimise Seven',
        'Involve Seven',
      ]);
    });

    it('findMyOffer > given offers returned in a different order > then rows keep deeplink order and shape, and an unknown offer keeps an undefined offer_name', async () => {
      const userId = new Types.ObjectId();
      userRead.existsById.mockResolvedValue(true);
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

      // The links port answers plain rows, its ids as hex (#6463 Part 18):
      // the same JSON as the stored ObjectId.
      const asHex = { user_id: userId.toHexString() };
      expect(result).toEqual([
        { ...rows[0], ...asHex, offer_name: 'Shopee', share_restricted: false },
        {
          ...rows[1],
          ...asHex,
          offer_name: undefined,
          share_restricted: false,
        },
        { ...rows[2], ...asHex, offer_name: 'Lazada', share_restricted: false },
      ]);
      // Same keys as the per-row version: offer_name is present even when no
      // offer matched, so the serialized JSON is unchanged.
      expect(Object.keys(result[1])).toEqual([
        '_id',
        'offer_id',
        'user_id',
        'deeplink',
        'offer_name',
        'share_restricted',
      ]);
    });

    it.each([
      [{ page: 1, limit: 0 }, 0, 10],
      [{ page: 1, limit: 5000 }, 0, 50],
      [{ page: 3, limit: 20 }, 40, 20],
      [{ page: 0, limit: 10 }, 0, 10],
    ])(
      'findMyOffer > given %j > then the deeplink query skips %i and is limited to %i',
      async (payload, skip, limit) => {
        const userId = new Types.ObjectId();
        userRead.existsById.mockResolvedValue(true);
        const linkQuery = makeQuery([]);
        deeplinkModel.find.mockReturnValue(linkQuery);

        await service.findMyOffer(userId.toHexString(), payload);

        expect(linkQuery.skip).toHaveBeenCalledWith(skip);
        expect(linkQuery.limit).toHaveBeenCalledWith(limit);
        expect(offerModel.find).not.toHaveBeenCalled();
      },
    );

    it('findMyOffer > given paging > then deeplinks are sorted newest first by _id before skip/limit', async () => {
      const userId = new Types.ObjectId();
      userRead.existsById.mockResolvedValue(true);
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
      userRead.existsById.mockResolvedValue(true);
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
      const saved = { toObject: () => ({ _id: new Types.ObjectId(idOffer) }) };
      const save = jest.fn().mockResolvedValue(saved);
      // The favorites adapter does `new FavoriteOffer({...})` then `.save()`.
      const ctor: any = jest.fn().mockImplementation(() => ({ save }));
      ctor.findOne = favoriteOfferModel.findOne;
      ctor.deleteOne = favoriteOfferModel.deleteOne;
      (service as any).favorites = new MongoOfferFavoriteAdapter(
        ctor,
        offerModel,
      );

      const result = await service.favoriteOfferByUser(idUser, idOffer);

      expect(save).toHaveBeenCalledTimes(1);
      expect(ctor.deleteOne).not.toHaveBeenCalled();
      // The row leaves the port as a plain object with a hex-string id.
      expect(result).toEqual({ _id: idOffer });
    });
  });

  describe('updateCoupon', () => {
    const couponActor = { id: 'admin-1', label: 'Ops' };
    /** #3960: every coupon save names its admin. */
    const saveCoupon = (body: any) =>
      service.updateCoupon(body, undefined, couponActor);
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
          saveCoupon({ ...baseBody(), [field]: value }),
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

      await saveCoupon(body);

      const created = couponModel.create.mock.calls[0][0][0];
      expect(created.discount).toBe(15);
      expect(created.quantity).toBe(100);
      expect(typeof created.discount).toBe('number');
    });

    it('updateCoupon > given a missing discount > then it defaults to 0 (never NaN)', async () => {
      const body = { ...baseBody() };

      await saveCoupon(body);

      const created = couponModel.create.mock.calls[0][0][0];
      expect(created.discount).toBe(0);
      expect(created.quantity).toBe(0);
    });

    it('updateCoupon > given the string "true" for disabled > then it becomes a real boolean', async () => {
      const enabled = await saveCoupon({
        ...baseBody(),
        disabled: 'false',
      });
      void enabled;
      const created1 = couponModel.create.mock.calls[0][0][0];
      expect(created1.disabled).toBe(false);

      couponModel.create.mockClear();
      await saveCoupon({ ...baseBody(), disabled: 'true' });
      const created2 = couponModel.create.mock.calls[0][0][0];
      expect(created2.disabled).toBe(true);
    });

    // No id => create a new coupon. An id => update in place and never carry a
    // stale `id` field. These are two distinct write paths.
    it('updateCoupon > given no id > then a new coupon is created', async () => {
      await saveCoupon(baseBody());

      expect(couponModel.create).toHaveBeenCalledTimes(1);
      expect(couponModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateCoupon > given actor on create > appends brand_coupon.created', async () => {
      couponModel.create.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          toObject: () => ({
            offer_id: new Types.ObjectId(baseBody().offer_id),
            name: 'TENOFF',
            code: 'TEN',
            discount: 0,
            quantity: 0,
            disabled: false,
          }),
        },
      ]);
      await saveCoupon(baseBody());
      // #3960: in the create's own transaction.
      expect(adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand_coupon.created',
          entity_type: 'brand_coupon',
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedCouponSessions).toEqual([couponSession]);
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it('updateCoupon > given an id > then the existing coupon is updated with returnDocument after', async () => {
      const id = new Types.ObjectId().toHexString();
      await saveCoupon({ ...baseBody(), id });

      expect(couponModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
      expect(couponModel.create).not.toHaveBeenCalled();
      const opts = couponModel.findByIdAndUpdate.mock.calls[0][2];
      expect(opts).toEqual({ returnDocument: 'after', session: couponSession });
    });

    it('updateCoupon > given link and eligibility > then they are persisted on create', async () => {
      await saveCoupon({
        ...baseBody(),
        link: 'https://example.com/promo',
        eligibility: 'all users',
        min_spend: '500',
      });

      const created = couponModel.create.mock.calls[0][0][0];
      expect(created.link).toBe('https://example.com/promo');
      expect(created.eligibility).toBe('all users');
      expect(created.min_spend).toBe('500');
    });

    it('updateCoupon > given customer display settings > then they are persisted', async () => {
      await saveCoupon({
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

      expect(couponModel.create.mock.calls[0][0][0]).toMatchObject({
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

      await saveCoupon({ ...baseBody(), id });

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
      await saveCoupon(baseBody());

      expect(couponModel.create.mock.calls[0][0][0]).toMatchObject({
        one_time_use_enabled: true,
        usage_per_user: 1,
      });
    });

    it('updateCoupon > given explicit edit redemption settings > then persists only the supplied settings', async () => {
      const id = new Types.ObjectId().toHexString();

      await saveCoupon({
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

      await saveCoupon({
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

    it('#3115 > getMissingOrder > given Submitted (pending) > then it returns only claims not yet sent to the partner', async () => {
      // Owner decision 2 Oct 2026 (#3115): the member sees Submitted (filed)
      // and Reviewing (sent to the partner) as two statuses, so each filter
      // returns its own claims.
      const userId = new Types.ObjectId().toHexString();

      await service.getMissingOrder(1, 10, '', userId, {
        status: 'pending',
      });

      expect(missionOrderModel.find.mock.calls[0][0].status).toBe('pending');
    });

    it('#3115 > getMissingOrder > given Reviewing (under_review) > then it returns claims sent to the partner', async () => {
      const userId = new Types.ObjectId().toHexString();

      await service.getMissingOrder(1, 10, '', userId, {
        status: 'under_review',
      });

      expect(missionOrderModel.find.mock.calls[0][0].status).toBe(
        'under_review',
      );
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
          rejectionReasonType: null,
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

    // #3129 (founder decision, 2026-10-21): the Top Brands card shows the
    // member rate only. With no member rate it carries no figure (''), never
    // the partner's rate x 70%.
    it('#3129 getDisplayTopBrands > given an offer with only a partner rate > then its card has no cashback figure', async () => {
      topBrandConfigModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          brands: [
            { offerId: 'offer-partner-only', cashback: '' },
            { offerId: 'offer-rows', cashback: '' },
          ],
        }),
      });
      const offersQuery = makeQuery([
        {
          _id: 'offer-partner-only',
          offer_id: 45,
          offer_name: 'Partner Only',
          commission_store: 0,
          commissions: [{ Commission: '10%' }],
        },
        {
          _id: 'offer-rows',
          offer_id: 46,
          offer_name: 'Member Rows',
          commission_store: 0,
          commissions: [{ Commission: '13.37%' }],
          product_type: [
            {
              name: 'Electronics',
              pay_in: 'cashback',
              commission_info: '4.44',
            },
            { name: 'Fashion', pay_in: 'cashback', commission_info: '6.66' },
          ],
        },
      ]);
      offerModel.find.mockReturnValue(offersQuery);
      brandModel.find.mockReturnValue(makeQuery([]));

      const result = await service.getDisplayTopBrands();

      expect(
        result.dataMobile.map((card: { cashback: string }) => card.cashback),
      ).toEqual(['', '6.66%']);
      const fields = String(offersQuery.select.mock.calls[0][0]).split(/\s+/);
      expect(fields).toEqual(
        expect.arrayContaining(['commission_store', 'product_type']),
      );
      expect(fields).not.toContain('commissions');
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
        toObject: () => ({
          ...captured,
          _id: 'mo-1',
          createdAt: new Date('2026-01-02T03:04:05.000Z'),
        }),
      }));
      const ctor: any = jest.fn().mockImplementation((doc: any) => {
        captured = doc;
        return { save };
      });
      ctor.find = missionOrderModel.find;
      ctor.findOne = missionOrderModel.findOne;
      // The claim is built and saved by the claims port's adapter (#6463 Part
      // 12); the service keeps its own model for the delete guard only.
      (service as any).missingOrders.missionOrderModel = ctor;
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
        rejectionReasonType: null,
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

    it("saveMissingOrder > given the member's tap on the programme > then the claim copies it (#3109)", async () => {
      const { getCaptured } = wireMissionOrderCtor();
      const tapId = new Types.ObjectId();
      const occurredAt = new Date(
        new Date(recentPurchaseDateIso()).getTime() - 3_600_000,
      );
      const tapQuery = makeQuery({
        _id: tapId,
        occurred_at: occurredAt,
        partner: 'involve',
        flow: 'affiliate_tracking_link',
        result: 'success',
        user_id: new Types.ObjectId(userId),
        client_platform: 'android',
        client_version: '1.0.12',
      });
      tapQuery.maxTimeMS = jest.fn().mockReturnValue(tapQuery);
      const findOne = jest.fn().mockReturnValue(tapQuery);
      (service as any).missingOrders.trackingTapModel = {
        ...trackingTapModel,
        findOne,
      };

      const result = await service.saveMissingOrder(userId, payload, []);

      const filter = findOne.mock.calls[0][0];
      expect(filter).toEqual({
        user_id: new Types.ObjectId(userId),
        offer_id: 5031,
        partner: 'involve',
        result: 'success',
        occurred_at: {
          $lt: new Date(
            new Date(recentPurchaseDateIso()).getTime() + 24 * 60 * 60 * 1000,
          ),
        },
      });
      expect(getCaptured()).toMatchObject({
        tap_id: tapId,
        tap_occurred_at: occurredAt,
        tap_partner: 'involve',
        tap_flow: 'affiliate_tracking_link',
        tap_client_platform: 'android',
        tap_client_version: '1.0.12',
      });
      // The member's own answer is unchanged.
      expect(result).not.toHaveProperty('tap_id');
    });

    /**
     * #4336 slice B2, privacy review L-P2: a closed (merged) account's token
     * can still pass the guard for up to 60 s after the merge. Its claim
     * would copy the closed account's contact details onto a row nothing
     * moves, so it is refused with the merged-account 409, before any
     * evidence is stored or any claim written.
     */
    it.each([
      ['an id', new Types.ObjectId()],
      ['a malformed pointer', 'not-an-id'],
    ])(
      'saveMissingOrder > given a merged account (%s) > then 409 MEMBER_ACCOUNT_MERGED and nothing is stored',
      async (_label, pointer) => {
        const { save } = wireMissionOrderCtor();
        userModel.findOne.mockReturnValue(
          makeQuery({
            _id: new Types.ObjectId(userId),
            username: 'Claim Seeker',
            merged_into_user_id: pointer,
          }),
        );

        await expect(
          service.saveMissingOrder(userId, payload, []),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'MEMBER_ACCOUNT_MERGED' },
        });
        expect(save).not.toHaveBeenCalled();
        expect(storedMediaService.upload).not.toHaveBeenCalled();
      },
    );

    it('saveMissingOrder > given an unreadable tap log > then the claim is saved without a tap (#3109)', async () => {
      const { save, getCaptured } = wireMissionOrderCtor();
      (service as any).missingOrders.trackingTapModel = {
        ...trackingTapModel,
        findOne: jest.fn(() => {
          throw new Error('mongo down');
        }),
      };

      await service.saveMissingOrder(userId, payload, []);

      expect(save).toHaveBeenCalledTimes(1);
      expect(getCaptured()).not.toHaveProperty('tap_id');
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

    /*
     * #3115 — filing closes on day 85, five days before Involve's 90-day
     * limit, so the team can still send the last claims to the partner.
     */
    it('#3115 > saveMissingOrder > given a purchase 86 days ago > then refuses it before Involve deadline day 90', async () => {
      const { save } = wireMissionOrderCtor();
      const day86 = new Date(
        Date.now() - 86 * 24 * 60 * 60 * 1000,
      ).toISOString();

      await expect(
        service.saveMissingOrder(
          userId,
          { ...payload, purchaseDate: day86 },
          [],
        ),
      ).rejects.toThrow('Purchase date must be within the last 85 days.');

      expect(offerModel.findById).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });

    it('#3115 > saveMissingOrder > given a purchase 84 days ago > then it is accepted', async () => {
      const { save } = wireMissionOrderCtor();
      const day84 = new Date(
        Date.now() - 84 * 24 * 60 * 60 * 1000,
      ).toISOString();

      await expect(
        service.saveMissingOrder(
          userId,
          { ...payload, purchaseDate: day84 },
          [],
        ),
      ).resolves.toBeDefined();

      expect(save).toHaveBeenCalledTimes(1);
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
     * #5497 — no claim saved from 10 Oct to 4 Nov 2026. The app's date field
     * (web and native) sends the purchase date as DD-MM-YYYY, and the amount
     * as the member typed it. `new Date('30-10-2026')` is Invalid Date, and
     * `new Date('01-10-2026')` is 10 January, so every claim was refused
     * ("must be valid", or "within the last 85 days" for the swapped month).
     * The clock is the production refusal of 30 Oct 2026, 02:24Z (09:24 in
     * Bangkok).
     */
    describe('#5497 the claim exactly as the store apps and the web send it', () => {
      const refusedAt = new Date('2026-10-30T02:24:00.000Z');

      beforeEach(() => {
        jest.useFakeTimers({
          now: refusedAt,
          doNotFake: ['nextTick', 'setImmediate'],
        });
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      async function refusalOf(
        overrides: Partial<typeof payload>,
      ): Promise<string> {
        const error = await service
          .saveMissingOrder(userId, { ...payload, ...overrides }, [])
          .then(
            () => null,
            (caught: unknown) => caught,
          );
        expect(error).toBeInstanceOf(BadRequestException);
        return (error as BadRequestException).message;
      }

      it('#5497 > given a DD-MM-YYYY date and a plain amount > then the claim saves on that calendar day', async () => {
        const { save, getCaptured } = wireMissionOrderCtor();

        await service.saveMissingOrder(
          userId,
          { ...payload, purchaseDate: '28-10-2026', amount: '1250' },
          [],
        );

        expect(save).toHaveBeenCalledTimes(1);
        expect(getCaptured().purchase_date).toEqual(
          new Date('2026-10-28T00:00:00.000Z'),
        );
        expect(getCaptured().order_amount).toBe(1250);
      });

      it('#5497 > given a day of 12 or less (01-10-2026) > then it is 1 October, never 10 January', async () => {
        const { save, getCaptured } = wireMissionOrderCtor();

        await service.saveMissingOrder(
          userId,
          { ...payload, purchaseDate: '01-10-2026' },
          [],
        );

        expect(save).toHaveBeenCalledTimes(1);
        expect(getCaptured().purchase_date).toEqual(
          new Date('2026-10-01T00:00:00.000Z'),
        );
      });

      it.each([
        ['1,250.50', 1250.5],
        ['1,250', 1250],
        ['1250.5', 1250.5],
        [' 399.00 ', 399],
      ])(
        '#5497 > given the amount typed as %p > then the claim saves %p',
        async (typed, expected) => {
          const { save, getCaptured } = wireMissionOrderCtor();

          await service.saveMissingOrder(
            userId,
            { ...payload, purchaseDate: '28-10-2026', amount: typed },
            [],
          );

          expect(save).toHaveBeenCalledTimes(1);
          expect(getCaptured().order_amount).toBe(expected);
        },
      );

      it.each(['06-08-2026', '2026-08-06'])(
        "#5497 > given the earliest day the app's picker offers (%p, day 85 in Bangkok) > then it is accepted",
        async (earliest) => {
          const { save } = wireMissionOrderCtor();

          await service.saveMissingOrder(
            userId,
            { ...payload, purchaseDate: earliest },
            [],
          );

          expect(save).toHaveBeenCalledTimes(1);
        },
      );

      it('#5497 > given the day before the window (day 86) > then the refusal names the purchase date', async () => {
        const { save } = wireMissionOrderCtor();

        await expect(refusalOf({ purchaseDate: '05-08-2026' })).resolves.toBe(
          'Purchase date must be within the last 85 days.',
        );
        expect(save).not.toHaveBeenCalled();
      });

      it("#5497 > given today's date picked before 07:00 in Bangkok > then it is not refused as a future date", async () => {
        // 4 Nov 18:00Z is 5 Nov 01:00 in Bangkok: the picker offers 5 Nov.
        jest.setSystemTime(new Date('2026-11-04T18:00:00.000Z'));
        const { save, getCaptured } = wireMissionOrderCtor();

        await service.saveMissingOrder(
          userId,
          { ...payload, purchaseDate: '2026-11-05' },
          [],
        );

        expect(save).toHaveBeenCalledTimes(1);
        expect(getCaptured().purchase_date).toEqual(
          new Date('2026-11-05T00:00:00.000Z'),
        );
        // The UTC midnight is 6 hours ahead: the event says 0 days, never -1.
        expect(analytics.capture).toHaveBeenCalledWith(
          'missing_conversion_reported',
          expect.anything(),
          expect.objectContaining({ days_since_purchase: 0 }),
        );
      });

      it('#5497 > given a day after today everywhere > then the refusal says it is in the future', async () => {
        await expect(refusalOf({ purchaseDate: '01-11-2026' })).resolves.toBe(
          'Purchase date cannot be in the future.',
        );
      });

      it.each(['31-02-2026', '2026-13-01', 'yesterday', '10/30/2026'])(
        '#5497 > given a purchase date that is not a real day-month-year date (%p) > then the refusal names the purchase date',
        async (purchaseDate) => {
          await expect(refusalOf({ purchaseDate })).resolves.toBe(
            'Purchase date must be a real date, such as 30-10-2026 (day-month-year).',
          );
        },
      );

      it.each(['abc', '1,2,3', '12.5.2026', '1e3'])(
        '#5497 > given an amount that is not a number (%p) > then the refusal names the amount',
        async (amount) => {
          await expect(
            refusalOf({ purchaseDate: '28-10-2026', amount }),
          ).resolves.toBe(
            'Amount must be a number in baht, such as 1250 or 1,250.50.',
          );
        },
      );

      // #5497 review M1, M2, L1: a claim is stored as THB, so another
      // currency, a third decimal or a pasted order ID is refused, never saved.
      it.each([
        '150.000 ₫',
        '$25',
        'USD 25',
        '1250.505',
        '1234.567',
        'ORD12345',
        // #5497 review round 2 M1: the phone's check sheet and receipt read
        // these as 1.25, 1,250.00, 1.25 and 0.00; the claim never saves
        // another figure.
        '1.250',
        '12,50',
        '1.250,50',
        '฿1,250',
        '1250 บาท',
        'THB 1 250',
      ])(
        '#5497 > given the amount %p > then nothing is saved and the refusal names the amount',
        async (amount) => {
          const { save } = wireMissionOrderCtor();

          await expect(
            refusalOf({ purchaseDate: '28-10-2026', amount }),
          ).resolves.toBe(
            'Amount must be a number in baht, such as 1250 or 1,250.50.',
          );
          expect(offerModel.findById).not.toHaveBeenCalled();
          expect(save).not.toHaveBeenCalled();
        },
      );

      it.each(['0', '0.00', '-5'])(
        '#5497 > given an amount of %p > then the refusal says it must be more than 0',
        async (amount) => {
          await expect(
            refusalOf({ purchaseDate: '28-10-2026', amount }),
          ).resolves.toBe('Amount must be more than 0.');
        },
      );

      it('#5497 review round 2 L3 > given a note > then the claim stores it trimmed', async () => {
        const { save, getCaptured } = wireMissionOrderCtor();

        await service.saveMissingOrder(
          userId,
          { ...payload, purchaseDate: '28-10-2026', note: '  Paid by card ' },
          [],
        );

        expect(save).toHaveBeenCalledTimes(1);
        expect(getCaptured().remarks).toBe('Paid by card');
      });

      it('#5497 review round 2 L3 > given a note over 1000 characters > then nothing is read or stored and the refusal names the note', async () => {
        const { save } = wireMissionOrderCtor();

        await expect(
          refusalOf({ purchaseDate: '28-10-2026', note: 'a'.repeat(1001) }),
        ).resolves.toBe('Note must be 1000 characters or fewer.');
        expect(offerModel.findById).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
      });

      it('#5497 > given a blank order ID > then the refusal names the order ID only', async () => {
        await expect(
          refusalOf({ purchaseDate: '28-10-2026', orderId: '   ' }),
        ).resolves.toBe('Order ID is required.');
      });

      it('#5497 > given two wrong fields > then the refusal names both, and nothing is read or stored', async () => {
        const { save } = wireMissionOrderCtor();

        await expect(
          refusalOf({ amount: 'abc', purchaseDate: '30.10.26' }),
        ).resolves.toBe(
          'Amount must be a number in baht, such as 1250 or 1,250.50. Purchase date must be a real date, such as 30-10-2026 (day-month-year).',
        );
        expect(offerModel.findById).not.toHaveBeenCalled();
        expect(save).not.toHaveBeenCalled();
      });
    });

    /**
     * #3094 — block repeat claims. A claim for an order the member already
     * has as a conversion (any status), or already claimed under another
     * programme of the shop, is refused with a coded 409 before anything is
     * stored. A conversion's order is read only through the merchant-order
     * identity (#3093): Shopee's order is the second part of `adv_sub1`
     * (`checkout_id | order_id`). Every lookup is scoped to the claimant.
     */
    describe('#3094 repeat claims', () => {
      const trackedOrder = '260224GR68U4U3';
      const checkoutId = '112233445566';
      const otherUserId = new Types.ObjectId().toHexString();

      /** One Shopee order line as Involve reports it (#3093). */
      function shopeeLine(overrides: Record<string, unknown> = {}) {
        return {
          user_id: new Types.ObjectId(userId),
          merchant_id: 101,
          offer_name: 'Shopee TH - CPS',
          conversion_id: 676970821,
          adv_sub1: `${checkoutId} | ${trackedOrder}`,
          adv_sub2: 'Popular phone case',
          conversion_status: 'approved',
          ...overrides,
        };
      }

      /**
       * A tiny conversion store that answers the service's filter the way
       * Mongo would (user_id equality plus the per-field regexes) and returns
       * only the selected fields, so a projection that drops a field the
       * identity needs fails here. Any write on it is recorded.
       */
      function conversionStore(rows: Record<string, unknown>[]) {
        const writes = {
          updateOne: jest.fn(),
          updateMany: jest.fn(),
          findOneAndUpdate: jest.fn(),
          bulkWrite: jest.fn(),
          deleteOne: jest.fn(),
        };
        Object.assign(conversionModel, writes);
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
          let fields: string[] | null = null;
          let limit = Number.POSITIVE_INFINITY;
          const query: Record<string, jest.Mock> = {};
          query.select = jest.fn((projection: string) => {
            fields = projection.split(/\s+/);
            return query;
          });
          query.limit = jest.fn((count: number) => {
            limit = count;
            return query;
          });
          query.sort = jest.fn(() => query);
          query.lean = jest.fn(async () =>
            matches
              .slice(0, limit)
              .map((row) =>
                fields
                  ? Object.fromEntries(
                      Object.entries(row).filter(([key]) =>
                        fields!.includes(key),
                      ),
                    )
                  : row,
              ),
          );
          query.exec = query.lean;
          return query;
        });
        return writes;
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

      it('repeat refused > given the order is already tracked and credited (Shopee checkout | order) > then 409 ALREADY_TRACKED with a member-facing message, nothing stored or changed', async () => {
        const { save } = wireMissionOrderCtor();
        const writes = conversionStore([shopeeLine()]);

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
          message:
            'We already tracked this order and its cashback is approved. You do not need to file a claim.',
        });
        // The member is told the status, never the partner's conversion id.
        expect(JSON.stringify(body)).not.toContain('676970821');
        expect(save).not.toHaveBeenCalled();
        expect(storedMediaService.upload).not.toHaveBeenCalled();
        expect(analytics.capture).not.toHaveBeenCalled();
        // Nothing already tracked or paid is touched.
        for (const write of Object.values(writes)) {
          expect(write).not.toHaveBeenCalled();
        }
        const filter = conversionModel.find.mock.calls[0][0];
        expect(String(filter.user_id)).toBe(userId);
      });

      it('repeat refused > given the order typed in lower case with spaces > then it still blocks', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([shopeeLine({ conversion_status: 'pending' })]);

        const body = await conflictOf(
          service.saveMissingOrder(
            userId,
            { ...payload, orderId: `  ${trackedOrder.toLowerCase()} ` },
            [],
          ),
        );

        expect(body).toMatchObject({
          code: 'MISSING_ORDER_ALREADY_TRACKED',
          tracked_status: 'pending',
        });
        expect(save).not.toHaveBeenCalled();
      });

      it('repeat refused > given the shop cancelled the tracked order > then it still blocks, as rejected', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([
          shopeeLine({
            adv_sub1: `${checkoutId} | 26062512H5C9R3`,
            conversion_status: 'cancelled',
          }),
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

      it('repeat refused > given another shop whose order sits in adv_sub2 > then it blocks', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([
          {
            user_id: new Types.ObjectId(userId),
            merchant_id: 202,
            offer_name: 'Lazada TH',
            conversion_id: 709021415,
            adv_sub2: '2775771202253103481',
            conversion_status: 'paid',
          },
        ]);

        const body = await conflictOf(
          service.saveMissingOrder(
            userId,
            { ...payload, orderId: '2775771202253103481' },
            [],
          ),
        );

        expect(body.tracked_status).toBe('approved');
        expect(save).not.toHaveBeenCalled();
      });

      it('repeat refused > given evidence uploads are on > then the claim is refused before any evidence is stored', async () => {
        process.env.MISSING_ORDER_EVIDENCE_ENABLED = '1';
        try {
          const { save } = wireMissionOrderCtor();
          conversionStore([shopeeLine()]);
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

      it('first claim allowed > given no conversion and no claim for the order > then the claim is saved after a scoped lookup', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([]);

        const result = await service.saveMissingOrder(
          userId,
          { ...payload, orderId: trackedOrder },
          [],
        );

        expect(save).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({
          orderId: trackedOrder,
          status: 'pending',
        });
        expect(String(conversionModel.find.mock.calls[0][0].user_id)).toBe(
          userId,
        );
        expect(String(missionOrderModel.findOne.mock.calls[0][0].user_id)).toBe(
          userId,
        );
      });

      it('different order of the same checkout allowed > given only a sibling order of the checkout is tracked > then the claim is saved', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([shopeeLine()]);
        const siblingOrder = '260224GR68ZZZZ';

        const result = await service.saveMissingOrder(
          userId,
          { ...payload, orderId: siblingOrder },
          [],
        );

        expect(save).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ orderId: siblingOrder });
      });

      it('different order of the same checkout allowed > given the checkout id is typed > then it is not read as the tracked order and the claim is saved', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([shopeeLine()]);

        await service.saveMissingOrder(
          userId,
          { ...payload, orderId: checkoutId },
          [],
        );

        // The narrowing read did find the line; the identity said no.
        const found = await conversionModel.find.mock.results[0].value.lean();
        expect(found).toHaveLength(1);
        expect(save).toHaveBeenCalledTimes(1);
      });

      it('untracked allowed > given the text only in a field that is not the shop order, or on a synthetic reward > then the claim is saved', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([
          // Not Shopee or Trip.com: only adv_sub2 is the order.
          {
            user_id: new Types.ObjectId(userId),
            merchant_id: 202,
            offer_name: 'Lazada TH',
            conversion_id: 1,
            adv_sub2: 'LZ00000001',
            adv_sub3: trackedOrder,
            conversion_status: 'approved',
          },
          // A quest reward reuses the adv_sub fields for labels.
          shopeeLine({ conversion_id: 2, quest_synthetic_reward: true }),
        ]);

        await service.saveMissingOrder(
          userId,
          { ...payload, orderId: trackedOrder },
          [],
        );

        expect(save).toHaveBeenCalledTimes(1);
      });

      it('untracked allowed > given another member owns a conversion with the same order number > then the claim is saved and nothing about them is read', async () => {
        const { save } = wireMissionOrderCtor();
        conversionStore([
          shopeeLine({ user_id: new Types.ObjectId(otherUserId) }),
        ]);

        const result = await service.saveMissingOrder(
          userId,
          { ...payload, orderId: trackedOrder },
          [],
        );

        expect(save).toHaveBeenCalledTimes(1);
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
          message: 'You already filed a claim for this order.',
        });
        expect(save).not.toHaveBeenCalled();
        const filter = missionOrderModel.findOne.mock.calls[0][0];
        expect(String(filter.user_id)).toBe(userId);
        expect(filter.status).toEqual({ $ne: 'rejected' });
        // Any programme of the shop: the lookup is not narrowed to this offer.
        expect(filter).not.toHaveProperty('offer_id');
      });

      it('given the order is already tracked > then logs the block with code, status, identity strategy and offer source, never the order, the member or the conversion', async () => {
        wireMissionOrderCtor();
        const log = jest.spyOn((service as any).logger, 'log');
        conversionStore([shopeeLine({ conversion_status: 'paid' })]);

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
          strategy: 'shopee_adv_sub1',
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

      it.each([
        ['a control character inside', '260224\u0000GR68U4U3'],
        ['no digit', 'ORDERONE'],
        ['spaces inside', 'my order 12'],
      ])(
        'given an order number with %s > then no lookup runs and the claim is saved as before',
        async (_label, orderId) => {
          const { save } = wireMissionOrderCtor();

          await service.saveMissingOrder(userId, { ...payload, orderId }, []);

          expect(conversionModel.find).not.toHaveBeenCalled();
          expect(missionOrderModel.findOne).not.toHaveBeenCalled();
          expect(save).toHaveBeenCalledTimes(1);
        },
      );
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

    it('given a cross-brand list > then reads the brand mark the list needs to render', async () => {
      const { offerQuery } = stubCouponReads([
        {
          _id: 'live',
          name: 'Live coupon',
          offer_id: { _id: 'brand-1', offer_name: 'Brand One' },
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 0,
          disabled: false,
        },
      ]);

      await service.getPublicCoupons(NOW);

      // `logo_circle` is the one field a browse needs and a brand page does
      // not: on a shop page the member already knows whose coupon it is.
      expect(offerQuery.select).toHaveBeenCalledWith(
        'offer_name offer_name_display tracking_link logo_circle brand_id',
      );
    });

    it('given partner programme names > then each coupon names its shop like the shop page (#2839)', async () => {
      const brandId = new Types.ObjectId();
      stubCouponReads([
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
      ]);
      brandModel.find.mockReturnValue(
        makeQuery([{ _id: brandId, brand_name: 'Shopee Official' }]),
      );

      const [cleaned, branded] = await service.getPublicCoupons(NOW);

      expect(cleaned.offer_id.offer_name_display).toBe('Adidas');
      expect(branded.offer_id.offer_name_display).toBe('Shopee Official');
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
      stubCouponReads([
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

      const [coupon] = await service.getPublicCoupons(NOW);

      expect(coupon.offer_id).toMatchObject({
        _id: 'brand-1',
        offer_name_display: 'Brand One Display',
        logo_circle: 'https://cdn.example.com/brand-one-circle.png',
      });
    });

    // #3130 — signed-out browse: whether Use can open, never the partner URL.
    it('given a brand with a raw partner tracking link > then the response says link_available and carries no link', async () => {
      stubCouponReads([
        {
          _id: 'live',
          name: 'Live coupon',
          code_enabled: false,
          offer_id: {
            _id: 'brand-1',
            offer_name: 'Brand One',
            tracking_link: 'https://invl.me/raw-brand-one',
          },
          start_date: '2026-07-01',
          end_date: '2026-07-31',
          quantity: 0,
          disabled: false,
        },
      ]);

      const result = await service.getPublicCoupons(NOW);

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ _id: 'live', link_available: true });
      expect(result[0]).not.toHaveProperty('destination_url');
      expect(result[0].offer_id).not.toHaveProperty('tracking_link');
      expect(JSON.stringify(result)).not.toContain('invl.me');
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
});
