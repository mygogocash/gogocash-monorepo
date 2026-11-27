import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoAdminInviteAdapter } from './admin-invite.mongo.adapter';
import {
  describeAdminInvitePortContract,
  type AdminInviteContractHarness,
} from './admin-invite.port.contract';
import {
  AdminInviteState,
  AdminInviteStateSchema,
} from './schemas/admin-invite-state.schema';
import { AdminToken, AdminTokenSchema } from './schemas/admin-token.schema';
import {
  UserAdmin,
  UserAdminSchema,
} from './user-admin/schemas/user-admin.schema';

/**
 * #6402 Part 17: the invite port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The models
 * are the schemas' own, on a connection that neither builds indexes nor
 * creates collections by itself; the unique fences (an admin's email, a
 * token's hash, a state's email) and the token expiry index are built from
 * the schemas. Rows go in through the driver, ids as ObjectIds. The broken
 * store is a view over each collection that fails every read and refuses
 * every write. Every date sits in 2099, past the expiry index's reach.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const isObjectId = (value: unknown): value is Types.ObjectId =>
  value instanceof Types.ObjectId;

/** A stored row as the contract reads it: ids as text, store fields dropped. */
function readBack(row: Row, drop: readonly string[]): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (drop.includes(key)) continue;
    out[key] = isObjectId(value) ? value.toHexString() : value;
  }
  return out;
}

/** A contract row as the driver stores it: ids as ObjectIds. */
function storeForm(row: Row, idFields: readonly string[]): Row {
  const out: Row = { ...row };
  for (const field of idFields) {
    if (typeof out[field] === 'string') {
      out[field] = new Types.ObjectId(out[field]);
    }
  }
  return out;
}

const STORE_FIELDS = ['__v', 'createdAt', 'updatedAt'];

describeLocalMongo('AdminInvitePort on a real MongoDB (#6402 Part 17)', () => {
  jest.setTimeout(120_000);
  const database = `admin_invite_port_6402_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let admins: Model<UserAdmin>;
  let tokens: Model<AdminToken>;
  let states: Model<AdminInviteState>;
  let brokenAdmins: Model<UserAdmin>;
  let brokenTokens: Model<AdminToken>;
  let brokenStates: Model<AdminInviteState>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    admins = connection.model(UserAdmin.name, UserAdminSchema);
    tokens = connection.model(AdminToken.name, AdminTokenSchema);
    states = connection.model(AdminInviteState.name, AdminInviteStateSchema);
    for (const model of [admins, tokens, states] as Array<Model<never>>) {
      await model.createCollection();
      await model.createIndexes();
    }
    const failing = (model: Model<never>) => `${model.collection.name}_failing`;
    for (const model of [admins, tokens, states] as Array<Model<never>>) {
      await createFailingView(
        connection,
        model.collection.name,
        failing(model),
      );
    }
    brokenAdmins = connection.model<UserAdmin>(
      `${UserAdmin.name}Failing`,
      UserAdminSchema,
      failing(admins as never),
    );
    brokenTokens = connection.model<AdminToken>(
      `${AdminToken.name}Failing`,
      AdminTokenSchema,
      failing(tokens as never),
    );
    brokenStates = connection.model<AdminInviteState>(
      `${AdminInviteState.name}Failing`,
      AdminInviteStateSchema,
      failing(states as never),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  it('keeps the collections and the unique and expiry indexes the store relies on', async () => {
    expect([
      admins.collection.name,
      tokens.collection.name,
      states.collection.name,
    ]).toEqual(['useradmins', 'admintokens', 'admin_invite_states']);
    const keyed = async (model: Model<never>) =>
      (await model.collection.indexes()).map((index) => ({
        key: index.key,
        unique: index.unique === true,
        expireAfterSeconds: index.expireAfterSeconds,
      }));
    expect(await keyed(admins as never)).toContainEqual({
      key: { email: 1 },
      unique: true,
      expireAfterSeconds: undefined,
    });
    const tokenIndexes = await keyed(tokens as never);
    expect(tokenIndexes).toContainEqual({
      key: { tokenHash: 1 },
      unique: true,
      expireAfterSeconds: undefined,
    });
    expect(tokenIndexes).toContainEqual({
      key: { expiresAt: 1 },
      unique: false,
      expireAfterSeconds: 0,
    });
    expect(await keyed(states as never)).toContainEqual({
      key: { email: 1 },
      unique: true,
      expireAfterSeconds: undefined,
    });
  });

  const read = async (model: Model<never>, drop: readonly string[]) =>
    (
      await connection
        .collection(model.collection.name)
        .find({}, { sort: { $natural: 1 } })
        .toArray()
    ).map((row) => readBack(row as Row, drop));

  const harness = (): AdminInviteContractHarness => ({
    port: () => new MongoAdminInviteAdapter(admins, tokens, states),
    brokenPort: () =>
      new MongoAdminInviteAdapter(brokenAdmins, brokenTokens, brokenStates),
    reset: async () => {
      for (const model of [admins, tokens, states] as Array<Model<never>>) {
        await connection.collection(model.collection.name).deleteMany({});
      }
    },
    store: async (rows) => {
      const insert = async (model: Model<never>, list: Row[]) => {
        if (list.length === 0) return;
        await connection.collection(model.collection.name).insertMany(list);
      };
      await insert(
        admins as never,
        (rows.admins ?? []).map((row) => storeForm(row, ['_id'])),
      );
      await insert(
        tokens as never,
        (rows.tokens ?? []).map((row) => storeForm(row, ['_id', 'adminId'])),
      );
      await insert(
        states as never,
        (rows.states ?? []).map((row) => storeForm(row, ['_id'])),
      );
    },
    admins: () => read(admins as never, STORE_FIELDS),
    tokens: () => read(tokens as never, STORE_FIELDS),
    states: () => read(states as never, ['_id', ...STORE_FIELDS]),
    run: (fn) => new MongoTransactionAdapter(connection).run(fn),
  });

  describeAdminInvitePortContract('MongoDB', harness);
});
