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
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';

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
  Membership,
  MembershipSchema,
} from '../membership/schemas/membership.schema';
import {
  MembershipTier,
  MembershipTierSchema,
} from '../membership/schemas/membership-tier.schema';
import {
  STEP_CLOCK,
  newRowsVia,
  replaceRows,
  warmPool,
  wireCommands,
  type Row,
} from '../money-operations/testing/recording-effects';
import { MemberMergeController } from './member-merge.controller';
import { MemberMergePreviewService } from './member-merge-preview.service';
import { MEMBER_MERGE_PORT_PROVIDER } from './member-merge.mongo.adapter';
import {
  ADMINS,
  CONVERSIONS,
  MEMBERSHIPS,
  PAYOUT_METHODS,
  POINTS,
  TIERS,
  USERS,
  WITHDRAWALS,
  balanceGateStandIn,
  gateBreaks,
  gateRefuses,
  hex,
  member,
} from './testing/recorded-merge-rows';

/**
 * #6405 Part 1: what the two `admin/member-merges` routes answer, which
 * driver commands they send and which access-log row the preview writes,
 * recorded on today's code before the folder moves behind the data-access
 * layer (Parts 5 and 6).
 *
 * The folder has no module of its own (`admin.module.ts` lists its controller
 * and service), so `MemberMergeRecordedModule` wires what production wires:
 * the controller, the preview service and its eight models, the activity
 * service the access log uses, and the admin scope. `AuthAdminGuard` is
 * replaced; the real `RolesGuard` and `MemberMergeSwitchGuard` run.
 *
 * ONE STAND-IN: `WithdrawService` (`withdraw/` is founder-locked, and the
 * harness cannot boot it). The preview calls its `checkWithdraw` once for
 * each member. A step keeps what the stand-in was called with
 * (`balanceGate`); the amount it answers is the stand-in's, not the real
 * gate's.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte
 * for byte); every driver command on the eight collections and on
 * `admin_activity_events`, whole (`maxTimeMS` included), the parallel reads
 * in sorted order; every row change of the eight collections (none: the
 * preview writes nothing there, read through a second connection); the new
 * rows of `admin_activity_events`; every log line; and the stand-in's calls.
 *
 * NOT RECORDED HERE: `runMemberMerge` (`member-merge-write.ts`), the record
 * movers and the late sweep. No route calls them.
 */
const balanceGate = balanceGateStandIn();

@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
      { name: User.name, schema: UserSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: WithdrawMethod.name, schema: WithdrawMethodSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Point.name, schema: PointSchema },
      { name: Membership.name, schema: MembershipSchema },
      { name: MembershipTier.name, schema: MembershipTierSchema },
    ]),
  ],
  controllers: [MemberMergeController],
  providers: [
    MemberMergePreviewService,
    MEMBER_MERGE_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: WithdrawService, useValue: balanceGate.standIn },
  ],
})
class MemberMergeRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const PREVIEW = '/admin/member-merges/preview';
const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const preview = (userId: string, otherUserId: string) =>
  get(`${PREVIEW}?userId=${userId}&otherUserId=${otherUserId}`);
const compare = (a: number, b: number) => preview(hex(a), hex(b));
const post = (body?: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/admin/member-merges',
  ...(body === undefined ? {} : { body }),
});

const COUNTRY = (...codes: string[]): Row => ({
  scope: { kind: 'country', countryCodes: codes },
});
const REGION = (...ids: string[]): Row => ({
  scope: { kind: 'region', regionIds: ids },
});
const SWITCH = 'MEMBER_MERGE_ENABLED';
const OFF = { [SWITCH]: undefined };

type Fail = {
  model: string;
  method: string;
  calls: number[];
  how?: 'exec' | 'reject';
};
type Opts = {
  as?: Row;
  env?: Record<string, string | undefined>;
  /** Rows a step adds to the seed; `now` is the step's own clock. */
  extra?: (now: Date) => Partial<Record<SeedName, Row[]>>;
  gate?: Record<string, () => never>;
  fail?: Fail;
};
type Step = [name: string, req: RecordedRequest, opts?: Opts];

type SeedName =
  | 'users'
  | 'admins'
  | 'tiers'
  | 'conversions'
  | 'withdrawals'
  | 'payoutMethods'
  | 'points'
  | 'memberships';

