import mongoose, { type Connection } from 'mongoose';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPayoutShadowHistogramAdapter } from './payout-shadow-histogram.mongo.adapter';
import {
  describePayoutShadowHistogramPortContract,
  type PayoutShadowHistogramContractHarness,
} from './payout-shadow-histogram.port.contract';
import { PAYOUT_SHADOW_COLLECTION } from './payout-shadow-histogram.store';

/**
 * #6405 Part 8: the shadow histogram port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one), on a
 * connection that neither builds indexes nor creates collections by itself.
 * Rows go in through the driver, as given. The broken store is a second
 * database on the same server whose histogram collection is a view that
 * refuses every write and index.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('PayoutShadowHistogramStorePort on a real MongoDB', () => {
  jest.setTimeout(120_000);
  const database = `payout_shadow_histogram_port_6405_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let broken: Connection;
  const downCodes = new Set<number>();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    await connection.db!.createCollection(PAYOUT_SHADOW_COLLECTION);
    broken = connection.useDb(`${database}_broken`, { useCache: false });
    await createFailingView(
      broken,
      `${PAYOUT_SHADOW_COLLECTION}_source`,
      PAYOUT_SHADOW_COLLECTION,
    );
    const view = () => broken.db!.collection(PAYOUT_SHADOW_COLLECTION);
    const sample = async (run: () => Promise<unknown>) => {
      const error = await run().then(
        () => {
          throw new Error('the failing view answered');
        },
        (thrown: unknown) => thrown as { code?: unknown },
      );
      if (typeof error.code !== 'number') throw error;
      downCodes.add(error.code);
    };
    await sample(() =>
      view().updateOne(
        { _id: 'sample' as never },
        { $inc: { count: 1 } },
        { upsert: true },
      ),
    );
    await sample(() =>
      view().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    );
  });

  afterAll(async () => {
    await broken?.dropDatabase().catch(() => undefined);
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const col = () => connection.db!.collection(PAYOUT_SHADOW_COLLECTION);

  const harness = (): PayoutShadowHistogramContractHarness => ({
    port: () => new MongoPayoutShadowHistogramAdapter(connection),
    brokenPort: () => new MongoPayoutShadowHistogramAdapter(broken),
    reset: async () => {
      await col().deleteMany({});
      await col().dropIndexes();
    },
    store: async (rows) => {
      if (rows.length === 0) return;
      await col().insertMany(rows.map((row) => ({ ...row })) as never[]);
    },
    stored: async () =>
      (await col().find().sort({ _id: 1 }).toArray()) as unknown as Array<
        Record<string, unknown>
      >,
    indexes: async () =>
      (await col().indexes())
        .filter((index) => index.name !== '_id_')
        .map((index) => ({
          key: { ...index.key } as Record<string, number>,
          ...(index.expireAfterSeconds === undefined
            ? {}
            : { forgetAfterSeconds: index.expireAfterSeconds }),
        })),
    isStoreDownError: (error) => {
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'number' && downCodes.has(code);
    },
    buildIndex: async (index) => {
      await col().createIndex(
        index.key,
        index.forgetAfterSeconds === undefined
          ? {}
          : { expireAfterSeconds: index.forgetAfterSeconds },
      );
    },
    // IndexOptionsConflict (85) or IndexKeySpecsConflict (86).
    isIndexConflictError: (error) => {
      const code = (error as { code?: unknown } | null)?.code;
      return code === 85 || code === 86;
    },
  });

  describePayoutShadowHistogramPortContract('MongoDB', harness);

  it('keeps the histogram in withdraw_payout_identifier_rejections', () => {
    expect(PAYOUT_SHADOW_COLLECTION).toBe(
      'withdraw_payout_identifier_rejections',
    );
  });
});
