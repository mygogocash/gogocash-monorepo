import {
  Logger,
  type DynamicModule,
  type INestApplication,
} from '@nestjs/common';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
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
import { MongoPointLedgerReadAdapter } from './point-ledger-read.mongo.adapter';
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
 * #6403 Part 2b-1: the money of the points half of the daily points run, on
 * one real replica set (Plan comment 6967996998, races 1 and 2, and the
 * refused writes). It runs on main's service and, after the move, with one
 * provider line added.
 *
 * Two service trees, as two processes run them: each is its own Nest app with
 * its own connection and models, and nothing in memory joins them. Each takes
 * the real `PointService`, built in its module over that tree's Point model
 * (`addPointsToUser` and `hasOtherPurchaseCredit` read and write only it), so
 * the ledger's own idempotency key is what keeps one credit per purchase.
 *
 * `DAILY_POINTS_FENCE_ENABLED` stays unset: with it on, the lease runs the two
 * trees one after the other, and a race would prove nothing about the guards
 * on the rows.
 *
 * Each race holds a run after its reads, in a collaborator it calls: race 1
 * holds both trees at the ledger's credit, after each has read the purchase,
 * checked the member and frozen the amount; race 2 holds the payout repair at
 * the ledger's credit check, after it read the candidate and before it stamps
 * it. The holds, not a delay, order the trees. DAILY_POINTS_RACE_DELAY_MS
 * (default 0) delays each held call by that many ms, and
 * DAILY_POINTS_RACE_REPEATS (default 1) runs each race that many times, each
 * from a fresh database, so the races can be repeated 40 times at 0, 2 and
 * 5 ms in one run.
 *
 * The refused writes point one write of one purchase at a plain view over
 * `conversions`, which refuses every write (code 166): the stamp, and each
 * write of the purchase writer.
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
const READ_ONLY_CONVERSIONS = 'daily_points_money_read_only';
const REFERRAL_BONUS_OFFER_NAME = 'referral_bonus_conversion';

/** How long a test waits for a signal before it calls the signal missing. */
const SIGNAL_MS = 5_000;
const INJECTED_DELAY_MS = Number(process.env.DAILY_POINTS_RACE_DELAY_MS ?? 0);
const RACE_RUNS = Array.from(
  { length: Math.max(1, Number(process.env.DAILY_POINTS_RACE_REPEATS ?? 1)) },
  (_, index) => index + 1,
);
const injectedDelay = (): Promise<void> =>
  INJECTED_DELAY_MS > 0
    ? new Promise((done) => setTimeout(done, INJECTED_DELAY_MS))
    : Promise.resolve();

const FEE_RATE_ID = new Types.ObjectId('65a001000000000000000001');
const PROGRAMME_ID = new Types.ObjectId('65a002000000000000000001');
const OFFER_ID = new Types.ObjectId('65a003000000000000000001');
const INVITER_ID = new Types.ObjectId('65a004000000000000000001');
/** Invited by INVITER and eligible at sign-up. */
const MEMBER_ID = new Types.ObjectId('65a004000000000000000002');
const FROZEN_MEMBER_ID = new Types.ObjectId('65a004000000000000000003');
const purchaseId = (n: number): Types.ObjectId =>
  new Types.ObjectId(`65a005${String(n).padStart(18, '0')}`);

const T1 = new Date('2026-11-15T05:00:00.000Z');
const T2 = new Date('2026-11-15T06:00:00.000Z');
const BOUGHT = new Date('2026-11-12T05:00:00.000Z');

type TreeName = 'worker' | 'api';
type Row = Record<string, unknown>;

type Seen = {
  name: string;
  collection: unknown;
  command: Row;
  reply?: Row;
};

/** One tree's state, built at boot and cleared before each test. */
type TreeState = {
  name: TreeName;
  /** Every driver command the tree sent since the test began, with its reply. */
  commands: Seen[];
  /** Waits in the next credit (`addPointsToUser`), then clears itself. */
  holdCredit?: () => Promise<void>;
  /** Waits in the next credit check (`hasOtherPurchaseCredit`), then clears itself. */
  holdCheck?: () => Promise<void>;
};

