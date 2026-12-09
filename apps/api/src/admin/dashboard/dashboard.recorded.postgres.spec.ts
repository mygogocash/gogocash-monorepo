import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  Module,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Types, mongo } from 'mongoose';
import * as path from 'path';
import type { Pool } from 'pg';
import { map } from 'rxjs';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import {
  applyEnvOverrides,
  checkF6Replayed,
  createAdminF6FakeConnectionModule,
  freezeAdminF6Clock,
  replayAdminF6HttpStep,
  startAdminF6HttpApp,
  startAdminF6Postgres,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from 'src/admin/testing/admin-f6-recording.postgres';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import {
  RECORDED_HQ_ADMIN,
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { DashboardController } from './dashboard.controller';
import { DASHBOARD_ENGAGEMENT_PORT_PROVIDER } from './dashboard-engagement.mongo.adapter';
import { DASHBOARD_MEMBERS_PORT_PROVIDER } from './dashboard-members.mongo.adapter';
import { DashboardMoneyPort } from './dashboard-money.port';
import { DASHBOARD_MONEY_PORT_PROVIDER } from './dashboard-money.mongo.adapter';
import { DashboardService } from './dashboard.service';
import { GROWTH_TRUTH_CACHE_KEY } from './growth-truth';

/**
 * #6424 Wave F6: PostgreSQL 19 mirror of `dashboard.recorded.mongo.spec.ts`,
 * replaying every recorded fixture under `admin-dashboard` against real PG 19.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[dashboard recorded postgres spec] skipped: ${skipReason}`);
}

const DIR = path.resolve(
  __dirname,
  '../../test-support/recorded/admin-dashboard',
);
const SCHEMA = 'public';

/**
 * Real BSON-vs-SQL DDL constraints:
 * - `058-insights-share-with-a-fee-that-is-not-finite-leaves-it-out-and-warns.json`:
 *   `fee_rates.system` uses the `exact_decimal` domain which forbids `Infinity`,
 *   and `fee_rates_system_text` CHECK constraint allows only `NULL`, `'number'`,
 *   `'null'`, or `'text'` (see `0034_fee_rates.sql` lines 38-41).
 */
const NOT_POSTGRES = [
  '058-insights-share-with-a-fee-that-is-not-finite-leaves-it-out-and-warns.json',
];

type Row = Record<string, unknown>;

const at = (iso: string, ms = 0) => new Date(Date.parse(iso) + ms);
const HOUR = 3_600_000;
const DAY = 86_400_000;

const NOW_ISO = '2026-11-15T05:00:00.000Z';
const NOW = at(NOW_ISO);
const FROM7 = '2026-11-08T17:00:00.000Z';
const PRIOR7_FROM = '2026-11-01T17:00:00.000Z';
const PRIOR7_TO = '2026-11-08T05:00:00.000Z';
const FROM30 = '2026-10-16T17:00:00.000Z';
const PRIOR30_FROM = '2026-09-16T17:00:00.000Z';
const PRIOR30_TO = '2026-10-16T05:00:00.000Z';
const FROM90 = '2026-08-17T17:00:00.000Z';

const hexId = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const idMaker = (prefix: string) => (n: number) =>
  new Types.ObjectId(hexId(prefix, n));
const userId = idMaker('6402e5');
const conversionId = idMaker('6402c3');
const withdrawId = idMaker('6402a1');
const offerId = idMaker('6402b2');
const questId = idMaker('6402f7');
const linkId = idMaker('6402d4');
const favoriteId = idMaker('6402a8');
const pointId = idMaker('6402a9');
const cashbackId = idMaker('6402aa');
const feeRateId = idMaker('6402ab');

type TableName =
  | 'users'
  | 'user_mycashbacks'
  | 'conversions'
  | 'withdraws'
  | 'quests'
  | 'deeplinks'
  | 'offers'
  | 'favorite_offers'
  | 'points'
  | 'fee_rates';

const user = (
  n: number,
  createdAt: Date | null | undefined,
  over: Row = {},
): Row => ({
  _id: userId(n),
  id_firebase: `synthetic-firebase-${n}`,
  email: `synthetic-${n}@example.invalid`,
  username: `synthetic-user-${n}`,
  market: 'TH',
  ...(createdAt === undefined ? {} : { createdAt }),
  ...over,
});

const USERS: Row[] = [
  user(1, at(FROM30, -1), { provider: 'google', country: 'TH' }),
  user(2, at(FROM30), { provider: 'line', country: 'VN' }),
  user(3, at('2026-10-25T03:00:00.000Z'), {
    provider: 'facebook',
    country: 'SG',
  }),
  user(4, at('2026-11-01T22:30:00.000Z'), { provider: 'apple', country: 'MY' }),
  user(5, at('2026-11-10T08:00:00.000Z'), { provider: 'email', country: 'ID' }),
  user(6, at('2026-11-14T10:00:00.000Z'), { provider: 'phone', country: 'PH' }),
  user(7, NOW, { provider: 'telegram', country: 'KH' }),
  user(8, at(NOW_ISO, 1), { provider: 'firebase', country: 'LA' }),
  user(9, null, { provider: 'kakao', country: 'MM' }),
  user(10, undefined, { provider: 'naver', country: 'JP' }),
  user(11, at(PRIOR30_FROM), { provider: 'google', country: 'TH' }),
  user(12, at(PRIOR30_TO), { provider: 'line', country: 'TH' }),
  user(13, at(PRIOR30_FROM, -1), { provider: 'facebook', country: 'VN' }),
  user(14, at(PRIOR30_TO, 1), { provider: 'apple', country: 'SG' }),
  user(15, at('2026-10-09T05:00:00.000Z'), {
    provider: 'google',
    country: 'TH',
  }),
  user(16, at('2026-10-12T09:00:00.000Z'), { provider: 'line', country: 'TH' }),
  user(17, at('2026-10-15T23:00:00.000Z'), {
    provider: 'email',
    country: 'TH',
  }),
  user(18, at('2026-11-05T05:00:00.000Z'), {
    market: undefined,
    provider: 'google',
    country: 'TH',
  }),
  user(19, at('2026-11-06T05:00:00.000Z'), {
    disabled: true,
    provider: 'line',
  }),
  user(20, at('2026-11-03T05:00:00.000Z'), { market: 'VN', provider: 'line' }),
  user(21, undefined, { market: 'VN', provider: 'line' }),
  user(22, at(NOW_ISO, HOUR), { market: 'VN', provider: 'line' }),
  user(23, at('2026-10-01T05:00:00.000Z'), { market: 'VN', provider: 'line' }),
  user(24, at('2026-11-12T01:00:00.000Z'), {}),
];

const MY_CASHBACK: Row[] = [
  [1, at(FROM30, -1)],
  [2, at(FROM30)],
  [3, at('2026-11-05T05:00:00.000Z')],
  [4, NOW],
  [5, at(PRIOR30_TO)],
  [6, at(PRIOR30_TO, 1)],
  [7, at(PRIOR30_FROM, -1)],
].map(([n, createdAt]) => ({
  _id: cashbackId(n as number),
  buyerId: `synthetic-buyer-${n}`,
  buyerToken: `synthetic-token-${n}`,
  createdAt,
}));

const conv = (n: number, when: string | Date, over: Row = {}): Row => ({
  _id: conversionId(n),
  conversion_id: 800000 + n,
  conversion_status: 'approved',
  currency: 'THB',
  payout: 10,
  sale_amount: 100,
  offer_id: 101,
  offer_name: 'Synthetic Brand 101',
  merchant_id: 1,
  source: 'involve',
  market: 'TH',
  datetime_conversion: typeof when === 'string' ? at(when) : when,
  ...over,
});

const CONVERSIONS: Row[] = [
  conv(1, '2026-11-10T03:00:00.000Z', {
    payout: 12.3456,
    sale_amount: 1000.999,
    user_id: userId(3),
  }),
  conv(2, '2026-11-12T03:00:00.000Z', {
    conversion_status: 'pending',
    payout: 5.5555,
    sale_amount: 200.001,
    user_id: userId(4),
  }),
  conv(3, '2026-11-05T09:00:00.000Z', {
    conversion_status: '  PAID  ',
    payout: '3.3333',
    sale_amount: 99.999,
    offer_id: 102,
    offer_name: 'Synthetic Brand 102',
    source: 'Optimise',
    provider_account: 'acct-b',
    user_id: userId(5),
  }),
  conv(4, '2026-11-06T10:00:00.000Z', {
    conversion_status: 'yet to consume',
    payout: 7.7777,
    sale_amount: 300.3333,
    offer_id: 102,
    offer_name: 'Synthetic Brand 102',
    source: 'accesstrade',
    network_account: 'net-1',
    user_id: 'not-an-object-id',
  }),
  conv(5, '2026-11-07T04:00:00.000Z', {
    currency: ' usd ',
    payout: 9.9999,
    sale_amount: 400.1234,
    offer_id: 103,
    offer_name: 'Synthetic Brand 103',
  }),
  conv(6, '2026-11-08T06:00:00.000Z', {
    currency: ' thb ',
    payout: 1.0049,
    sale_amount: 55.5555,
    offer_id: 103,
    offer_name: 'Synthetic Brand 103',
    user_id: userId(6),
  }),
  conv(7, '2026-11-09T04:00:00.000Z', {
    conversion_status: 'rejected',
    payout: 50,
    sale_amount: 500,
    offer_id: 104,
    offer_name: 'Synthetic Brand 104',
  }),
  conv(8, '2026-11-09T05:00:00.000Z', {
    conversion_status: 'declined',
    offer_id: 104,
    offer_name: 'Synthetic Brand 104',
  }),
  conv(9, '2026-11-09T06:00:00.000Z', {
    conversion_status: 'cancelled',
    offer_id: 104,
    offer_name: 'Synthetic Brand 104',
  }),
  conv(10, '2026-11-09T07:00:00.000Z', {
    conversion_status: 'reversed',
    offer_id: 104,
    offer_name: 'Synthetic Brand 104',
  }),
  conv(11, '2026-11-09T08:00:00.000Z', {
    conversion_status: 'quarantined',
    offer_id: 105,
    offer_name: 'Synthetic Brand 105',
  }),
  conv(12, '2026-11-09T09:00:00.000Z', {
    conversion_status: 'weird_status',
    offer_id: 105,
    offer_name: 'Synthetic Brand 105',
  }),
  conv(13, '2026-11-09T10:00:00.000Z', {
    conversion_status: undefined,
    offer_id: 105,
    offer_name: 'Synthetic Brand 105',
  }),
  conv(14, '2026-11-11T04:00:00.000Z', {
    offer_id: 105,
    offer_name: 'Synthetic Brand 105',
    catalog_offer_id: 101,
    catalog_offer_source: 'involve',
    user_id: userId(7),
    payout: 4.4999,
    sale_amount: 120.0001,
  }),
  conv(15, '2026-11-11T05:00:00.000Z', {
    offer_id: 106,
    offer_name: 'Synthetic Brand 106',
  }),
  conv(16, '2026-11-11T06:00:00.000Z', {
    offer_id: 107,
    offer_name: 'Synthetic Brand 107',
  }),
  conv(17, '2026-11-11T07:00:00.000Z', {
    offer_id: 108,
    offer_name: 'Synthetic Brand 108',
    source: 'optimise',
  }),
  conv(18, '2026-11-11T08:00:00.000Z', {
    offer_id: 109,
    offer_name: 'Synthetic Brand 109',
    source: 'accesstrade',
  }),
  conv(19, '2026-11-11T09:00:00.000Z', {
    offer_id: 110,
    offer_name: 'Synthetic Brand 110',
    source: undefined,
  }),
  conv(20, '2026-11-13T04:00:00.000Z', { payout: 2.5, user_id: userId(3) }),
  conv(21, '2026-11-13T05:00:00.000Z', {
    market: undefined,
    offer_id: 106,
    offer_name: 'Synthetic Brand 106',
  }),
  conv(22, '2026-11-13T06:00:00.000Z', {
    market: 'VN',
    payout: 77.7777,
    sale_amount: 700.7777,
    offer_id: 111,
    offer_name: 'Synthetic Brand 111',
  }),
  conv(23, '2026-11-13T07:00:00.000Z', {
    market: 'SG',
    payout: 66.6666,
    sale_amount: 600.6666,
    offer_id: 112,
    offer_name: 'Synthetic Brand 112',
  }),
  conv(24, '2026-11-11T10:00:00.000Z', {
    quest_synthetic_reward: true,
    payout: 999.99,
    sale_amount: 9999.99,
  }),
  conv(25, '2026-11-11T11:00:00.000Z', {
    offer_name: 'reward_conversion_quest',
    payout: 888.88,
    sale_amount: 8888.88,
  }),
  conv(26, FROM30, { payout: 2.2222, sale_amount: 22.2222 }),
  conv(27, at(FROM30, -1), { payout: 4.4444, sale_amount: 44.4444 }),
  conv(28, NOW, { payout: 6.6669, sale_amount: 66.6669 }),
  conv(29, at(NOW_ISO, 1), { payout: 8.0001, sale_amount: 80.0001 }),
  conv(30, FROM7, { payout: 1.1111, sale_amount: 11.1111 }),
  conv(31, at(FROM7, -1), { payout: 1.2222, sale_amount: 12.2222 }),
  conv(32, PRIOR7_TO, { payout: 1.3333, sale_amount: 13.3333 }),
  conv(33, at(PRIOR7_TO, 1), { payout: 1.4444, sale_amount: 14.4444 }),
  conv(34, PRIOR7_FROM, { payout: 1.5555, sale_amount: 15.5555 }),
  conv(35, FROM90, { payout: 3.1111, sale_amount: 31.1111 }),
  conv(36, at(FROM90, -1), { payout: 3.2222, sale_amount: 32.2222 }),
  conv(37, PRIOR30_FROM, { payout: 6.6666, sale_amount: 60.0001 }),
  conv(38, PRIOR30_TO, { payout: 8.8888, sale_amount: 80.0002 }),
  conv(39, at(PRIOR30_FROM, -1), { payout: 5.1111, sale_amount: 51.1111 }),
  conv(40, at(PRIOR30_TO, 1), { payout: 5.2222, sale_amount: 52.2222 }),
  conv(41, '2026-10-01T05:00:00.000Z', { payout: 9.1111 }),
  conv(42, '2026-09-25T05:00:00.000Z', {
    conversion_status: 'rejected',
    payout: 9.2222,
  }),
  conv(43, '2026-10-05T05:00:00.000Z', { payout: 9.3333 }),
  conv(44, '2025-06-15T04:00:00.000Z', { payout: 20.5555 }),
  conv(45, '2025-12-31T17:00:00.000Z', { payout: 21.5555 }),
  conv(46, '2026-03-20T04:00:00.000Z', { payout: 22.5555 }),
];

const withdraw = (n: number, over: Row = {}): Row => ({
  _id: withdrawId(n),
  status: 'pending',
  currency: 'THB',
  amount_total: 100,
  amount_net: 95,
  market: 'TH',
  createdAt: at(NOW_ISO, -HOUR),
  ...over,
});

const WITHDRAWALS: Row[] = [
  withdraw(1, { amount_total: 1000.555, amount_net: 990.444 }),
  withdraw(2, {
    createdAt: at(NOW_ISO, -DAY),
    amount_total: 500.999,
    amount_net: 495.001,
  }),
  withdraw(3, { createdAt: at(NOW_ISO, -DAY - 1) }),
  withdraw(4, { createdAt: at(NOW_ISO, -2 * DAY) }),
  withdraw(5, { createdAt: at(NOW_ISO, -2 * DAY - 1) }),
  withdraw(6, {
    status: 'approved',
    amount_total: 300.333,
    amount_net: 295.111,
  }),
  withdraw(7, {
    status: 'completed',
    amount_total: 200.222,
    amount_net: 195.222,
  }),
  withdraw(8, { status: 'paid', amount_total: 100.111, amount_net: 95.111 }),
  withdraw(9, { status: 'rejected', amount_total: 50.555 }),
  withdraw(10, { status: 'returned' }),
  withdraw(11, { status: 'declined' }),
  withdraw(12, { status: 'cancelled' }),
  withdraw(13, { status: 'awaiting_payout_details' }),
  withdraw(14, { status: 'weird_status' }),
  withdraw(15, { status: undefined }),
  withdraw(16, { status: 'Pending' }),
  withdraw(17, {
    status: '  approved  ',
    amount_total: '123.456',
    amount_net: '120.001',
  }),
  withdraw(18, { currency: 'USD', amount_total: 70.7777 }),
  withdraw(19, { market: 'VN', amount_total: 60.6666 }),
  withdraw(20, { market: undefined, amount_total: 61.6666 }),
  withdraw(30, {
    status: 'awaiting_payout_details',
    amount_total: 500.555,
    parent_withdraw_id: null,
  }),
  withdraw(31, {
    status: 'awaiting_payout_details',
    currency: 'USD',
    amount_total: 77.777,
  }),
  withdraw(32, {
    status: 'awaiting_payout_details',
    market: 'VN',
    amount_total: 333.333,
  }),
  withdraw(33, {
    status: 'awaiting_payout_details',
    parent_withdraw_id: withdrawId(30),
    amount_total: 400.4,
  }),
  withdraw(34, {
    status: 'awaiting_payout_details',
    mycashback_voided_at: at('2026-11-14T00:00:00.000Z'),
    amount_total: 444.444,
  }),
  withdraw(40, {
    parent_withdraw_id: withdrawId(30),
    amount_total: 100.999,
    status: 'pending',
  }),
  withdraw(41, {
    parent_withdraw_id: withdrawId(30),
    amount_total: 22.222,
    status: ' Awaiting_Payout_Details ',
  }),
  withdraw(42, {
    parent_withdraw_id: withdrawId(30),
    amount_total: 33.333,
    status: 'rejected',
  }),
  withdraw(43, {
    parent_withdraw_id: withdrawId(30),
    amount_total: 44.444,
    status: 'pending',
    mycashback_voided_at: at('2026-11-14T00:00:00.000Z'),
  }),
  withdraw(44, {
    parent_withdraw_id: withdrawId(32),
    amount_total: 55.555,
    status: 'pending',
    market: 'VN',
  }),
];

const quest = (n: number, start: Date, end: Date): Row => ({
  _id: questId(n),
  title: `Synthetic Quest ${n}`,
  start_date: start,
  end_date: end,
});
const QUESTS: Row[] = [
  quest(1, at(NOW_ISO, -10 * DAY), at(NOW_ISO, 10 * DAY)),
  quest(2, at(NOW_ISO, 5 * DAY), at(NOW_ISO, 20 * DAY)),
  quest(3, at(NOW_ISO, -60 * DAY), at(NOW_ISO, -40 * DAY)),
  quest(4, at(NOW_ISO, -45 * DAY), at(NOW_ISO, -20 * DAY)),
  quest(5, NOW, at(NOW_ISO, 3 * DAY)),
  quest(6, at(NOW_ISO, -3 * DAY), NOW),
];

const link = (n: number, over: Row): Row => ({
  _id: linkId(n),
  source: 'involve',
  createdAt: at('2026-09-01T05:00:00.000Z'),
  ...over,
});
const DEEPLINKS: Row[] = [
  link(1, {
    offer_id: 101,
    merchant_id: 1,
    user_id: userId(3),
    click_date: [
      at(FROM30),
      at('2026-11-01T03:00:00.000Z'),
      at(FROM30, -1),
      at('2026-11-14T05:00:00.000Z'),
    ],
  }),
  link(2, {
    offer_id: 102,
    merchant_id: 2,
    source: 'Optimise',
    user_id: userId(4),
    click_date: [at('2026-11-02T01:00:00.000Z'), NOW, at(NOW_ISO, 1)],
  }),
  link(3, {
    offer_id: 103,
    merchant_id: 3,
    user_id: null,
    click_date: [at('2026-11-03T04:00:00.000Z')],
  }),
  ...[104, 105, 106, 107, 108, 109, 110].map((offerNo, i) =>
    link(4 + i, {
      offer_id: offerNo,
      merchant_id: offerNo - 100,
      user_id: userId(30 + i),
      click_date: [at('2026-11-04T04:00:00.000Z', i * HOUR)],
    }),
  ),
  link(11, {
    offer_id: 101,
    merchant_id: 1,
    user_id: userId(3),
    click_date: [at('2026-08-01T05:00:00.000Z')],
  }),
  link(12, {
    source: undefined,
    offer_id: 101,
    merchant_id: 1,
    user_id: userId(17),
    createdAt: at('2026-11-12T05:00:00.000Z'),
  }),
];

const offer = (n: number, over: Row = {}): Row => ({
  _id: offerId(n),
  offer_id: 100 + n,
  source: 'involve',
  status: 'live',
  offer_name: `Synthetic Brand ${100 + n}`,
  banner: `https://img.example.invalid/banner-${100 + n}.png`,
  tracking_link: `https://track.example.invalid/${100 + n}`,
  commission_store: 5,
  merchant_domains: [`shop${100 + n}.example.invalid`],
  categories: `category-${String(n).padStart(2, '0')}`,
  logo_desktop: `https://img.example.invalid/logo-${100 + n}.png`,
  createdAt: at('2026-08-01T05:00:00.000Z'),
  ...over,
});
const OFFERS: Row[] = [
  offer(1),
  offer(2, { disabled: true, banner: '', logo_desktop: undefined }),
  offer(3, {
    banner: undefined,
    tracking_link: '',
    commission_store: 'abc',
    merchant_domains: [],
    logo_desktop: undefined,
  }),
  offer(4, { status: 'pending_review' }),
  offer(5, { partner_availability: 'unavailable' }),
  offer(6, { cashback_allowed: false }),
  offer(7, { merchant_domains: ['  ', 5] }),
  offer(8, {
    source: 'optimise',
    logo_desktop: undefined,
    banner: 'https://img.example.invalid/shared.png',
    logo_circle: 'https://img.example.invalid/shared.png',
  }),
  offer(9, { source: 'accesstrade' }),
  offer(10, { source: undefined, categories: undefined }),
  offer(11, { categories: undefined }),
];

const favorite = (
  n: number,
  offer_: Types.ObjectId,
  when: string | Date,
): Row => ({
  _id: favoriteId(n),
  offer_id: offer_,
  user_id: userId(40 + n),
  createdAt: typeof when === 'string' ? at(when) : when,
});
const FAVORITES: Row[] = [
  ...[
    [1, 5],
    [2, 4],
    [3, 3],
    [4, 2],
    [5, 2],
    [6, 1],
    [7, 1],
    [8, 1],
    [9, 1],
    [10, 1],
  ].flatMap(([offerNo, count]) =>
    Array.from({ length: count }, (_, i) =>
      favorite(
        offerNo * 10 + i,
        offerId(offerNo),
        at('2026-11-02T05:00:00.000Z', (offerNo * 10 + i) * HOUR),
      ),
    ),
  ),
  favorite(200, offerId(0), '2026-11-03T05:00:00.000Z'),
  favorite(201, offerId(1), FROM30),
  favorite(202, offerId(1), at(FROM30, -1)),
  favorite(203, offerId(1), NOW),
];

const point = (n: number, over: Row): Row => ({
  _id: pointId(n),
  type: 'add',
  action: 'checkin',
  point: 1,
  user_id: userId(3),
  createdAt: at('2026-11-02T05:00:00.000Z'),
  ...over,
});
const POINTS: Row[] = [
  point(1, { action: 'purchase', point: 10.5 }),
  point(2, { action: 'purchase_balance_only', point: 20.25 }),
  point(3, { action: 'reward_quest_social:fb', point: 5, user_id: userId(4) }),
  point(4, { action: 'checkin', point: '7.5', user_id: userId(4) }),
  point(5, { action: 'daily', point: 3, user_id: userId(5), createdAt: NOW }),
  point(6, {
    action: 'purchase',
    point: 4,
    user_id: userId(6),
    createdAt: at(FROM30),
  }),
  point(7, { action: 'purchase', point: 99, createdAt: at(FROM30, -1) }),
  point(8, { type: 'remove', action: 'adjustment', point: 2.5 }),
  point(9, {
    type: 'remove',
    action: 'adjustment',
    point: 1.5,
    createdAt: at(NOW_ISO, 1),
  }),
  point(10, { type: 'hold', action: 'hold', point: 8 }),
  point(11, { user_id: userId(15), createdAt: at('2026-11-12T05:00:00.000Z') }),
];

const FEE_RATE: Row[] = [
  {
    _id: feeRateId(1),
    system: 30,
    max_cap: 400,
    createdAt: at('2026-08-01T05:00:00.000Z'),
  },
];
const FEE_RATE_NO_CAP: Row[] = [
  { _id: feeRateId(2), system: 30, createdAt: at('2026-08-01T05:00:00.000Z') },
];
const FEE_RATE_TEXT: Row[] = [
  {
    _id: feeRateId(3),
    system: 'thirty',
    max_cap: 400,
    createdAt: at('2026-08-01T05:00:00.000Z'),
  },
];

const CACHED_GROWTH_BLOCK = {
  definitions_status: 'proposed_founder_signoff_pending',
  computed_at: '2026-11-15T04:55:00.000Z',
  window: { from: '2026-10-16T04:55:00.000Z', to: '2026-11-15T04:55:00.000Z' },
  registered_users: 123456,
  mau: 111,
  monthly_shoppers: 22,
  d30_retention: {
    cohort_from: '2026-10-09T04:55:00.000Z',
    cohort_to: '2026-10-16T04:55:00.000Z',
    cohort_size: 3,
    retained: null,
    rate_pct: null,
    reason: 'cohort_too_small',
  },
  activity_basis: { collections: ['cached'], note: 'a block the cache held' },
  cache_ttl_seconds: 600,
};

const STATS = '/admin/dashboard/stats';
const SUMMARY = '/admin/dashboard/summary';
const INSIGHTS = '/admin/dashboard/insights';
const NUMBERS = '/admin/dashboard/numbers';
const get = (
  pathStr: string,
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: pathStr,
  ...(headers ? { headers } : {}),
});

const TH_SCOPE = { kind: 'country', countryCodes: ['TH'] };
const VN_SCOPE = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_SCOPE = { kind: 'country', countryCodes: [] };
const UNKNOWN_REGION_SCOPE = { kind: 'region', regionIds: ['no-such-region'] };

const cacheCalls = callLog();
const cacheStore = new Map<string, unknown>();
const cacheFault = { get: false, set: false };
const cacheStandIn = {
  get: async (cacheKey: string) => {
    cacheCalls.record('get', cacheKey);
    if (cacheFault.get) throw new Error('cache read down');
    return cacheStore.get(cacheKey);
  },
  set: async (cacheKey: string, value: unknown, ttl?: number) => {
    cacheCalls.record('set', cacheKey, ttl);
    if (cacheFault.set) throw new Error('cache write down');
    cacheStore.set(cacheKey, value);
  },
};

const orderStatusKeys = {
  intercept: (_context: ExecutionContext, next: CallHandler) =>
    next.handle().pipe(
      map((body: unknown) => {
        const byStatus = (body as { conversionsByStatus?: unknown } | null)
          ?.conversionsByStatus;
        if (!byStatus || typeof byStatus !== 'object') return body;
        return {
          ...(body as object),
          conversionsByStatus: Object.fromEntries(
            Object.entries(byStatus).sort(([a], [b]) => a.localeCompare(b)),
          ),
        };
      }),
    ),
};

const FakeConnModule = createAdminF6FakeConnectionModule();

@Module({
  imports: [FakeConnModule, DataAccessModule, AdminScopeModule],
  controllers: [DashboardController],
  providers: [
    DashboardService,
    DASHBOARD_MEMBERS_PORT_PROVIDER,
    DASHBOARD_MONEY_PORT_PROVIDER,
    DASHBOARD_ENGAGEMENT_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: CACHE_MANAGER, useValue: cacheStandIn },
    { provide: APP_INTERCEPTOR, useValue: orderStatusKeys },
  ],
})
class DashboardRecordedPostgresModule {}

