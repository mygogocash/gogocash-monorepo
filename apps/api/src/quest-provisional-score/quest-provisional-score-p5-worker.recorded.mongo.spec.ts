import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoLeaseAdapter } from 'src/data-access/lease.mongo.adapter';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { LeasePort } from 'src/data-access/lease.port';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import type { QuestFxRateProvider } from 'src/quest-task-engine/quest-fx-rate.provider';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import {
  stableScorePayloadHash,
  TRACKED_PENDING_POLICY,
} from './quest-provisional-score.policy';
import {
  QuestProvisionalScoreQuarantineError,
  QuestProvisionalScoreService,
} from './quest-provisional-score.service';
import { QuestProvisionalScoreWorker } from './quest-provisional-score.worker';
import { MongoQuestProvisionalScoreQueueAdapter } from './quest-provisional-score.queue.mongo.adapter';
import {
  QuestConversionScoreEvent,
  QuestConversionScoreEventSchema,
} from './schemas/quest-conversion-score-event.schema';
import {
  QuestConversionScoreState,
  QuestConversionScoreStateSchema,
} from './schemas/quest-conversion-score-state.schema';
import {
  QuestProvisionalScoreJob,
  QuestProvisionalScoreJobSchema,
} from './schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from './schemas/quest-provisional-score-lease.schema';
import {
  QuestUserScoreProjection,
  QuestUserScoreProjectionSchema,
} from './schemas/quest-user-score-projection.schema';

const UUID_KEY = '__questScoreP5WorkerUuid';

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

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const WINDOW_START = new Date('2026-11-01T00:00:00.000Z');
const WINDOW_END = new Date('2026-11-20T00:00:00.000Z');
const GRACE_END = new Date('2026-11-25T00:00:00.000Z');
const FROZEN_AT = new Date('2026-11-14T00:00:00.000Z');
const CONVERSION_AT = new Date('2026-11-10T05:00:00.000Z');
const LEASE_FUTURE = new Date('2099-01-01T00:00:00.000Z');

const Q_LIVE = '640300000000000000000001';
const Q_SHADOW = '640300000000000000000002';
const Q_FROZEN = '640300000000000000000003';

const USER_A = '640300000000000000000101';

const CONV_1 = '640300000000000000000201';
const CONV_2 = '640300000000000000000202';

const JOB_1 = '640300000000000000000301';
const JOB_2 = '640300000000000000000302';
const JOB_3 = '640300000000000000000303';
const JOB_4 = '640300000000000000000304';
const JOB_5 = '640300000000000000000305';
const JOB_6 = '640300000000000000000306';

const COLLECTIONS = {
  quests: 'quests',
  conversions: 'conversions',
  points: 'points',
  offers: 'offers',
  users: 'users',
  events: 'quest_conversion_score_events',
  states: 'quest_conversion_score_states',
  projections: 'quest_user_score_projections',
  jobs: 'quest_provisional_score_jobs',
  leases: 'quest_provisional_score_leases',
} as const;

const TRACKED_ENV_KEYS = [
  'QUEST_PROVISIONAL_SCORE_MODE',
  'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
  'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
] as const;

const SEEDED_LEASE_DATES = new Set([
  RECORDED_AT.toISOString(),
  LEASE_FUTURE.toISOString(),
]);

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/quest-provisional-score-p5-worker',
);
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const oid = (hex: string): Types.ObjectId => new Types.ObjectId(hex);

function hex24(n: number, prefix = '64031000'): string {
  return `${prefix}${String(n).padStart(16, '0')}`;
}

function resetUuids(): void {
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
  if (!String(randomUUID()).startsWith('00000000-0000-4000-8000-')) {
    throw new Error('randomUUID is not pinned');
  }
  (globalThis as { [UUID_KEY]?: number })[UUID_KEY] = 0;
}

