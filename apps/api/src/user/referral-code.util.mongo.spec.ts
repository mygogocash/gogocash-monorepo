import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { ensureUserReferralCode } from './referral-code.util';
import { User, UserSchema } from './schemas/user.schema';

/** Candidates the generator hands out first, so a test can force a collision. */
const mockQueuedCandidates: string[] = [];

jest.mock('src/common/referral-code', () => {
  const actual = jest.requireActual<typeof import('src/common/referral-code')>(
    'src/common/referral-code',
  );
  return {
    ...actual,
    generateReferralCode: jest.fn(
      (...args: Parameters<typeof actual.generateReferralCode>) =>
        mockQueuedCandidates.shift() ?? actual.generateReferralCode(...args),
    ),
  };
});

const { generateReferralCode } = jest.requireMock<
  typeof import('src/common/referral-code')
>('src/common/referral-code');

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/**
 * #6564: allocation runs with no session, after the registration's
 * transaction. Here, on a real replica set, a duplicate candidate is an E11000
 * from `uniq_user_referral_code` that aborts nothing, so the retry with a
 * fresh candidate succeeds.
 */
describeLocalMongo('ensureUserReferralCode (local Mongo)', () => {
  const databaseName = `gogocash_referral_code_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let userModel: Model<User>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
      .asPromise();
    userModel = connection.model('ReferralCodeMongoUser', UserSchema, 'users');
    await userModel.init();
    await userModel.createIndexes();
  });

  afterEach(async () => {
    mockQueuedCandidates.length = 0;
    (generateReferralCode as jest.Mock).mockClear();
    await userModel.collection.deleteMany({});
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  /** A raw user row; `id_firebase` is required and unique on every user. */
  function userRow(id: Types.ObjectId, fields: Record<string, unknown> = {}) {
    return { _id: id, id_firebase: `firebase-${String(id)}`, ...fields };
  }

  async function referralCodeOf(id: Types.ObjectId) {
    const row = await userModel.collection.findOne({ _id: id });
    return row?.referral_code as string | undefined;
  }

  it('given a user without a code > then writes one and reports it', async () => {
    const userId = new Types.ObjectId();
    await userModel.collection.insertOne(userRow(userId));

    const code = await ensureUserReferralCode(userModel, userId);

    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);
    await expect(referralCodeOf(userId)).resolves.toBe(code);
  });

  it('given the user already has a code > then keeps it and reports empty', async () => {
    const userId = new Types.ObjectId();
    await userModel.collection.insertOne(
      userRow(userId, { referral_code: 'K7M2QX' }),
    );

    await expect(ensureUserReferralCode(userModel, userId)).resolves.toBe('');
    await expect(referralCodeOf(userId)).resolves.toBe('K7M2QX');
  });

  it('given a candidate another user holds > then the unique index refuses it and a fresh candidate is written', async () => {
    const holderId = new Types.ObjectId();
    const userId = new Types.ObjectId();
    await userModel.collection.insertMany([
      userRow(holderId, { referral_code: 'K7M2QX' }),
      userRow(userId),
    ]);
    mockQueuedCandidates.push('K7M2QX', 'Z9Y8X7');

    await expect(ensureUserReferralCode(userModel, userId)).resolves.toBe(
      'Z9Y8X7',
    );

    expect(generateReferralCode).toHaveBeenCalledTimes(2);
    await expect(referralCodeOf(userId)).resolves.toBe('Z9Y8X7');
    await expect(referralCodeOf(holderId)).resolves.toBe('K7M2QX');
  });

  it('given every candidate is held > then it gives up after five and leaves the user without a code', async () => {
    const holderId = new Types.ObjectId();
    const userId = new Types.ObjectId();
    await userModel.collection.insertMany([
      userRow(holderId, { referral_code: 'K7M2QX' }),
      userRow(userId),
    ]);
    mockQueuedCandidates.push(...Array<string>(5).fill('K7M2QX'));

    await expect(ensureUserReferralCode(userModel, userId)).resolves.toBe('');

    expect(generateReferralCode).toHaveBeenCalledTimes(5);
    await expect(referralCodeOf(userId)).resolves.toBeUndefined();
  });
});
