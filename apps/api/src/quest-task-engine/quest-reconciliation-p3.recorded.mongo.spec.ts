import { Logger, ServiceUnavailableException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { callLog, type EffectSource } from 'src/test-support/recorded-response';
import {
  mongoCommandLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import type { ConversionLifecycleOutcome } from './conversion-lifecycle.service';
import { MongoQuestOutboxAdapter } from './quest-outbox.mongo.adapter';
import { MongoQuestReconciliationAdapter } from './quest-reconciliation.mongo.adapter';
import { QuestReconciliationService } from './quest-reconciliation.service';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from './schemas/quest-account-transition.schema';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

/**
 * #6403 Part 3, second slice: the commands and answers of the quest
 * reconciliation today, before its calls move behind the data-access layer.
 *
 * Entry points, all in `quest-reconciliation.service.ts`:
 * - `resolveAuthoritativeQuarantine`: the quarantine read (pending, a verified
 *   document and date, oldest first, limited), one lifecycle call per row,
 *   then the dismissal or the resolution, each guarded on `pending`.
 * - `scheduledReconcile`: the raw `quest_reconciliation_cursors` lease (a
 *   `findAndModify` upsert whose held-lease answer is a duplicate key), the
 *   transition pages after each stored high water and before the settle
 *   bound, the outbox repair, the cursor advance guarded on the owner token,
 *   the quarantine resolution, and the release.
 * - `reconcileMissingOutbox`, only where #6403 Part 1's recordings 11 and 12
 *   leave a gap: they run it on account transitions and record the outbox
 *   commands, but not the transition reads, the conversion page, the paging
 *   or the limit. `requeueRetryable` is Part 1's recordings 13 and 14.
 *
 * Stand-ins, each logged per call:
 * - `QuestConversionLifecycleService.ingest` (Part 9b, money) answers what a
 *   step scripts for each payload. It also inserts one row of its own into
 *   `lifecycle_stand_in_marks` through the recorded connection, so `commands`
 *   shows where each lifecycle call falls among the quarantine writes.
 * - `QuestTaskTransactionService` answers `enabled` and `assertReady`.
 * The outbox is the real `MongoQuestOutboxAdapter` (Part 1) on the real model.
 *
 * The cashback lock (`withdraw/cashback-lock.ts`, founder-locked, read only)
 * runs real, on the real `conversions` and `feerates` models, with
 * `CASHBACK_LOCK_ENABLED` unset: the suite deletes it before the first step
 * and every step refuses to start if it is set. Off, the lock reads and
 * writes nothing and logs nothing, which `commands`, `rows` and `logs` show on
 * every step that reaches it. `logs` spies `log`, `error`, `warn`, `debug`,
 * `verbose` and `fatal` on `Logger.prototype` and on the static `Logger`, and
 * `log`, `info`, `warn`, `error`, `debug` and `trace` on `console`. The same
 * off switch makes the lock's place in the order invisible here; the on path
 * is for the money review.
 *
 * Each step is its own test and runs alone with `-t <step name>`. It empties
 * every collection, puts the clock at 12:00 Bangkok on 17 July 2026 plus as
 * many minutes as its number, pins the ids the driver and Mongoose mint and
 * the owner tokens `randomUUID` mints, builds a new service, and seeds in
 * `prepare`, so `rows` shows only what the call changed. Seeds and the rival
 * writes of a race go through a second connection that records nothing, and
 * the rows are read through it too. A transition id carries the second it was
 * minted, so each row's id says whether the settle bound passes it.
 *
 * `commands` keeps every driver command on the logged collections, with
 * whether it ran in a transaction, in the order the driver started them;
 * `lsid`, `txnNumber` and `$db` are not recorded. A `findAndModify` keeps its
 * sort and projection, which the shared summary leaves out.
 */

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { __questReconciliationP3Uuids?: number };
      slot.__questReconciliationP3Uuids =
        (slot.__questReconciliationP3Uuids ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(
        slot.__questReconciliationP3Uuids,
      ).padStart(12, '0')}`;
    },
  };
});

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDINGS = `${__dirname}/../test-support/recorded/quest-reconciliation-p3`;
const CURSORS = 'quest_reconciliation_cursors';
/** The service's own constant, written out so a renamed key is seen. */
const CURSOR_ID = 'quest-task-v2:outbox-reconciliation:v1';
const ACCOUNTS = 'quest_account_transitions';
const CONVERSIONS = 'quest_conversion_transitions';
const QUARANTINE = 'quest_conversion_quarantine';
const OUTBOX = 'quest_outbox';
const MARKS = 'lifecycle_stand_in_marks';
/** The name `commands` lists a transaction's commit or abort under. */
const TRANSACTION = '(transaction)';
const LOGGED = [
  CURSORS,
  ACCOUNTS,
  CONVERSIONS,
  QUARANTINE,
  OUTBOX,
  MARKS,
  'conversions',
  'feerates',
  'points',
] as const;
/** The collections a step may give a validator, cleared before every step. */
const VALIDATED = [CURSORS, QUARANTINE, OUTBOX] as const;
const LOCK_SWITCH = 'CASHBACK_LOCK_ENABLED';

/** 12:00 in Bangkok on 17 July 2026. A step's clock adds its number in minutes. */
const CLOCK_BASE = Date.parse('2026-07-17T05:00:00.000Z');
const LEASE_MS = 5 * 60_000;
const SETTLE_MS = 2 * 60_000;
/** An hour before every step's clock: past the settle bound of any tick. */
const SETTLED_AT = new Date('2026-07-17T04:00:00.000Z');
const SIGNED_UP_AT = new Date('2026-07-12T01:00:00.000Z');
const PURCHASED_AT = new Date('2026-07-10T03:00:00.000Z');
const QUARANTINED_AT = new Date('2026-07-15T00:00:00.000Z');
const VERIFIED_AT = new Date('2026-07-16T02:00:00.000Z');
const RIVAL = 'rival-owner';
const NOT_READY =
  'Quest task-v2 requires a MongoDB replica set or mongos; standalone topology is blocked before mutation.';

function pad3(n: number): string {
  return String(n).padStart(3, '0');
}

/** A fixed id: `tag` names the kind (b member, d quarantine, e outbox, f order). */
function fixedId(tag: string, n: number): Types.ObjectId {
  return new Types.ObjectId(`64030000000000000000${tag}${pad3(n)}`);
}

/** An id minted in the second of `at`, as a transition row's id is. */
function mintedAt(at: Date, tag: string, n: number): Types.ObjectId {
  const seconds = Math.floor(at.getTime() / 1000)
    .toString(16)
    .padStart(8, '0');
  return new Types.ObjectId(`${seconds}000000000000${tag}${pad3(n)}`);
}

const accountId = (n: number, at: Date = SETTLED_AT) => mintedAt(at, 'a', n);
const conversionId = (n: number, at: Date = SETTLED_AT) => mintedAt(at, 'c', n);

function shifted(date: Date, ms: number): Date {
  return new Date(date.getTime() + ms);
}

/** The frozen clock of the running step. */
function now(): Date {
  return new Date(Date.now());
}

/** The first second a tick at the frozen clock leaves unread. */
function settleBound(): Date {
  return new Date(Math.floor((Date.now() - SETTLE_MS) / 1000) * 1000);
}

function stepClock(name: string): Date {
  const number = /^(\d+)/.exec(name);
  if (!number) throw new Error(`Step ${name} does not start with a number.`);
  return new Date(CLOCK_BASE + Number(number[1]) * 60_000);
}

/** Ids the driver and Mongoose mint: the frozen second, then a fixed tail. */
function resetMintedObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
  objectId.index = 0;
}

/** Owner tokens from the first: `...000000000001`, then `...002`. */
function resetOwnerTokens(): void {
  const slot = globalThis as { __questReconciliationP3Uuids?: number };
  slot.__questReconciliationP3Uuids = 0;
  if (!String(randomUUID()).startsWith('00000000-0000-4000-8000-')) {
    throw new Error('randomUUID is not pinned for this spec.');
  }
  slot.__questReconciliationP3Uuids = 0;
}

/**
 * A value as JSON keeps it: dates and ids tagged, and the keys sorted unless
 * their order is part of the value (a sort).
 */
function plain(value: unknown, sortKeys = true): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map((item) => plain(item, sortKeys));
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    const keys = Object.keys(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const key of sortKeys ? keys.sort() : keys) {
      out[key] = plain((value as Record<string, unknown>)[key], sortKeys);
    }
    return out;
  }
  return value;
}

/**
 * The command with each `Map` as a plain object, its keys in order. The driver
 * sends a sort as a `Map`, which the shared summary would write as `{}`
 * (lesson 2026-11-22-a-driver-sort-is-a-map-and-an-upsert-id-is-the-servers).
 */
function withoutMaps(value: unknown): unknown {
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of value) out[String(key)] = withoutMaps(inner);
    return out;
  }
  if (Array.isArray(value)) return value.map(withoutMaps);
  if (value && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (prototype === Object.prototype || prototype === null) {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(value)) {
        out[key] = withoutMaps(inner);
      }
      return out;
    }
  }
  return value;
}

/** A command as `commands` keeps it, with whether it ran in a transaction. */
function summarize(
  commandName: string,
  command: Record<string, unknown>,
): unknown[] {
  if (
    commandName === 'commitTransaction' ||
    commandName === 'abortTransaction'
  ) {
    return [{ op: commandName, collection: TRANSACTION }];
  }
  const inTransaction = command.autocommit === false;
  const sent = withoutMaps(command) as Record<string, unknown>;
  return summarizeMongoCommand(commandName, sent).map((row) => {
    const entry = row as Record<string, unknown>;
    const findAndModify =
      entry.op === 'findAndModify'
        ? {
            sort: plain(sent.sort ?? null, false),
            fields: plain(sent.fields ?? null, false),
          }
        : {};
    return { ...entry, ...findAndModify, inTransaction };
  });
}

/** The tail every id this spec's driver and Mongoose mint carries. */
const PINNED_TAIL = '0102030405';
/** How `rows` writes the id of a row the server minted during the step. */
const SERVER_MINTED = { $oid: '<minted by the server>' };

/**
 * The logged collections a step changed, each read whole after the call. An
 * upsert that sends no `_id` (the outbox repair) gets its id from the server,
 * on the real clock, so the id of such a row new to the step is written as
 * `SERVER_MINTED`; ids the client minted carry the pinned tail and are kept.
 */
function rowChanges(reader: () => Connection): EffectSource {
  let before = new Map<string, string>();
  let seen = new Set<string>();
  const shown = (name: string, row: Record<string, unknown>): unknown => {
    const value = plain(row) as Record<string, unknown>;
    const id = value._id as { $oid?: unknown } | undefined;
    const minted =
      typeof id?.$oid === 'string' &&
      id.$oid.slice(8, 18) !== PINNED_TAIL &&
      !seen.has(`${name} ${id.$oid}`);
    if (minted) value._id = SERVER_MINTED;
    return value;
  };
  const read = async (remember: boolean) => {
    const rows = new Map<string, string>();
    for (const name of LOGGED) {
      const listed = await reader()
        .collection(name)
        .find({})
        .sort({ _id: 1 })
        .toArray();
      if (remember) {
        for (const row of listed) {
          const id = plain(row._id) as { $oid?: unknown };
          if (typeof id.$oid === 'string') seen.add(`${name} ${id.$oid}`);
        }
      }
      rows.set(name, JSON.stringify(listed.map((row) => shown(name, row))));
    }
    return rows;
  };
  return {
    begin: async () => {
      seen = new Set();
      before = await read(true);
    },
    end: async () => {
      const after = await read(false);
      const changes: Record<string, unknown> = {};
      for (const name of LOGGED) {
        if (before.get(name) !== after.get(name)) {
          changes[name] = JSON.parse(after.get(name) ?? '[]');
        }
      }
      return changes;
    },
  };
}

/**
 * Every Nest log line and every console line during a step, in call order.
 * The six Nest levels are spied on the prototype and on the static `Logger`.
 */
function loggerLines(): EffectSource {
  const spies: jest.SpyInstance[] = [];
  const lines: unknown[] = [];
  const note =
    (channel: string, level: string) =>
    (...args: unknown[]) => {
      lines.push([channel, level, ...args.map((part) => String(part))]);
    };
  return {
    begin() {
      lines.length = 0;
      for (const level of [
        'log',
        'error',
        'warn',
        'debug',
        'verbose',
        'fatal',
      ] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation(note('prototype', level) as never),
        );
        spies.push(
          jest
            .spyOn(Logger, level)
            .mockImplementation(note('static', level) as never),
        );
      }
      for (const level of [
        'log',
        'info',
        'warn',
        'error',
        'debug',
        'trace',
      ] as const) {
        spies.push(
          jest
            .spyOn(console, level)
            .mockImplementation(note('console', level) as never),
        );
      }
    },
    end() {
      for (const spy of spies.splice(0)) spy.mockRestore();
      return lines.splice(0);
    },
  };
}

/** What a provider pull verified for an order: its approved state. */
function verifiedPayload(order: string): Record<string, unknown> {
  return {
    conversion_id: order,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: order,
    conversion_status: 'approved',
    payout: 42.5,
    currency: 'THB',
    datetime_conversion: PURCHASED_AT,
  };
}

/** A pending quarantine row with a verified payload; `n` minutes after the first. */
function quarantineRow(
  n: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const order = `order-${n}`;
  const createdAt = shifted(QUARANTINED_AT, n * 60_000);
  return {
    _id: fixedId('d', n),
    ambiguity_key: `ambiguity-${n}`,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: order,
    reason: 'provider_order_ambiguous',
    observed_high_water_version: 1,
    payload: {
      conversion_id: order,
      source: 'involve',
      provider_account: 'default',
      provider_conversion_id: order,
      conversion_status: 'pending',
      payout: 40,
    },
    authoritative_payload: verifiedPayload(order),
    authoritative_verified_at: VERIFIED_AT,
    authoritative_source: 'involve_pull',
    status: 'pending',
    createdAt,
    updatedAt: createdAt,
    __v: 0,
    ...extra,
  };
}

function without(
  row: Record<string, unknown>,
  field: string,
): Record<string, unknown> {
  const copy = { ...row };
  delete copy[field];
  return copy;
}

function accountTransition(
  n: number,
  extra: Record<string, unknown> = {},
  at: Date = SETTLED_AT,
): Record<string, unknown> {
  const member = fixedId('b', n);
  return {
    _id: accountId(n, at),
    transition_id: `account:${member.toHexString()}:created:v1`,
    user_id: member,
    version: 1,
    registration_source: 'line',
    occurred_at: SIGNED_UP_AT,
    payload_hash: `hash-a${n}`,
    createdAt: SETTLED_AT,
    updatedAt: SETTLED_AT,
    __v: 0,
    ...extra,
  };
}

function conversionTransition(
  n: number,
  extra: Record<string, unknown> = {},
  at: Date = SETTLED_AT,
): Record<string, unknown> {
  const order = `order-${n}`;
  return {
    _id: conversionId(n, at),
    transition_id: `conversion:involve:default:${order}:transition:v1`,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: order,
    conversion_id: fixedId('f', n),
    transition_version: 1,
    to_status: 'pending',
    event_type: 'pending',
    occurred_at: PURCHASED_AT,
    ordering_key: `ordering-${n}`,
    payload_hash: `hash-c${n}`,
    current: {
      conversion_status: 'pending',
      payout: 40,
      datetime_conversion: PURCHASED_AT,
    },
    quarantined: false,
    createdAt: SETTLED_AT,
    updatedAt: SETTLED_AT,
    __v: 0,
    ...extra,
  };
}

/** An outbox row already stored for a transition. */
function storedOutbox(
  n: number,
  sourceType: string,
  sourceEventId: string,
): Record<string, unknown> {
  return {
    _id: fixedId('e', n),
    source_type: sourceType,
    source_event_id: sourceEventId,
    aggregate_id: 'stored-aggregate',
    event_type: 'stored',
    transition_version: 1,
    occurred_at: SETTLED_AT,
    payload: { stored: true },
    status: 'completed',
    attempts: 1,
    available_at: SETTLED_AT,
    createdAt: SETTLED_AT,
    updatedAt: SETTLED_AT,
    __v: 0,
  };
}

function providerIdOf(payload: unknown): string {
  const row = (Array.isArray(payload) ? payload[0] : payload) as
    { provider_conversion_id?: unknown } | undefined;
  return String(row?.provider_conversion_id ?? 'none');
}

/** What the lifecycle answers for an applied verified state. */
function applied(order: string): ConversionLifecycleOutcome {
  return {
    outcome: 'applied',
    event_type: 'approved',
    from_status: 'pending',
    to_status: 'approved',
    transition_version: 2,
    source_event_id: `conversion:involve:default:${order}:transition:v2`,
    high_water_version: 2,
    conversion_at: PURCHASED_AT,
  };
}

function answered(
  outcome: ConversionLifecycleOutcome['outcome'],
): ConversionLifecycleOutcome {
  return { outcome, high_water_version: 2 };
}

type Answer = ConversionLifecycleOutcome | Error;

describeLocalMongo(
  'quest reconciliation recorded before the data-access move (#6403 Part 3)',
  () => {
    jest.setTimeout(120_000);
    const database = `quest_reconciliation_p3_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let reader: Connection;
    let accounts: Model<QuestAccountTransition>;
    let conversions: Model<QuestConversionTransition>;
    let quarantine: Model<QuestConversionQuarantine>;
    let outboxModel: Model<QuestOutbox>;
    let orders: Model<Conversion>;
    let fees: Model<FeeRate>;
    let outbox: MongoQuestOutboxAdapter;
    let service: QuestReconciliationService;
    let lockSwitchBefore: string | undefined;

    const readiness = callLog();
    const lifecycleCalls = callLog();

    let taskV2Enabled = true;
    let readinessRefusal: Error | null = null;
    let answerFor: (payload: Record<string, unknown>) => Answer = (payload) =>
      applied(providerIdOf(payload));
    let duringIngest: (() => Promise<void>) | undefined;
    let ingestCount = 0;

    const transactions = {
      get enabled() {
        return taskV2Enabled;
      },
      assertReady: async () => {
        readiness.record('assertReady');
        if (readinessRefusal) throw readinessRefusal;
        return {
          supported: true,
          topology: 'replica-set',
          logical_sessions: true,
        };
      },
    };

    const lifecycle = {
      ingest: async (
        payload: Record<string, unknown>,
        options: unknown,
      ): Promise<ConversionLifecycleOutcome> => {
        ingestCount += 1;
        const answer = answerFor(payload);
        lifecycleCalls.record({
          payload: plain(payload),
          options: plain(options),
          answered:
            answer instanceof Error ? { threw: answer.message } : plain(answer),
        });
        await connection.collection(MARKS).insertOne({
          ingested: ingestCount,
          provider_conversion_id: providerIdOf(payload),
        });
        const rival = duringIngest;
        duringIngest = undefined;
        if (rival) await rival();
        if (answer instanceof Error) throw answer;
        return answer;
      },
    };

    const commands = mongoCommandLog(
      () => connection,
      [...LOGGED, TRANSACTION],
      summarize,
    );
    const recorded = recordedServiceCalls(RECORDINGS, {
      effects: {
        readiness: readiness.source,
        lifecycle: lifecycleCalls.source,
        logs: loggerLines(),
        commands,
        rows: rowChanges(() => reader),
      },
    });

    beforeAll(async () => {
      lockSwitchBefore = process.env[LOCK_SWITCH];
      delete process.env[LOCK_SWITCH];
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      reader = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      accounts = connection.model(
        QuestAccountTransition.name,
        QuestAccountTransitionSchema,
      );
      conversions = connection.model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      );
      quarantine = connection.model(
        QuestConversionQuarantine.name,
        QuestConversionQuarantineSchema,
      );
      outboxModel = connection.model(QuestOutbox.name, QuestOutboxSchema);
      // Registered as before; the service no longer takes it (#6403 Part 3c-2).
      connection.model(Point.name, PointSchema);
      orders = connection.model(Conversion.name, ConversionSchema);
      fees = connection.model(FeeRate.name, FeeRateSchema);
      const indexed: Model<never>[] = [
        accounts,
        conversions,
        quarantine,
        outboxModel,
      ] as never;
      for (const model of indexed) await model.createCollection();
      for (const model of indexed) await model.createIndexes();
      await connection.db!.createCollection(CURSORS);
      await connection.db!.createCollection(MARKS);
    });

    afterAll(async () => {
      checkEveryStepReplayed(
        recorded.unreplayed(),
        RECORDINGS,
        jestRunFilter(),
      );
      if (lockSwitchBefore === undefined) delete process.env[LOCK_SWITCH];
      else process.env[LOCK_SWITCH] = lockSwitchBefore;
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
      if (reader) await reader.close();
    });

    beforeEach(() => {
      jest.useFakeTimers({
        now: CLOCK_BASE,
        doNotFake: [
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'setInterval',
          'setTimeout',
          'clearImmediate',
          'clearInterval',
          'clearTimeout',
          'hrtime',
          'performance',
        ],
      });
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    function raw(name: (typeof LOGGED)[number]) {
      return reader.collection(name);
    }

    async function resetStore(): Promise<void> {
      for (const name of VALIDATED) {
        await reader.db!.command({
          collMod: name,
          validator: {},
          validationLevel: 'off',
        });
      }
      for (const name of LOGGED) await raw(name).deleteMany({});
    }

    /** A validator that refuses the writes `validator` does not match. */
    async function refuseWrites(
      name: (typeof VALIDATED)[number],
      validator: Record<string, unknown>,
    ): Promise<void> {
      await reader.db!.command({
        collMod: name,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
    }

    function resetStandIns(): void {
      taskV2Enabled = true;
      readinessRefusal = null;
      answerFor = (payload) => applied(providerIdOf(payload));
      duringIngest = undefined;
      ingestCount = 0;
      outbox = new MongoQuestOutboxAdapter(outboxModel as never);
      service = new QuestReconciliationService(
        new MongoQuestReconciliationAdapter(
          connection,
          accounts as never,
          conversions as never,
          quarantine as never,
          orders as never,
          fees as never,
        ),
        outbox,
        lifecycle as never,
        transactions as never,
      );
    }

    function thrown(error: unknown): Record<string, unknown> {
      const row = error as {
        name?: string;
        code?: unknown;
        codeName?: unknown;
        message?: unknown;
      };
      return {
        name: row.name ?? 'Error',
        code: typeof row.code === 'number' ? row.code : null,
        codeName: typeof row.codeName === 'string' ? row.codeName : null,
        message: String(row.message ?? error)
          .split(database)
          .join('<db>'),
      };
    }

    /** What the call answered, or what it threw. */
    async function outcome(body: () => Promise<unknown>): Promise<unknown> {
      try {
        const value = await body();
        return { ok: value === undefined ? { $undefined: true } : value };
      } catch (error) {
        return { threw: thrown(error) };
      }
    }

    function record(
      name: string,
      call: unknown,
      body: () => Promise<unknown>,
      seed?: () => Promise<void>,
    ): void {
      it(name, () =>
        recorded(name, call, body, async () => {
          if (process.env[LOCK_SWITCH] !== undefined) {
            throw new Error(`${LOCK_SWITCH} must stay unset for this spec.`);
          }
          await resetStore();
          jest.setSystemTime(stepClock(name));
          resetMintedObjectIds();
          resetOwnerTokens();
          resetStandIns();
          if (seed) await seed();
        }),
      );
    }

    const resolve = (limit?: number) =>
      outcome(() =>
        limit === undefined
          ? service.resolveAuthoritativeQuarantine()
          : service.resolveAuthoritativeQuarantine(limit),
      );
    const tick = () => outcome(() => service.scheduledReconcile());
    const repair = (limit: number) =>
      outcome(() => service.reconcileMissingOutbox(limit));
    const repairDefault = () => outcome(() => service.reconcileMissingOutbox());

    const RESOLVE = (limit?: number) => ({
      method: 'resolveAuthoritativeQuarantine',
      ...(limit === undefined ? {} : { limit }),
    });
    const TICK = { method: 'scheduledReconcile' };
    const TWO_TICKS = { method: 'scheduledReconcile', calls: 2 };
    const REPAIR = (limit: number) => ({
      method: 'reconcileMissingOutbox',
      limit,
    });
    const REPAIR_DEFAULT = { method: 'reconcileMissingOutbox' };

    const seedQuarantine = (...rows: Record<string, unknown>[]) =>
      raw(QUARANTINE).insertMany(rows as never[]);
    const seedAccounts = (...rows: Record<string, unknown>[]) =>
      raw(ACCOUNTS).insertMany(rows as never[]);
    const seedConversions = (...rows: Record<string, unknown>[]) =>
      raw(CONVERSIONS).insertMany(rows as never[]);
    const seedOutbox = (...rows: Record<string, unknown>[]) =>
      raw(OUTBOX).insertMany(rows as never[]);
    const seedCursor = async (fields: Record<string, unknown>) => {
      await raw(CURSORS).insertOne({ _id: CURSOR_ID as never, ...fields });
    };
    /** A cursor an earlier tick released five minutes ago. */
    const freeCursor = (fields: Record<string, unknown> = {}) =>
      seedCursor({ lease_expires_at: shifted(now(), -LEASE_MS), ...fields });
    /** Another process takes the lease, as it may once the lease expires. */
    const rivalTakesLease = async () => {
      await raw(CURSORS).updateOne({ _id: CURSOR_ID as never }, {
        $set: {
          owner_token: RIVAL,
          lease_expires_at: shifted(now(), LEASE_MS),
        },
      } as never);
    };

    // ---- resolveAuthoritativeQuarantine: which rows it reads ----------------

    record(
      '01-resolve-with-no-quarantine-row-reads-once-and-answers-zero',
      RESOLVE(),
      () => resolve(),
    );

    record(
      '02-resolve-takes-only-the-pending-row-with-a-verified-document-and-date',
      RESOLVE(),
      () => resolve(),
      async () => {
        // Each decoy is the wanted row with one field changed, and older, so
        // it sorts ahead of it.
        await seedQuarantine(
          quarantineRow(1, { status: 'resolved', resolved_at: VERIFIED_AT }),
          quarantineRow(2, { status: 'dismissed', resolved_at: VERIFIED_AT }),
          without(quarantineRow(3), 'authoritative_payload'),
          quarantineRow(4, { authoritative_payload: 'approved' }),
          quarantineRow(5, { authoritative_payload: null }),
          without(quarantineRow(6), 'authoritative_verified_at'),
          quarantineRow(7, {
            authoritative_verified_at: VERIFIED_AT.toISOString(),
          }),
          quarantineRow(8, { authoritative_verified_at: null }),
          quarantineRow(9),
        );
      },
    );

    record(
      '03-resolve-takes-the-oldest-rows-first-up-to-its-limit',
      RESOLVE(2),
      () => resolve(2),
      async () => {
        // Stored newest first, so the store's natural order is not the answer.
        await seedQuarantine(
          quarantineRow(1, {
            createdAt: shifted(QUARANTINED_AT, 3 * 60_000),
          }),
          quarantineRow(2, {
            createdAt: shifted(QUARANTINED_AT, 1 * 60_000),
          }),
          quarantineRow(3, {
            createdAt: shifted(QUARANTINED_AT, 2 * 60_000),
          }),
        );
      },
    );

    record(
      '04-resolve-hands-a-verified-list-holding-a-document-to-the-lifecycle',
      RESOLVE(),
      () => resolve(),
      async () => {
        // `$type: 'object'` matches an array by its elements: a list with a
        // document in it is read, a list of numbers and an empty list are not.
        await seedQuarantine(
          quarantineRow(1, { authoritative_payload: [1, 2] }),
          quarantineRow(2, { authoritative_payload: [] }),
          quarantineRow(3, {
            authoritative_payload: [verifiedPayload('order-3')],
          }),
        );
      },
    );

    // ---- resolveAuthoritativeQuarantine: what it writes ---------------------

    record(
      '10-resolve-marks-an-applied-payload-resolved-with-its-transition-id',
      RESOLVE(),
      () => resolve(),
      async () => {
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '11-resolve-marks-a-duplicate-replay-resolved-without-a-transition-id',
      RESOLVE(),
      () => resolve(),
      async () => {
        answerFor = () => answered('duplicate');
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '12-resolve-dismisses-a-payload-that-would-move-a-final-row-back-to-open',
      RESOLVE(),
      () => resolve(),
      async () => {
        answerFor = () => answered('ignored_regression');
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '13-resolve-leaves-pending-every-payload-the-lifecycle-did-not-apply',
      RESOLVE(),
      () => resolve(),
      async () => {
        const answers: Record<string, ConversionLifecycleOutcome> = {
          'order-1': answered('stale'),
          'order-2': answered('quarantined'),
          'order-3': answered('excluded_synthetic'),
          'order-4': answered('precondition_failed'),
          'order-5': { outcome: 'legacy_applied' },
        };
        answerFor = (payload) => answers[providerIdOf(payload)];
        await seedQuarantine(
          quarantineRow(1),
          quarantineRow(2),
          quarantineRow(3),
          quarantineRow(4),
          quarantineRow(5),
        );
      },
    );

    record(
      '14-resolve-works-each-row-in-turn-and-counts-only-the-resolved',
      RESOLVE(),
      () => resolve(),
      async () => {
        const answers: Record<string, ConversionLifecycleOutcome> = {
          'order-1': applied('order-1'),
          'order-2': answered('ignored_regression'),
          'order-3': answered('duplicate'),
        };
        answerFor = (payload) => answers[providerIdOf(payload)];
        await seedQuarantine(
          quarantineRow(1),
          quarantineRow(2),
          quarantineRow(3),
        );
      },
    );

    const rivalResolves = (n: number) => async () => {
      await raw(QUARANTINE).updateOne({ _id: fixedId('d', n) }, {
        $set: {
          status: 'resolved',
          resolved_at: shifted(now(), -1_000),
          resolution_transition_id: 'resolved-by-a-rival',
        },
      } as never);
    };

    record(
      '15-resolve-does-not-count-a-row-another-writer-resolved-first',
      RESOLVE(),
      () => resolve(),
      async () => {
        // While the lifecycle runs, another tick resolves the same row.
        duringIngest = rivalResolves(1);
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '16-resolve-does-not-dismiss-a-row-another-writer-resolved-first',
      RESOLVE(),
      () => resolve(),
      async () => {
        answerFor = () => answered('ignored_regression');
        duringIngest = rivalResolves(1);
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '17-resolve-stops-at-a-lifecycle-failure-and-keeps-the-rows-it-resolved-before',
      RESOLVE(),
      () => resolve(),
      async () => {
        answerFor = (payload) =>
          providerIdOf(payload) === 'order-2'
            ? new Error('lifecycle stand-in: the notice write failed')
            : applied(providerIdOf(payload));
        await seedQuarantine(
          quarantineRow(1),
          quarantineRow(2),
          quarantineRow(3),
        );
      },
    );

    record(
      '18-resolve-whose-resolved-mark-the-store-refuses-rejects-with-the-store-error',
      RESOLVE(),
      () => resolve(),
      async () => {
        await seedQuarantine(quarantineRow(1));
        await refuseWrites(QUARANTINE, { status: { $ne: 'resolved' } });
      },
    );

    record(
      '19-resolve-while-task-v2-is-disabled-answers-zero-and-reads-nothing',
      RESOLVE(),
      () => resolve(),
      async () => {
        taskV2Enabled = false;
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '20-resolve-while-the-store-is-not-ready-is-refused-before-any-read',
      RESOLVE(),
      () => resolve(),
      async () => {
        readinessRefusal = new ServiceUnavailableException(NOT_READY);
        await seedQuarantine(quarantineRow(1));
      },
    );

    // ---- scheduledReconcile: the lease --------------------------------------

    record(
      '30-tick-with-no-cursor-creates-it-leased-scans-both-sources-and-releases-it',
      TICK,
      () => tick(),
    );

    record(
      '31-tick-takes-a-lease-its-holder-let-expire',
      TICK,
      () => tick(),
      async () => {
        await seedCursor({
          owner_token: RIVAL,
          lease_expires_at: shifted(now(), -1),
        });
      },
    );

    record(
      '32-tick-takes-a-lease-that-expires-at-this-moment',
      TICK,
      () => tick(),
      async () => {
        await seedCursor({ owner_token: RIVAL, lease_expires_at: now() });
      },
    );

    record(
      '33-tick-leaves-a-lease-held-one-ms-longer-and-reads-nothing',
      TICK,
      () => tick(),
      async () => {
        await seedCursor({
          owner_token: RIVAL,
          lease_expires_at: shifted(now(), 1),
        });
        await seedAccounts(accountTransition(1));
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '34-tick-takes-a-cursor-that-holds-no-lease-time',
      TICK,
      () => tick(),
      async () => {
        // Only the account high water is stored: the conversion page starts
        // from the first row.
        await seedCursor({ account_high_water_id: accountId(1) });
      },
    );

    record(
      '35-tick-never-takes-a-lease-time-stored-as-null',
      TICK,
      () => tick(),
      async () => {
        await seedCursor({ lease_expires_at: null });
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '36-tick-whose-lease-write-the-store-refuses-rejects-and-the-next-tick-runs',
      TWO_TICKS,
      async () => {
        const first = await tick();
        await refuseWrites(CURSORS, {});
        const second = await tick();
        return [first, second];
      },
      async () => {
        await refuseWrites(CURSORS, { owner_token: { $exists: false } });
      },
    );

    record(
      '37-a-second-tick-in-the-same-process-returns-while-the-first-runs',
      TWO_TICKS,
      () => Promise.all([tick(), tick()]),
      () => freeCursor(),
    );

    record(
      '38-tick-while-task-v2-is-disabled-touches-nothing',
      TICK,
      () => tick(),
      async () => {
        taskV2Enabled = false;
        await freeCursor();
        await seedAccounts(accountTransition(1));
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '39-tick-while-the-store-is-not-ready-is-refused-before-the-lease-each-time',
      TWO_TICKS,
      async () => [await tick(), await tick()],
      async () => {
        readinessRefusal = new ServiceUnavailableException(NOT_READY);
        await freeCursor();
      },
    );

    // ---- scheduledReconcile: the scan and the cursor ------------------------

    record(
      '40-tick-repairs-each-missing-outbox-advances-each-high-water-then-resolves',
      TICK,
      () => tick(),
      async () => {
        await freeCursor();
        const first = accountTransition(1, { referrer_id: fixedId('b', 90) });
        const second = accountTransition(2);
        await seedAccounts(first, second);
        const purchase = conversionTransition(1);
        const repeat = conversionTransition(2);
        await seedConversions(purchase, repeat);
        await seedOutbox(
          // The account row's event id stored under the other source type.
          storedOutbox(1, 'affiliate_conversion', String(first.transition_id)),
          storedOutbox(2, 'account_registration', String(second.transition_id)),
          storedOutbox(3, 'affiliate_conversion', String(repeat.transition_id)),
        );
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '41-tick-reads-only-transitions-after-each-stored-high-water',
      TICK,
      () => tick(),
      async () => {
        await freeCursor({
          account_high_water_id: accountId(2),
          conversion_high_water_id: conversionId(2),
        });
        await seedAccounts(
          accountTransition(1),
          accountTransition(2),
          accountTransition(3),
        );
        await seedConversions(
          conversionTransition(1),
          conversionTransition(2),
          conversionTransition(3),
        );
      },
    );

    record(
      '42-tick-leaves-transitions-minted-inside-the-settle-window',
      TICK,
      () => tick(),
      async () => {
        await freeCursor();
        const bound = settleBound();
        const justBefore = shifted(bound, -1_000);
        await seedAccounts(
          accountTransition(1, {}, justBefore),
          accountTransition(2, {}, bound),
        );
        await seedConversions(
          conversionTransition(1, {}, justBefore),
          conversionTransition(2, {}, bound),
        );
      },
    );

    record(
      '43-tick-reads-no-quarantined-conversion-transition',
      TICK,
      () => tick(),
      async () => {
        await freeCursor();
        await seedConversions(
          conversionTransition(1, {
            quarantined: true,
            quarantine_reason: 'provider_order_ambiguous',
            event_type: 'quarantined',
          }),
          conversionTransition(2),
          without(conversionTransition(3), 'quarantined'),
        );
      },
    );

    record(
      '44-tick-advances-past-a-page-whose-outbox-rows-are-all-there',
      TICK,
      () => tick(),
      async () => {
        await freeCursor();
        const rows = [accountTransition(1), accountTransition(2)];
        const purchase = conversionTransition(1);
        await seedAccounts(...rows);
        await seedConversions(purchase);
        await seedOutbox(
          storedOutbox(
            1,
            'account_registration',
            String(rows[0].transition_id),
          ),
          storedOutbox(
            2,
            'account_registration',
            String(rows[1].transition_id),
          ),
          storedOutbox(
            3,
            'affiliate_conversion',
            String(purchase.transition_id),
          ),
        );
      },
    );

    record(
      '45-tick-reads-on-after-a-full-page-of-one-hundred',
      TICK,
      () => tick(),
      async () => {
        await freeCursor();
        const rows = Array.from({ length: 100 }, (_, i) =>
          accountTransition(i + 1),
        );
        await seedAccounts(...rows);
        await seedOutbox(
          ...rows.map((row, i) =>
            storedOutbox(
              i + 1,
              'account_registration',
              String(row.transition_id),
            ),
          ),
        );
      },
    );

    record(
      '46-tick-whose-lease-is-taken-during-the-scan-stops-and-leaves-the-new-holder-lease',
      TICK,
      () => {
        // The lease runs out while the account page is checked, and another
        // process takes it before this tick moves the cursor.
        const original = outbox.findExistingSourceEventIds.bind(outbox);
        jest
          .spyOn(outbox, 'findExistingSourceEventIds')
          .mockImplementationOnce(async (...args) => {
            await rivalTakesLease();
            return original(...args);
          });
        return tick();
      },
      async () => {
        await freeCursor();
        await seedAccounts(accountTransition(1));
        await seedConversions(conversionTransition(1));
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '47-tick-whose-lease-is-taken-while-it-resolves-leaves-the-new-holder-lease',
      TICK,
      () => tick(),
      async () => {
        duringIngest = rivalTakesLease;
        await freeCursor();
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '48-tick-whose-repair-the-store-refuses-releases-the-lease-and-rejects',
      TICK,
      () => tick(),
      async () => {
        await freeCursor();
        await seedAccounts(accountTransition(1));
        await seedConversions(conversionTransition(1));
        await refuseWrites(OUTBOX, {
          source_type: { $ne: 'account_registration' },
        });
      },
    );

    record(
      '49-tick-whose-lifecycle-call-fails-releases-the-lease-and-rejects',
      TICK,
      () => tick(),
      async () => {
        answerFor = () =>
          new Error('lifecycle stand-in: the notice write failed');
        await freeCursor();
        await seedQuarantine(quarantineRow(1));
      },
    );

    // ---- reconcileMissingOutbox: what Part 1's recordings leave out ---------

    record(
      '60-repair-reads-both-sources-from-the-start-past-the-cursor-lease-and-settle-window',
      REPAIR(10),
      () => repair(10),
      async () => {
        await seedCursor({
          owner_token: RIVAL,
          lease_expires_at: shifted(now(), LEASE_MS),
          account_high_water_id: accountId(9),
          conversion_high_water_id: conversionId(9),
        });
        await seedAccounts(
          accountTransition(1),
          accountTransition(2, {}, now()),
        );
        await seedConversions(
          conversionTransition(1, {
            quarantined: true,
            quarantine_reason: 'provider_order_ambiguous',
            event_type: 'quarantined',
          }),
          conversionTransition(2),
        );
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '61-repair-stops-after-its-limit-and-reads-no-more',
      REPAIR(2),
      () => repair(2),
      async () => {
        await seedAccounts(
          accountTransition(1),
          accountTransition(2),
          accountTransition(3),
        );
        await seedConversions(conversionTransition(1));
      },
    );

    record(
      '62-repair-pages-at-its-limit-and-stops-inside-a-page',
      REPAIR(3),
      () => repair(3),
      async () => {
        const rows = [1, 2, 3, 4, 5].map((n) => accountTransition(n));
        await seedAccounts(...rows);
        await seedOutbox(
          storedOutbox(
            1,
            'account_registration',
            String(rows[0].transition_id),
          ),
        );
      },
    );

    record(
      '63-repair-with-a-limit-of-zero-reads-nothing',
      REPAIR(0),
      () => repair(0),
      async () => {
        await seedAccounts(accountTransition(1));
      },
    );

    record(
      '64-repair-does-not-count-an-outbox-row-another-writer-stored-first',
      REPAIR(10),
      () => {
        // Between the existence read and the insert, the source's own writer
        // stores the row. Its id is the one the driver mints (the pinned
        // tail), so `rows` keeps it.
        const original = outbox.upsertIfAbsent.bind(outbox);
        jest
          .spyOn(outbox, 'upsertIfAbsent')
          .mockImplementationOnce(async (row) => {
            const stored = without(
              storedOutbox(1, row.source_type, row.source_event_id),
              '_id',
            );
            await raw(OUTBOX).insertOne({
              ...stored,
              status: 'pending',
              payload: { stored: 'by the source writer' },
            } as never);
            return original(row);
          });
        return repair(10);
      },
      async () => {
        await seedAccounts(accountTransition(1));
      },
    );

    record(
      '65-repair-builds-a-conversion-outbox-from-the-whole-transition-row',
      REPAIR(10),
      () => repair(10),
      async () => {
        await seedConversions(
          conversionTransition(1, {
            transition_id:
              'conversion:involve:default:INV%2F2026%2007:transition:v2',
            provider_conversion_id: 'INV/2026 07',
            transition_version: 2,
            from_status: 'pending',
            to_status: 'approved',
            event_type: 'approved',
            previous: { conversion_status: 'pending', payout: 40 },
            current: {
              conversion_status: 'approved',
              payout: 42.5,
              datetime_conversion: PURCHASED_AT,
            },
          }),
        );
      },
    );

    record(
      '66-repair-while-task-v2-is-disabled-answers-zero-and-reads-nothing',
      REPAIR(10),
      () => repair(10),
      async () => {
        taskV2Enabled = false;
        await seedAccounts(accountTransition(1));
      },
    );

    record(
      '67-repair-while-the-store-is-not-ready-is-refused-before-any-read',
      REPAIR(10),
      () => repair(10),
      async () => {
        readinessRefusal = new ServiceUnavailableException(NOT_READY);
        await seedAccounts(accountTransition(1));
      },
    );

    // ---- fixes: a sort, a page-2 cursor, a lease length, the default limits --

    record(
      '80-resolve-with-twenty-six-rows-takes-the-oldest-twenty-five',
      RESOLVE(),
      () => resolve(),
      async () => {
        // No limit is passed, so the default of 25 is the answer. Row 26 is
        // the newest and stays pending.
        await seedQuarantine(
          ...Array.from({ length: 26 }, (_, i) => quarantineRow(i + 1)),
        );
      },
    );

    record(
      '82-repair-of-one-takes-the-lowest-id-first',
      REPAIR(1),
      () => repair(1),
      async () => {
        // Stored 3, 1, 2. The operator repair's filter has no `_id` range, so
        // this read is a collection scan: natural order is not `_id` order.
        // A repair of one takes account 1.
        await seedAccounts(
          accountTransition(3),
          accountTransition(1),
          accountTransition(2),
        );
      },
    );

    record(
      '83-tick-holds-the-lease-for-five-minutes',
      TICK,
      () => tick(),
      async () => {
        // The lease is released when the tick ends, so the length is read
        // while the tick is inside the lifecycle call. Five minutes is 300000.
        duringIngest = async () => {
          const held = await raw(CURSORS).findOne({
            _id: CURSOR_ID as never,
          });
          const expires = held?.lease_expires_at;
          if (!(expires instanceof Date)) {
            throw new Error(
              'the cursor has no lease time while the tick resolves',
            );
          }
          await connection.collection(MARKS).insertOne({
            lease_ms_left: expires.getTime() - Date.now(),
          });
        };
        await freeCursor();
        await seedQuarantine(quarantineRow(1));
      },
    );

    record(
      '84-repair-of-one-conversion-takes-the-lowest-id-first',
      REPAIR(1),
      () => repair(1),
      async () => {
        // The same collection scan as step 82, on conversions. A repair of
        // one takes order-1.
        await seedConversions(
          conversionTransition(3),
          conversionTransition(1),
          conversionTransition(2),
        );
      },
    );

    record(
      '85-tick-reads-the-hundred-and-first-row-on-the-second-page',
      TICK,
      () => tick(),
      async () => {
        // The first 100 already have an outbox row. Page 2 is the `$gt` past
        // the 100th `_id`, and the tick repairs the 101st.
        await freeCursor();
        const rows = Array.from({ length: 101 }, (_, i) =>
          accountTransition(i + 1),
        );
        await seedAccounts(...rows);
        await seedOutbox(
          ...rows
            .slice(0, 100)
            .map((row, i) =>
              storedOutbox(
                i + 1,
                'account_registration',
                String(row.transition_id),
              ),
            ),
        );
      },
    );

    record(
      '86-repair-with-no-limit-stops-after-one-hundred',
      REPAIR_DEFAULT,
      () => repairDefault(),
      async () => {
        // No limit is passed, so the default of 100 is the answer. The 101st
        // account, the highest `_id`, is left without an outbox row.
        await seedAccounts(
          ...Array.from({ length: 101 }, (_, i) => accountTransition(i + 1)),
        );
      },
    );
  },
);
