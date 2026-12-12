import { Logger } from '@nestjs/common';
import type {
  CommandFailedEvent,
  CommandStartedEvent,
  CommandSucceededEvent,
} from 'mongodb';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { MongoPointStoreAdapter } from 'src/point/point-store.mongo.adapter';
import type {
  MemberLockedCreditRecord,
  MemberLockedCreditRefusals,
} from 'src/point/point-store.port';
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
 * caller asks (the sweep does, and the callback too since the founder's
 * 12 Dec 2026 decision); the held merge proven by the driver's own command
 * events, not a timer; and the sweep's page read bounded on the server.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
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
     * (#9046 review). `stop` removes the listeners whether or not an answer
     * came, so a test that gives up on it leaves none behind.
     */
    function nextUsersLockAnswer(): {
      answer: Promise<'ok' | { code: unknown }>;
      stop: () => void;
    } {
      const client = connection.getClient();
      const usersName = users.collection.collectionName;
      let requestId: number | undefined;
      const stop = () => {
        client.off('commandStarted', started);
        client.off('commandSucceeded', succeeded);
        client.off('commandFailed', failed);
      };
      let settle: (answer: 'ok' | { code: unknown }) => void = () => undefined;
      const answer = new Promise<'ok' | { code: unknown }>((resolve) => {
        settle = (value) => {
          stop();
          resolve(value);
        };
      });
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
      return { answer, stop };
    }

    const creditUnderLock = (
      member: Types.ObjectId,
      key: string,
      refusals: MemberLockedCreditRefusals = SWEEP_REFUSALS,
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

    it('rolls the lock back with a point insert that fails after it is written, and the same key then pays once (#9046 review)', async () => {
      const member = new Types.ObjectId();
      await users.collection.insertOne({ _id: member, withdraw_lock_seq: 3 });
      const create = points.create.bind(points) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      // The insert lands in the transaction, then the write fails.
      const failAfterInsert = jest
        .spyOn(points, 'create')
        .mockImplementation((async (...args: unknown[]) => {
          await create(...args);
          throw new Error('failed after the insert');
        }) as never);

      await expect(creditUnderLock(member, 'ssv:tx-rollback')).rejects.toThrow(
        'failed after the insert',
      );
      expect(failAfterInsert).toHaveBeenCalledTimes(1);
      // Neither the row nor the lock bump stays.
      expect(await points.countDocuments({})).toBe(0);
      expect(await lockSeqOf(member)).toBe(3);

      failAfterInsert.mockRestore();
      await expect(creditUnderLock(member, 'ssv:tx-rollback')).resolves.toBe(
        'inserted',
      );
      expect(await points.countDocuments({})).toBe(1);
      expect(await lockSeqOf(member)).toBe(4);
    });

    it("marks a permit whose write ran its attempt again and replayed a key paid in between: the first attempt's paid mark rolled back with it (#9164 review)", async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const member = new Types.ObjectId();
      await users.collection.insertOne({ _id: member, withdraw_lock_seq: 5 });
      const { permitId, at } = await consumedPermit(member, 'tx-retried');
      const mark = permits.markSettled.bind(permits);
      const ended: string[] = [];
      jest
        .spyOn(permits, 'markSettled')
        .mockImplementation(async (id, markedAt, reason, tx) => {
          await mark(id, markedAt, reason, tx);
          if (tx === null || ended.length > 0) return;
          // The server ends the attempt's transaction once its paid mark is
          // written: its commit then fails as transient (NoSuchTransaction),
          // and the driver runs the attempt again. The row, the lock bump
          // and the mark roll back.
          await connection.db!.admin().command({
            killSessions: [mongoSessionOf(tx).id],
          });
          ended.push(id);
          // A writer of an older release pays the key before the attempt
          // runs again, and writes no mark.
          await pointService.addPointsToUser(
            String(member),
            3,
            0,
            'ad_reward',
            'ssv:tx-retried',
          );
        });

      const later = new Date(at.getTime() + 30 * MINUTE);
      await expect(service.settleUnsettledPermits(later)).resolves.toEqual({
        ...NONE,
        scanned: 1,
        settled: 1,
      });
      expect(ended).toEqual([permitId]);
      expect(
        await points.countDocuments({ idempotency_key: 'ssv:tx-retried' }),
      ).toBe(1);
      // The attempt run again replayed the key before the lock; the first
      // attempt's bump rolled back.
      expect(await lockSeqOf(member)).toBe(5);
      // The sweep's own mark, written after the replay.
      expect(await settledAtOf(permitId)).toEqual(later);
      expect(error).not.toHaveBeenCalled();
    });

    it('waits out a merge that holds the member row, then writes nothing', async () => {
      const member = new Types.ObjectId();
      const kept = new Types.ObjectId();
      await users.collection.insertMany([
        { _id: member, withdraw_lock_seq: 0 },
        { _id: kept, withdraw_lock_seq: 0 },
      ]);
      const merge = await connection.startSession();
      // The credit's answer, whatever it is, so the test never waits on a
      // promise that cannot settle, and never leaves the credit running.
      let credit: Promise<{ value: unknown } | { error: unknown }> | undefined;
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
        credit = creditUnderLock(member, 'ssv:tx-held').then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
        try {
          // The lock's first try meets the row the merge holds: a write
          // conflict (112), which the transaction retries until the merge
          // ends. A credit that answers first never met the held row.
          await expect(
            Promise.race([
              firstTry.answer,
              credit.then((early) => ({ answeredFirst: early })),
            ]),
          ).resolves.toEqual({ code: 112 });
        } finally {
          firstTry.stop();
        }
        await merge.commitTransaction();

        await expect(credit).resolves.toEqual({ value: 'merged' });
      } finally {
        await merge.endSession();
        await credit;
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

    it('marks final a permit whose member was closed since the consume, and writes no points: the refusal stored under one lock', async () => {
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
      // One lock, committed with the refusal it stored (#9095 follow-up).
      expect(await lockSeqOf(member)).toBe(3);
      expect(await settledAtOf(permitId)).toEqual(later);
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_settlement_final reason=member_closed',
      );
    });

    it('refuses at the callback a member closed since the ad started, as the sweep does: no points written, the refusal stored under one lock, the permit marked; a key paid before the close replays (founder, 12 Dec 2026)', async () => {
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      // The callback's own verifier reads the test's query as Google's.
      const callback = new RewardedAdsService(
        permits,
        pointService,
        {
          verify: jest.fn(async (query: string) => JSON.parse(query)),
        } as never,
        new RewardedAdsDoubleService(
          new MongoAdDoubleLedgerAdapter(points as never),
          permits,
        ),
      );
      const ssv = (member: Types.ObjectId, permitId: string, tx: string) =>
        callback.handleSsv({
          queryString: JSON.stringify({
            custom_data: permitId,
            transaction_id: tx,
            user_id: String(member),
            ad_unit: OUR_UNIT,
          }),
        });
      const issued = async (member: Types.ObjectId) =>
        (await callback.issuePermit(String(member), 'daily_bonus', new Date()))
          .permitId;
      const permitOf = (permitId: string) =>
        permitModel.collection.findOne({ permit_id: permitId });

      const anonymized = new Types.ObjectId();
      const deleting = new Types.ObjectId();
      const open = new Types.ObjectId();
      await users.collection.insertMany([
        { _id: anonymized, withdraw_lock_seq: 1 },
        { _id: deleting, withdraw_lock_seq: 1 },
        { _id: open, withdraw_lock_seq: 1 },
      ]);
      const anonymizedPermit = await issued(anonymized);
      const deletingPermit = await issued(deleting);
      const openPermit = await issued(open);
      await users.collection.updateOne(
        { _id: anonymized },
        { $set: { anonymized_at: new Date() } },
      );
      await users.collection.updateOne(
        { _id: deleting },
        { $set: { deletion_scheduled_for: new Date() } },
      );

      const unpaid = { ok: true, minted: false, reason: 'member_closed' };
      for (const [member, permitId, tx] of [
        [anonymized, anonymizedPermit, 'tx-anonymized'],
        [deleting, deletingPermit, 'tx-deleting'],
      ] as const) {
        await expect(ssv(member, permitId, tx)).resolves.toEqual(unpaid);
        // Google's retry gets the same answer.
        await expect(ssv(member, permitId, tx)).resolves.toEqual(unpaid);
        expect(await points.countDocuments({ user_id: member })).toBe(0);
        // One lock, committed with the refusal it stored (#9095 follow-up);
        // the retry reads the refusal and takes none.
        expect(await lockSeqOf(member)).toBe(2);
        expect(await permitOf(permitId)).toMatchObject({
          status: 'consumed',
          points_settled_at: expect.any(Date),
          points_settled_reason: 'member_closed',
        });
      }
      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_ssv_unpaid reason=member_closed',
      );

      // An open member is paid; closed after, the retry replays the paid key.
      await expect(ssv(open, openPermit, 'tx-open')).resolves.toEqual({
        ok: true,
        minted: true,
      });
      expect(await lockSeqOf(open)).toBe(2);
      await users.collection.updateOne(
        { _id: open },
        { $set: { deletion_scheduled_for: new Date() } },
      );
      await expect(ssv(open, openPermit, 'tx-open')).resolves.toEqual({
        ok: true,
        minted: true,
        replay: true,
      });
      expect(await points.countDocuments({ user_id: open })).toBe(1);
      expect(await lockSeqOf(open)).toBe(2);
      expect(await permitOf(openPermit)).not.toHaveProperty(
        'points_settled_reason',
      );

      // The sweep leaves every permit the callback marked.
      await expect(
        service.settleUnsettledPermits(new Date(Date.now() + 30 * MINUTE)),
      ).resolves.toEqual(NONE);
      expect(await points.countDocuments({})).toBe(1);
    });

    it('keeps a closed refusal final after the member cancels the deletion, refuses a closure stored as text, and reports only a paid ad as the last grant (founder, 12 Dec 2026, #9095)', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const callback = new RewardedAdsService(
        permits,
        pointService,
        {
          verify: jest.fn(async (query: string) => JSON.parse(query)),
        } as never,
        new RewardedAdsDoubleService(
          new MongoAdDoubleLedgerAdapter(points as never),
          permits,
        ),
      );
      const ssv = (member: Types.ObjectId, permitId: string, tx: string) =>
        callback.handleSsv({
          queryString: JSON.stringify({
            custom_data: permitId,
            transaction_id: tx,
            user_id: String(member),
            ad_unit: OUR_UNIT,
          }),
        });
      const issued = async (member: Types.ObjectId) =>
        (await callback.issuePermit(String(member), 'daily_bonus', new Date()))
          .permitId;

      const reopened = new Types.ObjectId();
      const textClosed = new Types.ObjectId();
      await users.collection.insertMany([
        { _id: reopened, withdraw_lock_seq: 1 },
        { _id: textClosed, withdraw_lock_seq: 1 },
      ]);
      const reopenedPermit = await issued(reopened);
      const textPermit = await issued(textClosed);
      await users.collection.updateOne(
        { _id: reopened },
        { $set: { deletion_scheduled_for: new Date() } },
      );
      // A legacy closure value: any stored value counts, a date as text too.
      await users.collection.updateOne(
        { _id: textClosed },
        { $set: { deletion_scheduled_for: '2027-01-01' } },
      );

      const unpaid = { ok: true, minted: false, reason: 'member_closed' };
      await expect(
        ssv(reopened, reopenedPermit, 'tx-reopened'),
      ).resolves.toEqual(unpaid);
      await expect(ssv(textClosed, textPermit, 'tx-text')).resolves.toEqual(
        unpaid,
      );
      // The member cancels the deletion: open again, yet the refusal stands.
      await users.collection.updateOne(
        { _id: reopened },
        { $unset: { deletion_scheduled_for: '' } },
      );
      await expect(
        ssv(reopened, reopenedPermit, 'tx-reopened'),
      ).resolves.toEqual(unpaid);
      expect(await points.countDocuments({ user_id: reopened })).toBe(0);
      expect(await points.countDocuments({ user_id: textClosed })).toBe(0);
      expect(await lockSeqOf(reopened)).toBe(2);
      expect(await lockSeqOf(textClosed)).toBe(2);
      await expect(callback.getStatus(String(reopened))).resolves.toMatchObject(
        { lastGrantAt: null },
      );

      // Its next ad, now open, pays, and is the last grant, at its consume time.
      const paidPermit = await issued(reopened);
      await expect(ssv(reopened, paidPermit, 'tx-paid')).resolves.toEqual({
        ok: true,
        minted: true,
      });
      const paid = await permitModel.collection.findOne({
        permit_id: paidPermit,
      });
      expect(paid?.updatedAt).toBeInstanceOf(Date);
      await expect(callback.getStatus(String(reopened))).resolves.toMatchObject(
        {
          lastGrantAt: (paid!.updatedAt as Date).toISOString(),
        },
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

    it('reads a page through its index, in index order, however much settled history the collection keeps (#9046 review)', async () => {
      const permitsName = permitModel.collection.collectionName;
      const old = new Date(Date.now() - 60 * MINUTE);
      const permitDoc = (
        id: string,
        status: string,
        extra: Record<string, unknown>,
      ) => ({
        permit_id: id,
        user_id: new Types.ObjectId(),
        placement_id: 'daily_bonus',
        status,
        day_key: '2026-12-12',
        expires_at: old,
        createdAt: old,
        updatedAt: old,
        ...extra,
      });
      const history = [
        ...Array.from({ length: 300 }, (_, n) =>
          permitDoc(`settled-${n}`, 'consumed', {
            ssv_transaction_id: `tx-settled-${n}`,
            point_idempotency_key: `ssv:tx-settled-${n}`,
            points_settled_at: old,
            updatedAt: new Date(old.getTime() + n),
          }),
        ),
        ...Array.from({ length: 30 }, (_, n) =>
          permitDoc(`issued-${n}`, 'issued', {}),
        ),
        ...Array.from({ length: 3 }, (_, n) =>
          permitDoc(`unsettled-${n}`, 'consumed', {
            ssv_transaction_id: `tx-unsettled-${n}`,
            point_idempotency_key: `ssv:tx-unsettled-${n}`,
            updatedAt: new Date(old.getTime() + 500 + n),
          }),
        ),
      ];
      await permitModel.collection.insertMany(history);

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
      let page: Awaited<ReturnType<typeof permits.findUnsettled>>;
      try {
        page = await permits.findUnsettled(
          { updatedAt: new Date(0), permitId: '' },
          new Date(),
          100,
        );
      } finally {
        client.off('commandStarted', record);
      }
      expect(page.map((permit) => permit.permit_id)).toEqual([
        'unsettled-0',
        'unsettled-1',
        'unsettled-2',
      ]);
      expect(reads).toHaveLength(1);

      // Explain the very command the adapter sent.
      const { find, filter, sort, limit } = reads[0].command;
      const explained = await connection.db!.command({
        explain: { find, filter, sort, limit },
        verbosity: 'executionStats',
      });
      const stages: Array<{ stage: string; indexName?: string }> = [];
      const walk = (node: unknown): void => {
        if (Array.isArray(node)) {
          node.forEach(walk);
          return;
        }
        if (node === null || typeof node !== 'object') return;
        const plan = node as Record<string, unknown>;
        if (typeof plan.stage === 'string') {
          stages.push({
            stage: plan.stage,
            indexName:
              typeof plan.indexName === 'string' ? plan.indexName : undefined,
          });
        }
        Object.values(plan).forEach(walk);
      };
      walk((explained.queryPlanner as { winningPlan: unknown }).winningPlan);
      const scans = stages.filter((stage) => stage.stage === 'IXSCAN');
      expect(scans.length).toBeGreaterThan(0);
      expect(
        scans.every(
          (scan) => scan.indexName === 'idx_rewarded_ad_permit_unsettled',
        ),
      ).toBe(true);
      // The index gives the order: no sort in memory.
      expect(stages.map((stage) => stage.stage)).not.toContain('SORT');
      const stats = explained.executionStats as {
        nReturned: number;
        totalDocsExamined: number;
        totalKeysExamined: number;
      };
      expect(stats.nReturned).toBe(3);
      // Only the unsettled permits are read, not the 330 others.
      expect(stats.totalDocsExamined).toBeLessThanOrEqual(5);
      expect(stats.totalKeysExamined).toBeLessThanOrEqual(10);
    });

    // The founder's choice of 12 Dec 2026 (#9095 follow-up): the refusal
    // residuals close. A refusal stored while another delivery, or the
    // sweep, was between its refusal check and its locked write is read
    // again in that write's own transaction, which a write to the member
    // row orders against the refusal's.
    describe('a refusal stored while another write was on its way (#9095 follow-up)', () => {
      const unpaid = { ok: true, minted: false, reason: 'member_closed' };

      /** The callback, whose verifier reads the test's query as Google's. */
      function callbackService() {
        const callback = new RewardedAdsService(
          permits,
          pointService,
          {
            verify: jest.fn(async (query: string) => JSON.parse(query)),
          } as never,
          new RewardedAdsDoubleService(
            new MongoAdDoubleLedgerAdapter(points as never),
            permits,
          ),
        );
        const ssv = (member: Types.ObjectId, permitId: string, tx: string) =>
          callback.handleSsv({
            queryString: JSON.stringify({
              custom_data: permitId,
              transaction_id: tx,
              user_id: String(member),
              ad_unit: OUR_UNIT,
            }),
          });
        return { callback, ssv };
      }

      function deferred(): { promise: Promise<void>; resolve: () => void } {
        let resolve: () => void = () => undefined;
        const promise = new Promise<void>((settle) => {
          resolve = settle;
        });
        return { promise, resolve };
      }

      const reasonOf = async (permitId: string) =>
        (
          (await permitModel.collection.findOne({ permit_id: permitId })) as {
            points_settled_reason?: string;
          } | null
        )?.points_settled_reason;

      it("pays nothing on Google's retry that read no refusal before the first delivery stored one, though the member cancelled the deletion before the retry wrote", async () => {
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const { callback, ssv } = callbackService();
        const member = new Types.ObjectId();
        await users.collection.insertOne({ _id: member, withdraw_lock_seq: 1 });
        const { permitId } = await callback.issuePermit(
          String(member),
          'daily_bonus',
          new Date(),
        );
        await users.collection.updateOne(
          { _id: member },
          { $set: { deletion_scheduled_for: new Date() } },
        );
        const tx = 'tx-two-deliveries';

        // The first delivery waits once it has consumed the permit.
        const consumed = deferred();
        const goOn = deferred();
        const consume = permits.consumeDailyBonus.bind(permits);
        jest
          .spyOn(permits, 'consumeDailyBonus')
          .mockImplementationOnce(async (...args) => {
            const claimed = await consume(...args);
            consumed.resolve();
            await goOn.promise;
            return claimed;
          });
        const first = ssv(member, permitId, tx);
        await consumed.promise;

        // Google's retry reads no refusal yet. Before it writes, the first
        // delivery refuses the closed member and answers, and then the
        // member cancels the deletion.
        let firstAnswer: unknown;
        const read = permits.findSettledReason.bind(permits);
        jest
          .spyOn(permits, 'findSettledReason')
          .mockImplementationOnce(async (...args) => {
            const before = await read(...args);
            goOn.resolve();
            firstAnswer = await first;
            await users.collection.updateOne(
              { _id: member },
              { $unset: { deletion_scheduled_for: '' } },
            );
            return before;
          });
        const retry = await ssv(member, permitId, tx);

        expect(firstAnswer).toEqual(unpaid);
        expect(retry).toEqual(unpaid);
        expect(await points.countDocuments({ user_id: member })).toBe(0);
        expect(await reasonOf(permitId)).toBe('member_closed');
      });

      it('pays nothing in the sweep over a refusal a retried callback stored after the sweep read none, and adds no lock bump of its own, though the member cancelled the deletion before the sweep wrote (CodeRabbit on #9095)', async () => {
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const { ssv } = callbackService();
        const member = new Types.ObjectId();
        await users.collection.insertOne({ _id: member, withdraw_lock_seq: 1 });
        const tx = 'tx-sweep-race';
        const { permitId, at } = await consumedPermit(member, tx);
        await users.collection.updateOne(
          { _id: member },
          { $set: { deletion_scheduled_for: new Date() } },
        );

        // The sweep reads no refusal. Before it writes, Google's retry
        // refuses the closed member and answers, and then the member
        // cancels the deletion.
        let retryAnswer: unknown;
        let lockAfterRetry: number | undefined;
        const read = permits.findSettledReason.bind(permits);
        jest
          .spyOn(permits, 'findSettledReason')
          .mockImplementationOnce(async (...args) => {
            const before = await read(...args);
            retryAnswer = await ssv(member, permitId, tx);
            lockAfterRetry = await lockSeqOf(member);
            await users.collection.updateOne(
              { _id: member },
              { $unset: { deletion_scheduled_for: '' } },
            );
            return before;
          });
        await expect(
          service.settleUnsettledPermits(new Date(at.getTime() + 30 * MINUTE)),
        ).resolves.toEqual({ ...NONE, scanned: 1, final: 1 });

        expect(retryAnswer).toEqual(unpaid);
        expect(await points.countDocuments({ user_id: member })).toBe(0);
        expect(await reasonOf(permitId)).toBe('member_closed');
        // The sweep's own write rolled its lock back.
        expect(await lockSeqOf(member)).toBe(lockAfterRetry);
        expect(warn).toHaveBeenCalledWith(
          'rewarded_ads_settlement_refusal_stands reason=member_closed',
        );
      });

      it('reports a paid ad as the last grant though the mark after the write fails: the paid mark commits with the points (CodeRabbit on #9095)', async () => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const { callback, ssv } = callbackService();
        const member = new Types.ObjectId();
        await users.collection.insertOne({ _id: member, withdraw_lock_seq: 1 });
        const { permitId } = await callback.issuePermit(
          String(member),
          'daily_bonus',
          new Date(),
        );
        // Only a mark outside the write's transaction fails.
        const mark = permits.markSettled.bind(permits);
        jest
          .spyOn(permits, 'markSettled')
          .mockImplementation(async (...args) =>
            args[3]
              ? mark(...args)
              : Promise.reject(new Error('settle store down')),
          );

        await expect(ssv(member, permitId, 'tx-paid-mark')).resolves.toEqual({
          ok: true,
          minted: true,
        });
        expect(await points.countDocuments({ user_id: member })).toBe(1);
        expect(await settledAtOf(permitId)).toBeInstanceOf(Date);
        expect(await reasonOf(permitId)).toBeUndefined();
        const paid = await permitModel.collection.findOne({
          permit_id: permitId,
        });
        await expect(callback.getStatus(String(member))).resolves.toMatchObject(
          { lastGrantAt: (paid!.updatedAt as Date).toISOString() },
        );
      });

      it('writes no points when the paid mark cannot be written with them, and pays on the retry', async () => {
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const { callback, ssv } = callbackService();
        const member = new Types.ObjectId();
        await users.collection.insertOne({ _id: member, withdraw_lock_seq: 1 });
        const { permitId } = await callback.issuePermit(
          String(member),
          'daily_bonus',
          new Date(),
        );
        const mark = permits.markSettled.bind(permits);
        jest
          .spyOn(permits, 'markSettled')
          .mockImplementationOnce(async (...args) =>
            args[3]
              ? Promise.reject(new Error('settle store down'))
              : mark(...args),
          );

        await expect(
          ssv(member, permitId, 'tx-paid-mark-fails'),
        ).rejects.toThrow('settle store down');
        expect(await points.countDocuments({ user_id: member })).toBe(0);
        expect(await lockSeqOf(member)).toBe(1);
        expect(await settledAtOf(permitId)).toBeUndefined();

        await expect(
          ssv(member, permitId, 'tx-paid-mark-fails'),
        ).resolves.toEqual({ ok: true, minted: true, replay: true });
        expect(await points.countDocuments({ user_id: member })).toBe(1);
        expect(await settledAtOf(permitId)).toBeInstanceOf(Date);
        expect(await reasonOf(permitId)).toBeUndefined();
      });

      it('counts a permit the sweep paid as settled though a mark after the write would fail: the paid mark committed with the points (#9164 review)', async () => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const member = new Types.ObjectId();
        await users.collection.insertOne({ _id: member, withdraw_lock_seq: 1 });
        const { permitId, at } = await consumedPermit(
          member,
          'tx-sweep-paid-mark',
        );
        // Only a mark outside the write's transaction fails.
        const mark = permits.markSettled.bind(permits);
        const marks = jest
          .spyOn(permits, 'markSettled')
          .mockImplementation(async (...args) =>
            args[3]
              ? mark(...args)
              : Promise.reject(new Error('settle store down')),
          );

        await expect(
          service.settleUnsettledPermits(new Date(at.getTime() + 30 * MINUTE)),
        ).resolves.toEqual({ ...NONE, scanned: 1, settled: 1 });
        expect(await points.countDocuments({ user_id: member })).toBe(1);
        expect(await settledAtOf(permitId)).toBeInstanceOf(Date);
        expect(await reasonOf(permitId)).toBeUndefined();
        // One mark, in the write's transaction; none after it.
        expect(marks.mock.calls.map((args) => args[3] !== null)).toEqual([
          true,
        ]);
        expect(warn).not.toHaveBeenCalled();
      });
    });

    // The point store's side of the follow-up: the record the rewarded-ad
    // writers pass is read and written in the locked credit's own
    // transaction, on a replica set (#9095 follow-up).
    describe('the permit record a rewarded-ad credit passes, on a replica set (#9095 follow-up)', () => {
      const probes = () => connection.collection('credit_record_probes');

      /**
       * A permit's record, kept in a collection of its own, so the test sees
       * what commits with the credit and what rolls back with it. Each step
       * runs in the session the credit's token names; a step set to fail
       * writes first.
       */
      function recordOf(
        id: string,
        fails: { store?: Error; mark?: Error } = {},
      ) {
        const seen = { reads: 0 };
        const sessionOf = (tx: TransactionToken | null) => {
          if (!tx) throw new Error('the locked credit passes its transaction');
          return mongoSessionOf(tx);
        };
        const record: MemberLockedCreditRecord = {
          async refusedBefore(tx) {
            seen.reads += 1;
            const row = await probes().findOne(
              { probe_id: id },
              { session: sessionOf(tx) },
            );
            return typeof row?.reason === 'string';
          },
          async storeClosedRefusal(tx) {
            await probes().insertOne(
              { probe_id: id, reason: 'member_closed', paid: false },
              { session: sessionOf(tx) },
            );
            if (fails.store) throw fails.store;
          },
          async markPaid(tx) {
            await probes().insertOne(
              { probe_id: id, reason: null, paid: true },
              { session: sessionOf(tx) },
            );
            if (fails.mark) throw fails.mark;
          },
        };
        return { record, seen };
      }

      const stateOf = async (id: string) => {
        const row = await probes().findOne({ probe_id: id });
        return row ? { reason: row.reason, paid: row.paid } : null;
      };
      const rowsUnder = (key: string) =>
        points.countDocuments({ idempotency_key: key });

      beforeAll(async () => {
        // Made outside any transaction, before a credit writes to it.
        await connection.createCollection('credit_record_probes');
      });

      it('refuses a credit whose record holds a refusal, read in its transaction, though the member is open now: nothing written, no lock bump', async () => {
        const member = new Types.ObjectId();
        await users.collection.insertOne({ _id: member, withdraw_lock_seq: 1 });
        await probes().insertOne({
          probe_id: 'permit-refused',
          reason: 'member_closed',
          paid: false,
        });

        // A caller that refuses no closed member reads the record as well.
        for (const closed of [true, false]) {
          const { record, seen } = recordOf('permit-refused');
          await expect(
            creditUnderLock(member, 'ssv:rec-refused', { closed, record }),
          ).resolves.toBe('refused');
          expect(seen.reads).toBe(1);
        }
        expect(await lockSeqOf(member)).toBe(1);
        expect(await rowsUnder('ssv:rec-refused')).toBe(0);
      });

      it("stores a closed member's refusal with the lock bump in one transaction, and the next credit of the record reads it after the member reopens", async () => {
        const member = new Types.ObjectId();
        await users.collection.insertOne({
          _id: member,
          withdraw_lock_seq: 1,
          deletion_scheduled_for: new Date(),
        });

        await expect(
          creditUnderLock(member, 'ssv:rec-closed', {
            closed: true,
            record: recordOf('permit-closed').record,
          }),
        ).resolves.toBe('closed');
        expect(await lockSeqOf(member)).toBe(2);
        expect(await stateOf('permit-closed')).toEqual({
          reason: 'member_closed',
          paid: false,
        });

        await users.collection.updateOne(
          { _id: member },
          { $set: { deletion_scheduled_for: null } },
        );
        await expect(
          creditUnderLock(member, 'ssv:rec-closed', {
            closed: true,
            record: recordOf('permit-closed').record,
          }),
        ).resolves.toBe('refused');
        expect(await lockSeqOf(member)).toBe(2);
        expect(await rowsUnder('ssv:rec-closed')).toBe(0);
      });

      it("rolls the lock bump back and rejects with the store's own error when a closed member's refusal cannot be stored", async () => {
        const member = new Types.ObjectId();
        await users.collection.insertOne({
          _id: member,
          withdraw_lock_seq: 1,
          deletion_scheduled_for: new Date(),
        });
        const failure = new Error('refusal store failed');

        await expect(
          creditUnderLock(member, 'ssv:rec-unstored', {
            closed: true,
            record: recordOf('permit-unstored', { store: failure }).record,
          }),
        ).rejects.toBe(failure);
        expect(await lockSeqOf(member)).toBe(1);
        expect(await stateOf('permit-unstored')).toBeNull();
        expect(await rowsUnder('ssv:rec-unstored')).toBe(0);
      });

      it("writes the paid mark with the points, and neither when the mark fails, rejecting with the mark's own error", async () => {
        const member = new Types.ObjectId();
        await users.collection.insertOne({ _id: member, withdraw_lock_seq: 0 });

        await expect(
          creditUnderLock(member, 'ssv:rec-paid', {
            closed: true,
            record: recordOf('permit-paid').record,
          }),
        ).resolves.toBe('inserted');
        expect(await stateOf('permit-paid')).toEqual({
          reason: null,
          paid: true,
        });
        expect(await lockSeqOf(member)).toBe(1);

        const failure = new Error('paid mark failed');
        await expect(
          creditUnderLock(member, 'ssv:rec-unmarked', {
            closed: true,
            record: recordOf('permit-unmarked', { mark: failure }).record,
          }),
        ).rejects.toBe(failure);
        expect(await rowsUnder('ssv:rec-unmarked')).toBe(0);
        expect(await stateOf('permit-unmarked')).toBeNull();
        expect(await lockSeqOf(member)).toBe(1);

        // The retry pays, with its mark.
        await expect(
          creditUnderLock(member, 'ssv:rec-unmarked', {
            closed: true,
            record: recordOf('permit-unmarked').record,
          }),
        ).resolves.toBe('inserted');
        expect(await stateOf('permit-unmarked')).toEqual({
          reason: null,
          paid: true,
        });
        expect(await lockSeqOf(member)).toBe(2);
      });

      it('answers a key paid before the credit as the replay, and never reads or writes the record', async () => {
        const member = new Types.ObjectId();
        await users.collection.insertOne({ _id: member, withdraw_lock_seq: 1 });
        await expect(creditUnderLock(member, 'ssv:rec-replay')).resolves.toBe(
          'inserted',
        );
        await probes().insertOne({
          probe_id: 'permit-replay',
          reason: 'member_closed',
          paid: false,
        });

        const { record, seen } = recordOf('permit-replay');
        await expect(
          creditUnderLock(member, 'ssv:rec-replay', { closed: true, record }),
        ).resolves.toBe('replayed');
        expect(seen.reads).toBe(0);
        expect(await stateOf('permit-replay')).toEqual({
          reason: 'member_closed',
          paid: false,
        });
        expect(await lockSeqOf(member)).toBe(2);
        expect(await rowsUnder('ssv:rec-replay')).toBe(1);
      });

      it('reads a refusal a rival credit of the record committed while this one met its held member row, though the member reopened by then', async () => {
        const member = new Types.ObjectId();
        await users.collection.insertOne({
          _id: member,
          withdraw_lock_seq: 2,
          deletion_scheduled_for: new Date(),
        });
        const rival = await connection.startSession();
        // The credit's answer, whatever it is, so the test never waits on a
        // promise that cannot settle, and never leaves the credit running.
        let credit:
          Promise<{ value: unknown } | { error: unknown }> | undefined;
        const { record, seen } = recordOf('permit-raced');
        try {
          rival.startTransaction();
          // A rival credit of the same record holds the member row: its lock
          // bump and stored refusal are not committed yet, and the member's
          // reopen commits with them.
          await users.collection.updateOne(
            { _id: member },
            {
              $inc: { withdraw_lock_seq: 1 },
              $set: { deletion_scheduled_for: null },
            },
            { session: rival },
          );
          await probes().insertOne(
            { probe_id: 'permit-raced', reason: 'member_closed', paid: false },
            { session: rival },
          );
          const firstTry = nextUsersLockAnswer();
          credit = creditUnderLock(member, 'ssv:rec-raced', {
            closed: true,
            record,
          }).then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
          try {
            // The lock's first try meets the row the rival holds: a write
            // conflict (112), which the transaction retries until the rival
            // ends. A credit that answers first never met the held row.
            await expect(
              Promise.race([
                firstTry.answer,
                credit.then((early) => ({ answeredFirst: early })),
              ]),
            ).resolves.toEqual({ code: 112 });
          } finally {
            firstTry.stop();
          }
          await rival.commitTransaction();

          await expect(credit).resolves.toEqual({ value: 'refused' });
        } finally {
          await rival.endSession();
          await credit;
        }
        expect(seen.reads).toBe(1);
        // Only the rival's bump: the refused credit rolled its own back.
        expect(await lockSeqOf(member)).toBe(3);
        expect(await rowsUnder('ssv:rec-raced')).toBe(0);
      });
    });
  },
);
