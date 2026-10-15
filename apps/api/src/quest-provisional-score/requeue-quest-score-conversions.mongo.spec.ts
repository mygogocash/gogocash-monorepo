import mongoose, { type Connection, Types } from 'mongoose';

import {
  GAP_SCAN_LEASE_KEY,
  createRequeueDeps,
  runRequeue,
  type RequeueDeps,
  type RequeueOptions,
} from '../../scripts/requeue-quest-score-conversions';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

// Opt-in: CI has no Mongo. Run locally with
//   QA_LOCAL_MONGO_URI=mongodb://127.0.0.1:27017/?directConnection=true \
//   npm run test -w gogocash-api -- src/quest-provisional-score/requeue-quest-score-conversions.mongo.spec.ts
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

const QUEST = new Types.ObjectId('d4e79b6821fd7176035c69a6');
const START = new Date('2026-09-30T17:00:00.000Z');
const END = new Date('2026-10-31T17:00:00.000Z');
const GRACE = new Date('2026-11-06T17:00:00.000Z');
const OLD_TOUCH = new Date('2026-10-03T08:00:00.000Z');
// Stage 3 on 17 Oct. The clock and the lease freshness are pinned so the
// suite does not start failing once the real October grace has passed; the
// database half is real, and the write is still stamped by the server.
const STAGE_THREE = new Date('2026-10-17T03:00:00.000Z');

suite('requeue-quest-score-conversions against a real Mongo', () => {
  let connection: Connection;
  const ids = {
    unscoredA: new Types.ObjectId(),
    unscoredB: new Types.ObjectId(),
    alreadyQueued: new Types.ObjectId(),
    september: new Types.ObjectId(),
    // September's prize, paid on 3 Oct: a conversion row dated in October
    // that the scorer can never count.
    septemberPrize: new Types.ObjectId(),
    // Ingest changed it after the run began; it is already in front of the
    // scanner.
    touchedAfterStart: new Types.ObjectId(),
    // An old import that never got an updatedAt.
    neverStamped: new Types.ObjectId(),
  };
  const moved = [ids.unscoredA, ids.unscoredB, ids.neverStamped].map(String);

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(
          baseMongoUri!,
          `requeue_quest_score_${process.pid}_${Date.now()}`,
        ),
      )
      .asPromise();
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    const db = connection.db!;
    await db.dropDatabase();
    await db.collection('quests').insertOne({
      _id: QUEST,
      provisional_scoring: {
        policy: 'tracked_pending_v1',
        state: 'live',
        projection_version: 1,
        window_start_at: START,
        window_end_exclusive_at: END,
        arrival_grace_end_at: GRACE,
        frozen_at: null,
      },
    });
    const purchase = (_id: Types.ObjectId, at: Date) => ({
      _id,
      conversion_id: Math.floor(Math.random() * 1e9),
      conversion_status: 'pending',
      datetime_conversion: at,
      user_id: new Types.ObjectId(),
      sale_amount: 500,
      payout: 25,
      currency: 'THB',
      createdAt: OLD_TOUCH,
      updatedAt: OLD_TOUCH,
    });
    const { updatedAt: _unset, ...neverStamped } = purchase(
      ids.neverStamped,
      new Date('2026-10-11T09:00:00.000Z'),
    );
    await db.collection('conversions').insertMany([
      purchase(ids.unscoredA, new Date('2026-10-02T03:00:00.000Z')),
      purchase(ids.unscoredB, new Date('2026-10-09T12:00:00.000Z')),
      purchase(ids.alreadyQueued, new Date('2026-10-05T05:00:00.000Z')),
      purchase(ids.september, new Date('2026-09-30T16:59:59.000Z')),
      {
        ...purchase(ids.septemberPrize, new Date('2026-10-03T08:00:00.000Z')),
        offer_name: 'reward_conversion_quest',
        quest_synthetic_reward: true,
        sale_amount: 0,
        payout: 1500,
      },
      {
        ...purchase(
          ids.touchedAfterStart,
          new Date('2026-10-12T10:00:00.000Z'),
        ),
        updatedAt: new Date('2026-10-17T03:30:00.000Z'),
      },
      neverStamped,
    ]);
    await db.collection('quest_provisional_score_jobs').insertOne({
      job_key: 'k1',
      quest_id: QUEST,
      conversion_id: ids.alreadyQueued,
      status: 'completed',
    });
    await db.collection('quest_provisional_score_leases').insertOne({
      lease_key: GAP_SCAN_LEASE_KEY,
      last_completed_at: new Date('2026-10-17T02:59:00.000Z'),
    });
    await db.collection('quest_user_score_projections').insertMany([
      {
        quest_id: QUEST,
        projection_version: 1,
        user_id: new Types.ObjectId(),
        score: 820,
      },
      {
        quest_id: QUEST,
        projection_version: 1,
        user_id: new Types.ObjectId(),
        score: 0,
      },
    ]);
  });

  async function allConversions() {
    return connection.db!.collection('conversions').find({}).toArray();
  }

  function deps(): RequeueDeps {
    return {
      ...createRequeueDeps(connection, QUEST.toHexString()),
      now: () => STAGE_THREE,
      sleep: async () => undefined,
    };
  }

  const options: RequeueOptions = {
    questId: QUEST.toHexString(),
    apply: false,
    batchSize: 1,
    pauseSeconds: 60,
  };

  it('given a dry run > sizes the job from the real collections and writes nothing', async () => {
    const before = await allConversions();

    const report = await runRequeue(deps(), options);

    expect(report).toMatchObject({
      ready: true,
      purchases_in_window: 6,
      already_queued: 1,
      skipped_unscorable: { synthetic: 1 },
      targets: 4,
      members_on_board: 1,
      jobs: { total: 1, by_status: { completed: 1 } },
      bumped: null,
    });
    expect(await allConversions()).toEqual(before);
  });

  it('given an apply run > moves only the unscored October purchases forward, on the server clock, and nothing else', async () => {
    const before = await allConversions();

    const report = await runRequeue(deps(), { ...options, apply: true });

    // Four targets, one batch each; the row touched after the run began
    // matches nothing, so three rows move.
    expect(report.bumped).toEqual({ batches: 4, matched: 3, modified: 3 });
    expect(report.stopped_early).toBeNull();
    const byId = new Map(
      (await allConversions()).map((row) => [String(row._id), row]),
    );
    for (const row of before) {
      const now = byId.get(String(row._id))!;
      if (moved.includes(String(row._id))) {
        expect(now.updatedAt.getTime()).toBeGreaterThan(OLD_TOUCH.getTime());
      } else {
        // September, its prize, the queued row and the row ingest touched
        // after the run began are exactly as they were.
        expect(now).toEqual(row);
      }
      // Only updatedAt may change; every other field is byte-for-byte the same.
      expect({ ...now, updatedAt: null }).toEqual({ ...row, updatedAt: null });
    }
  });
});
