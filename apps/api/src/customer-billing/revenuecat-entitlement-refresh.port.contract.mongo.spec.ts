import mongoose, { type Connection, type Model } from 'mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { MongoRevenueCatEntitlementRefreshAdapter } from './revenuecat-entitlement-refresh.mongo.adapter';
import {
  describeRevenueCatEntitlementRefreshPortContract,
  type RefreshCollection,
} from './revenuecat-entitlement-refresh.port.contract';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from './schemas/gogopass-enrollment-permit.schema';

/**
 * #6404 Part 5: the entitlement refresh port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The connection makes no collection or index on its own (`autoIndex` and
 * `autoCreate` off): the spec makes both collections with the indexes their
 * schemas declare (the refresh scan's, the permits' purchase-started one,
 * and the unique fences the decoys must respect), so the reads run on the
 * plans production has. The broken port runs on a second database in which
 * both collections are views whose every read fails.
 */
const COLLECTIONS: readonly RefreshCollection[] = [
  'memberships',
  'gogopass_enrollment_permits',
];
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'RevenueCat entitlement refresh port on a real MongoDB (#6404 Part 5)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_revenuecat_refresh_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let memberships: Model<Membership>;
    let permits: Model<GoGoPassEnrollmentPermit>;
    let brokenMemberships: Model<Membership>;
    let brokenPermits: Model<GoGoPassEnrollmentPermit>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      memberships = connection.model<Membership>(
        Membership.name,
        MembershipSchema,
      );
      permits = connection.model<GoGoPassEnrollmentPermit>(
        GoGoPassEnrollmentPermit.name,
        GoGoPassEnrollmentPermitSchema,
      );
      for (const model of [memberships, permits] as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenMemberships = brokenConnection.model<Membership>(
        Membership.name,
        MembershipSchema,
      );
      brokenPermits = brokenConnection.model<GoGoPassEnrollmentPermit>(
        GoGoPassEnrollmentPermit.name,
        GoGoPassEnrollmentPermitSchema,
      );
      await brokenConnection.db!.createCollection('failing_source');
      for (const view of COLLECTIONS) {
        await createFailingView(brokenConnection, 'failing_source', view);
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeRevenueCatEntitlementRefreshPortContract('MongoDB', () => ({
      port: () =>
        new MongoRevenueCatEntitlementRefreshAdapter(memberships, permits),
      brokenPort: () =>
        new MongoRevenueCatEntitlementRefreshAdapter(
          brokenMemberships,
          brokenPermits,
        ),
      reset: async () => {
        for (const name of COLLECTIONS) {
          await connection.collection(name).deleteMany({});
        }
      },
      store: async (collection, ...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(collection)
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
    }));

    it('reads the two collections the refresh always read, with the indexes their schemas declare', async () => {
      expect(memberships.collection.collectionName).toBe('memberships');
      expect(permits.collection.collectionName).toBe(
        'gogopass_enrollment_permits',
      );
      const names = async (collection: string) =>
        (await connection.collection(collection).indexes())
          .map(({ name }) => name)
          .sort();
      await expect(names('memberships')).resolves.toStrictEqual(
        ['_id_', ...MembershipSchema.indexes().map(([, o]) => o.name)].sort(),
      );
      await expect(names('gogopass_enrollment_permits')).resolves.toStrictEqual(
        [
          '_id_',
          ...GoGoPassEnrollmentPermitSchema.indexes().map(([, o]) => o.name),
        ].sort(),
      );
      expect(MembershipSchema.indexes().map(([, o]) => o.name)).toContain(
        'gogopass_revenuecat_refresh',
      );
      expect(
        GoGoPassEnrollmentPermitSchema.indexes().map(([, o]) => o.name),
      ).toContain('gogopass_purchase_started_reconciliation');
    });
  },
);