type Tree = TreeState & {
  app: INestApplication;
  connection: Connection;
  points: TasksService;
  ledger: PointService;
};

function deferred<T = void>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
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

/**
 * One tree: the run, its settings, the real ledger and the lease the run
 * holds when its switch is on.
 */
function treeModule(name: TreeName): DynamicModule {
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
        // The real ledger: its two methods read and write only the Point
        // model; nothing else it holds is reached.
        provide: PointService,
        inject: [getModelToken(Point.name)],
        useFactory: (pointModel: Model<Point>) =>
          new PointService(
            {} as never,
            pointModel,
            {} as never,
            {} as never,
            { capture: async () => undefined } as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            new MongoPointLedgerReadAdapter(
              {} as never,
              pointModel,
              {} as never,
              {} as never,
              {} as never,
            ),
            undefined,
          ),
      },
      {
        provide: NotificationService,
        useValue: { dispatch: async () => ({ status: 'sent' }) },
      },
      {
        provide: AnalyticsService,
        useValue: { capture: async () => undefined },
      },
    ],
  };
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

async function bootTree(uri: string, name: TreeName): Promise<Tree> {
  const state: TreeState = { name, commands: [] };
  const app = (
    await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(uri, {
          retryAttempts: 0,
          monitorCommands: true,
        }),
        treeModule(name),
      ],
    }).compile()
  ).createNestApplication({ logger: false });
  await app.init();
  const connection = app.get<Connection>(getConnectionToken());

  // Every command, and the driver's answer to each.
  const started = new Map<number, Seen>();
  const client = connection.getClient();
  client.on('commandStarted', (event) => {
    const seen: Seen = {
      name: event.commandName,
      collection: (event.command as Row)[event.commandName],
      command: event.command as Row,
    };
    started.set(event.requestId, seen);
    state.commands.push(seen);
  });
  client.on('commandSucceeded', (event) => {
    const seen = started.get(event.requestId);
    started.delete(event.requestId);
    if (seen) seen.reply = event.reply as Row;
  });
  client.on('commandFailed', (event) => started.delete(event.requestId));

  // The ledger's two calls wait for the test's hold, once each.
  const ledger = app.get(PointService);
  const credit = ledger.addPointsToUser.bind(ledger);
  ledger.addPointsToUser = (async (...args: Parameters<typeof credit>) => {
    const hold = state.holdCredit;
    state.holdCredit = undefined;
    if (hold) {
      await injectedDelay();
      await hold();
    }
    return credit(...args);
  }) as typeof ledger.addPointsToUser;
  const check = ledger.hasOtherPurchaseCredit.bind(ledger);
  ledger.hasOtherPurchaseCredit = (async (
    ...args: Parameters<typeof check>
  ) => {
    const hold = state.holdCheck;
    state.holdCheck = undefined;
    if (hold) {
      await injectedDelay();
      await hold();
    }
    return check(...args);
  }) as typeof ledger.hasOtherPurchaseCredit;

  return Object.assign(state, {
    app,
    connection,
    points: app.get(TasksService),
    ledger,
  });
}

