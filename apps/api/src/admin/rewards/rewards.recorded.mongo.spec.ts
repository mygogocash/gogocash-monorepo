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
import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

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
  fixedId,
  newRowsVia,
  replaceRows,
  warmPool,
  wireCommands,
  type Row,
} from '../money-operations/testing/recording-effects';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from '../wallets/schemas/wallet-adjustment.schema';
import { RewardGiveController } from './reward-give.controller';
import { RewardKeyReleaseService } from './reward-key-release.service';
import { REWARD_KEY_RELEASE_PORT_PROVIDER } from './reward-key-release.mongo.adapter';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { RewardListService } from './reward-list.service';
import { REWARD_LIST_PORT_PROVIDER } from './reward-list.mongo.adapter';
import { RewardsController } from './rewards.controller';
import { REWARDS_READ_PORT_PROVIDER } from './rewards-read.mongo.adapter';
import { RewardsService } from './rewards.service';
import { ScheduledRewardCancelService } from './scheduled-reward-cancel.service';
import { SCHEDULED_REWARD_CANCEL_PORT_PROVIDER } from './scheduled-reward-cancel.mongo.adapter';
import {
  RewardKeyRefusal,
  RewardKeyRefusalSchema,
  RewardKeyRelease,
  RewardKeyReleaseSchema,
  ensureRewardKeyIndexes,
} from './schemas/reward-key.schema';
import {
  ScheduledReward,
  ScheduledRewardSchema,
  ensureScheduledRewardIndexes,
} from './schemas/scheduled-reward.schema';
import {
  ACTIVITY,
  ADJUSTMENTS,
  ADMIN,
  ADMINS,
  CONVERSIONS,
  MISSING_MEMBER,
  REFUSALS,
  RELEASES,
  SCHEDULED,
  SCHEDULED_ONE,
  USERS,
  adjustment,
  hex,
  listEffectHash,
  member,
  payout,
} from './testing/recorded-reward-rows';

/**
 * #6405 Part 14: what the six `admin/rewards` routes answer, which driver
 * commands they send, which rows they change, which Platform activity rows
 * they write and what they log, recorded on today's code before the folder
 * moves behind the data-access layer (Parts 15 to 17). The routes:
 * `GET /admin/rewards/summary`, `GET /admin/rewards`, `GET
 * /admin/rewards/givers` (RewardsController), and `POST /admin/rewards/give`,
 * `POST /admin/rewards/scheduled/:id/cancel`, `POST
 * /admin/rewards/key-release` (RewardGiveController).
 *
 * The folder has no module of its own (`admin.module.ts` lists its two
 * controllers and four services), so `RewardsRecordedModule` wires what
 * production wires for these routes: both controllers, the four services,
 * their seven models, the activity service and the admin scope.
 * `AuthAdminGuard` is replaced; the real `RolesGuard` runs (no
 * `AdminRoleService`, so the built-in role catalog). Nothing is stood in.
 * The two key stores' and the later payouts' index fences are built once
 * before the first step, so no step records an index build.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte
 * for byte); every driver command on the seven collections of the folder
 * (`users`, `walletadjustments`, `conversions`, `scheduled_rewards`,
 * `reward_key_refusals`, `reward_key_releases`, `admin_activity_events`) and
 * on `payout_records`, whole, in the order sent (a run of reads outside a
 * transaction in sorted order); every row change of the first six (read
 * through a second connection); the new rows of `admin_activity_events`; and
 * every log line.
 *
 * NOT RECORDED HERE: the payout worker (`ScheduledRewardPayoutService`, a
 * cron, no route) and the admin scope's own reads of `admin_regions` and
 * `useradmins` (another module's). The two-worker races are the contract
 * specs' (Parts 15 to 17); here a rival writes once, at a seam, through the
 * second connection.
 */
@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
      { name: User.name, schema: UserSchema },
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: ScheduledReward.name, schema: ScheduledRewardSchema },
      { name: RewardKeyRefusal.name, schema: RewardKeyRefusalSchema },
      { name: RewardKeyRelease.name, schema: RewardKeyReleaseSchema },
    ]),
  ],
  controllers: [RewardsController, RewardGiveController],
  providers: [
    RewardsService,
    // #6405 Part 15c: RewardsService reads through this port.
    REWARDS_READ_PORT_PROVIDER,
    RewardListService,
    REWARD_LIST_PORT_PROVIDER,
    ScheduledRewardCancelService,
    SCHEDULED_REWARD_CANCEL_PORT_PROVIDER,
    RewardKeyReleaseService,
    // #6405 Part 15b: the release reads and writes through its port and runs
    // in TransactionPort.
    REWARD_KEY_RELEASE_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AdminActivityService,
    // #7389: AdminActivityService writes through this port.
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class RewardsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const BASE = '/admin/rewards';
const ME = 'recorder-admin';
const query = (params: Record<string, string | string[]>) => {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    for (const one of Array.isArray(value) ? value : [value]) {
      parts.push(`${key}=${encodeURIComponent(one)}`);
    }
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
};
const summary = (): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}/summary`,
});
const history = (
  params: Record<string, string | string[]> = {},
): RecordedRequest => ({ method: 'GET', path: `${BASE}${query(params)}` });
const givers = (params: Record<string, string> = {}): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}/givers${query(params)}`,
});
const actorHeader = (id: string = ME) => ({ 'x-expected-admin-id': id });
const giveBody = (
  body: unknown,
  headers: Record<string, string> = actorHeader(),
): RecordedRequest => ({
  method: 'POST',
  path: `${BASE}/give`,
  headers,
  body,
});
const give = (rows: unknown, headers?: Record<string, string>) =>
  giveBody({ rows }, headers);
const cancelBody = (
  id: string,
  body: unknown,
  headers: Record<string, string> = actorHeader(),
): RecordedRequest => ({
  method: 'POST',
  path: `${BASE}/scheduled/${id}/cancel`,
  headers,
  body,
});
const CANCEL_REASON = 'Synthetic reason the admin typed';
const cancel = (id: string, headers?: Record<string, string>) =>
  cancelBody(id, { reason: CANCEL_REASON }, headers);
const releaseBody = (
  body: unknown,
  headers: Record<string, string> = actorHeader(),
): RecordedRequest => ({
  method: 'POST',
  path: `${BASE}/key-release`,
  headers,
  body,
});
const RELEASE_REASON = 'Member asked us to drop it';
const release = (key: string, headers?: Record<string, string>) =>
  releaseBody({ key, reason: RELEASE_REASON }, headers);

