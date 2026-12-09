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

import { PostgresOfferCouponWriteAdapter } from './offer-coupon-write.postgres.adapter';
import { OfferModule } from './offer.module';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgCoupon,
  insertPgOffer,
  pgOfferRecordedHttp,
  withRefusedPgWrites,
} from './testing/postgres-offer-recording-kit';

/**
 * PG19 recorded parity for brand coupon create, edit and archive (#6463 Part 15).
 */
@Module({
  imports: [
    LegalDocumentModule,
    OfferModule,
    AdminGuardAccountsModule,
    MemberGuardAccountsModule,
  ],
})
class OfferCouponWritePgRecordedModule {}

const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);
const hex = (id: Types.ObjectId) => id.toHexString();

const EARLIER = new Date('2026-11-14T05:00:00.000Z');
const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/offer-coupon-write',
);

const OFFER_TH = idAt(1_700_600_010);
const OFFER_TH_2 = idAt(1_700_600_011);
const OFFER_VN = idAt(1_700_600_012);
const OFFER_GONE = idAt(1_700_600_098);

const COUPON_TH = idAt(1_700_600_020);
const COUPON_VN = idAt(1_700_600_021);
const COUPON_SAME = idAt(1_700_600_022);
const COUPON_ARCHIVED = idAt(1_700_600_023);
const COUPON_ORPHAN = idAt(1_700_600_024);
const COUPON_TEXT = idAt(1_700_600_025);
const COUPON_HEX_TEXT = idAt(1_700_600_026);
const COUPON_TWELVE = idAt(1_700_600_027);
const COUPON_NUMBER = idAt(1_700_600_028);
const COUPON_NULL = idAt(1_700_600_029);
const COUPON_ABSENT = idAt(1_700_600_030);
const COUPON_ARRAY = idAt(1_700_600_031);
const COUPON_OBJECT = idAt(1_700_600_032);
const COUPON_MISSING = idAt(1_700_600_099);

type Row = Record<string, unknown>;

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

function asThai(): void {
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
  providerId: number,
  name: string,
  iso: string,
): Row {
  return {
    _id: id,
    offer_id: providerId,
    offer_name: name,
    source: 'involve',
    status: 'approved',
    disabled: false,
    countries: iso === 'TH' ? 'Thailand' : 'Vietnam',
    countries_iso: [iso],
    createdAt: EARLIER,
    updatedAt: EARLIER,
  };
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
    code: '',
    code_enabled: false,
    offer_id: offer,
    start_date: '2026-11-01',
    end_date: '2026-12-01',
    discount: 10,
    quantity: 0,
    quantity_used: 0,
    disabled: false,
    createdAt: EARLIER,
    updatedAt: EARLIER,
    ...extra,
  };
  if (offer === undefined) delete row.offer_id;
  return row;
}

function unchangedCoupon(): Row {
  return couponRow(COUPON_SAME, OFFER_TH, 'Recorded coupon', {
    discount: 0,
    description: '',
    eligibility: '',
    min_spend: '',
    unlimited_amount_enabled: true,
    link: '',
  });
}

function seedRows(): { offers: Row[]; coupons: Row[] } {
  return {
    offers: [
      offerRow(OFFER_TH, 801, 'Thai Shop', 'TH'),
      offerRow(OFFER_TH_2, 802, 'Second Thai Shop', 'TH'),
      offerRow(OFFER_VN, 803, 'Vietnam Shop', 'VN'),
    ],
    coupons: [
      couponRow(COUPON_TH, OFFER_TH, 'Thai coupon'),
      couponRow(COUPON_VN, OFFER_VN, 'Vietnam coupon'),
      unchangedCoupon(),
      couponRow(COUPON_ARCHIVED, OFFER_TH, 'Archived coupon', {
        disabled: true,
        archived_at: EARLIER,
        archived_by_admin_id: 'earlier-admin',
      }),
      couponRow(COUPON_ORPHAN, OFFER_GONE, 'Orphan coupon'),
      couponRow(COUPON_TEXT, 'not-an-id', 'Text offer coupon'),
      couponRow(COUPON_HEX_TEXT, hex(OFFER_TH), 'Hex text offer coupon'),
      couponRow(COUPON_TWELVE, 'abcdefghijkl', 'Twelve characters coupon'),
      couponRow(COUPON_NUMBER, 42, 'Number offer coupon'),
      couponRow(COUPON_NULL, null, 'Null offer coupon'),
      couponRow(COUPON_ABSENT, undefined, 'No offer coupon'),
      couponRow(COUPON_ARRAY, [OFFER_TH], 'Array offer coupon'),
      couponRow(COUPON_OBJECT, { _id: OFFER_TH }, 'Object offer coupon'),
    ],
  };
}

const couponBody = (extra: Row = {}): Row => ({
  name: 'Recorded coupon',
  offer_id: hex(OFFER_TH),
  start_date: '2026-11-01',
  end_date: '2026-12-01',
  code_enabled: false,
  ...extra,
});

const save = (body: Row): RecordedRequest => ({
  method: 'POST',
  path: '/offer/update-coupon',
  body,
});
const archive = (id: Types.ObjectId): RecordedRequest => ({
  method: 'DELETE',
  path: `/offer/coupons/${hex(id)}`,
});

