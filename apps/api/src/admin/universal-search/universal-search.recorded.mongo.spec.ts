import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import {
  activityRows,
  commandLog,
  storeFailures,
  type Row,
} from 'src/admin/member-activity/testing/recorded-effects';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import {
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TrackingTap,
  TrackingTapSchema,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';
import {
  CONVERSION_ORDER_NUMBER_KEYS_INDEX,
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { UniversalSearchController } from './universal-search.controller';
import { UNIVERSAL_SEARCH_PORT_PROVIDER } from './universal-search.mongo.adapter';
import { UniversalSearchService } from './universal-search.service';
import {
  CLAIMS,
  COMPENSATIONS,
  CONVERSIONS,
  KIND,
  MEMBERS,
  NEVER_RETURNED,
  PAYOUTS,
  TAPS,
  at,
  claimRow,
  compensationRow,
  conversionRow,
  hexId,
  memberRow,
  objectId,
  payoutRow,
  tapRow,
  userHex,
  userId,
} from './testing/universal-search-rows';

/**
 * #6402 Part 4b: what `GET` and `POST /admin/universal-search` answer, which
 * driver commands they send and which access-log row they write, recorded on
 * the code BEFORE `admin/universal-search/` moves behind the data-access layer
 * (Part 8).
 *
 * The folder has no Nest module (`AdminModule` lists its controller and
 * service, and the harness refuses `AdminModule`), so
 * `UniversalSearchRecordedModule` wires what production wires: the controller,
 * the service, the access log, the admin scope, and the real `UserDataModule`
 * the service reads members through. Only `AuthAdminGuard` and the rate
 * limiter are stubbed (the limiter's 429 lives in `auth/`, and a frozen clock
 * could not trip it); the real `RolesGuard` runs, so the role floor and the
 * permission list of the route are recorded.
 *
 * Every step records the answer, the new access-log rows, every Nest log call,
 * the calls a store failure was injected into, and every driver command sent
 * to the six collections the search reads (whole texts, sorted: the search
 * starts its reads at once). All rows are synthetic and none is changed by a
 * step: a step that needs other rows adds some and takes them away. The caller
 * is a head-office Super Admin unless the step says another, and the clock is
 * 12:00 on 15 Nov 2026 in Bangkok.
 *
 * A step number is the first part of its name and of its file's name, and no
 * two steps share one.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Conversion.name, schema: ConversionSchema },
      { name: MissionOrder.name, schema: MissionOrderSchema },
      { name: TrackingTap.name, schema: TrackingTapSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
    UserDataModule,
  ],
  controllers: [UniversalSearchController],
  providers: [
    UniversalSearchService,
    UNIVERSAL_SEARCH_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class UniversalSearchRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The head-office Super Admin every request comes from unless a step says. */
const RECORDING_ADMIN: Row = {
  sub: 'recorder-admin',
  username: 'recorder@example.invalid',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

/** 12:00 on 15 Nov 2026 in Bangkok: the clock the harness freezes. */
const NOW = new Date('2026-11-15T05:00:00.000Z');

const TH_SCOPE = { kind: 'country', countryCodes: ['TH'] };
const VN_SCOPE = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_SCOPE = { kind: 'country', countryCodes: [] };
const SEA_REGION_SCOPE = { kind: 'region', regionIds: ['sea'] };
const UNKNOWN_REGION_SCOPE = { kind: 'region', regionIds: ['no-such-region'] };

/** The four read permissions the route lists (a custom role needs every one). */
const FOUR_PERMISSIONS = [
  'conversion:view',
  'users:view',
  'withdraw:view',
  'brands:view',
];

const PATH = '/admin/universal-search';
/** A GET with the text and optionally the limit in the address. */
const find = (q: string, limit?: string): RecordedRequest => ({
  method: 'GET',
  path: `${PATH}?q=${encodeURIComponent(q)}${limit === undefined ? '' : `&limit=${limit}`}`,
});
/** A POST with the text in the body. */
const post = (body?: unknown): RecordedRequest => ({
  method: 'POST',
  path: PATH,
  ...(body === undefined ? {} : { body }),
});

const MEMBER_1 = userHex(1);
const CLAIM_1 = hexId(KIND.claim, 1);
const TAP_1 = hexId(KIND.tap, 1);
const TAP_4 = hexId(KIND.tap, 4);
const PAYOUT_1 = hexId(KIND.payout, 1);

/** What undoes a step's set-up. */
type Undo = () => Promise<void> | void;
type Setup = () => Promise<Undo | void> | Undo | void;
type Step = {
  n: number;
  slug: string;
  request: RecordedRequest;
  /** Fields of the caller that this step changes. */
  caller?: Row;
  setup?: Setup;
};

/** Runs set-ups in order and undoes them in reverse, even when one throws. */
const together =
  (...setups: Setup[]): Setup =>
  async () => {
    const undos: Undo[] = [];
    const undoAll = async () => {
      for (const undo of undos.reverse()) await undo();
    };
    try {
      for (const setup of setups) {
        const undo = await setup();
        if (undo) undos.push(undo);
      }
    } catch (error) {
      await undoAll();
      throw error;
    }
    return undoAll;
  };

/**
 * A seed row without its `undefined` fields. The driver stores `undefined` as
 * null, and a seed that says "no such field" must have none.
 */
const clean = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

const step = (
  n: number,
  slug: string,
  request: RecordedRequest,
  extra: Omit<Partial<Step>, 'n' | 'slug' | 'request'> = {},
): Step => ({ n, slug, request, ...extra });

describeLocalMongo(
  'admin universal search routes, recorded responses (#6402 Part 4b)',
  () => {
    const caller: Row = {};
    const connRef = (): Connection => connection();
    const failures = storeFailures(connRef);

    const { replay, connection } = useAdminSlice(
      'admin-universal-search',
      baseMongoUri!,
      {
        module: UniversalSearchRecordedModule,
        guards: [AuthAdminGuard, RateLimitGuard],
        user: caller,
        mongo: { monitorCommands: true },
        // Our own source of the access-log rows (the harness's would keep the
        // read event's TTL stamp, which a year on is a date in the past).
        newRowsIn: [],
        effects: {
          activity: activityRows(connRef),
          logs: everyLogEffect(),
          failedCalls: failures.source,
          commands: commandLog(connRef, () => readCollections()),
        },
      },
    );

    const models = [
      User,
      Conversion,
      MissionOrder,
      TrackingTap,
      Withdraw,
      WalletAdjustment,
    ];
    const collectionOf = (model: { name: string }) =>
      connection().model(model.name).collection.collectionName;
    const readCollections = () => models.map(collectionOf);
    const rowsOf = (model: { name: string }) =>
      connection().collection(collectionOf(model));

    const SEEDS: Array<[{ name: string }, Row[]]> = [
      [User, MEMBERS],
      [Conversion, CONVERSIONS],
      [MissionOrder, CLAIMS],
      [TrackingTap, TAPS],
      [Withdraw, PAYOUTS],
      [WalletAdjustment, COMPENSATIONS],
    ];

    const resetCaller = () => {
      for (const field of Object.keys(caller)) delete caller[field];
      Object.assign(caller, structuredClone(RECORDING_ADMIN));
    };

    beforeAll(async () => {
      // Every collection and index exists before a seed is written, so a seed
      // the real collection could not hold is refused here, and the two hinted
      // reads (`conversion_order_number_keys_v1` and the member tap index) have
      // the index they name.
      for (const model of [...models, AdminActivityEvent]) {
        await connection().model(model.name).createIndexes();
      }
      for (const [model, rows] of SEEDS) {
        await rowsOf(model).insertMany(rows.map(clean) as never);
      }
    });

    // ---- set-ups ---------------------------------------------------------------
    /** Adds rows for one step and takes them away after. */
    const withExtra =
      (model: { name: string }, rows: () => Row[]): Setup =>
      async () => {
        const added = rows();
        await rowsOf(model).insertMany(added.map(clean) as never);
        return async () => {
          await rowsOf(model).deleteMany({
            _id: { $in: added.map((row) => row._id) },
          } as never);
        };
      };
    /** An index is missing for one step: a read that names it by hint fails. */
    const withoutIndex =
      (
        model: { name: string },
        name: string,
        key: Record<string, 1 | -1>,
        options: Row = {},
      ): Setup =>
      async () => {
        const collection = connection().collection(collectionOf(model));
        await collection.dropIndex(name);
        return async () => {
          await collection.createIndex(key, { name, ...options });
        };
      };
    /** The access-log write of the search is refused by the store (code 121). */
    const refuseAccessLog: Setup = async () => {
      const name = collectionOf(AdminActivityEvent);
      await connection().db!.command({
        collMod: name,
        validator: { action: { $ne: 'universal_search.viewed' } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      return async () => {
        await connection().db!.command({
          collMod: name,
          validator: {},
          validationLevel: 'off',
        });
      };
    };
    /** The nth call of `model[method]` fails when it runs. */
    const failOn =
      (
        model: { name: string },
        method: string,
        nth = 1,
        options?: { matches?: (args: unknown[]) => boolean },
      ): Setup =>
      () =>
        failures.failOn(model, method, nth, options);

    /** `count` extra rows built by `build(n)`, numbered from `from`. */
    const many = (count: number, from: number, build: (n: number) => Row) =>
      Array.from({ length: count }, (_, i) => build(from + i));

    /**
     * Two new members (31 and 32), each with a claim of order ORD-CAP-01 so one
     * search follows both, and `forA` and `forB` rows of one kind for them: the
     * kind's linked read comes back with `forA + forB` rows (20 is full).
     */
    const capWorld = (
      model: { name: string },
      forA: number,
      forB: number,
    ): Setup => {
      const claim = (n: number, who: number, extra: Row = {}) =>
        claimRow(n, {
          user_id: userId(who),
          order_id: `CAP-${n}`,
          createdAt: at(
            `2026-10-01T05:${String(n % 60).padStart(2, '0')}:00.000Z`,
          ),
          ...extra,
        });
      const rowsOfKind = (n: number, who: number): Row => {
        const day = `2026-09-${String((n % 28) + 1).padStart(2, '0')}`;
        if (model === Conversion) {
          return conversionRow(n, {
            user_id: userId(who),
            datetime_conversion: at(`${day}T05:00:00.000Z`),
          });
        }
        if (model === MissionOrder) return claim(n, who);
        if (model === TrackingTap)
          return tapRow(n, {
            user_id: userId(who),
            occurred_at: at(`${day}T04:00:00.000Z`),
          });
        if (model === Withdraw)
          return payoutRow(n, who, { createdAt: at(`${day}T03:00:00.000Z`) });
        return compensationRow(n, who, {
          createdAt: at(`${day}T05:00:00.000Z`),
        });
      };
      // The two seeding claims are the first claim of each member.
      const own = model === MissionOrder ? 1 : 0;
      return together(
        withExtra(User, () => [memberRow(31), memberRow(32)]),
        withExtra(MissionOrder, () => [
          claim(300, 31, { order_id: 'ORD-CAP-01' }),
          claim(301, 32, { order_id: 'ORD-CAP-01' }),
        ]),
        withExtra(model, () => [
          ...many(forA - own, 1000, (n) => rowsOfKind(n, 31)),
          ...many(forB - own, 2000, (n) => rowsOfKind(n, 32)),
        ]),
      );
    };

    /**
     * Claims of order ORD-CAP-02 by `claims` members that have no member row,
     * and one keyed record of another such member: the rows name `claims + 1`
     * members.
     */
    const seedMembers = (claims: number): Setup =>
      together(
        withExtra(MissionOrder, () =>
          many(claims, 500, (n) =>
            claimRow(n, {
              user_id: objectId(KIND.user, n),
              order_id: 'ORD-CAP-02',
              createdAt: at(
                `2026-10-01T05:${String(n - 480).padStart(2, '0')}:00.000Z`,
              ),
            }),
          ),
        ),
        withExtra(Conversion, () => [
          conversionRow(800, {
            user_id: objectId(KIND.user, 520),
            adv_sub2: 'ORD-CAP-02',
            order_number_keys: ['ORD-CAP-02'],
          }),
        ]),
      );

    /** `count` keyed records of order ORD-CAP-04, all of one member (no row). */
    const oneMembersKeyedRecords = (count: number): Setup =>
      withExtra(Conversion, () =>
        many(count, 650, (n) =>
          conversionRow(n, {
            user_id: userId(33),
            adv_sub2: 'ORD-CAP-04',
            order_number_keys: ['ORD-CAP-04'],
            datetime_conversion: at(
              `2026-10-01T05:${String(n - 640).padStart(2, '0')}:00.000Z`,
            ),
          }),
        ),
      );

    /** A claim of member 1 for ORD-7009, whose record (no key) is in Vietnam. */
    const claimedOrderInAnotherMarket: Setup = together(
      withExtra(MissionOrder, () => [claimRow(44, { order_id: 'ORD-7009' })]),
      withExtra(Conversion, () => [
        conversionRow(50, {
          market: 'VN',
          adv_sub2: 'ORD-7009',
          datetime_conversion: at('2026-10-29T05:00:00.000Z'),
        }),
      ]),
    );

    /** `count` records of order ORD-CAP-03, each of another member, each keyed. */
    const keyedRecords = (count: number): Setup =>
      withExtra(Conversion, () =>
        many(count, 600, (n) =>
          conversionRow(n, {
            user_id: objectId(KIND.user, n + 200),
            adv_sub2: 'ORD-CAP-03',
            order_number_keys: ['ORD-CAP-03'],
            datetime_conversion: at(
              `2026-10-01T05:${String(n - 580).padStart(2, '0')}:00.000Z`,
            ),
          }),
        ),
      );

    // ---- the steps -------------------------------------------------------------
    const STEPS: Step[] = [
      // -- the role floor, the permission list and the access log ------------------
      step(1, 'get-for-a-viewer-is-allowed', find(MEMBER_1), {
        caller: { role: 'viewer' },
      }),
      step(
        2,
        'get-with-no-role-claim-reads-as-the-least-privileged-and-is-allowed',
        find(MEMBER_1),
        {
          setup: () => {
            delete caller.role;
          },
        },
      ),
      step(
        3,
        'get-for-an-unknown-role-is-refused-by-the-role-guard',
        find(MEMBER_1),
        {
          caller: { role: 'intern' },
        },
      ),
      step(
        4,
        'get-for-a-custom-role-with-all-four-permissions-is-allowed-and-sees-no-compensations',
        find(MEMBER_1),
        {
          caller: { role: 'finance-team', permissions: FOUR_PERMISSIONS },
        },
      ),
      step(
        5,
        'get-for-a-custom-role-missing-one-permission-is-refused',
        find(MEMBER_1),
        {
          caller: {
            role: 'finance-team',
            permissions: FOUR_PERMISSIONS.slice(1),
          },
        },
      ),
      step(
        6,
        'get-for-a-custom-role-with-an-empty-permission-list-is-refused',
        find(MEMBER_1),
        {
          caller: { role: 'finance-team', permissions: [] },
        },
      ),
      step(
        7,
        'get-for-a-custom-role-with-more-than-the-four-permissions-is-allowed',
        find(MEMBER_1),
        {
          caller: {
            role: 'finance-team',
            permissions: [...FOUR_PERMISSIONS, 'withdraw:approve'],
          },
        },
      ),
      step(8, 'get-for-an-admin-sees-compensations', find(MEMBER_1), {
        caller: { role: 'admin' },
      }),
      step(
        9,
        'post-for-a-viewer-is-allowed-with-status-200',
        post({ q: MEMBER_1 }),
        {
          caller: { role: 'viewer' },
        },
      ),
      step(
        10,
        'post-for-an-unknown-role-is-refused-by-the-role-guard',
        post({ q: MEMBER_1 }),
        {
          caller: { role: 'intern' },
        },
      ),
      step(
        11,
        'post-for-a-custom-role-with-all-four-permissions-is-allowed-and-sees-no-compensations',
        post({ q: MEMBER_1 }),
        {
          caller: { role: 'finance-team', permissions: FOUR_PERMISSIONS },
        },
      ),
      step(
        12,
        'get-of-an-admin-with-no-identity-is-searched-and-then-refused-by-the-access-log',
        find(MEMBER_1),
        {
          setup: () => {
            delete caller.sub;
          },
        },
      ),
      step(
        13,
        'get-when-the-store-refuses-the-access-log-row-fails-after-the-reads-ran',
        find(MEMBER_1),
        {
          setup: refuseAccessLog,
        },
      ),
      step(
        14,
        'post-of-an-admin-with-no-identity-is-searched-and-then-refused-by-the-access-log',
        post({ q: MEMBER_1 }),
        {
          setup: () => {
            delete caller.sub;
          },
        },
      ),
      step(
        15,
        'post-when-the-store-refuses-the-access-log-row-fails-after-the-reads-ran',
        post({ q: MEMBER_1 }),
        {
          setup: refuseAccessLog,
        },
      ),

      // -- what is refused before any read --------------------------------------------
      step(30, 'get-with-no-text-is-refused', { method: 'GET', path: PATH }),
      step(31, 'get-with-an-empty-text-is-refused', find('')),
      step(32, 'get-with-a-text-of-blanks-is-refused', find('   ')),
      step(33, 'get-with-the-text-twice-is-refused', {
        method: 'GET',
        path: `${PATH}?q=a&q=b`,
      }),
      step(
        34,
        'get-with-a-text-of-121-characters-is-refused',
        find('a'.repeat(121)),
      ),
      step(
        35,
        'get-with-a-text-of-120-characters-is-allowed-and-is-no-kind-of-search',
        find('a'.repeat(120)),
      ),
      step(36, 'get-with-a-control-character-in-the-text-is-refused', {
        method: 'GET',
        path: `${PATH}?q=ORD-1001%01`,
      }),
      step(37, 'get-with-a-new-line-in-the-text-is-refused', {
        method: 'GET',
        path: `${PATH}?q=ORD%0A1001`,
      }),
      step(38, 'get-with-an-unknown-key-is-refused', {
        method: 'GET',
        path: `${PATH}?q=ORD-1001&foo=1`,
      }),
      step(
        39,
        'get-with-a-limit-that-is-text-is-refused',
        find(MEMBER_1, 'abc'),
      ),
      step(
        40,
        'get-with-a-limit-that-is-not-a-whole-number-is-refused',
        find(MEMBER_1, '1.5'),
      ),
      step(41, 'get-with-a-limit-below-zero-is-refused', find(MEMBER_1, '-1')),
      step(42, 'get-with-an-empty-limit-is-refused', find(MEMBER_1, '')),
      step(
        43,
        'get-with-a-limit-of-zero-is-refused-by-the-search',
        find(MEMBER_1, '0'),
      ),
      step(44, 'get-with-a-limit-of-25-is-cut-to-20', find(MEMBER_1, '25')),
      step(45, 'post-with-an-empty-body-is-refused', post({})),
      step(
        46,
        'post-with-a-text-that-is-a-number-is-refused',
        post({ q: 123456789 }),
      ),
      step(
        47,
        'post-with-a-text-of-121-characters-is-refused',
        post({ q: 'a'.repeat(121) }),
      ),
      step(
        48,
        'post-with-a-limit-of-zero-is-refused',
        post({ q: MEMBER_1, limit: 0 }),
      ),
      step(
        49,
        'post-with-a-limit-that-is-not-a-whole-number-is-refused',
        post({ q: MEMBER_1, limit: 2.5 }),
      ),
      step(
        50,
        'post-with-a-limit-that-is-text-is-refused',
        post({ q: MEMBER_1, limit: '5' }),
      ),
      step(
        51,
        'post-with-a-limit-of-25-is-cut-to-20',
        post({ q: MEMBER_1, limit: 25 }),
      ),
      step(
        52,
        'post-with-an-unknown-key-is-refused',
        post({ q: MEMBER_1, foo: 1 }),
      ),
      step(
        53,
        'post-with-a-text-of-blanks-is-refused-by-the-search',
        post({ q: '   ' }),
      ),
      step(
        54,
        'post-with-a-control-character-in-the-text-is-refused-by-the-search',
        post({ q: 'ORD-1001\u0001' }),
      ),
      step(
        55,
        'post-with-a-limit-of-null-reads-as-the-default',
        post({ q: MEMBER_1, limit: null }),
      ),
      step(56, 'get-with-a-delete-character-in-the-text-is-refused', {
        method: 'GET',
        path: `${PATH}?q=ORD-1001%7F`,
      }),

      // -- what a text can be, and the texts that are nothing --------------------------
      step(
        70,
        'get-of-free-text-is-no-kind-of-search-and-reads-nothing',
        find('hello world'),
      ),
      step(71, 'get-of-three-digits-is-only-a-partner-record', find('123')),
      step(
        72,
        'get-of-eight-digits-is-a-phone-a-partner-record-and-an-order-number',
        find('12345678'),
      ),
      step(73, 'get-of-a-date-is-read-as-a-phone-number', find('2026-11-10')),
      step(74, 'get-of-pattern-characters-is-no-kind-of-search', find('.*')),
      step(
        75,
        'get-of-an-email-with-no-dot-after-the-at-sign-is-no-kind-of-search',
        find('main.synthetic-1@example'),
      ),
      step(
        76,
        'get-of-an-order-number-shape-nobody-has-is-searched-and-finds-nothing',
        find('ORD-9999'),
      ),
      step(
        77,
        'get-of-a-tap-reference-with-a-bad-id-is-no-kind-of-search',
        find('t_zzzz'),
      ),
      step(
        78,
        'get-of-a-nineteen-digit-number-is-only-an-order-number',
        find('1234567890123456789'),
      ),
      step(
        79,
        'get-of-sixteen-digits-is-a-partner-record-and-an-order-number',
        find('1234567890123456'),
      ),
      // The phone shape's upper bound: 15 digits is still a phone (#6823
      // review, L7).
      step(
        81,
        'get-of-fifteen-digits-is-a-phone-a-partner-record-and-an-order-number',
        find('123456789012345'),
      ),
      step(80, 'get-of-seven-digits-is-not-a-phone', find('1234567')),

      // -- a member, by id, email and phone ------------------------------------------------
      step(
        100,
        'get-of-a-member-id-shows-the-member-and-every-row-linked-to-them',
        find(MEMBER_1),
      ),
      step(
        101,
        'get-of-an-id-no-row-has-shows-nothing',
        find(hexId(KIND.user, 998)),
      ),
      step(
        102,
        'get-of-an-email-shows-the-member-with-the-email-masked',
        find('main.synthetic-1@example.invalid'),
      ),
      step(
        103,
        'get-of-an-email-typed-in-capitals-finds-the-lower-case-one',
        find('MAIN.SYNTHETIC-1@EXAMPLE.INVALID'),
      ),
      step(
        104,
        'get-of-an-email-typed-in-lower-case-does-not-find-one-stored-in-capitals',
        find('mixed.case.synthetic-9@example.invalid'),
      ),
      step(
        105,
        'get-of-an-email-typed-as-it-is-stored-in-capitals-finds-it',
        find('Mixed.Case.Synthetic-9@Example.invalid'),
      ),
      step(
        106,
        'get-of-part-of-an-email-finds-nothing',
        find('main.synthetic-1@example.invali'),
      ),
      step(
        107,
        'get-of-a-phone-number-as-stored-finds-the-member-by-mobile',
        find('0001000001'),
      ),
      step(
        108,
        'get-of-a-phone-number-typed-with-spaces-finds-the-member-by-the-compact-form',
        find('000 100 0001'),
      ),
      step(
        109,
        'get-of-a-verified-international-number-finds-the-member-by-it',
        find('+66000100901'),
      ),
      step(
        110,
        'get-of-an-international-number-typed-with-spaces-finds-the-member',
        find('+66 000 100 901'),
      ),
      step(
        111,
        'get-of-a-phone-number-stored-with-dashes-and-typed-so-finds-the-member',
        find('000-100-0010'),
      ),
      step(
        112,
        'get-of-a-conversion-id-shows-the-record-and-the-chain-of-its-member',
        find('640240001'),
      ),
      step(
        113,
        'get-of-a-52-bit-id-stored-as-a-number-finds-the-record',
        find('9007199254740991'),
      ),
      step(
        114,
        'get-of-a-52-bit-id-stored-as-text-finds-nothing-because-the-store-casts-the-typed-id-to-a-number',
        find('9007199254740990'),
      ),
      step(
        115,
        'get-of-a-claim-id-shows-the-claim-its-member-and-the-record-it-links',
        find(CLAIM_1),
      ),
      step(116, 'get-of-a-tap-id-shows-the-tap-and-its-member', find(TAP_1)),
      step(
        117,
        'get-of-a-tap-reference-shows-the-tap-and-its-member',
        find(`t_${TAP_1}`),
      ),
      step(
        118,
        'get-of-a-tap-reference-in-capitals-finds-the-same-tap',
        find(`T_${TAP_1.toUpperCase()}`),
      ),
      step(
        119,
        'get-of-the-id-of-a-tap-with-no-member-is-a-chain-with-no-member-for-head-office',
        find(TAP_4),
      ),
      step(
        120,
        'get-of-a-payout-id-shows-the-payout-and-its-member',
        find(PAYOUT_1),
      ),
      step(
        121,
        'get-of-a-member-with-a-username-that-is-the-email-local-part-masks-both',
        find('otp.synthetic-5@example.invalid'),
      ),
      step(
        122,
        'get-of-a-member-with-a-username-that-is-an-email-masks-it',
        find('six.synthetic-6@example.invalid'),
      ),
      step(
        123,
        'get-of-a-member-with-a-username-that-is-a-phone-number-masks-it',
        find('seven.synthetic-7@example.invalid'),
      ),
      step(
        124,
        'get-of-a-member-with-a-phone-and-no-email-or-username',
        find('0001000008'),
      ),
      step(
        125,
        'get-of-a-member-with-no-market-for-head-office',
        find('legacy.synthetic-4@example.invalid'),
      ),
      step(
        126,
        'get-of-a-vietnam-member-for-head-office',
        find('vn.synthetic-3@example.invalid'),
      ),
      step(
        127,
        'get-of-a-phone-number-typed-with-dashes-finds-the-member-by-the-compact-form',
        find('000-100-0001'),
      ),
      step(
        128,
        'get-of-a-member-id-typed-in-capitals-finds-the-same-member',
        find(MEMBER_1.toUpperCase()),
      ),

      // -- an order number: claims, the order key and the trace -----------------------------
      step(
        140,
        'get-of-an-order-number-two-members-share-shows-both-chains-and-the-other-market-for-head-office',
        find('ORD-1001'),
      ),
      step(
        141,
        'get-of-an-order-number-typed-in-lower-case-with-spaces-finds-the-same',
        find(' ord-1001 '),
      ),
      step(
        142,
        'get-of-an-order-number-with-a-dot-does-not-read-it-as-any-character',
        find('ORD.1001'),
      ),
      step(
        143,
        'get-of-a-shopee-order-finds-the-record-by-its-order-part',
        find('SHP-2002'),
      ),
      step(
        144,
        'get-of-a-shopee-checkout-id-is-a-key-and-not-the-order-so-finds-nothing',
        find('CHK-2002'),
      ),
      step(145, 'get-of-a-trip-booking-id-finds-the-record', find('BK-3003')),
      step(146, 'get-of-a-trip-booking-type-is-no-order-number', find('hotel')),
      step(
        147,
        'get-of-the-key-of-a-quest-prize-finds-nothing-because-a-prize-is-never-an-order',
        find('ORD-5005'),
      ),
      step(
        148,
        'get-of-an-order-typed-in-a-claim-with-spaces-finds-the-claim-and-the-record-it-links',
        find('ORD-4004'),
      ),
      step(
        149,
        'get-of-an-order-stored-with-no-key-is-found-by-the-claim-trace-and-the-miss-is-logged',
        find('ORD-7007'),
      ),
      step(
        150,
        'get-of-an-order-with-a-stale-key-and-no-claim-finds-nothing',
        find('ORD-7008'),
      ),
      step(
        151,
        'get-of-a-legacy-claim-number-finds-the-claim',
        find('LEG-9009'),
      ),
      step(152, 'get-of-a-rejected-claim-with-no-shop-name', find('REJ-9999')),
      step(
        153,
        'get-of-a-claim-with-no-member-shows-the-claim-alone-and-marks-the-result-cut-for-the-record-of-another-member',
        find('NOUSER-6006'),
      ),
      step(
        154,
        'get-of-a-claim-whose-member-has-no-record-says-the-member-is-missing',
        find('GONE-7007'),
      ),
      step(
        155,
        'get-of-a-vietnam-members-claim-for-head-office',
        find('VN-5005'),
      ),
      step(
        156,
        'get-of-an-order-number-with-limit-1-shows-one-chain-and-says-truncated',
        find('ORD-1001', '1'),
      ),
      step(
        157,
        'get-of-an-order-number-with-limit-2-shows-two-chains-and-says-truncated',
        find('ORD-1001', '2'),
      ),

      // -- the country scope ---------------------------------------------------------------------
      step(
        180,
        'get-of-a-thailand-member-for-a-thailand-admin-shows-the-chain',
        find(MEMBER_1),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        181,
        'get-of-a-thailand-member-for-a-vietnam-admin-shows-nothing',
        find(MEMBER_1),
        {
          caller: { scope: VN_SCOPE },
        },
      ),
      step(
        182,
        'get-of-a-vietnam-member-for-a-thailand-admin-shows-nothing',
        find(userHex(3)),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        183,
        'get-for-an-admin-with-no-countries-reads-nothing-and-says-what-was-searched',
        find(MEMBER_1),
        {
          caller: { scope: NO_COUNTRY_SCOPE },
        },
      ),
      step(
        184,
        'get-for-an-admin-whose-region-has-no-countries-reads-nothing',
        find(MEMBER_1),
        {
          caller: { scope: UNKNOWN_REGION_SCOPE },
        },
      ),
      step(
        185,
        'get-of-a-member-for-a-region-admin-shows-the-chain',
        find(MEMBER_1),
        {
          caller: { scope: SEA_REGION_SCOPE },
        },
      ),
      step(
        186,
        'get-of-an-order-number-two-members-share-for-a-thailand-admin-leaves-out-the-vietnam-rows',
        find('ORD-1001'),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        187,
        'get-of-an-order-number-for-a-vietnam-admin-shows-only-the-vietnam-chain',
        find('ORD-1001'),
        {
          caller: { scope: VN_SCOPE },
        },
      ),
      step(
        188,
        'get-of-an-order-number-for-a-region-admin-shows-every-market-of-the-region',
        find('ORD-1001'),
        {
          caller: { scope: SEA_REGION_SCOPE },
        },
      ),
      step(
        189,
        'get-of-a-claim-id-of-a-vietnam-member-for-a-thailand-admin-shows-nothing',
        find(hexId(KIND.claim, 5)),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        190,
        'get-of-a-tap-id-with-no-member-for-a-thailand-admin-shows-nothing',
        find(TAP_4),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        191,
        'get-of-a-vietnam-payout-id-for-a-thailand-admin-shows-nothing',
        find(hexId(KIND.payout, 6)),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        192,
        'get-of-a-payout-id-with-no-market-for-a-thailand-admin-reads-it-as-thailand',
        find(hexId(KIND.payout, 3)),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        193,
        'get-of-a-payout-id-of-a-thailand-member-in-the-vietnam-market-for-a-thailand-admin-shows-nothing',
        find(hexId(KIND.payout, 7)),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        194,
        'get-of-an-order-linked-by-a-claim-with-no-member-for-a-thailand-admin-shows-nothing',
        find('NOUSER-6006'),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        195,
        'get-of-a-claim-with-a-missing-member-for-a-thailand-admin-shows-nothing',
        find('GONE-7007'),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        196,
        'get-of-an-order-an-in-scope-claim-links-to-an-untagged-record-for-a-thailand-admin-shows-the-record',
        find('ORD-4004'),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        197,
        'get-of-a-conversion-id-with-no-market-for-a-thailand-admin-reads-it-as-thailand',
        find(String(640240000 + 10)),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        198,
        'get-of-a-conversion-id-in-the-vietnam-market-for-a-thailand-admin-shows-nothing',
        find(String(640240000 + 11)),
        {
          caller: { scope: TH_SCOPE },
        },
      ),

      // -- compensations --------------------------------------------------------------------------
      step(
        200,
        'get-of-a-member-id-for-a-viewer-shows-the-compensations-of-the-member-only',
        find(MEMBER_1),
        {
          caller: { role: 'viewer' },
        },
      ),
      step(
        201,
        'get-with-no-member-to-expand-for-a-custom-role-has-no-compensation-flag',
        find('NOUSER-6006'),
        {
          caller: { role: 'finance-team', permissions: FOUR_PERMISSIONS },
        },
      ),
      step(
        202,
        'get-of-an-email-for-a-custom-role-says-compensations-are-hidden',
        find('main.synthetic-1@example.invalid'),
        {
          caller: { role: 'finance-team', permissions: FOUR_PERMISSIONS },
        },
      ),
      step(
        203,
        'get-of-a-member-with-no-compensation-shows-an-empty-list',
        find('vn.synthetic-3@example.invalid'),
      ),

      // -- values stored in odd shapes ------------------------------------------------------
      step(
        280,
        'get-of-a-record-whose-member-id-and-tap-id-are-not-ids-shows-a-chain-with-no-member-and-no-tap',
        find('640240040'),
        {
          setup: withExtra(Conversion, () => [
            conversionRow(40, {
              user_id: 'not-an-object-id',
              tap_id: 'not-a-tap-id',
            }),
          ]),
        },
      ),
      step(
        281,
        'get-of-a-member-with-a-record-with-no-id-or-status-and-purchase-times-that-are-text-or-not-a-date',
        find(MEMBER_1),
        {
          setup: withExtra(Conversion, () => [
            conversionRow(41, {
              conversion_id: undefined,
              conversion_status: undefined,
              datetime_conversion: '2026-10-30T05:00:00.000Z',
            }),
            conversionRow(42, { datetime_conversion: 'not a date' }),
          ]),
        },
      ),
      step(
        282,
        'get-of-a-member-with-claims-whose-dates-are-text-a-number-and-not-a-date',
        find(MEMBER_1),
        {
          setup: withExtra(MissionOrder, () => [
            claimRow(40, {
              purchase_date: '2026-10-30T05:00:00.000Z',
              createdAt: 'not a date',
            }),
            claimRow(43, { purchase_date: 1762836000000 }),
          ]),
        },
      ),
      step(
        283,
        'get-of-a-member-with-claim-tap-payout-and-compensation-rows-whose-own-ids-are-text-shows-empty-ids',
        find(MEMBER_1),
        {
          setup: together(
            withExtra(MissionOrder, () => [
              claimRow(41, { _id: 'synthetic-claim-text-id' }),
            ]),
            withExtra(TrackingTap, () => [
              tapRow(41, { _id: 'synthetic-tap-text-id' }),
            ]),
            withExtra(Withdraw, () => [
              payoutRow(41, 1, { _id: 'synthetic-payout-text-id' }),
            ]),
            withExtra(WalletAdjustment, () => [
              compensationRow(41, 1, { _id: 'synthetic-compensation-text-id' }),
            ]),
          ),
        },
      ),
      step(
        284,
        'get-of-a-member-whose-own-id-is-text-shows-an-empty-id',
        find('textid.synthetic-13@example.invalid'),
        {
          setup: withExtra(User, () => [
            memberRow(13, {
              _id: 'synthetic-text-id',
              email: 'textid.synthetic-13@example.invalid',
            }),
          ]),
        },
      ),
      step(
        285,
        'get-of-a-member-with-an-email-that-has-no-at-sign-shows-none-for-the-email',
        find('0001000011'),
      ),
      step(
        286,
        'get-of-a-member-with-a-username-and-no-email-keeps-the-username',
        find('0001000012'),
      ),
      step(
        287,
        'get-of-a-claim-whose-typed-order-number-is-not-an-order-number-traces-nothing',
        find(hexId(KIND.claim, 42)),
        {
          setup: withExtra(MissionOrder, () => [
            claimRow(42, { order_id: 'no order yet' }),
          ]),
        },
      ),

      // -- one chain with more rows of a kind than it shows (ten) ----------------------
      step(
        220,
        'get-of-a-member-with-11-conversions-shows-ten-and-says-truncated',
        find(MEMBER_1),
        {
          setup: withExtra(Conversion, () =>
            many(3, 200, (n) =>
              conversionRow(n, {
                datetime_conversion: at(
                  `2026-10-${String(n - 189).padStart(2, '0')}T05:00:00.000Z`,
                ),
              }),
            ),
          ),
        },
      ),
      step(
        221,
        'get-of-a-member-with-11-claims-shows-ten-and-says-truncated',
        find(MEMBER_1),
        {
          setup: withExtra(MissionOrder, () =>
            many(6, 200, (n) =>
              claimRow(n, {
                createdAt: at(
                  `2026-10-${String(n - 189).padStart(2, '0')}T05:00:00.000Z`,
                ),
              }),
            ),
          ),
        },
      ),
      step(
        222,
        'get-of-a-member-with-11-taps-shows-ten-and-says-truncated',
        find(MEMBER_1),
        {
          setup: withExtra(TrackingTap, () =>
            many(9, 200, (n) =>
              tapRow(n, {
                occurred_at: at(
                  `2026-10-${String(n - 189).padStart(2, '0')}T04:00:00.000Z`,
                ),
              }),
            ),
          ),
        },
      ),
      step(
        223,
        'get-of-a-member-with-11-payouts-shows-ten-and-says-truncated',
        find(MEMBER_1),
        {
          setup: withExtra(Withdraw, () =>
            many(6, 200, (n) =>
              payoutRow(n, 1, {
                createdAt: at(
                  `2026-10-${String(n - 189).padStart(2, '0')}T03:00:00.000Z`,
                ),
              }),
            ),
          ),
        },
      ),
      step(
        224,
        'get-of-a-member-with-11-compensations-shows-ten-and-says-truncated',
        find(MEMBER_1),
        {
          setup: withExtra(WalletAdjustment, () =>
            many(8, 200, (n) =>
              compensationRow(n, 1, {
                createdAt: at(
                  `2026-10-${String(n - 189).padStart(2, '0')}T05:00:00.000Z`,
                ),
              }),
            ),
          ),
        },
      ),

      // -- a read that comes back full (20 rows over two members, ten each) ---------------
      step(
        230,
        'get-of-two-members-whose-conversions-fill-the-read-says-truncated-though-each-chain-shows-all-ten',
        find('ORD-CAP-01'),
        {
          setup: capWorld(Conversion, 10, 10),
        },
      ),
      step(
        231,
        'get-of-two-members-whose-conversions-leave-the-read-one-short-says-not-truncated',
        find('ORD-CAP-01'),
        {
          setup: capWorld(Conversion, 10, 9),
        },
      ),
      step(
        232,
        'get-of-two-members-whose-claims-fill-the-read-says-truncated',
        find('ORD-CAP-01'),
        {
          setup: capWorld(MissionOrder, 10, 10),
        },
      ),
      step(
        233,
        'get-of-two-members-whose-taps-fill-the-read-says-truncated',
        find('ORD-CAP-01'),
        {
          setup: capWorld(TrackingTap, 10, 10),
        },
      ),
      step(
        234,
        'get-of-two-members-whose-payouts-fill-the-read-says-truncated',
        find('ORD-CAP-01'),
        {
          setup: capWorld(Withdraw, 10, 10),
        },
      ),
      step(
        235,
        'get-of-two-members-whose-compensations-fill-the-read-says-truncated',
        find('ORD-CAP-01'),
        {
          setup: capWorld(WalletAdjustment, 10, 10),
        },
      ),
      step(
        236,
        'get-of-two-members-whose-compensations-would-fill-the-read-for-a-custom-role-reads-none-and-says-not-truncated',
        find('ORD-CAP-01'),
        {
          caller: { role: 'finance-team', permissions: FOUR_PERMISSIONS },
          setup: capWorld(WalletAdjustment, 10, 10),
        },
      ),

      // -- more seed members than the search follows (twenty) -----------------------------
      // Claims of an order and one keyed record, each of another member (none has
      // a member row), so the rows name 21 members, or 20.
      step(
        240,
        'get-of-an-order-that-names-21-members-follows-20-and-says-truncated',
        find('ORD-CAP-02', '20'),
        {
          setup: seedMembers(20),
        },
      ),
      step(
        241,
        'get-of-an-order-that-names-20-members-follows-all-and-says-not-truncated',
        find('ORD-CAP-02', '20'),
        {
          setup: seedMembers(19),
        },
      ),

      // -- a claim that links more partner records than the search follows (twenty) ----
      // A claim with no member lists 21 record ids, 640240901 to 640240921, and
      // records 901 and 921 exist with no member of their own. The read of the
      // linked records asks for the first 20 ids only, so 921 is never read
      // and 901 joins the claim's chain (#6823 review, L6).
      step(
        242,
        'get-of-a-claim-that-links-21-partner-records-reads-the-first-20-ids',
        find('LNK-2121'),
        {
          setup: together(
            withExtra(MissionOrder, () => [
              claimRow(760, {
                user_id: undefined,
                order_id: 'LNK-2121',
                createdAt: at('2026-10-02T05:00:00.000Z'),
                partner_record_conversion_ids: Array.from(
                  { length: 21 },
                  (_, i) => String(640240901 + i),
                ),
              }),
            ]),
            withExtra(Conversion, () => [
              conversionRow(901, {
                user_id: undefined,
                adv_sub2: 'LNK-0901',
                datetime_conversion: at('2026-10-02T05:00:00.000Z'),
              }),
              conversionRow(921, {
                user_id: undefined,
                adv_sub2: 'LNK-0921',
                datetime_conversion: at('2026-10-02T06:00:00.000Z'),
              }),
            ]),
          ),
        },
      ),

      // -- the order key read that comes back full ---------------------------------------
      step(
        245,
        'get-of-an-order-20-records-carry-reads-20-keyed-rows-and-says-truncated',
        find('ORD-CAP-03', '20'),
        {
          setup: keyedRecords(20),
        },
      ),
      step(
        246,
        'get-of-an-order-19-records-carry-reads-19-keyed-rows-and-says-not-truncated',
        find('ORD-CAP-03', '20'),
        {
          setup: keyedRecords(19),
        },
      ),
      step(
        248,
        'get-of-an-order-one-member-has-three-keyed-records-of-with-limit-2-says-truncated',
        find('ORD-CAP-04', '2'),
        {
          setup: oneMembersKeyedRecords(3),
        },
      ),
      step(
        249,
        'get-of-an-order-one-member-has-three-keyed-records-of-with-limit-3-says-not-truncated',
        find('ORD-CAP-04', '3'),
        {
          setup: oneMembersKeyedRecords(3),
        },
      ),
      step(
        288,
        'get-of-a-claimed-order-whose-record-is-in-another-market-for-a-thailand-admin-leaves-the-record-out',
        find('ORD-7009'),
        { caller: { scope: TH_SCOPE }, setup: claimedOrderInAnotherMarket },
      ),
      step(
        289,
        'get-of-a-claimed-order-whose-record-is-in-another-market-for-head-office-finds-it-by-the-claim-trace-and-logs-the-miss',
        find('ORD-7009'),
        { setup: claimedOrderInAnotherMarket },
      ),
      step(
        247,
        'get-of-an-order-six-claims-name-traces-five-of-them',
        find('TRC-0000', '20'),
        {
          setup: withExtra(MissionOrder, () =>
            many(6, 700, (n) =>
              claimRow(n, {
                order_id: 'TRC-0000',
                createdAt: at(
                  `2026-10-01T05:${String(n - 690).padStart(2, '0')}:00.000Z`,
                ),
              }),
            ),
          ),
        },
      ),
      // Member 34 files six claims of order MIS-0606 and holds six records of it
      // that carry no order-number key. Five claims are traced (the trace cap),
      // and each trace finds all six records, which the key read missed: the log
      // counts six and lists the first five ids (#6823 review, L8). Six claims of
      // six members with one record each would trace five and miss only five.
      step(
        244,
        'get-of-an-order-whose-claimant-holds-six-unkeyed-records-logs-six-misses-and-lists-five',
        find('MIS-0606', '20'),
        {
          setup: together(
            withExtra(User, () => [memberRow(34)]),
            withExtra(MissionOrder, () =>
              many(6, 720, (n) =>
                claimRow(n, {
                  user_id: userId(34),
                  order_id: 'MIS-0606',
                  createdAt: at(
                    `2026-10-03T05:${String(n - 700).padStart(2, '0')}:00.000Z`,
                  ),
                }),
              ),
            ),
            withExtra(Conversion, () =>
              many(6, 930, (n) =>
                conversionRow(n, {
                  user_id: userId(34),
                  adv_sub2: 'MIS-0606',
                  datetime_conversion: at(
                    `2026-10-03T05:${String(n - 900).padStart(2, '0')}:00.000Z`,
                  ),
                }),
              ),
            ),
          ),
        },
      ),

      // -- a read that fails and the answer that still comes -----------------------------
      step(
        260,
        'get-when-the-order-key-index-is-missing-says-the-key-is-unavailable-and-still-shows-the-claim',
        find('ORD-1001'),
        {
          setup: withoutIndex(Conversion, CONVERSION_ORDER_NUMBER_KEYS_INDEX, {
            order_number_keys: 1,
          }),
        },
      ),
      step(
        261,
        'get-when-the-order-key-read-fails-says-the-key-is-unavailable',
        find('ORD-1001'),
        {
          setup: failOn(Conversion, 'find', 1, {
            matches: (args) =>
              typeof args[0] === 'object' &&
              args[0] !== null &&
              'order_number_keys' in args[0],
          }),
        },
      ),
      step(
        262,
        'get-when-the-order-key-read-fails-with-something-that-is-not-an-error-logs-unknown',
        find('ORD-1001'),
        {
          setup: () =>
            failures.failOn(Conversion, 'find', 1, {
              matches: (args) =>
                typeof args[0] === 'object' &&
                args[0] !== null &&
                'order_number_keys' in args[0],
              reason: 'refused',
            }),
        },
      ),
      step(
        263,
        'get-when-the-claim-seed-read-fails-no-chain-is-matched-by-claim-number-and-no-flag-is-set-because-the-seed-read-answers-undefined',
        find('ORD-1001'),
        {
          setup: failOn(MissionOrder, 'find', 1),
        },
      ),
      step(
        264,
        'get-when-the-claims-of-the-members-read-fails-says-claims-are-unavailable',
        find(MEMBER_1),
        {
          setup: failOn(MissionOrder, 'find', 2),
        },
      ),
      step(
        266,
        'get-when-a-claim-read-fails-with-something-that-is-not-an-error-logs-unknown',
        find(MEMBER_1),
        {
          setup: () =>
            failures.failOn(MissionOrder, 'find', 2, { reason: 'refused' }),
        },
      ),
      step(
        267,
        'get-when-the-member-tap-index-is-missing-says-taps-are-unavailable-and-still-shows-the-rest',
        find(MEMBER_1),
        {
          setup: withoutIndex(
            TrackingTap,
            TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
            { user_id: 1, offer_id: 1, occurred_at: -1 },
            { partialFilterExpression: { user_id: { $exists: true } } },
          ),
        },
      ),
      step(
        268,
        'get-when-the-member-tap-read-fails-says-taps-are-unavailable',
        find('main.synthetic-1@example.invalid'),
        {
          setup: failOn(TrackingTap, 'find', 1),
        },
      ),
      step(
        269,
        'get-when-the-member-tap-read-fails-with-something-that-is-not-an-error-logs-unknown',
        find('main.synthetic-1@example.invalid'),
        {
          setup: () =>
            failures.failOn(TrackingTap, 'find', 1, { reason: 'refused' }),
        },
      ),
      step(
        270,
        'get-when-the-compensation-read-fails-says-compensations-are-unavailable',
        find(MEMBER_1),
        {
          setup: failOn(WalletAdjustment, 'find'),
        },
      ),
      step(
        271,
        'get-when-the-compensation-read-fails-with-something-that-is-not-an-error-logs-unknown',
        find(MEMBER_1),
        {
          setup: () =>
            failures.failOn(WalletAdjustment, 'find', 1, { reason: 'refused' }),
        },
      ),

      // -- a read that fails and takes the search with it (500) -----------------------------------
      step(
        300,
        'get-when-the-member-read-fails',
        find('main.synthetic-1@example.invalid'),
        {
          setup: failOn(User, 'find', 1),
        },
      ),
      step(
        301,
        'get-when-the-read-of-the-members-the-rows-belong-to-fails',
        find(CLAIM_1),
        {
          setup: failOn(User, 'find', 2),
        },
      ),
      step(302, 'get-when-the-partner-record-read-fails', find('640240001'), {
        setup: failOn(Conversion, 'find', 1),
      }),
      step(
        303,
        'get-when-the-conversions-of-the-members-read-fails',
        find(MEMBER_1),
        {
          setup: failOn(Conversion, 'find', 1),
        },
      ),
      step(
        304,
        'get-when-the-read-of-the-records-a-claim-links-fails',
        find(CLAIM_1),
        {
          setup: failOn(Conversion, 'find', 2),
        },
      ),
      step(305, 'get-when-the-trace-of-a-claimed-order-fails', find(CLAIM_1), {
        setup: failOn(Conversion, 'find', 3),
      }),
      step(306, 'get-when-the-tap-seed-read-fails', find(TAP_1), {
        setup: failOn(TrackingTap, 'find', 1),
      }),
      step(307, 'get-when-the-payout-seed-read-fails', find(PAYOUT_1), {
        setup: failOn(Withdraw, 'find', 1),
      }),
      step(
        308,
        'get-when-the-payouts-of-the-members-read-fails',
        find('main.synthetic-1@example.invalid'),
        {
          setup: failOn(Withdraw, 'find', 1),
        },
      ),

      // -- POST: the same search with the text in the body -----------------------------------------
      step(
        400,
        'post-of-an-email-shows-the-member-with-the-email-masked',
        post({ q: 'main.synthetic-1@example.invalid' }),
      ),
      step(
        401,
        'post-of-an-order-number-two-members-share-shows-both-chains',
        post({ q: 'ORD-1001' }),
      ),
      step(
        402,
        'post-of-an-order-number-for-a-thailand-admin-leaves-out-the-vietnam-rows',
        post({ q: 'ORD-1001' }),
        {
          caller: { scope: TH_SCOPE },
        },
      ),
      step(
        403,
        'post-of-an-order-number-with-limit-1-says-truncated',
        post({ q: 'ORD-1001', limit: 1 }),
      ),
      step(
        404,
        'post-for-an-admin-with-no-countries-reads-nothing',
        post({ q: MEMBER_1 }),
        {
          caller: { scope: NO_COUNTRY_SCOPE },
        },
      ),
      step(
        405,
        'post-of-free-text-is-no-kind-of-search',
        post({ q: 'hello world' }),
      ),
      step(
        406,
        'post-of-a-claim-id-shows-the-claim-and-its-member',
        post({ q: CLAIM_1 }),
      ),
      step(
        407,
        'post-of-a-tap-reference-shows-the-tap',
        post({ q: `t_${TAP_1}` }),
      ),
      step(
        408,
        'post-of-a-phone-number-with-spaces-finds-the-member',
        post({ q: '000 100 0001' }),
      ),
      step(
        409,
        'post-with-the-text-padded-with-blanks-searches-the-trimmed-text',
        post({ q: '  ORD-1001  ' }),
      ),
    ];

    it('gives every step its own number', () => {
      const numbers = STEPS.map((one) => one.n);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    for (const one of STEPS) {
      const name = `${String(one.n).padStart(3, '0')}-${one.slug}`;
      it(name, async () => {
        resetCaller();
        Object.assign(caller, structuredClone(one.caller ?? {}));
        const undo = await one.setup?.();
        try {
          await replay(name, one.request);
        } finally {
          if (undo) await undo();
          jest.setSystemTime(NOW);
        }
      });
    }

    it('has no chain that holds a value the search must never return', () => {
      const dir = path.join(
        __dirname,
        '..',
        '..',
        'test-support',
        'recorded',
        'admin-universal-search',
      );
      const chains = readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => {
          const answer = (
            JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as {
              response: { body: { chains?: unknown } };
            }
          ).response.body;
          return { file, text: JSON.stringify(answer.chains ?? null) };
        });
      expect(chains.length).toBeGreaterThan(50);
      expect(
        chains
          .filter(({ text }) =>
            NEVER_RETURNED.some((value) => text.includes(value)),
          )
          .map(({ file }) => file),
      ).toEqual([]);
    });
  },
);