const SEEDS: Record<SeedName, { model: string; rows: Row[] }> = {
  users: { model: User.name, rows: USERS },
  admins: { model: UserAdmin.name, rows: ADMINS },
  tiers: { model: MembershipTier.name, rows: TIERS },
  conversions: { model: Conversion.name, rows: CONVERSIONS },
  withdrawals: { model: Withdraw.name, rows: WITHDRAWALS },
  payoutMethods: { model: WithdrawMethod.name, rows: PAYOUT_METHODS },
  points: { model: Point.name, rows: POINTS },
  memberships: { model: Membership.name, rows: MEMBERSHIPS },
};

const FOUND_STEPS: Step[] = [
  ['01-two-members-are-compared-with-every-fact', compare(1, 2)],
  ['02-the-same-two-the-other-way-round-swap-member-and-other', compare(2, 1)],
  [
    '03-switch-off-is-the-block-and-the-facts-are-still-read',
    compare(1, 2),
    { env: OFF },
  ],
  [
    '04-switch-set-to-true-reads-as-off',
    compare(1, 2),
    { env: { [SWITCH]: 'true' } },
  ],
  [
    '05-switch-set-to-1-with-a-space-reads-as-off',
    compare(1, 2),
    { env: { [SWITCH]: '1 ' } },
  ],
  [
    '06-member-ids-in-capitals-are-read-in-lower-case',
    preview(hex(1).toUpperCase(), hex(2).toUpperCase()),
  ],
];

const ID_STEPS: Step[] = [
  ['10-no-member-id-is-refused', get(`${PREVIEW}?otherUserId=${hex(2)}`)],
  ['11-no-other-member-id-is-refused', get(`${PREVIEW}?userId=${hex(1)}`)],
  ['12-no-query-at-all-is-refused', get(PREVIEW)],
  ['13-member-id-that-is-not-24-hex-is-refused', preview('not-an-id', hex(2))],
  [
    '14-other-member-id-of-23-characters-is-refused',
    preview(hex(1), hex(2).slice(1)),
  ],
  ['15-the-same-member-twice-is-refused', compare(1, 1)],
  [
    '16-the-same-member-in-two-cases-is-refused',
    preview(hex(1), hex(1).toUpperCase()),
  ],
  [
    '17-member-id-sent-twice-is-refused',
    get(`${PREVIEW}?userId=${hex(1)}&userId=${hex(3)}&otherUserId=${hex(2)}`),
  ],
  [
    '18-another-query-key-is-refused',
    get(`${PREVIEW}?userId=${hex(1)}&otherUserId=${hex(2)}&market=TH`),
  ],
];

const MISSING_STEPS: Step[] = [
  ['20-member-that-no-account-holds-is-not-found', compare(98, 2)],
  ['21-other-member-that-no-account-holds-is-not-found', compare(1, 98)],
  ['22-two-members-that-no-account-holds-are-not-found', compare(97, 98)],
];

const SCOPE_STEPS: Step[] = [
  [
    '30-country-team-compares-two-members-of-its-market',
    compare(1, 2),
    { as: COUNTRY('TH') },
  ],
  [
    '31-country-team-is-refused-a-member-of-another-market',
    compare(3, 1),
    { as: COUNTRY('TH') },
  ],
  [
    '32-country-team-is-refused-when-the-other-member-is-of-another-market',
    compare(1, 3),
    { as: COUNTRY('TH') },
  ],
  ['33-head-office-compares-a-member-with-no-market', compare(4, 2)],
  [
    '34-country-team-is-refused-a-member-with-no-market',
    compare(4, 2),
    { as: COUNTRY('TH') },
  ],
  [
    '35-region-team-compares-members-of-two-markets-of-its-region',
    compare(1, 3),
    { as: REGION('sea') },
  ],
  [
    '36-country-team-with-no-country-is-refused',
    compare(1, 2),
    { as: COUNTRY() },
  ],
  [
    '37-country-team-of-two-markets-compares-a-member-of-each',
    compare(3, 1),
    { as: COUNTRY('VN', 'TH') },
  ],
  ['38-region-team-of-no-region-is-refused', compare(1, 2), { as: REGION() }],
];