const m = (n: number) => hex(member(n));
const p = (n: number) => hex(payout(n));

/**
 * Ids with hexadecimal letters, for the steps that send an id in capitals:
 * the first twelve ids of each group are digits only, so their capitals are
 * the same text. Member 10 and payout 10 end in `a`; the admin is a made-up
 * giver no row names, so its step shows the filter sent lowercase.
 */
const MEMBER_WITH_LETTER = m(10);
const PAYOUT_WITH_LETTER = p(10);
const ADMIN_WITH_LETTER = hex(fixedId(0x18, 10));
/** The capitals each uppercase step sends; each must differ from its id. */
const CAPITALS = [
  MEMBER_WITH_LETTER,
  PAYOUT_WITH_LETTER,
  ADMIN_WITH_LETTER,
].map((id) => [id, id.toUpperCase()] as const);

/** A list row: 10.00 THB giveaway to member 1 unless a field says otherwise. */
const row = (n: number, change: Row = {}): Row => ({
  key: `give-key-${n}`,
  user: m(1),
  reward_kind: 'giveaway',
  reason: 'Synthetic reward',
  amount: '10.00',
  currency: 'THB',
  ...change,
});
/** `minutes` after the step's own clock, as a pay_at text in UTC. */
const after = (now: Date, minutes: number) =>
  new Date(now.getTime() + minutes * 60_000).toISOString();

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
const NO_IDENTITY: Row = { sub: undefined };

const LIST_SWITCH = 'REWARD_BATCH_ENABLED';
const GRANT_SWITCH = 'REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED';
const INDEX_READY = 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY';
const SCHEDULE_SWITCH = 'REWARD_SCHEDULE_ENABLED';
const ACCOUNTANT_ONLY = 'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY';
const DUAL_WRITE = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';

type SeedName =
  | 'users'
  | 'adjustments'
  | 'conversions'
  | 'scheduled'
  | 'refusals'
  | 'releases'
  | 'activity'
  | 'admins';
const SEEDS: Record<SeedName, { model: string; rows: Row[] }> = {
  users: { model: User.name, rows: USERS },
  adjustments: { model: WalletAdjustment.name, rows: ADJUSTMENTS },
  conversions: { model: Conversion.name, rows: CONVERSIONS },
  scheduled: { model: ScheduledReward.name, rows: SCHEDULED },
  refusals: { model: RewardKeyRefusal.name, rows: REFUSALS },
  releases: { model: RewardKeyRelease.name, rows: RELEASES },
  activity: { model: AdminActivityEvent.name, rows: ACTIVITY },
  admins: { model: UserAdmin.name, rows: ADMINS },
};
/** The folder's collections whose row changes each step keeps. */
const CHANGED: SeedName[] = [
  'users',
  'adjustments',
  'conversions',
  'scheduled',
  'refusals',
  'releases',
];

type Fail = {
  model: string;
  method: string;
  calls: number[];
  /** `exec`: the query fails when run; `reject`: the call's promise rejects. */
  how?: 'exec' | 'reject';
};
type Seam = {
  model: string;
  method: string;
  nth: number;
  /** `exec` for a chained query, `call` for a method that answers a promise. */
  how: 'exec' | 'call';
  /** What another writer does, through the second connection. */
  rival: (side: Connection) => Promise<unknown>;
};
type Opts = {
  as?: Row;
  env?: Record<string, string | undefined>;
  fail?: Fail;
  seam?: Seam;
  /** Rows only this step holds, planted after the seeds and before the call. */
  plant?: (side: Connection) => Promise<unknown>;
  /** The payout (hex id) a worker must hold an unexpired lease on at the call. */
  leased?: string;
};
type Request = RecordedRequest | ((now: Date) => RecordedRequest);
type Step = [name: string, req: Request, opts?: Opts];

const failing = (
  model: string,
  method: string,
  calls: number[] = [1],
  how: 'exec' | 'reject' = 'exec',
): Opts => ({ fail: { model, method, calls, how } });
const activityWriteFails = (...calls: number[]): Opts =>
  failing(AdminActivityEvent.name, 'create', calls, 'reject');

// ---------------------------------------------------------------- summary

const SUMMARY_STEPS: Step[] = [
  ['10-head-office-reads-the-totals-of-this-bangkok-month-and-year', summary()],
  ['11-viewer-reads-the-totals', summary(), { as: { role: 'viewer' } }],
  ['12-support-reads-the-totals', summary(), { as: { role: 'support' } }],
  [
    '13-country-team-reads-its-members-and-members-with-no-market',
    summary(),
    { as: COUNTRY('TH') },
  ],
  [
    '14-country-team-of-another-market-reads-only-its-members',
    summary(),
    { as: COUNTRY('VN') },
  ],
  [
    '15-country-team-of-no-country-reads-zero-and-sends-nothing',
    summary(),
    { as: COUNTRY() },
  ],
  ['16-region-team-reads-its-region', summary(), { as: REGION('sea') }],
  [
    '17-custom-role-is-refused-the-totals',
    summary(),
    { as: CUSTOM('withdraw:approve') },
  ],
  [
    '18-admin-with-no-identity-reads-as-its-scope-says',
    summary(),
    { as: NO_IDENTITY },
  ],
  [
    '19-totals-read-fails',
    summary(),
    failing(WalletAdjustment.name, 'aggregate'),
  ],
  [
    '20-a-query-on-the-totals-changes-nothing',
    { method: 'GET', path: `${BASE}/summary?month=11` },
  ],
];

// ---------------------------------------------------------------- history

