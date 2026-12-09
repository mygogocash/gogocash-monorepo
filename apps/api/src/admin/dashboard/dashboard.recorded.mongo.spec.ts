import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  Module,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { Types, type Connection } from 'mongoose';
import { map } from 'rxjs';

import { ADMIN_AGENT_HEADER } from '@gogocash/contracts';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  FavoriteOffer,
  FavoriteOfferSchema,
} from 'src/offer/schemas/favorite-offer.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  callLog,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { DashboardController } from './dashboard.controller';
import { DASHBOARD_ENGAGEMENT_PORT_PROVIDER } from './dashboard-engagement.mongo.adapter';
import { DASHBOARD_MEMBERS_PORT_PROVIDER } from './dashboard-members.mongo.adapter';
import { DASHBOARD_MONEY_PORT_PROVIDER } from './dashboard-money.mongo.adapter';
import { DashboardService } from './dashboard.service';
import { GROWTH_TRUTH_CACHE_KEY } from './growth-truth';
import { commandLog } from './testing/recorded-commands';

/**
 * #6402 Part 5: what clients see from the four admin dashboard routes,
 * recorded on the code BEFORE `dashboard/` moves behind the data-access layer
 * (Parts 10 and 11). The real controller and service on a real MongoDB
 * (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a loopback URI),
 * a frozen clock, a stubbed `AuthAdminGuard` and the real `RolesGuard`.
 *
 * The dashboard has no Nest module (AdminModule lists its controller and
 * service, and the harness refuses AdminModule), so this file builds
 * `DashboardRecordedModule` from the same pieces: the controller, the service,
 * the activity service, the scope module and the eleven models the service
 * injects. Production provides BOTH `AdminScopeService` and
 * `AdminActivityService`; the controller takes both as `@Optional()`, and a
 * module without one still boots but answers as head office (stats) or refuses
 * (numbers). They are provided here, and the country-scoped steps prove the
 * scope is applied.
 *
 * The growth block is cached for ten minutes by `CACHE_MANAGER`. The harness
 * fakes `Date` only, so a real store would time its entries by real time. The
 * cache here is a small `Map` this spec controls: emptied before every step,
 * every `get` and `set` (with its TTL) recorded as an effect, and made to
 * throw for the cache-fault steps.
 *
 * Every step records the answer, the new rows in `admin_activity_events`, the
 * cache calls, the `Logger` warn lines, the calls a store failure was
 * injected into, and every command sent to the ten collections the service
 * reads (whole texts, sorted: see `testing/recorded-commands.ts`; `distinct`
 * included, which `summarizeMongoCommand` does not list).
 *
 * Each step starts from a state it names: the caller is a head-office
 * Super Admin unless the step changes it, the cache is empty, the clock is
 * 12:00 on 15/11/2026 in Bangkok unless the step moves it, and the seeds are
 * never changed by a step (a step that needs other rows takes some away or
 * adds some, and puts them back). All rows are synthetic.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const at = (iso: string, ms = 0) => new Date(Date.parse(iso) + ms);
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** 12:00 on 15/11/2026 in Bangkok. */
const NOW_ISO = '2026-11-15T05:00:00.000Z';
const NOW = at(NOW_ISO);
// The windows at that clock, written out (not computed) so a window moved by
// a day in the code fails a step. Bangkok has no daylight saving; a preset
// is the `days` Bangkok days that end with today.
const FROM7 = '2026-11-08T17:00:00.000Z';
const PRIOR7_FROM = '2026-11-01T17:00:00.000Z';
const PRIOR7_TO = '2026-11-08T05:00:00.000Z';
const FROM30 = '2026-10-16T17:00:00.000Z';
const PRIOR30_FROM = '2026-09-16T17:00:00.000Z';
const PRIOR30_TO = '2026-10-16T05:00:00.000Z';
const FROM90 = '2026-08-17T17:00:00.000Z';

/**
 * A seed row without its `undefined` fields. The driver stores `undefined` as
 * null, and a seed that says "no such field" must have none.
 */
const clean = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

/** A 24-hex id: a collection's own prefix, then the row number. */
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

