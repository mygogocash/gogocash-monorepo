import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import { describeWithdrawHistorySwitch } from './testing/withdraw-history-switch.scenarios';
import {
  describeWithdrawHistoryReadPortContract,
  type WithdrawHistoryStoreKind,
} from './withdraw-history-read.port.contract';
import { MongoWithdrawReadAdapter } from './withdraw-read.mongo.adapter';

/**
 * #6405 Part 25b: the withdraw read port's history reads on a REAL MongoDB
 * replica set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 *
 * The connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does, and the collections are created here. Nothing here writes through
 * the port, so no index is built: the reads need none to answer.
 *
 * The broken port runs on a second database in which each collection is a
 * view under its real name that fails every read, so the adapter meets a
 * real store failure and not a stub. Each command as it goes on the wire
 * (main's filter in main's key order, and every option it carries besides
 * what the driver adds) is pinned here too, the populate's own read of the
 * owner included.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const { EJSON } = mongoose.mongo.BSON;

/** What the driver adds to every command; not an option the adapter sent. */
const DRIVER_METADATA = new Set([
  'lsid',
  '$clusterTime',
  '$db',
  '$readPreference',
  'readConcern',
]);

const SCHEMAS: Record<WithdrawHistoryStoreKind, [string, mongoose.Schema]> = {
  users: [User.name, UserSchema],
  withdraws: [Withdraw.name, WithdrawSchema],
};
const KINDS = Object.keys(SCHEMAS) as WithdrawHistoryStoreKind[];

type Models = Record<WithdrawHistoryStoreKind, Model<unknown>>;

function modelsOn(connection: Connection): Models {
  return Object.fromEntries(
    KINDS.map((kind) => [kind, connection.model(...SCHEMAS[kind])]),
  ) as unknown as Models;
}

/** A model the history never reads: any method throws, naming it. */
const unreadModel = (name: string): never =>
  new Proxy(
    {},
    {
      get: (_target, prop) =>
        prop === 'then'
          ? undefined
          : () => {
              throw new Error(`the history read the ${name} model`);
            },
    },
  ) as never;

const adapterOn = (models: Models) =>
  new MongoWithdrawReadAdapter(
    models.users as never,
    unreadModel('FeeRate'),
    unreadModel('Conversion'),
    models.withdraws as never,
    unreadModel('WalletAdjustment'),
    unreadModel('UserMyCashback'),
  );

