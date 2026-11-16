import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoFxAdapter } from './fx.mongo.adapter';
import { describeFxPortContract } from './fx.port.contract';
import {
  FxRateSnapshot,
  FxRateSnapshotSchema,
} from './schemas/fx-rate-snapshot.schema';
import {
  FxSourceHealth,
  FxSourceHealthSchema,
} from './schemas/fx-source-health.schema';

/**
 * #6396 Part 1: the FX port on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * `_id` is kept. On these two collections it is the business key (the base,
 * or the health id), not a generated store id.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

async function rowsKeepingId(
  connection: Connection,
  collection: string,
): Promise<Array<Record<string, unknown>>> {
  const docs = await connection
    .collection(collection)
    .find({}, { sort: { _id: 1 } })
    .toArray();
  return docs.map((doc) => {
    const copy: Record<string, unknown> = { ...doc };
    delete copy.__v;
    return copy;
  });
}

describeLocalMongo('MongoFxAdapter on a real MongoDB (#6396)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_fx_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let snapshots: Model<FxRateSnapshot>;
  let health: Model<FxSourceHealth>;
  let brokenSnapshots: Model<FxRateSnapshot>;
  let brokenHealth: Model<FxSourceHealth>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    snapshots = connection.model(FxRateSnapshot.name, FxRateSnapshotSchema);
    health = connection.model(FxSourceHealth.name, FxSourceHealthSchema);
    await snapshots.createCollection();
    await snapshots.createIndexes();
    await health.createCollection();
    await health.createIndexes();
    await createFailingView(
      connection,
      snapshots.collection.name,
      'fx_rate_snapshots_failing',
    );
    await createFailingView(
      connection,
      health.collection.name,
      'fx_source_health_failing',
    );
    brokenSnapshots = connection.model(
      `${FxRateSnapshot.name}Failing`,
      FxRateSnapshotSchema,
      'fx_rate_snapshots_failing',
    );
    brokenHealth = connection.model(
      `${FxSourceHealth.name}Failing`,
      FxSourceHealthSchema,
      'fx_source_health_failing',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describeFxPortContract('MongoDB', () => ({
    port: () => new MongoFxAdapter(snapshots, health),
    reset: async () => {
      await snapshots.deleteMany({});
      await health.deleteMany({});
    },
    storedSnapshots: () => rowsKeepingId(connection, snapshots.collection.name),
    storedHealth: () => rowsKeepingId(connection, health.collection.name),
    brokenPort: () => new MongoFxAdapter(brokenSnapshots, brokenHealth),
  }));

  it('keeps the snapshot and health collections, with no secondary index', async () => {
    expect(snapshots.collection.name).toBe('fx_rate_snapshots');
    expect(health.collection.name).toBe('fx_source_health');
    expect(await snapshots.collection.indexes()).toEqual([
      expect.objectContaining({ key: { _id: 1 } }),
    ]);
    expect(await health.collection.indexes()).toEqual([
      expect.objectContaining({ key: { _id: 1 } }),
    ]);
  });
});
