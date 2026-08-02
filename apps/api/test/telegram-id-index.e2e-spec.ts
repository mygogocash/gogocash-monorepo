import mongoose, { Model } from 'mongoose';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  TELEGRAM_ID_INDEX,
  migrateTelegramIdIndex,
} from '../src/user/telegram-id-index.migration';
import type { TelegramIdIndexDatabase } from '../src/user/telegram-id-index.migration';

/**
 * Integration test for `uniq_user_id_telegram` against a REAL MongoDB — the one
 * Telegram identity → at most one user guarantee (#620B).
 *
 * `id_telegram` is the only thing a verified Telegram callback is resolved
 * against, so two users holding the same value make it arbitrary which account
 * a genuine login signs into. A unit test cannot cover this: the guarantee IS
 * the server-side index, and its usability turns on MongoDB behaviour no mock
 * reproduces — most accounts arrive from other providers carrying
 * `id_telegram: ''` or no field at all, and only the partial filter keeps a
 * plain `unique: true` from rejecting the second of them.
 *
 * Runs only when MONGO_URI is set (locally: `npm run e2e:up` then
 * `MONGO_URI=mongodb://localhost:27017/inttest npm run test:e2e`). Uses its own
 * collection so it never touches another suite's users.
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

suite('uniq_user_id_telegram — real Mongo (#620B)', () => {
  let connection: mongoose.Connection;
  let userModel: Model<User>;
  let firebaseSeq = 0;

  /** A minimally valid user; `id_firebase` is required and unique. */
  function newUser(id_telegram?: string | null) {
    firebaseSeq += 1;
    const base = {
      id_firebase: `tg-id-idx-${Date.now()}-${firebaseSeq}`,
    };
    return id_telegram === undefined ? base : { ...base, id_telegram };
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
    userModel = connection.model(User.name, UserSchema, 'users_tg_id_idx');
    await userModel.collection.drop().catch(() => undefined);
    await userModel.syncIndexes();
  });

  afterAll(async () => {
    await userModel?.collection.drop().catch(() => undefined);
    await connection?.close();
  });

  it('is built from the schema as a unique partial index', async () => {
    const index = (await userModel.collection.indexes()).find(
      (candidate) => candidate.name === TELEGRAM_ID_INDEX.name,
    );

    expect(index).toMatchObject({
      key: { id_telegram: 1 },
      unique: true,
      partialFilterExpression: { id_telegram: { $type: 'string', $gt: '' } },
    });
  });

  it('leaves users without a Telegram identity unconstrained', async () => {
    // The case a plain `unique: true` breaks. Firebase/LINE/MiniPay accounts
    // reach the collection with `id_telegram` absent, empty, or null, and there
    // are far more of those than Telegram users.
    await expect(
      userModel.collection.insertMany([
        newUser('') as never,
        newUser('') as never,
        newUser(undefined) as never,
        newUser(undefined) as never,
        newUser(null) as never,
        newUser(null) as never,
      ]),
    ).resolves.toMatchObject({ insertedCount: 6 });
  });

  it('refuses to bind the same Telegram identity to a second user', async () => {
    await userModel.collection.insertOne(newUser('7770001') as never);

    const error = await duplicateKeyErrorFrom(() =>
      userModel.collection.insertOne(newUser('7770001') as never),
    );

    expect(error.code).toBe(11000);
    expect(error.message).toContain(TELEGRAM_ID_INDEX.name);
    expect(await userModel.countDocuments({ id_telegram: '7770001' })).toBe(1);
  });

  it('admits distinct Telegram identities', async () => {
    await expect(
      userModel.collection.insertMany([
        newUser('7770002') as never,
        newUser('7770003') as never,
      ]),
    ).resolves.toMatchObject({ insertedCount: 2 });
  });

  it('admits the first account-linking update and rejects the second', async () => {
    // The write shape of `finalizeTelegramLogin`: an existing account is updated
    // to hold the Telegram id. The index is what stops the second one.
    const claimed = '7770004';
    const first = await userModel.collection.insertOne(newUser('') as never);
    const second = await userModel.collection.insertOne(newUser('') as never);

    await expect(
      userModel.collection.updateOne(
        { _id: first.insertedId },
        { $set: { id_telegram: claimed } },
      ),
    ).resolves.toMatchObject({ modifiedCount: 1 });

    const error = await duplicateKeyErrorFrom(() =>
      userModel.collection.updateOne(
        { _id: second.insertedId },
        { $set: { id_telegram: claimed } },
      ),
    );

    expect(error.code).toBe(11000);
    expect(await userModel.countDocuments({ id_telegram: claimed })).toBe(1);
  });

  describe('migration', () => {
    beforeEach(async () => {
      await userModel.collection.drop().catch(() => undefined);
    });

    /** The migration always targets `users`; point it at this suite's collection. */
    function scopedDatabase(): TelegramIdIndexDatabase {
      const db = connection.db as unknown as {
        collection(name: string): never;
      };
      return { collection: () => db.collection('users_tg_id_idx') };
    }

    it('creates the index on an existing database and is idempotent', async () => {
      const first = await migrateTelegramIdIndex(scopedDatabase(), {
        apply: true,
      });
      const second = await migrateTelegramIdIndex(scopedDatabase(), {
        apply: true,
      });

      expect(first.index.action).toBe('created');
      expect(second.index.action).toBe('ready');
      expect(second.ready).toBe(true);
      expect(
        (await userModel.collection.indexes()).filter(
          (index) => index.name === TELEGRAM_ID_INDEX.name,
        ),
      ).toHaveLength(1);
    });

    it('names the conflicting users instead of failing on an opaque E11000', async () => {
      // Pre-existing violating data, i.e. what an operator inherits: the index
      // build itself would just say "duplicate key" without saying who.
      const [a, b] = await userModel.collection
        .insertMany([
          newUser('7770005') as never,
          newUser('7770005') as never,
          newUser('') as never,
        ])
        .then((result) => Object.values(result.insertedIds).map(String));

      const preview = await migrateTelegramIdIndex(scopedDatabase(), {
        apply: false,
      });

      expect(preview.ready).toBe(false);
      expect(preview.index.action).toBe('blocked');
      expect(preview.conflicts).toEqual([
        { telegramId: '7770005', userIds: [a, b].sort() },
      ]);
      await expect(
        migrateTelegramIdIndex(scopedDatabase(), { apply: true }),
      ).rejects.toThrow(/bound to more than one user/i);
      expect(
        (await userModel.collection.indexes()).some(
          (index) => index.name === TELEGRAM_ID_INDEX.name,
        ),
      ).toBe(false);
    });
  });
});
