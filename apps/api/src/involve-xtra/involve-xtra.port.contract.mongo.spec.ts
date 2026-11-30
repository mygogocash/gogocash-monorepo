import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoInvolveXtraAdapter } from './involve-xtra.mongo.adapter';
import {
  describeInvolveXtraPortContract,
  type InvolveXtraStoreFault,
} from './involve-xtra.port.contract';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from './schemas/involve-campaign.schema';
import { InvolveShop, InvolveShopSchema } from './schemas/involve-shop.schema';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function withObjectId(
  doc: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  const out = { ...doc };
  for (const key of keys) {
    if (typeof out[key] === 'string') out[key] = new Types.ObjectId(out[key]);
  }
  return out;
}

describeLocalMongo(
  'MongoInvolveXtraAdapter on a real MongoDB (#6398 Part 8)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_involve_xtra_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let shops: Model<unknown>;
    let campaigns: Model<unknown>;
    let offers: Model<unknown>;
    let fees: Model<unknown>;
    let brokenShops: Model<unknown>;
    let brokenCampaigns: Model<unknown>;
    let brokenOffers: Model<unknown>;
    let brokenFees: Model<unknown>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      shops = connection.model(
        InvolveShop.name,
        InvolveShopSchema,
      ) as unknown as Model<unknown>;
      campaigns = connection.model(
        InvolveCampaign.name,
        InvolveCampaignSchema,
      ) as unknown as Model<unknown>;
      offers = connection.model(
        Offer.name,
        OfferSchema,
      ) as unknown as Model<unknown>;
      fees = connection.model(
        FeeRate.name,
        FeeRateSchema,
      ) as unknown as Model<unknown>;
      await shops.createCollection();
      await campaigns.createCollection();
      await offers.createCollection();
      await fees.createCollection();
      await shops.createIndexes();
      await campaigns.createIndexes();
      for (const [base, name] of [
        [shops.collection.name, 'involve_shops_failing'],
        [campaigns.collection.name, 'involve_campaigns_failing'],
        [offers.collection.name, 'offers_xtra_failing'],
        [fees.collection.name, 'feerates_xtra_failing'],
      ] as const) {
        await createFailingView(connection, base, name);
      }
      brokenShops = connection.model(
        `${InvolveShop.name}Failing`,
        InvolveShopSchema,
        'involve_shops_failing',
      ) as unknown as Model<unknown>;
      brokenCampaigns = connection.model(
        `${InvolveCampaign.name}Failing`,
        InvolveCampaignSchema,
        'involve_campaigns_failing',
      ) as unknown as Model<unknown>;
      brokenOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_xtra_failing',
      ) as unknown as Model<unknown>;
      brokenFees = connection.model(
        `${FeeRate.name}Failing`,
        FeeRateSchema,
        'feerates_xtra_failing',
      ) as unknown as Model<unknown>;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    function adapter(
      shopModel = shops,
      campaignModel = campaigns,
      offerModel = offers,
      feeModel: Model<unknown> | undefined = fees,
    ) {
      return new MongoInvolveXtraAdapter(
        shopModel as never,
        campaignModel as never,
        offerModel as never,
        feeModel as never,
      );
    }

    function brokenAdapter(
      fault: InvolveXtraStoreFault,
    ): MongoInvolveXtraAdapter {
      switch (fault) {
        case 'fee-read':
          return adapter(shops, campaigns, offers, brokenFees);
        case 'shop-count':
        case 'shop-find':
        case 'shop-upsert':
        case 'shop-soft-delete':
          return adapter(brokenShops, campaigns, offers, fees);
        case 'campaign-count':
        case 'campaign-find':
        case 'campaign-upsert':
        case 'campaign-soft-delete':
          return adapter(shops, brokenCampaigns, offers, fees);
        case 'offer-read':
          return adapter(shops, campaigns, brokenOffers, fees as never);
        default: {
          const exhaustive: never = fault;
          return exhaustive;
        }
      }
    }

    describeInvolveXtraPortContract('MongoDB', () => ({
      port: () => adapter(),
      reset: async () => {
        await shops.deleteMany({});
        await campaigns.deleteMany({});
        await offers.deleteMany({});
        await fees.deleteMany({});
      },
      seedShop: async (doc) => {
        await shops.collection.insertOne(withObjectId(doc, ['_id', 'offerId']));
      },
      seedCampaign: async (doc) => {
        await campaigns.collection.insertOne(
          withObjectId(doc, ['_id', 'offerId']),
        );
      },
      seedOffer: async (doc) => {
        await offers.collection.insertOne(withObjectId(doc, ['_id']));
      },
      seedFee: async (doc) => {
        await fees.collection.insertOne(withObjectId(doc, ['_id']));
      },
      shops: () =>
        shops.find({}).lean().exec() as Promise<Record<string, unknown>[]>,
      campaigns: () =>
        campaigns.find({}).lean().exec() as Promise<Record<string, unknown>[]>,
      offers: () =>
        offers.find({}).lean().exec() as Promise<Record<string, unknown>[]>,
      broken: (fault) => brokenAdapter(fault),
      absentFeePort: () =>
        new MongoInvolveXtraAdapter(
          shops as never,
          campaigns as never,
          offers as never,
          undefined,
        ),
    }));
  },
);