const BLOCK_STEPS: Step[] = [
  ['40-erased-member-is-the-block-and-shows-the-deleted-name', compare(1, 5)],
  ['41-member-who-asked-for-deletion-is-the-block', compare(6, 1)],
  ['42-member-with-a-deletion-scheduled-is-the-block', compare(1, 16)],
  ['43-account-closed-into-another-names-it-and-is-the-block', compare(7, 2)],
  [
    '44-head-office-sees-the-name-of-a-kept-account-of-another-market',
    compare(8, 2),
  ],
  [
    '45-country-team-sees-only-the-id-of-a-kept-account-outside-its-market',
    compare(8, 2),
    { as: COUNTRY('TH') },
  ],
  ['46-pointer-that-is-not-an-id-still-reads-as-closed', compare(2, 9)],
  ['47-pointer-to-an-account-that-is-gone-shows-its-id', compare(10, 2)],
  ['48-disabled-account-is-the-block', compare(2, 14)],
  [
    '49-frozen-wallet-is-the-block-and-names-the-admin-who-froze-it',
    compare(11, 2),
  ],
  [
    '50-frozen-wallet-shows-a-label-that-is-not-an-id-as-stored',
    compare(2, 12),
  ],
  ['51-frozen-wallet-shows-the-id-of-an-admin-who-is-gone', compare(13, 2)],
  ['52-frozen-wallet-with-a-blank-admin-shows-none', compare(17, 2)],
  [
    '53-frozen-wallet-shows-the-id-of-an-admin-with-a-blank-username',
    compare(33, 2),
  ],
  ['54-two-renewing-passes-are-the-block', compare(15, 18)],
  ['55-member-of-another-market-is-the-block-for-head-office', compare(1, 3)],
  [
    '56-other-member-of-another-market-is-named-before-the-member',
    compare(3, 96),
    { extra: () => ({ users: [abroad(96)] }) },
  ],
  ['57-a-withdrawal-in-progress-on-both-is-the-block', compare(1, 20)],
  ['58-erased-comes-before-every-other-block', compare(5, 14)],
];

/** Another member of the other market, for a step that needs two. */
function abroad(n: number): Row {
  return {
    _id: member(n),
    username: `Synthetic Abroad ${n}`,
    id_firebase: `synthetic-firebase-uid-${n}`,
    market: 'VN',
    createdAt: new Date(Date.UTC(2099, 1, n, 5)),
    updatedAt: new Date(Date.UTC(2099, 1, n, 5)),
  };
}

