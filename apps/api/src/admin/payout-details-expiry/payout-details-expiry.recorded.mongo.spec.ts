import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  runWithWriteFence,
  type WriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import { MongoSchedulerLockAdapter } from 'src/common/scheduler-lock/scheduler-lock.mongo.adapter';
import {
  SchedulerLock,
  SchedulerLockSchema,
} from 'src/common/scheduler-lock/scheduler-lock.schema';
import type {
  NotificationDispatchInput,
  NotificationDispatchStatus,
  NotificationService,
} from 'src/notification/notification.service';
import type {
  OpsAlertService,
  OpsAlertStatus,
} from 'src/ops-alert/ops-alert.service';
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
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import {
  WithdrawFeeCouponRedemption,
  WithdrawFeeCouponRedemptionSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { PayoutDetailsExpiryService } from './payout-details-expiry.service';

/**
 * #6405 Part Q1c, PR A: the payout-details expiry job
 * (`PayoutDetailsExpiryService.sweep`) recorded on main before PR B moves its
 * sixteen `Withdraw` and `User` model calls behind a port and the ending's
 * transaction onto `TransactionPort`. Each step runs one daily tick
 * (`recordedServiceCalls`) and keeps the call, what it answered or the error
 * it threw, every row change of the seven collections it touches, every
 * driver command against them (every commit and abort included), the member
 * notices and ops alerts it dispatched, and its log lines.
 *
 * The steps cover every call: the held-member aggregate and account read,
 * the four passes' reads (`find` with its sort and limit), the stamp,
 * restamp, notice record, reminder claim, held-clock clear and refused-notice
 * clear (`updateOne` compare-and-sets), the ending's transaction
 * (`findOneAndUpdate`, the MyCashback half `find` and `updateMany`, with the
 * reservation release the shared helper sends in it), the primary re-read
 * after a failed ending, the held sample, and the dry run's counts.
 *
 * WHAT IS ALREADY PINNED ELSEWHERE. `payout-details-expiry.service.spec.ts`
 * pins the decisions on stand-ins, `payout-details-expiry.takeover.mongo.spec.ts`
 * the fence under a real lock takeover, and
 * `payout-details-expiry.brake.mongo.spec.ts` the master brake. The steps
 * here add the wire text of every command, each command's transaction, the
 * retry after a write conflict, and the arms those specs do not show: a
 * notice record the server refuses, a half stored in capitals, a fee coupon
 * and a GoGoPass slot given back with the reject, a coupon whose inventory
 * cannot be restored, a primary re-read that fails, and a request with no
 * member on file.
 *
 * THE WIRE TEXT. A command is kept whole as the driver sends it, in MongoDB
 * Extended JSON with its BSON types (`promoteValues: false`,
 * `relaxed: false`), so an Int32, a Double and a Long stay distinct and field
 * order is kept. The fields that change on every run (`lsid`, `txnNumber`,
 * `$db`, `$clusterTime`, a read concern's `afterClusterTime`) are left out;
 * `autocommit: false` and `startTransaction` stay, so whether a read or a
 * write ran in the ending's transaction is part of the recording. The `_id`
 * Mongoose gives a new activity row is written `<new id N>`. An `$in` or
 * `$nin` list of ids is kept sorted: the service builds the held members'
 * list from a `$group` answer, whose order MongoDB does not promise (lesson
 * 2026-11-18, "a group output has no order"), and an id list's order never
 * changes what a filter matches.
 *
 * THE CLOCK. Date is frozen at 7 Dec 2026 23:10 UTC (06:10 on 8 Dec in
 * Bangkok, the daily run) for every step, and the same instant is the tick's
 * `now`, so the deadline a stamp writes (the end of 23 Dec in Bangkok,
 * 2026-12-23T17:00Z), the notice time the job writes after a send and the
 * activity row's `occurred_at` are fixed. Rows are seeded with the driver, so
 * a row has only the fields the step gives it.
 *
 * THE STAND-INS. `NotificationService.dispatch` answers `sent` unless the
 * step scripts another answer (or a throw) for that call; its calls are kept
 * as `notices`. `OpsAlertService.dispatch` answers `sent`; its calls are kept
 * as `alerts`. `AdminActivityService` is the real one on its Mongo adapter.
 *
 * THE SWITCHES. `WITHDRAWALS_ENABLED` is unset for every step except where a
 * step sets it to `false` (the harness puts it back after the step). The
 * scheduler fence of steps 42 and 43 is the real `MongoSchedulerLockAdapter`
 * fence of a seeded lock row, handed to the sweep with `runWithWriteFence`,
 * so no heartbeat or takeover runs during a step.
 *
 * THE SEAMS. A racing write runs through a second connection (which records
 * no command), once, at a seam inside the real call: after the stamp pass's
 * read (step 03), before the ending's session opens (step 35), or after the
 * ending's half read inside its transaction (steps 36 and 41). Row changes
 * are read through that second connection too, so the harness's own reads
 * are never in a step's commands. Step 04's refusal is a real one: a
 * collection validator the server enforces, set and taken away around the
 * call. Step 38's failing re-read is thrown before the driver, so it sends no
 * command; its effect is the alert's `unconfirmed` flag.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI:
 * `npm run test:mongo -w gogocash-api -- src/admin/payout-details-expiry/payout-details-expiry.recorded.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDINGS_DIR = path.join(
  __dirname,
  '../../test-support/recorded/admin-payout-details-expiry',
);

/** Untyped on purpose: tsc stays fast and the steps record plain values. */
type AnyModel = Model<any>;
type Doc = Record<string, unknown>;

const AWAITING = 'awaiting_payout_details';

/** The daily run: 06:10 on 8 Dec 2026 in Bangkok. */
const NOW = new Date('2026-12-07T23:10:00.000Z');
const STORED = new Date('2026-11-20T03:00:00.000Z');
const ASKED = new Date('2026-11-21T03:00:00.000Z');
const ASKED_AGAIN = new Date('2026-12-07T22:00:00.000Z');
const VOIDED = new Date('2026-11-25T03:00:00.000Z');
const LATER = new Date('2026-12-07T23:05:00.000Z');

/** The deadline a stamp at NOW writes: the end of 23 Dec in Bangkok. */
const DEADLINE_TODAY = new Date('2026-12-23T17:00:00.000Z');
/** Yesterday's stamp: the end of 22 Dec in Bangkok, so its notice is late. */
const DEADLINE_YESTERDAY = new Date('2026-12-22T17:00:00.000Z');
/** A deadline that passed at the start of 8 Dec in Bangkok. */
const PASSED = new Date('2026-12-07T17:00:00.000Z');
/** A notice 15 days and one hour before PASSED: the expiry guard passes. */
const ON_TIME_NOTICE = new Date('2026-11-22T16:00:00.000Z');
/** A notice 10 days before PASSED: the expiry guard refuses. */
const LATE_NOTICE = new Date('2026-11-27T17:00:00.000Z');
/** About 2 days 18 hours after NOW: inside the 4-day reminder lead. */
const DUE_IN_THREE_DAYS = new Date('2026-12-10T17:00:00.000Z');
/** About 4 days 18 hours after NOW: outside the reminder lead. */
const DUE_IN_FIVE_DAYS = new Date('2026-12-12T17:00:00.000Z');
/** The notice of a deadline three or five days ahead, sent on time. */
const TOLD = new Date('2026-11-25T16:00:00.000Z');
const REMINDED = new Date('2026-12-06T23:10:00.000Z');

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

// --- ids: `6405c1`, a group, then a counter -----------------------------

const ID_PREFIX = '6405c1';
function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `${ID_PREFIX}${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`,
  );
}
const memberId = (n: number) => fixedId(1, n);
const requestId = (n: number) => fixedId(2, n);
const halfId = (n: number) => fixedId(3, n);
const COUPON = fixedId(4, 0xa1);
const COUPON_REDEMPTION = fixedId(4, 0xb2);
const GOGOPASS_REDEMPTION = fixedId(4, 0xc3);
const MEMBERSHIP = fixedId(4, 0xd4);

