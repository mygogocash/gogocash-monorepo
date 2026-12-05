import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { MongoRateLimitHitStore } from 'src/auth/mongo-rate-limit.store';
import { setSharedRateLimitStore } from 'src/auth/rate-limit.store';
import { CountriesService } from 'src/countries/countries.service';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
} from 'src/test-support/recorded-service-call';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';
import { withAdminGuardAccounts } from 'src/admin/user-admin/testing/with-admin-guard-accounts';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6463 Part 3: admin offer routes and coupon insights, recorded on today's
 * OfferModule before any of it moves. No port, no adapter, no service edit.
 *
 * `useAdminSlice` (#6668) boots one module. OfferModule is not AdminModule,
 * so the helper accepts a wrapper that also imports LegalDocumentModule.
 * PlayIntegrity's TermsAcceptanceGuard needs LegalDocumentService, which the
 * production app gets from the global legal module. AuthAdminGuard is the only stub:
 * RolesGuard still ranks the recorded superadmin. The slice's default audit
 * insert log is replaced by the effect list below, because coupon and offer
 * writes update rows as well as insert them.
 *
 * Plan names that are not Nest routes are called at the path that exists:
 *
 * - GET /offer/admin -> OfferService.findAll (admin=true)
 * - GET /offer/admin/:id -> OfferService.findOneAdmin
 * - GET /offer/admin/category/list -> OfferService.getAdminCategoryList
 * - GET /offer/admin/category/list/summary -> getAdminCategoryListSummary
 * - GET /offer/get-coupon -> OfferService.getCoupon
 *   (Part 2 left this admin list here. There is no GET /offer/admin/coupons.)
 * - POST /offer -> OfferService.createAdminOffer (multipart fields as JSON;
 *   no file, so nothing is uploaded)
 * - DELETE /offer/:id -> OfferService.removeOffer
 * - POST /offer/update-coupon -> OfferService.updateCoupon
 * - DELETE /offer/coupons/:id -> OfferService.archiveCoupon
 * - POST /offer/coupons/:couponId/events -> CouponInsightsService.recordEngagement
 *   (the plan's POST /offer/:couponId/events is this path)
 * - POST /offer/coupons/:couponId/redemptions -> recordRedemption
 * - GET /offer/coupons/:couponId/insights -> getInsights
 *
 * Legacy versus enforced is the category-integrity latch, not a second URL.
 * No `policy_integrity_states` row selects the legacy branch. A ready v2
 * marker selects the enforced branch. Insights, the coupon list, and the
 * coupon writes do not call `withNormalWrite`. Create and delete do.
 * Coupon create, edit and archive always open `inCouponTransaction`.
 *
 * The ObjectId generator is pinned and the written rows are replaced before
 * each step. A pinned generator would otherwise insert the same `_id` twice.
 * Legacy create uses `Date.now()` for `offer_id`; the clock is frozen, so
 * the seeded rows are removed before that insert.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

@Module({
  imports: [LegalDocumentModule, OfferModule, MemberGuardAccountsModule],
})
class OfferAdminRecordedModule {}

const FROZEN = new Date('2026-11-15T05:00:00.000Z');
const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

const TH_OFFER = idAt(1_700_300_010);
const VN_OFFER = idAt(1_700_300_011);
const BOUND_OFFER = idAt(1_700_300_012);
const TH_COUPON = idAt(1_700_300_020);
const VN_COUPON = idAt(1_700_300_021);
const CATEGORY = idAt(1_700_300_030);
const STATE_ID = idAt(1_700_300_040);
const CLAIM = idAt(1_700_300_050);

const TRACKING = 'https://example.com/recorded-shop';
const RECORDINGS = path.join(__dirname, '../test-support/recorded/offer-admin');

const COMMANDS = [
  'offers',
  'coupons',
  'coupon_activities',
  'categories',
  'admin_activity_events',
  'conversions',
  'tracking_taps',
  'deeplinks',
  'missionorders',
  'favoriteoffers',
  'policy_integrity_states',
  'rate_limit_hits',
  'searchboostrules',
  'topbrandconfigs',
] as const;

const CHANGED = [
  'offers',
  'coupons',
  'coupon_activities',
  'admin_activity_events',
  'rate_limit_hits',
] as const;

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

const caller: {
  sub: string;
  username: string;
  email: string;
  role: string;
  scope: { kind: string; countryCodes?: string[] };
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

function asCountry(): void {
  caller.scope = { kind: 'country', countryCodes: ['TH'] };
}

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
    offer_id: 501,
    merchant_id: 601,
    offer_name: name,
    offer_name_display: name,
    source: 'involve',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    countries: 'Thailand',
    countries_iso: ['TH'],
    categories: 'Fashion',
    createdAt: FROZEN,
    updatedAt: FROZEN,
    ...extra,
  };
}

function couponRow(id: Types.ObjectId, offerId: Types.ObjectId, name: string) {
  return {
    _id: id,
    name,
    code: '',
    code_enabled: false,
    offer_id: offerId,
    start_date: '2026-11-01',
    end_date: '2026-12-01',
    discount: 10,
    quantity: 0,
    quantity_used: 0,
    disabled: false,
    createdAt: FROZEN,
    updatedAt: FROZEN,
  };
}

async function seedCatalog(connection: Connection): Promise<void> {
  const collections = [
    'offers',
    'coupons',
    'coupon_activities',
    'categories',
    'admin_activity_events',
    'conversions',
    'tracking_taps',
    'deeplinks',
    'missionorders',
    'favoriteoffers',
    'policy_integrity_states',
    'rate_limit_hits',
  ];
  for (const name of collections) {
    await connection.collection(name).deleteMany({});
  }
  await connection.collection('categories').insertOne({
    _id: CATEGORY,
    name: 'Fashion',
    name_normalized: 'fashion',
    lifecycle_status: 'active',
    revision: 1,
    sort_order: 1,
    createdAt: FROZEN,
    updatedAt: FROZEN,
  });
  await connection.collection('offers').insertMany([
    offerRow(TH_OFFER, 'Thai Shop'),
    offerRow(VN_OFFER, 'Vietnam Shop', {
      offer_id: 502,
      merchant_id: 602,
      countries: 'Vietnam',
      countries_iso: ['VN'],
    }),
    offerRow(BOUND_OFFER, 'Bound Shop', {
      offer_id: 503,
      merchant_id: 603,
      source: 'manual',
      provider_offer_id: 9001,
      provider_merchant_id: 9002,
    }),
  ]);
  await connection
    .collection('coupons')
    .insertMany([
      couponRow(TH_COUPON, TH_OFFER, 'Thai coupon'),
      couponRow(VN_COUPON, VN_OFFER, 'Vietnam coupon'),
    ]);
}

async function readyLatch(connection: Connection): Promise<void> {
  await connection.collection('policy_integrity_states').insertOne({
    _id: STATE_ID,
    key: 'category-integrity',
    migration_version: 2,
    status: 'ready',
    write_epoch: 0,
    applied_at: FROZEN,
    createdAt: FROZEN,
    updatedAt: FROZEN,
  });
}

const get = (urlPath: string): RecordedRequest => ({
  method: 'GET',
  path: urlPath,
});
const post = (urlPath: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: urlPath,
  body,
});
const del = (urlPath: string): RecordedRequest => ({
  method: 'DELETE',
  path: urlPath,
});

