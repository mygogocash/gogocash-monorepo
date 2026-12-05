import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection, type Types } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import { User } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';

import {
  RECORDING_ADMIN,
  commandLog,
  rowChanges,
} from '../brand-grouping/testing/recorded-effects';
import { asCaller, rejectCalls } from '../brand-grouping/testing/recording-kit';
import { AdminGoGoPassController } from './admin-gogopass.controller';
import { ADMIN_GOGOPASS_PORT_PROVIDER } from './admin-gogopass.mongo.adapter';
import { AdminGoGoPassService } from './admin-gogopass.service';
import {
  boundsLog,
  commandStartedOn,
  idOf,
  rejectAtExec,
  withEnv,
  without,
  type Row,
} from './testing/recorded-reads';

/**
 * #6402 Part 4a: what the three GoGoPass admin routes answer, which driver
 * commands they send and which access-log rows they write, recorded on today's
 * code before the folder moves behind the data-access layer (Part 9b).
 *
 *   GET /admin/gogopass                 the summary frames
 *   GET /admin/gogopass/members         the members table
 *   GET /admin/gogopass/members/:userId one member's panel
 *
 * The folder has no module of its own (`admin.module.ts` lists its controller
 * and service), so `GoGoPassRecordedModule` wires what production wires: the
 * controller, the service, the activity service the controller's access log
 * uses, the admin scope, the real `UserDataModule` (the `UserReadPort` the
 * one-member read calls) and the Membership, redemption and Point models. Only
 * `AuthAdminGuard` is replaced, so the real `RolesGuard` runs.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on `users`, `memberships`,
 * `gogopass_benefit_redemptions` and `points`, pipelines included, and the
 * `maxTimeMS` each carried; every row change in those four (read through a
 * second connection that does not monitor commands: a read changes none); the
 * new rows of `admin_activity_events`; and every log line.
 *
 * The routes read the clock (`new Date()`) and `process.env`, so the clock is
 * the harness's 15 Nov 2026 05:00 UTC and a step that needs another switch
 * sets it for that step alone. A store failure is injected as a rejected
 * promise at the read (`rejectAtExec`), so a `.catch()` that swallows it
 * changes the answer. Everything is synthetic: names are "Synthetic ...",
 * addresses end `.invalid`, no number is a real one.
 */
