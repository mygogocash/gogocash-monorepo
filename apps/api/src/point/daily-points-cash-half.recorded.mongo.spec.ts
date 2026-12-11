import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { LEASE_PORT_PROVIDER } from 'src/data-access/lease.mongo.adapter';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { NotificationService } from 'src/notification/notification.service';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { legacyPurchasePointKey } from 'src/tasks/legacy-reward-identity';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  callLog,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { mongoCommandLog } from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { DAILY_POINTS_PORT_PROVIDER } from './daily-points.mongo.adapter';
import { REFERRAL_PROGRAMME_PORT_PROVIDER } from './referral-programme.mongo.adapter';
import { PointController } from './point.controller';
import { PointService } from './point.service';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { clawBackReferralBonuses } from './referral-bonus-clawback';
import { ReferralProgrammeService } from './referral-programme.service';
import { Point, PointSchema } from './schemas/point.schema';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from './schemas/referral-payout.schema';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from './schemas/referral-programme.schema';
import { TasksService } from './tasksService';

/**
 * #6403 Part 2b-2: the cash half of the daily points run, recorded on main
 * `92138cb0b5` before it moved behind the data-access layer: the sweep of
 * unsettled inviter bonuses (its read and its bookkeeping write), the settle
 * step and the clawback.
 *
 * The run is the worker's: `CRON_ENABLED` is unset, so the stack owns the
 * crons, the payout repair stays off, and the settle step and the clawback run
 * in the mode each step sets (`REFERRAL_BONUS_SETTLE_ENABLED` and
 * `REFERRAL_BONUS_CLAWBACK_ENABLED`, read when the run reaches them; unset,
 * the settle step is off and the clawback gives back only). It is reached
 * through `GET /point/save-points`, which runs the same `handleCron` the
 * midnight cron runs, so each step's answer shows whether the run failed.
 *
 * Each step records the sweep (each outcome its plan writes, what it skips,
 * a refused outcome write and a failed read), the settle step (promote, void,
 * wait, unmatched and the slot repair; dry run; a refused promotion), the
 * clawback (a take-back, a give-back, dry run, a refused line), the payouts
 * hold (on, and unreadable), the ledger stand-in's calls, every notice and
 * analytics call, every warning, error and log line, and every driver
 * command. Every step starts from its own fixture (each collection the run
 * touches is emptied and seeded again, and the ObjectId counter starts at
 * zero). The clock is frozen at 15 Nov 2026 12:00 in Bangkok, after the
 * partner-paid cut-over of 28 Oct 2026, so a bonus minted tonight is pending.
 *
 * With `DAILY_POINTS_FENCE_ENABLED` unset the steps replay the files unedited;
 * with it set to `1` only the lease commands are new. The strings below are
 * written out, not imported, so the file runs on main as it does after the
 * move.
 */

jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return {
    ...actual,
    rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
  };
});

const LEASES = 'quest_provisional_score_leases';
const LEASE_KEY = 'point:daily-points:v1';
const FENCE_SWITCH = 'DAILY_POINTS_FENCE_ENABLED';
const ROUTE = '/point/save-points';
const PAYOUT_RECORDS = 'payout_records';
const WALLET_LINES = 'walletadjustments';
/** Plain views: a read passes, a write is refused (code 166). */
const READ_ONLY_CONVERSIONS = 'daily_points_cash_read_only_conversions';
const READ_ONLY_LINES = 'daily_points_cash_read_only_lines';
const BONUS_OFFER_NAME = 'referral_bonus_conversion';

/** Every collection the run reads or writes, emptied before each step. */
const SEEDED_COLLECTIONS = [
  'conversions',
  'points',
  'referralpayouts',
  'users',
  'feerates',
  'offers',
  'referralprogrammes',
  WALLET_LINES,
  PAYOUT_RECORDS,
  LEASES,
] as const;

/** The commands recorded: the seeded collections, and the refusing views. */
const COMMAND_COLLECTIONS = [
  ...SEEDED_COLLECTIONS,
  READ_ONLY_CONVERSIONS,
  READ_ONLY_LINES,
] as const;

const PROGRAMME_ID = new Types.ObjectId('65b001000000000000000001');
const FEE_RATE_ID = new Types.ObjectId('65b002000000000000000001');
const OFFER_ID = new Types.ObjectId('65b003000000000000000001');
const INVITER_ID = new Types.ObjectId('65b004000000000000000001');
/** Invited by INVITER and eligible at sign-up: their purchases pay a bonus. */
const MEMBER_ID = new Types.ObjectId('65b004000000000000000002');
/** Invited by INVITER, with no sign-up stamp yet: their bonus waits. */
const UNSTAMPED_MEMBER_ID = new Types.ObjectId('65b004000000000000000003');
/** Invited by nobody: their purchases settle the bonus with no inviter. */
const LONE_MEMBER_ID = new Types.ObjectId('65b004000000000000000004');

