import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { transactionCommandLog } from 'src/offer/testing/transaction-command-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoInvolveXtraAdapter } from './involve-xtra.mongo.adapter';
import {
  INVOLVE_CAMPAIGN_SOURCE,
  InvolveCampaign,
  InvolveCampaignSchema,
} from './schemas/involve-campaign.schema';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
  InvolveShopSchema,
} from './schemas/involve-shop.schema';

/**
 * #6398 Part 8 step 4: on a real replica set, every port call sends the same
 * driver command main sent, byte for byte (key order included). Each case runs
 * the pre-move Mongoose chain and the adapter method from identical seeds and
 * compares `transactionCommandLog` output.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOW = new Date('2026-11-15T05:00:00.000Z');
const PUBLIC_SHOP_FIELDS =
  'shopId shopName shopType shopLink shopImage shopBanner cashbackRate ' +
  'categoryKey country periodEnd offerId parentOfferName';
const PUBLIC_CAMPAIGN_FIELDS =
  'campaignBannerId offerName campaignName description voucherCode ' +
  'bannerImageUrl categoryKey withBanner dateEnd offerId country';
const OFFER_A = new Types.ObjectId('65c000000000000000000001');

const SHOP_FILTER = {
  source: INVOLVE_SHOP_SOURCE,
  marketplace: INVOLVE_SHOP_MARKETPLACE,
  country: /^Thailand$/i,
  active: true,
  $or: [
    { periodEnd: null },
    { periodEnd: { $exists: false } },
    { periodEnd: { $gte: NOW } },
  ],
};

describeLocalMongo(
  'MongoInvolveXtraAdapter wire commands on real MongoDB (#6398 Part 8)',
  () => {
    jest.setTimeout(90_000);

    const database = `involve_xtra_commands_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let shops: Model<unknown>;
    let campaigns: Model<unknown>;
    let offers: Model<unknown>;
    let fees: Model<unknown>;

    const adapter = () =>
      new MongoInvolveXtraAdapter(
        shops as never,
        campaigns as never,
        offers as never,
        fees as never,
      );

    async function commandsOf(run: () => Promise<unknown>) {
      const log = transactionCommandLog(() => connection);
      log.begin();
      const answer = await run();
      return { commands: log.end() as unknown[], answer };
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      shops = model(connection, InvolveShop.name, InvolveShopSchema);
      campaigns = model(
        connection,
        InvolveCampaign.name,
        InvolveCampaignSchema,
      );
      offers = model(connection, Offer.name, OfferSchema);
      fees = model(connection, FeeRate.name, FeeRateSchema);
      for (const model of [shops, campaigns, offers, fees]) {
        await (model as Model<unknown>).createCollection();
      }
      await (shops as Model<unknown>).createIndexes();
      await (campaigns as Model<unknown>).createIndexes();
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
    });

    async function seedBase() {
      await Promise.all([
        shops.collection.deleteMany({}),
        campaigns.collection.deleteMany({}),
        offers.collection.deleteMany({}),
        fees.collection.deleteMany({}),
      ]);
      await fees.collection.insertOne({ system: 25 });
      await offers.collection.insertOne({
        _id: OFFER_A,
        offer_name: 'Shopee Thailand',
        offer_name_display: 'Shopee TH',
      });
    }

    beforeEach(async () => {
      await seedBase();
    });

    async function expectSameWire(
      label: string,
      prepare: () => Promise<void>,
      main: () => Promise<unknown>,
      moved: () => Promise<unknown>,
    ) {
      await seedBase();
      await prepare();
      const a = await commandsOf(main);
      await seedBase();
      await prepare();
      const b = await commandsOf(moved);
      expect(b.commands).toStrictEqual(a.commands);
      expect(b.commands.length).toBeGreaterThan(0);
      expect(b.commands.length).toBe(a.commands.length);
      void label;
    }

    it('readSystemFeePercent matches findOne().select(system).lean()', async () => {
      await expectSameWire(
        'fee',
        async () => undefined,
        () =>
          (fees as Model<{ system?: number }>)
            .findOne()
            .select('system')
            .lean()
            .exec(),
        () => adapter().readSystemFeePercent(),
      );
    });

    it('countShops + findShops match paginate shop list', async () => {
      const sort = { cashbackRate: -1, _id: 1 } as const;
      const prepare = async () => {
        await shops.collection.insertOne({
          source: INVOLVE_SHOP_SOURCE,
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopId: 1,
          shopName: 'Wire Shop',
          country: 'Thailand',
          active: true,
          periodEnd: null,
          cashbackRate: 0.01,
        });
      };
      await expectSameWire(
        'shop page',
        prepare,
        async () => {
          await (shops as Model<unknown>).countDocuments(SHOP_FILTER).exec();
          await (shops as Model<unknown>)
            .find(SHOP_FILTER)
            .select(PUBLIC_SHOP_FIELDS)
            .sort(sort)
            .skip(0)
            .limit(20)
            .lean()
            .exec();
        },
        async () => {
          await adapter().countShops(SHOP_FILTER);
          await adapter().findShops(
            SHOP_FILTER,
            PUBLIC_SHOP_FIELDS,
            sort,
            0,
            20,
          );
        },
      );
    });

    it('findShops without skip matches coverage find().select().sort().limit().lean()', async () => {
      const sort = { cashbackRate: -1, _id: 1 } as const;
      const filter = { ...SHOP_FILTER, shopId: 1 };
      const coverageFields =
        'shopId shopName cashbackRate trackingLink offerId parentOfferName';
      await expectSameWire(
        'shop coverage',
        async () => {
          await shops.collection.insertOne({
            source: INVOLVE_SHOP_SOURCE,
            marketplace: INVOLVE_SHOP_MARKETPLACE,
            shopId: 1,
            shopName: 'Coverage Shop',
            country: 'Thailand',
            active: true,
            periodEnd: null,
            cashbackRate: 0.05,
            trackingLink: 'https://invol.co/aff_cov',
          });
        },
        () =>
          (shops as Model<unknown>)
            .find(filter)
            .select(coverageFields)
            .sort(sort)
            .limit(1)
            .lean()
            .exec(),
        () =>
          adapter().findShops(filter, coverageFields, sort, undefined, 1),
      );
    });

    it('findShopsUnpaged matches find().select().lean()', async () => {
      const filter = { ...SHOP_FILTER, shopId: { $in: [1, 2] } };
      await expectSameWire(
        'shops by ids',
        async () => undefined,
        () =>
          (shops as Model<unknown>)
            .find(filter)
            .select(PUBLIC_SHOP_FIELDS)
            .lean()
            .exec(),
        () => adapter().findShopsUnpaged(filter, PUBLIC_SHOP_FIELDS),
      );
    });

    it('upsertShop matches updateOne with upsert', async () => {
      const filter = { source: INVOLVE_SHOP_SOURCE, shopId: 9001 };
      const update = {
        $set: {
          shopName: 'Upsert Wire',
          active: true,
          syncedAt: NOW,
        },
      };
      await expectSameWire(
        'shop upsert',
        async () => undefined,
        () =>
          (shops as Model<unknown>)
            .updateOne(filter, update, { upsert: true })
            .exec(),
        () => adapter().upsertShop(filter, update, true),
      );
    });

    it('softDeleteShops matches updateMany soft-delete sweep', async () => {
      const filter = {
        source: INVOLVE_SHOP_SOURCE,
        shopId: { $nin: [1, 2] },
        active: true,
      };
      const update = { $set: { active: false, syncedAt: NOW } };
      await expectSameWire(
        'shop sweep',
        async () => undefined,
        () => (shops as Model<unknown>).updateMany(filter, update).exec(),
        () => adapter().softDeleteShops(filter, update),
      );
    });

    it('countCampaigns + findCampaigns match deal page', async () => {
      const filter = {
        source: INVOLVE_CAMPAIGN_SOURCE,
        country: 'Thailand',
        active: true,
        $or: [
          { dateEnd: null },
          { dateEnd: { $exists: false } },
          { dateEnd: { $gte: NOW } },
        ],
      };
      const sort = { dateEnd: -1 } as const;
      await expectSameWire(
        'campaign page',
        async () => undefined,
        async () => {
          await (campaigns as Model<unknown>).countDocuments(filter).exec();
          await (campaigns as Model<unknown>)
            .find(filter)
            .select(PUBLIC_CAMPAIGN_FIELDS)
            .sort(sort)
            .skip(0)
            .limit(20)
            .lean()
            .exec();
        },
        async () => {
          await adapter().countCampaigns(filter);
          await adapter().findCampaigns(
            filter,
            PUBLIC_CAMPAIGN_FIELDS,
            sort,
            0,
            20,
          );
        },
      );
    });

    it('upsertCampaign matches updateOne with upsert', async () => {
      const filter = { source: INVOLVE_CAMPAIGN_SOURCE, campaignBannerId: 77 };
      const update = {
        $set: {
          country: 'Thailand',
          active: true,
          syncedAt: NOW,
        },
      };
      await expectSameWire(
        'campaign upsert',
        async () => undefined,
        () =>
          (campaigns as Model<unknown>)
            .updateOne(filter, update, { upsert: true })
            .exec(),
        () => adapter().upsertCampaign(filter, update, true),
      );
    });

    it('softDeleteCampaigns matches updateMany sweep', async () => {
      const filter = {
        source: INVOLVE_CAMPAIGN_SOURCE,
        campaignBannerId: { $nin: [10] },
        active: true,
      };
      const update = { $set: { active: false, syncedAt: NOW } };
      await expectSameWire(
        'campaign sweep',
        async () => undefined,
        () => (campaigns as Model<unknown>).updateMany(filter, update).exec(),
        () => adapter().softDeleteCampaigns(filter, update),
      );
    });

    it('resolveOfferObjectId matches offer findOne select _id lean', async () => {
      const filter = {
        $or: [
          { offer_name: 'Shopee Thailand' },
          { offer_name_display: 'Shopee Thailand' },
        ],
      };
      await expectSameWire(
        'offer resolve',
        async () => undefined,
        () =>
          (offers as Model<unknown>)
            .findOne(filter)
            .select('_id')
            .lean()
            .exec(),
        () => adapter().resolveOfferObjectId(filter),
      );
    });
  },
);

function model(
  connection: Connection,
  name: string,
  schema: mongoose.Schema,
): Model<unknown> {
  return connection.model(name, schema) as never;
}
