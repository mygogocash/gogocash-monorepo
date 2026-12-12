import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoPointStoreAdapter } from 'src/point/point-store.mongo.adapter';
import { PointService } from 'src/point/point.service';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoAdDoubleLedgerAdapter } from './ad-double-ledger.mongo.adapter';
import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import { RewardedAdsDoubleService } from './rewarded-ads-double.service';
import { RewardedAdsService } from './rewarded-ads.service';
import {
  RewardedAdPermit,
  RewardedAdPermitSchema,
} from './schemas/rewarded-ad-permit.schema';

/*
 * #9046 round 3 (CodeRabbit): the settlement sweep pays 10 minutes or more
 * after the callback consumed the permit, and a member merge can close the
 * member in between. On a REAL MongoDB replica set, with the real permit and
 * point adapters and the member row's lock (`withdraw_lock_seq` with
 * NOT_MERGED): the sweep writes nothing to a member merged after the consume
 * and marks the permit final once; an open member is paid under the lock; a
 * key paid before the merge never pays twice. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MINUTE = 60_000;
const OUR_UNIT = 'ca-app-pub-1111/2222';
const NONE = { scanned: 0, settled: 0, final: 0, failed: 0, deferred: 0 };

describeLocalMongo(
  'rewarded-ad settlement for a member merged since the consume, on a real MongoDB (#9046)',
  () => {
    jest.setTimeout(60_000);
    const database = `rewarded_ads_settlement_merge_${process.pid}_${Date.now()}`;
    const previous = { ...process.env };
    let connection: Connection;
    let users: Model<User>;
    let points: Model<Point>;
    let permitModel: Model<RewardedAdPermit>;
    let permits: MongoRewardedAdPermitAdapter;
    let pointService: PointService;
    let service: RewardedAdsService;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      users = connection.model(User.name, UserSchema) as never;
      points = connection.model(Point.name, PointSchema) as never;
      permitModel = connection.model(
        RewardedAdPermit.name,
        RewardedAdPermitSchema,
      ) as never;
      for (const model of [users, points, permitModel]) {
        await model.createCollection();
      }
      // The points key fence and the permit fences the API builds at boot.
      await points.createIndexes();
      await permitModel.createIndexes();
      await Promise.all([users, points, permitModel].map((m) => m.init()));
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    beforeEach(async () => {
      process.env.REWARDED_ADS_ENABLED = '1';
      process.env.ADMOB_REWARDED_AD_UNIT_IDS = OUR_UNIT;
      delete process.env.REWARDED_ADS_POINTS;
      delete process.env.REWARDED_ADS_DAILY_CAP;
      delete process.env.REWARDED_ADS_DOUBLE_ENABLED;
      await Promise.all([
        users.collection.deleteMany({}),
        points.collection.deleteMany({}),
        permitModel.collection.deleteMany({}),
      ]);
      permits = new MongoRewardedAdPermitAdapter(permitModel as never);
      pointService = new PointService(
        new MongoPointStoreAdapter(
          users as never,
          points as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
        ),
        { capture: jest.fn(async () => undefined) } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
      // A new service per test: the sweep keeps its resume cursor in memory.
      service = new RewardedAdsService(
        permits,
        pointService,
        { verify: jest.fn() } as never,
        new RewardedAdsDoubleService(
          new MongoAdDoubleLedgerAdapter(points as never),
          permits,
        ),
      );
    });

    afterEach(() => {
      jest.restoreAllMocks();
      for (const key of Object.keys(process.env)) {
        if (!(key in previous)) delete process.env[key];
      }
      Object.assign(process.env, previous);
    });

    /** A daily-bonus permit the callback consumed now at 3 points, its points unwritten. */
    async function consumedPermit(member: Types.ObjectId, tx: string) {
      const at = new Date();
      const { permitId } = await service.issuePermit(
        String(member),
        'daily_bonus',
        at,
      );
      await expect(
        permits.consumeDailyBonus(permitId, at, {
          ssvTransactionId: tx,
          pointIdempotencyKey: `ssv:${tx}`,
          rewardPoints: 3,
        }),
      ).resolves.toMatchObject({ status: 'consumed' });
      return { permitId, at };
    }

    const lockSeqOf = async (member: Types.ObjectId) =>
      (
        (await users.collection.findOne(
          { _id: member },
          { projection: { withdraw_lock_seq: 1 } },
        )) as { withdraw_lock_seq?: number } | null
      )?.withdraw_lock_seq;

    const settledAtOf = async (permitId: string) =>
      (
        (await permitModel.collection.findOne({ permit_id: permitId })) as {
          points_settled_at?: Date;
        } | null
      )?.points_settled_at;

    it('writes nothing to a member merged after the consume, never locks the merged row, and marks the permit final once', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const merged = new Types.ObjectId();
      const kept = new Types.ObjectId();
      const open = new Types.ObjectId();
      await users.collection.insertMany([
        { _id: merged, withdraw_lock_seq: 4 },
        { _id: kept, withdraw_lock_seq: 7 },
        { _id: open, withdraw_lock_seq: 2 },
      ]);
      const first = await consumedPermit(merged, 'tx-merged');
      const second = await consumedPermit(open, 'tx-open');
      // Both callbacks stopped before their points write; a merge then
      // closes the first member into the kept account.
      await users.collection.updateOne(
        { _id: merged },
        { $set: { merged_into_user_id: kept } },
      );

      const later = new Date(second.at.getTime() + 30 * MINUTE);
      await expect(service.settleUnsettledPermits(later)).resolves.toEqual({
        ...NONE,
        scanned: 2,
        settled: 1,
        final: 1,
      });
      const rows = await points.collection
        .find(
          {},
          { projection: { _id: 0, createdAt: 0, updatedAt: 0, __v: 0 } },
        )
        .toArray();
      expect(rows).toEqual([
        {
          user_id: open,
          point: 3,
          conversion_id: 0,
          type: 'add',
          action: 'ad_reward',
          idempotency_key: 'ssv:tx-open',
        },
      ]);
      // The merged row and the kept one are never locked; the open one once.
      expect(await lockSeqOf(merged)).toBe(4);
      expect(await lockSeqOf(kept)).toBe(7);
      expect(await lockSeqOf(open)).toBe(3);
      expect(await settledAtOf(first.permitId)).toEqual(later);
      expect(await settledAtOf(second.permitId)).toEqual(later);
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_settlement_final reason=member_merged',
      );

      // Final: the next run finds nothing left to pay.
      await expect(
        service.settleUnsettledPermits(new Date(later.getTime() + MINUTE)),
      ).resolves.toEqual(NONE);
      expect(await points.countDocuments({})).toBe(1);
    });

    it('marks a permit whose points landed before the merge: the paid key replays first, no second row, no lock', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const merged = new Types.ObjectId();
      const kept = new Types.ObjectId();
      await users.collection.insertMany([
        { _id: merged, withdraw_lock_seq: 4 },
        { _id: kept, withdraw_lock_seq: 7 },
      ]);
      const { permitId, at } = await consumedPermit(merged, 'tx-paid');
      // The callback wrote the points, then failed to mark the permit.
      await pointService.addPointsToUser(
        String(merged),
        3,
        0,
        'ad_reward',
        'ssv:tx-paid',
      );
      await users.collection.updateOne(
        { _id: merged },
        { $set: { merged_into_user_id: kept } },
      );

      const later = new Date(at.getTime() + 30 * MINUTE);
      await expect(service.settleUnsettledPermits(later)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        settled: 1,
      });
      expect(await points.countDocuments({})).toBe(1);
      expect(await lockSeqOf(merged)).toBe(4);
      expect(await settledAtOf(permitId)).toEqual(later);
      expect(error).not.toHaveBeenCalled();
    });

    it('never pays twice a key a merge moved to the kept account: marked final as a key conflict', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const merged = new Types.ObjectId();
      const kept = new Types.ObjectId();
      await users.collection.insertMany([
        { _id: merged, withdraw_lock_seq: 4 },
        { _id: kept, withdraw_lock_seq: 7 },
      ]);
      const { permitId, at } = await consumedPermit(merged, 'tx-moved');
      await pointService.addPointsToUser(
        String(merged),
        3,
        0,
        'ad_reward',
        'ssv:tx-moved',
      );
      // The merge closes the member and moves its points to the kept account.
      await users.collection.updateOne(
        { _id: merged },
        { $set: { merged_into_user_id: kept } },
      );
      await points.collection.updateMany(
        { user_id: merged },
        { $set: { user_id: kept } },
      );

      const later = new Date(at.getTime() + 30 * MINUTE);
      await expect(service.settleUnsettledPermits(later)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        final: 1,
      });
      expect(
        await points.collection
          .find({}, { projection: { _id: 0, user_id: 1, idempotency_key: 1 } })
          .toArray(),
      ).toEqual([{ user_id: kept, idempotency_key: 'ssv:tx-moved' }]);
      expect(await lockSeqOf(merged)).toBe(4);
      expect(await lockSeqOf(kept)).toBe(7);
      expect(await settledAtOf(permitId)).toEqual(later);
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_settlement_final reason=key_conflict',
      );
    });

    it('pays one key sent twice at once in one row, and locks the member once', async () => {
      const member = new Types.ObjectId();
      await users.collection.insertOne({ _id: member, withdraw_lock_seq: 0 });

      const outcomes = await Promise.all(
        [0, 1].map(() =>
          pointService.addPointsUnderMemberLock(
            String(member),
            3,
            0,
            'ad_reward',
            'ssv:tx-twice',
          ),
        ),
      );

      expect([...outcomes].sort()).toEqual(['inserted', 'replayed']);
      expect(await points.countDocuments({})).toBe(1);
      expect(await lockSeqOf(member)).toBe(1);
    });

    it('waits out a merge that holds the member row, then writes nothing', async () => {
      const member = new Types.ObjectId();
      const kept = new Types.ObjectId();
      await users.collection.insertMany([
        { _id: member, withdraw_lock_seq: 0 },
        { _id: kept, withdraw_lock_seq: 0 },
      ]);
      const merge = await connection.startSession();
      try {
        merge.startTransaction();
        // The merge holds the member row: its pointer and lock bump are not
        // committed yet when the sweep's write starts.
        await users.collection.updateOne(
          { _id: member },
          {
            $set: { merged_into_user_id: kept },
            $inc: { withdraw_lock_seq: 1 },
          },
          { session: merge },
        );
        const credit = pointService.addPointsUnderMemberLock(
          String(member),
          3,
          0,
          'ad_reward',
          'ssv:tx-held',
        );
        await new Promise((resolve) => setTimeout(resolve, 250));
        await merge.commitTransaction();

        await expect(credit).resolves.toBe('merged');
      } finally {
        await merge.endSession();
      }
      expect(await points.countDocuments({})).toBe(0);
      // Only the merge's own bump: the refused write left no lock behind.
      expect(await lockSeqOf(member)).toBe(1);
    });
  },
);
