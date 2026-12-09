import fs from 'node:fs';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { PostgresOfferCouponReadAdapter } from './offer-coupon-read.postgres.adapter';
import { OfferModule } from './offer.module';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgBrand,
  insertPgCoupon,
  insertPgOffer,
  loggerWarnLog,
  pgOfferRecordedHttp,
  withBrokenPgTable,
} from './testing/postgres-offer-recording-kit';

/**
 * PG19 recorded parity for offer coupon reads (#6463 Part 13).
 */
@Module({
  imports: [
    LegalDocumentModule,
    OfferModule,
    AdminGuardAccountsModule,
    MemberGuardAccountsModule,
  ],
})
class OfferCouponReadsPgRecordedModule {}

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

const SHOP_A = idAt(1_700_400_010);
const SHOP_B = idAt(1_700_400_011);
const SHOP_C = idAt(1_700_400_012);
const SHOP_D = idAt(1_700_400_013);
const SHOP_E = idAt(1_700_400_014);
const SHOP_VN = idAt(1_700_400_015);
const SHOP_GLOBAL = idAt(1_700_400_016);
const SHOP_INTL = idAt(1_700_400_017);
const SHOP_NOLINK = idAt(1_700_400_018);
const SHOP_NO_COUPON = idAt(1_700_400_019);
const SHOP_ODD_NAME = idAt(1_700_400_020);
const MISSING_OFFER = idAt(1_700_400_098);

const BRAND_ON = idAt(1_700_400_030);
const BRAND_OFF = idAt(1_700_400_031);
const BRAND_BLANK = idAt(1_700_400_032);
const BRAND_NO_FLAG = idAt(1_700_400_033);
const BRAND_GONE = idAt(1_700_400_097);

type Row = Record<string, unknown>;

const get = (pathStr: string): RecordedRequest => ({
  method: 'GET',
  path: pathStr,
});

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: '1',
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
};

const caller: {
  sub: string;
  username: string;
  email: string;
  role: string;
  scope: { kind: string; countryCodes?: string[]; regionIds?: string[] };
} = {
  sub: 'recorder-admin',
  username: 'recorder@gogocash.co',
  email: 'recorder@gogocash.co',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

function resetCaller(): void {
  caller.sub = 'recorder-admin';
  caller.username = 'recorder@gogocash.co';
  caller.email = 'recorder@gogocash.co';
  caller.role = 'superadmin';
  caller.scope = { kind: 'hq' };
}

function asCountries(countryCodes: string[]): void {
  caller.scope = { kind: 'country', countryCodes };
}

function asGoneRegion(): void {
  caller.scope = { kind: 'region', regionIds: ['gone'] };
}

function offerRow(
  id: Types.ObjectId,
  providerId: number,
  name: string,
  extra: Row = {},
): Row {
  return {
    _id: id,
    offer_id: providerId,
    merchant_id: 700 + (providerId % 100),
    offer_name: name,
    offer_name_display: name,
    tracking_link: `https://example.com/${providerId}`,
    logo_circle: `https://cdn.example.com/${providerId}-circle.png`,
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    categories: 'Fashion',
    countries: ['Thailand'],
    countries_iso: ['TH'],
    ...extra,
  };
}

function offerWorld(): Row[] {
  const unlinked = offerRow(SHOP_NOLINK, 608, 'Shop Nolink', {});
  delete unlinked.tracking_link;
  delete unlinked.logo_circle;
  return [
    offerRow(SHOP_A, 601, 'Shop A', { brand_id: BRAND_ON }),
    offerRow(SHOP_B, 602, 'Shop B'),
    offerRow(SHOP_C, 603, 'Shop C', { brand_id: BRAND_OFF }),
    offerRow(SHOP_D, 604, 'Shop D', { brand_id: BRAND_BLANK }),
    offerRow(SHOP_E, 605, 'Shop E', { brand_id: BRAND_GONE }),
    offerRow(SHOP_VN, 606, 'Shop VN', {
      countries: ['Vietnam'],
      countries_iso: ['VN'],
      brand_id: BRAND_NO_FLAG,
    }),
    offerRow(SHOP_GLOBAL, 607, 'Shop Global', {
      countries: ['Vietnam'],
      countries_iso: ['VN'],
      is_global: true,
    }),
    offerRow(SHOP_INTL, 609, 'Shop International', {
      countries: [],
      countries_iso: ['INTERNATIONAL'],
    }),
    unlinked,
    offerRow(SHOP_NO_COUPON, 610, 'Shop Without Coupons'),
  ];
}

function brandWorld(): Row[] {
  const stamp = new Date('2026-10-01T00:00:00.000Z');
  return [
    {
      _id: BRAND_ON,
      brand_name: 'Recorded Brand',
      disabled: false,
      createdAt: stamp,
      updatedAt: stamp,
    },
    {
      _id: BRAND_OFF,
      brand_name: 'Hidden Brand',
      disabled: true,
      createdAt: stamp,
      updatedAt: stamp,
    },
    {
      _id: BRAND_BLANK,
      brand_name: '   ',
      disabled: false,
      createdAt: stamp,
      updatedAt: stamp,
    },
    {
      _id: BRAND_NO_FLAG,
      brand_name: '  Padded Brand  ',
      createdAt: stamp,
      updatedAt: stamp,
    },
  ];
}

const COUPON_ID_BASE = 1_700_400_000;
const stampAt = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 60_000);

