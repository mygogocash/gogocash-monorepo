import { Types, type Connection, type Model } from 'mongoose';
import mongoose from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import type { CountriesService } from 'src/countries/countries.service';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { Coupon, CouponSchema } from 'src/offer/schemas/coupon.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { FlashSaleAdminService } from './flash-sale-admin.service';
import { MongoFlashSaleAdapter } from './flash-sale.mongo.adapter';
import {
  describeFlashSalePortContract,
  type FlashSaleContractHarness,
} from './flash-sale.port.contract';
import type { FlashSaleCampaignDto } from './dto/flash-sale-campaign.dto';
import {
  FlashSaleCampaignRecord,
  FlashSaleCampaignRecordSchema,
} from './schemas/flash-sale-campaign.schema';
import {
  FlashSaleMarketLock,
  FlashSaleMarketLockSchema,
} from './schemas/flash-sale-market-lock.schema';

/**
 * #6396 Part 6: the flash-sale port on a real replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function hexOf(value: unknown): string {
  if (
    value &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof value.toHexString === 'function'
  ) {
    return value.toHexString();
  }
  return String(value);
}

function plainStored(doc: Record<string, unknown>): Record<string, unknown> {
  const items = Array.isArray(doc.items)
    ? doc.items.map((item) => {
        const row = item as Record<string, unknown>;
        return { ...row, ref_id: hexOf(row.ref_id) };
      })
    : doc.items;
  return { ...doc, _id: hexOf(doc._id), items };
}

describeLocalMongo('MongoFlashSaleAdapter on a real MongoDB (#6396)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_flash_sale_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let campaigns: Model<FlashSaleCampaignRecord>;
  let coupons: Model<Coupon>;
  let offers: Model<Offer>;
  let brands: Model<Brand>;
  let locks: Model<FlashSaleMarketLock>;
  let activityModel: Model<AdminActivityEvent>;
  let brokenCampaigns: Model<FlashSaleCampaignRecord>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    campaigns = connection.model(
      FlashSaleCampaignRecord.name,
      FlashSaleCampaignRecordSchema,
    ) as never;
    coupons = connection.model(Coupon.name, CouponSchema) as never;
    offers = connection.model(Offer.name, OfferSchema) as never;
    brands = connection.model(Brand.name, BrandSchema) as never;
    locks = connection.model(
      FlashSaleMarketLock.name,
      FlashSaleMarketLockSchema,
    ) as never;
    activityModel = connection.model(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    ) as never;
    await Promise.all([
      campaigns.createCollection(),
      coupons.createCollection(),
      offers.createCollection(),
      brands.createCollection(),
      locks.createCollection(),
      activityModel.createCollection(),
    ]);
    await campaigns.createIndexes();
    await locks.createIndexes();
    await createFailingView(
      connection,
      campaigns.collection.name,
      'flash_sale_campaigns_failing',
    );
    brokenCampaigns = connection.model(
      `${FlashSaleCampaignRecord.name}Failing`,
      FlashSaleCampaignRecordSchema,
      'flash_sale_campaigns_failing',
    ) as never;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const adapter = () =>
    new MongoFlashSaleAdapter(campaigns, coupons, offers, brands, locks);

  const asObjectId = (value: unknown) =>
    typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)
      ? new Types.ObjectId(value)
      : value;

  const harness = (): FlashSaleContractHarness => ({
    port: adapter,
    transactions: () => new MongoTransactionAdapter(connection),
    reset: async () => {
      await Promise.all([
        campaigns.deleteMany({}),
        coupons.deleteMany({}),
        offers.deleteMany({}),
        brands.deleteMany({}),
        locks.deleteMany({}),
        activityModel.deleteMany({}),
      ]);
    },
    seedCampaign: async (doc) => {
      const items = Array.isArray(doc.items)
        ? doc.items.map((item) => {
            const row = item as Record<string, unknown>;
            return { ...row, ref_id: asObjectId(row.ref_id) };
          })
        : doc.items;
      await campaigns.collection.insertOne({
        ...doc,
        _id: asObjectId(doc._id),
        items,
      } as never);
    },
    seedCoupon: async (doc) => {
      await coupons.collection.insertOne({
        ...doc,
        _id: asObjectId(doc._id),
        offer_id: asObjectId(doc.offer_id),
      } as never);
    },
    seedOffer: async (doc) => {
      await offers.collection.insertOne({
        ...doc,
        _id: asObjectId(doc._id),
      } as never);
    },
    seedBrand: async (doc) => {
      await brands.collection.insertOne({
        ...doc,
        _id: asObjectId(doc._id),
      } as never);
    },
    campaigns: async () =>
      (await campaigns.collection.find({}).toArray()).map((doc) =>
        plainStored(doc as unknown as Record<string, unknown>),
      ),
    locks: async () =>
      (await locks.collection.find({}).toArray()).map((doc) => ({
        _id: doc._id,
        rev: doc.rev,
      })),
    broken: () =>
      new MongoFlashSaleAdapter(
        brokenCampaigns,
        coupons,
        offers,
        brands,
        locks,
      ),
  });

  describeFlashSalePortContract('MongoDB', harness);

  describe('a duplicate key and a store error leave the transaction differently', () => {
    const later = new Date('2026-11-16T08:00:00.000Z');
    const body = (id: Types.ObjectId) => ({
      _id: id,
      market: 'TH',
      title: 'Dup',
      subtitle: null,
      starts_at: new Date('2026-11-16T05:00:00.000Z'),
      ends_at: later,
      enabled: false,
      items: [],
      created_by: 'a',
      updated_by: 'a',
    });

    beforeEach(async () => {
      await campaigns.deleteMany({});
    });

    it('today’s session.withTransaction lets 11000 escape; the port’s run answers DuplicateKeyError and commits nothing', async () => {
      const id = new Types.ObjectId();
      const session = await connection.startSession();
      let oldError: unknown;
      try {
        await session.withTransaction(async () => {
          await campaigns.collection.insertOne(body(id), { session });
          await campaigns.collection.insertOne(body(id), { session });
        });
      } catch (error) {
        oldError = error;
      } finally {
        await session.endSession();
      }
      expect(oldError).toMatchObject({ code: 11000 });
      expect(oldError).not.toBeInstanceOf(DuplicateKeyError);
      expect(await campaigns.countDocuments()).toBe(0);

      const again = new Types.ObjectId();
      let newError: unknown;
      try {
        await new MongoTransactionAdapter(connection).run(async (tx) => {
          const txSession = mongoSessionOf(tx);
          await campaigns.collection.insertOne(body(again), {
            session: txSession,
          });
          await campaigns.collection.insertOne(body(again), {
            session: txSession,
          });
        });
      } catch (error) {
        newError = error;
      }
      expect(newError).toBeInstanceOf(DuplicateKeyError);
      expect(newError).toMatchObject({
        cause: expect.objectContaining({ code: 11000 }),
      });
      expect(await campaigns.countDocuments()).toBe(0);
    });

    it('a non-duplicate store error is rethrown unchanged', async () => {
      let error: unknown;
      try {
        await new MongoTransactionAdapter(connection).run(async (tx) => {
          await brokenCampaigns
            .findOne({ market: 'TH' })
            .session(mongoSessionOf(tx))
            .lean()
            .exec();
        });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(DuplicateKeyError);
      expect((error as { code?: unknown }).code).not.toBe(11000);
    });
  });

  describe('FlashSaleAdminService rolls one transaction back per write', () => {
    const NOW = new Date('2026-11-15T05:00:00.000Z');
    const OFFER_ID = '64b0000000000000000000aa';
    const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };

    const dto = (title: string): FlashSaleCampaignDto =>
      ({
        market: 'th',
        title,
        subtitle: null,
        startsAt: '2026-11-16T00:00:00.000Z',
        endsAt: '2026-11-16T03:00:00.000Z',
        enabled: true,
        items: [{ kind: 'offer', refId: OFFER_ID }],
      }) as FlashSaleCampaignDto;

    let service: FlashSaleAdminService;
    let activity: AdminActivityService;

    const titles = async () =>
      (await campaigns.find({}).select('title').lean().exec()).map(
        (row) => (row as { title?: string }).title,
      );
    const activityCount = () => activityModel.countDocuments();
    const lockRev = async () =>
      (
        (await locks.collection.findOne({ _id: 'TH' as never })) as {
          rev?: number;
        } | null
      )?.rev;

    beforeEach(async () => {
      jest.restoreAllMocks();
      await Promise.all([
        campaigns.deleteMany({}),
        offers.deleteMany({}),
        locks.deleteMany({}),
        activityModel.deleteMany({}),
      ]);
      await offers.collection.insertOne({
        _id: new Types.ObjectId(OFFER_ID),
        source: 'involve',
        offer_id: 11,
        merchant_id: 22,
        is_global: true,
        countries_iso: ['VN'],
      } as never);
      activity = new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel),
      );
      service = new FlashSaleAdminService(
        adapter(),
        new MongoTransactionAdapter(connection),
        activity,
        {
          assertRegistered: async (market: string) =>
            market.trim().toUpperCase(),
        } as unknown as CountriesService,
        { invalidate: () => undefined } as never,
      );
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('a failed campaign insert commits nothing after the provision, including the activity row', async () => {
      jest
        .spyOn(campaigns, 'create')
        .mockRejectedValue(new Error('insert failed'));
      const append = jest.spyOn(activity, 'appendRequiredInTx');
      await expect(
        service.create(dto('Create fails'), ACTOR, HQ_ACCESS, NOW),
      ).rejects.toThrow('insert failed');
      expect(append).not.toHaveBeenCalled();
      expect(await titles()).toEqual([]);
      expect(await activityCount()).toBe(0);
      // Provision runs outside the transaction, so the empty lock remains.
      expect(await lockRev()).toBe(0);
    });

    it('a failed activity write on create rolls the campaign and the lock bump back', async () => {
      const real = activity.appendRequiredInTx.bind(activity);
      jest
        .spyOn(activity, 'appendRequiredInTx')
        .mockImplementation(async (row, tx) => {
          await real(row, tx);
          throw new Error('activity failed');
        });
      await expect(
        service.create(dto('Activity fails'), ACTOR, HQ_ACCESS, NOW),
      ).rejects.toThrow('activity failed');
      expect(await titles()).toEqual([]);
      expect(await activityCount()).toBe(0);
      expect(await lockRev()).toBe(0);
    });

    it('a failed campaign replace leaves the stored title and writes no activity', async () => {
      const created = await service.create(dto('Keep'), ACTOR, HQ_ACCESS, NOW);
      const before = await activityCount();
      const rev = await lockRev();
      jest.spyOn(campaigns, 'findOneAndUpdate').mockImplementation(() => {
        const query = {
          lean: () => query,
          exec: async () => {
            throw new Error('replace failed');
          },
        };
        return query as never;
      });
      const append = jest.spyOn(activity, 'appendRequiredInTx');
      await expect(
        service.update(created.id, dto('Changed'), ACTOR, HQ_ACCESS, NOW),
      ).rejects.toThrow('replace failed');
      expect(append).not.toHaveBeenCalled();
      expect(await titles()).toEqual(['Keep']);
      expect(await activityCount()).toBe(before);
      expect(await lockRev()).toBe(rev);
    });

    it('a failed activity write on update rolls the title back', async () => {
      const created = await service.create(dto('Keep'), ACTOR, HQ_ACCESS, NOW);
      const before = await activityCount();
      const real = activity.appendRequiredInTx.bind(activity);
      jest
        .spyOn(activity, 'appendRequiredInTx')
        .mockImplementation(async (row, tx) => {
          await real(row, tx);
          throw new Error('activity failed');
        });
      await expect(
        service.update(created.id, dto('Changed'), ACTOR, HQ_ACCESS, NOW),
      ).rejects.toThrow('activity failed');
      expect(await titles()).toEqual(['Keep']);
      expect(await activityCount()).toBe(before);
    });

    it('a failed delete leaves the campaign and writes no activity', async () => {
      const created = await service.create(dto('Keep'), ACTOR, HQ_ACCESS, NOW);
      const before = await activityCount();
      jest.spyOn(campaigns, 'deleteOne').mockImplementation(() => {
        const query = {
          exec: async () => {
            throw new Error('delete failed');
          },
        };
        return query as never;
      });
      const append = jest.spyOn(activity, 'appendRequiredInTx');
      await expect(
        service.remove(created.id, ACTOR, HQ_ACCESS),
      ).rejects.toThrow('delete failed');
      expect(append).not.toHaveBeenCalled();
      expect(await titles()).toEqual(['Keep']);
      expect(await activityCount()).toBe(before);
    });

    it('a failed activity write on delete rolls the delete back', async () => {
      const created = await service.create(dto('Keep'), ACTOR, HQ_ACCESS, NOW);
      const before = await activityCount();
      const real = activity.appendRequiredInTx.bind(activity);
      jest
        .spyOn(activity, 'appendRequiredInTx')
        .mockImplementation(async (row, tx) => {
          await real(row, tx);
          throw new Error('activity failed');
        });
      await expect(
        service.remove(created.id, ACTOR, HQ_ACCESS),
      ).rejects.toThrow('activity failed');
      expect(await titles()).toEqual(['Keep']);
      expect(await activityCount()).toBe(before);
    });
  });

  describe('old session path and the port on the same rows', () => {
    const NOW = new Date('2026-11-15T05:00:00.000Z');
    const ID = '64f0000000000000000000ab';

    beforeEach(async () => {
      await campaigns.deleteMany({});
    });

    const seed = (extra: Record<string, unknown> = {}) =>
      campaigns.collection.insertOne({
        _id: new Types.ObjectId(ID),
        market: 'TH',
        title: 'Legacy',
        subtitle: null,
        starts_at: new Date(NOW.getTime() - 3_600_000),
        ends_at: new Date(NOW.getTime() + 3_600_000),
        enabled: true,
        items: [],
        created_by: 'a',
        updated_by: 'a',
        ...extra,
      } as never);

    it('found, missing, a legacy row with no __v, a bad id and a store failure', async () => {
      await seed();
      const port = adapter();
      const transactions = new MongoTransactionAdapter(connection);
      const throughPort = await transactions.run((tx) =>
        port.findCampaignById(ID, tx),
      );
      const throughModel = await campaigns.findById(ID).lean().exec();
      expect(throughPort?.title).toBe('Legacy');
      expect(throughPort?._id).toBe(ID);
      expect(throughModel).toMatchObject({ title: 'Legacy' });
      expect(throughPort).not.toHaveProperty('__v');
      expect(throughModel).not.toHaveProperty('__v');
      expect(typeof (throughModel as { _id?: unknown })._id).not.toBe('string');

      const missingPort = await transactions.run((tx) =>
        port.findCampaignById('64f0000000000000000000ff', tx),
      );
      const missingModel = await campaigns
        .findById('64f0000000000000000000ff')
        .lean()
        .exec();
      expect(missingPort).toBeNull();
      expect(missingModel).toBeNull();

      let portBad: unknown;
      let modelBad: unknown;
      try {
        await transactions.run((tx) => port.findCampaignById('not-an-id', tx));
      } catch (error) {
        portBad = error;
      }
      try {
        await campaigns.findById('not-an-id').lean().exec();
      } catch (error) {
        modelBad = error;
      }
      // The service rejects a non-hex id before it reaches the port
      // (`requireCampaignId`). At the port itself, `new ObjectId` throws
      // BSONError; the old `findById` throws CastError. Both reject.
      expect((portBad as Error).name).toBe('BSONError');
      expect((modelBad as Error).name).toBe('CastError');

      let portDown: unknown;
      let modelDown: unknown;
      try {
        await new MongoFlashSaleAdapter(
          brokenCampaigns,
          coupons,
          offers,
          brands,
          locks,
        ).findCurrentCampaign('TH', NOW);
      } catch (error) {
        portDown = error;
      }
      try {
        await brokenCampaigns.findOne({ market: 'TH' }).lean().exec();
      } catch (error) {
        modelDown = error;
      }
      expect((portDown as Error).name).toBe((modelDown as Error).name);
      expect(portDown).not.toBeInstanceOf(DuplicateKeyError);
    });
  });
});