const FACT_STEPS: Step[] = [
  ['60-renewing-pass-is-shown-beside-a-member-with-none', compare(15, 2)],
  ['61-pass-bought-on-the-web-that-will-not-renew-is-shown', compare(19, 2)],
  ['62-pass-whose-period-ended-is-no-pass', compare(23, 2)],
  [
    '63-pass-that-ends-at-this-very-moment-is-no-pass',
    compare(96, 2),
    {
      extra: (now) => ({
        users: [plain(96)],
        memberships: [passFor(96, { end_date: now })],
      }),
    },
  ],
  [
    '64-pass-that-ends-a-millisecond-from-now-is-a-pass',
    compare(96, 2),
    {
      extra: (now) => ({
        users: [plain(96)],
        memberships: [passFor(96, { end_date: new Date(now.getTime() + 1) })],
      }),
    },
  ],
  ['65-pass-of-the-other-environment-is-no-pass', compare(24, 2)],
  [
    '66-sandbox-environment-honours-the-sandbox-pass-and-not-the-production-one',
    compare(24, 15),
    { env: { REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox' } },
  ],
  ['67-pass-revenuecat-calls-expired-is-no-pass', compare(25, 2)],
  ['68-revenuecat-row-that-is-not-the-pass-is-no-membership', compare(32, 2)],
  ['69-cancelled-tier-membership-is-none', compare(26, 2)],
  ['70-ended-tier-membership-is-none', compare(27, 2)],
  ['71-tier-membership-whose-tier-is-gone-is-none', compare(28, 2)],
  [
    '72-membership-stored-under-the-string-form-of-the-id-is-not-read',
    compare(29, 2),
  ],
  ['73-tier-with-a-blank-name-is-none', compare(30, 2)],
  [
    '74-tier-membership-that-ends-at-this-very-moment-is-none',
    compare(96, 2),
    {
      extra: (now) => ({
        users: [plain(96)],
        memberships: [tierFor(96, { end_date: now })],
      }),
    },
  ],
  ['75-points-on-the-two-edges-of-the-month-are-counted', compare(31, 2)],
  [
    '76-points-that-are-not-whole-are-cut-and-one-that-is-not-a-number-is-skipped',
    compare(34, 2),
  ],
  ['77-more-points-taken-back-than-added-is-zero', compare(35, 2)],
  ['78-member-with-odd-stored-values-is-shown-by-rule', compare(21, 2)],
  [
    '79-apple-phone-and-google-are-listed-in-the-contract-order',
    compare(22, 2),
  ],
  ['80-two-members-with-the-same-facts-list-them-as-same', compare(26, 27)],
  [
    '81-unfrozen-wallet-shows-no-freeze-and-reads-no-admin-although-both-are-stored',
    compare(36, 2),
  ],
  [
    '82-pass-from-a-store-the-code-does-not-list-shows-no-store',
    compare(37, 2),
  ],
];

function plain(n: number): Row {
  return {
    _id: member(n),
    username: `Synthetic Extra ${n}`,
    id_firebase: `synthetic-firebase-uid-${n}`,
    market: 'TH',
    createdAt: new Date(Date.UTC(2099, 1, n, 5)),
    updatedAt: new Date(Date.UTC(2099, 1, n, 5)),
  };
}

function passFor(n: number, extra: Row): Row {
  return {
    _id: member(n + 1000),
    user_id: member(n),
    source: 'revenuecat',
    status: 'active',
    provider_entitlement_id: 'gogopass',
    provider_environment: 'production',
    provider_product_id: `synthetic-product-extra-${n}`,
    provider_app_user_id: `synthetic-rc-user-extra-${n}`,
    provider_status: 'active',
    provider_store: 'play_store',
    will_renew: true,
    ...extra,
  };
}

function tierFor(n: number, extra: Row): Row {
  return {
    _id: member(n + 1000),
    user_id: member(n),
    source: 'admin',
    status: 'active',
    tier_id: TIERS[0]._id,
    ...extra,
  };
}

const GATE_STEPS: Step[] = [
  [
    '85-balance-gate-refuses-with-503-and-a-code-and-the-answer-is-the-one-503',
    compare(1, 2),
    {
      gate: { [hex(1)]: gateRefuses(503, 'MANUAL_CASHBACK_POLICY_UNRESOLVED') },
    },
  ],
  [
    '86-balance-gate-refuses-with-400-and-no-code-and-the-answer-is-the-one-503',
    compare(1, 2),
    { gate: { [hex(2)]: gateRefuses(400) } },
  ],
  [
    '87-balance-gate-refuses-with-a-code-in-lower-case-and-the-log-says-none',
    compare(1, 2),
    { gate: { [hex(1)]: gateRefuses(503, 'not_an_app_code') } },
  ],
  [
    '88-balance-gate-refuses-with-404-and-it-passes-through',
    compare(1, 2),
    { gate: { [hex(1)]: gateRefuses(404) } },
  ],
  [
    '89-balance-gate-breaks-and-the-answer-is-500',
    compare(1, 2),
    { gate: { [hex(2)]: gateBreaks } },
  ],
];

const read = (model: string, method: string, ...calls: number[]): Opts => ({
  fail: { model, method, calls },
});

const FAILURE_STEPS: Step[] = [
  [
    '90-market-read-of-the-member-fails',
    compare(1, 2),
    read(User.name, 'find', 1),
  ],
  [
    '91-market-read-of-the-other-member-fails',
    compare(1, 2),
    read(User.name, 'find', 2),
  ],
  [
    '92-account-read-of-the-member-fails',
    compare(1, 2),
    read(User.name, 'find', 3),
  ],
  [
    '93-account-read-of-the-other-member-fails',
    compare(1, 2),
    read(User.name, 'find', 4),
  ],
  [
    '94-conversion-count-fails',
    compare(1, 2),
    read(Conversion.name, 'countDocuments', 1),
  ],
  [
    '95-friends-count-fails',
    compare(1, 2),
    read(User.name, 'countDocuments', 2),
  ],
  ['96-withdrawal-read-fails', compare(1, 2), read(Withdraw.name, 'find', 1)],
  [
    '97-payout-method-count-fails',
    compare(1, 2),
    read(WithdrawMethod.name, 'countDocuments', 2),
  ],
  ['98-points-read-fails', compare(1, 2), read(Point.name, 'find', 1)],
  ['99-membership-read-fails', compare(1, 2), read(Membership.name, 'find', 2)],
  [
    '100-tier-read-fails',
    compare(1, 2),
    read(MembershipTier.name, 'findOne', 1),
  ],
  ['101-kept-account-read-fails', compare(7, 2), read(User.name, 'find', 5)],
  [
    '102-read-of-the-admin-who-froze-the-wallet-fails',
    compare(11, 2),
    read(UserAdmin.name, 'findById', 1),
  ],
  [
    '103-access-log-write-fails-and-nothing-is-answered-but-500',
    compare(1, 2),
    {
      fail: {
        model: AdminActivityEvent.name,
        method: 'create',
        calls: [1],
        how: 'reject',
      },
    },
  ],
];

const ROLE_STEPS: Step[] = [
  ['110-approver-is-refused', compare(1, 2), { as: { role: 'approver' } }],
  ['111-accountant-is-refused', compare(1, 2), { as: { role: 'accountant' } }],
  ['112-support-is-refused', compare(1, 2), { as: { role: 'support' } }],
  [
    '113-custom-role-is-refused-whatever-permissions-it-holds',
    compare(1, 2),
    {
      as: {
        role: 'custom-role-recorded',
        permissions: ['users:manage', 'conversion:manage'],
      },
    },
  ],
  [
    '114-admin-with-no-identity-reads-and-is-refused-by-the-access-log',
    compare(1, 2),
    { as: { sub: undefined } },
  ],
];

const WRITE_STEPS: Step[] = [
  ['120-merge-with-the-switch-off-is-refused', post(), { env: OFF }],
  ['121-merge-with-the-switch-on-is-not-ready', post()],
  [
    '122-merge-with-the-switch-set-to-true-is-refused',
    post(),
    { env: { [SWITCH]: 'true' } },
  ],
  [
    '123-merge-with-the-switch-off-is-refused-before-its-body-is-read',
    post({ userId: 'not-an-id', unknown: true }),
    { env: OFF },
  ],
  [
    '124-merge-with-the-switch-on-and-a-body-is-not-ready',
    post({ userId: hex(1), otherUserId: hex(2) }),
  ],
  [
    '125-approver-is-refused-the-merge-by-role-before-the-switch-is-read',
    post(),
    { as: { role: 'approver' }, env: OFF },
  ],
  [
    '126-approver-is-refused-the-merge-with-the-switch-on',
    post(),
    { as: { role: 'approver' } },
  ],
];

const STEPS: Step[] = [
  ...FOUND_STEPS,
  ...ID_STEPS,
  ...MISSING_STEPS,
  ...SCOPE_STEPS,
  ...BLOCK_STEPS,
  ...FACT_STEPS,
  ...GATE_STEPS,
  ...FAILURE_STEPS,
  ...ROLE_STEPS,
  ...WRITE_STEPS,
];

describeLocalMongo(
  'admin member merge, recorded responses (#6405 Part 1)',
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
      'admin-member-merge',
      baseMongoUri!,
      {
        module: MemberMergeRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        mongo: { monitorCommands: true },
        // On for every step that does not say otherwise, so a step shows the
        // block it is named for and not `switched_off`.
        env: {
          [SWITCH]: '1',
          REVENUECAT_ACCEPTED_ENVIRONMENT: undefined,
        },
        // The access-log rows are read through the second connection
        // (`newRowsVia`), so the harness's own read is not a command.
        newRowsIn: [],
        effects: {
          admin_activity_events: newRowsVia(sideConnection, activity),
          commands,
          rows: rowChanges(sideConnection, collections),
          logs: everyLogEffect(),
          balanceGate: balanceGate.calls,
        },
      },
    );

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
      balanceGate.reset(opts.gate, () => commands.quiet(4));
      pinObjectIds();
      const model = opts.fail ? connection().model(opts.fail.model) : undefined;
      const spy =
        opts.fail && model
          ? opts.fail.how === 'reject'
            ? rejectCalls(model, opts.fail.method, opts.fail.calls)
            : rejectAtExec(model, opts.fail.method, opts.fail.calls, () =>
                commands.quiet(4),
              )
          : undefined;
      try {
        await withEnv(opts.env ?? {}, () =>
          asCaller(caller, opts.as ?? {}, () => replay(name, req)),
        );
      } finally {
        spy?.mockRestore();
      }
    });
  },
);
