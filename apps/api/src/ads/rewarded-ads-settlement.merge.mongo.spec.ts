import { Logger } from '@nestjs/common';
import type {
  CommandFailedEvent,
  CommandStartedEvent,
  CommandSucceededEvent,
} from 'mongodb';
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
import { UNSETTLED_READ_MAX_MS } from './rewarded-ad-permit.port';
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
 * key paid before the merge never pays twice. The review of that round adds:
 * a merge pointer stored as `[null]`, which the lock's NOT_MERGED filter
 * matches, refused on the locked row; a closed member refused there when the
 * caller asks (the sweep does); the held merge proven by the driver's own
 * command events, not a timer; and the sweep's page read bounded on the
 * server. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MINUTE = 60_000;
const OUR_UNIT = 'ca-app-pub-1111/2222';
const NONE = { scanned: 0, settled: 0, final: 0, failed: 0, deferred: 0 };
/** What the sweep refuses: a closed member too (brief B, 11 Dec 2026). */
const SWEEP_REFUSALS = { closed: true };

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
          monitorCommands: true,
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

    /**
     * What the server answered the next member-row lock (`findAndModify` on
     * users) the driver sends: `ok`, or the refusal's code. Read from the
     * driver's command events, so a test waits on the server, not on a timer
     * (#9046 review).
     */
    function nextUsersLockAnswer(): Promise<'ok' | { code: unknown }> {
      const client = connection.getClient();
      const usersName = users.collection.collectionName;
      let requestId: number | undefined;
      return new Promise((resolve) => {
        function settle(answer: 'ok' | { code: unknown }) {
          client.off('commandStarted', started);
          client.off('commandSucceeded', succeeded);
          client.off('commandFailed', failed);
          resolve(answer);
        }
        function started(event: CommandStartedEvent) {
          if (
            requestId === undefined &&
            event.commandName === 'findAndModify' &&
            event.command.findAndModify === usersName
          ) {
            requestId = event.requestId;
          }
        }
        function succeeded(event: CommandSucceededEvent) {
          if (event.requestId === requestId) settle('ok');
        }
        function failed(event: CommandFailedEvent) {
          if (event.requestId === requestId) {
            settle({ code: (event.failure as { code?: unknown }).code });
          }
        }
        client.on('commandStarted', started);
        client.on('commandSucceeded', succeeded);
        client.on('commandFailed', failed);
      });
    }

    const creditUnderLock = (
      member: Types.ObjectId,
      key: string,
      refusals = SWEEP_REFUSALS,
    ) =>
      pointService.addPointsUnderMemberLock(
        String(member),
        3,
        0,
        'ad_reward',
        key,
        refusals,
      );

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
        [0, 1].map(() => creditUnderLock(member, 'ssv:tx-twice')),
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
        const firstTry = nextUsersLockAnswer();
        const credit = creditUnderLock(member, 'ssv:tx-held');
        // The lock's first try meets the row the merge holds: a write
        // conflict (112), which the transaction retries until the merge ends.
        await expect(firstTry).resolves.toEqual({ code: 112 });
        await merge.commitTransaction();

        await expect(credit).resolves.toBe('merged');
      } finally {
        await merge.endSession();
      }
      expect(await points.countDocuments({})).toBe(0);
      // Only the merge's own bump: the refused write left no lock behind.
      expect(await lockSeqOf(member)).toBe(1);
    });

    it('reads any stored merge pointer as merged, [null] included, and leaves no lock behind', async () => {
      // NOT_MERGED (`merged_into_user_id: null`) also matches [null], so that
      // row locks: the locked row's own pointer check refuses it, and the
      // refusal undoes the lock. The other values miss the lock filter.
      const pointers: unknown[] = [[null], '', 0, {}];
      for (const [n, pointer] of pointers.entries()) {
        const member = new Types.ObjectId();
        await users.collection.insertOne({
          _id: member,
          withdraw_lock_seq: 5,
          merged_into_user_id: pointer,
        });
        await expect(
          creditUnderLock(member, `ssv:tx-pointer-${n}`),
        ).resolves.toBe('merged');
        expect(await lockSeqOf(member)).toBe(5);
        await expect(
          pointService.memberMergeState(String(member)),
        ).resolves.toBe('merged');
      }
      expect(await points.countDocuments({})).toBe(0);
    });

    it('answers missing for a member the store lacks, and open for one never merged', async () => {
      const open = new Types.ObjectId();
      const gone = new Types.ObjectId();
      await users.collection.insertOne({
        _id: open,
        withdraw_lock_seq: 0,
        merged_into_user_id: null,
      });

      await expect(creditUnderLock(gone, 'ssv:tx-gone')).resolves.toBe(
        'missing',
      );
      await expect(pointService.memberMergeState(String(gone))).resolves.toBe(
        'missing',
      );
      await expect(pointService.memberMergeState(String(open))).resolves.toBe(
        'open',
      );
      expect(await points.countDocuments({})).toBe(0);
    });

    it('refuses a closed member on the locked row when asked, pays one when not, and replays a paid key first', async () => {
      const anonymized = new Types.ObjectId();
      const deleting = new Types.ObjectId();
      await users.collection.insertMany([
        { _id: anonymized, withdraw_lock_seq: 1, anonymized_at: new Date() },
        {
          _id: deleting,
          withdraw_lock_seq: 1,
          deletion_scheduled_for: new Date(),
        },
      ]);

      for (const member of [anonymized, deleting]) {
        const key = `ssv:tx-closed-${String(member)}`;
        await expect(creditUnderLock(member, key)).resolves.toBe('closed');
        expect(await lockSeqOf(member)).toBe(1);
        expect(await points.countDocuments({ user_id: member })).toBe(0);

        await expect(
          creditUnderLock(member, key, { closed: false }),
        ).resolves.toBe('inserted');
        expect(await lockSeqOf(member)).toBe(2);

        // Paid: the key replays before the closed refusal, and locks nothing.
        await expect(creditUnderLock(member, key)).resolves.toBe('replayed');
        expect(await lockSeqOf(member)).toBe(2);
        expect(await points.countDocuments({ user_id: member })).toBe(1);
      }
    });

    it('marks final a permit whose member was closed since the consume, and writes nothing', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const member = new Types.ObjectId();
      await users.collection.insertOne({ _id: member, withdraw_lock_seq: 2 });
      const { permitId, at } = await consumedPermit(member, 'tx-closed');
      await users.collection.updateOne(
        { _id: member },
        { $set: { deletion_scheduled_for: new Date() } },
      );

      const later = new Date(at.getTime() + 30 * MINUTE);
      await expect(service.settleUnsettledPermits(later)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        final: 1,
      });
      expect(await points.countDocuments({})).toBe(0);
      expect(await lockSeqOf(member)).toBe(2);
      expect(await settledAtOf(permitId)).toEqual(later);
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_settlement_final reason=member_closed',
      );
    });

    it("bounds the sweep's page read on the server", async () => {
      const permitsName = permitModel.collection.collectionName;
      const reads: CommandStartedEvent[] = [];
      const record = (event: CommandStartedEvent) => {
        if (
          event.commandName === 'find' &&
          event.command.find === permitsName
        ) {
          reads.push(event);
        }
      };
      const client = connection.getClient();
      client.on('commandStarted', record);
      try {
        await expect(
          service.settleUnsettledPermits(new Date()),
        ).resolves.toEqual(NONE);
      } finally {
        client.off('commandStarted', record);
      }
      expect(reads.map((read) => read.command.maxTimeMS)).toEqual([
        UNSETTLED_READ_MAX_MS,
      ]);
    });
  },
);
