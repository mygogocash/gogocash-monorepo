import {
  Logger,
  type DynamicModule,
  type INestApplication,
} from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { LEASE_PORT_PROVIDER } from 'src/data-access/lease.mongo.adapter';
import { NotificationService } from 'src/notification/notification.service';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { legacyPurchasePointKey } from 'src/tasks/legacy-reward-identity';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { DAILY_POINTS_PORT_PROVIDER } from './daily-points.mongo.adapter';
import { REFERRAL_PROGRAMME_PORT_PROVIDER } from './referral-programme.mongo.adapter';
import { PointService } from './point.service';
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
 * #6403 Part 2b-2: the money of the cash half of the daily points run, on one
 * real replica set (Plan comment 6967996998, the forced races). Two callers
 * that both read before either writes give one outcome: two sweeps of one
 * owed bonus mint one bonus row and one payout row, and the later sweep
 * leaves both as the first minted them; two settle steps promote a bonus once
 * and tell its inviter once; and two clawbacks write one debit line and open
 * one take-back. The
 * spec runs on main's service, which reaches the helpers through its own
 * models, and after the move, where it reaches them through the daily points
 * port, unedited: both trees provide the port already (#6403 Part 2b-1).
 *
 * Two service trees, as two processes run them: each is its own Nest app with
 * its own connection and models, and nothing in memory joins them.
 * `DAILY_POINTS_FENCE_ENABLED` stays unset: with it on, the lease runs the two
 * trees one after the other, and a race would prove nothing about the guards
 * on the rows.
 *
 * Each race holds both runs after their reads, in a collaborator both call:
 * the sweep at the programme's settings, which the inviter's bonus reads
 * after the sweep read its owed row (armed on the driver's answer to that
 * read, since the run reads the settings before it too); the settle step at
 * its promotion's compare-and-set; the clawback at the write of its debit
 * line. The first tree starts at T1 and the second at T2, both reach their
 * hold, then the first finishes, then the second. The holds, not a delay,
 * order the trees. DAILY_POINTS_CASH_RACE_DELAY_MS (default 0) delays each
 * held call by that many ms, and DAILY_POINTS_CASH_RACE_REPEATS (default 1)
 * runs each race that many times, each from a fresh seed.
 */

jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return {
    ...actual,
    rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
  };
});

const FENCE_SWITCH = 'DAILY_POINTS_FENCE_ENABLED';
const BONUS_OFFER_NAME = 'referral_bonus_conversion';

/** How long a test waits for a signal before it calls the signal missing. */
const SIGNAL_MS = 5_000;
const INJECTED_DELAY_MS = Number(
  process.env.DAILY_POINTS_CASH_RACE_DELAY_MS ?? 0,
);
const RACE_RUNS = Array.from(
  {
    length: Math.max(
      1,
      Number(process.env.DAILY_POINTS_CASH_RACE_REPEATS ?? 1),
    ),
  },
  (_, index) => index + 1,
);
const injectedDelay = (): Promise<void> =>
  INJECTED_DELAY_MS > 0
    ? new Promise((done) => setTimeout(done, INJECTED_DELAY_MS))
    : Promise.resolve();

const FEE_RATE_ID = new Types.ObjectId('65c001000000000000000001');
const PROGRAMME_ID = new Types.ObjectId('65c002000000000000000001');
const OFFER_ID = new Types.ObjectId('65c003000000000000000001');
const INVITER_ID = new Types.ObjectId('65c004000000000000000001');
/** Invited by INVITER and eligible at sign-up. */
const MEMBER_ID = new Types.ObjectId('65c004000000000000000002');
const OWED_ID = new Types.ObjectId('65c005000000000000000001');
const FRIEND_ORDER_ID = new Types.ObjectId('65c005000000000000000002');
const BONUS_ID = new Types.ObjectId('65c006000000000000000001');
const PAYOUT_ROW_ID = new Types.ObjectId('65c007000000000000000001');

/** After the partner-paid cut-over (28 Oct 2026): a bonus minted now is pending. */
const T1 = new Date('2026-11-15T05:00:00.000Z');
const T2 = new Date('2026-11-15T06:00:00.000Z');

