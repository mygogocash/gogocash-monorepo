import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoCustomerBillingAccountAdapter } from './customer-billing-account.mongo.adapter';
import {
  CONTRACT_INDEX_EMPTY,
  CONTRACT_INDEX_OTHER,
  CONTRACT_INDEX_TARGET,
  CONTRACT_LEDGER,
  CONTRACT_LEDGER_INDEXES,
  describeCustomerBillingPortContracts,
  type ContractIndex,
} from './customer-billing.port.contract';
import { MongoGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.mongo.adapter';
import { MongoGoGoPassBillingMemberDataAdapter } from './gogopass-billing-member-data.mongo.adapter';
import { MongoGoGoPassIndexReadinessAdapter } from './gogopass-index-readiness.mongo.adapter';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from './schemas/gogopass-billing-ledger.schema';

/**
 * #6404 Part 1b: the four `customer-billing` ports on a REAL MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 *
 * The connection makes no collection or index on its own (`autoIndex` and
 * `autoCreate` off): each test makes the ledger and the readiness
 * collections it needs, with their indexes, so the unique fences are the
 * server's own. The members collection takes no index: no contract reads a
 * fence of it. The broken ports run on a second database in which `users`,
 * the ledger and the readiness target are views whose every read fails and
 * which refuse every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'customer-billing ports on a real MongoDB (#6404 Part 1b)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_customer_billing_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let users: Model<User>;
    let ledger: Model<GoGoPassBillingEvent>;
    let brokenUsers: Model<User>;
    let brokenLedger: Model<GoGoPassBillingEvent>;

    const options = (index: ContractIndex) => {
      const { key: _key, ...rest } = index;
      return rest;
    };

    async function prepare(
      name: string,
      indexes: readonly ContractIndex[],
    ): Promise<void> {
      await connection.db!.createCollection(name);
      for (const index of indexes) {
        await connection
          .collection(name)
          .createIndex(index.key, options(index));
      }
    }

    async function dropIfThere(name: string): Promise<void> {
      await connection
        .db!.dropCollection(name)
        .catch((error: { codeName?: string }) => {
          if (error?.codeName !== 'NamespaceNotFound') throw error;
        });
    }

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      users = connection.model<User>(User.name, UserSchema);
      ledger = connection.model<GoGoPassBillingEvent>(
        GoGoPassBillingEvent.name,
        GoGoPassBillingEventSchema,
      );
      await users.createCollection();

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenUsers = brokenConnection.model<User>(User.name, UserSchema);
      brokenLedger = brokenConnection.model<GoGoPassBillingEvent>(
        GoGoPassBillingEvent.name,
        GoGoPassBillingEventSchema,
      );
      await brokenConnection.db!.createCollection('failing_source');
      for (const view of ['users', CONTRACT_LEDGER, CONTRACT_INDEX_TARGET]) {
        await createFailingView(brokenConnection, 'failing_source', view);
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeCustomerBillingPortContracts('MongoDB', () => ({
      accountPort: () => new MongoCustomerBillingAccountAdapter(users),
      readinessPort: () => new MongoGoGoPassIndexReadinessAdapter(connection),
      ledgerPort: () => new MongoGoGoPassBillingLedgerAdapter(ledger, users),
      memberDataPort: () =>
        new MongoGoGoPassBillingMemberDataAdapter(ledger, users),
      brokenAccountPort: () =>
        new MongoCustomerBillingAccountAdapter(brokenUsers),
      brokenReadinessPort: () =>
        new MongoGoGoPassIndexReadinessAdapter(brokenConnection),
      brokenLedgerPort: () =>
        new MongoGoGoPassBillingLedgerAdapter(brokenLedger, brokenUsers),
      brokenMemberDataPort: () =>
        new MongoGoGoPassBillingMemberDataAdapter(brokenLedger, brokenUsers),
      reset: async () => {
        await connection.collection('users').deleteMany({});
        for (const name of [
          CONTRACT_LEDGER,
          CONTRACT_INDEX_TARGET,
          CONTRACT_INDEX_OTHER,
          CONTRACT_INDEX_EMPTY,
        ]) {
          await dropIfThere(name);
        }
      },
      storeMembers: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection('users')
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      prepareLedger: (indexes) => prepare(CONTRACT_LEDGER, indexes),
      storeLedgerRows: async (...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(CONTRACT_LEDGER)
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      ledgerRows: async () =>
        (await storedRows(connection, CONTRACT_LEDGER)).map(
          ({ createdAt: _createdAt, ...row }) => row,
        ),
      prepareCollection: prepare,
    }));

    it('reads the members and the ledger the services always read, and builds the ledger indexes the schema declares', () => {
      expect(users.collection.collectionName).toBe('users');
      expect(ledger.collection.collectionName).toBe(CONTRACT_LEDGER);
      expect(
        GoGoPassBillingEventSchema.indexes().map(([key, indexOptions]) => ({
          key,
          ...indexOptions,
        })),
      ).toStrictEqual(
        CONTRACT_LEDGER_INDEXES.map(({ key, ...rest }) => ({ key, ...rest })),
      );
    });
  },
);