const HISTORY_STEPS: Step[] = [
  ['30-default-lists-the-given-rewards-newest-first', history()],
  ['31-second-page-of-5', history({ page: '2', limit: '5' })],
  ['32-limit-of-1-shows-the-newest', history({ limit: '1' })],
  ['33-limit-of-100-shows-every-row', history({ limit: '100' })],
  ['34-limit-of-101-is-refused', history({ limit: '101' })],
  ['35-limit-of-0-is-refused', history({ limit: '0' })],
  ['36-page-of-0-is-refused', history({ page: '0' })],
  ['37-page-of-10001-is-refused', history({ page: '10001' })],
  ['38-page-that-is-not-a-number-is-refused', history({ page: 'abc' })],
  [
    '39-page-of-7-digits-is-refused-by-the-query-rules',
    history({ page: '1000000' }),
  ],
  [
    '40-page-past-the-last-is-empty-and-keeps-the-count',
    history({ page: '9' }),
  ],
  [
    '41-kind-giveaway-includes-old-giveaway-credits',
    history({ kind: 'giveaway' }),
  ],
  [
    '42-kind-prize-includes-quest-prizes-and-old-reward-credits',
    history({ kind: 'prize' }),
  ],
  ['43-kind-compensation', history({ kind: 'compensation' })],
  ['44-kind-in-capitals-with-spaces-is-read', history({ kind: ' PRIZE ' })],
  ['45-kind-that-is-not-a-reward-kind-is-refused', history({ kind: 'bonus' })],
  ['46-one-member-lists-its-records-and-conversions', history({ user: m(1) })],
  ['47-member-id-in-capitals-is-read', history({ user: m(1).toUpperCase() })],
  [
    '48-member-id-of-23-characters-is-refused',
    history({ user: m(1).slice(1) }),
  ],
  ['49-member-with-no-rewards-lists-nothing', history({ user: m(7) })],
  ['50-given-by-admin-a', history({ given_by: ADMIN.A })],
  [
    '51-given-by-in-capitals-is-read',
    history({ given_by: ADMIN.A.toUpperCase() }),
  ],
  [
    '52-given-by-that-is-not-an-admin-id-is-refused',
    history({ given_by: 'alice' }),
  ],
  [
    '53-given-by-admin-b-finds-its-records-and-the-conversion-it-granted',
    history({ given_by: ADMIN.B }),
  ],
  ['54-search-by-part-of-a-username-in-any-case', history({ q: 'MEMBER.T' })],
  ['55-search-by-part-of-a-reason', history({ q: 'giveaway' })],
  ['56-search-by-part-of-a-reference', history({ q: 'campaign x' })],
  ['57-search-by-part-of-a-member-id', history({ q: m(10).slice(-6) })],
  ['58-search-reads-pattern-characters-as-text', history({ q: '(a+b)*' })],
  ['59-search-of-spaces-only-is-no-filter', history({ q: '   ' })],
  ['60-search-with-a-control-character-is-refused', history({ q: 'a\u0001b' })],
  ['61-search-of-101-characters-is-refused', history({ q: 'x'.repeat(101) })],
  [
    '62-range-keeps-both-of-its-edges',
    history({
      from: '2099-10-31T17:00:00.000Z',
      to: '2099-11-10T03:00:00.000Z',
    }),
  ],
  ['63-from-alone', history({ from: '2099-11-09T00:00:00.000Z' })],
  ['64-to-alone', history({ to: '2099-06-01T00:00:00.000Z' })],
  [
    '65-from-equal-to-to-keeps-that-instant',
    history({
      from: '2099-11-05T00:00:00.000Z',
      to: '2099-11-05T00:00:00.000Z',
    }),
  ],
  [
    '66-from-after-to-is-refused',
    history({
      from: '2099-11-10T00:00:00.000Z',
      to: '2099-11-09T00:00:00.000Z',
    }),
  ],
  ['67-from-that-is-not-a-date-is-refused', history({ from: 'yesterday' })],
  [
    '68-status-scheduled-lists-the-next-payout-first',
    history({ status: 'scheduled' }),
  ],
  [
    '69-status-cancelled-shows-who-cancelled-and-why',
    history({ status: 'cancelled' }),
  ],
  ['70-status-not-given-shows-the-code', history({ status: 'not_given' })],
  ['71-status-failed', history({ status: 'failed' })],
  [
    '72-status-all-lists-records-and-unpaid-payouts-newest-first',
    history({ status: 'all', limit: '100' }),
  ],
  ['73-status-given-is-the-default', history({ status: 'given' })],
  ['74-status-empty-is-refused', history({ status: '' })],
  ['75-status-paid-is-refused', history({ status: 'paid' })],
  ['76-status-in-capitals-is-refused', history({ status: 'SCHEDULED' })],
  [
    '77-status-sent-twice-is-refused',
    history({ status: ['scheduled', 'all'] }),
  ],
  [
    '78-status-scheduled-of-one-member',
    history({ status: 'scheduled', user: m(1) }),
  ],
  [
    '79-status-scheduled-given-by-admin-b',
    history({ status: 'scheduled', given_by: ADMIN.B }),
  ],
  [
    '80-status-all-with-a-range-reads-the-payouts-pay-at',
    history({
      status: 'all',
      from: '2099-11-12T00:00:00.000Z',
      to: '2099-11-17T00:00:00.000Z',
    }),
  ],
  ['81-status-all-kind-prize', history({ status: 'all', kind: 'prize' })],
  [
    '82-status-all-search-by-reason',
    history({ status: 'all', q: 'later payout 2' }),
  ],
  [
    '83-status-all-second-page-of-3',
    history({ status: 'all', page: '2', limit: '3' }),
  ],
  [
    '84-status-all-with-every-filter',
    history({
      status: 'all',
      kind: 'giveaway',
      user: m(1),
      given_by: ADMIN.A,
      from: '2099-11-01T00:00:00.000Z',
      to: '2099-11-30T00:00:00.000Z',
      q: 'later',
    }),
  ],
  ['85-another-query-key-is-refused', history({ market: 'TH' })],
  ['86-viewer-lists', history(), { as: { role: 'viewer' } }],
  [
    '87-country-team-lists-its-members-and-members-with-no-market',
    history({ status: 'all', limit: '100' }),
    { as: COUNTRY('TH') },
  ],
  [
    '88-country-team-of-another-market-lists-only-its-members',
    history({ status: 'all' }),
    { as: COUNTRY('VN') },
  ],
  [
    '89-country-team-asks-for-a-member-of-another-market-and-is-refused',
    history({ user: m(2) }),
    { as: COUNTRY('TH') },
  ],
  [
    '90-country-team-asks-for-a-member-with-no-account-and-is-refused',
    history({ user: m(MISSING_MEMBER) }),
    { as: COUNTRY('TH') },
  ],
  [
    '91-country-team-asks-for-a-member-of-its-market',
    history({ user: m(1) }),
    { as: COUNTRY('TH') },
  ],
  [
    '92-country-team-asks-for-a-member-with-no-market-and-is-refused',
    history({ user: m(3) }),
    { as: COUNTRY('TH') },
  ],
  [
    '93-country-team-of-no-country-lists-nothing-and-reads-nothing',
    history({ user: m(1) }),
    { as: COUNTRY() },
  ],
  ['94-region-team-lists-its-region', history(), { as: REGION('sea') }],
  [
    '95-country-team-search-never-finds-a-member-of-another-market',
    history({ q: m(2) }),
    { as: COUNTRY('TH') },
  ],
  ['96-custom-role-is-refused-the-list', history(), { as: CUSTOM() }],
  [
    '97-history-read-fails',
    history(),
    failing(WalletAdjustment.name, 'aggregate'),
  ],
  [
    '98-given-by-label-read-fails',
    history({ kind: 'prize' }),
    failing(AdminActivityEvent.name, 'find'),
  ],
  [
    '99-country-team-member-read-fails',
    history({ user: m(1) }),
    { as: COUNTRY('TH'), ...failing(User.name, 'findById') },
  ],
  [
    '100-member-id-with-a-letter-in-capitals-is-read-as-lowercase',
    history({ user: MEMBER_WITH_LETTER.toUpperCase() }),
  ],
  [
    '101-given-by-with-a-letter-in-capitals-is-read-as-lowercase',
    history({ given_by: ADMIN_WITH_LETTER.toUpperCase() }),
  ],
];