type TreeName = 'worker' | 'api';
type Row = Record<string, unknown>;
type HoldAt = 'settings' | 'promotion' | 'line';

type Gate = {
  arrived: Promise<void>;
  arrive: () => void;
  opened: Promise<void>;
  open: () => void;
};

/** One tree's state, cleared before each race. */
type TreeState = {
  name: TreeName;
  /** Where the next run waits, once; unset, it waits nowhere. */
  holdAt?: HoldAt;
  /** Set when the sweep's read was answered: the next settings read waits. */
  sweepRead: boolean;
  gate?: Gate;
  /** The notices and analytics events the tree sent. */
  sent: string[];
};

type Tree = TreeState & {
  app: INestApplication;
  connection: Connection;
  points: TasksService;
};

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function gate(): Gate {
  const arrived = deferred();
  const opened = deferred();
  return {
    arrived: arrived.promise,
    arrive: arrived.resolve,
    opened: opened.promise,
    open: opened.resolve,
  };
}

/** `promise`, or a rejection naming what never came after `ms`. */
function within<T>(promise: Promise<T>, what: string, ms = SIGNAL_MS) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`No signal after ${ms} ms: ${what}`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Only `Date` is faked, at `at`: the driver's timers run as usual. */
function fakeDateAt(at: Date): void {
  jest.useFakeTimers({
    now: at,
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
}

class WorkerTreeModule {}
class ApiTreeModule {}

/** One tree: the run, its settings, its notices and the lease it would hold. */
function treeModule(name: TreeName, sent: string[]): DynamicModule {
  return {
    module: name === 'worker' ? WorkerTreeModule : ApiTreeModule,
    imports: [
      MongooseModule.forFeature([
        { name: Conversion.name, schema: ConversionSchema },
        { name: Point.name, schema: PointSchema },
        { name: User.name, schema: UserSchema },
        { name: FeeRate.name, schema: FeeRateSchema },
        { name: ReferralPayout.name, schema: ReferralPayoutSchema },
        { name: Offer.name, schema: OfferSchema },
        { name: ReferralProgramme.name, schema: ReferralProgrammeSchema },
        { name: WalletAdjustment.name, schema: WalletAdjustmentSchema },
        {
          name: QuestProvisionalScoreLease.name,
          schema: QuestProvisionalScoreLeaseSchema,
        },
      ]),
    ],
    providers: [
      TasksService,
      ReferralProgrammeService,
      REFERRAL_PROGRAMME_PORT_PROVIDER,
      LEASE_PORT_PROVIDER,
      DAILY_POINTS_PORT_PROVIDER,
      {
        // No purchase is ready in these races, so the ledger is never asked.
        provide: PointService,
        useValue: {
          hasOtherPurchaseCredit: async () => {
            throw new Error('the ledger is not part of these races');
          },
          addPointsToUser: async () => {
            throw new Error('the ledger is not part of these races');
          },
        },
      },
      {
        provide: NotificationService,
        useValue: {
          dispatch: async (input: { event?: unknown }) => {
            sent.push(`notice:${String(input?.event)}`);
            return { status: 'sent' };
          },
        },
      },
      {
        provide: AnalyticsService,
        useValue: {
          capture: async (event: unknown) => {
            sent.push(`analytics:${String(event)}`);
          },
        },
      },
    ],
  };
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Waits at the tree's gate, once, when it is armed for `at`. */
async function holdIfArmed(state: TreeState, at: HoldAt): Promise<void> {
  if (state.holdAt !== at || !state.gate) return;
  if (at === 'settings' && !state.sweepRead) return;
  const held = state.gate;
  state.holdAt = undefined;
  await injectedDelay();
  held.arrive();
  await held.opened;
}

async function bootTree(uri: string, name: TreeName): Promise<Tree> {
  const state: TreeState = { name, sweepRead: false, sent: [] };
  const app = (
    await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(uri, {
          retryAttempts: 0,
          monitorCommands: true,
        }),
        treeModule(name, state.sent),
      ],
    }).compile()
  ).createNestApplication({ logger: false });
  await app.init();
  const connection = app.get<Connection>(getConnectionToken());

  // The sweep's read: once the driver answers it, the run has read its owed
  // rows, and the next settings read is the inviter's bonus.
  const sweepReads = new Set<number>();
  const client = connection.getClient();
  client.on('commandStarted', (event) => {
    const command = event.command as Row;
    const filter = command.filter as Row | undefined;
    if (
      event.commandName === 'find' &&
      command.find === 'conversions' &&
      JSON.stringify(filter?.referral_bonus_dispatch_status) ===
        JSON.stringify({ $in: ['pending', 'failed'] })
    ) {
      sweepReads.add(event.requestId);
    }
  });
  client.on('commandSucceeded', (event) => {
    if (sweepReads.delete(event.requestId)) state.sweepRead = true;
  });

  // The settings read, held for the sweep's race.
  const programme = app.get(ReferralProgrammeService);
  const settings = programme.rewardSettings.bind(programme);
  programme.rewardSettings = (async () => {
    await holdIfArmed(state, 'settings');
    return settings();
  }) as typeof programme.rewardSettings;

  // The settle step's promotion, held at its compare-and-set. It is told by
  // its update (approved, with the settle time), not by its `pending`
  // predicate, so the race still holds with that guard dropped.
  const conversions = connection.model(Conversion.name) as Model<Conversion>;
  const updateOne = conversions.updateOne;
  conversions.updateOne = function (this: unknown, ...args: unknown[]) {
    const filter = args[0] as Row | undefined;
    const update = args[1] as { $set?: Row } | undefined;
    const run = () =>
      (updateOne as (...a: unknown[]) => unknown).apply(conversions, args);
    if (
      filter?._id !== undefined &&
      update?.$set?.conversion_status === 'approved' &&
      update.$set.referral_bonus_settled_at !== undefined
    ) {
      return holdIfArmed(state, 'promotion').then(run) as never;
    }
    return run() as never;
  } as typeof conversions.updateOne;

  // The clawback's debit line, held before it is written.
  const lines = connection.model(
    WalletAdjustment.name,
  ) as Model<WalletAdjustment>;
  const create = lines.create;
  lines.create = function (this: unknown, ...args: unknown[]) {
    return holdIfArmed(state, 'line').then(() =>
      (create as (...a: unknown[]) => unknown).apply(lines, args),
    ) as never;
  } as typeof lines.create;

  return Object.assign(state, {
    app,
    connection,
    points: app.get(TasksService),
  });
}

