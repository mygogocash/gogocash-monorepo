import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  runWithWriteFence,
  type WriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import { MongoSchedulerLockAdapter } from 'src/common/scheduler-lock/scheduler-lock.mongo.adapter';
import {
  SchedulerLock,
  SchedulerLockSchema,
} from 'src/common/scheduler-lock/scheduler-lock.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import {
  type AccountClosurePayoutCancelSource,
  findClosurePayoutsOfCancelledDeletions,
  rejectPendingAccountClosurePayout,
} from './account-closure-payout-cancel';
import { MongoAccountClosurePayoutAdapter } from './account-closure-payout.mongo.adapter';
import { AccountClosurePayoutService } from './account-closure-payout.service';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from './schemas/gogopass-benefit-redemption.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from './schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from './schemas/withdraw-fee-coupon.schema';
import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';

/**
 * #6405 Part 20b, PR A: the account-closure payout cancel
 * (`account-closure-payout-cancel.ts`) recorded on main before PR B moves its
 * seven calls behind `AccountClosurePayoutPort` and its transaction onto
 * `TransactionPort`: the daily sweep's read (`distinct` of the unsent closure
 * payouts' members, then the `find` of those whose deletion is neither
 * pending nor done) and the reject's transaction (the payout read, the
 * member lock, the compare-and-set reject, the MyCashback half read and its
 * `updateMany`). Each step calls the helper once (`recordedServiceCalls`) and
 * keeps the call, what it answered or the error it threw, every row change
 * of the seven collections it touches, and every driver command against
 * them, plus every commit and abort.
 *
 * Three steps (40 to 42) run the daily sweep through
 * `AccountClosurePayoutService.sweepCancelledDeletions`, whose `User` and
 * `Withdraw` models PR B takes away: its counts and its log lines are kept
 * too. Its `WithdrawService` is a stand-in that runs the real reject with the
 * same seven dependencies `WithdrawService.rejectAccountClosurePayoutOnCancel`
 * hands it (the rest of `WithdrawService` cannot boot here); the plan's port,
 * `MarketAvailabilityService` and `UserService` are never called by the
 * sweep.
 *
 * WHAT IS ALREADY PINNED ELSEWHERE. `account-closure-payout-cancel.mongo.spec.ts`
 * pins the outcomes and the rows, `account-closure-sweep-takeover.mongo.spec.ts`
 * the fence under a real lock takeover, and
 * `account-closure-sweep-brake.mongo.spec.ts` the master brake. The steps
 * here add the wire text of every command, each command's transaction, the
 * retry after a write conflict, and the arms those specs do not show: a
 * status stored in capitals, a half stored in another spelling, a fee coupon
 * and a GoGoPass slot given back in the same transaction, a coupon whose
 * inventory cannot be restored, an erased member, and a member id stored as
 * text.
 *
 * THE WIRE TEXT. A command is kept whole as the driver sends it (a BSON
 * round trip), apart from the fields that change on every run (`lsid`,
 * `txnNumber`, `$db`, `$clusterTime`, a read concern's `afterClusterTime`).
 * `autocommit: false` and `startTransaction` stay, so whether a read or a
 * write ran in the reject's transaction is part of the recording. The `_id`
 * Mongoose gives a new activity row is written `<new id N>`.
 *
 * THE CLOCK. Date is frozen at 6 Dec 2026 05:00 UTC for every step, so the
 * `updatedAt` the schemas stamp and the activity row's `occurred_at` are
 * fixed. Rows are seeded with the driver, so a row has only the fields the
 * step gives it.
 *
 * THE SWITCHES. `WITHDRAWALS_ENABLED` is unset for every step except where a
 * step sets it to `false` (the harness puts it back after the step). The
 * scheduler fence of steps 18, 19 and 42 is the real `MongoSchedulerLockAdapter`
 * fence of a seeded lock row, handed to the reject with `runWithWriteFence`,
 * so no heartbeat or takeover runs during a step.
 *
 * THE RACE. Step 14's racing write runs at the seam inside the real call:
 * after the reject's payout read resolves, a write through a second
 * connection (which records no command) approves the payout, once. Row
 * changes are read through that second connection too, so the harness's own
 * reads are never in a step's commands.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI:
 * `npm run test:mongo -w gogocash-api -- src/withdraw/account-closure-payout-cancel.recorded.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/account-closure-payout-cancel',
);

/** Untyped on purpose: tsc stays fast and the steps record plain values. */
type AnyModel = Model<any>;
type Doc = Record<string, unknown>;
type CancelDeps = Parameters<typeof rejectPendingAccountClosurePayout>[0];

