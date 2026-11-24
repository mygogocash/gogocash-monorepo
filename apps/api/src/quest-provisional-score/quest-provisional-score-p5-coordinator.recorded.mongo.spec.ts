import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoLeaseAdapter } from 'src/data-access/lease.mongo.adapter';
import type { LeasePort } from 'src/data-access/lease.port';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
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
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';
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

const UUID_KEY = '__questScoreP5CoordinatorUuid';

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
const LEASE_PAST = new Date('2020-01-01T00:00:00.000Z');

const GAP_SCAN_LEASE_KEY = 'quest-provisional-score:gap-scan:v1';

const Q_LIVE = '640300000000000000000001';
const Q_SHADOW = '640300000000000000000002';
const Q_FROZEN = '640300000000000000000003';
const Q_WRONG_POLICY = '640300000000000000000004';
const Q_NOT_ALLOWLISTED = '640300000000000000000005';
const Q_GRACE_AT_OBS = '640300000000000000000006';
const Q_WIN_END_AT_CONV = '640300000000000000000007';
const Q_WIN_START_AFTER = '640300000000000000000008';
const Q_HEX_MIXED = '6403000000000000000000ab';

const USER_A = '640300000000000000000101';

const CONV_1 = '640300000000000000000201';
const CONV_2 = '640300000000000000000202';
const CONV_3 = '640300000000000000000203';
const CONV_4 = '640300000000000000000204';
const CONV_5 = '640300000000000000000205';

const COLLECTIONS = {
  quests: 'quests',
  conversions: 'conversions',
  states: 'quest_conversion_score_states',
  jobs: 'quest_provisional_score_jobs',
  leases: 'quest_provisional_score_leases',
  conversionsDown: 'conversions_p5_down',
  questsDown: 'quests_p5_down',
  statesDown: 'quest_conversion_score_states_p5_down',
  jobsDown: 'quest_provisional_score_jobs_p5_down',
} as const;

const TRACKED_ENV_KEYS = [
  'QUEST_PROVISIONAL_SCORE_MODE',
  'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
  'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
] as const;

const SEEDED_LEASE_DATES = new Set([
  RECORDED_AT.toISOString(),
  LEASE_FUTURE.toISOString(),
  LEASE_PAST.toISOString(),
]);

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/quest-provisional-score-p5-coordinator',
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

function sha256Hex(preimage: Record<string, unknown>): string {
  return createHash('sha256')
    .update(JSON.stringify(sortKeysRecursively(preimage)))
    .digest('hex');
}

/**
 * Checks each 64-hex `job_key` and `event_key` against a hand-sorted preimage
 * spelled out in this function and hashed independently with `createHash('sha256')`.
 * It does not call `stableScorePayloadHash` or `questScoreTransitionEventKey`: a
 * key-only change inside either function must fail here. An object that carries
 * the key without those fields (a find filter) is still replaced with a stand-in.
 * Stand-ins (`job-key-0001`, `event-key-0001`) keep the recorded JSON free of
 * high-entropy digests, and `.gitleaks.toml` stays unchanged.
 */