const couponBody = (extra: Record<string, unknown> = {}) => ({
  name: 'Recorded coupon',
  offer_id: TH_OFFER.toHexString(),
  start_date: '2026-11-01',
  end_date: '2026-12-01',
  code_enabled: false,
  ...extra,
});

const createBody = (extra: Record<string, unknown> = {}) => ({
  brand_name: 'Recorded Shop',
  affiliate_tracking_link: TRACKING,
  ...extra,
});

describeLocalMongo(
  'offer admin routes and coupon insights, recorded (#6463 Part 3)',
  () => {
    jest.setTimeout(120_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    const started = useAdminSlice('offer-admin', baseMongoUri!, {
      module: withAdminGuardAccounts(OfferAdminRecordedModule),
      guards: [AuthAdminGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      newRowsIn: [],
      effects: {
        warnings: loggerWarningLog(),
        commands: mongoCommandLog(() => connection(), COMMANDS),
        ...Object.fromEntries(
          CHANGED.map((collection) => [
            collection,
            changedRowsIn(
              () => connection(),
              collection,
              // Engagement and redemption upserts leave `_id` to the server.
              collection === 'coupon_activities'
                ? { omitInsertedId: true }
                : {},
            ),
          ]),
        ),
      },
    });
    connection = started.connection;
    const { replay } = started;

    async function record(
      name: string,
      req: RecordedRequest,
      status: number,
    ): Promise<void> {
      await replay(name, req);
      const saved = JSON.parse(
        readFileSync(path.join(RECORDINGS, `${name}.json`), 'utf8'),
      ) as { response: { status: number } };
      expect(saved.response.status).toBe(status);
    }

    beforeAll(async () => {
      const store = new MongoRateLimitHitStore(connection());
      await store.ensureIndexes();
      setSharedRateLimitStore(store);
      // Integrity collections ship with autoIndex off. The policy recordings
      // build those indexes the same way before an enforced write.
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
    });

    beforeEach(async () => {
      resetCaller();
      await seedCatalog(connection());
      resetMintedObjectIds();
    });

    it('01-admin-list-found', () =>
      record('01-admin-list-found', get('/offer/admin?page=1&limit=10'), 200));

    it('02-admin-list-search-miss', () =>
      record(
        '02-admin-list-search-miss',
        get('/offer/admin?page=1&limit=10&search=no-such-shop'),
        200,
      ));

    it('03-admin-offer-found', () =>
      record(
        '03-admin-offer-found',
        get(`/offer/admin/${TH_OFFER.toHexString()}`),
        200,
      ));

    it('04-admin-offer-missing', () =>
      record(
        '04-admin-offer-missing',
        get(`/offer/admin/${idAt(1_700_300_099).toHexString()}`),
        200,
      ));

    it('05-admin-category-list', () =>
      record('05-admin-category-list', get('/offer/admin/category/list'), 200));

    it('06-admin-category-list-search-miss', () =>
      record(
        '06-admin-category-list-search-miss',
        get('/offer/admin/category/list?search=no-such-category'),
        200,
      ));

    it('07-admin-category-summary', () =>
      record(
        '07-admin-category-summary',
        get('/offer/admin/category/list/summary'),
        200,
      ));

    // getCoupon calls search.trim(). An omitted search is undefined and
    // throws before the query. The admin list always sends the parameter.
    it('08-admin-coupon-list', () =>
      record(
        '08-admin-coupon-list',
        get('/offer/get-coupon?page=1&limit=10&search='),
        200,
      ));

    it('09-create-offer-legacy', () =>
      record('09-create-offer-legacy', post('/offer', createBody()), 201));

    it('10-create-offer-missing-brand', () =>
      record(
        '10-create-offer-missing-brand',
        post('/offer', { affiliate_tracking_link: TRACKING }),
        400,
      ));

    it('11-delete-offer-legacy', () =>
      record(
        '11-delete-offer-legacy',
        del(`/offer/${TH_OFFER.toHexString()}`),
        200,
      ));

    it('12-delete-offer-missing', () =>
      record(
        '12-delete-offer-missing',
        del(`/offer/${idAt(1_700_300_098).toHexString()}`),
        404,
      ));

    it('13-delete-offer-blocked-by-claim', async () => {
      await connection().collection('missionorders').insertOne({
        _id: CLAIM,
        offer_id: TH_OFFER,
        orderId: 'ORD-BLOCK',
      });
      await record(
        '13-delete-offer-blocked-by-claim',
        del(`/offer/${TH_OFFER.toHexString()}`),
        409,
      );
    });

    it('14-delete-offer-provider-bound', () =>
      record(
        '14-delete-offer-provider-bound',
        del(`/offer/${BOUND_OFFER.toHexString()}`),
        409,
      ));

    it('15-create-coupon', () =>
      record(
        '15-create-coupon',
        post('/offer/update-coupon', couponBody()),
        201,
      ));

    it('16-edit-coupon', () =>
      record(
        '16-edit-coupon',
        post(
          '/offer/update-coupon',
          couponBody({
            id: TH_COUPON.toHexString(),
            name: 'Thai coupon edited',
          }),
        ),
        201,
      ));

    it('17-update-coupon-invalid', () =>
      record(
        '17-update-coupon-invalid',
        post('/offer/update-coupon', { offer_id: TH_OFFER.toHexString() }),
        400,
      ));

    it('18-archive-coupon', () =>
      record(
        '18-archive-coupon',
        del(`/offer/coupons/${TH_COUPON.toHexString()}`),
        200,
      ));

    it('19-archive-coupon-missing', () =>
      record(
        '19-archive-coupon-missing',
        del(`/offer/coupons/${idAt(1_700_300_097).toHexString()}`),
        404,
      ));

    it('20-coupon-event-recorded', () =>
      record(
        '20-coupon-event-recorded',
        post(`/offer/coupons/${TH_COUPON.toHexString()}/events`, {
          eventType: 'view',
          eventId: 'view-0001',
        }),
        201,
      ));

    it('21-coupon-event-duplicate', async () => {
      await connection()
        .collection('coupon_activities')
        .insertOne({
          _id: idAt(1_700_300_060),
          coupon_id: TH_COUPON,
          dedupe_key: `${TH_COUPON.toHexString()}:view:view-0001`,
          event_type: 'view',
          occurred_at: FROZEN,
          created_at: FROZEN,
          updated_at: FROZEN,
        });
      await record(
        '21-coupon-event-duplicate',
        post(`/offer/coupons/${TH_COUPON.toHexString()}/events`, {
          eventType: 'view',
          eventId: 'view-0001',
        }),
        201,
      );
    });

    it('22-coupon-event-invalid', () =>
      record(
        '22-coupon-event-invalid',
        post(`/offer/coupons/${TH_COUPON.toHexString()}/events`, {
          eventType: 'view',
          eventId: 'short',
        }),
        400,
      ));

    it('23-coupon-event-missing', () =>
      record(
        '23-coupon-event-missing',
        post(`/offer/coupons/${idAt(1_700_300_096).toHexString()}/events`, {
          eventType: 'view',
          eventId: 'view-0096',
        }),
        404,
      ));

    it('24-coupon-redemption-recorded', () =>
      record(
        '24-coupon-redemption-recorded',
        post(`/offer/coupons/${TH_COUPON.toHexString()}/redemptions`, {
          referenceId: 'redeem-001',
          occurredAt: '2026-11-15T05:00:00.000Z',
          userEmail: 'member@example.com',
        }),
        201,
      ));

    it('25-coupon-insights', () =>
      record(
        '25-coupon-insights',
        get(
          `/offer/coupons/${TH_COUPON.toHexString()}/insights?page=1&limit=10`,
        ),
        200,
      ));

    it('26-coupon-insights-missing', () =>
      record(
        '26-coupon-insights-missing',
        get(`/offer/coupons/${idAt(1_700_300_095).toHexString()}/insights`),
        404,
      ));

    it('27-geo-admin-list-empty', () => {
      asCountry();
      return record(
        '27-geo-admin-list-empty',
        get('/offer/admin?page=1&limit=10&market=VN'),
        200,
      );
    });

    it('28-geo-admin-offer-out-of-scope', () => {
      asCountry();
      return record(
        '28-geo-admin-offer-out-of-scope',
        get(`/offer/admin/${VN_OFFER.toHexString()}`),
        403,
      );
    });

    it('29-geo-coupon-list-empty', async () => {
      asCountry();
      await connection().collection('coupons').deleteOne({ _id: TH_COUPON });
      await record(
        '29-geo-coupon-list-empty',
        get('/offer/get-coupon?page=1&limit=10&search='),
        200,
      );
    });

    it('30-geo-insights-out-of-scope', () => {
      asCountry();
      return record(
        '30-geo-insights-out-of-scope',
        get(`/offer/coupons/${VN_COUPON.toHexString()}/insights`),
        403,
      );
    });

    it('31-geo-redemption-out-of-scope', () => {
      asCountry();
      return record(
        '31-geo-redemption-out-of-scope',
        post(`/offer/coupons/${VN_COUPON.toHexString()}/redemptions`, {
          referenceId: 'redeem-vn',
          occurredAt: '2026-11-15T05:00:00.000Z',
        }),
        403,
      );
    });

    it('32-geo-create-worldwide-forbidden', () => {
      asCountry();
      return record(
        '32-geo-create-worldwide-forbidden',
        post(
          '/offer',
          createBody({ is_global: 'true', brand_name: 'World Shop' }),
        ),
        403,
      );
    });

    it('33-geo-delete-out-of-scope', () => {
      asCountry();
      return record(
        '33-geo-delete-out-of-scope',
        del(`/offer/${VN_OFFER.toHexString()}`),
        403,
      );
    });

    it('34-create-offer-enforced', async () => {
      await readyLatch(connection());
      await record(
        '34-create-offer-enforced',
        post('/offer', createBody({ request_key: 'offer-part3-create-01' })),
        201,
      );
    });

    it('35-delete-offer-enforced', async () => {
      await readyLatch(connection());
      await record(
        '35-delete-offer-enforced',
        del(`/offer/${TH_OFFER.toHexString()}`),
        200,
      );
    });

    it('36-delete-offer-enforced-blocked', async () => {
      await readyLatch(connection());
      await connection().collection('missionorders').insertOne({
        _id: CLAIM,
        offer_id: TH_OFFER,
        orderId: 'ORD-BLOCK',
      });
      await record(
        '36-delete-offer-enforced-blocked',
        del(`/offer/${TH_OFFER.toHexString()}`),
        409,
      );
    });
  },
);