const NOW = new Date('2026-12-06T05:00:00.000Z');
const STORED = new Date('2026-11-20T03:00:00.000Z');
const ASKED_AGAIN = new Date('2026-12-01T03:00:00.000Z');
const ERASED = new Date('2026-12-02T03:00:00.000Z');
const VOIDED = new Date('2026-11-25T03:00:00.000Z');

const KEY = ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY;

const COLLECTIONS = {
  withdraws: 'withdraws',
  users: 'users',
  activity: 'admin_activity_events',
  gogopass: 'gogopass_benefit_redemptions',
  couponRedemptions: 'withdraw_fee_coupon_redemptions',
  coupons: 'withdraw_fee_coupons',
  locks: 'scheduler_locks',
} as const;
/** The pseudo collection a commit or an abort is logged under. */
const TRANSACTION = '$transaction';

// --- ids: `64052b`, a group, then a counter -----------------------------

function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `64052b${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`,
  );
}
const memberId = (n: number) => fixedId(1, n);
const payoutId = (n: number) => fixedId(2, n);
const halfId = (n: number) => fixedId(3, n);
const COUPON = fixedId(4, 1);
const COUPON_REDEMPTION = fixedId(4, 2);
const GOGOPASS_REDEMPTION = fixedId(4, 3);
const MEMBERSHIP = fixedId(4, 4);
const member = (n: number) => memberId(n).toHexString();

const LOCK_KEY = 'recorded-closure-sweep';
const HELD = {
  lockKey: LOCK_KEY,
  ownerToken: 'owner-20b-a',
  counter: 3,
  incarnation: 'incarnation-20b-a',
  callTimeoutMs: 5_000,
} as const;

// --- fixtures ------------------------------------------------------------

/** A member whose deletion was cancelled: neither pending nor done. */
function memberRow(n: number, over: Doc = {}): Doc {
  return {
    _id: memberId(n),
    market: 'TH',
    withdraw_lock_seq: 0,
    deletion_requested_at: null,
    deletion_scheduled_for: null,
    createdAt: STORED,
    updatedAt: STORED,
    ...over,
  };
}

/** Member `owner`'s closure payout `n`, fee-free, in `status`. */
function payoutRow(n: number, owner: number, status: string, over: Doc = {}) {
  return {
    _id: payoutId(n),
    user_id: memberId(owner),
    idempotency_key: KEY,
    method: 'bank_transfer',
    status,
    currency: 'THB',
    amount_net: 1234.56,
    amount_total: 1234.56,
    withdraw_fee_final: 0,
    account_closure_payout: true,
    createdAt: STORED,
    updatedAt: STORED,
    ...over,
  };
}

/** A MyCashback half `n` of payout `parent`, live unless `over` voids it. */
function halfRow(
  n: number,
  parent: number,
  owner: number,
  status: string,
  over: Doc = {},
) {
  return {
    _id: halfId(n),
    user_id: memberId(owner),
    parent_withdraw_id: payoutId(parent),
    mycashback_voided_at: null,
    method: 'bank_transfer',
    status,
    currency: 'THB',
    amount_total: 100,
    createdAt: STORED,
    updatedAt: STORED,
    ...over,
  };
}

/** The seeded scheduler lock; the held fence matches it unless `over` moves it on. */
function lockRow(over: Doc = {}): Doc {
  return {
    _id: LOCK_KEY,
    owner_token: HELD.ownerToken,
    counter: HELD.counter,
    incarnation: HELD.incarnation,
    expires_at: new Date('2026-12-06T06:00:00.000Z'),
    fenced_writes: 0,
    ...over,
  };
}

