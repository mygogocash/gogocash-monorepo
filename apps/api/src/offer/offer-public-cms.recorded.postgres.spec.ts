import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { PostgresOfferPublicCmsReadAdapter } from './offer-public-cms-read.postgres.adapter';
import { OfferModule } from './offer.module';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgBanner,
  insertPgBrand,
  insertPgConversion,
  insertPgLandingRailConfig,
  insertPgOffer,
  insertPgTopBrandConfig,
  loggerWarnLog,
  pgOfferRecordedHttp,
} from './testing/postgres-offer-recording-kit';

/**
 * PG19 recorded parity for offer public CMS, landing rails and top brands (#6463 Part 8).
 */
@Module({
  imports: [
    LegalDocumentModule,
    OfferModule,
    AdminGuardAccountsModule,
    MemberGuardAccountsModule,
  ],
})
class OfferPublicCmsPgRecordedModule {}

const RECORDED_AT = Date.parse('2026-11-15T05:00:00.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WINDOW_START = new Date(RECORDED_AT - 90 * DAY);

const oid = (n: number) =>
  new Types.ObjectId(`64c8${String(n).padStart(20, '0')}`);

type Row = Record<string, unknown>;

const get = (p: string): RecordedRequest => ({ method: 'GET', path: p });

function offer(n: number, name: string, fields: Row = {}): Row {
  const row: Row = {
    _id: oid(n),
    offer_id: n,
    merchant_id: 1000 + n,
    offer_name: name,
    offer_name_display: name,
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    countries_iso: ['TH'],
    categories: 'General',
    commission_store: 4,
    ...fields,
  };
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
}

const BRAND_LIVE = oid(9001);
const BRAND_OFF = oid(9002);

const CURATED_ONE = oid(401);
const CURATED_TWO = oid(402);
const CURATED_PAUSED = oid(403);

const entry = (id: Types.ObjectId) => ({
  offerId: id.toHexString(),
  cashback: '99%',
});

const OFFERS: Row[] = [
  offer(401, 'Curated One (TH)', { brand_id: BRAND_LIVE }),
  offer(402, 'Curated Two', { brand_id: BRAND_OFF }),
  offer(403, 'Curated Paused', { disabled: true }),
  offer(520, 'Ranked But Disabled', { disabled: true }),
  offer(540, 'Ranked But In Review', { status: 'pending_review' }),
  offer(550, 'Ranked But Rejected', { status: 'rejected' }),
  offer(560, 'Ranked But Unavailable', {
    partner_availability: 'unavailable',
  }),
  offer(570, 'Ranked But No Cashback', { cashback_allowed: false }),
  offer(501, 'Fill 01'),
  offer(502, 'Fill 02 Paid'),
  offer(503, 'Fill 03', { commission_store: 0, product_type: [] }),
  offer(504, 'Fill 04 Branded', { brand_id: BRAND_LIVE }),
  offer(505, 'Fill 05', {
    logo: 'https://media.gogocash.co/offers/fill-05.png',
  }),
  offer(506, 'Fill 06'),
  offer(507, 'Fill 07'),
  offer(508, 'Fill 08'),
  offer(509, 'Fill 09'),
  offer(510, 'Fill 10 Boundary'),
  offer(599, 'Never Converted'),
];

const BRANDS: Row[] = [
  {
    _id: BRAND_LIVE,
    brand_name: 'Linked Brand',
    logo: 'https://media.gogocash.co/brands/linked.png',
    disabled: false,
    brand_description: 'Not selected by the card read.',
  },
  {
    _id: BRAND_OFF,
    brand_name: 'Switched Off Brand',
    logo: 'https://media.gogocash.co/brands/off.png',
    disabled: true,
  },
];

function conversions(offerId: unknown, count: number, fields: Row = {}): Row[] {
  return Array.from({ length: count }, (_, index) => ({
    _id: new Types.ObjectId(),
    conversion_id: `cv-${String(offerId)}-${String(fields.conversion_status ?? 'approved')}-${index}`,
    offer_id: offerId,
    user_id: 'recorded-member',
    conversion_status: 'approved',
    datetime_conversion: new Date(RECORDED_AT - DAY),
    ...fields,
  }));
}

function rankedConversions(): Row[] {
  const ladder: Array<[unknown, number, Row?]> = [
    [401, 20],
    ['777', 19],
    [530, 18],
    [520, 17],
    [540, 16],
    [550, 15],
    [560, 14],
    [570, 13],
    [501, 12],
    [502, 11, { conversion_status: 'paid' }],
    [503, 10],
    [504, 9],
    [505, 8],
    [506, 7],
    [507, 6],
    [508, 5],
    [509, 4],
    [510, 1, { datetime_conversion: WINDOW_START }],
  ];
  return [
    ...ladder.flatMap(([offerId, count, fields]) =>
      conversions(offerId, count, fields),
    ),
    ...conversions(510, 30, { conversion_status: 'pending' }),
    ...conversions(509, 25, { conversion_status: 'Approved' }),
    ...conversions(599, 40, {
      datetime_conversion: new Date(WINDOW_START.getTime() - 1),
    }),
  ];
}

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  R2_PUBLIC_BASE_URL: undefined,
  R2_TRUSTED_EXTRA_ORIGINS: undefined,
};

