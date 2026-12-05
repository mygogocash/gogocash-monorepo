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
import { AdminScopeService } from './admin-scope.service';
import { describeAdminScopeServiceOverStore } from './testing/admin-scope-service-cases';

/**
 * #6402 Part 18b: `AdminScopeService` through the real adapter on a real
 * replica set (`npm run test:mongo -w gogocash-api`; skipped without one).
 * The broken store is a view over each collection that fails every read and
 * refuses every write. The CI leg is `admin-scope.service.store.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'AdminScopeService on a real MongoDB (#6402 Part 18b)',
  () => {
    jest.setTimeout(120_000);
    const database = `admin_scope_service_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let regions: Model<AdminRegion>;
    let admins: Model<UserAdmin>;
    let brokenRegions: Model<AdminRegion>;
    let brokenAdmins: Model<UserAdmin>;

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
      await createFailingView(
        connection,
        admins.collection.name,
        failingAdmins,
      );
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
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const withId = <T extends { _id: string }>(rows: T[]) =>
      rows.map((row) => ({ ...row, _id: new Types.ObjectId(row._id) }));

    describeAdminScopeServiceOverStore('MongoDB', () => ({
      service: () =>
        new AdminScopeService(new MongoAdminScopeAdapter(regions, admins)),
      brokenService: () =>
        new AdminScopeService(
          new MongoAdminScopeAdapter(brokenRegions, brokenAdmins),
        ),
      accountsDownService: () =>
        new AdminScopeService(
          new MongoAdminScopeAdapter(regions, brokenAdmins),
        ),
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
    }));
  },
);
