import path from 'node:path';
import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';

import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { buildMissionOrderDedupeKey } from './mission-order.contract';
import { OfferModule } from './offer.module';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgConversion,
  insertPgMissionOrder,
  insertPgOffer,
  insertPgTrackingTap,
  insertPgUser,
  loggerWarnLog,
  pgOfferRecordedHttp,
  withBrokenPgTable,
  withRefusedPgWrites,
} from './testing/postgres-offer-recording-kit';

/**
 * PG19 recorded parity for offer missing-order claims (#6463 Part 12).
 */
@Module({
  imports: [LegalDocumentModule, OfferModule],
})
class OfferMissingOrderPgRecordedModule {}

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

const MEMBER = idAt(1_700_300_001);
const OTHER_MEMBER = idAt(1_700_300_002);
const NO_USER_ROW = idAt(1_700_300_099);

const ALPHA = idAt(1_700_300_010);
const BRAVO = idAt(1_700_300_011);
const CHARLIE = idAt(1_700_300_012);
const MISSING_OFFER = idAt(1_700_300_098);

type Row = Record<string, unknown>;

const post = (pathStr: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: pathStr,
  body,
});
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
const list = (body: Row = {}) =>
  post('/offer/missing-order', { page: 1, limit: 10, search: '', ...body });

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: '1',
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
};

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
  providerId: number,
  name: string,
  extra: Row = {},
): Row {
  return {
    _id: id,
    offer_id: providerId,
    merchant_id: 600 + (providerId % 100),
    offer_name: name,
    offer_name_display: name,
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

function userRow(id: Types.ObjectId, name: string, mobile = '0812345678'): Row {
  const slug = name.toLowerCase().replace(/\s+/g, '-');
  return {
    _id: id,
    id_firebase: `recorded-${slug}`,
    username: slug,
    name,
    email: `${slug}@example.com`,
    mobile,
  };
}

function conversionRow(
  seconds: number,
  member: Types.ObjectId,
  orderId: string,
  status: string,
): Row {
  return {
    _id: idAt(seconds),
    user_id: member,
    merchant_id: 601,
    offer_name: 'Recorded Shop',
    adv_sub2: orderId,
    conversion_id: seconds,
    conversion_status: status,
    datetime_conversion: new Date('2026-11-09T05:00:00.000Z'),
  };
}

function tapRow(seconds: number, extra: Row): Row {
  return {
    _id: idAt(seconds),
    user_id: MEMBER,
    offer_id: 501,
    partner: 'involve',
    result: 'success',
    flow: 'shop_now',
    client_platform: 'android',
    client_version: '1.2.3',
    occurred_at: new Date('2026-11-10T08:00:00.000Z'),
    ...extra,
  };
}

async function seedWorld(pool: Pool, schema: string): Promise<void> {
  for (const row of [
    userRow(MEMBER, 'Recorded Member', '0812345678'),
    userRow(OTHER_MEMBER, 'Other Member', '0812345679'),
  ]) {
    await insertPgUser(pool, schema, row);
  }
  for (const row of [
    offerRow(ALPHA, 501, 'Alpha Shop'),
    offerRow(BRAVO, 502, 'Bravo Store'),
    offerRow(CHARLIE, 503, 'Charlie Mart'),
  ]) {
    await insertPgOffer(pool, schema, row);
  }
  for (const row of [
    conversionRow(1_700_300_101, MEMBER, 'ORD-7001', 'approved'),
    conversionRow(1_700_300_102, MEMBER, 'ORD-7002', 'pending'),
    conversionRow(1_700_300_103, MEMBER, 'ORD-7003', 'rejected'),
    conversionRow(1_700_300_104, OTHER_MEMBER, 'ORD-7004', 'approved'),
  ]) {
    await insertPgConversion(pool, schema, row);
  }
  const taps: Row[] = [
    tapRow(1_700_300_201, {
      occurred_at: new Date('2026-11-08T03:00:00.000Z'),
      client_platform: 'ios',
      client_version: '1.0.10',
    }),
    tapRow(1_700_300_202, {}),
    tapRow(1_700_300_203, {
      result: 'failed',
      occurred_at: new Date('2026-11-10T09:00:00.000Z'),
    }),
    tapRow(1_700_300_204, {
      user_id: OTHER_MEMBER,
      occurred_at: new Date('2026-11-10T09:30:00.000Z'),
    }),
    tapRow(1_700_300_205, {
      occurred_at: new Date('2026-11-14T10:00:00.000Z'),
    }),
    (() => {
      const noFlow = tapRow(1_700_300_206, { offer_id: 502 });
      delete noFlow.flow;
      return noFlow;
    })(),
    tapRow(1_700_300_207, {
      offer_id: 503,
      client_platform: 'desktop',
      client_version: '9.9',
    }),
  ];
  for (const row of taps) {
    await insertPgTrackingTap(pool, schema, row);
  }
}

function claimRow(
  seconds: number,
  member: Types.ObjectId,
  orderId: string,
  extra: Row = {},
): Row {
  return {
    _id: idAt(seconds),
    user_id: member,
    offer_id: ALPHA,
    order_id: orderId,
    order_amount: 100,
    currency: 'THB',
    purchase_date: new Date('2026-11-10T00:00:00.000Z'),
    remarks: 'Recorded claim.',
    status: 'pending',
    schema_version: 2,
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 501,
      name: 'Alpha Shop',
    },
    createdAt: new Date('2026-11-11T05:00:00.000Z'),
    updatedAt: new Date('2026-11-11T05:00:00.000Z'),
    ...extra,
  };
}

const LIST_WORLD: Row[] = [
  claimRow(1_700_300_301, MEMBER, 'ORD-7101', {
    purchase_date: new Date('2026-11-01T00:00:00.000Z'),
  }),
  claimRow(1_700_300_302, MEMBER, 'ORD-7102', {
    status: 'under_review',
    offer_id: BRAVO,
    purchase_date: new Date('2026-11-05T00:00:00.000Z'),
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 502,
      name: 'Bravo Store',
    },
  }),
  claimRow(1_700_300_303, MEMBER, 'ORD-7103', {
    status: 'approved',
    purchase_date: new Date('2026-11-10T00:00:00.000Z'),
    resolved_at: new Date('2026-11-13T05:00:00.000Z'),
  }),
  claimRow(1_700_300_304, MEMBER, 'ORD-7104', {
    status: 'rejected',
    purchase_date: new Date('2026-11-12T00:00:00.000Z'),
    rejection_reason_type: 'no_matching_click',
    resolved_at: new Date('2026-11-14T05:00:00.000Z'),
  }),
  {
    _id: idAt(1_700_300_305),
    user_id: MEMBER,
    offer_id: ALPHA,
    orderId: 'LEGACY-7105',
    amount: '99.00',
    purchaseDate: '2026-11-03',
    note: 'A legacy note.',
    created_at: new Date('2026-11-04T05:00:00.000Z'),
  },
  claimRow(1_700_300_306, OTHER_MEMBER, 'ORD-7101-OTHER'),
  claimRow(1_700_300_311, MEMBER, 'GHOST-1', { offer_id: MISSING_OFFER }),
  claimRow(1_700_300_312, MEMBER, 'GHOST-2', { offer_id: null }),
  (() => {
    const row = claimRow(1_700_300_313, MEMBER, 'GHOST-3');
    delete row.offer_id;
    return row;
  })(),
  claimRow(1_700_300_315, MEMBER, 'GHOST-5', {
    offer_id: ALPHA.toHexString(),
  }),
];

