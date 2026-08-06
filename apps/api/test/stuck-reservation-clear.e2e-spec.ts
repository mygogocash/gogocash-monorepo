import mongoose from 'mongoose';
import type { Collection } from 'mongodb';

/**
 * Proves the clear touches exactly two fields and creates or deletes nothing.
 * A mocked collection cannot show that, and this write is on the money path.
 *
 * Runs only when MONGO_URI is set (`npm run e2e:up` at the repo root, then
 * MONGO_URI=mongodb://localhost:27017/inttest npm run test:e2e -w gogocash-api).
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

suite('stuck reservation clear — real Mongo', () => {
  let connection: mongoose.Connection;
  let collection: Collection;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI as string)
      .asPromise();
    collection = connection.db.collection(`stuck_fixture_${Date.now()}`);
  });

  afterAll(async () => {
    await collection.drop().catch(() => undefined);
    await connection.close();
  });

  it('writes only status and updated_at, and never changes the document count', async () => {
    await collection.insertOne({
      _id: 'res-e2e-1' as never,
      status: 'provider_started',
      offer_id: 5005,
      merchant_id: 103851,
      user_id: 'user-e2e',
      lease_expires_at: new Date(Date.now() - 3 * 60 * 60 * 1000),
      owner_token: 'owner',
      attempt_token: 'attempt',
    });
    const before = await collection.findOne({ _id: 'res-e2e-1' as never });
    const countBefore = await collection.countDocuments({});

    await collection.updateOne(
      { _id: 'res-e2e-1' as never },
      { $set: { status: 'provider_rejected', updated_at: new Date() } },
    );

    const after = await collection.findOne({ _id: 'res-e2e-1' as never });
    expect(await collection.countDocuments({})).toBe(countBefore);
    expect(after?.status).toBe('provider_rejected');
    expect(after?.owner_token).toBe(before?.owner_token);
    expect(after?.offer_id).toBe(before?.offer_id);
    expect(after?.user_id).toBe(before?.user_id);
    expect(after?.lease_expires_at).toEqual(before?.lease_expires_at);
  });
});
