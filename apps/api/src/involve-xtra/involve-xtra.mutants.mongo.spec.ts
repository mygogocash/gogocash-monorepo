import { Module } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { ExploreService } from './explore.service';
import {
  INVOLVE_XTRA_PORT_PROVIDER,
  MongoInvolveXtraAdapter,
} from './involve-xtra.mongo.adapter';
import { InvolveXtraPort } from './involve-xtra.port';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from './schemas/involve-campaign.schema';
import {
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
  InvolveShopSchema,
} from './schemas/involve-shop.schema';

/**
 * Formal mutants (#6398 Part 8): each row applies one defect, runs the named
 * guard, expects failure, then restores before the next row.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const PUBLIC_SHOP_FIELDS =
  'shopId shopName shopType shopLink shopImage shopBanner cashbackRate ' +
  'categoryKey country periodEnd offerId parentOfferName';
const FILTER = { source: INVOLVE_SHOP_SOURCE, shopId: 1, active: true };

describeLocalMongo('Involve Xtra formal mutants (#6398 Part 8)', () => {
  jest.setTimeout(60_000);
  let connection: Connection;
  let port: InvolveXtraPort;

  beforeAll(async () => {
    const database = `involve_xtra_mutants_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    const shops = connection.model(InvolveShop.name, InvolveShopSchema);
    const campaigns = connection.model(
      InvolveCampaign.name,
      InvolveCampaignSchema,
    );
    const offers = connection.model(Offer.name, OfferSchema);
    const fees = connection.model(FeeRate.name, FeeRateSchema);
    for (const model of [shops, campaigns, offers, fees]) {
      await model.createCollection();
      await model.createIndexes();
    }
    port = new MongoInvolveXtraAdapter(
      shops as never,
      campaigns as never,
      offers as never,
      fees as never,
    );
    await shops.collection.insertMany([
      {
        source: INVOLVE_SHOP_SOURCE,
        shopId: 1,
        shopName: 'Mutant shop',
        trackingLink: 'https://secret.example/tracked',
        active: true,
        country: 'Thailand',
        cashbackRate: 0.02,
      },
      {
        source: INVOLVE_SHOP_SOURCE,
        shopId: 2,
        shopName: 'Other shop',
        active: true,
        country: 'Thailand',
        cashbackRate: 0.05,
      },
    ]);
    await offers.collection.insertOne({
      _id: new Types.ObjectId('65c000000000000000000001'),
      offer_name: 'Unrelated catalog row',
      source: 'involve',
      offer_id: 639801,
    });
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  async function runMutant(
    name: string,
    apply: () => void,
    restore: () => void,
    guard: () => Promise<void>,
  ) {
    await guard();
    apply();
    try {
      let failed = false;
      try {
        await guard();
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
    } finally {
      restore();
      await guard().catch(() => undefined);
    }
    expect(name).toBeTruthy();
  }

  it('guard: public shop projection omits trackingLink', async () => {
    const rows = await port.findShopsUnpaged(FILTER, PUBLIC_SHOP_FIELDS);
    expect(rows[0]).not.toHaveProperty('trackingLink');
  });

  it('mutant: projection widened — fails guard public shop projection', async () => {
    const original = MongoInvolveXtraAdapter.prototype.findShopsUnpaged;
    await runMutant(
      'projection widened',
      () => {
        MongoInvolveXtraAdapter.prototype.findShopsUnpaged = async function (
          filter,
          projection,
        ) {
          return original.call(this, filter, `${projection} trackingLink`);
        };
      },
      () => {
        MongoInvolveXtraAdapter.prototype.findShopsUnpaged = original;
      },
      async () => {
        const rows = await port.findShopsUnpaged(FILTER, PUBLIC_SHOP_FIELDS);
        expect(rows[0]).not.toHaveProperty('trackingLink');
      },
    );
  });

  it('guard: shop list sort is cashbackRate desc then _id asc', async () => {
    const rows = await port.findShops(
      { source: INVOLVE_SHOP_SOURCE, active: true },
      'shopId cashbackRate',
      { cashbackRate: -1, _id: 1 },
      0,
      5,
    );
    expect(rows.map((r) => r.shopId)).toEqual([2, 1]);
  });

  it('mutant: sort changed — fails guard shop list sort', async () => {
    const original = MongoInvolveXtraAdapter.prototype.findShops;
    await runMutant(
      'sort changed',
      () => {
        MongoInvolveXtraAdapter.prototype.findShops = async function (
          filter,
          projection,
          sort,
          skip,
          limit,
        ) {
          return original.call(
            this,
            filter,
            projection,
            { shopId: 1 },
            skip,
            limit,
          );
        };
      },
      () => {
        MongoInvolveXtraAdapter.prototype.findShops = original;
      },
      async () => {
        const rows = await port.findShops(
          { source: INVOLVE_SHOP_SOURCE, active: true },
          'shopId',
          { cashbackRate: -1, _id: 1 },
          0,
          5,
        );
        expect(rows.map((r) => r.shopId)).toEqual([2, 1]);
      },
    );
  });

  it('guard: soft-delete sweep keeps shopId 1 active when it is in seen set', async () => {
    await port.softDeleteShops(
      {
        source: INVOLVE_SHOP_SOURCE,
        shopId: { $nin: [1] },
        active: true,
      },
      { $set: { active: false } },
    );
    const row = await port.findShopsUnpaged({ shopId: 1 }, 'active');
    expect(row[0]?.active).toBe(true);
  });

  it('mutant: filter predicate dropped ($nin) — fails guard soft-delete sweep', async () => {
    const original = MongoInvolveXtraAdapter.prototype.softDeleteShops;
    await runMutant(
      'predicate dropped',
      () => {
        MongoInvolveXtraAdapter.prototype.softDeleteShops = async function (
          filter,
          update,
        ) {
          const { shopId: _drop, ...mutant } = filter;
          return original.call(this, mutant, update);
        };
      },
      () => {
        MongoInvolveXtraAdapter.prototype.softDeleteShops = original;
      },
      async () => {
        await port.softDeleteShops(
          {
            source: INVOLVE_SHOP_SOURCE,
            shopId: { $nin: [1] },
            active: true,
          },
          { $set: { active: false } },
        );
        const row = await port.findShopsUnpaged({ shopId: 1 }, 'active');
        expect(row[0]?.active).toBe(true);
      },
    );
  });

  it('guard: offer resolve uses $or branch', async () => {
    await connection.collection('offers').deleteMany({
      _id: { $ne: new Types.ObjectId('65c000000000000000000001') },
    });
    await connection.collection('offers').insertOne({
      _id: new Types.ObjectId('65c000000000000000000002'),
      offer_name: 'Canonical internal name',
      offer_name_display: 'Shopee Thailand',
      source: 'involve',
      offer_id: 639802,
    });
    const hex = await port.resolveOfferObjectId({
      $or: [
        { offer_name: 'Shopee Thailand' },
        { offer_name_display: 'Shopee Thailand' },
      ],
    });
    expect(hex).toBe('65c000000000000000000002');
  });

  it('mutant: $or dropped — fails guard offer resolve', async () => {
    await connection.collection('offers').deleteMany({
      _id: { $ne: new Types.ObjectId('65c000000000000000000001') },
    });
    await connection.collection('offers').insertOne({
      _id: new Types.ObjectId('65c000000000000000000002'),
      offer_name: 'Canonical internal name',
      offer_name_display: 'Shopee Thailand',
      source: 'involve',
      offer_id: 639802,
    });
    const original = MongoInvolveXtraAdapter.prototype.resolveOfferObjectId;
    await runMutant(
      'offer $or dropped',
      () => {
        MongoInvolveXtraAdapter.prototype.resolveOfferObjectId = async function (
          filter,
        ) {
          void filter;
          return original.call(this, { offer_name: 'Shopee Thailand' });
        };
      },
      () => {
        MongoInvolveXtraAdapter.prototype.resolveOfferObjectId = original;
      },
      async () => {
        const hex = await port.resolveOfferObjectId({
          $or: [
            { offer_name: 'Shopee Thailand' },
            { offer_name_display: 'Shopee Thailand' },
          ],
        });
        expect(hex).toBe('65c000000000000000000002');
      },
    );
  });

  it('guard: store read error rethrows', async () => {
    const broken = new MongoInvolveXtraAdapter(
      {
        countDocuments: () => ({
          exec: () => Promise.reject(new Error('store down')),
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(broken.countShops({})).rejects.toThrow('store down');
  });

  it('mutant: store error swallowed — fails guard store read error', async () => {
    const original = MongoInvolveXtraAdapter.prototype.countShops;
    await runMutant(
      'store error swallowed',
      () => {
        MongoInvolveXtraAdapter.prototype.countShops = async function () {
          try {
            return await original.call(this, {});
          } catch {
            return 0;
          }
        };
      },
      () => {
        MongoInvolveXtraAdapter.prototype.countShops = original;
      },
      async () => {
        const broken = new MongoInvolveXtraAdapter(
          {
            countDocuments: () => ({
              exec: () => Promise.reject(new Error('store down')),
            }),
          } as never,
          {} as never,
          {} as never,
          {} as never,
        );
        await expect(broken.countShops({})).rejects.toThrow('store down');
      },
    );
  });

  it('guard: upsert on duplicate identity updates instead of throwing', async () => {
    await port.upsertShop(
      { source: INVOLVE_SHOP_SOURCE, shopId: 99 },
      { $set: { shopName: 'First', active: true } },
      true,
    );
    await expect(
      port.upsertShop(
        { source: INVOLVE_SHOP_SOURCE, shopId: 99 },
        { $set: { shopName: 'Second', active: true } },
        true,
      ),
    ).resolves.toBeUndefined();
    const rows = await port.findShopsUnpaged({ shopId: 99 }, 'shopName');
    expect(rows[0]?.shopName).toBe('Second');
  });

  it('mutant: duplicate upsert throws raw — fails guard duplicate upsert', async () => {
    const shops = connection.model(InvolveShop.name, InvolveShopSchema);
    const original = MongoInvolveXtraAdapter.prototype.upsertShop;
    const proto = MongoInvolveXtraAdapter.prototype;
    await runMutant(
      'duplicate non-upsert',
      () => {
        proto.upsertShop = async function (filter) {
          await (shops as unknown as Model<unknown>).insertOne({
            source: filter.source,
            shopId: filter.shopId,
            shopName: 'Dup',
            active: true,
          });
        };
      },
      () => {
        proto.upsertShop = original;
      },
      async () => {
        await expect(
          port.upsertShop(
            { source: INVOLVE_SHOP_SOURCE, shopId: 99 },
            { $set: { shopName: 'Second', active: true } },
            true,
          ),
        ).resolves.toBeUndefined();
      },
    );
  });

  it('guard: non-duplicate write error rethrows', async () => {
    const adapter = new MongoInvolveXtraAdapter(
      {
        updateOne: () => ({
          exec: () => Promise.reject(new Error('validation failed')),
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      adapter.upsertShop({ source: INVOLVE_SHOP_SOURCE, shopId: 1 }, {}, true),
    ).rejects.toThrow('validation failed');
  });

  it('mutant: non-duplicate rethrow swallowed — fails guard non-duplicate', async () => {
    const original = MongoInvolveXtraAdapter.prototype.upsertShop;
    await runMutant(
      'non-duplicate swallowed',
      () => {
        MongoInvolveXtraAdapter.prototype.upsertShop = async function () {
          return undefined;
        };
      },
      () => {
        MongoInvolveXtraAdapter.prototype.upsertShop = original;
      },
      async () => {
        const adapter = new MongoInvolveXtraAdapter(
          {
            updateOne: () => ({
              exec: () => Promise.reject(new Error('validation failed')),
            }),
          } as never,
          {} as never,
          {} as never,
          {} as never,
        );
        await expect(
          adapter.upsertShop(
            { source: INVOLVE_SHOP_SOURCE, shopId: 1 },
            {},
            true,
          ),
        ).rejects.toThrow('validation failed');
      },
    );
  });
});

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: InvolveShop.name, schema: InvolveShopSchema },
      { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
    ]),
  ],
  providers: [INVOLVE_XTRA_PORT_PROVIDER, ExploreService],
})
class XtraWithoutOfferModule {}

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: InvolveShop.name, schema: InvolveShopSchema },
      { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  providers: [INVOLVE_XTRA_PORT_PROVIDER, ExploreService],
})
class XtraWithoutFeeModule {}

describe('Involve Xtra wiring mutants (unit)', () => {
  it('mutant: missing port provider — fails ExploreService compile', async () => {
    await expect(
      Test.createTestingModule({
        imports: [
          MongooseModule.forFeature([
            { name: InvolveShop.name, schema: InvolveShopSchema },
          ]),
        ],
        providers: [ExploreService],
      })
        .overrideProvider(getModelToken(InvolveShop.name))
        .useValue({})
        .compile(),
    ).rejects.toThrow();
  });

  it('mutant: Golink-shaped module without Offer — fails to compile Xtra port', async () => {
    await expect(
      Test.createTestingModule({ imports: [XtraWithoutOfferModule] })
        .overrideProvider(getModelToken(InvolveShop.name))
        .useValue({})
        .overrideProvider(getModelToken(InvolveCampaign.name))
        .useValue({})
        .overrideProvider(getModelToken(FeeRate.name))
        .useValue({})
        .compile(),
    ).rejects.toThrow();
  });

  it('guard: module without FeeRate still answers 30% member rate', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [XtraWithoutFeeModule],
    })
      .overrideProvider(getModelToken(InvolveShop.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveCampaign.name))
      .useValue({})
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      .compile();
    try {
      await expect(
        moduleRef.get(ExploreService).memberRateFeePercent(),
      ).resolves.toBe(30);
    } finally {
      await moduleRef.close();
    }
  });
});