// ---- users ----------------------------------------------------------------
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
  // One millisecond before the 30-day window: in neither window.
  user(1, at(FROM30, -1), { provider: 'google', country: 'TH' }),
  // Exactly at the window start: in.
  user(2, at(FROM30), { provider: 'line', country: 'VN' }),
  user(3, at('2026-10-25T03:00:00.000Z'), {
    provider: 'facebook',
    country: 'SG',
  }),
  // 05:30 on 2/11 in Bangkok, 22:30 on 1/11 in UTC: the Bangkok day counts.
  user(4, at('2026-11-01T22:30:00.000Z'), { provider: 'apple', country: 'MY' }),
  user(5, at('2026-11-10T08:00:00.000Z'), { provider: 'email', country: 'ID' }),
  user(6, at('2026-11-14T10:00:00.000Z'), { provider: 'phone', country: 'PH' }),
  // Exactly now: in the window, and not in the future.
  user(7, NOW, { provider: 'telegram', country: 'KH' }),
  // One millisecond after now: out of the window, counted as a future date.
  user(8, at(NOW_ISO, 1), { provider: 'firebase', country: 'LA' }),
  // No creation time, two ways.
  user(9, null, { provider: 'kakao', country: 'MM' }),
  user(10, undefined, { provider: 'naver', country: 'JP' }),
  // The window before: its first and last instants, and the instants outside.
  user(11, at(PRIOR30_FROM), { provider: 'google', country: 'TH' }),
  user(12, at(PRIOR30_TO), { provider: 'line', country: 'TH' }),
  user(13, at(PRIOR30_FROM, -1), { provider: 'facebook', country: 'VN' }),
  user(14, at(PRIOR30_TO, 1), { provider: 'apple', country: 'SG' }),
  // The retention cohort is the users made in [now-37d, now-30d): the first
  // instant is in, and user 12 (made at now-30d) is out.
  user(15, at('2026-10-09T05:00:00.000Z'), {
    provider: 'google',
    country: 'TH',
  }),
  user(16, at('2026-10-12T09:00:00.000Z'), { provider: 'line', country: 'TH' }),
  user(17, at('2026-10-15T23:00:00.000Z'), {
    provider: 'email',
    country: 'TH',
  }),
  // A legacy member with no market reads as the home market.
  user(18, at('2026-11-05T05:00:00.000Z'), {
    market: undefined,
    provider: 'google',
    country: 'TH',
  }),
  // A disabled member is counted as a member but not as a registered user.
  user(19, at('2026-11-06T05:00:00.000Z'), {
    disabled: true,
    provider: 'line',
  }),
  // Another market: in scope for head office only.
  user(20, at('2026-11-03T05:00:00.000Z'), { market: 'VN', provider: 'line' }),
  user(21, undefined, { market: 'VN', provider: 'line' }),
  user(22, at(NOW_ISO, HOUR), { market: 'VN', provider: 'line' }),
  user(23, at('2026-10-01T05:00:00.000Z'), { market: 'VN', provider: 'line' }),
  // No provider and no country: shown as Unknown.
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

// ---- conversions ------------------------------------------------------------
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
  // The 30-day window, home market. Money has more than two decimals.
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
  // Every status that is known and not money.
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
  // An unknown status, and no status at all.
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
  // A manual activation: the catalogue identity owns the logo.
  conv(14, '2026-11-11T04:00:00.000Z', {
    offer_id: 105,
    offer_name: 'Synthetic Brand 105',
    catalog_offer_id: 101,
    catalog_offer_source: 'involve',
    user_id: userId(7),
    payout: 4.4999,
    sale_amount: 120.0001,
  }),
  // One conversion each for brands 106 to 110: ten brands in all, so Top
  // brands (a cap of eight) drops the last two.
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
  // The market scope: a legacy row with no market reads as the home market;
  // two other markets are head office's only.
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
  // Never in the dashboard: a quest's synthetic reward, and the legacy
  // reward writer's reserved name.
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
  // The 30-day window's edges: its first and last instants are in; the
  // instants either side are out.
  conv(26, FROM30, { payout: 2.2222, sale_amount: 22.2222 }),
  conv(27, at(FROM30, -1), { payout: 4.4444, sale_amount: 44.4444 }),
  conv(28, NOW, { payout: 6.6669, sale_amount: 66.6669 }),
  conv(29, at(NOW_ISO, 1), { payout: 8.0001, sale_amount: 80.0001 }),
  // The 7-day window's edges, and its period before.
  conv(30, FROM7, { payout: 1.1111, sale_amount: 11.1111 }),
  conv(31, at(FROM7, -1), { payout: 1.2222, sale_amount: 12.2222 }),
  conv(32, PRIOR7_TO, { payout: 1.3333, sale_amount: 13.3333 }),
  conv(33, at(PRIOR7_TO, 1), { payout: 1.4444, sale_amount: 14.4444 }),
  conv(34, PRIOR7_FROM, { payout: 1.5555, sale_amount: 15.5555 }),
  // The 90-day window's first instant and the instant before it.
  conv(35, FROM90, { payout: 3.1111, sale_amount: 31.1111 }),
  conv(36, at(FROM90, -1), { payout: 3.2222, sale_amount: 32.2222 }),
  // The 30-day window before: first and last instants in; outside out.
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
  // Older than every preset: only the All range reads them. The second is
  // 00:00 on 1/1/2026 in Bangkok, so its year is 2026.
  conv(44, '2025-06-15T04:00:00.000Z', { payout: 20.5555 }),
  conv(45, '2025-12-31T17:00:00.000Z', { payout: 21.5555 }),
  conv(46, '2026-03-20T04:00:00.000Z', { payout: 22.5555 }),
];

