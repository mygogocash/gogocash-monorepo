import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { hasMergePointer } from './merged-account-lock';
import { MongoReferralReconcileAdapter } from './referral-reconcile.mongo.adapter';
import { User, UserSchema } from './schemas/user.schema';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;

/**
 * The nightly repair reads friends with no inviter, limit first (#9000). A
 * member holding any merge pointer must stay out of that read: the repair
 * skips one after the limit and never writes to it, so it would keep its
 * place every night. MongoDB's `{ field: null }` also matches an array that
 * holds null, which only a real server shows.
 */
describeMongo(
  'MongoReferralReconcileAdapter merged window on a real replica set',
  () => {
    let connection: Connection;
    let users: Model<User>;

    beforeAll(async () => {
      jest.setTimeout(60_000);
      connection = await mongoose
        .createConnection(
          localMongoDatabaseUri(
            uri!,
            `referral_reconcile_${process.pid}_${Date.now()}`,
          ),
          { autoIndex: false, autoCreate: false },
        )
        .asPromise();
      users = connection.model(User.name, UserSchema);
      await users.createCollection();
    });

    afterAll(async () => {
      if (!connection) return;
      try {
        await connection.dropDatabase();
      } finally {
        await connection.close();
      }
    });

    it('leaves out every stored pointer before the limit, an array holding null included', async () => {
      const kept = new Types.ObjectId();
      const closed: Array<[Types.ObjectId, unknown]> = [
        [new Types.ObjectId(), [null]],
        [new Types.ObjectId(), [null, kept]],
        [new Types.ObjectId(), []],
        [new Types.ObjectId(), kept],
        [new Types.ObjectId(), 'closed by support'],
        [new Types.ObjectId(), ''],
        [new Types.ObjectId(), 0],
        [new Types.ObjectId(), {}],
      ];
      const open = new Types.ObjectId();
      const storedNull = new Types.ObjectId();
      // Through the driver: the schema would cast these pointers away.
      await users.collection.insertMany([
        ...closed.map(([_id, pointer]) => ({
          _id,
          referred_by: null,
          merged_into_user_id: pointer,
        })),
        { _id: open, referred_by: '' },
        { _id: storedNull, merged_into_user_id: null },
      ]);
      const adapter = new MongoReferralReconcileAdapter(connection, users);
      const ids = [...closed.map(([id]) => id), open, storedNull];

      const found = await adapter.findUsersWithoutInviter(ids, ids.length);

      expect(found.map((row) => row._id.toHexString()).sort()).toEqual(
        [open, storedNull].map((id) => id.toHexString()).sort(),
      );
      expect(found.filter((row) => hasMergePointer(row))).toEqual([]);
    });

    it('reaches the open friend behind a full window of array pointers', async () => {
      const closed = [1, 2, 3].map(() => new Types.ObjectId());
      const open = new Types.ObjectId();
      await users.collection.insertMany([
        ...closed.map((_id) => ({ _id, merged_into_user_id: [null] })),
        { _id: open },
      ]);
      const adapter = new MongoReferralReconcileAdapter(connection, users);

      const found = await adapter.findUsersWithoutInviter([...closed, open], 1);

      expect(found.map((row) => row._id.toHexString())).toEqual([
        open.toHexString(),
      ]);
    });
  },
);
