import { Logger } from '@nestjs/common';
import { ObjectId } from 'bson';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { DefaultQuestFxRateProvider } from 'src/quest-task-engine/quest-fx-rate.provider';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { QuestProvisionalScorePointRefresh } from './quest-provisional-score.point-refresh';
import { TRACKED_PENDING_POLICY } from './quest-provisional-score.policy';
import { QuestProvisionalScoreService } from './quest-provisional-score.service';
import { QuestProvisionalScoreWorker } from './quest-provisional-score.worker';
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

/**
 * #6403 Part 6. What the provisional-score engine does on a real replica set
 * before its calls move behind the data-access layer: the point-gap cron
 * (`scheduledPointGapScan`), the worker drain that reaches `prepare` and
 * `applyPreparedInSession`, and the refresh the cron calls. Each step pins
 * its ObjectId counter, freezes the clock, and keeps the lease owner token
 * fixed, so a replay matches the file byte for byte.
 *
 * There is no HTTP route on these two files. The cron and the worker are the
 * entry points. A second member's rows are seeded beside the member under
 * test. Store-down steps throw the driver's own error shape.
 */

let ownerToken = '00000000-0000-4000-8000-000000000001';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () => ownerToken,
  };
});

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

const RECORDINGS = 'quest-provisional-score-p6';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const WINDOW_START = new Date('2026-06-01T00:00:00.000Z');
const WINDOW_END = new Date('2026-12-01T00:00:00.000Z');
const GRACE = new Date('2026-12-15T00:00:00.000Z');
const CONVERTED = new Date('2026-07-10T04:00:00.000Z');
const OBSERVED = new Date('2026-07-15T04:00:00.000Z');
const POINT_CREATED = new Date('2026-11-10T05:00:00.000Z');
const POINT_UPDATED = new Date('2026-11-15T04:59:30.000Z');

const QUEST = new Types.ObjectId('64b1000000000000000000a1');
const MEMBER = new Types.ObjectId('64b1000000000000000000b1');
const DECOY = new Types.ObjectId('64b1000000000000000000b2');
const CONVERSION = new Types.ObjectId('64b1000000000000000000c1');
const DECOY_CONVERSION = new Types.ObjectId('64b1000000000000000000c2');
const POINT = new Types.ObjectId('64b1000000000000000000d1');
const DECOY_POINT = new Types.ObjectId('64b1000000000000000000d2');
const JOB = new Types.ObjectId('64b1000000000000000000e1');
const DECOY_STATE = new Types.ObjectId('64b1000000000000000000f1');

const WATCHED = [
  'quests',
  'conversions',
  'points',
  'offers',
  'users',
  'quest_conversion_score_events',
  'quest_conversion_score_states',
  'quest_user_score_projections',
  'quest_provisional_score_leases',
  'quest_provisional_score_jobs',
] as const;

const ROW_COLLECTIONS = [
  'quest_provisional_score_leases',
  'quest_user_score_projections',
  'quest_conversion_score_events',
  'quest_conversion_score_states',
  'quest_provisional_score_jobs',
  'points',
] as const;

function pinObjectIds(step: number): void {
  const bytes = Uint8Array.from([
    0x64,
    0x03,
    0x06,
    step & 0xff,
    (step >> 8) & 0xff,
  ]);
  for (const ctor of [Types.ObjectId, ObjectId] as unknown as Array<{
    index: number;
    PROCESS_UNIQUE: Uint8Array;
  }>) {
    ctor.PROCESS_UNIQUE = bytes;
    ctor.index = 0;
  }
}

/** Server-minted ids (an upsert that does not send `_id`) change every run. */
function rowsWithoutServerId(
  connection: () => Connection,
  collection: string,
): EffectSource {
  const inner = changedRowsIn(connection, collection);
  return {
    begin: () => inner.begin(),
    end: async () => {
      const changes = (await inner.end()) as Array<{
        op: string;
        row: Record<string, unknown>;
      }>;
      return changes.map((change) => {
        const row = { ...change.row };
        delete row._id;
        return { op: change.op, row };
      });
    },
  };
}

function scoring(
  state: 'shadow' | 'live' | 'frozen' = 'shadow',
  grace: Date = GRACE,
): Record<string, unknown> {
  return {
    policy: TRACKED_PENDING_POLICY,
    state,
    projection_version: 1,
    window_start_at: WINDOW_START,
    window_end_exclusive_at: WINDOW_END,
    arrival_grace_end_at: grace,
    economics_epoch: 1,
    ...(state === 'frozen' ? { frozen_at: GRACE } : {}),
  };
}

