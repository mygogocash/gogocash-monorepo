import mongoose, { type Connection, Types } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoReferralDigestsAdapter } from './referral-digests.mongo.adapter';
import {
  describeReferralDigestsPortContract,
  type ReferralDigestsContractHarness,
} from './referral-digests.port.contract';

/**
 * #6401 Part 11: the referral digests port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are made without their production indexes: an index that
 * walks `datetime_conversion` in the sort's own direction would return the
 * right order even if the adapter dropped its sort.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const FAILING_ROWS = 'referral_digests_failing_rows';
const FAILING_CONVERSIONS = 'referral_digests_failing_conversions';
const FAILING_FEE_RATES = 'referral_digests_failing_feerates';
const FAILING_OFFERS = 'referral_digests_failing_offers';

const CONVERSION_ID_FIELDS = ['_id', 'user_id'] as const;
const FEE_RATE_ID_FIELDS = ['_id'] as const;
const OFFER_ID_FIELDS = ['_id', 'brand_id'] as const;

/** The row as the store keeps it: each named id field is an ObjectId, not text. */
function stored(row: Row, fields: readonly string[]): Row {
  const copy = structuredClone(row);
  for (const field of fields) {
    if (typeof copy[field] === 'string') {
      copy[field] = new Types.ObjectId(copy[field]);
    }
  }
  return copy;
}

describeLocalMongo(
  'MongoReferralDigestsAdapter on a real MongoDB (#6401)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_referral_digests_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let adapter: MongoReferralDigestsAdapter;
    let brokenAdapter: MongoReferralDigestsAdapter;

    const conversions = () => connection.collection('conversions');
    const feeRates = () => connection.collection('feerates');
    const offers = () => connection.collection('offers');

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      adapter = new MongoReferralDigestsAdapter(
        connection.model(Conversion.name, ConversionSchema) as never,
        connection.model(FeeRate.name, FeeRateSchema) as never,
        connection.model(Offer.name, OfferSchema) as never,
      );

      await connection
        .collection(FAILING_ROWS)
        .insertOne({ _id: 'seed' } as never);
      for (const view of [
        FAILING_CONVERSIONS,
        FAILING_FEE_RATES,
        FAILING_OFFERS,
      ]) {
        await createFailingView(connection, FAILING_ROWS, view);
      }
      brokenAdapter = new MongoReferralDigestsAdapter(
        connection.model(
          `${Conversion.name}Failing`,
          ConversionSchema,
          FAILING_CONVERSIONS,
        ) as never,
        connection.model(
          `${FeeRate.name}Failing`,
          FeeRateSchema,
          FAILING_FEE_RATES,
        ) as never,
        connection.model(
          `${Offer.name}Failing`,
          OfferSchema,
          FAILING_OFFERS,
        ) as never,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const insert = async (
      collection: () => ReturnType<Connection['collection']>,
      rows: Row[],
      fields: readonly string[],
    ): Promise<void> => {
      if (rows.length === 0) return;
      await collection().insertMany(
        rows.map((r) => stored(r, fields)) as never,
      );
    };

    const harness = (): ReferralDigestsContractHarness => ({
      port: () => adapter,
      reset: async () => {
        await conversions().deleteMany({});
        await feeRates().deleteMany({});
        await offers().deleteMany({});
      },
      storeConversions: (rows) =>
        insert(conversions, rows, CONVERSION_ID_FIELDS),
      storeFeeRates: (rows) => insert(feeRates, rows, FEE_RATE_ID_FIELDS),
      storeOffers: (rows) => insert(offers, rows, OFFER_ID_FIELDS),
      brokenPort: () => brokenAdapter,
    });

    describeReferralDigestsPortContract('MongoDB', harness);

    describe('what only MongoDB can show', () => {
      it('keeps the collection names the services always used', () => {
        expect(conversions().collectionName).toBe('conversions');
        expect(feeRates().collectionName).toBe('feerates');
        expect(offers().collectionName).toBe('offers');
      });
    });
  },
);
