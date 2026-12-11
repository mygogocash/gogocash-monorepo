import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { BUILT_IN_ADMIN_ROLES } from 'src/admin/roles/built-in-admin-roles';
import { SEA_ADMIN_REGION } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import {
  bootPgAdminApp,
  describePgAdminF5Recorded,
  pgAdminRecordedHttp,
  withRefusedPgWrites,
} from '../admin-f5-pg-recording-kit';
import {
  insertPgWithdrawFeeCoupons,
  replacePgWithdrawFeeCouponSeeds,
} from '../admin-f5-withdraw-fee-coupons-pg.helpers';
import type { Row } from '../brand-grouping/testing/recorded-effects';
import { pinObjectIds } from '../brand-grouping/testing/recorded-effects';
import { asCaller } from '../brand-grouping/testing/recording-kit';
import {
  SEEDED_AT,
  fixedId,
  lowId,
  stepClock,
} from '../testing/admin-identity-recording';
import { WithdrawFeeCouponsController } from './withdraw-fee-coupons.controller';
import { WITHDRAW_FEE_COUPONS_PORT_PROVIDER } from './withdraw-fee-coupons.mongo.adapter';
import { PostgresWithdrawFeeCouponsAdapter } from './withdraw-fee-coupons.postgres.adapter';
import { WithdrawFeeCouponsService } from './withdraw-fee-coupons.service';

@Module({
  imports: [AdminScopeModule, AdminRoleModule],
  controllers: [WithdrawFeeCouponsController],
  providers: [
    WithdrawFeeCouponsService,
    WITHDRAW_FEE_COUPONS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
  ],
})
class WithdrawFeeCouponsPgRecordedModule {}

const adminId = (n: number) => fixedId(1, n);
const hex = (n: number) => adminId(n).toHexString();
const couponId = (n: number) => fixedId(8, n);
const useId = (n: number) => fixedId(9, n);
const withdrawalId = (n: number) => fixedId(10, n);
const memberId = (n: number) => fixedId(11, n);
const at = (iso: string) => new Date(iso);
const hoursAfterSeed = (hours: number) =>
  new Date(SEEDED_AT.getTime() + hours * 3_600_000);

const MONTH_START = at('2099-10-31T17:00:00.000Z');
const NEXT_MONTH_START = at('2099-11-30T17:00:00.000Z');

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
  useRow(2, {
    coupon_id: couponId(1),
    code_snapshot: 'LIVE10',
    discount_amount: 19.999,
    createdAt: MONTH_START,
  }),
  useRow(3, {
    coupon_id: couponId(1),
    code_snapshot: 'LIVE10',
    discount_amount: 5,
    createdAt: new Date(MONTH_START.getTime() - 1),
  }),
  useRow(4, {
    coupon_id: couponId(2),
    code_snapshot: 'WAIVEALL',
    discount_amount: 30,
  }),
  useRow(5, {
    coupon_id: couponId(2),
    code_snapshot: 'WAIVEALL',
    discount_amount: 30,
  }),
  useRow(6, {
    coupon_id: couponId(3),
    code_snapshot: 'FIXED25',
    discount_amount: '25',
  }),
  useRow(7, {
    coupon_id: couponId(4),
    code_snapshot: 'ENDED5',
    discount_amount: 2.5,
    createdAt: NEXT_MONTH_START,
  }),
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
  withdrawalRow(6),
  withdrawalRow(7),
  without(withdrawalRow(8), 'currency'),
  withdrawalRow(9),
  withdrawalRow(10),
  withdrawalRow(11),
];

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

type AdapterMethod =
  | 'listNewestFirst'
  | 'count'
  | 'findStatusRows'
  | 'findUses'
  | 'findWithdrawalCurrencies'
  | 'insertCoupon'
  | 'editCoupon';