const LOCK_KEY = 'recorded-payout-details-expiry';
const HELD = {
  lockKey: LOCK_KEY,
  ownerToken: 'owner-q1c-a',
  counter: 3,
  incarnation: 'incarnation-q1c-a',
  callTimeoutMs: 5_000,
} as const;

// --- fixtures ------------------------------------------------------------

/** Member `n`, with a verified email unless `over` changes it. */
function memberRow(n: number, over: Doc = {}): Doc {
  return {
    _id: memberId(n),
    email: `member-${n}@example.test`,
    email_verified: true,
    createdAt: STORED,
    updatedAt: STORED,
    ...over,
  };
}

/**
 * Member `owner`'s bank transfer `n`, awaiting payout details since ASKED,
 * with no clock yet. 1,234.56 THB less a 15 THB fee.
 */
function requestRow(n: number, owner: number, over: Doc = {}): Doc {
  return {
    _id: requestId(n),
    user_id: memberId(owner),
    method: 'bank_transfer',
    status: AWAITING,
    currency: 'THB',
    amount_total: 1234.56,
    amount_net: 1219.56,
    withdraw_fee_final: 15,
    payout_correction_requested_at: ASKED,
    createdAt: STORED,
    updatedAt: STORED,
    ...over,
  };
}

/** A MyCashback half `n` of request `parent`, awaiting and live unless `over` says. */
function halfRow(n: number, parent: number, owner: number, over: Doc = {}) {
  return {
    _id: halfId(n),
    user_id: memberId(owner),
    parent_withdraw_id: requestId(parent),
    mycashback_voided_at: null,
    method: 'bank_transfer',
    status: AWAITING,
    currency: 'THB',
    amount_total: 100.005,
    createdAt: STORED,
    updatedAt: STORED,
    ...over,
  };
}

