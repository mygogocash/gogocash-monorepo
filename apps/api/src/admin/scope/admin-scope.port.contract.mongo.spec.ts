import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { AdminRegion, AdminRegionSchema } from './admin-region.schema';
import { MongoAdminScopeAdapter } from './admin-scope.mongo.adapter';
import {
  describeAdminScopePortContract,
  type AdminScopeContractHarness,
} from './admin-scope.port.contract';

/**
 * #6402 Part 18b: the admin scope port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The models are
 * the schemas' own, on a connection that neither builds indexes nor creates
 * collections by itself; the unique slug fence is built from the schema.
 * Rows go in through the driver, as given, and are read back the same way,
 * with their stored types. The broken store is a view over each collection
 * that fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('AdminScopePort on a real MongoDB (#6402 Part 18b)', () => {
  jest.setTimeout(120_000);
  const database = `admin_scope_port_6402_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let regions: Model<AdminRegion>;
  let admins: Model<UserAdmin>;
  let brokenRegions: Model<AdminRegion>;
  let brokenAdmins: Model<UserAdmin>;
  const downCodes = new Set<number>();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    regions = connection.model(AdminRegion.name, AdminRegionSchema);
    admins = connection.model(UserAdmin.name, UserAdminSchema);
    await regions.createCollection();
    await regions.createIndexes();
    await admins.createCollection();
    const failingRegions = `${regions.collection.name}_failing`;
    const failingAdmins = `${admins.collection.name}_failing`;
    await createFailingView(
      connection,
      regions.collection.name,
      failingRegions,
    );
    await createFailingView(connection, admins.collection.name, failingAdmins);
    brokenRegions = connection.model<AdminRegion>(
      `${AdminRegion.name}Failing`,
      AdminRegionSchema,
      failingRegions,
    );
    brokenAdmins = connection.model<UserAdmin>(
      `${UserAdmin.name}Failing`,
      UserAdminSchema,
      failingAdmins,
    );
    const sample = async (run: () => PromiseLike<unknown>) => {
      const error = await Promise.resolve(run()).then(
        () => {
          throw new Error('the failing view answered');
        },
        (thrown: unknown) => thrown as { code?: unknown },
      );
      if (typeof error.code !== 'number') throw error;
      downCodes.add(error.code);
    };
    await sample(() => brokenRegions.find().lean().exec());
    await sample(() =>
      brokenRegions
        .updateOne(
          { slug: 'sample' },
          { $setOnInsert: { slug: 'sample', label: 'Sample' } },
          { upsert: true },
        )
        .exec(),
    );
    await sample(() =>
      brokenAdmins.findById(new Types.ObjectId()).lean().exec(),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const withId = <T extends { _id: string }>(rows: T[]) =>
    rows.map((row) => ({ ...row, _id: new Types.ObjectId(row._id) }));

  const harness = (): AdminScopeContractHarness => ({
    port: () => new MongoAdminScopeAdapter(regions, admins),
    reset: async () => {
      await regions.collection.deleteMany({});
      await admins.collection.deleteMany({});
    },
    storeRegions: async (rows) => {
      if (rows.length === 0) return;
      await regions.collection.insertMany(withId(rows) as never[]);
    },
    storeAccounts: async (rows) => {
      if (rows.length === 0) return;
      await admins.collection.insertMany(withId(rows) as never[]);
    },
    storedRegions: async () =>
      (await regions.collection.find().toArray()) as Array<
        Record<string, unknown>
      >,
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () => new MongoAdminScopeAdapter(brokenRegions, brokenAdmins),
    isStoreDownError: (error) => {
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'number' && downCodes.has(code);
    },
    isMalformedIdError: (error) =>
      error instanceof mongoose.Error.CastError && error.path === '_id',
  });

  describeAdminScopePortContract('MongoDB', harness);

  describe('on MongoDB only', () => {
    it('reads and writes the collections the schemas name, the slug behind a unique index', async () => {
      expect(regions.collection.name).toBe('admin_regions');
      expect(admins.collection.name).toBe('useradmins');
      const indexes = await regions.collection.indexes();
      expect(indexes.find((index) => index.key.slug === 1)).toMatchObject({
        unique: true,
      });
    });

    it('answers ids as ObjectIds and times as Dates, and stamps a seeded row', async () => {
      await regions.collection.deleteMany({});
      const port = new MongoAdminScopeAdapter(regions, admins);
      await port.seedRegion({
        slug: 'typed',
        label: 'Typed Region',
        countryCodes: ['TH'],
      });
      const [row] = (await port.listRegions()) as unknown as Array<
        Record<string, unknown>
      >;
      expect(row._id).toBeInstanceOf(Types.ObjectId);
      expect(row.createdAt).toBeInstanceOf(Date);
      expect(row.updatedAt).toBeInstanceOf(Date);
    });
  });
});
