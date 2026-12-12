import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import {
  describeRewardedAdPermitPortContract,
  describeRewardedAdPermitTransactionContract,
  inTransactionOf,
  type RewardedAdPermitContractHarness,
  type RewardedAdPermitTransactionHarness,
} from './rewarded-ad-permit.port.contract';
import { RewardedAdsService } from './rewarded-ads.service';
import {
  RewardedAdPermit,
  RewardedAdPermitSchema,
} from './schemas/rewarded-ad-permit.schema';

/**
 * #6395 Part 5: the rewarded-ad permit's port on a REAL MongoDB replica set,
 * with the schema's unique indexes built, so the fences the money path relies
 * on are the server's own. Skipped unless QA_LOCAL_MONGO_URI is a loopback
 * URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoRewardedAdPermitAdapter on a real MongoDB (#6395)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_rewarded_ad_permit_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let permits: Model<RewardedAdPermit>;
    let broken: Model<RewardedAdPermit>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      permits = connection.model(
        RewardedAdPermit.name,
        RewardedAdPermitSchema,
      ) as never;
      await permits.createCollection();
      // The four unique fences and the day index the API builds at boot.
      await permits.createIndexes();
      await createFailingView(
        connection,
        permits.collection.name,
        'rewarded_ad_permits_failing',
      );
      broken = connection.model(
        `${RewardedAdPermit.name}Failing`,
        RewardedAdPermitSchema,
        'rewarded_ad_permits_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const harness = (): RewardedAdPermitContractHarness => ({
      port: () => new MongoRewardedAdPermitAdapter(permits as never),
      reset: async () => {
        await permits.deleteMany({});
      },
      // The schema's timestamps are the store's own; findLastGranted's test
      // stores its updatedAt outside the port and reads it back through it.
      stored: () =>
        connection
          .collection(permits.collection.name)
          .find(
            {},
            { projection: { _id: 0, __v: 0, createdAt: 0, updatedAt: 0 } },
          )
          .toArray(),
      store: async (...rows) => {
        await connection.collection(permits.collection.name).insertMany(rows);
      },
      brokenPort: () => new MongoRewardedAdPermitAdapter(broken as never),
    });

    describeRewardedAdPermitPortContract('MongoDB', harness);

    describeRewardedAdPermitTransactionContract(
      'MongoDB',
      (): RewardedAdPermitTransactionHarness => ({
        ...harness(),
        inTransaction: (work, outcome) =>
          inTransactionOf(
            new MongoTransactionAdapter(connection),
            work,
            outcome,
          ),
      }),
    );

    describe('RewardedAdsService on its port', () => {
      const previous = { ...process.env };
      afterEach(() => {
        for (const key of Object.keys(process.env)) {
          if (!(key in previous)) delete process.env[key];
        }
        Object.assign(process.env, previous);
      });

      it('a daily-bonus SSV stores the key its mint used (ssv:<transaction id>) on the permit it consumes', async () => {
        // Defaults: one point an ad, five ads a day, no ad-unit allowlist.
        delete process.env.REWARDED_ADS_POINTS;
        delete process.env.REWARDED_ADS_DAILY_CAP;
        delete process.env.ADMOB_REWARDED_AD_UNIT_IDS;
        await permits.deleteMany({});
        const member = new Types.ObjectId('6550dd000000000000000001');
        const now = new Date('2026-11-15T05:00:00.000Z');
        const addPointsUnderMemberLock = jest
          .fn()
          .mockResolvedValue('inserted');
        const service = new RewardedAdsService(
          new MongoRewardedAdPermitAdapter(permits as never),
          { addPointsUnderMemberLock } as never,
          { verify: async (query: string) => JSON.parse(query) } as never,
          {} as never,
        );

        const { permitId } = await service.issuePermit(
          member.toHexString(),
          'daily_bonus',
          now,
        );
        await expect(
          service.handleSsv({
            queryString: JSON.stringify({
              custom_data: permitId,
              transaction_id: 'tx-key',
              user_id: member.toHexString(),
            }),
            now,
          }),
        ).resolves.toEqual({ ok: true, minted: true });

        expect(addPointsUnderMemberLock).toHaveBeenCalledTimes(1);
        const mintKey = addPointsUnderMemberLock.mock.calls[0][4];
        expect(mintKey).toBe('ssv:tx-key');
        await expect(
          connection
            .collection(permits.collection.name)
            .findOne({ permit_id: permitId }),
        ).resolves.toMatchObject({
          status: 'consumed',
          ssv_transaction_id: 'tx-key',
          point_idempotency_key: mintKey,
          // C1: the amount is fixed at consume, and the permit is marked
          // settled once its points are written.
          reward_points: 1,
          points_settled_at: now,
        });
      });
    });

    it('keeps the permit collection, its four unique fences and the day index', async () => {
      expect(permits.collection.name).toBe('rewarded_ad_permits');
      const indexes = await permits.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_rewarded_ad_permit_id',
            key: { permit_id: 1 },
            unique: true,
          }),
          expect.objectContaining({
            name: 'uniq_rewarded_ad_issued_permit_per_user',
            key: { user_id: 1 },
            unique: true,
            partialFilterExpression: { status: 'issued' },
          }),
          expect.objectContaining({
            name: 'uniq_rewarded_ad_ssv_transaction_id',
            key: { ssv_transaction_id: 1 },
            unique: true,
            partialFilterExpression: {
              ssv_transaction_id: { $type: 'string', $gt: '' },
            },
          }),
          expect.objectContaining({
            key: { user_id: 1, day_key: 1, status: 1 },
          }),
          expect.objectContaining({
            name: 'uniq_rewarded_ad_consumed_grant',
            key: { grant_key: 1 },
            unique: true,
            partialFilterExpression: {
              status: 'consumed',
              grant_key: { $type: 'string', $gt: '' },
            },
          }),
        ]),
      );
    });
  },
);