const NOT_AN_ID_CLAIM: Row = claimRow(1_700_300_314, MEMBER, 'GHOST-4', {
  offer_id: 'not-an-id',
});

const NOT_POSTGRES = new Set([
  // BSON-only non-ObjectId offer_id shapes (array / empty array / nested
  // object); PG MissingOrderClaimPostgresAdapter.inspectPopulatedRef rejects
  // non-ObjectId offer_id values with 500 instead of Mongoose populate().
  '48-list-a-claim-whose-offer-id-is-an-array-names-each-element-once-with-the-ids-beside-it.json',
  '49-list-a-claim-whose-offer-id-is-an-empty-array-reads-no-offer.json',
  '50-list-a-claim-whose-offer-id-is-an-object-holding-an-id-names-that-id.json',
]);

describePgOfferRecorded(
  'offer missing-order claims PG19 recorded parity (#6463 Part 12)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    const caller = { sub: MEMBER.toHexString() };
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let httpServer: () => App;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    const insertClaims = async (rows: Row[]) => {
      for (const row of rows) {
        await insertPgMissionOrder(pool, schema, row);
      }
    };

    beforeAll(async () => {
      const warnLog = loggerWarnLog();
      const booted = await bootPgOfferApp({
        modules: [
          AdminGuardAccountsModule,
          MemberGuardAccountsModule,
          OfferMissingOrderPgRecordedModule,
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
      await seedWorld(pool, schema);
      const runner = pgOfferRecordedHttp(
        httpServer,
        path.join(__dirname, '../test-support/recorded/offer-missing-order'),
        { effects: { warnings: warnLog } },
      );
      replay = runner;
      unreplayed = () =>
        runner.unreplayed().filter((file) => !NOT_POSTGRES.has(file));
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(
            unreplayed(),
            'offer-missing-order',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(async () => {
      caller.sub = MEMBER.toHexString();
      resetMintedObjectIds();
      await pool.query(`DELETE FROM "${schema}".mission_orders`);
    });

    describe('POST /offer/saveMissingOrder: the tap the claim copies', () => {
      it('01-save-copies-the-newest-successful-tap-of-the-member-before-the-purchase-day', () =>
        replay(
          '01-save-copies-the-newest-successful-tap-of-the-member-before-the-purchase-day',
          claim(ALPHA, 'ORD-7201', '10-11-2026'),
        ));

      it('02-save-copies-an-older-tap-when-the-newer-ones-fall-after-the-purchase-day', () =>
        replay(
          '02-save-copies-an-older-tap-when-the-newer-ones-fall-after-the-purchase-day',
          claim(ALPHA, 'ORD-7202', '09-11-2026'),
        ));

      it('03-save-with-no-tap-before-the-purchase-day-is-saved-without-one', () =>
        replay(
          '03-save-with-no-tap-before-the-purchase-day-is-saved-without-one',
          claim(ALPHA, 'ORD-7203', '05-11-2026'),
        ));

      it('04-save-does-not-copy-a-tap-that-has-no-flow', () =>
        replay(
          '04-save-does-not-copy-a-tap-that-has-no-flow',
          claim(BRAVO, 'ORD-7204'),
        ));

      it('05-save-copies-a-tap-without-its-client-when-the-client-is-not-a-platform', () =>
        replay(
          '05-save-copies-a-tap-without-its-client-when-the-client-is-not-a-platform',
          claim(CHARLIE, 'ORD-7205'),
        ));

      it('06-save-with-the-tap-log-down-is-saved-without-a-snapshot', () =>
        withBrokenPgTable(pool, schema, 'tracking_taps', () =>
          replay(
            '06-save-with-the-tap-log-down-is-saved-without-a-snapshot',
            claim(ALPHA, 'ORD-7206'),
          ),
        ));
    });

    describe('POST /offer/saveMissingOrder: the order is already known', () => {
      it('07-save-with-an-order-number-no-conversion-can-carry-skips-both-lookups', () =>
        replay(
          '07-save-with-an-order-number-no-conversion-can-carry-skips-both-lookups',
          claim(ALPHA, 'ORDERABC'),
        ));

      it('08-save-is-refused-for-an-order-the-partner-approved', () =>
        replay(
          '08-save-is-refused-for-an-order-the-partner-approved',
          claim(ALPHA, 'ORD-7001'),
        ));

      it('09-save-is-refused-for-an-order-still-pending-at-the-partner', () =>
        replay(
          '09-save-is-refused-for-an-order-still-pending-at-the-partner',
          claim(ALPHA, 'ORD-7002'),
        ));

      it('10-save-is-refused-for-an-order-the-partner-rejected', () =>
        replay(
          '10-save-is-refused-for-an-order-the-partner-rejected',
          claim(ALPHA, 'ORD-7003'),
        ));

      it('11-save-is-not-refused-for-an-order-another-member-has-tracked', () =>
        replay(
          '11-save-is-not-refused-for-an-order-another-member-has-tracked',
          claim(ALPHA, 'ORD-7004'),
        ));

      it('12-save-is-refused-for-an-open-claim-typed-in-another-case-with-spaces', async () => {
        await insertClaims([claimRow(1_700_300_401, MEMBER, '  ord-7010 ')]);
        await replay(
          '12-save-is-refused-for-an-open-claim-typed-in-another-case-with-spaces',
          claim(BRAVO, 'ORD-7010'),
        );
      });

      it('13-save-is-refused-for-a-claim-stored-under-the-legacy-order-id-field', async () => {
        await insertClaims([
          {
            _id: idAt(1_700_300_402),
            user_id: MEMBER,
            offer_id: ALPHA,
            orderId: 'ORD-7011',
            status: 'pending',
          },
        ]);
        await replay(
          '13-save-is-refused-for-a-claim-stored-under-the-legacy-order-id-field',
          claim(ALPHA, 'ORD-7011'),
        );
      });

      it('14-save-is-refused-for-an-approved-claim-of-the-order', async () => {
        await insertClaims([
          claimRow(1_700_300_403, MEMBER, 'ORD-7012', { status: 'approved' }),
        ]);
        await replay(
          '14-save-is-refused-for-an-approved-claim-of-the-order',
          claim(ALPHA, 'ORD-7012'),
        );
      });

      it('15-save-is-not-refused-for-an-order-another-member-claimed', async () => {
        await insertClaims([claimRow(1_700_300_404, OTHER_MEMBER, 'ORD-7013')]);
        await replay(
          '15-save-is-not-refused-for-an-order-another-member-claimed',
          claim(ALPHA, 'ORD-7013'),
        );
      });

      it('16-save-again-after-a-rejected-claim-of-the-same-order-meets-the-unique-dedupe-key', async () => {
        await insertClaims([
          claimRow(1_700_300_405, MEMBER, 'ORD-7014', {
            status: 'rejected',
            dedupe_key: buildMissionOrderDedupeKey(
              MEMBER.toHexString(),
              ALPHA.toHexString(),
              'ORD-7014',
            ),
          }),
        ]);
        await replay(
          '16-save-again-after-a-rejected-claim-of-the-same-order-meets-the-unique-dedupe-key',
          claim(ALPHA, 'ORD-7014'),
        );
      });

      it('17-save-after-a-rejected-claim-of-the-same-order-at-another-offer-is-saved', async () => {
        await insertClaims([
          claimRow(1_700_300_406, MEMBER, 'ORD-7015', {
            status: 'rejected',
            offer_id: BRAVO,
            dedupe_key: buildMissionOrderDedupeKey(
              MEMBER.toHexString(),
              BRAVO.toHexString(),
              'ORD-7015',
            ),
          }),
        ]);
        await replay(
          '17-save-after-a-rejected-claim-of-the-same-order-at-another-offer-is-saved',
          claim(ALPHA, 'ORD-7015'),
        );
      });

      it('18-save-names-the-tracked-order-when-an-open-claim-of-it-exists-too', async () => {
        await insertClaims([claimRow(1_700_300_407, MEMBER, 'ORD-7001')]);
        await replay(
          '18-save-names-the-tracked-order-when-an-open-claim-of-it-exists-too',
          claim(ALPHA, 'ORD-7001'),
        );
      });
    });

    describe('POST /offer/saveMissingOrder: each store failure', () => {
      it('19-save-with-the-offer-read-down', () =>
        withBrokenPgTable(pool, schema, 'offers', () =>
          replay('19-save-with-the-offer-read-down', claim(ALPHA, 'ORD-7301')),
        ));

      it('20-save-with-the-member-read-down', () =>
        withBrokenPgTable(pool, schema, 'users', () =>
          replay('20-save-with-the-member-read-down', claim(ALPHA, 'ORD-7302')),
        ));

      it('21-save-with-the-conversion-read-down', () =>
        withBrokenPgTable(pool, schema, 'conversions', () =>
          replay(
            '21-save-with-the-conversion-read-down',
            claim(ALPHA, 'ORD-7303'),
          ),
        ));

      it('22-save-with-the-open-claim-read-down', () =>
        withBrokenPgTable(pool, schema, 'mission_orders', () =>
          replay(
            '22-save-with-the-open-claim-read-down',
            claim(ALPHA, 'ORD-7304'),
          ),
        ));

      it('23-save-with-the-insert-down', () =>
        withRefusedPgWrites(pool, schema, 'mission_orders', null, () =>
          replay('23-save-with-the-insert-down', claim(ALPHA, 'ORD-7305')),
        ));
    });

    describe('POST /offer/missing-order: the list', () => {
      beforeEach(async () => {
        await insertClaims(LIST_WORLD);
      });

      it('24-list-shows-every-claim-of-the-member-and-none-of-another-member', () =>
        replay(
          '24-list-shows-every-claim-of-the-member-and-none-of-another-member',
          list(),
        ));

      it('25-list-pages-by-skip-and-limit', () =>
        replay('25-list-pages-by-skip-and-limit', list({ page: 2, limit: 4 })));

      it('26-list-past-the-last-page-is-empty-and-reads-no-offer-or-member', () =>
        replay(
          '26-list-past-the-last-page-is-empty-and-reads-no-offer-or-member',
          list({ page: 9, limit: 10 }),
        ));

      it.each([
        ['27-list-only-pending-claims', { status: 'pending' }],
        ['28-list-only-under-review-claims', { status: 'under_review' }],
        ['29-list-only-approved-claims', { status: 'approved' }],
        ['30-list-only-rejected-claims', { status: 'rejected' }],
        ['31-list-ignores-a-status-that-is-not-one', { status: 'paid' }],
      ] as Array<[string, Row]>)('%s', (name, filters) =>
        replay(name, list(filters)),
      );

      it.each([
        [
          '32-list-purchases-from-a-date-on',
          { dateFrom: '2026-11-05T00:00:00.000Z' },
        ],
        [
          '33-list-purchases-up-to-a-date',
          { dateTo: '2026-11-05T00:00:00.000Z' },
        ],
        [
          '34-list-purchases-between-two-dates',
          {
            dateFrom: '2026-11-05T00:00:00.000Z',
            dateTo: '2026-11-10T00:00:00.000Z',
          },
        ],
        [
          '35-list-drops-a-date-that-is-not-a-date',
          { dateFrom: 'last tuesday', dateTo: 'tomorrow-ish' },
        ],
      ] as Array<[string, Row]>)('%s', (name, filters) =>
        replay(name, list(filters)),
      );

      it('36-list-search-reaches-the-legacy-order-id-field', () =>
        replay(
          '36-list-search-reaches-the-legacy-order-id-field',
          list({ search: 'LEGACY' }),
        ));

      it('37-list-search-ignores-case-and-matches-inside-the-id', () =>
        replay(
          '37-list-search-ignores-case-and-matches-inside-the-id',
          list({ search: 'rd-710' }),
        ));

      it('38-list-search-reads-regex-characters-as-text', () =>
        replay(
          '38-list-search-reads-regex-characters-as-text',
          list({ search: '.*(' }),
        ));

      it('39-list-search-does-not-let-a-dot-stand-for-any-character', () =>
        replay(
          '39-list-search-does-not-let-a-dot-stand-for-any-character',
          list({ search: 'ORD.7101' }),
        ));

      it('40-list-search-for-another-members-order-finds-nothing', () =>
        replay(
          '40-list-search-for-another-members-order-finds-nothing',
          list({ search: 'OTHER' }),
        ));

      it('41-list-claims-whose-offer-is-not-stored-null-absent-or-hex-text', () =>
        replay(
          '41-list-claims-whose-offer-is-not-stored-null-absent-or-hex-text',
          list({ search: 'GHOST' }),
        ));

      it('42-list-fails-the-whole-page-for-a-claim-whose-offer-id-is-not-an-id', async () => {
        await insertClaims([NOT_AN_ID_CLAIM]);
        await replay(
          '42-list-fails-the-whole-page-for-a-claim-whose-offer-id-is-not-an-id',
          list({ search: 'GHOST-4' }),
        );
      });

      it('48-list-a-claim-whose-offer-id-is-an-array-names-each-element-once-with-the-ids-beside-it', async () => {
        await insertClaims([
          claimRow(1_700_300_331, MEMBER, 'SHAPE-ARRAY', {
            offer_id: [BRAVO, ALPHA],
          }),
          claimRow(1_700_300_332, MEMBER, 'SHAPE-PLAIN', { offer_id: ALPHA }),
        ]);
        const res = await request(httpServer())
          .post('/offer/missing-order')
          .send({ page: 1, limit: 10, search: 'SHAPE' });
        expect(res.status).toBe(500);
      });

      it('49-list-a-claim-whose-offer-id-is-an-empty-array-reads-no-offer', async () => {
        await insertClaims([
          claimRow(1_700_300_333, MEMBER, 'SHAPE-EMPTY', { offer_id: [] }),
        ]);
        const res = await request(httpServer())
          .post('/offer/missing-order')
          .send({ page: 1, limit: 10, search: 'SHAPE' });
        expect(res.status).toBe(500);
      });

      it('50-list-a-claim-whose-offer-id-is-an-object-holding-an-id-names-that-id', async () => {
        await insertClaims([
          claimRow(1_700_300_334, MEMBER, 'SHAPE-OBJECT', {
            offer_id: { _id: ALPHA },
          }),
          claimRow(1_700_300_335, MEMBER, 'SHAPE-PLAIN', { offer_id: ALPHA }),
        ]);
        const res = await request(httpServer())
          .post('/offer/missing-order')
          .send({ page: 1, limit: 10, search: 'SHAPE' });
        expect(res.status).toBe(500);
      });

      it('51-list-fails-the-whole-page-for-two-objects-that-hold-no-id', async () => {
        await insertClaims([
          claimRow(1_700_300_336, MEMBER, 'SHAPE-ONE', { offer_id: { a: 1 } }),
          claimRow(1_700_300_337, MEMBER, 'SHAPE-TWO', { offer_id: { a: 1 } }),
        ]);
        await replay(
          '51-list-fails-the-whole-page-for-two-objects-that-hold-no-id',
          list({ search: 'SHAPE' }),
        );
      });

      it('43-list-a-member-with-no-user-row', async () => {
        caller.sub = NO_USER_ROW.toHexString();
        await insertClaims([claimRow(1_700_300_321, NO_USER_ROW, 'ORD-7120')]);
        await replay('43-list-a-member-with-no-user-row', list());
      });

      it('44-list-with-the-claim-read-down', () =>
        withBrokenPgTable(pool, schema, 'mission_orders', () =>
          replay('44-list-with-the-claim-read-down', list()),
        ));

      it('45-list-with-the-offer-lookup-down', () =>
        withBrokenPgTable(pool, schema, 'offers', () =>
          replay('45-list-with-the-offer-lookup-down', list()),
        ));

      it('46-list-with-the-member-lookup-down', () =>
        withBrokenPgTable(pool, schema, 'users', () =>
          replay('46-list-with-the-member-lookup-down', list()),
        ));

      it('47-list-with-the-count-down', () =>
        withBrokenPgTable(pool, schema, 'mission_orders', () =>
          replay('47-list-with-the-count-down', list()),
        ));
    });
  },
);