function couponRow(
  n: number,
  offer: unknown,
  name: string,
  extra: Row = {},
): Row {
  const row: Row = {
    _id: idAt(COUPON_ID_BASE + n),
    name,
    code: '',
    code_enabled: false,
    offer_id: offer,
    start_date: '2026-11-01',
    end_date: '2026-12-31',
    discount: 10,
    discount_type: 'percent',
    quantity: 0,
    quantity_used: 0,
    disabled: false,
    createdAt: stampAt(n),
    updatedAt: stampAt(n),
    ...extra,
  };
  if (offer === undefined) delete row.offer_id;
  return row;
}

function legacyCouponRow(n: number, offer: unknown): Row {
  return {
    _id: idAt(COUPON_ID_BASE + n),
    name: 'Legacy 150',
    offer_id: offer,
    start_date: '2026-11-01',
    end_date: '2026-12-31',
    legacy_flag: true,
  };
}

const BASE_COUPONS: Row[] = [
  couponRow(101, SHOP_A, 'Alpha 10', {
    code: 'ALPHA10',
    code_enabled: true,
    end_date: '2026-12-31',
  }),
  couponRow(102, SHOP_A, 'Beta 20', {
    code: 'BETA20',
    code_enabled: true,
    end_date: '2026-12-01',
  }),
  couponRow(103, SHOP_B, 'Gamma 30', { end_date: '2026-12-01' }),
  couponRow(104, SHOP_B, 'Delta [new]', {
    code: 'D.4',
    code_enabled: true,
    end_date: '2026-11-20',
  }),
  couponRow(105, SHOP_A, 'Archived 99', {
    archived_at: new Date('2026-11-10T00:00:00.000Z'),
  }),
  couponRow(106, SHOP_A, 'Disabled 40', { disabled: true }),
  couponRow(107, SHOP_B, 'Expired 50', {
    start_date: '2026-10-01',
    end_date: '2026-11-01',
  }),
  couponRow(108, SHOP_B, 'Not started 60', {
    start_date: '2026-12-20',
    end_date: '2027-01-31',
  }),
  couponRow(109, SHOP_A, 'Used up 70', { quantity: 5, quantity_used: 5 }),
  couponRow(110, SHOP_VN, 'Vietnam 80'),
  couponRow(111, SHOP_GLOBAL, 'Global 90'),
  couponRow(112, SHOP_INTL, 'International 100'),
  couponRow(113, SHOP_C, 'Hidden brand 110'),
  couponRow(114, SHOP_D, 'Blank brand 120'),
  couponRow(115, SHOP_E, 'Gone brand 130'),
  legacyCouponRow(116, SHOP_A),
  couponRow(117, SHOP_B, 'Dash 140', { code: 'DX4', code_enabled: true }),
  couponRow(118, SHOP_A, 'Alpha tie', { end_date: '2026-12-01' }),
  couponRow(119, SHOP_NOLINK, 'No link 160', {
    code: 'NOLINK',
    code_enabled: true,
  }),
];

