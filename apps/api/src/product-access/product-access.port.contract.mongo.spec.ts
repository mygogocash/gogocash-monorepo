import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoProductAccessAdapter } from './product-access.mongo.adapter';
import {
  describeProductAccessMemberReadsContract,
  describeProductAccessPortContract,
  MEMBER_READ_MS_PER_ACCOUNT,
} from './product-access.port.contract';
import {
  ProductAccessGrant,
  ProductAccessGrantSchema,
  type ProductAccessGrantDocument,
} from './schemas/product-access-grant.schema';
import {
  ProductAccess,
  ProductAccessSchema,
  type ProductAccessDocument,
} from './schemas/product-access.schema';

/**
 * #6396 Part 2: the product-access port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * Part 10 adds the member reads over `users`. No index is built there: the
 * reads need none, and the users collection's unique indexes would refuse
 * the synthetic accounts that share a missing field.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACCESS = 'product_access';
const GRANTS = 'product_access_grants';
const USERS = 'users';

describeLocalMongo(
  'MongoProductAccessAdapter on a real MongoDB (#6396)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_product_access_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let access: Model<ProductAccessDocument>;
    let grants: Model<ProductAccessGrantDocument>;
    let brokenAccess: Model<ProductAccessDocument>;
    let brokenGrants: Model<ProductAccessGrantDocument>;
    let users: Model<unknown>;
    let brokenUsers: Model<unknown>;
    let slowUsers: Model<unknown>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      access = connection.model(
        ProductAccess.name,
        ProductAccessSchema,
      ) as never;
      grants = connection.model(
        ProductAccessGrant.name,
        ProductAccessGrantSchema,
      ) as never;
      await access.createCollection();
      await access.createIndexes();
      await grants.createCollection();
      await grants.createIndexes();
      await createFailingView(connection, ACCESS, 'product_access_failing');
      await createFailingView(
        connection,
        GRANTS,
        'product_access_grants_failing',
      );
      brokenAccess = connection.model(
        `${ProductAccess.name}Failing`,
        ProductAccessSchema,
        'product_access_failing',
      ) as never;
      brokenGrants = connection.model(
        `${ProductAccessGrant.name}Failing`,
        ProductAccessGrantSchema,
        'product_access_grants_failing',
      ) as never;
      users = connection.model(User.name, UserSchema) as never;
      await users.createCollection();
      await createFailingView(connection, USERS, 'users_failing');
      await createSlowView(
        connection,
        USERS,
        'users_slow',
        MEMBER_READ_MS_PER_ACCOUNT,
      );
      brokenUsers = connection.model(
        `${User.name}Failing`,
        UserSchema,
        'users_failing',
      ) as never;
      slowUsers = connection.model(
        `${User.name}Slow`,
        UserSchema,
        'users_slow',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeProductAccessPortContract('MongoDB', () => ({
      port: () => new MongoProductAccessAdapter(access, grants, users as never),
      reset: async () => {
        await access.deleteMany({});
        await grants.deleteMany({});
      },
      storedAccess: () => storedRows(connection, ACCESS),
      storedGrants: () => storedRows(connection, GRANTS),
      brokenPort: () =>
        new MongoProductAccessAdapter(
          brokenAccess,
          brokenGrants,
          brokenUsers as never,
        ),
      seedAccess: async (row) => {
        await access.collection.insertOne({
          product: row.product,
          mode: row.mode,
          updated_by: row.updatedBy,
          createdAt: new Date('2026-11-01T00:00:00.000Z'),
          updatedAt: new Date('2026-11-01T00:00:00.000Z'),
        });
      },
      seedGrant: async (row) => {
        await grants.collection.insertOne({
          product: row.product,
          user_id: new mongoose.Types.ObjectId(row.userId),
          granted_by: row.grantedBy,
          createdAt: row.createdAt,
          updatedAt: row.createdAt,
        });
      },
    }));

    describeProductAccessMemberReadsContract('MongoDB', () => ({
      port: () => new MongoProductAccessAdapter(access, grants, users as never),
      reset: async () => {
        await users.deleteMany({});
      },
      storeUser: async (row) => {
        const _id = new mongoose.Types.ObjectId();
        await connection.collection(USERS).insertOne({ _id, ...row });
        return _id.toHexString();
      },
      brokenPort: () =>
        new MongoProductAccessAdapter(access, grants, brokenUsers as never),
      slowPort: () =>
        new MongoProductAccessAdapter(access, grants, slowUsers as never),
    }));

    it('reads members from the users collection', () => {
      expect(users.collection.name).toBe(USERS);
    });

    it('keeps the two collections and their unique indexes', async () => {
      expect(access.collection.name).toBe(ACCESS);
      expect(grants.collection.name).toBe(GRANTS);
      const accessIndexes = await access.collection.indexes();
      const grantIndexes = await grants.collection.indexes();
      expect(accessIndexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: { _id: 1 } }),
          expect.objectContaining({ key: { product: 1 }, unique: true }),
        ]),
      );
      expect(grantIndexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: { _id: 1 } }),
          expect.objectContaining({
            key: { product: 1, user_id: 1 },
            unique: true,
          }),
          expect.objectContaining({ key: { user_id: 1 } }),
        ]),
      );
    });

    it('sends maxTimeMS, the user_id projection and the newest sort on the grant reads', async () => {
      const seen: Array<Record<string, unknown>> = [];
      const listener = (event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => {
        if (event.commandName === 'find' && event.command.find === GRANTS) {
          seen.push({
            filter: event.command.filter,
            projection: event.command.projection ?? null,
            sort: event.command.sort ?? null,
            limit: event.command.limit ?? null,
            maxTimeMS: event.command.maxTimeMS ?? null,
          });
        }
      };
      const client = connection.getClient();
      client.on('commandStarted', listener);
      try {
        const port = new MongoProductAccessAdapter(
          access,
          grants,
          users as never,
        );
        await port.listGrantUserIds('spend');
        await port.listGrantUserIdsBounded('spend', 5_000);
        await port.findNewestGrants({
          product: 'compare',
          userIds: ['507f1f77bcf86cd799439011'],
          limit: 200,
          maxTimeMS: 5_000,
        });
      } finally {
        client.off('commandStarted', listener);
      }
      const unbounded = seen.find((row) => row.maxTimeMS === null);
      const boundedIds = seen.find(
        (row) =>
          row.maxTimeMS === 5_000 &&
          row.projection !== null &&
          row.sort === null,
      );
      const newest = seen.find((row) => row.limit === 200);
      const sortOf = (value: unknown) =>
        value instanceof Map ? Object.fromEntries(value) : value;
      expect(unbounded?.projection).toEqual({ user_id: 1 });
      expect(boundedIds).toEqual(
        expect.objectContaining({
          projection: { user_id: 1 },
          maxTimeMS: 5_000,
        }),
      );
      expect(sortOf(newest?.sort)).toEqual({ createdAt: -1 });
      expect(newest?.limit).toBe(200);
      expect(newest?.maxTimeMS).toBe(5_000);
    });
  },
);
