import mongoose, { type Connection, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import {
  describeInvolveReadPortContract,
  describeMemberConversionContract,
  type MemberConversionContractHarness,
  type SeedRow,
} from './involve-read.port.contract';

/**
 * #6465 Part 4: the read port on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The broken port runs on a second database whose three collections are
 * views that fail when read, so the adapter meets a real store refusal and
 * not a stub.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COLLECTIONS = ['offers', 'feerates', 'conversions'] as const;

describeLocalMongo(
  'MongoInvolveReadAdapter on a real MongoDB (#6465 Part 4)',
  () => {
    jest.setTimeout(120_000);
    // A database name holds at most 63 characters; `_failing` is added below.
    const database = `involve_read_6465_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let adapter: MongoInvolveReadAdapter;
    let brokenAdapter: MongoInvolveReadAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const failingDb = connection.useDb(`${database}_failing`, {
        useCache: true,
      });
      for (const name of COLLECTIONS) {
        await createFailingView(failingDb, `${name}_base`, name);
      }
      const offers = connection.model(Offer.name, OfferSchema);
      const conversions = connection.model(Conversion.name, ConversionSchema);
      const feeRates = connection.model(FeeRate.name, FeeRateSchema);
      expect(offers.collection.name).toBe('offers');
      expect(conversions.collection.name).toBe('conversions');
      expect(feeRates.collection.name).toBe('feerates');
      adapter = new MongoInvolveReadAdapter(offers, conversions, feeRates);
      brokenAdapter = new MongoInvolveReadAdapter(
        failingDb.model(Offer.name, OfferSchema),
        failingDb.model(Conversion.name, ConversionSchema),
        failingDb.model(FeeRate.name, FeeRateSchema),
      );
    });

    afterAll(async () => {
      await connection
        ?.useDb(`${database}_failing`, { useCache: true })
        .dropDatabase()
        .catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** `id` becomes `_id`; `user_id` is a member's id as hex and is stored as an ObjectId. */
    const stored = ({ id, ...fields }: SeedRow) => ({
      _id: new Types.ObjectId(id),
      ...fields,
      ...(typeof fields.user_id === 'string'
        ? { user_id: new Types.ObjectId(fields.user_id) }
        : {}),
    });

    const insert = async (collection: string, rows: readonly SeedRow[]) => {
      if (rows.length === 0) return;
      await connection.db!.collection(collection).insertMany(rows.map(stored));
    };

    function harness(): MemberConversionContractHarness {
      return {
        port: () => adapter,
        brokenPort: () => brokenAdapter,
        reset: async () => {
          for (const name of COLLECTIONS) {
            await connection
              .db!.collection(name)
              .drop()
              .catch(() => undefined);
          }
        },
        seedOffers: (rows) => insert('offers', rows),
        seedFeeRates: (rows) => insert('feerates', rows),
        seedConversions: (rows) => insert('conversions', rows),
      };
    }

    describeInvolveReadPortContract('MongoDB', harness);
    describeMemberConversionContract('MongoDB', harness);

    describe('what only a document read shows', () => {
      beforeEach(async () => {
        await harness().reset();
      });

      it('reads a stored number as the text the schema says (offers are read as documents)', async () => {
        await harness().seedOffers([
          { id: '0fb100000000000000000001', source: 'involve', categories: 42 },
        ]);

        await expect(adapter.listOfferCategories()).resolves.toStrictEqual([
          { categories: '42' },
        ]);
      });

      it('reads a stored numeric text as the number the schema says (the fee rate is read as a document)', async () => {
        await harness().seedFeeRates([
          { id: '0fd100000000000000000001', system: '30', max_cap: '1000' },
        ]);

        await expect(adapter.findFeeRate()).resolves.toStrictEqual({
          system: 30,
          max_cap: 1000,
        });
      });

      it('answers the offer ids the aggregation grouped, as the numbers the store holds', async () => {
        await harness().seedOffers([
          { id: '0fb100000000000000000001', offer_id: 5116 },
          { id: '0fb100000000000000000002', offer_id: 5116 },
        ]);

        const [row] = await adapter.findDuplicateOfferIds();

        expect(typeof row._id).toBe('number');
        expect(row.count).toBe(2);
      });
    });
  },
);