/** The friend's order: approved, paid by the partner unless `extra` says. */
function friendOrder(extra: Row = {}): Row {
  const base: Row = {
    _id: FRIEND_ORDER_ID,
    conversion_id: 9711,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: 'friend-9711',
    offer_id: 101,
    merchant_id: 501,
    offer_name: 'Shop Alpha',
    user_id: MEMBER_ID,
    aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
    conversion_status: 'approved',
    partner_status: 'paid',
    partner_paid_at: new Date('2026-11-05T03:00:00.000Z'),
    currency: 'THB',
    sale_amount: 700,
    payout: 100,
    datetime_conversion: new Date('2026-10-20T03:00:00.000Z'),
  };
  return {
    ...base,
    legacy_point_payout_key: legacyPurchasePointKey(base),
    ...extra,
  };
}

const BONUS_KEY = `referral:bonus:v1:source:${String(friendOrder().legacy_point_payout_key)}`;

/** The inviter's bonus for the friend's order: pending unless `extra` says. */
function bonus(extra: Row = {}): Row {
  return {
    _id: BONUS_ID,
    conversion_id: -9711,
    source: 'involve',
    offer_name: BONUS_OFFER_NAME,
    user_id: INVITER_ID,
    aff_sub1: `user_id:${INVITER_ID.toHexString()}`,
    conversion_status: 'pending',
    payout: 10.5,
    currency: 'THB',
    datetime_conversion: new Date('2026-11-01T03:00:00.000Z'),
    referral_bonus_payout_key: BONUS_KEY,
    referral_bonus_source_conversion_id: 9711,
    ...extra,
  };
}

