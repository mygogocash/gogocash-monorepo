import mongoose, { type Connection, Types } from 'mongoose';

import {
  CONNECTION_OPTIONS,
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
// September's quest: its jobs and board must never count towards October.
const OTHER_QUEST = new Types.ObjectId('6007b9532f1833859a76be24');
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
    flagged: new Types.ObjectId(),
    usd: new Types.ObjectId(),
    referralOwed: new Types.ObjectId(),
    referralSettled: new Types.ObjectId(),
  };
  const moved = [
    ids.unscoredA,
    ids.unscoredB,
    ids.neverStamped,
    ids.usd,
    ids.referralOwed,
    ids.referralSettled,
  ].map(String);

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(
          baseMongoUri!,
          `requeue_quest_score_${process.pid}_${Date.now()}`,
        ),
        // The production options: no index or collection is ever built.
        CONNECTION_OPTIONS,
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
    const midOctober = new Date('2026-10-14T06:00:00.000Z');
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
      { ...purchase(ids.flagged, midOctober), flagged: true },
      { ...purchase(ids.usd, midOctober), currency: 'USD' },
      {
        ...purchase(ids.referralOwed, midOctober),
        referral_bonus_dispatch_status: 'pending',
      },
      {
        ...purchase(ids.referralSettled, midOctober),
        referral_bonus_dispatch_status: 'settled',
      },
    ]);
    await db.collection('quest_provisional_score_jobs').insertMany([
      {
        job_key: 'k1',
        quest_id: QUEST,
        conversion_id: ids.alreadyQueued,
        status: 'completed',
      },
      // Routine: a member with no account. Reported, never a refusal.
      {
        job_key: 'k2',
        quest_id: QUEST,
        conversion_id: new Types.ObjectId(),
        status: 'quarantined',
        last_error_code: 'missing_user_attribution',
      },
      // September's work proves nothing about October.
      {
        job_key: 'k3',
        quest_id: OTHER_QUEST,
        conversion_id: new Types.ObjectId(),
        status: 'completed',
      },
    ]);
    await db.collection('quest_provisional_score_leases').insertOne({
      lease_key: GAP_SCAN_LEASE_KEY,
      // A tick started a minute ago; its checkpoint trails by two more.
      expires_at: new Date('2026-10-17T02:59:00.000Z'),
      last_completed_at: new Date('2026-10-17T02:57:00.000Z'),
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
      {
        quest_id: OTHER_QUEST,
        projection_version: 1,
        user_id: new Types.ObjectId(),
        score: 640,
      },
    ]);
  });

  async function allConversions() {
    return connection.db!.collection('conversions').find({}).toArray();
  }

  /**
   * The real database half, on a pinned clock. Each pause stands in for the
   * running services: every row bumped so far gets its score job, which is
   * all the tool reads back.
   */
  function deps(): RequeueDeps {
    const real = createRequeueDeps(connection, QUEST.toHexString());
    const bumpedSinceLastPause: unknown[] = [];
    return {
      ...real,
      now: () => STAGE_THREE,
      bump: async (filter, update) => {
        const result = await real.bump(filter, update);
        bumpedSinceLastPause.push(...(filter._id as { $in: unknown[] }).$in);
        return result;
      },
      sleep: async () => {
        const created = bumpedSinceLastPause.splice(0);
        if (created.length === 0) return;
        await connection
          .db!.collection('quest_provisional_score_jobs')
          .insertMany(
            created.map((conversionId) => ({
              job_key: `gap-scan-${String(conversionId)}`,
              quest_id: QUEST,
              conversion_id: conversionId,
              status: 'completed',
            })),
          );
      },
    };
  }

  const options: RequeueOptions = {
    questId: QUEST.toHexString(),
    apply: false,
    batchSize: 1,
    pauseSeconds: 120,
  };

  it('given a dry run > sizes the job from the real collections and writes nothing', async () => {
    const before = await allConversions();

    const report = await runRequeue(deps(), options);

    expect(report).toMatchObject({
      ready: true,
      refusals: [],
      purchases_in_window: 10,
      already_queued: 1,
      skipped_unscorable: { synthetic: 1, quarantined: 1 },
      targets: 7,
      targets_non_thb: 1,
      targets_referral_watch: 1,
      targets_referral_marked: 2,
      members_on_board: 1,
      gap_scan_lag_seconds: 180,
      jobs: {
        total: 2,
        by_status: { completed: 1, quarantined: 1 },
        quarantined_by_code: { missing_user_attribution: 1 },
      },
      bumped: null,
    });
    expect(await allConversions()).toEqual(before);
  });

  it('given an apply run > moves only the unscored, scoreable October purchases forward, on the server clock, and nothing else', async () => {
    const before = await allConversions();

    const report = await runRequeue(deps(), { ...options, apply: true });

    // Seven targets, one batch each; the row touched after the run began
    // matches nothing, so six rows move.
    expect(report.bumped).toEqual({ batches: 7, matched: 6, modified: 6 });
    expect(report).toMatchObject({
      stopped_early: null,
      after_run_check: 'clean',
      quarantines_added_during_run: {},
    });
    const byId = new Map(
      (await allConversions()).map((row) => [String(row._id), row]),
    );
    for (const row of before) {
      const now = byId.get(String(row._id))!;
      if (moved.includes(String(row._id))) {
        expect(now.updatedAt.getTime()).toBeGreaterThan(OLD_TOUCH.getTime());
      } else {
        // September, its prize, the queued row, the flagged row and the row
        // ingest touched after the run began are exactly as they were.
        expect(now).toEqual(row);
      }
      // Only updatedAt may change; every other field is byte-for-byte the same.
      expect({ ...now, updatedAt: null }).toEqual({ ...row, updatedAt: null });
    }
    // A repeat run finds nothing left to move.
    expect(await runRequeue(deps(), options)).toMatchObject({ targets: 0 });
  });

  it('given the production connection options > builds no index on the live collections', async () => {
    await runRequeue(deps(), { ...options, apply: true });
    // Index builds run in the background once a model compiles; wait for
    // every model's init so a build, if one were allowed, has finished.
    await Promise.all(
      Object.values(connection.models).map((model) => model.init()),
    );

    const indexes = await connection.db!.collection('quests').indexes();
    expect(indexes.map((index) => index.name)).toEqual(['_id_']);
  });
});