/** The driver sends a sort as a Map. Object.entries drops it, so a recording would show `{}`. */
function mapsToObjects(value: unknown): unknown {
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value.entries()].map(([key, inner]) => [
        String(key),
        mapsToObjects(inner),
      ]),
    );
  }
  if (Array.isArray(value)) return value.map((inner) => mapsToObjects(inner));
  if (!value || typeof value !== 'object') return value;
  const boxed = value as { _bsontype?: string };
  if (boxed._bsontype || value instanceof Date || value instanceof RegExp) {
    return value;
  }
  const copy: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    copy[key] = mapsToObjects(inner);
  }
  return copy;
}

function serviceCommandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  const snapshots = new Set<string>(ROW_COLLECTIONS);
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const command = mapsToObjects(event.command) as Record<string, unknown>;
        for (const row of summarizeMongoCommand(event.commandName, command)) {
          const recorded = row as {
            collection?: unknown;
            op?: unknown;
            filter?: unknown;
          };
          if (
            recorded.op === 'find' &&
            recorded.filter &&
            typeof recorded.filter === 'object' &&
            Object.keys(recorded.filter as object).length === 0 &&
            typeof recorded.collection === 'string' &&
            snapshots.has(recorded.collection)
          ) {
            continue;
          }
          if (
            typeof recorded.collection === 'string' &&
            names.has(recorded.collection)
          ) {
            seen.push(row);
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

function loggerLines(): EffectSource {
  let lines: string[][] = [];
  let spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines = [];
      for (const spy of spies) spy.mockRestore();
      spies = (['log', 'warn', 'error'] as const).map((method) =>
        jest
          .spyOn(Logger.prototype, method)
          .mockImplementation((...args: unknown[]) => {
            lines.push([method, ...args.map((part) => String(part))]);
          }),
      );
    },
    end() {
      const captured = lines;
      for (const spy of spies) spy.mockRestore();
      spies = [];
      lines = [];
      return captured;
    },
  };
}

function settled(
  run: () => Promise<unknown>,
): () => Promise<Record<string, unknown>> {
  return async () => {
    try {
      return { status: 'resolved', value: await run() };
    } catch (error) {
      const row = error as { name?: string; message?: string; code?: unknown };
      return {
        status: 'rejected',
        name: row.name ?? 'Error',
        code: typeof row.code === 'number' ? row.code : null,
        message: String(row.message ?? ''),
      };
    }
  };
}

