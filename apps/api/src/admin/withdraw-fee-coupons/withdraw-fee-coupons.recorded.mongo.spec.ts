import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import type { Row } from '../brand-grouping/testing/recorded-effects';
import { rejectCalls } from '../brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleRecord } from '../roles/admin-role.schema';
import { AdminRoleModule } from '../roles/admin-role.module';
import { BUILT_IN_ADMIN_ROLES } from '../roles/built-in-admin-roles';
import { AdminRegion } from '../scope/admin-region.schema';
import { SEA_ADMIN_REGION } from '../scope/admin-geo-scope';
import { AdminScopeModule } from '../scope/admin-scope.module';
import {
  SEEDED_AT,
  fixedId,
  lowId,
  stepClock,
  useIdentityApp,
  withInstalled,
  type Install,
} from '../testing/admin-identity-recording';
import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { WithdrawFeeCouponsController } from './withdraw-fee-coupons.controller';
import { WithdrawFeeCouponsService } from './withdraw-fee-coupons.service';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { WITHDRAW_FEE_COUPONS_PORT_PROVIDER } from './withdraw-fee-coupons.mongo.adapter';

/**
 * #6405 Part Q1a, PR A: the four withdrawal fee coupon routes, recorded on
 * today's code before the move PR puts the service's seven model calls
 * (the coupon list and count, the three summary reads, the create and the
 * edit's read and save) and its two transactions behind a port:
 * - `GET /admin/withdraw-fee-coupons`: Thailand only, the paging bounds, the
 *   search (trimmed, cut at 100 characters, escaped, any case, code or name),
 *   newest first;
 * - `GET /admin/withdraw-fee-coupons/summary`: the Live and Ended frames by
 *   the list's status word, the uses this Bangkok month and the THB fee they
 *   waived (cut to whole satang), per coupon, with the 5 s read bound;
 * - `POST /admin/withdraw-fee-coupons`: head office or a region with TH,
 *   approver rank, the Super Admin rule for unlimited, waive, fixed and 100%
 *   coupons, the field rules, the coupon and its audit row in one
 *   transaction, a taken code (stored, or won by a rival) answered 409;
 * - `PATCH /admin/withdraw-fee-coupons/:id`: the same scope and rank, the
 *   switch-off-only exception to the Super Admin rule, the merged field
 *   rules, the save and its audit row in one transaction, a rival write
 *   between the read and the save (the driver runs the transaction again).
 *
 * THE APP. The real controller and service on the real models, the scope
 * and role modules and the audit service. The auth guard is replaced, so a
 * step's claims are its `caller`; the real `RolesGuard` runs (its catalog
 * read is recorded). Each step keeps the driver commands (with their
 * transaction and their `maxTimeMS`), the row changes, the log lines and the
 * injected failures, as `useIdentityApp` keeps them.
 *
 * THE CLOCK. Each step's clock is 12:00 on 15 Nov 2099 in Bangkok plus its
 * number in minutes (`stepClock`), so the summary's month is November 2099
 * in Bangkok: from 31 Oct 2099 17:00 UTC up to 30 Nov 2099 17:00 UTC.
 *
 * THE DECOYS.
 * - Statuses: one coupon of each status word (Active, Scheduled, Expired,
 *   Exhausted, Disabled), stored out of time order, so a dropped sort or a
 *   status test in another order changes a frame.
 * - Search: a coupon named `Promo aXb` beside `Promo (a.b) 7+`, so an
 *   unescaped `a.b` widens the match; one coupon matches by code only and
 *   one by name only.
 * - Uses: one at the month's first instant (counts), one a millisecond
 *   before it (does not), one at the next month's first instant (does not);
 *   a USD withdrawal, a withdrawal with no currency and a missing withdrawal
 *   (all count, none adds THB); a discount stored as text (adds nothing);
 *   fractional THB discounts that a rounding total would change; a use of a
 *   coupon the search leaves out.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const adminId = (n: number) => fixedId(1, n);
const hex = (n: number) => adminId(n).toHexString();
const couponId = (n: number) => fixedId(8, n);
const useId = (n: number) => fixedId(9, n);
const withdrawalId = (n: number) => fixedId(10, n);
const memberId = (n: number) => fixedId(11, n);
const at = (iso: string) => new Date(iso);
const hoursAfterSeed = (hours: number) =>
  new Date(SEEDED_AT.getTime() + hours * 3_600_000);

/** The first instant of November 2099 in Bangkok, and of December. */
const MONTH_START = at('2099-10-31T17:00:00.000Z');
const NEXT_MONTH_START = at('2099-11-30T17:00:00.000Z');

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: WithdrawFeeCoupon.name, schema: WithdrawFeeCouponSchema },
      {
        name: WithdrawFeeCouponRedemption.name,
        schema: WithdrawFeeCouponRedemptionSchema,
      },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
      { name: UserAdmin.name, schema: UserAdminSchema },
    ]),
    AdminScopeModule,
    AdminRoleModule,
  ],
  controllers: [WithdrawFeeCouponsController],
  providers: [
    WithdrawFeeCouponsService,
    // #6405 Part Q1a, PR B: the service reads and writes through these.
    WITHDRAW_FEE_COUPONS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AdminActivityService,
    // #7389: AdminActivityService writes through this port.
    ADMIN_ACTIVITY_PORT_PROVIDER,
  ],
})
class WithdrawFeeCouponsRecordedModule {}