/** RECORDED_NOW, written out: every Date in the run reads it. */
const NOW = new Date('2026-11-15T05:00:00.000Z');
/** Bought inside the award's window, and its points paid two days ago. */
const BOUGHT = new Date('2026-11-10T05:00:00.000Z');
const COMPLETED = new Date('2026-11-13T05:00:00.000Z');
/** A friend order bought before the partner-paid cut-over (28 Oct 2026). */
const FRIEND_BOUGHT = new Date('2026-10-20T03:00:00.000Z');
/** A bonus minted after the cut-over waits as pending for the settle step. */
const MINTED_PENDING = new Date('2026-11-01T03:00:00.000Z');
/** A bonus minted before the cut-over was paid (approved) at once. */
const MINTED_PAID = new Date('2026-10-22T03:00:00.000Z');
const PARTNER_PAID_AT = new Date('2026-11-05T03:00:00.000Z');
/** The night before the run: a take-back the clawback opened then. */
const NIGHT_BEFORE = new Date('2026-11-14T05:00:00.000Z');

const purchaseId = (n: number): Types.ObjectId =>
  new Types.ObjectId(`65b005${String(n).padStart(18, '0')}`);
const bonusId = (n: number): Types.ObjectId =>
  new Types.ObjectId(`65b006${String(n).padStart(18, '0')}`);

const pointCalls = callLog();
const delegateCalls = callLog();

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Conversion.name, schema: ConversionSchema },
      { name: Point.name, schema: PointSchema },
      { name: User.name, schema: UserSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
      { name: ReferralPayout.name, schema: ReferralPayoutSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
      { name: ReferralProgramme.name, schema: ReferralProgrammeSchema },
      {
        name: QuestProvisionalScoreLease.name,
        schema: QuestProvisionalScoreLeaseSchema,
      },
    ]),
  ],
  controllers: [PointController],
  providers: [
    TasksService,
    // The admin settings the run reads, on their real models.
    ReferralProgrammeService,
    REFERRAL_PROGRAMME_PORT_PROVIDER,
    // The lease the fence takes when its switch is on.
    LEASE_PORT_PROVIDER,
    DAILY_POINTS_PORT_PROVIDER,
    {
      // The Point ledger is outside the move: its calls are recorded.
      provide: PointService,
      useValue: {
        hasOtherPurchaseCredit: async (...args: unknown[]) => {
          pointCalls.record('hasOtherPurchaseCredit', ...args);
          return false;
        },
        addPointsToUser: async (...args: unknown[]) => {
          pointCalls.record('addPointsToUser', ...args);
          return {};
        },
      },
    },
    {
      provide: NotificationService,
      useValue: {
        dispatch: async (...args: unknown[]) => {
          delegateCalls.record('NotificationService.dispatch', ...args);
          return { status: 'sent' };
        },
      },
    },
    {
      provide: AnalyticsService,
      useValue: {
        capture: async (...args: unknown[]) => {
          delegateCalls.record('AnalyticsService.capture', ...args);
        },
      },
    },
    // The controller's other routes; the run never reaches them.
    { provide: QuestMediaQaService, useValue: {} },
    { provide: QuestTaskCatalogService, useValue: {} },
    { provide: QuestRevisionService, useValue: {} },
  ],
})
class DailyPointsCashHalfRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});

/**
 * Each call of one Nest `Logger` level, an object argument as JSON. The error
 * level keeps only its first argument, never the stack, and writes the error
 * filter's arrow as `->`, so the files stay ASCII.
 */
function loggerLog(level: 'log' | 'warn' | 'error'): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, level)
        .mockImplementation(() => undefined);
    },
    end() {
      const calls = spy?.mock.calls ?? [];
      const lines =
        level === 'error'
          ? calls.map((call) => String(call[0]).replace(/\u2192/g, '->'))
          : calls.map((call) =>
              call.map((part) =>
                typeof part === 'string' ? part : JSON.stringify(part),
              ),
            );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

type Row = Record<string, unknown>;

/**
 * A bonus row the sweep's hook upserts gets its `_id` from the server's own
 * clock, so it differs on every run. A command or a payout record that names
 * such an id writes it as this.
 */
const MINTED_ID = { $oid: '<the bonus row id the server minted>' };

/** `value` with each `{ $oid }` in `ids` written as MINTED_ID. */
function maskIds(value: unknown, ids: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((inner) => maskIds(inner, ids));
  if (value && typeof value === 'object') {
    const oid = (value as { $oid?: unknown }).$oid;
    if (typeof oid === 'string' && ids.has(oid)) return MINTED_ID;
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, maskIds(inner, ids)]),
    );
  }
  return value;
}

/**
 * The ids the server minted, found in the output itself: an `_id` the
 * frozen counter did not make (its first four bytes are not the frozen time).
 */
function serverMintedOids(output: unknown): Set<string> {
  const frozen = Math.floor(NOW.getTime() / 1000)
    .toString(16)
    .padStart(8, '0');
  const ids = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const oid = (value as { $oid?: unknown }).$oid;
    if (
      typeof oid === 'string' &&
      /^[0-9a-f]{24}$/.test(oid) &&
      !oid.startsWith('65b0') &&
      !oid.startsWith(frozen)
    ) {
      ids.add(oid);
    }
    Object.values(value).forEach(walk);
  };
  walk(output);
  return ids;
}

