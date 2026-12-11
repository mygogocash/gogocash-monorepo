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
import { rateCurrencyUSD } from 'src/utils/helper';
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
 * #6403 Part 2b-1: the points half of the daily points run, recorded on main
 * `ba1ba09696` before it moved behind the data-access layer.
 *
 * The run is the worker's: `CRON_ENABLED` is unset, so the stack owns the
 * crons, the payout repair runs in the mode each step sets
 * (`PURCHASE_PAYOUT_REPAIR`, read when the run starts), the settle step stays
 * off and the clawback runs in `restores-only`. It is reached through
 * `GET /point/save-points`, which runs the same `handleCron` the midnight cron
 * runs, so each step's answer shows whether the run failed.
 *
 * Each step records the payout repair (its reads, stamps, refusals and log
 * lines), the purchase award (the two scan shapes, every outcome the writer
 * has, the inviter's bonus and its payout record), the ledger stand-in's calls,
 * every warning, error and log line, and every driver command. Every step
 * starts from its own fixture (each collection the run touches is emptied and
 * seeded again, and the ObjectId counter starts at zero). The clock is frozen
 * at 15 Nov 2026 12:00 in Bangkok: ten local days back from it is 5 Nov 05:00
 * UTC in Bangkok, in UTC and in Los Angeles alike (no daylight-saving change
 * falls between), so the `off` shape's bound is the same instant in all three.
 *
 * With `DAILY_POINTS_FENCE_ENABLED` unset the steps replay the files unedited;
 * with it set to `1` only the lease commands are new. The strings below are
 * written out, not imported, so the file runs on main as it does after the
 * move, where its only edit is the port's provider line.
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
/** A plain view over `conversions`: a read passes, a write is refused (166). */
const READ_ONLY_CONVERSIONS = 'daily_points_read_only_conversions';

/** Every collection the run reads or writes, emptied before each step. */
const SEEDED_COLLECTIONS = [
  'conversions',
  'points',
  'referralpayouts',
  'users',
  'feerates',
  'offers',
  'referralprogrammes',
  'walletadjustments',
  PAYOUT_RECORDS,
  LEASES,
] as const;

/** The commands recorded: the seeded collections, and the refusing view. */
const COMMAND_COLLECTIONS = [
  ...SEEDED_COLLECTIONS,
  READ_ONLY_CONVERSIONS,
] as const;

const PROGRAMME_ID = new Types.ObjectId('659001000000000000000001');
const FEE_RATE_ID = new Types.ObjectId('659002000000000000000001');
const OFFER_ID = new Types.ObjectId('659003000000000000000001');
const INVITER_ID = new Types.ObjectId('659004000000000000000001');
/** Invited by INVITER and eligible at sign-up: their purchases pay a bonus. */
const MEMBER_ID = new Types.ObjectId('659004000000000000000002');
const FROZEN_MEMBER_ID = new Types.ObjectId('659004000000000000000003');
/** Invited by nobody: their purchases settle the bonus as `no_referrer`. */
const LONE_MEMBER_ID = new Types.ObjectId('659004000000000000000004');

/** The purchase the ledger stand-in says the retired job already credited. */
const LEGACY_CREDITED_CONVERSION_ID = 9599;

/** RECORDED_NOW, written out: every Date in the run reads it. */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
/** The repaired window: 90 days of milliseconds before NOW, up to NOW. */
const REPAIR_CUTOFF = new Date(NOW.getTime() - 90 * DAY);
/** The `off` window's start: ten local days before NOW, in all three zones. */
const OFF_FROM = new Date('2026-11-05T05:00:00.000Z');
/** Bought inside both windows. */
const BOUGHT = new Date('2026-11-10T05:00:00.000Z');
/** Approved by the network inside the repaired window. */
const APPROVED = new Date('2026-11-12T05:00:00.000Z');

const purchaseId = (n: number): Types.ObjectId =>
  new Types.ObjectId(`659005${String(n).padStart(18, '0')}`);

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
      // The Point ledger is outside the move: its calls are recorded. It says
      // the retired job already credited one purchase, and no other.
      provide: PointService,
      useValue: {
        hasOtherPurchaseCredit: async (...args: unknown[]) => {
          pointCalls.record('hasOtherPurchaseCredit', ...args);
          return args[1] === LEGACY_CREDITED_CONVERSION_ID;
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
class DailyPointsRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const get = (route: string): RecordedRequest => ({
  method: 'GET',
  path: route,
});

/**
 * Each call of one Nest `Logger` level, an object argument as JSON: the held
 * purchase line is a structured object that `String()` would print as
 * `[object Object]`. The error level keeps only its first argument, never the
 * stack, and writes the error filter's arrow as `->`, so the files stay ASCII.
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
 * The inviter's bonus row is upserted, so the server mints its `_id`, from
 * its own clock: it differs on every run. Its payout record names it (#3114
 * S2b), so each command and record that names a minted id writes it as this.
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

/** `source`, with the ids `minted` finds in its output masked. */
function withMintedIdsMasked(
  source: EffectSource,
  minted: (output: unknown) => Iterable<unknown>,
): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () => {
      const output = JSON.parse(JSON.stringify(await source.end())) as unknown;
      const ids = new Set<string>();
      for (const id of minted(output)) {
        if (typeof id === 'string') ids.add(id);
      }
      return maskIds(output, ids);
    },
  };
}

/** The origin a payout record or a payout record command names. */
const originOids = (entries: unknown): unknown[] =>
  (
    entries as Array<{
      collection?: unknown;
      filter?: { origin_id?: { $oid?: unknown } };
      row?: { origin_id?: { $oid?: unknown } };
    }>
  ).map((entry) =>
    entry.row
      ? entry.row.origin_id?.$oid
      : entry.collection === PAYOUT_RECORDS
        ? entry.filter?.origin_id?.$oid
        : undefined,
  );

/** A copy of `row` without `keys`. */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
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

/** An approved purchase of `userId`'s, as ingested: not yet stamped payable. */
function purchase(n: number, userId: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: purchaseId(n),
    conversion_id: 9500 + n,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${9500 + n}`,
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
    ...extra,
  };
}

/** A purchase the network approved inside the repaired window, unstamped. */
const unstamped = (n: number, userId: Types.ObjectId, extra: Row = {}): Row =>
  purchase(n, userId, { lifecycle_occurred_at: APPROVED, ...extra });

/** A purchase stamped payable: ready at version 1, with its payout key. */
function ready(n: number, userId: Types.ObjectId, extra: Row = {}): Row {
  const base = purchase(n, userId);
  return {
    ...base,
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    legacy_point_payout_key: legacyPurchasePointKey(base),
    ...extra,
  };
}

type Fixture = {
  users?: Row[];
  conversions?: Row[];
};

type Step = {
  name: string;
  /** PURCHASE_PAYOUT_REPAIR for this run; unset when absent. */
  repair?: 'dry' | 'apply';
  /** PAYOUT_RECORD_DUAL_WRITE_ENABLED for this run; unset when absent. */
  payoutRecords?: '1';
  /** What the dollar rate answers for this run (THB 35 when absent). */
  rate?: Record<string, number>;
  /** Fields over the programme's seeded settings. */
  programme?: Row;
  fixture: Fixture;
  /** Something wrong with the store for this step; returns the undo. */
  fault?: (connection: Connection) => () => void;
};

/** The driver's answer to a write on a view: the stamp the server refuses. */
function readOnlyConversions(connection: Connection) {
  const schema = ConversionSchema.clone();
  schema.set('autoIndex', false);
  schema.set('autoCreate', false);
  return (
    connection.models.DailyPointsReadOnlyConversion ??
    connection.model(
      'DailyPointsReadOnlyConversion',
      schema,
      READ_ONLY_CONVERSIONS,
    )
  );
}

const STEPS: Step[] = [
  {
    name: '01-repair-dry-reports-what-it-would-make-payable-and-writes-nothing',
    repair: 'dry',
    fixture: {
      users: [invitedMember()],
      conversions: [
        unstamped(1, MEMBER_ID),
        unstamped(2, MEMBER_ID, { currency: 'USD', sale_amount: 10 }),
      ],
    },
  },
  {
    name: '02-repair-apply-stamps-each-purchase-then-pays-it-in-the-same-run',
    repair: 'apply',
    fixture: {
      users: [invitedMember()],
      conversions: [
        unstamped(1, MEMBER_ID),
        unstamped(2, MEMBER_ID, { currency: 'USD', sale_amount: 10 }),
      ],
    },
  },
  {
    name: '03-repair-refuses-each-row-the-writer-or-the-plan-would-refuse',
    repair: 'apply',
    fixture: {
      users: [invitedMember()],
      conversions: [
        unstamped(3, MEMBER_ID, { quest_synthetic_reward: true }),
        unstamped(4, MEMBER_ID, {
          legacy_point_reconciliation_status: 'quarantined',
        }),
        without(
          unstamped(5, MEMBER_ID),
          'conversion_id',
          'provider_conversion_id',
        ),
        unstamped(6, MEMBER_ID, {
          aff_sub1: `user_id:${INVITER_ID.toHexString()}`,
        }),
        without(unstamped(7, MEMBER_ID, { user_id: 'member-7' }), 'aff_sub1'),
        without(
          unstamped(8, MEMBER_ID, { aff_sub1: 'user_id:guest' }),
          'user_id',
        ),
        without(unstamped(9, MEMBER_ID), 'user_id', 'aff_sub1'),
        unstamped(10, MEMBER_ID, { currency: 'EUR' }),
        unstamped(11, MEMBER_ID, { legacy_point_amount: 12.5 }),
        unstamped(12, MEMBER_ID, { payout: Infinity }),
        unstamped(13, MEMBER_ID, {
          conversion_id: LEGACY_CREDITED_CONVERSION_ID,
        }),
        unstamped(14, MEMBER_ID),
      ],
    },
  },
  {
    name: '04-repair-read-fails-loudly-the-award-still-pays-and-the-run-fails-last',
    repair: 'apply',
    fixture: {
      users: [invitedMember()],
      conversions: [unstamped(15, MEMBER_ID), ready(16, MEMBER_ID)],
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
          JSON.stringify(filter?.legacy_point_reconciliation_status) ===
          JSON.stringify({ $ne: 'ready' })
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
    name: '05-repair-a-refused-stamp-leaves-the-later-candidates-stamped-and-the-run-fails-last',
    repair: 'apply',
    fixture: {
      users: [member(LONE_MEMBER_ID, 'lone')],
      conversions: [
        unstamped(17, LONE_MEMBER_ID),
        unstamped(18, LONE_MEMBER_ID),
        unstamped(19, LONE_MEMBER_ID),
      ],
    },
    fault: (connection) => {
      const conversions = connection.model(Conversion.name);
      const refusing = readOnlyConversions(connection);
      const updateOne = conversions.updateOne;
      const spy = jest
        .spyOn(conversions, 'updateOne')
        .mockImplementation(function (this: unknown, ...args: unknown[]) {
          const filter = args[0] as Row | undefined;
          const target =
            String(filter?._id) === purchaseId(17).toHexString()
              ? refusing
              : conversions;
          const write = target === refusing ? refusing.updateOne : updateOne;
          return (write as (...a: unknown[]) => unknown).apply(
            target,
            args,
          ) as never;
        });
      return () => spy.mockRestore();
    },
  },
  {
    name: '06-repaired-windows-take-each-branch-and-each-bound',
    repair: 'apply',
    fixture: {
      users: [member(LONE_MEMBER_ID, 'lone')],
      conversions: [
        // Approved inside the span: stamped, then paid.
        unstamped(20, LONE_MEMBER_ID),
        // No approval date, bought inside the span: stamped, then paid.
        without(unstamped(21, LONE_MEMBER_ID), 'lifecycle_occurred_at'),
        // A null approval date matches neither branch.
        unstamped(22, LONE_MEMBER_ID, { lifecycle_occurred_at: null }),
        // Approved at the cutoff (inclusive), and a millisecond before it.
        unstamped(23, LONE_MEMBER_ID, { lifecycle_occurred_at: REPAIR_CUTOFF }),
        unstamped(24, LONE_MEMBER_ID, {
          lifecycle_occurred_at: new Date(REPAIR_CUTOFF.getTime() - 1),
        }),
        // Approved at now (exclusive).
        unstamped(25, LONE_MEMBER_ID, { lifecycle_occurred_at: NOW }),
        // Bought a millisecond before now, and before the cutoff.
        without(
          unstamped(26, LONE_MEMBER_ID, {
            datetime_conversion: new Date(NOW.getTime() - 1),
          }),
          'lifecycle_occurred_at',
        ),
        without(
          unstamped(27, LONE_MEMBER_ID, {
            datetime_conversion: new Date(REPAIR_CUTOFF.getTime() - 1),
          }),
          'lifecycle_occurred_at',
        ),
        // Ready and held long before the window: found through the hold.
        ready(28, LONE_MEMBER_ID, {
          datetime_conversion: new Date('2026-07-20T05:00:00.000Z'),
          lifecycle_occurred_at: new Date('2026-08-01T05:00:00.000Z'),
          purchase_points_held_at: new Date('2026-08-02T05:00:00.000Z'),
          purchase_points_hold_reason: 'frozen',
        }),
      ],
    },
  },
  {
    name: '07-off-window-takes-the-ten-day-bound-and-a-held-purchase',
    fixture: {
      users: [member(LONE_MEMBER_ID, 'lone')],
      conversions: [
        ready(29, LONE_MEMBER_ID, { datetime_conversion: OFF_FROM }),
        ready(30, LONE_MEMBER_ID, {
          datetime_conversion: new Date(OFF_FROM.getTime() - 1),
        }),
        ready(31, LONE_MEMBER_ID, { datetime_conversion: NOW }),
        ready(32, LONE_MEMBER_ID, {
          datetime_conversion: new Date(NOW.getTime() - 1),
        }),
        // Approved inside the repaired window, bought before the `off` one.
        ready(33, LONE_MEMBER_ID, {
          datetime_conversion: new Date(OFF_FROM.getTime() - DAY),
          lifecycle_occurred_at: APPROVED,
        }),
        ready(34, LONE_MEMBER_ID, {
          datetime_conversion: new Date('2026-10-01T05:00:00.000Z'),
          purchase_points_held_at: new Date('2026-10-02T05:00:00.000Z'),
          purchase_points_hold_reason: 'frozen',
        }),
        // Named by the tag alone.
        without(ready(35, LONE_MEMBER_ID), 'user_id'),
      ],
    },
  },
  {
    name: '08-award-pays-and-skips-each-kind-with-no-dollar-rate',
    rate: {},
    fixture: {
      users: [invitedMember(), member(LONE_MEMBER_ID, 'lone')],
      conversions: [
        ready(36, MEMBER_ID),
        ready(37, LONE_MEMBER_ID, {
          conversion_id: LEGACY_CREDITED_CONVERSION_ID,
        }),
        ready(38, LONE_MEMBER_ID, { currency: 'USD', sale_amount: 10 }),
        ready(39, LONE_MEMBER_ID, {
          currency: 'USD',
          sale_amount: 10,
          legacy_point_amount: 350,
        }),
      ],
    },
  },
  {
    name: '09-award-holds-a-frozen-members-purchase-on-its-first-night',
    fixture: {
      users: [member(FROZEN_MEMBER_ID, 'frozen', { wallet_frozen: true })],
      conversions: [ready(40, FROZEN_MEMBER_ID)],
    },
  },
  {
    name: '10-award-a-purchase-held-the-night-before-writes-and-logs-nothing',
    fixture: {
      users: [member(FROZEN_MEMBER_ID, 'frozen', { wallet_frozen: true })],
      conversions: [
        ready(41, FROZEN_MEMBER_ID, {
          purchase_points_held_at: new Date('2026-11-14T05:00:00.000Z'),
          purchase_points_hold_reason: 'frozen',
        }),
      ],
    },
  },
  {
    name: '11-award-a-purchase-that-cannot-be-paid-fails-the-run-after-the-next-is-paid',
    fixture: {
      users: [member(LONE_MEMBER_ID, 'lone')],
      conversions: [
        ready(42, LONE_MEMBER_ID, {
          // The writer recomputes the key and refuses one that differs.
          legacy_point_payout_key: 'legacy:purchase:conversion:not-this-one',
        }),
        ready(43, LONE_MEMBER_ID),
      ],
    },
  },
  {
    name: '12-payout-record-dual-write-records-the-inviters-bonus',
    payoutRecords: '1',
    fixture: {
      users: [invitedMember()],
      conversions: [ready(44, MEMBER_ID)],
    },
  },
  {
    name: '13-paused-programme-pays-the-member-and-keeps-the-bonus-owed',
    programme: { referral_bonus_paused: true },
    fixture: {
      users: [invitedMember()],
      conversions: [ready(45, MEMBER_ID)],
    },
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
  'the daily points run, points half, recorded (#6403 Part 2b-1)',
  () => {
    const connRef = (): Connection => connection();
    const effects: Record<string, EffectSource> = {
      conversions: changedRowsIn(connRef, 'conversions', {
        omitInsertedId: true,
      }),
      referralpayouts: changedRowsIn(connRef, 'referralpayouts', {
        omitInsertedId: true,
      }),
      [PAYOUT_RECORDS]: withMintedIdsMasked(
        changedRowsIn(connRef, PAYOUT_RECORDS, { omitInsertedId: true }),
        originOids,
      ),
      referralprogrammes: changedRowsIn(connRef, 'referralprogrammes'),
      PointService: pointCalls.source,
      delegates: delegateCalls.source,
      logs: loggerLog('log'),
      warnings: loggerLog('warn'),
      errors: loggerLog('error'),
      commands: withMintedIdsMasked(
        mongoCommandLog(connRef, COMMAND_COLLECTIONS),
        originOids,
      ),
    };
    const { replay, connection, server } = useRecordedApp(
      'daily-points',
      baseMongoUri!,
      {
        modules: [DailyPointsRecordedModule],
        guards: [
          AuthAdminGuard,
          RolesGuard,
          FirebaseAuthGuard,
          RateLimitGuard,
          TermsAcceptanceGuard,
        ],
        user: RECORDED_HQ_ADMIN,
        env: {
          // The worker's settings: it owns the crons. Each step sets the repair.
          CRON_ENABLED: undefined,
          SCHEDULER_LOCK_ENABLED: undefined,
          [FENCE_SWITCH]: undefined,
          PURCHASE_PAYOUT_REPAIR: undefined,
          REFERRAL_BONUS_SETTLE_ENABLED: undefined,
          REFERRAL_BONUS_CLAWBACK_ENABLED: undefined,
          REFERRAL_V2_ENABLED: undefined,
          MAX_CAP_ENFORCE_FROM: undefined,
          UPSIZE_MAX_CAP_ENFORCE_FROM: undefined,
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
      objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 3, 2]);
      // The lease's unique key, as production holds it (stage-0-evidence.md).
      await connection().model(QuestProvisionalScoreLease.name).createIndexes();
      // The payout records' unique origin index, which the sync's apply step
      // builds in production; without it the dual write runs as off.
      await connection()
        .collection(PAYOUT_RECORDS)
        .createIndex(
          { origin_collection: 1, origin_id: 1 },
          { name: 'uniq_payout_record_origin', unique: true },
        );
      await connection().db!.createCollection(READ_ONLY_CONVERSIONS, {
        viewOn: 'conversions',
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
      objectId.index = 0;
    }

    /** Runs `body` with the step's switches, the fault and the rate set. */
    async function inStep<T>(step: Step, body: () => Promise<T>): Promise<T> {
      const saved = {
        PURCHASE_PAYOUT_REPAIR: process.env.PURCHASE_PAYOUT_REPAIR,
        PAYOUT_RECORD_DUAL_WRITE_ENABLED:
          process.env.PAYOUT_RECORD_DUAL_WRITE_ENABLED,
      };
      const set = (key: keyof typeof saved, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      };
      set('PURCHASE_PAYOUT_REPAIR', step.repair);
      set('PAYOUT_RECORD_DUAL_WRITE_ENABLED', step.payoutRecords);
      if (step.rate) {
        jest.mocked(rateCurrencyUSD).mockResolvedValueOnce(step.rate as never);
      }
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
            'daily-points',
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