type AdapterMethod =
  | 'findHomeBanner'
  | 'findPageBanner'
  | 'findLegacyAllBrandsBanner'
  | 'findTopBrandConfig'
  | 'findEnabledLandingRails'
  | 'findLiveCardOffersByIds'
  | 'findLiveCardOffersByOfferIds'
  | 'findCardBrands'
  | 'rankApprovedConversionOfferIds';

function failCall(method: AdapterMethod, nth = 1): () => void {
  const target =
    PostgresOfferPublicCmsReadAdapter.prototype as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
  const original = target[method];
  let calls = 0;
  const spy = jest.spyOn(target, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    if (calls === nth) return Promise.reject(new Error('pg down'));
    return original.apply(this, args);
  });
  return () => spy.mockRestore();
}

const banner = (fields: Row): Row => ({
  _id: new Types.ObjectId(),
  image_1: 'https://cdn.example/slide-1.png',
  link_1: 'https://example.com/slide-1',
  ...fields,
});

async function seedCms(pool: Pool, schema: string): Promise<void> {
  for (const row of [
    banner({
      _id: oid(1001),
      market: 'TH',
      image_1: 'https://cdn.example/th-home.png',
      enabled_1: true,
      start_date_1: '2026-11-01',
      end_date_1: '2026-11-30',
      link_kind_2: 'app',
      link_2: 'wallet',
      legacy_note: 'a field the schema does not declare',
      createdAt: new Date('2026-10-01T01:02:03.004Z'),
      updatedAt: new Date('2026-10-02T01:02:03.004Z'),
      __v: 3,
    }),
    banner({
      _id: oid(1002),
      market: 'VN',
      image_1: 'https://cdn.example/vn-home.png',
    }),
    banner({ _id: oid(1003), image_1: 'https://cdn.example/legacy-home.png' }),
    banner({
      _id: oid(1004),
      market: null,
      image_1: 'https://cdn.example/null-home.png',
    }),
  ]) {
    await insertPgBanner(pool, schema, 'banners', row);
  }
  for (const row of [
    banner({
      _id: oid(1101),
      target: 'all-shops',
      market: 'TH',
      image_1: 'https://cdn.example/th-shops.png',
    }),
    banner({
      _id: oid(1102),
      target: 'product-discovery',
      market: 'VN',
      image_1: 'https://cdn.example/vn-discovery.png',
    }),
    banner({
      _id: oid(1103),
      target: 'product-discovery',
      image_1: 'https://cdn.example/legacy-discovery.png',
    }),
  ]) {
    await insertPgBanner(pool, schema, 'specific_page_banners', row);
  }
  await insertPgBanner(
    pool,
    schema,
    'all_brand_banners',
    banner({
      _id: oid(1201),
      market: 'VN',
      image_1: 'https://cdn.example/legacy-all-brands.png',
    }),
  );
  for (const row of OFFERS) {
    await insertPgOffer(pool, schema, row);
  }
  for (const row of BRANDS) {
    await insertPgBrand(pool, schema, row);
  }
  const rail = (n: number, fields: Row): Row => ({
    _id: oid(n),
    title: `Rail ${n}`,
    emoji: '',
    link: '/category/General',
    cardVariant: 'brandLogoBadge',
    ...fields,
  });
  for (const row of [
    rail(1301, {
      railId: 'trending',
      market: 'TH',
      position: 2,
      enabled: true,
      brands: [entry(CURATED_ONE)],
      brandsDesktop: [entry(CURATED_ONE), entry(CURATED_TWO)],
      brandsMobile: [entry(CURATED_TWO)],
    }),
    rail(1302, {
      railId: 'travel',
      market: 'TH',
      position: 1,
      brandsDesktop: [entry(oid(501))],
      brandsMobile: [entry(oid(502))],
    }),
    rail(1303, {
      railId: 'beauty',
      market: 'TH',
      position: 1,
      enabled: null,
      brands: [entry(oid(503)), entry(oid(504))],
    }),
    rail(1304, {
      railId: 'hidden',
      market: 'TH',
      position: 0,
      enabled: false,
      brandsDesktop: [entry(oid(505))],
      brandsMobile: [entry(oid(505))],
    }),
    rail(1305, {
      railId: 'paused',
      market: 'TH',
      position: 3,
      enabled: true,
      brandsDesktop: [entry(CURATED_PAUSED), entry(oid(520))],
      brandsMobile: [entry(CURATED_PAUSED)],
    }),
    rail(1306, {
      railId: 'trending',
      market: 'VN',
      position: 0,
      enabled: true,
      brandsDesktop: [entry(oid(506))],
      brandsMobile: [entry(oid(507))],
    }),
    rail(1307, {
      railId: 'legacy',
      position: 0,
      enabled: true,
      brandsDesktop: [entry(oid(508))],
      brandsMobile: [entry(oid(509))],
    }),
    rail(1308, {
      railId: 'null-market',
      market: null,
      position: 0,
      enabled: true,
      brandsDesktop: [entry(oid(510))],
      brandsMobile: [entry(oid(510))],
    }),
  ]) {
    await insertPgLandingRailConfig(pool, schema, row);
  }
}

