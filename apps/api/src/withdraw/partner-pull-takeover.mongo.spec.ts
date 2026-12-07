import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { registerSchedulerLockHolder } from 'src/common/legacy-cron-gate';
import {
  type WriteFence,
  registerSchedulerFenceSource,
} from 'src/common/scheduler-lock/scheduler-fence';
import {
  SchedulerLock,
  SchedulerLockSchema,
} from 'src/common/scheduler-lock/scheduler-lock.schema';
import { SCHEDULER_LOCK_KEY } from 'src/common/scheduler-lock/scheduler-lock.service';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { MongoConversionIngestAdapter } from 'src/involve/conversion-ingest.mongo.adapter';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import { TRACKED_PENDING_POLICY } from 'src/quest-provisional-score/quest-provisional-score.policy';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-conversion-transition.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { CURRENT_QUEST_SCORE_SCOPE } from 'src/tasks/quest-conversion-score-operator';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { schedulerLockTakeover } from 'src/test-support/scheduler-lock-takeover';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { bangkokDayKey } from 'src/utils/bangkok-day';

import { JobService } from './cronjob/job.service';
import { MongoWithdrawCronjobAdapter } from './cronjob/withdraw-cronjob.mongo.adapter';
import { MongoQuestProvisionalScoreReconciliationAdapter } from './quest-provisional-score-reconciliation.mongo.adapter';
import { QuestProvisionalScoreReconciliationService } from './quest-provisional-score-reconciliation.service';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { PartnerRereadHealthService } from './cronjob/partner-reread-health.service';
import { MongoPartnerRereadHealthAdapter } from './cronjob/partner-reread-health.mongo.adapter';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';
import {
  PARTNER_REREAD_HEALTH_COLLECTION,
  PartnerRereadHealthRecord,
  PartnerRereadHealthSchema,
} from './schemas/partner-reread-health.schema';
import { TasksService } from './tasksService';

/**
 * #6358 Part 2 A4, on a REAL replica set: the three jobs that run the partner
 * conversion ingest (rows 4, 5 and 12 of the scheduled job inventory) write
 * under a write fence, so a run that paused past its lock cannot finish a
 * write after another runner took over.
 *
 * - Row 4, the partner pull (`TasksService.handleCron`), and row 5, the
 *   nightly re-read (`handleHistoricalReconciliation`), capture the scheduler
 *   lock's fence once, when the run starts. A3's ingest checks it: on the
 *   task-v2 path as the first write of the lifecycle transaction, on the
 *   legacy path with a read before each write.
 * - Row 12, the quest score re-pull, does not run under the scheduler lock:
 *   each call runs under a fence built from its own lease, a compare-and-set
 *   on `{lease_key, owner_token}` that renews `expires_at` in the session.
 * - An admin "Refresh from partner" calls the same functions outside any
 *   fenced run, so it carries no fence.
 * - With SCHEDULER_LOCK_ENABLED not exactly `1`, nothing reads or writes
 *   `scheduler_locks` and no lease write is added.
 *
 * The real tasks service, job service, ingest, lifecycle and lock services;
 * only the partner (Involve's API) is stubbed. A read that stops until the
 * test lets it go stands for a run that paused while the partner answered.
 * Every command is recorded with the transaction it ran in.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI. Run it
 * with `npm run test:mongo -w gogocash-api --
 * src/withdraw/partner-pull-takeover.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type Doc = Record<string, unknown>;
type Sent = {
  name: string;
  collection: string;
  txn: string | null;
  set: string[];
  inc: string[];
};
type OrderState = {
  status: unknown;
  payout: unknown;
  locked: unknown;
  marker: boolean;
  lines: number;
};

const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify']);
const LEASES = 'quest_provisional_score_leases';
const LEASE_KEY = 'quest-provisional-score:authoritative-reconciliation:v1';
const MINUTE = 60_000;
const USER = 'aaaaaaaaaaaaaaaaaaaa64a4';
const OFFER_ID = 10;
const MERCHANT_ID = 77;
/** A Confirmed order: a partner rejection becomes a take-back line and a lock. */
const CONFIRMED = {
  _id: new Types.ObjectId('64b0000000000000000a4001'),
  conversion_id: 635841,
};
/** A pending order: the partner approves it at a new payout. */
const PENDING = {
  _id: new Types.ObjectId('64b0000000000000000a4002'),
  conversion_id: 635842,
};
/** A second pending order, read after the other two. */
const LATER = {
  _id: new Types.ObjectId('64b0000000000000000a4003'),
  conversion_id: 635843,
};
/** A pending order in the current quest window, for the re-pull (row 12). */
const QUEST_ORDER = {
  _id: new Types.ObjectId('64b0000000000000000a4012'),
  conversion_id: 635812,
};
/** Three days ago: in the pull's 30 days and the re-read's 4 months. */
const ORDERED_AT = new Date(Date.now() - 3 * 24 * 60 * MINUTE);
const QUEST_ORDERED_AT = new Date('2026-11-15T00:00:00.000Z');
/** The re-pull runs in the quest's grace days. */
const RE_PULL_AT = new Date(
  new Date(CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at).getTime() +
    7 * 60 * MINUTE,
);
/** Both lifecycle paths: task-v2 (a durable journal) and legacy. */
const PATHS = [
  ['task-v2', true],
  ['legacy', false],
] as const;
const SWITCHES = [
  'SCHEDULER_LOCK_ENABLED',
  'PARTNER_REVERSAL_LINE_ENABLED',
  'CASHBACK_LOCK_ENABLED',
  'CONVERSION_UPDATE_GUARD_ENABLED',
  'CRON_ENABLED',
  'INVOLVE_RECONCILIATION_ENABLED',
  'PARTNER_REREAD_BY_STATUS_ENABLED',
  'PARTNER_REREAD_OTHER_NETWORKS_ENABLED',
  'PAID_ONLY_WITHDRAW_FROM',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
  'QUEST_PROVISIONAL_SCORE_MODE',
  'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
  'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
] as const;

