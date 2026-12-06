import { Module } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { CountriesService } from 'src/countries/countries.service';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import {
  loggerWarningLog,
  mongoCommandLog,
} from 'src/test-support/recorded-service-call';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';
import { everyLogEffect } from './testing/every-log-effect';
import { exactCommandLog } from './testing/exact-command-log';
import { withAdminGuardAccounts } from 'src/admin/user-admin/testing/with-admin-guard-accounts';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6463 Part 14: the three coupon-insight routes, recorded on the real
 * OfferModule and a throwaway replica set before `CouponInsightsService` moves
 * behind the data-access layer (`npm run test:mongo`):
 *
 * - `POST /offer/coupons/:couponId/events` -> `recordEngagement`: the public
 *   view and copy facts, one upsert keyed by a server-built dedupe key;
 * - `POST /offer/coupons/:couponId/redemptions` -> `recordRedemption`: the
 *   trusted redemption fact, the country-scope read behind it, the count and
 *   the `quantity_used` update that sends an aggregation pipeline;
 * - `GET /offer/coupons/:couponId/insights` -> `getInsights`: the coupon with
 *   its offer's name, three counts and one page of redemption rows.
 *
 * `offer-admin.recorded.mongo.spec.ts` (Part 3, steps 20 to 26, 30 and 31)
 * records one answer for each route. This file adds what a move could change
 * and they do not pin:
 *
 * - the exact driver command of every step, whole and in the order its keys
 *   were sent (`exactCommandLog`), the order the reads go out in, and every
 *   line the code logs at any Nest level or through `console`;
 * - the awkward rows: a coupon whose offer is not stored, stores null, stores
 *   no key, stores the id as text or stores text that is not an id; an offer
 *   with no display name, no name at all or a name that is a number; a
 *   redemption row with no reference; a stored count that is text, text that
 *   is not a number, null, missing or negative;
 * - the ties of the redemption sort, a page past the end and the page bounds;
 * - each country-scope outcome: in scope, out of scope, a worldwide offer, an
 *   offer with only the legacy `countries` text, an admin with no country;
 * - each read and write failing alone, and a write the store refuses with the
 *   code 11000, 11001 and the text "11000".
 *
 * The recorded clock is 15 Nov 2026 12:00 in Bangkok. The rate limit is off (it
 * has no part in the move, and Part 3 records it).
 */
@Module({
  imports: [LegalDocumentModule, OfferModule, MemberGuardAccountsModule],
})
class CouponInsightsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);
const hex = (id: Types.ObjectId) => id.toHexString();

const FROZEN = new Date('2026-11-15T05:00:00.000Z');

const OFFER_TH = idAt(1_700_500_010);
const OFFER_VN = idAt(1_700_500_011);
const OFFER_BLANK = idAt(1_700_500_012);
const OFFER_WORLD = idAt(1_700_500_013);
const OFFER_LEGACY = idAt(1_700_500_014);
const OFFER_NUMBER_NAME = idAt(1_700_500_015);
const OFFER_NO_COUNTRY = idAt(1_700_500_016);
const OFFER_NO_NAME = idAt(1_700_500_017);
const OFFER_GONE = idAt(1_700_500_098);

const COUPON_TH = idAt(1_700_500_020);
const COUPON_VN = idAt(1_700_500_021);
const COUPON_BLANK = idAt(1_700_500_022);
const COUPON_WORLD = idAt(1_700_500_023);
const COUPON_LEGACY = idAt(1_700_500_024);
const COUPON_NUMBER_NAME = idAt(1_700_500_025);
const COUPON_NO_COUNTRY = idAt(1_700_500_026);
const COUPON_ORPHAN = idAt(1_700_500_027);
const COUPON_NULL_OFFER = idAt(1_700_500_028);
const COUPON_NO_OFFER = idAt(1_700_500_029);
const COUPON_TEXT_OFFER = idAt(1_700_500_030);
const COUPON_BAD_OFFER = idAt(1_700_500_031);
const COUPON_OTHER = idAt(1_700_500_032);
const COUPON_BARE = idAt(1_700_500_033);
const COUPON_NO_NAME = idAt(1_700_500_034);
const COUPON_MISSING = idAt(1_700_500_099);

const COMMANDS = ['coupons', 'coupon_activities', 'offers'] as const;

type Row = Record<string, unknown>;

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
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