async function seedTopBrands(pool: Pool, schema: string): Promise<void> {
  for (const row of OFFERS) {
    await insertPgOffer(pool, schema, row);
  }
  for (const row of BRANDS) {
    await insertPgBrand(pool, schema, row);
  }
  await insertPgTopBrandConfig(pool, schema, {
    id: oid(1401).toHexString(),
    market: 'TH',
    brands: [entry(CURATED_ONE)],
    brandsDesktop: [
      entry(CURATED_ONE),
      entry(CURATED_TWO),
      entry(CURATED_PAUSED),
    ],
    brandsMobile: [entry(CURATED_TWO)],
  });
  await insertPgTopBrandConfig(pool, schema, {
    id: oid(1402).toHexString(),
    market: 'VN',
    brandsDesktop: [entry(oid(506))],
    brandsMobile: [],
  });
  await insertPgTopBrandConfig(pool, schema, {
    id: oid(1403).toHexString(),
    market: 'ID',
    brandsDesktop: [{ offerId: 'not-an-id', cashback: '' }],
    brandsMobile: [entry(oid(507))],
  });
  await insertPgTopBrandConfig(pool, schema, {
    id: oid(1404).toHexString(),
    brands: [entry(oid(508)), entry(CURATED_ONE)],
  });
  for (const row of rankedConversions()) {
    await insertPgConversion(pool, schema, row);
  }
}

