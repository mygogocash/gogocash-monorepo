import mongoose, { type Connection, type Model } from 'mongoose';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoOfferPublicCmsReadAdapter } from './offer-public-cms-read.mongo.adapter';
import {
  describeOfferPublicCmsReadPortContract,
  type PublicCmsCollection,
} from './offer-public-cms-read.port.contract';
import {
  ALL_BRAND_BANNER_COLLECTION,
  ALL_BRAND_BANNER_MODEL,
  Banner,
  BannerSchema,
} from './schemas/banner.schema';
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
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from './schemas/top-brand-config.schema';

/**
 * #6463 Part 8: the public CMS read port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * Every model is the module's own, on its own collection, with its indexes
 * built, so a row the real unique fences refuse is refused here too. The
 * broken port reads views whose every row fails on the server.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;

type Models = {
  banners: Model<Banner>;
  all_brand_banners: Model<Banner>;
  specific_page_banners: Model<Banner>;
  topbrandconfigs: Model<TopBrandConfig>;
  landingrailconfigs: Model<LandingRailConfig>;
  offers: Model<Offer>;
  brands: Model<Brand>;
  conversions: Model<Conversion>;
};

describeLocalMongo(
  'MongoOfferPublicCmsReadAdapter on a real MongoDB (#6463)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_public_cms_read_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let models: Models;
    let broken: Models;

    /** Each model of the adapter, on `collection` or on its failing view. */
    function compile(suffix: string, failing: boolean): Models {
      const on = (collection: string) =>
        failing ? `${collection}_failing` : collection;
      return {
        banners: connection.model(
          `${Banner.name}${suffix}`,
          BannerSchema,
          on('banners'),
        ),
        all_brand_banners: connection.model(
          `${ALL_BRAND_BANNER_MODEL}${suffix}`,
          BannerSchema,
          on(ALL_BRAND_BANNER_COLLECTION),
        ),
        specific_page_banners: connection.model(
          `${SPECIFIC_PAGE_BANNER_MODEL}${suffix}`,
          SpecificPageBannerSchema,
          on(SPECIFIC_PAGE_BANNER_COLLECTION),
        ) as unknown as Model<Banner>,
        topbrandconfigs: connection.model(
          `${TopBrandConfig.name}${suffix}`,
          TopBrandConfigSchema,
          on('topbrandconfigs'),
        ),
        landingrailconfigs: connection.model(
          `${LandingRailConfig.name}${suffix}`,
          LandingRailConfigSchema,
          on('landingrailconfigs'),
        ),
        offers: connection.model(
          `${Offer.name}${suffix}`,
          OfferSchema,
          on('offers'),
        ),
        brands: connection.model(
          `${Brand.name}${suffix}`,
          BrandSchema,
          on('brands'),
        ),
        conversions: connection.model(
          `${Conversion.name}${suffix}`,
          ConversionSchema,
          on('conversions'),
        ),
      };
    }

    const adapterOver = (over: Models) =>
      new MongoOfferPublicCmsReadAdapter(
        over.banners,
        over.all_brand_banners,
        over.topbrandconfigs,
        over.landingrailconfigs,
        over.offers,
        MongoBrandReadAdapter.forPublicReads(over.brands),
        over.conversions,
        over.specific_page_banners,
      );

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      models = compile('', false);
      for (const model of Object.values(models) as Model<unknown>[]) {
        await model.createCollection();
        await model.createIndexes();
      }
      // The collection names the module's models read.
      expect(
        Object.fromEntries(
          Object.entries(models).map(([key, model]) => [
            key,
            (model as Model<unknown>).collection.name,
          ]),
        ),
      ).toEqual({
        banners: 'banners',
        all_brand_banners: 'all_brand_banners',
        specific_page_banners: 'specific_page_banners',
        topbrandconfigs: 'topbrandconfigs',
        landingrailconfigs: 'landingrailconfigs',
        offers: 'offers',
        brands: 'brands',
        conversions: 'conversions',
      });
      for (const model of Object.values(models) as Model<unknown>[]) {
        await createFailingView(
          connection,
          model.collection.name,
          `${model.collection.name}_failing`,
        );
      }
      broken = compile('Failing', true);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeOfferPublicCmsReadPortContract('MongoDB', () => ({
      port: () => adapterOver(models),
      reset: async () => {
        for (const model of Object.values(models) as Model<unknown>[]) {
          await model.deleteMany({});
        }
      },
      insert: async (collection: PublicCmsCollection, docs) => {
        await (models[collection] as Model<unknown>).collection.insertMany(
          docs.map(stored),
        );
      },
      idAt: (n: number) => n.toString(16).padStart(24, '0'),
      brokenPort: () => adapterOver(broken),
    }));
  },
);

function stored(doc: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };
  for (const field of ['_id', 'brand_id']) {
    const value = out[field];
    if (typeof value === 'string' && HEX_ID.test(value)) {
      out[field] = new mongoose.Types.ObjectId(value);
    }
  }
  return out;
}
