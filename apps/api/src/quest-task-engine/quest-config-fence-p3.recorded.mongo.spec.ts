import { ServiceUnavailableException } from '@nestjs/common';
import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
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

import { MongoQuestConfigFenceAdapter } from './quest-config-fence.mongo.adapter';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from './quest-task-index.contract';
import { QuestTaskStateInspectorService } from './quest-task-state-inspector.service';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from './schemas/quest-account-transition.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';
import {
  QuestSourceConfigFence,
  QuestSourceConfigFenceSchema,
} from './schemas/quest-source-config-fence.schema';
import {
  QuestTaskProgress,
  QuestTaskProgressSchema,
} from './schemas/quest-task-progress.schema';

/**
 * #6403 Part 3, first slice: the commands and answers of the quest config
 * fence today, before its calls move behind the data-access layer.
 *
 * Entry points, all in `quest-revision-fence.service.ts` and
 * `quest-task-state-inspector.service.ts`:
 * - `touchSourceConfigFenceInSession` and `freezeMatchingInSession`, which
 *   registration and conversion lifecycle call inside their own source
 *   transaction. Their recorded specs stand the fence in, so its own commands
 *   were recorded nowhere. Here a step opens the caller's transaction itself
 *   (`session.withTransaction`, as both callers do) and calls the method in it.
 * - `withTaskConfigEditFence`, which `point.service.ts` (founder-locked, not
 *   booted here) calls for a task-config edit. It opens its own transaction.
 *
 * `QuestTaskTransactionService` is not a file of this Part: a stand-in answers
 * its readiness check and logs each call, so a step shows the check runs before
 * anything else and that a refusal sends nothing. The outbox consumer and the
 * reconciliation scan are later slices of Part 3 and are not booted here.
 *
 * Each step is its own test and can be run alone with `-t <step name>`. It
 * empties every collection, puts the clock at 12:00 Bangkok on 17 July 2026
 * plus as many minutes as its number, and seeds in `prepare`, so `rows` shows
 * only what the call changed. Seeds go through a second connection, raw, so a
 * step can store a value the schema would cast (a revision stored as text).
 * The rows are read through that second connection too, so those reads are not
 * in `commands`.
 *
 * `commands` keeps every driver command on the logged collections with whether
 * it ran in the transaction, and each `commitTransaction` and
 * `abortTransaction` under the name `(transaction)`. `lsid`, `txnNumber` and
 * `$db` are not recorded. The inspector starts four reads at once
 * (`Promise.all`); a step that reaches them runs the edit through the command
 * log's `concurrently`, which lists each round of commands as one entry and the
 * four reads as a set, since the driver sends them in no fixed order.
 *
 * Every query predicate has a step whose decoy meets the other predicates and
 * fails that one, and each date bound has a row exactly on it. The freeze read
 * has no sort, so its quests are seeded in the order of the index it can use
 * (`publication_status`, `start_date`, `end_date`): a collection scan and the
 * index then return them in the same order, and the updates go out in it.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDINGS = `${__dirname}/../test-support/recorded/quest-config-fence-p3`;
const FENCE_ID = QUEST_TASK_V2_CANONICAL_FENCE_ID;
const FENCE_COLLECTION = 'quest_source_config_fence';
/** The name `commands` lists a transaction's commit or abort under. */
const TRANSACTION = '(transaction)';
const LOGGED = [
  FENCE_COLLECTION,
  'quests',
  'quest_task_progress',
  'points',
  'quest_account_transitions',
  'quest_conversion_transitions',
] as const;

/** 12:00 in Bangkok on 17 July 2026. A step's clock adds its number in minutes. */
const CLOCK_BASE = Date.parse('2026-07-17T05:00:00.000Z');
const WINDOW_START = new Date('2026-07-01T00:00:00.000Z');
const WINDOW_END = new Date('2026-07-31T16:59:59.999Z');
/** The time of the source fact a freeze step asks about. */
const MOMENT = new Date('2026-07-15T03:00:00.000Z');
const DISABLED = 'Quest task-v2 is disabled by QUEST_TASK_V2_ENABLED.';

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

function shifted(date: Date, ms: number): Date {
  return new Date(date.getTime() + ms);
}