describePgOfferRecorded(
  'offer public CMS and landing rails PG19 recorded parity (#6463 Part 8)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    beforeAll(async () => {
      const warnLog = loggerWarnLog();
      const booted = await bootPgOfferApp({
        modules: [OfferPublicCmsPgRecordedModule],
        guards: [],
        user: {},
        env: RECORDED_ENV,
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date(RECORDED_AT));
      closeApp = booted.close;
      pool = booted.pool;
      await seedCms(pool, schema);
      const runner = pgOfferRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(__dirname, '../test-support/recorded/offer-public-cms'),
        { effects: { warnings: warnLog } },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(unreplayed(), 'offer-public-cms', undefined);
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    async function failing(
      name: string,
      req: RecordedRequest,
      method: AdapterMethod,
      nth = 1,
    ): Promise<void> {
      const restore = failCall(method, nth);
      try {
        await replay(name, req);
      } finally {
        restore();
      }
    }

    it.each([
      ['01-banner-home-vn-found', get('/offer/banner-home?country=VN')],
      ['02-banner-home-my-stops', get('/offer/banner-home?country=MY')],
      ['03-banner-home-sg-keeps-thai', get('/offer/banner-home?country=SG')],
      ['04-banner-home-absent-country', get('/offer/banner-home')],
      ['05-banner-home-blank-country', get('/offer/banner-home?country=')],
      ['06-banner-home-lowercase-th', get('/offer/banner-home?country=th')],
      ['07-banner-home-unknown-country', get('/offer/banner-home?country=ZZ')],
    ])('%s', (name, req) => replay(name, req));

    it('08-banner-home-store-failure', () =>
      failing(
        '08-banner-home-store-failure',
        get('/offer/banner-home?country=TH'),
        'findHomeBanner',
      ));

    it('09-banner-home-second-read-fails', () =>
      failing(
        '09-banner-home-second-read-fails',
        get('/offer/banner-home?country=SG'),
        'findHomeBanner',
        2,
      ));

    it.each([
      [
        '10-page-banner-vn-found',
        get('/offer/banner-specific-page/product-discovery?country=VN'),
      ],
      [
        '11-page-banner-legacy-untagged',
        get('/offer/banner-specific-page/product-discovery'),
      ],
      [
        '12-page-banner-vn-stops-without-fallback',
        get('/offer/banner-specific-page/all-shops?country=VN'),
      ],
      [
        '13-page-banner-sg-keeps-thai',
        get('/offer/banner-specific-page/all-shops?country=SG'),
      ],
      [
        '14-page-banner-all-brands-falls-back-to-legacy',
        get('/offer/banner-specific-page/all-brands'),
      ],
      [
        '15-all-brand-page-falls-back-to-legacy',
        get('/offer/banner-all-brand-page'),
      ],
      [
        '16-page-banner-all-brands-my-falls-back-to-legacy',
        get('/offer/banner-specific-page/all-brands?country=MY'),
      ],
      [
        '17-page-banner-all-brands-unknown-country',
        get('/offer/banner-specific-page/all-brands?country=ZZ'),
      ],
      [
        '18-page-banner-unknown-country',
        get('/offer/banner-specific-page/all-shops?country=ZZ'),
      ],
    ])('%s', (name, req) => replay(name, req));

    it('19-page-banner-store-failure', () =>
      failing(
        '19-page-banner-store-failure',
        get('/offer/banner-specific-page/all-shops?country=TH'),
        'findPageBanner',
      ));

    it('20-page-banner-legacy-collection-store-failure', () =>
      failing(
        '20-page-banner-legacy-collection-store-failure',
        get('/offer/banner-all-brand-page'),
        'findLegacyAllBrandsBanner',
      ));

    it.each([
      ['21-landing-rails-th', get('/offer/landing-rails?country=TH')],
      ['22-landing-rails-vn', get('/offer/landing-rails?country=VN')],
      [
        '23-landing-rails-my-legacy-set',
        get('/offer/landing-rails?country=MY'),
      ],
    ])('%s', (name, req) => replay(name, req));

    it('24-landing-rails-store-failure', () =>
      failing(
        '24-landing-rails-store-failure',
        get('/offer/landing-rails?country=TH'),
        'findEnabledLandingRails',
      ));

    it('25-landing-rails-legacy-read-fails', () =>
      failing(
        '25-landing-rails-legacy-read-fails',
        get('/offer/landing-rails?country=MY'),
        'findEnabledLandingRails',
        2,
      ));

    it('26-landing-rails-offer-read-fails', () =>
      failing(
        '26-landing-rails-offer-read-fails',
        get('/offer/landing-rails?country=TH'),
        'findLiveCardOffersByIds',
      ));

    it('27-landing-rails-brand-read-fails', () =>
      failing(
        '27-landing-rails-brand-read-fails',
        get('/offer/landing-rails?country=TH'),
        'findCardBrands',
      ));

    it('28-landing-rails-my-none-at-all', async () => {
      await pool.query(
        `DELETE FROM "${schema}".landing_rail_configs WHERE id = $1`,
        [oid(1307).toHexString()],
      );
      await replay(
        '28-landing-rails-my-none-at-all',
        get('/offer/landing-rails?country=MY'),
      );
    });

    it('29-banner-home-th-legacy-untagged', async () => {
      await pool.query(`DELETE FROM "${schema}".banners WHERE id = $1`, [
        oid(1001).toHexString(),
      ]);
      await replay(
        '29-banner-home-th-legacy-untagged',
        get('/offer/banner-home?country=TH'),
      );
    });

    it('30-banner-home-sg-legacy-untagged', () =>
      replay(
        '30-banner-home-sg-legacy-untagged',
        get('/offer/banner-home?country=SG'),
      ));
  },
);

