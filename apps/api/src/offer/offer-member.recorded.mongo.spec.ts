import { Module } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';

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
 * #6463 Part 2: member offers, favorites, missing orders and public coupons,
 * recorded on the offer module before any of it moves behind the data-access
 * layer. The real OfferModule on a throwaway replica set
 * (`npm run test:mongo`). No port, no adapter, no service edit.
 *
 * Plan names that are not Nest routes are not called. The routes below are
 * the ones that exist, and the service method each one returns:
 *
 * - POST /offer/my-offers -> OfferService.findMyOffer
 *   (there is no GET /offer/my-offers)
 * - POST /offer/favorite/:offerId -> OfferService.favoriteOfferByUser
 *   (there is no POST /offer/favorite)
 * - GET /offer/favorite/:page/:limit -> OfferService.getFavoriteOfferByUser
 *   (there is no GET /offer/favorite)
 * - POST /offer/saveMissingOrder -> OfferService.saveMissingOrder
 *   (there is no POST /offer/missing-order for the write)
 * - POST /offer/missing-order -> OfferService.getMissingOrder
 *   (there is no GET /offer/missing-order)
 * - GET /offer/public-coupons -> OfferService.getPublicCoupons
 *   (there is no GET /offer/public/coupons)
 * - GET /offer/get-coupon-id/:offerId -> OfferService.getCouponId
 *   (there is no GET /offer/coupons/:id and no PATCH)
 *
 * Admin coupon list, write and archive stay with Part 3. GET /offer/get-coupon
 * is that admin list.
 *
 * Member methods construct `new Types.ObjectId(user.sub)`. The subject is a
 * real id, and the ObjectId generator is pinned so a saved favorite or claim
 * has the same `_id` on every replay. The counter and the written rows are
 * cleared before each step: a pinned generator would otherwise insert the
 * same `_id` twice, or a favorite toggle would remove the row the previous
 * step added. `saveMissingOrder` counts against the real 10/min store. The
 * hits are not money and the handler opens no transaction.
 *
 * Since #6463 Part 11 the member check of POST /offer/my-offers reads through
 * `UserReadPort.existsById`, a find of `_id` only. So the `users` find in
 * steps 01, 02, 03 and 05 carries `projection: { _id: 1 }` where it had none.
 * Nothing else in those four recordings changed.
 */
@Module({
  imports: [LegalDocumentModule, OfferModule],
})
class OfferMemberRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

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