/**
 * A transaction the driver runs again starts with the server's last cluster
 * time (`readConcern.afterClusterTime`), which differs on every run: the
 * field stays and its value is a marker (as in
 * `user-admin-service.recorded.mongo.spec.ts`, lesson 2026-11-21, #6866).
 */
const CLUSTER_TIME =
  /"afterClusterTime":\{"\$bson":"Timestamp","value":"\d+"\}/g;

/** Every string inside `value` with the server's cluster time marked. */
function clusterTimeMarked(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(
      CLUSTER_TIME,
      '"afterClusterTime":"<server cluster time>"',
    );
  }
  if (Array.isArray(value)) return value.map(clusterTimeMarked);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value as Row)) {
      out[key] = clusterTimeMarked(inner);
    }
    return out;
  }
  return value;
}

/** A stored row with `keys` left out (not `undefined`: the driver stores null). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

function adminRow(n: number, row: Row = {}): Row {
  return {
    _id: adminId(n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    password: 'not-a-password-hash',
    role: 'superadmin',
    session_version: 0,
    scope: { kind: 'hq' },
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const ADMINS: Row[] = [
  // The twin of admin 2, stored first, with a country scope.
  adminRow(1, {
    username: 'Synthetic Admin 2',
    email: 'admin-2-twin@example.invalid',
    scope: { kind: 'country', countryCodes: ['TH'] },
  }),
  adminRow(2),
  adminRow(3, { scope: { kind: 'country', countryCodes: ['VN'] } }),
];

function regionRow(n: number, row: Row): Row {
  return {
    _id: fixedId(4, n),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const REGIONS: Row[] = [
  regionRow(1, {
    slug: SEA_ADMIN_REGION.slug,
    label: SEA_ADMIN_REGION.label,
    countryCodes: [...SEA_ADMIN_REGION.countryCodes],
  }),
  regionRow(2, {
    slug: 'north',
    label: 'Synthetic North',
    countryCodes: ['TH', 'LA'],
  }),
  regionRow(3, {
    slug: 'east',
    label: 'Synthetic East',
    countryCodes: ['VN', 'KH'],
  }),
];

function roleRow(n: number, row: Row): Row {
  return {
    _id: fixedId(5, n),
    description: '',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const ROLES: Row[] = [
  ...BUILT_IN_ADMIN_ROLES.map((role, index) =>
    roleRow(index + 1, {
      roleId: role.id,
      label: role.label,
      description: role.description,
      system: true,
      permissions: [...role.permissions],
    }),
  ),
  roleRow(20, {
    roleId: 'coupon_lead',
    label: 'Synthetic Coupon Lead',
    system: false,
    permissions: ['coupon:manage'],
  }),
  roleRow(21, {
    roleId: 'coupon_reader',
    label: 'Synthetic Coupon Reader',
    system: false,
    permissions: ['brands:manage'],
  }),
];

function couponRow(n: number, row: Row): Row {
  return {
    _id: couponId(n),
    name: `Synthetic coupon ${n}`,
    description: `Synthetic description ${n}`,
    discount_mode: 'percent',
    discount_value: 10,
    currency: 'THB',
    start_at: at('2099-11-01T00:00:00.000Z'),
    end_at: at('2099-12-31T00:00:00.000Z'),
    disabled: false,
    quantity: 50,
    quantity_used: 0,
    unlimited_quantity: false,
    usage_per_user: 1,
    applies_to: ['bank_transfer'],
    min_withdraw_amount: 100,
    createdAt: hoursAfterSeed(n),
    updatedAt: hoursAfterSeed(n),
    __v: 0,
    ...row,
  };
}

/** Stored out of time order: the list sorts by `createdAt`, newest first. */
const COUPONS: Row[] = [
  couponRow(3, {
    code: 'FIXED25',
    name: 'Fixed twenty five',
    discount_mode: 'fixed',
    discount_value: 25,
    quantity: 10,
    quantity_used: 10,
  }),
  couponRow(1, {
    code: 'LIVE10',
    name: 'Live percent ten',
    quantity_used: 3,
  }),
  couponRow(2, {
    code: 'WAIVEALL',
    name: 'Waive all fees',
    discount_mode: 'waive',
    discount_value: 0,
    start_at: at('2099-10-01T00:00:00.000Z'),
    end_at: at('2100-01-01T00:00:00.000Z'),
    unlimited_quantity: true,
    usage_per_user: 3,
  }),
  couponRow(5, {
    code: 'SOON15',
    name: 'Scheduled fifteen',
    discount_value: 15,
    start_at: at('2099-12-01T00:00:00.000Z'),
  }),
  couponRow(4, {
    code: 'ENDED5',
    name: 'Ended five percent',
    discount_value: 5,
    start_at: at('2099-10-01T00:00:00.000Z'),
    end_at: at('2099-11-10T00:00:00.000Z'),
  }),
  couponRow(6, {
    code: 'OFF20',
    name: 'Switched off twenty',
    discount_value: 20,
    disabled: true,
  }),
  // A legacy row: no description, quantity, minimum or applies-to list.
  without(
    couponRow(7, {
      code: 'DOTTED7',
      name: 'Promo (a.b) 7+',
      discount_value: 7,
      unlimited_quantity: true,
    }),
    'description',
    'quantity',
    'min_withdraw_amount',
    'applies_to',
    '__v',
  ),
  couponRow(8, {
    code: 'AXBX',
    name: 'Promo aXb',
    discount_value: 8,
  }),
];

