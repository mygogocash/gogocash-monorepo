import mongoose, { type Connection, type Model } from 'mongoose';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';
import { MongoStablecoinWithdrawFeeSeedAdapter } from './stablecoin-withdraw-fee-seed.mongo.adapter';
import { describeStablecoinWithdrawFeeSeedPortContract } from './stablecoin-withdraw-fee-seed.port.contract';

/**
 * #6405 Part 8: the stablecoin fee seed port's contract on a real replica
 * set (`npm run test:mongo -w gogocash-api`; skipped without one), on a
 * connection that neither builds indexes nor creates collections by itself.
 * Rows go in through the driver, as given. The broken store is a second
 * database whose FeeRate collection is a view that fails every read and
 * refuses every write.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

(uri ? describe : describe.skip)(
  'stablecoin fee seed FeeRate calls on real MongoDB',
  () => {
    jest.setTimeout(120_000);
    const database = `stablecoin_fee_seed_port_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let broken: Connection;
    let feeRate: Model<FeeRate>;
    let brokenFeeRate: Model<FeeRate>;
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(uri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      feeRate = connection.model(FeeRate.name, FeeRateSchema);
      await connection.db!.createCollection(feeRate.collection.name);
      broken = connection.useDb(`${database}_broken`, { useCache: false });
      brokenFeeRate = broken.model(FeeRate.name, FeeRateSchema);
      await createFailingView(
        broken,
        'refusal_source',
        brokenFeeRate.collection.name,
      );
      // Every read of the view fails on the server once its source has a row.
      await broken.collection('refusal_source').insertOne({});
      const view = () => broken.db!.collection(brokenFeeRate.collection.name);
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
      await sample(() => view().findOne({}));
      await sample(() =>
        view().updateOne({}, {
          $push: { withdraw_regions: { id: 'x' } },
        } as never),
      );
    });

    afterAll(async () => {
      await broken?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const col = () => connection.db!.collection(feeRate.collection.name);

    describeStablecoinWithdrawFeeSeedPortContract('MongoDB', () => ({
      port: () => new MongoStablecoinWithdrawFeeSeedAdapter(feeRate),
      brokenPort: () =>
        new MongoStablecoinWithdrawFeeSeedAdapter(brokenFeeRate),
      reset: async () => {
        await col().deleteMany({});
      },
      store: async (rows) => {
        for (const row of rows) await col().insertOne({ ...row });
      },
      stored: async () =>
        (await col().find().sort({ _id: 1 }).toArray()) as unknown as Array<
          Record<string, unknown>
        >,
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    }));

    it('reads and writes the collection the seed has always used', () => {
      expect(feeRate.collection.name).toBe('feerates');
    });
  },
);