describePgOfferRecorded(
  'offer top brands and the conversion fill PG19 recorded parity (#6463 Part 8)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    beforeAll(async () => {
      const warnLog = loggerWarnLog();
      const booted = await bootPgOfferApp({
        modules: [OfferPublicCmsPgRecordedModule],
        guards: [],
        user: {},
        env: RECORDED_ENV,
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date(RECORDED_AT));
      closeApp = booted.close;
      pool = booted.pool;
      await seedTopBrands(pool, schema);
      const runner = pgOfferRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(
          __dirname,
          '../test-support/recorded/offer-public-cms-top-brands',
        ),
        { effects: { warnings: warnLog } },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(
            unreplayed(),
            'offer-public-cms-top-brands',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    const at = (minutes: number) =>
      jest.setSystemTime(new Date(RECORDED_AT + minutes * MINUTE));

    async function failing(
      name: string,
      req: RecordedRequest,
      method: AdapterMethod,
      nth = 1,
    ): Promise<void> {
      const restore = failCall(method, nth);
      try {
        await replay(name, req);
      } finally {
        restore();
      }
    }

    it('01-top-brands-th-fill-ranks-conversions', () =>
      replay(
        '01-top-brands-th-fill-ranks-conversions',
        get('/offer/top-brands?country=TH'),
      ));

    it('02-top-brands-th-fill-from-cache', () =>
      replay(
        '02-top-brands-th-fill-from-cache',
        get('/offer/top-brands?country=TH'),
      ));

    it('03-top-brands-vn-own-curation-fill-from-cache', () =>
      replay(
        '03-top-brands-vn-own-curation-fill-from-cache',
        get('/offer/top-brands?country=VN'),
      ));

    it('04-top-brands-my-legacy-document-fills-without-its-brands-list', () =>
      replay(
        '04-top-brands-my-legacy-document-fills-without-its-brands-list',
        get('/offer/top-brands?country=MY'),
      ));

    it('05-top-brands-id-curated-id-not-an-object-id', () =>
      replay(
        '05-top-brands-id-curated-id-not-an-object-id',
        get('/offer/top-brands?country=ID'),
      ));

    it('06-top-brands-config-read-fails', () =>
      failing(
        '06-top-brands-config-read-fails',
        get('/offer/top-brands?country=TH'),
        'findTopBrandConfig',
      ));

    it('07-top-brands-legacy-config-read-fails', () =>
      failing(
        '07-top-brands-legacy-config-read-fails',
        get('/offer/top-brands?country=MY'),
        'findTopBrandConfig',
        2,
      ));

    it('08-top-brands-curated-offer-read-fails', () =>
      failing(
        '08-top-brands-curated-offer-read-fails',
        get('/offer/top-brands?country=TH'),
        'findLiveCardOffersByIds',
      ));

    it('09-top-brands-fill-offer-read-fails', () =>
      failing(
        '09-top-brands-fill-offer-read-fails',
        get('/offer/top-brands?country=TH'),
        'findLiveCardOffersByOfferIds',
      ));

    it('10-top-brands-curated-brand-read-fails', () =>
      failing(
        '10-top-brands-curated-brand-read-fails',
        get('/offer/top-brands?country=TH'),
        'findCardBrands',
      ));

    it('11-top-brands-fill-brand-read-fails', () =>
      failing(
        '11-top-brands-fill-brand-read-fails',
        get('/offer/top-brands?country=TH'),
        'findCardBrands',
        2,
      ));

    it('12-top-brands-th-cache-expired-ranks-again', async () => {
      at(11);
      await replay(
        '12-top-brands-th-cache-expired-ranks-again',
        get('/offer/top-brands?country=TH'),
      );
    });

    it('13-top-brands-ranking-fails-and-is-not-cached', async () => {
      at(22);
      await failing(
        '13-top-brands-ranking-fails-and-is-not-cached',
        get('/offer/top-brands?country=TH'),
        'rankApprovedConversionOfferIds',
      );
    });

    it('14-top-brands-after-a-failed-ranking-ranks-again', () =>
      replay(
        '14-top-brands-after-a-failed-ranking-ranks-again',
        get('/offer/top-brands?country=TH'),
      ));

    it('15-top-brands-empty-ranking', async () => {
      await pool.query(`DELETE FROM "${schema}".conversions`);
      at(33);
      await replay(
        '15-top-brands-empty-ranking',
        get('/offer/top-brands?country=TH'),
      );
    });

    it('16-top-brands-empty-ranking-is-cached', () =>
      replay(
        '16-top-brands-empty-ranking-is-cached',
        get('/offer/top-brands?country=TH'),
      ));
  },
);