// ---------------------------------------------------------------- givers

const GIVER_STEPS: Step[] = [
  [
    '130-head-office-lists-the-stored-admins-who-gave-a-reward-by-name',
    givers(),
  ],
  ['131-viewer-lists-the-givers', givers(), { as: { role: 'viewer' } }],
  [
    '132-country-team-lists-the-givers-of-its-members',
    givers(),
    { as: COUNTRY('TH') },
  ],
  [
    '133-country-team-of-another-market-lists-its-givers',
    givers(),
    { as: COUNTRY('VN') },
  ],
  ['134-country-team-of-no-country-lists-none', givers(), { as: COUNTRY() }],
  ['135-region-team-lists-its-givers', givers(), { as: REGION('sea') }],
  ['136-a-query-is-ignored', givers({ q: 'alice' })],
  [
    '137-givers-read-fails',
    givers(),
    failing(WalletAdjustment.name, 'aggregate'),
  ],
];

// ---------------------------------------------------------------- give

/** A rival writes a reward record for member 1 under `key`. */
const recordUnderKey =
  (key: string, amountMinor: number, n: number) => (side: Connection) =>
    side.collection('walletadjustments').insertOne({
      _id: adjustment(90 + n),
      user_id: member(1),
      type: 'credit',
      amount: amountMinor / 100,
      currency: 'THB',
      reason: 'Synthetic reward',
      reward_kind: 'giveaway',
      admin_id: ADMIN.B,
      admin_name: 'bob',
      idempotency_key: key,
      idempotency_effect_hash: listEffectHash({
        amountMinor,
        currency: 'THB',
        reason: 'Synthetic reward',
        reward_kind: 'giveaway',
        payAtMs: null,
      }),
      createdAt: STEP_CLOCK,
      updatedAt: STEP_CLOCK,
    });

