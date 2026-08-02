import mongoose, { Model, Types } from 'mongoose';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  MYCASHBACK_LINK_INDEX,
  migrateMyCashbackLinkIndex,
} from '../src/user/mycashback-link-index.migration';
import type { MyCashbackLinkIndexDatabase } from '../src/user/mycashback-link-index.migration';

/**
 * Integration test for `uniq_user_mycashback_linked_id` against a REAL MongoDB —
 * the one MyCashback account → at most one user guarantee (#810 follow-up).
 *
 * `mycashback_linked_ids` is the only thing authorising a MyCashback balance
 * deduction, so two users holding the same id could each withdraw the same
 * balance: the same real money paid out twice. A unit test cannot cover this —
 * the guarantee IS the server-side index, and its correctness turns on a MongoDB
 * behaviour no mock reproduces: a multikey unique index treats an EMPTY array as
 * a single `undefined` key, so a plain `unique: true` would reject the second
 * user carrying the `default: []` link set. Only the partial filter makes it
 * usable, and only a real server proves that.
 *
 * Runs only when MONGO_URI is set (locally: `npm run e2e:up` then
 * `MONGO_URI=mongodb://localhost:27017/inttest npm run test:e2e`). Uses its own
 * collection so it never touches another suite's users.
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

suite('uniq_user_mycashback_linked_id — real Mongo (#810)', () => {
  let connection: mongoose.Connection;
  let userModel: Model<User>;
  let firebaseSeq = 0;

  /** A minimally valid user; `id_firebase` is required and unique. */
  function newUser(mycashback_linked_ids: Types.ObjectId[]) {
    firebaseSeq += 1;
    return {
      id_firebase: `mcb-link-idx-${Date.now()}-${firebaseSeq}`,
      mycashback_linked_ids,
    };
  }

  async function duplicateKeyErrorFrom(
    write: () => Promise<unknown>,
  ): Promise<{ code?: number; message: string }> {
    try {
      await write();
    } catch (error) {
      return error as { code?: number; message: string };
    }
    throw new Error('expected a duplicate key error, but the write succeeded');
  }

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI as string)
      .asPromise();
    // Own collection: the guarantee is collection-scoped, and borrowing `users`
    // would make this suite fight the other e2e specs over the same documents.
    userModel = connection.model(User.name, UserSchema, 'users_mcb_link_idx');
    await userModel.collection.drop().catch(() => undefined);
    await userModel.syncIndexes();
  });

  afterAll(async () => {
    await userModel?.collection.drop().catch(() => undefined);
    await connection?.close();
  });

  it('is built from the schema as a unique partial index', async () => {
    const index = (await userModel.collection.indexes()).find(
      (candidate) => candidate.name === MYCASHBACK_LINK_INDEX.name,
    );

    expect(index).toMatchObject({
      key: { mycashback_linked_ids: 1 },
      unique: true,
      partialFilterExpression: { 'mycashback_linked_ids.0': { $exists: true } },
    });
  });

  it('lets many users share an EMPTY link set', async () => {
    // The case a plain `unique: true` breaks: MongoDB indexes an empty array as
    // one `undefined` key, so without the partial filter the second insert here
    // would fail — and almost every user carries the `default: []`.
    await expect(
      userModel.create([newUser([]), newUser([]), newUser([])]),
    ).resolves.toHaveLength(3);

    expect(
      await userModel.countDocuments({
        'mycashback_linked_ids.0': { $exists: false },
      }),
    ).toBe(3);
  });

  it('refuses to link the same MyCashback account to a second user', async () => {
    const shared = new Types.ObjectId();
    await userModel.create(newUser([shared]));

    const error = await duplicateKeyErrorFrom(() =>
      userModel.create(newUser([shared])),
    );

    expect(error.code).toBe(11000);
    expect(error.message).toContain(MYCASHBACK_LINK_INDEX.name);
    expect(
      await userModel.countDocuments({ mycashback_linked_ids: shared }),
    ).toBe(1);
  });

  it('lets one user hold several distinct MyCashback accounts', async () => {
    const ids = [new Types.ObjectId(), new Types.ObjectId()];

    const created = await userModel.create(newUser(ids));

    expect(created.mycashback_linked_ids).toHaveLength(2);
  });

  it('admits the first update from unlinked to linked and rejects the second', async () => {
    // The backfill's write shape: an unlinked user is updated to hold one id.
    const claimed = new Types.ObjectId();
    const first = await userModel.create(newUser([]));
    const second = await userModel.create(newUser([]));

    await expect(
      userModel.updateOne(
        { _id: first._id },
        { $set: { mycashback_linked_ids: [claimed] } },
      ),
    ).resolves.toMatchObject({ modifiedCount: 1 });

    const error = await duplicateKeyErrorFrom(() =>
      userModel.updateOne(
        { _id: second._id },
        { $set: { mycashback_linked_ids: [claimed] } },
      ),
    );

    expect(error.code).toBe(11000);
    expect(
      await userModel.countDocuments({ mycashback_linked_ids: claimed }),
    ).toBe(1);
  });

  it('rejects adding an already-claimed account to a second user', async () => {
    const claimed = new Types.ObjectId();
    await userModel.create(newUser([claimed]));
    const other = await userModel.create(newUser([new Types.ObjectId()]));

    const error = await duplicateKeyErrorFrom(() =>
      userModel.updateOne(
        { _id: other._id },
        { $addToSet: { mycashback_linked_ids: claimed } },
      ),
    );

    expect(error.code).toBe(11000);
  });

  describe('migration', () => {
    beforeEach(async () => {
      await userModel.collection.drop().catch(() => undefined);
    });

    /** The migration always targets `users`; point it at this suite's collection. */
    function scopedDatabase(): MyCashbackLinkIndexDatabase {
      const db = connection.db as unknown as {
        collection(name: string): never;
      };
      return { collection: () => db.collection('users_mcb_link_idx') };
    }

    it('creates the index on an existing database and is idempotent', async () => {
      const first = await migrateMyCashbackLinkIndex(scopedDatabase(), {
        apply: true,
      });
      const second = await migrateMyCashbackLinkIndex(scopedDatabase(), {
        apply: true,
      });

      expect(first.index.action).toBe('created');
      expect(second.index.action).toBe('ready');
      expect(second.ready).toBe(true);
      expect(
        (await userModel.collection.indexes()).filter(
          (index) => index.name === MYCASHBACK_LINK_INDEX.name,
        ),
      ).toHaveLength(1);
    });

    it('names the conflicting users instead of failing on an opaque E11000', async () => {
      // Pre-existing violating data, i.e. what an operator inherits: the index
      // build itself would just say "duplicate key" without saying who.
      const shared = new Types.ObjectId();
      const [a, b] = await userModel.collection
        .insertMany([
          newUser([shared]) as never,
          newUser([shared]) as never,
          newUser([]) as never,
        ])
        .then((result) => Object.values(result.insertedIds).map(String));

      const preview = await migrateMyCashbackLinkIndex(scopedDatabase(), {
        apply: false,
      });

      expect(preview.ready).toBe(false);
      expect(preview.index.action).toBe('blocked');
      expect(preview.conflicts).toEqual([
        { mycashbackId: String(shared), userIds: [a, b].sort() },
      ]);
      await expect(
        migrateMyCashbackLinkIndex(scopedDatabase(), { apply: true }),
      ).rejects.toThrow(/linked to more than one user/i);
      expect(
        (await userModel.collection.indexes()).some(
          (index) => index.name === MYCASHBACK_LINK_INDEX.name,
        ),
      ).toBe(false);
    });
  });
});
