import mongoose, { type Connection, type Model, type Schema } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import {
  Membership,
  MembershipSchema,
} from '../membership/schemas/membership.schema';
import { runMemberMerge } from './member-merge-write';
import { MongoMemberMergeWriteAdapter } from './member-merge-write.mongo.adapter';
import {
  describeMemberMergeWritePortContract,
  type MemberMergeWriteContractHarness,
  type MemberMergeWriteStoreKind,
} from './member-merge-write.port.contract';
import { describeMemberMergeWriteSwitch } from './testing/member-merge-write-switch.scenarios';
import {
  MEMBER_MERGE_ID_INDEX,
  MemberMerge,
  MemberMergeSchema,
} from './schemas/member-merge.schema';

/**
 * #6405 Part 5, PR B: the merge write port on a REAL MongoDB replica set,
 * with the real `MongoTransactionAdapter`. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does, and the collections are created here with no index: the merge
 * records' unique `merge_id` index is the one `ensureRecordIndexes` builds,
 * so the duplicate and the write conflict a claim meets are the server's
 * own. Each reset drops it again.
 *
 * The broken port runs on a second database in which each collection is a
 * view under its real name, which fails every read and refuses every
 * write, so the adapter meets a real store failure and not a stub. The
 * collection names and the index the adapter builds are pinned here too.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SCHEMAS: Record<MemberMergeWriteStoreKind, [string, Schema]> = {
  users: [User.name, UserSchema],
  merges: [MemberMerge.name, MemberMergeSchema],
  withdraws: [Withdraw.name, WithdrawSchema],
  memberships: [Membership.name, MembershipSchema],
};
const KINDS = Object.keys(SCHEMAS) as MemberMergeWriteStoreKind[];

type Models = Record<MemberMergeWriteStoreKind, Model<unknown>>;

function modelsOn(connection: Connection): Models {
  return Object.fromEntries(
    KINDS.map((kind) => [kind, connection.model(...SCHEMAS[kind])]),
  ) as unknown as Models;
}

const adapterOn = (models: Models) =>
  new MongoMemberMergeWriteAdapter(
    models.users as never,
    models.merges as never,
    models.withdraws as never,
    models.memberships as never,
  );

describeLocalMongo(
  'MongoMemberMergeWriteAdapter on a real MongoDB (#6405 Part 5, PR B)',
  () => {
    jest.setTimeout(120_000);
    // A database name holds at most 63 characters; `_broken` is added below.
    const database = `member_merge_w_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brokenConnection: Connection;
    let models: Models;
    let brokenModels: Models;

    const collectionOf = (kind: MemberMergeWriteStoreKind): string =>
      models[kind].collection.collectionName;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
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

    const harness = (): MemberMergeWriteContractHarness => ({
      port: () => adapterOn(models),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        for (const kind of KINDS) {
          await connection.collection(collectionOf(kind)).deleteMany({});
        }
        await connection.collection(collectionOf('merges')).dropIndexes();
      },
      store: async (kind, ...rows) => {
        if (rows.length === 0) return;
        await connection
          .collection(collectionOf(kind))
          .insertMany(rows.map((row) => ({ ...row })) as never);
      },
      storeIn: async (tx, kind, row) => {
        await connection
          .collection(collectionOf(kind))
          .insertOne({ ...row } as never, { session: mongoSessionOf(tx) });
      },
      stored: async (kind) =>
        connection.collection(collectionOf(kind)).find({}).toArray(),
      broken: () => ({
        port: adapterOn(brokenModels),
        transactions: new MongoTransactionAdapter(brokenConnection),
      }),
    });

    describeMemberMergeWritePortContract('MongoDB', harness);
    describeMemberMergeWriteSwitch('MongoDB', harness, runMemberMerge);

    describe('what only a real store shows', () => {
      it('writes the collections the merge write always wrote', () => {
        expect(
          Object.fromEntries(KINDS.map((k) => [k, collectionOf(k)])),
        ).toEqual({
          users: 'users',
          merges: 'member_merges',
          withdraws: 'withdraws',
          memberships: 'memberships',
        });
      });

      it('ensureRecordIndexes builds the unique merge_id index under its name', async () => {
        const merges = connection.collection(collectionOf('merges'));
        await merges.dropIndexes();

        await adapterOn(models).ensureRecordIndexes();

        const indexes = await merges.indexes();
        expect(
          indexes
            .filter((index) => index.name !== '_id_')
            .map(({ name, key, unique }) => ({ name, key, unique })),
        ).toEqual([
          { name: MEMBER_MERGE_ID_INDEX, key: { merge_id: 1 }, unique: true },
        ]);
      });
    });
  },
);
