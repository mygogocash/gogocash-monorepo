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

import { PostgresCouponInsightsAdapter } from './coupon-insights.postgres.adapter';
import { OfferModule } from './offer.module';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgCoupon,
  insertPgOffer,
  pgOfferRecordedHttp,
} from './testing/postgres-offer-recording-kit';

/**
 * PG19 recorded parity for coupon insights routes (#6463 Part 14).
 */
@Module({
  imports: [
    LegalDocumentModule,
    OfferModule,
    AdminGuardAccountsModule,
    MemberGuardAccountsModule,
  ],
})
class CouponInsightsPgRecordedModule {}

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);
const hex = (id: Types.ObjectId) => id.toHexString();

const FROZEN = new Date('2026-11-15T05:00:00.000Z');

const OFFER_TH = idAt(1_700_500_010);
const OFFER_VN = idAt(1_700_500_011);
const OFFER_BLANK = idAt(1_700_500_012);
const OFFER_WORLD = idAt(1_700_500_013);
const OFFER_LEGACY = idAt(1_700_500_014);
const OFFER_NO_COUNTRY = idAt(1_700_500_016);
const OFFER_NO_NAME = idAt(1_700_500_017);
const OFFER_GONE = idAt(1_700_500_098);

const COUPON_TH = idAt(1_700_500_020);
const COUPON_VN = idAt(1_700_500_021);
const COUPON_BLANK = idAt(1_700_500_022);
const COUPON_WORLD = idAt(1_700_500_023);
const COUPON_LEGACY = idAt(1_700_500_024);
const COUPON_NO_COUNTRY = idAt(1_700_500_026);
const COUPON_ORPHAN = idAt(1_700_500_027);
const COUPON_NULL_OFFER = idAt(1_700_500_028);
const COUPON_NO_OFFER = idAt(1_700_500_029);
const COUPON_TEXT_OFFER = idAt(1_700_500_030);
const COUPON_OTHER = idAt(1_700_500_032);
const COUPON_BARE = idAt(1_700_500_033);
const COUPON_NO_NAME = idAt(1_700_500_034);
const COUPON_MISSING = idAt(1_700_500_099);

const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/coupon-insights',
);

// Steps exercising BSON-only non-SQL-typed columns (`quantity_used: 'n/a'`,
// `offer_name: 12345`, `offer_id: 'not-an-id'` Mongoose cast error) or
// Mongo-driver 11000 error-code catching (PG adapter handles duplicates via
// `ON CONFLICT DO NOTHING` in steps 03 and 20).
const NOT_POSTGRES = [
  '14-event-the-store-refuses-as-a-duplicate-key-answers-recorded-false.json',
  '24-redemption-counts-from-zero-when-the-stored-count-is-not-a-number.json',
  '43-redemption-on-a-coupon-whose-offer-id-is-not-an-id-fails-with-the-casting-error.json',
  '50-redemption-the-store-refuses-as-a-duplicate-key-still-counts-and-answers-false.json',
  '59-insights-read-a-stored-count-that-is-not-a-number-as-zero.json',
  '60-insights-read-a-negative-stored-count-as-zero.json',
  '80-insights-of-a-coupon-whose-offer-id-is-not-an-id-fail-with-the-casting-error.json',
  '81-insights-of-an-offer-whose-name-is-a-number-fail-after-the-activity-reads.json',
] as const;

type Row = Record<string, unknown>;

const get = (urlPath: string): RecordedRequest => ({
  method: 'GET',
  path: urlPath,
});
const post = (urlPath: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: urlPath,
  body,
});

const eventsOf = (id: Types.ObjectId | string) =>
  `/offer/coupons/${typeof id === 'string' ? id : hex(id)}/events`;
const redemptionsOf = (id: Types.ObjectId | string) =>
  `/offer/coupons/${typeof id === 'string' ? id : hex(id)}/redemptions`;
const insightsOf = (id: Types.ObjectId | string, query = '') =>
  `/offer/coupons/${typeof id === 'string' ? id : hex(id)}/insights${query}`;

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
  email?: string;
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
  name: unknown,
  extra: Row = {},
): Row {
  return {
    _id: id,
    offer_id: providerId,
    offer_name: name,
    offer_name_display: ` ${String(name)} shown `,
    source: 'involve',
    status: 'approved',
    disabled: false,
    countries: 'Thailand',
    countries_iso: ['TH'],
    createdAt: FROZEN,
    updatedAt: FROZEN,
    ...extra,
  };
}

function offerWorld(): Row[] {
  const noDisplay = offerRow(OFFER_VN, 702, 'Vietnam Shop', {
    countries: 'Vietnam',
    countries_iso: ['VN'],
  });
  delete noDisplay.offer_name_display;
  const legacy = offerRow(OFFER_LEGACY, 705, 'Legacy Shop');
  delete legacy.countries_iso;
  const noCountry = offerRow(OFFER_NO_COUNTRY, 707, 'Stateless Shop');
  delete noCountry.countries_iso;
  delete noCountry.countries;
  return [
    offerRow(OFFER_TH, 701, 'Thai Shop'),
    noDisplay,
    offerRow(OFFER_BLANK, 703, 'Blank Display Shop', {
      offer_name_display: '   ',
    }),
    offerRow(OFFER_WORLD, 704, 'Worldwide Shop', {
      countries: 'International',
      countries_iso: ['INTERNATIONAL'],
    }),
    legacy,
    noCountry,
  ];
}

