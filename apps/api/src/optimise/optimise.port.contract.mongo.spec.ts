import mongoose, { type Connection, type Model } from 'mongoose';

import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import type { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';

import { MongoOptimiseAdapter } from './optimise.mongo.adapter';
import { describeOptimisePortContract } from './optimise.port.contract';

/**
 * #6397 Part 3: the optimise port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoOptimiseAdapter on a real MongoDB (#6397)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_optimise_6397_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let offers: Model<Offer>;
  let links: Model<Deeplink>;
  let baselines: Model<PartnerFeedBaseline>;
  let fees: Model<FeeRate>;
  let brokenOffers: Model<Offer>;
  let brokenLinks: Model<Deeplink>;
  let brokenBaselines: Model<PartnerFeedBaseline>;
  let brokenFees: Model<FeeRate>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    offers = connection.model(Offer.name, OfferSchema);
    links = connection.model(Deeplink.name, DeeplinkSchema);
    baselines = connection.model(
      PartnerFeedBaseline.name,
      PartnerFeedBaselineSchema,
    );
    fees = connection.model(FeeRate.name, FeeRateSchema);
    await offers.createCollection();
    await links.createCollection();
    await baselines.createCollection();
    await fees.createCollection();
    await createFailingView(
      connection,
      offers.collection.name,
      'offers_failing',
    );
    await createFailingView(
      connection,
      links.collection.name,
      'deeplinks_failing',
    );
    await createFailingView(
      connection,
      baselines.collection.name,
      'baselines_failing',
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
    brokenLinks = connection.model(
      `${Deeplink.name}Failing`,
      DeeplinkSchema,
      'deeplinks_failing',
    );
    brokenBaselines = connection.model(
      `${PartnerFeedBaseline.name}Failing`,
      PartnerFeedBaselineSchema,
      'baselines_failing',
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

  /**
   * #6398 Part 7a: the baseline, the hide sweep and the cap-currency guard
   * reach the store through the catalogue port, built on the same models.
   */
  const catalogue = (
    offerModel: Model<Offer>,
    baselineModel: Model<PartnerFeedBaseline>,
  ) => new MongoAffiliateCatalogueAdapter(offerModel, baselineModel);

  describeOptimisePortContract('MongoDB', () => ({
    port: () =>
      new MongoOptimiseAdapter(
        offers,
        links,
        catalogue(offers, baselines),
        fees,
      ),
    reset: async () => {
      await offers.deleteMany({});
      await links.deleteMany({});
      await baselines.deleteMany({});
      await fees.deleteMany({});
    },
    seedOffer: async (doc) => {
      await offers.collection.insertOne(withObjectId(doc, ['_id']));
    },
    seedLink: async (doc) => {
      await links.collection.insertOne(withObjectId(doc, ['_id', 'user_id']));
    },
    seedBaseline: async (doc) => {
      await baselines.collection.insertOne({ ...doc });
    },
    seedFee: async (doc) => {
      await fees.collection.insertOne({ ...doc });
    },
    offers: async () => offers.collection.find().toArray(),
    baselines: async () => baselines.collection.find().toArray(),
    links: async () => links.collection.find().toArray(),
    broken: (fault) => {
      if (fault === 'hide-1' || fault === 'hide-2' || fault === 'hide-3') {
        const step = Number(fault.slice(-1)) as 1 | 2 | 3;
        const failing = hideAt(offers, step);
        return new MongoOptimiseAdapter(
          failing,
          links,
          catalogue(failing, baselines),
          fees,
        );
      }
      if (fault === 'fee-read') {
        return new MongoOptimiseAdapter(
          offers,
          links,
          catalogue(offers, baselines),
          brokenFees,
        );
      }
      if (fault === 'baseline-read' || fault === 'verdict-write') {
        return new MongoOptimiseAdapter(
          offers,
          links,
          catalogue(offers, brokenBaselines),
          fees,
        );
      }
      if (fault === 'link-read' || fault === 'link-insert' || fault === 'tap') {
        return new MongoOptimiseAdapter(
          offers,
          brokenLinks,
          catalogue(offers, baselines),
          fees,
        );
      }
      return new MongoOptimiseAdapter(
        brokenOffers,
        links,
        catalogue(brokenOffers, baselines),
        fees,
      );
    },
    absentFeePort: () =>
      new MongoOptimiseAdapter(
        offers,
        links,
        catalogue(offers, baselines),
        undefined,
      ),
    // No baseline store: the catalogue port left out, which the helpers
    // read as unavailable (fail closed) and record nothing to.
    absentBaselinePort: () =>
      new MongoOptimiseAdapter(
        offers,
        links,
        undefined as unknown as AffiliateCataloguePort,
        fees,
      ),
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
