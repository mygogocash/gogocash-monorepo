import mongoose, { type Connection, type Model } from 'mongoose';

import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
  type QuestProvisionalScoreLeaseDocument,
} from 'src/quest-provisional-score/schemas/quest-provisional-score-lease.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoLeaseAdapter } from './lease.mongo.adapter';
import {
  describeLeasePortContract,
  type LeaseRow,
} from './lease.port.contract';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from './transaction.mongo.adapter';
import type { TransactionToken } from './transaction.port';

/**
 * #6557 Q3: `LeasePort` on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Kept so the failing view always has a row to divide by zero. */
const SENTINEL = '__broken_view_sentinel__';
const FORBIDDEN_CREATE_KEY = '__forbidden_create_key__';

describeLocalMongo('MongoLeaseAdapter on a real MongoDB (#6557 Q3)', () => {
  jest.setTimeout(120_000);
  const database = `data_access_lease_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let leases: Model<QuestProvisionalScoreLeaseDocument>;
  let unindexed: Model<QuestProvisionalScoreLeaseDocument>;
  let broken: Model<QuestProvisionalScoreLeaseDocument>;
  let createRejected: Model<QuestProvisionalScoreLeaseDocument>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    leases = connection.model(
      QuestProvisionalScoreLease.name,
      QuestProvisionalScoreLeaseSchema,
    ) as never;
    await leases.createCollection();
    await leases.createIndexes();
    await leases.collection.insertOne({
      lease_key: SENTINEL,
      owner_token: 'sentinel',
      expires_at: new Date('2099-01-01T00:00:00.000Z'),
    });
    unindexed = connection.model(
      `${QuestProvisionalScoreLease.name}Unindexed`,
      QuestProvisionalScoreLeaseSchema,
      'quest_provisional_score_leases_unindexed',
    ) as never;
    await unindexed.createCollection();
    await createFailingView(
      connection,
      leases.collection.name,
      'quest_provisional_score_leases_failing',
    );
    broken = connection.model(
      `${QuestProvisionalScoreLease.name}Failing`,
      QuestProvisionalScoreLeaseSchema,
      'quest_provisional_score_leases_failing',
    ) as never;
    await connection.db!.createCollection(
      'quest_provisional_score_leases_create_rejected',
      {
        validator: { lease_key: { $ne: FORBIDDEN_CREATE_KEY } },
        validationLevel: 'strict',
        validationAction: 'error',
      },
    );
    createRejected = connection.model(
      `${QuestProvisionalScoreLease.name}CreateRejected`,
      QuestProvisionalScoreLeaseSchema,
      'quest_provisional_score_leases_create_rejected',
    ) as never;
    await connection.createCollection('lease_contract_markers');
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const rows = () => connection.collection(leases.collection.name);
  const markers = () => connection.collection('lease_contract_markers');

  describeLeasePortContract('MongoDB', () => {
    const port = new MongoLeaseAdapter(leases);
    const transactions = new MongoTransactionAdapter(connection);
    return {
      port: () => port,
      peerPort: () => new MongoLeaseAdapter(leases),
      transactions: () => transactions,
      reset: async () => {
        await rows().deleteMany({ lease_key: { $ne: SENTINEL } });
        await markers().deleteMany({});
      },
      stored: async (key: string): Promise<LeaseRow | null> => {
        const doc = await rows().findOne({ lease_key: key });
        if (!doc) return null;
        return {
          lease_key: String(doc.lease_key),
          owner_token: String(doc.owner_token),
          expires_at:
            doc.expires_at instanceof Date ? doc.expires_at : undefined,
          fenced_writes:
            typeof doc.fenced_writes === 'number'
              ? doc.fenced_writes
              : undefined,
        };
      },
      expire: async (key: string) => {
        await rows().updateOne(
          { lease_key: key },
          { $set: { expires_at: new Date(0) } },
        );
      },
      seedWithoutExpiry: async (key: string, ownerToken: string) => {
        await rows().insertOne({ lease_key: key, owner_token: ownerToken });
      },
      writeMarker: async (tx: TransactionToken, id: string) => {
        await markers().insertOne({ id }, { session: mongoSessionOf(tx) });
      },
      markerCommitted: async (id: string) =>
        (await markers().countDocuments({ id })) === 1,
      brokenPort: () => new MongoLeaseAdapter(broken),
      brokenCreatePort: () => ({
        port: new MongoLeaseAdapter(createRejected),
        key: FORBIDDEN_CREATE_KEY,
      }),
      unindexedPort: () => new MongoLeaseAdapter(unindexed),
    };
  });

  it('keeps the quest-score lease collection and its unique key', async () => {
    expect(leases.collection.name).toBe('quest_provisional_score_leases');
    const indexes = await leases.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_quest_provisional_score_lease',
          key: { lease_key: 1 },
          unique: true,
        }),
      ]),
    );
  });

  it('stamps createdAt on a newly created lease record and preserves it on takeover', async () => {
    await rows().deleteMany({ lease_key: 'created-at-check' });
    const adapter = new MongoLeaseAdapter(leases);
    const first = await adapter.acquire('created-at-check', 60_000);
    expect(first).not.toBeNull();
    const created = await rows().findOne({ lease_key: 'created-at-check' });
    expect(created?.createdAt).toBeInstanceOf(Date);
    expect(created?.updatedAt).toBeInstanceOf(Date);

    await rows().updateOne(
      { lease_key: 'created-at-check' },
      { $set: { expires_at: new Date(0) } },
    );
    const second = await adapter.acquire('created-at-check', 60_000);
    expect(second).not.toBeNull();
    const takenOver = await rows().findOne({ lease_key: 'created-at-check' });
    expect(takenOver?.createdAt).toEqual(created?.createdAt);
  });
});
