import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';
import { describeReauthProofPortContract } from './reauth-proof.port.contract';
import {
  REAUTH_PROOF_COLLECTION,
  ReauthProof,
  ReauthProofSchema,
  type ReauthProofDocument,
} from './schemas/reauth-proof.schema';

/**
 * #6399 Part 5: the re-authentication proof port's contract on a real
 * replica set (`npm run test:mongo -w gogocash-api`; skips without one). The
 * unique proof hash and the TTL index are the server's own. The broken port
 * reads and writes a view that fails every read and refuses every write.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const REFUSED = `${REAUTH_PROOF_COLLECTION}_refused`;

describeMongo('MongoReauthProofAdapter on a real replica set', () => {
  let connection: Connection;
  let model: Model<ReauthProofDocument>;
  let broken: Model<ReauthProofDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(uri!, `reauth_proof_p5_${new Types.ObjectId()}`),
        { autoIndex: false, autoCreate: false },
      )
      .asPromise();
    model = connection.model<ReauthProofDocument>(
      ReauthProof.name,
      ReauthProofSchema,
    );
    await model.createCollection();
    await model.createIndexes();
    await createFailingView(connection, REAUTH_PROOF_COLLECTION, REFUSED);
    broken = connection.model<ReauthProofDocument>(
      'RefusedReauthProof',
      ReauthProofSchema,
      REFUSED,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  describeReauthProofPortContract('mongo', {
    port: () => new MongoReauthProofAdapter(model),
    brokenPort: () => new MongoReauthProofAdapter(broken),
    reset: async () => {
      await model.collection.deleteMany({});
    },
    seed: async (rows) => {
      await model.collection.insertMany(rows.map((row) => ({ ...row })));
    },
    stored: async () =>
      (await model.collection.find().sort({ _id: 1 }).toArray()).map(
        ({ createdAt: _c, updatedAt: _u, __v: _v, ...row }) => row,
      ),
  });

  it('keeps the collection name, the unique proof hash and the TTL expiry', async () => {
    expect(model.collection.name).toBe(REAUTH_PROOF_COLLECTION);
    const indexes = (await model.collection.indexes()).map(
      ({ name, key, unique, expireAfterSeconds }) => ({
        name,
        key,
        unique,
        expireAfterSeconds,
      }),
    );
    expect(indexes).toEqual(
      expect.arrayContaining([
        {
          name: 'uniq_reauth_proof_hash',
          key: { proof_hash: 1 },
          unique: true,
          expireAfterSeconds: undefined,
        },
        {
          name: 'ttl_reauth_proof_expires_at',
          key: { expires_at: 1 },
          unique: undefined,
          expireAfterSeconds: 0,
        },
      ]),
    );
  });
});
