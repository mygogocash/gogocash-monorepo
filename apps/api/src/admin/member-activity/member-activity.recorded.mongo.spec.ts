import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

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
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { GoGoPassBillingLedgerDataModule } from 'src/customer-billing/gogopass-billing-ledger-data.module';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { MemberSignInModule } from 'src/member-sign-in/member-sign-in.module';
import { MemberSignInEvent } from 'src/member-sign-in/schemas/member-sign-in-event.schema';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from 'src/notification/schemas/notification-delivery.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MemberActivityController } from './member-activity.controller';
import { MEMBER_ACTIVITY_PORT_PROVIDER } from './member-activity.mongo.adapter';
import { MEMBER_ACTIVITY_TYPES } from './member-activity.types';
import { MemberActivityService } from './member-activity.service';
import { MEMBER_MESSAGES_PORT_PROVIDER } from './member-messages.mongo.adapter';
import { MemberMessagesService } from './member-messages.service';
import {
  ADJUSTMENTS,
  BILLING,
  BILLING_LATER_TRIAL,
  BILLING_TYPE_STEP_ROWS,
  CONVERSIONS,
  CONVERSION_AT_A_SHOP_WITH_NO_NETWORK,
  CONVERSION_ON_ANOTHER_NETWORK,
  CONVERSION_WITH_A_TEXT_PAYOUT,
  CONVERSION_WITH_NO_OFFER,
  DELIVERIES,
  FEE_RATES,
  FRIENDS,
  MEMBERS,
  MY_CASHBACK,
  NEVER_RETURNED,
  OFFERS,
  POINTS,
  SIGN_INS,
  SIGN_IN_WITH_THE_PREFIX_INSIDE,
  THAILAND_FRIENDS_OF_MEMBER_3,
  WITHDRAWS,
  adjustmentRow,
  at,
  conversionRow,
  deliveryRow,
  hexId,
  KIND,
  objectId,
  pointRow,
  userHex,
  userId,
} from './testing/member-activity-rows';
import {
  activityRows,
  commandLog,
  storeFailures,
  timeLimit,
  type Row,
} from './testing/recorded-effects';

/**
 * #6402 Part 4b: what the four admin member-page routes answer, which driver
 * commands they send and which access-log row they write, recorded on the code
 * BEFORE `admin/member-activity/` moves behind the data-access layer (Part 7):
 *
 *   GET /admin/members/:userId/activity   (timeline; viewer)
 *   GET /admin/members/:userId/billing    (GoGoPass billing; viewer)
 *   GET /admin/members/:userId/sign-ins   (sign-ins; viewer)
 *   GET /admin/members/:userId/messages   (messages; Super Admin)
 *
 * The folder has no Nest module (`AdminModule` lists its controller and
 * services, and the harness refuses `AdminModule`), so
 * `MemberActivityRecordedModule` wires what production wires: the controller,
 * the three services, the access log, the admin scope, and the real
 * `UserDataModule`, `GoGoPassBillingLedgerDataModule` and `MemberSignInModule`
 * the services read through. Only `AuthAdminGuard` is stubbed; the real
 * `RolesGuard` runs, so the role floor of each route is recorded.
 *
 * Every step records the answer, the new access-log rows, every Nest log call,
 * the calls a store failure was injected into, and every driver command sent
 * to the ten collections the routes read (whole texts, sorted: the timeline
 * starts about thirty reads at once). All rows are synthetic and none is
 * changed by a step: a step that needs other rows adds some and takes them
 * away. The caller is a head-office Super Admin unless the step says another,
 * and the clock is 12:00 on 15 Nov 2026 in Bangkok.
 *
 * A step number is the first part of its name and of its file's name, and no
 * two steps share one.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      { name: Point.name, schema: PointSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: NotificationDelivery.name, schema: NotificationDeliverySchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
    UserDataModule,
    GoGoPassBillingLedgerDataModule,
    MemberSignInModule,
  ],
  controllers: [MemberActivityController],
  providers: [
    MemberActivityService,
    MemberMessagesService,
    // #6402 Part 7: the services read through their ports.
    MEMBER_ACTIVITY_PORT_PROVIDER,
    MEMBER_MESSAGES_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class MemberActivityRecordedModule {}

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

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const MEMBER_1 = userHex(1);
const activity = (query = '', member = MEMBER_1) =>
  get(`/admin/members/${member}/activity${query}`);
const billing = (query = '', member = MEMBER_1) =>
  get(`/admin/members/${member}/billing${query}`);
const signIns = (query = '', member = MEMBER_1) =>
  get(`/admin/members/${member}/sign-ins${query}`);
const messages = (query = '', member = MEMBER_1) =>
  get(`/admin/members/${member}/messages${query}`);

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

/**
 * The event types of the timeline, written out: a type added in production
 * fails the check below until it has a step of its own.
 */
const EVENT_TYPES = [
  'withdrawal_requested',
  'withdrawal_approved',
  'withdrawal_paid',
  'withdrawal_rejected',
  'withdrawal_returned',
  'cashback_tracked',
  'cashback_approved',
  'reward',
  'invite_reward',
  'wallet_credit',
  'wallet_debit',
  'points_earned',
  'points_removed',
  'invite_joined',
  'gogopass_initial',
  'gogopass_renewal',
  'gogopass_product_change',
  'gogopass_cancel',
  'gogopass_uncancel',
  'gogopass_billing_issue',
  'gogopass_expiration',
  'gogopass_refund',
  'gogopass_refund_reversed',
  'gogopass_transfer',
] as const;

/**
 * The step of each type alone: 300 to 313, then 390 onwards, since 320
 * onwards were taken when the GoGoPass billing types came (#8992, #9126).
 */
const typeStepNumber = (index: number): number =>
  index < 14 ? 300 + index : 390 + index - 14;