function idHex(value: unknown, fallback = '000000000000000000000000'): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  return fallback;
}

function parseDate(value: unknown): {
  ts: string | null;
  kind: string | null;
  raw: string | null;
} {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return { ts: value.toISOString(), kind: 'date', raw: null };
  }
  if (value === null) return { ts: null, kind: 'null', raw: null };
  if (typeof value === 'string') {
    return { ts: null, kind: 'text', raw: JSON.stringify(value) };
  }
  return { ts: null, kind: null, raw: null };
}

function encodeScalarNumber(
  row: Row,
  field: string,
  nullKeys: string[],
  absentKeys: string[],
): { num: number; kind: string | null; raw: string | null } {
  if (!Object.prototype.hasOwnProperty.call(row, field)) {
    absentKeys.push(field);
    return { num: 0, kind: null, raw: null };
  }
  const v = row[field];
  if (v === null) {
    nullKeys.push(field);
    return { num: 0, kind: 'null', raw: null };
  }
  if (typeof v === 'number') {
    return { num: v, kind: 'number', raw: null };
  }
  if (typeof v === 'boolean') {
    return { num: 0, kind: 'boolean', raw: JSON.stringify(v) };
  }
  if (v instanceof Date) {
    return { num: 0, kind: 'date', raw: JSON.stringify(v.toISOString()) };
  }
  if (typeof v === 'string') {
    return { num: 0, kind: 'string', raw: JSON.stringify(v) };
  }
  return { num: 0, kind: null, raw: null };
}