type AdapterDownSpec = {
  method:
    | 'findOfferCountries'
    | 'findCouponInRun'
    | 'couponExists'
    | 'findCouponOfferId';
  nth: number;
};

type Step = {
  name: string;
  thai?: boolean;
  noEmail?: boolean;
  req: RecordedRequest;
  status: number;
  refuse?: { collection: 'admin_activity_events' | 'coupons' };
  down?: AdapterDownSpec;
};

const STEPS: Step[] = [
  { name: '01-create-coupon', req: save(couponBody()), status: 201 },
  {
    name: '02-edit-coupon',
    req: save(couponBody({ id: hex(COUPON_TH), discount: '15' })),
    status: 201,
  },
  {
    name: '03-edit-coupon-moves-offer',
    req: save(couponBody({ id: hex(COUPON_VN), name: 'Vietnam coupon' })),
    status: 201,
  },
  {
    name: '04-edit-coupon-changes-no-audited-field',
    req: save(couponBody({ id: hex(COUPON_SAME) })),
    status: 201,
  },
  {
    name: '05-edit-coupon-missing',
    req: save(couponBody({ id: hex(COUPON_MISSING) })),
    status: 201,
  },
  {
    name: '06-edit-coupon-text-offer',
    req: save(couponBody({ id: hex(COUPON_TEXT) })),
    status: 201,
  },
  {
    name: '07-edit-coupon-hex-text-offer',
    req: save(couponBody({ id: hex(COUPON_HEX_TEXT) })),
    status: 201,
  },
  { name: '08-archive-coupon', req: archive(COUPON_TH), status: 200 },
  {
    name: '09-archive-coupon-already-archived',
    req: archive(COUPON_ARCHIVED),
    status: 200,
  },
  {
    name: '10-archive-coupon-missing',
    req: archive(COUPON_MISSING),
    status: 404,
  },
  {
    name: '11-archive-coupon-no-email',
    noEmail: true,
    req: archive(COUPON_TH),
    status: 200,
  },
  {
    name: '12-geo-create-in-scope',
    thai: true,
    req: save(couponBody()),
    status: 201,
  },
  {
    name: '13-geo-create-out-of-scope',
    thai: true,
    req: save(couponBody({ offer_id: hex(OFFER_VN) })),
    status: 403,
  },
  {
    name: '14-geo-create-offer-missing',
    thai: true,
    req: save(couponBody({ offer_id: hex(OFFER_GONE) })),
    status: 404,
  },
  {
    name: '15-geo-edit-in-scope',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_TH), discount: '12' })),
    status: 201,
  },
  {
    name: '16-geo-edit-request-offer-out-of-scope',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_TH), offer_id: hex(OFFER_VN) })),
    status: 403,
  },
  {
    name: '17-geo-edit-stored-offer-out-of-scope',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_VN) })),
    status: 403,
  },
  {
    name: '18-geo-edit-stored-offer-gone',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_ORPHAN) })),
    status: 403,
  },
  {
    name: '19-geo-edit-stored-offer-not-an-id',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_TEXT) })),
    status: 403,
  },
  {
    name: '20-geo-edit-stored-offer-hex-text',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_HEX_TEXT) })),
    status: 201,
  },
  {
    name: '21-geo-edit-stored-offer-twelve-characters',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_TWELVE) })),
    status: 403,
  },
  {
    name: '22-geo-edit-stored-offer-number',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_NUMBER) })),
    status: 403,
  },
  {
    name: '23-geo-edit-stored-offer-null',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_NULL) })),
    status: 403,
  },
  {
    name: '24-geo-edit-stored-offer-absent',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_ABSENT) })),
    status: 403,
  },
  {
    name: '25-geo-edit-stored-offer-array',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_ARRAY) })),
    status: 201,
  },
  {
    name: '26-geo-edit-stored-offer-object',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_OBJECT) })),
    status: 403,
  },
  {
    name: '27-geo-edit-coupon-missing',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_MISSING) })),
    status: 201,
  },
  {
    name: '28-geo-archive-in-scope',
    thai: true,
    req: archive(COUPON_TH),
    status: 200,
  },
  {
    name: '29-geo-archive-out-of-scope',
    thai: true,
    req: archive(COUPON_VN),
    status: 403,
  },
  {
    name: '30-geo-archive-coupon-missing',
    thai: true,
    req: archive(COUPON_MISSING),
    status: 404,
  },
  {
    name: '31-geo-archive-offer-gone',
    thai: true,
    req: archive(COUPON_ORPHAN),
    status: 404,
  },
  {
    name: '32-geo-archive-stored-offer-not-an-id',
    thai: true,
    req: archive(COUPON_TEXT),
    status: 500,
  },
  {
    name: '33-geo-archive-stored-offer-hex-text',
    thai: true,
    req: archive(COUPON_HEX_TEXT),
    status: 200,
  },
  {
    name: '34-geo-archive-stored-offer-twelve-characters',
    thai: true,
    req: archive(COUPON_TWELVE),
    status: 500,
  },
  {
    name: '35-geo-archive-stored-offer-number',
    thai: true,
    req: archive(COUPON_NUMBER),
    status: 500,
  },
  {
    name: '36-geo-archive-stored-offer-null',
    thai: true,
    req: archive(COUPON_NULL),
    status: 404,
  },
  {
    name: '37-geo-archive-stored-offer-absent',
    thai: true,
    req: archive(COUPON_ABSENT),
    status: 404,
  },
  {
    name: '38-geo-archive-stored-offer-array',
    thai: true,
    req: archive(COUPON_ARRAY),
    status: 200,
  },
  {
    name: '39-geo-archive-stored-offer-object',
    thai: true,
    req: archive(COUPON_OBJECT),
    status: 200,
  },
  {
    name: '40-geo-archive-already-archived',
    thai: true,
    req: archive(COUPON_ARCHIVED),
    status: 200,
  },
  {
    name: '41-create-coupon-event-lost',
    req: save(couponBody()),
    status: 500,
    refuse: { collection: 'admin_activity_events' },
  },
  {
    name: '42-edit-coupon-event-lost',
    req: save(couponBody({ id: hex(COUPON_TH), discount: '15' })),
    status: 500,
    refuse: { collection: 'admin_activity_events' },
  },
  {
    name: '43-archive-coupon-event-lost',
    req: archive(COUPON_TH),
    status: 500,
    refuse: { collection: 'admin_activity_events' },
  },
  {
    name: '44-create-coupon-refused',
    req: save(couponBody({ name: 'Refused coupon' })),
    status: 500,
    refuse: { collection: 'coupons' },
  },
  {
    name: '45-edit-coupon-refused',
    req: save(couponBody({ id: hex(COUPON_TH), discount: '77' })),
    status: 500,
    refuse: { collection: 'coupons' },
  },
  {
    name: '46-archive-coupon-refused',
    req: archive(COUPON_TH),
    status: 500,
    refuse: { collection: 'coupons' },
  },
  {
    name: '47-geo-create-offer-read-down',
    thai: true,
    req: save(couponBody()),
    status: 500,
    down: { method: 'findOfferCountries', nth: 1 },
  },
  {
    name: '48-edit-coupon-read-down',
    req: save(couponBody({ id: hex(COUPON_TH), discount: '15' })),
    status: 500,
    down: { method: 'findCouponInRun', nth: 1 },
  },
  {
    name: '49-geo-edit-stored-offer-read-down',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_TH), discount: '15' })),
    status: 500,
    down: { method: 'findOfferCountries', nth: 2 },
  },
  {
    name: '50-archive-exists-read-down',
    req: archive(COUPON_ARCHIVED),
    status: 500,
    down: { method: 'couponExists', nth: 1 },
  },
  {
    name: '51-geo-archive-coupon-read-down',
    thai: true,
    req: archive(COUPON_TH),
    status: 500,
    down: { method: 'findCouponOfferId', nth: 1 },
  },
  {
    name: '52-geo-archive-offer-read-down',
    thai: true,
    req: archive(COUPON_TH),
    status: 500,
    down: { method: 'findOfferCountries', nth: 1 },
  },
];