const PUBLIC_COMMANDS = ['offers', 'coupons', 'brands', 'users'] as const;
const MEMBER_COMMANDS = [
  'users',
  'deeplinks',
  'offers',
  'favoriteoffers',
  'missionorders',
  'conversions',
  'tracking_taps',
  'rate_limit_hits',
  'brands',
  'coupons',
] as const;

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (path: string, body: unknown): RecordedRequest => ({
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

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
};

const BOOTSTRAP_WORK: Array<[object, string]> = [
  [OfferService.prototype, 'migrateLegacyOfferIndex'],
  [LandingRailMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [SpecificPageBannerMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [CountriesService.prototype, 'seedCompiledCountries'],
];

function resetMintedObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
  objectId.index = 0;
}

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

async function seedCatalog(connection: Connection): Promise<void> {
  await connection.collection('offers').insertMany([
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
  ]);
  await connection.collection('coupons').insertMany([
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
  ]);
}

async function seedMember(connection: Connection): Promise<void> {
  await connection.collection('users').insertMany([
    userRow(MEMBER, 'Recorded Member'),
    userRow(EMPTY_MEMBER, 'Empty Member'),
    {
      ...userRow(MERGED_MEMBER, 'Merged Member'),
      merged_into_user_id: MEMBER,
    },
  ]);
  await connection.collection('deeplinks').insertOne({
    _id: DEEPLINK,
    offer_id: PROVIDER_OFFER_ID,
    merchant_id: 601,
    user_id: MEMBER,
    deeplink: 'https://example.com/recorded-shop',
    source: 'involve',
  });
}

function effectsFor(
  connection: () => Connection,
  collections: readonly string[],
  changed: readonly string[],
) {
  return {
    warnings: loggerWarningLog(),
    commands: mongoCommandLog(connection, collections),
    ...Object.fromEntries(
      changed.map((collection) => [
        collection,
        changedRowsIn(connection, collection),
      ]),
    ),
  };
}

async function storeDown(
  connection: Connection,
  modelName: string,
  method: 'find' | 'findOne' | 'findById',
  replay: (name: string, req: RecordedRequest) => Promise<void>,
  name: string,
  req: RecordedRequest,
): Promise<void> {
  const spy = jest
    .spyOn(connection.model(modelName), method)
    .mockImplementation(() => {
      throw new Error('mongo down');
    });
  try {
    await replay(name, req);
  } finally {
    spy.mockRestore();
  }
}

describeLocalMongo(
  'offer public coupons and guest member routes, recorded (#6463 Part 2)',
  () => {
    jest.setTimeout(60_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    const started = useRecordedApp('offer-member-public', baseMongoUri!, {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        OfferMemberRecordedModule,
      ],
      guards: [],
      user: {},
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      effects: effectsFor(() => connection(), PUBLIC_COMMANDS, [
        'coupons',
        'offers',
      ]),
    });
    connection = started.connection;
    const { replay } = started;

    beforeAll(() => seedCatalog(connection()));

    it('01-public-coupons-found', () =>
      replay('01-public-coupons-found', get('/offer/public-coupons')));

    it('02-public-coupons-store-failure', () =>
      storeDown(
        connection(),
        'Coupon',
        'find',
        replay,
        '02-public-coupons-store-failure',
        get('/offer/public-coupons'),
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
      storeDown(
        connection(),
        'Coupon',
        'find',
        replay,
        '07-coupon-id-store-failure',
        get(`/offer/get-coupon-id/${LIVE_OFFER.toHexString()}`),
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

describeLocalMongo(
  'offer member routes, guard-stubbed recorded responses (#6463 Part 2)',
  () => {
    jest.setTimeout(90_000);
    const caller = { sub: MEMBER.toHexString() };
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    const started = useRecordedApp('offer-member', baseMongoUri!, {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        OfferMemberRecordedModule,
      ],
      guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      effects: effectsFor(() => connection(), MEMBER_COMMANDS, [
        'favoriteoffers',
        'missionorders',
        'rate_limit_hits',
      ]),
    });
    connection = started.connection;
    const { replay, server } = started;

    beforeAll(async () => {
      resetMintedObjectIds();
      await seedCatalog(connection());
      await seedMember(connection());
      const store = new MongoRateLimitHitStore(connection());
      await store.ensureIndexes();
      setSharedRateLimitStore(store);
    });

    afterAll(() => {
      setSharedRateLimitStore(undefined);
    });

    beforeEach(async () => {
      caller.sub = MEMBER.toHexString();
      resetMintedObjectIds();
      const db = connection();
      await db.collection('favoriteoffers').deleteMany({});
      await db.collection('missionorders').deleteMany({});
      await db.collection('rate_limit_hits').deleteMany({});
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
      storeDown(
        connection(),
        'Deeplink',
        'find',
        replay,
        '05-my-offers-store-failure',
        MY_OFFERS,
      ));

    it('06-favorite-added', () =>
      replay(
        '06-favorite-added',
        post(`/offer/favorite/${LIVE_OFFER.toHexString()}`, {}),
      ));

    it('07-favorite-removed', async () => {
      await connection().collection('favoriteoffers').insertOne({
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
      await connection().collection('favoriteoffers').insertOne({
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
      storeDown(
        connection(),
        'FavoriteOffer',
        'findOne',
        replay,
        '12-favorite-store-failure',
        post(`/offer/favorite/${LIVE_OFFER.toHexString()}`, {}),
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
      await connection()
        .collection('missionorders')
        .insertOne({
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
      storeDown(
        connection(),
        'Offer',
        'findById',
        replay,
        '23-missing-order-store-failure',
        claim(LIVE_OFFER, 'ORD-DOWN'),
      ));

    it('24-missing-order-rate-limited', async () => {
      for (let hit = 0; hit < 10; hit += 1) {
        await request(server())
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
      await connection()
        .collection('missionorders')
        .insertOne({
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
      await connection()
        .collection('missionorders')
        .insertOne({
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
      storeDown(
        connection(),
        'MissionOrder',
        'find',
        replay,
        '28-missing-order-list-store-failure',
        post('/offer/missing-order', { page: 1, limit: 10, search: '' }),
      ));
  },
);
