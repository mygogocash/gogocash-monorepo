import mongoose, { type Connection, type Model } from 'mongoose';

import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoWithdrawCronjobAdapter } from './withdraw-cronjob.mongo.adapter';
import { describeWithdrawCronjobPortContract } from './withdraw-cronjob.port.contract';

/**
 * #6405 Part 18: the withdraw cronjob port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one), on a
 * connection that neither builds indexes nor creates collections by itself.
 * Rows go in through the driver, as given. The broken store is a second
 * database whose conversions and claims collections are views that fail
 * every read.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

(uri ? describe : describe.skip)(
  'withdraw cronjob Conversion and claim reads on real MongoDB',
  () => {
    jest.setTimeout(120_000);
    const database = `withdraw_cronjob_port_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let broken: Connection;
    let conversions: Model<Conversion>;
    let claims: Model<MissionOrder>;
    let brokenConversions: Model<Conversion>;
    let brokenClaims: Model<MissionOrder>;
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(uri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      conversions = connection.model(Conversion.name, ConversionSchema);
      claims = connection.model(MissionOrder.name, MissionOrderSchema);
      await connection.db!.createCollection(conversions.collection.name);
      await connection.db!.createCollection(claims.collection.name);
      broken = connection.useDb(`${database}_broken`, { useCache: false });
      brokenConversions = broken.model(Conversion.name, ConversionSchema);
      brokenClaims = broken.model(MissionOrder.name, MissionOrderSchema);
      await createFailingView(
        broken,
        'refusal_source',
        brokenConversions.collection.name,
      );
      await createFailingView(
        broken,
        'refusal_source',
        brokenClaims.collection.name,
      );
      // Every read of the views fails on the server once their source has a row.
      await broken.collection('refusal_source').insertOne({});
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
      const view = (name: string) => broken.db!.collection(name);
      await sample(() =>
        view(brokenConversions.collection.name)
          .aggregate([{ $match: {} }])
          .toArray(),
      );
      await sample(() =>
        view(brokenConversions.collection.name).find({}).toArray(),
      );
      await sample(() =>
        view(brokenClaims.collection.name)
          .aggregate([{ $match: {} }])
          .toArray(),
      );
    });

    afterAll(async () => {
      await broken?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeWithdrawCronjobPortContract('MongoDB', () => ({
      port: () => new MongoWithdrawCronjobAdapter(conversions, claims),
      portWithoutClaims: () => new MongoWithdrawCronjobAdapter(conversions),
      brokenPort: () =>
        new MongoWithdrawCronjobAdapter(brokenConversions, brokenClaims),
      reset: async () => {
        await conversions.collection.deleteMany({});
        await claims.collection.deleteMany({});
      },
      storeConversions: async (rows) => {
        if (rows.length === 0) return;
        await connection
          .db!.collection(conversions.collection.name)
          .insertMany(rows.map((row) => ({ ...row })));
      },
      storeClaims: async (rows) => {
        if (rows.length === 0) return;
        await connection
          .db!.collection(claims.collection.name)
          .insertMany(rows.map((row) => ({ ...row })));
      },
      isStoreDownError: (error) => {
        const code = (error as { code?: unknown } | null)?.code;
        return typeof code === 'number' && downCodes.has(code);
      },
    }));

    it('reads the conversions and missionorders collections', () => {
      expect(conversions.collection.name).toBe('conversions');
      expect(claims.collection.name).toBe('missionorders');
    });
  },
);
