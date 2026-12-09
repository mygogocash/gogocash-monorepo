import mongoose, { type Connection, type Model } from 'mongoose';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';

import {
  FeaturedSearchTerm,
  FeaturedSearchTermSchema,
} from 'src/admin/search/schemas/featured-term.schema';
import {
  SearchBlacklist,
  SearchBlacklistSchema,
} from 'src/admin/search/schemas/blacklist.schema';
import {
  SearchBoostRule,
  SearchBoostRuleSchema,
} from 'src/admin/search/schemas/boost-rule.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoOfferSearchCatalogueReadAdapter } from './offer-search-catalogue-read.mongo.adapter';
import { describeOfferSearchCatalogueReadPortContract } from './offer-search-catalogue-read.port.contract';

/**
 * #6463: the search-catalogue read port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The broken store is four views whose every read fails, one over each
 * collection, so each read of the port meets a failing store.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;

describeLocalMongo(
  'MongoOfferSearchCatalogueReadAdapter on a real MongoDB (#6463)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_search_catalogue_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let blacklist: Model<SearchBlacklist>;
    let boosts: Model<SearchBoostRule>;
    let featured: Model<FeaturedSearchTerm>;
    let brands: Model<Brand>;
    let brokenBlacklist: Model<SearchBlacklist>;
    let brokenBoosts: Model<SearchBoostRule>;
    let brokenFeatured: Model<FeaturedSearchTerm>;
    let brokenBrands: Model<Brand>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      blacklist = connection.model(SearchBlacklist.name, SearchBlacklistSchema);
      boosts = connection.model(SearchBoostRule.name, SearchBoostRuleSchema);
      featured = connection.model(
        FeaturedSearchTerm.name,
        FeaturedSearchTermSchema,
      );
      brands = connection.model(Brand.name, BrandSchema);
      for (const model of [blacklist, boosts, featured, brands]) {
        await model.createCollection();
        // The server's own unique indexes refuse a row the real collection
        // could not hold (the blacklisted term, the brand slug).
        await model.createIndexes();
      }

      const broken = async <T>(
        source: Model<T>,
        schema: unknown,
      ): Promise<Model<T>> => {
        const view = `${source.collection.name}_failing`;
        await createFailingView(connection, source.collection.name, view);
        return connection.model(
          `${source.modelName}Failing`,
          schema as never,
          view,
        ) as unknown as Model<T>;
      };
      brokenBlacklist = await broken(blacklist, SearchBlacklistSchema);
      brokenBoosts = await broken(boosts, SearchBoostRuleSchema);
      brokenFeatured = await broken(featured, FeaturedSearchTermSchema);
      brokenBrands = await broken(brands, BrandSchema);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const insert = async (
      model: Model<never>,
      docs: Record<string, unknown>[],
    ) => {
      await model.collection.insertMany(docs.map(stored));
    };

    describeOfferSearchCatalogueReadPortContract('MongoDB', () => ({
      port: () =>
        new MongoOfferSearchCatalogueReadAdapter(
          blacklist,
          boosts,
          featured,
          MongoBrandReadAdapter.forPublicReads(brands),
        ),
      reset: async () => {
        await Promise.all(
          [blacklist, boosts, featured, brands].map((model) =>
            (model as Model<never>).deleteMany({}),
          ),
        );
      },
      insertBlacklist: (docs) => insert(blacklist as never, docs),
      insertBoostRules: (docs) => insert(boosts as never, docs),
      insertFeaturedTerms: (docs) => insert(featured as never, docs),
      insertBrands: (docs) => insert(brands as never, docs),
      idAt: (n: number) => n.toString(16).padStart(24, '0'),
      brokenPort: () =>
        new MongoOfferSearchCatalogueReadAdapter(
          brokenBlacklist,
          brokenBoosts,
          brokenFeatured,
          MongoBrandReadAdapter.forPublicReads(brokenBrands),
        ),
    }));
  },
);

function stored(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };
  const id = out._id;
  if (typeof id === 'string' && HEX_ID.test(id)) {
    out._id = new mongoose.Types.ObjectId(id);
  }
  return out;
}