type Opts = {
  as?: Row;
  coupons?: Row[];
  uses?: Row[];
  fail?:
    | { kind: 'adapter'; method: AdapterMethod }
    | { kind: 'region' }
    | { kind: 'activity' }
    | { kind: 'retryInsert' };
  rival?:
    | { kind: 'takeCode'; code: string }
    | { kind: 'editRetry'; id: number; name: string; quantity_used: number }
    | { kind: 'delete'; id: number }
    | { kind: 'makeUnlimited'; id: number };
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const STEPS: Step[] = [
  ['100-head-office-lists-every-coupon-newest-first', list()],
  ['101-page-two-of-three', list('?page=2&limit=3')],
  ['102-a-page-past-the-end-is-empty', list('?page=9&limit=3')],
  ['103-a-page-of-zero-reads-page-one', list('?page=0&limit=2')],
  ['104-a-negative-page-reads-page-one', list('?page=-2&limit=2')],
  ['105-a-limit-of-zero-falls-back-to-twenty', list('?limit=0')],
  ['106-a-negative-limit-is-raised-to-one', list('?limit=-4')],
  ['107-a-limit-over-a-hundred-is-capped', list('?limit=101')],
  [
    '108-a-limit-that-is-not-a-number-falls-back-to-twenty',
    list('?limit=many'),
  ],
  [
    '109-a-fractional-page-and-limit-skip-by-their-product',
    list('?page=1.5&limit=2.5'),
  ],
  ['110-a-search-matches-a-code-in-any-case', list('?search=live')],
  ['111-a-search-matches-a-name-in-any-case', list('?search=SWITCHED')],
  ['112-a-search-escapes-its-dot-and-brackets', list('?search=%28a.b%29')],
  ['113-a-search-is-trimmed', list('?search=%20%20waive%20%20&limit=5')],
  ['114-a-search-of-spaces-lists-every-coupon', list('?search=%20')],
  [
    '115-a-search-is-cut-at-a-hundred-characters',
    list(`?search=fixed${'x'.repeat(95)}yyyy`),
  ],
  ['116-a-search-that-matches-nothing', list('?search=nothing')],
  ['117-no-coupons-is-an-empty-list', list(), { coupons: [] }],
  [
    '120-a-thai-country-admin-reads-the-list',
    list(),
    { as: { scope: TH_COUNTRY, role: 'viewer' } },
  ],
  [
    '121-a-country-admin-without-thailand-is-refused',
    list(),
    { as: { scope: VN_COUNTRY, role: 'viewer' } },
  ],
  [
    '122-a-region-with-thailand-reads-the-list',
    list(),
    { as: { scope: NORTH_REGION, role: 'viewer' } },
  ],
  [
    '123-a-region-without-thailand-is-refused',
    list(),
    { as: { scope: EAST_REGION, role: 'viewer' } },
  ],
  [
    '124-claims-with-no-scope-read-the-stored-admin',
    list('?limit=2'),
    { as: { scope: undefined } },
  ],
  [
    '125-a-stored-admin-without-thailand-is-refused',
    list('?limit=2'),
    { as: { scope: undefined, sub: hex(3) } },
  ],
  [
    '126-an-unknown-stored-admin-reads-as-head-office',
    list('?limit=2'),
    { as: { scope: undefined, sub: lowId(1).toHexString() } },
  ],
  [
    '127-claims-with-no-subject-are-refused',
    list(),
    { as: { sub: undefined } },
  ],
  [
    '128-the-coupon-read-fails',
    list(),
    { fail: { kind: 'adapter', method: 'listNewestFirst' } },
  ],
  [
    '129-the-region-read-fails',
    list(),
    { as: { scope: NORTH_REGION }, fail: { kind: 'region' } },
  ],
  [
    '130-a-custom-role-with-no-rank-is-refused-on-a-viewer-route',
    list(),
    { as: { role: 'coupon_lead' } },
  ],

  ['200-head-office-reads-every-frame', summary()],
  ['201-a-search-narrows-the-frames', summary('?search=live')],
  ['202-paging-is-ignored', summary('?page=2&limit=1&search=%20waive')],
  ['203-a-search-escapes-its-dot', summary('?search=a.b')],
  ['204-no-coupons-skips-the-use-reads', summary(), { coupons: [] }],
  ['205-no-uses-skips-the-withdrawal-read', summary(), { uses: [] }],
  ['206-every-withdrawal-readable-logs-no-warning', summary('?search=live')],
  [
    '207-a-coupon-ending-at-this-instant-is-still-live',
    summary('?search=ended'),
    {
      coupons: COUPONS.map((row) =>
        row.code === 'ENDED5'
          ? { ...row, end_at: stepClock('207-a-coupon-ending-at-this-instant') }
          : row,
      ),
    },
  ],
  [
    '208-a-coupon-starting-at-this-instant-is-live',
    summary('?search=soon'),
    {
      coupons: COUPONS.map((row) =>
        row.code === 'SOON15'
          ? { ...row, start_at: stepClock('208-a-coupon-starting-at-this') }
          : row,
      ),
    },
  ],
  [
    '209-a-coupon-with-uses-left-is-live-and-one-used-up-is-not',
    summary('?search=fixed'),
    {
      coupons: [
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
    },
  ],
  [
    '210-a-thai-country-admin-reads-the-frames',
    summary(),
    { as: { scope: TH_COUNTRY, role: 'viewer' } },
  ],
  [
    '211-a-country-admin-without-thailand-is-refused',
    summary(),
    { as: { scope: VN_COUNTRY, role: 'viewer' } },
  ],
  [
    '212-a-region-without-thailand-is-refused',
    summary(),
    { as: { scope: EAST_REGION, role: 'viewer' } },
  ],
  [
    '213-claims-with-no-subject-are-refused',
    summary(),
    { as: { sub: undefined } },
  ],
  [
    '214-the-coupon-read-fails',
    summary(),
    { fail: { kind: 'adapter', method: 'findStatusRows' } },
  ],
  [
    '215-the-use-read-fails',
    summary(),
    { fail: { kind: 'adapter', method: 'findUses' } },
  ],
  [
    '216-the-withdrawal-read-fails',
    summary(),
    { fail: { kind: 'adapter', method: 'findWithdrawalCurrencies' } },
  ],

  [
    '300-a-superadmin-creates-an-unlimited-waive-coupon',
    create({
      code: 'freefee',
      name: '  Free fee  ',
      description: '  Every bank fee waived  ',
      discount_mode: 'waive',
      start_at: '2099-11-20T00:00:00.000Z',
      end_at: '2099-12-20T00:00:00.000Z',
    }),
  ],
  [
    '301-an-approver-creates-a-bounded-percent-coupon',
    create(BOUNDED),
    { as: { role: 'approver' } },
  ],
  [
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
  ],
  [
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
  ],
  [
    '304-an-unlimited-coupon-drops-a-sent-quantity',
    create({
      ...BOUNDED,
      code: 'UNLIMQTY',
      unlimited_quantity: true,
      quantity: 9,
    }),
  ],
  [
    '305-an-actor-with-no-username-is-labelled-by-email',
    create(BOUNDED),
    { as: { username: undefined } },
  ],
  [
    '306-an-actor-with-no-name-or-email-is-labelled-by-id',
    create(BOUNDED),
    { as: { username: '  ', email: undefined } },
  ],
  [
    '307-a-region-with-thailand-may-create',
    create(BOUNDED),
    { as: { scope: NORTH_REGION } },
  ],
  [
    '310-a-stored-code-is-answered-409-and-rolls-back',
    create({ ...BOUNDED, code: 'live10' }),
  ],
  [
    '311-a-rival-that-takes-the-code-first-is-answered-409',
    create(BOUNDED),
    { rival: { kind: 'takeCode', code: 'NEWTEN' } },
  ],
  [
    '312-start-equal-to-end-is-refused',
    create({ ...BOUNDED, end_at: BOUNDED.start_at }),
  ],
  [
    '313-start-after-end-is-refused',
    create({ ...BOUNDED, start_at: '2099-12-21T00:00:00.000Z' }),
  ],
  [
    '314-a-percent-coupon-with-no-value-is-refused',
    create(without(BOUNDED, 'discount_value')),
  ],
  [
    '315-a-percent-over-a-hundred-is-refused',
    create({ ...BOUNDED, discount_value: 100.5 }),
  ],
  [
    '316-a-limited-coupon-with-no-quantity-is-refused',
    create(without(BOUNDED, 'quantity')),
  ],
  [
    '317-a-code-that-is-not-alphanumeric-is-refused-by-the-pipe',
    create({ ...BOUNDED, code: 'NEW-10' }),
  ],
  [
    '318-an-unknown-field-is-refused-by-the-pipe',
    create({ ...BOUNDED, quantity_used: 5 }),
  ],
  [
    '319-a-usage-per-user-over-a-thousand-is-refused-by-the-pipe',
    create({ ...BOUNDED, usage_per_user: 1001 }),
  ],
  [
    '320-an-approver-may-not-create-an-unlimited-coupon',
    create({ ...BOUNDED, unlimited_quantity: true }),
    { as: { role: 'approver' } },
  ],
  [
    '321-an-approver-may-not-create-a-coupon-unlimited-by-default',
    create(without(BOUNDED, 'unlimited_quantity', 'quantity')),
    { as: { role: 'approver' } },
  ],
  [
    '322-an-approver-may-not-create-a-waive-coupon',
    create({ ...BOUNDED, discount_mode: 'waive' }),
    { as: { role: 'approver' } },
  ],
  [
    '323-an-approver-may-not-create-a-fixed-coupon',
    create({ ...BOUNDED, discount_mode: 'fixed', discount_value: 1 }),
    { as: { role: 'approver' } },
  ],
  [
    '324-an-approver-may-not-create-a-hundred-percent-coupon',
    create({ ...BOUNDED, discount_value: 100 }),
    { as: { role: 'approver' } },
  ],
  [
    '325-an-approver-may-create-ninety-nine-point-nine-percent',
    create({ ...BOUNDED, discount_value: 99.9 }),
    { as: { role: 'approver' } },
  ],
  [
    '326-a-support-admin-is-refused',
    create(BOUNDED),
    { as: { role: 'support' } },
  ],
  ['327-a-viewer-is-refused', create(BOUNDED), { as: { role: 'viewer' } }],
  [
    '328-the-page-admin-role-may-create',
    create(BOUNDED),
    { as: { role: 'admin' } },
  ],
  [
    '329-the-editor-role-is-refused-by-rank',
    create(BOUNDED),
    { as: { role: 'editor' } },
  ],
  [
    '330-a-custom-role-with-the-permission-is-refused-by-rank',
    create(BOUNDED),
    { as: { role: 'coupon_lead' } },
  ],
  [
    '331-a-custom-role-without-the-permission-is-refused',
    create(BOUNDED),
    { as: { role: 'coupon_reader' } },
  ],
  [
    '332-a-thai-country-admin-is-refused',
    create(BOUNDED),
    { as: { scope: TH_COUNTRY } },
  ],
  [
    '333-a-region-without-thailand-is-refused',
    create(BOUNDED),
    { as: { scope: EAST_REGION } },
  ],
  [
    '334-claims-with-no-subject-are-refused',
    create(BOUNDED),
    { as: { sub: undefined } },
  ],
  [
    '335-a-stored-country-admin-is-refused',
    create(BOUNDED),
    { as: { scope: undefined, sub: hex(1) } },
  ],
  [
    '340-the-coupon-insert-fails',
    create(BOUNDED),
    { fail: { kind: 'adapter', method: 'insertCoupon' } },
  ],
  [
    '341-the-audit-insert-fails-and-the-coupon-rolls-back',
    create(BOUNDED),
    { fail: { kind: 'activity' } },
  ],
  [
    '342-a-killed-session-runs-the-transaction-again',
    create(BOUNDED),
    { fail: { kind: 'retryInsert' } },
  ],

  [
    '400-a-superadmin-edits-the-texts-and-dates',
    edit(couponId(1).toHexString(), {
      name: '  Live ten renamed  ',
      description: '   ',
      start_at: '2099-11-02T00:00:00.000Z',
      end_at: '2100-01-31T00:00:00.000Z',
    }),
  ],
  [
    '401-only-an-end-date-is-checked-against-the-stored-start',
    edit(couponId(1).toHexString(), { end_at: '2099-11-01T00:00:00.000Z' }),
  ],
  [
    '402-only-a-start-date-moves-and-keeps-the-stored-end',
    edit(couponId(1).toHexString(), { start_at: '2099-11-05T00:00:00.000Z' }),
  ],
  [
    '403-a-change-to-waive-stores-a-zero-value',
    edit(couponId(1).toHexString(), { discount_mode: 'waive' }),
  ],
  [
    '404-a-waive-coupon-changed-to-percent-keeps-its-zero-value',
    edit(couponId(2).toHexString(), { discount_mode: 'percent' }),
  ],
  [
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
  ],
  [
    '406-an-empty-body-saves-nothing-and-writes-an-audit-row',
    edit(couponId(1).toHexString(), {}),
  ],
  [
    '407-a-legacy-row-without-its-optional-fields-is-edited',
    edit(couponId(7).toHexString(), { name: 'Legacy edited' }),
  ],
  [
    '408-a-region-with-thailand-may-edit',
    edit(couponId(1).toHexString(), { name: 'Region edit' }),
    { as: { scope: NORTH_REGION } },
  ],
  [
    '410-an-approver-may-switch-off-a-waive-coupon',
    edit(couponId(2).toHexString(), { disabled: true }),
    { as: { role: 'approver' } },
  ],
  [
    '411-an-approver-may-not-switch-on-a-waive-coupon',
    edit(couponId(2).toHexString(), { disabled: false }),
    { as: { role: 'approver' } },
  ],
  [
    '412-an-approver-switching-off-with-another-key-is-refused',
    edit(couponId(2).toHexString(), { disabled: true, name: 'Off' }),
    { as: { role: 'approver' } },
  ],
  [
    '413-a-key-sent-as-null-counts-as-sent',
    edit(couponId(2).toHexString(), { disabled: true, description: null }),
    { as: { role: 'approver' } },
  ],
  [
    '414-an-approver-may-edit-a-bounded-percent-coupon',
    edit(couponId(1).toHexString(), { discount_value: 15 }),
    { as: { role: 'approver' } },
  ],
  [
    '415-an-approver-may-not-raise-a-coupon-to-a-hundred-percent',
    edit(couponId(1).toHexString(), { discount_value: 100 }),
    { as: { role: 'approver' } },
  ],
  [
    '416-an-approver-may-not-make-a-coupon-unlimited',
    edit(couponId(1).toHexString(), { unlimited_quantity: true }),
    { as: { role: 'approver' } },
  ],
  [
    '417-an-approver-may-not-edit-a-fixed-coupon',
    edit(couponId(3).toHexString(), { name: 'Fixed renamed' }),
    { as: { role: 'approver' } },
  ],
  [
    '418-a-support-admin-is-refused',
    edit(couponId(1).toHexString(), { disabled: true }),
    { as: { role: 'support' } },
  ],
  [
    '419-a-viewer-is-refused',
    edit(couponId(1).toHexString(), { disabled: true }),
    { as: { role: 'viewer' } },
  ],
  [
    '420-a-thai-country-admin-is-refused',
    edit(couponId(1).toHexString(), { disabled: true }),
    { as: { scope: TH_COUNTRY } },
  ],
  [
    '421-a-region-without-thailand-is-refused',
    edit(couponId(1).toHexString(), { disabled: true }),
    { as: { scope: EAST_REGION } },
  ],
  [
    '422-claims-with-no-subject-are-refused',
    edit(couponId(1).toHexString(), { disabled: true }),
    { as: { sub: undefined } },
  ],
  [
    '430-an-id-that-is-not-an-object-id-is-refused',
    edit('not-an-id', { disabled: true }),
  ],
  [
    '431-an-unknown-coupon-is-answered-404',
    edit(couponId(77).toHexString(), { disabled: true }),
  ],
  [
    '432-start-equal-to-end-is-refused',
    edit(couponId(1).toHexString(), {
      start_at: '2099-11-20T00:00:00.000Z',
      end_at: '2099-11-20T00:00:00.000Z',
    }),
  ],
  [
    '433-a-percent-over-a-hundred-is-refused',
    edit(couponId(1).toHexString(), { discount_value: 101 }),
  ],
  [
    '434-a-limited-coupon-with-no-quantity-is-refused',
    edit(couponId(7).toHexString(), { unlimited_quantity: false }),
  ],
  [
    '435-a-usage-per-user-of-zero-is-refused-by-the-pipe',
    edit(couponId(1).toHexString(), { usage_per_user: 0 }),
  ],
  [
    '436-a-code-is-not-an-editable-field',
    edit(couponId(1).toHexString(), { code: 'RENAMED' }),
  ],
  [
    '440-the-coupon-read-fails',
    edit(couponId(1).toHexString(), { disabled: true }),
    { fail: { kind: 'adapter', method: 'editCoupon' } },
  ],
  [
    '441-the-save-fails',
    edit(couponId(1).toHexString(), { disabled: true }),
    { fail: { kind: 'adapter', method: 'editCoupon' } },
  ],
  [
    '442-the-audit-insert-fails-and-the-save-rolls-back',
    edit(couponId(1).toHexString(), { disabled: true }),
    { fail: { kind: 'activity' } },
  ],
  [
    '443-a-rival-edit-after-the-read-runs-the-transaction-again',
    edit(couponId(1).toHexString(), { disabled: true }),
    {
      rival: { kind: 'editRetry', id: 1, name: 'Rival name', quantity_used: 4 },
    },
  ],
  [
    '444-a-rival-delete-after-the-read-is-answered-404',
    edit(couponId(1).toHexString(), { disabled: true }),
    { rival: { kind: 'delete', id: 1 } },
  ],
  [
    '445-a-rival-that-makes-the-coupon-unlimited-refuses-the-approver',
    edit(couponId(1).toHexString(), { discount_value: 20 }),
    { as: { role: 'approver' }, rival: { kind: 'makeUnlimited', id: 1 } },
  ],
];

describePgAdminF5Recorded(
  'admin withdraw fee coupons, PG19 recorded parity (#6405 Part Q1a)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let scopePort: AdminScopePort;
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    beforeAll(async () => {
      const booted = await bootPgAdminApp({
        modules: [WithdrawFeeCouponsPgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        schema,
      });
      closeApp = booted.close;
      pool = booted.pool;
      scopePort = booted.app.get(AdminScopePort);
      const runner = pgAdminRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(
          __dirname,
          '../../test-support/recorded/admin-withdraw-fee-coupons',
        ),
        { pool: () => pool, schema },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(
            unreplayed(),
            'admin-withdraw-fee-coupons',
            undefined,
          );
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      pinObjectIds([1, 3, 10, 1, 3]);
      const now = stepClock(name);
      jest.useFakeTimers({
        now,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });

      await replacePgWithdrawFeeCouponSeeds(pool, schema, {
        coupons: opts.coupons ?? COUPONS,
        uses: opts.uses ?? USES,
        withdrawals: WITHDRAWALS,
        admins: ADMINS,
        regions: REGIONS,
        roles: ROLES,
      });

      const spies: jest.SpyInstance[] = [];
      const proto =
        PostgresWithdrawFeeCouponsAdapter.prototype as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;

      if (opts.fail?.kind === 'adapter') {
        spies.push(
          jest
            .spyOn(proto, opts.fail.method)
            .mockRejectedValueOnce(new Error('pg down')),
        );
      } else if (opts.fail?.kind === 'region') {
        spies.push(
          jest
            .spyOn(scopePort, 'listRegions')
            .mockRejectedValueOnce(new Error('pg down')),
        );
      } else if (opts.fail?.kind === 'retryInsert') {
        const orig = proto.insertCoupon;
        let armed = true;
        spies.push(
          jest.spyOn(proto, 'insertCoupon').mockImplementation(async function (
            this: unknown,
            ...args: unknown[]
          ) {
            const out = await orig.apply(this, args);
            if (armed) {
              armed = false;
              new Types.ObjectId();
              throw Object.assign(new Error('serialization failure'), {
                code: '40001',
              });
            }
            return out;
          }),
        );
      }

      if (opts.rival?.kind === 'takeCode') {
        const orig = proto.insertCoupon;
        const code = opts.rival.code;
        let armed = true;
        spies.push(
          jest.spyOn(proto, 'insertCoupon').mockImplementation(async function (
            this: unknown,
            ...args: unknown[]
          ) {
            if (armed) {
              armed = false;
              await insertPgWithdrawFeeCoupons(pool, schema, [
                couponRow(30, {
                  code,
                  name: 'Rival coupon',
                  createdAt: hoursAfterSeed(30),
                  updatedAt: hoursAfterSeed(30),
                }),
              ]);
            }
            return orig.apply(this, args);
          }),
        );
      } else if (opts.rival) {
        const orig = proto.editCoupon;
        const rival = opts.rival;
        let armed = true;
        spies.push(
          jest.spyOn(proto, 'editCoupon').mockImplementation(async function (
            this: unknown,
            ...args: unknown[]
          ) {
            if (armed) {
              armed = false;
              const targetId = couponId(rival.id).toHexString();
              if (rival.kind === 'editRetry') {
                await pool.query(
                  `UPDATE "${schema}".withdraw_fee_coupons SET name = $2, quantity_used = $3 WHERE id = $1`,
                  [targetId, rival.name, rival.quantity_used],
                );
                throw Object.assign(new Error('serialization failure'), {
                  code: '40001',
                });
              }
              if (rival.kind === 'delete') {
                await pool.query(
                  `DELETE FROM "${schema}".withdraw_fee_coupons WHERE id = $1`,
                  [targetId],
                );
              }
              if (rival.kind === 'makeUnlimited') {
                await pool.query(
                  `UPDATE "${schema}".withdraw_fee_coupons SET unlimited_quantity = true WHERE id = $1`,
                  [targetId],
                );
              }
            }
            return orig.apply(this, args);
          }),
        );
      }

      try {
        await asCaller(caller, opts.as ?? {}, () =>
          opts.fail?.kind === 'activity'
            ? withRefusedPgWrites(
                pool,
                schema,
                'admin_activity_events',
                null,
                () => replay(name, req),
              )
            : replay(name, req),
        );
      } finally {
        for (const spy of spies) spy.mockRestore();
        jest.useRealTimers();
      }
    });
  },
);