suite(
  'provisional-score engine commands, recorded before the port (#6403 Part 6)',
  () => {
    jest.setTimeout(180_000);
    let connection: Connection;
    let quests: Model<Quest>;
    let conversions: Model<Conversion>;
    let points: Model<Point>;
    let offers: Model<Offer>;
    let users: Model<User>;
    let events: Model<QuestConversionScoreEvent>;
    let states: Model<QuestConversionScoreState>;
    let projections: Model<QuestUserScoreProjection>;
    let leases: Model<QuestProvisionalScoreLease>;
    let jobs: Model<QuestProvisionalScoreJob>;
    let service: QuestProvisionalScoreService;
    let scanner: QuestProvisionalScorePointRefresh;
    let worker: QuestProvisionalScoreWorker;
    let coordinator: QuestProvisionalScoreCoordinator;
    let beat: (() => void) | undefined;
    const saved: Record<string, string | undefined> = {};

    const connRef = () => connection;
    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/${RECORDINGS}`,
      {
        effects: {
          warnings: loggerLines(),
          commands: serviceCommandLog(connRef, WATCHED),
          ...Object.fromEntries(
            ROW_COLLECTIONS.map((name) => [
              `rows:${name}`,
              name === 'quest_provisional_score_leases' ||
              name === 'quest_user_score_projections'
                ? rowsWithoutServerId(connRef, name)
                : changedRowsIn(connRef, name),
            ]),
          ),
        },
      },
    );

    beforeAll(async () => {
      for (const name of [
        'QUEST_PROVISIONAL_SCORE_MODE',
        'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
        'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
      ]) {
        saved[name] = process.env[name];
      }
      connection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `quest_score_p6_${process.pid}`),
          { autoIndex: false, autoCreate: false, monitorCommands: true },
        )
        .asPromise();
      quests = connection.model(Quest.name, QuestSchema);
      conversions = connection.model(Conversion.name, ConversionSchema);
      points = connection.model(Point.name, PointSchema);
      offers = connection.model(Offer.name, OfferSchema);
      users = connection.model(User.name, UserSchema);
      events = connection.model(
        QuestConversionScoreEvent.name,
        QuestConversionScoreEventSchema,
      );
      states = connection.model(
        QuestConversionScoreState.name,
        QuestConversionScoreStateSchema,
      );
      projections = connection.model(
        QuestUserScoreProjection.name,
        QuestUserScoreProjectionSchema,
      );
      leases = connection.model(
        QuestProvisionalScoreLease.name,
        QuestProvisionalScoreLeaseSchema,
      );
      jobs = connection.model(
        QuestProvisionalScoreJob.name,
        QuestProvisionalScoreJobSchema,
      );
      coordinator = new QuestProvisionalScoreCoordinator(
        conversions as never,
        quests as never,
        jobs as never,
        leases as never,
        states as never,
      );
      service = new QuestProvisionalScoreService(
        quests as never,
        conversions as never,
        points as never,
        offers as never,
        users as never,
        events as never,
        states as never,
        projections as never,
        new DefaultQuestFxRateProvider(),
        coordinator,
        new MongoUserReadAdapter(users as never),
      );
      scanner = new QuestProvisionalScorePointRefresh(
        points as never,
        leases as never,
        service,
      );
      worker = new QuestProvisionalScoreWorker(
        connection,
        jobs as never,
        service,
        coordinator,
      );
    });

    afterAll(async () => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await connection?.dropDatabase();
      await connection?.close();
    });

    beforeEach(async () => {
      pinObjectIds(0);
      ownerToken = '00000000-0000-4000-8000-000000000001';
      beat = undefined;
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'nextTick',
          'setImmediate',
          'queueMicrotask',
          'setTimeout',
          'setInterval',
        ],
      });
      jest.spyOn(global, 'setInterval').mockImplementation((handler) => {
        beat = handler as () => void;
        return 1 as unknown as ReturnType<typeof setInterval>;
      });
      jest.spyOn(global, 'clearInterval').mockImplementation(() => undefined);
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
      process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = QUEST.toHexString();
      const existing = await connection.db!.listCollections().toArray();
      for (const entry of existing) {
        if (!entry.name.startsWith('system.')) {
          await connection.db!.dropCollection(entry.name);
        }
      }
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    afterAll(() => {
      const focused = process.argv.some(
        (arg) =>
          arg === '-t' ||
          arg === '--testNamePattern' ||
          arg.startsWith('--testNamePattern='),
      );
      if (focused) return;
      const missed = replay.unreplayed();
      if (missed.length > 0) {
        throw new Error(`Recordings nobody replayed: ${missed.join(', ')}`);
      }
    });

    async function step(
      name: string,
      call: Record<string, unknown>,
      run: () => Promise<unknown>,
      stepNo: number,
    ): Promise<void> {
      pinObjectIds(stepNo);
      ownerToken = `00000000-0000-4000-8000-${String(stepNo).padStart(12, '0')}`;
      await replay(name, call, settled(run));
    }

    async function seedUsers(): Promise<void> {
      await users.collection.insertMany([
        { _id: MEMBER, email: 'member@example.com' },
        { _id: DECOY, email: 'decoy@example.com' },
      ]);
    }

    async function seedQuest(
      state: 'shadow' | 'live' | 'frozen' = 'shadow',
      grace: Date = GRACE,
    ): Promise<void> {
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: scoring(state, grace),
      });
    }

    function conversionDoc(
      id: Types.ObjectId,
      userId: Types.ObjectId,
    ): Record<string, unknown> {
      return {
        _id: id,
        conversion_id: id.equals(CONVERSION) ? 640301 : 640302,
        source: 'involve',
        provider_account: 'default',
        user_id: userId,
        conversion_status: 'pending',
        datetime_conversion: CONVERTED,
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        merchant_id: 9,
        flagged: false,
        flag_reason: '',
        quest_synthetic_reward: false,
      };
    }

    async function seedConversion(): Promise<string> {
      const doc = conversionDoc(CONVERSION, MEMBER);
      await conversions.collection.insertOne(doc);
      await conversions.collection.insertOne(
        conversionDoc(DECOY_CONVERSION, DECOY),
      );
      return coordinator.sourcePayloadHash(doc);
    }

    async function seedPoint(row: Record<string, unknown>): Promise<void> {
      await points.collection.insertOne(row);
    }

    async function seedJob(
      hash: string,
      extra: Record<string, unknown> = {},
    ): Promise<void> {
      await jobs.collection.insertOne({
        _id: JOB,
        job_key: 'job-p6-1',
        quest_id: QUEST,
        conversion_id: CONVERSION,
        source_payload_hash: hash,
        observed_at: OBSERVED,
        source_authoritative: false,
        status: 'pending',
        attempts: 0,
        ...extra,
      });
    }

    it('01 scan does nothing when the mode is off', async () => {
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'off';
      await step(
        '01-scan-mode-off',
        { entry: 'scheduledPointGapScan', mode: 'off' },
        () => scanner.scheduledPointGapScan(),
        1,
      );
    });

    it('02 scan does nothing when the consumer is off', async () => {
      process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'false';
      await step(
        '02-scan-consumer-off',
        { entry: 'scheduledPointGapScan', consumer: false },
        () => scanner.scheduledPointGapScan(),
        2,
      );
    });

    it('03 a live empty scan inserts the lease and releases it', async () => {
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'live';
      await step(
        '03-scan-live-empty',
        { entry: 'scheduledPointGapScan', mode: 'live', points: 0 },
        () => scanner.scheduledPointGapScan(),
        3,
      );
    });

    it('04 a lease another owner still holds is not taken', async () => {
      await leases.collection.insertOne({
        _id: new Types.ObjectId('64b100000000000000000091'),
        lease_key: 'quest-provisional-score:point-gap-scan:v1',
        owner_token: 'someone-else',
        expires_at: new Date(NOW.getTime() + 60_000),
      });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '04-scan-lease-held',
        { entry: 'scheduledPointGapScan', lease: 'held' },
        () => scanner.scheduledPointGapScan(),
        4,
      );
    });

    it('05 an expired lease is taken', async () => {
      await leases.collection.insertOne({
        _id: new Types.ObjectId('64b100000000000000000092'),
        lease_key: 'quest-provisional-score:point-gap-scan:v1',
        owner_token: 'previous',
        expires_at: new Date(NOW.getTime() - 1000),
      });
      await step(
        '05-scan-lease-expired',
        { entry: 'scheduledPointGapScan', lease: 'expired' },
        () => scanner.scheduledPointGapScan(),
        5,
      );
    });

    it('06 a lease with no expiry is taken', async () => {
      await leases.collection.insertOne({
        _id: new Types.ObjectId('64b100000000000000000093'),
        lease_key: 'quest-provisional-score:point-gap-scan:v1',
        owner_token: 'previous',
      });
      await step(
        '06-scan-lease-missing-expiry',
        { entry: 'scheduledPointGapScan', lease: 'no-expiry' },
        () => scanner.scheduledPointGapScan(),
        6,
      );
    });

    it('07 a duplicate lease key returns without throwing', async () => {
      jest
        .spyOn(leases, 'findOneAndUpdate')
        .mockRejectedValue(
          Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
        );
      await step(
        '07-scan-lease-duplicate-key',
        { entry: 'scheduledPointGapScan', lease: 'duplicate' },
        () => scanner.scheduledPointGapScan(),
        7,
      );
    });

    it('08 a referral point rebuilds that member only', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: DECOY,
        point: 99,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d3'),
        user_id: MEMBER,
        point: 50,
        type: 'add',
        action: 'purchase',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: new Types.ObjectId('64b1000000000000000000d4'),
        user_id: MEMBER,
        point: 7,
        type: 'remove',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '08-scan-referral-projects-member',
        { entry: 'scheduledPointGapScan', branch: 'referral' },
        () => scanner.scheduledPointGapScan(),
        8,
      );
    });

    it('09 a social point is the only row the social branch keeps', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 5,
        type: 'add',
        action: 'reward_quest_social:follow',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: MEMBER,
        point: 5,
        type: 'add',
        action: 'reward_other',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '09-scan-social-branch',
        { entry: 'scheduledPointGapScan', branch: 'social' },
        () => scanner.scheduledPointGapScan(),
        9,
      );
    });

    it('10 a quest-task referrer row is the only task branch match', async () => {
      await seedUsers();
      await seedQuest();
      const key = `quest:${QUEST.toHexString()}:task:t1:referrer:${DECOY.toHexString()}`;
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 15,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: key,
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: MEMBER,
        point: 15,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: 'quest:other:task:t1:buyer:x',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '10-scan-task-referral-branch',
        { entry: 'scheduledPointGapScan', branch: 'quest-task-referrer' },
        () => scanner.scheduledPointGapScan(),
        10,
      );
    });

    it('11 the cursor id branch keeps only the later id', async () => {
      await seedUsers();
      await seedQuest();
      const earlier = new Types.ObjectId('64b1000000000000000000d0');
      await leases.collection.insertOne({
        _id: new Types.ObjectId('64b100000000000000000094'),
        lease_key: 'quest-provisional-score:point-gap-scan:v1',
        owner_token: 'previous',
        expires_at: new Date(NOW.getTime() - 1000),
        last_completed_at: POINT_UPDATED,
        last_completed_id: earlier,
      });
      await seedPoint({
        _id: earlier,
        user_id: DECOY,
        point: 3,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '11-scan-cursor-id-branch',
        { entry: 'scheduledPointGapScan', cursor: 'same-time-later-id' },
        () => scanner.scheduledPointGapScan(),
        11,
      );
    });

    it('12 a second scan upserts the projection that the first inserted', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '12-scan-second-pass-upserts',
        { entry: 'scheduledPointGapScan', passes: 2 },
        async () => {
          await scanner.scheduledPointGapScan();
          await scanner.scheduledPointGapScan();
        },
        12,
      );
    });

    it('13 the lease is renewed while a refresh is still running', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      let release: (value: number) => void = () => undefined;
      const hung = new Promise<number>((resolve) => {
        release = resolve;
      });
      const refresh = jest
        .spyOn(service, 'refreshPointDerivedProjection')
        .mockReturnValue(hung);
      await step(
        '13-scan-lease-renew',
        { entry: 'scheduledPointGapScan', lease: 'renew' },
        async () => {
          const scan = scanner.scheduledPointGapScan();
          for (let i = 0; i < 500 && refresh.mock.calls.length === 0; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          if (refresh.mock.calls.length === 0 || !beat) {
            throw new Error('the lease heartbeat was never scheduled');
          }
          beat();
          await new Promise((resolve) => setTimeout(resolve, 50));
          release(0);
          await scan;
        },
        13,
      );
    });

    it('14 a refused projection write rolls the refresh back and stamps the lease', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await connection.db!.createCollection('quest_user_score_projections');
      await connection.db!.command({
        collMod: 'quest_user_score_projections',
        validator: { score: { $type: 'string' } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      await step(
        '14-scan-projection-write-refused',
        { entry: 'scheduledPointGapScan', store: 'projection-refused' },
        () => scanner.scheduledPointGapScan(),
        14,
      );
    });

    it('15 a bad point id refreshes nothing', async () => {
      await step(
        '15-refresh-bad-id',
        { entry: 'refreshPointDerivedProjection', pointId: 'not-an-id' },
        () => service.refreshPointDerivedProjection('not-an-id', NOW),
        15,
      );
    });

    it('16 a missing point refreshes nothing', async () => {
      await step(
        '16-refresh-missing-point',
        {
          entry: 'refreshPointDerivedProjection',
          pointId: POINT.toHexString(),
        },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        16,
      );
    });

    it('17 an empty quest allow-list refreshes nothing', async () => {
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = '';
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '17-refresh-allowlist-empty',
        { entry: 'refreshPointDerivedProjection', allowlist: [] },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        17,
      );
    });

    it('18 a frozen quest and a closed grace are not refreshed', async () => {
      await seedUsers();
      await quests.collection.insertMany([
        {
          _id: QUEST,
          provisional_scoring: scoring('frozen'),
        },
        {
          _id: new Types.ObjectId('64b1000000000000000000a2'),
          provisional_scoring: scoring(
            'shadow',
            new Date('2026-11-01T00:00:00.000Z'),
          ),
        },
      ]);
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = [
        QUEST.toHexString(),
        '64b1000000000000000000a2',
      ].join(',');
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '18-refresh-frozen-and-closed',
        { entry: 'refreshPointDerivedProjection', quests: 'frozen-and-closed' },
        () => service.refreshPointDerivedProjection(POINT, NOW),
        18,
      );
    });

    it('19 prepare throws when the mode is off', async () => {
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'off';
      await step(
        '19-prepare-mode-off',
        { entry: 'prepare', mode: 'off' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: 'abc',
            source_authoritative: false,
          } as never),
        19,
      );
    });

    it('20 prepare throws when the quest is missing', async () => {
      const hash = await seedConversion();
      await step(
        '20-prepare-missing-quest',
        { entry: 'prepare', quest: 'missing' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        20,
      );
    });

    it('21 prepare throws when the conversion is missing', async () => {
      await seedQuest();
      await step(
        '21-prepare-missing-conversion',
        { entry: 'prepare', conversion: 'missing' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: 'abc',
            source_authoritative: false,
          } as never),
        21,
      );
    });

    it('22 prepare closes after the grace', async () => {
      await seedQuest('shadow', new Date('2026-07-01T00:00:00.000Z'));
      const hash = await seedConversion();
      await step(
        '22-prepare-grace-closed',
        { entry: 'prepare', gate: 'grace' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        22,
      );
    });

    it('23 prepare returns frozen for a frozen quest', async () => {
      await seedQuest('frozen');
      const hash = await seedConversion();
      await step(
        '23-prepare-frozen',
        { entry: 'prepare', gate: 'frozen' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        23,
      );
    });

    it('24 prepare returns duplicate when the snapshot is already stored', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: hash,
        score_active: true,
        frozen_score: 100,
        canonical_provider_identity: 'involve:default:conv',
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
      });
      await step(
        '24-prepare-duplicate',
        { entry: 'prepare', snapshot: 'duplicate' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        24,
      );
    });

    it('25 prepare returns stale for an older transition', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'f'.repeat(64),
        source_transition_version: 4,
        score_active: true,
        frozen_score: 100,
        canonical_provider_identity: 'involve:default:conv',
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
      });
      await step(
        '25-prepare-stale',
        { entry: 'prepare', snapshot: 'stale' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: true,
            source_transition_version: 2,
          } as never),
        25,
      );
    });

    it('26 prepare throws when the member does not exist', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await step(
        '26-prepare-missing-user',
        { entry: 'prepare', user: 'missing' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        26,
      );
    });

    it('27 prepare scores a legacy purchase point instead of a quote', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 40,
        type: 'add',
        action: 'purchase',
        conversion_id: stored?.conversion_id,
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: DECOY,
        point: 80,
        type: 'add',
        action: 'purchase',
        conversion_id: 'other-conversion',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '27-prepare-legacy-point',
        { entry: 'prepare', score: 'legacy-purchase' },
        () =>
          service.prepare({
            quest_id: QUEST,
            conversion_id: CONVERSION,
            observed_at: OBSERVED,
            source_payload_hash: hash,
            source_authoritative: false,
          } as never),
        27,
      );
    });

    it('28 two legacy purchase points quarantine the job', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 40,
        type: 'add',
        action: 'purchase',
        conversion_id: stored?.conversion_id,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: MEMBER,
        point: 41,
        type: 'add',
        action: 'purchase',
        conversion_id: stored?.conversion_id,
      });
      await seedJob(hash);
      await step(
        '28-drain-ambiguous-legacy',
        { entry: 'scheduledDrain', case: 'ambiguous-legacy' },
        () => worker.scheduledDrain(),
        28,
      );
    });

    it('29 a store failure while preparing leaves the job retryable', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await seedJob(hash);
      jest.spyOn(quests, 'findById').mockImplementation(() => {
        throw Object.assign(new Error('mongo down'), { code: 91 });
      });
      await step(
        '29-drain-prepare-store-down',
        { entry: 'scheduledDrain', store: 'down' },
        () => worker.scheduledDrain(),
        29,
      );
    });

    it('30 the worker applies one score and leaves the other member alone', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await seedJob(hash);
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: DECOY_CONVERSION,
        user_id: DECOY,
        projection_version: 1,
        source_payload_hash: 'e'.repeat(64),
        score_active: true,
        frozen_score: 999,
        merchant_id: 9,
        canonical_provider_identity: 'involve:default:decoy',
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
        epoch: 1,
      });
      await seedPoint({
        _id: DECOY_POINT,
        user_id: DECOY,
        point: 70,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      await step(
        '30-drain-applies',
        { entry: 'scheduledDrain', case: 'apply' },
        () => worker.scheduledDrain(),
        30,
      );
    });

    it('31 a missing quest quarantines the job', async () => {
      const hash = await seedConversion();
      await seedJob(hash);
      await step(
        '31-drain-missing-quest',
        { entry: 'scheduledDrain', case: 'missing-quest' },
        () => worker.scheduledDrain(),
        31,
      );
    });

    it('32 the worker does nothing when the mode is off', async () => {
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'off';
      await step(
        '32-drain-mode-off',
        { entry: 'scheduledDrain', mode: 'off' },
        () => worker.scheduledDrain(),
        32,
      );
    });

    it('33 the unique indexes these writes rely on', async () => {
      await step(
        '33-write-indexes',
        { entry: 'createIndexes' },
        async () => {
          await leases.createIndexes();
          await projections.createIndexes();
          await events.createIndexes();
          await states.createIndexes();
          await jobs.createIndexes();
          return { indexed: true };
        },
        33,
      );
    });

    it('34 a non-duplicate store error is rethrown', async () => {
      jest
        .spyOn(leases, 'findOneAndUpdate')
        .mockRejectedValue(
          Object.assign(new Error('mongo down'), { code: 91 }),
        );
      await step(
        '34-scan-store-down',
        { entry: 'scheduledPointGapScan', store: 'down' },
        () => scanner.scheduledPointGapScan(),
        34,
      );
    });

    it('35 a lost lease heartbeat stops the scan', async () => {
      await seedUsers();
      await seedQuest();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: 20,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      });
      let release: (value: number) => void = () => undefined;
      const hung = new Promise<number>((resolve) => {
        release = resolve;
      });
      const refresh = jest
        .spyOn(service, 'refreshPointDerivedProjection')
        .mockReturnValue(hung);
      await step(
        '35-scan-lease-lost',
        { entry: 'scheduledPointGapScan', lease: 'lost' },
        async () => {
          const scan = scanner.scheduledPointGapScan();
          for (let i = 0; i < 500 && refresh.mock.calls.length === 0; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          if (refresh.mock.calls.length === 0 || !beat) {
            throw new Error('the lease heartbeat was never scheduled');
          }
          await leases.collection.deleteMany({});
          beat();
          await new Promise((resolve) => setTimeout(resolve, 50));
          release(0);
          await scan;
        },
        35,
      );
    });

    it('36 a full page keeps the cursor instead of the overlap', async () => {
      await seedQuest();
      const rows = Array.from({ length: 500 }, (_unused, index) => ({
        _id: new Types.ObjectId(
          `64b16403${index.toString(16).padStart(16, '0')}`,
        ),
        user_id: 'not-a-member',
        point: 1,
        type: 'add',
        action: 'referral',
        createdAt: POINT_CREATED,
        updatedAt: POINT_UPDATED,
      }));
      await points.collection.insertMany(rows);
      await step(
        '36-scan-full-page',
        { entry: 'scheduledPointGapScan', page: 'full' },
        () => scanner.scheduledPointGapScan(),
        36,
      );
    });

    function job(hash: string, extra: Record<string, unknown> = {}) {
      return {
        quest_id: QUEST,
        conversion_id: CONVERSION,
        observed_at: OBSERVED,
        source_payload_hash: hash,
        source_authoritative: false,
        ...extra,
      } as never;
    }

    it('37 prepare returns superseded when the payload hash moved', async () => {
      await seedQuest();
      await seedConversion();
      await step(
        '37-prepare-superseded',
        { entry: 'prepare', gate: 'superseded' },
        () => service.prepare(job('0'.repeat(64))),
        37,
      );
    });

    it('38 prepare quarantines a version conflict', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 2,
      });
      await step(
        '38-prepare-version-conflict',
        { entry: 'prepare', gate: 'version-conflict' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        38,
      );
    });

    it('39 prepare quarantines an unordered snapshot', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
      });
      await step(
        '39-prepare-order-ambiguous',
        { entry: 'prepare', gate: 'order-ambiguous' },
        () => service.prepare(job(hash)),
        39,
      );
    });

    it('40 prepare quarantines a quest outside the policy allow-list', async () => {
      await quests.collection.insertOne({
        _id: QUEST,
        provisional_scoring: { ...scoring(), policy: 'other' },
      });
      const hash = await seedConversion();
      await step(
        '40-prepare-not-allowlisted',
        { entry: 'prepare', gate: 'not-allowlisted' },
        () => service.prepare(job(hash)),
        40,
      );
    });

    it('41 prepare quarantines a conversion with no provider identity', async () => {
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $unset: { conversion_id: '', provider_conversion_id: '' } },
      );
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      await step(
        '41-prepare-invalid-identity',
        { entry: 'prepare', gate: 'invalid-identity' },
        () =>
          service.prepare(job(coordinator.sourcePayloadHash(stored as never))),
        41,
      );
    });

    it('42 prepare quarantines a member that conflicts with the stored state', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: DECOY,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        canonical_provider_identity: 'involve:default:640301',
      });
      await step(
        '42-prepare-conflicting-user',
        { entry: 'prepare', gate: 'conflicting-user' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        42,
      );
    });

    it('43 prepare marks an existing state unlinked when the member row is gone', async () => {
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        canonical_provider_identity: 'involve:default:640301',
        score_active: true,
        frozen_score: 15,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
        score_conversion_at: CONVERTED,
      });
      await step(
        '43-prepare-unlinked-member',
        { entry: 'prepare', gate: 'unlinked' },
        () => service.prepare(job(hash, { source_transition_version: 2 })),
        43,
      );
    });

    it('44 prepare quarantines a conversion with no time', async () => {
      await seedUsers();
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $unset: { datetime_conversion: '' } },
      );
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      await step(
        '44-prepare-missing-time',
        { entry: 'prepare', gate: 'missing-time' },
        () =>
          service.prepare(job(coordinator.sourcePayloadHash(stored as never))),
        44,
      );
    });

    it('45 prepare quarantines a currency it cannot score', async () => {
      await seedUsers();
      await seedQuest();
      await seedConversion();
      await conversions.collection.updateOne(
        { _id: CONVERSION },
        { $set: { currency: 'TH' } },
      );
      const stored = await conversions.collection.findOne({ _id: CONVERSION });
      await step(
        '45-prepare-bad-currency',
        { entry: 'prepare', gate: 'bad-currency' },
        () =>
          service.prepare(job(coordinator.sourcePayloadHash(stored as never))),
        45,
      );
    });

    it('46 prepare quarantines a legacy point owned by someone else', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await seedPoint({
        _id: POINT,
        user_id: DECOY,
        point: 40,
        type: 'add',
        action: 'purchase',
        conversion_id: 640301,
      });
      await step(
        '46-prepare-legacy-other-member',
        { entry: 'prepare', gate: 'legacy-other-member' },
        () => service.prepare(job(hash)),
        46,
      );
    });

    it('47 prepare quarantines a negative legacy point', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await seedPoint({
        _id: POINT,
        user_id: MEMBER,
        point: -1,
        type: 'add',
        action: 'purchase',
        conversion_id: 640301,
      });
      await step(
        '47-prepare-legacy-negative',
        { entry: 'prepare', gate: 'legacy-negative' },
        () => service.prepare(job(hash)),
        47,
      );
    });

    it('48 apply refuses a conversion that disappeared', async () => {
      await seedUsers();
      await seedQuest();
      await step(
        '48-apply-source-gone',
        { entry: 'applyPreparedInSession', gate: 'source-gone' },
        async () => {
          const hash = await seedConversion();
          const prepared = await service.prepare(job(hash));
          await conversions.collection.deleteOne({ _id: CONVERSION });
          const session = await connection.startSession();
          try {
            await session.withTransaction(async () => {
              // The worker's job read starts the transaction. Two reads at
              // once both try to, which this replica set refuses (#4940).
              await quests.findById(QUEST).session(session).lean();
              await service.applyPreparedInSession(prepared as never, session);
            });
          } finally {
            await session.endSession();
          }
        },
        48,
      );
    });

    it('49 apply refuses a quest whose config drifted', async () => {
      await seedUsers();
      await seedQuest();
      await step(
        '49-apply-config-drift',
        { entry: 'applyPreparedInSession', gate: 'config-drift' },
        async () => {
          const hash = await seedConversion();
          const prepared = await service.prepare(job(hash));
          await quests.collection.updateOne(
            { _id: QUEST },
            {
              $set: {
                'provisional_scoring.window_end_exclusive_at': new Date(
                  '2026-12-02T00:00:00.000Z',
                ),
              },
            },
          );
          const session = await connection.startSession();
          try {
            await session.withTransaction(async () => {
              await quests.findById(QUEST).session(session).lean();
              await service.applyPreparedInSession(prepared as never, session);
            });
          } finally {
            await session.endSession();
          }
        },
        49,
      );
    });

    it('50 apply refuses a conversion whose payload drifted', async () => {
      await seedUsers();
      await seedQuest();
      await step(
        '50-apply-source-drift',
        { entry: 'applyPreparedInSession', gate: 'source-drift' },
        async () => {
          const hash = await seedConversion();
          const prepared = await service.prepare(job(hash));
          await conversions.collection.updateOne(
            { _id: CONVERSION },
            { $set: { sale_amount: 101 } },
          );
          const session = await connection.startSession();
          try {
            await session.withTransaction(async () => {
              await quests.findById(QUEST).session(session).lean();
              await service.applyPreparedInSession(prepared as never, session);
            });
          } finally {
            await session.endSession();
          }
        },
        50,
      );
    });

    it('51 apply returns duplicate when the snapshot lands before commit', async () => {
      await seedUsers();
      await seedQuest();
      await step(
        '51-apply-duplicate',
        { entry: 'applyPreparedInSession', gate: 'duplicate' },
        async () => {
          const hash = await seedConversion();
          const prepared = await service.prepare(job(hash));
          await states.collection.insertOne({
            _id: DECOY_STATE,
            quest_id: QUEST,
            conversion_id: CONVERSION,
            user_id: MEMBER,
            projection_version: 1,
            source_payload_hash: hash,
            score_active: true,
            frozen_score: 100,
          });
          const session = await connection.startSession();
          try {
            let result: unknown;
            await session.withTransaction(async () => {
              await quests.findById(QUEST).session(session).lean();
              result = await service.applyPreparedInSession(
                prepared as never,
                session,
              );
            });
            return result;
          } finally {
            await session.endSession();
          }
        },
        51,
      );
    });

    it('52 the worker updates a stored state instead of inserting one', async () => {
      await seedUsers();
      await seedQuest();
      const hash = await seedConversion();
      await states.collection.insertOne({
        _id: DECOY_STATE,
        quest_id: QUEST,
        conversion_id: CONVERSION,
        user_id: MEMBER,
        projection_version: 1,
        source_payload_hash: 'a'.repeat(64),
        source_transition_version: 1,
        canonical_provider_identity: 'involve:default:640301',
        status: 'pending',
        classification: 'eligible',
        reason: 'eligible',
        score_active: true,
        frozen_score: 40,
        fx_currency: 'THB',
        fx_rate_to_thb: 1,
        fx_source: 'identity:THB',
        fx_as_of: CONVERTED,
        epoch: 1,
        merchant_id: 9,
        score_input_hash: 'b'.repeat(64),
        score_conversion_at: CONVERTED,
        last_observed_at: CONVERTED,
      });
      await seedJob(hash, { source_transition_version: 2 });
      await step(
        '52-drain-updates-state',
        { entry: 'scheduledDrain', case: 'update-state' },
        () => worker.scheduledDrain(),
        52,
      );
    });
  },
);
