import path from 'node:path';

import { Module } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import type { Pool } from 'pg';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { Point } from 'src/point/schemas/point.schema';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import { UserReadPort } from 'src/user/user-read.port';
import { UserDataModule } from 'src/user/user-data.module';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';

import {
  bootPgAdminApp,
  describePgAdminF5Recorded,
  insertPgAdminUser,
  insertPgGoGoPassWaiver,
  insertPgMembership,
  insertPgPoint,
  pgAdminRecordedHttp,
  withRefusedPgWrites,
} from '../admin-f5-pg-recording-kit';
import { RECORDING_ADMIN } from '../brand-grouping/testing/recorded-effects';
import { asCaller } from '../brand-grouping/testing/recording-kit';
import { AdminGoGoPassController } from './admin-gogopass.controller';
import { ADMIN_GOGOPASS_PORT_PROVIDER } from './admin-gogopass.mongo.adapter';
import { PostgresAdminGoGoPassAdapter } from './admin-gogopass.postgres.adapter';
import { AdminGoGoPassService } from './admin-gogopass.service';
import { idOf, withEnv, without, type Row } from './testing/recorded-reads';

@Module({
  imports: [AdminScopeModule, UserDataModule, AdminGuardAccountsModule],
  controllers: [AdminGoGoPassController],
  providers: [
    AdminGoGoPassService,
    ADMIN_GOGOPASS_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: getModelToken(Membership.name), useValue: {} },
    { provide: getModelToken(GoGoPassBenefitRedemption.name), useValue: {} },
    { provide: getModelToken(Point.name), useValue: {} },
  ],
})
class GoGoPassPgRecordedModule {}

const SUMMARY = '/admin/gogopass';
const MEMBERS = '/admin/gogopass/members';
const at = (iso: string) => new Date(iso);
const DAY = 86_400_000;

const SEEDED_AT = at('2026-11-01T05:00:00.000Z');
const NOW = at('2026-11-15T05:00:00.000Z');
const PURCHASE_A = at('2026-09-12T03:30:00.000Z');
const MONTH_A = at('2026-11-12T03:30:00.000Z');
const PURCHASE_B = at('2026-06-30T10:00:00.000Z');
const MONTH_B = at('2026-10-30T10:00:00.000Z');
const BONUS_ACTION = 'quest_task_v2_gogopass_bonus';

const userId = (n: number) => idOf(1, n);
const hex = (n: number) => userId(n).toHexString();

function user(n: number, username: string | null, extra: Row = {}): Row {
  const row: Row = {
    _id: userId(n),
    username,
    id_firebase: `synthetic-firebase-uid-${n}`,
    email: `synthetic-member-${n}@example.invalid`,
    mobile: `080000${String(n).padStart(4, '0')}`,
    market: 'TH',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...extra,
  };
  return username === null ? without(row, 'username') : row;
}

function membership(n: number, status: string, extra: Row = {}): Row {
  return {
    _id: idOf(2, n),
    user_id: userId(n),
    tier_id: idOf(6, 1),
    tier_assignment_started_at: SEEDED_AT,
    status: 'active',
    start_date: new Date(Date.UTC(2026, 9, 1) + n * DAY),
    end_date: at('2027-03-01T00:00:00.000Z'),
    source: 'revenuecat',
    provider_app_user_id: `synthetic-app-user-${n}`,
    provider_entitlement_id: 'gogopass',
    provider_product_id: 'synthetic_gogopass_monthly',
    provider_store: 'app_store',
    provider_environment: 'production',
    provider_status: status,
    will_renew: true,
    original_purchase_at: PURCHASE_A,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...extra,
  };
}