describePgOfferRecorded(
  'brand coupon create, edit and archive PG19 recorded parity (#6463 Part 15)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    beforeAll(async () => {
      const booted = await bootPgOfferApp({
        modules: [OfferCouponWritePgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        env: RECORDED_ENV,
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date('2026-11-15T05:00:00.000Z'));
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
          checkEveryStepReplayed(unreplayed(), 'offer-coupon-write', undefined);
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(async () => {
      resetCaller();
      await pool.query(`DELETE FROM "${schema}".admin_activity_events`);
      await pool.query(`DELETE FROM "${schema}".coupons`);
      await pool.query(`DELETE FROM "${schema}".offers`);
      const rows = seedRows();
      for (const row of rows.offers) {
        await insertPgOffer(pool, schema, row);
      }
      for (const row of rows.coupons) {
        await insertPgCoupon(pool, schema, row);
      }
      resetMintedObjectIds();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    function failNth(spec: AdapterDownSpec): void {
      const proto =
        PostgresOfferCouponWriteAdapter.prototype as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
      const original = proto[spec.method];
      let calls = 0;
      jest.spyOn(proto, spec.method).mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        calls += 1;
        if (calls === spec.nth) {
          return Promise.reject(new Error('pg down'));
        }
        return original.apply(this, args);
      });
    }

    it.each(STEPS.map((step) => [step.name, step] as const))(
      '%s',
      async (_name, step) => {
        if (step.thai) asThai();
        if (step.noEmail) delete caller.email;
        if (step.down) failNth(step.down);
        const run = () => replay(step.name, step.req);
        if (step.refuse) {
          await withRefusedPgWrites(
            pool,
            schema,
            step.refuse.collection,
            null,
            run,
          );
        } else {
          await run();
        }
        const saved = JSON.parse(
          readFileSync(path.join(RECORDINGS, `${step.name}.json`), 'utf8'),
        ) as { response: { status: number } };
        expect(saved.response.status).toBe(step.status);
      },
    );
  },
);