@Module({
  imports: [
    AdminScopeModule,
    UserDataModule,
    MongooseModule.forFeature([
      { name: Membership.name, schema: MembershipSchema },
      {
        name: GoGoPassBenefitRedemption.name,
        schema: GoGoPassBenefitRedemptionSchema,
      },
      { name: Point.name, schema: PointSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [AdminGoGoPassController],
  providers: [
    AdminGoGoPassService,
    ADMIN_GOGOPASS_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class GoGoPassRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SUMMARY = '/admin/gogopass';
const MEMBERS = '/admin/gogopass/members';
const at = (iso: string) => new Date(iso);
const DAY = 86_400_000;

const SEEDED_AT = at('2026-11-01T05:00:00.000Z');
/** The harness clock: 15 Nov 2026 05:00 UTC. */
const NOW = at('2026-11-15T05:00:00.000Z');

/*
 * Benefit months at NOW (`resolveGoGoPassBenefitMonth`): a month starts on the
 * purchase's day and time. Purchase A started this month on 12 Nov 03:30. The
 * month-end purchase B (30 Jun) has no 30 Nov yet at NOW, so its month started
 * on 30 Oct: that is the branch that steps back one month.
 */
const PURCHASE_A = at('2026-09-12T03:30:00.000Z');
const MONTH_A = at('2026-11-12T03:30:00.000Z');
const PURCHASE_B = at('2026-06-30T10:00:00.000Z');
const MONTH_B = at('2026-10-30T10:00:00.000Z');
const BONUS_ACTION = 'quest_task_v2_gogopass_bonus';

const userId = (n: number) => idOf(1, n);
const hex = (n: number) => userId(n).toHexString();

/** One account. Its contact data is never returned: the answers carry the username alone. */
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

/** One RevenueCat GoGoPass membership; by default it is in the member set, in the pilot. */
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

/** One fee waiver: `n` is the member, `slot` the waiver of the month. */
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

/** One Quest bonus ledger row; `k` tells one of a member's rows from another. */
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

/** Rows that go in for one step and come out after it, by model name. */
type Own = {
  User?: Row[];
  Membership?: Row[];
  GoGoPassBenefitRedemption?: Row[];
  Point?: Row[];
};

/**
 * The base seed. Every row of the set filter's decoy list is here, each
 * differing from a listed member in that one clause (see the PR's decoy
 * table). Members 1 to 20, 28 and 29 are the head-office list.
 */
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
    // Erasure date stored as null: found, as a missing field is.
    user(9, 'Synthetic India', { anonymized_at: null }),
    // A regular expression `a.c` would match this one; the text `a.c` does not.
    user(10, 'Synthetic Juliet abc'),
    user(11, 'Synthetic Kilo a.c'),
    user(12, 'Synthetic Lima'),
    // No market, a null market and a blank one: the list folds the first two
    // into Thailand and leaves the blank one out.
    without(user(13, 'Synthetic Mike a*'), 'market'),
    user(14, 'Synthetic November', { market: null }),
    user(15, 'Synthetic Oscar', { market: '' }),
    user(16, 'Synthetic Papa', { market: 'VN' }),
    user(17, 'Synthetic Quebec', { market: 'VN' }),
    user(18, 'Synthetic Romeo', { market: 'LA' }),
    user(19, 'Synthetic Sierra', { market: 'PH' }),
    user(20, 'Synthetic Tango', { market: 'SG' }),
    // Left out of every answer, each by one clause (21 to 25 below).
    user(21, 'Synthetic Excluded Source'),
    user(22, 'Synthetic Excluded Entitlement'),
    user(23, 'Synthetic Excluded Sandbox'),
    user(24, 'Synthetic Excluded Status'),
    user(25, 'Synthetic Erased', {
      anonymized_at: at('2026-10-20T00:00:00.000Z'),
    }),
    // Member 26 has a membership and no account row; 27 has an account and no membership.
    user(27, 'Synthetic Plain'),
    // A username that is another member's id, so a search for that id finds both.
    user(28, hex(3)),
    user(29, null),
  ],
  Membership: [
    // Inserted before member 1 and with the same start date: only the second
    // sort key (the member id) puts member 1 first.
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
    // No purchase date: the benefit month is anchored on `start_date`.
    without(
      membership(3, 'cancelled', {
        provider_store: 'stripe',
        start_date: at('2026-11-12T00:00:00.000Z'),
        end_date: at('2026-11-30T00:00:00.000Z'),
        will_renew: false,
      }),
      'original_purchase_at',
    ),
    // The period ended a minute before NOW although the status is active.
    membership(4, 'active', {
      provider_store: 'promotional',
      start_date: at('2026-10-01T04:00:00.000Z'),
      end_date: at('2026-11-14T23:59:00.000Z'),
    }),
    // `will_renew` was never stored.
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
    // Status `expired` with an end date still ahead: not in the pilot.
    membership(7, 'expired', {
      start_date: at('2026-09-01T04:00:00.000Z'),
      end_date: at('2026-12-01T04:00:00.000Z'),
      will_renew: false,
    }),
    // The period ends at NOW exactly: not in the pilot (`end_date` must be after).
    membership(8, 'active', {
      provider_store: 'mac_app_store',
      start_date: at('2026-10-15T04:00:00.000Z'),
      end_date: NOW,
    }),
    // The newest start; the store is stored with capitals and spaces.
    membership(9, 'active', {
      provider_store: ' Play_Store ',
      start_date: at('2026-11-13T04:00:00.000Z'),
    }),
    // No purchase date and no store: anchored on `start_date`, store unknown.
    without(
      membership(10, 'active', { start_date: at('2026-10-28T00:00:00.000Z') }),
      'original_purchase_at',
      'provider_store',
    ),
    membership(11, 'active', {
      provider_store: 'synthetic_store',
      start_date: at('2026-11-03T04:00:00.000Z'),
    }),
    // The purchase is after NOW: no benefit month has started.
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
    // Differ from a listed member in one clause each: source, entitlement,
    // environment, status.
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
    // Last month's waiver of member 3: same member, key and slot, other month.
    waiver(3, 1, at('2026-10-12T00:00:00.000Z'), 10),
    // Member 4's period has ended: same month as member 1's, another member.
    waiver(4, 1, MONTH_A, 10),
    // Member 5: another benefit key; and slot 3, which no month has.
    waiver(5, 1, MONTH_A, 8, { benefit_key: 'synthetic_other_benefit_v1' }),
    waiver(5, 3, MONTH_A, 8),
    // A fee with more than two decimals: cut, not rounded.
    waiver(6, 1, MONTH_A, 12.345),
    waiver(7, 1, MONTH_A, 10),
    waiver(8, 1, MONTH_A, 10),
    waiver(9, 1, MONTH_A, 15),
    waiver(10, 1, at('2026-10-28T00:00:00.000Z'), 7),
    // The month that would start on the future purchase date: never read.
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
    // Taken back and never added: the net is not negative.
    bonus(3, 1, 'remove', 10),
    bonus(7, 1, 'add', 20),
    bonus(16, 1, 'add', 60),
    bonus(25, 1, 'add', 300),
  ],
};

/** A market whose only members have ended or expired, one with Quest bonus points each. */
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

/** One pilot member whose purchase is after NOW, in a market of his own. */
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

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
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

/** A read of the step fails; `after` names the model whose read starts together with it. */
type Fail = {
  model: string;
  method: string;
  calls?: number[];
  how?: 'exec' | 'reject';
  after?: string;
};
type Opts = {
  /** Changes to the caller for this step alone. */
  as?: Row;
  /** Environment variables for this step alone. */
  env?: Record<string, string | undefined>;
  own?: Own;
  fail?: Fail;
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
    { fail: { model: Membership.name, method: 'aggregate' } },
  ],
  [
    '141-summary-waiver-read-fails-and-answers-500',
    get(SUMMARY),
    {
      fail: {
        model: GoGoPassBenefitRedemption.name,
        method: 'find',
        after: Point.name,
      },
    },
  ],
  [
    '142-summary-bonus-read-fails-and-answers-500',
    get(SUMMARY),
    {
      fail: {
        model: Point.name,
        method: 'find',
        after: GoGoPassBenefitRedemption.name,
      },
    },
  ],
  [
    '143-list-membership-read-fails-and-answers-500',
    get(MEMBERS),
    { fail: { model: Membership.name, method: 'aggregate' } },
  ],
  [
    '144-list-waiver-read-fails-and-answers-500',
    get(MEMBERS),
    { fail: { model: GoGoPassBenefitRedemption.name, method: 'find' } },
  ],
  [
    '145-list-access-log-write-fails-and-nothing-is-answered-but-500',
    get(MEMBERS),
    {
      fail: { model: AdminActivityEvent.name, method: 'create', how: 'reject' },
    },
  ],
  [
    '146-member-account-read-fails-and-answers-500',
    panel(1),
    { fail: { model: User.name, method: 'findById' } },
  ],
  [
    '147-member-membership-read-fails-and-answers-500',
    panel(1),
    { fail: { model: Membership.name, method: 'findOne' } },
  ],
  [
    '148-member-waiver-read-fails-and-answers-500',
    panel(1),
    {
      fail: {
        model: GoGoPassBenefitRedemption.name,
        method: 'find',
        after: Point.name,
      },
    },
  ],
  [
    '149-member-bonus-read-fails-and-answers-500',
    panel(1),
    {
      fail: {
        model: Point.name,
        method: 'find',
        after: GoGoPassBenefitRedemption.name,
      },
    },
  ],
  [
    '150-member-access-log-write-fails-and-nothing-is-answered-but-500',
    panel(1),
    {
      fail: { model: AdminActivityEvent.name, method: 'create', how: 'reject' },
    },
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

describeLocalMongo('admin GoGoPass, recorded responses (#6402 Part 4a)', () => {
  jest.setTimeout(120_000);
  let side: Connection;
  const caller: Row = structuredClone(RECORDING_ADMIN);
  const sideConnection = (): Connection => side;
  const collectionOf = (model: string) =>
    connection().model(model).collection.collectionName;
  const collections = () =>
    [
      User.name,
      Membership.name,
      GoGoPassBenefitRedemption.name,
      Point.name,
    ].map(collectionOf);

  const { replay, connection } = useAdminSlice(
    'admin-gogopass',
    baseMongoUri!,
    {
      module: GoGoPassRecordedModule,
      guards: [AuthAdminGuard],
      user: caller,
      // The switches the routes read, unset for the file so the machine's own
      // cannot reach a recording; a step sets what it needs.
      env: {
        GOGOPASS_BILLING_LEDGER_ENABLED: undefined,
        REVENUECAT_ACCEPTED_ENVIRONMENT: undefined,
        RAILWAY_ENVIRONMENT_NAME: undefined,
      },
      mongo: { monitorCommands: true },
      effects: {
        commands: commandLog(() => connection(), collections),
        bounds: boundsLog(() => connection(), collections),
        rows: rowChanges(sideConnection, collections),
        logs: everyLogEffect(),
      },
    },
  );

  async function plant(rows: Own): Promise<void> {
    for (const [model, docs] of Object.entries(rows)) {
      if (docs.length === 0) continue;
      await side
        .collection(collectionOf(model))
        .insertMany(docs.map((row: Row) => ({ ...row })));
    }
  }

  async function unplant(rows: Own): Promise<void> {
    for (const [model, docs] of Object.entries(rows)) {
      await side.collection(collectionOf(model)).deleteMany({
        _id: { $in: docs.map((row: Row) => row._id as Types.ObjectId) },
      });
    }
  }

  /** The step's failure, and how to take it away. */
  function arm(fail: Fail): { release: () => void } {
    const model = connection().model(fail.model);
    const calls = fail.calls ?? [1];
    if (fail.how === 'reject') {
      const spy = rejectCalls(model, fail.method, calls);
      return { release: () => spy.mockRestore() };
    }
    const sibling = fail.after
      ? commandStartedOn(connection().getClient(), collectionOf(fail.after))
      : undefined;
    const spy = rejectAtExec(
      model,
      fail.method,
      calls,
      sibling ? () => sibling.started : undefined,
    );
    return {
      release: () => {
        spy.mockRestore();
        sibling?.stop();
      },
    };
  }

  beforeAll(async () => {
    // The two schemas build no index at boot; the seeds must obey their unique ones.
    await connection().model(Membership.name).createIndexes();
    await connection().model(GoGoPassBenefitRedemption.name).createIndexes();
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
    await plant(BASE);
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
    if (opts.own) await plant(opts.own);
    const failure = opts.fail ? arm(opts.fail) : undefined;
    try {
      await withEnv(opts.env ?? {}, () =>
        asCaller(caller, opts.as ?? {}, () => replay(name, req)),
      );
    } finally {
      failure?.release();
      if (opts.own) await unplant(opts.own);
    }
  });
});
