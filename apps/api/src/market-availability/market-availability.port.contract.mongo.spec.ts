import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';

import {
  LegalDocument,
  LegalDocumentSchema,
} from 'src/legal-documents/schemas/legal-document.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoMarketAvailabilityAdapter } from './market-availability.mongo.adapter';
import { describeMarketAvailabilityPortContract } from './market-availability.port.contract';
import {
  MarketAvailabilityEntry,
  MarketAvailabilityEntrySchema,
  type MarketAvailabilityEntryDocument,
} from './schemas/market-availability.schema';

/**
 * #6396 Part 3: the market-availability port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoMarketAvailabilityAdapter on a real MongoDB (#6396)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_market_availability_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let entries: Model<MarketAvailabilityEntryDocument>;
    let broken: Model<MarketAvailabilityEntryDocument>;
    // #6396 Part 9: the two collections other modules own, read only.
    let feeRates: Model<unknown>;
    let legalDocuments: Model<unknown>;
    let brokenFeeRates: Model<unknown>;
    let brokenLegalDocuments: Model<unknown>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      entries = connection.model(
        MarketAvailabilityEntry.name,
        MarketAvailabilityEntrySchema,
      ) as never;
      await entries.createCollection();
      await entries.createIndexes();
      await createFailingView(
        connection,
        entries.collection.name,
        'market_availability_failing',
      );
      broken = connection.model(
        `${MarketAvailabilityEntry.name}Failing`,
        MarketAvailabilityEntrySchema,
        'market_availability_failing',
      ) as never;
      feeRates = connection.model(FeeRate.name, FeeRateSchema) as never;
      legalDocuments = connection.model(
        LegalDocument.name,
        LegalDocumentSchema,
      ) as never;
      for (const ready of [feeRates, legalDocuments]) {
        await ready.createCollection();
      }
      await createFailingView(
        connection,
        feeRates.collection.name,
        'feerates_failing',
      );
      await createFailingView(
        connection,
        legalDocuments.collection.name,
        'legal_documents_failing',
      );
      brokenFeeRates = connection.model(
        `${FeeRate.name}Failing`,
        FeeRateSchema,
        'feerates_failing',
      ) as never;
      brokenLegalDocuments = connection.model(
        `${LegalDocument.name}Failing`,
        LegalDocumentSchema,
        'legal_documents_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeMarketAvailabilityPortContract('MongoDB', () => ({
      port: () =>
        new MongoMarketAvailabilityAdapter(
          entries,
          feeRates as never,
          legalDocuments as never,
        ),
      reset: async () => {
        await entries.deleteMany({});
        await feeRates.deleteMany({});
        await legalDocuments.deleteMany({});
      },
      stored: () => storedRows(connection, entries.collection.name),
      storeRaw: async (row) => {
        await connection
          .collection(entries.collection.name)
          .insertOne({ ...row });
      },
      storeFeeRate: async (row) => {
        await connection
          .collection(feeRates.collection.name)
          .insertOne({ ...row });
      },
      storeLegalDocument: async (row) => {
        await connection
          .collection(legalDocuments.collection.name)
          .insertOne({ ...row });
      },
      brokenPort: () =>
        new MongoMarketAvailabilityAdapter(
          broken,
          brokenFeeRates as never,
          brokenLegalDocuments as never,
        ),
    }));

    it('reads the feerates and legal_documents collections (#6396 Part 9)', () => {
      expect(feeRates.collection.name).toBe('feerates');
      expect(legalDocuments.collection.name).toBe('legal_documents');
    });

    /**
     * #6396 Part 9: the fee read hands back the query's own promise. An
     * `async` wrapper adds turns, and recorded step `07-view-fee-down` then
     * sees the sibling reads reach the wire before the fee failure lands.
     */
    it("hands back the fee query's own promise (#6396 Part 9)", async () => {
      const exec = jest.spyOn(mongoose.Query.prototype, 'exec');
      try {
        const answer = new MongoMarketAvailabilityAdapter(
          entries,
          feeRates as never,
          legalDocuments as never,
        ).readFeeRate();
        expect(exec).toHaveBeenCalledTimes(1);
        expect(answer).toBe(exec.mock.results[0].value);
        await answer;
      } finally {
        exec.mockRestore();
      }
    });

    it('keeps the market_availability collection and its unique market index', async () => {
      expect(entries.collection.name).toBe('market_availability');
      const indexes = await entries.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'uniq_market',
            key: { market: 1 },
            unique: true,
          }),
        ]),
      );
    });
  },
);