let synthSeq = 0;

async function insertRows(
  pool: Pool,
  table: TableName,
  rows: Row[],
): Promise<void> {
  const tbl = (name: string) => pgTable(name, SCHEMA);
  for (const row of rows) {
    synthSeq += 1;
    const id = idHex(row._id, synthSeq.toString(16).padStart(24, '0'));
    switch (table) {
      case 'users': {
        const dt = parseDate(row.createdAt);
        const countryKind =
          row.country === null
            ? 'null'
            : typeof row.country === 'string'
              ? 'string'
              : null;
        await pool.query(
          pgSql`INSERT INTO ${tbl('users')} (
            id, id_firebase, email, username, market, provider,
            country, country_kind, disabled, created_at, created_at_kind, created_at_raw
          ) VALUES (
            ${id},
            ${(row.id_firebase as string | undefined) ?? `fb-${synthSeq}`},
            ${(row.email as string | undefined) ?? null},
            ${(row.username as string | undefined) ?? null},
            ${(row.market as string | null | undefined) ?? null},
            ${typeof row.provider === 'string' ? row.provider : null},
            ${typeof row.country === 'string' ? row.country : null},
            ${countryKind},
            ${typeof row.disabled === 'boolean' ? row.disabled : null},
            ${dt.ts}::timestamptz,
            ${dt.kind},
            ${dt.raw}::jsonb
          )`.compile(),
        );
        break;
      }
      case 'user_mycashbacks': {
        const dt = parseDate(row.createdAt);
        await pool.query(
          pgSql`INSERT INTO ${tbl('user_mycashbacks')} (
            id, buyer_id, buyer_token, balance_stored, banned_stored,
            created_at, created_at_kind, created_at_raw
          ) VALUES (
            ${id},
            ${(row.buyerId as string | undefined) ?? `buyer-${synthSeq}`},
            ${(row.buyerToken as string | undefined) ?? null},
            ${false},
            ${false},
            ${dt.ts}::timestamptz,
            ${dt.kind},
            ${dt.raw}::jsonb
          )`.compile(),
        );
        break;
      }
      case 'conversions': {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];

        const hasOfferId = 'offer_id' in row && row.offer_id !== undefined;
        if (!hasOfferId) absentKeys.push('offer_id');
        const hasMerchantId =
          'merchant_id' in row && row.merchant_id !== undefined;
        if (!hasMerchantId) absentKeys.push('merchant_id');

        const hasOfferName =
          'offer_name' in row && row.offer_name !== undefined;
        if (!hasOfferName) absentKeys.push('offer_name');
        else if (row.offer_name === null) nullKeys.push('offer_name');

        const hasUserId = 'user_id' in row && row.user_id !== undefined;
        if (!hasUserId) absentKeys.push('user_id');
        else if (row.user_id === null) nullKeys.push('user_id');

        const hasStatus =
          'conversion_status' in row && row.conversion_status !== undefined;
        if (!hasStatus) absentKeys.push('conversion_status');
        else if (row.conversion_status === null) {
          nullKeys.push('conversion_status');
        }

        const hasCurr = 'currency' in row && row.currency !== undefined;
        if (!hasCurr) absentKeys.push('currency');
        else if (row.currency === null) nullKeys.push('currency');

        const hasDt =
          'datetime_conversion' in row && row.datetime_conversion !== undefined;
        const dtIsText = typeof row.datetime_conversion === 'string';
        if (!hasDt) absentKeys.push('datetime_conversion');
        else if (row.datetime_conversion === null) {
          nullKeys.push('datetime_conversion');
        }

        const payout = encodeScalarNumber(row, 'payout', nullKeys, absentKeys);
        const sale = encodeScalarNumber(
          row,
          'sale_amount',
          nullKeys,
          absentKeys,
        );

        await pool.query(
          pgSql`INSERT INTO ${tbl('conversions')} (
            id, conversion_id, offer_id, merchant_id,
            source, provider_account, network_account,
            offer_name, market,
            user_id, user_id_kind, user_id_raw, aff_sub1,
            conversion_status, currency,
            sale_amount, sale_amount_kind, sale_amount_raw,
            payout, payout_kind, payout_raw,
            quest_synthetic_reward,
            catalog_offer_id, catalog_offer_source,
            datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
            stored_absent_keys, stored_null_keys
          ) VALUES (
            ${id},
            ${Number(row.conversion_id ?? 900_000 + synthSeq)},
            ${hasOfferId && typeof row.offer_id === 'number' ? row.offer_id : 0},
            ${hasMerchantId && typeof row.merchant_id === 'number' ? row.merchant_id : 0},
            ${typeof row.source === 'string' ? row.source : null},
            ${typeof row.provider_account === 'string' ? row.provider_account : null},
            ${typeof row.network_account === 'string' ? row.network_account : null},
            ${String(row.offer_name ?? 'Synthetic Brand')},
            ${typeof row.market === 'string' ? row.market : null},
            ${idHex(row.user_id, `c000${synthSeq.toString(16).padStart(20, '0')}`)},
            ${row.user_id instanceof Types.ObjectId ? 'objectid' : typeof row.user_id === 'string' ? 'string' : 'null'},
            ${!hasUserId || row.user_id instanceof Types.ObjectId || row.user_id === null ? null : JSON.stringify(row.user_id)}::jsonb,
            ${typeof row.aff_sub1 === 'string' ? row.aff_sub1 : null},
            ${hasStatus && typeof row.conversion_status === 'string' ? row.conversion_status : 'unknown'},
            ${hasCurr && typeof row.currency === 'string' ? row.currency : ''},
            ${sale.num},
            ${sale.kind},
            ${sale.raw}::jsonb,
            ${payout.num},
            ${payout.kind},
            ${payout.raw}::jsonb,
            ${typeof row.quest_synthetic_reward === 'boolean' ? row.quest_synthetic_reward : null},
            ${typeof row.catalog_offer_id === 'number' ? row.catalog_offer_id : null},
            ${typeof row.catalog_offer_source === 'string' ? row.catalog_offer_source : null},
            ${hasDt && !dtIsText && row.datetime_conversion instanceof Date ? row.datetime_conversion.toISOString() : new Date(0).toISOString()}::timestamptz,
            ${dtIsText ? 'string' : hasDt && row.datetime_conversion instanceof Date ? 'date' : null},
            ${dtIsText ? JSON.stringify(row.datetime_conversion) : null}::jsonb,
            ${absentKeys.length ? absentKeys : null}::text[],
            ${nullKeys.length ? nullKeys : null}::text[]
          )`.compile(),
        );
        break;
      }
      case 'withdraws': {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        const hasStatus = 'status' in row && row.status !== undefined;
        if (!hasStatus) absentKeys.push('status');
        else if (row.status === null) nullKeys.push('status');

        const hasCurr = 'currency' in row && row.currency !== undefined;
        if (!hasCurr) absentKeys.push('currency');
        else if (row.currency === null) nullKeys.push('currency');

        const hasParent =
          'parent_withdraw_id' in row && row.parent_withdraw_id !== undefined;
        if (!hasParent) absentKeys.push('parent_withdraw_id');
        else if (row.parent_withdraw_id === null) {
          nullKeys.push('parent_withdraw_id');
        }

        const hasCreated = 'createdAt' in row && row.createdAt !== undefined;
        const createdIsText = typeof row.createdAt === 'string';
        if (!hasCreated) absentKeys.push('created_at');
        else if (row.createdAt === null) nullKeys.push('created_at');

        const tot = encodeScalarNumber(
          row,
          'amount_total',
          nullKeys,
          absentKeys,
        );
        const net = encodeScalarNumber(row, 'amount_net', nullKeys, absentKeys);

        await pool.query(
          pgSql`INSERT INTO ${tbl('withdraws')} (
            id, user_id, user_id_kind, user_id_raw, status, method, conversion_id,
            amount_total, amount_total_raw,
            amount_net, amount_net_kind, amount_net_raw,
            percent_fee, currency, market, parent_withdraw_id,
            mycashback_voided_at,
            created_at, created_at_kind, created_at_raw,
            stored_absent_keys, stored_null_keys
          ) VALUES (
            ${id},
            ${idHex(row.user_id, `a100${synthSeq.toString(16).padStart(20, '0')}`)},
            ${row.user_id instanceof Types.ObjectId ? 'objectid' : typeof row.user_id === 'string' ? 'string' : 'null'},
            ${typeof row.user_id === 'string' ? JSON.stringify(row.user_id) : null}::jsonb,
            ${hasStatus && typeof row.status === 'string' ? row.status : 'unknown'},
            ${String(row.method ?? 'bank')},
            ${[] as number[]}::bigint[],
            ${tot.num},
            ${tot.raw}::jsonb,
            ${net.num},
            ${net.kind},
            ${net.raw}::jsonb,
            ${Number(row.percent_fee ?? 0)},
            ${hasCurr && typeof row.currency === 'string' ? row.currency : 'THB'},
            ${typeof row.market === 'string' ? row.market : null},
            ${hasParent && row.parent_withdraw_id !== null ? idHex(row.parent_withdraw_id) : null},
            ${row.mycashback_voided_at instanceof Date ? row.mycashback_voided_at.toISOString() : null}::timestamptz,
            ${hasCreated && row.createdAt instanceof Date ? row.createdAt.toISOString() : null}::timestamptz,
            ${createdIsText ? 'string' : hasCreated && row.createdAt instanceof Date ? 'date' : null},
            ${createdIsText ? JSON.stringify(row.createdAt) : null}::jsonb,
            ${absentKeys.length ? absentKeys : null}::text[],
            ${nullKeys.length ? nullKeys : null}::text[]
          )`.compile(),
        );
        break;
      }
      case 'quests': {
        const s = parseDate(row.start_date);
        const e = parseDate(row.end_date);
        await pool.query(
          pgSql`INSERT INTO ${tbl('quests')} (
            id, title, start_date, start_date_kind, start_date_raw,
            end_date, end_date_kind, end_date_raw
          ) VALUES (
            ${id},
            ${(row.title as string | undefined) ?? `Quest ${synthSeq}`},
            ${s.ts}::timestamptz,
            ${s.kind},
            ${s.raw}::jsonb,
            ${e.ts}::timestamptz,
            ${e.kind},
            ${e.raw}::jsonb
          )`.compile(),
        );
        break;
      }
      case 'deeplinks': {
        const dt = parseDate(row.createdAt);
        const isClickArray = Array.isArray(row.click_date);
        const clickArray = isClickArray
          ? (row.click_date as Date[]).map((d) => d.toISOString())
          : null;
        const clickKind = isClickArray ? 'array' : null;
        const srcKind =
          row.source === null
            ? 'null'
            : typeof row.source === 'string'
              ? 'string'
              : null;
        const userIdIsObj = row.user_id instanceof Types.ObjectId;
        await pool.query(
          pgSql`INSERT INTO ${tbl('deeplinks')} (
            id, source, source_kind, offer_id, offer_id_kind, merchant_id,
            user_id, user_id_kind, click_date, click_date_kind, created_at
          ) VALUES (
            ${id},
            ${typeof row.source === 'string' ? row.source : null},
            ${srcKind},
            ${typeof row.offer_id === 'number' ? row.offer_id : null},
            ${typeof row.offer_id === 'number' ? 'number' : null},
            ${typeof row.merchant_id === 'number' ? row.merchant_id : null},
            ${userIdIsObj ? (row.user_id as Types.ObjectId).toHexString() : null},
            ${userIdIsObj ? 'objectid' : row.user_id === null ? 'null' : null},
            ${clickArray}::timestamptz[],
            ${clickKind},
            ${dt.ts}::timestamptz
          )`.compile(),
        );
        break;
      }
      case 'offers': {
        const nullKeys: string[] = [];
        for (const k of [
          'logo_desktop',
          'logo_mobile',
          'logo_circle',
          'logo',
          'banner',
          'banner_mobile',
        ]) {
          if (k in row && row[k] === null) nullKeys.push(k);
        }
        const commVal = row.commission_store;
        let commNum: string | null = null;
        let commKind: string | null = null;
        let commRaw: string | null = null;
        if (typeof commVal === 'number') {
          commNum = String(commVal);
          commKind = Number.isInteger(commVal) ? 'int' : 'double';
        } else if (typeof commVal === 'string') {
          commKind = 'string';
          commRaw = JSON.stringify(commVal);
        } else if (commVal === null) {
          commKind = 'null';
        }
        const domains = Array.isArray(row.merchant_domains)
          ? (row.merchant_domains as unknown[]).map((d) =>
              typeof d === 'string' ? d : '',
            )
          : null;
        const srcKind =
          row.source === null
            ? 'null'
            : typeof row.source === 'string'
              ? 'string'
              : null;
        const hasOfferId = typeof row.offer_id === 'number';
        await pool.query(
          pgSql`INSERT INTO ${tbl('offers')} (
            id, offer_id, offer_id_kind, source, source_kind,
            offer_name, offer_name_display,
            disabled, status, partner_availability, cashback_allowed,
            banner, banner_mobile, logo, logo_desktop, logo_mobile, logo_circle,
            tracking_link, commission_store, commission_store_kind, commission_store_raw,
            merchant_domains, categories, stored_null_keys
          ) VALUES (
            ${id},
            ${hasOfferId ? (row.offer_id as number) : synthSeq + 100000},
            ${hasOfferId ? 'number' : null},
            ${typeof row.source === 'string' ? row.source : null},
            ${srcKind},
            ${(row.offer_name as string | undefined) ?? null},
            ${(row.offer_name_display as string | null | undefined) ?? null},
            ${typeof row.disabled === 'boolean' ? row.disabled : null},
            ${(row.status as string | undefined) ?? null},
            ${(row.partner_availability as string | undefined) ?? null},
            ${typeof row.cashback_allowed === 'boolean' ? row.cashback_allowed : null},
            ${(row.banner as string | null | undefined) ?? null},
            ${(row.banner_mobile as string | null | undefined) ?? null},
            ${(row.logo as string | null | undefined) ?? null},
            ${(row.logo_desktop as string | null | undefined) ?? null},
            ${(row.logo_mobile as string | null | undefined) ?? null},
            ${(row.logo_circle as string | null | undefined) ?? null},
            ${(row.tracking_link as string | null | undefined) ?? null},
            ${commNum}::numeric,
            ${commKind},
            ${commRaw}::jsonb,
            ${domains}::text[],
            ${(row.categories as string | null | undefined) ?? null},
            ${nullKeys.length ? nullKeys : null}
          )`.compile(),
        );
        break;
      }
      case 'favorite_offers': {
        const dt = parseDate(row.createdAt);
        const offerPresent = 'offer_id' in row;
        const offerIsObj = row.offer_id instanceof Types.ObjectId;
        await pool.query(
          pgSql`INSERT INTO ${tbl('favorite_offers')} (
            id, offer_id, offer_id_present, offer_id_kind, user_id,
            created_at, created_at_kind, created_at_raw
          ) VALUES (
            ${id},
            ${offerIsObj ? (row.offer_id as Types.ObjectId).toHexString() : null},
            ${offerPresent},
            ${offerIsObj ? 'objectid' : null},
            ${idHex(row.user_id)},
            ${dt.ts}::timestamptz,
            ${dt.kind},
            ${dt.raw}::jsonb
          )`.compile(),
        );
        break;
      }
      case 'points': {
        const dt = parseDate(row.createdAt);
        const userIdIsObj = row.user_id instanceof Types.ObjectId;
        const ptVal = row.point;
        let ptNum = 0;
        let ptKind: string | null = 'number';
        let ptRaw: string | null = null;
        if (typeof ptVal === 'number') {
          ptNum = ptVal;
          ptKind = 'number';
        } else if (ptVal instanceof Types.Decimal128) {
          ptNum = Number(ptVal.toString());
          ptKind = 'decimal';
        } else if (ptVal instanceof mongo.Long) {
          ptNum = ptVal.toNumber();
          ptKind = 'long';
        } else if (typeof ptVal === 'string') {
          ptKind = 'string';
          ptRaw = JSON.stringify(ptVal);
        }
        await pool.query(
          pgSql`INSERT INTO ${tbl('points')} (
            id, user_id, user_id_kind, point, point_kind, point_raw,
            type, action, created_at, created_at_kind, created_at_raw
          ) VALUES (
            ${id},
            ${userIdIsObj ? (row.user_id as Types.ObjectId).toHexString() : String(row.user_id)},
            ${userIdIsObj ? 'objectid' : 'string'},
            ${ptNum},
            ${ptKind},
            ${ptRaw}::jsonb,
            ${(row.type as string | undefined) ?? '__absent__'},
            ${(row.action as string | undefined) ?? '__absent__'},
            ${dt.ts}::timestamptz,
            ${dt.kind},
            ${dt.raw}::jsonb
          )`.compile(),
        );
        break;
      }
      case 'fee_rates': {
        const hasSys = 'system' in row && row.system !== undefined;
        const sysVal = hasSys ? row.system : undefined;
        const sysNull = hasSys && sysVal === null;
        const sysText = hasSys && sysVal !== null && typeof sysVal !== 'number';
        const sysNum = typeof sysVal === 'number' ? sysVal : null;

        const hasCap = 'max_cap' in row && row.max_cap !== undefined;
        const capVal = hasCap ? row.max_cap : undefined;
        const capNull = hasCap && capVal === null;
        const capText = hasCap && capVal !== null && typeof capVal !== 'number';
        const capNum = typeof capVal === 'number' ? capVal : null;

        await pool.query(
          pgSql`INSERT INTO ${tbl('fee_rates')} (
            id, system, system_stored, system_kind, system_raw,
            max_cap, max_cap_stored, max_cap_kind, max_cap_raw
          ) VALUES (
            ${id},
            ${sysNum},
            ${hasSys ? true : null},
            ${sysNull ? 'null' : sysText ? 'text' : sysNum !== null ? 'number' : null},
            ${sysText ? String(sysVal) : null},
            ${capNum},
            ${hasCap ? true : null},
            ${capNull ? 'null' : capText ? 'text' : capNum !== null ? 'number' : null},
            ${capText ? String(capVal) : null}
          )`.compile(),
        );
        break;
      }
    }
  }
}

