import { readFileSync } from 'node:fs';
import path from 'node:path';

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
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';
import { everyLogEffect } from './testing/every-log-effect';
import { transactionCommandLog } from './testing/transaction-command-log';
import { withAdminGuardAccounts } from 'src/admin/user-admin/testing/with-admin-guard-accounts';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6463 Part 15: the brand coupon create, edit and archive, recorded on the
 * real OfferModule and a throwaway replica set before the three coupon
 * transactions move behind the data-access layer (`npm run test:mongo`).
 *
 * - `POST /offer/update-coupon` -> `OfferService.updateCoupon`: a create (no
 *   `id`) or an edit (an `id`), each in one transaction with its Platform
 *   activity event (#3960);
 * - `DELETE /offer/coupons/:id` -> `OfferService.archiveCoupon`: the archive
 *   and its event in one transaction.
 *
 * `offer-admin.recorded.mongo.spec.ts` (Part 3, steps 15 to 19) records one
 * create, one edit, one refused body, one archive and one missing archive.
 * This file adds what the move could change and those do not pin:
 *
 * - every command on the wire, whole and in the order its keys went out, with
 *   the transaction it ran in and every commit and abort
 *   (`transactionCommandLog`), and every line logged at any Nest level or
 *   through `console` (`everyLogEffect`);
 * - the edit that answers null, the edit that changes nothing, the edit that
 *   moves a coupon onto another offer, the archive of an archived coupon and
 *   the archive by an admin with no email;
 * - a country admin on each scope check: the offer the request names (read
 *   before the transaction), the offer the coupon belongs to now (read in it),
 *   and the archive's two reads before its transaction;
 * - every stored shape of a coupon's `offer_id` those checks read: an id,
 *   the id as text, text that is not an id, twelve characters of text, a
 *   number, null, no key, an array and an object (the families of
 *   `offer-populate-join.ts`);
 * - each write refused by the store (a validator, code 121): the event lost
 *   after the coupon write, and the coupon write itself, at each of the three
 *   transaction sites; and each read failing alone.
 *
 * The recorded clock is 15 Nov 2026 12:00 in Bangkok. The ObjectId generator
 * is pinned before each step, so the ids Mongoose mints are the same on every
 * run. Rows are read, and seeds and validators written, through a second
 * client, so none of that is in a step's commands.
 */
@Module({
  imports: [LegalDocumentModule, OfferModule, MemberGuardAccountsModule],
})
class OfferCouponWriteRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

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
/** Names no offer: a coupon left behind by a deleted brand. */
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

/** A Thailand admin. */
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

/** A stored coupon. `offer` undefined stores no `offer_id` key at all. */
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

/**
 * What an edit with `couponBody()` writes, already stored: the edit that
 * changes nothing.
 */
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

/**
 * A query that fails the way a down store does: every chained call answers the
 * query again, and awaiting it rejects. No command is sent.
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

/**
 * The effect as a recording keeps it: every character outside printable ASCII
 * (the arrow of an activity summary) as its code point, `<U+2192>`, so a
 * recording holds ASCII only.
 */
function asciiOnly(source: EffectSource): EffectSource {
  const escape = (value: unknown): unknown => {
    if (typeof value === 'string') {
      return value.replace(
        /[^\t\n\r -~]/gu,
        (ch) =>
          `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
      );
    }
    if (Array.isArray(value)) return value.map(escape);
    if (value && typeof value === 'object') {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return value;
      return Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [key, escape(inner)]),
      );
    }
    return value;
  };
  return {
    begin: () => source.begin(),
    end: async () => escape(await source.end()),
  };
}

/** A step: who calls, what is sent, the status it must answer. */
type Step = {
  name: string;
  thai?: boolean;
  noEmail?: boolean;
  req: RecordedRequest;
  status: number;
  /** The store refuses writes to `collection` that fail `validator`. */
  refuse?: { collection: string; validator: Row };
  /** The `nth` call (from 1) of `model.method` fails as a down store. */
  down?: { model: 'Coupon' | 'Offer'; method: string; nth: number };
};

const STEPS: Step[] = [
  // Head office.
  { name: '01-create-coupon', req: save(couponBody()), status: 201 },
  {
    name: '02-edit-coupon',
    req: save(couponBody({ id: hex(COUPON_TH), discount: '15' })),
    status: 201,
  },
  {
    // The event holds the old and the new offer id.
    name: '03-edit-coupon-moves-offer',
    req: save(couponBody({ id: hex(COUPON_VN), name: 'Vietnam coupon' })),
    status: 201,
  },
  {
    // Only `updatedAt` moves, so no event is written.
    name: '04-edit-coupon-changes-no-audited-field',
    req: save(couponBody({ id: hex(COUPON_SAME) })),
    status: 201,
  },
  {
    // An id that names no coupon saves nothing and answers null.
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
  // A Thailand admin: the create and the request's offer.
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
  // A Thailand admin's edit: the request's offer, then the coupon's own.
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
  // A Thailand admin's archive: the coupon's offer, read before the run.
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
    // No guard before this read: the stored text goes to findById as it is.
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
  // The event lost after the coupon write: the coupon stays as it was.
  {
    name: '41-create-coupon-event-lost',
    req: save(couponBody()),
    status: 500,
    refuse: {
      collection: 'admin_activity_events',
      validator: { action: { $ne: 'brand_coupon.created' } },
    },
  },
  {
    name: '42-edit-coupon-event-lost',
    req: save(couponBody({ id: hex(COUPON_TH), discount: '15' })),
    status: 500,
    refuse: {
      collection: 'admin_activity_events',
      validator: { action: { $ne: 'brand_coupon.updated' } },
    },
  },
  {
    name: '43-archive-coupon-event-lost',
    req: archive(COUPON_TH),
    status: 500,
    refuse: {
      collection: 'admin_activity_events',
      validator: { action: { $ne: 'brand_coupon.archived' } },
    },
  },
  // The coupon write itself refused: no event.
  {
    name: '44-create-coupon-refused',
    req: save(couponBody({ name: 'Refused coupon' })),
    status: 500,
    refuse: {
      collection: 'coupons',
      validator: { name: { $ne: 'Refused coupon' } },
    },
  },
  {
    name: '45-edit-coupon-refused',
    req: save(couponBody({ id: hex(COUPON_TH), discount: '77' })),
    status: 500,
    refuse: { collection: 'coupons', validator: { discount: { $ne: 77 } } },
  },
  {
    name: '46-archive-coupon-refused',
    req: archive(COUPON_TH),
    status: 500,
    refuse: {
      collection: 'coupons',
      validator: { archived_at: { $exists: false } },
    },
  },
  // Each read failing alone.
  {
    name: '47-geo-create-offer-read-down',
    thai: true,
    req: save(couponBody()),
    status: 500,
    down: { model: 'Offer', method: 'findById', nth: 1 },
  },
  {
    name: '48-edit-coupon-read-down',
    req: save(couponBody({ id: hex(COUPON_TH), discount: '15' })),
    status: 500,
    down: { model: 'Coupon', method: 'findById', nth: 1 },
  },
  {
    name: '49-geo-edit-stored-offer-read-down',
    thai: true,
    req: save(couponBody({ id: hex(COUPON_TH), discount: '15' })),
    status: 500,
    down: { model: 'Offer', method: 'findById', nth: 2 },
  },
  {
    name: '50-archive-exists-read-down',
    req: archive(COUPON_ARCHIVED),
    status: 500,
    down: { model: 'Coupon', method: 'exists', nth: 1 },
  },
  {
    name: '51-geo-archive-coupon-read-down',
    thai: true,
    req: archive(COUPON_TH),
    status: 500,
    down: { model: 'Coupon', method: 'findById', nth: 1 },
  },
  {
    name: '52-geo-archive-offer-read-down',
    thai: true,
    req: archive(COUPON_TH),
    status: 500,
    down: { model: 'Offer', method: 'findById', nth: 1 },
  },
];

describeLocalMongo(
  'brand coupon create, edit and archive, recorded with their transactions (#6463 Part 15)',
  () => {
    jest.setTimeout(120_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    // A second client reads the rows each step changed, seeds them and sets
    // the validators, so none of that is in the step's commands.
    let quiet: Connection | undefined;
    const started = useAdminSlice('offer-coupon-write', baseMongoUri!, {
      module: withAdminGuardAccounts(OfferCouponWriteRecordedModule),
      guards: [AuthAdminGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      newRowsIn: [],
      effects: {
        logs: asciiOnly(everyLogEffect()),
        commands: asciiOnly(transactionCommandLog(() => connection())),
        coupons: asciiOnly(changedRowsIn(() => quiet!, 'coupons')),
        offers: asciiOnly(changedRowsIn(() => quiet!, 'offers')),
        admin_activity_events: asciiOnly(
          changedRowsIn(() => quiet!, 'admin_activity_events'),
        ),
      },
    });
    connection = started.connection;
    const { replay } = started;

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
      const db = quiet!.db!;
      for (const name of ['offers', 'coupons', 'admin_activity_events']) {
        await db.collection(name).deleteMany({});
      }
      const rows = seedRows();
      await db.collection('offers').insertMany(rows.offers);
      await db.collection('coupons').insertMany(rows.coupons);
      resetMintedObjectIds();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    async function refuseWrites(
      collection: string,
      validator: Row,
    ): Promise<void> {
      await quiet!.db!.command({
        collMod: collection,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
    }

    async function acceptWrites(collection: string): Promise<void> {
      await quiet!.db!.command({
        collMod: collection,
        validator: {},
        validationLevel: 'off',
      });
    }

    /** The `nth` call of `method` on the model fails; the others run. */
    function failNth(model: string, method: string, nth: number): void {
      const target = connection().model(model) as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      const original = target[method].bind(target);
      let calls = 0;
      jest.spyOn(target, method).mockImplementation((...args: unknown[]) => {
        calls += 1;
        return calls === nth ? failingQuery(down()) : original(...args);
      });
    }

    it.each(STEPS.map((step) => [step.name, step] as const))(
      '%s',
      async (_name, step) => {
        if (step.thai) asThai();
        if (step.noEmail) delete caller.email;
        if (step.down)
          failNth(step.down.model, step.down.method, step.down.nth);
        if (step.refuse) {
          await refuseWrites(step.refuse.collection, step.refuse.validator);
        }
        try {
          await replay(step.name, step.req);
        } finally {
          if (step.refuse) await acceptWrites(step.refuse.collection);
        }
        // Each recording holds the answer its name promises.
        const saved = JSON.parse(
          readFileSync(path.join(RECORDINGS, `${step.name}.json`), 'utf8'),
        ) as { response: { status: number } };
        expect(saved.response.status).toBe(step.status);
      },
    );
  },
);