const GIVE_STEPS: Step[] = [
  [
    '200-one-row-pays-now',
    give([
      row(1, { reference: '  REF-GIVE-1  ', reason: '  Spaces trimmed  ' }),
    ]),
  ],
  [
    '201-a-row-whose-key-paid-the-same-reward-is-replayed',
    give([
      row(0, {
        key: 'seed-key-a1',
        reason: 'Launch giveaway',
        reference: 'REF-001 Campaign X',
        amount: '100',
      }),
    ]),
  ],
  [
    '202-a-row-whose-key-paid-another-amount-is-a-key-conflict',
    give([
      row(0, {
        key: 'seed-key-a1',
        reason: 'Launch giveaway',
        reference: 'REF-001 Campaign X',
        amount: '100.01',
      }),
    ]),
  ],
  [
    '203-a-key-a-reward-conversion-holds-is-a-key-conflict',
    give([row(0, { key: 'conv-key-1' })]),
  ],
  [
    '204-a-released-key-is-a-key-conflict',
    give([row(0, { key: 'released-key' })]),
  ],
  [
    '205-a-key-refused-for-another-member-is-a-key-conflict',
    give([row(0, { key: 'refused-for-m4' })]),
  ],
  [
    '206-a-key-refused-for-the-same-member-is-refused-again-and-its-record-kept',
    give([row(0, { key: 'refused-key-1', user: m(4) })]),
  ],
  [
    '207-frozen-wallet-is-not-given-and-the-key-is-recorded',
    give([row(1, { user: m(4) })]),
  ],
  ['208-erased-member-is-account-closed', give([row(1, { user: m(5) })])],
  [
    '209-member-with-a-deletion-scheduled-is-account-closed',
    give([row(1, { user: m(6) })]),
  ],
  ['210-disabled-member-is-account-disabled', give([row(1, { user: m(7) })])],
  ['211-merged-member-is-account-closed', give([row(1, { user: m(8) })])],
  [
    '212-member-with-no-account-is-member-not-found',
    give([row(1, { user: m(MISSING_MEMBER) })]),
  ],
  [
    '213-the-admins-own-member-account-is-own-account-and-the-other-row-pays',
    give([row(1, { user: m(9) }), row(2)]),
    { as: { email: 'own.admin@example.invalid' } },
  ],
  [
    '214-member-id-in-capitals-pays-the-member',
    give([
      row(1, { user: m(2).toUpperCase(), currency: 'USD', amount: '3.5' }),
    ]),
  ],
  [
    '215-a-list-of-five-rows-each-answered-on-its-own',
    (now) =>
      give([
        row(1),
        row(2, {
          user: m(2),
          currency: 'USD',
          amount: '0.99',
          reward_kind: 'prize',
        }),
        row(3, { user: m(4) }),
        row(4, { key: 'conv-key-1' }),
        row(5, { user: m(3), pay_at: after(now, 60), reference: 'REF-LATER' }),
      ]),
  ],
  [
    '216-two-rows-for-one-member-pay-in-order',
    give([row(1, { amount: '1' }), row(2, { amount: '2' })]),
  ],
  ['217-amount-of-one-satang-pays', give([row(1, { amount: '0.01' })])],
  ['218-amount-at-the-cap-pays', give([row(1, { amount: '10000.00' })])],
  [
    '219-amount-over-the-cap-is-refused',
    give([row(1, { amount: '10000.01' })]),
  ],
  [
    '220-usd-amount-over-the-cap-is-refused',
    give([row(1, { amount: '300.01', currency: 'USD' })]),
  ],
  [
    '221-one-members-rows-over-the-list-cap-are-refused',
    give([
      row(1, { amount: '6000' }),
      row(2, { user: m(2) }),
      row(3, { amount: '4000.01' }),
    ]),
  ],
  [
    '222-one-member-at-the-cap-in-each-currency-pays-both',
    give([
      row(1, { amount: '10000' }),
      row(2, { amount: '300', currency: 'USD' }),
    ]),
  ],
  [
    '223-a-key-used-twice-in-the-list-is-refused',
    give([row(1), row(2, { key: 'give-key-1' })]),
  ],
  [
    '224-a-compensation-row-is-refused',
    give([row(1), row(2, { reward_kind: 'compensation' })]),
  ],
  ['225-a-key-with-a-space-is-refused', give([row(1, { key: 'bad key' })])],
  [
    '226-a-key-of-129-characters-is-refused',
    give([row(1, { key: 'k'.repeat(129) })]),
  ],
  [
    '227-a-user-that-is-not-a-member-id-is-refused',
    give([row(1, { user: 'member.one' })]),
  ],
  ['228-a-blank-reason-is-refused', give([row(1, { reason: '   ' })])],
  [
    '229-a-reference-of-201-characters-is-refused',
    give([row(1, { reference: 'r'.repeat(201) })]),
  ],
  [
    '230-an-amount-with-3-decimals-is-refused',
    give([row(1, { amount: '1.001' })]),
  ],
  ['231-an-amount-sent-as-a-number-is-refused', give([row(1, { amount: 10 })])],
  ['232-another-currency-is-refused', give([row(1, { currency: 'EUR' })])],
  ['233-another-row-field-is-refused', give([row(1, { market: 'TH' })])],
  ['234-a-row-that-is-not-an-object-is-refused', give(['give-key-1'])],
  ['235-an-empty-list-is-refused', give([])],
  [
    '236-a-list-of-51-rows-is-refused',
    give(Array.from({ length: 51 }, (_, i) => row(i + 1, { amount: '1' }))),
  ],
  ['237-no-rows-is-refused', giveBody({})],
  ['238-rows-that-are-not-a-list-is-refused', giveBody({ rows: row(1) })],
  [
    '239-another-body-key-is-refused',
    giveBody({ rows: [row(1)], dry_run: true }),
  ],
  [
    '240-a-pay-at-without-an-offset-is-refused',
    give([row(1, { pay_at: '2099-11-15T12:00:00' })]),
  ],
  [
    '241-a-pay-at-4-minutes-ago-pays-now',
    (now) => give([row(1, { pay_at: after(now, -4) })]),
  ],
  [
    '242-a-pay-at-of-now-pays-now',
    (now) => give([row(1, { pay_at: after(now, 0) })]),
  ],
  [
    '243-a-pay-at-6-minutes-ago-refuses-the-list',
    (now) => give([row(1), row(2, { pay_at: after(now, -6) })]),
  ],
  [
    '244-a-pay-at-past-90-days-refuses-the-list',
    (now) => give([row(1, { pay_at: after(now, 90 * 24 * 60 + 1) })]),
  ],
  [
    '245-a-pay-at-90-days-ahead-is-kept',
    (now) => give([row(1, { pay_at: after(now, 90 * 24 * 60) })]),
  ],
  [
    '246-a-later-row-is-kept-as-a-later-payout',
    (now) =>
      give([
        row(1, {
          pay_at: after(now, 30),
          reward_kind: 'prize',
          reference: ' REF-LATER ',
          amount: '12.30',
        }),
      ]),
  ],
  [
    '247-schedule-switch-off-and-a-later-row-refuses-the-whole-list',
    (now) => give([row(1), row(2, { pay_at: after(now, 30) })]),
    { env: { [SCHEDULE_SWITCH]: undefined } },
  ],
  [
    '248-schedule-switch-off-and-no-later-row-pays',
    give([row(1)]),
    { env: { [SCHEDULE_SWITCH]: undefined } },
  ],
  [
    '249-a-later-row-whose-payout-is-kept-with-the-same-reward-is-replayed',
    give([SCHEDULED_ONE]),
  ],
  [
    '250-a-later-row-whose-payout-is-kept-with-another-reward-is-a-key-conflict',
    give([{ ...SCHEDULED_ONE, amount: '15.01' }]),
  ],
  [
    '251-a-later-row-for-a-frozen-wallet-is-not-kept-and-the-key-is-recorded',
    (now) => give([row(1, { user: m(4), pay_at: after(now, 30) })]),
  ],
  [
    '252-a-later-row-for-a-merged-member-is-account-closed',
    (now) => give([row(1, { user: m(8), pay_at: after(now, 30) })]),
  ],
  [
    '253-a-later-row-for-a-member-with-no-account-is-member-not-found',
    (now) =>
      give([row(1, { user: m(MISSING_MEMBER), pay_at: after(now, 30) })]),
  ],
  [
    '254-a-later-row-for-an-erased-member-is-account-closed',
    (now) => give([row(1, { user: m(5), pay_at: after(now, 30) })]),
  ],
  [
    '255-a-later-row-for-a-disabled-member-is-account-disabled',
    (now) => give([row(1, { user: m(7), pay_at: after(now, 30) })]),
  ],
  [
    '256-a-later-row-for-the-admins-own-account-is-own-account',
    (now) => give([row(1, { user: m(9), pay_at: after(now, 30) })]),
    { as: { email: 'OWN.ADMIN@example.invalid' } },
  ],
  [
    '257-a-later-row-whose-key-paid-now-is-a-key-conflict',
    (now) =>
      give([
        row(0, {
          key: 'seed-key-a1',
          reason: 'Launch giveaway',
          reference: 'REF-001 Campaign X',
          amount: '100',
          pay_at: after(now, 30),
        }),
      ]),
  ],
  [
    '258-a-later-row-whose-key-a-conversion-holds-is-a-key-conflict',
    (now) => give([row(0, { key: 'conv-key-1', pay_at: after(now, 30) })]),
  ],
  [
    '259-a-later-row-whose-key-was-released-is-a-key-conflict',
    (now) => give([row(0, { key: 'released-key', pay_at: after(now, 30) })]),
  ],
  [
    '260-list-switch-off-is-503-and-reads-nothing',
    give([row(1)]),
    { env: { [LIST_SWITCH]: undefined } },
  ],
  [
    '261-list-switch-set-to-true-reads-as-off',
    give([row(1)]),
    { env: { [LIST_SWITCH]: 'true' } },
  ],
  [
    '262-reward-record-switch-off-turns-the-list-off',
    give([row(1)]),
    { env: { [GRANT_SWITCH]: undefined } },
  ],
  [
    '263-idempotency-index-not-ready-is-503',
    give([row(1)]),
    { env: { [INDEX_READY]: undefined } },
  ],
  [
    '264-list-switch-off-comes-before-a-bad-list',
    give([]),
    { env: { [LIST_SWITCH]: undefined } },
  ],
  [
    '265-accountant-gives-a-list',
    give([row(1)]),
    { as: { role: 'accountant' } },
  ],
  [
    '266-accountant-only-approval-refuses-the-super-admin',
    give([row(1)]),
    { env: { [ACCOUNTANT_ONLY]: '1' } },
  ],
  [
    '267-accountant-only-approval-lets-the-accountant-give',
    give([row(1)]),
    { env: { [ACCOUNTANT_ONLY]: '1' }, as: { role: 'accountant' } },
  ],
  ['268-viewer-is-refused', give([row(1)]), { as: { role: 'viewer' } }],
  ['269-admin-is-refused', give([row(1)]), { as: { role: 'admin' } }],
  ['270-approver-is-refused', give([row(1)]), { as: { role: 'approver' } }],
  [
    '271-custom-role-with-the-approval-permission-is-refused',
    give([row(1)]),
    { as: CUSTOM('withdraw:approve') },
  ],
  ['272-no-admin-header-is-refused', give([row(1)], {})],
  [
    '273-a-header-naming-another-admin-is-refused',
    give([row(1)], actorHeader('another-admin')),
  ],
  [
    '274-a-header-of-129-characters-is-refused',
    give([row(1)], actorHeader('a'.repeat(129))),
  ],
  [
    '275-a-header-with-spaces-around-the-admin-is-read',
    give([row(1)], actorHeader(`  ${ME}  `)),
  ],
  [
    '276-admin-with-no-identity-is-refused-before-the-header',
    give([row(1)], {}),
    { as: NO_IDENTITY },
  ],
  [
    '277-country-team-is-refused-minting',
    give([row(1)]),
    { as: COUNTRY('TH') },
  ],
  ['278-region-team-is-refused-minting', give([row(1)]), { as: REGION('sea') }],
  [
    '279-country-team-with-the-list-switch-off-reads-the-switch-first',
    give([row(1)]),
    { as: COUNTRY('TH'), env: { [LIST_SWITCH]: undefined } },
  ],
  [
    '280-country-team-with-a-bad-list-is-refused-minting-first',
    give([]),
    { as: COUNTRY('TH') },
  ],
  [
    '281-reward-record-write-fails-and-the-row-is-failed',
    give([row(1), row(2, { user: m(2) })]),
    failing(WalletAdjustment.name, 'create', [1], 'reject'),
  ],
  [
    '282-activity-write-of-a-paid-row-fails-and-the-row-is-failed',
    give([row(1)]),
    activityWriteFails(1),
  ],
  [
    '283-the-lists-activity-write-fails-after-the-row-paid',
    give([row(1)]),
    activityWriteFails(2),
  ],
  [
    '284-the-refusal-record-write-fails-and-the-answer-is-unchanged',
    give([row(1, { user: m(4) })]),
    failing(RewardKeyRefusal.name, 'updateOne'),
  ],
  [
    '285-later-payout-write-fails-and-the-row-is-failed',
    (now) => give([row(1, { pay_at: after(now, 30) })]),
    failing(ScheduledReward.name, 'create', [1], 'reject'),
  ],
  [
    '286-activity-write-of-a-later-payout-fails-and-the-row-is-failed',
    (now) => give([row(1, { pay_at: after(now, 30) })]),
    activityWriteFails(1),
  ],
  [
    '287-the-plans-payout-read-fails',
    give([row(1)]),
    failing(ScheduledReward.name, 'findOne'),
  ],
  [
    '288-the-member-lock-fails-and-the-row-is-failed',
    give([row(1)]),
    failing(User.name, 'findOneAndUpdate'),
  ],
  [
    '289-another-list-pays-the-same-reward-under-the-key-at-the-lock',
    give([row(1)]),
    {
      seam: {
        model: User.name,
        method: 'findOneAndUpdate',
        nth: 1,
        how: 'exec',
        rival: recordUnderKey('give-key-1', 1_000, 1),
      },
    },
  ],
  [
    '290-another-list-pays-another-reward-under-the-key-at-the-lock',
    give([row(1)]),
    {
      seam: {
        model: User.name,
        method: 'findOneAndUpdate',
        nth: 1,
        how: 'exec',
        rival: recordUnderKey('give-key-1', 2_000, 2),
      },
    },
  ],
  [
    '291-another-list-keeps-a-later-payout-under-the-key-at-the-lock',
    give([row(1)]),
    {
      seam: {
        model: User.name,
        method: 'findOneAndUpdate',
        nth: 1,
        how: 'exec',
        rival: (side) =>
          side.collection('scheduled_rewards').insertOne({
            ...SCHEDULED[1],
            _id: payout(91),
            user_id: member(1),
            idempotency_key: 'give-key-1',
          }),
      },
    },
  ],
  [
    '292-payout-record-dual-write-on-with-no-index-skips-it',
    give([row(1)]),
    { env: { [DUAL_WRITE]: '1' } },
  ],
  [
    '293-payout-record-dual-write-dry-run-logs-after-the-commit',
    give([row(1)]),
    { env: { [DUAL_WRITE]: 'dry-run' } },
  ],
  [
    '294-member-id-with-a-letter-in-capitals-pays-the-member',
    give([row(1, { user: MEMBER_WITH_LETTER.toUpperCase() })]),
  ],
];

