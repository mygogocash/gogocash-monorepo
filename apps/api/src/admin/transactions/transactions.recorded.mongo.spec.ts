import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import {
  RECORDING_ADMIN,
  pinObjectIds,
  rowChanges,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  rejectCalls,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { rejectAtExec, withEnv } from '../gogopass/testing/recorded-reads';
import {
  STEP_CLOCK,
  beforeExec,
  newRowsVia,
  replaceRows,
  warmPool,
  wireCommands,
  type Row,
} from '../money-operations/testing/recording-effects';
import {
  ACCOUNTS,
  CONVERSIONS,
  USERS,
  WITHDRAWALS,
  conversion,
  member,
  withdrawal,
} from './testing/recorded-transaction-rows';
import { TransactionsController } from './transactions.controller';
import { TRANSACTIONS_PORT_PROVIDER } from './transactions.mongo.adapter';
import { TransactionsService } from './transactions.service';

/**
 * #6405 Part 1: what the four `admin/transactions` routes answer, which
 * driver commands they send, which rows they change and which Platform
 * activity rows they write, recorded on today's code before the folder moves
 * behind the data-access layer (Part 2).
 *
 * The folder has no module of its own (`admin.module.ts` lists its controller
 * and service), so `TransactionsRecordedModule` wires what production wires:
 * the controller, the service and its three models, the real `UserDataModule`
 * (the member search reads `users` through the `UserReadPort`), the activity
 * service and the admin scope. `AuthAdminGuard` is replaced; the real
 * `RolesGuard` runs. Nothing is stood in.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte
 * for byte); every driver command on `conversions`, `withdraws`,
 * `usermycashbacks`, `users` and `admin_activity_events`, whole, the reads a
 * route starts together in sorted order; every row change of the first four
 * (read through a second connection); the new rows of
 * `admin_activity_events`; and every log line.
 *
 * NOT RECORDED HERE: `transaction-flag-market-backfill.ts`. No route calls
 * it (an operator script does).
 */
@Module({
  imports: [
    AdminScopeModule,
    UserDataModule,
    MongooseModule.forFeature([
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
    ]),
  ],
  controllers: [TransactionsController],
  // #6405 Part 2: the service reads and writes through TransactionsPort, as
  // AdminModule wires it.
  providers: [
    TransactionsService,
    TRANSACTIONS_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class TransactionsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const BASE = '/admin/transactions';
const query = (params: Record<string, string | string[]>) => {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    for (const one of Array.isArray(value) ? value : [value]) {
      parts.push(`${key}=${encodeURIComponent(one)}`);
    }
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
};
const list = (
  params: Record<string, string | string[]> = {},
): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}${query(params)}`,
});
const file = (
  params: Record<string, string | string[]> = {},
): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}/export${query(params)}`,
});
const open = (id: string): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}/${id}`,
});
const flag = (id: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path: `${BASE}/${id}/flag`,
  body,
});
const NOTE = 'Synthetic reason the admin typed';
const flagOn = (id: string, type = 'conversion') =>
  flag(id, { type, flagged: true, reason: NOTE });
const flagOff = (id: string, type = 'conversion') =>
  flag(id, { type, flagged: false, reason: NOTE });

const c = (n: number) => conversion(n).toHexString();
const w = (n: number) => withdrawal(n).toHexString();
const m = (n: number) => member(n).toHexString();

const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});
const REGION = (...ids: string[]): Row => ({
  scope: { kind: 'region', regionIds: ids },
});
const CUSTOM = (...permissions: string[]): Row => ({
  role: 'custom-role-recorded',
  permissions,
});
const SWITCH = 'SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED';
const ON = { [SWITCH]: '1' };
const FREEZE = 'MAINTENANCE_WRITES_FROZEN_ENABLED';

type SeedName = 'conversions' | 'withdrawals' | 'accounts' | 'users';
const SEEDS: Record<SeedName, { model: string; rows: Row[] }> = {
  conversions: { model: Conversion.name, rows: CONVERSIONS },
  withdrawals: { model: Withdraw.name, rows: WITHDRAWALS },
  accounts: { model: UserMyCashback.name, rows: ACCOUNTS },
  users: { model: User.name, rows: USERS },
};

type Fail = {
  model: string;
  method: string;
  calls: number[];
  how?: 'exec' | 'reject';
};
/** What another writer does to one row at the seam, through `side`. */
type Rival = { model: string; id: string; act: 'system-flags' | 'removes' };
type Opts = {
  as?: Row;
  env?: Record<string, string | undefined>;
  /** Rows a step adds to the seed; `now` is the step's own clock. */
  extra?: (now: Date) => Partial<Record<SeedName, Row[]>>;
  fail?: Fail;
  /** Runs right before the nth write of `model`. */
  seam?: { model: string; method: string; nth: number; rival: Rival };
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const read = (model: string, method: string, ...calls: number[]): Opts => ({
  fail: { model, method, calls },
});
const logWriteFails: Fail = {
  model: AdminActivityEvent.name,
  method: 'create',
  calls: [1],
  how: 'reject',
};

/** A conversion and a withdrawal dated `at`. */
const dated = (n: number, at: Date) => ({
  conversions: [
    {
      _id: conversion(n),
      conversion_id: 6405100 + n,
      source: 'involve',
      offer_name: `Synthetic Shop ${n}`,
      payout: 1,
      currency: 'THB',
      conversion_status: 'approved',
      datetime_conversion: at,
      market: 'TH',
    },
  ],
  withdrawals: [
    {
      _id: withdrawal(n),
      user_id: member(3),
      amount_total: 1,
      currency: 'THB',
      status: 'pending',
      market: 'TH',
      createdAt: at,
      updatedAt: at,
    },
  ],
});

const LIST_STEPS: Step[] = [
  [
    '01-viewer-lists-both-kinds-newest-first',
    list(),
    { as: { role: 'viewer' } },
  ],
  ['02-second-page-holds-the-rest', list({ page: '2' })],
  ['03-page-past-the-last-is-empty-and-keeps-the-count', list({ page: '3' })],
  ['04-limit-of-1-shows-the-newest-row', list({ limit: '1' })],
  ['05-limit-over-100-is-cut-to-100', list({ limit: '101' })],
  ['06-limit-of-0-reads-as-20', list({ limit: '0' })],
  ['07-limit-below-0-reads-as-1', list({ limit: '-5' })],
  ['08-page-of-0-reads-as-the-first', list({ page: '0', limit: '3' })],
  ['09-type-conversion-lists-conversions-only', list({ type: 'conversion' })],
  ['10-type-withdrawal-lists-withdrawals-only', list({ type: 'withdrawal' })],
  [
    '11-status-approved-lists-paid-and-its-odd-spellings-too',
    list({ status: 'approved' }),
  ],
  [
    '12-status-pending-lists-pending-rows-of-both-kinds',
    list({ status: 'pending' }),
  ],
  [
    '13-status-rejected-lists-rejected-rows-of-both-kinds',
    list({ status: 'rejected' }),
  ],
  [
    '14-status-paid-reads-approved-conversions-and-paid-withdrawals',
    list({ status: 'paid' }),
  ],
  [
    '15-status-in-capitals-finds-conversions-and-no-withdrawal',
    list({ status: 'APPROVED' }),
  ],
  ['16-status-no-row-holds-lists-nothing', list({ status: 'completed' })],
  [
    '17-range-of-7-days-keeps-the-first-instant-and-drops-the-one-before',
    list({ range: '7d', limit: '100' }),
  ],
  [
    '18-range-of-30-days-keeps-the-first-instant-and-drops-the-one-before',
    list({ range: '30d', limit: '100' }),
  ],
  [
    '19-range-of-90-days-keeps-the-first-instant-and-drops-the-one-before',
    list({ range: '90d', limit: '100' }),
  ],
  [
    '20-range-keeps-a-row-dated-now-and-drops-one-a-millisecond-later',
    list({ range: '7d', limit: '4' }),
    {
      extra: (now) => {
        const at = dated(90, now);
        const later = dated(91, new Date(now.getTime() + 1));
        return {
          conversions: [...at.conversions, ...later.conversions],
          withdrawals: [...at.withdrawals, ...later.withdrawals],
        };
      },
    },
  ],
  [
    '21-flagged-lists-the-flagged-rows-of-both-kinds-with-who-set-each-flag',
    list({ flagged: 'true' }),
  ],
  [
    '22-type-status-range-and-flagged-narrow-together',
    list({
      type: 'conversion',
      status: 'rejected',
      range: '7d',
      flagged: 'true',
    }),
  ],
  [
    '23-search-finds-a-shop-by-part-of-its-name-in-any-case',
    list({ search: 'SHOP 4' }),
  ],
  ['24-search-reads-a-pattern-character-as-text', list({ search: 'Shop (21' })],
  [
    '25-search-finds-a-guest-row-by-part-of-its-sub',
    list({ search: 'guest-click' }),
  ],
  [
    '26-search-by-part-of-a-member-id-finds-no-row',
    list({ search: m(5).slice(0, 18) }),
  ],
  [
    '27-search-by-the-stored-prefix-and-part-of-a-member-id-finds-no-row',
    list({ search: `user_id:${m(5).slice(0, 18)}` }),
  ],
  [
    '28-whole-member-id-finds-the-member-rows-of-both-kinds-and-is-logged',
    list({ search: m(1) }),
  ],
  [
    '28b-whole-member-id-finds-a-legacy-sub-that-holds-it-in-capitals',
    list({ search: m(11) }),
  ],
  [
    '29-whole-member-id-in-its-stored-form-is-logged-the-same-way',
    list({ search: `user_id:${m(1)}` }),
  ],
  [
    '30-whole-member-id-in-capitals-with-spaces-is-read-as-the-id',
    list({ search: `  ${m(11).toUpperCase()}  ` }),
  ],
  [
    '31-whole-member-id-no-row-names-lists-nothing-and-is-still-logged',
    list({ search: m(8) }),
  ],
  [
    '32-search-by-part-of-a-buyer-phone-is-logged-with-the-account-and-its-member',
    list({ search: '0800000007' }),
  ],
  [
    '33-search-by-the-phone-prefix-alone-finds-buyers-rows-and-names-no-one',
    list({ search: 'tmn.' }),
  ],
  [
    '34-search-by-a-buyer-phone-names-the-claimed-member-then-the-account',
    list({ search: 'TMN.0800000008' }),
  ],
  [
    '35-search-by-a-buyer-phone-with-no-stored-account-is-logged-naming-no-one',
    list({ search: '0800000009' }),
  ],
  [
    '36-search-by-a-buyer-phone-finds-an-account-stored-in-capitals',
    list({ search: '0800000022' }),
  ],
  [
    '37-search-by-part-of-an-account-name-is-logged-with-the-withdrawal-member',
    list({ search: 'account one' }),
  ],
  [
    '38-search-by-a-bank-name-alone-is-not-logged',
    list({ search: 'Bank Eight' }),
  ],
  [
    '39-search-that-finds-rows-of-both-kinds-names-only-the-people-of-its-page',
    list({ search: 'Synthetic', limit: '5' }),
  ],
  [
    '39b-phone-search-that-finds-four-buyers-names-only-the-buyer-of-its-page',
    list({ search: '0800000', type: 'conversion', limit: '1' }),
  ],
  [
    '39c-page-two-of-a-search-whose-buyer-row-is-on-page-one-is-not-logged',
    list({ search: '7', type: 'conversion', page: '2', limit: '1' }),
  ],
  [
    '39d-page-three-of-a-search-whose-account-names-are-on-other-pages-is-not-logged',
    list({ search: 'Synthetic', type: 'withdrawal', page: '3', limit: '1' }),
  ],
  [
    '40-page-past-the-last-of-a-phone-search-is-logged-naming-no-one',
    list({ search: '0800000007', page: '2' }),
  ],
  [
    '41-page-past-the-last-of-a-shop-search-is-not-logged',
    list({ search: 'Shop 4', page: '2' }),
  ],
  [
    '42-page-past-the-last-of-an-account-name-search-is-logged',
    list({ search: 'account one', page: '2', type: 'withdrawal' }),
  ],
  [
    '43-phone-search-among-withdrawals-only-reads-no-conversion',
    list({ search: '0800000007', type: 'withdrawal' }),
  ],
  [
    '44-page-past-the-last-of-a-phone-search-under-its-rows-status-is-logged',
    list({ search: '0800000007', page: '2', status: 'approved' }),
  ],
  [
    '44b-phone-search-under-a-status-no-buyers-row-has-finds-nothing-and-is-not-logged',
    list({ search: '0800000007', page: '2', status: 'rejected' }),
  ],
  [
    '45-search-of-one-letter-of-the-phone-prefix-names-no-buyer-on-its-page',
    list({ search: 'n', type: 'conversion', limit: '7' }),
  ],
  [
    '45b-search-of-one-letter-names-the-withdrawal-member-of-its-page',
    list({ search: 'n', limit: '3' }),
  ],
  ['46-search-of-three-spaces-is-read-as-text', list({ search: '   ' })],
  [
    '47-page-past-the-last-of-a-prefix-search-reads-no-conversion-for-the-count',
    list({ search: 'tmn.', page: '2', type: 'conversion' }),
  ],
  [
    '48-conversion-with-no-date-no-amount-and-no-currency-is-listed-by-rule',
    list({ search: 'Synthetic Bare Row', type: 'conversion' }),
    {
      extra: () => ({
        conversions: [
          {
            _id: conversion(92),
            conversion_id: 6405192,
            source: 'involve',
            offer_name: 'Synthetic Bare Row',
            market: 'TH',
          },
        ],
      }),
    },
  ],
  [
    '49-withdrawal-with-no-amount-no-status-and-no-member-is-listed-by-rule',
    list({ search: 'Synthetic Bare Bank', type: 'withdrawal' }),
    {
      extra: () => ({
        withdrawals: [
          {
            _id: withdrawal(92),
            bank_name: 'Synthetic Bare Bank',
            market: 'TH',
            createdAt: new Date('2099-09-01T03:00:00.000Z'),
          },
        ],
      }),
    },
  ],
];

const SCOPE_STEPS: Step[] = [
  [
    '50-country-team-lists-its-market-and-the-rows-with-no-market',
    list({ limit: '100' }),
    { as: COUNTRY('TH') },
  ],
  [
    '51-country-team-of-another-market-lists-only-its-own-rows',
    list(),
    { as: COUNTRY('VN') },
  ],
  [
    '52-country-team-with-no-country-lists-nothing-and-reads-nothing',
    list(),
    { as: COUNTRY() },
  ],
  [
    '53-region-team-lists-the-markets-of-its-region',
    list({ limit: '100' }),
    { as: REGION('sea') },
  ],
  [
    '54-country-team-searching-a-member-of-another-market-finds-no-row-and-is-logged',
    list({ search: m(4) }),
    { as: COUNTRY('TH') },
  ],
  [
    '55-country-team-with-no-country-past-the-last-page-of-a-phone-search-checks-nothing',
    list({ search: '0800000007', page: '2' }),
    { as: COUNTRY() },
  ],
  [
    '56-country-team-of-another-market-past-the-last-page-counts-only-its-market',
    list({ search: '0800000007', page: '2' }),
    { as: COUNTRY('VN') },
  ],
];

const REFUSED_STEPS: Step[] = [
  ['60-page-that-is-not-a-number-is-refused', list({ page: 'two' })],
  ['61-limit-that-is-not-a-number-is-refused', list({ limit: 'many' })],
  ['62-type-of-another-word-is-refused', list({ type: 'refund' })],
  ['63-range-of-another-word-is-refused', list({ range: '1d' })],
  ['64-flagged-false-is-refused', list({ flagged: 'false' })],
  ['65-another-query-key-is-refused', list({ market: 'TH' })],
  ['66-two-search-values-are-refused', list({ search: ['a', 'b'] })],
];

const ROLE_STEPS: Step[] = [
  [
    '70-custom-role-is-refused-the-list-whatever-permission-it-holds',
    list({ limit: '1' }),
    { as: CUSTOM('conversion:manage', 'withdraw:approve') },
  ],
  [
    '71-admin-with-no-identity-lists-without-a-search',
    list({ limit: '1' }),
    { as: { sub: undefined } },
  ],
  [
    '72-admin-with-no-identity-is-refused-by-the-access-log-of-a-member-search',
    list({ search: m(1) }),
    { as: { sub: undefined } },
  ],
  [
    '73-write-freeze-sends-the-read-entry-to-the-log-and-writes-no-row',
    list({ search: m(1) }),
    { env: { [FREEZE]: '1' } },
  ],
];

const LIST_FAILURE_STEPS: Step[] = [
  ['75-conversion-page-read-fails', list(), read(Conversion.name, 'find', 1)],
  [
    '76-conversion-count-fails',
    list(),
    read(Conversion.name, 'countDocuments', 1),
  ],
  ['77-withdrawal-page-read-fails', list(), read(Withdraw.name, 'find', 1)],
  [
    '78-withdrawal-count-fails',
    list(),
    read(Withdraw.name, 'countDocuments', 1),
  ],
  [
    '79-read-of-the-buyers-rows-of-the-page-fails',
    list({ search: '0800000007' }),
    read(Conversion.name, 'find', 2),
  ],
  [
    '80-read-of-the-account-name-rows-of-the-page-fails',
    list({ search: 'account one' }),
    read(Withdraw.name, 'find', 2),
  ],
  [
    '81-buyer-account-read-fails',
    list({ search: '0800000007' }),
    read(UserMyCashback.name, 'find', 1),
  ],
  [
    '82-read-of-the-members-who-linked-the-accounts-fails',
    list({ search: '0800000007' }),
    read(User.name, 'find', 1),
  ],
  [
    '83-count-check-of-the-conversions-fails',
    list({ search: '0800000007', page: '2' }),
    read(Conversion.name, 'find', 2),
  ],
  [
    '84-count-check-of-the-withdrawals-fails',
    list({ search: 'account one', page: '2' }),
    read(Withdraw.name, 'find', 2),
  ],
  [
    '85-access-log-write-fails-and-the-list-is-not-answered',
    list({ search: m(1) }),
    { fail: logWriteFails },
  ],
];

const EXPORT_STEPS: Step[] = [
  ['90-support-exports-the-newest-rows', file(), { as: { role: 'support' } }],
  [
    '91-export-narrows-by-type-status-range-and-flagged',
    file({ type: 'withdrawal', status: 'pending', range: '30d' }),
  ],
  [
    '92-export-by-a-whole-member-id-is-logged-with-the-rows-in-the-file',
    file({ search: m(1) }),
  ],
  [
    '93-export-by-part-of-a-buyer-phone-is-logged-with-the-people-of-the-file',
    file({ search: '0800000007' }),
  ],
  ['94-export-by-a-shop-name-is-not-logged', file({ search: 'Shop 4' })],
  [
    '95-export-prints-expired-for-a-withdrawal-the-system-ended',
    file({ type: 'withdrawal', status: 'rejected' }),
  ],
  [
    '96-export-quotes-a-comma-and-a-quote-and-marks-a-formula',
    file({ search: 'Synthetic Sheet' }),
    {
      extra: () => ({
        conversions: [
          {
            _id: conversion(93),
            conversion_id: 6405193,
            source: 'involve',
            offer_name: '=Synthetic Sheet(1,2)',
            payout: -24.958,
            currency: 'THB',
            conversion_status: 'approved',
            datetime_conversion: new Date('2099-09-02T03:00:00.000Z'),
            market: 'TH',
          },
          {
            _id: conversion(94),
            conversion_id: 6405194,
            source: 'involve',
            offer_name: 'Synthetic Sheet "Quoted", Ltd',
            payout: 0.30000000000000004,
            currency: 'THB',
            conversion_status: 'approved',
            datetime_conversion: new Date('2099-09-01T03:00:00.000Z'),
            market: 'TH',
          },
        ],
      }),
    },
  ],
  [
    '97-export-that-finds-nothing-is-the-header-alone-and-is-not-logged',
    file({ search: 'No Such Shop' }),
  ],
  [
    '98-export-by-a-member-id-no-row-names-is-the-header-alone-and-is-logged',
    file({ search: m(8) }),
  ],
  ['99-viewer-is-refused-the-export', file(), { as: { role: 'viewer' } }],
  [
    '100-custom-role-is-refused-the-export',
    file(),
    { as: CUSTOM('conversion:manage') },
  ],
  [
    '101-country-team-exports-its-market-and-the-rows-with-no-market',
    file({ type: 'withdrawal' }),
    { as: COUNTRY('TH') },
  ],
  [
    '102-country-team-with-no-country-exports-the-header-alone',
    file(),
    { as: COUNTRY() },
  ],
  [
    '103-export-with-a-range-of-another-word-is-refused',
    file({ range: 'all' }),
  ],
  [
    '104-export-of-more-than-100-rows-is-cut-at-100',
    file({ type: 'conversion' }),
    {
      extra: () => ({
        conversions: Array.from({ length: 90 }, (_, i) => ({
          _id: conversion(200 + i),
          conversion_id: 6405300 + i,
          source: 'involve',
          offer_name: `Synthetic Bulk ${i}`,
          payout: 1,
          currency: 'THB',
          conversion_status: 'approved',
          datetime_conversion: new Date(Date.UTC(2099, 5, 1, 0, i)),
          market: 'TH',
        })),
      }),
    },
  ],
  ['105-export-read-fails', file(), read(Withdraw.name, 'find', 1)],
  [
    '106-read-of-the-buyers-rows-of-the-file-fails',
    file({ search: '0800000007' }),
    read(Conversion.name, 'find', 2),
  ],
  [
    '107-access-log-write-fails-and-no-file-is-sent',
    file({ search: m(1) }),
    { fail: logWriteFails },
  ],
  [
    '108-export-by-part-of-an-account-name-is-logged-with-the-withdrawal-member',
    file({ search: 'account one' }),
  ],
];

const DETAIL_STEPS: Step[] = [
  [
    '110-viewer-opens-a-conversion-that-holds-no-one-own-data',
    open(c(1)),
    { as: { role: 'viewer' } },
  ],
  [
    '111-buyers-conversion-is-logged-with-the-account-and-its-member',
    open(c(7)),
  ],
  [
    '112-buyers-conversion-a-claim-gave-a-member-names-the-member-first',
    open(c(8)),
  ],
  [
    '113-buyers-conversion-with-no-stored-account-is-logged-naming-no-one',
    open(c(9)),
  ],
  ['114-withdrawal-with-a-bank-account-is-logged-with-its-member', open(w(1))],
  ['115-withdrawal-with-a-wallet-address-is-logged', open(w(2))],
  [
    '116-withdrawal-that-keeps-only-a-replaced-account-name-is-logged',
    open(w(7)),
  ],
  ['117-withdrawal-with-no-payout-account-is-not-logged', open(w(5))],
  [
    '118-withdrawal-with-a-blank-account-name-and-a-bank-is-not-logged',
    open(w(8)),
  ],
  ['119-id-that-is-not-an-id-is-not-found', open('not-an-id')],
  ['120-id-no-row-holds-is-not-found', open(c(99))],
  [
    '121-country-team-opens-a-row-of-its-market',
    open(c(1)),
    { as: COUNTRY('TH') },
  ],
  [
    '122-country-team-is-refused-a-conversion-of-another-market',
    open(c(4)),
    { as: COUNTRY('TH') },
  ],
  [
    '123-country-team-is-refused-a-conversion-with-no-market',
    open(c(3)),
    { as: COUNTRY('TH') },
  ],
  [
    '124-country-team-is-refused-a-withdrawal-of-another-market',
    open(w(3)),
    { as: COUNTRY('TH') },
  ],
  [
    '125-id-a-conversion-and-a-withdrawal-share-opens-the-conversion',
    open(c(1)),
    {
      extra: () => ({
        withdrawals: [
          {
            _id: conversion(1),
            user_id: member(3),
            amount_total: 1,
            status: 'pending',
            market: 'TH',
            createdAt: new Date('2099-09-03T03:00:00.000Z'),
          },
        ],
      }),
    },
  ],
  ['126-id-in-capitals-opens-the-row', open(c(1).toUpperCase())],
  [
    '127-id-of-12-characters-is-read-as-an-id-and-not-found',
    open('123456789012'),
  ],
  [
    '128-conversion-read-fails',
    open(c(1)),
    read(Conversion.name, 'findById', 1),
  ],
  ['129-withdrawal-read-fails', open(w(1)), read(Withdraw.name, 'findById', 1)],
  [
    '130-buyer-account-read-fails-and-the-row-is-not-answered',
    open(c(7)),
    read(UserMyCashback.name, 'find', 1),
  ],
  [
    '131-read-of-the-member-who-linked-the-account-fails',
    open(c(7)),
    read(User.name, 'find', 1),
  ],
  [
    '132-access-log-write-fails-and-the-row-is-not-answered',
    open(w(1)),
    { fail: logWriteFails },
  ],
  [
    '133-custom-role-is-refused-a-row-whatever-permission-it-holds',
    open(c(1)),
    { as: CUSTOM('conversion:manage') },
  ],
  ['134-flagged-conversion-shows-who-set-the-flag-and-its-note', open(c(6))],
  [
    '135-buyers-conversion-whose-account-is-stored-in-capitals-names-it',
    open(c(22)),
  ],
];

/**
 * An admin's flag (stamped `admin`) on a row that still keeps the machine
 * reason of an earlier hold: the system-hold guard's legacy branch reads a
 * reason as the system's only when no source is stamped (`flagSourceOf`).
 */
const ADMIN_FLAG_OVER_A_MACHINE_REASON: Row = {
  _id: conversion(40),
  conversion_id: 6405140,
  source: 'involve',
  offer_id: 540,
  offer_name: 'Synthetic Shop 40',
  payout: 97.87,
  currency: 'THB',
  conversion_status: 'approved',
  datetime_conversion: new Date('2099-09-20T03:00:00.000Z'),
  market: 'TH',
  createdAt: new Date('2099-09-20T03:00:00.000Z'),
  updatedAt: new Date('2099-09-20T03:00:00.000Z'),
  flagged: true,
  flag_source: 'admin',
  flag_reason: 'predates_mint',
  admin_flag_reason: 'Synthetic note of an admin flag',
  admin_flag_reason_flagged: true,
};

/**
 * A flag stored before the source was kept (no `flag_source`) whose
 * `flag_reason` is text but blank. `flagSourceOf` reads it as an admin's (a
 * machine reason needs something in it), so the system-hold guard's legacy
 * branch must not match it: its non-blank test (`$regex: /\S/`) is what lets
 * the Remove flag write land.
 */
const FLAG_WITH_A_BLANK_REASON_AND_NO_SOURCE: Row = {
  _id: conversion(41),
  conversion_id: 6405141,
  source: 'involve',
  offer_id: 541,
  offer_name: 'Synthetic Shop 41',
  payout: 97.87,
  currency: 'THB',
  conversion_status: 'approved',
  datetime_conversion: new Date('2099-09-21T03:00:00.000Z'),
  market: 'TH',
  createdAt: new Date('2099-09-21T03:00:00.000Z'),
  updatedAt: new Date('2099-09-21T03:00:00.000Z'),
  flagged: true,
  flag_reason: '   ',
};

/**
 * A flag stored before the source was kept whose `flag_reason` is only a
 * no-break space (U+00A0, built from its code point). `flagSourceOf` reads it
 * as an admin's: to JavaScript's `\S` the reason is blank. The server's `\S`
 * is ASCII-only, so the system-hold guard's legacy branch matches the row,
 * and that branch alone refuses the Remove flag write. The two tests
 * disagree; this row pins what the route answers today.
 */
const FLAG_WITH_A_NO_BREAK_SPACE_REASON_AND_NO_SOURCE: Row = {
  ...FLAG_WITH_A_BLANK_REASON_AND_NO_SOURCE,
  _id: conversion(42),
  conversion_id: 6405142,
  offer_id: 542,
  offer_name: 'Synthetic Shop 42',
  flag_reason: String.fromCharCode(0x00a0),
};

const FLAG_STEPS: Step[] = [
  [
    '140-approver-flags-a-conversion-that-is-not-flagged',
    flagOn(c(1)),
    { as: { role: 'approver' } },
  ],
  [
    '141-flag-on-a-row-the-system-holds-adds-the-note-and-keeps-the-source',
    flagOn(c(5)),
  ],
  ['142-flag-on-a-row-an-admin-flagged-replaces-the-note', flagOn(c(6))],
  ['143-remove-flag-removes-an-admins-flag', flagOff(c(6))],
  [
    '144-remove-flag-removes-the-systems-flag-while-the-switch-is-off',
    flagOff(c(5)),
  ],
  [
    '145-remove-flag-on-a-row-that-is-not-flagged-writes-the-note',
    flagOff(c(1)),
  ],
  [
    '146-switch-on-refuses-to-remove-the-systems-flag',
    flagOff(c(5)),
    { env: ON },
  ],
  [
    '147-switch-on-refuses-a-flag-stored-with-a-machine-reason-and-no-source',
    flagOff(c(16)),
    { env: ON },
  ],
  [
    '148-switch-on-refuses-a-flag-whose-source-no-writer-sets',
    flagOff(c(18)),
    { env: ON },
  ],
  ['149-switch-on-removes-an-admins-flag', flagOff(c(6)), { env: ON }],
  [
    '149b-switch-on-removes-an-admins-flag-on-a-row-that-keeps-a-machine-reason',
    flagOff(c(40)),
    {
      env: ON,
      extra: () => ({ conversions: [ADMIN_FLAG_OVER_A_MACHINE_REASON] }),
    },
  ],
  [
    '150-switch-on-removes-a-flag-stored-with-no-reason-and-no-source',
    flagOff(c(17)),
    { env: ON },
  ],
  [
    '150b-switch-on-removes-a-flag-stored-with-a-blank-reason-and-no-source',
    flagOff(c(41)),
    {
      env: ON,
      extra: () => ({ conversions: [FLAG_WITH_A_BLANK_REASON_AND_NO_SOURCE] }),
    },
  ],
  [
    '150c-switch-on-refuses-a-flag-stored-with-only-a-no-break-space-as-its-reason-and-no-source',
    flagOff(c(42)),
    {
      env: ON,
      extra: () => ({
        conversions: [FLAG_WITH_A_NO_BREAK_SPACE_REASON_AND_NO_SOURCE],
      }),
    },
  ],
  [
    '151-switch-on-writes-the-note-on-a-row-that-is-not-flagged',
    flagOff(c(1)),
    { env: ON },
  ],
  [
    '151b-switch-on-writes-the-note-on-an-unflagged-row-that-keeps-a-system-stamp',
    flagOff(c(20)),
    { env: ON },
  ],
  [
    '152-switch-set-to-true-reads-as-off',
    flagOff(c(5)),
    { env: { [SWITCH]: 'true' } },
  ],
  [
    '153-switch-on-still-lets-a-flag-add-its-note-to-a-system-hold',
    flagOn(c(5)),
    { env: ON },
  ],
  ['154-flags-a-withdrawal', flagOn(w(1), 'withdrawal')],
  [
    '155-remove-flag-removes-an-admins-flag-on-a-withdrawal',
    flagOff(w(9), 'withdrawal'),
  ],
  [
    '156-switch-on-refuses-to-remove-the-systems-flag-on-a-withdrawal',
    flagOff(w(6), 'withdrawal'),
    { env: ON },
  ],
  [
    '157-remove-flag-removes-the-systems-flag-on-a-withdrawal-while-the-switch-is-off',
    flagOff(w(6), 'withdrawal'),
  ],
  [
    '158-switch-on-system-flags-the-row-between-the-read-and-the-write-and-the-removal-is-refused',
    flagOff(c(1)),
    {
      env: ON,
      seam: {
        model: Conversion.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: { model: Conversion.name, id: c(1), act: 'system-flags' },
      },
    },
  ],
  [
    '159-switch-on-the-row-is-removed-between-the-read-and-the-write-and-is-not-found',
    flagOff(c(1)),
    {
      env: ON,
      seam: {
        model: Conversion.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: { model: Conversion.name, id: c(1), act: 'removes' },
      },
    },
  ],
  [
    '160-system-flags-the-row-between-the-read-and-the-flag-and-its-source-is-kept',
    flagOn(c(1)),
    {
      seam: {
        model: Conversion.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: { model: Conversion.name, id: c(1), act: 'system-flags' },
      },
    },
  ],
  [
    '161-the-row-is-removed-between-the-read-and-the-flag-and-is-not-found',
    flagOn(c(1)),
    {
      seam: {
        model: Conversion.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: { model: Conversion.name, id: c(1), act: 'removes' },
      },
    },
  ],
  [
    '162-the-row-is-removed-between-the-read-and-the-removal-while-the-switch-is-off',
    flagOff(w(9), 'withdrawal'),
    {
      seam: {
        model: Withdraw.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: { model: Withdraw.name, id: w(9), act: 'removes' },
      },
    },
  ],
  ['163-conversion-id-no-row-holds-is-not-found', flagOn(c(99))],
  ['164-withdrawal-id-no-row-holds-is-not-found', flagOn(w(99), 'withdrawal')],
  ['165-id-that-is-not-an-id-is-not-found', flagOn('not-an-id')],
  [
    '166-conversion-id-sent-as-a-withdrawal-is-not-found',
    flagOn(c(1), 'withdrawal'),
  ],
  [
    '167-country-team-flags-a-row-of-its-market-and-the-entry-names-the-market',
    flagOn(c(1)),
    { as: COUNTRY('TH') },
  ],
  [
    '168-country-team-is-refused-a-row-of-another-market',
    flagOn(c(4)),
    { as: COUNTRY('TH') },
  ],
  [
    '169-country-team-is-refused-a-row-with-no-market',
    flagOn(c(3)),
    { as: COUNTRY('TH') },
  ],
  ['170-head-office-flags-a-row-with-no-market', flagOn(c(3))],
  [
    '171-region-team-flags-a-row-of-a-market-of-its-region',
    flagOn(c(4)),
    { as: REGION('sea') },
  ],
  ['172-no-type-is-refused', flag(c(1), { flagged: true, reason: NOTE })],
  [
    '173-type-of-another-word-is-refused',
    flag(c(1), { type: 'refund', flagged: true, reason: NOTE }),
  ],
  [
    '174-flagged-sent-as-the-text-true-reads-as-true',
    flag(c(1), { type: 'conversion', flagged: 'true', reason: NOTE }),
  ],
  [
    '175-flagged-sent-as-another-word-reads-as-false',
    flag(c(6), { type: 'conversion', flagged: 'yes', reason: NOTE }),
  ],
  [
    '176-flagged-left-out-is-refused',
    flag(c(6), { type: 'conversion', reason: NOTE }),
  ],
  [
    '177-no-reason-is-refused',
    flag(c(1), { type: 'conversion', flagged: true }),
  ],
  [
    '178-reason-of-spaces-is-refused',
    flag(c(1), { type: 'conversion', flagged: true, reason: '   ' }),
  ],
  [
    '179-reason-of-500-characters-is-stored',
    flag(c(1), { type: 'conversion', flagged: true, reason: 'r'.repeat(500) }),
  ],
  [
    '180-reason-of-501-characters-is-refused',
    flag(c(1), { type: 'conversion', flagged: true, reason: 'r'.repeat(501) }),
  ],
  [
    '181-reason-with-spaces-around-it-is-stored-trimmed',
    flag(c(1), { type: 'conversion', flagged: true, reason: `  ${NOTE}  ` }),
  ],
  [
    '182-another-body-key-is-refused',
    flag(c(1), {
      type: 'conversion',
      flagged: true,
      reason: NOTE,
      market: 'TH',
    }),
  ],
  ['183-support-is-refused', flagOn(c(1)), { as: { role: 'support' } }],
  [
    '184-custom-role-that-holds-the-permission-flags-a-row',
    flagOn(c(1)),
    { as: CUSTOM('conversion:manage') },
  ],
  [
    '185-custom-role-without-the-permission-is-refused',
    flagOn(c(1)),
    { as: CUSTOM('withdraw:approve') },
  ],
  ['186-accountant-is-refused', flagOn(c(1)), { as: { role: 'accountant' } }],
  [
    '187-admin-with-no-identity-is-refused-before-anything-is-read',
    flagOn(c(1)),
    { as: { sub: undefined } },
  ],
  ['188-row-read-fails', flagOn(c(1)), read(Conversion.name, 'findById', 1)],
  [
    '189-flag-write-fails',
    flagOn(c(1)),
    read(Conversion.name, 'findOneAndUpdate', 1),
  ],
  [
    '190-note-write-on-a-flagged-row-fails',
    flagOn(c(5)),
    read(Conversion.name, 'findOneAndUpdate', 2),
  ],
  [
    '191-removal-write-fails',
    flagOff(w(9), 'withdrawal'),
    read(Withdraw.name, 'findOneAndUpdate', 1),
  ],
  [
    '192-switch-on-the-read-after-a-removal-that-matched-nothing-fails',
    flagOff(c(6)),
    {
      env: ON,
      // The first read sees an admin's flag; the system flags the row at the
      // seam, so the removal matches nothing and the row is read again.
      fail: { model: Conversion.name, method: 'findById', calls: [2] },
      seam: {
        model: Conversion.name,
        method: 'findOneAndUpdate',
        nth: 1,
        rival: { model: Conversion.name, id: c(6), act: 'system-flags' },
      },
    },
  ],
  [
    '193-activity-write-fails-after-the-row-was-flagged',
    flagOn(c(1)),
    { fail: logWriteFails },
  ],
  [
    '194-switch-on-the-refusals-activity-write-fails-and-the-answer-is-500',
    flagOff(c(5)),
    { env: ON, fail: logWriteFails },
  ],
  [
    '195-activity-write-fails-after-the-flag-was-removed',
    flagOff(w(9), 'withdrawal'),
    { fail: logWriteFails },
  ],
];

const STEPS: Step[] = [
  ...LIST_STEPS,
  ...SCOPE_STEPS,
  ...REFUSED_STEPS,
  ...ROLE_STEPS,
  ...LIST_FAILURE_STEPS,
  ...EXPORT_STEPS,
  ...DETAIL_STEPS,
  ...FLAG_STEPS,
];

describeLocalMongo(
  'admin transactions, recorded responses (#6405 Part 1)',
  () => {
    jest.setTimeout(120_000);
    let side: Connection;
    const caller: Row = structuredClone(RECORDING_ADMIN);
    const sideConnection = (): Connection => side;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () =>
      Object.values(SEEDS).map((seed) => collectionOf(seed.model));
    const activity = () => collectionOf(AdminActivityEvent.name);
    const commands = wireCommands(
      () => connection(),
      () => [...collections(), activity()],
    );

    const { replay, connection } = useAdminSlice(
      'admin-transactions',
      baseMongoUri!,
      {
        module: TransactionsRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        mongo: { monitorCommands: true },
        // Off for every step that does not say otherwise.
        env: { [SWITCH]: undefined, [FREEZE]: undefined },
        // The activity rows are read through the second connection
        // (`newRowsVia`), so the harness's own read is not a command.
        newRowsIn: [],
        effects: {
          admin_activity_events: newRowsVia(sideConnection, activity),
          commands,
          rows: rowChanges(sideConnection, collections),
          logs: everyLogEffect(),
        },
      },
    );

    /** What another writer does to one row, through the second connection. */
    const rivalOf = (rival: Rival) => async () => {
      const rows = side.collection(collectionOf(rival.model));
      const _id = new mongoose.Types.ObjectId(rival.id);
      if (rival.act === 'removes') {
        await rows.deleteOne({ _id });
        return;
      }
      await rows.updateOne(
        { _id },
        {
          $set: {
            flagged: true,
            flag_reason: 'predates_mint',
            flag_source: 'system',
          },
        },
      );
    };

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // Every unique index exists before a seed, so a row the real
      // collection could not hold is refused here.
      for (const seed of Object.values(SEEDS)) {
        await connection().model(seed.model).createIndexes();
      }
      await warmPool(connection());
    });

    afterAll(async () => {
      await side?.close();
    });

    it('uses each step number once', () => {
      const numbers = STEPS.map(([name]) => /^\d+[a-z]?/.exec(name)?.[0]);
      expect(numbers.every(Boolean)).toBe(true);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it.each(STEPS)('%s', async (name, req, opts = {}) => {
      setStepClock(name, STEP_CLOCK);
      const extra = opts.extra?.(new Date()) ?? {};
      for (const [key, seed] of Object.entries(SEEDS) as Array<
        [SeedName, (typeof SEEDS)[SeedName]]
      >) {
        await replaceRows(side, collectionOf(seed.model), [
          ...seed.rows,
          ...(extra[key] ?? []),
        ]);
      }
      await replaceRows(side, activity(), []);
      pinObjectIds();
      const spies: jest.SpyInstance[] = [];
      if (opts.fail) {
        const model = connection().model(opts.fail.model);
        spies.push(
          opts.fail.how === 'reject'
            ? rejectCalls(model, opts.fail.method, opts.fail.calls)
            : rejectAtExec(model, opts.fail.method, opts.fail.calls, () =>
                commands.quiet(4),
              ),
        );
      }
      if (opts.seam) {
        spies.push(
          beforeExec(
            connection().model(opts.seam.model),
            opts.seam.method,
            opts.seam.nth,
            rivalOf(opts.seam.rival),
          ),
        );
      }
      try {
        await withEnv(opts.env ?? {}, () =>
          asCaller(caller, opts.as ?? {}, () => replay(name, req)),
        );
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });
  },
);