const BOOTSTRAP_WORK: Array<[object, string]> = [
  [OfferService.prototype, 'migrateLegacyOfferIndex'],
  [LandingRailMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [SpecificPageBannerMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [CountriesService.prototype, 'seedCompiledCountries'],
];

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

/** An admin whose region is gone: a country scope that holds no country. */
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
  const numberName = offerRow(OFFER_NUMBER_NAME, 706, 12345);
  delete numberName.offer_name_display;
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
    numberName,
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
    couponRow(COUPON_NUMBER_NAME, OFFER_NUMBER_NAME, 'Number name coupon'),
    couponRow(COUPON_NO_COUNTRY, OFFER_NO_COUNTRY, 'Stateless coupon'),
    couponRow(COUPON_ORPHAN, OFFER_GONE, 'Orphan coupon'),
    couponRow(COUPON_NULL_OFFER, null, 'Null offer coupon'),
    couponRow(COUPON_NO_OFFER, undefined, 'No offer coupon'),
    couponRow(COUPON_TEXT_OFFER, hex(OFFER_TH), 'Text offer coupon'),
    couponRow(COUPON_BAD_OFFER, 'not-an-id', 'Bad offer coupon'),
    couponRow(COUPON_OTHER, OFFER_TH, 'Decoy coupon'),
    bare,
  ];
}

let activityCount = 0;

/** A stored activity row. `at` is minutes after the frozen clock. */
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

/**
 * A query that fails the way a down store does: every chained call answers the
 * query again, and awaiting it rejects.
 */
function failingQuery(error: Error): unknown {
  const query: unknown = new Proxy(() => undefined, {
    get: (_target, property) =>
      property === 'then'
        ? (_resolve: unknown, reject: (reason: unknown) => void) =>
            reject(error)
        : () => query,
  });
  return query;
}

const down = () => new Error('mongo down');

const refusedAs = (code: unknown) =>
  Object.assign(
    new Error('E11000 duplicate key error collection: coupon_activities'),
    { code },
  );

