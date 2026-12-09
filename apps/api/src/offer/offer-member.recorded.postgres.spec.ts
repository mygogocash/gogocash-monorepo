import path from 'node:path';
import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import {
  MemoryRateLimitHitStore,
  setSharedRateLimitStore,
} from 'src/auth/rate-limit.store';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { OfferModule } from './offer.module';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgCoupon,
  insertPgDeeplink,
  insertPgFavoriteOffer,
  insertPgMissionOrder,
  insertPgOffer,
  insertPgUser,
  loggerWarnLog,
  pgOfferRecordedHttp,
  withBrokenPgTable,
} from './testing/postgres-offer-recording-kit';

/**
 * PG19 recorded parity for offer public-coupon and member routes (#6463 Part 2).
 */
@Module({
  imports: [LegalDocumentModule, OfferModule],
})
class OfferMemberPgRecordedModule {}

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
};

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

function resetMintedObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
  objectId.index = 0;
}

const MEMBER = idAt(1_700_100_001);
const EMPTY_MEMBER = idAt(1_700_100_002);
const MERGED_MEMBER = idAt(1_700_100_003);
const MISSING_USER = idAt(1_700_100_099);
const LIVE_OFFER = idAt(1_700_100_010);
const EXPIRED_OFFER = idAt(1_700_100_011);
const NAMELESS_OFFER = idAt(1_700_100_012);
const SOURCELESS_OFFER = idAt(1_700_100_013);
const MISSING_OFFER = idAt(1_700_100_098);
const LIVE_COUPON = idAt(1_700_100_020);
const EXPIRED_COUPON = idAt(1_700_100_021);
const DISABLED_COUPON = idAt(1_700_100_022);
const DEEPLINK = idAt(1_700_100_030);
const FAVORITE = idAt(1_700_100_040);
const CLAIM_ROW = idAt(1_700_100_050);
const PROVIDER_OFFER_ID = 501;

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (
  path: string,
  body: Record<string, unknown>,
): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const MY_OFFERS = post('/offer/my-offers', { page: 1, limit: 10 });
const claim = (
  offerId: Types.ObjectId,
  orderId: string,
  purchaseDate = '10-11-2026',
  amount = '1,250.50',
) =>
  post('/offer/saveMissingOrder', {
    offer_id: offerId.toHexString(),
    orderId,
    purchaseDate,
    note: 'Recorded claim.',
    amount,
  });

function offerRow(
  id: Types.ObjectId,
  name: string,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: id,
    offer_id: PROVIDER_OFFER_ID,
    merchant_id: 601,
    offer_name: name,
    offer_name_display: name,
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    countries: ['Thailand'],
    countries_iso: ['TH'],
    categories: 'Fashion',
    ...extra,
  };
}