const SEED_TABLES: Array<[TableName, Row[]]> = [
  ['users', USERS],
  ['user_mycashbacks', MY_CASHBACK],
  ['conversions', CONVERSIONS],
  ['withdraws', WITHDRAWALS],
  ['quests', QUESTS],
  ['deeplinks', DEEPLINKS],
  ['offers', OFFERS],
  ['favorite_offers', FAVORITES],
  ['points', POINTS],
  ['fee_rates', FEE_RATE],
];

describePostgres(
  'admin dashboard routes, recorded responses on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);
    freezeAdminF6Clock(NOW);

    let pg: AdminF6PostgresHandle;
    let boot: Awaited<ReturnType<typeof startAdminF6HttpApp>>;
    let restoreEnv: () => void;
    const caller: Record<string, unknown> = {};
    const replayed = new Set<string>();

    const resetAllTables = async () => {
      synthSeq = 0;
      await pg.pool.query(
        `TRUNCATE TABLE "${SCHEMA}".users, "${SCHEMA}".user_mycashbacks, "${SCHEMA}".conversions, "${SCHEMA}".withdraws, "${SCHEMA}".quests, "${SCHEMA}".deeplinks, "${SCHEMA}".offers, "${SCHEMA}".favorite_offers, "${SCHEMA}".points, "${SCHEMA}".fee_rates, "${SCHEMA}".admin_activity_events RESTART IDENTITY CASCADE`,
      );
      for (const [table, rows] of SEED_TABLES) {
        await insertRows(pg.pool, table, rows);
      }
    };

    beforeAll(async () => {
      pg = await startAdminF6Postgres(SCHEMA, 8);
      restoreEnv = applyEnvOverrides({
        DATA_STORE: 'postgres',
        POSTGRES_URL: pg.postgresUrl,
        MAX_CAP_ENFORCE_FROM: undefined,
        UPSIZE_MAX_CAP_ENFORCE_FROM: undefined,
      });
      await resetAllTables();
      boot = await startAdminF6HttpApp({
        pool: pg.pool,
        modules: [DashboardRecordedPostgresModule],
        guards: [AuthAdminGuard, WebMcpBudgetGuard, RateLimitGuard],
        user: caller,
      });
    });

    afterAll(async () => {
      await boot?.app.close();
      restoreEnv?.();
      await pg?.stop();
      for (const f of NOT_POSTGRES) replayed.add(f);
      checkF6Replayed(DIR, replayed);
    });

    type Undo = () => Promise<void> | void;
    type StepContext = { hooks: PgQueryHook[] };
    type Setup = (ctx: StepContext) => Promise<Undo | void> | Undo | void;
    type Step = { slug: string; request: RecordedRequest; setup?: Setup };

    const together =
      (...setups: Setup[]): Setup =>
      async (ctx) => {
        const undos: Undo[] = [];
        const undoAll = async () => {
          for (const undo of undos.reverse()) await undo();
        };
        try {
          for (const setup of setups) {
            const undo = await setup(ctx);
            if (undo) undos.push(undo);
          }
        } catch (error) {
          await undoAll();
          throw error;
        }
        return undoAll;
      };

    const asRole =
      (role: string): Setup =>
      () => {
        caller.role = role;
      };
    const asScope =
      (scope: Record<string, unknown>): Setup =>
      () => {
        caller.scope = scope;
      };
    const withNoSubject: Setup = () => {
      delete caller.sub;
    };

    const withExtra =
      (table: TableName, rows: () => Row[]): Setup =>
      async () => {
        const added = rows();
        await insertRows(pg.pool, table, added);
        return async () => {
          const ids = added.map((r) => idHex(r._id));
          await pg.pool.query(
            `DELETE FROM "${SCHEMA}".${table} WHERE id = ANY($1::text[])`,
            [ids],
          );
        };
      };

    const withoutTableRows =
      (table: TableName, whereSql = 'TRUE'): Setup =>
      async () => {
        await pg.pool.query(
          `DELETE FROM "${SCHEMA}".${table} WHERE ${whereSql}`,
        );
        return async () => {
          await pg.pool.query(`TRUNCATE TABLE "${SCHEMA}".${table} CASCADE`);
          const base = SEED_TABLES.find(([t]) => t === table)?.[1] ?? [];
          await insertRows(pg.pool, table, base);
        };
      };

    const emptyDatabase: Setup = async () => {
      await pg.pool.query(
        `TRUNCATE TABLE "${SCHEMA}".users, "${SCHEMA}".user_mycashbacks, "${SCHEMA}".conversions, "${SCHEMA}".withdraws, "${SCHEMA}".quests, "${SCHEMA}".deeplinks, "${SCHEMA}".offers, "${SCHEMA}".favorite_offers, "${SCHEMA}".points, "${SCHEMA}".fee_rates RESTART IDENTITY CASCADE`,
      );
      return resetAllTables;
    };

    const feeRates =
      (rows: Row[]): Setup =>
      async () => {
        await pg.pool.query(
          `TRUNCATE TABLE "${SCHEMA}".fee_rates RESTART IDENTITY CASCADE`,
        );
        if (rows.length > 0) await insertRows(pg.pool, 'fee_rates', rows);
        return async () => {
          await pg.pool.query(
            `TRUNCATE TABLE "${SCHEMA}".fee_rates RESTART IDENTITY CASCADE`,
          );
          await insertRows(pg.pool, 'fee_rates', FEE_RATE);
        };
      };

    const cacheHolds: Setup = () => {
      cacheStore.set(GROWTH_TRUTH_CACHE_KEY, CACHED_GROWTH_BLOCK);
    };
    const cacheReadFails: Setup = () => {
      cacheFault.get = true;
    };
    const cacheWriteFails: Setup = () => {
      cacheFault.set = true;
    };
    const clockAt =
      (iso: string): Setup =>
      () => {
        jest.setSystemTime(at(iso));
      };

    const failure = () => new Error('mongo down');
    const timeLimit = () =>
      Object.assign(new Error('operation exceeded time limit'), {
        codeName: 'MaxTimeMSExpired',
      });

    const failHook =
      (
        match: PgQueryHook['match'],
        call: number | 'every' = 1,
        reason: unknown = failure(),
      ): Setup =>
      (ctx) => {
        ctx.hooks.push({ match, call, reject: reason });
      };

    const failMain = (setup: Setup): Setup => together(cacheHolds, setup);

    const resolveHook =
      (
        match: PgQueryHook['match'],
        rows: Record<string, unknown>[],
        call: number | 'every' = 1,
      ): Setup =>
      (ctx) => {
        ctx.hooks.push({
          match,
          call,
          resolve: {
            rows,
            rowCount: rows.length,
            command: 'SELECT',
            oid: 0,
            fields: [],
          },
        });
      };

    const spyMoneyPort =
      (
        method: 'currencyShare' | 'awaitingPayoutDetails',
        value: unknown,
      ): Setup =>
      () => {
        const port = boot.app.get(DashboardMoneyPort);
        const spy = jest
          .spyOn(port, method)
          .mockResolvedValueOnce(value as never);
        return () => spy.mockRestore();
      };

    const activityWriteRefused: Setup = async () => {
      await pg.pool.query(`
        CREATE OR REPLACE FUNCTION "${SCHEMA}".f6_refuse_dashboard_act()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.action = 'dashboard.numbers_viewed' THEN
            RAISE EXCEPTION 'activity write refused';
          END IF;
          RETURN NEW;
        END;
        $$;
        DROP TRIGGER IF EXISTS f6_refuse_dashboard_act_trg ON "${SCHEMA}".admin_activity_events;
        CREATE TRIGGER f6_refuse_dashboard_act_trg
          BEFORE INSERT ON "${SCHEMA}".admin_activity_events
          FOR EACH ROW EXECUTE FUNCTION "${SCHEMA}".f6_refuse_dashboard_act();
      `);
      return async () => {
        await pg.pool.query(`
          DROP TRIGGER IF EXISTS f6_refuse_dashboard_act_trg ON "${SCHEMA}".admin_activity_events;
          DROP FUNCTION IF EXISTS "${SCHEMA}".f6_refuse_dashboard_act();
        `);
      };
    };

    const extraCohort = (count: number): Setup =>
      together(
        withExtra('users', () =>
          Array.from({ length: count }, (_, i) =>
            user(200 + i, at('2026-10-10T00:00:00.000Z', i * HOUR), {
              provider: 'google',
              country: 'TH',
            }),
          ),
        ),
        withExtra('points', () =>
          Array.from({ length: Math.min(count, 9) }, (_, i) =>
            point(200 + i, {
              user_id: userId(200 + i),
              createdAt: at('2026-11-13T05:00:00.000Z', i * HOUR),
            }),
          ),
        ),
      );

    const extraConversions = (count: number, startIso: string): Setup =>
      withExtra('conversions', () =>
        Array.from({ length: count }, (_, i) =>
          conv(300 + i, at(startIso, i * HOUR), {
            payout: 1,
            sale_amount: 10,
          }),
        ),
      );

    const ins = (query = '') => get(`${INSIGHTS}${query}`);
    const num = (query = '', headers?: Record<string, string>) =>
      get(`${NUMBERS}${query}`, headers);

    const SHARE_ROWS_THAT_DO_NOT_ADD_UP = [
      {
        _id: { period: 'current', currency: 'THB' },
        commission: 1.5,
        memberCashback: 0,
      },
      {
        _id: { period: 'prior', currency: 'THB' },
        commission: 123,
        memberCashback: 0,
      },
      { _id: { period: 'current' }, commission: 1, memberCashback: 0 },
    ];
    const SHARE_SQL_UNKNOWN_PERIOD = [
      {
        period: 'later',
        currency: 'THB',
        commission_minor: '1',
        member_cashback_minor: '0',
      },
    ];
    const WITHDRAW_SQL_THIRD_DECIMAL = [
      {
        status_key: 'pending',
        count: 2,
        total_minor: '1099.9',
        net_minor: '999.9',
        fee_minor: '100.5',
        oldest_text: null,
        newest_text: null,
        oldest_utc: '2026-11-14T05:00:00.000Z',
        newest_utc: '2026-11-14T05:00:00.000Z',
        pending_under_24h: 1,
        pending_24_to_48h: 1,
        pending_over_48h: 0,
      },
      {
        status_key: 'approved',
        count: 1,
        total_minor: '2099.6',
        net_minor: '1999.6',
        fee_minor: '100.5',
        oldest_text: null,
        newest_text: null,
        oldest_utc: '2026-11-13T05:00:00.000Z',
        newest_utc: '2026-11-13T05:00:00.000Z',
        pending_under_24h: 0,
        pending_24_to_48h: 0,
        pending_over_48h: 0,
      },
    ];
    const AWAITING_SQL_NOT_WHOLE = [{ _id: 'THB', count: 0, minor: '1.5' }];

    const STEPS: Step[] = [
      {
        slug: 'stats-on-an-empty-database-counts-zero',
        request: get(STATS),
        setup: emptyDatabase,
      },
      {
        slug: 'summary-on-an-empty-database-is-all-zero',
        request: get(SUMMARY),
        setup: emptyDatabase,
      },
      {
        slug: 'insights-30d-on-an-empty-database-is-all-zero-with-no-alerts',
        request: ins(),
        setup: emptyDatabase,
      },
      {
        slug: 'insights-all-on-an-empty-database-has-no-period-before',
        request: ins('?range=all'),
        setup: emptyDatabase,
      },
      {
        slug: 'numbers-on-an-empty-database-counts-zero',
        request: num(),
        setup: emptyDatabase,
      },
      {
        slug: 'stats-for-head-office-counts-every-member',
        request: get(STATS),
      },
      {
        slug: 'stats-for-a-thailand-admin-counts-thailand-and-legacy-members',
        request: get(STATS),
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'stats-for-a-vietnam-admin-counts-only-vietnam-members',
        request: get(STATS),
        setup: asScope(VN_SCOPE),
      },
      {
        slug: 'stats-for-an-admin-with-no-countries-is-refused',
        request: get(STATS),
        setup: asScope(NO_COUNTRY_SCOPE),
      },
      {
        slug: 'stats-for-an-admin-whose-region-has-no-countries-is-refused',
        request: get(STATS),
        setup: asScope(UNKNOWN_REGION_SCOPE),
      },
      {
        slug: 'stats-for-an-unknown-role-is-refused-by-the-role-guard',
        request: get(STATS),
        setup: asRole('intern'),
      },
      {
        slug: 'stats-for-a-viewer-is-allowed',
        request: get(STATS),
        setup: asRole('viewer'),
      },
      {
        slug: 'summary-for-head-office-totals-every-market',
        request: get(SUMMARY),
      },
      {
        slug: 'summary-for-a-thailand-admin-totals-thailand-and-legacy-rows',
        request: get(SUMMARY),
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'summary-for-a-vietnam-admin-totals-only-vietnam',
        request: get(SUMMARY),
        setup: asScope(VN_SCOPE),
      },
      {
        slug: 'summary-for-an-admin-with-no-countries-is-refused',
        request: get(SUMMARY),
        setup: asScope(NO_COUNTRY_SCOPE),
      },
      {
        slug: 'insights-default-is-30-days-with-a-period-before',
        request: ins(),
      },
      { slug: 'insights-7d', request: ins('?range=7d') },
      { slug: 'insights-90d', request: ins('?range=90d') },
      {
        slug: 'insights-all-has-no-period-before',
        request: ins('?range=all'),
      },
      {
        slug: 'insights-custom-range-cuts-bangkok-days-and-reads-the-days-before',
        request: ins('?range=custom:2026-10-01:2026-10-10'),
      },
      {
        slug: 'insights-custom-single-day-is-one-bangkok-day',
        request: ins('?range=custom:2026-11-10:2026-11-10'),
      },
      {
        slug: 'insights-custom-reversed-is-read-as-30-days',
        request: ins('?range=custom:2026-11-10:2026-11-01'),
      },
      {
        slug: 'insights-custom-with-an-impossible-date-is-read-as-30-days',
        request: ins('?range=custom:2026-02-30:2026-03-01'),
      },
      {
        slug: 'insights-custom-with-one-date-is-read-as-30-days',
        request: ins('?range=custom:2026-11-01'),
      },
      {
        slug: 'insights-unknown-word-is-read-as-30-days',
        request: ins('?range=weekly'),
      },
      {
        slug: 'insights-blank-range-is-read-as-30-days',
        request: ins('?range='),
      },
      {
        slug: 'insights-range-with-spaces-is-trimmed',
        request: ins('?range=%207d%20'),
      },
      {
        slug: 'insights-upper-case-all-is-read-as-30-days',
        request: ins('?range=ALL'),
      },
      {
        slug: 'insights-30d-one-millisecond-before-bangkok-midnight-keeps-the-day',
        request: ins(),
        setup: clockAt('2026-11-15T16:59:59.999Z'),
      },
      {
        slug: 'insights-30d-at-bangkok-midnight-moves-to-the-next-day',
        request: ins(),
        setup: clockAt('2026-11-15T17:00:00.000Z'),
      },
      {
        slug: 'insights-market-in-lower-case-narrows-head-office-to-that-market',
        request: ins('?market=vn'),
      },
      {
        slug: 'insights-market-in-upper-case-narrows-head-office-to-that-market',
        request: ins('?market=TH'),
      },
      {
        slug: 'insights-empty-market-reads-every-market',
        request: ins('?market='),
      },
      {
        slug: 'insights-market-of-three-letters-is-refused',
        request: ins('?market=THA'),
      },
      {
        slug: 'insights-market-of-one-digit-is-refused',
        request: ins('?market=1'),
      },
      {
        slug: 'insights-market-of-one-letter-is-refused',
        request: ins('?market=T'),
      },
      {
        slug: 'insights-for-a-thailand-admin-reads-thailand-and-legacy-rows',
        request: ins(),
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'insights-for-a-thailand-admin-may-ask-for-their-own-market',
        request: ins('?market=th'),
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'insights-for-a-thailand-admin-asking-for-vietnam-is-refused-and-reads-nothing',
        request: ins('?market=VN'),
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'insights-for-a-vietnam-admin-reads-only-vietnam',
        request: ins(),
        setup: asScope(VN_SCOPE),
      },
      {
        slug: 'insights-for-an-admin-with-no-countries-is-refused-and-reads-nothing',
        request: ins(),
        setup: asScope(NO_COUNTRY_SCOPE),
      },
      {
        slug: 'insights-for-an-admin-whose-region-has-no-countries-is-refused-and-reads-nothing',
        request: ins(),
        setup: asScope(UNKNOWN_REGION_SCOPE),
      },
      {
        slug: 'insights-for-an-unknown-role-is-refused-by-the-role-guard',
        request: ins(),
        setup: asRole('intern'),
      },
      {
        slug: 'insights-for-a-viewer-is-allowed',
        request: ins(),
        setup: asRole('viewer'),
      },
      {
        slug: 'insights-share-with-a-fee-structure-adds-member-cashback-and-share',
        request: ins('?include=share'),
      },
      {
        slug: 'insights-share-for-the-all-range-has-no-lines-for-a-period-before',
        request: ins('?range=all&include=share'),
      },
      {
        slug: 'insights-share-for-a-thailand-admin-prices-only-their-orders',
        request: ins('?include=share'),
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'insights-share-with-no-fee-structure-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: feeRates([]),
      },
      {
        slug: 'insights-share-with-a-fee-structure-that-has-no-cap-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: feeRates(FEE_RATE_NO_CAP),
      },
      {
        slug: 'insights-share-with-a-fee-that-is-text-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: feeRates(FEE_RATE_TEXT),
      },
      {
        slug: 'insights-share-read-answering-an-unknown-period-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: resolveHook(/WITH priced AS/, SHARE_SQL_UNKNOWN_PERIOD),
      },
      {
        slug: 'insights-share-read-answering-no-list-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: spyMoneyPort('currencyShare', { rows: 'not a list' }),
      },
      {
        slug: 'insights-share-read-answering-a-list-of-nothing-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: spyMoneyPort('currencyShare', [null]),
      },
      {
        slug: 'insights-share-read-that-hits-its-time-limit-leaves-it-out-and-warns-with-the-code',
        request: ins('?include=share'),
        setup: failMain(failHook(/WITH priced AS/, 1, timeLimit())),
      },
      {
        slug: 'insights-share-fee-read-that-fails-with-text-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: failMain(failHook(/FROM "fee_rates"/, 1, 'mongo down as text')),
      },
      {
        slug: 'insights-share-lines-that-do-not-add-up-keep-their-money-and-warn',
        request: ins('?include=share'),
        setup: together(
          withExtra('conversions', () => [
            conv(60, '2026-11-14T00:00:00.000Z', {
              currency: ' dollars ',
              payout: 3.3,
              sale_amount: 33,
            }),
          ]),
          spyMoneyPort('currencyShare', SHARE_ROWS_THAT_DO_NOT_ADD_UP),
        ),
      },
      // 058 is in NOT_POSTGRES (fee_rates.system exact_decimal rejects Infinity).
      {
        slug: 'insights-include-other-than-share-is-refused',
        request: ins('?include=other'),
      },
      {
        slug: 'insights-cuts-withdrawal-totals-the-store-sends-with-a-third-decimal',
        request: ins(),
        setup: resolveHook(
          (sql) =>
            sql.includes('FROM "withdraws" w') &&
            sql.includes('pending_under_24h'),
          WITHDRAW_SQL_THIRD_DECIMAL,
        ),
      },
      {
        slug: 'insights-bank-details-read-answering-odd-rows-leaves-the-money-out-and-warns',
        request: ins(),
        setup: resolveHook(
          /FROM "withdraws" w\s+LEFT JOIN LATERAL/,
          AWAITING_SQL_NOT_WHOLE,
        ),
      },
      {
        slug: 'insights-bank-details-read-answering-no-list-leaves-the-money-out-and-warns',
        request: ins(),
        setup: spyMoneyPort('awaitingPayoutDetails', { rows: 'not a list' }),
      },
      {
        slug: 'insights-bank-details-read-answering-a-list-of-nothing-leaves-the-money-out-and-warns',
        request: ins(),
        setup: spyMoneyPort('awaitingPayoutDetails', [null]),
      },
      {
        slug: 'insights-bank-details-read-that-hits-its-time-limit-leaves-the-money-out-and-warns-with-the-code',
        request: ins(),
        setup: failMain(
          failHook(/FROM "withdraws" w\s+LEFT JOIN LATERAL/, 1, timeLimit()),
        ),
      },
      {
        slug: 'insights-growth-cache-hit-serves-the-cached-block-and-reads-nothing-for-it',
        request: ins(),
        setup: cacheHolds,
      },
      {
        slug: 'insights-growth-cache-read-fault-warns-and-recomputes',
        request: ins(),
        setup: together(cacheHolds, cacheReadFails),
      },
      {
        slug: 'insights-growth-cache-write-fault-warns-and-still-serves-the-block',
        request: ins(),
        setup: cacheWriteFails,
      },
      {
        slug: 'insights-growth-cohort-of-49-is-too-small-for-a-rate',
        request: ins(),
        setup: extraCohort(46),
      },
      {
        slug: 'insights-growth-cohort-of-50-shows-a-retention-rate',
        request: ins(),
        setup: extraCohort(47),
      },
      {
        slug: 'insights-pending-withdrawals-under-48-hours-raise-the-pending-alert-not-the-aged-one',
        request: ins(),
        setup: withoutTableRows(
          'withdraws',
          `id = '${withdrawId(5).toHexString()}'`,
        ),
      },
      {
        slug: 'insights-with-a-pending-withdrawal-whose-created-at-is-text-leaves-the-oldest-time-out',
        request: ins(),
        setup: withExtra('withdraws', () => [
          withdraw(50, { createdAt: 'not a date' }),
        ]),
      },
      {
        slug: 'insights-with-networks-that-have-no-listed-name-and-no-offer-id',
        request: ins(),
        setup: together(
          withExtra('conversions', () => [
            conv(61, '2026-11-14T01:00:00.000Z', {
              source: 'impact',
              offer_id: 113,
              offer_name: 'Synthetic Brand 113',
            }),
            conv(62, '2026-11-14T02:00:00.000Z', {
              source: '',
              offer_id: 114,
              offer_name: 'Synthetic Brand 114',
            }),
            ...Array.from({ length: 5 }, (_, i) =>
              conv(63 + i, '2026-11-14T03:00:00.000Z', {
                offer_id: undefined,
                offer_name: undefined,
              }),
            ),
          ]),
          withExtra('deeplinks', () => [
            link(20, {
              merchant_id: 20,
              user_id: userId(50),
              click_date: [at('2026-11-05T05:00:00.000Z')],
            }),
          ]),
          withExtra('favorite_offers', () => [
            {
              _id: favoriteId(300),
              user_id: userId(340),
              createdAt: at('2026-11-03T05:00:00.000Z'),
            },
          ]),
        ),
      },
      {
        slug: 'insights-with-the-latest-conversion-and-click-five-days-old-raises-the-stale-alert',
        request: ins(),
        setup: clockAt('2026-11-20T05:00:00.000Z'),
      },
      {
        slug: 'insights-7d-with-a-drop-of-exactly-30-percent-raises-the-drop-alert',
        request: ins('?range=7d'),
        setup: extraConversions(25, '2026-11-02T00:00:00.000Z'),
      },
      {
        slug: 'insights-7d-with-a-drop-under-30-percent-raises-no-drop-alert',
        request: ins('?range=7d'),
        setup: extraConversions(24, '2026-11-02T00:00:00.000Z'),
      },
      {
        slug: 'numbers-default-reads-30-days-and-logs-one-access-entry',
        request: num(),
      },
      { slug: 'numbers-7d', request: num('?range=7d') },
      { slug: 'numbers-90d', request: num('?range=90d') },
      {
        slug: 'numbers-all-has-no-period-before',
        request: num('?range=all'),
      },
      {
        slug: 'numbers-custom-range-is-refused',
        request: num('?range=custom:2026-11-01:2026-11-05'),
      },
      {
        slug: 'numbers-unknown-range-word-is-refused',
        request: num('?range=weekly'),
      },
      {
        slug: 'numbers-extra-query-key-is-refused',
        request: num('?include=share'),
      },
      {
        slug: 'numbers-market-adds-the-market-to-the-answer-and-the-log',
        request: num('?market=TH'),
      },
      {
        slug: 'numbers-market-in-lower-case-is-upper-cased',
        request: num('?market=vn'),
      },
      {
        slug: 'numbers-market-of-three-letters-is-refused',
        request: num('?market=THA'),
      },
      {
        slug: 'numbers-with-the-agent-header-logs-via-webmcp',
        request: num('', { [ADMIN_AGENT_HEADER]: 'webmcp' }),
      },
      {
        slug: 'numbers-with-another-agent-header-value-logs-no-via',
        request: num('', { [ADMIN_AGENT_HEADER]: 'other' }),
      },
      {
        slug: 'numbers-for-a-thailand-admin-narrows-the-numbers',
        request: num(),
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'numbers-for-a-thailand-admin-asking-for-vietnam-is-refused-reads-nothing-and-logs-nothing',
        request: num('?market=VN'),
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'numbers-for-an-admin-with-no-countries-is-refused-reads-nothing-and-logs-nothing',
        request: num(),
        setup: asScope(NO_COUNTRY_SCOPE),
      },
      {
        slug: 'numbers-when-the-access-log-write-is-refused-fails-and-sends-no-numbers',
        request: num(),
        setup: activityWriteRefused,
      },
      {
        slug: 'numbers-without-a-subject-is-refused',
        request: num(),
        setup: withNoSubject,
      },
      {
        slug: 'numbers-for-an-unknown-role-is-refused-by-the-role-guard',
        request: num(),
        setup: asRole('intern'),
      },
      // -- 31 failCall sites mapped to PG queries --
      {
        slug: 'stats-answers-500-when-the-member-count-fails',
        request: get(STATS),
        setup: failHook(/FROM "users"(?:\s|$)/, 1),
      },
      {
        slug: 'stats-answers-500-when-the-mycashback-count-fails',
        request: get(STATS),
        setup: failHook(/FROM "user_mycashbacks"(?:\s|$)/, 1),
      },
      {
        slug: 'summary-answers-500-when-the-conversion-totals-fail',
        request: get(SUMMARY),
        setup: failHook(/FROM "conversions"(?:\s|$)/, 1),
      },
      {
        slug: 'summary-answers-500-when-the-withdrawal-totals-fail',
        request: get(SUMMARY),
        setup: failHook(/FROM "withdraws"(?:\s|$)/, 1),
      },
      {
        slug: 'insights-answers-500-when-the-member-total-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('"users"') &&
              sql.includes('COUNT(*)') &&
              sql.includes('WHERE TRUE'),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-mycashback-total-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('"user_mycashbacks"') && sql.includes('WHERE TRUE'),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-prior-member-total-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('"users"') &&
              sql.includes('created_at <=') &&
              !sql.includes('created_at >='),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-prior-mycashback-total-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('"user_mycashbacks"') &&
              sql.includes('created_at <=') &&
              !sql.includes('created_at >='),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-new-member-count-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('"users"') &&
              sql.includes('created_at >=') &&
              sql.includes('created_at <=') &&
              !sql.includes('Asia/Bangkok'),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-new-mycashback-count-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('"user_mycashbacks"') &&
              sql.includes('created_at >=') &&
              sql.includes('created_at <='),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-missing-created-at-count-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('"users"') && sql.includes('created_at IS NULL'),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-future-created-at-count-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) => sql.includes('"users"') && sql.includes('created_at >'),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-prior-new-member-count-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('"users"') &&
              sql.includes('created_at >=') &&
              sql.includes('created_at <=') &&
              !sql.includes('Asia/Bangkok'),
            2,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-member-growth-read-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('FROM "users"') && sql.includes('Asia/Bangkok'),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-conversion-read-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('"conversions"') && !sql.includes('WITH priced AS'),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-withdrawal-read-fails',
        request: ins(),
        setup: failMain(
          failHook(
            (sql) =>
              sql.includes('FROM "withdraws" w') &&
              sql.includes('pending_under_24h'),
            1,
          ),
        ),
      },
      {
        slug: 'insights-answers-500-when-the-quest-read-fails',
        request: ins(),
        setup: failMain(failHook(/FROM "quests"(?:\s|$)/, 1)),
      },
      {
        slug: 'insights-answers-500-when-the-click-read-fails',
        request: ins(),
        setup: failMain(failHook(/FROM "deeplinks"(?:\s|$)/, 1)),
      },
      {
        slug: 'insights-answers-500-when-the-catalogue-read-fails',
        request: ins(),
        setup: failMain(failHook(/FROM "offers"(?:\s|$)/, 1)),
      },
      {
        slug: 'insights-answers-500-when-the-favourites-read-fails',
        request: ins(),
        setup: failMain(failHook(/FROM "favorite_offers"(?:\s|$)/, 1)),
      },
      {
        slug: 'insights-answers-500-when-the-points-read-fails',
        request: ins(),
        setup: failMain(failHook(/FROM "points"(?:\s|$)/, 1)),
      },
      {
        slug: 'insights-share-leaves-the-share-out-and-warns-when-the-fee-read-fails',
        request: ins('?include=share'),
        setup: failMain(failHook(/FROM "fee_rates"(?:\s|$)/, 1)),
      },
      {
        slug: 'insights-share-leaves-the-share-out-and-warns-when-the-share-read-fails',
        request: ins('?include=share'),
        setup: failMain(failHook(/WITH priced AS/, 1)),
      },
      {
        slug: 'insights-leaves-the-bank-details-money-out-and-warns-when-its-read-fails',
        request: ins(),
        setup: failMain(failHook(/FROM "withdraws" w\s+LEFT JOIN LATERAL/, 1)),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-registered-count-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('FROM "users"') &&
            sql.includes('disabled IS DISTINCT FROM TRUE'),
          1,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-cohort-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('FROM "users"') &&
            sql.includes('created_at < ') &&
            !sql.includes('Asia/Bangkok'),
          1,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-active-link-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('SELECT DISTINCT') &&
            sql.includes('"deeplinks"') &&
            sql.includes('created_at >='),
          1,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-shopper-link-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('SELECT DISTINCT') &&
            sql.includes('"deeplinks"') &&
            !sql.includes('created_at >='),
          1,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-week-link-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('SELECT DISTINCT') &&
            sql.includes('"deeplinks"') &&
            sql.includes('created_at >='),
          2,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-active-conversion-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('SELECT DISTINCT user_id AS id') &&
            sql.includes('"conversions"') &&
            !sql.includes('quest_synthetic_reward'),
          1,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-shopper-conversion-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('SELECT DISTINCT user_id AS id') &&
            sql.includes('"conversions"') &&
            sql.includes('quest_synthetic_reward'),
          1,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-week-conversion-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('SELECT DISTINCT user_id AS id') &&
            sql.includes('"conversions"') &&
            !sql.includes('quest_synthetic_reward'),
          2,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-active-points-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('SELECT DISTINCT user_id AS id') &&
            sql.includes('"points"'),
          1,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-week-points-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('SELECT DISTINCT user_id AS id') &&
            sql.includes('"points"'),
          2,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-active-withdrawals-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('SELECT DISTINCT') && sql.includes('"withdraws"'),
          1,
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-week-withdrawals-read-fails',
        request: ins(),
        setup: failHook(
          (sql) =>
            sql.includes('SELECT DISTINCT') && sql.includes('"withdraws"'),
          2,
        ),
      },
    ];

    async function runStep(name: string, step: Step) {
      jest.setSystemTime(NOW);
      for (const k of Object.keys(caller)) delete caller[k];
      Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
      cacheStore.clear();
      cacheFault.get = false;
      cacheFault.set = false;
      const ctx: StepContext = { hooks: [] };
      const undo = await step.setup?.(ctx);
      try {
        await replayAdminF6HttpStep({
          pool: pg.pool,
          httpServer: boot.app.getHttpServer(),
          dir: DIR,
          name,
          req: step.request,
          replayed,
          schema: SCHEMA,
          hooks: ctx.hooks,
          logsEffect: loggerWarningLog(),
          beforeStep: async () => {
            await cacheCalls.source.begin();
          },
          afterStep: async () => ({
            cache: await cacheCalls.source.end(),
          }),
          normalizeLiveEffects: (live) => {
            live.warnings = live.logs;
            delete live.logs;
          },
        });
      } finally {
        if (typeof undo === 'function') await undo();
        jest.setSystemTime(NOW);
      }
    }

    // Preserve exact fixture numbers (1..129 with 058 omitted -> 059..129 keep original numbers!)
    const ALL_INDEXED_STEPS: Array<[number, Step]> = [];
    {
      let fixtureNum = 1;
      for (const step of STEPS) {
        while (
          NOT_POSTGRES.some((f) =>
            f.startsWith(`${String(fixtureNum).padStart(3, '0')}-`),
          )
        ) {
          fixtureNum += 1;
        }
        ALL_INDEXED_STEPS.push([fixtureNum, step]);
        fixtureNum += 1;
      }
    }

    ALL_INDEXED_STEPS.forEach(([numIndex, step]) => {
      const name = `${String(numIndex).padStart(3, '0')}-${step.slug}`;
      it(name, () => runStep(name, step));
    });
  },
);
