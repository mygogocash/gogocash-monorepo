import { Module } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';

import { MongoRateLimitHitStore } from 'src/auth/mongo-rate-limit.store';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { setSharedRateLimitStore } from 'src/auth/rate-limit.store';
import { CountriesService } from 'src/countries/countries.service';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  loggerWarningLog,
  mongoCommandLog,
} from 'src/test-support/recorded-service-call';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6463 Part 1: public browse, feed, CMS and search responses, recorded on
 * the offer module before any of it moves behind the data-access layer.
 * The real OfferModule on a throwaway replica set (`npm run test:mongo`).
 * No port, no adapter, no service edit.
 *
 * Plan names that are not Nest routes are not called. The routes below are
 * the ones that exist, and the service method each one returns:
 *
 * - GET /offer/home-feed -> HomeFeedService.getPage
 *   (there is no GET /offer/home-feed/preview)
 * - GET /offer -> OfferService.findAll
 *   (there is no GET /offer/search; search is ?search=)
 * - GET /offer/extra -> OfferService.findAllExtra
 * - GET /offer/search/featured -> OfferService.getFeaturedSearchTerms
 *   (there is no GET /offer/featured-searches)
 * - GET /offer/get-category/list -> OfferService.getCategoryList
 *   (there is no GET /offer/category/list)
 * - GET /offer/banner-home -> OfferService.getBannerHome
 *   (there is no GET /offer/banner)
 * - GET /offer/banner-all-brand-page -> OfferService.getAllBrandBanner
 *   (there is no GET /offer/all-brand-banners)
 * - GET /offer/banner-specific-page/:target -> OfferService.getSpecificPageBanner
 *   (there is no GET /offer/specific-page-banner)
 * - GET /offer/landing-rails -> OfferService.getDisplayLandingRails
 * - GET /offer/top-brands -> OfferService.getDisplayTopBrands
 * - GET /offer/extra-point -> OfferService.getOfferExtraPoint
 *   (there is no :offerId on this route)
 * - GET /offer/:id -> OfferService.findOne
 * - GET /offer/claim-brands -> FirebaseAuthGuard, then
 *   OfferService.listClaimBrandOptions. The guest step keeps the real
 *   guards. The second suite stubs both guards, because that is the only
 *   way this module reaches the service: TermsAcceptanceGuard needs
 *   LegalDocumentService, which the production app gets from the global
 *   legal module imported below.
 *
 * Home-feed rate limit: production installs MongoRateLimitHitStore unless
 * NODE_ENV is test. This spec installs that same store for the request so
 * the counter row is part of the recording. The hits are not money and the
 * handler opens no transaction.
 */
@Module({
  imports: [LegalDocumentModule, OfferModule],
})
class OfferPublicRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const FROZEN = '2026-11-15T05:00:00.000Z';
const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

const LIVE_COUNT = 10;
const liveIds = Array.from({ length: LIVE_COUNT }, (_, index) =>
  idAt(1_700_000_100 + index),
);
const rejectedId = idAt(1_700_000_200);
const manualId = idAt(1_700_000_201);
const missingId = idAt(1);
const fashionId = idAt(1_700_000_300);
const retiredId = idAt(1_700_000_301);
const questId = idAt(1_700_000_400);
const bannerId = idAt(1_700_000_500);
const allBrandBannerId = idAt(1_700_000_501);
const specificShopsId = idAt(1_700_000_502);
const specificBrandsId = idAt(1_700_000_503);
const topBrandId = idAt(1_700_000_600);
const railDocId = idAt(1_700_000_601);
const featuredId = idAt(1_700_000_700);
const hiddenFeaturedId = idAt(1_700_000_701);

const COMMAND_COLLECTIONS = [
  'offers',
  'brands',
  'categories',
  'banners',
  'all_brand_banners',
  'specific_page_banners',
  'topbrandconfigs',
  'landingrailconfigs',
  'featuredsearchterms',
  'searchblacklists',
  'searchboostrules',
  'quests',
  'coupons',
  'involve_campaigns',
  'countries',
  'rate_limit_hits',
  'conversions',
  'users',
] as const;

const get = (path: string): RecordedRequest => ({ method: 'GET', path });

const HOME_FEED_OFF: Array<[string, RecordedRequest]> = [
  ['01-home-feed-off', get('/offer/home-feed')],
  ['02-home-feed-cursor-invalid', get('/offer/home-feed?cursor=not-a-cursor')],
  ['03-home-feed-cursor-charset', get('/offer/home-feed?cursor=!!!')],
  ['04-home-feed-unknown-query', get('/offer/home-feed?extra=1')],
  ['05-home-feed-limit-too-long', get('/offer/home-feed?limit=1234567')],
];

