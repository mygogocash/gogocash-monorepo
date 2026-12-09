import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { describeAdminRosterContract } from './admin-accounts.roster.contract';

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
 * fails every read and refuses every write; for the roster lock (#6402
 * Part 19) it is a second database of the same client whose lock collection
 * is such a view, so a run on the healthy connection still reaches it.
 */
/** Where the roster lock lives (`MongoAdminAccountsAdapter.takeRosterLock`). */
const ROSTER_LOCK_COLLECTION = 'admin_security_locks';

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
    let brokenLocks: Connection;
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
      brokenLocks = connection.useDb(`${database}_broken`);
      await brokenLocks.db!.createCollection('locks_source');
      await createFailingView(
        brokenLocks,
        'locks_source',
        ROSTER_LOCK_COLLECTION,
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
      // #6402 Part 19: the roster's commands, raw, on the broken stores.
      await sample(() =>
        brokenAdmins
          .find({})
          .select('-password')
          .skip(0)
          .limit(1)
          .lean()
          .exec(),
      );
      await sample(() => brokenAdmins.countDocuments({}).exec());
      const inRun = (work: (session: ClientSession) => Promise<unknown>) =>
        sample(async () => {
          const session = await connection.startSession();
          try {
            await session.withTransaction(() => work(session));
          } finally {
            await session.endSession();
          }
        });
      await inRun((session) =>
        brokenLocks
          .collection(ROSTER_LOCK_COLLECTION)
          .findOneAndUpdate(
            { _id: 'superadmin-roster' as never },
            { $inc: { sequence: 1 } },
            { upsert: true, session },
          ),
      );
      await inRun((session) =>
        brokenAdmins
          .findById(id)
          .select('-password')
          .session(session)
          .lean()
          .exec(),
      );
      await inRun((session) =>
        brokenAdmins
          .countDocuments({ role: 'superadmin' })
          .session(session)
          .exec(),
      );
      await inRun((session) =>
        brokenAdmins
          .findOneAndUpdate(
            { _id: id, role: 'superadmin' },
            { $set: { role: 'viewer' } },
            { returnDocument: 'after', session },
          )
          .select('-password')
          .exec(),
      );
      await inRun((session) =>
        brokenAdmins
          .findOneAndDelete({ _id: id, role: 'superadmin' }, { session })
          .select('-password')
          .exec(),
      );
    });

    afterAll(async () => {
      await brokenLocks?.dropDatabase().catch(() => undefined);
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

    describeAdminRosterContract('MongoDB', () => ({
      ...harness(),
      port: () => new MongoAdminAccountsAdapter(admins, connection),
      reset: async () => {
        await admins.collection.deleteMany({});
        await connection.collection(ROSTER_LOCK_COLLECTION).deleteMany({});
      },
      storedLocks: async () =>
        (await connection
          .collection(ROSTER_LOCK_COLLECTION)
          .find()
          .toArray()) as Array<Record<string, unknown>>,
      brokenPort: () =>
        new MongoAdminAccountsAdapter(brokenAdmins, brokenLocks),
    }));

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
          null,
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