// ---------------------------------------------------------------- cancel

const CANCEL_STEPS: Step[] = [
  ['400-cancels-a-later-payout', cancel(p(2))],
  [
    '401-cancels-a-payout-the-worker-holds-a-lease-on',
    cancel(p(7)),
    { leased: p(7) },
  ],
  ['402-an-id-in-capitals-is-read', cancel(p(1).toUpperCase())],
  [
    '403-a-payout-of-a-member-with-no-account-answers-no-username',
    cancel(p(8)),
  ],
  [
    '404-a-reason-of-200-characters-after-trimming',
    cancelBody(p(1), { reason: `  ${'r'.repeat(200)}  ` }),
  ],
  [
    '405-a-reason-of-201-characters-is-refused',
    cancelBody(p(1), { reason: 'r'.repeat(201) }),
  ],
  ['406-a-blank-reason-is-refused', cancelBody(p(1), { reason: '   ' })],
  ['407-no-reason-is-refused', cancelBody(p(1), {})],
  ['408-a-reason-that-is-not-text-is-refused', cancelBody(p(1), { reason: 7 })],
  ['409-an-id-that-is-not-24-hex-is-refused', cancel('not-a-payout-id')],
  [
    '410-a-bad-id-is-read-before-a-bad-reason',
    cancelBody('not-a-payout-id', { reason: '' }),
  ],
  ['411-an-unknown-id-is-not-found', cancel(p(99))],
  ['412-a-paid-payout-is-already-paid', cancel(p(5))],
  ['413-a-cancelled-payout-is-not-scheduled', cancel(p(3))],
  ['414-a-not-given-payout-is-not-scheduled', cancel(p(4))],
  ['415-a-failed-payout-is-not-scheduled', cancel(p(6))],
  ['416-no-admin-header-is-refused', cancel(p(1), {})],
  [
    '417-a-header-naming-another-admin-is-refused',
    cancel(p(1), actorHeader('another-admin')),
  ],
  ['418-country-team-is-refused', cancel(p(1)), { as: COUNTRY('TH') }],
  [
    '419-country-team-with-a-bad-id-is-refused-first',
    cancel('not-a-payout-id'),
    { as: COUNTRY('TH') },
  ],
  ['420-viewer-is-refused', cancel(p(1)), { as: { role: 'viewer' } }],
  ['421-accountant-cancels', cancel(p(1)), { as: { role: 'accountant' } }],
  [
    '422-accountant-only-approval-refuses-the-super-admin',
    cancel(p(1)),
    { env: { [ACCOUNTANT_ONLY]: '1' } },
  ],
  [
    '423-another-body-key-is-refused',
    cancelBody(p(1), { reason: CANCEL_REASON, refund: true }),
  ],
  ['424-admin-with-no-identity-is-refused', cancel(p(1)), { as: NO_IDENTITY }],
  [
    '425-cancels-with-the-schedule-switch-off',
    cancel(p(1)),
    { env: { [SCHEDULE_SWITCH]: undefined } },
  ],
  [
    '426-activity-write-fails-and-the-payout-stays-scheduled',
    cancel(p(1)),
    activityWriteFails(1),
  ],
  [
    '427-member-read-fails-and-the-payout-stays-scheduled',
    cancel(p(1)),
    failing(User.name, 'findOne'),
  ],
  [
    '428-the-worker-pays-it-at-the-seam-and-the-cancel-is-already-paid',
    cancel(p(1)),
    {
      seam: {
        model: ScheduledReward.name,
        method: 'findOneAndUpdate',
        nth: 1,
        how: 'exec',
        rival: (side) =>
          side
            .collection('scheduled_rewards')
            .updateOne(
              { _id: payout(1) },
              { $set: { status: 'paid', record_id: adjustment(95) } },
            ),
      },
    },
  ],
  [
    '429-another-admin-cancels-it-at-the-seam',
    cancel(p(1)),
    {
      seam: {
        model: ScheduledReward.name,
        method: 'findOneAndUpdate',
        nth: 1,
        how: 'exec',
        rival: (side) =>
          side.collection('scheduled_rewards').updateOne(
            { _id: payout(1) },
            {
              $set: {
                status: 'cancelled',
                cancelled_at: STEP_CLOCK,
                cancelled_by: 'bob',
                cancelled_by_id: ADMIN.B,
                cancel_reason: 'Rival cancel',
              },
            },
          ),
      },
    },
  ],
  [
    '430-an-id-with-a-letter-in-capitals-is-read',
    cancel(PAYOUT_WITH_LETTER.toUpperCase()),
    {
      plant: (side) =>
        side.collection('scheduled_rewards').insertOne({
          ...SCHEDULED[1],
          _id: payout(10),
          idempotency_key: 'sched-key-10',
        }),
    },
  ],
];

