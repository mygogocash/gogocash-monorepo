import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  PARTNER_REREAD_HEALTH_COLLECTION,
  PartnerRereadHealthRecord,
  PartnerRereadHealthSchema,
} from 'src/withdraw/schemas/partner-reread-health.schema';

import { MongoPartnerRereadHealthAdapter } from './partner-reread-health.mongo.adapter';
import { describePartnerRereadHealthPortContract } from './partner-reread-health.port.contract';

/**
 * #6405 Part 18: the partner re-read health port's contract on a real
 * replica set (`npm run test:mongo -w gogocash-api`; skipped without one),
 * on a connection that neither builds indexes nor creates collections by
 * itself. Rows go in through the driver, as given. The broken store is a
 * second database whose health collection is a view that fails every read
 * and refuses every write.
 */
const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

(uri ? describe : describe.skip)(
  'partner re-read health rows on real MongoDB',
  () => {
    jest.setTimeout(120_000);
    const database = `partner_reread_health_port_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let broken: Connection;
    let health: Model<PartnerRereadHealthRecord>;
    let brokenHealth: Model<PartnerRereadHealthRecord>;
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(uri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      health = connection.model(
        PartnerRereadHealthRecord.name,
        PartnerRereadHealthSchema,
      );
      await connection.db!.createCollection(health.collection.name);
      broken = connection.useDb(`${database}_broken`, { useCache: false });
      brokenHealth = broken.model(
        PartnerRereadHealthRecord.name,
        PartnerRereadHealthSchema,
      );
      await createFailingView(
        broken,
        'refusal_source',
        brokenHealth.collection.name,
      );
      // Every read of the view fails on the server once its source has a row.
      await broken.collection('refusal_source').insertOne({});
      const view = () => broken.db!.collection(brokenHealth.collection.name);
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
      await sample(() => view().findOne({ _id: 'involve' as never }));
      await sample(() =>
        view().updateOne(
          { _id: 'involve' as never },
          { $set: { consecutive_failures: 1 } },
          { upsert: true },
        ),
      );
    });

    afterAll(async () => {
      await broken?.dropDatabase().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const col = () => connection.db!.collection(health.collection.name);

    describePartnerRereadHealthPortContract('MongoDB', () => ({
      port: () => new MongoPartnerRereadHealthAdapter(health),
      brokenPort: () => new MongoPartnerRereadHealthAdapter(brokenHealth),
      reset: async () => {
        await col().deleteMany({});
      },
      store: async (rows) => {
        if (rows.length === 0) return;
        await col().insertMany(rows.map((row) => ({ ...row })) as never[]);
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

    it('keeps the rows in partner_reread_health', () => {
      expect(health.collection.name).toBe(PARTNER_REREAD_HEALTH_COLLECTION);
      expect(PARTNER_REREAD_HEALTH_COLLECTION).toBe('partner_reread_health');
    });
  },
);
