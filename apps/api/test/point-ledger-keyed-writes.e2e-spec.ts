import mongoose, { Types } from 'mongoose';
import type { Model } from 'mongoose';

import { PointService } from '../src/point/point.service';
import {
  buildTaskV2QuestRankPipeline,
  questTaskV2LedgerKeyPrefix,
} from '../src/point/quest-task-v2-leaderboard';
import { Point, PointSchema } from '../src/point/schemas/point.schema';
import {
  describeLocalMongo,
  dropPerRunDatabase,
  perRunDatabaseUri,
} from './local-mongo-e2e';

/**
 * Every keyed `PointService` ledger write against a REAL replica set with the
 * production `uniq_point_idempotency_key` index, which is partial on
 * `{ idempotency_key: { $type: 'string', $gt: '' } }`. The planner uses a
 * partial index only when the query implies its filter, and a bare
 * `{ idempotency_key: key }` does not imply `$type`: that filter is a
 * COLLSCAN of the whole points ledger on every ad reward, ad boost, reversal
 * and admin grant.
 *
 * The filters are captured from the real calls (not restated here), then
 * explained, including the `findAndModify` upsert itself, so a regression in
 * `point.service.ts` shows up as it ships. Also proves the typed filter still
 * seeds `idempotency_key` on the upsert's insert and still dedupes a race.
 *
 * Runs only when MONGO_URI is a loopback URI, in a per-run database
 * (local-mongo-e2e.ts):
 *   MONGO_URI='mongodb://127.0.0.1:27017/<db>?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- point-ledger-keyed-writes
 */
const suite = describeLocalMongo;
jest.setTimeout(120_000);

const BACKGROUND_ROWS = 3000;
const RACERS = 20;

type Plan = Record<string, unknown>;

/** Every `stage` name in a winning plan, classic or SBE shaped. */
function stagesOf(plan: unknown, out: string[] = []): string[] {
  if (!plan || typeof plan !== 'object') return out;
  const node = plan as Plan;
  if (typeof node.stage === 'string') out.push(node.stage);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((child) => stagesOf(child, out));
    else if (value && typeof value === 'object') stagesOf(value, out);
  }
  return out;
}

function winningStages(explain: unknown): string[] {
  const planner = (explain as Plan).queryPlanner as Plan | undefined;
  const winning = planner?.winningPlan as Plan | undefined;
  return stagesOf(winning?.queryPlan ?? winning);
}

function indexNamesOf(plan: unknown, out: string[] = []): string[] {
  if (!plan || typeof plan !== 'object') return out;
  const node = plan as Plan;
  if (typeof node.indexName === 'string') out.push(node.indexName);
  for (const value of Object.values(node)) {
    if (Array.isArray(value))
      value.forEach((child) => indexNamesOf(child, out));
    else if (value && typeof value === 'object') indexNamesOf(value, out);
  }
  return out;
}

/**
 * Every `winningPlan` in an explain, wherever the server put it: top-level
 * for a find, under `stages[0].$cursor` for a classic aggregate, or top-level
 * again when SBE pushed the pipeline down.
 */
function winningPlansOf(node: unknown, out: Plan[] = []): Plan[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    node.forEach((child) => winningPlansOf(child, out));
    return out;
  }
  for (const [key, value] of Object.entries(node as Plan)) {
    if (key === 'rejectedPlans') continue;
    if (key === 'winningPlan' && value && typeof value === 'object') {
      const plan = value as Plan;
      out.push((plan.queryPlan as Plan | undefined) ?? plan);
    } else {
      winningPlansOf(value, out);
    }
  }
  return out;
}

/** A ledger row's `_id`, as a string. */
function idOf(row: unknown): string {
  return String((row as { _id: unknown })._id);
}