/** The clock of a request past its deadline whose notice was on time. */
const OVERDUE: Doc = {
  payout_correction_expires_at: PASSED,
  payout_correction_noticed_at: ON_TIME_NOTICE,
};

function couponRows(quantityUsed: number): Seed {
  return {
    couponRedemptions: [
      {
        _id: COUPON_REDEMPTION,
        withdraw_id: requestId(1),
        coupon_id: COUPON,
        user_id: memberId(1),
        code_snapshot: 'EXPIRYQ1C',
        createdAt: STORED,
        updatedAt: STORED,
      },
    ],
    coupons: [
      {
        _id: COUPON,
        code: 'EXPIRYQ1C',
        quantity_total: 10,
        quantity_used: quantityUsed,
        createdAt: STORED,
        updatedAt: STORED,
      },
    ],
  };
}

/** The seeded scheduler lock; the held fence matches it unless `over` moves it on. */
function lockRow(over: Doc = {}): Doc {
  return {
    _id: LOCK_KEY,
    owner_token: HELD.ownerToken,
    counter: HELD.counter,
    incarnation: HELD.incarnation,
    expires_at: new Date('2026-12-08T00:10:00.000Z'),
    fenced_writes: 0,
    ...over,
  };
}

type Seed = Partial<Record<keyof typeof COLLECTIONS, Doc[]>>;

// --- recorded values -----------------------------------------------------

/**
 * Ids this file stores all start `6405c1`. Any other ObjectId was made during
 * the step (the `_id` Mongoose gives a new activity row), so it is written as
 * `<new id N>`, numbered in the order the step first sent it. Reset per step.
 */
const newIds = new Map<string, string>();
function idLabel(hex: string): unknown {
  if (hex.startsWith(ID_PREFIX)) return { $oid: hex };
  let label = newIds.get(hex);
  if (!label) {
    label = `<new id ${newIds.size + 1}>`;
    newIds.set(hex, label);
  }
  return label;
}

/** A plain value as the recordings keep it: ids and dates tagged. */
function wirePlain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map((item) => wirePlain(item));
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return idLabel(bson.toHexString());
    }
    if (bson._bsontype) return { $bson: bson._bsontype, value: String(value) };
    const out: Doc = {};
    for (const [field, inner] of Object.entries(value as Doc)) {
      out[field] = wirePlain(inner);
    }
    return out;
  }
  return value;
}

/** An `{ $oid }` id of a Extended JSON value, or null. */
function oidOf(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value as Doc);
  const hex = (value as Doc).$oid;
  return keys.length === 1 && typeof hex === 'string' ? hex : null;
}

/**
 * Labels the ids a step minted, and sorts an `$in` or `$nin` list that holds
 * only ids (see THE WIRE TEXT above).
 */