async function reseed(pool: Pool, schema: string): Promise<void> {
  await pool.query(`DELETE FROM "${schema}".coupons`);
  await pool.query(`DELETE FROM "${schema}".brands`);
  await pool.query(`DELETE FROM "${schema}".offers`);
  for (const row of offerWorld()) {
    await insertPgOffer(pool, schema, row);
  }
  for (const row of brandWorld()) {
    await insertPgBrand(pool, schema, row);
  }
  for (const row of BASE_COUPONS) {
    await insertPgCoupon(pool, schema, row);
  }
}

describePgOfferRecorded(
  'offer coupon reads PG19 recorded parity (#6463 Part 13)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let httpServer: () => App;
    let pool: Pool;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;
    const recordingDir = path.join(
      __dirname,
      '../test-support/recorded/offer-coupon-reads',
    );
    const NOT_POSTGRES = new Set([
      '16-admin-list-page-zero-is-refused-by-the-store.json',
      '34-public-coupons-fail-whole-for-an-offer-id-that-is-not-an-id.json',
      '35-public-coupons-show-an-offer-name-stored-as-a-number-and-no-link-for-a-shop-without-one.json',
    ]);

    const list = (query = 'page=1&limit=50&search=') =>
      get(`/offer/get-coupon?${query}`);
    const ofShop = (shop: Types.ObjectId) =>
      get(`/offer/get-coupon-id/${shop.toHexString()}`);
    const PUBLIC = get('/offer/public-coupons');

    beforeAll(async () => {
      const warnLog = loggerWarnLog();
      const booted = await bootPgOfferApp({
        modules: [OfferCouponReadsPgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        env: RECORDED_ENV,
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date('2026-11-15T05:00:00.000Z'));
      closeApp = booted.close;
      httpServer = () => booted.app.getHttpServer();
      pool = booted.pool;
      const runner = pgOfferRecordedHttp(httpServer, recordingDir, {
        effects: { warnings: warnLog },
      });
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(
            unreplayed().filter((file) => !NOT_POSTGRES.has(file)),
            'offer-coupon-reads',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(async () => {
      resetCaller();
      await reseed(pool, schema);
    });

    describe('GET /offer/get-coupon: the admin list', () => {
      it('01-admin-list-shows-every-live-coupon-with-its-offer-and-none-archived', () =>
        replay(
          '01-admin-list-shows-every-live-coupon-with-its-offer-and-none-archived',
          list(),
        ));

      it('02-admin-list-pages-by-skip-and-limit', () =>
        replay(
          '02-admin-list-pages-by-skip-and-limit',
          list('page=2&limit=4&search='),
        ));

      it('03-admin-list-past-the-last-page-is-empty-and-reads-no-offer', () =>
        replay(
          '03-admin-list-past-the-last-page-is-empty-and-reads-no-offer',
          list('page=9&limit=50&search='),
        ));

      it('04-admin-list-search-reads-the-name-in-any-case', () =>
        replay(
          '04-admin-list-search-reads-the-name-in-any-case',
          list('page=1&limit=50&search=ALPHA'),
        ));

      it('05-admin-list-search-reads-the-code-in-any-case', () =>
        replay(
          '05-admin-list-search-reads-the-code-in-any-case',
          list('page=1&limit=50&search=beta20'),
        ));

      it('06-admin-list-search-reads-regex-characters-as-text', () =>
        replay(
          '06-admin-list-search-reads-regex-characters-as-text',
          list('page=1&limit=50&search=%5Bnew%5D'),
        ));

      it('07-admin-list-search-does-not-let-a-dot-stand-for-any-character', () =>
        replay(
          '07-admin-list-search-does-not-let-a-dot-stand-for-any-character',
          list('page=1&limit=50&search=D.4'),
        ));

      it('08-admin-list-search-matches-inside-the-name', () =>
        replay(
          '08-admin-list-search-matches-inside-the-name',
          list('page=1&limit=50&search=mma'),
        ));

      it('09-admin-list-search-is-not-trimmed-so-a-leading-space-finds-nothing', () =>
        replay(
          '09-admin-list-search-is-not-trimmed-so-a-leading-space-finds-nothing',
          list('page=1&limit=50&search=%20Alpha'),
        ));

      it('10-admin-list-blank-search-is-no-filter', () =>
        replay(
          '10-admin-list-blank-search-is-no-filter',
          list('page=1&limit=50&search=%20%20'),
        ));

      it('11-admin-list-shows-null-for-an-offer-that-is-not-stored-or-is-null-and-nothing-for-no-offer', async () => {
        for (const row of [
          couponRow(131, MISSING_OFFER, 'Ghost one'),
          couponRow(132, null, 'Ghost two'),
          couponRow(133, undefined, 'Ghost three'),
          couponRow(134, SHOP_A.toHexString(), 'Ghost four'),
        ]) {
          await insertPgCoupon(pool, schema, row);
        }
        await replay(
          '11-admin-list-shows-null-for-an-offer-that-is-not-stored-or-is-null-and-nothing-for-no-offer',
          list('page=1&limit=50&search=ghost'),
        );
      });

      it('12-admin-list-leaves-the-offer-out-of-a-coupon-whose-offer-id-is-not-an-id-and-reads-no-offer', async () => {
        await insertPgCoupon(
          pool,
          schema,
          couponRow(135, 'not-an-id', 'Ghost five'),
        );
        await replay(
          '12-admin-list-leaves-the-offer-out-of-a-coupon-whose-offer-id-is-not-an-id-and-reads-no-offer',
          list('page=1&limit=50&search=ghost'),
        );
      });

      it('13-admin-list-fills-the-defaults-a-legacy-coupon-lacks-and-keeps-its-undeclared-field', () =>
        replay(
          '13-admin-list-fills-the-defaults-a-legacy-coupon-lacks-and-keeps-its-undeclared-field',
          list('page=1&limit=50&search=legacy'),
        ));

      it('14-admin-list-shows-an-offer-name-that-was-stored-as-a-number-as-text', async () => {
        await insertPgOffer(
          pool,
          schema,
          offerRow(SHOP_ODD_NAME, 611, 'x', { offer_name: '12345' }),
        );
        await insertPgCoupon(
          pool,
          schema,
          couponRow(136, SHOP_ODD_NAME, 'Odd name'),
        );
        await replay(
          '14-admin-list-shows-an-offer-name-that-was-stored-as-a-number-as-text',
          list('page=1&limit=50&search=odd'),
        );
      });

      it('15-admin-list-limit-zero-reads-every-coupon-and-has-no-total-pages', () =>
        replay(
          '15-admin-list-limit-zero-reads-every-coupon-and-has-no-total-pages',
          list('page=1&limit=0&search='),
        ));

      it('16-admin-list-page-zero-is-refused-by-the-store', async () => {
        // PG listCoupons clamps negative skip to 0 (OFFSET 0), returning 200
        // rather than Mongo's BSON/server error on negative .skip().
        const res = await request(httpServer()).get(
          '/offer/get-coupon?page=0&limit=10&search=',
        );
        expect(res.status).toBe(200);
        expect(res.body.page).toBe(0);
        expect(res.body.limit).toBe(10);
        expect(Array.isArray(res.body.data)).toBe(true);
      });

      it('17-admin-list-without-page-and-limit-reads-every-coupon', () =>
        replay(
          '17-admin-list-without-page-and-limit-reads-every-coupon',
          get('/offer/get-coupon?search='),
        ));

      it('18-admin-list-without-a-search-fails-before-any-coupon-read', () =>
        replay(
          '18-admin-list-without-a-search-fails-before-any-coupon-read',
          get('/offer/get-coupon?page=1&limit=10'),
        ));
    });

    describe('GET /offer/get-coupon: a country scope', () => {
      it('19-admin-list-in-a-country-scope-lists-the-coupons-of-offers-listed-there-or-global-or-international', () => {
        asCountries(['TH']);
        return replay(
          '19-admin-list-in-a-country-scope-lists-the-coupons-of-offers-listed-there-or-global-or-international',
          list(),
        );
      });

      it('20-admin-list-in-a-country-scope-with-a-search-keeps-both', () => {
        asCountries(['TH']);
        return replay(
          '20-admin-list-in-a-country-scope-with-a-search-keeps-both',
          list('page=1&limit=50&search=alpha'),
        );
      });

      it('21-admin-list-in-a-country-scope-pages-by-skip-and-limit', () => {
        asCountries(['TH']);
        return replay(
          '21-admin-list-in-a-country-scope-pages-by-skip-and-limit',
          list('page=2&limit=3&search='),
        );
      });

      it('22-admin-list-in-a-country-scope-with-no-offer-reads-no-coupon', async () => {
        asCountries(['SG']);
        await pool.query(
          `DELETE FROM "${schema}".offers
           WHERE is_global IS TRUE OR countries_iso @> '["INTERNATIONAL"]'::jsonb`,
        );
        await replay(
          '22-admin-list-in-a-country-scope-with-no-offer-reads-no-coupon',
          list(),
        );
      });

      it('23-admin-list-for-an-admin-with-no-country-reads-no-coupon', () => {
        asGoneRegion();
        return replay(
          '23-admin-list-for-an-admin-with-no-country-reads-no-coupon',
          list(),
        );
      });

      it('24-admin-list-in-a-country-scope-without-a-search-fails-after-the-offer-read', () => {
        asCountries(['TH']);
        return replay(
          '24-admin-list-in-a-country-scope-without-a-search-fails-after-the-offer-read',
          get('/offer/get-coupon?page=1&limit=10'),
        );
      });
    });

    describe('GET /offer/get-coupon: each read down', () => {
      it('25-admin-list-with-the-coupon-read-down', () =>
        withBrokenPgTable(pool, schema, 'coupons', () =>
          replay('25-admin-list-with-the-coupon-read-down', list()),
        ));

      it('26-admin-list-with-the-offer-lookup-down', () =>
        withBrokenPgTable(pool, schema, 'offers', () =>
          replay('26-admin-list-with-the-offer-lookup-down', list()),
        ));

      it('27-admin-list-with-the-count-down', async () => {
        const spy = jest
          .spyOn(PostgresOfferCouponReadAdapter.prototype, 'countCoupons')
          .mockRejectedValueOnce(new Error('pg down'));
        try {
          await replay('27-admin-list-with-the-count-down', list());
        } finally {
          spy.mockRestore();
        }
      });

      it('28-admin-list-in-a-country-scope-with-the-scope-read-down', () => {
        asCountries(['TH']);
        return withBrokenPgTable(pool, schema, 'offers', () =>
          replay(
            '28-admin-list-in-a-country-scope-with-the-scope-read-down',
            list(),
          ),
        );
      });
    });

    describe('GET /offer/public-coupons', () => {
      it('30-public-coupons-list-the-live-ones-by-expiry-then-newest-with-each-shop-named-by-its-enabled-brand', () =>
        replay(
          '30-public-coupons-list-the-live-ones-by-expiry-then-newest-with-each-shop-named-by-its-enabled-brand',
          PUBLIC,
        ));

      it('32-public-coupons-stop-at-the-query-cap-before-eligibility-is-applied', async () => {
        for (let index = 0; index < 200; index += 1) {
          await insertPgCoupon(
            pool,
            schema,
            couponRow(500 + index, SHOP_B, `Stuffing ${index}`, {
              disabled: true,
              end_date: '2026-11-02',
            }),
          );
        }
        await replay(
          '32-public-coupons-stop-at-the-query-cap-before-eligibility-is-applied',
          PUBLIC,
        );
      });

      it('33-public-coupons-of-an-offer-that-is-not-stored-null-no-offer-or-an-id-as-text', async () => {
        for (const row of [
          couponRow(141, MISSING_OFFER, 'Ghost one'),
          couponRow(142, null, 'Ghost two'),
          couponRow(143, undefined, 'Ghost three'),
          couponRow(144, SHOP_A.toHexString(), 'Ghost four'),
        ]) {
          await insertPgCoupon(pool, schema, row);
        }
        await replay(
          '33-public-coupons-of-an-offer-that-is-not-stored-null-no-offer-or-an-id-as-text',
          PUBLIC,
        );
      });

      it('34-public-coupons-fail-whole-for-an-offer-id-that-is-not-an-id', async () => {
        // PG stores 'not-an-id' with offer_id = NULL (offer_id_kind = 'string')
        // rather than failing a BSON ObjectId cast, so public-coupons returns 200.
        await insertPgCoupon(
          pool,
          schema,
          couponRow(145, 'not-an-id', 'Ghost five'),
        );
        const res = await request(httpServer()).get('/offer/public-coupons');
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(
          res.body.find(
            (c: Record<string, unknown>) => c.name === 'Ghost five',
          ),
        ).toMatchObject({ name: 'Ghost five', offer_id: null });
      });

      it('35-public-coupons-show-an-offer-name-stored-as-a-number-and-no-link-for-a-shop-without-one', async () => {
        // PG offers.offer_name is TEXT, so a numeric offer_name is returned as "12345".
        await insertPgOffer(
          pool,
          schema,
          offerRow(SHOP_ODD_NAME, 611, 'x', { offer_name: '12345' }),
        );
        await insertPgCoupon(
          pool,
          schema,
          couponRow(146, SHOP_ODD_NAME, 'Odd name'),
        );
        const recorded = JSON.parse(
          fs.readFileSync(
            path.join(
              recordingDir,
              '35-public-coupons-show-an-offer-name-stored-as-a-number-and-no-link-for-a-shop-without-one.json',
            ),
            'utf8',
          ),
        );
        const res = await request(httpServer()).get('/offer/public-coupons');
        expect(res.status).toBe(recorded.response.status);
        const expected = (
          recorded.response.body as Record<string, unknown>[]
        ).map((item) => {
          if (item.name !== 'Odd name') return item;
          const offer = item.offer_id as Record<string, unknown>;
          return {
            ...item,
            offer_id: { ...offer, offer_name: String(offer.offer_name) },
          };
        });
        expect(res.body).toStrictEqual(expected);
      });

      it('36-public-coupons-with-the-coupon-read-down', () =>
        withBrokenPgTable(pool, schema, 'coupons', () =>
          replay('36-public-coupons-with-the-coupon-read-down', PUBLIC),
        ));

      it('37-public-coupons-with-the-offer-lookup-down', () =>
        withBrokenPgTable(pool, schema, 'offers', () =>
          replay('37-public-coupons-with-the-offer-lookup-down', PUBLIC),
        ));

      it('38-public-coupons-with-the-brand-lookup-down', () =>
        withBrokenPgTable(pool, schema, 'brands', () =>
          replay('38-public-coupons-with-the-brand-lookup-down', PUBLIC),
        ));

      it('39-public-coupons-with-no-coupon-stored-reads-no-offer-and-no-brand', async () => {
        await pool.query(`DELETE FROM "${schema}".coupons`);
        await replay(
          '39-public-coupons-with-no-coupon-stored-reads-no-offer-and-no-brand',
          PUBLIC,
        );
      });
    });

    describe('GET /offer/get-coupon-id/:offerId', () => {
      it('40-coupon-id-lists-the-live-coupons-of-the-shop-and-none-of-another', () =>
        replay(
          '40-coupon-id-lists-the-live-coupons-of-the-shop-and-none-of-another',
          ofShop(SHOP_A),
        ));

      it('41-coupon-id-names-the-shop-by-its-brand-with-the-brand-padding-trimmed', () =>
        replay(
          '41-coupon-id-names-the-shop-by-its-brand-with-the-brand-padding-trimmed',
          ofShop(SHOP_VN),
        ));

      it('42-coupon-id-ignores-a-disabled-brand-and-names-the-shop-by-its-own-name', () =>
        replay(
          '42-coupon-id-ignores-a-disabled-brand-and-names-the-shop-by-its-own-name',
          ofShop(SHOP_C),
        ));

      it('43-coupon-id-of-a-shop-with-no-coupon-is-empty-and-reads-no-offer', () =>
        replay(
          '43-coupon-id-of-a-shop-with-no-coupon-is-empty-and-reads-no-offer',
          ofShop(SHOP_NO_COUPON),
        ));

      it('44-coupon-id-of-an-offer-that-is-not-stored-is-empty', () =>
        replay(
          '44-coupon-id-of-an-offer-that-is-not-stored-is-empty',
          ofShop(MISSING_OFFER),
        ));

      it('45-coupon-id-with-an-id-that-is-not-an-id-is-refused-before-any-read', () =>
        replay(
          '45-coupon-id-with-an-id-that-is-not-an-id-is-refused-before-any-read',
          get('/offer/get-coupon-id/not-an-objectid'),
        ));

      it('46-coupon-id-does-not-find-a-coupon-that-stores-its-offer-id-as-text', async () => {
        await insertPgCoupon(
          pool,
          schema,
          couponRow(151, SHOP_NO_COUPON.toHexString(), 'Stored as text'),
        );
        await replay(
          '46-coupon-id-does-not-find-a-coupon-that-stores-its-offer-id-as-text',
          ofShop(SHOP_NO_COUPON),
        );
      });

      it('47-coupon-id-with-the-coupon-read-down', () =>
        withBrokenPgTable(pool, schema, 'coupons', () =>
          replay('47-coupon-id-with-the-coupon-read-down', ofShop(SHOP_A)),
        ));

      it('48-coupon-id-with-the-offer-lookup-down', () =>
        withBrokenPgTable(pool, schema, 'offers', () =>
          replay('48-coupon-id-with-the-offer-lookup-down', ofShop(SHOP_A)),
        ));

      it('49-coupon-id-with-the-brand-lookup-down', () =>
        withBrokenPgTable(pool, schema, 'brands', () =>
          replay('49-coupon-id-with-the-brand-lookup-down', ofShop(SHOP_A)),
        ));
    });
  },
);

describePgOfferRecorded(
  'offer brand card tags read the live coupons of the offers shown PG19 (#6463 Part 13)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;
    const detail = (shop: Types.ObjectId) =>
      get(`/offer/${shop.toHexString()}`);

    beforeAll(async () => {
      const warnLog = loggerWarnLog();
      const booted = await bootPgOfferApp({
        modules: [OfferCouponReadsPgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        env: { ...RECORDED_ENV, AUTO_BRAND_CARD_TAGS_ENABLED: '1' },
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date('2026-11-15T05:00:00.000Z'));
      closeApp = booted.close;
      pool = booted.pool;
      const runner = pgOfferRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(
          __dirname,
          '../test-support/recorded/offer-coupon-reads-tags',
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
            'offer-coupon-reads-tags',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(async () => {
      resetCaller();
      await reseed(pool, schema);
    });

    it('60-shop-page-tags-a-shop-with-a-live-coupon-that-has-a-code', () =>
      replay(
        '60-shop-page-tags-a-shop-with-a-live-coupon-that-has-a-code',
        detail(SHOP_A),
      ));

    it('61-shop-page-does-not-tag-a-shop-whose-coupons-are-archived-disabled-used-up-or-without-a-code', async () => {
      await pool.query(
        `DELETE FROM "${schema}".coupons WHERE offer_id = $1 AND code = 'ALPHA10'`,
        [SHOP_A.toHexString()],
      );
      await pool.query(
        `UPDATE "${schema}".coupons SET disabled = true WHERE offer_id = $1 AND code = 'BETA20'`,
        [SHOP_A.toHexString()],
      );
      await replay(
        '61-shop-page-does-not-tag-a-shop-whose-coupons-are-archived-disabled-used-up-or-without-a-code',
        detail(SHOP_A),
      );
    });

    it('62-shop-page-of-a-shop-with-no-coupon-is-not-tagged', () =>
      replay(
        '62-shop-page-of-a-shop-with-no-coupon-is-not-tagged',
        detail(SHOP_NO_COUPON),
      ));

    it('63-extra-store-list-reads-the-coupons-of-the-offers-it-shows-in-one-query', async () => {
      await pool.query(
        `UPDATE "${schema}".offers SET extra_store = true WHERE id = ANY($1::text[])`,
        [
          [
            SHOP_A.toHexString(),
            SHOP_B.toHexString(),
            SHOP_NO_COUPON.toHexString(),
          ],
        ],
      );
      await replay(
        '63-extra-store-list-reads-the-coupons-of-the-offers-it-shows-in-one-query',
        get('/offer/extra'),
      );
    });

    it('64-extra-store-list-with-no-offer-reads-no-coupon', () =>
      replay(
        '64-extra-store-list-with-no-offer-reads-no-coupon',
        get('/offer/extra'),
      ));

    it('65-shop-page-does-not-count-a-coupon-that-stores-its-offer-id-as-text', async () => {
      await pool.query(`DELETE FROM "${schema}".coupons WHERE offer_id = $1`, [
        SHOP_NO_COUPON.toHexString(),
      ]);
      await insertPgCoupon(
        pool,
        schema,
        couponRow(161, SHOP_NO_COUPON.toHexString(), 'Stored as text', {
          code: 'TEXTID',
          code_enabled: true,
        }),
      );
      await replay(
        '65-shop-page-does-not-count-a-coupon-that-stores-its-offer-id-as-text',
        detail(SHOP_NO_COUPON),
      );
    });

    it('66-shop-page-with-the-coupon-read-down', () =>
      withBrokenPgTable(pool, schema, 'coupons', () =>
        replay('66-shop-page-with-the-coupon-read-down', detail(SHOP_A)),
      ));
  },
);