const TYPE_SLUGS: Record<(typeof EVENT_TYPES)[number], string> = {
  withdrawal_requested:
    'timeline-requested-withdrawals-alone-are-dated-by-their-creation-and-show-the-net-amount-or-the-total',
  withdrawal_approved:
    'timeline-approved-withdrawals-alone-leave-out-an-approval-time-that-is-text',
  withdrawal_paid: 'timeline-paid-withdrawals-alone-show-the-dollar-amount',
  withdrawal_rejected:
    'timeline-rejected-withdrawals-alone-leave-out-a-last-update-that-is-text',
  withdrawal_returned: 'timeline-returned-withdrawals-alone',
  cashback_tracked:
    'timeline-tracked-cashback-alone-shows-purchases-at-the-net-amount-through-both-links',
  cashback_approved:
    'timeline-approved-cashback-alone-reads-a-status-spelled-with-spaces-and-capitals',
  reward:
    'timeline-rewards-alone-take-quest-prizes-and-flagged-admin-rewards-and-not-invite-rewards',
  invite_reward:
    'timeline-invite-rewards-alone-title-the-ones-taken-back-and-not-the-unpaid',
  wallet_credit:
    'timeline-admin-credits-alone-title-the-give-back-line-and-keep-an-unknown-kind-as-a-credit',
  wallet_debit:
    'timeline-admin-debits-alone-title-the-take-back-line-and-keep-a-partner-take-back-as-a-debit',
  points_earned: 'timeline-points-earned-alone',
  points_removed: 'timeline-points-removed-alone',
  invite_joined:
    'timeline-friends-who-joined-alone-are-the-thailand-friends-this-member-invited',
  gogopass_initial: 'timeline-gogopass-first-purchases-alone',
  gogopass_renewal: 'timeline-gogopass-renewals-alone',
  gogopass_product_change: 'timeline-gogopass-plan-changes-alone',
  gogopass_cancel: 'timeline-gogopass-cancellations-alone',
  gogopass_uncancel: 'timeline-gogopass-reactivations-alone',
  gogopass_billing_issue: 'timeline-gogopass-billing-issues-alone',
  gogopass_expiration: 'timeline-gogopass-expirations-alone',
  gogopass_refund: 'timeline-gogopass-refunds-alone',
  gogopass_refund_reversed: 'timeline-gogopass-reversed-refunds-alone',
  gogopass_transfer: 'timeline-gogopass-transfers-alone',
};

/** One type more than the timeline has: the list is capped at that number. */
const TOO_MANY_TYPES = `?${Array.from({ length: EVENT_TYPES.length + 1 }, () => 'type=reward').join('&')}`;

