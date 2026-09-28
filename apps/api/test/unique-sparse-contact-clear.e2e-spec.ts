import mongoose from 'mongoose';
import type { Model } from 'mongoose';

import { User, UserSchema } from '../src/user/schemas/user.schema';
import { routeBlankContactsToUnset } from '../src/user/unique-contact-fields';
import { runBlankUniqueContactCleanup } from '../src/user/blank-unique-contacts.cleanup';
import type { BlankContactDatabase } from '../src/user/blank-unique-contacts.cleanup';
import {
  describeLocalMongo,
  dropPerRunDatabase,
  perRunDatabaseUri,
} from './local-mongo-e2e';

/**
 * #2812 against a REAL MongoDB with production's `email_1` / `mobile_1` shape:
 * `{ unique: true, sparse: true }` (docs/mongo-index-baseline.md). The fix turns
 * on index semantics no mock reproduces:
 *
 * - a sparse index skips only a MISSING field, so two `''` collide and two
 *   explicit `null`s collide as well;
 * - two documents with the field `$unset` do not collide.
 *
 * Runs only when MONGO_URI is a loopback URI, in a per-run database
 * (local-mongo-e2e.ts):
 *   MONGO_URI='mongodb://127.0.0.1:27017/inttest' \
 *     npm run test:e2e -w gogocash-api -- unique-sparse-contact-clear
 */
describeLocalMongo('unique sparse contact clear — real Mongo (#2812)', () => {
  let connection: mongoose.Connection;
  let users: Model<User>;
  let seq = 0;

  const newUser = (extra: Record<string, unknown> = {}) => {
    seq += 1;
    return { id_firebase: `contact-clear-${Date.now()}-${seq}`, ...extra };
  };

  const codeOf = async (write: () => Promise<unknown>) => {
    try {
      await write();
      return null;
    } catch (error) {
      return (error as { code?: number }).code ?? -1;
    }
  };

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(perRunDatabaseUri('contact_clear'))
      .asPromise();
    users = connection.model(User.name, UserSchema, 'users');
    await users.init();
    // Production-only indexes: deliberately not declared on UserSchema.
    await users.collection.createIndex(
      { email: 1 },
      { name: 'email_1', unique: true, sparse: true },
    );
    await users.collection.createIndex(
      { mobile: 1 },
      { name: 'mobile_1', unique: true, sparse: true },
    );
  });

  afterAll(async () => {
    await dropPerRunDatabase(connection);
    await connection?.close();
  });

  beforeEach(async () => {
    await users.collection.deleteMany({});
  });

  it("two '' values collide on a unique sparse index (the bug)", async () => {
    await users.collection.insertOne(newUser({ email: '' }));
    expect(
      await codeOf(() => users.collection.insertOne(newUser({ email: '' }))),
    ).toBe(11000);
  });

  it('two explicit nulls collide too — null is not a safe clear', async () => {
    await users.collection.insertOne(newUser({ mobile: null }));
    expect(
      await codeOf(() => users.collection.insertOne(newUser({ mobile: null }))),
    ).toBe(11000);
  });

  it('clearing through routeBlankContactsToUnset lets any number of accounts clear', async () => {
    const created = await users.create([
      newUser({ email: 'a@example.com', mobile: '0811111111' }),
      newUser({ email: 'b@example.com', mobile: '0822222222' }),
      newUser({ email: 'c@example.com', mobile: '0833333333' }),
    ]);

    for (const doc of created) {
      await users
        .findByIdAndUpdate(
          doc._id,
          routeBlankContactsToUnset({ email: '', mobile: '  ', username: 'x' }),
        )
        .exec();
    }

    const after = await users.collection
      .find({}, { projection: { email: 1, mobile: 1, username: 1 } })
      .toArray();
    for (const row of after) {
      expect(row).not.toHaveProperty('email');
      expect(row).not.toHaveProperty('mobile');
      expect(row.username).toBe('x');
    }
  });

  it('the cleanup removes a legacy blank holder so the next clear succeeds', async () => {
    await users.collection.insertOne(newUser({ mobile: '' }));
    await users.collection.insertOne(newUser({ email: null }));

    const dry = await runBlankUniqueContactCleanup(
      connection.db as unknown as BlankContactDatabase,
      { apply: false },
    );
    expect(dry.totalBlank).toBe(2);
    expect(dry.fields.find((f) => f.field === 'mobile')?.index).toMatchObject({
      name: 'mobile_1',
      unique: true,
      sparse: true,
    });

    await runBlankUniqueContactCleanup(
      connection.db as unknown as BlankContactDatabase,
      { apply: true },
    );
    expect(
      await users.collection.countDocuments({ mobile: { $exists: true } }),
    ).toBe(0);
    expect(
      await users.collection.countDocuments({ email: { $exists: true } }),
    ).toBe(0);
  });
});
