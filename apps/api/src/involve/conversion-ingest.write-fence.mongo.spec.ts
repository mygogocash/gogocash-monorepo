import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { registerSchedulerLockHolder } from 'src/common/legacy-cron-gate';
import type { PartnerStatusReceipt } from 'src/common/partner-paid';
import {
  WriteFenceLostError,
  captureSchedulerFence,
  registerSchedulerFenceSource,
  runWithWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import {
  SchedulerLock,
  SchedulerLockSchema,
} from 'src/common/scheduler-lock/scheduler-lock.schema';
import { SCHEDULER_LOCK_KEY } from 'src/common/scheduler-lock/scheduler-lock.service';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  type ConversionLifecycleOptions,
  QuestConversionLifecycleService,
} from 'src/quest-task-engine/conversion-lifecycle.service';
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
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { schedulerLockTakeover } from 'src/test-support/scheduler-lock-takeover';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

/**
 * #6358 Part 2 A3, on a REAL replica set: the conversion ingest carries the
 * scheduler write fence. A write made inside `runWithWriteFence` (the pull
 * jobs, from A4 on) passes the fence and a hook to the lifecycle:
 *
 * - task-v2 path: the hook runs first inside the lifecycle transaction, on
 *   every attempt. Its first write is the fence check, then the first
 *   cashback lock, then the take-back line and marker, so all of them and
 *   the status commit together or not at all. A refused fence writes none.
 *   A database error on the lock aborts the notice (founder decision Q3,
 *   "Yes, delay it"). A duplicate on the line key is retried once, never
 *   read as a merchant-order conflict.
 * - legacy path (no transaction): `assertHeld()` before the hook and before
 *   each conversion write, and the update guard is on whatever
 *   CONVERSION_UPDATE_GUARD_ENABLED says. A database error on the first
 *   lock delays the notice here too, before any write ("Q3 legacy: A").
 * - the second lock runs in its own short transaction whose first write is
 *   the fence check (founder decision Q2, "B: own short tx"); the stamps
 *   before it stay outside any transaction and fail as today.
 * - no fence (a postback, an admin write, SCHEDULER_LOCK_ENABLED off): the
 *   writes and transactions are today's, and the lifecycle gets the very
 *   options object the caller passed.
 *
 * Two lock owners and a forced expiry (`schedulerLockTakeover`), as the
 * fence spec and the B, C and D takeover specs do. Every command is
 * recorded with the transaction it ran in.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI. Run it
 * with `npm run test:mongo -w gogocash-api --
 * src/involve/conversion-ingest.write-fence.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type Doc = Record<string, unknown>;
type Sent = { op: string; collection: string; txn: string | null };
type Receipt = { outcome?: string; partnerReversalRefused?: boolean };

const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify']);
const USER = 'aaaaaaaaaaaaaaaaaaaa6358';
const ROW_ID = new Types.ObjectId('64b0000000000000000a6358');
const CONVERSION_ID = 635803;
const TAKE_BACK_KEY = `partner-reversal:${String(ROW_ID)}:1:take_back`;
const ORDERED_AT = new Date('2026-10-20T00:00:00.000Z');
const STORED_AT = new Date('2026-10-20T00:05:00.000Z');
const LOCKED_AT = new Date('2026-10-21T00:00:00.000Z');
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
  'PAID_ONLY_WITHDRAW_FROM',
  'UPSIZE_MAX_CAP_ENFORCE_FROM',
] as const;

const pull = (): ConversionLifecycleOptions => ({
  adapter: 'authoritative_pull',
  authoritative: true,
});

/** A Confirmed Involve purchase: approved, 170 payout, saved terms 20% / cap 50. */
function storedRow(over: Doc = {}): Doc {
  return {
    _id: ROW_ID,
    conversion_id: CONVERSION_ID,
    source: 'involve',
    offer_id: 10,
    merchant_id: 77,
    offer_name: 'Lazada TH - CPS',
    user_id: new Types.ObjectId(USER),
    aff_sub1: `user_id:${USER}`,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 1200,
    payout: 170,
    base_payout: 170,
    bonus_payout: 0,
    terms_fee_percent: 20,
    terms_max_cap: 50,
    datetime_conversion: ORDERED_AT,
    createdAt: STORED_AT,
    updatedAt: STORED_AT,
    ...over,
  };
}

/** The same order already locked at Confirmed (50 THB of 170). */
const lockedRow = (over: Doc = {}): Doc =>
  storedRow({
    locked_cashback: 50,
    locked_payout: 170,
    locked_at: LOCKED_AT,
    ...over,
  });

/** The partner's notice for that order; a rejection unless `over` says. */
function notice(over: Doc = {}): Doc {
  return {
    conversion_id: CONVERSION_ID,
    offer_id: 10,
    merchant_id: 77,
    source: 'involve',
    offer_name: 'Lazada TH - CPS',
    aff_sub1: `user_id:${USER}`,
    conversion_status: 'rejected',
    currency: 'THB',
    sale_amount: 1200,
    payout: 170,
    base_payout: 170,
    bonus_payout: 0,
    datetime_conversion: ORDERED_AT,
    ...over,
  };
}

/** The take-back line a postback writes for this order, as `takeBack` does. */
function postbackLine(): Doc {
  return {
    user_id: new Types.ObjectId(USER),
    type: 'debit',
    amount: 50,
    currency: 'THB',
    reason: 'Lazada TH - CPS notice: The store did not confirm this order',
    partner_reversal: {
      kind: 'take_back',
      conversion_object_id: ROW_ID,
      conversion_id: String(CONVERSION_ID),
      source: 'involve',
      episode: 1,
      partner_status: 'rejected',
      reason_type: 'other',
      brand: 'Lazada TH - CPS',
    },
    admin_id: 'system:partner-reversal',
    admin_name: 'Partner notice (automatic)',
    idempotency_key: TAKE_BACK_KEY,
    idempotency_effect_hash: 'b'.repeat(64),
    createdAt: LOCKED_AT,
    updatedAt: LOCKED_AT,
  };
}