/** A stored Involve order of the member, with saved terms 20% / cap 50. */
function storedOrder(
  order: { _id: Types.ObjectId; conversion_id: number },
  over: Doc = {},
): Doc {
  return {
    _id: order._id,
    conversion_id: order.conversion_id,
    source: 'involve',
    offer_id: OFFER_ID,
    merchant_id: MERCHANT_ID,
    offer_name: 'Lazada TH - CPS',
    user_id: new Types.ObjectId(USER),
    aff_sub1: `user_id:${USER}`,
    currency: 'THB',
    sale_amount: 1200,
    bonus_payout: 0,
    terms_fee_percent: 20,
    terms_max_cap: 50,
    datetime_conversion: ORDERED_AT,
    createdAt: new Date(ORDERED_AT.getTime() + 5 * MINUTE),
    updatedAt: new Date(ORDERED_AT.getTime() + 5 * MINUTE),
    ...over,
  };
}

/** The partner's row for an order, as Involve's API answers it. */
function partnerRow(order: { conversion_id: number }, over: Doc = {}): Doc {
  return {
    conversion_id: order.conversion_id,
    offer_id: OFFER_ID,
    merchant_id: MERCHANT_ID,
    offer_name: 'Lazada TH - CPS',
    aff_sub1: `user_id:${USER}`,
    currency: 'THB',
    sale_amount: 1200,
    bonus_payout: 0,
    datetime_conversion: ORDERED_AT,
    ...over,
  };
}

/** The Confirmed order, rejected by the partner. */
const rejection = () =>
  partnerRow(CONFIRMED, {
    conversion_status: 'rejected',
    payout: 170,
    base_payout: 170,
  });
/** The pending order, approved by the partner at 150. */
const approval = () =>
  partnerRow(PENDING, {
    conversion_status: 'approved',
    payout: 150,
    base_payout: 150,
  });
/** The later pending order, approved by the partner at 150. */
const laterApproval = () =>
  partnerRow(LATER, {
    conversion_status: 'approved',
    payout: 150,
    base_payout: 150,
  });
/** The quest order, approved by the partner at `payout`. */
const questApproval = (payout: number) =>
  partnerRow(QUEST_ORDER, {
    conversion_status: 'approved',
    payout,
    base_payout: payout,
    datetime_conversion: QUEST_ORDERED_AT,
  });

/** One page of an Involve answer. */
const page = (rows: Doc[]) => ({ data: { data: rows, nextPage: false } });

const CONFIRMED_UNTOUCHED: OrderState = {
  status: 'approved',
  payout: 170,
  locked: null,
  marker: false,
  lines: 0,
};
/** A rejection of a Confirmed order: locked, one take-back line, its marker. */
const CONFIRMED_TAKEN_BACK: OrderState = {
  status: 'approved',
  payout: 170,
  locked: 50,
  marker: true,
  lines: 1,
};
const PENDING_UNTOUCHED: OrderState = {
  status: 'pending',
  payout: 100,
  locked: null,
  marker: false,
  lines: 0,
};
/** The approval at 150: Confirmed, and locked at 50 by the last lock. */
const PENDING_APPROVED: OrderState = {
  status: 'approved',
  payout: 150,
  locked: 50,
  marker: false,
  lines: 0,
};

/** A promise and the function that settles it. */
function gate(): { open: () => void; opened: Promise<void> } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/**
 * A partner read that stops until the test lets it go: the run has asked the
 * partner and waits for the answer, as a run that paused would.
 */
function pausedRead<T>(answer: T) {
  const reached = gate();
  const released = gate();
  return {
    reached: reached.opened,
    release: released.open,
    read: async (): Promise<T> => {
      reached.open();
      await released.opened;
      return answer;
    },
  };
}