// ---------------------------------------------------------------- release

const RELEASE_STEPS: Step[] = [
  ['500-releases-a-refused-key', release('refused-key-1')],
  ['501-a-key-with-spaces-around-it-is-read', release('  refused-key-1  ')],
  [
    '502-a-key-of-a-member-with-no-account-is-released',
    release('refused-missing'),
  ],
  ['503-a-key-with-a-space-is-refused', release('refused key')],
  ['504-no-key-is-refused', releaseBody({ reason: RELEASE_REASON })],
  ['505-a-key-of-129-characters-is-refused', release('k'.repeat(129))],
  [
    '506-a-blank-reason-is-refused',
    releaseBody({ key: 'refused-key-1', reason: '  ' }),
  ],
  [
    '507-a-reason-of-201-characters-is-refused',
    releaseBody({ key: 'refused-key-1', reason: 'r'.repeat(201) }),
  ],
  [
    '508-a-reason-of-200-characters-after-trimming',
    releaseBody({ key: 'refused-key-1', reason: ` ${'r'.repeat(200)} ` }),
  ],
  ['509-a-key-never-refused-is-not-found', release('never-refused')],
  ['510-a-key-already-released-is-refused', release('released-key')],
  ['511-the-admin-who-asked-cannot-release', release('refused-by-me')],
  ['512-a-key-a-reward-record-holds-is-paid', release('seed-key-a1')],
  ['513-a-key-a-reward-conversion-holds-is-paid', release('conv-key-1')],
  ['514-a-key-a-later-payout-holds-is-refused', release('sched-key-2')],
  ['515-no-admin-header-is-refused', release('refused-key-1', {})],
  [
    '516-country-team-is-refused',
    release('refused-key-1'),
    { as: COUNTRY('TH') },
  ],
  [
    '517-viewer-is-refused',
    release('refused-key-1'),
    { as: { role: 'viewer' } },
  ],
  [
    '518-accountant-releases',
    release('refused-key-1'),
    { as: { role: 'accountant' } },
  ],
  [
    '519-a-member-named-in-the-body-is-refused',
    releaseBody({ key: 'refused-key-1', reason: RELEASE_REASON, user: m(1) }),
  ],
  [
    '520-admin-with-no-identity-is-refused',
    release('refused-key-1'),
    { as: NO_IDENTITY },
  ],
  [
    '521-releases-with-every-switch-off',
    release('refused-key-1'),
    {
      env: {
        [LIST_SWITCH]: undefined,
        [GRANT_SWITCH]: undefined,
        [SCHEDULE_SWITCH]: undefined,
      },
    },
  ],
  [
    '522-the-refusal-read-fails',
    release('refused-key-1'),
    failing(RewardKeyRefusal.name, 'findOne'),
  ],
  [
    '523-the-member-lock-fails',
    release('refused-key-1'),
    failing(User.name, 'findOneAndUpdate'),
  ],
  [
    '524-the-release-write-fails',
    release('refused-key-1'),
    failing(RewardKeyRelease.name, 'create', [1], 'reject'),
  ],
  [
    '525-the-activity-write-fails-and-nothing-is-released',
    release('refused-key-1'),
    activityWriteFails(1),
  ],
  [
    '526-another-release-commits-at-the-seam',
    release('refused-key-1'),
    {
      seam: {
        model: RewardKeyRelease.name,
        method: 'create',
        nth: 1,
        how: 'call',
        rival: (side) =>
          side.collection('reward_key_releases').insertOne({
            ...RELEASES[0],
            _id: adjustment(96),
            idempotency_key: 'refused-key-1',
            user_id: member(4),
            refusal_code: 'wallet_frozen',
          }),
      },
    },
  ],
];

