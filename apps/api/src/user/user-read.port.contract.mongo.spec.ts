import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';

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
const MCB = '6399000000000000000000a1';

/**
 * One hundred and twenty rows at 50 ms: an unbounded read takes 6 seconds,
 * so both the 2 second market limit and the 5 second GoGoPass limit stop
 * inside that cost.
 */
const SLOW_ROWS = 120;
const SLOW_MS_PER_ROW = 50;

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
  if (value instanceof RegExp) {
    return value.flags
      ? { $regex: value.source, $options: value.flags }
      : { $regex: value.source };
  }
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
  let slow: Model<User>;
  let downSample: unknown;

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
    try {
      await broken.findOne({}).lean();
    } catch (error) {
      downSample = error;
    }
    // A find by _id would otherwise touch one row. The member document
    // looks up a slow view, so the 2 second and 5 second limits are tested
    // the way app-chrome tests its limit: one createSlowView, many rows.
    await connection
      .collection('users_slow_cost')
      .insertMany(
        Array.from({ length: SLOW_ROWS }, (_, index) => ({ n: index })),
      );
    await createSlowView(
      connection,
      'users_slow_cost',
      'users_slow_cost_view',
      SLOW_MS_PER_ROW,
    );
    await connection.collection('users_slow_seed').insertOne({
      _id: new Types.ObjectId(PRESENT),
      id_firebase: PRESENT,
      market: 'TH',
    });
    await connection.db!.createCollection('users_slow', {
      viewOn: 'users_slow_seed',
      pipeline: [
        {
          $lookup: {
            from: 'users_slow_cost_view',
            pipeline: [{ $count: 'n' }],
            as: 'slow',
          },
        },
      ],
    });
    slow = connection.model(
      `${User.name}Slow`,
      UserSchema,
      'users_slow',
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
    slowPort: () => new MongoUserReadAdapter(slow as never),
    msPerRow: SLOW_MS_PER_ROW,
    slowReadMs: SLOW_ROWS * SLOW_MS_PER_ROW,
    isTimeLimitError: isMaxTimeMSExpired,
    isStoreDownError: (error) =>
      error instanceof Error &&
      downSample instanceof Error &&
      error.name === downSample.name &&
      error.message === downSample.message,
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
        $readPreference: plain(event.command.$readPreference ?? null),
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
        $readPreference: null,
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
        $readPreference: null,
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
        $readPreference: null,
      },
    ]);
  });

  function command(over: Record<string, unknown>) {
    return {
      commandName: 'find',
      find: 'users',
      limit: 1,
      singleBatch: true,
      $readPreference: null,
      ...over,
    };
  }

  it('the terms read sends today select and no time limit', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await readsDuring(() => port.findTermsAcceptanceById(PRESENT));
    expect(seen).toEqual([
      command({
        filter: { _id: { $oid: PRESENT } },
        projection: {
          age_attested_at: 1,
          terms_accepted_at: 1,
          terms_content_sha256_accepted: 1,
          terms_version_accepted: 1,
        },
        maxTimeMS: null,
      }),
    ]);
  });

  it('the GoGoPass member read sends today select and maxTimeMS 5000', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await readsDuring(() => port.findGoGoPassMemberById(PRESENT));
    expect(seen).toEqual([
      command({
        filter: { _id: { $oid: PRESENT } },
        projection: {
          _id: 1,
          anonymized_at: 1,
          market: 1,
          username: 1,
        },
        maxTimeMS: 5000,
      }),
    ]);
  });

  it('the claim subject sends today hydrated select', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await readsDuring(() =>
      port.findMyCashbackClaimSubjectById(PRESENT),
    );
    expect(seen).toEqual([
      command({
        filter: { _id: { $oid: PRESENT } },
        projection: {
          anonymized_at: 1,
          country: 1,
          deletion_requested_at: 1,
          disabled: 1,
          market: 1,
        },
        maxTimeMS: null,
      }),
    ]);
  });

  it('the member summary sends today findOne select', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await readsDuring(() => port.findMemberSummaryById(PRESENT));
    expect(seen).toEqual([
      command({
        filter: { _id: { $oid: PRESENT } },
        projection: {
          anonymized_at: 1,
          createdAt: 1,
          deletion_scheduled_for: 1,
          disabled: 1,
          email_verified: 1,
          market: 1,
          membership_tier: 1,
          merged_into_user_id: 1,
          mycashback_linked_ids: 1,
          verified_phone_e164: 1,
          wallet_frozen: 1,
        },
        maxTimeMS: null,
      }),
    ]);
  });

  it('the activity id read sends today select', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await readsDuring(() => port.findActivityMemberById(PRESENT));
    expect(seen).toEqual([
      command({
        filter: { _id: { $oid: PRESENT } },
        projection: { _id: 1, market: 1 },
        maxTimeMS: null,
      }),
    ]);
  });

  it('the activity link read sends the owner filter', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await readsDuring(() =>
      port.findActivityMemberByMyCashbackId(MCB),
    );
    expect(seen).toEqual([
      command({
        filter: { mycashback_linked_ids: { $oid: MCB } },
        projection: { _id: 1, market: 1 },
        maxTimeMS: null,
      }),
    ]);
  });

  /**
   * Part 0c list finds. `sort` is recorded as present or absent: a BSON
   * sort document's keys are not enumerable, so the value is not compared.
   */
  async function listReads(body: () => Promise<unknown>) {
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
        sort: Object.prototype.hasOwnProperty.call(event.command, 'sort'),
        $readPreference: plain(event.command.$readPreference ?? null),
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

  function listCommand(over: Record<string, unknown>) {
    return {
      commandName: 'find',
      find: 'users',
      limit: null,
      maxTimeMS: null,
      singleBatch: false,
      sort: false,
      $readPreference: null,
      ...over,
    };
  }

  const lookupProjection = {
    _id: 1,
    disabled: 1,
    email: 1,
    market: 1,
    mobile: 1,
    username: 1,
    verified_phone_e164: 1,
  };

  it('admin lookup sends the anchored email prefix, the member scope, and the page cap', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await listReads(() =>
      port.findAdminLookupMembers(
        { kind: 'emailPrefix', values: ['Ada.Prefix@', 'ada.prefix@'] },
        'all',
      ),
    );
    expect(seen).toEqual([
      listCommand({
        filter: {
          $or: [
            { email: { $regex: '^Ada\\.Prefix@' } },
            { email: { $regex: '^ada\\.prefix@' } },
          ],
          anonymized_at: null,
        },
        projection: lookupProjection,
        limit: 11,
        maxTimeMS: 3000,
        sort: true,
      }),
    ]);
  });

  it('admin lookup keeps a username contains unanchored and a phone prefix on mobile only until it starts with +', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const username = await listReads(() =>
      port.findAdminLookupMembers(
        {
          kind: 'usernameOrEmailPrefix',
          username: 'Mi.xed',
          emailPrefixes: ['Mi.xed', 'mi.xed'],
        },
        ['TH'],
      ),
    );
    expect(username).toEqual([
      listCommand({
        filter: {
          $or: [
            { username: { $regex: 'Mi\\.xed', $options: 'i' } },
            { email: { $regex: '^Mi\\.xed' } },
            { email: { $regex: '^mi\\.xed' } },
          ],
          anonymized_at: null,
          market: { $in: ['TH'] },
        },
        projection: lookupProjection,
        limit: 11,
        maxTimeMS: 3000,
        sort: true,
      }),
    ]);
    const phone = await listReads(() =>
      port.findAdminLookupMembers(
        { kind: 'phonePrefix', forms: ['089999', '+6689999'] },
        ['VN'],
      ),
    );
    expect(phone).toEqual([
      listCommand({
        filter: {
          $or: [
            { mobile: { $regex: '^089999' } },
            { mobile: { $regex: '^\\+6689999' } },
            { verified_phone_e164: { $regex: '^\\+6689999' } },
          ],
          anonymized_at: null,
          market: { $in: ['VN'] },
        },
        projection: lookupProjection,
        limit: 11,
        maxTimeMS: 3000,
        sort: true,
      }),
    ]);
  });

  it('owner markets send no query for an empty id list', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await listReads(() =>
      port.findMemberMarketsByIdsInScope([], ['TH']),
    );
    expect(seen).toEqual([]);
  });

  it('exact lookup sends the whole email and hides contact columns', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await listReads(() =>
      port.findMembersForExactLookup(
        { kind: 'email', values: ['Exact.Mail@Example.com'] },
        ['TH'],
      ),
    );
    expect(seen).toEqual([
      listCommand({
        filter: {
          anonymized_at: null,
          email: { $in: ['Exact.Mail@Example.com'] },
          market: { $in: ['TH'] },
        },
        projection: {
          _id: 1,
          disabled: 1,
          username: 1,
          wallet_frozen: 1,
          wallet_frozen_at: 1,
        },
        limit: 2,
        maxTimeMS: 3000,
      }),
    ]);
  });

  it('universal search sends the caller limit and folds a missing market', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await listReads(() =>
      port.listMembersForUniversalSearch(
        [{ kind: 'email', values: ['Ada.Prefix@Example.com'] }],
        5,
        ['TH'],
      ),
    );
    expect(seen).toEqual([
      listCommand({
        filter: {
          $or: [{ email: { $in: ['Ada.Prefix@Example.com'] } }],
          market: { $in: ['TH', null] },
        },
        projection: {
          _id: 1,
          email: 1,
          market: 1,
          mobile: 1,
          username: 1,
          verified_phone_e164: 1,
        },
        limit: 5,
        maxTimeMS: 3000,
      }),
    ]);
  });

  it('universal search by ids uses the caller limit, not the id count', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const ids = Array.from({ length: 21 }, () => PRESENT);
    const seen = await listReads(() =>
      port.findUniversalSearchMembersByIds(ids, 20, 'all'),
    );
    expect(seen).toEqual([
      listCommand({
        filter: { _id: { $in: ids.map((id) => ({ $oid: id })) } },
        projection: {
          _id: 1,
          email: 1,
          market: 1,
          mobile: 1,
          username: 1,
          verified_phone_e164: 1,
        },
        limit: 20,
        maxTimeMS: 3000,
      }),
    ]);
  });

  it('membership search sends the contains and the 5 second limit', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await listReads(() =>
      port.listMemberIdsBySearchAndMarket(
        { kind: 'emailOrUsername', text: 'a.b' },
        ['TH'],
      ),
    );
    expect(seen).toEqual([
      listCommand({
        filter: {
          $or: [
            { email: { $regex: 'a\\.b', $options: 'i' } },
            { username: { $regex: 'a\\.b', $options: 'i' } },
          ],
          market: { $in: ['TH', null] },
        },
        projection: { _id: 1 },
        maxTimeMS: 5000,
      }),
    ]);
  });

  it('subscription filter sends no time limit and no row cap', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await listReads(() =>
      port.filterMemberIdsInScope(
        [PRESENT],
        { kind: 'emailOrUsername', text: 'a.b' },
        'all',
      ),
    );
    expect(seen).toEqual([
      listCommand({
        filter: {
          $or: [
            { email: { $regex: 'a\\.b', $options: 'i' } },
            { username: { $regex: 'a\\.b', $options: 'i' } },
          ],
          _id: { $in: [{ $oid: PRESENT }] },
        },
        projection: { _id: 1 },
      }),
    ]);
  });

  it('tracking email search sends the caller cap and no market', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await listReads(() =>
      port.listMemberIdsByEmailSearch('a.b', 500),
    );
    expect(seen).toEqual([
      listCommand({
        filter: { email: { $regex: 'a\\.b', $options: 'i' } },
        projection: { _id: 1 },
        limit: 500,
      }),
    ]);
  });

  it('tracking market scope sends no cap and no time limit', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await listReads(() => port.listMemberIdsInMarketScope(['TH']));
    expect(seen).toEqual([
      listCommand({
        filter: { market: { $in: ['TH', null] } },
        projection: { _id: 1 },
      }),
    ]);
  });

  it('linked MyCashback owners repeat the partial index filter', async () => {
    const port = new MongoUserReadAdapter(users as never);
    const seen = await listReads(() =>
      port.findMembersByLinkedMyCashbackIds([MCB]),
    );
    expect(seen).toEqual([
      listCommand({
        filter: {
          mycashback_linked_ids: { $in: [{ $oid: MCB }] },
          'mycashback_linked_ids.0': { $exists: true },
        },
        projection: { mycashback_linked_ids: 1 },
      }),
    ]);
  });
});