type Seed = Partial<Record<keyof typeof COLLECTIONS, Doc[]>>;

// --- recorded values -----------------------------------------------------

/**
 * Ids this file stores all start `64052b`. Any other ObjectId was made during
 * the step (the `_id` Mongoose gives a new activity row), so it is written as
 * `<new id N>`, numbered in the order the step first sent it. Reset per step.
 */
const newIds = new Map<string, string>();
function idLabel(hex: string): unknown {
  if (hex.startsWith('64052b')) return { $oid: hex };
  let label = newIds.get(hex);
  if (!label) {
    label = `<new id ${newIds.size + 1}>`;
    newIds.set(hex, label);
  }
  return label;
}

/** A value as the recordings keep it: ids and dates tagged. */
function wirePlain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (Array.isArray(value)) return value.map((item) => wirePlain(item));
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return idLabel(bson.toHexString());
    }
    if (bson._bsontype === 'Long' || bson._bsontype === 'Timestamp') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    if (bson._bsontype) return { $bson: bson._bsontype };
    const out: Doc = {};
    for (const [field, inner] of Object.entries(value as Doc)) {
      out[field] = wirePlain(inner);
    }
    return out;
  }
  return value;
}

/** The driver fields that change on every run, and so are left out. */
const PER_RUN_FIELDS = new Set(['lsid', 'txnNumber', '$db', '$clusterTime']);

function keep(command: Doc): unknown {
  const kept: Doc = {};
  for (const [field, value] of Object.entries(command)) {
    if (PER_RUN_FIELDS.has(field)) continue;
    if (field === 'readConcern' && value && typeof value === 'object') {
      const concern = { ...(value as Doc) };
      if ('afterClusterTime' in concern) {
        concern.afterClusterTime = '<cluster time>';
      }
      kept.readConcern = concern;
      continue;
    }
    kept[field] = value;
  }
  // The wire form: what the server received, not Mongoose's objects.
  const { BSON } = mongoose.mongo;
  return wirePlain(
    BSON.deserialize(BSON.serialize(kept, { ignoreUndefined: false })),
  );
}

/** One driver command as the recording keeps it; a commit or abort under `$transaction`. */
function wireCommand(commandName: string, command: Doc): unknown[] {
  if (
    commandName === 'commitTransaction' ||
    commandName === 'abortTransaction'
  ) {
    return [{ collection: TRANSACTION, command: keep(command) }];
  }
  const collection = command[commandName];
  if (typeof collection !== 'string') return [];
  return [{ collection, command: keep(command) }];
}

/** What the call answered, or the error it threw with the database name scrubbed. */
function caught(
  run: () => Promise<unknown>,
  database: () => string,
): Promise<unknown> {
  return run().then(
    (returned) => ({ returned: wirePlain(returned) }),
    (error: unknown) => {
      const err = error instanceof Error ? error : new Error('unknown error');
      return {
        threw: err.name,
        code: (err as { code?: unknown }).code ?? null,
        message: err.message.split(database()).join('<database>'),
      };
    },
  );
}

/** Nest `Logger` lines at the three levels the sweep writes, in call order. */
function serviceLogLines(): EffectSource {
  const levels = ['log', 'warn', 'error'] as const;
  let spies: jest.SpyInstance[] = [];
  const lines: string[][] = [];
  return {
    begin() {
      lines.length = 0;
      spies = levels.map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((...args: unknown[]) => {
            lines.push([level, ...args.map((part) => String(part))]);
          }),
      );
    },
    end() {
      for (const spy of spies) spy.mockRestore();
      spies = [];
      return lines.splice(0);
    },
  };
}

