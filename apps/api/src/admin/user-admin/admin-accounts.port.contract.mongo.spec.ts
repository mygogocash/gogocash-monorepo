import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAdminAccountsAdapter } from './admin-accounts.mongo.adapter';
import {
  describeAdminAccountsPortContract,
  type AdminAccountsContractHarness,
} from './admin-accounts.port.contract';
import { UserAdmin, UserAdminSchema } from './schemas/user-admin.schema';

/**
 * #6402 Part 14: the admin accounts port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The model is
 * the schema's own, on a connection that neither builds indexes nor creates
 * collections by itself; the unique email fence is built from the schema. Rows
 * go in through the driver, as given, and are read back the same way, with
 * their stored types. The broken store is a view over the collection that
 * fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'AdminAccountsPort on a real MongoDB (#6402 Part 14)',
  () => {
    jest.setTimeout(120_000);
    const database = `admin_accounts_port_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let admins: Model<UserAdmin>;
    let brokenAdmins: Model<UserAdmin>;
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      admins = connection.model(UserAdmin.name, UserAdminSchema);
      await admins.createCollection();
      await admins.createIndexes();
      const failing = `${admins.collection.name}_failing`;
      await createFailingView(connection, admins.collection.name, failing);
      brokenAdmins = connection.model<UserAdmin>(
        `${UserAdmin.name}Failing`,
        UserAdminSchema,
        failing,
      );
      const sample = async (run: () => Promise<unknown>) => {
        const error = await run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (thrown: unknown) => thrown as { code?: unknown },
        );
        if (typeof error.code !== 'number') throw error;
        downCodes.add(error.code);
      };
      const id = new Types.ObjectId();
      await sample(() => brokenAdmins.findOne({ _id: id }).exec());
      await sample(() => brokenAdmins.find().lean().exec());
      await sample(() =>
        brokenAdmins.create({
          username: 'sample',
          email: 'sample@example.invalid',
          password: 'sample',
        }),
      );
      await sample(() =>
        brokenAdmins
          .findByIdAndUpdate(
            id,
            { role: 'viewer' },
            { returnDocument: 'after' },
          )
          .exec(),
      );
      await sample(() => brokenAdmins.deleteOne({ _id: id }).exec());
      await sample(() =>
        new MongoTransactionAdapter(connection).run((tx) =>
          new MongoAdminAccountsAdapter(brokenAdmins).changeAdminPassword(
            { id: id.toHexString(), sessionVersion: 3, passwordHash: 'sample' },
            tx,
          ),
        ),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const harness = (): AdminAccountsContractHarness => ({
      port: () => new MongoAdminAccountsAdapter(admins),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        await admins.collection.deleteMany({});
      },
      store: async (rows) => {
        if (rows.length === 0) return;
        await admins.collection.insertMany(
          rows.map((row) => ({
            ...row,
            _id: new Types.ObjectId(row._id),
          })) as never[],
        );
      },
      stored: async () =>
        (await admins.collection.find().toArray()) as Array<
          Record<string, unknown>
        >,
      idOf: (hex) => new Types.ObjectId(hex),
      brokenPort: () => new MongoAdminAccountsAdapter(brokenAdmins),
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    });

    describeAdminAccountsPortContract('MongoDB', harness);

    describe('on MongoDB only', () => {
      it('reads and writes the collection the schema names, the email behind a unique index', async () => {
        expect(admins.collection.name).toBe('useradmins');
        const indexes = await admins.collection.indexes();
        expect(indexes.find((index) => index.key.email === 1)).toMatchObject({
          unique: true,
        });
      });

      it('answers ids as ObjectIds and times as Dates', async () => {
        await admins.collection.deleteMany({});
        const created = await new MongoAdminAccountsAdapter(admins).createAdmin(
          {
            username: 'Typed Synthetic Admin',
            email: 'typed@example.invalid',
            password: 'synthetic-hash-typed',
          },
        );
        expect(created._id).toBeInstanceOf(Types.ObjectId);
        expect(created.createdAt).toBeInstanceOf(Date);
        const [label] = await new MongoAdminAccountsAdapter(
          admins,
        ).findAdminLabels(['typed@example.invalid']);
        expect(label._id).toBeInstanceOf(Types.ObjectId);
      });
    });
  },
);
