import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import {
  QUEST_FX_RATE_PROVIDER,
  type QuestFxRateProvider,
} from 'src/quest-task-engine/quest-fx-rate.provider';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { QuestPrizeConfirmationService } from './quest-prize-confirmation.service';
import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { QuestProvisionalScoreModule } from './quest-provisional-score.module';
import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';
import { QuestProvisionalScoreReadService } from './quest-provisional-score.read.service';
import { QuestProvisionalScoreWorker } from './quest-provisional-score.worker';
import { QuestConversionScoreEvent } from './schemas/quest-conversion-score-event.schema';
import { QuestConversionScoreState } from './schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreJob } from './schemas/quest-provisional-score-job.schema';
import { QuestProvisionalScoreLease } from './schemas/quest-provisional-score-lease.schema';
import { QuestUserScoreProjection } from './schemas/quest-user-score-projection.schema';

/**
 * #6403 Part 5, PR A (the Plan's half a): what the provisional-score read
 * service and the prize check answer and send, recorded on today's code
 * before Part 5 moves the module's reads, coordinator, worker and prize
 * check behind the data-access layer. Each step records one service call
 * (`recordedServiceCalls`): the call, what it answered or threw, and its
 * effects (every driver command as its whole wire text, the row changes,
 * every log line).
 *
 * WHAT IS ALREADY PINNED ELSEWHERE. #6968 (worker, steps 33 to 57) and
 * #6970 (coordinator, steps 01 to 33) record what the coordinator and the
 * worker answer and write. No recorded suite on main reaches the read
 * service or the prize check: `adminStatus`, `liveScoring`, `leaderboard`
 * and `check` (12 calls: 10 in `quest-provisional-score.read.service.ts`,
 * 2 in `quest-prize-confirmation.service.ts`) are recorded here, groups B
 * (the board), L (live scoring), A (the admin status) and P (the prize
 * check). Group W adds what #6968 and #6970 cannot show: their command log
 * (`summarizeMongoCommand`) leaves out the coordinator's `distinct`, the
 * options of the worker's claim (`sort`, `new`) and of the scheduler's
 * bulk write (`ordered`), and every transaction field. Group W records one
 * step for each shape of the coordinator's 8 calls and the worker's 7 with
 * the whole command, so the move can be compared with today byte for byte.
 *
 * THE APP. The real `QuestProvisionalScoreModule` on a real replica set,
 * as production wires it, with only the FX provider replaced (a THB rate of
 * 1, no network). The module boots with the switch off, so its startup
 * guard reads nothing, and no scheduler runs.
 *
 * THE WIRE TEXT. Every command against the module's collections is kept
 * whole, apart from the fields the driver changes on every run (`lsid`,
 * `txnNumber`, `$db`, `$clusterTime`, a cursor id, a read concern's
 * `afterClusterTime`). `autocommit: false` and `startTransaction` stay, so a
 * command's place in a transaction is part of the recording. A sort is
 * written as a list of [key, direction] pairs, so its order is pinned too.
 * The `Promise.all` of the admin status starts seven reads at once, which
 * the driver sends in no fixed order: they are recorded as one set per
 * round (`concurrently`).
 *
 * THE ANSWERS KEEP THEIR TYPES. Every ObjectId is written `{ "$oid": ... }`
 * and every Date `{ "$date": ... }`, in answers, commands and rows, so an id
 * or a date that comes back as text fails the replay. A 64-hex digest (a job
 * or event key, a payload hash, a projection hash) is written as its first
 * eight characters, `<sha256 1a2b3c4d>`: still pinned, and not a
 * high-entropy string a secret scanner would flag.
 *
 * THE CLOCK. Every step sets the clock (05:00 UTC on 15 Nov 2026) before it
 * stores a row, and stores its rows with the driver, so a row lacks every
 * field the step leaves out (Mongoose would fill schema defaults).
 *
 * THE DECOYS. Every read has, for each predicate, a row that differs in
 * that predicate alone, stored BEFORE the rows the read should find, so a
 * read that lost the predicate meets the decoy first (natural order) and the
 * answer changes: another quest, another projection version, a score of 0
 * or none, a projection whose member was deleted, another lease key, a job
 * of another quest or status. Sorted reads store rows whose sort keys
 * disagree with their stored order. Where only one row answers (the oldest
 * queued job, the newest completed job, a lease), each `$in` value has a
 * step where the answer comes from it alone (55 to 57). MongoDB answers an
 * unsorted job read in the order of the dispatch index (status, then
 * creation time), so 57b and 57c store jobs whose index order disagrees
 * with the sort: a read that lost its sort answers another job there.
 *
 * WHAT NO ANSWER HERE CAN SHOW (the move's port contract pins the first
 * two by the port's own answer):
 * - the order of the admin evidence rows: the evidence hashes sort again;
 * - the order ids of the prize check's order read: a read of more orders
 *   only adds approved ids, and the count walks the holder's states;
 * - the board's `user_id` tie-break on MongoDB: the rank index already
 *   lists tied members by id.
 * Each is pinned by its command here. A board row without a member joins a
 * member stored under a null id (step 02 stores one with the raw insert
 * command, since the driver gives a null `_id` an id of its own), so a
 * member filter that let a missing member in answers that row there.
 *
 * `P5_ANSWERS_ONLY=1` replays every step against its answer, rows and log
 * lines without the command log, to grade a mutant as killed by an answer.
 *
 * THE GATES. The board is readable only in live mode, for a quest whose
 * configuration passes every clause of `allowlisted`, in the live or frozen
 * state. Group L flips each clause alone, with the boundary of each
 * comparison and the value on either side; group B flips the mode, the
 * configuration and the state, and pins that the readability check answers
 * before the member id check (B05). The admin status flips each freshness
 * and progress boundary of the point gap scan (A11 to A16).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const UUID_KEY = '__questScoreP5ReadUuid';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { [UUID_KEY]?: number };
      slot[UUID_KEY] = (slot[UUID_KEY] ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot[UUID_KEY]).padStart(12, '0')}`;
    },
  };
});

jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  return {
    ...actual,
    randomUUID: () => {
      const slot = globalThis as { [UUID_KEY]?: number };
      slot[UUID_KEY] = (slot[UUID_KEY] ?? 0) + 1;
      return `00000000-0000-4000-8000-${String(slot[UUID_KEY]).padStart(12, '0')}`;
    },
  };
});

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/quest-provisional-score-p5-read',
);

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const WINDOW_START = new Date('2026-11-01T00:00:00.000Z');
const WINDOW_END = new Date('2026-11-20T00:00:00.000Z');
const GRACE_END = new Date('2026-11-25T00:00:00.000Z');
const FROZEN_AT = new Date('2026-11-14T00:00:00.000Z');
const CONVERSION_AT = new Date('2026-11-10T05:00:00.000Z');

const HOUR = 60 * 60_000;
const ago = (ms: number) => new Date(RECORDED_AT.getTime() - ms);
const later = (ms: number) => new Date(RECORDED_AT.getTime() + ms);

const GAP_SCAN_LEASE_KEY = 'quest-provisional-score:gap-scan:v1';
const POINT_GAP_SCAN_LEASE_KEY = 'quest-provisional-score:point-gap-scan:v1';
const RECONCILIATION_LEASE_KEY =
  'quest-provisional-score:authoritative-reconciliation:v1';
const OTHER_LEASE_KEY = 'quest-provisional-score:decoy-lease:v1';

const COLLECTIONS = {
  quests: 'quests',
  users: 'users',
  conversions: 'conversions',
  points: 'points',
  offers: 'offers',
  projections: 'quest_user_score_projections',
  jobs: 'quest_provisional_score_jobs',
  leases: 'quest_provisional_score_leases',
  states: 'quest_conversion_score_states',
  events: 'quest_conversion_score_events',
} as const;

/** The pseudo collection a commit or an abort is logged under. */
const TRANSACTION = '$transaction';
/** The comment the row snapshots send, so the command log leaves them out. */
const SNAPSHOT = 'p5-read-recorded-rows';
/** Where a collection waits while a failing view stands in its place. */
const PARKED = '_p5_parked';

const ENV_KEYS = [
  'QUEST_PROVISIONAL_SCORE_MODE',
  'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
  'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
] as const;

// --- ids: `6403a5`, a group, then a counter (hex order is number order) ---

