import mongoose, { Connection, Model, Types } from 'mongoose';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { Point, PointSchema } from './schemas/point.schema';
import { PointService } from './point.service';
import { MongoPointLedgerReadAdapter } from './point-ledger-read.mongo.adapter';

/*
 * #3100: `hasOtherPurchaseCredit` against a real `points` collection. The unit
 * spec proves the filter it sends; this proves that filter finds the rows the
 * retired job wrote, which have no idempotency key.
 */

const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

suite('PointService.hasOtherPurchaseCredit: real Mongo ledger (#3100)', () => {
  jest.setTimeout(30_000);

  const database = `point_other_credit_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  const MEMBER = new Types.ObjectId();
  const OTHER_MEMBER = new Types.ObjectId();
  let connection: Connection;
  let pointModel: Model<Point>;
  let service: PointService;

  beforeAll(async () => {
    connection = await mongoose.createConnection(mongoUri).asPromise();
    pointModel = connection.model('OtherCreditPoint', PointSchema, 'points');
    await pointModel.createIndexes();
    // Only the points model is read by this method; the rest are never touched.
    service = new PointService(
      {} as never,
      pointModel,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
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
        {} as never,
      ),
      undefined,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await pointModel.deleteMany({});
  });

  it('M1: given the retired job credited a purchase with no idempotency key > then the credit is found for that conversion', async () => {
    await pointModel.insertMany([
      {
        user_id: MEMBER,
        point: 10,
        conversion_id: 123,
        type: 'add',
        action: 'purchase',
      },
    ]);

    await expect(
      service.hasOtherPurchaseCredit(MEMBER.toHexString(), 123, 'k'),
    ).resolves.toBe(true);
  });

  it('M2: given the retired job stored the conversion id as text > then the credit is found for the same numeric id', async () => {
    // The model would cast '123' to a number on write, so the raw collection
    // is used to store the text form the old job may have written.
    await pointModel.collection.insertOne({
      user_id: MEMBER,
      point: 10,
      conversion_id: '123',
      type: 'add',
      action: 'purchase',
    } as never);

    await expect(
      service.hasOtherPurchaseCredit(MEMBER.toHexString(), 123, 'k'),
    ).resolves.toBe(true);
  });

  it('M3: given a purchase credit that carries a key > then it is excluded for that key only', async () => {
    await pointModel.insertMany([
      {
        user_id: MEMBER,
        point: 10,
        conversion_id: 123,
        type: 'add',
        action: 'purchase',
        idempotency_key: 'k',
      },
    ]);

    await expect(
      service.hasOtherPurchaseCredit(MEMBER.toHexString(), 123, 'k'),
    ).resolves.toBe(false);
    await expect(
      service.hasOtherPurchaseCredit(MEMBER.toHexString(), 123, 'other'),
    ).resolves.toBe(true);
  });

  it('M4: given another member, another action or a deduction > then nothing is found', async () => {
    await pointModel.insertMany([
      {
        user_id: OTHER_MEMBER,
        point: 10,
        conversion_id: 123,
        type: 'add',
        action: 'purchase',
      },
      {
        user_id: MEMBER,
        point: 10,
        conversion_id: 123,
        type: 'add',
        action: 'quest',
      },
      {
        user_id: MEMBER,
        point: 10,
        conversion_id: 123,
        type: 'deduct',
        action: 'purchase',
      },
    ]);

    await expect(
      service.hasOtherPurchaseCredit(MEMBER.toHexString(), 123, 'k'),
    ).resolves.toBe(false);
  });

  it('M5 (#3100 slice 3): given a balance-only purchase credit under another payout key > then it counts as another credit, and under this key it does not', async () => {
    await pointModel.insertMany([
      {
        user_id: MEMBER,
        point: 10,
        conversion_id: 123,
        type: 'add',
        action: 'purchase_balance_only',
        idempotency_key: 'k1',
      },
    ]);

    await expect(
      service.hasOtherPurchaseCredit(MEMBER.toHexString(), 123, 'k2'),
    ).resolves.toBe(true);
    await expect(
      service.hasOtherPurchaseCredit(MEMBER.toHexString(), 123, 'k1'),
    ).resolves.toBe(false);
  });
});