function createSha256KeyMasker(): {
  reset: () => void;
  expectZeroTransitionVersion: (conversionId: string) => void;
  scrub: (value: unknown) => unknown;
} {
  const jobKeys = new Map<string, string>();
  const eventKeys = new Map<string, string>();
  const zeroVersionConversions = new Set<string>();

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
            const expectedTransitionVersion =
              obj.source_transition_version !== undefined
                ? obj.source_transition_version
                : zeroVersionConversions.has(conversionId)
                  ? 0
                  : null;
            expect(val).toBe(
              sha256Hex({
                conversion_id: conversionId,
                quest_id: questId,
                source_authoritative: obj.source_authoritative === true,
                source_payload_hash: obj.source_payload_hash,
                source_transition_version: expectedTransitionVersion,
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
              sha256Hex({
                conversion_id: conversionId,
                delta: obj.delta,
                epoch: obj.epoch,
                quest_id: questId,
                ...(typeof replay_generation === 'number' &&
                replay_generation > 0
                  ? { replay_generation }
                  : {}),
                source_payload_hash: obj.source_payload_hash,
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
      zeroVersionConversions.clear();
    },
    expectZeroTransitionVersion: (conversionId: string) => {
      zeroVersionConversions.add(conversionId);
    },
    scrub,
  };
}

describeLocalMongo(
  '#6403 Part 5b2: QuestProvisionalScoreCoordinator recorded suite',
  () => {
    jest.setTimeout(180_000);

    let connection: Connection;
    let databaseName = '';

    let questModel: Model<Quest>;
    let conversionModel: Model<Conversion>;
    let stateModel: Model<QuestConversionScoreState>;
    let jobModel: Model<QuestProvisionalScoreJob>;
    let leaseModel: Model<QuestProvisionalScoreLease>;

    let leases: MongoLeaseAdapter;
    let coordinator: QuestProvisionalScoreCoordinator;

    let conversionDownModel: Model<Conversion>;
    let questDownModel: Model<Quest>;
    let stateDownModel: Model<QuestConversionScoreState>;
    let jobDownModel: Model<QuestProvisionalScoreJob>;

    const savedEnv = new Map<string, string | undefined>();
    const conn = () => connection;

    const mask = (text: string): string =>
      databaseName ? text.split(databaseName).join('db') : text;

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
              const createdVal = row.createdAt as
                { $date?: string } | undefined;
              const expiresVal = row.expires_at as
                { $date?: string } | undefined;
              const createdMs =
                createdVal && typeof createdVal.$date === 'string'
                  ? Date.parse(createdVal.$date)
                  : Number.NaN;
              const expiresMs =
                expiresVal && typeof expiresVal.$date === 'string'
                  ? Date.parse(expiresVal.$date)
                  : Number.NaN;
              const freshCreated =
                typeof createdVal?.$date === 'string' &&
                !SEEDED_LEASE_DATES.has(createdVal.$date);
              const freshExpires =
                typeof expiresVal?.$date === 'string' &&
                !SEEDED_LEASE_DATES.has(expiresVal.$date);
              if (freshCreated) {
                row.createdAt = { $fresh: true };
              }
              if (freshExpires) {
                row.expires_at =
                  freshCreated &&
                  Number.isFinite(createdMs) &&
                  Number.isFinite(expiresMs)
                    ? {
                        $fresh: true,
                        released: expiresMs - createdMs < 55_000,
                      }
                    : { $fresh: true };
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
        commands: commandLog(),
      },
    });

    beforeAll(async () => {
      for (const key of TRACKED_ENV_KEYS) {
        savedEnv.set(key, process.env[key]);
      }
      freezeClock(RECORDED_AT);
      const database = `recorded_qps_p5b2_${process.pid}_${Date.now()}`;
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
      stateModel = connection.model(
        QuestConversionScoreState.name,
        QuestConversionScoreStateSchema,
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
        stateModel,
        jobModel,
        leaseModel,
      ]) {
        await model.createCollection();
        await model.createIndexes();
      }

      await createFailingView(
        connection,
        COLLECTIONS.conversions,
        COLLECTIONS.conversionsDown,
      );
      await createFailingView(
        connection,
        COLLECTIONS.quests,
        COLLECTIONS.questsDown,
      );
      await createFailingView(
        connection,
        COLLECTIONS.states,
        COLLECTIONS.statesDown,
      );
      await createFailingView(
        connection,
        COLLECTIONS.jobs,
        COLLECTIONS.jobsDown,
      );

      conversionDownModel = connection.model(
        'ConversionP5Down',
        ConversionSchema,
        COLLECTIONS.conversionsDown,
      );
      questDownModel = connection.model(
        'QuestP5Down',
        QuestSchema,
        COLLECTIONS.questsDown,
      );
      stateDownModel = connection.model(
        'StateP5Down',
        QuestConversionScoreStateSchema,
        COLLECTIONS.statesDown,
      );
      jobDownModel = connection.model(
        'JobP5Down',
        QuestProvisionalScoreJobSchema,
        COLLECTIONS.jobsDown,
      );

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
    });

    beforeEach(() => {
      jest.restoreAllMocks();
      freezeClock(RECORDED_AT);
      resetUuids();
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
        connection.collection(COLLECTIONS.states).deleteMany({}),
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
      // --- Group A: enqueuePersistedConversion ---
      {
        name: '01-epc-mode-off',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueuePersistedConversion',
          {
            mode: 'off',
          },
        ),
        prepare: async () => {
          await clearAll();
          setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
          await seedActiveQuests();
          await connection
            .collection(COLLECTIONS.conversions)
            .insertOne(conversionDoc(CONV_1));
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: `prov-${CONV_1}`,
            }),
          ),
      },
      {
        name: '01b-epc-mode-off-malformed-incoming',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueuePersistedConversion',
          {
            mode: 'off',
            malformedIncoming: true,
          },
        ),
        prepare: async () => {
          await clearAll();
          setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
        },
        run: () => caught(() => coordinator.enqueuePersistedConversion({})),
      },
      {
        name: '02-epc-missing-conversion',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueuePersistedConversion',
          {
            missing: true,
          },
        ),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'impact',
              provider_account: 'acct-1',
              provider_conversion_id: 'does-not-exist',
            }),
          ),
      },
      {
        name: '03-epc-canonical-address-match',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueuePersistedConversion',
          {
            branch: 'canonical_address',
          },
        ),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection.collection(COLLECTIONS.conversions).insertMany([
            conversionDoc(CONV_1, {
              source: 'involve',
              provider_account: 'acct-1',
              provider_conversion_id: 'imp-100',
              conversion_id: 1001,
            }),
            conversionDoc(CONV_2, {
              source: 'impact',
              provider_account: 'acct-2',
              provider_conversion_id: 'imp-100',
              conversion_id: 1002,
            }),
            conversionDoc(CONV_3, {
              source: 'impact',
              provider_account: 'acct-1',
              provider_conversion_id: 'imp-999',
              conversion_id: 1003,
            }),
            conversionDoc(CONV_4, {
              source: 'impact',
              provider_account: 'acct-1',
              provider_conversion_id: 'imp-100',
              conversion_id: 1004,
              updatedAt: new Date('2026-11-12T05:00:00.000Z'),
            }),
          ]);
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'impact',
              provider_account: 'acct-1',
              provider_conversion_id: 'imp-100',
            }),
          ),
      },
      {
        name: '04-epc-legacy-involve-source-match',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueuePersistedConversion',
          {
            branch: 'legacy_source_involve',
          },
        ),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection.collection(COLLECTIONS.conversions).insertMany([
            conversionDoc(CONV_1, {
              conversion_id: 7002,
              source: 'impact',
              provider_account: 'default',
              provider_conversion_id: 'other-impact',
            }),
            conversionDoc(CONV_2, {
              conversion_id: 7003,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'other-involve',
            }),
            conversionDoc(CONV_3, {
              conversion_id: 7002,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'stored-different',
            }),
          ]);
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion(
              {
                source: 'involve',
                provider_account: 'acct-x',
                provider_conversion_id: '7002',
              },
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '05-epc-legacy-missing-source-match',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueuePersistedConversion',
          {
            branch: 'legacy_source_missing',
          },
        ),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection.collection(COLLECTIONS.conversions).insertMany([
            conversionDoc(CONV_1, {
              conversion_id: 7004,
              source: 'impact',
              provider_account: 'default',
              provider_conversion_id: 'decoy-impact',
            }),
            {
              _id: oid(CONV_2),
              conversion_id: 7004,
              provider_account: 'default',
              provider_conversion_id: 'raw-legacy',
              offer_id: 1,
              offer_name: 'Legacy Shop',
              merchant_id: 10,
              user_id: oid(USER_A),
              conversion_status: 'pending',
              datetime_conversion: CONVERSION_AT,
              currency: 'THB',
              sale_amount: 120,
              payout: 12,
              createdAt: CONVERSION_AT,
            },
          ]);
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'involve',
              conversion_id: 7004,
            }),
          ),
      },
      {
        name: '06-epc-non-involve-skips-legacy-branch',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueuePersistedConversion',
          {
            branch: 'non_involve_no_legacy_match',
          },
        ),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection.collection(COLLECTIONS.conversions).insertOne(
            conversionDoc(CONV_1, {
              conversion_id: 7005,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'different-id',
            }),
          );
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'impact',
              provider_conversion_id: '7005',
            }),
          ),
      },
      {
        name: '07-epc-non-numeric-involve-skips-legacy-branch',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueuePersistedConversion',
          {
            branch: 'non_numeric_involve_no_legacy_match',
          },
        ),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection.collection(COLLECTIONS.conversions).insertOne(
            conversionDoc(CONV_1, {
              conversion_id: 7005,
              source: 'involve',
              provider_account: 'default',
              provider_conversion_id: 'different-id',
            }),
          );
        },
        run: () =>
          caught(() =>
            coordinator.enqueuePersistedConversion({
              source: 'involve',
              provider_conversion_id: 'inv-alpha',
            }),
          ),
      },
      {
        name: '08-epc-store-error',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueuePersistedConversion',
          {
            storeDown: true,
          },
        ),
        prepare: async () => {
          await clearAll();
        },
        run: () => {
          const downCoordinator = new QuestProvisionalScoreCoordinator(
            conversionDownModel as never,
            questModel as never,
            jobModel as never,
            leaseModel as never,
            stateModel as never,
            leases as LeasePort,
          );
          return caught(() =>
            downCoordinator.enqueuePersistedConversion({
              source: 'involve',
              conversion_id: 7005,
            }),
          );
        },
      },

      // --- Group B: enqueueConversionDocument ---
      {
        name: '09-ecd-mode-off',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            mode: 'off',
          },
        ),
        prepare: async () => {
          await clearAll();
          setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
          await seedActiveQuests();
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '10-ecd-invalid-conversion-id',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            invalidId: true,
          },
        ),
        prepare: async () => {
          await clearAll();
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              { ...conversionDoc(CONV_1), _id: 'not-an-oid' },
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '11-ecd-invalid-observed-at',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            invalidObservedAt: true,
          },
        ),
        prepare: async () => {
          await clearAll();
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              new Date(Number.NaN),
            ),
          ),
      },
      {
        name: '12-ecd-empty-allowlist',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            emptyAllowlist: true,
          },
        ),
        prepare: async () => {
          await clearAll();
          setEnvKey('QUEST_PROVISIONAL_SCORE_QUEST_IDS', '');
          await seedActiveQuests();
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '12b-ecd-allowlist-filters-non-hex24',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            mixedAllowlist: true,
          },
        ),
        prepare: async () => {
          await clearAll();
          setEnvKey(
            'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
            `not-a-hex-id, 123456, ${Q_HEX_MIXED.toUpperCase()}, bad_gggggggggggggggggggg`,
          );
          await seedActiveQuests();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_HEX_MIXED));
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '13-ecd-missing-date-no-existing-state',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            missingDate: true,
            existingState: false,
          },
        ),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1, { datetime_conversion: undefined });
          await connection.collection(COLLECTIONS.states).insertMany([
            stateDoc(Q_NOT_ALLOWLISTED, CONV_1, c1, {
              _id: oid(hex24(1, '64039100')),
            }),
            stateDoc(Q_LIVE, CONV_2, conversionDoc(CONV_2), {
              _id: oid(hex24(2, '64039100')),
            }),
          ]);
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1, { datetime_conversion: undefined }),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '14-ecd-missing-date-with-existing-state',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            missingDate: true,
            existingState: true,
          },
        ),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          const c1 = conversionDoc(CONV_1, { datetime_conversion: undefined });
          await connection.collection(COLLECTIONS.states).insertMany([
            stateDoc(Q_NOT_ALLOWLISTED, CONV_1, c1, {
              _id: oid(hex24(1, '64039200')),
            }),
            stateDoc(Q_LIVE, CONV_2, conversionDoc(CONV_2), {
              _id: oid(hex24(2, '64039200')),
            }),
            stateDoc(Q_LIVE, CONV_1, c1, {
              _id: oid(hex24(3, '64039200')),
            }),
          ]);
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1, { datetime_conversion: undefined }),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '15-ecd-quest-predicates-and-decoys',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            decoys: true,
          },
        ),
        prepare: async () => {
          await clearAll();
          setEnvKey(
            'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
            [
              Q_LIVE,
              Q_SHADOW,
              Q_FROZEN,
              Q_WRONG_POLICY,
              Q_GRACE_AT_OBS,
              Q_WIN_END_AT_CONV,
              Q_WIN_START_AFTER,
            ].join(','),
          );
          await connection.collection(COLLECTIONS.quests).insertMany([
            questDoc(Q_NOT_ALLOWLISTED),
            questDoc(Q_WRONG_POLICY, {
              provisional_scoring: { policy: 'legacy_v0', state: 'live' },
            }),
            questDoc(Q_FROZEN),
            questDoc(Q_GRACE_AT_OBS, {
              provisional_scoring: { arrival_grace_end_at: RECORDED_AT },
            }),
            questDoc(Q_WIN_END_AT_CONV, {
              provisional_scoring: { window_end_exclusive_at: CONVERSION_AT },
            }),
            questDoc(Q_WIN_START_AFTER, {
              provisional_scoring: {
                window_start_at: new Date(CONVERSION_AT.getTime() + 1),
              },
            }),
            questDoc(Q_LIVE),
            questDoc(Q_SHADOW),
          ]);
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '15b-ecd-no-matching-quest-returns-zero',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            noMatchingQuest: true,
          },
        ),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_FROZEN));
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '16-ecd-window-boundaries-included',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            boundaries: 'start_and_end_minus_1ms',
          },
        ),
        prepare: async () => {
          await clearAll();
          await connection.collection(COLLECTIONS.quests).insertMany([
            questDoc(Q_LIVE, {
              provisional_scoring: {
                window_start_at: CONVERSION_AT,
                window_end_exclusive_at: new Date(CONVERSION_AT.getTime() + 1),
                arrival_grace_end_at: new Date(RECORDED_AT.getTime() + 1),
              },
            }),
            questDoc(Q_SHADOW, {
              provisional_scoring: {
                state: 'shadow',
                window_end_exclusive_at: CONVERSION_AT,
                arrival_grace_end_at: new Date(RECORDED_AT.getTime() + 1),
              },
            }),
          ]);
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1, { datetime_conversion: CONVERSION_AT }),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '17-ecd-out-of-window-with-existing-state',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            outOfWindowExistingState: true,
          },
        ),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          const outOfWindowConv = conversionDoc(CONV_1, {
            datetime_conversion: new Date(WINDOW_START.getTime() - 1_000),
          });
          await connection
            .collection(COLLECTIONS.states)
            .insertOne(stateDoc(Q_SHADOW, CONV_1, outOfWindowConv));
        },
        run: () =>
          caught(() =>
            coordinator.enqueueConversionDocument(
              conversionDoc(CONV_1, {
                datetime_conversion: new Date(WINDOW_START.getTime() - 1_000),
              }),
              RECORDED_AT,
            ),
          ),
      },
      {
        name: '18-ecd-idempotent-bulkwrite-and-transition-version',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            idempotent: true,
            transitionVersion: 3,
          },
        ),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
        },
        run: () =>
          caught(async () => {
            keyMasker.expectZeroTransitionVersion(CONV_2);
            const conv = conversionDoc(CONV_1);
            const first = await coordinator.enqueueConversionDocument(
              conv,
              RECORDED_AT,
              { authoritative: true, transitionVersion: 3 },
            );
            const second = await coordinator.enqueueConversionDocument(
              conv,
              RECORDED_AT,
              { authoritative: true, transitionVersion: 3 },
            );
            const third = await coordinator.enqueueConversionDocument(
              conversionDoc(CONV_2),
              RECORDED_AT,
              { authoritative: false, transitionVersion: 0 },
            );
            return { first, second, third };
          }),
      },
      {
        name: '18b-ecd-source-payload-hash-variants',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            sourceHashVariants: true,
          },
        ),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
        },
        run: () =>
          caught(async () => {
            const flagsAndNonFinite =
              await coordinator.enqueueConversionDocument(
                conversionDoc(CONV_1, {
                  currency: 'thb',
                  flagged: true,
                  quest_synthetic_reward: true,
                  sale_amount: Number.NaN,
                  payout: Number.NaN,
                  merchant_id: Number.NaN,
                }),
                RECORDED_AT,
              );
            const invalidAddress = await coordinator.enqueueConversionDocument(
              conversionDoc(CONV_2, {
                source: '',
                provider_account: '',
                provider_conversion_id: '',
              }),
              RECORDED_AT,
            );
            return { flagsAndNonFinite, invalidAddress };
          }),
      },
      {
        name: '18c-ecd-reenqueue-completed-job-later-observed-at',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            reenqueueCompletedLaterObservedAt: true,
          },
        ),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
        },
        run: () =>
          caught(async () => {
            const earlierAt = new Date('2026-11-15T04:00:00.000Z');
            const conv = conversionDoc(CONV_1);
            const first = await coordinator.enqueueConversionDocument(
              conv,
              earlierAt,
            );
            await connection.collection(COLLECTIONS.jobs).updateOne(
              { conversion_id: oid(CONV_1) },
              {
                $set: {
                  status: 'completed',
                  attempts: 1,
                  completed_at: new Date('2026-11-15T04:15:00.000Z'),
                },
              },
            );
            const second = await coordinator.enqueueConversionDocument(
              conv,
              RECORDED_AT,
            );
            return { first, second };
          }),
      },
      {
        name: '19-ecd-state-distinct-error',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            failingModel: 'state',
          },
        ),
        prepare: async () => {
          await clearAll();
        },
        run: () => {
          const down = new QuestProvisionalScoreCoordinator(
            conversionModel as never,
            questModel as never,
            jobModel as never,
            leaseModel as never,
            stateDownModel as never,
            leases as LeasePort,
          );
          return caught(() =>
            down.enqueueConversionDocument(conversionDoc(CONV_1), RECORDED_AT),
          );
        },
      },
      {
        name: '20-ecd-quest-find-error',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            failingModel: 'quest',
          },
        ),
        prepare: async () => {
          await clearAll();
        },
        run: () => {
          const down = new QuestProvisionalScoreCoordinator(
            conversionModel as never,
            questDownModel as never,
            jobModel as never,
            leaseModel as never,
            stateModel as never,
            leases as LeasePort,
          );
          return caught(() =>
            down.enqueueConversionDocument(conversionDoc(CONV_1), RECORDED_AT),
          );
        },
      },
      {
        name: '21-ecd-job-bulkwrite-error',
        call: call(
          'QuestProvisionalScoreCoordinator',
          'enqueueConversionDocument',
          {
            failingModel: 'job',
          },
        ),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
        },
        run: () => {
          const down = new QuestProvisionalScoreCoordinator(
            conversionModel as never,
            questModel as never,
            jobDownModel as never,
            leaseModel as never,
            stateModel as never,
            leases as LeasePort,
          );
          return caught(() =>
            down.enqueueConversionDocument(conversionDoc(CONV_1), RECORDED_AT),
          );
        },
      },

      // --- Group C: scheduledGapScan ---
      {
        name: '22-scan-mode-off',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          mode: 'off',
        }),
        prepare: async () => {
          await clearAll();
          setEnvKey('QUEST_PROVISIONAL_SCORE_MODE', 'off');
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '23-scan-consumer-disabled',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          consumerEnabled: 'false',
        }),
        prepare: async () => {
          await clearAll();
          setEnvKey('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', 'false');
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '24-scan-lease-held',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          leaseHeld: true,
        }),
        prepare: async () => {
          await clearAll();
          await connection.collection(COLLECTIONS.leases).insertOne({
            _id: oid(hex24(1, '64038000')),
            lease_key: GAP_SCAN_LEASE_KEY,
            owner_token: 'other-holder',
            expires_at: LEASE_FUTURE,
          });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '25-scan-held-lease-row-missing',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          heldRowMissing: true,
        }),
        prepare: async () => {
          await clearAll();
          const origAcquire = leases.acquire.bind(leases);
          jest
            .spyOn(leases, 'acquire')
            .mockImplementationOnce(async (key, ttlMs) => {
              const lease = await origAcquire(key, ttlMs);
              if (lease) {
                await connection
                  .collection(COLLECTIONS.leases)
                  .updateOne(
                    { lease_key: key },
                    { $set: { owner_token: 'vanished' } },
                  );
              }
              return lease;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '25b-scan-held-lease-read-error',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          heldLeaseReadError: true,
        }),
        prepare: async () => {
          await clearAll();
          const origAcquire = leases.acquire.bind(leases);
          jest
            .spyOn(leases, 'acquire')
            .mockImplementationOnce(async (key, ttlMs) => {
              const lease = await origAcquire(key, ttlMs);
              jest
                .spyOn(leaseModel, 'findOne')
                .mockRejectedValueOnce(new Error('lease read failed'));
              return lease;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '26-scan-empty-overlap-resets-cursor',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          emptyOverlap: true,
        }),
        prepare: async () => {
          await clearAll();
          const prevAt = new Date('2026-11-15T04:50:00.000Z');
          await connection.collection(COLLECTIONS.leases).insertMany([
            {
              _id: oid(hex24(1, '64038100')),
              lease_key: 'other:lease',
              owner_token: 'other',
              expires_at: LEASE_FUTURE,
            },
            {
              _id: oid(hex24(2, '64038100')),
              lease_key: GAP_SCAN_LEASE_KEY,
              owner_token: 'expired-holder',
              expires_at: LEASE_PAST,
              last_completed_at: prevAt,
              last_completed_id: oid(CONV_1),
              last_error_code: 'conversion_gap_scan_failed',
            },
          ]);
          await connection.collection(COLLECTIONS.conversions).insertMany([
            conversionDoc(CONV_1, { updatedAt: prevAt }),
            conversionDoc(CONV_2, {
              updatedAt: new Date(RECORDED_AT.getTime() + 1),
            }),
          ]);
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '27-scan-cursor-resume-and-sort-order',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          cursorResume: true,
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          const from = new Date('2026-11-15T04:55:00.000Z');
          const cursorId = CONV_3;
          await connection.collection(COLLECTIONS.leases).insertOne({
            _id: oid(hex24(1, '64038200')),
            lease_key: GAP_SCAN_LEASE_KEY,
            owner_token: 'expired-holder',
            expires_at: LEASE_PAST,
            last_completed_at: from,
            last_completed_id: oid(cursorId),
          });
          // Insert out of { updatedAt: 1, _id: 1 } order to pin sort and $or branches.
          await connection.collection(COLLECTIONS.conversions).insertMany([
            conversionDoc(CONV_2, {
              conversion_id: 8002,
              updatedAt: from,
            }),
            conversionDoc(CONV_3, {
              conversion_id: 8003,
              updatedAt: from,
            }),
            conversionDoc(CONV_5, {
              conversion_id: 8005,
              updatedAt: new Date(RECORDED_AT.getTime() + 1),
            }),
            conversionDoc(CONV_1, {
              conversion_id: 8001,
              updatedAt: RECORDED_AT,
              lifecycle_transition_version: 7,
            }),
            conversionDoc(CONV_4, {
              conversion_id: 8004,
              updatedAt: from,
            }),
          ]);
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '28-scan-full-page-500-checkpoints-cursor',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          fullPage: 500,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          const from = new Date('2026-11-15T04:00:00.000Z');
          const row499At = new Date('2026-11-15T04:10:00.000Z');
          const row500At = RECORDED_AT;
          const row501At = RECORDED_AT;
          await connection.collection(COLLECTIONS.leases).insertOne({
            _id: oid(hex24(1, '64038300')),
            lease_key: GAP_SCAN_LEASE_KEY,
            owner_token: 'expired-holder',
            expires_at: LEASE_PAST,
            last_completed_at: from,
          });
          const batch: Record<string, unknown>[] = [];
          // Decoys outside the no-cursor window { updatedAt: { $gt: from, $lte: now } }.
          batch.push(
            conversionDoc(hex24(901, '64037000'), {
              conversion_id: 50901,
              datetime_conversion: CONVERSION_AT,
              updatedAt: from,
            }),
          );
          batch.push(
            conversionDoc(hex24(902, '64037000'), {
              conversion_id: 50902,
              datetime_conversion: CONVERSION_AT,
              updatedAt: new Date(RECORDED_AT.getTime() + 1),
            }),
          );
          // Put row 500 FIRST in insertion order (after row 501) so sort order decides highWaterId.
          batch.push(
            conversionDoc(hex24(501, '64037000'), {
              conversion_id: 50501,
              datetime_conversion: CONVERSION_AT,
              updatedAt: row501At,
            }),
          );
          batch.push(
            conversionDoc(hex24(500, '64037000'), {
              conversion_id: 50500,
              datetime_conversion: CONVERSION_AT,
              updatedAt: row500At,
              lifecycle_transition_version: 12,
            }),
          );
          for (let i = 1; i <= 499; i += 1) {
            batch.push(
              conversionDoc(hex24(i, '64037000'), {
                conversion_id: 50000 + i,
                datetime_conversion: undefined,
                updatedAt: row499At,
              }),
            );
          }
          await connection
            .collection(COLLECTIONS.conversions)
            .insertMany(batch);
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '28b-scan-full-page-sort-updated-at-before-id',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          fullPageSortUpdatedAtFirst: true,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          const from = new Date('2026-11-15T04:00:00.000Z');
          await connection.collection(COLLECTIONS.leases).insertOne({
            _id: oid(hex24(1, '64038400')),
            lease_key: GAP_SCAN_LEASE_KEY,
            owner_token: 'expired-holder',
            expires_at: LEASE_PAST,
            last_completed_at: from,
          });
          const batch: Record<string, unknown>[] = [];
          // Lowest _id has newest updatedAt so dropping updatedAt from sort pulls it into the page.
          batch.push(
            conversionDoc(hex24(1, '64037100'), {
              conversion_id: 51001,
              datetime_conversion: CONVERSION_AT,
              updatedAt: RECORDED_AT,
            }),
          );
          for (let i = 2; i <= 500; i += 1) {
            batch.push(
              conversionDoc(hex24(i, '64037100'), {
                conversion_id: 51000 + i,
                datetime_conversion: undefined,
                updatedAt: new Date('2026-11-15T04:10:00.000Z'),
              }),
            );
          }
          batch.push(
            conversionDoc(hex24(501, '64037100'), {
              conversion_id: 51501,
              datetime_conversion: undefined,
              updatedAt: new Date('2026-11-15T04:20:00.000Z'),
            }),
          );
          await connection
            .collection(COLLECTIONS.conversions)
            .insertMany(batch);
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '28c-scan-no-cursor-excludes-future-updated-at',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          noCursorExcludesFuture: true,
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection.collection(COLLECTIONS.conversions).insertMany([
            conversionDoc(CONV_1, {
              conversion_id: 8051,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
            }),
            conversionDoc(CONV_2, {
              conversion_id: 8052,
              updatedAt: new Date(RECORDED_AT.getTime() + 1),
            }),
          ]);
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '29-scan-error-stamps-error-code-and-releases',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          scanError: true,
        }),
        prepare: async () => {
          await clearAll();
        },
        run: () => {
          const down = new QuestProvisionalScoreCoordinator(
            conversionDownModel as never,
            questModel as never,
            jobModel as never,
            leaseModel as never,
            stateModel as never,
            leases as LeasePort,
          );
          return caught(() => down.scheduledGapScan());
        },
      },
      {
        name: '29b-scan-error-stamp-failure-replaces-error',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          errorStampFailure: true,
        }),
        prepare: async () => {
          await clearAll();
          jest
            .spyOn(leaseModel, 'updateOne')
            .mockRejectedValueOnce(new Error('lease error stamp failed'));
        },
        run: () => {
          const down = new QuestProvisionalScoreCoordinator(
            conversionDownModel as never,
            questModel as never,
            jobModel as never,
            leaseModel as never,
            stateModel as never,
            leases as LeasePort,
          );
          return caught(() => down.scheduledGapScan());
        },
      },
      {
        name: '30-scan-heartbeat-lost-fails-closed',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          heartbeatLost: true,
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection.collection(COLLECTIONS.conversions).insertMany([
            conversionDoc(CONV_1, {
              conversion_id: 8101,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
            }),
            conversionDoc(CONV_2, {
              conversion_id: 8102,
              updatedAt: new Date('2026-11-15T04:59:10.000Z'),
            }),
          ]);
          let capturedHeartbeat: (() => void) | undefined;
          jest.spyOn(globalThis, 'setInterval').mockImplementation(((
            cb: () => void,
          ) => {
            capturedHeartbeat = cb;
            return { unref: () => undefined } as unknown as ReturnType<
              typeof setInterval
            >;
          }) as typeof setInterval);
          jest
            .spyOn(globalThis, 'clearInterval')
            .mockImplementation(() => undefined);
          jest.spyOn(leases, 'renew').mockResolvedValueOnce(false);
          const origEnqueue =
            coordinator.enqueueConversionDocument.bind(coordinator);
          jest
            .spyOn(coordinator, 'enqueueConversionDocument')
            .mockImplementationOnce(async (...args) => {
              const count = await origEnqueue(...args);
              capturedHeartbeat?.();
              await new Promise((resolve) => setImmediate(resolve));
              return count;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '30b-scan-heartbeat-rejects-non-error-fails-closed',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          heartbeatRejectsNonError: true,
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection.collection(COLLECTIONS.conversions).insertMany([
            conversionDoc(CONV_1, {
              conversion_id: 8104,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
            }),
          ]);
          let capturedHeartbeat: (() => void) | undefined;
          jest.spyOn(globalThis, 'setInterval').mockImplementation(((
            cb: () => void,
          ) => {
            capturedHeartbeat = cb;
            return { unref: () => undefined } as unknown as ReturnType<
              typeof setInterval
            >;
          }) as typeof setInterval);
          jest
            .spyOn(globalThis, 'clearInterval')
            .mockImplementation(() => undefined);
          jest.spyOn(leases, 'renew').mockRejectedValueOnce('string-failure');
          const origEnqueue =
            coordinator.enqueueConversionDocument.bind(coordinator);
          jest
            .spyOn(coordinator, 'enqueueConversionDocument')
            .mockImplementationOnce(async (...args) => {
              const count = await origEnqueue(...args);
              capturedHeartbeat?.();
              await new Promise((resolve) => setImmediate(resolve));
              return count;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '30c-scan-heartbeat-renewal-succeeds',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          heartbeatSucceeds: true,
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection.collection(COLLECTIONS.conversions).insertOne(
            conversionDoc(CONV_1, {
              conversion_id: 8105,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
            }),
          );
          let capturedHeartbeat: (() => void) | undefined;
          jest.spyOn(globalThis, 'setInterval').mockImplementation(((
            cb: () => void,
          ) => {
            capturedHeartbeat = cb;
            return { unref: () => undefined } as unknown as ReturnType<
              typeof setInterval
            >;
          }) as typeof setInterval);
          jest
            .spyOn(globalThis, 'clearInterval')
            .mockImplementation(() => undefined);
          const origRenew = leases.renew.bind(leases);
          let renewPromise: Promise<boolean> | undefined;
          jest
            .spyOn(leases, 'renew')
            .mockImplementationOnce(async (lease, ttlMs) => {
              renewPromise = origRenew(lease, ttlMs);
              return renewPromise;
            });
          const origEnqueue =
            coordinator.enqueueConversionDocument.bind(coordinator);
          jest
            .spyOn(coordinator, 'enqueueConversionDocument')
            .mockImplementationOnce(async (...args) => {
              const count = await origEnqueue(...args);
              capturedHeartbeat?.();
              await new Promise((resolve) => setImmediate(resolve));
              await renewPromise;
              return count;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '30d-scan-pre-checkpoint-heartbeat-lost-fails-closed',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          preCheckpointHeartbeatLost: true,
        }),
        prepare: async () => {
          await clearAll();
          let capturedHeartbeat: (() => void) | undefined;
          jest.spyOn(globalThis, 'setInterval').mockImplementation(((
            cb: () => void,
          ) => {
            capturedHeartbeat = cb;
            return { unref: () => undefined } as unknown as ReturnType<
              typeof setInterval
            >;
          }) as typeof setInterval);
          jest
            .spyOn(globalThis, 'clearInterval')
            .mockImplementationOnce(() => {
              capturedHeartbeat?.();
            })
            .mockImplementation(() => undefined);
          jest.spyOn(leases, 'renew').mockResolvedValueOnce(false);
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '31-scan-checkpoint-cas-loss',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          checkpointCasLost: true,
        }),
        prepare: async () => {
          await clearAll();
          await seedActiveQuests();
          await connection.collection(COLLECTIONS.conversions).insertOne(
            conversionDoc(CONV_1, {
              conversion_id: 8103,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
            }),
          );
          const origEnqueue =
            coordinator.enqueueConversionDocument.bind(coordinator);
          jest
            .spyOn(coordinator, 'enqueueConversionDocument')
            .mockImplementationOnce(async (...args) => {
              const count = await origEnqueue(...args);
              await connection
                .collection(COLLECTIONS.leases)
                .updateOne(
                  { lease_key: GAP_SCAN_LEASE_KEY },
                  { $set: { owner_token: 'stolen-owner' } },
                );
              return count;
            });
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '31b-scan-checkpoint-update-error',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          checkpointUpdateError: true,
        }),
        prepare: async () => {
          await clearAll();
          jest
            .spyOn(leaseModel, 'updateOne')
            .mockRejectedValueOnce(new Error('checkpoint write failed'));
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '32-scan-post-checkpoint-release-error-warns',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          postCheckpointReleaseError: true,
        }),
        prepare: async () => {
          await clearAll();
          jest
            .spyOn(leases, 'release')
            .mockRejectedValueOnce(new Error('transient release failure'));
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
      {
        name: '33-scan-zero-transition-version-keys-as-null',
        call: call('QuestProvisionalScoreCoordinator', 'scheduledGapScan', {
          zeroTransitionVersion: true,
        }),
        prepare: async () => {
          await clearAll();
          await connection
            .collection(COLLECTIONS.quests)
            .insertOne(questDoc(Q_LIVE));
          await connection.collection(COLLECTIONS.conversions).insertOne(
            conversionDoc(CONV_1, {
              conversion_id: 8201,
              updatedAt: new Date('2026-11-15T04:59:00.000Z'),
              lifecycle_transition_version: 0,
            }),
          );
        },
        run: () => caught(() => coordinator.scheduledGapScan()),
      },
    ];

    it.each(steps)('$name', (step) =>
      replay(step.name, step.call, step.run, step.prepare),
    );
  },
);