const QUEST = oid(4);
const OTHER_QUEST = oid(5);
/** A quest id with hex letters, so its text in capitals differs. */
const LETTERED_QUEST = new Types.ObjectId('64030000000000000000003a');

function stepClock(name: string): Date {
  const number = /^(\d+)/.exec(name);
  if (!number) throw new Error(`Step ${name} does not start with a number.`);
  return new Date(CLOCK_BASE + Number(number[1]) * 60_000);
}

/** A stored row as JSON keeps it: keys sorted, dates and ids tagged. */
function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** A command as `commands` keeps it, with whether it ran in the transaction. */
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
  return summarizeMongoCommand(commandName, command).map((row) => ({
    ...(row as Record<string, unknown>),
    inTransaction,
  }));
}

/** The logged collections a step changed, each read whole after the call. */
function rowChanges(reader: () => Connection): EffectSource {
  let before = new Map<string, string>();
  const read = async () => {
    const rows = new Map<string, string>();
    for (const name of LOGGED) {
      const listed = await reader()
        .collection(name)
        .find({})
        .sort({ _id: 1 })
        .toArray();
      rows.set(name, JSON.stringify(listed.map((row) => plain(row))));
    }
    return rows;
  };
  return {
    begin: async () => {
      before = await read();
    },
    end: async () => {
      const after = await read();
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

function questRow(
  id: Types.ObjectId,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    name: `quest ${id.toHexString().slice(-2)}`,
    reward_model: 'task_v2',
    publication_status: 'published',
    status: 'open',
    config_revision: 1,
    start_date: WINDOW_START,
    end_date: WINDOW_END,
    ...extra,
  };
}

function signUp(n: number, occurredAt: Date): Record<string, unknown> {
  return {
    _id: oid(n),
    transition_id: `account:${oid(n).toHexString()}:created:v1`,
    user_id: oid(100 + n),
    version: 1,
    registration_source: 'line',
    occurred_at: occurredAt,
    payload_hash: `hash-${n}`,
  };
}

function purchase(
  n: number,
  purchasedAt: Date,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: oid(n),
    transition_id: `conversion:involve:default:order-${n}:transition:v1`,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `order-${n}`,
    transition_version: 1,
    event_type: 'approved',
    occurred_at: purchasedAt,
    payload_hash: `hash-${n}`,
    current: { datetime_conversion: purchasedAt, conversion_status: 'pending' },
    quarantined: false,
    ...extra,
  };
}

function progressRow(n: number, questId: Types.ObjectId) {
  return {
    _id: oid(n),
    quest_id: questId,
    task_key: 'task_signup_001',
    task_type: 'signup',
    progress_scope_key: `scope:${n}`,
    beneficiary_user_id: oid(200 + n),
    current_value: 0,
    target_value: 1,
  };
}

function award(n: number, key: string) {
  return {
    _id: oid(n),
    user_id: oid(300 + n),
    type: 'add',
    point: 10,
    description: 'quest award',
    idempotency_key: key,
  };
}

type EditOperation = (
  state: unknown,
  session: ClientSession,
) => Promise<unknown>;

describeLocalMongo(
  'quest config fence recorded before the data-access move (#6403 Part 3)',
  () => {
    jest.setTimeout(120_000);
    const database = `quest_config_fence_p3_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let reader: Connection;
    let quests: Model<Quest>;
    let fences: Model<QuestSourceConfigFence>;
    let fence: QuestRevisionFenceService;
    let inspector: QuestTaskStateInspectorService;

    const readiness = callLog();
    const operations = callLog();
    let readinessRefusal: Error | null = null;
    const transactions = {
      assertEnabledAndReady: async () => {
        readiness.record('assertEnabledAndReady');
        if (readinessRefusal) throw readinessRefusal;
        return {
          supported: true,
          topology: 'replica-set',
          logical_sessions: true,
        };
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
        operation: operations.source,
        commands,
        rows: rowChanges(() => reader),
      },
    });

    beforeAll(async () => {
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
      quests = connection.model(Quest.name, QuestSchema);
      fences = connection.model(
        QuestSourceConfigFence.name,
        QuestSourceConfigFenceSchema,
      );
      const progress = connection.model(
        QuestTaskProgress.name,
        QuestTaskProgressSchema,
      );
      const points = connection.model(Point.name, PointSchema);
      const accountTransitions = connection.model(
        QuestAccountTransition.name,
        QuestAccountTransitionSchema,
      );
      const conversionTransitions = connection.model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      );
      const models: Model<never>[] = [
        fences,
        quests,
        progress,
        points,
        accountTransitions,
        conversionTransitions,
      ] as never;
      for (const model of models) await model.createCollection();
      for (const model of models) await model.createIndexes();
      const fencePort = new MongoQuestConfigFenceAdapter(
        quests,
        fences,
        progress,
        points,
        accountTransitions,
        conversionTransitions,
      );
      fence = new QuestRevisionFenceService(fencePort);
      inspector = new QuestTaskStateInspectorService(
        new MongoTransactionAdapter(connection),
        fencePort,
        transactions as never,
        fence,
      );
    });

    afterAll(async () => {
      checkEveryStepReplayed(
        recorded.unreplayed(),
        RECORDINGS,
        jestRunFilter(),
      );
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
      readinessRefusal = null;
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      readinessRefusal = null;
    });

    function raw(name: (typeof LOGGED)[number]) {
      return reader.collection(name);
    }

    async function resetStore(): Promise<void> {
      await reader.db!.command({
        collMod: FENCE_COLLECTION,
        validator: {},
        validationLevel: 'off',
      });
      for (const name of LOGGED) await raw(name).deleteMany({});
    }

    async function seedFence(
      fields: Record<string, unknown> = { revision: 3 },
    ): Promise<void> {
      await raw(FENCE_COLLECTION).insertOne({
        _id: FENCE_ID as never,
        fence_key: FENCE_ID,
        ...fields,
      });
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

    /**
     * What the call answered, or what it threw. Only the service's own call
     * goes in here: an error of the harness (a `concurrently` refusal) must
     * fail the step, not be recorded as its answer.
     */
    async function outcome(body: () => Promise<unknown>): Promise<unknown> {
      try {
        const value = await body();
        // JSON drops `undefined`; a void answer is written as the harness
        // writes one (`{ "$undefined": true }`), not as a missing key.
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
          await resetStore();
          readinessRefusal = null;
          jest.setSystemTime(stepClock(name));
          if (seed) await seed();
        }),
      );
    }

    /** The caller's source transaction, as registration and lifecycle open it. */
    async function inCallerTransaction<T>(
      body: (session: ClientSession) => Promise<T>,
    ): Promise<T> {
      const session = await connection.startSession();
      try {
        let result!: T;
        await session.withTransaction(async () => {
          result = await body(session);
        });
        return result;
      } finally {
        await session.endSession();
      }
    }

    const touch = () =>
      outcome(() =>
        inCallerTransaction((session) =>
          fence.touchSourceConfigFenceInSession(session),
        ),
      );

    const freeze = (qualifyingAt: Date) =>
      outcome(() =>
        inCallerTransaction((session) =>
          fence.freezeMatchingInSession(qualifyingAt, session),
        ),
      );

    /**
     * The config edit, with an operation that logs the state it was given and
     * answers. `groups` runs it through `commands.concurrently` for a step
     * that reaches the four reads started together.
     */
    function edit(
      questId: string,
      options: {
        operation?: EditOperation;
        window?: unknown;
        groups?: number[];
      } = {},
    ): Promise<unknown> {
      const operation: EditOperation =
        options.operation ?? (async () => ({ answer: 'edited' }));
      const call = () =>
        outcome(() =>
          inspector.withTaskConfigEditFence(
            questId,
            async (state, session) => {
              operations.record(state);
              return operation(state, session);
            },
            options.window as never,
          ),
        );
      return options.groups
        ? commands.concurrently(call, { groups: options.groups })
        : call();
    }

    /** Fence read, fence write, quest read, the four reads, commit. */
    const READ_ALL = [1, 1, 1, 4, 1];

    const editCall = (questId: string, window?: unknown) => ({
      method: 'withTaskConfigEditFence',
      questId,
      ...(window === undefined ? {} : { window }),
    });

    // ---- touchSourceConfigFenceInSession ------------------------------------

    const TOUCH = {
      method: 'touchSourceConfigFenceInSession',
      in: 'the caller transaction',
    };

    record('01-touch-moves-the-fence-revision-up-by-one', TOUCH, touch, () =>
      seedFence(),
    );

    record('02-touch-without-a-fence-row-is-refused', TOUCH, touch);

    record(
      '03-touch-of-a-row-with-the-fence-key-under-another-id-is-refused',
      TOUCH,
      touch,
      async () => {
        await raw(FENCE_COLLECTION).insertOne({
          _id: 'task-v2-source-config-v0' as never,
          fence_key: FENCE_ID,
          revision: 3,
        });
      },
    );

    record(
      '04-touch-of-a-row-with-the-fence-id-and-another-key-is-refused',
      TOUCH,
      touch,
      async () => {
        await raw(FENCE_COLLECTION).insertOne({
          _id: FENCE_ID as never,
          fence_key: 'task-v2-source-config-v0',
          revision: 3,
        });
      },
    );

    record(
      '05-touch-of-a-revision-stored-as-text-is-refused',
      TOUCH,
      touch,
      () => seedFence({ revision: '3' }),
    );

    record('06-touch-of-a-negative-revision-is-refused', TOUCH, touch, () =>
      seedFence({ revision: -1 }),
    );

    record('07-touch-of-a-fractional-revision-is-refused', TOUCH, touch, () =>
      seedFence({ revision: 1.5 }),
    );

    record(
      '08-touch-of-the-largest-safe-revision-is-refused',
      TOUCH,
      touch,
      () => seedFence({ revision: Number.MAX_SAFE_INTEGER }),
    );

    record(
      '09-touch-of-one-below-the-largest-safe-revision-moves-it-to-the-largest',
      TOUCH,
      touch,
      () => seedFence({ revision: Number.MAX_SAFE_INTEGER - 1 }),
    );

    record('10-touch-of-revision-zero-moves-it-to-one', TOUCH, touch, () =>
      seedFence({ revision: 0 }),
    );

    record(
      '11-touch-of-a-row-without-a-revision-is-refused',
      TOUCH,
      touch,
      () => seedFence({}),
    );

    // ---- freezeMatchingInSession --------------------------------------------

    const FREEZE = {
      method: 'freezeMatchingInSession',
      qualifyingAt: MOMENT.toISOString(),
      in: 'the caller transaction',
    };

    record(
      '20-freeze-stamps-the-open-quest-that-holds-the-moment',
      FREEZE,
      () => freeze(MOMENT),
      async () => {
        await seedFence();
        await raw('quests').insertOne(
          questRow(oid(20), { config_revision: 6 }),
        );
      },
    );

    record(
      '21-freeze-skips-a-quest-failing-each-condition-and-takes-both-bounds',
      FREEZE,
      () => freeze(MOMENT),
      async () => {
        await seedFence();
        // The three that match, in index order: no publication status first,
        // then published by start date, then by end date.
        const noStatus = questRow(oid(21), { config_revision: 1 });
        delete noStatus.publication_status;
        await raw('quests').insertMany([
          noStatus,
          questRow(oid(22), { config_revision: 2, end_date: MOMENT }),
          questRow(oid(23), { config_revision: 3, start_date: MOMENT }),
        ]);
        const noModel = questRow(oid(25));
        delete noModel.reward_model;
        await raw('quests').insertMany([
          questRow(oid(24), { reward_model: 'legacy_v1' }),
          noModel,
          questRow(oid(26), { publication_status: 'draft' }),
          questRow(oid(27), { start_date: shifted(MOMENT, 1) }),
          questRow(oid(28), { end_date: shifted(MOMENT, -1) }),
        ]);
      },
    );

    record(
      '22-freeze-skips-a-frozen-quest-and-stamps-one-whose-freeze-time-is-null',
      FREEZE,
      () => freeze(MOMENT),
      async () => {
        await seedFence();
        await raw('quests').insertMany([
          questRow(oid(30), {
            config_revision: 4,
            task_v2_state_frozen_at: shifted(MOMENT, -60_000),
            task_v2_state_frozen_revision: 4,
            task_v2_state_frozen_reason: 'progress',
          }),
          questRow(oid(31), {
            config_revision: 5,
            task_v2_state_frozen_at: null,
          }),
        ]);
      },
    );

    record(
      '23-freeze-of-a-quest-with-no-stored-revision-matches-nothing',
      FREEZE,
      () => freeze(MOMENT),
      async () => {
        await seedFence();
        const noRevision = questRow(oid(32));
        delete noRevision.config_revision;
        await raw('quests').insertOne(noRevision);
      },
    );

    record(
      '24-freeze-of-a-revision-stored-as-text-matches-nothing',
      FREEZE,
      () => freeze(MOMENT),
      async () => {
        await seedFence();
        await raw('quests').insertOne(
          questRow(oid(33), { config_revision: '7' }),
        );
      },
    );

    record(
      '25-freeze-stamps-each-quest-with-its-own-revision',
      FREEZE,
      () => freeze(MOMENT),
      async () => {
        await seedFence();
        await raw('quests').insertMany([
          questRow(oid(34), { config_revision: 2 }),
          questRow(oid(35), { config_revision: 9 }),
          questRow(oid(36), { config_revision: 0 }),
        ]);
      },
    );

    record(
      '26-freeze-with-no-quest-holding-the-moment-still-moves-the-fence',
      FREEZE,
      () => freeze(MOMENT),
      async () => {
        await seedFence();
        await raw('quests').insertOne(
          questRow(oid(37), { publication_status: 'draft' }),
        );
      },
    );

    record(
      '27-freeze-without-a-fence-row-is-refused-before-any-quest-read',
      FREEZE,
      () => freeze(MOMENT),
      async () => {
        await raw('quests').insertOne(questRow(oid(38)));
      },
    );

    record(
      '28-freeze-meets-a-rival-write-to-its-quest-and-the-caller-transaction-runs-again',
      FREEZE,
      () => {
        // Between the read of the candidates and the freeze of the first one,
        // another writer freezes that quest and commits. The freeze then meets
        // a write conflict, the caller's transaction runs again, and the
        // second run reads the quest frozen and leaves it.
        const original = quests.updateOne.bind(quests);
        jest.spyOn(quests, 'updateOne').mockImplementationOnce(((
          ...args: unknown[]
        ) =>
          (async () => {
            await raw('quests').updateOne(
              { _id: oid(39) },
              {
                $set: {
                  task_v2_state_frozen_at: shifted(MOMENT, 60_000),
                  task_v2_state_frozen_revision: 1,
                  task_v2_state_frozen_reason: 'progress',
                },
              },
            );
            return (original as (...a: unknown[]) => unknown)(...args);
          })()) as never);
        return freeze(MOMENT);
      },
      async () => {
        await seedFence();
        await raw('quests').insertOne(questRow(oid(39)));
      },
    );

    // ---- withTaskConfigEditFence --------------------------------------------

    const hex = QUEST.toHexString();
    const seedQuest = async (extra: Record<string, unknown> = {}) => {
      await seedFence();
      await raw('quests').insertOne(questRow(QUEST, extra));
    };

    record(
      '40-edit-of-a-quest-with-no-source-fact-progress-or-award',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      () => seedQuest(),
    );

    record(
      '41-edit-of-a-quest-frozen-by-the-outbox-reads-an-outbox',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      () =>
        seedQuest({
          task_v2_state_frozen_at: shifted(MOMENT, -60_000),
          task_v2_state_frozen_revision: 1,
          task_v2_state_frozen_reason: 'outbox',
        }),
    );

    record(
      '42-edit-of-a-quest-frozen-for-progress-reads-no-outbox',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      () =>
        seedQuest({
          task_v2_state_frozen_at: shifted(MOMENT, -60_000),
          task_v2_state_frozen_revision: 1,
          task_v2_state_frozen_reason: 'progress',
        }),
    );

    record(
      '43-edit-of-a-quest-with-the-outbox-reason-and-no-freeze-time-reads-no-outbox',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      () =>
        seedQuest({
          task_v2_state_frozen_at: null,
          task_v2_state_frozen_reason: 'outbox',
        }),
    );

    record(
      '44-edit-reads-no-outbox-from-sign-ups-one-ms-outside-the-window',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_account_transitions').insertMany([
          signUp(41, shifted(WINDOW_START, -1)),
          signUp(42, shifted(WINDOW_END, 1)),
        ]);
      },
    );

    record(
      '45-edit-reads-an-outbox-from-a-sign-up-on-the-window-start',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_account_transitions').insertOne(
          signUp(43, WINDOW_START),
        );
      },
    );

    record(
      '46-edit-reads-an-outbox-from-a-sign-up-on-the-window-end',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_account_transitions').insertOne(
          signUp(44, WINDOW_END),
        );
      },
    );

    record(
      '47-edit-reads-no-outbox-from-a-quarantined-purchase-or-one-outside-the-window',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_conversion_transitions').insertMany([
          purchase(45, MOMENT, { quarantined: true }),
          purchase(46, shifted(WINDOW_START, -1)),
          purchase(47, shifted(WINDOW_END, 1)),
        ]);
      },
    );

    record(
      '48-edit-reads-an-outbox-from-a-purchase-that-is-not-quarantined',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_conversion_transitions').insertOne(
          purchase(48, MOMENT),
        );
      },
    );

    record(
      '49-edit-reads-an-outbox-from-a-purchase-with-no-quarantine-field',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        const row = purchase(49, MOMENT);
        delete row.quarantined;
        await raw('quest_conversion_transitions').insertOne(row);
      },
    );

    record(
      '50-edit-reads-an-outbox-from-a-purchase-on-the-window-start',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_conversion_transitions').insertOne(
          purchase(50, WINDOW_START),
        );
      },
    );

    record(
      '51-edit-reads-an-outbox-from-a-purchase-on-the-window-end',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_conversion_transitions').insertOne(
          purchase(51, WINDOW_END),
        );
      },
    );

    record(
      '52-edit-reads-no-progress-from-another-quests-progress',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_task_progress').insertOne(
          progressRow(52, OTHER_QUEST),
        );
      },
    );

    record(
      '53-edit-reads-progress-from-this-quests-progress',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_task_progress').insertOne(progressRow(53, QUEST));
      },
    );

    record(
      '54-edit-reads-an-award-from-a-point-key-of-this-quest',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('points').insertOne(
          award(
            54,
            `quest:${hex}:task:task_signup_001:member:${oid(254).toHexString()}`,
          ),
        );
      },
    );

    record(
      '55-edit-reads-no-award-from-keys-of-another-quest-a-prefix-or-another-suffix',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('points').insertMany([
          award(55, `quest:${OTHER_QUEST.toHexString()}:task:task_signup_001`),
          award(56, `old:quest:${hex}:task:task_signup_001`),
          award(57, `quest:${hex}:taskx:task_signup_001`),
          award(58, `QUEST:${hex}:task:task_signup_001`),
        ]);
      },
    );

    const capitals = LETTERED_QUEST.toHexString().toUpperCase();
    record(
      '56-edit-of-a-quest-id-in-capitals-reads-progress-but-no-award-under-the-lower-case-key',
      editCall(capitals),
      () => edit(capitals, { groups: READ_ALL }),
      async () => {
        await seedFence();
        await raw('quests').insertOne(questRow(LETTERED_QUEST));
        await raw('quest_task_progress').insertOne(
          progressRow(59, LETTERED_QUEST),
        );
        await raw('points').insertOne(
          award(
            60,
            `quest:${LETTERED_QUEST.toHexString()}:task:task_signup_001`,
          ),
        );
      },
    );

    const AUGUST = {
      start_at: new Date('2026-08-01T00:00:00.000Z'),
      end_at: new Date('2026-08-10T00:00:00.000Z'),
    };

    record(
      '57-edit-with-a-candidate-window-reads-a-sign-up-in-that-window',
      editCall(hex, AUGUST),
      () => edit(hex, { window: AUGUST, groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_account_transitions').insertOne(
          signUp(61, new Date('2026-08-05T00:00:00.000Z')),
        );
      },
    );

    record(
      '57b-edit-with-a-candidate-window-reads-no-sign-up-in-the-quests-own-dates',
      editCall(hex, AUGUST),
      () => edit(hex, { window: AUGUST, groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_account_transitions').insertOne(signUp(62, MOMENT));
      },
    );

    const LATE_START = { start_at: new Date('2026-07-20T00:00:00.000Z') };

    record(
      '58-edit-with-only-a-candidate-start-reads-no-sign-up-before-it',
      editCall(hex, LATE_START),
      () => edit(hex, { window: LATE_START, groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_account_transitions').insertOne(
          signUp(63, new Date('2026-07-10T00:00:00.000Z')),
        );
      },
    );

    record(
      '58b-edit-with-only-a-candidate-start-ends-at-the-quests-end',
      editCall(hex, LATE_START),
      () => edit(hex, { window: LATE_START, groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_account_transitions').insertOne(
          signUp(64, WINDOW_END),
        );
      },
    );

    const BACKWARDS = { start_at: AUGUST.end_at, end_at: AUGUST.start_at };
    record(
      '59-edit-with-a-window-starting-after-it-ends-is-refused',
      editCall(hex, BACKWARDS),
      () => edit(hex, { window: BACKWARDS }),
      () => seedQuest(),
    );

    const INSTANT = { start_at: MOMENT, end_at: MOMENT };
    record(
      '60-edit-with-a-window-starting-when-it-ends-reads-that-instant',
      editCall(hex, INSTANT),
      () => edit(hex, { window: INSTANT, groups: READ_ALL }),
      async () => {
        await seedQuest();
        await raw('quest_account_transitions').insertOne(signUp(65, MOMENT));
      },
    );

    const UNREADABLE = { start_at: 'not a date', end_at: WINDOW_END };
    record(
      '61-edit-with-an-unreadable-window-start-is-refused',
      editCall(hex, UNREADABLE),
      () => edit(hex, { window: UNREADABLE }),
      () => seedQuest(),
    );

    record(
      '62-edit-of-a-quest-that-is-not-there-is-refused-and-writes-nothing',
      editCall(hex),
      () => edit(hex),
      () => seedFence(),
    );

    record(
      '63-edit-of-an-id-that-is-not-an-id-is-refused-before-any-read',
      editCall('not-an-id'),
      () => edit('not-an-id'),
      () => seedQuest(),
    );

    record(
      '64-edit-while-task-v2-is-not-ready-is-refused-before-the-id-check',
      editCall('not-an-id'),
      () => {
        readinessRefusal = new ServiceUnavailableException(DISABLED);
        return edit('not-an-id');
      },
      () => seedQuest(),
    );

    record(
      '65-edit-without-a-fence-row-is-refused-before-the-quest-read',
      editCall(hex),
      () => edit(hex),
      async () => {
        await raw('quests').insertOne(questRow(QUEST));
      },
    );

    const configWrite = (session: ClientSession) =>
      quests.updateOne(
        { _id: QUEST },
        { $inc: { config_revision: 1 } },
        { session },
      );

    record(
      '66-edit-whose-operation-writes-commits-that-write-with-the-fence',
      editCall(hex),
      () =>
        edit(hex, {
          operation: async (_state, session) => {
            await configWrite(session);
            return { answer: 'saved' };
          },
          groups: [1, 1, 1, 4, 1, 1],
        }),
      () => seedQuest(),
    );

    record(
      '67-edit-whose-operation-throws-rolls-back-its-write-and-the-fence',
      editCall(hex),
      () =>
        edit(hex, {
          operation: async (_state, session) => {
            await configWrite(session);
            throw new Error('the edit was refused after its write');
          },
          groups: [1, 1, 1, 4, 1, 1],
        }),
      () => seedQuest(),
    );

    record(
      '68-edit-meets-a-rival-fence-write-and-runs-again',
      editCall(hex),
      () => {
        // Between the fence read and the fence write, a source transaction
        // elsewhere moves the fence and commits. The edit's fence write then
        // meets a write conflict and the whole edit runs again.
        const original = fences.updateOne.bind(fences);
        jest.spyOn(fences, 'updateOne').mockImplementationOnce(((
          ...args: unknown[]
        ) =>
          (async () => {
            await raw(FENCE_COLLECTION).updateOne(
              { _id: FENCE_ID as never },
              { $inc: { revision: 1 } },
            );
            return (original as (...a: unknown[]) => unknown)(...args);
          })()) as never);
        return edit(hex, { groups: [1, 1, 1, 1, 1, 1, 4, 1] });
      },
      () => seedQuest(),
    );

    record(
      '69-edit-meets-a-rival-write-during-its-operation-and-runs-the-operation-again',
      editCall(hex),
      () => {
        // On the first run, while the operation runs, another writer adds a
        // sign-up in the window and renames the quest, and commits. The
        // operation's own write to the quest then meets a write conflict, the
        // edit runs again, and the operation is called again with what the
        // rival left.
        let calls = 0;
        return edit(hex, {
          operation: async (_state, session) => {
            calls += 1;
            if (calls === 1) {
              await raw('quest_account_transitions').insertOne(
                signUp(66, MOMENT),
              );
              await raw('quests').updateOne(
                { _id: QUEST },
                { $set: { name: 'renamed by a rival' } },
              );
            }
            await configWrite(session);
            return { answer: 'saved', run: calls };
          },
          groups: [1, 1, 1, 4, 1, 1, 1, 1, 1, 4, 1, 1],
        });
      },
      () => seedQuest(),
    );

    record(
      '70-edit-whose-fence-write-the-store-refuses-rejects-with-the-store-error',
      editCall(hex),
      () => edit(hex),
      async () => {
        await seedQuest();
        await reader.db!.command({
          collMod: FENCE_COLLECTION,
          validator: { revision: { $lt: 4 } },
          validationLevel: 'strict',
          validationAction: 'error',
        });
      },
    );

    const UNREADABLE_END = { start_at: WINDOW_START, end_at: 'not a date' };
    record(
      '71-edit-with-an-unreadable-window-end-is-refused',
      editCall(hex, UNREADABLE_END),
      () => edit(hex, { window: UNREADABLE_END }),
      () => seedQuest(),
    );

    const ONE_MS_BACK = { start_at: shifted(MOMENT, 1), end_at: MOMENT };
    record(
      '72-edit-with-a-window-starting-one-ms-after-it-ends-is-refused',
      editCall(hex, ONE_MS_BACK),
      () => edit(hex, { window: ONE_MS_BACK }),
      () => seedQuest(),
    );

    record(
      '74-edit-of-a-quest-frozen-for-an-award-reads-no-outbox',
      editCall(hex),
      () => edit(hex, { groups: READ_ALL }),
      () =>
        seedQuest({
          task_v2_state_frozen_at: shifted(MOMENT, -60_000),
          task_v2_state_frozen_revision: 1,
          task_v2_state_frozen_reason: 'award',
        }),
    );

    record(
      '75-freeze-then-the-caller-transaction-aborts-leaves-the-quest-unfrozen',
      FREEZE,
      () =>
        // The freeze's quest write shares this transaction. Throwing after it
        // aborts the caller, so a write that left the session would stay.
        outcome(() =>
          inCallerTransaction(async (session) => {
            await fence.freezeMatchingInSession(MOMENT, session);
            throw new Error('the caller aborted after the freeze');
          }),
        ),
      async () => {
        await seedFence();
        await raw('quests').insertOne(
          questRow(oid(75), { config_revision: 6 }),
        );
      },
    );

    record(
      '76-edit-reads-what-the-transaction-saw-not-what-a-rival-committed-since',
      editCall(hex),
      () => {
        // The fence touch is the transaction's first read. These five writes
        // commit on the other connection after that snapshot and before the
        // quest read returns: an in-session read still sees the seed.
        const original = quests.findById.bind(quests);
        jest.spyOn(quests, 'findById').mockImplementationOnce(((
          ...args: unknown[]
        ) =>
          (async () => {
            await raw('quest_account_transitions').insertOne(
              signUp(76, MOMENT),
            );
            await raw('quest_conversion_transitions').insertOne(
              purchase(77, MOMENT),
            );
            await raw('quest_task_progress').insertOne(progressRow(78, QUEST));
            await raw('points').insertOne(
              award(79, `quest:${hex}:task:task_signup_001`),
            );
            await raw('quests').updateOne(
              { _id: QUEST },
              {
                $set: {
                  task_v2_state_frozen_at: shifted(MOMENT, -60_000),
                  task_v2_state_frozen_revision: 1,
                  task_v2_state_frozen_reason: 'outbox',
                },
              },
            );
            return (original as (...a: unknown[]) => unknown)(...args);
          })()) as never);
        return edit(hex, { groups: READ_ALL });
      },
      () => seedQuest(),
    );
  },
);