describeLocalMongo(
  '#6405 Part 20b PR A: the account-closure payout cancel, recorded at helper level',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    /** A second client: seeds, the race and row reads that record no command. */
    let quiet: Connection;
    let database = '';
    let withdraws: AnyModel;
    let users: AnyModel;
    let deps: CancelDeps;
    let locks: MongoSchedulerLockAdapter;
    let savedBrake: string | undefined;

    const conn = () => connection;
    const quietConn = () => quiet;

    const rowsOf = (
      collection: string,
      options: { omitInsertedId?: boolean } = {},
    ): EffectSource => changedRowsIn(quietConn, collection, options);

    const replay = recordedServiceCalls(RECORDINGS_DIR, {
      effects: {
        withdraws: rowsOf(COLLECTIONS.withdraws),
        users: rowsOf(COLLECTIONS.users),
        activity: rowsOf(COLLECTIONS.activity, { omitInsertedId: true }),
        gogopass: rowsOf(COLLECTIONS.gogopass),
        couponRedemptions: rowsOf(COLLECTIONS.couponRedemptions),
        coupons: rowsOf(COLLECTIONS.coupons),
        locks: rowsOf(COLLECTIONS.locks),
        logs: serviceLogLines(),
        commands: mongoCommandLog(
          conn,
          [...Object.values(COLLECTIONS), TRANSACTION],
          wireCommand,
        ),
      },
    });

    beforeAll(async () => {
      savedBrake = process.env.WITHDRAWALS_ENABLED;
      delete process.env.WITHDRAWALS_ENABLED;
      database = `recorded_closure_cancel_${process.pid}_${Date.now()}`;
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      quiet = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (connection.db!.databaseName !== database || !hello.setName) {
        throw new Error('This suite needs a loopback replica set.');
      }
      withdraws = connection.model(Withdraw.name, WithdrawSchema) as AnyModel;
      users = connection.model(User.name, UserSchema) as AnyModel;
      const activity = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      const gogopass = connection.model(
        GoGoPassBenefitRedemption.name,
        GoGoPassBenefitRedemptionSchema,
      ) as AnyModel;
      const couponRedemptions = connection.model(
        WithdrawFeeCouponRedemption.name,
        WithdrawFeeCouponRedemptionSchema,
      ) as AnyModel;
      const coupons = connection.model(
        WithdrawFeeCoupon.name,
        WithdrawFeeCouponSchema,
      ) as AnyModel;
      const lockModel = connection.model<SchedulerLock>(
        SchedulerLock.name,
        SchedulerLockSchema,
      );
      for (const model of Object.values(connection.models)) {
        await model.createCollection();
      }
      locks = new MongoSchedulerLockAdapter(lockModel);
      // The dependencies WithdrawService.rejectAccountClosurePayoutOnCancel
      // hands the reject (#6405 Part 20b: the port's adapter and the
      // transaction runner in place of the two models and the connection).
      deps = {
        store: closureStore(withdraws),
        transactions: new MongoTransactionAdapter(connection),
        adminActivity: new AdminActivityService(
          new MongoAdminActivityAdapter(activity as never),
        ),
        goGoPassBenefitRedemptionModel: gogopass,
        withdrawFeeCouponRedemptionModel: couponRedemptions,
        withdrawFeeCouponModel: coupons,
      } as unknown as CancelDeps;
    });

    afterAll(async () => {
      jest.useRealTimers();
      if (savedBrake === undefined) delete process.env.WITHDRAWALS_ENABLED;
      else process.env.WITHDRAWALS_ENABLED = savedBrake;
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await quiet?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    /** Only Date is faked: the driver's timers run as usual. */
    function freezeDate(): void {
      jest.useFakeTimers({
        now: NOW,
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

    /** Empties the seven collections and stores this step's rows with the driver. */
    async function seed(rows: Seed): Promise<void> {
      freezeDate();
      newIds.clear();
      for (const [key, name] of Object.entries(COLLECTIONS)) {
        const collection = quiet.collection(name);
        await collection.deleteMany({});
        const docs = rows[key as keyof typeof COLLECTIONS] ?? [];
        if (docs.length > 0) await collection.insertMany(docs);
      }
    }

    /** The reject as WithdrawService calls it, under `fence` when one is given. */
    function reject(
      userId: string,
      source?: AccountClosurePayoutCancelSource,
      options: { fence?: WriteFence; deps?: CancelDeps } = {},
    ): Promise<unknown> {
      // An absent source is the helper's default ('cancel'), as the
      // member's own cancel calls it.
      const run = () =>
        rejectPendingAccountClosurePayout(options.deps ?? deps, userId, source);
      return caught(
        () => (options.fence ? runWithWriteFence(options.fence, run) : run()),
        () => database,
      );
    }

    function sweepRead(): Promise<unknown> {
      return caught(
        () => findClosurePayoutsOfCancelledDeletions(closureStore(withdraws)),
        () => database,
      );
    }

    /**
     * The port's MongoDB adapter over `withdrawModel` and the members (#6405
     * Part 20b); the cancel never reads the saved methods.
     */
    function closureStore(
      withdrawModel: AnyModel,
    ): MongoAccountClosurePayoutAdapter {
      return new MongoAccountClosurePayoutAdapter(
        users,
        withdrawModel,
        {} as never,
      );
    }

    /** The service with the port's adapter and a WithdrawService that runs the real reject. */
    function sweepService(): AccountClosurePayoutService {
      const withdrawService = {
        rejectAccountClosurePayoutOnCancel: (
          userId: string,
          source?: AccountClosurePayoutCancelSource,
        ) => rejectPendingAccountClosurePayout(deps, userId, source),
      };
      return new AccountClosurePayoutService(
        closureStore(withdraws),
        withdrawService as never,
        {} as never,
        {} as never,
      );
    }

    /**
     * `model` with a racing writer at one seam: after the first
     * `findOne(...).session(...).lean().exec()` resolves, `race` runs once,
     * then the read's answer goes back to the reject.
     */
    function raceAfterFirstFindOne(
      model: AnyModel,
      race: () => Promise<unknown>,
    ): AnyModel {
      let armed = true;
      return new Proxy(model, {
        get(target, prop) {
          const value: unknown = Reflect.get(target, prop, target);
          if (typeof value !== 'function') return value;
          if (prop !== 'findOne' && prop !== 'find') return value.bind(target);
          return (...args: unknown[]) => {
            const query = value.apply(target, args) as {
              exec: () => Promise<unknown>;
            };
            const exec = query.exec.bind(query);
            query.exec = async () => {
              const found = await exec();
              if (armed) {
                armed = false;
                await race();
              }
              return found;
            };
            return query;
          };
        },
      }) as AnyModel;
    }

    // --- the reject: rejected -------------------------------------------

    it('01-pending-payout-and-its-live-half-are-rejected-in-one-transaction', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          // Another member's pending closure payout, stored before the payout
          // under reject: a compare-and-set that drops its `_id` match takes
          // this row first (no indexes are built), and the rows show it.
          payoutRow(2, 2, 'pending'),
          payoutRow(1, 1, 'pending'),
          halfRow(1, 1, 1, 'pending'),
          // A voided half and a released half: neither moves.
          halfRow(2, 1, 1, 'pending', { mycashback_voided_at: VOIDED }),
          halfRow(3, 1, 1, 'rejected'),
          // This member's own ordinary withdrawal: not read as the closure
          // payout.
          payoutRow(3, 1, 'pending', {
            idempotency_key: 'withdraw:ordinary-20b',
            account_closure_payout: false,
          }),
        ],
      });
      await replay(
        '01-pending-payout-and-its-live-half-are-rejected-in-one-transaction',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    it('02-payout-awaiting-payout-details-with-no-half-is-rejected', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'awaiting_payout_details')],
      });
      await replay(
        '02-payout-awaiting-payout-details-with-no-half-is-rejected',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    it('03-fee-coupon-and-gogopass-slot-are-given-back-in-the-same-transaction', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending', { coupon_id: COUPON })],
        couponRedemptions: [
          {
            _id: COUPON_REDEMPTION,
            withdraw_id: payoutId(1),
            coupon_id: COUPON,
            user_id: memberId(1),
            code_snapshot: 'CLOSE20B',
            createdAt: STORED,
            updatedAt: STORED,
          },
        ],
        coupons: [
          {
            _id: COUPON,
            code: 'CLOSE20B',
            quantity_total: 10,
            quantity_used: 2,
            createdAt: STORED,
            updatedAt: STORED,
          },
        ],
        gogopass: [
          {
            _id: GOGOPASS_REDEMPTION,
            user_id: memberId(1),
            membership_id: MEMBERSHIP,
            withdraw_id: payoutId(1),
            benefit_key: 'free_withdrawal',
            period_start: new Date('2026-11-01T00:00:00.000Z'),
            period_end: new Date('2026-12-01T00:00:00.000Z'),
            slot: 1,
            discount_amount: 15,
            createdAt: STORED,
            updatedAt: STORED,
          },
        ],
      });
      await replay(
        '03-fee-coupon-and-gogopass-slot-are-given-back-in-the-same-transaction',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    it('11-status-stored-in-capitals-is-read-as-pending-and-matched-as-stored', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'Pending '), halfRow(1, 1, 1, 'Pending ')],
      });
      await replay(
        '11-status-stored-in-capitals-is-read-as-pending-and-matched-as-stored',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    // --- the reject: nothing to take back -------------------------------

    it('04-second-cancel-after-a-reject-writes-nothing', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending'), halfRow(1, 1, 1, 'pending')],
      });
      await replay(
        '04-second-cancel-after-a-reject-writes-nothing',
        { reject: member(1), after: 'a first reject' },
        () => reject(member(1)),
        async () => {
          await rejectPendingAccountClosurePayout(deps, member(1));
          newIds.clear();
        },
      );
    });

    it('05-returned-payout-is-already-released', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'returned')],
      });
      await replay(
        '05-returned-payout-is-already-released',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    it('06-approved-payout-is-left', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'approved'), halfRow(1, 1, 1, 'approved')],
      });
      await replay('06-approved-payout-is-left', { reject: member(1) }, () =>
        reject(member(1)),
      );
    });

    it('07-paid-payout-is-left', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'paid')],
      });
      await replay('07-paid-payout-is-left', { reject: member(1) }, () =>
        reject(member(1)),
      );
    });

    it('08-member-with-no-closure-payout-is-absent', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          payoutRow(2, 2, 'pending'),
          payoutRow(3, 1, 'pending', {
            idempotency_key: 'withdraw:ordinary-20b',
            account_closure_payout: false,
          }),
        ],
      });
      await replay(
        '08-member-with-no-closure-payout-is-absent',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    it('09-member-who-asked-to-delete-again-keeps-the-payout', async () => {
      await seed({
        users: [
          memberRow(1, {
            deletion_requested_at: ASKED_AGAIN,
            deletion_scheduled_for: new Date('2026-12-31T03:00:00.000Z'),
          }),
        ],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      await replay(
        '09-member-who-asked-to-delete-again-keeps-the-payout',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    it('10-erased-member-keeps-the-payout', async () => {
      await seed({
        users: [memberRow(1, { anonymized_at: ERASED })],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      await replay(
        '10-erased-member-keeps-the-payout',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    // --- the reject: refused, nothing committed -------------------------

    it('12-half-in-another-reserved-status-refuses-the-whole-reject', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending'), halfRow(1, 1, 1, 'approved')],
      });
      await replay(
        '12-half-in-another-reserved-status-refuses-the-whole-reject',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    it('13-half-stored-in-another-spelling-is-not-matched-and-refuses-the-reject', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'Pending'), halfRow(1, 1, 1, 'pending')],
      });
      await replay(
        '13-half-stored-in-another-spelling-is-not-matched-and-refuses-the-reject',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    it('14-accountant-approving-between-the-read-and-the-write-is-retried-and-left', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      let raced = false;
      const racing = {
        ...deps,
        store: closureStore(
          raceAfterFirstFindOne(withdraws, async () => {
            raced = true;
            await quiet
              .collection(COLLECTIONS.withdraws)
              .updateOne(
                { _id: payoutId(1) },
                { $set: { status: 'approved' } },
              );
          }),
        ),
      } as CancelDeps;
      await replay(
        '14-accountant-approving-between-the-read-and-the-write-is-retried-and-left',
        { reject: member(1), race: 'approved after the payout read' },
        async () => {
          const out = await reject(member(1), undefined, { deps: racing });
          expect(raced).toBe(true);
          return out;
        },
      );
    });

    it('20-coupon-whose-inventory-cannot-be-restored-aborts-the-reject', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending', { coupon_id: COUPON })],
        couponRedemptions: [
          {
            _id: COUPON_REDEMPTION,
            withdraw_id: payoutId(1),
            coupon_id: COUPON,
            user_id: memberId(1),
            code_snapshot: 'CLOSE20B',
            createdAt: STORED,
            updatedAt: STORED,
          },
        ],
        coupons: [
          {
            _id: COUPON,
            code: 'CLOSE20B',
            quantity_total: 10,
            quantity_used: 0,
            createdAt: STORED,
            updatedAt: STORED,
          },
        ],
      });
      await replay(
        '20-coupon-whose-inventory-cannot-be-restored-aborts-the-reject',
        { reject: member(1) },
        () => reject(member(1)),
      );
    });

    it('21-member-id-that-is-not-an-id-throws-before-any-command', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      await replay(
        '21-member-id-that-is-not-an-id-throws-before-any-command',
        { reject: 'not-a-member-id' },
        () => reject('not-a-member-id'),
      );
    });

    // --- the reject: the daily sweep's source, brake and fence ----------

    it('15-daily-sweep-reject-names-its-source', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending'), halfRow(1, 1, 1, 'pending')],
      });
      await replay(
        '15-daily-sweep-reject-names-its-source',
        { reject: member(1), source: 'daily_sweep' },
        () => reject(member(1), 'daily_sweep'),
      );
    });

    it('16-daily-sweep-reject-with-the-brake-set-aborts-and-writes-nothing', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending'), halfRow(1, 1, 1, 'pending')],
      });
      await replay(
        '16-daily-sweep-reject-with-the-brake-set-aborts-and-writes-nothing',
        {
          reject: member(1),
          source: 'daily_sweep',
          WITHDRAWALS_ENABLED: 'false',
        },
        () => reject(member(1), 'daily_sweep'),
        async () => {
          process.env.WITHDRAWALS_ENABLED = 'false';
        },
      );
    });

    it('17-member-cancel-with-the-brake-set-still-rejects', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      await replay(
        '17-member-cancel-with-the-brake-set-still-rejects',
        { reject: member(1), source: 'cancel', WITHDRAWALS_ENABLED: 'false' },
        () => reject(member(1), 'cancel'),
        async () => {
          process.env.WITHDRAWALS_ENABLED = 'false';
        },
      );
    });

    it('18-daily-sweep-reject-under-a-held-fence-writes-the-fence-first', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
        locks: [lockRow()],
      });
      await replay(
        '18-daily-sweep-reject-under-a-held-fence-writes-the-fence-first',
        { reject: member(1), source: 'daily_sweep', fence: HELD },
        () =>
          reject(member(1), 'daily_sweep', { fence: locks.heldFence(HELD) }),
      );
    });

    it('19-daily-sweep-reject-under-a-lost-fence-writes-nothing', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
        // Another process took the lock over: the counter moved on.
        locks: [
          lockRow({
            owner_token: 'owner-20b-b',
            counter: HELD.counter + 1,
            incarnation: 'incarnation-20b-b',
          }),
        ],
      });
      await replay(
        '19-daily-sweep-reject-under-a-lost-fence-writes-nothing',
        { reject: member(1), source: 'daily_sweep', fence: HELD },
        () =>
          reject(member(1), 'daily_sweep', { fence: locks.heldFence(HELD) }),
      );
    });

    // --- the daily sweep's read -----------------------------------------

    it('30-sweep-read-finds-the-unsent-payouts-of-cancelled-deletions', async () => {
      await seed({
        users: [
          memberRow(1),
          memberRow(2),
          memberRow(3, { deletion_requested_at: ASKED_AGAIN }),
          // Erased in the live shape: anonymized, the deletion cleared. Only
          // the read's `anonymized_at: null` drops this member.
          memberRow(4, { anonymized_at: ERASED }),
          memberRow(5),
          memberRow(6),
          memberRow(7),
          memberRow(8),
        ],
        withdraws: [
          payoutRow(1, 1, 'pending'),
          payoutRow(2, 2, 'awaiting_payout_details'),
          payoutRow(3, 3, 'pending'),
          payoutRow(4, 4, 'pending'),
          payoutRow(5, 5, 'approved'),
          payoutRow(6, 6, 'rejected'),
          payoutRow(7, 7, 'pending', {
            idempotency_key: 'withdraw:ordinary-20b',
            account_closure_payout: false,
          }),
          // A member id stored as text, and one no member row holds.
          payoutRow(8, 8, 'pending', { user_id: member(8) }),
          payoutRow(9, 9, 'pending'),
        ],
      });
      await replay(
        '30-sweep-read-finds-the-unsent-payouts-of-cancelled-deletions',
        { sweepRead: true },
        () => sweepRead(),
      );
    });

    it('31-sweep-read-with-no-unsent-payout-reads-no-member', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [payoutRow(1, 1, 'approved'), payoutRow(2, 2, 'rejected')],
      });
      await replay(
        '31-sweep-read-with-no-unsent-payout-reads-no-member',
        { sweepRead: true },
        () => sweepRead(),
      );
    });

    it('32-sweep-read-skips-a-member-id-stored-as-text', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending', { user_id: member(1) })],
      });
      await replay(
        '32-sweep-read-skips-a-member-id-stored-as-text',
        { sweepRead: true },
        () => sweepRead(),
      );
    });

    it('33-sweep-read-then-reject-each-then-read-again-finds-nothing', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          payoutRow(1, 1, 'pending'),
          halfRow(1, 1, 1, 'pending'),
          payoutRow(2, 2, 'awaiting_payout_details'),
        ],
      });
      await replay(
        '33-sweep-read-then-reject-each-then-read-again-finds-nothing',
        { sweepRead: true, thenRejectEach: 'daily_sweep', thenSweepRead: true },
        async () => {
          const first = (await sweepRead()) as { returned?: string[] };
          const rejected: unknown[] = [];
          for (const userId of first.returned ?? []) {
            rejected.push(await reject(userId, 'daily_sweep'));
          }
          const again = await sweepRead();
          return { first, rejected, again };
        },
      );
    });

    // --- the daily sweep through the service ----------------------------

    it('40-service-sweep-rejects-each-found-payout-and-counts-a-refused-one-as-failed', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          payoutRow(1, 1, 'pending'),
          payoutRow(2, 2, 'pending'),
          halfRow(2, 2, 2, 'approved'),
        ],
      });
      await replay(
        '40-service-sweep-rejects-each-found-payout-and-counts-a-refused-one-as-failed',
        { sweepCancelledDeletions: true },
        () =>
          caught(
            () => sweepService().sweepCancelledDeletions(),
            () => database,
          ),
      );
    });

    it('41-service-sweep-with-the-brake-set-reads-nothing', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [payoutRow(1, 1, 'pending')],
      });
      await replay(
        '41-service-sweep-with-the-brake-set-reads-nothing',
        { sweepCancelledDeletions: true, WITHDRAWALS_ENABLED: 'false' },
        () =>
          caught(
            () => sweepService().sweepCancelledDeletions(),
            () => database,
          ),
        async () => {
          process.env.WITHDRAWALS_ENABLED = 'false';
        },
      );
    });

    it('42-service-sweep-under-a-lost-fence-stops-at-the-first-reject', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [payoutRow(1, 1, 'pending'), payoutRow(2, 2, 'pending')],
        locks: [
          lockRow({
            owner_token: 'owner-20b-b',
            counter: HELD.counter + 1,
            incarnation: 'incarnation-20b-b',
          }),
        ],
      });
      await replay(
        '42-service-sweep-under-a-lost-fence-stops-at-the-first-reject',
        { sweepCancelledDeletions: true, fence: HELD },
        () =>
          caught(
            () =>
              runWithWriteFence(locks.heldFence(HELD), () =>
                sweepService().sweepCancelledDeletions(),
              ),
            () => database,
          ),
      );
    });
  },
);
