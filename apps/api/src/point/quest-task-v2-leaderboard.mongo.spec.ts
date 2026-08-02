import mongoose, { Connection, Model, Types } from 'mongoose';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { Point, PointSchema } from './schemas/point.schema';
import {
  buildTaskV2QuestRankPipeline,
  questTaskV2LedgerKeyPrefix,
} from './quest-task-v2-leaderboard';

const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

suite('quest-task-v2-leaderboard — real Mongo netting', () => {
  jest.setTimeout(30_000);

  const database = `quest_task_v2_lb_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: Connection;
  let pointModel: Model<Point>;
  let userModel: Model<User>;

  beforeAll(async () => {
    connection = await mongoose.createConnection(mongoUri).asPromise();
    pointModel = connection.model('TaskV2LbPoint', PointSchema, 'points');
    userModel = connection.model('TaskV2LbUser', UserSchema, 'users');
    await Promise.all([pointModel.createIndexes(), userModel.createIndexes()]);
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await Promise.all([pointModel.deleteMany({}), userModel.deleteMany({})]);
  });

  it('award moves rank and remove nets the same award back down', async () => {
    const questId = new Types.ObjectId().toHexString();
    const prefix = questTaskV2LedgerKeyPrefix(questId);
    const alice = await userModel.create({
      id_firebase: `alice-${Date.now()}`,
      username: 'alice',
      email: 'alice@example.com',
    });
    const bob = await userModel.create({
      id_firebase: `bob-${Date.now()}`,
      username: 'bob',
      email: 'bob@example.com',
    });

    await pointModel.insertMany([
      {
        user_id: alice._id,
        conversion_id: 0,
        point: 100,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: `${prefix}user:${alice._id.toHexString()}:epoch:0`,
      },
      {
        user_id: bob._id,
        conversion_id: 0,
        point: 75,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: `${prefix}user:${bob._id.toHexString()}:epoch:0`,
      },
      // Foreign quest must not leak into this leaderboard.
      {
        user_id: alice._id,
        conversion_id: 0,
        point: 999,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: `quest:other:task:user:${alice._id.toHexString()}:epoch:0`,
      },
    ]);

    const afterAward = await pointModel.aggregate(
      buildTaskV2QuestRankPipeline(questId) as any[],
    );
    expect(afterAward.map((row) => row.username)).toEqual(['alice', 'bob']);
    expect(afterAward.map((row) => row.point)).toEqual([100, 75]);

    await pointModel.create({
      user_id: alice._id,
      conversion_id: 0,
      point: 100,
      type: 'remove',
      action: 'quest_task_v2',
      idempotency_key: `${prefix}user:${alice._id.toHexString()}:epoch:0:compensation`,
    });

    const afterRemove = await pointModel.aggregate(
      buildTaskV2QuestRankPipeline(questId) as any[],
    );
    expect(afterRemove.map((row) => row.username)).toEqual(['bob']);
    expect(afterRemove.map((row) => row.point)).toEqual([75]);
  });
});