function waiver(
  n: number,
  slot: number,
  periodStart: Date,
  discount: number,
  extra: Row = {},
): Row {
  return {
    _id: idOf(3, n * 10 + slot),
    user_id: userId(n),
    membership_id: idOf(2, n),
    withdraw_id: idOf(5, n * 10 + slot),
    benefit_key: 'withdraw_fee_waiver_v1',
    period_start: periodStart,
    period_end: new Date(
      Date.UTC(
        periodStart.getUTCFullYear(),
        periodStart.getUTCMonth() + 1,
        periodStart.getUTCDate(),
        periodStart.getUTCHours(),
        periodStart.getUTCMinutes(),
      ),
    ),
    slot,
    base_fee: 30,
    discount_amount: discount,
    final_fee: 30 - discount,
    policy_version: 'gogopass-v1',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...extra,
  };
}

function bonus(
  n: number,
  k: number,
  type: string,
  point: number,
  extra: Row = {},
): Row {
  return {
    _id: idOf(4, n * 10 + k),
    user_id: userId(n),
    point,
    type,
    action: BONUS_ACTION,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...extra,
  };
}

type Own = {
  User?: Row[];
  Membership?: Row[];
  GoGoPassBenefitRedemption?: Row[];
  Point?: Row[];
};

const BASE: Own = {
  User: [
    user(1, 'Synthetic Alpha'),
    user(2, 'Synthetic Bravo'),
    user(3, 'Synthetic Charlie'),
    user(4, 'Synthetic Delta'),
    user(5, 'Synthetic Echo'),
    user(6, 'Synthetic Foxtrot'),
    user(7, 'Synthetic Golf'),
    user(8, 'Synthetic Hotel'),
    user(9, 'Synthetic India', { anonymized_at: null }),
    user(10, 'Synthetic Juliet abc'),
    user(11, 'Synthetic Kilo a.c'),
    user(12, 'Synthetic Lima'),
    without(user(13, 'Synthetic Mike a*'), 'market'),
    user(14, 'Synthetic November', { market: null }),
    user(15, 'Synthetic Oscar', { market: '' }),
    user(16, 'Synthetic Papa', { market: 'VN' }),
    user(17, 'Synthetic Quebec', { market: 'VN' }),
    user(18, 'Synthetic Romeo', { market: 'LA' }),
    user(19, 'Synthetic Sierra', { market: 'PH' }),
    user(20, 'Synthetic Tango', { market: 'SG' }),
    user(21, 'Synthetic Excluded Source'),
    user(22, 'Synthetic Excluded Entitlement'),
    user(23, 'Synthetic Excluded Sandbox'),
    user(24, 'Synthetic Excluded Status'),
    user(25, 'Synthetic Erased', {
      anonymized_at: at('2026-10-20T00:00:00.000Z'),
    }),
    user(27, 'Synthetic Plain'),
    user(28, hex(3)),
    user(29, null),
  ],
  Membership: [
    membership(2, 'billing_issue', {
      provider_store: 'play_store',
      start_date: at('2026-11-10T04:00:00.000Z'),
      end_date: at('2026-12-01T00:00:00.000Z'),
      original_purchase_at: PURCHASE_B,
      will_renew: false,
    }),
    membership(1, 'active', {
      start_date: at('2026-11-10T04:00:00.000Z'),
      end_date: at('2026-12-10T04:00:00.000Z'),
    }),
    without(
      membership(3, 'cancelled', {
        provider_store: 'stripe',
        start_date: at('2026-11-12T00:00:00.000Z'),
        end_date: at('2026-11-30T00:00:00.000Z'),
        will_renew: false,
      }),
      'original_purchase_at',
    ),
    membership(4, 'active', {
      provider_store: 'promotional',
      start_date: at('2026-10-01T04:00:00.000Z'),
      end_date: at('2026-11-14T23:59:00.000Z'),
    }),
    without(
      membership(5, 'active', {
        provider_store: 'rc_billing',
        start_date: at('2026-11-01T04:00:00.000Z'),
      }),
      'will_renew',
    ),
    membership(6, 'grace_period', {
      provider_store: 'amazon',
      start_date: at('2026-10-25T04:00:00.000Z'),
      end_date: at('2026-12-25T04:00:00.000Z'),
    }),
    membership(7, 'expired', {
      start_date: at('2026-09-01T04:00:00.000Z'),
      end_date: at('2026-12-01T04:00:00.000Z'),
      will_renew: false,
    }),
    membership(8, 'active', {
      provider_store: 'mac_app_store',
      start_date: at('2026-10-15T04:00:00.000Z'),
      end_date: NOW,
    }),
    membership(9, 'active', {
      provider_store: ' Play_Store ',
      start_date: at('2026-11-13T04:00:00.000Z'),
    }),
    without(
      membership(10, 'active', { start_date: at('2026-10-28T00:00:00.000Z') }),
      'original_purchase_at',
      'provider_store',
    ),
    membership(11, 'active', {
      provider_store: 'synthetic_store',
      start_date: at('2026-11-03T04:00:00.000Z'),
    }),
    membership(12, 'active', {
      start_date: at('2026-11-14T00:00:00.000Z'),
      original_purchase_at: at('2026-12-01T00:00:00.000Z'),
    }),
    membership(13, 'active'),
    membership(14, 'active'),
    membership(15, 'active'),
    membership(16, 'active'),
    membership(17, 'active'),
    membership(18, 'active'),
    membership(19, 'active'),
    membership(20, 'active'),
    membership(21, 'active', { source: 'admin' }),
    membership(22, 'active', { provider_entitlement_id: 'synthetic-plus' }),
    membership(23, 'active', { provider_environment: 'sandbox' }),
    membership(24, 'synthetic_other'),
    membership(25, 'active'),
    membership(26, 'active'),
    membership(28, 'active'),
    membership(29, 'active'),
  ],
  GoGoPassBenefitRedemption: [
    waiver(1, 1, MONTH_A, 10),
    waiver(1, 2, MONTH_A, 19.99),
    waiver(2, 2, MONTH_B, 5.5),
    waiver(3, 1, at('2026-10-12T00:00:00.000Z'), 10),
    waiver(4, 1, MONTH_A, 10),
    waiver(5, 1, MONTH_A, 8, { benefit_key: 'synthetic_other_benefit_v1' }),
    waiver(5, 3, MONTH_A, 8),
    waiver(6, 1, MONTH_A, 12.345),
    waiver(7, 1, MONTH_A, 10),
    waiver(8, 1, MONTH_A, 10),
    waiver(9, 1, MONTH_A, 15),
    waiver(10, 1, at('2026-10-28T00:00:00.000Z'), 7),
    waiver(12, 1, at('2026-12-01T00:00:00.000Z'), 9),
    waiver(16, 1, MONTH_A, 10),
    waiver(25, 1, MONTH_A, 10),
  ],
  Point: [
    bonus(1, 1, 'add', 50),
    bonus(1, 2, 'add', 30),
    bonus(1, 3, 'add', 1000, { action: 'synthetic_other_action' }),
    bonus(2, 1, 'add', 40),
    bonus(2, 2, 'remove', 15),
    bonus(2, 3, 'transfer', 500),
    bonus(3, 1, 'remove', 10),
    bonus(7, 1, 'add', 20),
    bonus(16, 1, 'add', 60),
    bonus(25, 1, 'add', 300),
  ],
};

