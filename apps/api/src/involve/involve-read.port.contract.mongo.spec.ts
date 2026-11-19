import mongoose, { type Connection, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { describeOfferCashbackAllowedPortContract } from '../offer/offer-cashback-allowed.port.contract';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import {
  describeCachedDestinationContract,
  describeClickPreflightContract,
  describeInvolveReadPortContract,
  describeMemberConversionContract,
  type CachedDestinationContractHarness,
  type ClickPreflightContractHarness,
  type MemberConversionContractHarness,
  type SeedRow,
} from './involve-read.port.contract';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

/**
 * #6465 Parts 4, 5a and 5b: the read port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The broken port runs on a second database whose five collections are
 * views that fail when read, so the adapter meets a real store refusal and
 * not a stub.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COLLECTIONS = [
  'offers',
  'feerates',
  'conversions',
  'involve_shops',
  'deeplinks',
] as const;

describeLocalMongo(
  'MongoInvolveReadAdapter on a real MongoDB (#6465 Parts 4, 5a and 5b)',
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
      const shops = connection.model(InvolveShop.name, InvolveShopSchema);
      const deeplinks = connection.model(Deeplink.name, DeeplinkSchema);
      expect(offers.collection.name).toBe('offers');
      expect(conversions.collection.name).toBe('conversions');
      expect(feeRates.collection.name).toBe('feerates');
      expect(shops.collection.name).toBe('involve_shops');
      expect(deeplinks.collection.name).toBe('deeplinks');
      adapter = new MongoInvolveReadAdapter(
        offers,
        conversions,
        feeRates,
        shops,
        deeplinks,
      );
      brokenAdapter = new MongoInvolveReadAdapter(
        failingDb.model(Offer.name, OfferSchema),
        failingDb.model(Conversion.name, ConversionSchema),
        failingDb.model(FeeRate.name, FeeRateSchema),
        failingDb.model(InvolveShop.name, InvolveShopSchema),
        failingDb.model(Deeplink.name, DeeplinkSchema),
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

    function harness(): MemberConversionContractHarness &
      ClickPreflightContractHarness &
      CachedDestinationContractHarness {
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
        // A store keeps the parent offer's id as the id type, not as text.
        seedInvolveShops: (rows) =>
          insert(
            'involve_shops',
            rows.map((entry) =>
              typeof entry.offerId === 'string'
                ? { ...entry, offerId: new Types.ObjectId(entry.offerId) }
                : entry,
            ),
          ),
        seedDeeplinks: (rows) => insert('deeplinks', rows),
      };
    }

    describeInvolveReadPortContract('MongoDB', harness);
    describeClickPreflightContract('MongoDB', harness);
    describeMemberConversionContract('MongoDB', harness);
    describeCachedDestinationContract('MongoDB', harness);

    describe('the cashback reader InvolveReadPort hands out, on MongoDB', () => {
      const offers = () => connection.db!.collection('offers');

      describeOfferCashbackAllowedPortContract(
        'InvolveReadPort.offerCashbackAllowedReads (MongoDB)',
        () => ({
          port: () => adapter.offerCashbackAllowedReads(),
          reset: async () => {
            await offers().deleteMany({});
          },
          insertOffer: async (doc) => {
            await offers().insertOne({ ...doc });
          },
          storedOffers: () =>
            offers()
              .find({}, { projection: { _id: 0, __v: 0 } })
              .toArray(),
          brokenPort: () => brokenAdapter.offerCashbackAllowedReads(),
        }),
      );
    });

    describe('what only a plain read shows (the click preflight reads rows as stored)', () => {
      beforeEach(async () => {
        await harness().reset();
      });

      it('passes a stored number-as-text Max cap on as the text (a document read would cast it)', async () => {
        await harness().seedFeeRates([
          { id: '0fd100000000000000000001', system: 30, max_cap: '1000' },
        ]);

        await expect(adapter.findFeeMaxCap()).resolves.toStrictEqual({
          max_cap: '1000',
        });
      });

      it('passes a stored merchant_domains text on as the text (a document read would cast it to a list)', async () => {
        await harness().seedOffers([
          {
            id: '0fb100000000000000000001',
            source: 'involve',
            offer_id: 7001,
            merchant_id: 8001,
            merchant_domains: 'shop.example',
          },
        ]);

        const found = await adapter.findLegacyMintOffer(7001, 8001);

        expect(found?.merchant_domains).toBe('shop.example');
      });

      it('passes a stored tracking_days text on as the text, and a stored date as a date', async () => {
        await harness().seedOffers([
          {
            id: '0fb100000000000000000001',
            source: 'manual',
            status: 'approved',
            offer_id: 7001,
            tracking_days: '30',
            updatedAt: new Date('2026-11-01T00:00:00.000Z'),
          },
        ]);

        const found = await adapter.findManualOffer(7001);

        expect(found?.tracking_days).toBe('30');
        expect(found?.updatedAt).toEqual(new Date('2026-11-01T00:00:00.000Z'));
      });

      it('leaves out a field the schema would default (a document read fills in defaults)', async () => {
        await harness().seedInvolveShops([
          {
            id: '0fe100000000000000000001',
            shopId: 11,
            offerId: '0fb100000000000000000001',
            trackingLink: 'https://track.example/shop/11',
          },
        ]);

        // The shop has no source and no active flag stored, and the schema
        // defaults both. The read finds nothing: it never reads the defaults.
        await expect(
          adapter.findActiveXtraShop({
            offerId: '0fb100000000000000000001',
            shopId: 11,
            now: new Date('2026-11-18T05:00:00.000Z'),
          }),
        ).resolves.toBeNull();
      });
    });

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
