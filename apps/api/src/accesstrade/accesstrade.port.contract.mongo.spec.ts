import mongoose, { type Connection, type Model } from 'mongoose';

import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import type { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';

import { MongoAccesstradeAdapter } from './accesstrade.mongo.adapter';
import { describeAccesstradePortContract } from './accesstrade.port.contract';

/**
 * #6398 Part 4: the accesstrade port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The Deeplink schema declares `autoIndex: false`, so `createIndexes()` builds
 * its unique index `affiliate_destination_identity_unique_v1` here, as the
 * server's own fence for the receipt insert.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoAccesstradeAdapter on a real MongoDB (#6398)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_accesstrade_6398_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let offers: Model<Offer>;
  let links: Model<Deeplink>;
  let fees: Model<FeeRate>;
  let brokenOffers: Model<Offer>;
  let brokenLinks: Model<Deeplink>;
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
    fees = connection.model(FeeRate.name, FeeRateSchema);
    await offers.createCollection();
    await links.createCollection();
    await fees.createCollection();
    await links.createIndexes();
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

  it('pins the collections the adapter writes and the receipt index it relies on', async () => {
    expect(offers.collection.name).toBe('offers');
    expect(links.collection.name).toBe('deeplinks');
    expect(fees.collection.name).toBe('feerates');
    const indexes = await links.collection.indexes();
    expect(indexes).toContainEqual(
      expect.objectContaining({
        name: 'affiliate_destination_identity_unique_v1',
        unique: true,
        key: {
          source: 1,
          user_id: 1,
          offer_id: 1,
          merchant_id: 1,
          destination_hash: 1,
        },
      }),
    );
  });

  /**
   * #6398 Part 7a: the hide sweep and the cap-currency guard reach the store
   * through the catalogue port, built on the same Offer model. AccessTrade
   * has no short-list guard, so its baseline model is never read.
   */
  const catalogue = (offerModel: Model<Offer>) =>
    new MongoAffiliateCatalogueAdapter(
      offerModel,
      {} as Model<PartnerFeedBaseline>,
    );

  it('maps the server duplicate-key error (11000) to duplicate for a second receipt of one identity (needs the unique index affiliate_destination_identity_unique_v1)', async () => {
    const port = new MongoAccesstradeAdapter(
      offers,
      links,
      catalogue(offers),
      fees,
    );
    const doc = {
      userId: 'bbbbbbbbbbbbbbbbbbbbbbb1',
      offerId: 1001,
      merchantId: 778,
      destinationHash: 'a'.repeat(64),
      deeplink: 'https://clk.example/first',
      destinationUrl: 'https://shop.example.test/item',
    };
    await links.deleteMany({});
    await expect(
      port.insertDeeplink(doc, new Date('2026-11-17T06:30:00.000Z')),
    ).resolves.toEqual({
      result: 'stored',
      deeplink: 'https://clk.example/first',
    });
    await expect(
      port.insertDeeplink(
        { ...doc, deeplink: 'https://clk.example/second' },
        new Date('2026-11-17T06:31:00.000Z'),
      ),
    ).resolves.toEqual({ result: 'duplicate' });
    expect(await links.countDocuments({})).toBe(1);
  });

  describeAccesstradePortContract('MongoDB', () => ({
    port: () =>
      new MongoAccesstradeAdapter(offers, links, catalogue(offers), fees),
    reset: async () => {
      await offers.deleteMany({});
      await links.deleteMany({});
      await fees.deleteMany({});
    },
    seedOffer: async (doc) => {
      await offers.collection.insertOne(withObjectId(doc, ['_id']));
    },
    seedLink: async (doc) => {
      await links.collection.insertOne(withObjectId(doc, ['_id', 'user_id']));
    },
    seedFee: async (doc) => {
      await fees.collection.insertOne({ ...doc });
    },
    offers: async () => offers.collection.find().toArray(),
    links: async () => links.collection.find().toArray(),
    broken: (fault) => {
      if (fault === 'hide-1' || fault === 'hide-2' || fault === 'hide-3') {
        const step = Number(fault.slice(-1)) as 1 | 2 | 3;
        const failing = hideAt(offers, step);
        return new MongoAccesstradeAdapter(
          failing,
          links,
          catalogue(failing),
          fees,
        );
      }
      if (fault === 'fee-read') {
        return new MongoAccesstradeAdapter(
          offers,
          links,
          catalogue(offers),
          brokenFees,
        );
      }
      if (fault === 'link-read' || fault === 'link-insert' || fault === 'tap') {
        return new MongoAccesstradeAdapter(
          offers,
          brokenLinks,
          catalogue(offers),
          fees,
        );
      }
      return new MongoAccesstradeAdapter(
        brokenOffers,
        links,
        catalogue(brokenOffers),
        fees,
      );
    },
    absentFeePort: () =>
      new MongoAccesstradeAdapter(offers, links, catalogue(offers), undefined),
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