/** The bonus's payout row: one slot in the friend's ten. */
const payoutRow = (): Row => ({
  _id: PAYOUT_ROW_ID,
  referrer_id: INVITER_ID,
  referee_id: MEMBER_ID,
  source_conversion_id: 9711,
  source_payout_key: String(friendOrder().legacy_point_payout_key),
  source_amount: 100,
  percent: 15,
  bonus_amount: 10.5,
  idempotency_key: BONUS_KEY,
  createdAt: new Date('2026-11-01T03:00:00.000Z'),
});

/** A purchase of MEMBER's whose points were paid and whose bonus is owed. */
function owedPurchase(): Row {
  const base: Row = {
    _id: OWED_ID,
    conversion_id: 9701,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: 'prov-9701',
    offer_id: 101,
    merchant_id: 501,
    offer_name: 'Shop Alpha',
    user_id: MEMBER_ID,
    aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 300,
    payout: 40,
    datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
  };
  return {
    ...base,
    add_point: true,
    legacy_point_reconciliation_status: 'completed',
    legacy_point_reconciliation_version: 1,
    legacy_point_payout_key: legacyPurchasePointKey(base),
    legacy_point_amount: 300,
    legacy_point_completed_at: new Date('2026-11-13T05:00:00.000Z'),
    referral_bonus_dispatch_status: 'pending',
    referral_bonus_dispatch_attempts: 0,
  };
}