function useRow(n: number, row: Row): Row {
  return {
    _id: useId(n),
    user_id: memberId(n),
    withdraw_id: withdrawalId(n),
    base_fee: 30,
    final_fee: 0,
    createdAt: at('2099-11-10T03:00:00.000Z'),
    updatedAt: at('2099-11-10T03:00:00.000Z'),
    ...row,
  };
}

const USES: Row[] = [
  useRow(1, {
    coupon_id: couponId(1),
    code_snapshot: 'LIVE10',
    discount_amount: 10.005,
  }),
  // The month's first instant: counts.
  useRow(2, {
    coupon_id: couponId(1),
    code_snapshot: 'LIVE10',
    discount_amount: 19.999,
    createdAt: MONTH_START,
  }),
  // A millisecond before the month: the coupon's total only.
  useRow(3, {
    coupon_id: couponId(1),
    code_snapshot: 'LIVE10',
    discount_amount: 5,
    createdAt: new Date(MONTH_START.getTime() - 1),
  }),
  // A USD withdrawal: counts, adds no THB.
  useRow(4, {
    coupon_id: couponId(2),
    code_snapshot: 'WAIVEALL',
    discount_amount: 30,
  }),
  // A withdrawal that cannot be read: counts, adds no THB, one warning.
  useRow(5, {
    coupon_id: couponId(2),
    code_snapshot: 'WAIVEALL',
    discount_amount: 30,
  }),
  // A discount stored as text: counts, adds nothing.
  useRow(6, {
    coupon_id: couponId(3),
    code_snapshot: 'FIXED25',
    discount_amount: '25',
  }),
  // The next month's first instant: not this month.
  useRow(7, {
    coupon_id: couponId(4),
    code_snapshot: 'ENDED5',
    discount_amount: 2.5,
    createdAt: NEXT_MONTH_START,
  }),
  // A withdrawal with no currency: counts, adds no THB.
  useRow(8, {
    coupon_id: couponId(6),
    code_snapshot: 'OFF20',
    discount_amount: 6,
  }),
  useRow(9, {
    coupon_id: couponId(7),
    code_snapshot: 'DOTTED7',
    discount_amount: 0.07,
  }),
  useRow(10, {
    coupon_id: couponId(8),
    code_snapshot: 'AXBX',
    discount_amount: 1.11,
  }),
  // A coupon that is not stored: never read.
  useRow(11, {
    coupon_id: couponId(99),
    code_snapshot: 'GONE',
    discount_amount: 99,
  }),
];

function withdrawalRow(n: number, row: Row = {}): Row {
  return {
    _id: withdrawalId(n),
    user_id: memberId(n),
    currency: 'THB',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const WITHDRAWALS: Row[] = [
  withdrawalRow(1),
  withdrawalRow(2),
  withdrawalRow(3),
  withdrawalRow(4, { currency: 'USD' }),
  // Withdrawal 5 is not stored.
  withdrawalRow(6),
  withdrawalRow(7),
  without(withdrawalRow(8), 'currency'),
  withdrawalRow(9),
  withdrawalRow(10),
  withdrawalRow(11),
];

/** Admin 2, a superadmin at head office, unless a step says otherwise. */
const caller: Row = {
  sub: hex(2),
  typ: 'admin_access',
  session_channel: 'web',
  email: 'admin-2@example.invalid',
  username: 'Synthetic Admin 2',
  role: 'superadmin',
  session_version: 0,
  scope: { kind: 'hq' },
};

const TH_COUNTRY = { kind: 'country', countryCodes: ['TH'] };
const VN_COUNTRY = { kind: 'country', countryCodes: ['VN'] };
const NORTH_REGION = { kind: 'region', regionIds: ['north'] };
const EAST_REGION = { kind: 'region', regionIds: ['east'] };

const ROUTE = '/admin/withdraw-fee-coupons';

const list = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `${ROUTE}${query}`,
});

const summary = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `${ROUTE}/summary${query}`,
});

const create = (body: Row): RecordedRequest => ({
  method: 'POST',
  path: ROUTE,
  body,
});

const edit = (id: string, body: Row): RecordedRequest => ({
  method: 'PATCH',
  path: `${ROUTE}/${id}`,
  body,
});

/** A bounded percent coupon an approver may create. */
const BOUNDED: Row = {
  code: 'NEWTEN',
  name: 'New ten percent',
  discount_mode: 'percent',
  discount_value: 10,
  start_at: '2099-11-20T00:00:00.000Z',
  end_at: '2099-12-20T00:00:00.000Z',
  unlimited_quantity: false,
  quantity: 40,
};