function setEnvKey(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

function freezeClock(now: Date = RECORDED_AT): void {
  jest.useFakeTimers({
    now,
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

function isEmptyObject(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).length === 0
  );
}

function sortKeysRecursively(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysRecursively);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysRecursively((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

const HEX64_RE = /^[a-f0-9]{64}$/;

/**
 * Checks each 64-hex `job_key` and `event_key` against a preimage spelled out
 * in this function and hashed with `stableScorePayloadHash`. It does not call
 * `questScoreTransitionEventKey`: a change inside that function must fail
 * here. An object that carries the key without those fields (a find filter)
 * is still replaced with a stand-in. Stand-ins (`job-key-0001`,
 * `event-key-0001`) keep the recorded JSON free of high-entropy digests, and
 * `.gitleaks.toml` stays unchanged.
 */
function createSha256KeyMasker(): {
  reset: () => void;
  scrub: (value: unknown) => unknown;
} {
  const jobKeys = new Map<string, string>();
  const eventKeys = new Map<string, string>();

  const toStandIn = (raw: string, kind: 'job_key' | 'event_key'): string => {
    const map = kind === 'job_key' ? jobKeys : eventKeys;
    const prefix = kind === 'job_key' ? 'job-key-' : 'event-key-';
    let mapped = map.get(raw);
    if (!mapped) {
      mapped = `${prefix}${String(map.size + 1).padStart(4, '0')}`;
      map.set(raw, mapped);
    }
    return mapped;
  };

  const asIdString = (raw: unknown): string | null => {
    if (typeof raw === 'string') return raw;
    if (
      raw &&
      typeof raw === 'object' &&
      typeof (raw as { $oid?: unknown }).$oid === 'string'
    ) {
      return (raw as { $oid: string }).$oid;
    }
    return null;
  };

  const scrub = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(obj)) {
        if (
          (key === 'job_key' || key === 'event_key') &&
          typeof val === 'string' &&
          HEX64_RE.test(val)
        ) {
          const questId = asIdString(obj.quest_id);
          const conversionId = asIdString(obj.conversion_id);
          if (
            key === 'job_key' &&
            questId !== null &&
            conversionId !== null &&
            typeof obj.source_payload_hash === 'string'
          ) {
            expect(val).toBe(
              stableScorePayloadHash({
                quest_id: questId,
                conversion_id: conversionId,
                source_payload_hash: obj.source_payload_hash,
                source_authoritative: obj.source_authoritative === true,
                source_transition_version:
                  obj.source_transition_version ?? null,
              }),
            );
          }
          if (
            key === 'event_key' &&
            questId !== null &&
            conversionId !== null &&
            typeof obj.source_payload_hash === 'string' &&
            typeof obj.epoch === 'number' &&
            typeof obj.delta === 'number'
          ) {
            const replay_generation = obj.replay_generation;
            expect(val).toBe(
              stableScorePayloadHash({
                quest_id: questId,
                conversion_id: conversionId,
                source_payload_hash: obj.source_payload_hash,
                epoch: obj.epoch,
                delta: obj.delta,
                ...(typeof replay_generation === 'number' &&
                replay_generation > 0
                  ? { replay_generation }
                  : {}),
              }),
            );
          }
          out[key] = toStandIn(val, key);
        } else {
          out[key] = scrub(val);
        }
      }
      return out;
    }
    return value;
  };

  return {
    reset: () => {
      jobKeys.clear();
      eventKeys.clear();
    },
    scrub,
  };
}

describeLocalMongo(
  '#6403 Part 5b: QuestProvisionalScoreWorker recorded suite',
  () => {
    jest.setTimeout(180_000);

    let connection: Connection;
    let databaseName = '';

    let questModel: Model<Quest>;
    let conversionModel: Model<Conversion>;
    let pointModel: Model<Point>;
    let offerModel: Model<Offer>;
    let userModel: Model<User>;
    let eventModel: Model<QuestConversionScoreEvent>;
    let stateModel: Model<QuestConversionScoreState>;
    let projectionModel: Model<QuestUserScoreProjection>;
    let jobModel: Model<QuestProvisionalScoreJob>;
    let leaseModel: Model<QuestProvisionalScoreLease>;

    let leases: MongoLeaseAdapter;
    let coordinator: QuestProvisionalScoreCoordinator;
    let scoreService: QuestProvisionalScoreService;
    let worker: QuestProvisionalScoreWorker;

    const savedEnv = new Map<string, string | undefined>();
    const conn = () => connection;

    const mask = (text: string): string =>
      databaseName ? text.split(databaseName).join('db') : text;

    const fxProvider: QuestFxRateProvider = {
      async quoteToThb(currency: string, at: Date) {
        const upper = currency.trim().toUpperCase();
        if (upper === 'THB') {
          return { rate: 1, as_of: at, source: 'identity:THB' };
        }
        if (upper === 'USD') {
          return { rate: 35, as_of: at, source: 'stub:fx' };
        }
        return null;
      },
    };

    const keyMasker = createSha256KeyMasker();

    const loggerEffect = (): EffectSource => {
      let logSpy: jest.SpyInstance | undefined;
      let warnSpy: jest.SpyInstance | undefined;
      let errorSpy: jest.SpyInstance | undefined;
      const lines: Array<{ level: string; args: string[] }> = [];
      const capture =
        (level: string) =>
        (...args: unknown[]) => {
          lines.push({ level, args: args.map((arg) => mask(String(arg))) });
        };
      return {
        begin() {
          keyMasker.reset();
          lines.length = 0;
          logSpy?.mockRestore();
          warnSpy?.mockRestore();
          errorSpy?.mockRestore();
          logSpy = jest
            .spyOn(Logger.prototype, 'log')
            .mockImplementation(capture('log'));
          warnSpy = jest
            .spyOn(Logger.prototype, 'warn')
            .mockImplementation(capture('warn'));
          errorSpy = jest
            .spyOn(Logger.prototype, 'error')
            .mockImplementation(capture('error'));
        },
        end() {
          logSpy?.mockRestore();
          warnSpy?.mockRestore();
          errorSpy?.mockRestore();
          logSpy = undefined;
          warnSpy = undefined;
          errorSpy = undefined;
          return lines.splice(0);
        },
      };
    };

    const sortedChangedRowsIn = (collection: string): EffectSource => {
      const inner = changedRowsIn(conn, collection, { omitInsertedId: true });
      return {
        begin: () => inner.begin(),
        end: async () =>
          sortKeysRecursively(keyMasker.scrub(await inner.end())),
      };
    };

    const leaseChanges = (): EffectSource => {
      const inner = changedRowsIn(conn, COLLECTIONS.leases, {
        omitInsertedId: true,
      });
      return {
        begin: () => inner.begin(),
        end: async () => {
          const changes = (await inner.end()) as Array<{
            op: string;
            row: Record<string, unknown>;
          }>;
          return sortKeysRecursively(
            changes.map((change) => {
              const row = { ...change.row };
              for (const field of ['expires_at', 'createdAt'] as const) {
                const val = row[field] as { $date?: string } | undefined;
                if (
                  val &&
                  typeof val.$date === 'string' &&
                  !SEEDED_LEASE_DATES.has(val.$date)
                ) {
                  row[field] = { $fresh: true };
                }
              }
              return { op: change.op, row };
            }),
          );
        },
      };
    };

    const commandLog = (): EffectSource => {
      const seen: unknown[] = [];
      const tracked = new Set<string>(Object.values(COLLECTIONS));
      let listener:
        | ((event: {
            commandName: string;
            command: Record<string, unknown>;
          }) => void)
        | undefined;
      const client = () => connection.getClient();
      return {
        begin() {
          seen.length = 0;
          if (listener) client().off('commandStarted', listener);
          listener = (event) => {
            for (const row of summarizeMongoCommand(
              event.commandName,
              event.command,
            )) {
              const record = row as {
                op?: string;
                collection?: unknown;
                filter?: unknown;
                sort?: unknown;
                limit?: unknown;
                projection?: unknown;
              };
              if (
                typeof record.collection !== 'string' ||
                !tracked.has(record.collection)
              ) {
                continue;
              }
              // Exclude changedRowsIn's collection snapshots.
              if (
                record.op === 'find' &&
                isEmptyObject(record.filter) &&
                record.limit === null &&
                record.projection === null &&
                isEmptyObject(record.sort)
              ) {
                continue;
              }
              seen.push(row);
            }
          };
          client().on('commandStarted', listener);
        },
        end() {
          if (listener) {
            client().off('commandStarted', listener);
            listener = undefined;
          }
          return keyMasker.scrub(seen.splice(0));
        },
      };
    };

    const replay = recordedServiceCalls(RECORDINGS_DIR, {
      effects: {
        logs: loggerEffect(),
        jobs: sortedChangedRowsIn(COLLECTIONS.jobs),
        leases: leaseChanges(),
        states: sortedChangedRowsIn(COLLECTIONS.states),
        events: sortedChangedRowsIn(COLLECTIONS.events),
        projections: sortedChangedRowsIn(COLLECTIONS.projections),
        commands: commandLog(),
      },
    });

    beforeAll(async () => {
      for (const key of TRACKED_ENV_KEYS) {
        savedEnv.set(key, process.env[key]);
      }
      freezeClock(RECORDED_AT);
      const database = `recorded_qps_p5b_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      databaseName = connection.db!.databaseName;

      questModel = connection.model(Quest.name, QuestSchema);
      conversionModel = connection.model(Conversion.name, ConversionSchema);
      pointModel = connection.model(Point.name, PointSchema);
      offerModel = connection.model(Offer.name, OfferSchema);
      userModel = connection.model(User.name, UserSchema);
      eventModel = connection.model(
        QuestConversionScoreEvent.name,
        QuestConversionScoreEventSchema,
      );
      stateModel = connection.model(
        QuestConversionScoreState.name,
        QuestConversionScoreStateSchema,
      );
      projectionModel = connection.model(
        QuestUserScoreProjection.name,
        QuestUserScoreProjectionSchema,
      );
      jobModel = connection.model(
        QuestProvisionalScoreJob.name,
        QuestProvisionalScoreJobSchema,
      );
      leaseModel = connection.model(
        QuestProvisionalScoreLease.name,
        QuestProvisionalScoreLeaseSchema,
      );

      for (const model of [
        questModel,
        conversionModel,
        pointModel,
        offerModel,
        userModel,
        eventModel,
        stateModel,
        projectionModel,
        jobModel,
        leaseModel,
      ]) {
        await model.createCollection();
        await model.createIndexes();
      }

      leases = new MongoLeaseAdapter(leaseModel as never);
      if (!(await leases.storageReady({ maxTimeMS: 2_000 }))) {
        throw new Error('uniq_quest_provisional_score_lease index missing');
      }

      coordinator = new QuestProvisionalScoreCoordinator(
        conversionModel as never,
        questModel as never,
        jobModel as never,
        leaseModel as never,
        stateModel as never,
        leases as LeasePort,
      );
      scoreService = new QuestProvisionalScoreService(
        questModel as never,
        conversionModel as never,
        pointModel as never,
        offerModel as never,
        userModel as never,
        eventModel as never,
        stateModel as never,
        projectionModel as never,
        fxProvider,
        coordinator,
      );
      worker = new QuestProvisionalScoreWorker(
        MongoQuestProvisionalScoreQueueAdapter.fromModels({
          conversion: conversionModel,
          quest: questModel,
          job: jobModel,
          lease: leaseModel,
          state: stateModel,
        }),
        new MongoTransactionAdapter(connection),
        scoreService,
        coordinator,
      );
    });

    beforeEach(() => {
      jest.restoreAllMocks();
      freezeClock(RECORDED_AT);
      resetUuids();
      (worker as unknown as { draining: boolean }).draining = false;
      setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'shadow');
      setEnvKey('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', 'true');
      setEnvKey('QUEST_PROVISIONAL_SCORE_QUEST_IDS', `${Q_LIVE},${Q_SHADOW}`);
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      for (const [key, value] of savedEnv) {
        setEnvKey(key, value);
      }
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      checkEveryStepReplayed(
        replay.unreplayed(),
        RECORDINGS_DIR,
        jestRunFilter(),
      );
    });

    async function clearAll(): Promise<void> {
      await Promise.all([
        connection.collection(COLLECTIONS.quests).deleteMany({}),
        connection.collection(COLLECTIONS.conversions).deleteMany({}),
        connection.collection(COLLECTIONS.points).deleteMany({}),
        connection.collection(COLLECTIONS.offers).deleteMany({}),
        connection.collection(COLLECTIONS.users).deleteMany({}),
        connection.collection(COLLECTIONS.events).deleteMany({}),
        connection.collection(COLLECTIONS.states).deleteMany({}),
        connection.collection(COLLECTIONS.projections).deleteMany({}),
        connection.collection(COLLECTIONS.jobs).deleteMany({}),
        connection.collection(COLLECTIONS.leases).deleteMany({}),
      ]);
    }

    async function caught(run: () => Promise<unknown>): Promise<unknown> {
      try {
        return { ok: true, value: await run() };
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        return { ok: false, name: err.name, message: mask(err.message) };
      }
    }

    function questDoc(
      id: string,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      const scoring = {
        policy: TRACKED_PENDING_POLICY,
        state: id === Q_LIVE ? 'live' : id === Q_FROZEN ? 'frozen' : 'shadow',
        projection_version: 1,
        window_start_at: WINDOW_START,
        window_end_exclusive_at: WINDOW_END,
        arrival_grace_end_at: GRACE_END,
        frozen_at: id === Q_FROZEN ? FROZEN_AT : null,
        ...((overrides.provisional_scoring as Record<string, unknown>) ?? {}),
      };
      return {
        _id: oid(id),
        tasks: [],
        ...overrides,
        provisional_scoring: scoring,
      };
    }

    function userDoc(id: string): Record<string, unknown> {
      return {
        _id: oid(id),
        id_firebase: `fb-${id}`,
        country: 'TH',
      };
    }

    function conversionDoc(
      id: string,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: oid(id),
        conversion_id: 9001,
        source: 'involve',
        provider_account: 'default',
        provider_conversion_id: `prov-${id}`,
        offer_id: 1,
        offer_name: 'Test Shop',
        merchant_id: 10,
        user_id: oid(USER_A),
        conversion_status: 'pending',
        datetime_conversion: CONVERSION_AT,
        currency: 'THB',
        sale_amount: 120,
        payout: 12,
        createdAt: CONVERSION_AT,
        updatedAt: CONVERSION_AT,
        ...overrides,
      };
    }

    function stateDoc(
      questId: string,
      conversionId: string,
      conversion: Record<string, unknown>,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: oid(hex24(1, '64039000')),
        quest_id: oid(questId),
        conversion_id: oid(conversionId),
        canonical_provider_identity: `${conversion.source ?? 'involve'}:${conversion.provider_account ?? 'default'}:${conversion.provider_conversion_id ?? conversion.conversion_id}`,
        user_id: oid(USER_A),
        projection_version: 1,
        status: String(conversion.conversion_status ?? 'pending'),
        classification: 'eligible',
        reason: 'eligible_status',
        score_active: true,
        frozen_score: Number(conversion.sale_amount ?? 120),
        fx_currency: String(conversion.currency ?? 'THB'),
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERSION_AT,
        epoch: 1,
        merchant_id: Number(conversion.merchant_id ?? 10),
        source_payload_hash: coordinator.sourcePayloadHash(conversion),
        score_input_hash: 'e'.repeat(64),
        score_conversion_at: CONVERSION_AT,
        last_observed_at: CONVERSION_AT,
        ...overrides,
      };
    }

    function jobDoc(
      id: string,
      questId: string,
      conversion: Record<string, unknown>,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      const payloadHash = coordinator.sourcePayloadHash(conversion);
      return {
        _id: oid(id),
        job_key: `job-${id}`,
        quest_id: oid(questId),
        conversion_id: conversion._id,
        source_payload_hash: payloadHash,
        observed_at: CONVERSION_AT,
        source_authoritative: false,
        status: 'pending',
        attempts: 0,
        available_at: CONVERSION_AT,
        createdAt: CONVERSION_AT,
        updatedAt: CONVERSION_AT,
        ...overrides,
      };
    }

    async function seedActiveQuests(): Promise<void> {
      await connection
        .collection(COLLECTIONS.quests)
        .insertMany([questDoc(Q_FROZEN), questDoc(Q_LIVE), questDoc(Q_SHADOW)]);
    }

    const call = (
      service: string,
      method: string,
      input: Record<string, unknown>,
    ) => ({
      service,
      method,
      ...input,
    });

    type Step = {
      name: string;
      call: Record<string, unknown>;
      prepare?: () => Promise<void>;
      run: () => Promise<unknown>;
    };

    const steps: Step[] = [
      // --- Group D: QuestProvisionalScoreWorker ---
      {
        name: '33-worker-scheduled-drain-mode-off',
        call: call('QuestProvisionalScoreWorker', 'scheduledDrain', {
          mode: 'off',
        }),
        prepare: async () => {
          await clearAll();
          setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, conversionDoc(CONV_1)));
        },
        run: () => caught(() => worker.scheduledDrain()),
      },
      {
        name: '34-worker-scheduled-drain-consumer-off',
        call: call('QuestProvisionalScoreWorker', 'scheduledDrain', {
          consumerEnabled: 'false',
        }),
        prepare: async () => {
          await clearAll();
          setEnvKey('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', 'false');
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, conversionDoc(CONV_1)));
        },
        run: () => caught(() => worker.scheduledDrain()),
      },
      {
        name: '35-worker-scheduled-drain-reentrancy-guard',
        call: call('QuestProvisionalScoreWorker', 'scheduledDrain', {
          draining: true,
        }),
        prepare: async () => {
          await clearAll();
          (worker as unknown as { draining: boolean }).draining = true;
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, conversionDoc(CONV_1)));
        },
        run: () => caught(() => worker.scheduledDrain()),
      },
      {
        name: '36-worker-drain-one-gates-off',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          gatesOff: true,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, conversionDoc(CONV_1)));
        },
        run: () =>
          caught(async () => {
            setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
            const byMode = await worker.drainOne(RECORDED_AT);
            setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'shadow');
            setEnvKey('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', 'false');
            const byConsumer = await worker.drainOne(RECORDED_AT);
            return { byMode, byConsumer };
          }),
      },
      {
        name: '37-worker-drain-one-empty-queue-with-decoys',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          emptyQueue: true,
        }),
        prepare: async () => {
          await clearAll();
          const c1 = conversionDoc(CONV_1);
          const future = new Date(RECORDED_AT.getTime() + 1);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, c1, { status: 'completed' }),
            jobDoc(JOB_2, Q_LIVE, c1, { status: 'quarantined' }),
            jobDoc(JOB_3, Q_LIVE, c1, { status: 'superseded' }),
            jobDoc(JOB_4, Q_LIVE, c1, {
              status: 'pending',
              available_at: future,
            }),
            jobDoc(JOB_5, Q_LIVE, c1, {
              status: 'retryable',
              available_at: future,
            }),
            jobDoc(JOB_6, Q_LIVE, c1, {
              status: 'leased',
              lease_token: 'active',
              lease_expires_at: future,
            }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '38-worker-claim-pending-at-boundary-and-sort',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          branch: 'pending_available_at_lte_now',
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection
            .collection(COLLECTIONS.users)
            .insertOne(userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          const c2 = conversionDoc(CONV_2, {
            conversion_id: 9002,
            provider_conversion_id: `prov-${CONV_2}`,
          });
          await connection
            .collection(COLLECTIONS.conversions)
            .insertMany([c1, c2]);
          const olderCreated = new Date('2026-11-10T01:00:00.000Z');
          const newerCreated = new Date('2026-11-10T02:00:00.000Z');
          const future = new Date(RECORDED_AT.getTime() + 1);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'completed',
              createdAt: new Date('2026-11-10T00:00:00.000Z'),
            }),
            jobDoc(JOB_2, Q_LIVE, c1, {
              status: 'pending',
              available_at: future,
              createdAt: new Date('2026-11-10T00:10:00.000Z'),
            }),
            jobDoc(JOB_3, Q_LIVE, c2, {
              status: 'pending',
              available_at: RECORDED_AT,
              createdAt: newerCreated,
            }),
            jobDoc(JOB_4, Q_LIVE, c1, {
              status: 'pending',
              available_at: RECORDED_AT,
              createdAt: olderCreated,
            }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '39-worker-claim-pending-missing-available-at-and-id-sort',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          branch: 'pending_missing_available_at',
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection
            .collection(COLLECTIONS.users)
            .insertOne(userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          const c2 = conversionDoc(CONV_2, {
            conversion_id: 9002,
            provider_conversion_id: `prov-${CONV_2}`,
          });
          await connection
            .collection(COLLECTIONS.conversions)
            .insertMany([c1, c2]);
          // Insert larger _id first, smaller _id second with equal createdAt.
          await connection.collection(COLLECTIONS.jobs).insertMany([
            {
              _id: oid(JOB_2),
              job_key: `job-${JOB_2}`,
              quest_id: oid(Q_LIVE),
              conversion_id: c2._id,
              source_payload_hash: coordinator.sourcePayloadHash(c2),
              observed_at: CONVERSION_AT,
              source_authoritative: false,
              status: 'pending',
              attempts: 0,
              createdAt: CONVERSION_AT,
              updatedAt: CONVERSION_AT,
            },
            {
              _id: oid(JOB_1),
              job_key: `job-${JOB_1}`,
              quest_id: oid(Q_LIVE),
              conversion_id: c1._id,
              source_payload_hash: coordinator.sourcePayloadHash(c1),
              observed_at: CONVERSION_AT,
              source_authoritative: false,
              status: 'pending',
              attempts: 0,
              createdAt: CONVERSION_AT,
              updatedAt: CONVERSION_AT,
            },
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '40-worker-claim-retryable-at-boundary',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          branch: 'retryable_available_at_lte_now',
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection
            .collection(COLLECTIONS.users)
            .insertOne(userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          const future = new Date(RECORDED_AT.getTime() + 1);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'retryable',
              attempts: 1,
              available_at: future,
              createdAt: new Date('2026-11-10T01:00:00.000Z'),
            }),
            jobDoc(JOB_2, Q_LIVE, c1, {
              status: 'retryable',
              attempts: 1,
              available_at: RECORDED_AT,
              last_error_code: 'internal_processing_error',
              createdAt: new Date('2026-11-10T02:00:00.000Z'),
            }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '41-worker-claim-retryable-missing-available-at',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          branch: 'retryable_missing_available_at',
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection
            .collection(COLLECTIONS.users)
            .insertOne(userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection.collection(COLLECTIONS.jobs).insertOne({
            _id: oid(JOB_1),
            job_key: `job-${JOB_1}`,
            quest_id: oid(Q_LIVE),
            conversion_id: c1._id,
            source_payload_hash: coordinator.sourcePayloadHash(c1),
            observed_at: CONVERSION_AT,
            source_authoritative: false,
            status: 'retryable',
            attempts: 1,
            createdAt: CONVERSION_AT,
            updatedAt: CONVERSION_AT,
          });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '42-worker-claim-expired-lease-takeover',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          branch: 'leased_expired',
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection
            .collection(COLLECTIONS.users)
            .insertOne(userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          const future = new Date(RECORDED_AT.getTime() + 1);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'leased',
              attempts: 1,
              lease_token: 'active-lease',
              lease_expires_at: future,
              createdAt: new Date('2026-11-10T01:00:00.000Z'),
            }),
            jobDoc(JOB_2, Q_LIVE, c1, {
              status: 'leased',
              attempts: 1,
              lease_token: 'expired-lease',
              lease_expires_at: RECORDED_AT,
              createdAt: new Date('2026-11-10T02:00:00.000Z'),
            }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '43-worker-complete-outside-tx-duplicate',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'duplicate',
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection
            .collection(COLLECTIONS.states)
            .insertOne(stateDoc(Q_LIVE, CONV_1, c1));
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, c1, { status: 'pending' }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '44-worker-complete-outside-tx-stale',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'stale',
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          const prevConv = conversionDoc(CONV_1, { sale_amount: 100 });
          const olderConv = conversionDoc(CONV_1, { sale_amount: 120 });
          await connection
            .collection(COLLECTIONS.conversions)
            .insertOne(olderConv);
          await connection.collection(COLLECTIONS.states).insertOne(
            stateDoc(Q_LIVE, CONV_1, prevConv, {
              source_transition_version: 5,
            }),
          );
          await connection.collection(COLLECTIONS.jobs).insertOne(
            jobDoc(JOB_1, Q_LIVE, olderConv, {
              status: 'pending',
              source_transition_version: 2,
            }),
          );
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '45-worker-complete-outside-tx-frozen',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'frozen',
        }),
        prepare: async () => {
          await clearAll();
          setEnvKey('QUEST_PROVISIONAL_SCORE_QUEST_IDS', Q_FROZEN);
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_FROZEN));
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_FROZEN, c1, { status: 'pending' }));
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '46-worker-complete-outside-tx-grace-closed',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'grace_closed',
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection.collection(COLLECTIONS.jobs).insertOne(
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'pending',
              observed_at: GRACE_END,
            }),
          );
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '47-worker-complete-outside-tx-cas-loss',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'duplicate',
          outsideTxCasLost: true,
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection
            .collection(COLLECTIONS.states)
            .insertOne(stateDoc(Q_LIVE, CONV_1, c1));
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, c1, { status: 'pending' }));
          const origPrepare = scoreService.prepare.bind(scoreService);
          jest
            .spyOn(scoreService, 'prepare')
            .mockImplementationOnce(async (job) => {
              const prepared = await origPrepare(job);
              await connection
                .collection(COLLECTIONS.jobs)
                .updateOne(
                  { _id: job._id },
                  { $set: { lease_token: 'stolen-outside-tx' } },
                );
              return prepared;
            });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '48-worker-superseded-with-transition-version',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'superseded',
          transitionVersion: 4,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const updatedAt = new Date('2026-11-11T08:00:00.000Z');
          const newer = conversionDoc(CONV_1, {
            sale_amount: 200,
            lifecycle_transition_version: 4,
            updatedAt,
          });
          await connection.collection(COLLECTIONS.conversions).insertOne(newer);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, initial, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, initial, { status: 'pending' }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '49-worker-superseded-without-version-or-updated-at',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'superseded',
          fallbackObservedAt: true,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const newerRaw = {
            _id: oid(CONV_1),
            conversion_id: 9001,
            source: 'involve',
            provider_account: 'default',
            provider_conversion_id: `prov-${CONV_1}`,
            offer_id: 1,
            offer_name: 'Test Shop',
            merchant_id: 10,
            user_id: oid(USER_A),
            conversion_status: 'pending',
            datetime_conversion: CONVERSION_AT,
            currency: 'THB',
            sale_amount: 250,
            payout: 25,
          };
          await connection
            .collection(COLLECTIONS.conversions)
            .insertOne(newerRaw);
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, initial, { status: 'pending' }));
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '49b-worker-superseded-invalid-updated-at-uses-now',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'superseded',
          invalidUpdatedAt: true,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const newerInvalidDate = {
            _id: oid(CONV_1),
            conversion_id: 9001,
            source: 'involve',
            provider_account: 'default',
            provider_conversion_id: `prov-${CONV_1}`,
            offer_id: 1,
            offer_name: 'Test Shop',
            merchant_id: 10,
            user_id: oid(USER_A),
            conversion_status: 'pending',
            datetime_conversion: CONVERSION_AT,
            currency: 'THB',
            sale_amount: 260,
            payout: 26,
            updatedAt: 'not-a-valid-date',
          };
          await connection
            .collection(COLLECTIONS.conversions)
            .insertOne(newerInvalidDate);
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, initial, { status: 'pending' }));
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '49c-worker-superseded-cas-token-mismatch',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'superseded',
          leaseTokenStolen: true,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const newer = conversionDoc(CONV_1, {
            sale_amount: 200,
            lifecycle_transition_version: 5,
            updatedAt: new Date('2026-11-11T08:00:00.000Z'),
          });
          await connection.collection(COLLECTIONS.conversions).insertOne(newer);
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, initial, { status: 'pending' }));
          const origPrepare = scoreService.prepare.bind(scoreService);
          jest
            .spyOn(scoreService, 'prepare')
            .mockImplementationOnce(async (job) => {
              const prepared = await origPrepare(job);
              await connection
                .collection(COLLECTIONS.jobs)
                .updateOne(
                  { _id: job._id },
                  { $set: { lease_token: 'stolen-superseded' } },
                );
              return prepared;
            });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '49d-worker-superseded-version-zero',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'superseded',
          transitionVersion: 0,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const updatedAt = new Date('2026-11-11T08:00:00.000Z');
          const newer = conversionDoc(CONV_1, {
            sale_amount: 210,
            lifecycle_transition_version: 0,
            updatedAt,
          });
          await connection.collection(COLLECTIONS.conversions).insertOne(newer);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, initial, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, initial, { status: 'pending' }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '49e-worker-superseded-subsecond-updated-at',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          outcome: 'superseded',
          updatedAtMillis: 123,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          const initial = conversionDoc(CONV_1, { sale_amount: 100 });
          const updatedAt = new Date('2026-11-11T08:00:00.123Z');
          const newer = conversionDoc(CONV_1, {
            sale_amount: 220,
            lifecycle_transition_version: 4,
            updatedAt,
          });
          await connection.collection(COLLECTIONS.conversions).insertOne(newer);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, initial, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, initial, { status: 'pending' }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '50-worker-tx-lease-lost',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          txLeaseLost: true,
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection
            .collection(COLLECTIONS.users)
            .insertOne(userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, c1, { status: 'pending' }));
          const origPrepare = scoreService.prepare.bind(scoreService);
          jest
            .spyOn(scoreService, 'prepare')
            .mockImplementationOnce(async (job) => {
              const prepared = await origPrepare(job);
              await connection
                .collection(COLLECTIONS.jobs)
                .updateOne(
                  { _id: job._id },
                  { $set: { lease_token: 'stolen-before-tx' } },
                );
              return prepared;
            });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '51-worker-tx-completion-cas-lost-rolls-back',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          txCasLost: true,
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection
            .collection(COLLECTIONS.users)
            .insertOne(userDoc(USER_A));
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, c1, { status: 'pending' }));
          const origApply =
            scoreService.applyPreparedInSession.bind(scoreService);
          jest
            .spyOn(scoreService, 'applyPreparedInSession')
            .mockImplementationOnce(async (prepared, session) => {
              const res = await origApply(prepared, session);
              await connection.collection(COLLECTIONS.jobs).updateOne(
                { _id: oid(JOB_1) },
                { $set: { lease_token: 'stolen-inside-tx' } },
                {
                  session: (session &&
                  typeof session === 'object' &&
                  'kind' in session &&
                  session.kind === 'transaction-token'
                    ? mongoSessionOf(session)
                    : session) as mongoose.mongo.ClientSession,
                },
              );
              return res;
            });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '52-worker-quarantined-missing-quest',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          quarantined: 'quest_not_found',
        }),
        prepare: async () => {
          await clearAll();
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, c1, { status: 'pending' }),
          ]);
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '53-worker-quarantined-safe-code-normalized',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          quarantined: 'normalized_code',
        }),
        prepare: async () => {
          await clearAll();
          const c1 = conversionDoc(CONV_1);
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, c1, { status: 'pending' }));
          jest
            .spyOn(scoreService, 'prepare')
            .mockRejectedValueOnce(
              new QuestProvisionalScoreQuarantineError(
                '  BAD Code!! With Spaces  ',
              ),
            );
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '53b-worker-quarantined-empty-and-overlong-safe-code',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          quarantined: 'empty_and_overlong',
        }),
        prepare: async () => {
          await clearAll();
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'pending',
              createdAt: new Date('2026-11-10T01:00:00.000Z'),
            }),
            jobDoc(JOB_2, Q_LIVE, c1, {
              status: 'pending',
              job_key: 'overlong-quarantine-job',
              createdAt: new Date('2026-11-10T02:00:00.000Z'),
            }),
          ]);
          jest
            .spyOn(scoreService, 'prepare')
            .mockRejectedValueOnce(
              new QuestProvisionalScoreQuarantineError('   '),
            )
            .mockRejectedValueOnce(
              new QuestProvisionalScoreQuarantineError('q'.repeat(200)),
            );
        },
        run: () =>
          caught(async () => {
            const first = await worker.drainOne(RECORDED_AT);
            const second = await worker.drainOne(RECORDED_AT);
            return { first, second };
          }),
      },
      {
        name: '53c-worker-quarantine-lease-lost',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          quarantined: 'quest_not_found',
          leaseTakenOver: 'taken-over-by-other-worker',
        }),
        prepare: async () => {
          await clearAll();
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection.collection(COLLECTIONS.jobs).insertOne(
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'retryable',
              attempts: 1,
              available_at: RECORDED_AT,
              last_error_code: 'internal_processing_error',
            }),
          );
          jest
            .spyOn(scoreService, 'prepare')
            .mockImplementationOnce(async (job) => {
              await connection
                .collection(COLLECTIONS.jobs)
                .updateOne(
                  { _id: job._id },
                  { $set: { lease_token: 'taken-over-by-other-worker' } },
                );
              throw new QuestProvisionalScoreQuarantineError('quest_not_found');
            });
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '54-worker-retryable-backoff-on-error',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          retryableError: true,
        }),
        prepare: async () => {
          await clearAll();
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'leased',
              available_at: WINDOW_START,
              lease_token: 'other-leased',
              lease_expires_at: LEASE_FUTURE,
            }),
            jobDoc(JOB_2, Q_LIVE, c1, { status: 'pending', attempts: 2 }),
          ]);
          jest
            .spyOn(scoreService, 'prepare')
            .mockRejectedValueOnce(new Error('transient store failure'));
        },
        run: () => caught(() => worker.drainOne(RECORDED_AT)),
      },
      {
        name: '54b-worker-retryable-backoff-bounds',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          retryableBounds: true,
        }),
        prepare: async () => {
          await clearAll();
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.jobs).insertMany([
            jobDoc(JOB_1, Q_LIVE, c1, {
              status: 'pending',
              attempts: -1,
              createdAt: new Date('2026-11-10T01:00:00.000Z'),
            }),
            jobDoc(JOB_2, Q_LIVE, c1, {
              status: 'pending',
              job_key: 'max-backoff-job',
              attempts: 9,
              createdAt: new Date('2026-11-10T02:00:00.000Z'),
            }),
          ]);
          jest
            .spyOn(scoreService, 'prepare')
            .mockRejectedValueOnce(new Error('first retry bounds'))
            .mockRejectedValueOnce(new Error('capped retry bounds'));
        },
        run: () =>
          caught(async () => {
            const floor = await worker.drainOne(RECORDED_AT);
            const cap = await worker.drainOne(RECORDED_AT);
            return { floor, cap };
          }),
      },
      {
        name: '55-worker-scheduled-drain-batch-cap-20',
        call: call('QuestProvisionalScoreWorker', 'scheduledDrain', {
          queuedJobs: 21,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection
            .collection(COLLECTIONS.states)
            .insertOne(stateDoc(Q_LIVE, CONV_1, c1));
          const jobs = Array.from({ length: 21 }, (_, idx) => {
            const n = idx + 1;
            return jobDoc(hex24(n, '64036000'), Q_LIVE, c1, {
              job_key: `cap-job-${n}`,
              status: 'pending',
              createdAt: new Date(CONVERSION_AT.getTime() + n * 1_000),
            });
          });
          await connection.collection(COLLECTIONS.jobs).insertMany(jobs);
        },
        run: () => caught(() => worker.scheduledDrain()),
      },
      {
        name: '56-worker-scheduled-drain-breaks-when-empty',
        call: call('QuestProvisionalScoreWorker', 'scheduledDrain', {
          queuedJobs: 1,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection
            .collection(COLLECTIONS.states)
            .insertOne(stateDoc(Q_LIVE, CONV_1, c1));
          await connection.collection(COLLECTIONS.jobs).insertOne(
            jobDoc(JOB_1, Q_LIVE, c1, {
              job_key: 'single-drain-job',
              status: 'pending',
            }),
          );
        },
        run: () => caught(() => worker.scheduledDrain()),
      },
      {
        name: '57-worker-claim-store-down',
        call: call('QuestProvisionalScoreWorker', 'drainOne', {
          storeDown: 'claim',
        }),
        prepare: async () => {
          await clearAll();
          const c1 = conversionDoc(CONV_1);
          await connection.collection(COLLECTIONS.conversions).insertOne(c1);
          await connection
            .collection(COLLECTIONS.jobs)
            .insertOne(jobDoc(JOB_1, Q_LIVE, c1, { status: 'pending' }));
        },
        run: () =>
          caught(async () => {
            await connection.db!.command({
              collMod: COLLECTIONS.jobs,
              validator: {
                $jsonSchema: {
                  bsonType: 'object',
                  properties: { status: { enum: ['__store_down__'] } },
                },
              },
              validationLevel: 'strict',
              validationAction: 'error',
            });
            try {
              return await worker.drainOne(RECORDED_AT);
            } finally {
              await connection.db!.command({
                collMod: COLLECTIONS.jobs,
                validator: {},
                validationLevel: 'off',
              });
            }
          }),
      },
    ];

    it.each(steps)('$name', (step) =>
      replay(step.name, step.call, step.run, step.prepare),
    );
  },
);