describeLocalMongo(
  'the daily points run, cash half: two callers at once (#6403 Part 2b-2)',
  () => {
    let worker: Tree;
    let api: Tree;
    const savedEnv = new Map<string, string | undefined>();
    const logs = { log: [] as string[], error: [] as string[] };
    let logSpies: jest.SpyInstance[] = [];

    const ENV_KEYS = [
      FENCE_SWITCH,
      'CRON_ENABLED',
      'SCHEDULER_LOCK_ENABLED',
      'PURCHASE_PAYOUT_REPAIR',
      'REFERRAL_BONUS_SETTLE_ENABLED',
      'REFERRAL_BONUS_CLAWBACK_ENABLED',
      'REFERRAL_V2_ENABLED',
      'MAX_CAP_ENFORCE_FROM',
      'UPSIZE_MAX_CAP_ENFORCE_FROM',
      'CASHBACK_LOCK_ENABLED',
      'PAYOUT_RECORD_DUAL_WRITE_ENABLED',
    ];

    beforeAll(async () => {
      for (const key of ENV_KEYS) {
        savedEnv.set(key, process.env[key]);
        delete process.env[key];
      }
      const uri = localMongoDatabaseUri(
        baseMongoUri!,
        `daily_points_cash_money_${process.pid}_${Date.now()}`,
      );
      worker = await bootTree(uri, 'worker');
      api = await bootTree(uri, 'api');
      // The unique keys the money rows rely on, as production holds them.
      for (const model of [
        Conversion.name,
        ReferralPayout.name,
        WalletAdjustment.name,
      ]) {
        await worker.connection.model(model).createIndexes();
      }
    }, 60_000);

    afterAll(async () => {
      await worker?.connection.dropDatabase();
      await api?.app.close();
      await worker?.app.close();
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }, 60_000);

    beforeEach(() => {
      for (const key of ENV_KEYS) delete process.env[key];
      logs.log = [];
      logs.error = [];
      logSpies = [
        ...(['log', 'error'] as const).map((level) =>
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((...args: unknown[]) => {
              logs[level].push(String(args[0]));
            }),
        ),
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined),
      ];
    });

    afterEach(() => {
      // A run a failed test left held is let go, so it cannot outlive it.
      for (const tree of [worker, api]) {
        tree.holdAt = undefined;
        tree.gate?.open();
      }
      for (const spy of logSpies) spy.mockRestore();
      logSpies = [];
      jest.useRealTimers();
    });

    /** A fresh seed: the settings, the inviter, the member and these rows. */
    async function reset(conversions: Row[], payouts: Row[]): Promise<void> {
      const db = worker.connection;
      for (const name of [
        'conversions',
        'points',
        'referralpayouts',
        'users',
        'feerates',
        'offers',
        'referralprogrammes',
        'walletadjustments',
      ]) {
        await db.collection(name).deleteMany({});
      }
      await db.collection('feerates').insertOne({
        _id: FEE_RATE_ID,
        system: 30,
        max_cap: 500,
        referral_bonus_percent: 15,
      });
      await db.collection('referralprogrammes').insertOne({
        _id: PROGRAMME_ID,
        inviter_reward_percent: 12,
        inviter_max_cap: 1,
      });
      await db.collection('offers').insertOne({
        _id: OFFER_ID,
        offer_id: 101,
        merchant_id: 501,
        offer_name: 'Shop Alpha',
        source: 'involve',
        status: 'approved',
        max_cap: 500,
      });
      await db.collection('users').insertMany([
        {
          _id: INVITER_ID,
          id_firebase: 'fb-inviter',
          username: 'inviter',
          email: 'inviter@gogocash.test',
          country: 'TH',
          market: 'TH',
        },
        {
          _id: MEMBER_ID,
          id_firebase: 'fb-member',
          username: 'member',
          email: 'member@gogocash.test',
          country: 'TH',
          market: 'TH',
          wallet_frozen: false,
          disabled: false,
          referred_by: INVITER_ID.toHexString(),
          referral_bonus_eligible: true,
        },
      ]);
      if (conversions.length) {
        await db
          .collection('conversions')
          .insertMany(conversions.map((row) => ({ ...row })));
      }
      if (payouts.length) {
        await db
          .collection('referralpayouts')
          .insertMany(payouts.map((row) => ({ ...row })));
      }
      for (const tree of [worker, api]) {
        tree.holdAt = undefined;
        tree.sweepRead = false;
        tree.gate = undefined;
        tree.sent.length = 0;
      }
    }

    const rowOf = (id: Types.ObjectId) =>
      worker.connection
        .collection('conversions')
        .findOne({ _id: id }) as Promise<Row | null>;
    const count = (collection: string, filter: Row = {}) =>
      worker.connection.collection(collection).countDocuments(filter);

    /**
     * Both runs read before either writes: the worker starts at T1 and the
     * API at T2, each is held at `at`, then the worker finishes, `between`
     * runs, and then the API finishes. Each run's outcome is what its
     * `handleCron` settled to.
     */
    async function race(
      at: HoldAt,
      between: () => Promise<void> = async () => undefined,
    ): Promise<[unknown, unknown]> {
      for (const tree of [worker, api]) {
        tree.holdAt = at;
        tree.gate = gate();
      }
      fakeDateAt(T1);
      const first = Promise.resolve(worker.points.handleCron('manual')).then(
        () => 'resolved',
        (error: unknown) => error,
      );
      await within(worker.gate!.arrived, `the worker at its ${at} hold`);
      jest.setSystemTime(T2);
      const second = Promise.resolve(api.points.handleCron('manual')).then(
        () => 'resolved',
        (error: unknown) => error,
      );
      await within(api.gate!.arrived, `the API at its ${at} hold`);
      worker.gate!.open();
      const firstOutcome = await within(first, 'the worker to finish');
      await between();
      api.gate!.open();
      const secondOutcome = await within(second, 'the API to finish');
      return [firstOutcome, secondOutcome];
    }

    it.each(RACE_RUNS)(
      'two sweeps of one owed bonus mint one bonus row and one payout row, and the later one records the outcome (run %i)',
      async () => {
        // The API's settings: no repair, settle or clawback; the sweep runs.
        process.env.CRON_ENABLED = 'false';
        await reset([owedPurchase()], []);
        const minted = () =>
          Promise.all([
            worker.connection
              .collection('conversions')
              .findOne({ offer_name: BONUS_OFFER_NAME }),
            worker.connection.collection('referralpayouts').findOne({}),
          ]);
        /** A row without the update stamp Mongoose adds to every update. */
        const unstamped = (row: Row | null) => {
          const copy = { ...(row ?? {}) };
          delete copy.updatedAt;
          return copy;
        };
        let first: Array<Row | null> = [];

        const outcomes = await race('settings', async () => {
          first = await minted();
        });

        expect(outcomes).toEqual(['resolved', 'resolved']);
        expect(
          await count('conversions', { offer_name: BONUS_OFFER_NAME }),
        ).toBe(1);
        expect(await count('referralpayouts')).toBe(1);
        // The first sweep minted both rows, at T1; the later one, reading
        // the same owed row, wrote nothing over them.
        expect(first[0]).toMatchObject({ datetime_conversion: T1 });
        const [bonusRow, payoutRow] = await minted();
        expect(unstamped(bonusRow)).toEqual(unstamped(first[0]));
        expect(unstamped(payoutRow)).toEqual(unstamped(first[1]));
        // Left as it is (#6403 Plan step 2b, question 2): the record has no
        // guard, so the later sweep's write stands, with its own time.
        expect(await rowOf(OWED_ID)).toMatchObject({
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_attempts: 0,
          referral_bonus_dispatch_settled_at: T2,
        });
        expect(logs.error).toEqual([]);
      },
    );

    it.each(RACE_RUNS)(
      'two settle steps promote a pending bonus once, tell its inviter once, and the later one counts it lost (run %i)',
      async () => {
        process.env.REFERRAL_BONUS_SETTLE_ENABLED = '1';
        await reset([friendOrder(), bonus()], [payoutRow()]);

        const outcomes = await race('promotion');

        expect(outcomes).toEqual(['resolved', 'resolved']);
        expect(await rowOf(BONUS_ID)).toMatchObject({
          conversion_status: 'approved',
          referral_bonus_settled_at: T1,
        });
        expect(
          await worker.connection
            .collection('referralpayouts')
            .findOne({ _id: PAYOUT_ROW_ID }),
        ).toMatchObject({ paid_at: T1 });
        expect([...worker.sent, ...api.sent].sort()).toEqual([
          'analytics:referral_signup_attributed',
          'notice:referral.bonus_credited',
        ]);
        expect(
          logs.log.filter((line) =>
            line.startsWith('Referral bonus settle (apply):'),
          ),
        ).toEqual([
          expect.stringMatching(/ promoted=1 .*\blost=0 .*\bfailed=0 /),
          expect.stringMatching(/ promoted=0 .*\blost=1 .*\bfailed=0 /),
        ]);
        expect(logs.error).toEqual([]);
      },
    );

    it.each(RACE_RUNS)(
      'two clawbacks of one paid bonus write one debit line, open one take-back and tell the inviter once (run %i)',
      async () => {
        process.env.REFERRAL_BONUS_CLAWBACK_ENABLED = '1';
        await reset(
          [
            friendOrder({
              conversion_status: 'rejected',
              partner_status: 'rejected',
              partner_paid_at: null,
            }),
            bonus({
              conversion_status: 'approved',
              datetime_conversion: new Date('2026-10-22T03:00:00.000Z'),
            }),
          ],
          [payoutRow()],
        );

        const outcomes = await race('line');

        expect(outcomes).toEqual(['resolved', 'resolved']);
        expect(await count('walletadjustments')).toBe(1);
        expect(
          await worker.connection.collection('walletadjustments').findOne({}),
        ).toMatchObject({
          type: 'debit',
          amount: 10.5,
          idempotency_key: `referral-bonus-reversal:${BONUS_ID.toHexString()}:1:take_back`,
        });
        expect(await rowOf(BONUS_ID)).toMatchObject({
          conversion_status: 'approved',
          referral_bonus_reversal_count: 1,
          referral_bonus_reversal_open_at: T1,
          referral_bonus_reversal_final_at: T1,
        });
        expect(
          await worker.connection
            .collection('referralpayouts')
            .findOne({ _id: PAYOUT_ROW_ID }),
        ).toMatchObject({ voided_at: T1 });
        expect([...worker.sent, ...api.sent]).toEqual([
          'notice:referral.bonus_taken_back',
        ]);
        expect(
          logs.log.filter((line) =>
            line.startsWith('Referral bonus clawback (apply):'),
          ),
        ).toEqual([
          expect.stringMatching(/ took_back=1 .*\blost=0 failed=0 /),
          expect.stringMatching(/ took_back=0 .*\blost=1 failed=0 /),
        ]);
        expect(logs.error).toEqual([]);
      },
    );
  },
);