/** A database error a write can answer with: not transient, so never retried. */
function dbError(message: string): Error {
  return new mongoose.mongo.MongoServerError({
    message,
    code: 50,
    codeName: 'MaxTimeMSExpired',
  });
}

describeLocalMongo(
  'the conversion ingest carries the write fence (real replica set, #6358 Part 2 A3)',
  () => {
    jest.setTimeout(60_000);
    const database = `ingest_write_fence_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let conversions: AnyModel;
    let lines: AnyModel;
    let offers: AnyModel;
    let deeplinks: AnyModel;
    let users: AnyModel;
    let fees: AnyModel;
    let lockModel: Model<SchedulerLock>;
    let takeover: ReturnType<typeof schedulerLockTakeover>;
    /** Every write, fence check and lock read this connection sent, in order. */
    const sent: Sent[] = [];
    const saved: Partial<Record<(typeof SWITCHES)[number], string>> = {};

    /** What the command did, in this spec's words, or null for a plain read. */
    function labelOf(name: string, command: Doc): string | null {
      const collection = command[name];
      if (typeof collection !== 'string') return null;
      const update =
        name === 'update'
          ? (command.updates as Array<{ u?: Doc }> | undefined)?.[0]?.u
          : name === 'findAndModify'
            ? (command.update as Doc | undefined)
            : undefined;
      const set = Object.keys(
        (update && !Array.isArray(update) ? update.$set : null) ?? {},
      );
      if (collection === 'scheduler_locks') {
        if (name === 'find') return 'held';
        const inc = (
          update && !Array.isArray(update) ? update.$inc : null
        ) as Doc | null;
        if (name === 'update' && inc && 'fenced_writes' in inc) return 'fence';
        return `lock-service ${name}`;
      }
      if (!WRITES.has(name)) return null;
      if (collection === 'conversions') {
        if (set.includes('locked_cashback')) return 'lock';
        if (set.includes('partner_reversal_open_at')) return 'marker';
        if (set.includes('partner_status')) return 'partner_word';
        if (set.includes('partner_approved_at')) return 'approved_at';
        if (name === 'findAndModify') return 'status';
        return `conversions ${name}`;
      }
      if (collection === 'walletadjustments' && name === 'insert') {
        return 'line';
      }
      return `${collection} ${name}`;
    }

    const isWrite = (command: Sent) =>
      command.op !== 'held' && !command.op.startsWith('lock-service');
    const ops = (commands: Sent[]) => commands.map((command) => command.op);
    const writes = (commands: Sent[]) => ops(commands.filter(isWrite));
    /** The commands of each transaction, in the order the transactions began. */
    function transactions(): Sent[][] {
      const byTxn = new Map<string, Sent[]>();
      for (const command of sent) {
        if (command.txn === null) continue;
        byTxn.set(command.txn, [...(byTxn.get(command.txn) ?? []), command]);
      }
      return [...byTxn.values()];
    }
    const lockRecord = () =>
      lockModel
        .findById(SCHEDULER_LOCK_KEY)
        .lean<SchedulerLock & { fenced_writes?: number }>();

    /** The ingest with the real lifecycle, on task-v2 or the legacy path. */
    function buildIngest(
      durableJournal: boolean,
      lineStore: unknown = lines,
    ): {
      ingest: ConversionIngestService;
      lifecycle: QuestConversionLifecycleService;
    } {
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
      // The 15 positional arguments: the Fee Structure is the 14th and the
      // line store the 15th, so the lock and the take-back can run.
      const ingest = new ConversionIngestService(
        conversions as never,
        offers as never,
        new MongoConversionIngestAdapter(
          offers as never,
          deeplinks as never,
          conversions as never,
          undefined as never,
          lineStore as never,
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
        lineStore as never,
      );
      return { ingest, lifecycle };
    }

    async function send(
      ingest: ConversionIngestService,
      payload: Doc,
      options: ConversionLifecycleOptions = pull(),
    ): Promise<Receipt> {
      const receipt: Receipt = {};
      const partner: PartnerStatusReceipt = {
        network: 'involve',
        word: String(payload.conversion_status),
      };
      await ingest.upsertConversion(
        payload,
        options,
        partner,
        receipt as never,
      );
      return receipt;
    }

    /** One write the way a fenced job makes it: the fence captured at the start of its run. */
    const underFence = <T>(work: () => Promise<T>): Promise<T> =>
      runWithWriteFence(captureSchedulerFence(), work);

    async function stateOf() {
      const row = await conversions.collection.findOne({ _id: ROW_ID });
      return {
        status: row?.conversion_status,
        payout: row?.payout,
        locked: row?.locked_cashback ?? null,
        marker: row?.partner_reversal_open_at instanceof Date,
        count: row?.partner_reversal_count ?? 0,
        lines: await lines.collection.countDocuments({}),
        transitions: await connection
          .collection('quest_conversion_transitions')
          .countDocuments({}),
        quarantined: await connection
          .collection('quest_conversion_quarantine')
          .countDocuments({}),
      };
    }

    /** A Confirmed order nobody has touched yet. */
    const UNTOUCHED = {
      status: 'approved',
      payout: 170,
      locked: null,
      marker: false,
      count: 0,
      lines: 0,
      transitions: 0,
      quarantined: 0,
    };

    /** Every conversions `updateOne` whose update matches fails with `error`. */
    function failConversionUpdates(
      matches: (update: Doc) => boolean,
      error: Error,
    ): jest.SpyInstance {
      const real = conversions.updateOne.bind(conversions);
      return jest
        .spyOn(conversions, 'updateOne')
        .mockImplementation(((filter: Doc, update: Doc, options?: Doc) =>
          matches(update ?? {})
            ? Promise.reject(error)
            : real(filter, update, options)) as never);
    }

    function logSpies() {
      return {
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
    }
    const logLines = (spy: jest.SpyInstance) =>
      spy.mock.calls.map((call) => String(call[0]));

    beforeAll(async () => {
      for (const key of SWITCHES) saved[key] = process.env[key];
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database.',
        );
      }
      connection.getClient().on('commandStarted', (event) => {
        const command = event.command as Doc;
        const op = labelOf(event.commandName, command);
        if (op === null) return;
        // A retryable write outside a transaction carries a txnNumber too;
        // only a command inside a transaction says `autocommit: false`.
        const lsid = command.lsid as
          { id?: { toString(encoding: 'hex'): string } } | undefined;
        sent.push({
          op,
          collection: String(command[event.commandName]),
          txn:
            command.autocommit === false
              ? `${lsid?.id?.toString('hex')}:${String(command.txnNumber)}`
              : null,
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
      lockModel = connection.model<SchedulerLock>(
        SchedulerLock.name,
        SchedulerLockSchema,
      );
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
      // The unique `{ user_id, idempotency_key }` index a duplicate line needs.
      await lines.createIndexes();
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
      for (const key of SWITCHES) delete process.env[key];
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      process.env.PARTNER_REVERSAL_LINE_ENABLED = '1';
      process.env.CASHBACK_LOCK_ENABLED = '1';
      takeover = schedulerLockTakeover(lockModel);
      sent.length = 0;
    });

    afterEach(async () => {
      await takeover.stopAll();
      registerSchedulerFenceSource(null);
      registerSchedulerLockHolder(null);
      jest.restoreAllMocks();
    });

    describe('task-v2 path', () => {
      it('fence held: a reversal of a Confirmed order writes the first lock, the line and the marker in one transaction whose first write is the fence check', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest } = buildIngest(true);
        const logs = logSpies();
        sent.length = 0;

        const receipt = await underFence(() => send(ingest, notice()));

        expect(receipt).toEqual({
          outcome: 'ignored_regression',
          partnerReversalRefused: true,
        });
        expect(await stateOf()).toEqual({
          ...UNTOUCHED,
          locked: 50,
          marker: true,
          count: 1,
          lines: 1,
        });
        expect(transactions().map(writes)).toEqual([
          ['fence', 'lock', 'line', 'marker'],
        ]);
        // Nothing of the notice was written outside that transaction.
        expect(writes(sent.filter((command) => command.txn === null))).toEqual(
          [],
        );
        expect((await lockRecord())?.fenced_writes).toBe(1);
        // Logged once, after the commit.
        expect(logLines(logs.log)).toContain(
          `cashback_locked conversion_id=${CONVERSION_ID} stage=before_write`,
        );
        expect(
          logLines(logs.warn).filter((line) =>
            line.startsWith('partner_reversal_take_back '),
          ),
        ).toEqual([
          `partner_reversal_take_back source=involve conversion_id=${CONVERSION_ID} episode=1 currency=THB`,
        ]);
      });

      it('fence held: a failure injected after the line (its marker) leaves no line, marker, lock or status change, and the error reaches the caller', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest } = buildIngest(true);
        const injected = dbError('injected after the line');
        failConversionUpdates(
          (update) =>
            'partner_reversal_open_at' in ((update.$set as Doc) ?? {}),
          injected,
        );
        const logs = logSpies();
        sent.length = 0;

        await expect(underFence(() => send(ingest, notice()))).rejects.toBe(
          injected,
        );

        expect(await stateOf()).toEqual(UNTOUCHED);
        expect((await lockRecord())?.fenced_writes).toBeUndefined();
        // The line and the lock were sent, in the transaction that aborted.
        expect(transactions().map(writes)).toEqual([['fence', 'lock', 'line']]);
        expect(logLines(logs.error)).toEqual([
          `partner_reversal_failed source=involve conversion_id=${CONVERSION_ID} error=MongoServerError`,
        ]);
        // The lock that was rolled back is never logged as locked.
        expect(logLines(logs.log)).not.toContain(
          `cashback_locked conversion_id=${CONVERSION_ID} stage=before_write`,
        );
      });

      it('takeover before the write: nothing is written and WriteFenceLostError reaches the caller', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest } = buildIngest(true);
        const fence = captureSchedulerFence();
        await takeover.takeOver();
        sent.length = 0;

        await expect(
          runWithWriteFence(fence, () => send(ingest, notice())),
        ).rejects.toBeInstanceOf(WriteFenceLostError);

        expect(await stateOf()).toEqual(UNTOUCHED);
        // The refused fence check was the only write sent.
        expect(writes(sent)).toEqual(['fence']);
      });

      it('fence held, a database error on the first lock (Q3): the notice is not written, the error reaches the caller, and the order waits for the next pull', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest } = buildIngest(true);
        const injected = dbError('the lock write timed out');
        failConversionUpdates(
          (update) => 'locked_cashback' in ((update.$set as Doc) ?? {}),
          injected,
        );
        const logs = logSpies();
        sent.length = 0;

        // The partner raises the amount of the Confirmed order.
        await expect(
          underFence(() =>
            send(
              ingest,
              notice({ conversion_status: 'approved', payout: 200 }),
            ),
          ),
        ).rejects.toBe(injected);

        expect(await stateOf()).toEqual(UNTOUCHED);
        expect((await lockRecord())?.fenced_writes).toBeUndefined();
        expect(writes(sent)).toEqual(['fence']);
        expect(logLines(logs.warn)).toContain(
          `cashback_lock_failed conversion_id=${CONVERSION_ID} stage=before_write reason=MongoServerError notice=delayed`,
        );
      });

      it('fence held, a postback commits the same line and its marker while the transaction is open: the write conflicts, the retry answers take_back_repeat, one line', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(lockedRow());
        let raced = false;
        const lineStore = {
          findOne: (...args: unknown[]) =>
            (lines.findOne as (...a: unknown[]) => unknown)(...args),
          create: async (...args: unknown[]) => {
            if (!raced) {
              raced = true;
              // The postback, outside any transaction, after this
              // transaction read that the line was not there.
              await lines.collection.insertOne(postbackLine());
              await conversions.collection.updateOne(
                { _id: ROW_ID },
                {
                  $set: {
                    partner_reversal_open_at: LOCKED_AT,
                    partner_reversal_count: 1,
                  },
                },
              );
            }
            return (lines.create as (...a: unknown[]) => unknown)(...args);
          },
        };
        const { ingest } = buildIngest(true, lineStore);
        const claimOwner = jest.spyOn(
          QuestConversionLifecycleService.prototype as never,
          'merchantOrderClaimOwner',
        );
        const logs = logSpies();
        sent.length = 0;

        const receipt = await underFence(() => send(ingest, notice()));

        expect(receipt).toEqual({
          outcome: 'ignored_regression',
          partnerReversalRefused: true,
        });
        expect(await stateOf()).toEqual({
          ...UNTOUCHED,
          locked: 50,
          marker: true,
          count: 1,
          lines: 1,
        });
        expect(claimOwner).not.toHaveBeenCalled();
        expect(transactions().map(writes)).toEqual([
          ['fence', 'line'],
          ['fence'],
        ]);
        expect(logLines(logs.log)).toEqual(
          expect.arrayContaining([
            `partner_reversal_take_back_repeat source=involve conversion_id=${CONVERSION_ID} episode=1`,
          ]),
        );
      });

      it('fence held, a duplicate on the line key raised inside the transaction: retried once, answered from the line already written, never read as a merchant-order conflict', async () => {
        await takeover.hold();
        // A postback wrote the take-back line and stopped before its marker.
        await conversions.collection.insertOne(lockedRow());
        await lines.collection.insertOne(postbackLine());
        // The first attempt's reads of the line miss it, so its insert
        // meets the unique key: E11000 from the server, in the transaction.
        let missLine = true;
        const lineStore = {
          findOne: (filter: Doc, ...rest: unknown[]) =>
            (lines.findOne as (...a: unknown[]) => unknown)(
              missLine && filter?.idempotency_key === TAKE_BACK_KEY
                ? { _id: new Types.ObjectId() }
                : filter,
              ...rest,
            ),
          create: async (...args: unknown[]) => {
            try {
              return await (lines.create as (...a: unknown[]) => unknown)(
                ...args,
              );
            } finally {
              missLine = false;
            }
          },
        };
        const { ingest } = buildIngest(true, lineStore);
        // Read as a merchant-order claim, the duplicate would park the
        // notice as a conflict with another order.
        const claimOwner = jest
          .spyOn(
            QuestConversionLifecycleService.prototype as never,
            'merchantOrderClaimOwner',
          )
          .mockResolvedValue('different' as never);
        const logs = logSpies();
        sent.length = 0;

        const receipt = await underFence(() => send(ingest, notice()));

        expect(receipt).toEqual({
          outcome: 'ignored_regression',
          partnerReversalRefused: true,
        });
        expect(await stateOf()).toEqual({
          ...UNTOUCHED,
          locked: 50,
          marker: true,
          count: 1,
          lines: 1,
        });
        expect(claimOwner).not.toHaveBeenCalled();
        expect(transactions().map(writes)).toEqual([
          ['fence', 'line'],
          ['fence', 'marker'],
        ]);
        expect((await lockRecord())?.fenced_writes).toBe(1);
        expect(logLines(logs.warn)).toContain(
          `partner_reversal_take_back source=involve conversion_id=${CONVERSION_ID} episode=1 currency=THB`,
        );
      });

      it('fence held, the same duplicate on the retry too: it reaches the caller after one retry, and nothing is written', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(lockedRow());
        await lines.collection.insertOne(postbackLine());
        const lineStore = {
          findOne: (filter: Doc, ...rest: unknown[]) =>
            (lines.findOne as (...a: unknown[]) => unknown)(
              filter?.idempotency_key === TAKE_BACK_KEY
                ? { _id: new Types.ObjectId() }
                : filter,
              ...rest,
            ),
          create: (...args: unknown[]) =>
            (lines.create as (...a: unknown[]) => unknown)(...args),
        };
        const { ingest } = buildIngest(true, lineStore);
        const claimOwner = jest
          .spyOn(
            QuestConversionLifecycleService.prototype as never,
            'merchantOrderClaimOwner',
          )
          .mockResolvedValue('different' as never);
        logSpies();
        sent.length = 0;

        await expect(
          underFence(() => send(ingest, notice())),
        ).rejects.toMatchObject({ code: 11000 });

        expect(await stateOf()).toEqual({
          ...UNTOUCHED,
          locked: 50,
          lines: 1,
        });
        expect(claimOwner).not.toHaveBeenCalled();
        expect(transactions().map(writes)).toEqual([
          ['fence', 'line'],
          ['fence', 'line'],
        ]);
      });

      it('fence held, a real write conflict on the first attempt (an outside write lands before the lock): the hook runs again, one lock, one line, one marker, one fence count, each logged once', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest } = buildIngest(true);
        const real = conversions.updateOne.bind(conversions);
        let interfered = false;
        jest.spyOn(conversions, 'updateOne').mockImplementation((async (
          filter: Doc,
          update: Doc,
          options?: Doc,
        ) => {
          if (
            !interfered &&
            'locked_cashback' in ((update?.$set as Doc) ?? {})
          ) {
            interfered = true;
            // Another writer, outside any transaction, after this
            // transaction's snapshot: the lock write conflicts.
            await conversions.collection.updateOne(
              { _id: ROW_ID },
              { $set: { outside_write: 1 } },
            );
          }
          return real(filter, update, options);
        }) as never);
        const logs = logSpies();
        sent.length = 0;

        const receipt = await underFence(() => send(ingest, notice()));

        expect(interfered).toBe(true);
        expect(receipt).toEqual({
          outcome: 'ignored_regression',
          partnerReversalRefused: true,
        });
        expect(await stateOf()).toEqual({
          ...UNTOUCHED,
          locked: 50,
          marker: true,
          count: 1,
          lines: 1,
        });
        expect((await lockRecord())?.fenced_writes).toBe(1);
        expect(transactions().map(writes)).toEqual([
          ['fence', 'lock'],
          ['fence', 'lock', 'line', 'marker'],
        ]);
        expect(
          logLines(logs.log).filter((line) =>
            line.startsWith('cashback_locked '),
          ),
        ).toEqual([
          `cashback_locked conversion_id=${CONVERSION_ID} stage=before_write`,
        ]);
        expect(
          logLines(logs.warn).filter((line) =>
            line.startsWith('partner_reversal_take_back '),
          ),
        ).toHaveLength(1);
      });

      it('fence held, a failure injected on the transition insert, after the lock and the status write: neither the lock nor the notice commits', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest } = buildIngest(true);
        const transitionModel =
          connection.models[QuestConversionTransition.name];
        const injected = dbError('injected on the transition insert');
        jest
          .spyOn(transitionModel, 'create')
          .mockRejectedValue(injected as never);
        const logs = logSpies();
        sent.length = 0;

        await expect(
          underFence(() =>
            send(
              ingest,
              notice({ conversion_status: 'approved', payout: 200 }),
            ),
          ),
        ).rejects.toBe(injected);

        expect(await stateOf()).toEqual(UNTOUCHED);
        expect((await lockRecord())?.fenced_writes).toBeUndefined();
        // The lock and the status were sent in the transaction that aborted.
        expect(transactions().map(writes)).toEqual([
          ['fence', 'lock', 'status'],
        ]);
        expect(
          logLines(logs.log).filter((line) => line.startsWith('cashback_')),
        ).toEqual([]);
        expect(
          logLines(logs.warn).filter((line) => line.includes('notice=delayed')),
        ).toEqual([]);
      });

      it('fence held, Q3 is for database errors only: a lock that answers raced lets the notice through and is warned once per stage, after its commit', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest } = buildIngest(true);
        const real = conversions.updateOne.bind(conversions);
        jest.spyOn(conversions, 'updateOne').mockImplementation(((
          filter: Doc,
          update: Doc,
          options?: Doc,
        ) =>
          'locked_cashback' in ((update?.$set as Doc) ?? {})
            ? Promise.resolve({
                acknowledged: true,
                matchedCount: 0,
                modifiedCount: 0,
              })
            : real(filter, update, options)) as never);
        const logs = logSpies();

        const receipt = await underFence(() =>
          send(ingest, notice({ conversion_status: 'approved', payout: 200 })),
        );

        expect(receipt.outcome).toBe('applied');
        expect(await stateOf()).toMatchObject({
          status: 'approved',
          payout: 200,
          locked: null,
        });
        expect(
          logLines(logs.warn).filter((line) => line.includes('reason=raced')),
        ).toEqual([
          `cashback_not_locked conversion_id=${CONVERSION_ID} stage=before_write reason=raced`,
          `cashback_not_locked conversion_id=${CONVERSION_ID} stage=after_write reason=raced`,
        ]);
        expect(
          logLines(logs.warn).filter((line) => line.includes('notice=delayed')),
        ).toEqual([]);
      });

      it('fence held, a duplicate of the notice itself parks it as a merchant-order conflict after the abort: the lock the hook wrote was rolled back, so it is never logged as locked', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest } = buildIngest(true);
        const transitionModel =
          connection.models[QuestConversionTransition.name];
        const duplicate = new mongoose.mongo.MongoServerError({
          message: 'E11000 duplicate key error',
          code: 11000,
        });
        jest
          .spyOn(transitionModel, 'create')
          .mockRejectedValueOnce(duplicate as never);
        jest
          .spyOn(
            QuestConversionLifecycleService.prototype as never,
            'merchantOrderClaimOwner',
          )
          .mockResolvedValue('different' as never);
        jest
          .spyOn(
            QuestConversionLifecycleService.prototype as never,
            'reportMerchantOrderConflict',
          )
          .mockImplementation((() => undefined) as never);
        const logs = logSpies();
        sent.length = 0;

        const receipt = await underFence(() =>
          send(ingest, notice({ conversion_status: 'approved', payout: 200 })),
        );

        expect(receipt.outcome).toBe('quarantined');
        // The transaction that wrote the lock aborted; the last lock, in its
        // own transaction, then locked the order at its stored amount.
        expect(transactions().map(writes)).toEqual([
          ['fence', 'lock', 'status'],
          ['fence', 'lock'],
        ]);
        expect(await stateOf()).toMatchObject({
          status: 'approved',
          payout: 170,
          locked: 50,
          quarantined: 1,
        });
        expect(
          logLines(logs.log).filter((line) =>
            line.startsWith('cashback_locked '),
          ),
        ).toEqual([
          `cashback_locked conversion_id=${CONVERSION_ID} stage=after_write`,
        ]);
      });
    });

    describe('legacy path (no transaction)', () => {
      it('fence held: the lock is held-checked before the first lock, the line and the status write; nothing runs in a transaction', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest } = buildIngest(false);
        sent.length = 0;

        const receipt = await underFence(() => send(ingest, notice()));

        expect(receipt).toEqual({
          outcome: 'ignored_regression',
          partnerReversalRefused: true,
        });
        expect(await stateOf()).toEqual({
          ...UNTOUCHED,
          locked: 50,
          marker: true,
          count: 1,
          lines: 1,
        });
        expect(ops(sent)).toEqual(['held', 'lock', 'held', 'line', 'marker']);
        expect(transactions()).toEqual([]);
      });

      it('takeover before the write: refused before the first write', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest } = buildIngest(false);
        const fence = captureSchedulerFence();
        await takeover.takeOver();
        sent.length = 0;

        await expect(
          runWithWriteFence(fence, () => send(ingest, notice())),
        ).rejects.toBeInstanceOf(WriteFenceLostError);

        expect(await stateOf()).toEqual(UNTOUCHED);
        expect(ops(sent)).toEqual(['held']);
      });

      it.each([
        ['unset', undefined],
        ['"0"', '0'],
      ])(
        'CONVERSION_UPDATE_GUARD_ENABLED %s: a takeover after the check, then a write by the new owner, is caught by the update guard and the old owner is refused',
        async (_label, guardSwitch) => {
          if (guardSwitch !== undefined) {
            process.env.CONVERSION_UPDATE_GUARD_ENABLED = guardSwitch;
          }
          await takeover.hold();
          await conversions.collection.insertOne(
            storedRow({ conversion_status: 'pending', payout: 100 }),
          );
          const { ingest } = buildIngest(false);
          // The old owner's status write was checked; before it lands, the
          // lock changes hands and the new owner writes a newer approval.
          const real = conversions.findOneAndUpdate.bind(conversions);
          let landed = false;
          jest
            .spyOn(conversions, 'findOneAndUpdate')
            .mockImplementation((async (...args: unknown[]) => {
              const update = args[1] as Doc | undefined;
              if (!landed && (update?.$set as Doc)?.conversion_status) {
                landed = true;
                await takeover.takeOver();
                await conversions.updateOne(
                  { _id: ROW_ID },
                  { $set: { conversion_status: 'approved', payout: 150 } },
                );
              }
              return (real as (...a: unknown[]) => unknown)(...args);
            }) as never);
          sent.length = 0;

          await expect(
            underFence(() =>
              send(
                ingest,
                notice({ conversion_status: 'approved', payout: 120 }),
              ),
            ),
          ).rejects.toBeInstanceOf(WriteFenceLostError);

          expect(landed).toBe(true);
          const row = await conversions.collection.findOne({ _id: ROW_ID });
          expect(row).toMatchObject({
            conversion_status: 'approved',
            payout: 150,
          });
          expect(row?.locked_cashback).toBeUndefined();
        },
      );

      it('a takeover after the hook is refused before the merchant-order claim: no claim and no status write', async () => {
        await takeover.hold();
        // An order number makes the approval claim the merchant order.
        await conversions.collection.insertOne(
          storedRow({ conversion_status: 'pending', adv_sub2: 'ORD-635803' }),
        );
        // The hook's line check passes; the lock changes hands while the
        // take-back judge reads the line store.
        let tookOver = false;
        const lineStore = {
          findOne: (...args: unknown[]) => {
            const query = (lines.findOne as (...a: unknown[]) => any)(...args);
            // Only the take-back judge's read of a line key; the compensation
            // read before it passes as it is.
            if ((args[0] as Doc)?.idempotency_key !== TAKE_BACK_KEY) {
              return query;
            }
            return {
              lean: async () => {
                const found = await query.lean();
                if (!tookOver) {
                  tookOver = true;
                  await takeover.takeOver();
                }
                return found;
              },
            };
          },
          create: (...args: unknown[]) =>
            (lines.create as (...a: unknown[]) => unknown)(...args),
        };
        const { ingest } = buildIngest(false, lineStore);
        sent.length = 0;

        await expect(
          underFence(() =>
            send(
              ingest,
              notice({ conversion_status: 'approved', adv_sub2: 'ORD-635803' }),
            ),
          ),
        ).rejects.toBeInstanceOf(WriteFenceLostError);

        expect(tookOver).toBe(true);
        expect(
          await connection
            .collection('conversion_merchant_order_claims')
            .countDocuments(),
        ).toBe(0);
        expect(await stateOf()).toMatchObject({
          status: 'pending',
          locked: null,
        });
        expect(writes(sent)).toEqual([]);
      });

      // Founder decision "Q3 legacy: A" (15 Nov 2026): the legacy path has no
      // transaction to abort, yet a database error on the first lock of a
      // fenced write delays the notice there too, as on task-v2.
      it.each([
        [
          'a partner rejection (it would write a take-back line and its marker)',
          () => notice(),
          { ...UNTOUCHED, locked: 50, marker: true, count: 1, lines: 1 },
        ],
        [
          'a raised amount (it would write the status write)',
          () => notice({ conversion_status: 'approved', payout: 200 }),
          { ...UNTOUCHED, locked: 50, payout: 200 },
        ],
      ])(
        'fence held, a database error on the first lock (Q3 legacy: A), %s: nothing of the notice is written, the error reaches the caller, and the next pull writes it',
        async (_case, payload, written) => {
          await takeover.hold();
          await conversions.collection.insertOne(storedRow());
          const { ingest } = buildIngest(false);
          const injected = dbError('the lock write timed out');
          const failing = failConversionUpdates(
            (update) => 'locked_cashback' in ((update.$set as Doc) ?? {}),
            injected,
          );
          const logs = logSpies();
          sent.length = 0;

          await expect(underFence(() => send(ingest, payload()))).rejects.toBe(
            injected,
          );

          expect(await stateOf()).toEqual(UNTOUCHED);
          expect(
            await connection
              .collection('conversion_merchant_order_claims')
              .countDocuments(),
          ).toBe(0);
          // Only the held check before the hook was sent: the failed lock
          // write never left, and nothing else was written, on any
          // collection, in or out of a transaction.
          expect(ops(sent)).toEqual(['held']);
          expect(transactions()).toEqual([]);
          // The task-v2 delay's line, once, and no fail-open line beside it.
          expect(
            logLines(logs.warn).filter((line) =>
              line.startsWith('cashback_lock_failed'),
            ),
          ).toEqual([
            `cashback_lock_failed conversion_id=${CONVERSION_ID} stage=before_write reason=MongoServerError notice=delayed`,
          ]);

          // The next pull, with the lock working: locked first, then the
          // notice is written as today.
          failing.mockRestore();
          sent.length = 0;
          await underFence(() => send(ingest, payload()));

          expect(await stateOf()).toEqual(written);
          expect(ops(sent).slice(0, 2)).toEqual(['held', 'lock']);
        },
      );

      it.each([
        ['raced', 'warn', () => storedRow(), { locked: null }],
        [
          'payout_zero',
          'log',
          () => storedRow({ payout: 0, base_payout: 0 }),
          // The approval's amount is locked by the last lock.
          { locked: 50 },
        ],
        [
          'no_terms',
          null,
          () => {
            const row = storedRow();
            delete row.terms_fee_percent;
            delete row.terms_max_cap;
            return row;
          },
          { locked: null },
        ],
      ] as const)(
        'fence held, Q3 is for database errors only: a first lock that answers %s lets the notice through, as today',
        async (reason, level, row, after) => {
          await takeover.hold();
          await conversions.collection.insertOne(row());
          const { ingest } = buildIngest(false);
          if (reason === 'raced') {
            const real = conversions.updateOne.bind(conversions);
            jest.spyOn(conversions, 'updateOne').mockImplementation(((
              filter: Doc,
              update: Doc,
              options?: Doc,
            ) =>
              'locked_cashback' in ((update?.$set as Doc) ?? {})
                ? Promise.resolve({
                    acknowledged: true,
                    matchedCount: 0,
                    modifiedCount: 0,
                  })
                : real(filter, update, options)) as never);
          }
          const logs = logSpies();

          const receipt = await underFence(() =>
            send(
              ingest,
              notice({ conversion_status: 'approved', payout: 200 }),
            ),
          );

          // Approved to approved is `duplicate` on the legacy path, and the
          // partner's new amount is still written.
          expect(receipt.outcome).toBe('duplicate');
          expect(await stateOf()).toMatchObject({
            status: 'approved',
            payout: 200,
            ...after,
          });
          if (level) {
            expect(logLines(logs[level])).toContain(
              `cashback_not_locked conversion_id=${CONVERSION_ID} stage=before_write reason=${reason}`,
            );
          }
          expect(
            logLines(logs.warn).filter((line) =>
              line.startsWith('cashback_lock_failed'),
            ),
          ).toEqual([]);
        },
      );

      it('a first insert: a takeover after the hook (during the legacy read) is refused before the insert, and no row is stored', async () => {
        await takeover.hold();
        const { ingest } = buildIngest(false);
        const prototype =
          QuestConversionLifecycleService.prototype as unknown as {
            ingestLegacyOnce: (...args: unknown[]) => Promise<unknown>;
          };
        const realOnce = prototype.ingestLegacyOnce;
        let tookOver = false;
        jest
          .spyOn(prototype, 'ingestLegacyOnce')
          .mockImplementation(async function (this: unknown, ...args) {
            if (!tookOver) {
              tookOver = true;
              await takeover.takeOver();
            }
            return realOnce.apply(this, args);
          });
        sent.length = 0;

        await expect(
          underFence(() =>
            send(ingest, notice({ conversion_status: 'approved' })),
          ),
        ).rejects.toBeInstanceOf(WriteFenceLostError);

        expect(tookOver).toBe(true);
        expect(await conversions.collection.countDocuments({})).toBe(0);
        expect(writes(sent)).toEqual([]);
      });
    });

    describe.each(PATHS)('the second lock (Q2), %s path', (_label, durable) => {
      /** Pending, with saved terms: the approval makes it Confirmed. */
      const pendingRow = () => storedRow({ conversion_status: 'pending' });

      it('fence held: an approval that makes the order Confirmed is locked in its own short transaction whose first write is the fence check; the stamps run outside any transaction', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(pendingRow());
        const { ingest } = buildIngest(durable);
        sent.length = 0;

        const receipt = await underFence(() =>
          send(ingest, notice({ conversion_status: 'approved' })),
        );

        expect(receipt.outcome).toBe(durable ? 'applied' : 'legacy_applied');
        expect(await stateOf()).toMatchObject({
          status: 'approved',
          locked: 50,
        });
        const txns = transactions();
        const lockTxns = txns.filter((txn) =>
          txn.some((command) => command.op === 'lock'),
        );
        expect(lockTxns.map(writes)).toEqual([['fence', 'lock']]);
        expect(txns.map(writes)).toEqual(
          durable
            ? [
                [
                  'fence',
                  'status',
                  'quest_conversion_transitions insert',
                  'quest_outbox insert',
                ],
                ['fence', 'lock'],
              ]
            : [['fence', 'lock']],
        );
        const stamps = sent.filter((command) =>
          ['partner_word', 'approved_at'].includes(command.op),
        );
        expect(ops(stamps)).toContain('partner_word');
        expect(stamps.every((command) => command.txn === null)).toBe(true);
      });

      it('takeover after the notice was written: the second lock is refused, the error reaches the caller, the order stays approved and unlocked', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(pendingRow());
        const { ingest } = buildIngest(durable);
        const prototype = ConversionIngestService.prototype as unknown as {
          recordPartnerStatus: (...args: unknown[]) => Promise<void>;
        };
        const realWord = prototype.recordPartnerStatus;
        jest
          .spyOn(prototype, 'recordPartnerStatus')
          .mockImplementation(async function (this: unknown, ...args) {
            await realWord.apply(this, args);
            await takeover.takeOver();
          });
        sent.length = 0;

        await expect(
          underFence(() =>
            send(ingest, notice({ conversion_status: 'approved' })),
          ),
        ).rejects.toBeInstanceOf(WriteFenceLostError);

        const row = await conversions.collection.findOne({ _id: ROW_ID });
        expect(row).toMatchObject({
          conversion_status: 'approved',
          partner_status: 'approved',
        });
        expect(row?.locked_cashback).toBeUndefined();
        expect(ops(sent)).not.toContain('lock');
        expect(transactions().map(writes).slice(-1)).toEqual([['fence']]);
      });

      it('the partner word still fails as today: its error reaches the caller and the second lock does not run', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(pendingRow());
        const { ingest } = buildIngest(durable);
        const injected = dbError('the partner word write failed');
        jest
          .spyOn(
            ConversionIngestService.prototype as unknown as {
              recordPartnerStatus: () => Promise<void>;
            },
            'recordPartnerStatus',
          )
          .mockRejectedValue(injected);
        sent.length = 0;

        await expect(
          underFence(() =>
            send(ingest, notice({ conversion_status: 'approved' })),
          ),
        ).rejects.toBe(injected);

        expect(await stateOf()).toMatchObject({
          status: 'approved',
          locked: null,
        });
        expect(ops(sent)).not.toContain('lock');
        // The notice itself was written under the fence.
        expect(ops(sent)).toContain(durable ? 'fence' : 'held');
      });

      it('a database error on the second lock is logged once and swallowed: the notice stands, as the unfenced last lock fails open', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(pendingRow());
        const { ingest } = buildIngest(durable);
        let lockWrites = 0;
        const real = conversions.updateOne.bind(conversions);
        jest.spyOn(conversions, 'updateOne').mockImplementation(((
          filter: Doc,
          update: Doc,
          options?: Doc,
        ) => {
          if ('locked_cashback' in ((update?.$set as Doc) ?? {})) {
            lockWrites += 1;
            return Promise.reject(dbError('the last lock write failed'));
          }
          return real(filter, update, options);
        }) as never);
        const logs = logSpies();

        const receipt = await underFence(() =>
          send(ingest, notice({ conversion_status: 'approved' })),
        );

        expect(lockWrites).toBe(1);
        expect(receipt.outcome).toBe(durable ? 'applied' : 'legacy_applied');
        expect(await stateOf()).toMatchObject({
          status: 'approved',
          locked: null,
        });
        expect(
          logLines(logs.warn).filter((line) =>
            line.startsWith('cashback_lock_failed'),
          ),
        ).toEqual([
          `cashback_lock_failed conversion_id=${CONVERSION_ID} stage=after_write reason=MongoServerError`,
        ]);
      });
    });

    describe.each(PATHS)('no fence keeps today, %s path', (_label, durable) => {
      it.each([
        ['SCHEDULER_LOCK_ENABLED unset, inside the run', 'unset'],
        ['a postback while the lock is held', 'postback'],
        ['an admin write while the lock is held', 'admin'],
      ] as const)(
        '%s: the writes and transactions are today, no new option reaches the lifecycle, and nothing reaches scheduler_locks',
        async (_case, mode) => {
          if (mode === 'unset') delete process.env.SCHEDULER_LOCK_ENABLED;
          else await takeover.hold();
          await conversions.collection.insertOne(
            storedRow({ conversion_status: 'pending' }),
          );
          const { ingest, lifecycle } = buildIngest(durable);
          const options: ConversionLifecycleOptions =
            mode === 'postback'
              ? { adapter: 'postback', authoritative: false }
              : mode === 'admin'
                ? { adapter: 'admin', authoritative: true }
                : pull();
          const ingestCall = jest.spyOn(lifecycle, 'ingest');
          sent.length = 0;

          const write = () =>
            send(ingest, notice({ conversion_status: 'approved' }), options);
          await (mode === 'unset'
            ? runWithWriteFence(captureSchedulerFence(), write)
            : write());

          expect(ingestCall).toHaveBeenCalledTimes(1);
          // The very object the caller passed: nothing added to it.
          expect(ingestCall.mock.calls[0][1]).toBe(options);
          expect(Object.keys(options).sort()).toEqual([
            'adapter',
            'authoritative',
          ]);
          expect(
            sent.filter((command) => command.collection === 'scheduler_locks'),
          ).toEqual([]);
          // Today: the lifecycle's own transaction on task-v2, none on legacy.
          expect(transactions().map(writes)).toEqual(
            durable
              ? [
                  [
                    'status',
                    'quest_conversion_transitions insert',
                    'quest_outbox insert',
                  ],
                ]
              : [],
          );
          const locks = sent.filter((command) => command.op === 'lock');
          expect(locks).toHaveLength(1);
          expect(locks[0].txn).toBeNull();
          expect(await stateOf()).toMatchObject({
            status: 'approved',
            locked: 50,
          });
        },
      );

      it('a reversal with no fence: the lifecycle is not called, and the lock, the line and the marker are written outside any transaction, as today', async () => {
        await takeover.hold();
        await conversions.collection.insertOne(storedRow());
        const { ingest, lifecycle } = buildIngest(durable);
        const ingestCall = jest.spyOn(lifecycle, 'ingest');
        sent.length = 0;

        const receipt = await send(ingest, notice());

        expect(receipt).toEqual({
          outcome: 'ignored_regression',
          partnerReversalRefused: true,
        });
        expect(ingestCall).not.toHaveBeenCalled();
        expect(ops(sent)).toEqual(['lock', 'line', 'marker']);
        expect(sent.every((command) => command.txn === null)).toBe(true);
        expect(await stateOf()).toEqual({
          ...UNTOUCHED,
          locked: 50,
          marker: true,
          count: 1,
          lines: 1,
        });
      });

      it.each([
        ['a postback while the lock is held', 'postback'],
        ['an admin write while the lock is held', 'admin'],
        ['SCHEDULER_LOCK_ENABLED unset, inside the run', 'unset'],
      ] as const)(
        '%s, whose lock write fails, is written without the lock, as today (the delay is only for fenced writes)',
        async (_case, mode) => {
          if (mode === 'unset') delete process.env.SCHEDULER_LOCK_ENABLED;
          else await takeover.hold();
          await conversions.collection.insertOne(storedRow());
          const { ingest } = buildIngest(durable);
          failConversionUpdates(
            (update) => 'locked_cashback' in ((update.$set as Doc) ?? {}),
            dbError('the lock write timed out'),
          );
          const options: ConversionLifecycleOptions =
            mode === 'postback'
              ? { adapter: 'postback', authoritative: false }
              : mode === 'admin'
                ? { adapter: 'admin', authoritative: true }
                : pull();
          const logs = logSpies();
          sent.length = 0;

          const write = () =>
            send(
              ingest,
              notice({ conversion_status: 'approved', payout: 200 }),
              options,
            );
          await (mode === 'unset'
            ? runWithWriteFence(captureSchedulerFence(), write)
            : write());

          expect(await stateOf()).toMatchObject({
            status: 'approved',
            payout: 200,
            locked: null,
          });
          // Both locks fail open, each logged once, and neither delays.
          expect(
            logLines(logs.warn).filter((line) =>
              line.startsWith('cashback_lock_failed'),
            ),
          ).toEqual([
            `cashback_lock_failed conversion_id=${CONVERSION_ID} stage=before_write reason=MongoServerError`,
            `cashback_lock_failed conversion_id=${CONVERSION_ID} stage=after_write reason=MongoServerError`,
          ]);
          expect(
            sent.filter((command) => command.collection === 'scheduler_locks'),
          ).toEqual([]);
        },
      );
    });
  },
);
