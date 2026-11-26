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
import { MongoAdminSessionAdapter } from './admin-session.mongo.adapter';
import {
  describeAdminSessionPortContract,
  type AdminSessionContractHarness,
} from './admin-session.port.contract';
import {
  AdminRefreshChain,
  AdminRefreshChainSchema,
} from './schemas/admin-refresh-chain.schema';

/**
 * #6402 Part 16: the session port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The models are
 * the schemas' own, on a connection that neither builds indexes nor creates
 * collections by itself; the chains' unique `chain_id` fence (and their
 * expiry index) are built from the schema. Rows go in through the driver, as
 * given. The broken store is a view over each collection that fails every
 * read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const CHAIN_FIELDS = [
  'admin_id',
  'chain_id',
  'session_channel',
  'current_jti',
  'revoked_at',
  'expires_at',
];

describeLocalMongo('AdminSessionPort on a real MongoDB (#6402 Part 16)', () => {
  jest.setTimeout(120_000);
  const database = `admin_session_port_6402_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let admins: Model<UserAdmin>;
  let chains: Model<AdminRefreshChain>;
  let brokenAdmins: Model<UserAdmin>;
  let brokenChains: Model<AdminRefreshChain>;
  const downCodes = new Set<number>();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    admins = connection.model(UserAdmin.name, UserAdminSchema);
    chains = connection.model(AdminRefreshChain.name, AdminRefreshChainSchema);
    await admins.createCollection();
    await chains.createCollection();
    await chains.createIndexes();
    const failing = (model: Model<never>) => `${model.collection.name}_failing`;
    await createFailingView(
      connection,
      admins.collection.name,
      failing(admins as never),
    );
    await createFailingView(
      connection,
      chains.collection.name,
      failing(chains as never),
    );
    brokenAdmins = connection.model<UserAdmin>(
      `${UserAdmin.name}Failing`,
      UserAdminSchema,
      failing(admins as never),
    );
    brokenChains = connection.model<AdminRefreshChain>(
      `${AdminRefreshChain.name}Failing`,
      AdminRefreshChainSchema,
      failing(chains as never),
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
    await sample(() => brokenAdmins.findOne({ _id: id }).lean().exec());
    await sample(() =>
      brokenAdmins
        .updateOne({ _id: id }, { $inc: { session_version: 1 } })
        .exec(),
    );
    await sample(() =>
      brokenChains.create({
        admin_id: id,
        chain_id: 'sample',
        session_channel: 'web',
        current_jti: 'sample',
        revoked_at: null,
        expires_at: new Date('2099-01-01T00:00:00.000Z'),
      }),
    );
    await sample(() =>
      brokenChains
        .updateOne(
          { chain_id: 'sample' },
          { $set: { revoked_at: new Date('2099-01-01T00:00:00.000Z') } },
          { upsert: true },
        )
        .exec(),
    );
    await sample(() =>
      brokenChains
        .findOneAndUpdate(
          { chain_id: 'sample' },
          [{ $set: { current_jti: 'next' } }],
          { returnDocument: 'before', updatePipeline: true },
        )
        .lean()
        .exec(),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const hexOf = (id: unknown) => (id as Types.ObjectId).toHexString();

  const harness = (): AdminSessionContractHarness => ({
    port: () => new MongoAdminSessionAdapter(admins, chains),
    reset: async () => {
      await admins.collection.deleteMany({});
      await chains.collection.deleteMany({});
    },
    storeAdmins: async (rows) => {
      if (rows.length === 0) return;
      await admins.collection.insertMany(
        rows.map((row) => ({
          ...row,
          _id: new Types.ObjectId(row._id),
        })) as never[],
      );
    },
    storeChains: async (rows) => {
      if (rows.length === 0) return;
      await chains.collection.insertMany(
        rows.map((row) => ({
          ...row,
          admin_id: new Types.ObjectId(row.admin_id),
        })) as never[],
      );
    },
    storedAdmins: async () =>
      (await admins.collection.find().toArray()).map((row) => ({
        _id: hexOf(row._id),
        ...('session_version' in row
          ? { session_version: row.session_version }
          : {}),
      })),
    storedChains: async () =>
      (await chains.collection.find().toArray()).map((row) => {
        const record = row as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const field of CHAIN_FIELDS) {
          if (!(field in record)) continue;
          out[field] =
            field === 'admin_id' ? hexOf(record[field]) : record[field];
        }
        return out;
      }),
    brokenPort: () => new MongoAdminSessionAdapter(brokenAdmins, brokenChains),
    isStoreDownError: (error) => {
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'number' && downCodes.has(code);
    },
  });

  describeAdminSessionPortContract('MongoDB', harness);

  describe('on MongoDB only', () => {
    it('reads and writes the collections the schemas name, the chain id behind a unique index', async () => {
      expect([admins.collection.name, chains.collection.name]).toEqual([
        'useradmins',
        'admin_refresh_chains',
      ]);
      const indexes = await chains.collection.indexes();
      expect(indexes.find((index) => index.key.chain_id === 1)).toMatchObject({
        unique: true,
      });
    });

    it("stores a started chain through the model, with the schema's version key and timestamps", async () => {
      await harness().reset();
      await new MongoAdminSessionAdapter(admins, chains).startChain({
        adminId: 'a00000000000000000000001',
        chainId: 'model-created-chain',
        channel: 'web',
        currentJti: 'model-created-jti',
        expiresAt: new Date('2099-11-30T05:00:00.000Z'),
      });
      const [row] = await chains.collection.find().toArray();
      expect(Object.keys(row).sort()).toEqual([
        '__v',
        '_id',
        'admin_id',
        'chain_id',
        'createdAt',
        'current_jti',
        'expires_at',
        'revoked_at',
        'session_channel',
        'updatedAt',
      ]);
      expect(row.admin_id).toBeInstanceOf(Types.ObjectId);
    });
  });
});