function couponRow(
  id: Types.ObjectId,
  offer: unknown,
  name: string,
  extra: Row = {},
): Row {
  const row: Row = {
    _id: id,
    name,
    code: `CODE-${name.replace(/\W+/g, '-').toUpperCase()}`,
    code_enabled: true,
    offer_id: offer,
    start_date: '2026-11-01',
    end_date: '2026-12-31',
    discount: 10,
    discount_type: 'percent',
    quantity: 0,
    quantity_used: 0,
    disabled: false,
    createdAt: FROZEN,
    updatedAt: FROZEN,
    ...extra,
  };
  if (offer === undefined) delete row.offer_id;
  return row;
}

function couponWorld(): Row[] {
  const bare = couponRow(COUPON_BARE, OFFER_TH, 'Bare');
  delete bare.code;
  delete bare.discount;
  return [
    couponRow(COUPON_TH, OFFER_TH, 'Thai coupon'),
    couponRow(COUPON_VN, OFFER_VN, 'Vietnam coupon'),
    couponRow(COUPON_BLANK, OFFER_BLANK, 'Blank display coupon'),
    couponRow(COUPON_WORLD, OFFER_WORLD, 'Worldwide coupon'),
    couponRow(COUPON_LEGACY, OFFER_LEGACY, 'Legacy countries coupon'),
    couponRow(COUPON_NO_COUNTRY, OFFER_NO_COUNTRY, 'Stateless coupon'),
    couponRow(COUPON_ORPHAN, OFFER_GONE, 'Orphan coupon'),
    couponRow(COUPON_NULL_OFFER, null, 'Null offer coupon'),
    couponRow(COUPON_NO_OFFER, undefined, 'No offer coupon'),
    couponRow(COUPON_TEXT_OFFER, hex(OFFER_TH), 'Text offer coupon'),
    couponRow(COUPON_OTHER, OFFER_TH, 'Decoy coupon'),
    bare,
  ];
}

let activityCount = 0;

function activityRow(
  coupon: Types.ObjectId,
  type: 'view' | 'copy' | 'redemption',
  key: string,
  atMinutes = 0,
  extra: Row = {},
): Row {
  activityCount += 1;
  const at = new Date(FROZEN.getTime() + atMinutes * 60_000);
  return {
    _id: idAt(1_700_501_000 + activityCount),
    coupon_id: coupon,
    dedupe_key: `${hex(coupon)}:${type}:${key}`,
    event_type: type,
    occurred_at: at,
    created_at: at,
    updated_at: at,
    ...(type === 'redemption'
      ? { reference_id: key, recorded_by_admin_id: 'earlier-admin' }
      : {}),
    ...extra,
  };
}

async function insertActivities(
  pool: Pool,
  schema: string,
  rows: Row[],
): Promise<void> {
  for (const row of rows) {
    const hasRef = Object.prototype.hasOwnProperty.call(row, 'reference_id');
    await pool.query(
      `
      INSERT INTO "${schema}".coupon_activities (
        id, coupon_id, dedupe_key, event_type,
        reference_id, user_id, user_email,
        recorded_by_admin_id, recorded_by_admin_email,
        occurred_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7,
        $8, $9,
        $10::timestamptz, $11::timestamptz, $12::timestamptz
      )
      `,
      [
        hex(row._id as Types.ObjectId),
        hex(row.coupon_id as Types.ObjectId),
        row.dedupe_key,
        row.event_type,
        hasRef ? (row.reference_id ?? null) : null,
        row.user_id ?? null,
        row.user_email ?? null,
        row.recorded_by_admin_id ?? null,
        row.recorded_by_admin_email ?? null,
        (row.occurred_at as Date).toISOString(),
        (row.created_at as Date).toISOString(),
        (row.updated_at as Date).toISOString(),
      ],
    );
  }
}

const down = () => new Error('pg down');