describeLocalMongo(
  'MongoWithdrawReadAdapter history on a real MongoDB (#6405 Part 25b)',
  () => {
    jest.setTimeout(60_000);
    // A database name holds at most 63 characters; `_broken` is added below.
    const database = `withdraw_hist_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;
    const commands: Array<Record<string, unknown>> = [];

    const collectionOf = (kind: WithdrawHistoryStoreKind): string =>
      models[kind].collection.collectionName;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        if (event.databaseName !== database) return;
        if (!['find', 'aggregate', 'count'].includes(event.commandName)) {
          return;
        }
        commands.push(event.command as Record<string, unknown>);
      });
      models = modelsOn(connection);
      for (const kind of KINDS) {
        await connection.db!.createCollection(collectionOf(kind));
      }

      brokenConnection = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, `${database}_broken`),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      brokenModels = modelsOn(brokenConnection);
      await brokenConnection.db!.createCollection('failing_source');
      for (const kind of KINDS) {
        await createFailingView(
          brokenConnection,
          'failing_source',
          collectionOf(kind),
        );
      }
    });

    afterAll(async () => {
      await brokenConnection?.dropDatabase().catch(() => undefined);
      await brokenConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const mongoHarness = () => ({
      port: () => adapterOn(models),
      reset: async () => {
        for (const kind of KINDS) {
          await connection.collection(collectionOf(kind)).deleteMany({});
        }
      },
      store: async (
        kind: WithdrawHistoryStoreKind,
        ...rows: Array<Record<string, unknown>>
      ) => {
        if (rows.length === 0) return;
        await connection
          .collection(collectionOf(kind))
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      brokenPort: () => adapterOn(brokenModels),
    });

    describeWithdrawHistoryReadPortContract('MongoDB', mongoHarness);

    describeWithdrawHistorySwitch('MongoDB', mongoHarness);

    describe('what only a real store shows', () => {
      it('reads the collections the history always read', () => {
        expect(
          Object.fromEntries(KINDS.map((k) => [k, collectionOf(k)])),
        ).toEqual({ users: 'users', withdraws: 'withdraws' });
      });

      it('sends each read on the wire as main sends it: same keys in the same order, with its options and no time limit', async () => {
        const port = adapterOn(models);
        const member = new mongoose.Types.ObjectId('64052b01000000000000abc1');
        const withdrawal = new mongoose.Types.ObjectId(
          '64052b020000000000000301',
        );
        await connection.collection('users').insertOne({
          _id: member,
          email: 'wire@example.invalid',
          mobile: '+66000000001',
        } as never);
        await connection.collection('withdraws').insertOne({
          _id: withdrawal,
          user_id: member,
          status: 'pending',
        } as never);
        commands.length = 0;

        try {
          await port.memberWithdrawals(member, {
            search: 'a.c',
            skip: 20,
            limit: 10,
          });
          await port.memberWithdrawals(member, { skip: 0, limit: 10 });
          await port.memberWithdrawals(member, {
            search: '',
            skip: 0,
            limit: 10,
          });
          await port.countMemberWithdrawals(member, 'a.c');
          await port.countMemberWithdrawals(member, '');
          await port.countMemberWithdrawalsIn(member, 'pending');
          await port.countMemberWithdrawalsIn(member, 'settled');
          await port.countMemberWithdrawalsIn(member, 'released');
          await port.findWithdrawalDetail(
            withdrawal.toHexString(),
            member.toHexString(),
          );
          await port.findWithdrawalDetail(withdrawal.toHexString());
        } finally {
          await connection.collection('users').deleteMany({});
          await connection.collection('withdraws').deleteMany({});
        }

        const wire = commands.map((command) => {
          const name = String(
            ['find', 'aggregate', 'count'].find((key) => key in command),
          );
          const body = name === 'find' ? 'filter' : 'pipeline';
          return {
            command: `${name} ${String(command[name])}`,
            // The driver sends a sort as a Map; read as an object here.
            options: Object.fromEntries(
              Object.entries(command)
                .filter(
                  ([key]) =>
                    key !== name && key !== body && !DRIVER_METADATA.has(key),
                )
                .map(([key, value]) => [
                  key,
                  value instanceof Map ? Object.fromEntries(value) : value,
                ]),
            ),
            query: EJSON.stringify(command[body]),
          };
        });
        const oid = (id: mongoose.Types.ObjectId) =>
          `{"$oid":"${id.toHexString()}"}`;
        const search =
          '"$or":[' +
          ['address', 'account_name', 'bank_name', 'account_number']
            .map((field) => `{"${field}":{"$regex":"a\\\\.c","$options":"i"}}`)
            .join(',') +
          ']';
        // Mongoose's cast puts the search's `$or` before the member, on main
        // as here (recording `403-list-search-bank-any-case.json`).
        // The withdrawal schema hides two fields, which Mongoose sends as a
        // projection; `countDocuments` is an aggregate that counts; the
        // detail asks for one row, then reads its owner's email and mobile.
        const hidesReturnFields = {
          projection: { return_evidence_file: 0, return_reason: 0 },
        };
        const counted = (match: string) =>
          `[{"$match":${match}},{"$group":{"_id":1,"n":{"$sum":1}}}]`;
        const ownerRead = {
          command: 'find users',
          options: { projection: { email: 1, mobile: 1 } },
          query: `{"_id":{"$in":[${oid(member)}]}}`,
        };
        expect(wire).toEqual([
          {
            command: 'find withdraws',
            options: {
              ...hidesReturnFields,
              sort: { createdAt: -1 },
              skip: 20,
              limit: 10,
            },
            query: `{${search},"user_id":${oid(member)}}`,
          },
          {
            command: 'find withdraws',
            options: {
              ...hidesReturnFields,
              sort: { createdAt: -1 },
              skip: 0,
              limit: 10,
            },
            query: `{"user_id":${oid(member)}}`,
          },
          // An empty search adds no clause, on the page as on the total.
          {
            command: 'find withdraws',
            options: {
              ...hidesReturnFields,
              sort: { createdAt: -1 },
              skip: 0,
              limit: 10,
            },
            query: `{"user_id":${oid(member)}}`,
          },
          {
            command: 'aggregate withdraws',
            options: { cursor: {} },
            query: counted(`{${search},"user_id":${oid(member)}}`),
          },
          {
            command: 'aggregate withdraws',
            options: { cursor: {} },
            query: counted(`{"user_id":${oid(member)}}`),
          },
          {
            command: 'aggregate withdraws',
            options: { cursor: {} },
            query: counted(`{"user_id":${oid(member)},"status":"pending"}`),
          },
          {
            command: 'aggregate withdraws',
            options: { cursor: {} },
            query: counted(
              `{"user_id":${oid(member)},"status":{"$in":["approved","paid","completed"]}}`,
            ),
          },
          {
            command: 'aggregate withdraws',
            options: { cursor: {} },
            query: counted(
              `{"user_id":${oid(member)},"status":{"$in":["rejected","returned"]}}`,
            ),
          },
          {
            command: 'find withdraws',
            options: { ...hidesReturnFields, limit: 1, singleBatch: true },
            query: `{"_id":${oid(withdrawal)},"user_id":${oid(member)}}`,
          },
          ownerRead,
          {
            command: 'find withdraws',
            options: { ...hidesReturnFields, limit: 1, singleBatch: true },
            query: `{"_id":${oid(withdrawal)}}`,
          },
          ownerRead,
        ]);
      });
    });
  },
);