// ---- withdrawals -------------------------------------------------------------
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
  // Pending, by age. The limits are exactly 24 h and 48 h before now.
  withdraw(1, { amount_total: 1000.555, amount_net: 990.444 }),
  withdraw(2, {
    createdAt: at(NOW_ISO, -DAY),
    amount_total: 500.999,
    amount_net: 495.001,
  }),
  withdraw(3, { createdAt: at(NOW_ISO, -DAY - 1) }),
  withdraw(4, { createdAt: at(NOW_ISO, -2 * DAY) }),
  withdraw(5, { createdAt: at(NOW_ISO, -2 * DAY - 1) }),
  // Approved, completed and paid are one bucket.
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
  // Rejected, returned, declined and cancelled are one bucket.
  withdraw(9, { status: 'rejected', amount_total: 50.555 }),
  withdraw(10, { status: 'returned' }),
  withdraw(11, { status: 'declined' }),
  withdraw(12, { status: 'cancelled' }),
  withdraw(13, { status: 'awaiting_payout_details' }),
  // An unknown status, and none.
  withdraw(14, { status: 'weird_status' }),
  withdraw(15, { status: undefined }),
  // A capital letter folds into the same group. (A padded 'pending' would be a
  // second group, and the queue figures read the first one MongoDB returns.)
  withdraw(16, { status: 'Pending' }),
  // Money as text.
  withdraw(17, {
    status: '  approved  ',
    amount_total: '123.456',
    amount_net: '120.001',
  }),
  // Another currency is not in the status buckets.
  withdraw(18, { currency: 'USD', amount_total: 70.7777 }),
  // The market scope: another market, and a legacy row with no market.
  withdraw(19, { market: 'VN', amount_total: 60.6666 }),
  withdraw(20, { market: undefined, amount_total: 61.6666 }),
  // Waiting for member bank details: requests, and the halves of one.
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
  // Another market's request: head office only.
  withdraw(32, {
    status: 'awaiting_payout_details',
    market: 'VN',
    amount_total: 333.333,
  }),
  // A half is not a request; a voided request is no request.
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
  // The halves of request 30: a live one, a padded status, a rejected one,
  // a voided one, and one of the other market's request.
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

// ---- quests, links, offers, favourites, points, fee ---------------------------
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
  // Starts now, and ends now: both are live.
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
  // Clicks in the window and outside it: only those inside count.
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
  ...[104, 105, 106, 107, 108, 109, 110].map((offer, i) =>
    link(4 + i, {
      offer_id: offer,
      merchant_id: offer - 100,
      user_id: userId(30 + i),
      click_date: [at('2026-11-04T04:00:00.000Z', i * HOUR)],
    }),
  ),
  // Every click is old: out of the first match.
  link(11, {
    offer_id: 101,
    merchant_id: 1,
    user_id: userId(3),
    click_date: [at('2026-08-01T05:00:00.000Z')],
  }),
  // No source: Involve. Made, not clicked, in the last week.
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
  // Disabled: not live, and none of its gaps count.
  offer(2, { disabled: true, banner: '', logo_desktop: undefined }),
  // Live with no banner, no tracking link, a text commission, no domain and
  // no logo.
  offer(3, {
    banner: undefined,
    tracking_link: '',
    commission_store: 'abc',
    merchant_domains: [],
    logo_desktop: undefined,
  }),
  // Not mintable three ways.
  offer(4, { status: 'pending_review' }),
  offer(5, { partner_availability: 'unavailable' }),
  offer(6, { cashback_allowed: false }),
  // A blank domain and a non-text one do not count as a reviewed domain.
  offer(7, { merchant_domains: ['  ', 5] }),
  // A logo that is the banner is cover art, not a logo.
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
// Ten offers are favourited in the window (a cap of eight shows the first
// eight by favourites, then by id); a favourite of an offer that no longer
// exists is Unknown offer; and the window's edges.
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
  // Neither added nor removed.
  point(10, { type: 'hold', action: 'hold', point: 8 }),
  // Active in the last week: user 15 is in the retention cohort.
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
const FEE_RATE_NON_FINITE: Row[] = [
  {
    _id: feeRateId(4),
    system: Infinity,
    max_cap: 400,
    createdAt: at('2026-08-01T05:00:00.000Z'),
  },
];
const FEE_RATE_TEXT: Row[] = [
  {
    _id: feeRateId(3),
    system: 'thirty',
    max_cap: 400,
    createdAt: at('2026-08-01T05:00:00.000Z'),
  },
];

// ---- the growth block the cache stand-in can hold ------------------------------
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

