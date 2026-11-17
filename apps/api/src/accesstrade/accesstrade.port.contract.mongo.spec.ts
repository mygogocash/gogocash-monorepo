import mongoose, { type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoAccesstradeAdapter } from './accesstrade.mongo.adapter';
import { describeAccesstradePortContract } from './accesstrade.port.contract';

/**
 * #6398 Part 4: the accesstrade port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoAccesstradeAdapter on a real MongoDB (#6398)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_accesstrade_6398_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let offers: Model<Offer>;
  let fees: Model<FeeRate>;
  let brokenOffers: Model<Offer>;
  let brokenFees: Model<FeeRate>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    offers = connection.model(Offer.name, OfferSchema);
    fees = connection.model(FeeRate.name, FeeRateSchema);
    await offers.createCollection();
    await fees.createCollection();
    await createFailingView(
      connection,
      offers.collection.name,
      'offers_failing',
    );
    await createFailingView(
      connection,
      fees.collection.name,
      'feerates_failing',
    );
    brokenOffers = connection.model(
      `${Offer.name}Failing`,
      OfferSchema,
      'offers_failing',
    );
    brokenFees = connection.model(
      `${FeeRate.name}Failing`,
      FeeRateSchema,
      'feerates_failing',
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  it('pins the collections the adapter writes', () => {
    expect(offers.collection.name).toBe('offers');
    expect(fees.collection.name).toBe('feerates');
  });

  describeAccesstradePortContract('MongoDB', () => ({
    port: () => new MongoAccesstradeAdapter(offers, fees),
    reset: async () => {
      await offers.deleteMany({});
      await fees.deleteMany({});
    },
    seedOffer: async (doc) => {
      await offers.collection.insertOne(withObjectId(doc, ['_id']));
    },
    seedFee: async (doc) => {
      await fees.collection.insertOne({ ...doc });
    },
    offers: async () => offers.collection.find().toArray(),
    broken: (fault) => {
      if (fault === 'hide-1' || fault === 'hide-2' || fault === 'hide-3') {
        const step = Number(fault.slice(-1)) as 1 | 2 | 3;
        return new MongoAccesstradeAdapter(hideAt(offers, step), fees);
      }
      if (fault === 'fee-read') {
        return new MongoAccesstradeAdapter(offers, brokenFees);
      }
      return new MongoAccesstradeAdapter(brokenOffers, fees);
    },
    absentFeePort: () => new MongoAccesstradeAdapter(offers, undefined),
  }));
});

function hideAt(model: Model<Offer>, step: 1 | 2 | 3): Model<Offer> {
  let writes = 0;
  return new Proxy(model, {
    get(target, prop, receiver) {
      if (prop === 'updateMany') {
        return (...args: unknown[]) => {
          writes += 1;
          if (writes === step) return Promise.reject(new Error(`hide-${step}`));
          return (target.updateMany as (...a: unknown[]) => unknown).apply(
            target,
            args,
          );
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as Model<Offer>;
}

function withObjectId(
  doc: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const stored = { ...doc };
  for (const key of keys) {
    const value = stored[key];
    if (typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value)) {
      stored[key] = new mongoose.Types.ObjectId(value);
    }
  }
  return stored;
}
