import mongoose, { type Connection, type Model } from 'mongoose';

import {
  MembershipTier,
  MembershipTierSchema,
} from 'src/admin/membership/schemas/membership-tier.schema';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoCustomerEntitlementAdapter } from './customer-entitlement.mongo.adapter';
import {
  describeCustomerEntitlementPortContract,
  type CustomerEntitlementContractHarness,
  type EntitlementCollection,
} from './customer-entitlement.port.contract';
import { describeCustomerEntitlementRaces } from './customer-entitlement.races';
import {
  GOGOPASS_REQUIRED_INDEXES,
  gogopassIndexMatches,
  type GoGoPassIndexInfo,
} from './gogopass-index.contract';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from './schemas/gogopass-enrollment-permit.schema';

// The service races draw chosen RevenueCat app user ids
// (`customer-entitlement.races.ts`); every other draw is the real one.
jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () =>
      (
        globalThis as unknown as { __entitlementRaceUuids?: string[] }
      ).__entitlementRaceUuids?.shift() ?? actual.randomUUID(),
  };
});

/**
 * #6404 Part 6: `CustomerEntitlementPort` on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The connection makes no collection or index on its own (`autoIndex` and
 * `autoCreate` off). The suite makes the five collections and builds every
 * GoGoPass index `gogopass-index.contract.ts` requires on `users`,
 * `memberships` and `gogopass_enrollment_permits`, so the duplicate fences
 * the adapter answers are the server's own; the service races of
 * `customer-entitlement.races.ts` run on the same fences. The broken port runs on a second
 * database in which the five collections are views whose every read fails
 * and which refuse every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COLLECTIONS: readonly EntitlementCollection[] = [
  'users',
  'membershiptiers',
  'memberships',
  'gogopass_enrollment_permits',
  'quests',
];
const INDEXED = ['users', 'memberships', 'gogopass_enrollment_permits'];

type Models = {
  users: Model<User>;
  tiers: Model<MembershipTier>;
  memberships: Model<Membership>;
  permits: Model<GoGoPassEnrollmentPermit>;
  quests: Model<Quest>;
};

function modelsOn(connection: Connection): Models {
  return {
    users: connection.model<User>(User.name, UserSchema),
    tiers: connection.model<MembershipTier>(
      MembershipTier.name,
      MembershipTierSchema,
    ),
    memberships: connection.model<Membership>(
      Membership.name,
      MembershipSchema,
    ),
    permits: connection.model<GoGoPassEnrollmentPermit>(
      GoGoPassEnrollmentPermit.name,
      GoGoPassEnrollmentPermitSchema,
    ),
    quests: connection.model<Quest>(Quest.name, QuestSchema),
  };
}

const adapterOver = (models: Models) =>
  new MongoCustomerEntitlementAdapter(
    models.users,
    models.tiers,
    models.memberships,
    models.permits,
    models.quests,
  );

describeLocalMongo(
  'CustomerEntitlementPort on a real MongoDB (#6404 Part 6)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_customer_entitlement_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = modelsOn(connection);
      for (const name of COLLECTIONS) {
        await connection.db!.createCollection(name);
      }
      for (const index of GOGOPASS_REQUIRED_INDEXES) {
        if (!INDEXED.includes(index.collection)) continue;
        await connection.collection(index.collection).createIndex(
          { ...index.key },
          {
            name: index.name,
            ...(index.unique ? { unique: true } : {}),
            ...(index.partialFilterExpression
              ? {
                  partialFilterExpression: { ...index.partialFilterExpression },
                }
              : {}),
          },
        );
      }

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const name of COLLECTIONS) {
        await createFailingView(brokenConnection, 'failing_source', name);
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const harness = (): CustomerEntitlementContractHarness => ({
      port: () => adapterOver(models),
      brokenPort: () => adapterOver(brokenModels),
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
      rows: async (collection) =>
        (await connection.collection(collection).find({}).toArray()).map(
          ({
            __v: _version,
            createdAt: _createdAt,
            updatedAt: _updatedAt,
            ...row
          }) => row,
        ),
    });
    describeCustomerEntitlementPortContract('MongoDB', harness);
    describeCustomerEntitlementRaces('MongoDB', harness);

    it('reads and writes the collections the service always used, behind the unique fences gogopass-index.contract.ts requires', async () => {
      expect({
        users: models.users.collection.collectionName,
        tiers: models.tiers.collection.collectionName,
        memberships: models.memberships.collection.collectionName,
        permits: models.permits.collection.collectionName,
        quests: models.quests.collection.collectionName,
      }).toStrictEqual({
        users: 'users',
        tiers: 'membershiptiers',
        memberships: 'memberships',
        permits: 'gogopass_enrollment_permits',
        quests: 'quests',
      });
      for (const required of GOGOPASS_REQUIRED_INDEXES) {
        if (!INDEXED.includes(required.collection)) continue;
        const listed = (await connection
          .collection(required.collection)
          .indexes()) as GoGoPassIndexInfo[];
        expect(
          listed.some((index) => gogopassIndexMatches(index, required)),
        ).toBe(true);
      }
    });
  },
);
