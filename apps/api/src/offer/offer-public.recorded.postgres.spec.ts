import path from 'node:path';
import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { MemoryRateLimitHitStore } from 'src/auth/rate-limit.store';
import { setSharedRateLimitStore } from 'src/auth/rate-limit.store';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { OfferModule } from './offer.module';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgBanner,
  insertPgCategory,
  insertPgFeaturedSearchTerm,
  insertPgLandingRailConfig,
  insertPgOffer,
  insertPgQuest,
  insertPgTopBrandConfig,
  loggerWarnLog,
  pgOfferRecordedHttp,
  withBrokenPgTable,
} from './testing/postgres-offer-recording-kit';

@Module({
  imports: [LegalDocumentModule, OfferModule],
})
class OfferPublicRecordedModule {}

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

const get = (p: string): RecordedRequest => ({ method: 'GET', path: p });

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

async function seedOfferPublic(pool: Pool, schema: string): Promise<void> {
  for (let i = 0; i < LIVE_COUNT; i += 1) {
    await insertPgOffer(pool, schema, liveOffer(i));
  }
  await insertPgOffer(pool, schema, {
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
  });
  await insertPgOffer(pool, schema, {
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
  });
  await insertPgCategory(pool, schema, {
    _id: fashionId,
    name: 'Fashion',
    icon_key: 'fashion',
    lifecycle_status: 'active',
    sort_order: 0,
  });
  await insertPgCategory(pool, schema, {
    _id: retiredId,
    name: 'Retired',
    icon_key: 'gift',
    lifecycle_status: 'retired',
    sort_order: 1,
  });
  await insertPgFeaturedSearchTerm(pool, schema, {
    _id: featuredId,
    term: 'sneakers',
    sort_order: 1,
    is_active: true,
  });
  await insertPgFeaturedSearchTerm(pool, schema, {
    _id: hiddenFeaturedId,
    term: 'hidden',
    sort_order: 2,
    is_active: false,
  });
  await insertPgBanner(pool, schema, 'banners', {
    _id: bannerId,
    market: 'TH',
    image_1: 'https://cdn.example/banner.png',
    link_1: 'https://example.com/banner',
  });
  await insertPgBanner(pool, schema, 'all_brand_banners', {
    _id: allBrandBannerId,
    market: 'TH',
    image_1: 'https://cdn.example/all-brand.png',
    link_1: 'https://example.com/all-brand',
  });
  await insertPgBanner(pool, schema, 'specific_page_banners', {
    _id: specificShopsId,
    target: 'all-shops',
    market: 'TH',
    image_1: 'https://cdn.example/all-shops.png',
    link_1: 'https://example.com/all-shops',
  });
  await insertPgBanner(pool, schema, 'specific_page_banners', {
    _id: specificBrandsId,
    target: 'all-brands',
    market: 'TH',
    image_1: 'https://cdn.example/specific-brands.png',
    link_1: 'https://example.com/specific-brands',
  });
  await insertPgTopBrandConfig(pool, schema, {
    id: topBrandId.toHexString(),
    brands: topBrandEntries,
    brandsDesktop: topBrandEntries,
    brandsMobile: topBrandEntries,
  });
  await pool.query(
    `UPDATE "${schema}".top_brand_configs SET market = 'TH' WHERE id = $1`,
    [topBrandId.toHexString()],
  );
  await insertPgLandingRailConfig(pool, schema, {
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
  await insertPgQuest(pool, schema, {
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

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
};

describePgOfferRecorded(
  'offer public routes PG19 recorded parity (#6463 Part 1)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    const recordingsDir = path.join(
      __dirname,
      '../test-support/recorded/offer-public',
    );
    let booted: Awaited<ReturnType<typeof bootPgOfferApp>>;

    const replay = pgOfferRecordedHttp(
      () => booted.app.getHttpServer(),
      recordingsDir,
      {
        pool: () => booted.pool,
        schema,
        tables: ['offers', 'conversions'],
        effects: { warnings: loggerWarnLog() },
      },
    );

    beforeAll(async () => {
      booted = await bootPgOfferApp({
        modules: [
          AdminGuardAccountsModule,
          MemberGuardAccountsModule,
          OfferPublicRecordedModule,
        ],
        env: RECORDED_ENV,
        schema,
      });
      await seedOfferPublic(booted.pool, schema);
      setSharedRateLimitStore(new MemoryRateLimitHitStore());
      jest.useFakeTimers({
        now: new Date(FROZEN),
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
    }, 60_000);

    afterAll(async () => {
      try {
        setSharedRateLimitStore(undefined);
        jest.useRealTimers();
        await booted?.close();
      } finally {
        checkEveryStepReplayed(
          replay.unreplayed(),
          recordingsDir,
          jestRunFilter(),
        );
      }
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

    it('33-list-store-failure', () =>
      withBrokenPgTable(booted.pool, schema, 'offers', () =>
        replay('33-list-store-failure', get('/offer')),
      ));
  },
);

describePgOfferRecorded(
  'offer claim-brands, guard-stubbed PG19 recorded parity (#6463 Part 1)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    const recordingsDir = path.join(
      __dirname,
      '../test-support/recorded/offer-public-claim',
    );
    let booted: Awaited<ReturnType<typeof bootPgOfferApp>>;

    const replay = pgOfferRecordedHttp(
      () => booted.app.getHttpServer(),
      recordingsDir,
      {
        pool: () => booted.pool,
        schema,
        tables: ['offers', 'conversions'],
        effects: { warnings: loggerWarnLog() },
      },
    );

    beforeAll(async () => {
      booted = await bootPgOfferApp({
        modules: [
          AdminGuardAccountsModule,
          MemberGuardAccountsModule,
          OfferPublicRecordedModule,
        ],
        guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
        user: { sub: 'recorder-member' },
        env: RECORDED_ENV,
        schema,
      });
      await seedOfferPublic(booted.pool, schema);
      jest.useFakeTimers({
        now: new Date(FROZEN),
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
    }, 60_000);

    afterAll(async () => {
      try {
        jest.useRealTimers();
        await booted?.close();
      } finally {
        checkEveryStepReplayed(
          replay.unreplayed(),
          recordingsDir,
          jestRunFilter(),
        );
      }
    });

    it('01-claim-brands-th', () =>
      replay('01-claim-brands-th', get('/offer/claim-brands?country=TH')));

    it('02-claim-brands-vn-empty', () =>
      replay(
        '02-claim-brands-vn-empty',
        get('/offer/claim-brands?country=VN'),
      ));
  },
);