// ---- requests ------------------------------------------------------------------
const STATS = '/admin/dashboard/stats';
const SUMMARY = '/admin/dashboard/summary';
const INSIGHTS = '/admin/dashboard/insights';
const NUMBERS = '/admin/dashboard/numbers';
const get = (
  path: string,
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path,
  ...(headers ? { headers } : {}),
});

const TH_SCOPE = { kind: 'country', countryCodes: ['TH'] };
const VN_SCOPE = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_SCOPE = { kind: 'country', countryCodes: [] };
const UNKNOWN_REGION_SCOPE = { kind: 'region', regionIds: ['no-such-region'] };

/** What undoes a step's set-up. */
type Undo = () => Promise<void> | void;
type Setup = () => Promise<Undo | void> | Undo | void;
type Step = { slug: string; request: RecordedRequest; setup?: Setup };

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

const failure = () => new Error('mongo down');

/** Makes one query or aggregate fail when it runs, as a store that is down does. */
function failWhenRun<T extends object>(
  query: T,
  reason: unknown = failure(),
): T {
  (query as unknown as { exec: () => Promise<never> }).exec = () =>
    Promise.reject(reason);
  return query;
}

/** A store's own "time limit" error: its `codeName` reaches the log line. */
const timeLimit = () =>
  Object.assign(new Error('operation exceeded time limit'), {
    codeName: 'MaxTimeMSExpired',
  });

// The cache the service sees: a Map this file controls.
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

/**
 * `conversionsByStatus` is built in the order MongoDB's `$group` returns its
 * groups, and `$group` has no output order: it differs from one mongod
 * process to the next. A byte-for-byte replay of that one object would pass or
 * fail by chance, and so would the replay of the code that replaces this
 * service. This interceptor puts that object's keys in order before the answer
 * is sent, so the recording pins what the object holds and nothing else.
 */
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

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: Quest.name, schema: QuestSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: FavoriteOffer.name, schema: FavoriteOfferSchema },
      { name: Point.name, schema: PointSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [DashboardController],
  providers: [
    DashboardService,
    // #6402 Part 10: the member reads' port, on the same models.
    DASHBOARD_MEMBERS_PORT_PROVIDER,
    // #6402 Part 11: the money reads' port, on the same models.
    DASHBOARD_MONEY_PORT_PROVIDER,
    // #6402 Part 11b: the catalogue and engagement reads' port, on the same
    // models.
    DASHBOARD_ENGAGEMENT_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: CACHE_MANAGER, useValue: cacheStandIn },
    { provide: APP_INTERCEPTOR, useValue: orderStatusKeys },
  ],
})
class DashboardRecordedModule {}

/** The calls a store failure was injected into, recorded as an effect. */
const injected: unknown[] = [];
const injectedFailures: EffectSource = {
  begin: () => {
    injected.length = 0;
  },
  end: () => injected.splice(0),
};