function userRow(id: Types.ObjectId, name: string) {
  const slug = name.toLowerCase().replace(/\s+/g, '-');
  return {
    _id: id,
    id_firebase: `recorded-${slug}`,
    username: slug,
    name,
    email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`,
  };
}

async function seedCatalog(pool: Pool, schema: string): Promise<void> {
  for (const row of [
    offerRow(LIVE_OFFER, 'Recorded Shop'),
    offerRow(EXPIRED_OFFER, 'Expired Coupon Shop', { offer_id: 502 }),
    offerRow(NAMELESS_OFFER, '', {
      offer_id: 503,
      offer_name: '',
      offer_name_display: '',
    }),
    offerRow(SOURCELESS_OFFER, 'Sourceless Shop', {
      source: '',
      offer_id: null,
    }),
  ]) {
    await insertPgOffer(pool, schema, row);
  }
  for (const row of [
    {
      _id: LIVE_COUPON,
      name: 'Recorded 50',
      code: 'REC50',
      code_enabled: true,
      offer_id: LIVE_OFFER,
      start_date: '2026-11-01',
      end_date: '2026-11-30',
      quantity: 0,
      quantity_used: 0,
      disabled: false,
    },
    {
      _id: DISABLED_COUPON,
      name: 'Disabled coupon',
      offer_id: LIVE_OFFER,
      start_date: '2026-11-01',
      end_date: '2026-11-30',
      quantity: 0,
      quantity_used: 0,
      disabled: true,
    },
    {
      _id: EXPIRED_COUPON,
      name: 'Expired coupon',
      offer_id: EXPIRED_OFFER,
      start_date: '2026-10-01',
      end_date: '2026-10-31',
      quantity: 0,
      quantity_used: 0,
      disabled: false,
    },
  ]) {
    await insertPgCoupon(pool, schema, row);
  }
}

async function seedMember(pool: Pool, schema: string): Promise<void> {
  for (const row of [
    userRow(MEMBER, 'Recorded Member'),
    userRow(EMPTY_MEMBER, 'Empty Member'),
    {
      ...userRow(MERGED_MEMBER, 'Merged Member'),
      merged_into_user_id: MEMBER,
    },
  ]) {
    await insertPgUser(pool, schema, row);
  }
  await insertPgDeeplink(pool, schema, {
    _id: DEEPLINK,
    offer_id: PROVIDER_OFFER_ID,
    merchant_id: 601,
    user_id: MEMBER,
    deeplink: 'https://example.com/recorded-shop',
    source: 'involve',
  });
}

describePgOfferRecorded(
  'offer public coupons and guest member routes PG19 recorded parity (#6463 Part 2)',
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
        modules: [
          AdminGuardAccountsModule,
          MemberGuardAccountsModule,
          OfferMemberPgRecordedModule,
        ],
        guards: [],
        user: {},
        env: RECORDED_ENV,
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date('2026-11-15T05:00:00.000Z'));
      closeApp = booted.close;
      pool = booted.pool;
      await seedCatalog(pool, schema);
      const runner = pgOfferRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(__dirname, '../test-support/recorded/offer-member-public'),
        { effects: { warnings: warnLog } },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed)
          checkEveryStepReplayed(
            unreplayed(),
            'offer-member-public',
            undefined,
          );
      } finally {
        if (closeApp) await closeApp();
      }
    });

    it('01-public-coupons-found', () =>
      replay('01-public-coupons-found', get('/offer/public-coupons')));

    it('02-public-coupons-store-failure', () =>
      withBrokenPgTable(pool, schema, 'coupons', () =>
        replay('02-public-coupons-store-failure', get('/offer/public-coupons')),
      ));

    it('03-coupon-id-found', () =>
      replay(
        '03-coupon-id-found',
        get(`/offer/get-coupon-id/${LIVE_OFFER.toHexString()}`),
      ));

    it('04-coupon-id-invalid', () =>
      replay(
        '04-coupon-id-invalid',
        get('/offer/get-coupon-id/not-an-objectid'),
      ));

    it('05-coupon-id-missing', () =>
      replay(
        '05-coupon-id-missing',
        get(`/offer/get-coupon-id/${MISSING_OFFER.toHexString()}`),
      ));

    it('06-coupon-id-expired-hidden', () =>
      replay(
        '06-coupon-id-expired-hidden',
        get(`/offer/get-coupon-id/${EXPIRED_OFFER.toHexString()}`),
      ));

    it('07-coupon-id-store-failure', () =>
      withBrokenPgTable(pool, schema, 'coupons', () =>
        replay(
          '07-coupon-id-store-failure',
          get(`/offer/get-coupon-id/${LIVE_OFFER.toHexString()}`),
        ),
      ));

    it.each([
      ['08-my-offers-guest', MY_OFFERS],
      [
        '09-favorite-guest',
        post(`/offer/favorite/${LIVE_OFFER.toHexString()}`, {}),
      ],
      ['10-favorites-guest', get('/offer/favorite/1/10')],
      ['11-save-missing-order-guest', claim(LIVE_OFFER, 'ORD-GUEST')],
      [
        '12-missing-order-list-guest',
        post('/offer/missing-order', { page: 1, limit: 10 }),
      ],
    ] as Array<[string, RecordedRequest]>)('%s', (name, req) =>
      replay(name, req),
    );
  },
);

describePgOfferRecorded(
  'offer member routes PG19 guard-stubbed recorded parity (#6463 Part 2)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    const caller = { sub: MEMBER.toHexString() };
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let httpServer: () => App;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    beforeAll(async () => {
      const warnLog = loggerWarnLog();
      const booted = await bootPgOfferApp({
        modules: [
          AdminGuardAccountsModule,
          MemberGuardAccountsModule,
          OfferMemberPgRecordedModule,
        ],
        guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
        user: caller,
        env: RECORDED_ENV,
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date('2026-11-15T05:00:00.000Z'));
      closeApp = booted.close;
      pool = booted.pool;
      httpServer = () => booted.app.getHttpServer();
      await seedCatalog(pool, schema);
      await seedMember(pool, schema);
      setSharedRateLimitStore(new MemoryRateLimitHitStore());
      const runner = pgOfferRecordedHttp(
        httpServer,
        path.join(__dirname, '../test-support/recorded/offer-member'),
        { effects: { warnings: warnLog } },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      setSharedRateLimitStore(undefined);
      try {
        if (unreplayed)
          checkEveryStepReplayed(unreplayed(), 'offer-member', undefined);
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(async () => {
      caller.sub = MEMBER.toHexString();
      resetMintedObjectIds();
      await pool.query(`DELETE FROM "${schema}".favorite_offers`);
      await pool.query(`DELETE FROM "${schema}".mission_orders`);
      setSharedRateLimitStore(new MemoryRateLimitHitStore());
    });

    it('01-my-offers-found', () => replay('01-my-offers-found', MY_OFFERS));

    it('02-my-offers-empty', () => {
      caller.sub = EMPTY_MEMBER.toHexString();
      return replay('02-my-offers-empty', MY_OFFERS);
    });

    it('03-my-offers-user-missing', () => {
      caller.sub = MISSING_USER.toHexString();
      return replay('03-my-offers-user-missing', MY_OFFERS);
    });

    it('04-my-offers-invalid-body', () =>
      replay(
        '04-my-offers-invalid-body',
        post('/offer/my-offers', { page: 0, limit: 10 }),
      ));

    it('05-my-offers-store-failure', () =>
      withBrokenPgTable(pool, schema, 'deeplinks', () =>
        replay('05-my-offers-store-failure', MY_OFFERS),
      ));

    it('06-favorite-added', () =>
      replay(
        '06-favorite-added',
        post(`/offer/favorite/${LIVE_OFFER.toHexString()}`, {}),
      ));

    it('07-favorite-removed', async () => {
      await insertPgFavoriteOffer(pool, schema, {
        _id: FAVORITE,
        user_id: MEMBER,
        offer_id: LIVE_OFFER,
      });
      await replay(
        '07-favorite-removed',
        post(`/offer/favorite/${LIVE_OFFER.toHexString()}`, {}),
      );
    });

    it('08-favorite-invalid-offer-id', () =>
      replay(
        '08-favorite-invalid-offer-id',
        post('/offer/favorite/not-an-objectid', {}),
      ));

    it('09-favorites-found', async () => {
      await insertPgFavoriteOffer(pool, schema, {
        _id: FAVORITE,
        user_id: MEMBER,
        offer_id: LIVE_OFFER,
      });
      await replay('09-favorites-found', get('/offer/favorite/1/10'));
    });

    it('10-favorites-empty', () => {
      caller.sub = EMPTY_MEMBER.toHexString();
      return replay('10-favorites-empty', get('/offer/favorite/1/10'));
    });

    it('11-favorites-page-clamped', () =>
      replay('11-favorites-page-clamped', get('/offer/favorite/foo/10')));

    it('12-favorite-store-failure', () =>
      withBrokenPgTable(pool, schema, 'favorite_offers', () =>
        replay(
          '12-favorite-store-failure',
          post(`/offer/favorite/${LIVE_OFFER.toHexString()}`, {}),
        ),
      ));

    it('13-missing-order-saved', () =>
      replay('13-missing-order-saved', claim(LIVE_OFFER, 'ORD-1001')));

    it('14-missing-order-invalid-body', () =>
      replay(
        '14-missing-order-invalid-body',
        post('/offer/saveMissingOrder', {}),
      ));

    it('15-missing-order-amount-rejected', () =>
      replay(
        '15-missing-order-amount-rejected',
        claim(LIVE_OFFER, 'ORD-AMOUNT', '10-11-2026', '10 baht'),
      ));

    it('16-missing-order-offer-missing', () =>
      replay(
        '16-missing-order-offer-missing',
        claim(MISSING_OFFER, 'ORD-404'),
      ));

    it('17-missing-order-user-missing', () => {
      caller.sub = MISSING_USER.toHexString();
      return replay(
        '17-missing-order-user-missing',
        claim(LIVE_OFFER, 'ORD-NO-USER'),
      );
    });

    it('18-missing-order-merged-account', () => {
      caller.sub = MERGED_MEMBER.toHexString();
      return replay(
        '18-missing-order-merged-account',
        claim(LIVE_OFFER, 'ORD-MERGED'),
      );
    });

    it('19-missing-order-offer-nameless', () =>
      replay(
        '19-missing-order-offer-nameless',
        claim(NAMELESS_OFFER, 'ORD-NAME'),
      ));

    it('20-missing-order-offer-source-missing', () =>
      replay(
        '20-missing-order-offer-source-missing',
        claim(SOURCELESS_OFFER, 'ORD-SOURCE'),
      ));

    it('21-missing-order-date-outside-window', () =>
      replay(
        '21-missing-order-date-outside-window',
        claim(LIVE_OFFER, 'ORD-OLD', '01-08-2026'),
      ));

    it('22-missing-order-already-claimed', async () => {
      await insertPgMissionOrder(pool, schema, {
        _id: CLAIM_ROW,
        user_id: MEMBER,
        offer_id: LIVE_OFFER,
        order_id: 'ORD-2002',
        status: 'pending',
        schema_version: 2,
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: PROVIDER_OFFER_ID,
          name: 'Recorded Shop',
        },
        createdAt: new Date('2026-11-15T05:00:00.000Z'),
      });
      await replay(
        '22-missing-order-already-claimed',
        claim(LIVE_OFFER, 'ORD-2002'),
      );
    });

    it('23-missing-order-store-failure', () =>
      withBrokenPgTable(pool, schema, 'offers', () =>
        replay('23-missing-order-store-failure', claim(LIVE_OFFER, 'ORD-DOWN')),
      ));

    it('24-missing-order-rate-limited', async () => {
      for (let hit = 0; hit < 10; hit += 1) {
        await request(httpServer())
          .post('/offer/saveMissingOrder')
          .send({})
          .expect(400);
      }
      await replay(
        '24-missing-order-rate-limited',
        claim(LIVE_OFFER, 'ORD-LIMIT'),
      );
    });

    it('25-missing-order-list-found', async () => {
      await insertPgMissionOrder(pool, schema, {
        _id: CLAIM_ROW,
        user_id: MEMBER,
        offer_id: LIVE_OFFER,
        order_id: 'ORD-3003',
        order_amount: 1250.5,
        currency: 'THB',
        purchase_date: new Date('2026-11-10T00:00:00.000Z'),
        remarks: 'Recorded claim.',
        status: 'pending',
        schema_version: 2,
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: PROVIDER_OFFER_ID,
          name: 'Recorded Shop',
        },
        createdAt: new Date('2026-11-15T05:00:00.000Z'),
      });
      await replay(
        '25-missing-order-list-found',
        post('/offer/missing-order', {
          page: 1,
          limit: 10,
          search: 'ORD-3003',
        }),
      );
    });

    it('26-missing-order-list-search-missing', async () => {
      await insertPgMissionOrder(pool, schema, {
        _id: CLAIM_ROW,
        user_id: MEMBER,
        offer_id: LIVE_OFFER,
        order_id: 'ORD-3003',
        status: 'pending',
        schema_version: 2,
        createdAt: new Date('2026-11-15T05:00:00.000Z'),
      });
      await replay(
        '26-missing-order-list-search-missing',
        post('/offer/missing-order', {
          page: 1,
          limit: 10,
          search: 'NO-SUCH-ORDER',
        }),
      );
    });

    it('27-missing-order-list-invalid-body', () =>
      replay(
        '27-missing-order-list-invalid-body',
        post('/offer/missing-order', { page: 1, limit: 0 }),
      ));

    it('28-missing-order-list-store-failure', () =>
      withBrokenPgTable(pool, schema, 'mission_orders', () =>
        replay(
          '28-missing-order-list-store-failure',
          post('/offer/missing-order', { page: 1, limit: 10, search: '' }),
        ),
      ));
  },
);