describeLocalMongo(
  'the partner pull jobs run under the write fence (real replica set, #6358 Part 2 A4)',
  () => {
    jest.setTimeout(60_000);
    const database = `partner_pull_fence_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let conversions: AnyModel;
    let lines: AnyModel;
    let offers: AnyModel;
    let deeplinks: AnyModel;
    let users: AnyModel;
    let fees: AnyModel;
    let quests: AnyModel;
    let leases: AnyModel;
    let health: AnyModel;
    let lockModel: Model<SchedulerLock>;
    let takeover: ReturnType<typeof schedulerLockTakeover>;
    let logs: Record<'warn' | 'error' | 'log', jest.SpyInstance>;
    const sent: Sent[] = [];
    const saved: Partial<Record<(typeof SWITCHES)[number], string>> = {};

    const lockRecord = () =>
      lockModel
        .findById(SCHEDULER_LOCK_KEY)
        .lean<SchedulerLock & { fenced_writes?: number }>();
    const leaseRecord = () =>
      leases.collection.findOne({ lease_key: LEASE_KEY });

    const lockCommands = () =>
      sent.filter((command) => command.collection === 'scheduler_locks');
    const leaseWrites = () =>
      sent.filter(
        (command) => command.collection === LEASES && WRITES.has(command.name),
      );
    /** The writes of each transaction, as `name collection`, in order. */
    function transactions(): string[][] {
      const byTxn = new Map<string, string[]>();
      for (const command of sent) {
        if (command.txn === null) continue;
        const writes = byTxn.get(command.txn) ?? [];
        if (WRITES.has(command.name)) {
          writes.push(`${command.name} ${command.collection}`);
        }
        byTxn.set(command.txn, writes);
      }
      return [...byTxn.values()].filter((writes) => writes.length > 0);
    }
    /**
     * Writes to the order, its lines or its quest records, by any transaction
     * or none: not the lock, the lease or the partner health record.
     */
    const moneyWrites = () =>
      sent.filter(
        (command) =>
          WRITES.has(command.name) &&
          ![
            'scheduler_locks',
            LEASES,
            PARTNER_REREAD_HEALTH_COLLECTION,
          ].includes(command.collection),
      );

    const messages = (spy: jest.SpyInstance) =>
      spy.mock.calls.map(([message]) => String(message));
    const refusals = () =>
      messages(logs.warn).filter((line) =>
        line.startsWith('scheduler_fence_refused'),
      );

    async function orderState(id: Types.ObjectId): Promise<OrderState> {
      const row = await conversions.collection.findOne({ _id: id });
      return {
        status: row?.conversion_status,
        payout: row?.payout,
        locked: row?.locked_cashback ?? null,
        marker: row?.partner_reversal_open_at instanceof Date,
        lines: await lines.collection.countDocuments({
          'partner_reversal.conversion_object_id': id,
        }),
      };
    }

    async function seedOrders(): Promise<void> {
      await conversions.collection.insertMany([
        storedOrder(CONFIRMED, {
          conversion_status: 'approved',
          payout: 170,
          base_payout: 170,
        }),
        storedOrder(PENDING, {
          conversion_status: 'pending',
          payout: 100,
          base_payout: 100,
        }),
      ]);
    }

    /** The later pending order, for the tests that read three rows. */
    async function seedLater(): Promise<void> {
      await conversions.collection.insertOne(
        storedOrder(LATER, {
          conversion_status: 'pending',
          payout: 100,
          base_payout: 100,
        }),
      );
    }

    /** The current quest, set up for the re-pull, and its pending order. */
    async function seedQuest(): Promise<void> {
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
      process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS =
        CURRENT_QUEST_SCORE_SCOPE.quest_id;
      await quests.collection.insertOne({
        _id: new Types.ObjectId(CURRENT_QUEST_SCORE_SCOPE.quest_id),
        provisional_scoring: {
          policy: TRACKED_PENDING_POLICY,
          state: 'shadow',
          projection_version: 1,
          window_start_at: new Date(CURRENT_QUEST_SCORE_SCOPE.window_start_at),
          window_end_exclusive_at: new Date(
            CURRENT_QUEST_SCORE_SCOPE.window_end_exclusive_at,
          ),
          arrival_grace_end_at: new Date(
            CURRENT_QUEST_SCORE_SCOPE.arrival_grace_end_at,
          ),
          frozen_at: null,
        },
      });
      await conversions.collection.insertOne(
        storedOrder(QUEST_ORDER, {
          conversion_status: 'pending',
          payout: 100,
          base_payout: 100,
          datetime_conversion: QUEST_ORDERED_AT,
          createdAt: new Date(QUEST_ORDERED_AT.getTime() + 5 * MINUTE),
          updatedAt: new Date(QUEST_ORDERED_AT.getTime() + 5 * MINUTE),
        }),
      );
    }

    /**
     * The jobs as production wires them, on task-v2 or the legacy path, over
     * one stubbed partner.
     */
    function build(durableJournal: boolean) {
      const lifecycle = new QuestConversionLifecycleService(
        connection,
        new MongoConversionLifecycleAdapter(
          conversions as never,
          connection.model(
            QuestConversionTransition.name,
            QuestConversionTransitionSchema,
          ) as never,
          connection.model(
            QuestConversionQuarantine.name,
            QuestConversionQuarantineSchema,
          ) as never,
          connection.model(QuestOutbox.name, QuestOutboxSchema) as never,
          connection,
        ),
        {
          durableJournalRequired: async () => durableJournal,
          assertReady: async () => undefined,
        } as never,
        { freezeMatchingInSession: async () => 0 } as never,
      );
      // The Fee Structure is the 14th positional argument and the line store
      // the 15th, so the lock and the take-back line can run. #6466 Part 9:
      // without a session they run behind the port, so the adapter takes the
      // members and the Fee Structure too (its arguments 6 and 7).
      const ingest = new ConversionIngestService(
        conversions as never,
        offers as never,
        new MongoConversionIngestAdapter(
          offers as never,
          deeplinks as never,
          conversions as never,
          undefined as never,
          lines as never,
          users as never,
          fees as never,
        ),
        users as never,
        lifecycle,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        fees as never,
        lines as never,
      );
      const involve = {
        getConversionRange: jest.fn(async () => page([])),
        getConversionAll: jest.fn(async () => page([])),
      };
      const jobs = new JobService(
        involve as never,
        ingest,
        {} as never,
        undefined,
        undefined,
        new MongoWithdrawCronjobAdapter(conversions as never),
      );
      // The partner health as production wires it, with the ops email
      // recorded instead of sent.
      const opsAlerts = {
        dispatch: jest.fn(async (_input: unknown) => ({ status: 'sent' })),
      };
      const tasks = new TasksService(
        jobs,
        {} as never,
        undefined,
        new PartnerRereadHealthService(
          new MongoPartnerRereadHealthAdapter(health as never),
          opsAlerts as never,
        ),
      );
      const rePull = () =>
        new QuestProvisionalScoreReconciliationService(
          jobs,
          new MongoQuestProvisionalScoreReconciliationAdapter(
            leases as never,
            quests as never,
            conversions as never,
          ),
        );
      return { involve, ingest, jobs, tasks, rePull, opsAlerts };
    }

    beforeAll(async () => {
      for (const key of SWITCHES) saved[key] = process.env[key];
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (connection.db!.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database.',
        );
      }
      connection.getClient().on('commandStarted', (event) => {
        const command = event.command as Doc;
        const collection = command[event.commandName];
        if (typeof collection !== 'string') return;
        const update =
          event.commandName === 'update'
            ? (command.updates as Array<{ u?: Doc }> | undefined)?.[0]?.u
            : event.commandName === 'findAndModify'
              ? (command.update as Doc | undefined)
              : undefined;
        const plain = update && !Array.isArray(update) ? update : {};
        // A retryable write outside a transaction carries a txnNumber too;
        // only a command inside a transaction says `autocommit: false`.
        const lsid = command.lsid as
          { id?: { toString(encoding: 'hex'): string } } | undefined;
        sent.push({
          name: event.commandName,
          collection,
          txn:
            command.autocommit === false
              ? `${lsid?.id?.toString('hex')}:${String(command.txnNumber)}`
              : null,
          set: Object.keys((plain.$set as Doc | undefined) ?? {}).sort(),
          inc: Object.keys((plain.$inc as Doc | undefined) ?? {}).sort(),
        });
      });
      conversions = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as AnyModel;
      lines = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      ) as AnyModel;
      offers = connection.model(Offer.name, OfferSchema) as AnyModel;
      deeplinks = connection.model(Deeplink.name, DeeplinkSchema) as AnyModel;
      users = connection.model(User.name, UserSchema) as AnyModel;
      fees = connection.model(FeeRate.name, FeeRateSchema) as AnyModel;
      quests = connection.model(Quest.name, QuestSchema) as AnyModel;
      leases = connection.model(
        QuestProvisionalScoreLease.name,
        QuestProvisionalScoreLeaseSchema,
      ) as AnyModel;
      lockModel = connection.model<SchedulerLock>(
        SchedulerLock.name,
        SchedulerLockSchema,
      );
      health = connection.model(
        PartnerRereadHealthRecord.name,
        PartnerRereadHealthSchema,
      ) as unknown as AnyModel;
      connection.model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      );
      connection.model(
        QuestConversionQuarantine.name,
        QuestConversionQuarantineSchema,
      );
      connection.model(QuestOutbox.name, QuestOutboxSchema);
      for (const model of Object.values(connection.models)) {
        await connection.createCollection(model.collection.collectionName);
      }
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      // The unique keys a duplicate line and a second lease would meet.
      await lines.createIndexes();
      await leases.createIndexes();
    });

    afterAll(async () => {
      for (const key of SWITCHES) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    beforeEach(async () => {
      await Promise.all(
        Object.values(connection.models).map((model) =>
          model.collection.deleteMany({}),
        ),
      );
      await connection
        .collection('conversion_merchant_order_claims')
        .deleteMany({});
      await fees.collection.insertOne({ system: 20, max_cap: 100 });
      await users.collection.insertOne({
        _id: new Types.ObjectId(USER),
        market: 'TH',
      });
      // The member's tracking link for the offer: the pull's attribution
      // receipt, issued before the orders.
      await deeplinks.collection.insertOne({
        source: 'involve',
        user_id: new Types.ObjectId(USER),
        offer_id: OFFER_ID,
        merchant_id: MERCHANT_ID,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      for (const key of SWITCHES) delete process.env[key];
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
      process.env.CASHBACK_LOCK_ENABLED = '1';
      takeover = schedulerLockTakeover(lockModel);
      logs = {
        warn: jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined),
        error: jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined),
        log: jest
          .spyOn(Logger.prototype, 'log')
          .mockImplementation(() => undefined),
      };
      sent.length = 0;
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      await takeover.stopAll();
      registerSchedulerFenceSource(null);
      registerSchedulerLockHolder(null);
    });

    describe.each(PATHS)('%s path', (_path, durableJournal) => {
      describe('row 4, the partner pull (handleCron)', () => {
        it('a takeover while the partner read is in flight: the run write is refused, both orders keep their status and payout, with no line and no lock', async () => {
          await takeover.hold();
          await seedOrders();
          const { involve, ingest, tasks } = build(durableJournal);
          const rows = jest.spyOn(ingest, 'upsertFromAuthoritativePull');
          const read = pausedRead(page([rejection(), approval()]));
          involve.getConversionRange.mockImplementationOnce(read.read);
          sent.length = 0;

          const run = tasks.handleCron();
          await read.reached;
          const b = await takeover.takeOver();
          read.release();

          await expect(run).resolves.toBeUndefined();
          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_UNTOUCHED);
          expect(await orderState(PENDING._id)).toEqual(PENDING_UNTOUCHED);
          // Nothing reached the order, its lines or its quest records; the
          // refused check was all the run sent.
          expect(moneyWrites()).toEqual([]);
          expect(refusals()).toEqual([
            'scheduler_fence_refused job=partner_pull',
          ]);
          expect(messages(logs.error)).toEqual([]);
          // The refusal ended the run: one partner read, and the second row
          // was never passed on.
          expect(involve.getConversionRange).toHaveBeenCalledTimes(1);
          expect(rows).toHaveBeenCalledTimes(1);
          const record = await lockRecord();
          expect(record).toMatchObject({
            owner_token: b.ownerToken,
            counter: 2,
          });
          expect(record?.fenced_writes).toBeUndefined();
        });

        it('the lock held for the whole run: both orders are written as today, and every transaction of the run opens with the fence check', async () => {
          const a = await takeover.hold();
          await seedOrders();
          const { involve, tasks } = build(durableJournal);
          involve.getConversionRange.mockResolvedValueOnce(
            page([rejection(), approval()]),
          );
          sent.length = 0;

          await expect(tasks.handleCron()).resolves.toBeUndefined();

          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_TAKEN_BACK);
          expect(await orderState(PENDING._id)).toEqual(PENDING_APPROVED);
          expect(refusals()).toEqual([]);
          const opened = transactions();
          expect(opened.length).toBeGreaterThan(0);
          expect(opened.map((writes) => writes[0])).toEqual(
            opened.map(() => 'update scheduler_locks'),
          );
          expect(await lockRecord()).toMatchObject({
            owner_token: a.ownerToken,
            counter: 1,
            fenced_writes: opened.length,
          });
          if (!durableJournal) {
            // Legacy: no lifecycle transaction, so each write is preceded by
            // a read of the lock record, and only the last lock's own short
            // transaction checks it as a write.
            expect(
              lockCommands().filter((command) => command.name === 'find')
                .length,
            ).toBeGreaterThan(0);
          }
        });

        it('keeps the fence captured when the run started: a lock lost and taken back during the partner read still refuses the write', async () => {
          const a = await takeover.hold();
          await seedOrders();
          const { involve, tasks } = build(durableJournal);
          const read = pausedRead(page([rejection(), approval()]));
          involve.getConversionRange.mockImplementationOnce(read.read);

          const run = tasks.handleCron();
          await read.reached;
          // B takes the lock over, then A takes it back. A run that started
          // now would hold counter 3; this run started under 1.
          await takeover.takeOver();
          await takeover.expire();
          expect(await a.tryAcquire()).toBe(true);
          expect(a.fencingToken).toBe(3);
          sent.length = 0;
          read.release();

          await expect(run).resolves.toBeUndefined();
          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_UNTOUCHED);
          expect(await orderState(PENDING._id)).toEqual(PENDING_UNTOUCHED);
          expect(moneyWrites()).toEqual([]);
          expect(refusals()).toEqual([
            'scheduler_fence_refused job=partner_pull',
          ]);
          const record = await lockRecord();
          expect(record).toMatchObject({
            owner_token: a.ownerToken,
            counter: 3,
          });
          expect(record?.fenced_writes).toBeUndefined();
        });
      });

      describe('row 4: a row that fails does not stop the pull (A3 review M1)', () => {
        it('a takeover after the first order was written: the next fenced write is refused and ends the run, and no later order is passed on', async () => {
          await takeover.hold();
          await seedOrders();
          await seedLater();
          const { involve, ingest, tasks, opsAlerts } = build(durableJournal);
          involve.getConversionRange.mockResolvedValueOnce(
            page([approval(), rejection(), laterApproval()]),
          );
          // The run pauses past its lock right after the first order.
          const upsert = ingest.upsertFromAuthoritativePull.bind(ingest);
          let passedOn = 0;
          const rows = jest
            .spyOn(ingest, 'upsertFromAuthoritativePull')
            .mockImplementation(async (...args) => {
              passedOn += 1;
              const written = await upsert(...args);
              if (passedOn === 1) await takeover.takeOver();
              return written;
            });

          await expect(tasks.handleCron()).resolves.toBeUndefined();

          expect(await orderState(PENDING._id)).toEqual(PENDING_APPROVED);
          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_UNTOUCHED);
          expect(await orderState(LATER._id)).toEqual(PENDING_UNTOUCHED);
          expect(rows).toHaveBeenCalledTimes(2);
          expect(refusals()).toEqual([
            'scheduler_fence_refused job=partner_pull',
          ]);
          // A refusal is not a failed row.
          expect(messages(logs.error)).toEqual([]);
          expect(opsAlerts.dispatch).not.toHaveBeenCalled();
        });

        // Founder decision Q3 holds the notice on both paths: inside the
        // lifecycle transaction on task-v2, and before any write on the
        // legacy path ("Q3 legacy: A", 15 Nov 2026).
        it('an order whose first lock keeps failing (its notice held, Q3): every later order is written, it is tried again on each run, and ops get one email when it fails a second time', async () => {
          await takeover.hold();
          await seedOrders();
          await seedLater();
          const { involve, ingest, tasks, opsAlerts } = build(durableJournal);
          const rows = () => page([rejection(), approval(), laterApproval()]);
          involve.getConversionRange
            .mockResolvedValueOnce(rows())
            .mockResolvedValueOnce(rows())
            .mockResolvedValueOnce(rows());
          const passedOn = jest.spyOn(ingest, 'upsertFromAuthoritativePull');
          // A persistent, non-transient store error on the Confirmed
          // order's lock write, as an oversized or invalid document gives.
          const updateOrder = conversions.updateOne.bind(conversions);
          jest.spyOn(conversions, 'updateOne').mockImplementation(((
            filter: Doc,
            update: Doc,
            options?: Doc,
          ) =>
            'locked_cashback' in ((update?.$set as Doc) ?? {}) &&
            String(filter?._id) === String(CONFIRMED._id)
              ? Promise.reject(
                  new mongoose.mongo.MongoServerError({
                    message: 'document failed validation',
                    code: 121,
                    codeName: 'DocumentValidationFailure',
                  }),
                )
              : updateOrder(filter, update, options)) as never);
          const stuck = () =>
            messages(logs.error).filter((line) =>
              line.startsWith('involve_pull_row_failed'),
            );

          await expect(tasks.handleCron()).resolves.toBeUndefined();

          // Run 1: the held order wrote nothing; the two after it were
          // written.
          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_UNTOUCHED);
          expect(await orderState(PENDING._id)).toEqual(PENDING_APPROVED);
          expect(await orderState(LATER._id)).toEqual(PENDING_APPROVED);
          expect(passedOn).toHaveBeenCalledTimes(3);
          expect(stuck()).toEqual([
            `involve_pull_row_failed conversion_id=${CONFIRMED.conversion_id} reason=MongoServerError code=121 codeName=DocumentValidationFailure`,
          ]);
          expect(
            messages(logs.warn).filter((line) =>
              line.endsWith('notice=delayed'),
            ),
          ).toEqual([
            `cashback_lock_failed conversion_id=${CONFIRMED.conversion_id} stage=before_write reason=MongoServerError notice=delayed`,
          ]);
          expect(opsAlerts.dispatch).not.toHaveBeenCalled();

          // Run 2: tried again, held again; the email goes out, naming
          // the order by its partner id only.
          await expect(tasks.handleCron()).resolves.toBeUndefined();
          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_UNTOUCHED);
          expect(passedOn).toHaveBeenCalledTimes(6);
          expect(stuck()).toHaveLength(2);
          expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
          const today = `partner-reread-stuck-orders:involve:${bangkokDayKey(new Date())}`;
          expect(opsAlerts.dispatch).toHaveBeenCalledWith({
            event: 'ops.conversion.partner_reread_unhealthy',
            occurrenceId: today,
            vars: {
              partner: 'Involve Asia',
              stuckOrders: String(CONFIRMED.conversion_id),
              stuckRuns: '2',
              failedThisRun: '1',
              occurredAt: expect.any(String),
            },
          });

          // Run 3: still held. It asks again under the same Bangkok-day
          // occurrence, which the ops alert sends at most once.
          await expect(tasks.handleCron()).resolves.toBeUndefined();
          expect(stuck()).toHaveLength(3);
          expect(
            opsAlerts.dispatch.mock.calls.map(
              ([input]) => (input as { occurrenceId: string }).occurrenceId,
            ),
          ).toEqual([today, today]);
          expect(
            await health.collection.findOne({ _id: 'involve' } as never),
          ).toMatchObject({
            last_outcome: 'ok',
            failed_orders: [
              { conversion_id: String(CONFIRMED.conversion_id), runs: 3 },
            ],
          });
        });
      });

      describe('row 5, the nightly re-read (handleHistoricalReconciliation)', () => {
        it('a takeover while the partner read is in flight: the run write is refused, nothing of either order changes, and the refusal ends the run', async () => {
          await takeover.hold();
          await seedOrders();
          const { involve, tasks } = build(durableJournal);
          const read = pausedRead(page([rejection(), approval()]));
          involve.getConversionRange.mockImplementationOnce(read.read);
          sent.length = 0;

          const run = tasks.handleHistoricalReconciliation();
          await read.reached;
          const b = await takeover.takeOver();
          read.release();

          await expect(run).resolves.toBeUndefined();
          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_UNTOUCHED);
          expect(await orderState(PENDING._id)).toEqual(PENDING_UNTOUCHED);
          expect(moneyWrites()).toEqual([]);
          expect(refusals()).toEqual([
            'scheduler_fence_refused job=partner_reread',
          ]);
          // Not counted as a failed row or month, and no later month is read:
          // every write of this run would be refused too.
          expect(messages(logs.error)).toEqual([]);
          expect(involve.getConversionRange).toHaveBeenCalledTimes(1);
          const record = await lockRecord();
          expect(record).toMatchObject({
            owner_token: b.ownerToken,
            counter: 2,
          });
          expect(record?.fenced_writes).toBeUndefined();
        });

        it('the lock held for the whole run: both orders are written as today, and every transaction of the run opens with the fence check', async () => {
          const a = await takeover.hold();
          await seedOrders();
          const { involve, tasks } = build(durableJournal);
          involve.getConversionRange.mockResolvedValueOnce(
            page([rejection(), approval()]),
          );
          sent.length = 0;

          await expect(
            tasks.handleHistoricalReconciliation(),
          ).resolves.toBeUndefined();

          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_TAKEN_BACK);
          expect(await orderState(PENDING._id)).toEqual(PENDING_APPROVED);
          expect(refusals()).toEqual([]);
          // Every recent month was read: the run went on to its end.
          expect(involve.getConversionRange.mock.calls.length).toBeGreaterThan(
            1,
          );
          const opened = transactions();
          expect(opened.length).toBeGreaterThan(0);
          expect(opened.map((writes) => writes[0])).toEqual(
            opened.map(() => 'update scheduler_locks'),
          );
          expect(await lockRecord()).toMatchObject({
            owner_token: a.ownerToken,
            counter: 1,
            fenced_writes: opened.length,
          });
        });

        // #6358 Q3 legacy review (M11): a held notice in the nightly re-read
        // is one failed row, as in the 12-hour pull. A Confirmed order older
        // than the pull's 30 days is read only here, so the re-read names it
        // to the partner health too, and ops get the same email.
        it('an order whose first lock keeps failing (its notice held, Q3): the re-read counts it as a failed row, writes every later order, and names it in the stuck-orders email when it fails a second time', async () => {
          await takeover.hold();
          await seedOrders();
          await seedLater();
          const { involve, ingest, tasks, opsAlerts } = build(durableJournal);
          const rows = () => page([rejection(), approval(), laterApproval()]);
          const passedOn = jest.spyOn(ingest, 'upsertFromAuthoritativePull');
          const updateOrder = conversions.updateOne.bind(conversions);
          jest.spyOn(conversions, 'updateOne').mockImplementation(((
            filter: Doc,
            update: Doc,
            options?: Doc,
          ) =>
            'locked_cashback' in ((update?.$set as Doc) ?? {}) &&
            String(filter?._id) === String(CONFIRMED._id)
              ? Promise.reject(
                  new mongoose.mongo.MongoServerError({
                    message: 'document failed validation',
                    code: 121,
                    codeName: 'DocumentValidationFailure',
                  }),
                )
              : updateOrder(filter, update, options)) as never);
          const failedRows = () =>
            messages(logs.error).filter((line) =>
              line.startsWith('involve_reconciliation_row_failed'),
            );

          // Run 1: the first month read answers the three orders.
          involve.getConversionRange.mockResolvedValueOnce(rows());
          await expect(
            tasks.handleHistoricalReconciliation(),
          ).resolves.toBeUndefined();

          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_UNTOUCHED);
          expect(await orderState(PENDING._id)).toEqual(PENDING_APPROVED);
          expect(await orderState(LATER._id)).toEqual(PENDING_APPROVED);
          expect(passedOn).toHaveBeenCalledTimes(3);
          expect(failedRows()).toEqual([
            expect.stringMatching(
              new RegExp(
                `^involve_reconciliation_row_failed cohort=\\d{4}-\\d{2} conversion_id=${CONFIRMED.conversion_id} reason=MongoServerError code=121 codeName=DocumentValidationFailure$`,
              ),
            ),
          ]);
          expect(
            messages(logs.warn).filter((line) =>
              line.endsWith('notice=delayed'),
            ),
          ).toEqual([
            `cashback_lock_failed conversion_id=${CONFIRMED.conversion_id} stage=before_write reason=MongoServerError notice=delayed`,
          ]);
          // A failed row is not a failed month: the run is ok.
          expect(refusals()).toEqual([]);
          expect(opsAlerts.dispatch).not.toHaveBeenCalled();
          expect(
            await health.collection.findOne({ _id: 'involve' } as never),
          ).toMatchObject({
            last_outcome: 'ok',
            failed_orders: [
              { conversion_id: String(CONFIRMED.conversion_id), runs: 1 },
            ],
          });

          // Run 2: held again; the email names the order by its partner id
          // only, under the same per-day key as the 12-hour pull.
          involve.getConversionRange.mockResolvedValueOnce(rows());
          await expect(
            tasks.handleHistoricalReconciliation(),
          ).resolves.toBeUndefined();
          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_UNTOUCHED);
          expect(passedOn).toHaveBeenCalledTimes(6);
          expect(failedRows()).toHaveLength(2);
          expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
          expect(opsAlerts.dispatch).toHaveBeenCalledWith({
            event: 'ops.conversion.partner_reread_unhealthy',
            occurrenceId: `partner-reread-stuck-orders:involve:${bangkokDayKey(new Date())}`,
            vars: {
              partner: 'Involve Asia',
              stuckOrders: String(CONFIRMED.conversion_id),
              stuckRuns: '2',
              failedThisRun: '1',
              occurredAt: expect.any(String),
            },
          });
        });
      });

      describe('row 12, the quest score re-pull (its own lease)', () => {
        it('a second runner takes the lease after the first one expired: the first runner write is refused and the order keeps the second runner answer', async () => {
          await seedQuest();
          const { involve, rePull } = build(durableJournal);
          // The first runner's partner answer is old: 150. The second
          // runner reads the partner later and gets 120.
          const read = pausedRead(page([questApproval(150)]));
          involve.getConversionAll
            .mockImplementationOnce(read.read)
            .mockResolvedValueOnce(page([questApproval(120)]));
          const first = rePull();
          const second = rePull();
          sent.length = 0;

          const run = first.reconcileOnce(RE_PULL_AT);
          await read.reached;
          // The first runner's lease ran to RE_PULL_AT + 5 min. By the
          // second runner's clock it has expired, so it takes the lease and
          // re-pulls the same order.
          await expect(
            second.reconcileOnce(new Date(RE_PULL_AT.getTime() + 6 * MINUTE)),
          ).resolves.toBe(1);
          expect(await orderState(QUEST_ORDER._id)).toEqual({
            ...PENDING_APPROVED,
            payout: 120,
            locked: 50,
          });
          const afterSecond = moneyWrites().length;
          read.release();

          await expect(run).resolves.toBe(0);
          expect(await orderState(QUEST_ORDER._id)).toEqual({
            ...PENDING_APPROVED,
            payout: 120,
            locked: 50,
          });
          // The first runner wrote nothing to the order after its read.
          expect(moneyWrites().slice(afterSecond)).toEqual([]);
          expect(refusals()).toEqual([
            'scheduler_fence_refused job=quest_provisional_score_reconciliation',
          ]);
          expect(
            messages(logs.warn).filter((line) =>
              line.startsWith(
                'quest_provisional_score_authoritative_reconciliation_paused',
              ),
            ),
          ).toEqual([]);
          // The second runner closed the cycle; the first moved nothing.
          expect(await leaseRecord()).toMatchObject({
            last_reconciliation_at: new Date(RE_PULL_AT.getTime() + 6 * MINUTE),
          });
        });

        it('the lease held: the write lands, each of its transactions opens with the lease check, and the check renews a lease that ran out while the partner answered', async () => {
          await seedQuest();
          const { involve, rePull } = build(durableJournal);
          const read = pausedRead(page([questApproval(150)]));
          involve.getConversionAll.mockImplementationOnce(read.read);
          // The lease as the checkpoint after the write finds it.
          let atCheckpoint: Doc | null = null;
          const updateLease = leases.updateOne.bind(leases);
          jest.spyOn(leases, 'updateOne').mockImplementation(((
            filter: Doc,
            update: Doc,
            options?: Doc,
          ) => {
            const set = (update?.$set ?? {}) as Doc;
            // Every other lease update gets the real query back.
            if (!('reconciliation_cursor_id' in set)) {
              return updateLease(filter, update, options);
            }
            return leaseRecord().then((lease) => {
              atCheckpoint = lease;
              return updateLease(filter, update, options);
            });
          }) as never);
          sent.length = 0;

          const run = rePull().reconcileOnce(RE_PULL_AT);
          await read.reached;
          // The partner answers slowly and the lease runs out, but no other
          // runner takes it.
          await leases.collection.updateOne(
            { lease_key: LEASE_KEY },
            { $set: { expires_at: new Date(RE_PULL_AT.getTime() - 1_000) } },
          );
          read.release();

          await expect(run).resolves.toBe(1);
          expect(await orderState(QUEST_ORDER._id)).toEqual(PENDING_APPROVED);
          expect(refusals()).toEqual([]);
          const opened = transactions();
          expect(opened.length).toBeGreaterThan(0);
          expect(opened.map((writes) => writes[0])).toEqual(
            opened.map(() => `update ${LEASES}`),
          );
          // The check is a compare-and-set that always changes the lease, and
          // it renewed it: right after the write, the lease runs 5 minutes
          // from the run's clock again.
          const fenceChecks = leaseWrites().filter(
            (command) => command.txn !== null,
          );
          expect(fenceChecks).toHaveLength(opened.length);
          for (const check of fenceChecks) {
            expect([check.set.includes('expires_at'), check.inc]).toEqual([
              true,
              ['fenced_writes'],
            ]);
          }
          expect(atCheckpoint).toMatchObject({
            expires_at: new Date(RE_PULL_AT.getTime() + 5 * MINUTE),
            fenced_writes: opened.length,
          });
          expect(lockCommands()).toEqual([]);
        });

        // Only the task-v2 path opens a lifecycle transaction to check in.
        const onTaskV2 = durableJournal ? it : null;
        onTaskV2?.(
          'a runner that takes the lease after the transaction took its snapshot: the lease check conflicts, the retry checks again and is refused, and nothing of the order commits',
          async () => {
            await seedQuest();
            const { involve, rePull } = build(durableJournal);
            involve.getConversionAll.mockResolvedValueOnce(
              page([questApproval(150)]),
            );
            const checks: string[] = [];
            let tookOver = false;
            // The run's lease fence, with another runner slipped into the
            // first check: the transaction reads the lease in its session
            // (its snapshot is now taken), the other runner takes the lease
            // and commits, then the real check runs against a lease that
            // changed after the snapshot.
            const realLeaseFence = (
              QuestProvisionalScoreReconciliationService.prototype as unknown as {
                leaseFence: (
                  ownerToken: string,
                  clock: () => Date,
                ) => WriteFence;
              }
            ).leaseFence;
            jest
              .spyOn(
                QuestProvisionalScoreReconciliationService.prototype as never,
                'leaseFence',
              )
              .mockImplementation(function (
                this: unknown,
                ownerToken: string,
                clock: () => Date,
              ) {
                const real = realLeaseFence.call(this, ownerToken, clock);
                return {
                  async assertInSession(session: mongoose.ClientSession) {
                    if (!tookOver) {
                      tookOver = true;
                      await leases
                        .findOne({ lease_key: LEASE_KEY })
                        .session(session)
                        .lean();
                      await leases.collection.updateOne(
                        { lease_key: LEASE_KEY },
                        {
                          $set: {
                            owner_token: 'another-runner',
                            expires_at: new Date(
                              RE_PULL_AT.getTime() + 10 * MINUTE,
                            ),
                          },
                        },
                      );
                    }
                    try {
                      await real.assertInSession(session);
                      checks.push('passed');
                    } catch (caught) {
                      const failure = caught as Error & {
                        code?: number;
                        hasErrorLabel?: (label: string) => boolean;
                      };
                      checks.push(
                        `${failure.name} ${String(failure.code ?? '')} ${String(
                          failure.hasErrorLabel?.(
                            'TransientTransactionError',
                          ) ?? false,
                        )}`,
                      );
                      throw caught;
                    }
                  },
                  assertHeld: () => real.assertHeld(),
                };
              } as never);
            sent.length = 0;

            await expect(rePull().reconcileOnce(RE_PULL_AT)).resolves.toBe(0);

            // Attempt 1 conflicts (WriteConflict 112, transient), so
            // withTransaction runs the work again, and attempt 2 checks the
            // lease again and is refused. A read, or a check made only on the
            // first attempt, would let the order commit.
            expect(checks).toEqual([
              'MongoServerError 112 true',
              'WriteFenceLostError  false',
            ]);
            expect(await orderState(QUEST_ORDER._id)).toEqual(
              PENDING_UNTOUCHED,
            );
            expect(moneyWrites()).toEqual([]);
            expect(refusals()).toEqual([
              'scheduler_fence_refused job=quest_provisional_score_reconciliation',
            ]);
            expect(await leaseRecord()).toMatchObject({
              owner_token: 'another-runner',
            });
            expect((await leaseRecord())?.fenced_writes).toBeUndefined();
          },
        );
      });

      describe('an admin "Refresh from partner" carries no fence', () => {
        it('on a process that holds no lock: the month refresh and the per-id refresh write as today, and nothing reads or writes scheduler_locks', async () => {
          // Another process holds the scheduler lock.
          const other = takeover.owner();
          expect(await other.tryAcquire()).toBe(true);
          await seedOrders();
          const { involve, jobs } = build(durableJournal);
          involve.getConversionRange.mockResolvedValueOnce(page([rejection()]));
          involve.getConversionAll.mockResolvedValueOnce(page([approval()]));
          const month = ORDERED_AT.toISOString().slice(0, 7);
          sent.length = 0;

          // The two calls the admin money operations make.
          await jobs.reconcileInvolveHistoricalCohorts({
            cohorts: [month],
            reReadOpenTakeBack: true,
          });
          await jobs.syncConversionByConversionId(
            String(PENDING.conversion_id),
          );

          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_TAKEN_BACK);
          expect(await orderState(PENDING._id)).toEqual(PENDING_APPROVED);
          expect(lockCommands()).toEqual([]);
          expect(refusals()).toEqual([]);
        });

        it('beside a fenced run whose lock was lost: the admin write lands while the run write is refused', async () => {
          await takeover.hold();
          await seedOrders();
          const { involve, jobs, tasks } = build(durableJournal);
          const read = pausedRead(page([rejection()]));
          involve.getConversionRange.mockImplementationOnce(read.read);
          involve.getConversionAll.mockResolvedValueOnce(page([approval()]));

          const run = tasks.handleCron();
          await read.reached;
          await takeover.takeOver();
          sent.length = 0;
          // While the stale run waits on the partner, an admin refreshes the
          // other order.
          await jobs.syncConversionByConversionId(
            String(PENDING.conversion_id),
          );
          expect(await orderState(PENDING._id)).toEqual(PENDING_APPROVED);
          expect(lockCommands()).toEqual([]);
          read.release();

          await expect(run).resolves.toBeUndefined();
          expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_UNTOUCHED);
          expect(refusals()).toEqual([
            'scheduler_fence_refused job=partner_pull',
          ]);
        });
      });

      it('with SCHEDULER_LOCK_ENABLED unset: the three jobs write as today, nothing reads or writes scheduler_locks, and no lease write is added', async () => {
        delete process.env.SCHEDULER_LOCK_ENABLED;
        const source = jest.fn(() => null);
        registerSchedulerFenceSource(source);
        await seedOrders();
        await seedQuest();
        const { involve, tasks, rePull } = build(durableJournal);
        involve.getConversionRange.mockResolvedValueOnce(
          page([rejection(), approval()]),
        );
        involve.getConversionAll.mockResolvedValueOnce(
          page([questApproval(150)]),
        );
        sent.length = 0;

        await expect(tasks.handleCron()).resolves.toBeUndefined();
        await expect(
          tasks.handleHistoricalReconciliation(),
        ).resolves.toBeUndefined();
        await expect(rePull().reconcileOnce(RE_PULL_AT)).resolves.toBe(1);

        expect(await orderState(CONFIRMED._id)).toEqual(CONFIRMED_TAKEN_BACK);
        expect(await orderState(PENDING._id)).toEqual(PENDING_APPROVED);
        expect(await orderState(QUEST_ORDER._id)).toEqual(PENDING_APPROVED);
        expect(source).not.toHaveBeenCalled();
        expect(lockCommands()).toEqual([]);
        expect(refusals()).toEqual([]);
        // The re-pull's lease writes are today's: take, start the cycle,
        // renew before the call, checkpoint, close the cycle. None runs in a
        // transaction, and no transaction writes the lease.
        expect(
          leaseWrites().map((command) => [command.name, command.txn]),
        ).toEqual([
          ['findAndModify', null],
          ['update', null],
          ['update', null],
          ['update', null],
          ['update', null],
        ]);
        expect(leaseWrites().some((command) => command.inc.length > 0)).toBe(
          false,
        );
        expect((await leaseRecord())?.fenced_writes).toBeUndefined();
        for (const writes of transactions()) {
          expect(writes[0]).not.toMatch(/scheduler_locks|quest_provisional/);
        }
      });
    });
  },
);