describeLocalMongo(
  'admin member activity routes, recorded responses (#6402 Part 4b)',
  () => {
    const caller: Row = {};
    const connRef = (): Connection => connection();
    const failures = storeFailures(connRef);

    const { replay, connection } = useAdminSlice(
      'admin-member-activity',
      baseMongoUri!,
      {
        module: MemberActivityRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        mongo: { monitorCommands: true },
        // Our own source of the access-log rows (the harness's would keep the
        // read event's TTL stamp, which a year on is a date in the past).
        newRowsIn: [],
        // Read at each request. Unset, so no machine's environment decides
        // what the conversion pipeline pays or what the billing page says.
        env: {
          MAX_CAP_ENFORCE_FROM: undefined,
          UPSIZE_MAX_CAP_ENFORCE_FROM: undefined,
          CASHBACK_LOCK_ENABLED: undefined,
          GOGOPASS_BILLING_LEDGER_ENABLED: undefined,
          MEMBER_SIGN_IN_LOG_ENABLED: undefined,
        },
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
      UserMyCashback,
      Withdraw,
      Conversion,
      WalletAdjustment,
      Point,
      FeeRate,
      NotificationDelivery,
      MemberSignInEvent,
      GoGoPassBillingEvent,
    ];
    const collectionOf = (model: { name: string }) =>
      connection().model(model.name).collection.collectionName;
    const readCollections = () => models.map(collectionOf);
    const rowsOf = (model: { name: string }) =>
      connection().collection(collectionOf(model));

    const SEEDS: Array<[{ name: string }, Row[]]> = [
      [User, [...MEMBERS, ...FRIENDS]],
      [UserMyCashback, MY_CASHBACK],
      [FeeRate, FEE_RATES],
      [Withdraw, WITHDRAWS],
      [Conversion, CONVERSIONS],
      [WalletAdjustment, ADJUSTMENTS],
      [Point, POINTS],
      [NotificationDelivery, DELIVERIES],
      [MemberSignInEvent, SIGN_INS],
      [GoGoPassBillingEvent, BILLING],
    ];

    const resetCaller = () => {
      for (const field of Object.keys(caller)) delete caller[field];
      Object.assign(caller, structuredClone(RECORDING_ADMIN));
    };

    beforeAll(async () => {
      // Every collection and unique index exists before a seed is written, so
      // a seed the real collection could not hold is refused here.
      for (const model of [...models, AdminActivityEvent]) {
        await connection().model(model.name).createIndexes();
      }
      for (const [model, rows] of SEEDS) {
        await rowsOf(model).insertMany(rows.map(clean) as never);
      }
      // The shops the conversion pipeline joins for the Max cap.
      await connection()
        .collection('offers')
        .insertMany(OFFERS.map(clean) as never);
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
    /** Replaces the fee rate rows for one step, and puts the seeded ones back. */
    const feeRatesAre =
      (rows: Row[]): Setup =>
      async () => {
        const restore = await withoutRows(FeeRate)();
        if (rows.length > 0) {
          await rowsOf(FeeRate).insertMany(rows.map(clean) as never);
        }
        return async () => {
          await rowsOf(FeeRate).deleteMany({});
          if (typeof restore === 'function') await restore();
        };
      };
    /** A variable the routes read at each request, for one step. */
    const withEnv =
      (key: string, value: string): Setup =>
      () => {
        const was = process.env[key];
        process.env[key] = value;
        return () => {
          if (was === undefined) delete process.env[key];
          else process.env[key] = was;
        };
      };
    /** The access-log write of `action` is refused by the store (code 121). */
    const refuseAccessLog =
      (action: string): Setup =>
      async () => {
        const name = collectionOf(AdminActivityEvent);
        await connection().db!.command({
          collMod: name,
          validator: { action: { $ne: action } },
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

    // ---- request helpers ---------------------------------------------------------
    const UNKNOWN_MEMBER = hexId(KIND.user, 999);
    const MY_CASHBACK_LINKED = hexId(KIND.myCashback, 1);
    const MY_CASHBACK_UNLINKED = hexId(KIND.myCashback, 2);
    const MY_CASHBACK_STRING_LINKED = hexId(KIND.myCashback, 3);
    const MY_CASHBACK_VN_LINKED = hexId(KIND.myCashback, 4);

    type RouteOf = (query?: string, member?: string) => RecordedRequest;
    const ROUTES: Array<{ name: string; base: number; route: RouteOf }> = [
      { name: 'timeline', base: 100, route: activity },
      { name: 'billing', base: 140, route: billing },
      { name: 'sign-ins', base: 180, route: signIns },
      { name: 'messages', base: 220, route: messages },
    ];

    /** Who is the member, and may this admin read them: the same on each route. */
    const lookupSteps = ({ name, base, route }: (typeof ROUTES)[number]) => {
      const steps: Step[] = [
        {
          n: base,
          slug: `${name}-of-a-thailand-member-for-head-office`,
          request: route(),
        },
        {
          n: base + 1,
          slug: `${name}-with-an-id-that-is-not-24-hex-characters-is-refused-as-no-user`,
          request: route('', 'not-a-member-id'),
        },
        {
          n: base + 2,
          slug: `${name}-with-a-23-character-id-is-refused-as-no-user`,
          request: route('', MEMBER_1.slice(0, 23)),
        },
        {
          n: base + 3,
          slug: `${name}-with-an-upper-case-id-reads-the-same-member`,
          request: route('', MEMBER_1.toUpperCase()),
        },
        {
          n: base + 4,
          slug: `${name}-of-an-id-no-member-and-no-mycashback-account-has-is-not-found`,
          request: route('', UNKNOWN_MEMBER),
        },
        {
          n: base + 5,
          slug: `${name}-of-a-linked-mycashback-id-reads-the-member-who-holds-the-link`,
          request: route('', MY_CASHBACK_LINKED),
        },
        {
          n: base + 6,
          slug: `${name}-of-an-unlinked-mycashback-id-is-an-empty-page-for-head-office`,
          request: route('', MY_CASHBACK_UNLINKED),
        },
        {
          n: base + 7,
          slug: `${name}-of-an-unlinked-mycashback-id-is-refused-to-a-thailand-admin`,
          request: route('', MY_CASHBACK_UNLINKED),
          caller: { scope: TH_SCOPE },
        },
        {
          n: base + 8,
          slug: `${name}-of-a-mycashback-id-named-only-as-text-by-a-member-is-an-empty-page`,
          request: route('', MY_CASHBACK_STRING_LINKED),
        },
        {
          n: base + 9,
          slug: `${name}-of-a-thailand-member-for-a-thailand-admin`,
          request: route(),
          caller: { scope: TH_SCOPE },
        },
        {
          n: base + 10,
          slug: `${name}-of-a-vietnam-member-is-refused-to-a-thailand-admin`,
          request: route('', userHex(3)),
          caller: { scope: TH_SCOPE },
        },
        {
          n: base + 11,
          slug: `${name}-of-a-member-with-no-market-is-refused-to-a-thailand-admin`,
          request: route('', userHex(4)),
          caller: { scope: TH_SCOPE },
        },
        {
          n: base + 12,
          slug: `${name}-of-a-thailand-member-is-refused-to-a-vietnam-admin`,
          request: route(),
          caller: { scope: VN_SCOPE },
        },
        {
          n: base + 13,
          slug: `${name}-is-refused-to-an-admin-with-no-countries`,
          request: route(),
          caller: { scope: NO_COUNTRY_SCOPE },
        },
        {
          n: base + 14,
          slug: `${name}-of-a-thailand-member-for-a-region-admin`,
          request: route(),
          caller: { scope: SEA_REGION_SCOPE },
        },
        {
          n: base + 15,
          slug: `${name}-is-refused-to-an-admin-whose-region-has-no-countries`,
          request: route(),
          caller: { scope: UNKNOWN_REGION_SCOPE },
        },
        {
          n: base + 16,
          slug: `${name}-of-a-vietnam-member-for-head-office-shows-their-own-rows`,
          request: route('', userHex(3)),
        },
        {
          n: base + 17,
          slug: `${name}-of-a-member-with-no-market-for-head-office-is-an-empty-page`,
          request: route('', userHex(4)),
        },
        {
          n: base + 18,
          slug: `${name}-of-a-linked-mycashback-id-for-a-thailand-admin-reads-the-member-who-holds-it`,
          request: route('', MY_CASHBACK_LINKED),
          caller: { scope: TH_SCOPE },
        },
        {
          n: base + 19,
          slug: `${name}-of-a-mycashback-id-linked-to-a-vietnam-member-is-refused-to-a-thailand-admin`,
          request: route('', MY_CASHBACK_VN_LINKED),
          caller: { scope: TH_SCOPE },
        },
      ];
      return steps;
    };

    const STEPS: Step[] = [
      // -- the role floor and the access log ------------------------------------
      {
        n: 1,
        slug: 'timeline-for-a-viewer-is-allowed',
        request: activity(),
        caller: { role: 'viewer' },
      },
      {
        n: 2,
        slug: 'timeline-with-no-role-claim-reads-as-the-least-privileged-and-is-allowed',
        request: activity(),
        setup: () => {
          delete caller.role;
        },
      },
      {
        n: 3,
        slug: 'timeline-for-an-unknown-role-is-refused-by-the-role-guard',
        request: activity(),
        caller: { role: 'intern' },
      },
      {
        n: 4,
        slug: 'timeline-for-a-custom-role-is-refused-by-the-role-guard',
        request: activity(),
        caller: { role: 'finance-team' },
      },
      {
        n: 5,
        slug: 'billing-for-a-viewer-is-allowed',
        request: billing(),
        caller: { role: 'viewer' },
      },
      {
        n: 6,
        slug: 'billing-for-an-unknown-role-is-refused-by-the-role-guard',
        request: billing(),
        caller: { role: 'intern' },
      },
      {
        n: 7,
        slug: 'sign-ins-for-a-viewer-is-allowed',
        request: signIns(),
        caller: { role: 'viewer' },
      },
      {
        n: 8,
        slug: 'sign-ins-for-an-unknown-role-is-refused-by-the-role-guard',
        request: signIns(),
        caller: { role: 'intern' },
      },
      {
        n: 9,
        slug: 'messages-for-a-super-admin-is-allowed',
        request: messages(),
      },
      {
        n: 10,
        slug: 'messages-for-the-super-admin-role-spelled-super-underscore-admin-is-allowed',
        request: messages(),
        caller: { role: 'super_admin' },
      },
      {
        n: 11,
        slug: 'messages-for-an-admin-is-refused-by-the-role-guard',
        request: messages(),
        caller: { role: 'admin' },
      },
      {
        n: 12,
        slug: 'messages-for-a-support-user-is-refused-by-the-role-guard',
        request: messages(),
        caller: { role: 'support' },
      },
      {
        n: 13,
        slug: 'messages-for-a-viewer-is-refused-by-the-role-guard',
        request: messages(),
        caller: { role: 'viewer' },
      },
      {
        n: 14,
        slug: 'messages-for-a-custom-role-is-refused-by-the-role-guard',
        request: messages(),
        caller: { role: 'finance-team' },
      },
      {
        n: 23,
        slug: 'timeline-read-by-the-in-page-agent-is-logged-with-its-origin',
        request: { ...activity(), headers: { [ADMIN_AGENT_HEADER]: 'webmcp' } },
      },
      {
        n: 24,
        slug: 'timeline-with-another-agent-header-value-is-logged-with-no-origin',
        request: { ...activity(), headers: { [ADMIN_AGENT_HEADER]: 'other' } },
      },
      ...(
        [
          ['timeline', 'member.activity_viewed', activity],
          ['billing', 'member.billing_viewed', billing],
          ['sign-ins', 'member.sign_ins_viewed', signIns],
          ['messages', 'member.messages_viewed', messages],
        ] as Array<[string, string, RouteOf]>
      ).flatMap(([name, action, route], index): Step[] => [
        {
          n: 15 + index * 2,
          slug: `${name}-of-an-admin-with-no-identity-is-read-and-then-refused-by-the-access-log`,
          request: route(),
          setup: () => {
            delete caller.sub;
          },
        },
        {
          n: 16 + index * 2,
          slug: `${name}-when-the-store-refuses-the-access-log-row-fails-after-the-reads-ran`,
          request: route(),
          setup: refuseAccessLog(action),
        },
      ]),
      // -- member lookup and scope, route by route ---------------------------------
      ...ROUTES.flatMap(lookupSteps),
      // -- the friends read under the admin's markets (#6823 review, L2) ----------
      step(
        120,
        'timeline-of-a-vietnam-member-with-thailand-friends-for-head-office-lists-the-friends',
        activity('', userHex(3)),
        { setup: withExtra(User, () => THAILAND_FRIENDS_OF_MEMBER_3) },
      ),
      step(
        121,
        'timeline-of-a-vietnam-member-for-a-vietnam-admin-lists-their-rows-and-none-of-their-thailand-friends',
        activity('', userHex(3)),
        {
          caller: { scope: VN_SCOPE },
          setup: withExtra(User, () => THAILAND_FRIENDS_OF_MEMBER_3),
        },
      ),
      // -- the timeline: one event type at a time ---------------------------------
      ...EVENT_TYPES.map((type, index): Step => {
        const extra = BILLING_TYPE_STEP_ROWS[type];
        return step(
          typeStepNumber(index),
          TYPE_SLUGS[type],
          activity(`?type=${type}`),
          extra
            ? { setup: withExtra(GoGoPassBillingEvent, () => [extra]) }
            : {},
        );
      }),
      // -- the timeline: how the type list is read -------------------------------
      step(
        320,
        'timeline-type-key-repeated-lists-both-types',
        activity('?type=reward&type=invite_reward'),
      ),
      step(
        321,
        'timeline-type-separated-by-a-comma-lists-both-types',
        activity('?type=reward,invite_reward'),
      ),
      step(
        322,
        'timeline-type-list-with-spaces-is-trimmed',
        activity('?type=%20reward%20,%20wallet_credit'),
      ),
      step(
        323,
        'timeline-with-an-empty-type-lists-every-type',
        activity('?type='),
      ),
      step(
        324,
        'timeline-with-a-type-made-only-of-commas-lists-every-type',
        activity('?type=,,'),
      ),
      step(
        325,
        'timeline-with-a-type-that-is-not-an-event-type-is-refused',
        activity('?type=refund'),
      ),
      step(
        326,
        'timeline-with-one-type-more-than-there-are-event-types-is-refused',
        activity(TOO_MANY_TYPES),
      ),
      step(
        328,
        'timeline-with-a-bracketed-type-key-is-refused-as-an-unknown-property',
        activity('?type%5Ba%5D=b'),
      ),
      step(
        327,
        'timeline-with-the-same-type-twice-lists-it-once',
        activity('?type=reward&type=reward'),
      ),
      // -- the timeline: paging -----------------------------------------------------
      step(330, 'timeline-limit-5-page-1', activity('?limit=5')),
      step(331, 'timeline-limit-5-page-2', activity('?limit=5&page=2')),
      step(332, 'timeline-limit-1-page-3', activity('?limit=1&page=3')),
      step(333, 'timeline-default-limit-page-3', activity('?page=3')),
      step(334, 'timeline-page-past-the-end-is-empty', activity('?page=4')),
      step(
        335,
        'timeline-limit-100-lists-all-fifty-nine',
        activity('?limit=100'),
      ),
      step(336, 'timeline-limit-101-is-refused', activity('?limit=101')),
      step(337, 'timeline-limit-0-is-refused', activity('?limit=0')),
      step(338, 'timeline-limit-below-zero-is-refused', activity('?limit=-5')),
      step(339, 'timeline-page-0-is-refused', activity('?page=0')),
      step(340, 'timeline-page-1001-is-refused', activity('?page=1001')),
      step(
        341,
        'timeline-page-1000-is-the-last-page-allowed-and-is-empty',
        activity('?page=1000&limit=1'),
      ),
      step(342, 'timeline-page-that-is-text-is-refused', activity('?page=abc')),
      step(
        343,
        'timeline-limit-that-is-not-a-whole-number-is-refused',
        activity('?limit=2.5'),
      ),
      step(344, 'timeline-with-an-unknown-key-is-refused', activity('?foo=1')),
      step(
        345,
        'timeline-points-limit-2-page-3-asks-every-type-for-page-times-limit-rows',
        activity('?type=points_earned&limit=2&page=3'),
      ),
      step(
        346,
        'timeline-points-limit-2-page-5-is-the-one-row-left',
        activity('?type=points_earned&limit=2&page=5'),
      ),
      step(
        347,
        'timeline-page-1000-with-limit-100-asks-each-type-for-a-hundred-thousand-rows',
        activity('?page=1000&limit=100'),
      ),
      // -- the timeline: events at one instant -----------------------------------
      step(
        350,
        'timeline-events-of-two-kinds-at-one-instant-come-higher-id-first',
        activity('?limit=4'),
        {
          setup: together(
            withExtra(WalletAdjustment, () => [
              adjustmentRow(91, 1, {
                type: 'debit',
                createdAt: at('2026-11-14T10:00:00.000Z'),
              }),
            ]),
            withExtra(Point, () => [
              pointRow(91, 1, { createdAt: at('2026-11-14T10:00:00.000Z') }),
              pointRow(92, 1, { createdAt: at('2026-11-14T10:00:00.000Z') }),
            ]),
          ),
        },
      ),
      step(
        351,
        'timeline-points-at-one-instant-come-higher-id-first',
        activity('?type=points_earned&from=2026-11-06&to=2026-11-06'),
      ),
      step(
        352,
        'timeline-points-at-one-instant-with-limit-1-keep-the-higher-id',
        activity('?type=points_earned&from=2026-11-06&to=2026-11-06&limit=1'),
      ),
      // -- the timeline: Bangkok day ranges ------------------------------------------
      step(
        360,
        'timeline-day-range-takes-the-first-and-last-instant-of-the-day-and-no-more',
        activity('?type=points_earned&from=2026-11-10&to=2026-11-10'),
      ),
      step(
        361,
        'timeline-from-day-only-leaves-the-end-open',
        activity('?type=points_earned&from=2026-11-10'),
      ),
      step(
        362,
        'timeline-to-day-only-leaves-the-start-open',
        activity('?type=points_earned&to=2026-11-10'),
      ),
      step(
        363,
        'timeline-range-that-ends-before-it-starts-is-refused',
        activity('?from=2026-11-10&to=2026-11-09'),
      ),
      step(
        364,
        'timeline-day-that-does-not-exist-is-refused',
        activity('?from=2026-02-30'),
      ),
      step(
        365,
        'timeline-day-with-the-wrong-shape-is-refused',
        activity('?from=2026-1-1'),
      ),
      step(
        366,
        'timeline-end-day-that-is-not-a-day-is-refused',
        activity('?to=not-a-day'),
      ),
      step(
        367,
        'timeline-of-one-day-lists-the-events-of-that-bangkok-day',
        activity('?from=2026-11-10&to=2026-11-10'),
      ),
      step(
        368,
        'timeline-day-check-comes-before-the-member-lookup',
        activity('?from=2026-02-30', UNKNOWN_MEMBER),
      ),
      step(
        369,
        'timeline-good-days-for-an-unknown-member-are-not-found',
        activity('?from=2026-11-10', UNKNOWN_MEMBER),
      ),
      step(
        370,
        'timeline-range-across-a-month-end-takes-each-bangkok-day-of-it',
        activity('?type=invite_reward&from=2026-10-30&to=2026-11-02'),
      ),
      step(
        372,
        'timeline-requested-withdrawals-are-dated-by-their-creation',
        activity('?type=withdrawal_requested&from=2026-10-20&to=2026-10-20'),
      ),
      step(
        373,
        'timeline-approved-withdrawals-are-dated-by-their-approval',
        activity('?type=withdrawal_approved&from=2026-10-21&to=2026-10-21'),
      ),
      step(
        374,
        'timeline-paid-withdrawals-are-dated-by-their-payment',
        activity('?type=withdrawal_paid&from=2026-10-22&to=2026-10-22'),
      ),
      step(
        375,
        'timeline-rejected-withdrawals-are-dated-by-their-last-update',
        activity('?type=withdrawal_rejected&from=2026-10-26&to=2026-10-26'),
      ),
      step(
        376,
        'timeline-returned-withdrawals-are-dated-by-their-return',
        activity('?type=withdrawal_returned&from=2026-10-18&to=2026-10-18'),
      ),
      step(
        377,
        'timeline-tracked-cashback-is-dated-by-the-purchase',
        activity('?type=cashback_tracked&from=2026-11-11&to=2026-11-11'),
      ),
      step(
        378,
        'timeline-approved-cashback-is-dated-by-its-lifecycle-time',
        activity('?type=cashback_approved&from=2026-11-12&to=2026-11-12'),
      ),
      step(
        379,
        'timeline-rewards-are-dated-by-the-conversion-time',
        activity('?type=reward&from=2026-11-04&to=2026-11-04'),
      ),
      step(
        380,
        'timeline-invite-rewards-are-dated-by-the-conversion-time',
        activity('?type=invite_reward&from=2026-11-02&to=2026-11-02'),
      ),
      step(
        381,
        'timeline-friends-are-dated-by-their-sign-up',
        activity('?type=invite_joined&from=2026-11-13&to=2026-11-13'),
      ),
      // -- the timeline: search --------------------------------------------------
      step(
        400,
        'timeline-search-for-a-title-keeps-every-event-of-that-title',
        activity('?search=withdrawal'),
      ),
      step(
        401,
        'timeline-search-for-one-whole-title-keeps-that-type-only',
        activity('?search=withdrawal%20paid'),
      ),
      step(
        402,
        'timeline-search-for-a-shop-name-finds-its-cashback',
        activity('?search=Synthetic%20Shop%20A'),
      ),
      step(
        403,
        'timeline-search-for-a-reason-finds-the-wallet-adjustment',
        activity('?search=goodwill'),
      ),
      step(
        404,
        'timeline-search-for-a-withdrawal-id-finds-its-events',
        activity('?search=64024b020000000000000002'),
      ),
      step(
        405,
        'timeline-search-for-a-conversion-id-finds-its-cashback-events',
        activity('?search=64024b030000000000000001'),
      ),
      step(
        406,
        'timeline-search-text-with-pattern-characters-is-matched-as-written',
        activity('?search=%2850%25%20off%29'),
      ),
      step(
        407,
        'timeline-search-ignores-case',
        activity('?search=SYNTHETIC%20SHOP%20A'),
      ),
      step(
        408,
        'timeline-search-of-blanks-is-no-search',
        activity('?search=%20%20%20'),
      ),
      step(
        409,
        'timeline-search-with-a-dot-does-not-read-it-as-any-character',
        activity('?search=Synthetic.Shop'),
      ),
      step(
        410,
        'timeline-search-of-101-characters-is-refused',
        activity(`?search=${'x'.repeat(101)}`),
      ),
      step(
        411,
        'timeline-search-of-100-characters-is-allowed-and-finds-nothing',
        activity(`?search=${'x'.repeat(100)}`),
      ),
      step(
        412,
        'timeline-search-for-reward-takes-both-reward-titles-and-a-shop-named-reward',
        activity('?search=reward'),
      ),
      step(
        413,
        'timeline-search-for-a-title-only-a-row-gets-finds-nothing',
        activity('?search=taken%20back'),
      ),
      step(
        414,
        'timeline-search-with-a-type-list-a-range-and-a-page-together',
        activity(
          '?type=wallet_credit,wallet_debit&search=Synthetic&from=2026-11-05&to=2026-11-13&limit=3&page=2',
        ),
      ),
      step(
        415,
        'timeline-search-for-an-id-of-24-hex-that-no-row-has-finds-nothing',
        activity('?search=64024bffffffffffffffffff'),
      ),
      // -- the timeline: amounts and the fee rate --------------------------------
      step(
        420,
        'timeline-with-no-fee-rate-shows-purchases-with-no-amount-and-payouts-in-full',
        activity('?type=cashback_tracked,cashback_approved,reward'),
        { setup: feeRatesAre([]) },
      ),
      step(
        421,
        'timeline-with-a-fee-rate-of-25-percent-and-a-cap-of-5',
        activity('?type=cashback_tracked,cashback_approved'),
        {
          setup: feeRatesAre([
            { _id: objectId(KIND.fee, 21), system: 25, max_cap: 5 },
          ]),
        },
      ),
      step(
        422,
        'timeline-with-a-fee-rate-and-a-cap-of-zero',
        activity('?type=cashback_tracked'),
        {
          setup: feeRatesAre([
            { _id: objectId(KIND.fee, 22), system: 0, max_cap: 0 },
          ]),
        },
      ),
      step(
        423,
        'timeline-with-two-fee-rates-uses-the-first-stored',
        activity('?type=cashback_tracked'),
        {
          setup: feeRatesAre([
            { _id: objectId(KIND.fee, 23), system: 10, max_cap: 400 },
            { _id: objectId(KIND.fee, 24), system: 90, max_cap: 1 },
          ]),
        },
      ),
      step(
        424,
        'timeline-before-the-max-cap-start-date-pays-after-the-fee-only',
        activity('?type=cashback_tracked'),
        { setup: withEnv('MAX_CAP_ENFORCE_FROM', '2026-12-01T00:00:00.000Z') },
      ),
      step(
        427,
        'timeline-with-a-fee-rate-that-has-no-fee-percent-takes-it-as-zero',
        activity('?type=cashback_tracked'),
        { setup: feeRatesAre([{ _id: objectId(KIND.fee, 27), max_cap: 400 }]) },
      ),
      step(
        428,
        'timeline-with-a-fee-rate-that-has-no-cap-takes-it-as-zero',
        activity('?type=cashback_tracked'),
        { setup: feeRatesAre([{ _id: objectId(KIND.fee, 28), system: 10 }]) },
      ),
      step(
        429,
        'timeline-purchase-with-no-currency-and-no-status-reads-thb-and-no-status',
        activity('?type=cashback_tracked&search=Synthetic%20Shop%20C'),
        {
          setup: withExtra(Conversion, () => [
            conversionRow(30, {
              offer_name: 'Synthetic Shop C',
              currency: undefined,
              conversion_status: undefined,
            }),
          ]),
        },
      ),
      step(
        425,
        'timeline-with-a-purchase-whose-payout-is-text-fails',
        activity(),
        { setup: withExtra(Conversion, () => [CONVERSION_WITH_A_TEXT_PAYOUT]) },
      ),
      step(
        426,
        'timeline-of-wallet-lines-only-does-not-read-the-conversion-with-a-text-payout',
        activity('?type=wallet_credit,wallet_debit'),
        { setup: withExtra(Conversion, () => [CONVERSION_WITH_A_TEXT_PAYOUT]) },
      ),
      // -- the timeline: which shop row sets the Max cap (#6823 review, L5) -------
      step(
        430,
        'timeline-purchase-on-another-network-takes-the-cap-of-its-own-networks-shop-row',
        activity('?type=cashback_tracked&search=another%20network'),
        { setup: withExtra(Conversion, () => [CONVERSION_ON_ANOTHER_NETWORK]) },
      ),
      step(
        431,
        'timeline-purchase-at-a-shop-stored-twice-is-listed-once-with-the-cap-of-the-first-stored-row',
        activity('?type=cashback_tracked&search=Synthetic%20Shop%20A'),
      ),
      step(
        432,
        'timeline-purchase-whose-shop-has-no-row-is-listed-with-the-global-cap',
        activity('?type=cashback_tracked&search=no%20offer%20row'),
        { setup: withExtra(Conversion, () => [CONVERSION_WITH_NO_OFFER]) },
      ),
      step(
        433,
        'timeline-purchase-at-a-shop-row-with-no-network-reads-it-as-involve',
        activity('?type=cashback_tracked&search=Synthetic%20Shop%20E'),
        {
          setup: withExtra(Conversion, () => [
            CONVERSION_AT_A_SHOP_WITH_NO_NETWORK,
          ]),
        },
      ),
      // -- billing --------------------------------------------------------------------
      step(
        500,
        'billing-of-a-member-linked-by-the-provider-id-lists-their-own-and-the-id-only-rows',
        billing('', userHex(7)),
      ),
      step(
        501,
        'billing-of-another-member-shows-their-own-trial',
        billing('', userHex(2)),
      ),
      step(
        502,
        'billing-of-an-erased-member-is-empty-and-reads-no-ledger-row',
        billing('', userHex(8)),
      ),
      step(503, 'billing-limit-3-page-1', billing('?limit=3')),
      step(
        504,
        'billing-limit-3-page-2-breaks-a-tie-by-id',
        billing('?limit=3&page=2'),
      ),
      step(
        505,
        'billing-limit-3-page-3-is-the-last-and-is-short',
        billing('?limit=3&page=3'),
      ),
      step(
        506,
        'billing-page-past-the-end-is-empty-and-still-says-trial-used',
        billing('?limit=3&page=4'),
      ),
      step(
        507,
        'billing-limit-100-lists-the-rows-that-have-an-observation-time-and-counts-the-one-that-has-none',
        billing('?limit=100'),
      ),
      step(508, 'billing-limit-101-is-refused', billing('?limit=101')),
      step(509, 'billing-limit-0-is-refused', billing('?limit=0')),
      step(510, 'billing-page-1001-is-refused', billing('?page=1001')),
      step(511, 'billing-page-0-is-refused', billing('?page=0')),
      step(
        512,
        'billing-with-an-unknown-key-is-refused',
        billing('?from=2026-11-01'),
      ),
      step(
        513,
        'billing-while-the-ledger-switch-is-on-says-recording',
        billing(),
        {
          setup: withEnv('GOGOPASS_BILLING_LEDGER_ENABLED', '1'),
        },
      ),
      step(
        514,
        'billing-while-the-ledger-switch-is-true-and-not-1-says-not-recording',
        billing(),
        {
          setup: withEnv('GOGOPASS_BILLING_LEDGER_ENABLED', 'true'),
        },
      ),
      step(
        515,
        'billing-of-a-member-whose-only-trial-is-a-sandbox-one-says-trial-unknown',
        billing(),
        {
          setup: withoutRows(GoGoPassBillingEvent, {
            _id: objectId(KIND.billing, 1),
          }),
        },
      ),
      step(
        516,
        'billing-of-a-member-with-no-rows-at-all-is-empty-with-trial-unknown',
        billing('', userHex(1)),
        { setup: withoutRows(GoGoPassBillingEvent, { user_id: userId(1) }) },
      ),
      step(
        517,
        'billing-of-a-member-with-a-later-second-trial-dates-trial-use-from-the-first',
        billing(),
        { setup: withExtra(GoGoPassBillingEvent, () => [BILLING_LATER_TRIAL]) },
      ),
      // -- sign-ins -------------------------------------------------------------------
      step(
        600,
        'sign-ins-by-address-prefix-with-dots-keeps-only-addresses-that-start-with-it',
        signIns('?ip=203.0.113.'),
      ),
      step(
        601,
        'sign-ins-by-a-whole-address-also-finds-the-longer-ones-that-start-with-it',
        signIns('?ip=203.0.113.5'),
      ),
      step(
        602,
        'sign-ins-by-an-upper-case-address-finds-lower-and-upper-case-rows',
        signIns('?ip=2001:DB8'),
      ),
      step(
        603,
        'sign-ins-by-an-address-written-as-ipv6-mapped-ipv4-reads-it-as-ipv4',
        signIns('?ip=::ffff:203.0.113.5'),
      ),
      step(
        604,
        'sign-ins-by-the-mapped-prefix-alone-is-kept-as-typed-and-finds-nothing',
        signIns('?ip=::ffff:'),
      ),
      step(
        605,
        'sign-ins-with-an-address-that-is-not-an-address-is-refused',
        signIns('?ip=zzz'),
      ),
      step(
        606,
        'sign-ins-with-an-address-of-46-characters-is-refused',
        signIns(`?ip=${'1'.repeat(46)}`),
      ),
      step(607, 'sign-ins-with-an-empty-address-is-refused', signIns('?ip=')),
      step(
        608,
        'sign-ins-with-an-address-of-45-characters-is-allowed',
        signIns(`?ip=${'a'.repeat(45)}`),
      ),
      step(
        609,
        'sign-ins-day-range-takes-the-first-and-last-instant-of-the-day-and-no-more',
        signIns('?from=2026-11-10&to=2026-11-10'),
      ),
      step(
        610,
        'sign-ins-from-day-only-leaves-the-end-open',
        signIns('?from=2026-11-12'),
      ),
      step(
        611,
        'sign-ins-to-day-only-leaves-the-start-open',
        signIns('?to=2026-11-09'),
      ),
      step(
        612,
        'sign-ins-range-that-ends-before-it-starts-is-refused',
        signIns('?from=2026-11-10&to=2026-11-09'),
      ),
      step(
        613,
        'sign-ins-day-that-does-not-exist-is-refused',
        signIns('?to=2026-02-30'),
      ),
      step(
        614,
        'sign-ins-day-with-the-wrong-shape-is-refused',
        signIns('?from=2026-1-1'),
      ),
      step(
        615,
        'sign-ins-day-check-comes-before-the-member-lookup',
        signIns('?from=2026-02-30', UNKNOWN_MEMBER),
      ),
      step(
        616,
        'sign-ins-good-days-for-an-unknown-member-are-not-found',
        signIns('?from=2026-11-10', UNKNOWN_MEMBER),
      ),
      step(
        617,
        'sign-ins-with-address-range-and-page-together',
        signIns('?ip=198.51&from=2026-11-09&to=2026-11-10&limit=2&page=2'),
      ),
      step(618, 'sign-ins-limit-3-page-1', signIns('?limit=3')),
      step(619, 'sign-ins-limit-3-page-2', signIns('?limit=3&page=2')),
      step(
        620,
        'sign-ins-page-past-the-end-is-empty',
        signIns('?limit=100&page=2'),
      ),
      step(621, 'sign-ins-limit-100', signIns('?limit=100')),
      step(622, 'sign-ins-limit-101-is-refused', signIns('?limit=101')),
      step(623, 'sign-ins-limit-0-is-refused', signIns('?limit=0')),
      step(624, 'sign-ins-page-1001-is-refused', signIns('?page=1001')),
      step(625, 'sign-ins-page-0-is-refused', signIns('?page=0')),
      step(
        626,
        'sign-ins-with-an-unknown-key-is-refused',
        signIns('?search=a'),
      ),
      step(
        627,
        'sign-ins-at-one-instant-come-higher-id-first',
        signIns('?from=2026-11-06&to=2026-11-06'),
      ),
      step(
        628,
        'sign-ins-of-another-member-show-their-own-rows',
        signIns('', userHex(2)),
      ),
      step(
        629,
        'sign-ins-by-address-prefix-with-dots-leaves-out-an-address-that-holds-it-past-the-start',
        signIns('?ip=203.0.113.'),
        {
          setup: withExtra(MemberSignInEvent, () => [
            SIGN_IN_WITH_THE_PREFIX_INSIDE,
          ]),
        },
      ),
      // -- messages -------------------------------------------------------------------
      step(
        700,
        'messages-on-the-email-channel-only',
        messages('?channel=email'),
      ),
      step(701, 'messages-on-the-push-channel-only', messages('?channel=push')),
      step(702, 'messages-on-the-line-channel-only', messages('?channel=line')),
      step(
        703,
        'messages-on-the-in-app-channel-only',
        messages('?channel=in_app'),
      ),
      step(
        704,
        'messages-on-a-channel-that-is-not-listed-are-refused',
        messages('?channel=sms'),
      ),
      step(
        705,
        'messages-with-an-empty-channel-are-refused',
        messages('?channel='),
      ),
      step(706, 'messages-limit-5-page-1', messages('?limit=5')),
      step(707, 'messages-limit-5-page-2', messages('?limit=5&page=2')),
      step(
        708,
        'messages-limit-5-page-4-is-the-last-and-is-short',
        messages('?limit=5&page=4'),
      ),
      step(
        709,
        'messages-page-past-the-end-is-empty',
        messages('?limit=5&page=5'),
      ),
      step(710, 'messages-limit-100', messages('?limit=100')),
      step(711, 'messages-limit-101-is-refused', messages('?limit=101')),
      step(712, 'messages-limit-0-is-refused', messages('?limit=0')),
      step(713, 'messages-page-1001-is-refused', messages('?page=1001')),
      step(714, 'messages-page-0-is-refused', messages('?page=0')),
      step(715, 'messages-with-an-unknown-key-is-refused', messages('?q=a')),
      step(
        716,
        'messages-at-one-instant-come-higher-id-first',
        messages('?channel=push&limit=2&page=2'),
      ),
      step(
        717,
        'messages-of-another-member-show-a-row-on-each-channel',
        messages('', userHex(2)),
      ),
      step(
        719,
        'messages-with-a-row-that-has-no-event-key-show-an-empty-event-and-no-label',
        messages('?limit=1'),
        {
          setup: withExtra(NotificationDelivery, () => [
            deliveryRow(50, 1, {
              event_key: undefined,
              createdAt: at('2026-11-20T05:00:00.000Z'),
            }),
          ]),
        },
      ),
      step(
        718,
        'messages-limit-1-page-18-is-the-last-message-with-no-time',
        messages('?limit=1&page=18'),
      ),
      // -- one store read failing alone, on each route --------------------------------
      step(800, 'timeline-when-the-member-read-fails', activity(), {
        setup: failOn(User, 'findById'),
      }),
      step(
        801,
        'timeline-when-the-mycashback-account-read-fails',
        activity('', MY_CASHBACK_LINKED),
        { setup: failOn(UserMyCashback, 'findById') },
      ),
      step(
        802,
        'timeline-when-the-link-owner-read-fails',
        activity('', MY_CASHBACK_LINKED),
        {
          // `findById` calls `findOne` inside, so the owner read is told by its filter.
          setup: failOn(User, 'findOne', 1, {
            matches: (args) =>
              typeof args[0] === 'object' &&
              args[0] !== null &&
              'mycashback_linked_ids' in args[0],
          }),
        },
      ),
      step(803, 'timeline-when-the-fee-rate-read-fails', activity(), {
        setup: failOn(FeeRate, 'findOne'),
      }),
      step(804, 'timeline-when-a-conversion-read-fails', activity(), {
        setup: failOn(Conversion, 'aggregate'),
      }),
      step(805, 'timeline-when-a-conversion-count-fails', activity(), {
        setup: failOn(Conversion, 'countDocuments'),
      }),
      step(806, 'timeline-when-a-withdrawal-read-fails', activity(), {
        setup: failOn(Withdraw, 'find'),
      }),
      step(807, 'timeline-when-a-withdrawal-count-fails', activity(), {
        setup: failOn(Withdraw, 'countDocuments'),
      }),
      step(808, 'timeline-when-a-wallet-adjustment-read-fails', activity(), {
        setup: failOn(WalletAdjustment, 'find'),
      }),
      step(809, 'timeline-when-a-wallet-adjustment-count-fails', activity(), {
        setup: failOn(WalletAdjustment, 'countDocuments'),
      }),
      step(810, 'timeline-when-a-points-read-fails', activity(), {
        setup: failOn(Point, 'find'),
      }),
      step(811, 'timeline-when-a-points-count-fails', activity(), {
        setup: failOn(Point, 'countDocuments'),
      }),
      step(812, 'timeline-when-the-friends-read-fails', activity(), {
        setup: failOn(User, 'find'),
      }),
      step(813, 'timeline-when-the-friends-count-fails', activity(), {
        setup: failOn(User, 'countDocuments'),
      }),
      step(814, 'billing-when-the-member-lookup-read-fails', billing(), {
        setup: failOn(User, 'findById', 1),
      }),
      step(
        815,
        'billing-when-the-ledger-reads-the-account-and-that-read-fails',
        billing(),
        { setup: failOn(User, 'findById', 2) },
      ),
      step(816, 'billing-when-the-ledger-page-read-fails', billing(), {
        setup: failOn(GoGoPassBillingEvent, 'find', 1),
      }),
      step(817, 'billing-when-the-ledger-count-fails', billing(), {
        setup: failOn(GoGoPassBillingEvent, 'countDocuments'),
      }),
      step(818, 'billing-when-the-trial-read-fails', billing(), {
        setup: failOn(GoGoPassBillingEvent, 'findOne'),
      }),
      step(819, 'sign-ins-when-the-member-lookup-read-fails', signIns(), {
        setup: failOn(User, 'findById'),
      }),
      step(820, 'sign-ins-when-the-page-read-fails', signIns(), {
        setup: failOn(MemberSignInEvent, 'find'),
      }),
      step(821, 'sign-ins-when-the-count-fails', signIns(), {
        setup: failOn(MemberSignInEvent, 'countDocuments'),
      }),
      step(822, 'messages-when-the-member-lookup-read-fails', messages(), {
        setup: failOn(User, 'findById'),
      }),
      step(823, 'messages-when-the-page-read-fails', messages(), {
        setup: failOn(NotificationDelivery, 'find'),
      }),
      step(824, 'messages-when-the-count-fails', messages(), {
        setup: failOn(NotificationDelivery, 'countDocuments'),
      }),
      step(
        825,
        'messages-when-the-store-hits-its-time-limit-the-read-fails-and-never-answers-an-empty-page',
        messages(),
        {
          setup: () =>
            failures.failOn(NotificationDelivery, 'find', 1, {
              reason: timeLimit(),
            }),
        },
      ),
    ];

    it('gives every step its own number', () => {
      const numbers = STEPS.map((step) => step.n);
      expect(new Set(numbers).size).toBe(numbers.length);
    });

    it('has a step for every event type the timeline has', () => {
      expect([...EVENT_TYPES]).toEqual([...MEMBER_ACTIVITY_TYPES]);
    });

    for (const step of STEPS) {
      const name = `${String(step.n).padStart(3, '0')}-${step.slug}`;
      it(name, async () => {
        resetCaller();
        Object.assign(caller, structuredClone(step.caller ?? {}));
        const undo = await step.setup?.();
        try {
          await replay(name, step.request);
        } finally {
          if (undo) await undo();
          jest.setSystemTime(NOW);
        }
      });
    }

    it('has no answer that holds a value the routes must never return', () => {
      const dir = path.join(
        __dirname,
        '..',
        '..',
        'test-support',
        'recorded',
        'admin-member-activity',
      );
      const answers = readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .map((file) => ({
          file,
          body: JSON.stringify(
            (JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as Row)
              .response,
          ),
        }));
      expect(answers.length).toBeGreaterThan(100);
      expect(
        answers
          .filter(({ body }) =>
            NEVER_RETURNED.some((text) => body.includes(text)),
          )
          .map(({ file }) => file),
      ).toEqual([]);
    });
  },
);