const ENDED_ONLY: Own = {
  User: [
    user(130, 'Synthetic My Ended', { market: 'MY' }),
    user(131, 'Synthetic My Expired', { market: 'MY' }),
  ],
  Membership: [
    membership(130, 'active', { end_date: at('2026-11-14T00:00:00.000Z') }),
    membership(131, 'expired'),
  ],
  GoGoPassBenefitRedemption: [waiver(131, 1, MONTH_A, 10)],
  Point: [bonus(130, 1, 'add', 25), bonus(131, 1, 'add', 15)],
};

const NOT_STARTED: Own = {
  User: [user(140, 'Synthetic Not Started', { market: 'BN' })],
  Membership: [
    membership(140, 'active', {
      original_purchase_at: at('2026-12-01T00:00:00.000Z'),
    }),
  ],
  GoGoPassBenefitRedemption: [
    waiver(140, 1, at('2026-12-01T00:00:00.000Z'), 9),
  ],
};

const get = (p: string): RecordedRequest => ({ method: 'GET', path: p });
const list = (query: string) => get(`${MEMBERS}?${query}`);
const panel = (n: number) => get(`${MEMBERS}/${hex(n)}`);

const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});
const REGION = (...ids: string[]): Row => ({
  scope: { kind: 'region', regionIds: ids },
});
const CUSTOM: Row = {
  role: 'custom-role-recorded',
  permissions: ['users:view'],
};
const LEDGER_ON = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' };
const SANDBOX = { REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox' };

type FailSpec =
  | {
      kind: 'adapter';
      method:
        | 'listMembers'
        | 'pageMembers'
        | 'findMembership'
        | 'waiverRedemptions'
        | 'bonusPoints';
    }
  | { kind: 'userRead' }
  | { kind: 'activity' };

type Opts = {
  as?: Row;
  env?: Record<string, string | undefined>;
  own?: Own;
  fail?: FailSpec;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

const SUMMARY_STEPS: Step[] = [
  [
    '01-summary-counts-the-pilot-the-waivers-and-the-bonus-points-for-head-office',
    get(SUMMARY),
  ],
  [
    '02-summary-says-renewals-are-recorded-when-the-billing-ledger-is-on',
    get(SUMMARY),
    { env: LEDGER_ON },
  ],
  [
    '03-summary-does-not-record-renewals-when-the-ledger-switch-is-another-value',
    get(SUMMARY),
    { env: { GOGOPASS_BILLING_LEDGER_ENABLED: 'true' } },
  ],
  [
    '04-summary-for-a-country-team-counts-its-market-and-the-members-with-no-market',
    get(SUMMARY),
    { as: COUNTRY('TH') },
  ],
  [
    '05-summary-for-a-country-team-of-another-market',
    get(SUMMARY),
    { as: COUNTRY('VN') },
  ],
  [
    '06-summary-for-a-country-team-of-two-markets',
    get(SUMMARY),
    { as: COUNTRY('VN', 'PH') },
  ],
  [
    '07-summary-for-a-region-team-counts-the-markets-of-the-region',
    get(SUMMARY),
    { as: REGION('sea') },
  ],
  [
    '08-summary-for-a-region-team-of-an-unknown-region-reads-nothing',
    get(SUMMARY),
    { as: REGION('nowhere') },
  ],
  [
    '09-summary-for-a-country-team-with-no-country-reads-nothing',
    get(SUMMARY),
    { as: COUNTRY() },
  ],
  [
    '10-summary-in-the-sandbox-environment-counts-the-sandbox-memberships',
    get(SUMMARY),
    { env: SANDBOX },
  ],
  [
    '11-summary-in-a-production-process-ignores-the-sandbox-request',
    get(SUMMARY),
    { env: { ...SANDBOX, RAILWAY_ENVIRONMENT_NAME: 'production' } },
  ],
  [
    '12-summary-in-a-market-with-no-member-keeps-the-fixed-benefits',
    get(SUMMARY),
    { as: COUNTRY('JP') },
  ],
  [
    '13-summary-counts-bonus-points-of-ended-members-and-reads-no-waiver',
    get(SUMMARY),
    { as: COUNTRY('MY'), own: ENDED_ONLY },
  ],
  [
    '14-summary-pilot-member-whose-month-has-not-started-has-no-waiver-read',
    get(SUMMARY),
    { as: COUNTRY('BN'), own: NOT_STARTED },
  ],
];

const LIST_STEPS: Step[] = [
  [
    '20-list-shows-the-newest-start-first-and-breaks-a-tie-by-member-id',
    get(MEMBERS),
  ],
  ['21-list-active-members-only', list('status=active')],
  ['22-list-billing-issue-members-only', list('status=billing_issue')],
  ['23-list-cancelled-members-only', list('status=cancelled')],
  ['24-list-expired-members-only', list('status=expired')],
  ['25-list-grace-period-members-only', list('status=grace_period')],
  ['26-list-search-by-username-ignores-the-case', list('q=ALPHA')],
  ['27-list-search-trims-the-typed-text', list('q=%20%20bravo%20%20')],
  ['28-list-search-of-blanks-only-is-no-search', list('q=%20%20%20')],
  ['29-list-search-reads-the-dot-as-a-dot', list('q=a.c')],
  ['30-list-search-reads-the-star-as-a-character', list('q=a*')],
  ['31-list-search-by-member-id-finds-that-member', list(`q=${hex(5)}`)],
  [
    '32-list-search-by-member-id-ignores-the-case-of-the-letters',
    list(`q=${hex(5).toUpperCase()}`),
  ],
  [
    '33-list-search-text-that-is-an-id-finds-the-member-and-the-username-that-holds-it',
    list(`q=${hex(3)}`),
  ],
  ['34-list-search-with-no-match-answers-an-empty-page', list('q=nobody')],
  ['35-list-search-and-status-together', list('q=synthetic&status=cancelled')],
  [
    '36-list-search-by-the-id-of-an-erased-member-finds-nothing',
    list(`q=${hex(25)}`),
  ],
  ['37-list-search-of-80-characters-is-allowed', list(`q=${'a'.repeat(80)}`)],
  [
    '38-list-search-of-24-characters-that-are-not-hex-searches-usernames-only',
    list('q=zzzzzzzzzzzzzzzzzzzzzzzz'),
  ],
  [
    '39-list-search-for-an-email-shape-is-logged-as-an-email',
    list('q=someone%40example.invalid'),
  ],
  [
    '40-list-search-for-a-phone-shape-is-logged-as-a-phone',
    list('q=0800000001'),
  ],
  ['41-list-page-2-with-5-a-page', list('page=2&limit=5')],
  ['42-list-one-a-page', list('limit=1')],
  [
    '43-list-page-past-the-end-answers-no-rows-and-the-total',
    list('page=9&limit=5'),
  ],
  ['44-list-limit-100-is-allowed', list('limit=100')],
  ['45-list-page-1000-is-allowed', list('page=1000')],
  [
    '46-list-for-a-country-team-reads-its-market-and-the-members-with-no-market',
    get(MEMBERS),
    { as: COUNTRY('TH') },
  ],
  [
    '47-list-for-a-country-team-of-vietnam',
    get(MEMBERS),
    { as: COUNTRY('VN') },
  ],
  ['48-list-for-a-region-team', get(MEMBERS), { as: REGION('sea') }],
  [
    '49-list-for-a-country-team-with-no-country-answers-an-empty-page-and-reads-nothing',
    list('page=3&limit=7'),
    { as: COUNTRY() },
  ],
  [
    '50-list-search-by-username-reads-the-members-of-the-scope-only',
    list('q=papa'),
    { as: COUNTRY('TH') },
  ],
  [
    '51-list-in-the-sandbox-environment-shows-the-sandbox-memberships',
    get(MEMBERS),
    { env: SANDBOX },
  ],
  [
    '52-list-in-a-production-process-ignores-the-sandbox-request',
    get(MEMBERS),
    { env: { ...SANDBOX, RAILWAY_ENVIRONMENT_NAME: 'production' } },
  ],
  ['53-list-second-page-has-the-last-two-members', list('page=2')],
  [
    '54-list-search-with-a-letter-above-the-control-range-is-a-search',
    list('q=%C3%A9'),
  ],
  [
    '55-list-search-of-80-characters-with-spaces-around-it-is-trimmed-first',
    list(`q=%20%20${'a'.repeat(80)}%20%20`),
  ],
];

const REFUSED_STEPS: Step[] = [
  ['60-list-refuses-a-search-of-81-characters', list(`q=${'a'.repeat(81)}`)],
  ['61-list-refuses-a-search-with-a-control-character', list('q=a%07b')],
  ['62-list-refuses-two-search-values', list('q=a&q=b')],
  ['63-list-refuses-a-status-outside-the-list', list('status=paused')],
  ['64-list-refuses-page-0', list('page=0')],
  ['65-list-refuses-page-1001', list('page=1001')],
  ['66-list-refuses-a-page-that-is-not-a-number', list('page=abc')],
  ['67-list-refuses-a-page-that-is-not-a-whole-number', list('page=1.5')],
  ['68-list-refuses-limit-0', list('limit=0')],
  ['69-list-refuses-limit-101', list('limit=101')],
  ['70-list-refuses-another-query-key', list('sort=name')],
  [
    '71-list-refuses-a-search-with-the-last-c0-control-character',
    list('q=a%1Fb'),
  ],
  ['72-list-refuses-a-search-with-the-delete-character', list('q=a%7Fb')],
  [
    '73-list-refuses-a-search-with-the-last-c1-control-character',
    list('q=a%C2%9Fb'),
  ],
];

const PANEL_STEPS: Step[] = [
  ['80-member-with-two-waivers-and-bonus-points', panel(1)],
  [
    '81-member-renewal-is-shown-when-the-ledger-is-on-and-the-member-will-renew',
    panel(1),
    { env: LEDGER_ON },
  ],
  [
    '82-member-renewal-is-not-shown-when-the-member-will-not-renew',
    panel(2),
    { env: LEDGER_ON },
  ],
  [
    '83-member-renewal-is-not-shown-when-will-renew-was-never-stored',
    panel(5),
    { env: LEDGER_ON },
  ],
  [
    '84-member-renewal-is-not-shown-when-the-ledger-switch-is-another-value',
    panel(1),
    { env: { GOGOPASS_BILLING_LEDGER_ENABLED: 'true' } },
  ],
  [
    '85-member-with-one-waiver-in-a-month-that-started-on-a-month-end',
    panel(2),
  ],
  [
    '86-member-with-last-months-waiver-only-has-none-and-negative-bonus-reads-zero',
    panel(3),
  ],
  [
    '87-member-whose-other-benefit-and-third-slot-rows-are-not-counted',
    panel(5),
  ],
  ['88-member-fee-is-cut-to-two-decimals-not-rounded', panel(6)],
  [
    '89-member-with-status-expired-has-no-waivers-and-keeps-bonus-points',
    panel(7),
  ],
  ['90-member-whose-period-ends-right-now-has-no-waivers', panel(8)],
  ['91-member-whose-benefit-month-has-not-started-reads-no-waiver', panel(12)],
  [
    '92-member-without-a-purchase-date-is-anchored-on-the-start-date',
    panel(10),
  ],
  ['93-member-with-an-erasure-date-of-null-is-found', panel(9)],
  [
    '94-member-id-in-capitals-is-read-in-lower-case',
    { ...panel(1), path: `${MEMBERS}/${hex(1).toUpperCase()}` },
  ],
  ['95-member-with-no-username-is-found-with-no-name', panel(29)],
  [
    '96-member-id-of-23-characters-is-refused',
    get(`${MEMBERS}/${hex(1).slice(1)}`),
  ],
  [
    '97-member-id-with-a-letter-outside-hex-is-refused',
    get(`${MEMBERS}/${hex(1).slice(1)}g`),
  ],
  ['98-member-id-of-25-characters-is-refused', get(`${MEMBERS}/${hex(1)}0`)],
  ['99-unknown-member-is-not-found', panel(99)],
  ['100-erased-member-is-not-found', panel(25)],
  ['101-member-with-no-membership-is-not-found', panel(27)],
  [
    '102-member-whose-membership-is-not-from-the-billing-provider-is-not-found',
    panel(21),
  ],
  [
    '103-member-whose-membership-is-for-another-entitlement-is-not-found',
    panel(22),
  ],
  ['104-member-whose-membership-is-a-sandbox-one-is-not-found', panel(23)],
  [
    '105-member-whose-membership-is-a-sandbox-one-is-found-in-a-sandbox-process',
    panel(23),
    { env: SANDBOX },
  ],
  [
    '106-member-whose-membership-status-is-outside-the-list-is-not-found',
    panel(24),
  ],
  [
    '107-member-outside-the-markets-of-a-country-team-is-refused-before-the-membership-is-read',
    panel(16),
    { as: COUNTRY('TH') },
  ],
  [
    '108-member-in-the-market-of-a-country-team-is-read',
    panel(1),
    { as: COUNTRY('TH') },
  ],
  [
    '109-member-with-no-market-is-refused-for-a-country-team',
    panel(13),
    { as: COUNTRY('TH') },
  ],
  ['110-member-with-no-market-is-read-by-head-office', panel(13)],
  [
    '111-member-in-a-market-of-the-region-is-read-by-a-region-team',
    panel(18),
    { as: REGION('sea') },
  ],
  [
    '112-member-outside-the-region-is-refused',
    panel(20),
    { as: REGION('sea') },
  ],
  [
    '113-member-is-refused-for-a-country-team-with-no-country',
    panel(1),
    { as: COUNTRY() },
  ],
];

const ROLE_STEPS: Step[] = [
  ['130-summary-refuses-a-custom-role', get(SUMMARY), { as: CUSTOM }],
  ['131-list-refuses-a-custom-role', get(MEMBERS), { as: CUSTOM }],
  ['132-member-refuses-a-custom-role', panel(1), { as: CUSTOM }],
  ['133-summary-lets-a-viewer-in', get(SUMMARY), { as: { role: 'viewer' } }],
  ['134-list-lets-a-viewer-in', get(MEMBERS), { as: { role: 'viewer' } }],
  ['135-member-lets-a-viewer-in', panel(1), { as: { role: 'viewer' } }],
];

const FAILURE_STEPS: Step[] = [
  [
    '140-summary-membership-read-fails-and-answers-500',
    get(SUMMARY),
    { fail: { kind: 'adapter', method: 'listMembers' } },
  ],
  [
    '141-summary-waiver-read-fails-and-answers-500',
    get(SUMMARY),
    { fail: { kind: 'adapter', method: 'waiverRedemptions' } },
  ],
  [
    '142-summary-bonus-read-fails-and-answers-500',
    get(SUMMARY),
    { fail: { kind: 'adapter', method: 'bonusPoints' } },
  ],
  [
    '143-list-membership-read-fails-and-answers-500',
    get(MEMBERS),
    { fail: { kind: 'adapter', method: 'pageMembers' } },
  ],
  [
    '144-list-waiver-read-fails-and-answers-500',
    get(MEMBERS),
    { fail: { kind: 'adapter', method: 'waiverRedemptions' } },
  ],
  [
    '145-list-access-log-write-fails-and-nothing-is-answered-but-500',
    get(MEMBERS),
    { fail: { kind: 'activity' } },
  ],
  [
    '146-member-account-read-fails-and-answers-500',
    panel(1),
    { fail: { kind: 'userRead' } },
  ],
  [
    '147-member-membership-read-fails-and-answers-500',
    panel(1),
    { fail: { kind: 'adapter', method: 'findMembership' } },
  ],
  [
    '148-member-waiver-read-fails-and-answers-500',
    panel(1),
    { fail: { kind: 'adapter', method: 'waiverRedemptions' } },
  ],
  [
    '149-member-bonus-read-fails-and-answers-500',
    panel(1),
    { fail: { kind: 'adapter', method: 'bonusPoints' } },
  ],
  [
    '150-member-access-log-write-fails-and-nothing-is-answered-but-500',
    panel(1),
    { fail: { kind: 'activity' } },
  ],
];

const STEPS: Step[] = [
  ...SUMMARY_STEPS,
  ...LIST_STEPS,
  ...REFUSED_STEPS,
  ...PANEL_STEPS,
  ...ROLE_STEPS,
  ...FAILURE_STEPS,
];

describePgAdminF5Recorded(
  'admin GoGoPass, PG19 recorded parity (#6402 Part 4a)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let userRead: UserReadPort;
    const caller: Row = structuredClone(RECORDING_ADMIN);
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    async function plant(rows: Own): Promise<void> {
      for (const row of rows.User ?? [])
        await insertPgAdminUser(pool, schema, row);
      for (const row of rows.Membership ?? [])
        await insertPgMembership(pool, schema, row);
      for (const row of rows.GoGoPassBenefitRedemption ?? [])
        await insertPgGoGoPassWaiver(pool, schema, row);
      for (const row of rows.Point ?? [])
        await insertPgPoint(pool, schema, row);
    }

    async function unplant(rows: Own): Promise<void> {
      const del = async (table: string, listRows?: Row[]) => {
        if (!listRows || listRows.length === 0) return;
        const ids = listRows.map((r) =>
          (r._id as { toHexString: () => string }).toHexString(),
        );
        await pool.query(
          `DELETE FROM "${schema}"."${table}" WHERE id = ANY($1::text[])`,
          [ids],
        );
      };
      await del('points', rows.Point);
      await del('gogopass_benefit_redemptions', rows.GoGoPassBenefitRedemption);
      await del('memberships', rows.Membership);
      await del('users', rows.User);
    }

    beforeAll(async () => {
      const booted = await bootPgAdminApp({
        modules: [GoGoPassPgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        env: {
          GOGOPASS_BILLING_LEDGER_ENABLED: undefined,
          REVENUECAT_ACCEPTED_ENVIRONMENT: undefined,
          RAILWAY_ENVIRONMENT_NAME: undefined,
        },
        schema,
      });
      closeApp = booted.close;
      pool = booted.pool;
      userRead = booted.app.get(UserReadPort);
      await plant(BASE);
      const runner = pgAdminRecordedHttp(
        () => booted.app.getHttpServer(),
        path.join(__dirname, '../../test-support/recorded/admin-gogopass'),
        { pool: () => pool, schema },
      );
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(unreplayed(), 'admin-gogopass', undefined);
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    it.each(STEPS)('%s', async (name, req, opts: Opts = {}) => {
      jest.useFakeTimers({
        now: NOW,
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
      const run = async () => {
        if (opts?.own) await plant(opts.own);
        try {
          if (opts?.fail?.kind === 'activity') {
            await withRefusedPgWrites(
              pool,
              schema,
              'admin_activity_events',
              null,
              () => replay(name, req),
            );
          } else if (opts?.fail?.kind === 'userRead') {
            const spy = jest
              .spyOn(userRead, 'findGoGoPassMemberById')
              .mockRejectedValueOnce(new Error('pg down'));
            try {
              await replay(name, req);
            } finally {
              spy.mockRestore();
            }
          } else if (opts?.fail?.kind === 'adapter') {
            const spy = jest
              .spyOn(PostgresAdminGoGoPassAdapter.prototype, opts.fail.method)
              .mockRejectedValueOnce(new Error('pg down'));
            try {
              await replay(name, req);
            } finally {
              spy.mockRestore();
            }
          } else {
            await replay(name, req);
          }
        } finally {
          if (opts?.own) await unplant(opts.own);
        }
      };
      try {
        await asCaller(caller, opts?.as ?? {}, () =>
          withEnv(opts?.env ?? {}, run),
        );
      } finally {
        jest.useRealTimers();
      }
    });
  },
);