const BROWSE: Array<[string, RecordedRequest]> = [
  ['08-list-search-found', get('/offer?search=Live')],
  ['09-list-search-missing', get('/offer?search=NoSuchShop')],
  ['10-list-category-found', get('/offer?category=Fashion&country=TH')],
  ['11-list-category-missing', get('/offer?category=NoSuchCategory')],
  ['12-list-clamp-page-limit', get('/offer?page=0&limit=-1')],
  ['13-list-clamp-nan', get('/offer?page=foo&limit=foo')],
  ['14-extra-found', get('/offer/extra')],
  ['15-featured-found', get('/offer/search/featured')],
  ['16-categories-found', get('/offer/get-category/list')],
  [
    '17-categories-missing',
    get('/offer/get-category/list?search=NoSuchCategory'),
  ],
  ['18-banner-home-th', get('/offer/banner-home?country=TH')],
  ['19-banner-home-unknown', get('/offer/banner-home?country=ZZ')],
  ['20-banner-all-brand', get('/offer/banner-all-brand-page')],
  [
    '21-banner-specific-found',
    get('/offer/banner-specific-page/all-shops?country=TH'),
  ],
  ['22-banner-specific-unknown', get('/offer/banner-specific-page/not-a-page')],
  ['23-landing-rails-th', get('/offer/landing-rails?country=TH')],
  ['24-landing-rails-absent-country', get('/offer/landing-rails')],
  ['25-top-brands-th', get('/offer/top-brands?country=TH')],
  ['26-top-brands-vn-empty', get('/offer/top-brands?country=VN')],
  ['27-extra-point-found', get('/offer/extra-point')],
  ['28-detail-found', get(`/offer/${liveIds[0].toHexString()}`)],
  ['29-detail-invalid-id', get('/offer/not-an-id')],
  ['30-detail-missing-id', get(`/offer/${missingId.toHexString()}`)],
  ['31-detail-manual-hidden', get(`/offer/${manualId.toHexString()}`)],
  ['32-claim-brands-guest', get('/offer/claim-brands?country=TH')],
];

function liveOffer(index: number) {
  return {
    _id: liveIds[index],
    offer_id: 101 + index,
    merchant_id: 201 + index,
    offer_name: `Live Shop ${String(index).padStart(2, '0')}`,
    offer_name_display: `Live Shop ${String(index).padStart(2, '0')}`,
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    countries: ['Thailand'],
    countries_iso: ['TH'],
    categories: 'Fashion',
    ...(index === 0
      ? {
          custom_terms: 'Recorded terms.',
          extra_store: true,
          extra_store_sort: 0,
        }
      : {}),
  };
}

const topBrandEntries = liveIds.map((id) => ({
  offerId: id.toHexString(),
  cashback: '',
}));

async function seedOfferPublic(connection: Connection): Promise<void> {
  await connection.collection('offers').insertMany([
    ...liveIds.map((_, index) => liveOffer(index)),
    {
      _id: rejectedId,
      offer_id: 199,
      merchant_id: 299,
      offer_name: 'Rejected Shop',
      offer_name_display: 'Rejected Shop',
      source: 'involve',
      status: 'rejected',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
      countries: ['Thailand'],
      countries_iso: ['TH'],
      categories: 'Fashion',
    },
    {
      _id: manualId,
      offer_id: 198,
      merchant_id: 298,
      offer_name: 'Manual Shop',
      offer_name_display: 'Manual Shop',
      source: 'manual',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
      countries: ['Thailand'],
      countries_iso: ['TH'],
      categories: 'Fashion',
    },
  ]);
  await connection.collection('categories').insertMany([
    {
      _id: fashionId,
      name: 'Fashion',
      icon_key: 'fashion',
      lifecycle_status: 'active',
      sort_order: 0,
    },
    {
      _id: retiredId,
      name: 'Retired',
      icon_key: 'gift',
      lifecycle_status: 'retired',
      sort_order: 1,
    },
  ]);
  await connection.collection('featuredsearchterms').insertMany([
    { _id: featuredId, term: 'sneakers', sort_order: 1, is_active: true },
    {
      _id: hiddenFeaturedId,
      term: 'hidden',
      sort_order: 2,
      is_active: false,
    },
  ]);
  await connection.collection('banners').insertOne({
    _id: bannerId,
    market: 'TH',
    image_1: 'https://cdn.example/banner.png',
    link_1: 'https://example.com/banner',
  });
  await connection.collection('all_brand_banners').insertOne({
    _id: allBrandBannerId,
    market: 'TH',
    image_1: 'https://cdn.example/all-brand.png',
    link_1: 'https://example.com/all-brand',
  });
  await connection.collection('specific_page_banners').insertMany([
    {
      _id: specificShopsId,
      target: 'all-shops',
      market: 'TH',
      image_1: 'https://cdn.example/all-shops.png',
      link_1: 'https://example.com/all-shops',
    },
    {
      _id: specificBrandsId,
      target: 'all-brands',
      market: 'TH',
      image_1: 'https://cdn.example/specific-brands.png',
      link_1: 'https://example.com/specific-brands',
    },
  ]);
  await connection.collection('topbrandconfigs').insertOne({
    _id: topBrandId,
    market: 'TH',
    brands: topBrandEntries,
    brandsDesktop: topBrandEntries,
    brandsMobile: topBrandEntries,
  });
  await connection.collection('landingrailconfigs').insertOne({
    _id: railDocId,
    railId: 'trending',
    market: 'TH',
    title: 'Trending',
    emoji: '',
    link: '/category/Fashion',
    cardVariant: 'brandLogoBadge',
    position: 0,
    enabled: true,
    brands: [topBrandEntries[0]],
    brandsDesktop: [topBrandEntries[0]],
    brandsMobile: [topBrandEntries[0]],
  });
  await connection.collection('quests').insertOne({
    _id: questId,
    quest_type: 'ggq',
    publication_status: 'published',
    status: 'open',
    reward_status: 'pending',
    reward_distribution_mode: 'campaign_end',
    reward_distribution_delay_days: 0,
    start_date: new Date('2026-11-01T00:00:00.000Z'),
    end_date: new Date('2026-12-01T00:00:00.000Z'),
    tasks: [
      {
        enabled: true,
        task_type: 'brand_purchase',
        points: 5,
        sort_order: 0,
        offer: liveIds[0],
        wording: 'Order at Live Shop 00',
        wording_en: 'Order at Live Shop 00',
        wording_th: 'Order at Live Shop 00',
      },
    ],
  });
}

