import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { User, UserSchema } from './schemas/user.schema';
import { MongoUserReadAdapter } from './user-read.mongo.adapter';
import { describeUserReadPortContract } from './user-read.port.contract';

/**
 * #6399 Part 0: the User read port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const PRESENT = '639900000000000000000001';

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string; toString?: () => string };
    if (boxed._bsontype === 'Long' || boxed._bsontype === 'Int32') {
      return boxed.toString?.();
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

describeLocalMongo('MongoUserReadAdapter on a real MongoDB (#6399)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_user_read_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let users: Model<User>;
  let broken: Model<User>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    users = connection.model(User.name, UserSchema) as unknown as Model<User>;
    await users.createCollection();
    await users.createIndexes();
    await createFailingView(connection, users.collection.name, 'users_failing');
    broken = connection.model(
      `${User.name}Failing`,
      UserSchema,
      'users_failing',
    ) as unknown as Model<User>;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const storedRows = () =>
    connection
      .collection(users.collection.name)
      .find({}, { projection: { _id: 0, __v: 0 } })
      .toArray();

  describeUserReadPortContract('MongoDB', () => ({
    port: () => new MongoUserReadAdapter(users as never),
    reset: async () => {
      await users.deleteMany({});
    },
    stored: storedRows,
    store: async (row) => {
      await users.collection.insertOne(row as never);
    },
    brokenPort: () => new MongoUserReadAdapter(broken as never),
  }));

  async function readsDuring(body: () => Promise<unknown>) {
    const seen: unknown[] = [];
    const listener = (event: CommandEvent) => {
      if (event.commandName !== 'find') return;
      if (event.command.find !== 'users') return;
      seen.push({
        commandName: event.commandName,
        find: event.command.find,
        filter: plain(event.command.filter),
        projection: plain(event.command.projection ?? null),
        limit: event.command.limit ?? null,
        maxTimeMS: event.command.maxTimeMS ?? null,
        singleBatch: event.command.singleBatch === true,
      });
    };
    connection.getClient().on('commandStarted', listener);
    try {
      await body();
    } finally {
      connection.getClient().off('commandStarted', listener);
    }
    return seen;
  }

  it('keeps the users collection', async () => {
    expect(users.collection.name).toBe('users');
    const indexes = await users.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { _id: 1 } }),
        expect.objectContaining({
          name: 'uniq_user_verified_phone_e164',
          key: { verified_phone_e164: 1 },
          unique: true,
        }),
      ]),
    );
  });

  it('the existence check sends today filter and the _id projection', async () => {
    await users.collection.deleteMany({});
    await users.collection.insertOne({
      _id: new Types.ObjectId(PRESENT),
      id_firebase: PRESENT,
      market: 'TH',
      email: 'secret@example.com',
    } as never);
    const port = new MongoUserReadAdapter(users as never);

    const seen = await readsDuring(() => port.existsById(PRESENT));

    expect(seen).toEqual([
      {
        commandName: 'find',
        find: 'users',
        filter: { _id: { $oid: PRESENT } },
        projection: { _id: 1 },
        limit: 1,
        maxTimeMS: null,
        singleBatch: true,
      },
    ]);
  });

  it('the market read sends today filter, projection and maxTimeMS', async () => {
    const port = new MongoUserReadAdapter(users as never);

    const seen = await readsDuring(() => port.findMarketById(PRESENT));

    expect(seen).toEqual([
      {
        commandName: 'find',
        find: 'users',
        filter: { _id: { $oid: PRESENT } },
        projection: { market: 1 },
        limit: 1,
        maxTimeMS: 2000,
        singleBatch: true,
      },
    ]);
  });

  it('the email-verified read sends today filter and projection', async () => {
    const port = new MongoUserReadAdapter(users as never);

    const seen = await readsDuring(() => port.findEmailVerifiedById(PRESENT));

    expect(seen).toEqual([
      {
        commandName: 'find',
        find: 'users',
        filter: { _id: { $oid: PRESENT } },
        projection: { email_verified: 1 },
        limit: 1,
        maxTimeMS: null,
        singleBatch: true,
      },
    ]);
  });
});