describeLocalMongo(
  'the withdrawal fee coupon routes, recorded on real MongoDB',
  () => {
    const app = useIdentityApp('admin-withdraw-fee-coupons', baseMongoUri!, {
      module: WithdrawFeeCouponsRecordedModule,
      guards: [AuthAdminGuard],
      caller,
      recorded: (collectionOf) => [
        collectionOf(WithdrawFeeCoupon.name),
        collectionOf(WithdrawFeeCouponRedemption.name),
        collectionOf(Withdraw.name),
        collectionOf(UserAdmin.name),
        collectionOf(AdminRegion.name),
        collectionOf(AdminRoleRecord.name),
        collectionOf(AdminActivityEvent.name),
      ],
      seeds: (collectionOf) => ({
        [collectionOf(WithdrawFeeCoupon.name)]: COUPONS,
        [collectionOf(WithdrawFeeCouponRedemption.name)]: USES,
        [collectionOf(Withdraw.name)]: WITHDRAWALS,
        [collectionOf(UserAdmin.name)]: ADMINS,
        [collectionOf(AdminRegion.name)]: REGIONS,
        [collectionOf(AdminRoleRecord.name)]: ROLES,
      }),
      transform: clusterTimeMarked,
    });

    const model = (name: string) =>
      app.connection().model(name) as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      > & { prototype: object };

    /** The nth `create` of `name` rejects as a store that is down. */
    const createFails =
      (name: string, nth = 1): Install =>
      () => {
        const spy = rejectCalls(model(name), 'create', [nth]);
        return () => spy.mockRestore();
      };

    /** The first document `save` of the coupon model rejects; nothing is sent. */
    const saveFails: Install = () => {
      const spy = rejectCalls(
        model(WithdrawFeeCoupon.name).prototype,
        'save',
        [1],
      );
      return () => spy.mockRestore();
    };

    /**
     * Before the first coupon `create` runs, a rival stores a coupon with
     * `code` through the second connection (no transaction): the create meets
     * the real duplicate key. Armed once, so the step does not depend on the
     * driver's retry.
     */
    const rivalTakesCode =
      (code: string): Install =>
      () => {
        const target = model(WithdrawFeeCoupon.name);
        const original = target.create.bind(target);
        let armed = true;
        const spy = jest.spyOn(target, 'create').mockImplementation((async (
          ...args: unknown[]
        ) => {
          if (armed) {
            armed = false;
            await app
              .side()
              .collection(app.collectionOf(WithdrawFeeCoupon.name))
              .insertOne(
                couponRow(30, {
                  code,
                  name: 'Rival coupon',
                  createdAt: hoursAfterSeed(30),
                  updatedAt: hoursAfterSeed(30),
                }),
              );
          }
          return original(...args);
        }) as never);
        return () => spy.mockRestore();
      };

    /**
     * After the first coupon `create` has written in its transaction, the
     * server kills that session, so the commit fails once and the driver runs
     * the transaction again.
     */
    const killSessionAfterCreate: Install = () => {
      const target = model(WithdrawFeeCoupon.name);
      const original = target.create.bind(target);
      let killed = false;
      const spy = jest.spyOn(target, 'create').mockImplementation((async (
        ...args: unknown[]
      ) => {
        const written = await original(...args);
        const session = (args[1] as { session?: { id?: unknown } })?.session;
        if (!killed && session?.id) {
          killed = true;
          await app
            .side()
            .db!.admin()
            .command({ killSessions: [session.id] });
        }
        return written;
      }) as never);
      return () => spy.mockRestore();
    };

    /**
     * Once the first coupon `findById` (a query) has answered, `rival` writes
     * through the second connection before the code reads the answer: the
     * seam between the edit's read and its save. Armed once.
     */
    const afterCouponRead =
      (rival: () => Promise<unknown>): Install =>
      () => {
        const target = model(WithdrawFeeCoupon.name);
        const original = target.findById.bind(target);
        let seen = 0;
        const spy = jest.spyOn(target, 'findById').mockImplementation(((
          ...args: unknown[]
        ) => {
          const query = original(...args) as { exec: () => Promise<unknown> };
          seen += 1;
          if (seen === 1) {
            const exec = query.exec.bind(query);
            query.exec = async () => {
              const answer = await exec();
              await rival();
              return answer;
            };
          }
          return query;
        }) as never);
        return () => spy.mockRestore();
      };

    const rivalCouponWrite =
      (n: number, update: Row) => async (): Promise<unknown> =>
        app
          .side()
          .collection(app.collectionOf(WithdrawFeeCoupon.name))
          .updateOne({ _id: couponId(n) }, update);

    const rivalCouponDelete = (n: number) => async (): Promise<unknown> =>
      app
        .side()
        .collection(app.collectionOf(WithdrawFeeCoupon.name))
        .deleteOne({ _id: couponId(n) });

    describe('GET list: Thailand only, paging and search', () => {
      app.step('100-head-office-lists-every-coupon-newest-first', list());
      app.step('101-page-two-of-three', list('?page=2&limit=3'));
      app.step('102-a-page-past-the-end-is-empty', list('?page=9&limit=3'));
      app.step('103-a-page-of-zero-reads-page-one', list('?page=0&limit=2'));
      app.step('104-a-negative-page-reads-page-one', list('?page=-2&limit=2'));
      app.step('105-a-limit-of-zero-falls-back-to-twenty', list('?limit=0'));
      app.step('106-a-negative-limit-is-raised-to-one', list('?limit=-4'));
      app.step('107-a-limit-over-a-hundred-is-capped', list('?limit=101'));
      app.step(
        '108-a-limit-that-is-not-a-number-falls-back-to-twenty',
        list('?limit=many'),
      );
      app.step(
        '109-a-fractional-page-and-limit-skip-by-their-product',
        list('?page=1.5&limit=2.5'),
      );
      app.step('110-a-search-matches-a-code-in-any-case', list('?search=live'));
      app.step(
        '111-a-search-matches-a-name-in-any-case',
        list('?search=SWITCHED'),
      );
      app.step(
        '112-a-search-escapes-its-dot-and-brackets',
        list('?search=%28a.b%29'),
      );
      app.step(
        '113-a-search-is-trimmed',
        list('?search=%20%20waive%20%20&limit=5'),
      );
      app.step(
        '114-a-search-of-spaces-lists-every-coupon',
        list('?search=%20'),
      );
      app.step(
        '115-a-search-is-cut-at-a-hundred-characters',
        list(`?search=fixed${'x'.repeat(95)}yyyy`),
      );
      app.step('116-a-search-that-matches-nothing', list('?search=nothing'));
      app.step('117-no-coupons-is-an-empty-list', list(), {
        world: (collectionOf) => ({
          [collectionOf(WithdrawFeeCoupon.name)]: [],
        }),
      });
      app.step('120-a-thai-country-admin-reads-the-list', list(), {
        as: { scope: TH_COUNTRY, role: 'viewer' },
      });
      app.step('121-a-country-admin-without-thailand-is-refused', list(), {
        as: { scope: VN_COUNTRY, role: 'viewer' },
      });
      app.step('122-a-region-with-thailand-reads-the-list', list(), {
        as: { scope: NORTH_REGION, role: 'viewer' },
      });
      app.step('123-a-region-without-thailand-is-refused', list(), {
        as: { scope: EAST_REGION, role: 'viewer' },
      });
      app.step(
        '124-claims-with-no-scope-read-the-stored-admin',
        list('?limit=2'),
        { as: { scope: undefined } },
      );
      app.step(
        '125-a-stored-admin-without-thailand-is-refused',
        list('?limit=2'),
        { as: { scope: undefined, sub: hex(3) } },
      );
      app.step(
        '126-an-unknown-stored-admin-reads-as-head-office',
        list('?limit=2'),
        { as: { scope: undefined, sub: lowId(1).toHexString() } },
      );
      app.step('127-claims-with-no-subject-are-refused', list(), {
        as: { sub: undefined },
      });
      app.step('128-the-coupon-read-fails', list(), {
        around: withInstalled(app.failOn(WithdrawFeeCoupon, 'find')),
      });
      app.step('129-the-region-read-fails', list(), {
        as: { scope: NORTH_REGION },
        around: withInstalled(app.failOn(AdminRegion, 'find')),
      });
      app.step(
        '130-a-custom-role-with-no-rank-is-refused-on-a-viewer-route',
        list(),
        { as: { role: 'coupon_lead' } },
      );
    });

    describe('GET summary: the frames', () => {
      app.step('200-head-office-reads-every-frame', summary());
      app.step('201-a-search-narrows-the-frames', summary('?search=live'));
      app.step(
        '202-paging-is-ignored',
        summary('?page=2&limit=1&search=%20waive'),
      );
      app.step('203-a-search-escapes-its-dot', summary('?search=a.b'));
      app.step('204-no-coupons-skips-the-use-reads', summary(), {
        world: (collectionOf) => ({
          [collectionOf(WithdrawFeeCoupon.name)]: [],
        }),
      });
      app.step('205-no-uses-skips-the-withdrawal-read', summary(), {
        world: (collectionOf) => ({
          [collectionOf(WithdrawFeeCouponRedemption.name)]: [],
        }),
      });
      app.step(
        '206-every-withdrawal-readable-logs-no-warning',
        summary('?search=live'),
      );
      app.step(
        '207-a-coupon-ending-at-this-instant-is-still-live',
        summary('?search=ended'),
        {
          world: (collectionOf) => ({
            [collectionOf(WithdrawFeeCoupon.name)]: COUPONS.map((row) =>
              row.code === 'ENDED5'
                ? {
                    ...row,
                    end_at: stepClock('207-a-coupon-ending-at-this-instant'),
                  }
                : row,
            ),
          }),
        },
      );
      app.step(
        '208-a-coupon-starting-at-this-instant-is-live',
        summary('?search=soon'),
        {
          world: (collectionOf) => ({
            [collectionOf(WithdrawFeeCoupon.name)]: COUPONS.map((row) =>
              row.code === 'SOON15'
                ? {
                    ...row,
                    start_at: stepClock('208-a-coupon-starting-at-this'),
                  }
                : row,
            ),
          }),
        },
      );
      app.step(
        '209-a-coupon-with-uses-left-is-live-and-one-used-up-is-not',
        summary('?search=fixed'),
        {
          world: (collectionOf) => ({
            [collectionOf(WithdrawFeeCoupon.name)]: [
              ...COUPONS.filter((row) => row.code !== 'FIXED25'),
              couponRow(3, {
                code: 'FIXED25',
                name: 'Fixed twenty five',
                discount_mode: 'fixed',
                discount_value: 25,
                quantity: 10,
                quantity_used: 9,
              }),
              couponRow(9, {
                code: 'FIXEDOVER',
                name: 'Fixed over its quantity',
                discount_mode: 'fixed',
                discount_value: 25,
                quantity: 2,
                quantity_used: 3,
              }),
              couponRow(10, {
                code: 'FIXEDNOQTY',
                name: 'Fixed limited with no quantity',
                discount_mode: 'fixed',
                discount_value: 25,
                quantity_used: 4,
              }),
            ].map((row) =>
              row.code === 'FIXEDNOQTY' ? without(row, 'quantity') : row,
            ),
          }),
        },
      );
      app.step('210-a-thai-country-admin-reads-the-frames', summary(), {
        as: { scope: TH_COUNTRY, role: 'viewer' },
      });
      app.step('211-a-country-admin-without-thailand-is-refused', summary(), {
        as: { scope: VN_COUNTRY, role: 'viewer' },
      });
      app.step('212-a-region-without-thailand-is-refused', summary(), {
        as: { scope: EAST_REGION, role: 'viewer' },
      });
      app.step('213-claims-with-no-subject-are-refused', summary(), {
        as: { sub: undefined },
      });
      app.step('214-the-coupon-read-fails', summary(), {
        around: withInstalled(app.failOn(WithdrawFeeCoupon, 'find')),
      });
      app.step('215-the-use-read-fails', summary(), {
        around: withInstalled(app.failOn(WithdrawFeeCouponRedemption, 'find')),
      });
      app.step('216-the-withdrawal-read-fails', summary(), {
        around: withInstalled(app.failOn(Withdraw, 'find')),
      });
    });

    describe('POST create: the write and its audit row', () => {
      app.step(
        '300-a-superadmin-creates-an-unlimited-waive-coupon',
        create({
          code: 'freefee',
          name: '  Free fee  ',
          description: '  Every bank fee waived  ',
          discount_mode: 'waive',
          start_at: '2099-11-20T00:00:00.000Z',
          end_at: '2099-12-20T00:00:00.000Z',
        }),
      );
      app.step(
        '301-an-approver-creates-a-bounded-percent-coupon',
        create(BOUNDED),
        { as: { role: 'approver' } },
      );
      app.step(
        '302-every-optional-field-is-stored-as-sent',
        create({
          code: 'FULL12',
          name: 'Every field',
          description: '   ',
          discount_mode: 'fixed',
          discount_value: 12.5,
          currency: 'USD',
          start_at: '2099-11-20T00:00:00.000Z',
          end_at: '2099-12-20T00:00:00.000Z',
          disabled: true,
          unlimited_quantity: false,
          quantity: 7,
          usage_per_user: 4,
          applies_to: ['bank_transfer', 'promptpay'],
          min_withdraw_amount: 250,
        }),
      );
      app.step(
        '303-a-waive-coupon-stores-a-zero-value-whatever-is-sent',
        create({
          code: 'WAIVE50',
          name: 'Waive with a value',
          discount_mode: 'waive',
          discount_value: 50,
          start_at: '2099-11-20T00:00:00.000Z',
          end_at: '2099-12-20T00:00:00.000Z',
          applies_to: [],
        }),
      );
      app.step(
        '304-an-unlimited-coupon-drops-a-sent-quantity',
        create({
          ...BOUNDED,
          code: 'UNLIMQTY',
          unlimited_quantity: true,
          quantity: 9,
        }),
      );
      app.step(
        '305-an-actor-with-no-username-is-labelled-by-email',
        create(BOUNDED),
        { as: { username: undefined } },
      );
      app.step(
        '306-an-actor-with-no-name-or-email-is-labelled-by-id',
        create(BOUNDED),
        { as: { username: '  ', email: undefined } },
      );
      app.step('307-a-region-with-thailand-may-create', create(BOUNDED), {
        as: { scope: NORTH_REGION },
      });
    });

    describe('POST create: refusals', () => {
      app.step(
        '310-a-stored-code-is-answered-409-and-rolls-back',
        create({ ...BOUNDED, code: 'live10' }),
      );
      app.step(
        '311-a-rival-that-takes-the-code-first-is-answered-409',
        create(BOUNDED),
        { around: withInstalled(rivalTakesCode('NEWTEN')) },
      );
      app.step(
        '312-start-equal-to-end-is-refused',
        create({ ...BOUNDED, end_at: BOUNDED.start_at }),
      );
      app.step(
        '313-start-after-end-is-refused',
        create({
          ...BOUNDED,
          start_at: '2099-12-21T00:00:00.000Z',
        }),
      );
      app.step(
        '314-a-percent-coupon-with-no-value-is-refused',
        create(without(BOUNDED, 'discount_value')),
      );
      app.step(
        '315-a-percent-over-a-hundred-is-refused',
        create({ ...BOUNDED, discount_value: 100.5 }),
      );
      app.step(
        '316-a-limited-coupon-with-no-quantity-is-refused',
        create(without(BOUNDED, 'quantity')),
      );
      app.step(
        '317-a-code-that-is-not-alphanumeric-is-refused-by-the-pipe',
        create({ ...BOUNDED, code: 'NEW-10' }),
      );
      app.step(
        '318-an-unknown-field-is-refused-by-the-pipe',
        create({ ...BOUNDED, quantity_used: 5 }),
      );
      app.step(
        '319-a-usage-per-user-over-a-thousand-is-refused-by-the-pipe',
        create({ ...BOUNDED, usage_per_user: 1001 }),
      );
    });

    describe('POST create: who may create', () => {
      app.step(
        '320-an-approver-may-not-create-an-unlimited-coupon',
        create({ ...BOUNDED, unlimited_quantity: true }),
        { as: { role: 'approver' } },
      );
      app.step(
        '321-an-approver-may-not-create-a-coupon-unlimited-by-default',
        create(without(BOUNDED, 'unlimited_quantity', 'quantity')),
        { as: { role: 'approver' } },
      );
      app.step(
        '322-an-approver-may-not-create-a-waive-coupon',
        create({ ...BOUNDED, discount_mode: 'waive' }),
        { as: { role: 'approver' } },
      );
      app.step(
        '323-an-approver-may-not-create-a-fixed-coupon',
        create({ ...BOUNDED, discount_mode: 'fixed', discount_value: 1 }),
        { as: { role: 'approver' } },
      );
      app.step(
        '324-an-approver-may-not-create-a-hundred-percent-coupon',
        create({ ...BOUNDED, discount_value: 100 }),
        { as: { role: 'approver' } },
      );
      app.step(
        '325-an-approver-may-create-ninety-nine-point-nine-percent',
        create({ ...BOUNDED, discount_value: 99.9 }),
        { as: { role: 'approver' } },
      );
      app.step('326-a-support-admin-is-refused', create(BOUNDED), {
        as: { role: 'support' },
      });
      app.step('327-a-viewer-is-refused', create(BOUNDED), {
        as: { role: 'viewer' },
      });
      app.step('328-the-page-admin-role-may-create', create(BOUNDED), {
        as: { role: 'admin' },
      });
      app.step('329-the-editor-role-is-refused-by-rank', create(BOUNDED), {
        as: { role: 'editor' },
      });
      app.step(
        '330-a-custom-role-with-the-permission-is-refused-by-rank',
        create(BOUNDED),
        { as: { role: 'coupon_lead' } },
      );
      app.step(
        '331-a-custom-role-without-the-permission-is-refused',
        create(BOUNDED),
        { as: { role: 'coupon_reader' } },
      );
      app.step('332-a-thai-country-admin-is-refused', create(BOUNDED), {
        as: { scope: TH_COUNTRY },
      });
      app.step('333-a-region-without-thailand-is-refused', create(BOUNDED), {
        as: { scope: EAST_REGION },
      });
      app.step('334-claims-with-no-subject-are-refused', create(BOUNDED), {
        as: { sub: undefined },
      });
      app.step('335-a-stored-country-admin-is-refused', create(BOUNDED), {
        as: { scope: undefined, sub: hex(1) },
      });
    });

    describe('POST create: store failures and the transaction', () => {
      app.step('340-the-coupon-insert-fails', create(BOUNDED), {
        around: withInstalled(createFails(WithdrawFeeCoupon.name)),
      });
      app.step(
        '341-the-audit-insert-fails-and-the-coupon-rolls-back',
        create(BOUNDED),
        { around: withInstalled(createFails(AdminActivityEvent.name)) },
      );
      app.step(
        '342-a-killed-session-runs-the-transaction-again',
        create(BOUNDED),
        { around: withInstalled(killSessionAfterCreate) },
      );
    });

    describe('PATCH edit: the save and its audit row', () => {
      app.step(
        '400-a-superadmin-edits-the-texts-and-dates',
        edit(couponId(1).toHexString(), {
          name: '  Live ten renamed  ',
          description: '   ',
          start_at: '2099-11-02T00:00:00.000Z',
          end_at: '2100-01-31T00:00:00.000Z',
        }),
      );
      app.step(
        '401-only-an-end-date-is-checked-against-the-stored-start',
        edit(couponId(1).toHexString(), {
          end_at: '2099-11-01T00:00:00.000Z',
        }),
      );
      app.step(
        '402-only-a-start-date-moves-and-keeps-the-stored-end',
        edit(couponId(1).toHexString(), {
          start_at: '2099-11-05T00:00:00.000Z',
        }),
      );
      app.step(
        '403-a-change-to-waive-stores-a-zero-value',
        edit(couponId(1).toHexString(), { discount_mode: 'waive' }),
      );
      app.step(
        '404-a-waive-coupon-changed-to-percent-keeps-its-zero-value',
        edit(couponId(2).toHexString(), { discount_mode: 'percent' }),
      );
      app.step(
        '405-every-other-field-is-stored-as-sent',
        edit(couponId(1).toHexString(), {
          discount_value: 12,
          currency: 'USD',
          disabled: false,
          unlimited_quantity: true,
          quantity: 80,
          usage_per_user: 2,
          applies_to: ['promptpay'],
          min_withdraw_amount: 0,
        }),
      );
      app.step(
        '406-an-empty-body-saves-nothing-and-writes-an-audit-row',
        edit(couponId(1).toHexString(), {}),
      );
      app.step(
        '407-a-legacy-row-without-its-optional-fields-is-edited',
        edit(couponId(7).toHexString(), { name: 'Legacy edited' }),
      );
      app.step(
        '408-a-region-with-thailand-may-edit',
        edit(couponId(1).toHexString(), { name: 'Region edit' }),
        { as: { scope: NORTH_REGION } },
      );
    });

    describe('PATCH edit: switch off and who may edit', () => {
      app.step(
        '410-an-approver-may-switch-off-a-waive-coupon',
        edit(couponId(2).toHexString(), { disabled: true }),
        { as: { role: 'approver' } },
      );
      app.step(
        '411-an-approver-may-not-switch-on-a-waive-coupon',
        edit(couponId(2).toHexString(), { disabled: false }),
        { as: { role: 'approver' } },
      );
      app.step(
        '412-an-approver-switching-off-with-another-key-is-refused',
        edit(couponId(2).toHexString(), { disabled: true, name: 'Off' }),
        { as: { role: 'approver' } },
      );
      app.step(
        '413-a-key-sent-as-null-counts-as-sent',
        edit(couponId(2).toHexString(), { disabled: true, description: null }),
        { as: { role: 'approver' } },
      );
      app.step(
        '414-an-approver-may-edit-a-bounded-percent-coupon',
        edit(couponId(1).toHexString(), { discount_value: 15 }),
        { as: { role: 'approver' } },
      );
      app.step(
        '415-an-approver-may-not-raise-a-coupon-to-a-hundred-percent',
        edit(couponId(1).toHexString(), { discount_value: 100 }),
        { as: { role: 'approver' } },
      );
      app.step(
        '416-an-approver-may-not-make-a-coupon-unlimited',
        edit(couponId(1).toHexString(), { unlimited_quantity: true }),
        { as: { role: 'approver' } },
      );
      app.step(
        '417-an-approver-may-not-edit-a-fixed-coupon',
        edit(couponId(3).toHexString(), { name: 'Fixed renamed' }),
        { as: { role: 'approver' } },
      );
      app.step(
        '418-a-support-admin-is-refused',
        edit(couponId(1).toHexString(), { disabled: true }),
        { as: { role: 'support' } },
      );
      app.step(
        '419-a-viewer-is-refused',
        edit(couponId(1).toHexString(), { disabled: true }),
        { as: { role: 'viewer' } },
      );
      app.step(
        '420-a-thai-country-admin-is-refused',
        edit(couponId(1).toHexString(), { disabled: true }),
        { as: { scope: TH_COUNTRY } },
      );
      app.step(
        '421-a-region-without-thailand-is-refused',
        edit(couponId(1).toHexString(), { disabled: true }),
        { as: { scope: EAST_REGION } },
      );
      app.step(
        '422-claims-with-no-subject-are-refused',
        edit(couponId(1).toHexString(), { disabled: true }),
        { as: { sub: undefined } },
      );
    });

    describe('PATCH edit: refusals', () => {
      app.step(
        '430-an-id-that-is-not-an-object-id-is-refused',
        edit('not-an-id', { disabled: true }),
      );
      app.step(
        '431-an-unknown-coupon-is-answered-404',
        edit(couponId(77).toHexString(), { disabled: true }),
      );
      app.step(
        '432-start-equal-to-end-is-refused',
        edit(couponId(1).toHexString(), {
          start_at: '2099-11-20T00:00:00.000Z',
          end_at: '2099-11-20T00:00:00.000Z',
        }),
      );
      app.step(
        '433-a-percent-over-a-hundred-is-refused',
        edit(couponId(1).toHexString(), { discount_value: 101 }),
      );
      app.step(
        '434-a-limited-coupon-with-no-quantity-is-refused',
        edit(couponId(7).toHexString(), { unlimited_quantity: false }),
      );
      app.step(
        '435-a-usage-per-user-of-zero-is-refused-by-the-pipe',
        edit(couponId(1).toHexString(), { usage_per_user: 0 }),
      );
      app.step(
        '436-a-code-is-not-an-editable-field',
        edit(couponId(1).toHexString(), { code: 'RENAMED' }),
      );
    });

    describe('PATCH edit: store failures, rivals and the transaction', () => {
      app.step(
        '440-the-coupon-read-fails',
        edit(couponId(1).toHexString(), { disabled: true }),
        {
          around: withInstalled(app.failOn(WithdrawFeeCoupon, 'findById')),
        },
      );
      app.step(
        '441-the-save-fails',
        edit(couponId(1).toHexString(), { disabled: true }),
        { around: withInstalled(saveFails) },
      );
      app.step(
        '442-the-audit-insert-fails-and-the-save-rolls-back',
        edit(couponId(1).toHexString(), { disabled: true }),
        { around: withInstalled(createFails(AdminActivityEvent.name)) },
      );
      app.step(
        '443-a-rival-edit-after-the-read-runs-the-transaction-again',
        edit(couponId(1).toHexString(), { disabled: true }),
        {
          around: withInstalled(
            afterCouponRead(
              rivalCouponWrite(1, {
                $set: { name: 'Rival name', quantity_used: 4 },
              }),
            ),
          ),
        },
      );
      app.step(
        '444-a-rival-delete-after-the-read-is-answered-404',
        edit(couponId(1).toHexString(), { disabled: true }),
        { around: withInstalled(afterCouponRead(rivalCouponDelete(1))) },
      );
      app.step(
        '445-a-rival-that-makes-the-coupon-unlimited-refuses-the-approver',
        edit(couponId(1).toHexString(), { discount_value: 20 }),
        {
          as: { role: 'approver' },
          around: withInstalled(
            afterCouponRead(
              rivalCouponWrite(1, { $set: { unlimited_quantity: true } }),
            ),
          ),
        },
      );
    });
  },
);