/** A ready purchase, bought three days before T1, its amount not yet frozen. */
function readyPurchase(n: number, userId: Types.ObjectId, extra: Row = {}) {
  const base = {
    _id: purchaseId(n),
    conversion_id: 9600 + n,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${9600 + n}`,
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
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
  };
  return {
    ...base,
    legacy_point_payout_key: legacyPurchasePointKey(base),
    ...extra,
  };
}

/** An approved purchase the repair would stamp: approved by the network at BOUGHT. */
function unstampedPurchase(n: number, userId: Types.ObjectId) {
  const row: Row = {
    ...readyPurchase(n, userId),
    lifecycle_occurred_at: BOUGHT,
  };
  delete row.legacy_point_reconciliation_status;
  delete row.legacy_point_reconciliation_version;
  delete row.legacy_point_payout_key;
  return row;
}

describeLocalMongo(
  'the daily points run, points half: races and refused writes (#6403 Part 2b-1)',
  () => {
    let worker: Tree;
    let api: Tree;
    const savedEnv = new Map<string, string | undefined>();
    const logs = {
      log: [] as unknown[][],
      warn: [] as unknown[][],
      error: [] as unknown[][],
    };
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
      'PAYOUT_RECORD_DUAL_WRITE_ENABLED',
    ];

    beforeAll(async () => {
      for (const key of ENV_KEYS) {
        savedEnv.set(key, process.env[key]);
        delete process.env[key];
      }
      const uri = localMongoDatabaseUri(
        baseMongoUri!,
        `daily_points_money_${process.pid}_${Date.now()}`,
      );
      worker = await bootTree(uri, 'worker');
      api = await bootTree(uri, 'api');
      // The unique keys the money rows rely on, as production holds them.
      for (const model of [Conversion.name, Point.name, ReferralPayout.name]) {
        await worker.connection.model(model).createIndexes();
      }
      await worker.connection.db!.createCollection(READ_ONLY_CONVERSIONS, {
        viewOn: 'conversions',
        pipeline: [],
      });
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
      logs.warn = [];
      logs.error = [];
      logSpies = (['log', 'warn', 'error'] as const).map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((...args: unknown[]) => {
            logs[level].push(args);
          }),
      );
    });

    afterEach(() => {
      for (const spy of logSpies) spy.mockRestore();
      logSpies = [];
      jest.useRealTimers();
    });

    /** A fresh database: the shared seed, these members and these purchases. */
    async function reset(
      conversions: Row[],
      members: Row[] = [],
    ): Promise<void> {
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
        ...members,
      ]);
      if (conversions.length) {
        await db
          .collection('conversions')
          .insertMany(conversions.map((row) => ({ ...row })));
      }
      for (const tree of [worker, api]) {
        tree.commands.length = 0;
        tree.holdCredit = undefined;
        tree.holdCheck = undefined;
      }
    }

    const row = (id: Types.ObjectId) =>
      worker.connection
        .collection('conversions')
        .findOne({ _id: id }) as Promise<Row | null>;
    const count = (collection: string, filter: Row = {}) =>
      worker.connection.collection(collection).countDocuments(filter);
    const logLines = (level: 'log' | 'warn' | 'error') =>
      logs[level].map((args) => String(args[0]));

    /**
     * A hold the test opens: `arrived` resolves when the run is in it, and
     * `open()` lets the run go on.
     */
    function hold() {
      const arrived = deferred();
      const gate = deferred();
      return {
        arrived: arrived.promise,
        open: () => gate.resolve(),
        wait: async () => {
          arrived.resolve();
          await gate.promise;
        },
      };
    }

    describe('race 1: two award runs held at the ledger', () => {
      it.each(RACE_RUNS)(
        'credit once, write one bonus row and one payout row, keep the first completion, and the second run reads the winner and goes on (run %i)',
        async () => {
          // The API's settings: no repair, settle or clawback, only the award.
          process.env.CRON_ENABLED = 'false';
          await reset([readyPurchase(1, MEMBER_ID)]);
          const key = String(
            readyPurchase(1, MEMBER_ID).legacy_point_payout_key,
          );
          fakeDateAt(T1);
          const atWorker = hold();
          const atApi = hold();
          worker.holdCredit = atWorker.wait;
          api.holdCredit = atApi.wait;

          // Both runs read the purchase, check the member and freeze its amount
          // before either credits it.
          const workerRun = worker.points.handleCron();
          const apiRun = api.points.handleCron();
          await within(
            Promise.all([atWorker.arrived, atApi.arrived]),
            'both runs at the ledger',
          );
          atWorker.open();
          await workerRun;
          jest.setSystemTime(T2);
          atApi.open();
          await apiRun;

          expect(await count('points', { idempotency_key: key })).toBe(1);
          expect(await row(purchaseId(1))).toMatchObject({
            add_point: true,
            legacy_point_reconciliation_status: 'completed',
            legacy_point_amount: 300,
            legacy_point_completed_at: T1,
            referral_bonus_dispatch_status: 'settled',
            referral_bonus_dispatch_outcome: 'paid',
          });
          expect(
            await count('conversions', {
              offer_name: REFERRAL_BONUS_OFFER_NAME,
            }),
          ).toBe(1);
          expect(await count('referralpayouts')).toBe(1);

          // The API's completion matched nothing; it then read the winner, and
          // paid its own tally without a failure.
          const apiCompletions = api.commands.filter(
            (seen) =>
              seen.name === 'update' &&
              seen.collection === 'conversions' &&
              (
                (seen.command.updates as Array<{ u?: { $set?: Row } }>)[0]?.u
                  ?.$set ?? {}
              ).add_point === true,
          );
          expect(apiCompletions).toHaveLength(1);
          expect(apiCompletions[0].reply).toMatchObject({ n: 0, nModified: 0 });
          const afterCompletion = api.commands.slice(
            api.commands.indexOf(apiCompletions[0]) + 1,
          );
          const winnerRead = afterCompletion[0];
          expect([
            winnerRead?.name,
            winnerRead?.collection,
            Object.keys((winnerRead?.command.filter ?? {}) as Row),
            String((winnerRead?.command.filter as Row | undefined)?._id),
            winnerRead?.command.limit,
          ]).toEqual([
            'find',
            'conversions',
            ['_id'],
            purchaseId(1).toHexString(),
            1,
          ]);
          expect(
            logLines('log').filter((line) =>
              line.startsWith('Purchase payout award:'),
            ),
          ).toEqual([
            'Purchase payout award: paid=1 points=300 skipped=none failed=0',
            'Purchase payout award: paid=1 points=300 skipped=none failed=0',
          ]);
          expect(logLines('error')).toEqual([]);
        },
      );
    });

    describe('race 2: the payout repair held at the credit check', () => {
      // The purchases sit at fixed dates: the scans' windows read T1, never
      // the real clock.
      beforeEach(() => fakeDateAt(T1));

      it.each<[string, Row, number]>(
        RACE_RUNS.flatMap((run): Array<[string, Row, number]> => [
          [
            'quarantined',
            { legacy_point_reconciliation_status: 'quarantined' },
            run,
          ],
          [
            'completed',
            {
              add_point: true,
              legacy_point_reconciliation_status: 'completed',
            },
            run,
          ],
        ]),
      )(
        'a row %s while the repair waits there is not stamped, though the log counts it (run %i)',
        async (_label, since) => {
          process.env.PURCHASE_PAYOUT_REPAIR = 'apply';
          await reset([unstampedPurchase(2, MEMBER_ID)]);
          const atCheck = hold();
          worker.holdCheck = atCheck.wait;

          const run = worker.points.handleCron();
          await within(atCheck.arrived, 'the repair at its credit check');
          // Another process changes the row the repair has read.
          await api.connection
            .collection('conversions')
            .updateOne({ _id: purchaseId(2) }, { $set: since });
          atCheck.open();
          await run;

          const stored = await row(purchaseId(2));
          expect(stored).toMatchObject(since);
          for (const field of [
            'legacy_point_reconciliation_version',
            'legacy_point_payout_key',
            'legacy_point_reconciled_at',
            'legacy_point_balance_only',
          ]) {
            expect(stored).not.toHaveProperty(field);
          }
          expect(logLines('log')).toContain(
            'Purchase payout repair (apply): made payable=1 skipped=none',
          );
          expect(logLines('error')).toEqual([]);
        },
      );
    });

    describe('a write the server refuses', () => {
      // The purchases sit at fixed dates: the scans' windows read T1, never
      // the real clock.
      beforeEach(() => fakeDateAt(T1));

      /**
       * The next call of the conversions model's `updateOne` that `matches`
       * goes to the read-only view, which refuses it (code 166); every other
       * call goes through. Returns the errors the view answered.
       */
      function refuseOne(matches: (filter: Row, update: Row) => boolean) {
        const conversions = worker.connection.model(Conversion.name);
        const schema = ConversionSchema.clone();
        schema.set('autoIndex', false);
        schema.set('autoCreate', false);
        const view =
          worker.connection.models.DailyPointsMoneyReadOnly ??
          worker.connection.model(
            'DailyPointsMoneyReadOnly',
            schema,
            READ_ONLY_CONVERSIONS,
          );
        const updateOne = conversions.updateOne;
        const refused: Error[] = [];
        let spent = false;
        const spy = jest
          .spyOn(conversions, 'updateOne')
          .mockImplementation(function (this: unknown, ...args: unknown[]) {
            const [filter, update] = args as [Row, Row];
            if (!spent && matches(filter ?? {}, update ?? {})) {
              spent = true;
              return (
                view.updateOne as unknown as (...a: unknown[]) => {
                  exec(): Promise<unknown>;
                }
              )
                .apply(view, args)
                .exec()
                .catch((error: Error) => {
                  refused.push(error);
                  throw error;
                }) as never;
            }
            return (updateOne as (...a: unknown[]) => unknown).apply(
              conversions,
              args,
            ) as never;
          });
        return { refused, restore: () => spy.mockRestore() };
      }

      const isFor = (filter: Row, n: number) =>
        String(filter._id) === purchaseId(n).toHexString();
      const set = (update: Row) => (update.$set ?? {}) as Row;

      /** The run's error lines for the refused purchase, with the stack it logged. */
      const failureLogged = (line: string) =>
        logs.error.filter((args) => String(args[0]) === line);

      it.each([
        [
          "the payout repair's stamp",
          'apply',
          [unstampedPurchase(3, MEMBER_ID), unstampedPurchase(4, MEMBER_ID)],
          [] as Row[],
          (filter: Row, update: Row) =>
            isFor(filter, 3) &&
            set(update).legacy_point_reconciliation_status === 'ready',
          `Purchase payout repair could not plan conversion ${purchaseId(3).toHexString()}.`,
          'Purchase payout: 0 purchase(s) failed and 1 could not be planned; see the log lines above.',
        ],
        [
          "the writer's hold (legacy-purchase-writer.ts:320)",
          undefined,
          [readyPurchase(3, FROZEN_MEMBER_ID), readyPurchase(4, MEMBER_ID)],
          [
            {
              _id: FROZEN_MEMBER_ID,
              id_firebase: 'fb-frozen',
              username: 'frozen',
              wallet_frozen: true,
            },
          ],
          (filter: Row, update: Row) => isFor(filter, 3) && '$min' in update,
          `Purchase payout failed for conversion ${purchaseId(3).toHexString()}.`,
          'Purchase payout: 1 purchase(s) failed and 0 could not be planned; see the log lines above.',
        ],
        [
          "the writer's freeze (legacy-purchase-writer.ts:352)",
          undefined,
          [readyPurchase(3, MEMBER_ID), readyPurchase(4, MEMBER_ID)],
          [],
          (filter: Row, update: Row) =>
            isFor(filter, 3) && set(update).legacy_point_amount !== undefined,
          `Purchase payout failed for conversion ${purchaseId(3).toHexString()}.`,
          'Purchase payout: 1 purchase(s) failed and 0 could not be planned; see the log lines above.',
        ],
        [
          "the writer's completion (legacy-purchase-writer.ts:407)",
          undefined,
          [
            readyPurchase(3, MEMBER_ID, { legacy_point_amount: 300 }),
            readyPurchase(4, MEMBER_ID),
          ],
          [],
          (filter: Row, update: Row) =>
            isFor(filter, 3) && set(update).add_point === true,
          `Purchase payout failed for conversion ${purchaseId(3).toHexString()}.`,
          'Purchase payout: 1 purchase(s) failed and 0 could not be planned; see the log lines above.',
        ],
      ])(
        '%s: the purchase fails with the store error, the next is still paid, and the run fails last',
        async (_label, repair, conversions, members, matches, line, last) => {
          if (repair) process.env.PURCHASE_PAYOUT_REPAIR = repair;
          else process.env.CRON_ENABLED = 'false';
          await reset(conversions, members);
          const refusal = refuseOne(matches);
          let outcome: unknown;
          try {
            outcome = await worker.points.handleCron().then(
              () => 'resolved',
              (error: Error) => error,
            );
          } finally {
            refusal.restore();
          }

          expect(refusal.refused).toHaveLength(1);
          expect(refusal.refused[0]).toMatchObject({
            name: 'MongoServerError',
            code: 166,
          });
          // The store's own error, unwrapped, is what the run logged.
          expect(failureLogged(line)).toEqual([
            [line, refusal.refused[0].stack],
          ]);
          expect(await row(purchaseId(4))).toMatchObject({
            add_point: true,
            legacy_point_reconciliation_status: 'completed',
          });
          expect(outcome).toBeInstanceOf(Error);
          expect((outcome as Error).message).toBe(last);
        },
      );

      it("the writer's bonus outcome (legacy-purchase-writer.ts:523): the writer records the failure instead, the purchase is paid, and the run does not fail", async () => {
        process.env.CRON_ENABLED = 'false';
        await reset([readyPurchase(3, MEMBER_ID), readyPurchase(4, MEMBER_ID)]);
        const refusal = refuseOne(
          (filter, update) =>
            isFor(filter, 3) &&
            set(update).referral_bonus_dispatch_status === 'settled',
        );
        try {
          await expect(worker.points.handleCron()).resolves.toBeUndefined();
        } finally {
          refusal.restore();
        }

        expect(refusal.refused).toHaveLength(1);
        expect(refusal.refused[0]).toMatchObject({ code: 166 });
        expect(await row(purchaseId(3))).toMatchObject({
          add_point: true,
          legacy_point_reconciliation_status: 'completed',
          referral_bonus_dispatch_status: 'failed',
          referral_bonus_dispatch_last_error: 'MongoServerError',
          referral_bonus_dispatch_attempts: 1,
        });
        expect(await row(purchaseId(4))).toMatchObject({
          add_point: true,
          referral_bonus_dispatch_status: 'settled',
        });
        expect(logLines('error')).toEqual([]);
      });

      it("the writer's failure record (legacy-purchase-writer.ts:542): the bonus stays owed, the purchase is paid, and the run does not fail", async () => {
        process.env.CRON_ENABLED = 'false';
        await reset([readyPurchase(3, MEMBER_ID), readyPurchase(4, MEMBER_ID)]);
        // The offers read fails, so each partner bonus fails closed and the
        // writer records the failure: the write refused here.
        const offers = worker.connection.model(Offer.name);
        const offersDown = jest.spyOn(offers, 'find').mockImplementation(() => {
          throw new Error('mongo down');
        });
        const refusal = refuseOne(
          (filter, update) =>
            isFor(filter, 3) &&
            set(update).referral_bonus_dispatch_status === 'failed',
        );
        try {
          await expect(worker.points.handleCron()).resolves.toBeUndefined();
        } finally {
          refusal.restore();
          offersDown.mockRestore();
        }

        expect(refusal.refused).toHaveLength(1);
        expect(refusal.refused[0]).toMatchObject({ code: 166 });
        const owed = await row(purchaseId(3));
        expect(owed).toMatchObject({
          add_point: true,
          legacy_point_reconciliation_status: 'completed',
          referral_bonus_dispatch_status: 'pending',
          referral_bonus_dispatch_attempts: 0,
        });
        expect(owed).not.toHaveProperty('referral_bonus_dispatch_last_error');
        expect(await row(purchaseId(4))).toMatchObject({
          add_point: true,
          referral_bonus_dispatch_status: 'failed',
          referral_bonus_dispatch_last_error: 'OfferMaxCapIndexMissingError',
        });
        expect(logLines('error')).toEqual([]);
      });
    });
  },
);
