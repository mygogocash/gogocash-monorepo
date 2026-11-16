import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';
import { MongoPartnerChainClaimAdapter } from './partner-chain-claim.mongo.adapter';
import { describePartnerChainClaimPortContract } from './partner-chain-claim.port.contract';
import {
  PartnerChainClaim,
  PartnerChainClaimSchema,
  type PartnerChainClaimDocument,
} from './schemas/partner-chain-claim.schema';

/**
 * The chain-claim pin's port on a REAL MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoPartnerChainClaimAdapter on a real MongoDB', () => {
  jest.setTimeout(60_000);
  const database = `data_access_partner_claim_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let claims: Model<PartnerChainClaimDocument>;
  let broken: Model<PartnerChainClaimDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    claims = connection.model(
      PartnerChainClaim.name,
      PartnerChainClaimSchema,
    ) as never;
    await claims.createCollection();
    // The unique (chain_id, tx_hash, log_index) index the migration builds: it makes a duplicate.
    await claims.createIndexes();
    await createFailingView(
      connection,
      claims.collection.name,
      'claims_failing',
    );
    broken = connection.model(
      `${PartnerChainClaim.name}Failing`,
      PartnerChainClaimSchema,
      'claims_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describePartnerChainClaimPortContract('MongoDB', () => ({
    port: () => new MongoPartnerChainClaimAdapter(claims),
    reset: async () => {
      await claims.deleteMany({});
    },
    stored: () => storedRows(connection, claims.collection.name),
    brokenPort: () => new MongoPartnerChainClaimAdapter(broken),
  }));

  it('keeps the claims collection and its unique (chain_id, tx_hash, log_index) index', async () => {
    expect(claims.collection.name).toBe('partner_chain_claims');
    const indexes = await claims.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_partner_chain_claim',
          key: { chain_id: 1, tx_hash: 1, log_index: 1 },
          unique: true,
        }),
      ]),
    );
  });
});
