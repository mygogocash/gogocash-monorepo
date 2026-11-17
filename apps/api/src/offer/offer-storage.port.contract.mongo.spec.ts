import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoOfferStorageAdapter } from './offer-storage.mongo.adapter';
import {
  describeOfferStoragePortContract,
  type OfferStorageContractHarness,
  type RailSeed,
  type SentUpdate,
  type StorageCollection,
  type StoredIndex,
} from './offer-storage.port.contract';
import { type Banner } from './schemas/banner.schema';
import {
  LandingRailConfig,
  LandingRailConfigSchema,
} from './schemas/landing-rail-config.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';
import {
  SPECIFIC_PAGE_BANNER_COLLECTION,
  SPECIFIC_PAGE_BANNER_MODEL,
  SpecificPageBannerSchema,
} from './schemas/specific-page-banner.schema';

/**
 * #6463 Part 7: the offer storage port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RAILS = 'landingrailconfigs';
const BANNERS = 'specific_page_banners';
const OFFERS = 'offers';

describeLocalMongo(
  'MongoOfferStorageAdapter on a real MongoDB (#6463 Part 7)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_storage_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let rails: Model<LandingRailConfig>;
    let banners: Model<Banner>;
    let offers: Model<Offer>;
    let failingRails: Model<LandingRailConfig>;
    let failingBanners: Model<Banner>;
    let failingOffers: Model<Offer>;
    const updates: SentUpdate[] = [];
    let listener:
      | ((event: {
          commandName: string;
          command: Record<string, unknown>;
        }) => void)
      | undefined;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      rails = connection.model(LandingRailConfig.name, LandingRailConfigSchema);
      banners = connection.model(
        SPECIFIC_PAGE_BANNER_MODEL,
        SpecificPageBannerSchema,
        SPECIFIC_PAGE_BANNER_COLLECTION,
      );
      offers = connection.model(Offer.name, OfferSchema);
      await rails.createCollection();
      await banners.createCollection();
      await offers.createCollection();
      expect(rails.collection.name).toBe(RAILS);
      expect(banners.collection.name).toBe(BANNERS);
      expect(offers.collection.name).toBe(OFFERS);

      await createFailingView(connection, RAILS, `${RAILS}_failing`);
      await createFailingView(connection, BANNERS, `${BANNERS}_failing`);
      await createFailingView(connection, OFFERS, `${OFFERS}_failing`);
      const railFailingSchema = LandingRailConfigSchema.clone();
      railFailingSchema.set('collection', `${RAILS}_failing`);
      const bannerFailingSchema = SpecificPageBannerSchema.clone();
      bannerFailingSchema.set('collection', `${BANNERS}_failing`);
      const offerFailingSchema = OfferSchema.clone();
      offerFailingSchema.set('collection', `${OFFERS}_failing`);
      failingRails = connection.model(
        `${LandingRailConfig.name}Failing`,
        railFailingSchema,
      );
      failingBanners = connection.model(
        `${SPECIFIC_PAGE_BANNER_MODEL}Failing`,
        bannerFailingSchema,
      );
      failingOffers = connection.model(
        `${Offer.name}Failing`,
        offerFailingSchema,
      );

      const { BSON } = mongoose.mongo;
      listener = (event) => {
        if (event.commandName !== 'update') return;
        const wire = BSON.deserialize(BSON.serialize(event.command)) as {
          update?: unknown;
          updates?: Array<{ q?: unknown; u?: unknown }>;
        };
        if (wire.update !== RAILS || !Array.isArray(wire.updates)) return;
        for (const entry of wire.updates) {
          updates.push({
            filter: JSON.parse(JSON.stringify(entry.q)) as unknown,
            update: JSON.parse(JSON.stringify(entry.u)) as unknown,
          });
        }
      };
      connection.getClient().on('commandStarted', listener);
    });

    afterAll(async () => {
      if (listener) connection?.getClient().off('commandStarted', listener);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    function collectionOf(name: StorageCollection) {
      switch (name) {
        case 'landingrailconfigs':
          return rails.collection;
        case 'specific_page_banners':
          return banners.collection;
        case 'offers':
          return offers.collection;
        default: {
          const neverName: never = name;
          throw new Error(`unknown collection ${String(neverName)}`);
        }
      }
    }

    async function userIndexes(
      name: StorageCollection,
    ): Promise<StoredIndex[]> {
      const listed = await collectionOf(name).indexes();
      return listed
        .filter((index) => index.name && index.name !== '_id_')
        .map((index) => ({
          name: index.name ?? '',
          key: Object.fromEntries(
            Object.entries(index.key).map(([field, direction]) => [
              field,
              Number(direction),
            ]),
          ),
          unique: index.unique === true,
          sparse: index.sparse === true,
        }))
        .sort((a, b) => (a.name < b.name ? -1 : 1));
    }

    function harness(): OfferStorageContractHarness {
      return {
        port: () => new MongoOfferStorageAdapter(rails, banners, offers),
        brokenPort: () =>
          new MongoOfferStorageAdapter(
            failingRails,
            failingBanners,
            failingOffers,
          ),
        dbName: () => rails.db.name,
        reset: async () => {
          for (const name of [RAILS, BANNERS, OFFERS] as const) {
            const collection = connection.collection(name);
            await collection.deleteMany({});
            const listed = await collection.indexes();
            for (const index of listed) {
              if (index.name && index.name !== '_id_') {
                await collection.dropIndex(index.name);
              }
            }
          }
          updates.length = 0;
        },
        seedLandingRails: async (rows: readonly RailSeed[]) => {
          const collection = connection.collection(RAILS);
          await collection.deleteMany({});
          if (rows.length === 0) return;
          await collection.insertMany(
            rows.map((row) => {
              const doc: Record<string, unknown> = {
                _id: new Types.ObjectId(row.id),
                railId: row.railId,
              };
              if ('market' in row) doc.market = row.market;
              return doc;
            }),
          );
        },
        landingRailSnapshots: async () => {
          const docs = await connection.collection(RAILS).find({}).toArray();
          return docs
            .map((doc) => {
              const copy: Record<string, unknown> = {
                ...doc,
                _id: doc._id.toHexString(),
              };
              const ordered: Record<string, unknown> = {};
              for (const key of Object.keys(copy).sort())
                ordered[key] = copy[key];
              return JSON.stringify(ordered);
            })
            .sort();
        },
        landingRails: async () => {
          const docs = await connection.collection(RAILS).find({}).toArray();
          return docs
            .map((doc) => ({
              id: doc._id.toHexString(),
              railId: String(doc.railId),
              ...(Object.prototype.hasOwnProperty.call(doc, 'market')
                ? { market: doc.market as string | null }
                : {}),
            }))
            .sort((a, b) => (a.id < b.id ? -1 : 1));
        },
        setIndexes: async (name, indexes) => {
          const collection = connection.collection(name);
          const listed = await collection.indexes();
          for (const index of listed) {
            if (index.name && index.name !== '_id_') {
              await collection.dropIndex(index.name);
            }
          }
          for (const index of indexes) {
            await collection.createIndex(index.key, {
              name: index.name,
              ...(index.unique ? { unique: true } : {}),
              ...(index.sparse ? { sparse: true } : {}),
            });
          }
        },
        indexes: (name) => userIndexes(name),
        landingRailUpdates: () => updates.map((update) => ({ ...update })),
      };
    }

    describeOfferStoragePortContract('MongoDB', harness);
  },
);