/** `source`, with the ids the server minted masked. */
function withMintedIdsMasked(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () => {
      const output = JSON.parse(JSON.stringify(await source.end())) as unknown;
      return maskIds(output, serverMintedOids(output));
    },
  };
}

const member = (id: Types.ObjectId, name: string, extra: Row = {}): Row => ({
  _id: id,
  id_firebase: `fb-${name}`,
  username: name,
  email: `${name}@gogocash.test`,
  country: 'TH',
  market: 'TH',
  wallet_frozen: false,
  disabled: false,
  ...extra,
});

/** INVITER's friend, eligible for the bonus since sign-up. */
const invitedMember = () =>
  member(MEMBER_ID, 'member', {
    referred_by: INVITER_ID.toHexString(),
    referral_bonus_eligible: true,
  });

/** INVITER's friend whose sign-up stamp has not been written yet. */
const unstampedMember = () =>
  member(UNSTAMPED_MEMBER_ID, 'unstamped', {
    referred_by: INVITER_ID.toHexString(),
  });

/** A purchase stamped payable: ready at version 1, with its payout key. */
function ready(n: number, userId: Types.ObjectId, extra: Row = {}): Row {
  const base: Row = {
    _id: purchaseId(n),
    conversion_id: 9800 + n,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${9800 + n}`,
    offer_id: 101,
    merchant_id: 501,
    offer_name: 'Shop Alpha',
    user_id: userId,
    aff_sub1: `user_id:${userId.toHexString()}`,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 300,
    payout: 40,
    datetime_conversion: BOUGHT,
  };
  return {
    ...base,
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    legacy_point_payout_key: legacyPurchasePointKey(base),
    ...extra,
  };
}

/**
 * A purchase whose points were paid and whose inviter bonus is still owed:
 * the sweep's row, due now, with `attempts` spent.
 */
function owed(
  n: number,
  userId: Types.ObjectId,
  attempts: number,
  extra: Row = {},
): Row {
  return ready(n, userId, {
    add_point: true,
    legacy_point_reconciliation_status: 'completed',
    legacy_point_amount: 300,
    legacy_point_completed_at: COMPLETED,
    referral_bonus_dispatch_status: 'pending',
    referral_bonus_dispatch_attempts: attempts,
    ...extra,
  });
}

/** A copy of `row` without `keys`. */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** The friend's order a bonus names: MEMBER's purchase, network `id`. */
function friendOrder(id: number, extra: Row = {}): Row {
  const base: Row = {
    _id: purchaseId(id),
    conversion_id: id,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `friend-${id}`,
    offer_id: 101,
    merchant_id: 501,
    offer_name: 'Shop Alpha',
    user_id: MEMBER_ID,
    aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
    conversion_status: 'approved',
    partner_status: 'approved',
    currency: 'THB',
    sale_amount: 700,
    payout: 100,
    datetime_conversion: FRIEND_BOUGHT,
  };
  return {
    ...base,
    legacy_point_payout_key: legacyPurchasePointKey(base),
    ...extra,
  };
}

const friendKey = (id: number): string =>
  String(friendOrder(id).legacy_point_payout_key);
const bonusKey = (id: number): string =>
  `referral:bonus:v1:source:${friendKey(id)}`;

/** INVITER's bonus for the friend order `id`: pending unless `extra` says. */
function bonus(n: number, id: number, extra: Row = {}): Row {
  return {
    _id: bonusId(n),
    conversion_id: -id,
    source: 'involve',
    offer_name: BONUS_OFFER_NAME,
    user_id: INVITER_ID,
    aff_sub1: `user_id:${INVITER_ID.toHexString()}`,
    conversion_status: 'pending',
    payout: 10.5,
    currency: 'THB',
    datetime_conversion: MINTED_PENDING,
    referral_bonus_payout_key: bonusKey(id),
    referral_bonus_source_conversion_id: id,
    ...extra,
  };
}

/**
 * The bonus's payout row: one slot in the friend's ten. It carries its own
 * `_id`, so seeding mints none and a step's ids never depend on the step
 * before it.
 */
function payoutRow(id: number, extra: Row = {}): Row {
  return {
    _id: new Types.ObjectId(`65b007${String(id).padStart(18, '0')}`),
    referrer_id: INVITER_ID,
    referee_id: MEMBER_ID,
    source_conversion_id: id,
    source_payout_key: friendKey(id),
    source_amount: 100,
    percent: 15,
    bonus_amount: 10.5,
    idempotency_key: bonusKey(id),
    createdAt: MINTED_PENDING,
    ...extra,
  };
}

type Fixture = {
  users?: Row[];
  conversions?: Row[];
  referralPayouts?: Row[];
};

type Step = {
  name: string;
  /** REFERRAL_BONUS_SETTLE_ENABLED for this run; unset when absent. */
  settle?: '1' | 'dry-run';
  /** REFERRAL_BONUS_CLAWBACK_ENABLED for this run; unset when absent. */
  clawback?: '1' | 'dry-run';
  /** Fields over the programme's seeded settings. */
  programme?: Row;
  fixture: Fixture;
  /**
   * What the store held before tonight that only a run makes: written after
   * the fixture, before the step's request, through the unedited helpers.
   */
  before?: (connection: Connection) => Promise<void>;
  /** Something wrong with the store for this step; returns the undo. */
  fault?: (connection: Connection) => () => void;
};

/** A model on a view over `collection`: reads pass, writes are refused. */
function readOnlyModel(
  connection: Connection,
  name: string,
  schema: typeof ConversionSchema,
  view: string,
) {
  const clone = schema.clone();
  clone.set('autoIndex', false);
  clone.set('autoCreate', false);
  return connection.models[name] ?? connection.model(name, clone, view);
}

/** `model.method` sends to `refusing` when `refuse(args)` says so. */
function refuseSome(
  connection: Connection,
  modelName: string,
  method: 'updateOne' | 'create',
  refusing: ReturnType<typeof readOnlyModel>,
  refuse: (args: unknown[]) => boolean,
): () => void {
  const model = connection.model(modelName);
  const original = model[method] as (...args: unknown[]) => unknown;
  const spy = jest.spyOn(model, method as never).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    if (refuse(args)) {
      return (refusing[method] as (...a: unknown[]) => unknown).apply(
        refusing,
        args,
      ) as never;
    }
    return original.apply(model, args) as never;
  } as never);
  return () => spy.mockRestore();
}

const STEPS: Step[] = [
  {
    name: '01-sweep-pays-each-owed-bonus-and-records-its-outcome',
    fixture: {
      users: [invitedMember(), member(LONE_MEMBER_ID, 'lone')],
      conversions: [
        // Paid tonight by the award: the sweep then skips it by its id.
        ready(1, MEMBER_ID),
        // Owed, and due: their inviter is paid, or there is none.
        owed(2, MEMBER_ID, 2),
        owed(3, LONE_MEMBER_ID, 0),
        // The rate the purchase was earned at, pinned on the row.
        owed(4, MEMBER_ID, 1, { referral_bonus_dispatch_percent: 20 }),
      ],
    },
  },
  {
    name: '02-sweep-waits-without-spending-an-attempt-for-a-friend-not-stamped-yet',
    fixture: {
      users: [unstampedMember()],
      conversions: [owed(5, UNSTAMPED_MEMBER_ID, 3)],
    },
  },
  {
    name: '03-sweep-counts-a-failed-attempt-and-exhausts-the-eighth',
    fixture: {
      users: [invitedMember()],
      conversions: [owed(6, MEMBER_ID, 2), owed(7, MEMBER_ID, 7)],
    },
    // The offers cannot be read, so each partner bonus fails closed.
    fault: (connection) => {
      const spy = jest
        .spyOn(connection.model(Offer.name), 'find')
        .mockImplementation(() => {
          throw new Error('offers down');
        });
      return () => spy.mockRestore();
    },
  },
  {
    name: '04-sweep-reads-only-owed-bonuses-that-are-due',
    fixture: {
      users: [member(LONE_MEMBER_ID, 'lone')],
      conversions: [
        // Due: no attempts field (written before the counter), no next
        // attempt, a failed one at its next attempt, and one at seven.
        without(
          owed(10, LONE_MEMBER_ID, 0),
          'referral_bonus_dispatch_attempts',
        ),
        owed(11, LONE_MEMBER_ID, 0, {
          referral_bonus_dispatch_status: 'failed',
          referral_bonus_dispatch_next_attempt_at: NOW,
        }),
        owed(12, LONE_MEMBER_ID, 7, { conversion_status: 'paid' }),
        // Not due, each in one clause: settled, exhausted, eight attempts,
        // a next attempt after now, not approved, approved padded, not
        // paid, and not completed.
        owed(13, LONE_MEMBER_ID, 0, {
          referral_bonus_dispatch_status: 'settled',
        }),
        owed(14, LONE_MEMBER_ID, 0, {
          referral_bonus_dispatch_status: 'exhausted',
        }),
        owed(15, LONE_MEMBER_ID, 8),
        owed(16, LONE_MEMBER_ID, 0, {
          referral_bonus_dispatch_next_attempt_at: new Date(NOW.getTime() + 1),
        }),
        owed(17, LONE_MEMBER_ID, 0, { conversion_status: 'pending' }),
        owed(18, LONE_MEMBER_ID, 0, { conversion_status: ' approved' }),
        owed(19, LONE_MEMBER_ID, 0, { add_point: false }),
        owed(20, LONE_MEMBER_ID, 0, {
          legacy_point_reconciliation_status: 'quarantined',
        }),
      ],
    },
  },
  {
    name: '05-sweep-a-refused-outcome-write-is-logged-and-the-next-row-is-still-recorded',
    fixture: {
      users: [member(LONE_MEMBER_ID, 'lone')],
      conversions: [owed(21, LONE_MEMBER_ID, 0), owed(22, LONE_MEMBER_ID, 0)],
    },
    fault: (connection) =>
      refuseSome(
        connection,
        Conversion.name,
        'updateOne',
        readOnlyModel(
          connection,
          'DailyPointsCashReadOnlyConversion',
          ConversionSchema,
          READ_ONLY_CONVERSIONS,
        ),
        (args) =>
          String((args[0] as Row | undefined)?._id) ===
          purchaseId(21).toHexString(),
      ),
  },
  {
    name: '06-sweep-read-fails-after-the-award-and-the-run-stops-before-settle-and-clawback',
    settle: '1',
    clawback: '1',
    fixture: {
      users: [member(LONE_MEMBER_ID, 'lone')],
      conversions: [ready(23, LONE_MEMBER_ID), owed(24, LONE_MEMBER_ID, 0)],
    },
    fault: (connection) => {
      const conversions = connection.model(Conversion.name);
      const find = conversions.find;
      const spy = jest.spyOn(conversions, 'find').mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        const filter = args[0] as Row | undefined;
        if (
          JSON.stringify(filter?.referral_bonus_dispatch_status) ===
          JSON.stringify({ $in: ['pending', 'failed'] })
        ) {
          throw new Error('mongo down');
        }
        return (find as (...a: unknown[]) => unknown).apply(
          conversions,
          args,
        ) as never;
      });
      return () => spy.mockRestore();
    },
  },
  {
    name: '07-settle-apply-promotes-voids-waits-and-frees-a-slot-left-counted',
    settle: '1',
    fixture: {
      users: [invitedMember()],
      conversions: [
        friendOrder(9901, {
          partner_status: 'paid',
          partner_paid_at: PARTNER_PAID_AT,
        }),
        friendOrder(9902, {
          conversion_status: 'rejected',
          partner_status: 'rejected',
        }),
        friendOrder(9903),
        bonus(1, 9901),
        bonus(2, 9902),
        bonus(3, 9903),
        // Its friend order is not stored: no order matches it.
        bonus(4, 9904),
        // A void a crash left with its slot still counted.
        bonus(5, 9905, {
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
          referral_bonus_slot_freed_at: null,
        }),
      ],
      referralPayouts: [
        payoutRow(9901),
        payoutRow(9902),
        payoutRow(9903),
        payoutRow(9905, { voided_at: null }),
      ],
    },
  },
  {
    name: '08-settle-dry-run-reports-what-it-would-do-and-writes-nothing',
    settle: 'dry-run',
    fixture: {
      users: [invitedMember()],
      conversions: [
        friendOrder(9901, {
          partner_status: 'paid',
          partner_paid_at: PARTNER_PAID_AT,
        }),
        friendOrder(9902, {
          conversion_status: 'rejected',
          partner_status: 'rejected',
        }),
        bonus(1, 9901),
        bonus(2, 9902),
      ],
      referralPayouts: [payoutRow(9901), payoutRow(9902)],
    },
  },
  {
    name: '09-settle-and-clawback-skip-while-payouts-are-on-hold',
    settle: '1',
    clawback: '1',
    programme: { referral_bonus_paused: true },
    fixture: {
      users: [invitedMember()],
      conversions: [
        friendOrder(9901, {
          partner_status: 'paid',
          partner_paid_at: PARTNER_PAID_AT,
        }),
        friendOrder(9906, {
          conversion_status: 'rejected',
          partner_status: 'rejected',
        }),
        bonus(1, 9901),
        bonus(6, 9906, {
          conversion_status: 'approved',
          datetime_conversion: MINTED_PAID,
        }),
      ],
      referralPayouts: [payoutRow(9901), payoutRow(9906)],
    },
  },
  {
    name: '10-an-unreadable-hold-skips-settle-and-clawback-and-fails-the-run-last',
    settle: '1',
    clawback: '1',
    fixture: {
      users: [invitedMember()],
      conversions: [
        friendOrder(9901, {
          partner_status: 'paid',
          partner_paid_at: PARTNER_PAID_AT,
        }),
        bonus(1, 9901),
      ],
      referralPayouts: [payoutRow(9901)],
    },
    fault: () => {
      const spy = jest
        .spyOn(ReferralProgrammeService.prototype, 'rewardSettings')
        .mockRejectedValue(new Error('settings down'));
      return () => spy.mockRestore();
    },
  },
  {
    name: '11-settle-a-promotion-the-server-refuses-fails-the-run-last-after-the-void',
    settle: '1',
    fixture: {
      users: [invitedMember()],
      conversions: [
        friendOrder(9901, {
          partner_status: 'paid',
          partner_paid_at: PARTNER_PAID_AT,
        }),
        friendOrder(9902, {
          conversion_status: 'rejected',
          partner_status: 'rejected',
        }),
        bonus(1, 9901),
        bonus(2, 9902, { datetime_conversion: MINTED_PAID }),
      ],
      referralPayouts: [payoutRow(9901), payoutRow(9902)],
    },
    fault: (connection) =>
      refuseSome(
        connection,
        Conversion.name,
        'updateOne',
        readOnlyModel(
          connection,
          'DailyPointsCashReadOnlyConversion',
          ConversionSchema,
          READ_ONLY_CONVERSIONS,
        ),
        (args) =>
          String((args[0] as Row | undefined)?._id) ===
          bonusId(1).toHexString(),
      ),
  },
  {
    name: '12-clawback-apply-takes-back-a-paid-bonus-whose-order-was-rejected',
    clawback: '1',
    fixture: {
      users: [invitedMember()],
      conversions: [
        friendOrder(9906, {
          conversion_status: 'rejected',
          partner_status: 'rejected',
        }),
        friendOrder(9907),
        bonus(6, 9906, {
          conversion_status: 'approved',
          datetime_conversion: MINTED_PAID,
        }),
        // Paid, and its order still approved: left as it is.
        bonus(7, 9907, {
          conversion_status: 'approved',
          datetime_conversion: MINTED_PAID,
        }),
      ],
      referralPayouts: [payoutRow(9906), payoutRow(9907)],
    },
  },
  {
    name: '13-clawback-gives-back-a-bonus-whose-order-is-approved-again-and-only-gives-back',
    fixture: {
      users: [invitedMember()],
      conversions: [
        friendOrder(9908, { partner_reversal_open_at: NIGHT_BEFORE }),
        bonus(8, 9908, {
          conversion_status: 'approved',
          datetime_conversion: MINTED_PAID,
        }),
      ],
      referralPayouts: [payoutRow(9908)],
    },
    // Last night's apply run took bonus 8 back (an open partner reversal);
    // since then the partner confirmed the order again. Bonus 9 is stored
    // after that run: its order was rejected, and tonight's mode never takes
    // a bonus back.
    before: async (connection) => {
      const report = await clawBackReferralBonuses(
        {
          conversionModel: connection.model(Conversion.name) as never,
          referralPayoutModel: connection.model(ReferralPayout.name) as never,
          walletAdjustmentModel: connection.model(
            WalletAdjustment.name,
          ) as never,
          logger: {
            log: () => undefined,
            warn: (message: string) => {
              throw new Error(`setup warned: ${message}`);
            },
            error: (message: string) => {
              throw new Error(`setup failed: ${message}`);
            },
          },
        },
        { mode: 'apply', now: NIGHT_BEFORE },
      );
      if (report.tookBack !== 1 || report.failed !== 0) {
        throw new Error(
          `the setup did not take bonus 8 back alone: ${JSON.stringify(report)}`,
        );
      }
      await connection
        .collection('conversions')
        .updateOne(
          { _id: purchaseId(9908) },
          { $unset: { partner_reversal_open_at: '' } },
        );
      await connection.collection('conversions').insertMany([
        friendOrder(9909, {
          conversion_status: 'rejected',
          partner_status: 'rejected',
        }),
        bonus(9, 9909, {
          conversion_status: 'approved',
          datetime_conversion: MINTED_PAID,
        }),
      ]);
      await connection.collection('referralpayouts').insertOne(payoutRow(9909));
    },
  },
  {
    name: '14-clawback-dry-run-reports-and-writes-nothing',
    clawback: 'dry-run',
    fixture: {
      users: [invitedMember()],
      conversions: [
        friendOrder(9906, {
          conversion_status: 'rejected',
          partner_status: 'rejected',
        }),
        bonus(6, 9906, {
          conversion_status: 'approved',
          datetime_conversion: MINTED_PAID,
        }),
      ],
      referralPayouts: [payoutRow(9906)],
    },
  },
  {
    name: '15-clawback-a-line-the-server-refuses-fails-the-run-last',
    clawback: '1',
    fixture: {
      users: [invitedMember()],
      conversions: [
        friendOrder(9906, {
          conversion_status: 'rejected',
          partner_status: 'rejected',
        }),
        bonus(6, 9906, {
          conversion_status: 'approved',
          datetime_conversion: MINTED_PAID,
        }),
      ],
      referralPayouts: [payoutRow(9906)],
    },
    fault: (connection) =>
      refuseSome(
        connection,
        WalletAdjustment.name,
        'create',
        readOnlyModel(
          connection,
          'DailyPointsCashReadOnlyLine',
          WalletAdjustmentSchema as never,
          READ_ONLY_LINES,
        ),
        () => true,
      ),
  },
];

/** Set per connection or per second, as in recorded-response.ts. */
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A lease command with each minted owner token written as one placeholder. */
function withoutOwnerTokens(value: unknown): unknown {
  if (typeof value === 'string' && UUID.test(value)) return '<owner token>';
  if (Array.isArray(value)) return value.map(withoutOwnerTokens);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        withoutOwnerTokens(inner),
      ]),
    );
  }
  return value;
}

describeLocalMongo(
  'the daily points run, cash half, recorded (#6403 Part 2b-2)',
  () => {
    const connRef = (): Connection => connection();
    const effects: Record<string, EffectSource> = {
      conversions: withMintedIdsMasked(
        changedRowsIn(connRef, 'conversions', { omitInsertedId: true }),
      ),
      referralpayouts: changedRowsIn(connRef, 'referralpayouts', {
        omitInsertedId: true,
      }),
      [WALLET_LINES]: changedRowsIn(connRef, WALLET_LINES),
      [PAYOUT_RECORDS]: withMintedIdsMasked(
        changedRowsIn(connRef, PAYOUT_RECORDS, { omitInsertedId: true }),
      ),
      referralprogrammes: changedRowsIn(connRef, 'referralprogrammes'),
      PointService: pointCalls.source,
      delegates: delegateCalls.source,
      logs: loggerLog('log'),
      warnings: loggerLog('warn'),
      errors: loggerLog('error'),
      commands: withMintedIdsMasked(
        mongoCommandLog(connRef, COMMAND_COLLECTIONS),
      ),
    };
    const { replay, connection, server } = useRecordedApp(
      'daily-points-cash-half',
      baseMongoUri!,
      {
        modules: [DailyPointsCashHalfRecordedModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
        ],
        user: RECORDED_HQ_ADMIN,
        env: {
          // The worker's settings: it owns the crons. Each step sets the
          // settle step and the clawback.
          CRON_ENABLED: undefined,
          SCHEDULER_LOCK_ENABLED: undefined,
          [FENCE_SWITCH]: undefined,
          PURCHASE_PAYOUT_REPAIR: undefined,
          REFERRAL_BONUS_SETTLE_ENABLED: undefined,
          REFERRAL_BONUS_CLAWBACK_ENABLED: undefined,
          REFERRAL_V2_ENABLED: undefined,
          MAX_CAP_ENFORCE_FROM: undefined,
          UPSIZE_MAX_CAP_ENFORCE_FROM: undefined,
          CASHBACK_LOCK_ENABLED: undefined,
          PAYOUT_RECORD_DUAL_WRITE_ENABLED: undefined,
        },
        mongo: { monitorCommands: true },
        effects,
      },
    );

    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };

    beforeAll(async () => {
      // Every id this process mints is the frozen time, a fixed process part
      // and a counter that each step starts at zero.
      objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 3, 3]);
      // The lease's unique key, as production holds it (stage-0-evidence.md).
      await connection().model(QuestProvisionalScoreLease.name).createIndexes();
      // The wallet lines' unique keys, which hold a line to one write.
      await connection().model(WalletAdjustment.name).createIndexes();
      await connection().db!.createCollection(READ_ONLY_CONVERSIONS, {
        viewOn: 'conversions',
        pipeline: [],
      });
      await connection().db!.createCollection(READ_ONLY_LINES, {
        viewOn: WALLET_LINES,
        pipeline: [],
      });
    });

    /** Empties what the run touches and seeds `step`'s fixture. */
    async function resetTo(step: Step): Promise<void> {
      for (const name of SEEDED_COLLECTIONS) {
        await connection().collection(name).deleteMany({});
      }
      await connection()
        .collection('referralprogrammes')
        .insertOne({
          _id: PROGRAMME_ID,
          inviter_reward_percent: 12,
          inviter_max_cap: 1,
          ...step.programme,
        });
      await connection().collection('feerates').insertOne({
        _id: FEE_RATE_ID,
        system: 30,
        max_cap: 500,
        referral_bonus_percent: 15,
      });
      await connection().collection('offers').insertOne({
        _id: OFFER_ID,
        offer_id: 101,
        merchant_id: 501,
        offer_name: 'Shop Alpha',
        source: 'involve',
        status: 'approved',
        max_cap: 500,
      });
      await connection()
        .collection('users')
        .insertMany([
          {
            _id: INVITER_ID,
            id_firebase: 'fb-inviter',
            username: 'inviter',
            email: 'inviter@gogocash.test',
            country: 'TH',
            market: 'TH',
          },
          ...(step.fixture.users ?? []),
        ]);
      if (step.fixture.conversions?.length) {
        await connection()
          .collection('conversions')
          .insertMany(
            // A copy: insertMany writes `_id` into what it is given.
            step.fixture.conversions.map((row) => ({ ...row })),
          );
      }
      if (step.fixture.referralPayouts?.length) {
        await connection()
          .collection('referralpayouts')
          .insertMany(step.fixture.referralPayouts.map((row) => ({ ...row })));
      }
      if (step.before) {
        // Its own range of the counter, so tonight's ids never meet it.
        objectId.index = 500;
        await step.before(connection());
      }
      objectId.index = 0;
    }

    /** Runs `body` with the step's switches and the fault set. */
    async function inStep<T>(step: Step, body: () => Promise<T>): Promise<T> {
      const saved = {
        REFERRAL_BONUS_SETTLE_ENABLED:
          process.env.REFERRAL_BONUS_SETTLE_ENABLED,
        REFERRAL_BONUS_CLAWBACK_ENABLED:
          process.env.REFERRAL_BONUS_CLAWBACK_ENABLED,
      };
      const set = (key: keyof typeof saved, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      };
      set('REFERRAL_BONUS_SETTLE_ENABLED', step.settle);
      set('REFERRAL_BONUS_CLAWBACK_ENABLED', step.clawback);
      const undo = step.fault?.(connection());
      try {
        return await body();
      } finally {
        undo?.();
        for (const [key, value] of Object.entries(saved)) {
          set(key as keyof typeof saved, value);
        }
      }
    }

    describe('with the switch unset: the recordings made on main', () => {
      it.each(STEPS.map((step) => [step.name, step] as const))(
        '%s',
        async (name, step) => {
          await resetTo(step);
          await inStep(step, () => replay(name, get(ROUTE)));
        },
      );
    });

    /** The step as `replay` builds it, without comparing it to a file. */
    async function liveStep(req: RecordedRequest) {
      for (const source of Object.values(effects)) await source.begin();
      const res = await request(server()).get(req.path);
      const json = /\bjson\b/.test(String(res.headers['content-type']));
      const live = {
        request: req,
        response: {
          status: res.status,
          headers: Object.fromEntries(
            Object.keys(res.headers)
              .filter((header) => !TRANSPORT_HEADERS.has(header))
              .sort()
              .map((header) => [header, res.headers[header]]),
          ),
          body: json ? JSON.parse(res.text) : res.text,
        },
        effects: {} as Record<string, unknown>,
      };
      for (const [key, source] of Object.entries(effects)) {
        live.effects[key] = await source.end();
      }
      live.effects = JSON.parse(JSON.stringify(live.effects));
      return live;
    }

    function recording(name: string): unknown {
      return JSON.parse(
        readFileSync(
          path.join(
            __dirname,
            '..',
            'test-support',
            'recorded',
            'daily-points-cash-half',
            `${name}.json`,
          ),
          'utf8',
        ),
      );
    }

    /**
     * The driver's `new` flag in a recorded findAndModify, written through a
     * key: the sweep that refuses Mongoose's deprecated option of that name in
     * code (common/mongoose-return-document.sweep.spec.ts) reads text, and a
     * recorded command is not an option.
     */
    const RETURNS_NEW = 'new';

    /**
     * Mongoose's timestamps add this stage to each pipeline write of the lease
     * (its schema has `timestamps: true`), with the frozen time.
     */
    const STAMPED = {
      $set: { updatedAt: { $date: '2026-11-15T05:00:00.000Z' } },
    };

    /** What a run that finds the lease free sends to the lease's collection. */
    const LEASE_TAKEN_AND_RELEASED = [
      {
        op: 'findAndModify',
        collection: LEASES,
        filter: {
          lease_key: LEASE_KEY,
          $expr: { $lte: ['$expires_at', '$$NOW'] },
        },
        update: [
          {
            $set: {
              lease_key: { $ifNull: ['$lease_key', LEASE_KEY] },
              owner_token: '<owner token>',
              expires_at: { $add: ['$$NOW', 60_000] },
              createdAt: { $ifNull: ['$createdAt', '$$NOW'] },
            },
          },
          STAMPED,
        ],
        upsert: false,
        [RETURNS_NEW]: true,
      },
      {
        op: 'find',
        collection: LEASES,
        filter: { lease_key: LEASE_KEY },
        limit: 1,
        sort: null,
        projection: { _id: 1 },
      },
      {
        op: 'findAndModify',
        collection: LEASES,
        filter: { lease_key: LEASE_KEY, owner_token: { $exists: false } },
        update: [
          {
            $set: {
              lease_key: { $ifNull: ['$lease_key', LEASE_KEY] },
              owner_token: '<owner token>',
              expires_at: { $add: ['$$NOW', 60_000] },
              createdAt: { $ifNull: ['$createdAt', '$$NOW'] },
            },
          },
          STAMPED,
        ],
        upsert: true,
        [RETURNS_NEW]: true,
      },
      {
        op: 'update',
        collection: LEASES,
        filter: { lease_key: LEASE_KEY, owner_token: '<owner token>' },
        update: [{ $set: { expires_at: { $add: ['$$NOW', 0] } } }, STAMPED],
        upsert: false,
        multi: false,
      },
    ];

    describe('with DAILY_POINTS_FENCE_ENABLED=1', () => {
      beforeAll(() => {
        process.env[FENCE_SWITCH] = '1';
      });
      afterAll(() => {
        delete process.env[FENCE_SWITCH];
      });

      it.each(STEPS.map((step) => [step.name, step] as const))(
        '%s: the same answer and effects as on main, and only the lease commands are new',
        async (name, step) => {
          await resetTo(step);
          const live = await inStep(step, () => liveStep(get(ROUTE)));
          const commands = live.effects.commands as Array<{
            collection?: unknown;
          }>;
          expect({
            ...live,
            effects: {
              ...live.effects,
              commands: commands.filter((c) => c.collection !== LEASES),
            },
          }).toStrictEqual(recording(name));
          expect(
            withoutOwnerTokens(commands.filter((c) => c.collection === LEASES)),
          ).toStrictEqual(LEASE_TAKEN_AND_RELEASED);
        },
      );
    });
  },
);