const STEPS: Step[] = [
  ...SUMMARY_STEPS,
  ...HISTORY_STEPS,
  ...GIVER_STEPS,
  ...GIVE_STEPS,
  ...CANCEL_STEPS,
  ...RELEASE_STEPS,
];

type Method = (...args: unknown[]) => unknown;

/** What a recording keeps for an `_id` the database server picked. */
const SERVER_MADE_ID = '(an _id the server picked for an upsert)';

/**
 * `source` (the row changes), with the `_id` of each inserted row that is
 * neither a seeded id (`6405...`) nor one this process minted under
 * `pinObjectIds` (bytes 5 to 9 are `0305060402`) replaced by
 * `SERVER_MADE_ID`. Only an upsert inserts such a row: the refusal store
 * writes `$setOnInsert` with no `_id`, so the server picks one, different on
 * every run. An insert that names its own `_id` keeps it, so a move that
 * swaps the upsert for a create still changes the recording.
 */
function serverIdsMasked(source: EffectSource): EffectSource {
  const minted = (hex: string) =>
    hex.startsWith('6405') || hex.slice(8, 18) === '0305060402';
  return {
    begin: () => source.begin(),
    async end() {
      const out = (await source.end()) as Record<
        string,
        Array<{ op: string; row: Row }>
      >;
      for (const changes of Object.values(out)) {
        for (const change of changes) {
          const id = change.row._id as { $oid?: unknown } | undefined;
          const hex = typeof id?.$oid === 'string' ? id.$oid : String(id);
          if (change.op === 'inserted' && !minted(hex)) {
            change.row._id = SERVER_MADE_ID;
          }
        }
      }
      return out;
    },
  };
}

/** Runs `rival` once, right before the `nth` call of a method that answers a promise. */
function beforeCall(
  target: object,
  method: string,
  nth: number,
  rival: () => Promise<unknown>,
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(async function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    if (calls === nth) await rival();
    return original.apply(this, args);
  });
}

describeLocalMongo('admin rewards, recorded responses (#6405 Part 14)', () => {
  jest.setTimeout(120_000);
  let side: Connection;
  const caller: Row = structuredClone(RECORDING_ADMIN);
  const sideConnection = (): Connection => side;
  const collectionOf = (model: string) =>
    connection().model(model).collection.collectionName;
  const changed = () => CHANGED.map((name) => collectionOf(SEEDS[name].model));
  const activity = () => collectionOf(AdminActivityEvent.name);
  const commands = wireCommands(
    () => connection(),
    () => [...changed(), activity(), 'payout_records'],
  );

  const { replay, connection } = useAdminSlice('admin-rewards', baseMongoUri!, {
    module: RewardsRecordedModule,
    guards: [AuthAdminGuard],
    user: caller,
    mongo: { monitorCommands: true },
    // Every switch on, the approval rule and the payout record dual
    // write off, for every step that does not say otherwise.
    env: {
      [LIST_SWITCH]: '1',
      [GRANT_SWITCH]: '1',
      [INDEX_READY]: 'true',
      [SCHEDULE_SWITCH]: '1',
      [ACCOUNTANT_ONLY]: undefined,
      [DUAL_WRITE]: undefined,
    },
    // The activity rows are read through the second connection
    // (`newRowsVia`), so the harness's own read is not a command.
    newRowsIn: [],
    effects: {
      admin_activity_events: newRowsVia(sideConnection, activity),
      commands,
      rows: serverIdsMasked(rowChanges(sideConnection, changed)),
      logs: everyLogEffect(),
    },
  });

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
    // collection could not hold is refused here, and the services' own
    // index fences are built once, outside any step.
    for (const seed of Object.values(SEEDS)) {
      await connection().model(seed.model).createIndexes();
    }
    await ensureRewardKeyIndexes(connection().model(RewardKeyRefusal.name));
    await ensureRewardKeyIndexes(connection().model(RewardKeyRelease.name));
    await ensureScheduledRewardIndexes(
      connection().model(ScheduledReward.name),
    );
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

  it('sends capitals that differ from the lowercase id they name', () => {
    for (const [id, capitals] of CAPITALS) {
      expect(capitals).not.toBe(id);
      expect(capitals).toMatch(/^[0-9A-F]{24}$/);
    }
  });

  it.each(STEPS)('%s', async (name, req, opts = {}) => {
    setStepClock(name, STEP_CLOCK);
    const request = typeof req === 'function' ? req(new Date()) : req;
    for (const seed of Object.values(SEEDS)) {
      await replaceRows(side, collectionOf(seed.model), seed.rows);
    }
    await opts.plant?.(side);
    if (opts.leased) {
      const held = await side
        .collection('scheduled_rewards')
        .findOne({ _id: new mongoose.Types.ObjectId(opts.leased) });
      expect(held?.lease_token).toBeTruthy();
      expect(held?.lease_expires_at.getTime()).toBeGreaterThan(Date.now());
    }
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
      const { seam } = opts;
      const rival = () => seam.rival(side);
      const model = connection().model(seam.model);
      spies.push(
        seam.how === 'exec'
          ? beforeExec(model, seam.method, seam.nth, rival)
          : beforeCall(model, seam.method, seam.nth, rival),
      );
    }
    try {
      await withEnv(opts.env ?? {}, () =>
        asCaller(caller, opts.as ?? {}, () => replay(name, request)),
      );
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
