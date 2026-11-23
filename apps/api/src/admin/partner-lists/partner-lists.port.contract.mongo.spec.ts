import mongoose, { type Connection, type Model } from 'mongoose';

import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPartnerListsAdapter } from './partner-lists.mongo.adapter';
import { describePartnerListsPortContract } from './partner-lists.port.contract';

/**
 * #6402 Part 31: the partner-lists port's contract on a real replica set
 * (`npm run test:mongo -w gogocash-api`; skipped without one). The model is
 * the schema's own, on a connection that neither builds indexes nor creates
 * collections by itself. Rows go in through the driver, as given. The broken
 * store is a view over the collection that fails every read and refuses
 * every write, in a transaction and outside one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('PartnerListsPort on a real MongoDB (#6402 Part 31)', () => {
  jest.setTimeout(120_000);
  const database = `partner_lists_port_6402_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let baselines: Model<PartnerFeedBaseline>;
  let broken: Model<PartnerFeedBaseline>;
  const downCodes = new Set<number>();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    baselines = connection.model(
      PartnerFeedBaseline.name,
      PartnerFeedBaselineSchema,
    );
    await baselines.createCollection();
    const name = `${baselines.collection.name}_failing`;
    await createFailingView(connection, baselines.collection.name, name);
    broken = connection.model(
      `${PartnerFeedBaseline.name}Failing`,
      PartnerFeedBaselineSchema,
      name,
    );

    // The codes the broken store fails with, one sample of each call shape.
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
      broken
        .find({ _id: { $in: ['involve'] } })
        .lean()
        .exec(),
    );
    await sample(() => broken.findOne({ _id: 'involve' }).lean().exec());
    const session = await connection.startSession();
    try {
      await sample(() =>
        session.withTransaction(() =>
          broken.findOne({ _id: 'involve' }, null, { session }).lean().exec(),
        ),
      );
      await sample(() =>
        session.withTransaction(() =>
          broken
            .updateOne(
              { _id: 'involve' },
              { $set: { accepted_count: 1 } },
              { session },
            )
            .exec(),
        ),
      );
    } finally {
      await session.endSession();
    }
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  describePartnerListsPortContract('MongoDB', () => ({
    port: () => new MongoPartnerListsAdapter(baselines),
    transactions: () => new MongoTransactionAdapter(connection),
    reset: async () => {
      await baselines.collection.deleteMany({});
    },
    insert: async (rows) => {
      if (rows.length) {
        await baselines.collection.insertMany(
          rows.map((row) => ({ ...row })) as never[],
        );
      }
    },
    stored: async () =>
      (await baselines.collection.find().toArray()) as unknown as Record<
        string,
        unknown
      >[],
    brokenPort: () => new MongoPartnerListsAdapter(broken),
    isStoreDownError: (error) => {
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'number' && downCodes.has(code);
    },
  }));

  describe('on MongoDB only', () => {
    it('reads and writes the collection the schema names', () => {
      expect(baselines.collection.name).toBe('partner_feed_baselines');
    });
  });
});