function fixedHex(group: number, n: number): string {
  return `6403a5${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
}
const oid = (hex: string) => new Types.ObjectId(hex);
const questHex = (n: number) => fixedHex(1, n);
const userHex = (n: number) => fixedHex(2, n);
const conversionHex = (n: number) => fixedHex(3, n);
const rowId = (group: number, n: number) => oid(fixedHex(group, n));
const projectionId = (n: number) => rowId(4, n);
const jobId = (n: number) => rowId(5, n);
const leaseId = (n: number) => rowId(6, n);
const stateId = (n: number) => rowId(7, n);

/** The quest the reads ask about, a second quest, and one that no step stores. */
const Q = questHex(1);
const Q_OTHER = questHex(2);
const Q_UNKNOWN = questHex(99);
/** A member with no user row: the board drops their projection. */
const GHOST = userHex(99);

type Row = Record<string, unknown>;

type Step = {
  name: string;
  call: unknown;
  prepare: () => Promise<void>;
  run: () => Promise<unknown>;
};

// --- recorded values -------------------------------------------------------

const DIGEST = /^[a-f0-9]{64}$/;

/** A 64-hex digest as its first eight characters: pinned, never a secret. */
function maskDigest(value: string): string {
  return DIGEST.test(value) ? `<sha256 ${value.slice(0, 8)}>` : value;
}

/**
 * Ids this file stores all start `6403a5`. Any other ObjectId was made
 * during the step (a document Mongoose created), so it is written as
 * `<new id N>`, numbered in the order the step first wrote it. Reset per
 * step.
 */
const newIds = new Map<string, string>();
function idLabel(hex: string): unknown {
  if (hex.startsWith('6403a5')) return { $oid: hex };
  let label = newIds.get(hex);
  if (!label) {
    label = `<new id ${newIds.size + 1}>`;
    newIds.set(hex, label);
  }
  return label;
}

/**
 * A value as the recordings keep it: ObjectIds, Dates, Longs and Decimals
 * tagged, Maps as objects, digests masked. A `sort` or `$sort` object is a
 * list of [key, direction] pairs, so its key order is part of the text.
 */
function wirePlain(value: unknown, key?: string): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'string') return maskDigest(value);
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (value instanceof Map) {
    return wirePlain(Object.fromEntries(value.entries()), key);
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
    if (bson._bsontype === 'Decimal128') {
      return { $decimal: String(value) };
    }
    if (bson._bsontype) return { $bson: bson._bsontype };
    const entries = Object.entries(value as Row);
    if (key === 'sort' || key === '$sort') {
      return entries.map(([field, direction]) => [field, wirePlain(direction)]);
    }
    const out: Row = {};
    for (const [field, inner] of entries) {
      if (field === '__v') continue;
      out[field] = wirePlain(inner, field);
    }
    return out;
  }
  return value;
}

/** The driver fields that change on every run, and so are left out. */
const PER_RUN_FIELDS = new Set(['lsid', 'txnNumber', '$db', '$clusterTime']);

/**
 * One driver command as the recording keeps it: whole, apart from the
 * per-run fields, a cursor id and a read concern's cluster time. A commit or
 * an abort is logged under `$transaction`.
 */
function wireCommand(commandName: string, command: Row): unknown[] {
  if (command.comment === SNAPSHOT) return [];
  if (
    commandName === 'commitTransaction' ||
    commandName === 'abortTransaction'
  ) {
    return [{ collection: TRANSACTION, command: keep(command) }];
  }
  if (commandName === 'getMore') {
    return [
      {
        collection: command.collection,
        command: keep({ ...command, getMore: '<cursor>' }),
      },
    ];
  }
  if (commandName === 'killCursors') {
    return [
      {
        collection: command.killCursors,
        command: keep({ ...command, cursors: ['<cursor>'] }),
      },
    ];
  }
  const collection = command[commandName];
  if (typeof collection !== 'string') return [];
  return [{ collection, command: keep(command) }];
}

function keep(command: Row): unknown {
  const kept: Row = {};
  for (const [field, value] of Object.entries(command)) {
    if (PER_RUN_FIELDS.has(field)) continue;
    if (field === 'readConcern' && value && typeof value === 'object') {
      const concern = { ...(value as Row) };
      if ('afterClusterTime' in concern)
        concern.afterClusterTime = '<cluster time>';
      kept.readConcern = concern;
      continue;
    }
    kept[field] = value;
  }
  return wirePlain(kept);
}

describeLocalMongo(
  '#6403 Part 5 (half a): provisional-score reads, prize check and wire text',
  () => {
    jest.setTimeout(240_000);

    let moduleRef: TestingModule;
    let connection: Connection;
    let databaseName = '';
    let read: QuestProvisionalScoreReadService;
    let prize: QuestPrizeConfirmationService;
    let coordinator: QuestProvisionalScoreCoordinator;
    let worker: QuestProvisionalScoreWorker;

    const savedEnv = new Map<string, string | undefined>();
    const down = new Set<string>();
    let started = 0;
    let finished = 0;

    const conn = () => connection;
    const db = () => connection.db!;
    const maskDb = (text: string) =>
      databaseName ? text.split(databaseName).join('<db>') : text;

    const fx: QuestFxRateProvider = {
      async quoteToThb(currency: string, at: Date) {
        return currency.trim().toUpperCase() === 'THB'
          ? { rate: 1, as_of: at, source: 'identity:THB' }
          : null;
      },
    };

    // --- effects ---------------------------------------------------------------

    const commands = mongoCommandLog(
      conn,
      [...Object.values(COLLECTIONS), TRANSACTION],
      wireCommand,
    );

    /** Every log line of the step: the six Nest levels, static and on instances, and the console. */
    const logLines = (): EffectSource => {
      const lines: Array<{ level: string; text: string }> = [];
      const spies: jest.SpyInstance[] = [];
      const levels = [
        'log',
        'error',
        'warn',
        'debug',
        'verbose',
        'fatal',
      ] as const;
      const capture =
        (level: string) =>
        (...args: unknown[]) => {
          lines.push({
            level,
            text: maskDb(args.map((arg) => String(arg)).join(' ')),
          });
        };
      return {
        begin() {
          lines.length = 0;
          for (const level of levels) {
            spies.push(
              jest
                .spyOn(Logger.prototype, level)
                .mockImplementation(capture(level)),
              jest
                .spyOn(Logger, level)
                .mockImplementation(capture(`static ${level}`)),
            );
          }
          for (const level of [
            'log',
            'warn',
            'error',
            'info',
            'debug',
          ] as const) {
            spies.push(
              jest
                .spyOn(console, level)
                .mockImplementation(capture(`console ${level}`)),
            );
          }
        },
        end() {
          for (const spy of spies.splice(0)) spy.mockRestore();
          return lines.splice(0);
        },
      };
    };

    /**
     * The rows a step inserted, changed or deleted in one collection, read
     * from the collection itself while a failing view stands in its place.
     */
    const rowChanges = (name: string): EffectSource => {
      let before = new Map<string, string>();
      const rows = async () => {
        const physical = down.has(name) ? `${name}${PARKED}` : name;
        return db()
          .collection(physical)
          .find({}, { sort: { _id: 1 }, comment: SNAPSHOT })
          .toArray();
      };
      return {
        async begin() {
          before = new Map();
          for (const row of await rows()) {
            before.set(String(row._id), JSON.stringify(wirePlain(row)));
          }
        },
        async end() {
          const changes: unknown[] = [];
          const seen = new Set<string>();
          for (const row of await rows()) {
            const key = String(row._id);
            seen.add(key);
            const after = wirePlain(row) as Row;
            const prior = before.get(key);
            if (prior === undefined) {
              const { _id: _omitted, ...inserted } = after;
              changes.push({ op: 'inserted', row: inserted });
            } else if (prior !== JSON.stringify(after)) {
              changes.push({ op: 'updated', row: after });
            }
          }
          for (const [key, prior] of before) {
            if (!seen.has(key))
              changes.push({ op: 'deleted', row: JSON.parse(prior) });
          }
          return changes.sort((a, b) =>
            JSON.stringify(a) < JSON.stringify(b) ? -1 : 1,
          );
        },
      };
    };

    const effects: Record<string, EffectSource> = {
      commands,
      logs: logLines(),
      jobs: rowChanges(COLLECTIONS.jobs),
      states: rowChanges(COLLECTIONS.states),
      events: rowChanges(COLLECTIONS.events),
      projections: rowChanges(COLLECTIONS.projections),
    };
    const replay = recordedServiceCalls(RECORDINGS_DIR, { effects });

    /**
     * `P5_ANSWERS_ONLY=1`: each step against its recorded answer, rows and log
     * lines, and not its commands, so a mutant can be graded as killed by an
     * answer rather than by the command text alone. The command log still
     * runs (the admin status needs it); its result is left out.
     */
    const answersOnly = process.env.P5_ANSWERS_ONLY === '1';
    async function replayAnswers(step: Step): Promise<void> {
      const before = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
      try {
        await step.prepare();
        for (const source of Object.values(effects)) await source.begin();
        const output = await step.run();
        const live: Record<string, unknown> = {};
        for (const [key, source] of Object.entries(effects)) {
          const value = await source.end();
          if (key !== 'commands') live[key] = value;
        }
        const recorded = JSON.parse(
          readFileSync(path.join(RECORDINGS_DIR, `${step.name}.json`), 'utf8'),
        ) as { output: unknown; effects: Record<string, unknown> };
        const { commands: _commands, ...recordedEffects } = recorded.effects;
        expect({
          output: JSON.parse(JSON.stringify(output)),
          effects: JSON.parse(JSON.stringify(live)),
        }).toStrictEqual({ output: recorded.output, effects: recordedEffects });
      } finally {
        for (const [key, value] of before) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }

    // --- boot ------------------------------------------------------------------

    beforeAll(async () => {
      for (const key of ENV_KEYS) {
        savedEnv.set(key, process.env[key]);
        delete process.env[key];
      }
      databaseName = `recorded_qps_p5a_${process.pid}_${Date.now()}`;
      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(
            localMongoDatabaseUri(baseMongoUri!, databaseName),
            { autoIndex: false, autoCreate: false, monitorCommands: true },
          ),
          QuestProvisionalScoreModule,
        ],
      })
        .overrideProvider(QUEST_FX_RATE_PROVIDER)
        .useValue(fx)
        .compile();
      await moduleRef.init();
      connection = moduleRef.get<Connection>(getConnectionToken());
      for (const name of [
        Quest.name,
        User.name,
        Conversion.name,
        Point.name,
        Offer.name,
        QuestUserScoreProjection.name,
        QuestProvisionalScoreJob.name,
        QuestProvisionalScoreLease.name,
        QuestConversionScoreState.name,
        QuestConversionScoreEvent.name,
      ]) {
        const model = moduleRef.get<Model<unknown>>(getModelToken(name));
        await model.createCollection();
        await model.createIndexes();
      }
      read = moduleRef.get(QuestProvisionalScoreReadService);
      prize = moduleRef.get(QuestPrizeConfirmationService);
      coordinator = moduleRef.get(QuestProvisionalScoreCoordinator);
      worker = moduleRef.get(QuestProvisionalScoreWorker);
      const client = connection.getClient();
      client.on('commandStarted', () => {
        started += 1;
      });
      client.on('commandSucceeded', () => {
        finished += 1;
      });
      client.on('commandFailed', () => {
        finished += 1;
      });
    });

    beforeEach(() => {
      jest.restoreAllMocks();
      (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
      if (!String(randomUUID()).startsWith('00000000-0000-4000-8000-')) {
        throw new Error('randomUUID is not pinned');
      }
      (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
    });

    afterAll(async () => {
      jest.useRealTimers();
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await connection?.dropDatabase().catch(() => undefined);
      await moduleRef?.close();
      if (!answersOnly) {
        checkEveryStepReplayed(
          replay.unreplayed(),
          RECORDINGS_DIR,
          jestRunFilter(),
        );
      }
    });

    // --- step helpers ----------------------------------------------------------

    function freezeClock(): void {
      jest.useFakeTimers({
        now: RECORDED_AT,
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

    function scoreEnv(env: {
      mode?: 'off' | 'shadow' | 'live';
      consumer?: boolean;
      ids?: readonly string[];
      rawIds?: string;
    }): void {
      if (env.mode) process.env.QUEST_PROVISIONAL_SCORE_MODE = env.mode;
      else delete process.env.QUEST_PROVISIONAL_SCORE_MODE;
      if (env.consumer)
        process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
      else delete process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED;
      const ids = env.rawIds ?? (env.ids ?? []).join(',');
      if (ids) process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = ids;
      else delete process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS;
    }

    /** Every collection back in place and empty, the clock set: each step starts here. */
    async function fresh(): Promise<void> {
      freezeClock();
      newIds.clear();
      // Deleting the entry being visited is safe while a Set is iterated.
      for (const name of down) {
        await db().dropCollection(name);
        await db().renameCollection(`${name}${PARKED}`, name);
        down.delete(name);
      }
      for (const name of Object.values(COLLECTIONS)) {
        await db().collection(name).deleteMany({});
      }
    }

    /** The collection answers every read with a server error and refuses every write. */
    async function takeDown(name: string): Promise<void> {
      await db().renameCollection(name, `${name}${PARKED}`);
      await createFailingView(connection, `${name}${PARKED}`, name);
      down.add(name);
    }

    async function store(name: string, rows: Row[]): Promise<void> {
      if (rows.length > 0) {
        await db().collection(name).insertMany(rows, { ordered: true });
      }
    }

    /** Waits until every command the driver started has been answered. */
    async function driverIdle(): Promise<void> {
      while (finished < started) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }

    /** What a call answered or threw, with its types kept. */
    async function outcome(run: () => Promise<unknown>): Promise<unknown> {
      try {
        const value = await run();
        return {
          answered:
            value === undefined ? { $undefined: true } : wirePlain(value),
        };
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        return {
          thrown: {
            name: err.name,
            message: maskDb(err.message),
            ...(error instanceof HttpException
              ? { status: error.getStatus() }
              : {}),
          },
        };
      }
    }

    /** The admin status: its quest read, then its seven reads at once, every answer awaited. */
    function adminStatus(questId: string): Promise<unknown> {
      return outcome(() =>
        commands.concurrently(
          async () => {
            try {
              return await read.adminStatus(questId);
            } finally {
              await driverIdle();
            }
          },
          { groups: [1, 7] },
        ),
      );
    }

    const call = (method: string, args: Row) => ({ method, ...args });

    // --- rows ------------------------------------------------------------------

    function scoring(overrides: Row = {}): Row {
      return {
        policy: TRACKED_PENDING_POLICY,
        state: 'live',
        projection_version: 2,
        window_start_at: WINDOW_START,
        window_end_exclusive_at: WINDOW_END,
        arrival_grace_end_at: GRACE_END,
        frozen_at: null,
        ...overrides,
      };
    }

    function questDoc(hex: string, provisional: Row | null = scoring()): Row {
      return {
        _id: oid(hex),
        title: `Quest ${hex.slice(-4)}`,
        ...(provisional ? { provisional_scoring: provisional } : {}),
      };
    }

    /** A quest whose configuration lacks `field` (stored without it). */
    function questWithout(
      hex: string,
      field: string,
      overrides: Row = {},
    ): Row {
      const provisional = scoring(overrides);
      delete provisional[field];
      return questDoc(hex, provisional);
    }

    function userDoc(
      hex: string,
      fields: Row = { username: `member-${hex.slice(-2)}` },
    ): Row {
      return {
        _id: oid(hex),
        id_firebase: `fb-${hex}`,
        country: 'TH',
        ...fields,
      };
    }

    function projectionDoc(n: number, fields: Row): Row {
      return {
        _id: projectionId(n),
        quest_id: oid(Q),
        projection_version: 2,
        conversion_points: 10 * n,
        merchant_bonus_points: n,
        threshold_bonus_points: 2 * n,
        referral_points: 3 * n,
        social_points: 4 * n,
        score: 100,
        active_merchant_ids: [77],
        source_high_water: `src-${n}`,
        point_source_high_water: `pt-${n}`,
        projected_at: ago(n * 60_000),
        createdAt: ago(HOUR),
        updatedAt: ago(HOUR),
        ...fields,
      };
    }

    /** A projection row without `field`. */
    function projectionWithout(n: number, field: string, fields: Row): Row {
      const row = projectionDoc(n, fields);
      delete row[field];
      return row;
    }

    function jobDoc(n: number, fields: Row): Row {
      return {
        _id: jobId(n),
        job_key: `job-${n}`,
        quest_id: oid(Q),
        conversion_id: oid(conversionHex(n)),
        source_payload_hash: `payload-${n}`,
        observed_at: CONVERSION_AT,
        source_authoritative: false,
        status: 'pending',
        attempts: 0,
        available_at: CONVERSION_AT,
        createdAt: ago(n * 60_000),
        updatedAt: ago(n * 60_000),
        ...fields,
      };
    }

    function jobWithout(n: number, field: string, fields: Row): Row {
      const row = jobDoc(n, fields);
      delete row[field];
      return row;
    }

    function leaseDoc(n: number, leaseKey: string, fields: Row = {}): Row {
      return {
        _id: leaseId(n),
        lease_key: leaseKey,
        owner_token: `owner-${n}`,
        expires_at: ago(HOUR),
        createdAt: ago(2 * HOUR),
        updatedAt: ago(2 * HOUR),
        ...fields,
      };
    }

    function conversionDoc(hex: string, fields: Row = {}): Row {
      return {
        _id: oid(hex),
        conversion_id: 9000 + Number.parseInt(hex.slice(-4), 16),
        source: 'involve',
        provider_account: 'default',
        provider_conversion_id: `prov-${hex.slice(-4)}`,
        offer_id: 1,
        merchant_id: 77,
        user_id: oid(userHex(1)),
        conversion_status: 'approved',
        datetime_conversion: CONVERSION_AT,
        currency: 'THB',
        sale_amount: 300,
        payout: 15,
        createdAt: CONVERSION_AT,
        updatedAt: CONVERSION_AT,
        ...fields,
      };
    }

    function stateDoc(n: number, fields: Row): Row {
      return {
        _id: stateId(n),
        quest_id: oid(Q),
        conversion_id: oid(conversionHex(n)),
        canonical_provider_identity: `involve:default:prov-${n}`,
        user_id: oid(userHex(3)),
        projection_version: 2,
        status: 'approved',
        classification: 'scored',
        reason: 'scored',
        score_active: true,
        frozen_score: 300,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERSION_AT,
        source_payload_hash: `payload-${n}`,
        createdAt: ago(HOUR),
        updatedAt: ago(HOUR),
        ...fields,
      };
    }

    function stateWithout(n: number, field: string, fields: Row): Row {
      const row = stateDoc(n, fields);
      delete row[field];
      return row;
    }

    // --- fixtures ----------------------------------------------------------------

    /**
     * The board of quest Q at version 2: six rows to rank, after a decoy for
     * every predicate (another quest, another version, a score of 0, a score
     * stored as text, no score, no version, no quest, a deleted member).
     * Members 3 and 4 tie at 100 and are stored 4 first, so the `user_id`
     * tie-break shows; member 5 holds the top score and is stored last.
     * Member 6 has no username, member 7 a null one, and member 8's row lacks
     * its merchant bonus.
     */
    async function seedBoard(): Promise<void> {
      await store(COLLECTIONS.users, [
        userDoc(userHex(1)),
        userDoc(userHex(2)),
        userDoc(userHex(3)),
        userDoc(userHex(4)),
        userDoc(userHex(5)),
        userDoc(userHex(6), {}),
        userDoc(userHex(7), { username: null }),
        userDoc(userHex(8)),
        userDoc(userHex(10)),
        userDoc(userHex(11)),
      ]);
      await store(COLLECTIONS.projections, [
        projectionDoc(1, {
          quest_id: oid(Q_OTHER),
          score: 900,
          user_id: oid(userHex(1)),
        }),
        projectionDoc(2, {
          projection_version: 1,
          score: 800,
          user_id: oid(userHex(1)),
        }),
        projectionDoc(3, { score: 0, user_id: oid(userHex(2)) }),
        projectionDoc(4, { score: '500', user_id: oid(userHex(10)) }),
        projectionWithout(5, 'score', { user_id: oid(userHex(11)) }),
        projectionWithout(6, 'projection_version', {
          score: 700,
          user_id: oid(userHex(3)),
        }),
        projectionWithout(7, 'quest_id', {
          score: 650,
          user_id: oid(userHex(3)),
        }),
        projectionDoc(8, { score: 600, user_id: oid(GHOST) }),
        projectionDoc(9, { score: 100, user_id: oid(userHex(4)) }),
        projectionDoc(10, { score: 100, user_id: oid(userHex(3)) }),
        projectionDoc(11, { score: 300, user_id: oid(userHex(5)) }),
        projectionDoc(12, { score: 50, user_id: oid(userHex(6)) }),
        projectionDoc(13, { score: 40, user_id: oid(userHex(7)) }),
        projectionWithout(14, 'merchant_bonus_points', {
          score: 30,
          user_id: oid(userHex(8)),
        }),
      ]);
    }

    /**
     * The jobs of the admin status. Decoys first: a pending job of another
     * quest and one without a quest, older than every job of Q; finished jobs
     * older than every queued one; a quarantined job and another quest's
     * completed job finished after Q's newest completed job. Q's queued jobs:
     * pending (2 h old), leased (4 h, the oldest) and retryable (3 h), stored
     * newest first. Q's completed jobs: finished 3 h ago (stored first), one
     * with no finish time, then the newest, finished 1 h ago (stored last), so
     * a read that lost its sort answers the 3 h job and one that flipped it
     * answers the job with no finish time.
     */
    function statusJobs(): Row[] {
      return [
        jobDoc(1, {
          quest_id: oid(Q_OTHER),
          status: 'pending',
          createdAt: ago(10 * HOUR),
        }),
        jobWithout(2, 'quest_id', {
          status: 'pending',
          createdAt: ago(9 * HOUR),
        }),
        jobDoc(4, {
          status: 'quarantined',
          createdAt: ago(7 * HOUR),
          completed_at: ago(30 * 60_000),
        }),
        jobDoc(5, {
          status: 'superseded',
          createdAt: ago(6 * HOUR),
          completed_at: ago(5 * HOUR),
        }),
        jobDoc(6, {
          quest_id: oid(Q_OTHER),
          status: 'completed',
          createdAt: ago(5 * HOUR),
          completed_at: ago(10 * 60_000),
        }),
        jobDoc(7, { status: 'pending', createdAt: ago(2 * HOUR) }),
        jobDoc(8, { status: 'retryable', createdAt: ago(3 * HOUR) }),
        jobDoc(9, { status: 'leased', createdAt: ago(4 * HOUR) }),
        jobDoc(10, {
          status: 'completed',
          createdAt: ago(4.5 * HOUR),
          completed_at: ago(3 * HOUR),
        }),
        jobDoc(11, { status: 'completed', createdAt: ago(4.6 * HOUR) }),
        jobDoc(12, {
          status: 'quarantined',
          createdAt: ago(4.7 * HOUR),
          completed_at: ago(4 * HOUR),
        }),
        jobDoc(3, {
          status: 'completed',
          createdAt: ago(8 * HOUR),
          completed_at: ago(HOUR),
        }),
      ];
    }

    /**
     * The three leases the status reads, after a decoy of another key that
     * holds a value in every field the reads select. The point gap scan
     * finished 30 s ago, holds a cursor and is still leased.
     */
    function statusLeases(): Row[] {
      return [
        leaseDoc(1, OTHER_LEASE_KEY, {
          expires_at: later(HOUR),
          last_completed_at: ago(9 * HOUR),
          point_scan_completed_at: ago(9 * HOUR),
          last_completed_id: oid(conversionHex(91)),
          reconciliation_high_water_id: oid(conversionHex(92)),
          last_reconciliation_at: ago(9 * HOUR),
          backoff_until: later(9 * HOUR),
          backoff_attempts: 9,
          last_error_code: 'decoy_error',
        }),
        leaseDoc(2, RECONCILIATION_LEASE_KEY, {
          reconciliation_high_water_id: oid(conversionHex(42)),
          last_reconciliation_at: ago(2 * HOUR),
          backoff_until: later(5 * 60_000),
          backoff_attempts: 3,
          last_error_code: 'reconciliation_partner_down',
        }),
        leaseDoc(3, POINT_GAP_SCAN_LEASE_KEY, {
          expires_at: later(20_000),
          point_scan_completed_at: ago(30_000),
          last_completed_at: ago(40_000),
          last_completed_id: oid(conversionHex(43)),
          last_error_code: 'point_scan_slow',
        }),
        leaseDoc(4, GAP_SCAN_LEASE_KEY, { last_completed_at: ago(45_000) }),
      ];
    }

    /** The admin projection rows: the board's rows, a projected time on all but one. */
    async function seedStatusPicture(): Promise<void> {
      await seedBoard();
      await db()
        .collection(COLLECTIONS.projections)
        .updateOne({ _id: projectionId(12) }, { $unset: { projected_at: '' } });
      await store(COLLECTIONS.jobs, statusJobs());
      await store(COLLECTIONS.leases, statusLeases());
    }

    /** The point gap lease alone, with the given fields. */
    async function seedPointScan(fields: Row): Promise<void> {
      await store(COLLECTIONS.quests, [questDoc(Q)]);
      await store(COLLECTIONS.leases, [
        leaseDoc(3, POINT_GAP_SCAN_LEASE_KEY, fields),
      ]);
    }

    /**
     * The frozen board for the prize check: member 5 first (300), member 3
     * second (100), after a deleted member's 600. Member 3's active states,
     * after a decoy for every predicate, each decoy's order still pending.
     */
    async function seedPrize(
      holderStates: Row[],
      conversions: Row[],
    ): Promise<void> {
      await store(COLLECTIONS.users, [
        userDoc(userHex(3)),
        userDoc(userHex(5)),
      ]);
      await store(COLLECTIONS.projections, [
        projectionDoc(8, { score: 600, user_id: oid(GHOST) }),
        projectionDoc(10, { score: 100, user_id: oid(userHex(3)) }),
        projectionDoc(11, { score: 300, user_id: oid(userHex(5)) }),
      ]);
      await store(COLLECTIONS.states, [
        stateDoc(31, { quest_id: oid(Q_OTHER) }),
        stateDoc(32, { projection_version: 1 }),
        stateDoc(33, { user_id: oid(userHex(5)) }),
        stateDoc(34, { score_active: false }),
        stateWithout(35, 'score_active', {}),
        stateWithout(36, 'projection_version', {}),
        stateWithout(37, 'quest_id', {}),
        stateWithout(38, 'user_id', {}),
        ...holderStates,
      ]);
      await store(COLLECTIONS.conversions, [
        ...[31, 32, 33, 34, 35, 36, 37, 38].map((n) =>
          conversionDoc(conversionHex(n), { conversion_status: 'pending' }),
        ),
        ...conversions,
      ]);
    }

    const frozenQuest = () =>
      questDoc(Q, scoring({ state: 'frozen', frozen_at: FROZEN_AT }));
    /** The quest as the payout hands it to the check: read from the store, lean. */
    const leanQuest = async (hex: string) =>
      db()
        .collection(COLLECTIONS.quests)
        .findOne({ _id: oid(hex) }, { comment: SNAPSHOT });

    // --- group W rows ----------------------------------------------------------

    /** The worker's job for conversion `hex`, its payload hash as the coordinator takes it. */
    function claimableJob(
      n: number,
      questHexId: string,
      conversion: Row,
      fields: Row = {},
    ): Row {
      return jobDoc(n, {
        quest_id: oid(questHexId),
        conversion_id: conversion._id,
        source_payload_hash: coordinator.sourcePayloadHash(conversion),
        createdAt: CONVERSION_AT,
        updatedAt: CONVERSION_AT,
        ...fields,
      });
    }

    async function seedScoring(
      conversion: Row,
      questRow: Row = questDoc(Q),
    ): Promise<void> {
      await store(COLLECTIONS.quests, [questRow]);
      await store(COLLECTIONS.users, [userDoc(userHex(1))]);
      await store(COLLECTIONS.conversions, [conversion]);
    }

    // --- the steps ---------------------------------------------------------------

    const steps: Step[] = [
      // B: the board (leaderboard), the projection aggregate.
      {
        name: '01-board-ranks-by-score-then-member-and-skips-every-decoy',
        call: call('leaderboard', { quest: Q }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring(),
            } as never),
          ),
      },
      {
        name: '02-board-for-one-member-skips-other-members-and-a-row-without-a-member',
        call: call('leaderboard', { quest: Q, userId: userHex(3) }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.users, [
            userDoc(userHex(3)),
            userDoc(userHex(4)),
          ]);
          // A member stored under a null id: the driver would give it an id
          // of its own, so it goes in with the raw command. The projection
          // without a member joins it, so a member filter that let a missing
          // member in would answer that projection.
          await db().command({
            insert: COLLECTIONS.users,
            documents: [{ _id: null, username: 'stored-under-a-null-id' }],
          });
          await store(COLLECTIONS.projections, [
            projectionWithout(1, 'user_id', { score: 900 }),
            projectionDoc(2, { score: 500, user_id: oid(userHex(4)) }),
            projectionDoc(3, { score: 100, user_id: oid(userHex(3)) }),
          ]);
        },
        run: () =>
          outcome(async () =>
            read.leaderboard(
              { _id: Q, provisional_scoring: scoring() } as never,
              userHex(3),
            ),
          ),
      },
      {
        name: '03-board-for-a-member-without-a-row-answers-empty',
        call: call('leaderboard', { quest: Q, userId: userHex(20) }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard(
              { _id: Q, provisional_scoring: scoring() } as never,
              userHex(20),
            ),
          ),
      },
      {
        name: '04-board-refuses-an-invalid-member-id-before-any-read',
        call: call('leaderboard', { quest: Q, userId: 'not-an-object-id' }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard(
              { _id: Q, provisional_scoring: scoring() } as never,
              'not-an-object-id',
            ),
          ),
      },
      {
        name: '05-board-not-readable-answers-before-the-invalid-member-id',
        call: call('leaderboard', {
          quest: Q,
          userId: 'not-an-object-id',
          mode: 'shadow',
        }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'shadow', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard(
              { _id: Q, provisional_scoring: scoring() } as never,
              'not-an-object-id',
            ),
          ),
      },
      {
        name: '06-board-member-id-of-twelve-characters-is-refused-as-invalid',
        call: call('leaderboard', { quest: Q, userId: 'abcdefghijkl' }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard(
              { _id: Q, provisional_scoring: scoring() } as never,
              'abcdefghijkl',
            ),
          ),
      },
      {
        name: '07-board-in-shadow-mode-is-not-readable',
        call: call('leaderboard', { quest: Q, mode: 'shadow' }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'shadow', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring(),
            } as never),
          ),
      },
      {
        name: '08-board-of-a-quest-without-scoring-is-not-readable',
        call: call('leaderboard', { quest: Q, provisional_scoring: null }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () => outcome(async () => read.leaderboard({ _id: Q } as never)),
      },
      {
        name: '09-board-in-the-shadow-state-is-not-readable',
        call: call('leaderboard', { quest: Q, state: 'shadow' }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring({ state: 'shadow' }),
            } as never),
          ),
      },
      {
        name: '10-board-in-the-frozen-state-is-readable',
        call: call('leaderboard', { quest: Q, state: 'frozen' }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring({
                state: 'frozen',
                frozen_at: FROZEN_AT,
              }),
            } as never),
          ),
      },
      {
        name: '11-board-of-a-quest-off-the-allowlist-is-not-readable',
        call: call('leaderboard', { quest: Q, allowlist: [Q_OTHER] }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q_OTHER] });
          await seedBoard();
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring(),
            } as never),
          ),
      },
      {
        name: '12-board-store-down-rejects',
        call: call('leaderboard', { quest: Q, down: COLLECTIONS.projections }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedBoard();
          await takeDown(COLLECTIONS.projections);
        },
        run: () =>
          outcome(async () =>
            read.leaderboard({
              _id: Q,
              provisional_scoring: scoring(),
            } as never),
          ),
      },

      // L: live scoring, the quest read.
      ...liveScoringSteps(),

      // A: the admin status.
      {
        name: '50-status-refuses-an-invalid-quest-id-before-any-read',
        call: call('adminStatus', { questId: 'not-an-object-id' }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
        },
        run: () => outcome(async () => read.adminStatus('not-an-object-id')),
      },
      {
        name: '51-status-of-an-unknown-quest-is-not-found',
        call: call('adminStatus', { questId: Q_UNKNOWN }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q_UNKNOWN] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
        },
        run: () => outcome(async () => read.adminStatus(Q_UNKNOWN)),
      },
      {
        name: '52-status-of-an-unconfigured-quest-answers-the-mode-alone',
        call: call('adminStatus', { questId: Q, policy: 'not_tracked' }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [
            questDoc(Q_OTHER),
            questDoc(Q, scoring({ policy: 'not_tracked' })),
          ]);
          await store(COLLECTIONS.jobs, statusJobs());
          await store(COLLECTIONS.leases, statusLeases());
        },
        run: () => outcome(async () => read.adminStatus(Q)),
      },
      {
        name: '53-status-full-picture-after-every-decoy',
        call: call('adminStatus', { questId: Q }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q, Q_OTHER] });
          await store(COLLECTIONS.quests, [
            questDoc(Q_OTHER, scoring({ projection_version: 1 })),
            questDoc(Q),
          ]);
          await seedStatusPicture();
        },
        run: () => adminStatus(Q),
      },
      {
        name: '54-status-answers-while-the-switch-is-off',
        call: call('adminStatus', { questId: Q, mode: 'off' }),
        prepare: async () => {
          await fresh();
          scoreEnv({ ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
          await seedStatusPicture();
        },
        run: () => adminStatus(Q),
      },
      ...[
        ['55-status-oldest-queued-job-is-leased', 'leased'],
        ['56-status-oldest-queued-job-is-retryable', 'retryable'],
        ['57-status-oldest-queued-job-is-pending', 'pending'],
      ].map(([name, status]): Step => ({
        name,
        call: call('adminStatus', { questId: Q, queued: status }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
          await store(COLLECTIONS.jobs, [
            jobDoc(1, {
              status: 'completed',
              createdAt: ago(9 * HOUR),
              completed_at: ago(8 * HOUR),
            }),
            jobDoc(2, {
              status: 'quarantined',
              createdAt: ago(8 * HOUR),
              completed_at: ago(7 * HOUR),
            }),
            jobDoc(3, {
              status: 'superseded',
              createdAt: ago(7 * HOUR),
              completed_at: ago(6 * HOUR),
            }),
            jobDoc(4, { status, createdAt: ago(90 * 60_000) }),
          ]);
        },
        run: () => adminStatus(Q),
      })),
      {
        // The dispatch index lists queued jobs by status first (leased before
        // pending): a read that lost its sort answers the newer leased job.
        name: '57b-status-oldest-queued-job-is-pending-behind-a-newer-leased-job',
        call: call('adminStatus', {
          questId: Q,
          queued: ['leased', 'retryable', 'pending'],
        }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
          await store(COLLECTIONS.jobs, [
            jobDoc(1, { status: 'leased', createdAt: ago(HOUR) }),
            jobDoc(2, { status: 'retryable', createdAt: ago(2 * HOUR) }),
            jobDoc(3, { status: 'pending', createdAt: ago(3 * HOUR) }),
          ]);
        },
        run: () => adminStatus(Q),
      },
      {
        // Stored first and created first, but completed earlier: a read that
        // lost its sort answers it, in stored or in index order.
        name: '57c-status-newest-completion-belongs-to-a-job-created-later',
        call: call('adminStatus', { questId: Q, completed: 2 }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
          await store(COLLECTIONS.jobs, [
            jobDoc(1, {
              status: 'completed',
              createdAt: ago(5 * HOUR),
              completed_at: ago(3 * HOUR),
            }),
            jobDoc(2, {
              status: 'completed',
              createdAt: ago(2 * HOUR),
              completed_at: ago(30 * 60_000),
            }),
          ]);
        },
        run: () => adminStatus(Q),
      },
      {
        name: '58-status-queued-job-without-a-created-time-sorts-first-and-reads-no-lag',
        call: call('adminStatus', { questId: Q, queuedWithoutCreatedAt: true }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
          await store(COLLECTIONS.jobs, [
            jobDoc(1, { status: 'pending', createdAt: ago(2 * HOUR) }),
            jobWithout(2, 'createdAt', { status: 'pending' }),
          ]);
        },
        run: () => adminStatus(Q),
      },
      {
        name: '59-status-queued-job-created-in-the-future-reads-zero-lag',
        call: call('adminStatus', { questId: Q, queuedInTheFuture: true }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
          await store(COLLECTIONS.jobs, [
            jobDoc(1, { status: 'pending', createdAt: later(60_000) }),
          ]);
        },
        run: () => adminStatus(Q),
      },
      ...[
        [
          '60-status-point-scan-finished-now-is-fresh-at-age-zero',
          { point_scan_completed_at: RECORDED_AT },
        ],
        [
          '61-status-point-scan-finished-in-the-future-has-no-age',
          { point_scan_completed_at: later(1) },
        ],
        [
          '62-status-point-scan-at-the-freshness-limit-is-fresh',
          { point_scan_completed_at: ago(60_000) },
        ],
        [
          '63-status-point-scan-one-past-the-freshness-limit-is-stale',
          { point_scan_completed_at: ago(60_001) },
        ],
        [
          '64-status-point-scan-lease-expiring-now-is-not-in-progress',
          { expires_at: RECORDED_AT },
        ],
        [
          '65-status-point-scan-lease-expiring-after-now-is-in-progress',
          { expires_at: later(1) },
        ],
        [
          '66-status-point-scan-without-a-cursor-is-caught-up',
          { last_completed_at: ago(HOUR) },
        ],
      ].map(([name, fields]): Step => ({
        name: name as string,
        call: call('adminStatus', { questId: Q, pointScan: fields }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await seedPointScan(fields as Row);
        },
        run: () => adminStatus(Q),
      })),
      {
        name: '67-status-with-no-job-projection-or-lease',
        call: call('adminStatus', { questId: Q, empty: true }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
        },
        run: () => adminStatus(Q),
      },
      {
        name: '68-status-counts-a-job-without-a-status-under-null',
        call: call('adminStatus', { questId: Q, jobWithoutStatus: true }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
          await store(COLLECTIONS.jobs, [
            jobDoc(1, { status: 'pending' }),
            jobWithout(2, 'status', {}),
            jobWithout(3, 'status', { quest_id: oid(Q_OTHER) }),
          ]);
        },
        run: () => adminStatus(Q),
      },
      ...(
        [
          ['70-status-quest-store-down-rejects', COLLECTIONS.quests],
          ['71-status-job-store-down-rejects', COLLECTIONS.jobs],
          ['72-status-projection-store-down-rejects', COLLECTIONS.projections],
          ['73-status-lease-store-down-rejects', COLLECTIONS.leases],
        ] as const
      ).map(([name, collection]): Step => ({
        name,
        call: call('adminStatus', { questId: Q, down: collection }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
          await seedStatusPicture();
          await takeDown(collection);
        },
        run: () =>
          collection === COLLECTIONS.quests
            ? outcome(async () => read.adminStatus(Q))
            : adminStatus(Q),
      })),

      // P: the prize check (the board, the holder's states, their orders).
      {
        name: '80-prize-confirmed-when-every-active-order-of-the-holder-is-approved',
        call: call('check', { quest: Q, rank: 2, holder: userHex(3) }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [frozenQuest()]);
          await seedPrize(
            [stateDoc(1, {}), stateDoc(2, {}), stateDoc(3, {})],
            [
              conversionDoc(conversionHex(1), {
                conversion_status: 'approved',
              }),
              conversionDoc(conversionHex(2), { conversion_status: 'paid' }),
              conversionDoc(conversionHex(3), {
                conversion_status: ' Approved ',
              }),
            ],
          );
        },
        run: async () =>
          outcome(async () =>
            prize.check((await leanQuest(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '81-prize-counts-every-active-order-not-yet-approved',
        call: call('check', {
          quest: Q,
          rank: 2,
          holder: userHex(3),
          unapproved: 4,
        }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [frozenQuest()]);
          await seedPrize(
            [
              stateDoc(1, {}),
              stateDoc(2, {}),
              stateDoc(3, {}),
              stateDoc(4, {}),
              stateDoc(5, {}),
            ],
            [
              conversionDoc(conversionHex(1), {
                conversion_status: 'approved',
              }),
              conversionDoc(conversionHex(2), { conversion_status: 'pending' }),
              conversionDoc(conversionHex(3), {
                conversion_status: 'rejected',
              }),
              conversionDoc(conversionHex(5), { conversion_status: undefined }),
            ],
          );
          await db()
            .collection(COLLECTIONS.conversions)
            .updateOne(
              { _id: oid(conversionHex(5)) },
              { $unset: { conversion_status: '' } },
            );
        },
        run: async () =>
          outcome(async () =>
            prize.check((await leanQuest(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '82-prize-holder-without-an-active-order-is-confirmed',
        call: call('check', {
          quest: Q,
          rank: 2,
          holder: userHex(3),
          activeOrders: 0,
        }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [frozenQuest()]);
          await seedPrize([], []);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await leanQuest(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '83-prize-rank-held-by-another-member-is-holder-changed',
        call: call('check', { quest: Q, rank: 1, holder: userHex(3) }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [frozenQuest()]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await leanQuest(Q)) as never, 1, userHex(3)),
          ),
      },
      {
        name: '84-prize-rank-past-the-board-is-holder-changed',
        call: call('check', { quest: Q, rank: 3, holder: userHex(3) }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [frozenQuest()]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await leanQuest(Q)) as never, 3, userHex(3)),
          ),
      },
      {
        name: '85-prize-rank-zero-is-holder-changed',
        call: call('check', { quest: Q, rank: 0, holder: userHex(5) }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [frozenQuest()]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await leanQuest(Q)) as never, 0, userHex(5)),
          ),
      },
      {
        name: '86-prize-on-a-live-board-is-not-frozen',
        call: call('check', {
          quest: Q,
          rank: 2,
          holder: userHex(3),
          state: 'live',
        }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await leanQuest(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '87-prize-unserved-and-not-frozen-answers-unserved-first',
        call: call('check', {
          quest: Q,
          rank: 2,
          holder: userHex(3),
          state: 'live',
          mode: 'shadow',
        }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'shadow', ids: [Q] });
          await store(COLLECTIONS.quests, [questDoc(Q)]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await leanQuest(Q)) as never, 2, userHex(3)),
          ),
      },
      {
        name: '88-prize-holder-of-a-deleted-member-is-dropped-from-the-board',
        call: call('check', { quest: Q, rank: 1, holder: GHOST }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [frozenQuest()]);
          await seedPrize(
            [stateDoc(1, { user_id: oid(GHOST) })],
            [conversionDoc(conversionHex(1))],
          );
        },
        run: async () =>
          outcome(async () =>
            prize.check((await leanQuest(Q)) as never, 1, GHOST),
          ),
      },
      ...(
        [
          ['89-prize-state-store-down-rejects', COLLECTIONS.states],
          ['90-prize-order-store-down-rejects', COLLECTIONS.conversions],
        ] as const
      ).map(([name, collection]): Step => ({
        name,
        call: call('check', {
          quest: Q,
          rank: 2,
          holder: userHex(3),
          down: collection,
        }),
        prepare: async () => {
          await fresh();
          scoreEnv({ mode: 'live', ids: [Q] });
          await store(COLLECTIONS.quests, [frozenQuest()]);
          await seedPrize([stateDoc(1, {})], [conversionDoc(conversionHex(1))]);
          await takeDown(collection);
        },
        run: async () =>
          outcome(async () =>
            prize.check((await leanQuest(Q)) as never, 2, userHex(3)),
          ),
      })),

      // W: the coordinator's and the worker's commands, whole.
      ...wireSteps(),
    ];

    function liveScoringSteps(): Step[] {
      const live = (
        name: string,
        quest: Row,
        env: Parameters<typeof scoreEnv>[0] = { mode: 'live', ids: [Q] },
      ): Step => ({
        name,
        call: call('liveScoring', { questId: Q, env }),
        prepare: async () => {
          await fresh();
          scoreEnv(env);
          await store(COLLECTIONS.quests, [questDoc(Q_OTHER, null), quest]);
        },
        run: () => outcome(async () => read.liveScoring(Q)),
      });
      return [
        live('20-live-configured-quest-in-live-mode-is-live', questDoc(Q)),
        live(
          '21-live-configured-quest-in-shadow-mode-is-not-live',
          questDoc(Q),
          {
            mode: 'shadow',
            ids: [Q],
          },
        ),
        live(
          '22-live-unconfigured-quest-in-live-mode-is-not-live',
          questDoc(Q, null),
        ),
        {
          name: '23-live-refuses-an-invalid-quest-id-before-any-read',
          call: call('liveScoring', { questId: 'not-an-object-id' }),
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'live', ids: [Q] });
            await store(COLLECTIONS.quests, [questDoc(Q)]);
          },
          run: () => outcome(async () => read.liveScoring('not-an-object-id')),
        },
        {
          name: '24-live-of-an-unknown-quest-is-not-found',
          call: call('liveScoring', { questId: Q_UNKNOWN }),
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'live', ids: [Q_UNKNOWN] });
            await store(COLLECTIONS.quests, [questDoc(Q)]);
          },
          run: () => outcome(async () => read.liveScoring(Q_UNKNOWN)),
        },
        live(
          '25-live-policy-other-than-tracked-pending-is-unconfigured',
          questDoc(Q, scoring({ policy: 'tracked_pending_v2' })),
        ),
        live('26-live-quest-off-the-allowlist-is-unconfigured', questDoc(Q), {
          mode: 'live',
          ids: [Q_OTHER],
        }),
        live(
          '27-live-allowlist-in-capitals-still-names-the-quest',
          questDoc(Q),
          {
            mode: 'live',
            rawIds: ` ${Q.toUpperCase()} `,
          },
        ),
        live(
          '28-live-projection-version-zero-is-unconfigured',
          questDoc(Q, scoring({ projection_version: 0 })),
        ),
        live(
          '29-live-projection-version-one-is-configured',
          questDoc(Q, scoring({ projection_version: 1 })),
        ),
        live(
          '30-live-window-start-stored-as-text-is-unconfigured',
          questDoc(Q, scoring({ window_start_at: WINDOW_START.toISOString() })),
        ),
        live(
          '31-live-window-end-stored-as-text-is-unconfigured',
          questDoc(
            Q,
            scoring({ window_end_exclusive_at: WINDOW_END.toISOString() }),
          ),
        ),
        live(
          '32-live-grace-end-missing-is-unconfigured',
          questWithout(Q, 'arrival_grace_end_at'),
        ),
        // A date stored as text also fails the comparisons after it. One stored
        // as a number of milliseconds passes them (`<` reads a Date as its
        // number), so only the `instanceof Date` clause refuses it.
        live(
          '32b-live-window-start-stored-as-a-number-is-unconfigured',
          questDoc(Q, scoring({ window_start_at: WINDOW_START.getTime() })),
        ),
        live(
          '32c-live-window-end-stored-as-a-number-is-unconfigured',
          questDoc(
            Q,
            scoring({ window_end_exclusive_at: WINDOW_END.getTime() }),
          ),
        ),
        live(
          '32d-live-grace-end-stored-as-a-number-is-unconfigured',
          questDoc(Q, scoring({ arrival_grace_end_at: GRACE_END.getTime() })),
        ),
        live(
          '33-live-window-start-equal-to-its-end-is-unconfigured',
          questDoc(Q, scoring({ window_start_at: WINDOW_END })),
        ),
        live(
          '34-live-window-start-one-ms-before-its-end-is-configured',
          questDoc(
            Q,
            scoring({ window_start_at: new Date(WINDOW_END.getTime() - 1) }),
          ),
        ),
        live(
          '35-live-window-start-after-its-end-is-unconfigured',
          questDoc(
            Q,
            scoring({ window_start_at: new Date(WINDOW_END.getTime() + 1) }),
          ),
        ),
        live(
          '36-live-window-end-equal-to-the-grace-end-is-unconfigured',
          questDoc(Q, scoring({ window_end_exclusive_at: GRACE_END })),
        ),
        live(
          '37-live-window-end-one-ms-before-the-grace-end-is-configured',
          questDoc(
            Q,
            scoring({
              window_end_exclusive_at: new Date(GRACE_END.getTime() - 1),
            }),
          ),
        ),
        live(
          '38-live-window-end-after-the-grace-end-is-unconfigured',
          questDoc(
            Q,
            scoring({
              window_end_exclusive_at: new Date(GRACE_END.getTime() + 1),
            }),
          ),
        ),
        live(
          '39-live-frozen-state-without-a-freeze-time-is-unconfigured',
          questDoc(Q, scoring({ state: 'frozen', frozen_at: null })),
        ),
        live(
          '40-live-live-state-with-a-freeze-time-is-unconfigured',
          questDoc(Q, scoring({ frozen_at: FROZEN_AT })),
        ),
        live(
          '41-live-frozen-state-with-a-freeze-time-is-configured',
          questDoc(Q, scoring({ state: 'frozen', frozen_at: FROZEN_AT })),
        ),
        live(
          '42-live-freeze-time-stored-as-text-is-unconfigured',
          questDoc(
            Q,
            scoring({ state: 'frozen', frozen_at: FROZEN_AT.toISOString() }),
          ),
        ),
        live(
          '43-live-quest-in-the-shadow-state-still-reads-configured-and-live',
          questDoc(Q, scoring({ state: 'shadow' })),
        ),
        {
          name: '44-live-quest-store-down-rejects',
          call: call('liveScoring', { questId: Q, down: COLLECTIONS.quests }),
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'live', ids: [Q] });
            await store(COLLECTIONS.quests, [questDoc(Q)]);
            await takeDown(COLLECTIONS.quests);
          },
          run: () => outcome(async () => read.liveScoring(Q)),
        },
      ];
    }

    function wireSteps(): Step[] {
      const shadowConsumer = {
        mode: 'shadow',
        consumer: true,
        ids: [Q],
      } as const;
      return [
        {
          name: '91-wire-enqueue-persisted-involve-conversion-with-its-legacy-id',
          call: call('enqueuePersistedConversion', {
            source: 'involve',
            conversion_id: 9001,
          }),
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            await store(COLLECTIONS.quests, [
              questDoc(Q, scoring({ state: 'shadow' })),
            ]);
            await store(COLLECTIONS.conversions, [
              conversionDoc(conversionHex(1), {
                conversion_id: 9001,
                provider_conversion_id: '9001',
              }),
            ]);
            await store(COLLECTIONS.states, [
              stateDoc(1, {
                quest_id: oid(Q),
                conversion_id: oid(conversionHex(1)),
              }),
            ]);
          },
          run: () =>
            outcome(async () =>
              coordinator.enqueuePersistedConversion(
                {
                  source: 'involve',
                  provider_account: 'default',
                  provider_conversion_id: '9001',
                  conversion_id: 9001,
                },
                RECORDED_AT,
                { authoritative: true, transitionVersion: 4 },
              ),
            ),
        },
        {
          name: '92-wire-enqueue-persisted-conversion-of-another-source',
          call: call('enqueuePersistedConversion', { source: 'accesstrade' }),
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            await store(COLLECTIONS.quests, [
              questDoc(Q, scoring({ state: 'shadow' })),
            ]);
            await store(COLLECTIONS.conversions, [
              conversionDoc(conversionHex(2), {
                source: 'accesstrade',
                provider_account: 'at-1',
                provider_conversion_id: 'AT-2',
              }),
            ]);
          },
          run: () =>
            outcome(async () =>
              coordinator.enqueuePersistedConversion({
                source: 'accesstrade',
                provider_account: 'at-1',
                provider_conversion_id: 'AT-2',
              }),
            ),
        },
        {
          name: '93-wire-gap-scan-full-page-checkpoints-its-cursor',
          call: call('scheduledGapScan', { conversions: 500, allowlist: [] }),
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'shadow', consumer: true, ids: [] });
            await store(
              COLLECTIONS.conversions,
              Array.from({ length: 500 }, (_, index) =>
                conversionDoc(conversionHex(100 + index), {
                  updatedAt: new Date(ago(60_000).getTime() + index),
                }),
              ),
            );
          },
          run: () => outcome(async () => coordinator.scheduledGapScan()),
        },
        {
          name: '94-wire-gap-scan-from-a-cursor-resets-it-after-a-short-page',
          call: call('scheduledGapScan', {
            cursor: conversionHex(2),
            allowlist: [],
          }),
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'shadow', consumer: true, ids: [] });
            await store(COLLECTIONS.leases, [
              leaseDoc(1, GAP_SCAN_LEASE_KEY, {
                expires_at: ago(60_000),
                last_completed_at: ago(90_000),
                last_completed_id: oid(conversionHex(2)),
              }),
            ]);
            await store(COLLECTIONS.conversions, [
              conversionDoc(conversionHex(1), { updatedAt: ago(90_000) }),
              conversionDoc(conversionHex(3), { updatedAt: ago(90_000) }),
              conversionDoc(conversionHex(4), { updatedAt: ago(30_000) }),
            ]);
          },
          run: () => outcome(async () => coordinator.scheduledGapScan()),
        },
        {
          name: '95-wire-gap-scan-failure-stamps-the-lease-and-releases-it',
          call: call('scheduledGapScan', { down: COLLECTIONS.conversions }),
          prepare: async () => {
            await fresh();
            scoreEnv({ mode: 'shadow', consumer: true, ids: [] });
            await takeDown(COLLECTIONS.conversions);
          },
          run: () => outcome(async () => coordinator.scheduledGapScan()),
        },
        {
          name: '96-wire-drain-applies-a-job-in-one-transaction',
          call: call('drainOne', { outcome: 'apply' }),
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedScoring(conversion);
            await store(COLLECTIONS.jobs, [claimableJob(1, Q, conversion)]);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '97-wire-drain-supersedes-a-job-whose-order-changed',
          call: call('drainOne', { outcome: 'superseded' }),
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
              lifecycle_transition_version: 3,
            });
            await seedScoring(conversion);
            await store(COLLECTIONS.jobs, [
              claimableJob(1, Q, conversion, {
                source_payload_hash: 'an-older-snapshot',
              }),
            ]);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '98-wire-drain-quarantines-a-job-whose-quest-is-gone',
          call: call('drainOne', { outcome: 'quarantined' }),
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await store(COLLECTIONS.users, [userDoc(userHex(1))]);
            await store(COLLECTIONS.conversions, [conversion]);
            await store(COLLECTIONS.jobs, [
              claimableJob(1, Q_UNKNOWN, conversion),
            ]);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '99-wire-drain-retries-a-job-after-a-store-error',
          call: call('drainOne', {
            outcome: 'retryable',
            down: COLLECTIONS.conversions,
          }),
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedScoring(conversion);
            await store(COLLECTIONS.jobs, [
              claimableJob(1, Q, conversion, { attempts: 2 }),
            ]);
            await takeDown(COLLECTIONS.conversions);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '100-wire-drain-completes-a-duplicate-outside-a-transaction',
          call: call('drainOne', { outcome: 'duplicate' }),
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedScoring(conversion);
            await store(COLLECTIONS.states, [
              stateDoc(1, {
                conversion_id: conversion._id,
                user_id: oid(userHex(1)),
                source_payload_hash: coordinator.sourcePayloadHash(conversion),
              }),
            ]);
            await store(COLLECTIONS.jobs, [claimableJob(1, Q, conversion)]);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '101-wire-drain-completes-a-frozen-observation-with-its-code',
          call: call('drainOne', { outcome: 'frozen' }),
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedScoring(conversion, frozenQuest());
            await store(COLLECTIONS.jobs, [claimableJob(1, Q, conversion)]);
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
        {
          name: '102-wire-drain-aborts-the-transaction-when-the-lease-is-lost',
          call: call('drainOne', { outcome: 'lease-lost' }),
          prepare: async () => {
            await fresh();
            scoreEnv(shadowConsumer);
            const conversion = conversionDoc(conversionHex(1), {
              conversion_status: 'pending',
            });
            await seedScoring(conversion);
            await store(COLLECTIONS.jobs, [claimableJob(1, Q, conversion)]);
            const { scoreService } = worker as unknown as {
              scoreService: { prepare: (job: unknown) => Promise<unknown> };
            };
            const prepareJob = scoreService.prepare.bind(scoreService);
            jest
              .spyOn(scoreService, 'prepare')
              .mockImplementationOnce(async (job: unknown) => {
                const prepared = await prepareJob(job);
                await db()
                  .collection(COLLECTIONS.jobs)
                  .updateOne(
                    { _id: jobId(1) },
                    { $set: { lease_token: 'taken-by-a-rival' } },
                  );
                return prepared;
              });
          },
          run: () => outcome(async () => worker.drainOne(RECORDED_AT)),
        },
      ];
    }

    it.each(steps)('$name', (step) =>
      answersOnly
        ? replayAnswers(step)
        : replay(step.name, step.call, step.run, step.prepare),
    );
  },
);