describePgOfferRecorded(
  'coupon insights, PG19 recorded parity (#6463 Part 14)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    beforeAll(async () => {
      const booted = await bootPgOfferApp({
        modules: [CouponInsightsPgRecordedModule],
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
          const remaining = unreplayed().filter(
            (name) =>
              !NOT_POSTGRES.includes(name as (typeof NOT_POSTGRES)[number]),
          );
          checkEveryStepReplayed(remaining, 'coupon-insights', undefined);
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(async () => {
      jest.restoreAllMocks();
      resetCaller();
      activityCount = 0;
      await pool.query(`DELETE FROM "${schema}".coupon_activities`);
      await pool.query(`DELETE FROM "${schema}".coupons`);
      await pool.query(`DELETE FROM "${schema}".offers`);
      for (const row of offerWorld()) {
        await insertPgOffer(pool, schema, row);
      }
      for (const row of couponWorld()) {
        await insertPgCoupon(pool, schema, row);
      }
    });

    const insert = (rows: Row[]) => insertActivities(pool, schema, rows);

    async function setCouponQuantityUsed(
      id: Types.ObjectId,
      value: unknown,
    ): Promise<void> {
      await pool.query(
        `UPDATE "${schema}".coupons SET quantity_used = $2::numeric WHERE id = $1`,
        [hex(id), value === null ? null : String(Number(value))],
      );
    }

    async function failing(
      method: keyof PostgresCouponInsightsAdapter,
      error: Error,
      name: string,
      req: RecordedRequest,
    ): Promise<void> {
      const spy = jest
        .spyOn(PostgresCouponInsightsAdapter.prototype, method as never)
        .mockRejectedValueOnce(error as never);
      try {
        await replay(name, req);
      } finally {
        spy.mockRestore();
      }
    }

    async function rejectingRead(
      method: 'countActivities' | 'listRedemptions',
      when: (...args: unknown[]) => boolean,
      name: string,
      req: RecordedRequest,
    ): Promise<void> {
      const proto = PostgresCouponInsightsAdapter.prototype;
      const original = proto[method] as (
        ...args: unknown[]
      ) => Promise<unknown>;
      const realSpy = jest.spyOn(proto, method).mockImplementation(function (
        this: PostgresCouponInsightsAdapter,
        ...args: unknown[]
      ) {
        if (when(...args)) return Promise.reject(down());
        return original.apply(this, args);
      } as never);
      try {
        await replay(name, req);
      } finally {
        realSpy.mockRestore();
      }
    }

    describe('POST /offer/coupons/:couponId/events', () => {
      const view = (eventId = 'view-0001') => ({ eventType: 'view', eventId });

      it('01-event-view-is-recorded-once-under-the-server-built-key', () =>
        replay(
          '01-event-view-is-recorded-once-under-the-server-built-key',
          post(eventsOf(COUPON_TH), view()),
        ));

      it('02-event-copy-is-recorded-beside-a-view-with-the-same-event-id', async () => {
        await insert([activityRow(COUPON_TH, 'view', 'shared-id-01')]);
        await replay(
          '02-event-copy-is-recorded-beside-a-view-with-the-same-event-id',
          post(eventsOf(COUPON_TH), {
            eventType: 'copy',
            eventId: 'shared-id-01',
          }),
        );
      });

      it('03-event-with-a-stored-key-answers-recorded-false-and-writes-nothing', async () => {
        await insert([activityRow(COUPON_TH, 'view', 'view-0001')]);
        await replay(
          '03-event-with-a-stored-key-answers-recorded-false-and-writes-nothing',
          post(eventsOf(COUPON_TH), view()),
        );
      });

      it('04-event-with-the-same-event-id-on-another-coupon-is-recorded', async () => {
        await insert([activityRow(COUPON_OTHER, 'view', 'view-0001')]);
        await replay(
          '04-event-with-the-same-event-id-on-another-coupon-is-recorded',
          post(eventsOf(COUPON_TH), view()),
        );
      });

      it('05-event-id-of-eight-characters-is-recorded', () =>
        replay(
          '05-event-id-of-eight-characters-is-recorded',
          post(eventsOf(COUPON_TH), view('abcd.123')),
        ));

      it('06-event-id-of-128-characters-is-recorded', () =>
        replay(
          '06-event-id-of-128-characters-is-recorded',
          post(eventsOf(COUPON_TH), view('a'.repeat(128))),
        ));

      it('07-event-id-of-seven-characters-is-refused-and-reads-nothing', () =>
        replay(
          '07-event-id-of-seven-characters-is-refused-and-reads-nothing',
          post(eventsOf(COUPON_TH), view('abcd123')),
        ));

      it('08-event-of-a-redemption-type-is-refused-on-the-public-route', () =>
        replay(
          '08-event-of-a-redemption-type-is-refused-on-the-public-route',
          post(eventsOf(COUPON_TH), {
            eventType: 'redemption',
            eventId: 'redeem-0001',
          }),
        ));

      it('09-event-id-with-a-space-is-refused-and-reads-nothing', () =>
        replay(
          '09-event-id-with-a-space-is-refused-and-reads-nothing',
          post(eventsOf(COUPON_TH), view('view 0001')),
        ));

      it('10-event-for-a-coupon-that-is-not-stored-is-404-and-writes-nothing', () =>
        replay(
          '10-event-for-a-coupon-that-is-not-stored-is-404-and-writes-nothing',
          post(eventsOf(COUPON_MISSING), view()),
        ));

      it('11-event-for-an-id-that-is-not-an-id-is-400-before-any-read', () =>
        replay(
          '11-event-for-an-id-that-is-not-an-id-is-400-before-any-read',
          post(eventsOf('not-an-id'), view()),
        ));

      it('12-event-with-the-coupon-read-down-fails-and-writes-nothing', () =>
        failing(
          'couponExists',
          down(),
          '12-event-with-the-coupon-read-down-fails-and-writes-nothing',
          post(eventsOf(COUPON_TH), view()),
        ));

      it('13-event-with-the-write-down-fails-and-writes-nothing', () =>
        failing(
          'recordEngagementOnce',
          down(),
          '13-event-with-the-write-down-fails-and-writes-nothing',
          post(eventsOf(COUPON_TH), view()),
        ));

      it('15-event-the-store-refuses-with-code-11001-fails', () =>
        failing(
          'recordEngagementOnce',
          Object.assign(new Error('non-duplicate'), { code: 11001 }),
          '15-event-the-store-refuses-with-code-11001-fails',
          post(eventsOf(COUPON_TH), view()),
        ));

      it('16-event-the-store-refuses-with-the-code-as-text-fails', () =>
        failing(
          'recordEngagementOnce',
          Object.assign(new Error('non-duplicate'), { code: '11000' }),
          '16-event-the-store-refuses-with-the-code-as-text-fails',
          post(eventsOf(COUPON_TH), view()),
        ));
    });

    describe('POST /offer/coupons/:couponId/redemptions', () => {
      const redeem = (extra: Row = {}) => ({
        referenceId: 'merchant-order-1',
        ...extra,
      });
      const FULL = redeem({
        occurredAt: '2026-11-10T08:30:00.000Z',
        userEmail: 'member@example.com',
        userId: 'customer-42',
      });
      const uncounted = (n: number, coupon = COUPON_TH) =>
        Array.from({ length: n }, (_, index) =>
          activityRow(coupon, 'redemption', `old-${index + 1}`, -60 + index),
        );

      it('17-redemption-is-recorded-with-every-field-and-raises-quantity-used-to-1', () =>
        replay(
          '17-redemption-is-recorded-with-every-field-and-raises-quantity-used-to-1',
          post(redemptionsOf(COUPON_TH), FULL),
        ));

      it('18-redemption-without-the-optional-fields-takes-the-clock-for-the-time', () =>
        replay(
          '18-redemption-without-the-optional-fields-takes-the-clock-for-the-time',
          post(redemptionsOf(COUPON_TH), redeem()),
        ));

      it('19-redemption-by-an-operator-with-no-email-records-no-email', () => {
        delete caller.email;
        return replay(
          '19-redemption-by-an-operator-with-no-email-records-no-email',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('20-redemption-retried-after-its-row-was-saved-uncounted-answers-false-and-counts-it-once', async () => {
        await insert([
          activityRow(COUPON_TH, 'redemption', 'merchant-order-1'),
        ]);
        await replay(
          '20-redemption-retried-after-its-row-was-saved-uncounted-answers-false-and-counts-it-once',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('21-redemption-keeps-a-stored-count-above-the-recorded-uses', async () => {
        await setCouponQuantityUsed(COUPON_TH, 5);
        await replay(
          '21-redemption-keeps-a-stored-count-above-the-recorded-uses',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('22-redemption-reads-a-stored-count-of-text-as-a-number-so-the-fifth-use-ends-at-5', async () => {
        await setCouponQuantityUsed(COUPON_TH, 3);
        await insert(uncounted(4));
        await replay(
          '22-redemption-reads-a-stored-count-of-text-as-a-number-so-the-fifth-use-ends-at-5',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('23-redemption-keeps-a-text-count-above-the-recorded-uses-and-stores-it-as-a-number', async () => {
        await setCouponQuantityUsed(COUPON_TH, 7);
        await replay(
          '23-redemption-keeps-a-text-count-above-the-recorded-uses-and-stores-it-as-a-number',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('25-redemption-counts-from-zero-when-the-stored-count-is-null', async () => {
        await setCouponQuantityUsed(COUPON_TH, null);
        await replay(
          '25-redemption-counts-from-zero-when-the-stored-count-is-null',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('26-redemption-counts-from-zero-when-the-coupon-stores-no-count', async () => {
        await setCouponQuantityUsed(COUPON_TH, null);
        await replay(
          '26-redemption-counts-from-zero-when-the-coupon-stores-no-count',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('27-redemption-counts-the-redemptions-of-this-coupon-and-no-other-fact', async () => {
        await insert([
          activityRow(COUPON_TH, 'view', 'v1'),
          activityRow(COUPON_TH, 'copy', 'c1'),
          activityRow(COUPON_OTHER, 'redemption', 'other-1'),
        ]);
        await replay(
          '27-redemption-counts-the-redemptions-of-this-coupon-and-no-other-fact',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('28-redemption-with-the-same-reference-on-another-coupon-is-recorded', async () => {
        await insert([
          activityRow(COUPON_OTHER, 'redemption', 'merchant-order-1'),
        ]);
        await replay(
          '28-redemption-with-the-same-reference-on-another-coupon-is-recorded',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('29-redemption-with-a-reference-of-two-characters-is-refused-and-reads-nothing', () =>
        replay(
          '29-redemption-with-a-reference-of-two-characters-is-refused-and-reads-nothing',
          post(redemptionsOf(COUPON_TH), { referenceId: 'ab' }),
        ));

      it('30-redemption-with-an-email-that-is-not-one-is-refused-and-reads-nothing', () =>
        replay(
          '30-redemption-with-an-email-that-is-not-one-is-refused-and-reads-nothing',
          post(redemptionsOf(COUPON_TH), redeem({ userEmail: 'not-an-email' })),
        ));

      it('31-redemption-with-a-time-that-is-not-a-date-is-refused-and-reads-nothing', () =>
        replay(
          '31-redemption-with-a-time-that-is-not-a-date-is-refused-and-reads-nothing',
          post(redemptionsOf(COUPON_TH), redeem({ occurredAt: '15/11/2026' })),
        ));

      it('32-redemption-for-a-coupon-that-is-not-stored-is-404-and-writes-nothing', () =>
        replay(
          '32-redemption-for-a-coupon-that-is-not-stored-is-404-and-writes-nothing',
          post(redemptionsOf(COUPON_MISSING), redeem()),
        ));

      it('33-redemption-for-an-id-that-is-not-an-id-is-400-before-any-read', () =>
        replay(
          '33-redemption-for-an-id-that-is-not-an-id-is-400-before-any-read',
          post(redemptionsOf('not-an-id'), redeem()),
        ));

      describe('country-scoped admin', () => {
        beforeEach(() => asCountries(['TH']));

        it('34-redemption-on-a-coupon-of-an-offer-in-the-country-is-recorded', () =>
          replay(
            '34-redemption-on-a-coupon-of-an-offer-in-the-country-is-recorded',
            post(redemptionsOf(COUPON_TH), redeem()),
          ));

        it('35-redemption-on-a-coupon-of-an-offer-in-another-country-is-403-and-writes-nothing', () =>
          replay(
            '35-redemption-on-a-coupon-of-an-offer-in-another-country-is-403-and-writes-nothing',
            post(redemptionsOf(COUPON_VN), redeem()),
          ));

        it('36-redemption-on-a-coupon-whose-offer-is-not-stored-is-403', () =>
          replay(
            '36-redemption-on-a-coupon-whose-offer-is-not-stored-is-403',
            post(redemptionsOf(COUPON_ORPHAN), redeem()),
          ));

        it('37-redemption-on-a-coupon-that-stores-a-null-offer-is-403', () =>
          replay(
            '37-redemption-on-a-coupon-that-stores-a-null-offer-is-403',
            post(redemptionsOf(COUPON_NULL_OFFER), redeem()),
          ));

        it('38-redemption-on-a-coupon-that-stores-no-offer-is-403-and-reads-no-offer', () =>
          replay(
            '38-redemption-on-a-coupon-that-stores-no-offer-is-403-and-reads-no-offer',
            post(redemptionsOf(COUPON_NO_OFFER), redeem()),
          ));

        it('39-redemption-on-a-worldwide-offer-is-403-for-a-country-admin', () =>
          replay(
            '39-redemption-on-a-worldwide-offer-is-403-for-a-country-admin',
            post(redemptionsOf(COUPON_WORLD), redeem()),
          ));

        it('40-redemption-on-an-offer-that-lists-only-the-legacy-country-text-is-recorded', () =>
          replay(
            '40-redemption-on-an-offer-that-lists-only-the-legacy-country-text-is-recorded',
            post(redemptionsOf(COUPON_LEGACY), redeem()),
          ));

        it('41-redemption-on-an-offer-that-lists-no-country-at-all-is-403', () =>
          replay(
            '41-redemption-on-an-offer-that-lists-no-country-at-all-is-403',
            post(redemptionsOf(COUPON_NO_COUNTRY), redeem()),
          ));

        it('42-redemption-on-a-coupon-that-stores-its-offer-id-as-text-is-recorded', () =>
          replay(
            '42-redemption-on-a-coupon-that-stores-its-offer-id-as-text-is-recorded',
            post(redemptionsOf(COUPON_TEXT_OFFER), redeem()),
          ));

        it('44-redemption-for-a-coupon-that-is-not-stored-is-404-after-the-coupon-read', () =>
          replay(
            '44-redemption-for-a-coupon-that-is-not-stored-is-404-after-the-coupon-read',
            post(redemptionsOf(COUPON_MISSING), redeem()),
          ));

        it('45-redemption-with-the-coupon-read-down-fails-and-writes-nothing', () =>
          failing(
            'findCouponOfferScope',
            down(),
            '45-redemption-with-the-coupon-read-down-fails-and-writes-nothing',
            post(redemptionsOf(COUPON_TH), redeem()),
          ));

        it('46-redemption-with-the-offer-lookup-down-fails-and-writes-nothing', () =>
          failing(
            'findCouponOfferScope',
            down(),
            '46-redemption-with-the-offer-lookup-down-fails-and-writes-nothing',
            post(redemptionsOf(COUPON_TH), redeem()),
          ));
      });

      it('47-redemption-by-an-admin-with-no-country-is-403-and-writes-nothing', () => {
        asGoneRegion();
        return replay(
          '47-redemption-by-an-admin-with-no-country-is-403-and-writes-nothing',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('48-redemption-with-the-existence-read-down-fails-and-writes-nothing', () =>
        failing(
          'couponExists',
          down(),
          '48-redemption-with-the-existence-read-down-fails-and-writes-nothing',
          post(redemptionsOf(COUPON_TH), redeem()),
        ));

      it('49-redemption-with-the-write-down-fails-and-writes-nothing', () =>
        failing(
          'recordRedemptionOnce',
          down(),
          '49-redemption-with-the-write-down-fails-and-writes-nothing',
          post(redemptionsOf(COUPON_TH), redeem()),
        ));

      it('51-redemption-the-store-refuses-with-code-11001-fails-and-counts-nothing', () =>
        failing(
          'recordRedemptionOnce',
          Object.assign(new Error('non-duplicate'), { code: 11001 }),
          '51-redemption-the-store-refuses-with-code-11001-fails-and-counts-nothing',
          post(redemptionsOf(COUPON_TH), redeem()),
        ));

      it('52-redemption-with-the-count-down-fails-after-the-row-is-saved', () =>
        failing(
          'countActivities',
          down(),
          '52-redemption-with-the-count-down-fails-after-the-row-is-saved',
          post(redemptionsOf(COUPON_TH), redeem()),
        ));

      it('53-redemption-with-the-quantity-update-down-fails-after-the-row-is-saved', () =>
        failing(
          'raiseQuantityUsed',
          down(),
          '53-redemption-with-the-quantity-update-down-fails-after-the-row-is-saved',
          post(redemptionsOf(COUPON_TH), redeem()),
        ));
    });

    describe('GET /offer/coupons/:couponId/insights', () => {
      const redemptions = (n: number, coupon = COUPON_TH) =>
        Array.from({ length: n }, (_, index) =>
          activityRow(coupon, 'redemption', `order-${index + 1}`, index),
        );

      it('54-insights-of-a-coupon-with-no-activity-show-zeros-and-an-empty-page', () =>
        replay(
          '54-insights-of-a-coupon-with-no-activity-show-zeros-and-an-empty-page',
          get(insightsOf(COUPON_TH)),
        ));

      it('55-insights-count-the-views-copies-and-redemptions-of-this-coupon-only', async () => {
        await insert([
          activityRow(COUPON_TH, 'view', 'view-0001'),
          activityRow(COUPON_TH, 'view', 'view-0002'),
          activityRow(COUPON_TH, 'view', 'view-0003'),
          activityRow(COUPON_TH, 'copy', 'copy-0001'),
          activityRow(COUPON_TH, 'copy', 'copy-0002'),
          ...redemptions(3),
          activityRow(COUPON_OTHER, 'view', 'view-0001'),
          activityRow(COUPON_OTHER, 'view', 'view-0002'),
          activityRow(COUPON_OTHER, 'copy', 'copy-0001'),
          ...redemptions(2, COUPON_OTHER),
        ]);
        await replay(
          '55-insights-count-the-views-copies-and-redemptions-of-this-coupon-only',
          get(insightsOf(COUPON_TH)),
        );
      });

      it('56-insights-round-the-copy-rate-to-one-decimal', async () => {
        await insert([
          activityRow(COUPON_TH, 'view', 'v1'),
          activityRow(COUPON_TH, 'view', 'v2'),
          activityRow(COUPON_TH, 'view', 'v3'),
          activityRow(COUPON_TH, 'copy', 'c1'),
        ]);
        await replay(
          '56-insights-round-the-copy-rate-to-one-decimal',
          get(insightsOf(COUPON_TH)),
        );
      });

      it('57-insights-take-the-larger-of-the-stored-count-and-the-redemptions', async () => {
        await setCouponQuantityUsed(COUPON_TH, 9);
        await insert(redemptions(3));
        await replay(
          '57-insights-take-the-larger-of-the-stored-count-and-the-redemptions',
          get(insightsOf(COUPON_TH)),
        );
      });

      it('58-insights-read-a-stored-count-of-text-as-a-number', async () => {
        await setCouponQuantityUsed(COUPON_TH, 7);
        await replay(
          '58-insights-read-a-stored-count-of-text-as-a-number',
          get(insightsOf(COUPON_TH)),
        );
      });

      describe('pagination and sort', () => {
        const fiveWithTie = () => [
          activityRow(COUPON_TH, 'redemption', 'order-1', 10),
          activityRow(COUPON_TH, 'redemption', 'order-2', 10),
          activityRow(COUPON_TH, 'redemption', 'order-3', 20),
          activityRow(COUPON_TH, 'redemption', 'order-4', 20),
          activityRow(COUPON_TH, 'redemption', 'order-5', 30),
          activityRow(COUPON_OTHER, 'redemption', 'order-6', 40),
        ];

        it('61-insights-first-page-of-two-shows-the-two-newest-and-counts-all-five', async () => {
          await insert(fiveWithTie());
          await replay(
            '61-insights-first-page-of-two-shows-the-two-newest-and-counts-all-five',
            get(insightsOf(COUPON_TH, '?page=1&limit=2')),
          );
        });

        it('62-insights-second-page-of-two-breaks-the-tie-by-the-higher-id', async () => {
          await insert(fiveWithTie());
          await replay(
            '62-insights-second-page-of-two-breaks-the-tie-by-the-higher-id',
            get(insightsOf(COUPON_TH, '?page=2&limit=2')),
          );
        });

        it('63-insights-last-page-holds-the-one-row-left', async () => {
          await insert(fiveWithTie());
          await replay(
            '63-insights-last-page-holds-the-one-row-left',
            get(insightsOf(COUPON_TH, '?page=3&limit=2')),
          );
        });

        it('64-insights-a-page-past-the-last-is-empty-and-keeps-the-total', async () => {
          await insert(fiveWithTie());
          await replay(
            '64-insights-a-page-past-the-last-is-empty-and-keeps-the-total',
            get(insightsOf(COUPON_TH, '?page=4&limit=2')),
          );
        });

        it('65-insights-without-a-page-or-a-limit-read-page-1-of-25', async () => {
          await insert(fiveWithTie());
          await replay(
            '65-insights-without-a-page-or-a-limit-read-page-1-of-25',
            get(insightsOf(COUPON_TH)),
          );
        });

        it('66-insights-with-a-limit-of-100-read-the-whole-page', async () => {
          await insert(fiveWithTie());
          await replay(
            '66-insights-with-a-limit-of-100-read-the-whole-page',
            get(insightsOf(COUPON_TH, '?limit=100')),
          );
        });

        it('67-insights-with-a-limit-of-101-are-refused-and-read-nothing', () =>
          replay(
            '67-insights-with-a-limit-of-101-are-refused-and-read-nothing',
            get(insightsOf(COUPON_TH, '?limit=101')),
          ));

        it('68-insights-with-page-0-are-refused-and-read-nothing', () =>
          replay(
            '68-insights-with-page-0-are-refused-and-read-nothing',
            get(insightsOf(COUPON_TH, '?page=0')),
          ));

        it('69-insights-with-a-limit-that-is-not-a-number-are-refused-and-read-nothing', () =>
          replay(
            '69-insights-with-a-limit-that-is-not-a-number-are-refused-and-read-nothing',
            get(insightsOf(COUPON_TH, '?limit=many')),
          ));
      });

      it('70-insights-of-a-coupon-that-is-not-stored-are-404-and-read-nothing-else', () =>
        replay(
          '70-insights-of-a-coupon-that-is-not-stored-are-404-and-read-nothing-else',
          get(insightsOf(COUPON_MISSING)),
        ));

      it('71-insights-of-an-id-that-is-not-an-id-are-400-before-any-read', () =>
        replay(
          '71-insights-of-an-id-that-is-not-an-id-are-400-before-any-read',
          get(insightsOf('not-an-id')),
        ));

      it('72-insights-show-an-empty-code-and-a-zero-discount-for-a-coupon-with-neither', () =>
        replay(
          '72-insights-show-an-empty-code-and-a-zero-discount-for-a-coupon-with-neither',
          get(insightsOf(COUPON_BARE)),
        ));

      it('73-insights-name-the-offer-by-its-display-name-without-the-padding', () =>
        replay(
          '73-insights-name-the-offer-by-its-display-name-without-the-padding',
          get(insightsOf(COUPON_TH)),
        ));

      it('74-insights-name-the-offer-by-its-name-when-it-has-no-display-name', () =>
        replay(
          '74-insights-name-the-offer-by-its-name-when-it-has-no-display-name',
          get(insightsOf(COUPON_VN)),
        ));

      it('75-insights-name-the-offer-by-its-name-when-the-display-name-is-blank', () =>
        replay(
          '75-insights-name-the-offer-by-its-name-when-the-display-name-is-blank',
          get(insightsOf(COUPON_BLANK)),
        ));

      it('76-insights-name-no-offer-when-the-offer-is-not-stored', () =>
        replay(
          '76-insights-name-no-offer-when-the-offer-is-not-stored',
          get(insightsOf(COUPON_ORPHAN)),
        ));

      it('77-insights-name-no-offer-when-the-coupon-stores-a-null-offer', () =>
        replay(
          '77-insights-name-no-offer-when-the-coupon-stores-a-null-offer',
          get(insightsOf(COUPON_NULL_OFFER)),
        ));

      it('78-insights-name-no-offer-and-read-no-offer-when-the-coupon-stores-no-offer', () =>
        replay(
          '78-insights-name-no-offer-and-read-no-offer-when-the-coupon-stores-no-offer',
          get(insightsOf(COUPON_NO_OFFER)),
        ));

      it('79-insights-name-the-offer-of-a-coupon-that-stores-its-id-as-text', () =>
        replay(
          '79-insights-name-the-offer-of-a-coupon-that-stores-its-id-as-text',
          get(insightsOf(COUPON_TEXT_OFFER)),
        ));

      describe('country-scoped admin', () => {
        beforeEach(() => asCountries(['TH']));

        it('82-insights-of-a-coupon-of-an-offer-in-the-country-are-read', () =>
          replay(
            '82-insights-of-a-coupon-of-an-offer-in-the-country-are-read',
            get(insightsOf(COUPON_TH)),
          ));

        it('83-insights-of-a-coupon-of-an-offer-in-another-country-are-403-and-read-no-activity', () =>
          replay(
            '83-insights-of-a-coupon-of-an-offer-in-another-country-are-403-and-read-no-activity',
            get(insightsOf(COUPON_VN)),
          ));

        it('84-insights-of-a-worldwide-offer-are-read-by-a-country-admin', () =>
          replay(
            '84-insights-of-a-worldwide-offer-are-read-by-a-country-admin',
            get(insightsOf(COUPON_WORLD)),
          ));

        it('85-insights-of-an-offer-that-lists-only-the-legacy-country-text-are-read', () =>
          replay(
            '85-insights-of-an-offer-that-lists-only-the-legacy-country-text-are-read',
            get(insightsOf(COUPON_LEGACY)),
          ));

        it('86-insights-of-an-offer-that-lists-no-country-at-all-are-403', () =>
          replay(
            '86-insights-of-an-offer-that-lists-no-country-at-all-are-403',
            get(insightsOf(COUPON_NO_COUNTRY)),
          ));

        it('87-insights-of-a-coupon-whose-offer-is-not-stored-are-403', () =>
          replay(
            '87-insights-of-a-coupon-whose-offer-is-not-stored-are-403',
            get(insightsOf(COUPON_ORPHAN)),
          ));

        it('88-insights-of-a-coupon-that-stores-a-null-offer-are-403', () =>
          replay(
            '88-insights-of-a-coupon-that-stores-a-null-offer-are-403',
            get(insightsOf(COUPON_NULL_OFFER)),
          ));

        it('89-insights-of-a-coupon-that-stores-no-offer-are-403', () =>
          replay(
            '89-insights-of-a-coupon-that-stores-no-offer-are-403',
            get(insightsOf(COUPON_NO_OFFER)),
          ));
      });

      it('90-insights-for-an-admin-with-no-country-are-403-and-read-no-activity', () => {
        asGoneRegion();
        return replay(
          '90-insights-for-an-admin-with-no-country-are-403-and-read-no-activity',
          get(insightsOf(COUPON_TH)),
        );
      });

      it('97-insights-name-no-offer-when-the-offer-stores-no-name-at-all', async () => {
        const bareOffer = offerRow(OFFER_NO_NAME, 708, 'unused');
        delete bareOffer.offer_name;
        delete bareOffer.offer_name_display;
        await insertPgOffer(pool, schema, bareOffer);
        await insertPgCoupon(
          pool,
          schema,
          couponRow(COUPON_NO_NAME, OFFER_NO_NAME, 'Nameless offer coupon'),
        );
        await replay(
          '97-insights-name-no-offer-when-the-offer-stores-no-name-at-all',
          get(insightsOf(COUPON_NO_NAME)),
        );
      });

      it('98-insights-show-an-empty-reference-for-a-redemption-row-that-stores-none', async () => {
        const row = activityRow(COUPON_TH, 'redemption', 'legacy-1', 5);
        delete row.reference_id;
        await insert([row]);
        await replay(
          '98-insights-show-an-empty-reference-for-a-redemption-row-that-stores-none',
          get(insightsOf(COUPON_TH)),
        );
      });

      describe('failing reads', () => {
        const ONE = () =>
          insert([activityRow(COUPON_TH, 'redemption', 'order-1')]);

        it('91-insights-with-the-coupon-read-down-fail-and-read-no-activity', () =>
          failing(
            'findCouponForInsights',
            down(),
            '91-insights-with-the-coupon-read-down-fail-and-read-no-activity',
            get(insightsOf(COUPON_TH)),
          ));

        it('92-insights-with-the-offer-lookup-down-fail-and-read-no-activity', () =>
          failing(
            'findCouponForInsights',
            down(),
            '92-insights-with-the-offer-lookup-down-fail-and-read-no-activity',
            get(insightsOf(COUPON_TH)),
          ));

        it('93-insights-with-the-view-count-down-fail', async () => {
          await ONE();
          await rejectingRead(
            'countActivities',
            (_couponId, type) => type === 'view',
            '93-insights-with-the-view-count-down-fail',
            get(insightsOf(COUPON_TH)),
          );
        });

        it('94-insights-with-the-copy-count-down-fail', async () => {
          await ONE();
          await rejectingRead(
            'countActivities',
            (_couponId, type) => type === 'copy',
            '94-insights-with-the-copy-count-down-fail',
            get(insightsOf(COUPON_TH)),
          );
        });

        it('95-insights-with-the-redemption-count-down-fail', async () => {
          await ONE();
          await rejectingRead(
            'countActivities',
            (_couponId, type) => type === 'redemption',
            '95-insights-with-the-redemption-count-down-fail',
            get(insightsOf(COUPON_TH)),
          );
        });

        it('96-insights-with-the-redemption-rows-read-down-fail', async () => {
          await ONE();
          await rejectingRead(
            'listRedemptions',
            () => true,
            '96-insights-with-the-redemption-rows-read-down-fail',
            get(insightsOf(COUPON_TH)),
          );
        });
      });
    });
  },
);
