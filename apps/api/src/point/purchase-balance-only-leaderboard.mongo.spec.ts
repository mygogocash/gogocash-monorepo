import mongoose, { Connection, Model, Types } from 'mongoose';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { Point, PointSchema } from './schemas/point.schema';
import { PointService } from './point.service';
import { MongoPointLedgerReadAdapter } from './point-ledger-read.mongo.adapter';

/*
 * #3100 slice 3: closed leaderboard months stay frozen, so the payout repair
 * credits balances only. This runs the legacy monthly leaderboard aggregation
 * against real collections: a purchase credit counts in the month the purchase
 * was made, and a balance-only credit counts in no month.
 */

const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

suite(
  '#3100 slice 3: the legacy monthly leaderboard never counts a balance-only credit (real Mongo)',
  () => {
    jest.setTimeout(30_000);

    const database = `point_balance_only_board_${process.pid}_${Date.now()}`;
    const mongoUri = baseMongoUri
      ? localMongoDatabaseUri(baseMongoUri, database)
      : '';
    const MEMBER = new Types.ObjectId();
    const JULY_START = '2026-07-01';
    const JULY_END = '2026-07-31';
    let connection: Connection;
    let pointModel: Model<Point>;
    let service: PointService;

    beforeAll(async () => {
      connection = await mongoose.createConnection(mongoUri).asPromise();
      pointModel = connection.model(
        'BalanceOnlyBoardPoint',
        PointSchema,
        'points',
      );
      // No published quest covers the range, so the legacy aggregation runs.
      const questModel = {
        findOne: () => ({ sort: () => ({ lean: async () => null }) }),
      };
      service = new PointService(
        {} as never,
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
          {} as never,
          pointModel,
          {} as never,
          {} as never,
          questModel as never,
        ),
        undefined,
      );
      jest
        .spyOn(
          service as unknown as {
            getQuestExtraPointTasksForRange: () => Promise<unknown[]>;
          },
          'getQuestExtraPointTasksForRange',
        )
        .mockResolvedValue([]);
    });

    afterAll(async () => {
      await connection?.dropDatabase();
      await connection?.close();
    });

    beforeEach(async () => {
      await pointModel.deleteMany({});
      await connection.collection('users').deleteMany({});
      await connection.collection('conversions').deleteMany({});
      await connection.collection('users').insertOne({
        _id: MEMBER,
        username: 'member',
        email: 'member@example.com',
      });
      await connection.collection('conversions').insertOne({
        conversion_id: 123,
        datetime_conversion: new Date('2026-07-10T05:00:00.000Z'),
      });
    });

    const purchaseCredit = {
      user_id: MEMBER,
      point: 100,
      conversion_id: 123,
      type: 'add',
      action: 'purchase',
    };
    const balanceOnlyCredit = {
      user_id: MEMBER,
      point: 1000,
      conversion_id: 123,
      type: 'add',
      action: 'purchase_balance_only',
      idempotency_key: 'legacy:purchase:conversion:involve:default:123',
    };
    const board = async () =>
      (await service.getQuestRankListOfPoint(JULY_START, JULY_END)).map(
        (row: { user_id: unknown; point: number }) => [
          String(row.user_id),
          row.point,
        ],
      );

    it('LM1: given a purchase credit > then it counts in the month the purchase was made', async () => {
      await pointModel.insertMany([purchaseCredit]);
      await expect(board()).resolves.toEqual([[MEMBER.toHexString(), 100]]);
    });

    it('LM2: given a balance-only credit as well > then the month still shows only the purchase credit', async () => {
      await pointModel.insertMany([purchaseCredit, balanceOnlyCredit]);
      await expect(board()).resolves.toEqual([[MEMBER.toHexString(), 100]]);
    });

    it('LM3: given only a balance-only credit > then the member is not on that month at all', async () => {
      await pointModel.insertMany([balanceOnlyCredit]);
      await expect(board()).resolves.toEqual([]);
    });
  },
);
