import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { RETIRED_PASSWORD_UIDS_INDEX } from './retired-password-uids-index.migration';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';

import { User, UserSchema } from './schemas/user.schema';
import { MongoUserAccountAdapter } from './user-account.mongo.adapter';
import {
  describeUserAccountPortContract,
  type UserAccountContractHarness,
} from './user-account.port.contract';
import type { UserAccountPort } from './user-account.port';

/**
 * #6399 Part 7a: the account port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoUserAccountAdapter on a real MongoDB (#6399)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_user_account_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let users: Model<User>;
  let port: UserAccountPort;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
        serverSelectionTimeoutMS: 10_000,
      })
      .asPromise();
    users = connection.model(User.name, UserSchema);
    await users.createCollection();
    await users.createIndexes();
    // Production's unique sparse indexes the schema does not declare
    // (docs/mongo-index-baseline.md): `email_1`, and `mobile_1`, which a
    // phone claim writes (fix round 1, L3).
    await users.collection.createIndex(
      { email: 1 },
      { name: 'email_1', unique: true, sparse: true },
    );
    await users.collection.createIndex(
      { mobile: 1 },
      { name: 'mobile_1', unique: true, sparse: true },
    );
    await users.collection.createIndex(RETIRED_PASSWORD_UIDS_INDEX.key, {
      name: RETIRED_PASSWORD_UIDS_INDEX.name,
      partialFilterExpression:
        RETIRED_PASSWORD_UIDS_INDEX.partialFilterExpression,
    });
    port = new MongoUserAccountAdapter(users);
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const harness: UserAccountContractHarness = {
    port: () => port,
    reset: async () => {
      await users.deleteMany({});
    },
    stored: async () => {
      const docs = await users.find().lean().exec();
      return docs as unknown as Record<string, unknown>[];
    },
    seed: async (row) => {
      await users.collection.insertOne(row as never);
    },
    brokenPort: () => {
      const down = Object.assign(new Error('users store is down'), {
        name: 'MongoServerError',
      });
      const reject = () => Promise.reject(down);
      const then = (
        onFulfilled: (value: unknown) => unknown,
        onRejected: (reason: unknown) => unknown,
      ) => reject().then(onFulfilled, onRejected);
      const select = () => ({ lean: () => ({ exec: reject }) });
      const model = {
        findOne: () => ({ then, select }),
        findById: () => ({
          then,
          select,
          lean: () => ({ exec: reject }),
        }),
        find: () => {
          const chain = {
            select: () => chain,
            skip: () => chain,
            limit: () => chain,
            exec: reject,
          };
          return chain;
        },
        countDocuments: () => ({ exec: reject }),
        exists: () => ({
          hint: reject,
          then,
        }),
        findByIdAndUpdate: reject,
        findOneAndUpdate: reject,
        updateOne: reject,
        updateMany: reject,
      };
      return new MongoUserAccountAdapter(model as never);
    },
    refuseScheduleWrites: async (run) => {
      // After either schedule update the field exists. The raw seed is
      // inserted before the validator is installed.
      await connection.db!.command({
        collMod: 'users',
        validator: { deletion_scheduled_for: { $exists: false } },
      });
      try {
        await run();
      } finally {
        await connection.db!.command({ collMod: 'users', validator: {} });
      }
    },
  };

  describeUserAccountPortContract('mongo', harness);

  it('a bad id throws the cast the model throws today', async () => {
    await expect(port.findById('not-an-id')).rejects.toThrow(
      /Cast to ObjectId/,
    );
  });

  it('a legacy row with no __v still reads', async () => {
    await users.deleteMany({});
    await connection.collection('users').insertOne({
      _id: new Types.ObjectId('639907a00000000000000001'),
      id_firebase: 'legacy',
    });
    const found = await port.findOne({ id_firebase: 'legacy' });
    expect(found).toMatchObject({ id_firebase: 'legacy' });
  });

  it("findOne answers the model's toJSON: the stored fields and the schema's defaults, nothing more", async () => {
    await users.deleteMany({});
    await connection.collection('users').insertOne({
      _id: new Types.ObjectId('639907a00000000000000001'),
      id_firebase: 'plain',
      email: 'plain@example.test',
    });
    const found = await port.findOne({ id_firebase: 'plain' });
    const model = await users.findOne({ id_firebase: 'plain' });
    expect(found).toStrictEqual(model?.toJSON());
    expect(found).toHaveProperty('session_version', 0);
    expect(found).not.toHaveProperty('password');
    expect(found).not.toHaveProperty('id');
    expect(Object.getPrototypeOf(found)).toBe(Object.prototype);
  });

  it('findOne sends no projection and no sort', async () => {
    const seen: Record<string, unknown>[] = [];
    const listener = (event: {
      commandName: string;
      command: Record<string, unknown>;
    }) => {
      if (event.commandName === 'find' && event.command.find === 'users') {
        seen.push(event.command);
      }
    };
    connection.on('commandStarted', listener);
    try {
      await port.findOne({ id_firebase: 'nobody' });
    } finally {
      connection.off('commandStarted', listener);
    }
    const find = seen.find((command) => command.filter);
    expect(find?.projection).toBeUndefined();
    expect(find?.sort).toBeUndefined();
  });

  it('sends the erasure reads without a sort and projects only when asked', async () => {
    const seen: Record<string, unknown>[] = [];
    const listen = (event: { command: Record<string, unknown> }) => {
      if (event.command.find === 'users') seen.push(event.command);
    };
    const filter = { deletion_scheduled_for: { $ne: null } };
    const projection = { id_password: 1 } as const;
    connection.on('commandStarted', listen);
    try {
      await port.findMany(filter);
      await port.findMany(filter, projection);
    } finally {
      connection.off('commandStarted', listen);
    }
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ filter });
    expect(seen[0]).not.toHaveProperty('projection');
    expect(seen[1]).toMatchObject({ filter, projection });
    for (const command of seen) expect(command).not.toHaveProperty('sort');
  });

  it('sends the old page and first-row options and counts without a limit', async () => {
    const page = {
      _id: 1,
      username: 1,
      email: 1,
      address: 1,
      market: 1,
    } as const;
    const filter = { market: { $in: ['TH', null] } };
    const seen: Record<string, unknown>[] = [];
    const listener = (event: { command: Record<string, unknown> }) => {
      const { command } = event;
      if (command.find === 'users' || command.aggregate === 'users') {
        seen.push(command);
      }
    };
    connection.on('commandStarted', listener);
    try {
      await port.findPage(filter, page, 3, 2);
      await port.countAll(filter);
      await port.findFirst(filter);
    } finally {
      connection.off('commandStarted', listener);
    }
    expect(seen).toHaveLength(3);
    expect(seen[0]).toMatchObject({
      find: 'users',
      filter,
      projection: page,
      skip: 3,
      limit: 2,
    });
    expect(seen[0]).not.toHaveProperty('sort');
    expect(seen[1]).toMatchObject({
      aggregate: 'users',
      pipeline: [{ $match: filter }, { $group: expect.any(Object) }],
    });
    expect(seen[2]).toMatchObject({ find: 'users', filter, limit: 1 });
    expect(seen[2]).not.toHaveProperty('projection');
    expect(seen[2]).not.toHaveProperty('sort');
  });

  it('matches the model on found, missing, bad id, legacy, duplicate and store down', async () => {
    await users.deleteMany({});
    const id = new Types.ObjectId('639907a00000000000000009');
    await connection.collection('users').insertOne({
      _id: id,
      id_firebase: 'probe',
      email: 'probe@example.test',
    });
    const throughPort = await port.findOne({ id_firebase: 'probe' });
    const throughModel = await users.findOne({ id_firebase: 'probe' });
    expect(throughPort).toEqual(throughModel?.toJSON());
    expect(await port.findOne({ id_firebase: 'missing' })).toBeNull();
    expect(await users.findOne({ id_firebase: 'missing' })).toBeNull();

    const badPort = await port.findById('not-an-id').then(
      () => null,
      (error: unknown) => error,
    );
    const badModel = await users.findById('not-an-id').then(
      () => null,
      (error: unknown) => error,
    );
    expect(badPort).toBeInstanceOf(Error);
    expect((badPort as Error).name).toBe((badModel as Error).name);
    expect((badPort as Error).message).toBe((badModel as Error).message);

    await connection.collection('users').insertOne({
      _id: new Types.ObjectId('639907a00000000000000008'),
      id_firebase: 'legacy-probe',
    });
    const legacy = await port.findOne({ id_firebase: 'legacy-probe' });
    expect(legacy).toMatchObject({ id_firebase: 'legacy-probe' });
    expect(legacy).not.toHaveProperty('__v');

    const duplicate = await port
      .modifyOne(
        { id_firebase: 'other-probe' },
        { id_firebase: 'other-probe', email: 'probe@example.test' },
        { upsert: true, returnDocument: 'after' },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(duplicate).toBeInstanceOf(DuplicateKeyError);
    const direct = await users
      .findOneAndUpdate(
        { id_firebase: 'other-probe' },
        { id_firebase: 'other-probe', email: 'probe@example.test' },
        { upsert: true, returnDocument: 'after' },
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((direct as { code?: number }).code).toBe(11000);

    const down = Object.assign(new Error('users store is down'), {
      name: 'MongoServerError',
    });
    const broken = new MongoUserAccountAdapter({
      findOne: () => Promise.reject(down),
    } as never);
    const storeDown = await broken.findOne({ id_firebase: 'probe' }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(storeDown).toBe(down);
  });
});
