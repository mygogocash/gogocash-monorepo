import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  UserIdentity,
  UserIdentitySchema,
  USER_IDENTITY_UNIQUE_INDEX,
} from './schemas/user-identity.schema';
import { MongoUserIdentityAdapter } from './user-identity.mongo.adapter';
import { describeUserIdentityPortContract } from './user-identity.port.contract';

/**
 * #6399 Part 6: the identity port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEMBER = '639906000000000000000001';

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
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of value) out[String(key)] = plain(inner);
    return out;
  }
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as {
      _bsontype?: string;
      toString?: () => string;
      valueOf?: () => unknown;
    };
    if (
      boxed._bsontype === 'Int32' ||
      boxed._bsontype === 'Long' ||
      boxed._bsontype === 'Double'
    ) {
      return Number(boxed.toString?.() ?? boxed.valueOf?.());
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>)) {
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

describeLocalMongo('MongoUserIdentityAdapter on a real MongoDB (#6399)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_user_identity_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let identities: Model<UserIdentity>;
  let broken: Model<UserIdentity>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    identities = connection.model(UserIdentity.name, UserIdentitySchema);
    await identities.createCollection();
    await identities.createIndexes();
    await createFailingView(
      connection,
      identities.collection.name,
      'user_identities_failing',
    );
    broken = connection.model(
      `${UserIdentity.name}Failing`,
      UserIdentitySchema,
      'user_identities_failing',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const storedRows = async () => {
    const docs = await connection
      .collection(identities.collection.name)
      .find({}, { projection: { __v: 0 } })
      .toArray();
    return docs.map((doc) => {
      const row = { ...(doc as Record<string, unknown>) };
      delete row._id;
      return row;
    });
  };

  describeUserIdentityPortContract('MongoDB', () => ({
    port: () => new MongoUserIdentityAdapter(identities as never),
    reset: async () => {
      await identities.deleteMany({});
    },
    stored: storedRows,
    store: async (row) => {
      await identities.collection.insertOne(row as never);
    },
    brokenPort: () => new MongoUserIdentityAdapter(broken as never),
  }));

  async function commandsDuring(body: () => Promise<unknown>) {
    const seen: unknown[] = [];
    const listener = (event: CommandEvent) => {
      if (
        event.command.find !== 'user_identities' &&
        event.command.insert !== 'user_identities' &&
        event.command.update !== 'user_identities' &&
        event.command.delete !== 'user_identities'
      ) {
        return;
      }
      if (event.commandName === 'find') {
        seen.push({
          op: 'find',
          filter: plain(event.command.filter),
          sort: plain(event.command.sort ?? null),
          limit: event.command.limit ?? null,
          projection: plain(event.command.projection ?? null),
        });
        return;
      }
      if (
        event.commandName === 'insert' &&
        Array.isArray(event.command.documents)
      ) {
        seen.push({
          op: 'insert',
          document: plain(
            Object.fromEntries(
              Object.entries(
                event.command.documents[0] as Record<string, unknown>,
              ).filter(([key]) => key !== '_id'),
            ),
          ),
        });
        return;
      }
      if (
        event.commandName === 'update' &&
        Array.isArray(event.command.updates)
      ) {
        const update = event.command.updates[0] as {
          q?: unknown;
          u?: unknown;
          multi?: unknown;
        };
        seen.push({
          op: 'update',
          filter: plain(update.q),
          update: plain(update.u),
          multi: update.multi === true,
        });
        return;
      }
      if (
        event.commandName === 'delete' &&
        Array.isArray(event.command.deletes)
      ) {
        const deleted = event.command.deletes[0] as {
          q?: unknown;
          limit?: unknown;
        };
        seen.push({
          op: 'delete',
          filter: plain(deleted.q),
          limit: deleted.limit ?? null,
        });
      }
    };
    connection.getClient().on('commandStarted', listener);
    try {
      await body();
    } finally {
      connection.getClient().off('commandStarted', listener);
    }
    return seen;
  }

  it('keeps the user_identities collection and its indexes', async () => {
    expect(identities.collection.name).toBe('user_identities');
    const indexes = await identities.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { _id: 1 } }),
        expect.objectContaining({
          name: USER_IDENTITY_UNIQUE_INDEX.name,
          key: USER_IDENTITY_UNIQUE_INDEX.key,
          unique: true,
          partialFilterExpression:
            USER_IDENTITY_UNIQUE_INDEX.partialFilterExpression,
        }),
        expect.objectContaining({
          name: 'user_identity_user_id',
          key: { user_id: 1 },
        }),
      ]),
    );
  });

  it('findActive sends today filter and no projection', async () => {
    await identities.deleteMany({});
    const port = new MongoUserIdentityAdapter(identities as never);
    const seen = await commandsDuring(() =>
      port.findActive('minipay', '0xabc'),
    );
    expect(seen).toEqual([
      {
        op: 'find',
        filter: {
          provider: 'minipay',
          external_user_id: '0xabc',
          released: false,
        },
        sort: null,
        limit: 1,
        projection: null,
      },
    ]);
  });

  it('insertActive sends today insert document', async () => {
    await identities.deleteMany({});
    const when = new Date('2026-11-16T05:00:00.000Z');
    jest.useFakeTimers({
      now: when,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    const port = new MongoUserIdentityAdapter(identities as never);
    const seen = await commandsDuring(() =>
      port.insertActive({
        user_id: new Types.ObjectId(MEMBER),
        provider: 'line',
        external_user_id: 'U-line',
        linked_at: when,
        verified_by: 'siwe',
      }),
    );
    jest.useRealTimers();
    expect(seen).toEqual([
      {
        op: 'insert',
        document: {
          user_id: { $oid: MEMBER },
          provider: 'line',
          external_user_id: 'U-line',
          released: false,
          verified_by: 'siwe',
          linked_at: { $date: when.toISOString() },
          createdAt: { $date: when.toISOString() },
          updatedAt: { $date: when.toISOString() },
          __v: 0,
        },
      },
    ]);
  });

  it('listForUser sends today filter and sort', async () => {
    await identities.deleteMany({});
    const port = new MongoUserIdentityAdapter(identities as never);
    const seen = await commandsDuring(() =>
      port.listForUser(new Types.ObjectId(MEMBER), false),
    );
    expect(seen).toEqual([
      {
        op: 'find',
        filter: { user_id: { $oid: MEMBER }, released: false },
        sort: { provider: 1, external_user_id: 1 },
        limit: null,
        projection: null,
      },
    ]);
  });

  it('purgeForUser sends today delete of both id forms', async () => {
    await identities.deleteMany({});
    const port = new MongoUserIdentityAdapter(identities as never);
    const seen = await commandsDuring(() =>
      port.purgeForUser(new Types.ObjectId(MEMBER)),
    );
    expect(seen).toEqual([
      {
        op: 'delete',
        filter: { user_id: { $in: [{ $oid: MEMBER }, MEMBER] } },
        limit: 0,
      },
    ]);
  });
});
