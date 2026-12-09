import mongoose, { Connection, Model, Types } from 'mongoose';

import { resolveGoGoPassQuestBonusLedger } from 'src/customer-billing/gogopass-benefits';
import { OfferSchema } from 'src/offer/schemas/offer.schema';
import { QuestProvisionalScoreCoordinator } from 'src/quest-provisional-score/quest-provisional-score.coordinator';
import {
  QUEST_POINT_GAP_SCAN_LEASE_KEY,
  QuestProvisionalScorePointRefresh,
} from 'src/quest-provisional-score/quest-provisional-score.point-refresh';
import { QuestProvisionalScoreReadService } from 'src/quest-provisional-score/quest-provisional-score.read.service';
import { QuestProvisionalScoreService } from 'src/quest-provisional-score/quest-provisional-score.service';
import { QuestConversionScoreStateSchema } from 'src/quest-provisional-score/schemas/quest-conversion-score-state.schema';
import {
  QuestProvisionalScoreJob,
  QuestProvisionalScoreJobSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import { QuestUserScoreProjectionSchema } from 'src/quest-provisional-score/schemas/quest-user-score-projection.schema';
import { transitionQuestProgress } from 'src/quest-task-engine/quest-progress-state';
import {
  questAwardIdentity,
  ReferralStage,
  referralStageAwardPoints,
} from 'src/quest-task-engine/quest-task-progress.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { PointService } from './point.service';
import { MongoPointLedgerReadAdapter } from './point-ledger-read.mongo.adapter';
import { maskPublicDisplayName } from './public-display-name';
import { Point, PointSchema } from './schemas/point.schema';
import { Quest, QuestSchema } from './schemas/quest.schema';

/*
 * #4940: how a Friend referral award on a new-engine (task_v2) quest reaches a
 * leaderboard, in the two shapes #2819 step 4 could take.
 *
 *   Shape A, MONTHLY: the Friend referral task sits inside the monthly
 *   GoGoQuest, which has moved to task_v2 and is on live scoring
 *   (QUEST_PROVISIONAL_SCORE_QUEST_IDS plus its own provisional_scoring, the
 *   way October was switched on in #3490).
 *
 *   Shape B, REFERRAL: a separate sponsor quest on task_v2 carries the task,
 *   runs over the same days as the monthly quest, and is NOT on live scoring.
 *
 * Every award row is minted with the quest engine's own key code
 * (questAwardIdentity, transitionQuestProgress, the GoGoPass bonus ledger) in
 * the exact shape QuestTaskProgressService.applyEffect writes, and every board
 * is read through the same PointService methods the customer routes call.
 *
 * Opt-in like every real-Mongo spec: CI sets no QA_LOCAL_MONGO_URI. The
 * projection refresh runs a transaction, so it needs a replica set. Run it with
 *   npm run test:mongo -w gogocash-api -- src/point/quest-referral-leaderboard.mongo.spec.ts
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;
const SCORE_ENV = [
  'QUEST_PROVISIONAL_SCORE_MODE',
  'QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED',
  'QUEST_PROVISIONAL_SCORE_QUEST_IDS',
] as const;

/** A friend_referral task paying half on join and half on first purchase. */
function referralTask(taskKey: string, points = 100) {
  return {
    task_key: taskKey,
    task_type: 'friend_referral',
    completion_rule: 'first_earning_conversion' as const,
    points,
    sort_order: 0,
    enabled: true,
    wording: 'Refer a friend',
    wording_en: 'Refer a friend',
    wording_th: 'ชวนเพื่อน',
    notes: '',
  };
}

const NOT_AWARDED = {
  current_value: 0,
  target_value: 1,
  completed: false,
  active_award: false,
  award_epoch: 0,
};
const AWARDED = {
  ...NOT_AWARDED,
  current_value: 1,
  completed: true,
  active_award: true,
};

type AwardRow = {
  user_id: Types.ObjectId;
  referral_id?: Types.ObjectId;
  conversion_id: 0;
  point: number;
  type: 'add' | 'remove';
  action: string;
  idempotency_key: string;
};

/**
 * One referral half, written as the engine writes it: the add, then (when the
 * shop takes the purchase back) the compensating remove, then the GoGoPass
 * boost on the add when the inviter held GoGoPass at award time.
 */
function referralHalf(input: {
  quest: Types.ObjectId;
  taskKey: string;
  inviter: Types.ObjectId;
  friend: Types.ObjectId;
  stage: ReferralStage;
  reversed?: boolean;
  gogopass?: boolean;
}): AwardRow[] {
  const points = referralStageAwardPoints(
    referralTask(input.taskKey),
    input.stage,
  );
  const identity = questAwardIdentity(
    String(input.quest),
    input.taskKey,
    input.inviter.toHexString(),
    input.friend.toHexString(),
    input.stage,
  );
  const base = {
    user_id: input.inviter,
    referral_id: input.friend,
    conversion_id: 0 as const,
    point: points,
    action: 'quest_task_v2',
  };
  const add = transitionQuestProgress(NOT_AWARDED, 1, {
    award_identity: identity,
    awards_points: true,
  }).ledger!;
  const rows: AwardRow[] = [
    { ...base, type: add.type, idempotency_key: add.idempotency_key },
  ];
  if (input.gogopass) {
    const bonus = resolveGoGoPassQuestBonusLedger({
      baseLedgerKey: add.idempotency_key,
      basePoints: points,
      entitledAtAward: true,
      ledgerType: 'add',
    })!;
    rows.push({
      ...base,
      point: bonus.bonusPoints,
      type: bonus.type,
      action: 'quest_task_v2_gogopass_bonus',
      idempotency_key: bonus.bonusLedgerKey,
    });
  }
  if (input.reversed) {
    const back = transitionQuestProgress(AWARDED, 0, {
      award_identity: identity,
      awards_points: true,
    }).ledger!;
    rows.push({
      ...base,
      type: back.type,
      idempotency_key: back.idempotency_key,
    });
  }
  return rows;
}

/** A spend_target award: a plain `user:` key, not a referral. */
function userTaskAward(
  quest: Types.ObjectId,
  taskKey: string,
  member: Types.ObjectId,
  points: number,
): AwardRow {
  const identity = questAwardIdentity(
    String(quest),
    taskKey,
    member.toHexString(),
  );
  const add = transitionQuestProgress(NOT_AWARDED, 1, {
    award_identity: identity,
    awards_points: true,
  }).ledger!;
  return {
    user_id: member,
    conversion_id: 0,
    point: points,
    type: add.type,
    action: 'quest_task_v2',
    idempotency_key: add.idempotency_key,
  };
}

suite(
  '#4940 a Friend referral award on a task_v2 quest reaches a leaderboard (real Mongo)',
  () => {
    jest.setTimeout(60_000);

    const database = `quest_referral_board_${process.pid}_${Date.now()}`;
    const now = new Date();
    const MONTHLY = new Types.ObjectId();
    const REFERRAL = new Types.ObjectId();
    const ann = new Types.ObjectId();
    const ben = new Types.ObjectId();
    const cara = new Types.ObjectId();
    const friends = Array.from({ length: 8 }, () => new Types.ObjectId());
    const windowStart = new Date(now.getTime() - 2 * DAY_MS);
    const windowEnd = new Date(now.getTime() + 20 * DAY_MS);
    const graceEnd = new Date(now.getTime() + 26 * DAY_MS);
    const todayInBangkok = new Date(now.getTime() + 7 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const liveScoring = {
      policy: 'tracked_pending_v1',
      state: 'live',
      projection_version: 1,
      window_start_at: windowStart,
      window_end_exclusive_at: windowEnd,
      arrival_grace_end_at: graceEnd,
      frozen_at: null,
    };

    let connection: Connection;
    let userModel: Model<User>;
    let pointModel: Model<Point>;
    let questModel: Model<Quest>;
    let jobModel: Model<QuestProvisionalScoreJob>;
    let leaseModel: Model<QuestProvisionalScoreLease>;
    let readService: QuestProvisionalScoreReadService;
    let scoreService: QuestProvisionalScoreService;
    let coordinator: QuestProvisionalScoreCoordinator;
    const savedEnv: Partial<Record<(typeof SCORE_ENV)[number], string>> = {};

    const pointService = () =>
      // A new instance per read: the dated board keeps a short in-memory cache.
      new PointService(
        userModel,
        pointModel,
        {} as never,
        {} as never,
        {} as never,
        questModel as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        new MongoPointLedgerReadAdapter(
          userModel,
          pointModel,
          {} as never,
          {} as never,
          questModel as never,
        ),
        undefined,
        readService,
        scoreService,
      );

    const board = async (rows: Promise<unknown>) =>
      ((await rows) as Array<Record<string, unknown>>).map((row) => ({
        username: row.username,
        point: row.point,
        extra_point_referral: row.extra_point_referral,
        extra_point_received: row.extra_point_received,
      }));

    const scoreOnly = (ids: string) => {
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'live';
      process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = ids;
    };

    beforeAll(async () => {
      for (const name of SCORE_ENV) savedEnv[name] = process.env[name];
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database))
        .asPromise();
      userModel = connection.model('Q4940User', UserSchema, 'users');
      pointModel = connection.model('Q4940Point', PointSchema, 'points');
      questModel = connection.model('Q4940Quest', QuestSchema, 'quests');
      const offerModel = connection.model('Q4940Offer', OfferSchema, 'offers');
      const stateModel = connection.model(
        'Q4940ScoreState',
        QuestConversionScoreStateSchema,
        'questconversionscorestates',
      );
      const projectionModel = connection.model(
        'Q4940Projection',
        QuestUserScoreProjectionSchema,
        'questuserscoreprojections',
      );
      jobModel = connection.model(
        'Q4940Job',
        QuestProvisionalScoreJobSchema,
        'questprovisionalscorejobs',
      );
      leaseModel = connection.model(
        'Q4940Lease',
        QuestProvisionalScoreLeaseSchema,
        'questprovisionalscoreleases',
      );
      await Promise.all([
        pointModel.createIndexes(),
        projectionModel.createIndexes(),
        jobModel.createIndexes(),
      ]);
      readService = new QuestProvisionalScoreReadService(
        questModel as never,
        projectionModel as never,
        jobModel as never,
        leaseModel as never,
      );
      scoreService = new QuestProvisionalScoreService(
        questModel as never,
        {} as never,
        pointModel,
        offerModel as never,
        userModel,
        {} as never,
        stateModel as never,
        projectionModel as never,
        {} as never,
        {} as never,
      );
      coordinator = new QuestProvisionalScoreCoordinator(
        {} as never,
        questModel as never,
        jobModel as never,
        leaseModel as never,
        stateModel as never,
      );
    });

    afterAll(async () => {
      for (const name of SCORE_ENV) {
        if (savedEnv[name] === undefined) delete process.env[name];
        else process.env[name] = savedEnv[name];
      }
      await connection?.dropDatabase();
      await connection?.close();
    });

    beforeEach(async () => {
      scoreOnly(MONTHLY.toHexString());
      for (const name of [
        'users',
        'points',
        'quests',
        'offers',
        'questconversionscorestates',
        'questuserscoreprojections',
        'questprovisionalscorejobs',
        'questprovisionalscoreleases',
      ]) {
        await connection.collection(name).deleteMany({});
      }
      await connection.collection('users').insertMany([
        { _id: ann, id_firebase: 'q4940-ann', username: 'ann.inviter' },
        { _id: ben, id_firebase: 'q4940-ben', username: 'ben.inviter' },
        { _id: cara, id_firebase: 'q4940-cara', username: 'cara.inviter' },
      ]);
      await connection.collection('quests').insertMany([
        {
          // The monthly GoGoQuest: no quest_type, which reads as ggq.
          _id: MONTHLY,
          title: 'Monthly GoGoQuest',
          reward_model: 'task_v2',
          status: 'open',
          reward_status: false,
          start_date: windowStart,
          end_date: windowEnd,
          tasks: [referralTask('monthly-referral')],
          provisional_scoring: liveScoring,
        },
        {
          // Newer than the monthly quest and covering the same days.
          _id: REFERRAL,
          title: 'Referral quest',
          quest_type: 'sponsor',
          reward_model: 'task_v2',
          status: 'open',
          reward_status: false,
          start_date: new Date(now.getTime() - DAY_MS),
          end_date: windowEnd,
          tasks: [referralTask('sponsor-referral')],
        },
      ]);
    });

    describe('shape B: a separate referral quest, not on live scoring', () => {
      it('ranks each inviter on that quest by its own Friend referral awards, read by quest id', async () => {
        const onReferral = (
          inviter: Types.ObjectId,
          friend: Types.ObjectId,
          stage: ReferralStage,
          extra: { reversed?: boolean; gogopass?: boolean } = {},
        ) =>
          referralHalf({
            quest: REFERRAL,
            taskKey: 'sponsor-referral',
            inviter,
            friend,
            stage,
            ...extra,
          });
        await pointModel.insertMany([
          // Ann: one friend joined (50, with a 10-point GoGoPass boost) and bought (50).
          ...onReferral(ann, friends[0], 'joined', { gogopass: true }),
          ...onReferral(ann, friends[0], 'purchased'),
          // Ben: three friends joined.
          ...onReferral(ben, friends[1], 'joined'),
          ...onReferral(ben, friends[2], 'joined'),
          ...onReferral(ben, friends[3], 'joined'),
          // Cara: one friend joined, and the purchase that paid the second half was refunded.
          ...onReferral(cara, friends[4], 'joined'),
          ...onReferral(cara, friends[4], 'purchased', { reversed: true }),
          // The monthly quest's own award never reaches this board.
          ...referralHalf({
            quest: MONTHLY,
            taskKey: 'monthly-referral',
            inviter: cara,
            friend: friends[5],
            stage: 'joined',
          }),
        ]);

        await expect(
          board(
            pointService().getQuestLeaderboardForQuest(REFERRAL.toHexString()),
          ),
        ).resolves.toEqual([
          {
            username: maskPublicDisplayName('ben.inviter'),
            point: 150,
            extra_point_referral: 150,
            extra_point_received: 0,
          },
          {
            username: maskPublicDisplayName('ann.inviter'),
            point: 110,
            extra_point_referral: 110,
            extra_point_received: 0,
          },
          {
            username: maskPublicDisplayName('cara.inviter'),
            point: 50,
            extra_point_referral: 50,
            extra_point_received: 0,
          },
        ]);

        const mine = await pointService().getQuestLiveRankBundleForQuest(
          ann.toHexString(),
          REFERRAL.toHexString(),
        );
        expect(mine.my_rank).toMatchObject({ rank: 2, point: 110 });
      });

      it('has no date cut-off: a half written weeks after the window still counts', async () => {
        const lateAt = new Date(graceEnd.getTime() + 7 * DAY_MS);
        // Raw insert, so the row keeps the late timestamps it is given.
        await connection.collection('points').insertMany(
          referralHalf({
            quest: REFERRAL,
            taskKey: 'sponsor-referral',
            inviter: ann,
            friend: friends[0],
            stage: 'purchased',
          }).map((row) => ({ ...row, createdAt: lateAt, updatedAt: lateAt })),
        );

        await expect(
          board(
            pointService().getQuestLeaderboardForQuest(REFERRAL.toHexString()),
          ),
        ).resolves.toEqual([
          expect.objectContaining({ point: 50, extra_point_referral: 50 }),
        ]);
        // It is not on the live-scoring allowlist, so the projection (and its
        // arrival grace) never serves this quest.
        expect(
          readService.shouldServeProjection(
            (await questModel.findById(REFERRAL).lean()) as never,
          ),
        ).toBe(false);
      });
    });

    describe('shape A: a Friend referral task inside the monthly GoGoQuest on live scoring', () => {
      beforeEach(async () => {
        // One scored purchase for Ann at a brand priced only by its Offer.
        await connection.collection('questconversionscorestates').insertOne({
          quest_id: MONTHLY,
          user_id: ann,
          projection_version: 1,
          score_active: true,
          frozen_score: 120,
          merchant_id: 77,
          source_payload_hash: 'state-1',
        });
        await connection.collection('offers').insertOne({
          merchant_id: 77,
          extra_point: 5,
          disabled: false,
          status: 'approved',
        });
      });

      it('takes the award into the live board referral column, by quest and not by date', async () => {
        const monthlyJoined = referralHalf({
          quest: MONTHLY,
          taskKey: 'monthly-referral',
          inviter: ann,
          friend: friends[0],
          stage: 'joined',
          gogopass: true,
        });
        const monthlyRefunded = referralHalf({
          quest: MONTHLY,
          taskKey: 'monthly-referral',
          inviter: ann,
          friend: friends[1],
          stage: 'purchased',
          reversed: true,
        });
        const separateQuestAward = referralHalf({
          quest: REFERRAL,
          taskKey: 'sponsor-referral',
          inviter: ann,
          friend: friends[2],
          stage: 'joined',
        });
        const spendAward = userTaskAward(MONTHLY, 'monthly-spend', ann, 200);
        const inserted = await pointModel.insertMany([
          ...monthlyJoined,
          ...monthlyRefunded,
          ...separateQuestAward,
          spendAward,
        ]);
        const idOf = (key: string) =>
          inserted.find((row) => row.idempotency_key === key)!._id;

        // What the 30-second gap scan does for a referral award row.
        await expect(
          scoreService.refreshPointDerivedProjection(
            idOf(monthlyJoined[0].idempotency_key),
            now,
          ),
        ).resolves.toBe(1);
        // An award keyed to another quest refreshes nothing on this board.
        await expect(
          scoreService.refreshPointDerivedProjection(
            idOf(separateQuestAward[0].idempotency_key),
            now,
          ),
        ).resolves.toBe(0);

        // Purchase 120 + Offer brand bonus 5 + referral 50. Not counted, as
        // main stands: the refunded half (nets to 0), the separate quest's award,
        // the spend_target award (a `user:` key) and the GoGoPass referral boost.
        const expected = [
          {
            username: maskPublicDisplayName('ann.inviter'),
            point: 175,
            extra_point_referral: 50,
            extra_point_received: 5,
          },
        ];
        await expect(
          board(
            pointService().getQuestLeaderboardForQuest(MONTHLY.toHexString()),
          ),
        ).resolves.toEqual(expected);
        // The dated route stays on the monthly GoGoQuest although the separate
        // sponsor quest is newer and covers the same day.
        await expect(
          board(
            pointService().getPublicQuestLeaderboard(
              todayInBangkok,
              todayInBangkok,
            ),
          ),
        ).resolves.toEqual(expected);
      });

      it('leaves a half that lands after the arrival grace off the board', async () => {
        const [joined] = await pointModel.insertMany(
          referralHalf({
            quest: MONTHLY,
            taskKey: 'monthly-referral',
            inviter: ann,
            friend: friends[0],
            stage: 'joined',
          }),
        );
        await expect(
          scoreService.refreshPointDerivedProjection(joined._id, now),
        ).resolves.toBe(1);
        const [lateHalf] = await pointModel.insertMany(
          referralHalf({
            quest: MONTHLY,
            taskKey: 'monthly-referral',
            inviter: ann,
            friend: friends[0],
            stage: 'purchased',
          }),
        );

        await expect(
          scoreService.refreshPointDerivedProjection(
            lateHalf._id,
            new Date(graceEnd.getTime() + 1),
          ),
        ).resolves.toBe(0);
        // 120 + 5 + the joined half only.
        await expect(
          board(
            pointService().getQuestLeaderboardForQuest(MONTHLY.toHexString()),
          ),
        ).resolves.toEqual([
          expect.objectContaining({ point: 175, extra_point_referral: 50 }),
        ]);
      });

      it('falls back to the task_v2 ledger when live scoring is off, and purchases drop off the board', async () => {
        await pointModel.insertMany([
          ...referralHalf({
            quest: MONTHLY,
            taskKey: 'monthly-referral',
            inviter: ann,
            friend: friends[0],
            stage: 'joined',
            gogopass: true,
          }),
          userTaskAward(MONTHLY, 'monthly-spend', ann, 200),
        ]);
        process.env.QUEST_PROVISIONAL_SCORE_MODE = 'off';

        // brand_purchase awards no ledger points on task_v2, so the scored
        // purchase (120) and its brand bonus (5) are gone; only task awards rank.
        await expect(
          board(
            pointService().getQuestLeaderboardForQuest(MONTHLY.toHexString()),
          ),
        ).resolves.toEqual([
          {
            username: maskPublicDisplayName('ann.inviter'),
            point: 260,
            extra_point_referral: 60,
            extra_point_received: 0,
          },
        ]);
      });
    });

    describe('the point gap scan and a month past its grace (#4940 review)', () => {
      it('leaves a closed month untouched, refreshes the open month, and moves its cursor on', async () => {
        // September: closed, its grace over, but still allowlisted and live,
        // as a month that was never frozen is.
        const SEPTEMBER = new Types.ObjectId();
        const septemberStart = new Date(now.getTime() - 70 * DAY_MS);
        const septemberEnd = new Date(now.getTime() - 40 * DAY_MS);
        await connection.collection('quests').insertOne({
          _id: SEPTEMBER,
          title: 'September GoGoQuest',
          reward_model: 'legacy_v1',
          status: 'close',
          reward_status: false,
          start_date: septemberStart,
          end_date: septemberEnd,
          tasks: [],
          provisional_scoring: {
            ...liveScoring,
            window_start_at: septemberStart,
            window_end_exclusive_at: septemberEnd,
            arrival_grace_end_at: new Date(now.getTime() - 34 * DAY_MS),
          },
        });
        scoreOnly(`${MONTHLY.toHexString()},${SEPTEMBER.toHexString()}`);
        // Ann's September row as the board ranked and paid it.
        const paidRow = {
          quest_id: SEPTEMBER,
          user_id: ann,
          projection_version: 1,
          conversion_points: 40,
          merchant_bonus_points: 0,
          threshold_bonus_points: 0,
          referral_points: 0,
          social_points: 0,
          score: 40,
        };
        await connection
          .collection('questuserscoreprojections')
          .insertOne({ ...paidRow });
        // A September social point the scan first reaches today, and one
        // from this month. Raw inserts keep the timestamps given.
        const septemberPointAt = new Date(now.getTime() - 50 * DAY_MS);
        const todayPointAt = new Date(now.getTime() - 60 * 60 * 1000);
        await connection.collection('points').insertMany([
          {
            user_id: ann,
            conversion_id: 0,
            point: 30,
            type: 'add',
            action: 'reward_quest_social:follow',
            createdAt: septemberPointAt,
            updatedAt: septemberPointAt,
          },
          {
            user_id: ben,
            conversion_id: 0,
            point: 20,
            type: 'add',
            action: 'reward_quest_social:share',
            createdAt: todayPointAt,
            updatedAt: todayPointAt,
          },
        ]);
        // The cursor sits behind both rows, as a scan held up since then would.
        const stuckAt = new Date(now.getTime() - 60 * DAY_MS);
        await connection.collection('questprovisionalscoreleases').insertOne({
          lease_key: QUEST_POINT_GAP_SCAN_LEASE_KEY,
          last_completed_at: stuckAt,
          expires_at: stuckAt,
          last_error_code: 'point_gap_scan_failed',
        });

        await new QuestProvisionalScorePointRefresh(
          pointModel,
          leaseModel as never,
          scoreService,
        ).scheduledPointGapScan();

        const projections = connection.collection('questuserscoreprojections');
        await expect(
          projections.findOne(
            { quest_id: SEPTEMBER, user_id: ann },
            { projection: { _id: 0, projected_at: 0 } },
          ),
        ).resolves.toEqual(paidRow);
        await expect(
          projections.findOne({ quest_id: SEPTEMBER, user_id: { $ne: ann } }),
        ).resolves.toBeNull();
        await expect(
          projections.findOne({ quest_id: MONTHLY, user_id: ben }),
        ).resolves.toMatchObject({ social_points: 20, score: 20 });
        const lease = await connection
          .collection('questprovisionalscoreleases')
          .findOne({ lease_key: QUEST_POINT_GAP_SCAN_LEASE_KEY });
        expect(lease?.last_error_code).toBeUndefined();
        expect(lease?.last_completed_id).toBeUndefined();
        expect(lease?.point_scan_completed_at).toBeInstanceOf(Date);
        // Past both rows: the next tick starts after them.
        expect(lease?.last_completed_at.getTime()).toBeGreaterThan(
          todayPointAt.getTime(),
        );
      });
    });

    describe('the old step 4 instruction for a separate quest', () => {
      it('would score every purchase of the window on the referral quest once it is allowlisted', async () => {
        await questModel.updateOne(
          { _id: REFERRAL },
          { $set: { provisional_scoring: liveScoring } },
        );
        const purchase = {
          _id: new Types.ObjectId(),
          user_id: ben,
          conversion_id: 9_001,
          source: 'involve',
          provider_account: 'e2e',
          provider_conversion_id: '9001',
          conversion_status: 'pending',
          datetime_conversion: now,
          currency: 'THB',
          sale_amount: 300,
          payout: 15,
          merchant_id: 77,
        };

        await expect(
          coordinator.enqueueConversionDocument(purchase, now),
        ).resolves.toBe(1);
        expect((await jobModel.distinct('quest_id')).map(String)).toEqual([
          MONTHLY.toHexString(),
        ]);

        scoreOnly(`${MONTHLY.toHexString()},${REFERRAL.toHexString()}`);
        await expect(
          coordinator.enqueueConversionDocument(purchase, now),
        ).resolves.toBe(2);
        expect(
          (await jobModel.distinct('quest_id')).map(String).sort(),
        ).toEqual([MONTHLY.toHexString(), REFERRAL.toHexString()].sort());
      });
    });
  },
);