function recordedEffects(connection: () => Connection) {
  return {
    warnings: loggerWarningLog(),
    commands: mongoCommandLog(connection, COMMAND_COLLECTIONS),
    rate_limit_hits: changedRowsIn(connection, 'rate_limit_hits'),
    offers: changedRowsIn(connection, 'offers'),
    conversions: changedRowsIn(connection, 'conversions'),
  };
}

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
};

const BOOTSTRAP_WORK: Array<[object, string]> = [
  [OfferService.prototype, 'migrateLegacyOfferIndex'],
  [LandingRailMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [SpecificPageBannerMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [CountriesService.prototype, 'seedCompiledCountries'],
];

describeLocalMongo(
  'offer public routes, recorded responses (#6463 Part 1)',
  () => {
    jest.setTimeout(60_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    const started = useRecordedApp('offer-public', baseMongoUri!, {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        OfferPublicRecordedModule,
      ],
      guards: [],
      user: {},
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      effects: recordedEffects(() => connection()),
    });
    connection = started.connection;
    const { replay } = started;

    beforeAll(async () => {
      await seedOfferPublic(connection());
      const store = new MongoRateLimitHitStore(connection());
      await store.ensureIndexes();
      setSharedRateLimitStore(store);
    });

    afterAll(() => {
      setSharedRateLimitStore(undefined);
    });

    it.each(HOME_FEED_OFF)('%s', (name, req) => replay(name, req));

    it('06-home-feed-on-th', async () => {
      process.env.HOME_FEED_ENABLED = '1';
      try {
        await replay('06-home-feed-on-th', get('/offer/home-feed?country=TH'));
      } finally {
        delete process.env.HOME_FEED_ENABLED;
      }
    });

    it('07-home-feed-on-unknown-country', async () => {
      process.env.HOME_FEED_ENABLED = '1';
      try {
        await replay(
          '07-home-feed-on-unknown-country',
          get('/offer/home-feed?country=ZZ'),
        );
      } finally {
        delete process.env.HOME_FEED_ENABLED;
      }
    });

    it.each(BROWSE)('%s', (name, req) => replay(name, req));

    it('33-list-store-failure', async () => {
      const model = connection().model('Offer');
      const spy = jest.spyOn(model, 'find').mockImplementation(() => {
        throw new Error('mongo down');
      });
      try {
        await replay('33-list-store-failure', get('/offer'));
      } finally {
        spy.mockRestore();
      }
    });
  },
);

describeLocalMongo(
  'offer claim-brands, guard-stubbed recorded responses (#6463 Part 1)',
  () => {
    jest.setTimeout(60_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    const started = useRecordedApp('offer-public-claim', baseMongoUri!, {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        OfferPublicRecordedModule,
      ],
      guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
      user: { sub: 'recorder-member' },
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      effects: recordedEffects(() => connection()),
    });
    connection = started.connection;
    const { replay } = started;

    beforeAll(() => seedOfferPublic(connection()));

    it('01-claim-brands-th', () =>
      replay('01-claim-brands-th', get('/offer/claim-brands?country=TH')));

    it('02-claim-brands-vn-empty', () =>
      replay(
        '02-claim-brands-vn-empty',
        get('/offer/claim-brands?country=VN'),
      ));
  },
);

void FROZEN;
