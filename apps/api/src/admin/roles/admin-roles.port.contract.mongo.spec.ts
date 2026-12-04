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

import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { AdminRoleRecord, AdminRoleRecordSchema } from './admin-role.schema';
import { MongoAdminRolesAdapter } from './admin-roles.mongo.adapter';
import {
  describeAdminRolesPortContract,
  type AdminRolesContractHarness,
} from './admin-roles.port.contract';

/**
 * #6402 Part 18: the admin roles port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The models are
 * the schemas' own, on a connection that neither builds indexes nor creates
 * collections by itself; the unique role id fence is built from the schema.
 * Rows go in through the driver, as given, and are read back the same way,
 * with their stored types. The broken store is a view over each collection
 * that fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('AdminRolesPort on a real MongoDB (#6402 Part 18)', () => {
  jest.setTimeout(120_000);
  const database = `admin_roles_port_6402_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let roles: Model<AdminRoleRecord>;
  let admins: Model<UserAdmin>;
  let brokenRoles: Model<AdminRoleRecord>;
  let brokenAdmins: Model<UserAdmin>;
  const downCodes = new Set<number>();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    roles = connection.model(AdminRoleRecord.name, AdminRoleRecordSchema);
    admins = connection.model(UserAdmin.name, UserAdminSchema);
    await roles.createCollection();
    await roles.createIndexes();
    await admins.createCollection();
    const failingRoles = `${roles.collection.name}_failing`;
    const failingAdmins = `${admins.collection.name}_failing`;
    await createFailingView(connection, roles.collection.name, failingRoles);
    await createFailingView(connection, admins.collection.name, failingAdmins);
    brokenRoles = connection.model<AdminRoleRecord>(
      `${AdminRoleRecord.name}Failing`,
      AdminRoleRecordSchema,
      failingRoles,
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
    // Writes inside a transaction, on the driver's own session, so the
    // sample does not depend on the adapter under test.
    const inSession = async (
      work: (session: ClientSession) => Promise<unknown>,
    ) => {
      const session = await connection.startSession();
      try {
        await session.withTransaction(() => work(session));
      } finally {
        await session.endSession();
      }
    };
    await sample(() => brokenRoles.find().lean().exec());
    await sample(() => brokenRoles.findOne({ roleId: 'sample' }).exec());
    await sample(() => brokenRoles.exists({ roleId: 'sample' }).exec());
    await sample(() =>
      brokenRoles
        .updateOne(
          { roleId: 'sample' },
          { $set: { label: 'Sample' } },
          { upsert: true },
        )
        .exec(),
    );
    await sample(() =>
      brokenAdmins.aggregate([
        { $group: { _id: '$role', count: { $sum: 1 } } },
      ]),
    );
    await sample(() =>
      inSession((session) =>
        brokenRoles.create([{ roleId: 'sample', label: 'Sample' }], {
          session,
        }),
      ),
    );
    await sample(() =>
      inSession((session) =>
        brokenRoles
          .findOneAndUpdate(
            { roleId: 'sample', system: false },
            { $set: { label: 'Sample' } },
            { returnDocument: 'after', session },
          )
          .exec(),
      ),
    );
    await sample(() =>
      inSession((session) =>
        brokenRoles
          .deleteOne({ roleId: 'sample', system: false }, { session })
          .exec(),
      ),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const withId = <T extends { _id: string }>(rows: T[]) =>
    rows.map((row) => ({ ...row, _id: new Types.ObjectId(row._id) }));

  const harness = (): AdminRolesContractHarness => ({
    port: () => new MongoAdminRolesAdapter(roles, admins),
    transactions: () => new MongoTransactionAdapter(connection),
    reset: async () => {
      await roles.collection.deleteMany({});
      await admins.collection.deleteMany({});
    },
    storeRoles: async (rows) => {
      if (rows.length === 0) return;
      await roles.collection.insertMany(withId(rows) as never[]);
    },
    storeAccounts: async (rows) => {
      if (rows.length === 0) return;
      await admins.collection.insertMany(withId(rows) as never[]);
    },
    storedRoles: async () =>
      (await roles.collection.find().toArray()) as Array<
        Record<string, unknown>
      >,
    idOf: (hex) => new Types.ObjectId(hex),
    brokenPort: () => new MongoAdminRolesAdapter(brokenRoles, brokenAdmins),
    isStoreDownError: (error) => {
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'number' && downCodes.has(code);
    },
  });

  describeAdminRolesPortContract('MongoDB', harness);

  describe('on MongoDB only', () => {
    it('reads and writes the collection the schema names, the role id behind a unique index', async () => {
      expect(roles.collection.name).toBe('admin_roles');
      const indexes = await roles.collection.indexes();
      expect(indexes.find((index) => index.key.roleId === 1)).toMatchObject({
        unique: true,
      });
    });

    it('answers ids as ObjectIds and times as Dates', async () => {
      await roles.collection.deleteMany({});
      const port = new MongoAdminRolesAdapter(roles, admins);
      await new MongoTransactionAdapter(connection).run((tx) =>
        port.insertCustomRole(
          {
            roleId: 'typed_role',
            label: 'Typed Role',
            description: '',
            permissions: ['offers:edit'],
          },
          tx,
        ),
      );
      const row = (await port.findRole('typed_role')) as unknown as Record<
        string,
        unknown
      >;
      expect(row._id).toBeInstanceOf(Types.ObjectId);
      expect(row.createdAt).toBeInstanceOf(Date);
    });
  });
});