describeLocalMongo(
  'admin dashboard routes, recorded responses (#6402 Part 5)',
  () => {
    const connRef = (): Connection => connection();
    const caller: Record<string, unknown> = {};

    const { replay, connection } = useAdminSlice(
      'admin-dashboard',
      baseMongoUri!,
      {
        module: DashboardRecordedModule,
        guards: [AuthAdminGuard, WebMcpBudgetGuard, RateLimitGuard],
        user: caller,
        mongo: { monitorCommands: true },
        // Read at each request: the wallet's Max cap start dates. Unset, so
        // no machine's environment decides what the share read prices.
        env: {
          MAX_CAP_ENFORCE_FROM: undefined,
          UPSIZE_MAX_CAP_ENFORCE_FROM: undefined,
        },
        effects: {
          cache: cacheCalls.source,
          warnings: loggerWarningLog(),
          failedCalls: injectedFailures,
          commands: commandLog(connRef, () => collections()),
        },
      },
    );

    const models = [
      User,
      UserMyCashback,
      Conversion,
      Withdraw,
      Quest,
      Deeplink,
      Offer,
      FavoriteOffer,
      Point,
      FeeRate,
    ];
    const collectionOf = (model: { name: string }) =>
      connection().model(model.name).collection.collectionName;
    const collections = () => models.map(collectionOf);
    const rowsOf = (model: { name: string }) =>
      connection().collection(collectionOf(model));

    const SEEDS: Array<[{ name: string }, Row[]]> = [
      [User, USERS],
      [UserMyCashback, MY_CASHBACK],
      [Conversion, CONVERSIONS],
      [Withdraw, WITHDRAWALS],
      [Quest, QUESTS],
      [Deeplink, DEEPLINKS],
      [Offer, OFFERS],
      [FavoriteOffer, FAVORITES],
      [Point, POINTS],
      [FeeRate, FEE_RATE],
    ];

    const resetCaller = () => {
      for (const field of Object.keys(caller)) delete caller[field];
      Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
    };

    beforeAll(async () => {
      // Every collection and unique index exists before a seed is written.
      for (const model of [...models, AdminActivityEvent]) {
        await connection().model(model.name).createIndexes();
      }
      for (const [model, rows] of SEEDS) {
        await rowsOf(model).insertMany(rows.map(clean));
      }
    });

    // ---- caller -----------------------------------------------------------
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

    // ---- rows added and taken away ----------------------------------------
    const withExtra =
      (model: { name: string }, rows: () => Row[]): Setup =>
      async () => {
        const added = rows();
        await rowsOf(model).insertMany(added.map(clean));
        return async () => {
          await rowsOf(model).deleteMany({
            _id: { $in: added.map((row) => row._id) },
          } as never);
        };
      };
    /** Takes the rows of `model` that match `filter` away, and puts them back. */
    const withoutRows =
      (model: { name: string }, filter: Row = {}): Setup =>
      async () => {
        const taken = (await rowsOf(model)
          .find(filter as never)
          .toArray()) as Row[];
        await rowsOf(model).deleteMany(filter as never);
        return async () => {
          if (taken.length > 0) await rowsOf(model).insertMany(taken as never);
        };
      };
    const emptyDatabase: Setup = together(
      ...models.map((model) => withoutRows(model)),
    );
    const feeRates =
      (rows: Row[]): Setup =>
      async () => {
        const restore = await withoutRows(FeeRate)();
        if (rows.length > 0) await rowsOf(FeeRate).insertMany(rows.map(clean));
        return async () => {
          await rowsOf(FeeRate).deleteMany({});
          if (typeof restore === 'function') await restore();
        };
      };

    // ---- the cache -----------------------------------------------------------
    const cacheHolds: Setup = () => {
      cacheStore.set(GROWTH_TRUTH_CACHE_KEY, CACHED_GROWTH_BLOCK);
    };
    const cacheReadFails: Setup = () => {
      cacheFault.get = true;
    };
    const cacheWriteFails: Setup = () => {
      cacheFault.set = true;
    };

    // ---- the clock -----------------------------------------------------------
    const clockAt =
      (iso: string): Setup =>
      () => {
        jest.setSystemTime(at(iso));
      };

    // ---- store failures --------------------------------------------------------
    /**
     * The `nth` call (counting only calls `matches` accepts) to `method` on a
     * model fails when it runs, and the call is recorded as an effect. The
     * read is never sent, so its command is missing from the step's commands.
     */
    const failCall =
      (
        model: { name: string },
        method: 'countDocuments' | 'aggregate' | 'distinct' | 'findOne',
        nth: number,
        matches: (args: unknown[]) => boolean = () => true,
        reason: unknown = failure(),
      ): Setup =>
      () => {
        const target = connection().model(model.name);
        const original = (
          target[method] as (...args: unknown[]) => object
        ).bind(target);
        let seen = 0;
        const spy = jest.spyOn(target, method).mockImplementation(((
          ...args: unknown[]
        ) => {
          const result = original(...args);
          if (!matches(args)) return result;
          seen += 1;
          if (seen !== nth) return result;
          injected.push({
            model: model.name,
            method,
            nth,
            // A pipeline is long: its first stage names it.
            call:
              method === 'aggregate'
                ? JSON.parse(JSON.stringify((args[0] as unknown[])[0]))
                : JSON.parse(JSON.stringify(args)),
          });
          return failWhenRun(result, reason);
        }) as never);
        return () => spy.mockRestore();
      };
    /** The `nth` `aggregate` on a model answers `rows`, as a store that answers oddly does. */
    const aggregateAnswers =
      (model: { name: string }, nth: number, rows: unknown): Setup =>
      () => {
        const target = connection().model(model.name);
        const original = target.aggregate.bind(target) as (
          ...args: unknown[]
        ) => unknown;
        let calls = 0;
        const spy = jest.spyOn(target, 'aggregate').mockImplementation(((
          ...args: unknown[]
        ) => {
          calls += 1;
          return calls === nth ? Promise.resolve(rows) : original(...args);
        }) as never);
        return () => spy.mockRestore();
      };
    /** The insights reads run with the growth block already cached. */
    const failMain = (setup: Setup): Setup => together(cacheHolds, setup);

    // ---- the activity write ----------------------------------------------------
    const activityWriteRefused: Setup = async () => {
      await connection().db!.command({
        collMod: collectionOf(AdminActivityEvent),
        validator: { action: { $ne: 'dashboard.numbers_viewed' } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      return async () => {
        await connection().db!.command({
          collMod: collectionOf(AdminActivityEvent),
          validator: {},
          validationLevel: 'off',
        });
      };
    };

    // ---- extra rows for single steps ---------------------------------------------
    /** Users made in the retention cohort, some active in the last week. */
    const extraCohort = (count: number): Setup =>
      together(
        withExtra(User, () =>
          Array.from({ length: count }, (_, i) =>
            user(200 + i, at('2026-10-10T00:00:00.000Z', i * HOUR), {
              provider: 'google',
              country: 'TH',
            }),
          ),
        ),
        withExtra(Point, () =>
          Array.from({ length: Math.min(count, 9) }, (_, i) =>
            point(200 + i, {
              user_id: userId(200 + i),
              createdAt: at('2026-11-13T05:00:00.000Z', i * HOUR),
            }),
          ),
        ),
      );
    /** Conversions from `startIso` on, one an hour, in a window before. */
    const extraConversions = (count: number, startIso: string): Setup =>
      withExtra(Conversion, () =>
        Array.from({ length: count }, (_, i) =>
          conv(300 + i, at(startIso, i * HOUR), {
            payout: 1,
            sale_amount: 10,
          }),
        ),
      );

    // ---- the steps ---------------------------------------------------------------
    const ins = (query = '') => get(`${INSIGHTS}${query}`);
    const num = (query = '', headers?: Record<string, string>) =>
      get(`${NUMBERS}${query}`, headers);

    /** Share lines that do not add up: this period not whole, the period before off. */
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
      // A row with no currency names no line.
      { _id: { period: 'current' }, commission: 1, memberCashback: 0 },
    ];
    const SHARE_ROWS_WITH_AN_UNKNOWN_PERIOD = [
      {
        _id: { period: 'later', currency: 'THB' },
        commission: 1,
        memberCashback: 0,
      },
    ];
    /**
     * Withdrawal totals as a store that did not cut each line would send them:
     * the pipeline cuts every line to two decimals, so the service never sees
     * a third decimal unless the store answers oddly. It must cut, not round.
     */
    const WITHDRAW_TOTALS_WITH_A_THIRD_DECIMAL = [
      {
        _id: 'pending',
        count: 2,
        totalAmount: 10.999,
        netAmount: 9.999,
        feeAmount: 1.005,
        oldestAt: at('2026-11-14T05:00:00.000Z'),
        pendingUnder24h: 1,
        pending24To48h: 1,
        pendingOver48h: 0,
      },
      {
        _id: 'approved',
        count: 1,
        totalAmount: 20.996,
        netAmount: 19.996,
        feeAmount: 1.005,
        oldestAt: at('2026-11-13T05:00:00.000Z'),
      },
    ];
    const AWAITING_ROWS_THAT_ARE_NOT_WHOLE = [
      { _id: 'THB', count: 0, minor: 1.5 },
    ];

    const STEPS: Step[] = [
      // -- an empty database first: every zero and null branch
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
      // -- stats and summary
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
      // -- insights: every range token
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
      // -- insights: market and scope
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
      // -- insights: GoGoCash's share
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
        setup: aggregateAnswers(
          Conversion,
          2,
          SHARE_ROWS_WITH_AN_UNKNOWN_PERIOD,
        ),
      },
      {
        slug: 'insights-share-read-answering-no-list-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: aggregateAnswers(Conversion, 2, { rows: 'not a list' }),
      },
      {
        slug: 'insights-share-read-answering-a-list-of-nothing-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: aggregateAnswers(Conversion, 2, [null]),
      },
      {
        slug: 'insights-share-read-that-hits-its-time-limit-leaves-it-out-and-warns-with-the-code',
        request: ins('?include=share'),
        setup: failMain(
          failCall(Conversion, 'aggregate', 2, () => true, timeLimit()),
        ),
      },
      {
        slug: 'insights-share-fee-read-that-fails-with-text-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: failMain(
          failCall(FeeRate, 'findOne', 1, () => true, 'mongo down as text'),
        ),
      },
      {
        slug: 'insights-share-lines-that-do-not-add-up-keep-their-money-and-warn',
        request: ins('?include=share'),
        setup: together(
          // A currency that is not a 3-letter code is logged as UNKNOWN.
          withExtra(Conversion, () => [
            conv(60, '2026-11-14T00:00:00.000Z', {
              currency: ' dollars ',
              payout: 3.3,
              sale_amount: 33,
            }),
          ]),
          aggregateAnswers(Conversion, 2, SHARE_ROWS_THAT_DO_NOT_ADD_UP),
        ),
      },
      {
        slug: 'insights-share-with-a-fee-that-is-not-finite-leaves-it-out-and-warns',
        request: ins('?include=share'),
        setup: feeRates(FEE_RATE_NON_FINITE),
      },
      {
        slug: 'insights-include-other-than-share-is-refused',
        request: ins('?include=other'),
      },
      {
        slug: 'insights-cuts-withdrawal-totals-the-store-sends-with-a-third-decimal',
        request: ins(),
        setup: aggregateAnswers(
          Withdraw,
          1,
          WITHDRAW_TOTALS_WITH_A_THIRD_DECIMAL,
        ),
      },
      {
        slug: 'insights-bank-details-read-answering-odd-rows-leaves-the-money-out-and-warns',
        request: ins(),
        setup: aggregateAnswers(Withdraw, 2, AWAITING_ROWS_THAT_ARE_NOT_WHOLE),
      },
      {
        slug: 'insights-bank-details-read-answering-no-list-leaves-the-money-out-and-warns',
        request: ins(),
        setup: aggregateAnswers(Withdraw, 2, { rows: 'not a list' }),
      },
      {
        slug: 'insights-bank-details-read-answering-a-list-of-nothing-leaves-the-money-out-and-warns',
        request: ins(),
        setup: aggregateAnswers(Withdraw, 2, [null]),
      },
      {
        slug: 'insights-bank-details-read-that-hits-its-time-limit-leaves-the-money-out-and-warns-with-the-code',
        request: ins(),
        setup: failMain(
          failCall(Withdraw, 'aggregate', 2, () => true, timeLimit()),
        ),
      },
      // -- the growth block and its cache
      {
        slug: 'insights-growth-cache-hit-serves-the-cached-block-and-reads-nothing-for-it',
        request: ins(),
        setup: cacheHolds,
      },
      {
        slug: 'insights-growth-cache-read-fault-warns-and-recomputes',
        request: ins(),
        setup: cacheReadFails,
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
      // -- alerts that need a different state
      {
        slug: 'insights-pending-withdrawals-under-48-hours-raise-the-pending-alert-not-the-aged-one',
        request: ins(),
        setup: withoutRows(Withdraw, { _id: withdrawId(5) }),
      },
      {
        slug: 'insights-with-a-pending-withdrawal-whose-created-at-is-text-leaves-the-oldest-time-out',
        request: ins(),
        setup: withExtra(Withdraw, () => [
          withdraw(50, { createdAt: 'not a date' }),
        ]),
      },
      {
        slug: 'insights-with-networks-that-have-no-listed-name-and-no-offer-id',
        request: ins(),
        setup: together(
          withExtra(Conversion, () => [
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
            // Five conversions with no offer id and no name: enough to be in
            // the top eight brands.
            ...Array.from({ length: 5 }, (_, i) =>
              conv(63 + i, '2026-11-14T03:00:00.000Z', {
                offer_id: undefined,
                offer_name: undefined,
              }),
            ),
          ]),
          // A link with no offer id, clicked in the window.
          withExtra(Deeplink, () => [
            link(20, {
              merchant_id: 20,
              user_id: userId(50),
              click_date: [at('2026-11-05T05:00:00.000Z')],
            }),
          ]),
          // A favourite with no offer is Unknown offer, with an empty id.
          withExtra(FavoriteOffer, () => [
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
      // -- the numbers read
      {
        slug: 'numbers-default-reads-30-days-and-logs-one-access-entry',
        request: num(),
      },
      { slug: 'numbers-7d', request: num('?range=7d') },
      { slug: 'numbers-90d', request: num('?range=90d') },
      { slug: 'numbers-all-has-no-period-before', request: num('?range=all') },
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
      // -- a read that fails: each of the 31 call sites, alone
      {
        slug: 'stats-answers-500-when-the-member-count-fails',
        request: get(STATS),
        setup: failCall(User, 'countDocuments', 1),
      },
      {
        slug: 'stats-answers-500-when-the-mycashback-count-fails',
        request: get(STATS),
        setup: failCall(UserMyCashback, 'countDocuments', 1),
      },
      {
        slug: 'summary-answers-500-when-the-conversion-totals-fail',
        request: get(SUMMARY),
        setup: failCall(Conversion, 'aggregate', 1),
      },
      {
        slug: 'summary-answers-500-when-the-withdrawal-totals-fail',
        request: get(SUMMARY),
        setup: failCall(Withdraw, 'aggregate', 1),
      },
      {
        slug: 'insights-answers-500-when-the-member-total-fails',
        request: ins(),
        setup: failMain(failCall(User, 'countDocuments', 1)),
      },
      {
        slug: 'insights-answers-500-when-the-mycashback-total-fails',
        request: ins(),
        setup: failMain(failCall(UserMyCashback, 'countDocuments', 1)),
      },
      {
        slug: 'insights-answers-500-when-the-prior-member-total-fails',
        request: ins(),
        setup: failMain(failCall(User, 'countDocuments', 2)),
      },
      {
        slug: 'insights-answers-500-when-the-prior-mycashback-total-fails',
        request: ins(),
        setup: failMain(failCall(UserMyCashback, 'countDocuments', 2)),
      },
      {
        slug: 'insights-answers-500-when-the-new-member-count-fails',
        request: ins(),
        setup: failMain(failCall(User, 'countDocuments', 3)),
      },
      {
        slug: 'insights-answers-500-when-the-new-mycashback-count-fails',
        request: ins(),
        setup: failMain(failCall(UserMyCashback, 'countDocuments', 3)),
      },
      {
        slug: 'insights-answers-500-when-the-missing-created-at-count-fails',
        request: ins(),
        setup: failMain(failCall(User, 'countDocuments', 4)),
      },
      {
        slug: 'insights-answers-500-when-the-future-created-at-count-fails',
        request: ins(),
        setup: failMain(failCall(User, 'countDocuments', 5)),
      },
      {
        slug: 'insights-answers-500-when-the-prior-new-member-count-fails',
        request: ins(),
        setup: failMain(failCall(User, 'countDocuments', 6)),
      },
      {
        slug: 'insights-answers-500-when-the-member-growth-read-fails',
        request: ins(),
        setup: failMain(failCall(User, 'aggregate', 1)),
      },
      {
        slug: 'insights-answers-500-when-the-conversion-read-fails',
        request: ins(),
        setup: failMain(failCall(Conversion, 'aggregate', 1)),
      },
      {
        slug: 'insights-answers-500-when-the-withdrawal-read-fails',
        request: ins(),
        setup: failMain(failCall(Withdraw, 'aggregate', 1)),
      },
      {
        slug: 'insights-answers-500-when-the-quest-read-fails',
        request: ins(),
        setup: failMain(failCall(Quest, 'aggregate', 1)),
      },
      {
        slug: 'insights-answers-500-when-the-click-read-fails',
        request: ins(),
        setup: failMain(failCall(Deeplink, 'aggregate', 1)),
      },
      {
        slug: 'insights-answers-500-when-the-catalogue-read-fails',
        request: ins(),
        setup: failMain(failCall(Offer, 'aggregate', 1)),
      },
      {
        slug: 'insights-answers-500-when-the-favourites-read-fails',
        request: ins(),
        setup: failMain(failCall(FavoriteOffer, 'aggregate', 1)),
      },
      {
        slug: 'insights-answers-500-when-the-points-read-fails',
        request: ins(),
        setup: failMain(failCall(Point, 'aggregate', 1)),
      },
      {
        slug: 'insights-share-leaves-the-share-out-and-warns-when-the-fee-read-fails',
        request: ins('?include=share'),
        setup: failMain(failCall(FeeRate, 'findOne', 1)),
      },
      {
        slug: 'insights-share-leaves-the-share-out-and-warns-when-the-share-read-fails',
        request: ins('?include=share'),
        setup: failMain(failCall(Conversion, 'aggregate', 2)),
      },
      {
        slug: 'insights-leaves-the-bank-details-money-out-and-warns-when-its-read-fails',
        request: ins(),
        setup: failMain(failCall(Withdraw, 'aggregate', 2)),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-registered-count-fails',
        request: ins(),
        setup: failCall(User, 'countDocuments', 1, (args) =>
          JSON.stringify(args[0] ?? null).includes('disabled'),
        ),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-cohort-read-fails',
        request: ins(),
        setup: failCall(User, 'distinct', 1),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-active-link-read-fails',
        request: ins(),
        setup: failCall(Deeplink, 'distinct', 1),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-shopper-link-read-fails',
        request: ins(),
        setup: failCall(Deeplink, 'distinct', 2),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-week-link-read-fails',
        request: ins(),
        setup: failCall(Deeplink, 'distinct', 3),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-active-conversion-read-fails',
        request: ins(),
        setup: failCall(Conversion, 'distinct', 1),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-shopper-conversion-read-fails',
        request: ins(),
        setup: failCall(Conversion, 'distinct', 2),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-week-conversion-read-fails',
        request: ins(),
        setup: failCall(Conversion, 'distinct', 3),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-active-points-read-fails',
        request: ins(),
        setup: failCall(Point, 'distinct', 1),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-week-points-read-fails',
        request: ins(),
        setup: failCall(Point, 'distinct', 2),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-active-withdrawals-read-fails',
        request: ins(),
        setup: failCall(Withdraw, 'distinct', 1),
      },
      {
        slug: 'insights-omits-the-growth-block-and-warns-when-the-week-withdrawals-read-fails',
        request: ins(),
        setup: failCall(Withdraw, 'distinct', 2),
      },
    ];

    async function runStep(name: string, step: Step) {
      jest.setSystemTime(NOW);
      resetCaller();
      cacheStore.clear();
      cacheFault.get = false;
      cacheFault.set = false;
      const undo = await step.setup?.();
      try {
        await replay(name, step.request);
      } finally {
        if (typeof undo === 'function') await undo();
        jest.setSystemTime(NOW);
      }
    }

    STEPS.forEach((step, index) => {
      const name = `${String(index + 1).padStart(3, '0')}-${step.slug}`;
      it(name, () => runStep(name, step));
    });
  },
);