function labelled(value: unknown, field = ''): unknown {
  if (Array.isArray(value)) {
    const items =
      (field === '$in' || field === '$nin') &&
      value.length > 1 &&
      value.every((item) => oidOf(item) !== null)
        ? [...value].sort((a, b) => oidOf(a)!.localeCompare(oidOf(b)!))
        : value;
    return items.map((item) => labelled(item));
  }
  if (value && typeof value === 'object') {
    const hex = oidOf(value);
    if (hex !== null) return idLabel(hex);
    const out: Doc = {};
    for (const [key, inner] of Object.entries(value as Doc)) {
      out[key] = labelled(inner, key);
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
  // The wire form, BSON types kept: what the server received, not
  // Mongoose's objects.
  const { BSON } = mongoose.mongo;
  const wire = BSON.deserialize(
    BSON.serialize(kept, { ignoreUndefined: false }),
    { promoteValues: false },
  );
  return labelled(BSON.EJSON.serialize(wire, { relaxed: false }));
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

/**
 * What the sweep answered, or the error it threw with the database name
 * scrubbed and, for the fence and brake errors, the counts it carries.
 */
function caught(
  run: () => Promise<unknown>,
  database: () => string,
): Promise<unknown> {
  return run().then(
    (returned) => ({ returned: wirePlain(returned) }),
    (error: unknown) => {
      const err = error instanceof Error ? error : new Error('unknown error');
      const counts = (err as { counts?: unknown }).counts;
      return {
        threw: err.name,
        constructor: err.constructor.name,
        code: (err as { code?: unknown }).code ?? null,
        message: err.message.split(database()).join('<database>'),
        ...(counts === undefined ? {} : { counts: wirePlain(counts) }),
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

/** A scripted status, dispatch hook returning a status, or thrown error. */
type Answer<Status> = Status | (() => Status) | Error;

/**
 * A stand-in's `dispatch`: keeps every input, and answers the next scripted
 * answer, or `sent` when none is left.
 */
function dispatchStandIn<Status extends string>(defaultStatus: Status) {
  const calls: unknown[] = [];
  const answers: Answer<Status>[] = [];
  const effect: EffectSource = {
    begin() {
      calls.length = 0;
    },
    end() {
      answers.length = 0;
      return calls.splice(0);
    },
  };
  return {
    effect,
    script(...next: Answer<Status>[]) {
      answers.push(...next);
    },
    dispatch: async (input: unknown) => {
      calls.push(wirePlain(input));
      const answer = answers.shift() ?? defaultStatus;
      if (answer instanceof Error) throw answer;
      return { status: typeof answer === 'function' ? answer() : answer };
    },
  };
}

describeLocalMongo(
  '#6405 Part Q1c PR A: the payout-details expiry job, recorded at service level',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    /** A second client: seeds, the races and row reads that record no command. */
    let quiet: Connection;
    let database = '';
    let withdraws: AnyModel;
    let users: AnyModel;
    let gogopass: AnyModel;
    let couponRedemptions: AnyModel;
    let coupons: AnyModel;
    let adminActivity: AdminActivityService;
    let locks: MongoSchedulerLockAdapter;
    let savedBrake: string | undefined;

    const notices = dispatchStandIn<NotificationDispatchStatus>('sent');
    const alerts = dispatchStandIn<OpsAlertStatus>('sent');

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
        notices: notices.effect,
        alerts: alerts.effect,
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
      database = `recorded_payout_expiry_${process.pid}_${Date.now()}`;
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
      gogopass = connection.model(
        GoGoPassBenefitRedemption.name,
        GoGoPassBenefitRedemptionSchema,
      ) as AnyModel;
      couponRedemptions = connection.model(
        WithdrawFeeCouponRedemption.name,
        WithdrawFeeCouponRedemptionSchema,
      ) as AnyModel;
      coupons = connection.model(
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
      adminActivity = new AdminActivityService(
        new MongoAdminActivityAdapter(activity as never),
      );
    });

    afterAll(async () => {
      jest.useRealTimers();
      if (savedBrake === undefined) delete process.env.WITHDRAWALS_ENABLED;
      else process.env.WITHDRAWALS_ENABLED = savedBrake;
      try {
        await connection?.dropDatabase().catch(() => undefined);
      } finally {
        await connection?.close();
        await quiet?.close();
      }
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

    async function dispatchNotice(input: NotificationDispatchInput) {
      if (input.event === 'withdrawal.payout_details_expired') {
        // Read outside the transaction so the recording pins when the reject is visible.
        const parent = await quietWithdraws().findOne<{ status: string }>(
          { _id: new Types.ObjectId(input.occurrenceId) },
          { projection: { status: 1, _id: 0 } },
        );
        return notices.dispatch({
          ...input,
          parentStatusAtDispatch: parent?.status ?? null,
        });
      }
      return notices.dispatch(input);
    }

    /** The service as the module builds it, with a model or connection swapped in. */
    function service(
      over: { withdraws?: AnyModel; connection?: Connection } = {},
    ): PayoutDetailsExpiryService {
      return new PayoutDetailsExpiryService(
        (over.withdraws ?? withdraws) as never,
        gogopass as never,
        couponRedemptions as never,
        coupons as never,
        users as never,
        over.connection ?? connection,
        adminActivity,
        { dispatch: dispatchNotice } as unknown as NotificationService,
        { dispatch: alerts.dispatch } as unknown as OpsAlertService,
      );
    }

    /** One daily tick at NOW, under `fence` when one is given. */
    function sweep(
      options: {
        apply?: boolean;
        fence?: WriteFence;
        withdraws?: AnyModel;
        connection?: Connection;
      } = {},
    ): Promise<unknown> {
      const run = () =>
        service(options).sweep({ apply: options.apply ?? true, now: NOW });
      return caught(
        () => (options.fence ? runWithWriteFence(options.fence, run) : run()),
        () => database,
      );
    }

    type Query = {
      exec: () => Promise<unknown>;
      getOptions: () => { session?: unknown };
    };

    /**
     * `model` with one seam on `method`: when a query of it resolves and
     * `when` holds for that query, `action` runs once, then the answer goes
     * back to the service.
     */
    function seamAfter(
      model: AnyModel,
      method: 'find',
      when: (query: Query) => boolean,
      action: () => Promise<unknown>,
    ): AnyModel {
      let armed = true;
      return new Proxy(model, {
        get(target, prop) {
          const value: unknown = Reflect.get(target, prop, target);
          if (typeof value !== 'function') return value;
          if (prop !== method) return value.bind(target);
          return (...args: unknown[]) => {
            const query = value.apply(target, args) as Query;
            const exec = query.exec.bind(query);
            query.exec = async () => {
              const found = await exec();
              if (armed && when(query)) {
                armed = false;
                await action();
              }
              return found;
            };
            return query;
          };
        },
      }) as AnyModel;
    }

    /** True for a query that runs in a session: the ending's half read. */
    const inSession = (query: Query) =>
      query.getOptions().session !== undefined;

    /** `model` whose `findById` rejects with `error` before any command. */
    function failingFindById(model: AnyModel, error: Error): AnyModel {
      return new Proxy(model, {
        get(target, prop) {
          const value: unknown = Reflect.get(target, prop, target);
          if (typeof value !== 'function') return value;
          if (prop !== 'findById') return value.bind(target);
          return (...args: unknown[]) => {
            const query = value.apply(target, args) as Query;
            query.exec = () => Promise.reject(error);
            return query;
          };
        },
      }) as AnyModel;
    }

    /** The connection, with `race` run once before the first session opens. */
    function raceBeforeSession(race: () => Promise<unknown>): Connection {
      let armed = true;
      return new Proxy(connection, {
        get(target, prop) {
          const value: unknown = Reflect.get(target, prop, target);
          if (typeof value !== 'function') return value;
          if (prop !== 'startSession') return value.bind(target);
          return async (...args: unknown[]) => {
            if (armed) {
              armed = false;
              await race();
            }
            return value.apply(target, args);
          };
        },
      });
    }

    const quietWithdraws = () => quiet.collection(COLLECTIONS.withdraws);

    // --- 0x: the stamp pass ------------------------------------------------

    it('01-open-requests-are-stamped-then-noticed-oldest-first-with-their-halves-in-the-amount', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          // Stored first, created second: the pass sorts by createdAt.
          requestRow(1, 1, { createdAt: new Date('2026-11-20T05:00:00.000Z') }),
          requestRow(2, 2, { createdAt: new Date('2026-11-20T04:00:00.000Z') }),
          // Two live halves of request 1, cut after they are summed
          // (100.005 + 0.005 = 100.01), and a voided half left out.
          halfRow(1, 1, 1),
          halfRow(2, 1, 1, { amount_total: 0.005 }),
          halfRow(3, 1, 1, { amount_total: 50, mycashback_voided_at: VOIDED }),
          // Not stamped: another method, another status, and a request
          // stamped and told already, its deadline five days ahead.
          requestRow(3, 1, { method: 'stablecoin' }),
          requestRow(4, 1, { status: 'pending' }),
          requestRow(5, 2, {
            payout_correction_expires_at: DUE_IN_FIVE_DAYS,
            payout_correction_noticed_at: TOLD,
          }),
        ],
      });
      await replay(
        '01-open-requests-are-stamped-then-noticed-oldest-first-with-their-halves-in-the-amount',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    it('02-notices-that-do-not-go-out-are-listed-failed-first-and-not-sent-again-in-the-tick', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [
          requestRow(1, 1, { createdAt: new Date('2026-11-20T03:00:00.000Z') }),
          requestRow(2, 1, { createdAt: new Date('2026-11-20T04:00:00.000Z') }),
          requestRow(3, 1, { createdAt: new Date('2026-11-20T05:00:00.000Z') }),
        ],
      });
      await replay(
        '02-notices-that-do-not-go-out-are-listed-failed-first-and-not-sent-again-in-the-tick',
        {
          sweep: { apply: true, now: NOW },
          notices: ['skipped_opted_out', 'failed', 'throws'],
        },
        () => sweep(),
        async () => {
          const thrown = new Error('provider timed out');
          thrown.name = 'NoticeProviderError';
          notices.script('skipped_opted_out', 'failed', thrown);
        },
      );
    });

    it('03-stamp-that-loses-its-compare-and-set-to-a-re-ask-is-skipped', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1)],
      });
      let raced = false;
      const racing = seamAfter(
        withdraws,
        'find',
        () => true,
        async () => {
          raced = true;
          await quietWithdraws().updateOne(
            { _id: requestId(1) },
            { $set: { payout_correction_requested_at: ASKED_AGAIN } },
          );
        },
      );
      await replay(
        '03-stamp-that-loses-its-compare-and-set-to-a-re-ask-is-skipped',
        {
          sweep: { apply: true, now: NOW },
          race: 're-asked after the stamp pass read',
        },
        async () => {
          const out = await sweep({ withdraws: racing });
          expect(raced).toBe(true);
          return out;
        },
      );
    });

    it('04-sent-notice-whose-record-the-server-refuses-still-counts-as-noticed', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1)],
      });
      await replay(
        '04-sent-notice-whose-record-the-server-refuses-still-counts-as-noticed',
        {
          sweep: { apply: true, now: NOW },
          validator: 'payout_correction_noticed_at may not be written',
        },
        async () => {
          await quiet.db!.command({
            collMod: COLLECTIONS.withdraws,
            validator: { payout_correction_noticed_at: { $exists: false } },
            validationLevel: 'strict',
            validationAction: 'error',
          });
          try {
            return await sweep();
          } finally {
            await quiet.db!.command({
              collMod: COLLECTIONS.withdraws,
              validator: {},
            });
          }
        },
      );
    });

    // --- 1x: the retry pass ------------------------------------------------

    it('10-request-stamped-today-and-never-told-is-noticed-on-its-own-deadline', async () => {
      const noticeSentAt = new Date('2026-12-07T23:10:05.000Z');
      await seed({
        users: [memberRow(1)],
        withdraws: [
          requestRow(1, 1, { payout_correction_expires_at: DEADLINE_TODAY }),
        ],
      });
      await replay(
        '10-request-stamped-today-and-never-told-is-noticed-on-its-own-deadline',
        { sweep: { apply: true, now: NOW }, noticeSentAt },
        () => sweep(),
        async () => {
          notices.script(() => {
            jest.setSystemTime(noticeSentAt);
            return 'sent';
          });
        },
      );
    });

    it('11-request-stamped-yesterday-and-never-told-is-restamped-then-noticed', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [
          requestRow(1, 1, {
            payout_correction_expires_at: DEADLINE_YESTERDAY,
          }),
        ],
      });
      await replay(
        '11-request-stamped-yesterday-and-never-told-is-restamped-then-noticed',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    // --- 2x: the reminder pass ---------------------------------------------

    it('20-told-request-within-four-days-of-its-deadline-is-claimed-then-reminded', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          requestRow(1, 1, {
            payout_correction_expires_at: DUE_IN_THREE_DAYS,
            payout_correction_noticed_at: TOLD,
          }),
          // Not reminded: reminded already, and five days ahead.
          requestRow(2, 2, {
            payout_correction_expires_at: DUE_IN_THREE_DAYS,
            payout_correction_noticed_at: TOLD,
            payout_correction_reminded_at: REMINDED,
          }),
          requestRow(3, 1, {
            payout_correction_expires_at: DUE_IN_FIVE_DAYS,
            payout_correction_noticed_at: TOLD,
          }),
          halfRow(1, 1, 1),
        ],
      });
      await replay(
        '20-told-request-within-four-days-of-its-deadline-is-claimed-then-reminded',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    it('21-reminder-that-does-not-go-out-stays-claimed', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [
          requestRow(1, 1, {
            payout_correction_expires_at: DUE_IN_THREE_DAYS,
            payout_correction_noticed_at: TOLD,
          }),
        ],
      });
      await replay(
        '21-reminder-that-does-not-go-out-stays-claimed',
        { sweep: { apply: true, now: NOW }, notices: ['failed'] },
        () => sweep(),
        async () => {
          notices.script('failed');
        },
      );
    });

    // --- 3x: the expiry pass -----------------------------------------------

    it('30-overdue-request-is-rejected-with-its-awaiting-half-in-one-transaction', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [
          requestRow(1, 1, OVERDUE),
          halfRow(1, 1, 1),
          // Neither moves: a voided half and a released half.
          halfRow(2, 1, 1, { mycashback_voided_at: VOIDED }),
          halfRow(3, 1, 1, { status: 'rejected' }),
          // Another member's request, its deadline five days ahead.
          requestRow(2, 2, {
            payout_correction_expires_at: DUE_IN_FIVE_DAYS,
            payout_correction_noticed_at: TOLD,
          }),
        ],
      });
      await replay(
        '30-overdue-request-is-rejected-with-its-awaiting-half-in-one-transaction',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    it('31-fee-coupon-and-gogopass-slot-are-given-back-with-the-reject', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1, { ...OVERDUE, coupon_id: COUPON })],
        ...couponRows(2),
        gogopass: [
          {
            _id: GOGOPASS_REDEMPTION,
            user_id: memberId(1),
            membership_id: MEMBERSHIP,
            withdraw_id: requestId(1),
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
        '31-fee-coupon-and-gogopass-slot-are-given-back-with-the-reject',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    it('32-notice-sent-too-late-is-refused-and-its-notice-cleared', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [
          requestRow(1, 1, {
            payout_correction_expires_at: PASSED,
            payout_correction_noticed_at: LATE_NOTICE,
            payout_correction_reminded_at: REMINDED,
          }),
        ],
      });
      await replay(
        '32-notice-sent-too-late-is-refused-and-its-notice-cleared',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    it('33-half-approved-elsewhere-blocks-the-reject-and-rolls-it-back', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [
          requestRow(1, 1, OVERDUE),
          halfRow(1, 1, 1),
          halfRow(2, 1, 1, { status: 'approved' }),
        ],
      });
      await replay(
        '33-half-approved-elsewhere-blocks-the-reject-and-rolls-it-back',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    it('34-half-stored-in-capitals-is-counted-but-not-moved-and-blocks', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [
          requestRow(1, 1, OVERDUE),
          halfRow(1, 1, 1, { status: 'Awaiting_Payout_Details' }),
        ],
      });
      await replay(
        '34-half-stored-in-capitals-is-counted-but-not-moved-and-blocks',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    it('35-request-answered-before-its-transaction-opens-is-skipped', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1, OVERDUE), halfRow(1, 1, 1)],
      });
      let raced = false;
      const racing = raceBeforeSession(async () => {
        raced = true;
        await quietWithdraws().updateOne(
          { _id: requestId(1) },
          { $set: { status: 'pending' } },
        );
      });
      await replay(
        '35-request-answered-before-its-transaction-opens-is-skipped',
        {
          sweep: { apply: true, now: NOW },
          race: 'answered before the session opens',
        },
        async () => {
          const out = await sweep({ connection: racing });
          expect(raced).toBe(true);
          return out;
        },
      );
    });

    it('36-half-written-inside-the-transaction-is-a-write-conflict-and-the-reject-runs-again', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1, OVERDUE), halfRow(1, 1, 1)],
      });
      let raced = false;
      const racing = seamAfter(withdraws, 'find', inSession, async () => {
        raced = true;
        await quietWithdraws().updateOne(
          { _id: halfId(1) },
          { $set: { updatedAt: LATER } },
        );
      });
      await replay(
        '36-half-written-inside-the-transaction-is-a-write-conflict-and-the-reject-runs-again',
        {
          sweep: { apply: true, now: NOW },
          race: 'half written after the half read in the transaction',
        },
        async () => {
          const out = await sweep({ withdraws: racing });
          expect(raced).toBe(true);
          return out;
        },
      );
    });

    it('37-coupon-that-cannot-be-restored-rolls-the-reject-back', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [
          requestRow(1, 1, { ...OVERDUE, coupon_id: COUPON }),
          halfRow(1, 1, 1),
        ],
        ...couponRows(0),
      });
      await replay(
        '37-coupon-that-cannot-be-restored-rolls-the-reject-back',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    it('38-failed-reject-whose-primary-re-read-fails-is-reported-unconfirmed', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1, { ...OVERDUE, coupon_id: COUPON })],
        ...couponRows(0),
      });
      const lost = new Error('connection reset by the primary');
      lost.name = 'MongoNetworkError';
      await replay(
        '38-failed-reject-whose-primary-re-read-fails-is-reported-unconfirmed',
        {
          sweep: { apply: true, now: NOW },
          reRead: 'throws MongoNetworkError before any command',
        },
        () => sweep({ withdraws: failingFindById(withdraws, lost) }),
      );
    });

    // --- 4x: the brake and the fence ---------------------------------------

    it('40-brake-set-before-the-first-row-ends-the-sweep-with-nothing-written', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1), requestRow(2, 1, OVERDUE)],
      });
      await replay(
        '40-brake-set-before-the-first-row-ends-the-sweep-with-nothing-written',
        { sweep: { apply: true, now: NOW }, WITHDRAWALS_ENABLED: 'false' },
        () => sweep(),
        async () => {
          process.env.WITHDRAWALS_ENABLED = 'false';
        },
      );
    });

    it('41-brake-set-inside-the-reject-aborts-it-and-ends-the-sweep', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1, OVERDUE), halfRow(1, 1, 1)],
      });
      let braked = false;
      const braking = seamAfter(withdraws, 'find', inSession, async () => {
        braked = true;
        process.env.WITHDRAWALS_ENABLED = 'false';
      });
      await replay(
        '41-brake-set-inside-the-reject-aborts-it-and-ends-the-sweep',
        {
          sweep: { apply: true, now: NOW },
          WITHDRAWALS_ENABLED: 'false after the half read in the transaction',
        },
        async () => {
          const out = await sweep({ withdraws: braking });
          expect(braked).toBe(true);
          return out;
        },
      );
    });

    it('42-reject-under-a-held-fence-writes-the-fence-first', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1, OVERDUE)],
        locks: [lockRow()],
      });
      await replay(
        '42-reject-under-a-held-fence-writes-the-fence-first',
        { sweep: { apply: true, now: NOW }, fence: HELD },
        () => sweep({ fence: locks.heldFence(HELD) }),
      );
    });

    it('43-reject-under-a-lost-fence-ends-the-sweep-after-the-stamps', async () => {
      await seed({
        users: [memberRow(1), memberRow(2)],
        withdraws: [requestRow(1, 1, OVERDUE), requestRow(2, 2)],
        // Another process took the lock over: the counter moved on.
        locks: [
          lockRow({
            owner_token: 'owner-q1c-b',
            counter: HELD.counter + 1,
            incarnation: 'incarnation-q1c-b',
          }),
        ],
      });
      await replay(
        '43-reject-under-a-lost-fence-ends-the-sweep-after-the-stamps',
        { sweep: { apply: true, now: NOW }, fence: HELD },
        () => sweep({ fence: locks.heldFence(HELD) }),
      );
    });

    // --- 5x: held members --------------------------------------------------

    it('50-member-with-no-verified-email-is-held-and-loses-the-clock', async () => {
      await seed({
        users: [memberRow(1, { email_verified: false }), memberRow(4)],
        withdraws: [
          // Held, its clock cleared, never ended though overdue.
          requestRow(1, 1, OVERDUE),
          // Held for want of a member on file: listed, its clock kept.
          requestRow(3, 1, {
            ...OVERDUE,
            user_id: null,
            createdAt: new Date('2026-11-19T03:00:00.000Z'),
          }),
          // Not held: stamped with the held member left out of the read.
          requestRow(4, 4),
        ],
      });
      await replay(
        '50-member-with-no-verified-email-is-held-and-loses-the-clock',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    it('51-member-with-no-account-is-held-and-loses-the-clock', async () => {
      await seed({
        users: [memberRow(4)],
        withdraws: [
          requestRow(2, 2, {
            payout_correction_expires_at: DUE_IN_FIVE_DAYS,
            payout_correction_noticed_at: TOLD,
          }),
          requestRow(4, 4),
        ],
      });
      await replay(
        '51-member-with-no-account-is-held-and-loses-the-clock',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    it('52-empty-backlog-reads-each-pass-and-sends-nothing', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1, { status: 'pending' })],
      });
      await replay(
        '52-empty-backlog-reads-each-pass-and-sends-nothing',
        { sweep: { apply: true, now: NOW } },
        () => sweep(),
      );
    });

    // --- 6x: the dry run ---------------------------------------------------

    it('60-dry-run-counts-every-pass-and-writes-nothing', async () => {
      await seed({
        users: [
          memberRow(1),
          memberRow(2),
          memberRow(3, { email_verified: false }),
        ],
        withdraws: [
          // Stamped, retried, reminded, expired and refused.
          requestRow(1, 1),
          requestRow(2, 1, { payout_correction_expires_at: DEADLINE_TODAY }),
          requestRow(3, 2, {
            payout_correction_expires_at: DUE_IN_THREE_DAYS,
            payout_correction_noticed_at: TOLD,
          }),
          requestRow(4, 2, OVERDUE),
          requestRow(5, 1, {
            payout_correction_expires_at: PASSED,
            payout_correction_noticed_at: LATE_NOTICE,
          }),
          // Held: one with a clock to clear, one with none.
          requestRow(6, 3, OVERDUE),
          requestRow(7, 3),
        ],
      });
      await replay(
        '60-dry-run-counts-every-pass-and-writes-nothing',
        { sweep: { apply: false, now: NOW } },
        () => sweep({ apply: false }),
      );
    });

    it('61-dry-run-of-an-empty-backlog-counts-nothing-and-reads-no-account', async () => {
      await seed({
        users: [memberRow(1)],
        withdraws: [requestRow(1, 1, { status: 'rejected' })],
      });
      await replay(
        '61-dry-run-of-an-empty-backlog-counts-nothing-and-reads-no-account',
        { sweep: { apply: false, now: NOW } },
        () => sweep({ apply: false }),
      );
    });
  },
);