suite('PointService keyed ledger writes — real Mongo index use', () => {
  let connection: mongoose.Connection;
  let pointModel: Model<any>;
  let service: PointService;
  const captured: Array<{ method: string; filter: Record<string, unknown> }> =
    [];
  const capture = jest.fn(async (..._args: unknown[]) => undefined);
  const memberId = new Types.ObjectId();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(perRunDatabaseUri('point_keyed'), { autoIndex: false })
      .asPromise();
    pointModel = connection.model(Point.name, PointSchema, 'points');
    await pointModel.createCollection();
    await pointModel.createIndexes();

    // A realistic ledger: keyed rows, legacy un-keyed rows and empty keys
    // (both outside the partial index).
    const rows = Array.from({ length: BACKGROUND_ROWS }, (_, i) => ({
      user_id: new Types.ObjectId(),
      conversion_id: i,
      point: 10,
      type: 'add',
      action: 'purchase',
      ...(i % 3 === 0 ? {} : { idempotency_key: i % 3 === 1 ? `bg:${i}` : '' }),
    }));
    await pointModel.collection.insertMany(rows);

    // Only the collaborators the keyed writers touch; PointService takes 13
    // constructor arguments (see admin-create-point.spec.ts).
    service = Object.create(PointService.prototype) as PointService;
    const stub = service as unknown as Record<string, unknown>;
    const recording = new Proxy(pointModel, {
      get(target, prop, receiver) {
        if (prop === 'findOne' || prop === 'findOneAndUpdate') {
          return (filter: Record<string, unknown>, ...rest: unknown[]) => {
            captured.push({ method: prop, filter });
            return (target as any)[prop](filter, ...rest);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    stub['pointModel'] = recording;
    stub['analytics'] = { capture };
    stub['adminActivity'] = { appendRequired: async () => undefined };
    stub['userModel'] = {
      findById: (id: string) => ({
        select: () => ({
          lean: () => ({
            exec: async () =>
              id === memberId.toHexString() ? { _id: memberId } : null,
          }),
        }),
      }),
    };
    stub['logger'] = { error: jest.fn(), warn: jest.fn(), log: jest.fn() };
  }, 120_000);

  afterAll(async () => {
    await dropPerRunDatabase(connection);
    await connection?.close();
  });

  beforeEach(() => {
    captured.length = 0;
    capture.mockClear();
  });

  async function expectIndexServed(filters: Record<string, unknown>[]) {
    expect(filters.length).toBeGreaterThan(0);
    for (const filter of filters) {
      const explain = await pointModel
        .find(filter)
        .limit(1)
        .explain('queryPlanner');
      const doc = (Array.isArray(explain) ? explain[0] : explain) as Plan;
      const stages = winningStages(doc);
      expect({ filter, stages }).toEqual({
        filter,
        stages: expect.arrayContaining(['IXSCAN']),
      });
      expect(stages).not.toContain('COLLSCAN');
      expect(indexNamesOf(doc.queryPlanner)).toContain(
        'uniq_point_idempotency_key',
      );
    }
  }

  it('addPointsToUser: the upsert and the race re-read are index-served, and the insert seeds the key', async () => {
    const key = `ssv:e2e-${Date.now()}`;
    const results = await Promise.all(
      Array.from({ length: RACERS }, () =>
        service.addPointsToUser(
          memberId.toHexString(),
          7,
          0,
          'rewarded_ad',
          key,
          'ad_reward',
        ),
      ),
    );

    // One row, keyed exactly, whatever path each racer took.
    const rows = await pointModel.find({ idempotency_key: key }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      idempotency_key: key,
      point: 7,
      type: 'add',
      action: 'rewarded_ad',
    });
    expect(typeof rows[0].idempotency_key).toBe('string');
    for (const result of results) {
      expect(idOf(result)).toBe(String(rows[0]._id));
    }
    // points_granted fires for the one insert only.
    expect(capture).toHaveBeenCalledTimes(1);

    const upserts = captured.filter((c) => c.method === 'findOneAndUpdate');
    expect(upserts).toHaveLength(RACERS);
    await expectIndexServed(captured.map((c) => c.filter));
  });

  it('addPointsToUser: the findAndModify upsert itself plans an IXSCAN, never a COLLSCAN', async () => {
    const key = `ssv:e2e-explain-${Date.now()}`;
    await service.addPointsToUser(memberId.toHexString(), 3, 0, 'x', key);
    const [{ filter }] = captured;
    const explain = await connection.db!.command({
      explain: {
        findAndModify: pointModel.collection.collectionName,
        query: filter,
        update: { $setOnInsert: { idempotency_key: key, point: 3 } },
        upsert: true,
        new: true,
      },
      verbosity: 'queryPlanner',
    });
    const stages = winningStages(explain);
    expect(stages).not.toContain('COLLSCAN');
    expect(stages).toContain('IXSCAN');
  });

  it('removePointsFromUser: the reversal upsert and its replay are index-served', async () => {
    const key = `reversal:e2e-${Date.now()}`;
    const first = await service.removePointsFromUser(
      memberId.toHexString(),
      5,
      42,
      'purchase_reversal',
      key,
    );
    const replay = await service.removePointsFromUser(
      memberId.toHexString(),
      5,
      42,
      'purchase_reversal',
      key,
    );
    expect(idOf(replay)).toBe(idOf(first));
    expect(await pointModel.countDocuments({ idempotency_key: key })).toBe(1);
    await expectIndexServed(captured.map((c) => c.filter));
  });

  it('task_v2 leaderboard: the rank pipeline $match walks the partial key index, never a COLLSCAN', async () => {
    const questId = new Types.ObjectId().toHexString();
    const prefix = questTaskV2LedgerKeyPrefix(questId);
    const ranked = new Types.ObjectId();
    await pointModel.collection.insertMany([
      {
        user_id: ranked,
        conversion_id: 0,
        point: 40,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: `${prefix}user:${ranked.toHexString()}:epoch:0`,
      },
      {
        user_id: ranked,
        conversion_id: 0,
        point: 40,
        type: 'remove',
        action: 'quest_task_v2',
        idempotency_key: `${prefix}user:${ranked.toHexString()}:epoch:0:compensation`,
      },
    ]);

    for (const userId of [undefined, ranked.toHexString()]) {
      const pipeline = buildTaskV2QuestRankPipeline(questId, userId);
      const explain = await pointModel
        .aggregate(pipeline as never[])
        .explain('queryPlanner');
      const plans = winningPlansOf(explain);
      const stages = plans.flatMap((plan) => stagesOf(plan));
      expect({ userId, stages }).toEqual({
        userId,
        stages: expect.arrayContaining(['IXSCAN']),
      });
      expect({ userId, stages }).toEqual({
        userId,
        stages: expect.not.arrayContaining(['COLLSCAN']),
      });
      expect(plans.flatMap((plan) => indexNamesOf(plan))).toContain(
        'uniq_point_idempotency_key',
      );
    }
  });

  it('adminCreatePoint: the in-transaction key lookup and the replay are index-served', async () => {
    const input = {
      point_name: 'E2E goodwill',
      point_amount: 25,
      user: memberId.toHexString(),
    };
    const actor = { id: 'e2e-admin', label: 'E2E Admin' } as never;
    const requestKey = `grant-${Date.now()}`;
    const first = await service.adminCreatePoint(input, actor, requestKey);
    const replay = await service.adminCreatePoint(input, actor, requestKey);
    expect(first.duplicate).toBe(false);
    expect(replay).toMatchObject({ duplicate: true, point_id: first.point_id });
    await expectIndexServed(captured.map((c) => c.filter));
  });
});
