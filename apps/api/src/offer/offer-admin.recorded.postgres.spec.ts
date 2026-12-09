import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { OfferModule } from './offer.module';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgCategory,
  insertPgCoupon,
  insertPgMissionOrder,
  insertPgOffer,
  pgOfferRecordedHttp,
} from './testing/postgres-offer-recording-kit';

/**
 * PG19 recorded parity for offer admin routes and coupon insights (#6463 Part 3).
 */
@Module({
  imports: [
    LegalDocumentModule,
    OfferModule,
    AdminGuardAccountsModule,
    MemberGuardAccountsModule,
  ],
})
class OfferAdminPgRecordedModule {}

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

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
};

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
): Record<string, unknown> {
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

function couponRow(
  id: Types.ObjectId,
  offerId: Types.ObjectId,
  name: string,
): Record<string, unknown> {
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

describePgOfferRecorded(
  'offer admin routes and coupon insights, PG19 recorded parity (#6463 Part 3)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    beforeAll(async () => {
      const booted = await bootPgOfferApp({
        modules: [OfferAdminPgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        env: RECORDED_ENV,
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(FROZEN);
      closeApp = booted.close;
      pool = booted.pool;
      const runner = pgOfferRecordedHttp(
        () => booted.app.getHttpServer(),
        RECORDINGS,
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(unreplayed(), 'offer-admin', undefined);
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(async () => {
      resetCaller();
      for (const table of [
        'offers',
        'coupons',
        'coupon_activities',
        'categories',
        'admin_activity_events',
        'conversions',
        'tracking_taps',
        'deeplinks',
        'mission_orders',
        'favorite_offers',
        'policy_integrity_states',
      ]) {
        await pool.query(`DELETE FROM "${schema}"."${table}"`);
      }
      await insertPgCategory(pool, schema, {
        _id: CATEGORY,
        name: 'Fashion',
        name_normalized: 'fashion',
        lifecycle_status: 'active',
        revision: 1,
        sort_order: 1,
        createdAt: FROZEN,
        updatedAt: FROZEN,
      });
      await insertPgOffer(pool, schema, offerRow(TH_OFFER, 'Thai Shop'));
      await insertPgOffer(
        pool,
        schema,
        offerRow(VN_OFFER, 'Vietnam Shop', {
          offer_id: 502,
          merchant_id: 602,
          countries: 'Vietnam',
          countries_iso: ['VN'],
        }),
      );
      await insertPgOffer(
        pool,
        schema,
        offerRow(BOUND_OFFER, 'Bound Shop', {
          offer_id: 503,
          merchant_id: 603,
          source: 'manual',
          provider_offer_id: 9001,
          provider_merchant_id: 9002,
        }),
      );
      await insertPgCoupon(
        pool,
        schema,
        couponRow(TH_COUPON, TH_OFFER, 'Thai coupon'),
      );
      await insertPgCoupon(
        pool,
        schema,
        couponRow(VN_COUPON, VN_OFFER, 'Vietnam coupon'),
      );
      resetMintedObjectIds();
    });

    async function readyLatch(): Promise<void> {
      await pool.query(
        `
        INSERT INTO "${schema}".policy_integrity_states (
          id, key, migration_version, status, write_epoch, applied_at, created_at, updated_at
        ) VALUES (
          $1, 'category-integrity', 2, 'ready', 0, $2::timestamptz, $2::timestamptz, $2::timestamptz
        )
        `,
        [STATE_ID.toHexString(), FROZEN.toISOString()],
      );
    }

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
      await insertPgMissionOrder(pool, schema, {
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
      await pool.query(
        `
        INSERT INTO "${schema}".coupon_activities (
          id, coupon_id, event_type, dedupe_key, occurred_at, created_at, updated_at
        ) VALUES (
          $1, $2, 'view', $3, $4::timestamptz, $4::timestamptz, $4::timestamptz
        )
        `,
        [
          idAt(1_700_300_060).toHexString(),
          TH_COUPON.toHexString(),
          `${TH_COUPON.toHexString()}:view:view-0001`,
          FROZEN.toISOString(),
        ],
      );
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
      await pool.query(`DELETE FROM "${schema}".coupons WHERE id = $1`, [
        TH_COUPON.toHexString(),
      ]);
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
      await readyLatch();
      await record(
        '34-create-offer-enforced',
        post('/offer', createBody({ request_key: 'offer-part3-create-01' })),
        201,
      );
    });

    it('35-delete-offer-enforced', async () => {
      await readyLatch();
      await record(
        '35-delete-offer-enforced',
        del(`/offer/${TH_OFFER.toHexString()}`),
        200,
      );
    });

    it('36-delete-offer-enforced-blocked', async () => {
      await readyLatch();
      await insertPgMissionOrder(pool, schema, {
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