describeLocalMongo(
  'coupon insights, recorded with the exact commands (#6463 Part 14)',
  () => {
    jest.setTimeout(120_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    // A second connection reads the rows each step changed, so the harness's
    // own reads are not in the step's commands.
    let quiet: Connection | undefined;
    const started = useAdminSlice('coupon-insights', baseMongoUri!, {
      module: withAdminGuardAccounts(CouponInsightsRecordedModule),
      guards: [AuthAdminGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      newRowsIn: [],
      effects: {
        warnings: loggerWarningLog(),
        logs: everyLogEffect(),
        commands: mongoCommandLog(() => connection(), COMMANDS),
        exact: exactCommandLog(() => connection(), COMMANDS),
        coupons: changedRowsIn(() => quiet!, 'coupons'),
        coupon_activities: changedRowsIn(() => quiet!, 'coupon_activities', {
          // The upserts leave `_id` to the server.
          omitInsertedId: true,
        }),
        offers: changedRowsIn(() => quiet!, 'offers'),
      },
    });
    connection = started.connection;
    const { replay } = started;

    const model = (name: string) => connection().model(name);
    const insert = (collection: string, rows: Row[]) =>
      connection().collection(collection).insertMany(rows);
    const setCoupon = (id: Types.ObjectId, fields: Row) =>
      connection()
        .collection('coupons')
        .updateOne({ _id: id }, { $set: fields });

    /** Runs a step with `method` of `target` failing as `error` says. */
    async function failing(
      target: object,
      method: string,
      error: Error,
      name: string,
      req: RecordedRequest,
    ): Promise<void> {
      const spy = jest
        .spyOn(target as Record<string, () => unknown>, method)
        .mockImplementation(() => {
          throw error;
        });
      try {
        await replay(name, req);
      } finally {
        spy.mockRestore();
      }
    }

    /**
     * Runs a step with one of the reads of `getInsights` rejecting after the
     * call returns, as a store that goes down mid-read does. The four reads go
     * out together, so a throw while they are built would stop the others from
     * being sent, which no store failure does.
     */
    async function rejectingRead(
      target: object,
      method: string,
      when: (filter: Row) => boolean,
      name: string,
      req: RecordedRequest,
    ): Promise<void> {
      const original = (
        target as Record<string, (...args: unknown[]) => unknown>
      )[method].bind(target);
      const spy = jest
        .spyOn(target as Record<string, () => unknown>, method)
        .mockImplementation(((...args: unknown[]) =>
          when(args[0] as Row)
            ? failingQuery(down())
            : original(...args)) as () => unknown);
      try {
        await replay(name, req);
      } finally {
        spy.mockRestore();
      }
    }

    beforeAll(async () => {
      quiet = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
        )
        .asPromise();
    });

    afterAll(async () => {
      await quiet?.close();
    });

    beforeEach(async () => {
      resetCaller();
      activityCount = 0;
      for (const name of ['offers', 'coupons', 'coupon_activities']) {
        await connection().collection(name).deleteMany({});
      }
      await insert('offers', offerWorld());
      await insert('coupons', couponWorld());
    });

    describe('POST /offer/coupons/:couponId/events', () => {
      const view = (eventId = 'view-0001') => ({ eventType: 'view', eventId });

      it('01-event-view-is-recorded-once-under-the-server-built-key', () =>
        replay(
          '01-event-view-is-recorded-once-under-the-server-built-key',
          post(eventsOf(COUPON_TH), view()),
        ));

      it('02-event-copy-is-recorded-beside-a-view-with-the-same-event-id', async () => {
        await insert('coupon_activities', [
          activityRow(COUPON_TH, 'view', 'shared-id-01'),
        ]);
        await replay(
          '02-event-copy-is-recorded-beside-a-view-with-the-same-event-id',
          post(eventsOf(COUPON_TH), {
            eventType: 'copy',
            eventId: 'shared-id-01',
          }),
        );
      });

      it('03-event-with-a-stored-key-answers-recorded-false-and-writes-nothing', async () => {
        await insert('coupon_activities', [
          activityRow(COUPON_TH, 'view', 'view-0001'),
        ]);
        await replay(
          '03-event-with-a-stored-key-answers-recorded-false-and-writes-nothing',
          post(eventsOf(COUPON_TH), view()),
        );
      });

      it('04-event-with-the-same-event-id-on-another-coupon-is-recorded', async () => {
        await insert('coupon_activities', [
          activityRow(COUPON_OTHER, 'view', 'view-0001'),
        ]);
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
          model('Coupon'),
          'exists',
          down(),
          '12-event-with-the-coupon-read-down-fails-and-writes-nothing',
          post(eventsOf(COUPON_TH), view()),
        ));

      it('13-event-with-the-write-down-fails-and-writes-nothing', () =>
        failing(
          model('CouponActivity'),
          'updateOne',
          down(),
          '13-event-with-the-write-down-fails-and-writes-nothing',
          post(eventsOf(COUPON_TH), view()),
        ));

      it('14-event-the-store-refuses-as-a-duplicate-key-answers-recorded-false', () =>
        failing(
          model('CouponActivity'),
          'updateOne',
          refusedAs(11000),
          '14-event-the-store-refuses-as-a-duplicate-key-answers-recorded-false',
          post(eventsOf(COUPON_TH), view()),
        ));

      it('15-event-the-store-refuses-with-code-11001-fails', () =>
        failing(
          model('CouponActivity'),
          'updateOne',
          refusedAs(11001),
          '15-event-the-store-refuses-with-code-11001-fails',
          post(eventsOf(COUPON_TH), view()),
        ));

      it('16-event-the-store-refuses-with-the-code-as-text-fails', () =>
        failing(
          model('CouponActivity'),
          'updateOne',
          refusedAs('11000'),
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
        await insert('coupon_activities', [
          activityRow(COUPON_TH, 'redemption', 'merchant-order-1'),
        ]);
        await replay(
          '20-redemption-retried-after-its-row-was-saved-uncounted-answers-false-and-counts-it-once',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('21-redemption-keeps-a-stored-count-above-the-recorded-uses', async () => {
        await setCoupon(COUPON_TH, { quantity_used: 5 });
        await replay(
          '21-redemption-keeps-a-stored-count-above-the-recorded-uses',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('22-redemption-reads-a-stored-count-of-text-as-a-number-so-the-fifth-use-ends-at-5', async () => {
        await setCoupon(COUPON_TH, { quantity_used: '3' });
        await insert('coupon_activities', uncounted(4));
        await replay(
          '22-redemption-reads-a-stored-count-of-text-as-a-number-so-the-fifth-use-ends-at-5',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('23-redemption-keeps-a-text-count-above-the-recorded-uses-and-stores-it-as-a-number', async () => {
        await setCoupon(COUPON_TH, { quantity_used: '7' });
        await replay(
          '23-redemption-keeps-a-text-count-above-the-recorded-uses-and-stores-it-as-a-number',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('24-redemption-counts-from-zero-when-the-stored-count-is-not-a-number', async () => {
        await setCoupon(COUPON_TH, { quantity_used: 'n/a' });
        await insert('coupon_activities', uncounted(1));
        await replay(
          '24-redemption-counts-from-zero-when-the-stored-count-is-not-a-number',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('25-redemption-counts-from-zero-when-the-stored-count-is-null', async () => {
        await setCoupon(COUPON_TH, { quantity_used: null });
        await replay(
          '25-redemption-counts-from-zero-when-the-stored-count-is-null',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('26-redemption-counts-from-zero-when-the-coupon-stores-no-count', async () => {
        await connection()
          .collection('coupons')
          .updateOne({ _id: COUPON_TH }, { $unset: { quantity_used: '' } });
        await replay(
          '26-redemption-counts-from-zero-when-the-coupon-stores-no-count',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('27-redemption-counts-the-redemptions-of-this-coupon-and-no-other-fact', async () => {
        await insert('coupon_activities', [
          activityRow(COUPON_TH, 'view', 'view-0001'),
          activityRow(COUPON_TH, 'copy', 'copy-0001'),
          ...uncounted(2),
          ...uncounted(3, COUPON_OTHER),
        ]);
        await replay(
          '27-redemption-counts-the-redemptions-of-this-coupon-and-no-other-fact',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('28-redemption-with-the-same-reference-on-another-coupon-is-recorded', async () => {
        await insert('coupon_activities', [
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
          post(redemptionsOf(COUPON_TH), redeem({ referenceId: 'ab' })),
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

      describe('a country admin, whose scope reads the coupon with its offer', () => {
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

        it('43-redemption-on-a-coupon-whose-offer-id-is-not-an-id-fails-with-the-casting-error', () =>
          replay(
            '43-redemption-on-a-coupon-whose-offer-id-is-not-an-id-fails-with-the-casting-error',
            post(redemptionsOf(COUPON_BAD_OFFER), redeem()),
          ));

        it('44-redemption-for-a-coupon-that-is-not-stored-is-404-after-the-coupon-read', () =>
          replay(
            '44-redemption-for-a-coupon-that-is-not-stored-is-404-after-the-coupon-read',
            post(redemptionsOf(COUPON_MISSING), redeem()),
          ));

        it('45-redemption-with-the-coupon-read-down-fails-and-writes-nothing', () =>
          failing(
            model('Coupon'),
            'findById',
            down(),
            '45-redemption-with-the-coupon-read-down-fails-and-writes-nothing',
            post(redemptionsOf(COUPON_TH), redeem()),
          ));

        it('46-redemption-with-the-offer-lookup-down-fails-and-writes-nothing', () =>
          failing(
            model('Offer'),
            'find',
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
          model('Coupon'),
          'exists',
          down(),
          '48-redemption-with-the-existence-read-down-fails-and-writes-nothing',
          post(redemptionsOf(COUPON_TH), redeem()),
        ));

      it('49-redemption-with-the-write-down-fails-and-writes-nothing', () =>
        failing(
          model('CouponActivity'),
          'updateOne',
          down(),
          '49-redemption-with-the-write-down-fails-and-writes-nothing',
          post(redemptionsOf(COUPON_TH), redeem()),
        ));

      it('50-redemption-the-store-refuses-as-a-duplicate-key-still-counts-and-answers-false', async () => {
        await insert('coupon_activities', [
          activityRow(COUPON_TH, 'redemption', 'merchant-order-1'),
        ]);
        await failing(
          model('CouponActivity'),
          'updateOne',
          refusedAs(11000),
          '50-redemption-the-store-refuses-as-a-duplicate-key-still-counts-and-answers-false',
          post(redemptionsOf(COUPON_TH), redeem()),
        );
      });

      it('51-redemption-the-store-refuses-with-code-11001-fails-and-counts-nothing', () =>
        failing(
          model('CouponActivity'),
          'updateOne',
          refusedAs(11001),
          '51-redemption-the-store-refuses-with-code-11001-fails-and-counts-nothing',
          post(redemptionsOf(COUPON_TH), redeem()),
        ));

      it('52-redemption-with-the-count-down-fails-after-the-row-is-saved', () =>
        failing(
          model('CouponActivity'),
          'countDocuments',
          down(),
          '52-redemption-with-the-count-down-fails-after-the-row-is-saved',
          post(redemptionsOf(COUPON_TH), redeem()),
        ));

      it('53-redemption-with-the-quantity-update-down-fails-after-the-row-is-saved', () =>
        failing(
          model('Coupon'),
          'updateOne',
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
        await insert('coupon_activities', [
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
        await insert('coupon_activities', [
          activityRow(COUPON_TH, 'view', 'view-0001'),
          activityRow(COUPON_TH, 'view', 'view-0002'),
          activityRow(COUPON_TH, 'view', 'view-0003'),
          activityRow(COUPON_TH, 'copy', 'copy-0001'),
        ]);
        await replay(
          '56-insights-round-the-copy-rate-to-one-decimal',
          get(insightsOf(COUPON_TH)),
        );
      });

      it('57-insights-take-the-larger-of-the-stored-count-and-the-redemptions', async () => {
        await setCoupon(COUPON_TH, { quantity_used: 9 });
        await insert('coupon_activities', redemptions(3));
        await replay(
          '57-insights-take-the-larger-of-the-stored-count-and-the-redemptions',
          get(insightsOf(COUPON_TH)),
        );
      });

      it('58-insights-read-a-stored-count-of-text-as-a-number', async () => {
        await setCoupon(COUPON_TH, { quantity_used: '7' });
        await replay(
          '58-insights-read-a-stored-count-of-text-as-a-number',
          get(insightsOf(COUPON_TH)),
        );
      });

      it('59-insights-read-a-stored-count-that-is-not-a-number-as-zero', async () => {
        await setCoupon(COUPON_TH, { quantity_used: 'n/a' });
        await replay(
          '59-insights-read-a-stored-count-that-is-not-a-number-as-zero',
          get(insightsOf(COUPON_TH)),
        );
      });

      it('60-insights-read-a-negative-stored-count-as-zero', async () => {
        await setCoupon(COUPON_TH, { quantity_used: -4 });
        await replay(
          '60-insights-read-a-negative-stored-count-as-zero',
          get(insightsOf(COUPON_TH)),
        );
      });

      describe('the redemption page', () => {
        // Five redemptions: order-3 and order-4 share a time, so the newest
        // first is order-5, order-4, order-3 (the higher id first), order-2,
        // order-1 (the same tie, the higher id first).
        const FIVE = () => [
          activityRow(COUPON_TH, 'redemption', 'order-1', 10),
          activityRow(COUPON_TH, 'redemption', 'order-2', 10),
          activityRow(COUPON_TH, 'redemption', 'order-3', 20),
          activityRow(COUPON_TH, 'redemption', 'order-4', 20),
          activityRow(COUPON_TH, 'redemption', 'order-5', 30),
          activityRow(COUPON_OTHER, 'redemption', 'order-6', 40),
        ];

        it('61-insights-first-page-of-two-shows-the-two-newest-and-counts-all-five', async () => {
          await insert('coupon_activities', FIVE());
          await replay(
            '61-insights-first-page-of-two-shows-the-two-newest-and-counts-all-five',
            get(insightsOf(COUPON_TH, '?page=1&limit=2')),
          );
        });

        it('62-insights-second-page-of-two-breaks-the-tie-by-the-higher-id', async () => {
          await insert('coupon_activities', FIVE());
          await replay(
            '62-insights-second-page-of-two-breaks-the-tie-by-the-higher-id',
            get(insightsOf(COUPON_TH, '?page=2&limit=2')),
          );
        });

        it('63-insights-last-page-holds-the-one-row-left', async () => {
          await insert('coupon_activities', FIVE());
          await replay(
            '63-insights-last-page-holds-the-one-row-left',
            get(insightsOf(COUPON_TH, '?page=3&limit=2')),
          );
        });

        it('64-insights-a-page-past-the-last-is-empty-and-keeps-the-total', async () => {
          await insert('coupon_activities', FIVE());
          await replay(
            '64-insights-a-page-past-the-last-is-empty-and-keeps-the-total',
            get(insightsOf(COUPON_TH, '?page=4&limit=2')),
          );
        });

        it('65-insights-without-a-page-or-a-limit-read-page-1-of-25', async () => {
          await insert('coupon_activities', FIVE());
          await replay(
            '65-insights-without-a-page-or-a-limit-read-page-1-of-25',
            get(insightsOf(COUPON_TH)),
          );
        });

        it('66-insights-with-a-limit-of-100-read-the-whole-page', async () => {
          await insert('coupon_activities', FIVE());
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

      it('80-insights-of-a-coupon-whose-offer-id-is-not-an-id-fail-with-the-casting-error', () =>
        replay(
          '80-insights-of-a-coupon-whose-offer-id-is-not-an-id-fail-with-the-casting-error',
          get(insightsOf(COUPON_BAD_OFFER)),
        ));

      it('81-insights-of-an-offer-whose-name-is-a-number-fail-after-the-activity-reads', () =>
        replay(
          '81-insights-of-an-offer-whose-name-is-a-number-fail-after-the-activity-reads',
          get(insightsOf(COUPON_NUMBER_NAME)),
        ));

      describe('a country admin', () => {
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
        const nameless = offerRow(OFFER_NO_NAME, 708, 'unused');
        delete nameless.offer_name;
        delete nameless.offer_name_display;
        await insert('offers', [nameless]);
        await insert('coupons', [
          couponRow(COUPON_NO_NAME, OFFER_NO_NAME, 'Nameless offer coupon'),
        ]);
        await replay(
          '97-insights-name-no-offer-when-the-offer-stores-no-name-at-all',
          get(insightsOf(COUPON_NO_NAME)),
        );
      });

      it('98-insights-show-an-empty-reference-for-a-redemption-row-that-stores-none', async () => {
        const legacy = activityRow(COUPON_TH, 'redemption', 'legacy-1', 5);
        delete legacy.reference_id;
        await insert('coupon_activities', [legacy]);
        await replay(
          '98-insights-show-an-empty-reference-for-a-redemption-row-that-stores-none',
          get(insightsOf(COUPON_TH)),
        );
      });

      describe('each read down alone', () => {
        const ONE = async () =>
          insert('coupon_activities', [
            activityRow(COUPON_TH, 'view', 'view-0001'),
            activityRow(COUPON_TH, 'copy', 'copy-0001'),
            activityRow(COUPON_TH, 'redemption', 'order-1'),
          ]);

        it('91-insights-with-the-coupon-read-down-fail-and-read-no-activity', () =>
          failing(
            model('Coupon'),
            'findById',
            down(),
            '91-insights-with-the-coupon-read-down-fail-and-read-no-activity',
            get(insightsOf(COUPON_TH)),
          ));

        it('92-insights-with-the-offer-lookup-down-fail-and-read-no-activity', () =>
          failing(
            model('Offer'),
            'find',
            down(),
            '92-insights-with-the-offer-lookup-down-fail-and-read-no-activity',
            get(insightsOf(COUPON_TH)),
          ));

        it('93-insights-with-the-view-count-down-fail', async () => {
          await ONE();
          await rejectingRead(
            model('CouponActivity'),
            'countDocuments',
            (filter) => filter.event_type === 'view',
            '93-insights-with-the-view-count-down-fail',
            get(insightsOf(COUPON_TH)),
          );
        });

        it('94-insights-with-the-copy-count-down-fail', async () => {
          await ONE();
          await rejectingRead(
            model('CouponActivity'),
            'countDocuments',
            (filter) => filter.event_type === 'copy',
            '94-insights-with-the-copy-count-down-fail',
            get(insightsOf(COUPON_TH)),
          );
        });

        it('95-insights-with-the-redemption-count-down-fail', async () => {
          await ONE();
          await rejectingRead(
            model('CouponActivity'),
            'countDocuments',
            (filter) => filter.event_type === 'redemption',
            '95-insights-with-the-redemption-count-down-fail',
            get(insightsOf(COUPON_TH)),
          );
        });

        it('96-insights-with-the-redemption-rows-read-down-fail', async () => {
          await ONE();
          await rejectingRead(
            model('CouponActivity'),
            'find',
            () => true,
            '96-insights-with-the-redemption-rows-read-down-fail',
            get(insightsOf(COUPON_TH)),
          );
        });
      });
    });
  },
);
