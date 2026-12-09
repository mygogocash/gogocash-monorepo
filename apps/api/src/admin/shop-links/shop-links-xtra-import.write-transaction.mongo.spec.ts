import { ConflictException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { ShopLink, ShopLinkSchema } from './schemas/shop-link.schema';
import { SHOP_LINK_REQUIRED_INDEXES } from './shop-link-index.migration';
import { ShopLinksXtraImportService } from './shop-links-xtra-import.service';
import { MongoShopLinksAdapter } from './shop-links.mongo.adapter';

/**
 * #6402 Part 30: the Xtra import's one transaction site
 * (`ShopLinksXtraImportService.apply`, on `TransactionPort.run`) on a real
 * replica set (`npm run test:mongo -w gogocash-api`; skipped without one).
 * The plan's writes and the import's activity event commit together or not
 * at all: when the event is refused after the writes landed in the run, the
 * shop links are exactly as before and no event exists. A `collMod`
 * validator refuses the event, because the test replica set takes no fail
 * points. Each test fences the import's bulk write: a third send throws, so
 * a run that loops after a swallowed failure fails in seconds, and the test
 * asserts how many sends there were. The stale-plan, edited-link and
 * added-shop guards still answer their 409, with nothing of the import
 * written, and two applies of one preview at once import it once.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = { id: 'admin-tx', label: 'tx@example.invalid' };
const ACTIVITY = 'admin_activity_events';
const STAMP = new Date('2026-11-01T00:00:00.000Z');
const SHOPEE_TH = new Types.ObjectId('6402300000000000000000b1');
const EXISTING_BETA = new Types.ObjectId('6402300000000000000000a2');
const ADMIN_SHOP = new Types.ObjectId('6402300000000000000000a9');
const CHANGED_DURING_IMPORT =
  'A shop changed while the import was running, so nothing was imported. Preview again.';
/**
 * Rounds of the two-apply race per injected delay. One by default; the
 * pre-push check runs it with SHOP_LINKS_RACE_ROUNDS=40.
 */
const RACE_ROUNDS = Number(process.env.SHOP_LINKS_RACE_ROUNDS ?? 1);

function feedRow(n: number, slug: string, cashbackRate: number) {
  return {
    _id: new Types.ObjectId(
      `64023000000000000000${String(n).padStart(4, '0')}`,
    ),
    source: INVOLVE_SHOP_SOURCE,
    marketplace: INVOLVE_SHOP_MARKETPLACE,
    active: true,
    country: 'TH',
    shopId: n,
    shopName: `Shop ${slug}`,
    shopLink: `https://shopee.co.th/${slug}`,
    shopImage: `https://cf.shopee.co.th/file/${slug}`,
    cashbackRate,
    periodStart: new Date('2026-07-01T00:00:00Z'),
    periodEnd: new Date('2099-12-31T00:00:00Z'),
    offerId: SHOPEE_TH,
  };
}

describeLocalMongo(
  'ShopLinksXtraImportService.apply in one transaction on a real MongoDB (#6402 Part 30)',
  () => {
    jest.setTimeout(120_000);
    const database = `shop_links_tx_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let shops: Model<ShopLink>;
    let offers: Model<Offer>;
    let conversions: Model<Conversion>;
    let feed: Model<InvolveShop>;
    let activity: Model<AdminActivityEvent>;

    const serviceOn = () =>
      new ShopLinksXtraImportService(
        new MongoShopLinksAdapter(shops, offers, conversions, feed),
        new AdminActivityService(new MongoAdminActivityAdapter(activity)),
        new MongoTransactionAdapter(connection),
      );
    const storedShops = async () =>
      shops.collection.find().sort({ _id: 1 }).toArray();
    const apply = (service: ShopLinksXtraImportService, plan_hash: string) =>
      service.apply(
        { country: 'TH', plan_hash, confirm: true },
        HQ_ACCESS,
        ACTOR,
      );

    /** Fences the import's bulk write: counts its sends, and throws on the third. */
    const fenceBulkWrites = (
      before?: () => Promise<void>,
    ): { sends: () => number; restore: () => void } => {
      let sends = 0;
      const original = shops.bulkWrite.bind(shops);
      const spy = jest
        .spyOn(shops, 'bulkWrite')
        .mockImplementation(async (...args: unknown[]) => {
          sends += 1;
          if (sends >= 3) {
            throw new Error('the import sent its writes a third time');
          }
          if (before) await before();
          return (original as (...a: unknown[]) => Promise<never>)(...args);
        });
      return { sends: () => sends, restore: () => spy.mockRestore() };
    };

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      shops = connection.model(ShopLink.name, ShopLinkSchema);
      offers = connection.model(Offer.name, OfferSchema);
      conversions = connection.model(Conversion.name, ConversionSchema);
      feed = connection.model(InvolveShop.name, InvolveShopSchema);
      activity = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      );
      for (const model of [shops, offers, conversions, feed, activity]) {
        await (model as unknown as Model<unknown>).createCollection();
      }
      // The unique fences `migrate:shop-link-indexes` builds.
      for (const index of SHOP_LINK_REQUIRED_INDEXES) {
        await shops.collection.createIndex(
          { ...index.key },
          {
            name: index.name,
            ...(index.unique ? { unique: true } : {}),
            ...(index.partialFilterExpression
              ? {
                  partialFilterExpression: {
                    ...index.partialFilterExpression,
                  },
                }
              : {}),
          },
        );
      }
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    beforeEach(async () => {
      for (const model of [shops, offers, conversions, feed, activity]) {
        await (model as unknown as Model<unknown>).collection.deleteMany({});
      }
      await offers.collection.insertOne({
        _id: SHOPEE_TH,
        offer_name: 'Shopee TH - CPS',
        source: 'involve',
        countries_iso: ['TH'],
        merchant_domains: ['shopee.co.th'],
      } as never);
      await feed.collection.insertMany([
        feedRow(1, 'alpha', 0.015),
        feedRow(2, 'beta', 0.02),
        feedRow(3, 'gamma', 0.015),
      ] as never[]);
      await shops.collection.insertMany([
        {
          _id: EXISTING_BETA,
          shop_name: 'Shop beta',
          marketplace: 'shopee',
          country: 'TH',
          shop_url: 'https://shopee.co.th/beta',
          shop_key: 'shopee.co.th/beta',
          offer_id: SHOPEE_TH,
          cashback_rate: 1,
          logo_url: 'https://cf.shopee.co.th/file/beta',
          source: 'involve_xtra',
          involve_shop_id: 2,
          xtra_valid_from: new Date('2026-07-01T00:00:00Z'),
          xtra_valid_until: new Date('2099-12-31T00:00:00Z'),
          enabled: true,
          admin_edited_at: null,
          imported_at: STAMP,
          created_by: 'seed-admin',
          updated_by: 'seed-admin',
          createdAt: STAMP,
          updatedAt: STAMP,
        },
        {
          _id: ADMIN_SHOP,
          shop_name: 'Admin shop',
          marketplace: 'shopee',
          country: 'TH',
          shop_url: 'https://shopee.co.th/admin-shop',
          shop_key: 'shopee.co.th/admin-shop',
          offer_id: SHOPEE_TH,
          cashback_rate: 3,
          logo_url: null,
          source: 'admin',
          involve_shop_id: null,
          xtra_valid_from: null,
          xtra_valid_until: null,
          enabled: true,
          admin_edited_at: null,
          imported_at: null,
          created_by: 'seed-admin',
          updated_by: 'seed-admin',
          createdAt: STAMP,
          updatedAt: STAMP,
        },
      ] as never[]);
    });

    it('plans two new shops and one change from the seeded feed (the cases below rely on it)', async () => {
      const preview = await serviceOn().preview({ country: 'TH' }, HQ_ACCESS);
      expect(preview.counts).toEqual({ create: 2, update: 1, skip: 0 });
    });

    it('commits the new shops, the change and the activity event together, in one send of the writes', async () => {
      const service = serviceOn();
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);
      const fence = fenceBulkWrites();
      try {
        await expect(apply(service, plan_hash)).resolves.toMatchObject({
          created: 2,
          updated: 1,
          skipped: 0,
        });
      } finally {
        fence.restore();
      }
      expect(fence.sends()).toBe(1);
      const stored = await storedShops();
      expect(stored.map((row) => row.shop_key).sort()).toEqual(
        [
          'shopee.co.th/admin-shop',
          'shopee.co.th/alpha',
          'shopee.co.th/beta',
          'shopee.co.th/gamma',
        ].sort(),
      );
      expect(
        stored.find((row) => row._id.equals(EXISTING_BETA))?.updated_by,
      ).toBe(ACTOR.id);
      expect(await activity.countDocuments({})).toBe(1);
    });

    it('rolls the import back when its activity event is refused after the writes: no shop added or changed, no event', async () => {
      const service = serviceOn();
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);
      const before = await storedShops();
      await connection.db!.command({
        collMod: ACTIVITY,
        validator: { action: { $ne: 'shop_link.xtra_imported' } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      const fence = fenceBulkWrites();
      let failure: unknown;
      try {
        failure = await apply(service, plan_hash).then(
          () => 'imported',
          (error: unknown) => error,
        );
      } finally {
        fence.restore();
        await connection.db!.command({
          collMod: ACTIVITY,
          validator: {},
          validationLevel: 'off',
        });
      }
      expect(failure).toMatchObject({ code: 121 });
      expect(fence.sends()).toBe(1);
      expect(await storedShops()).toEqual(before);
      expect(await activity.countDocuments({})).toBe(0);
    });

    it('refuses a stale preview with 409 before any write', async () => {
      const service = serviceOn();
      const before = await storedShops();
      const fence = fenceBulkWrites();
      try {
        await expect(apply(service, '0'.repeat(64))).rejects.toThrow(
          'The Xtra shops or the shop list changed since the preview. Preview again before importing.',
        );
      } finally {
        fence.restore();
      }
      expect(fence.sends()).toBe(0);
      expect(await storedShops()).toEqual(before);
      expect(await activity.countDocuments({})).toBe(0);
    });

    it('stops with 409, and imports nothing, when an admin edits a planned link during the import', async () => {
      const service = serviceOn();
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);
      const edited = STAMP;
      const fence = fenceBulkWrites(async () => {
        await shops.collection.updateOne(
          { _id: EXISTING_BETA },
          { $set: { admin_edited_at: edited } },
        );
      });
      let failure: unknown;
      try {
        failure = await apply(service, plan_hash).then(
          () => 'imported',
          (error: unknown) => error,
        );
      } finally {
        fence.restore();
      }
      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as Error).message).toBe(CHANGED_DURING_IMPORT);
      expect(fence.sends()).toBe(1);
      const stored = await storedShops();
      expect(stored).toHaveLength(2);
      expect(stored.find((row) => row._id.equals(EXISTING_BETA))).toMatchObject(
        { cashback_rate: 1, updated_by: 'seed-admin', admin_edited_at: edited },
      );
      expect(await activity.countDocuments({})).toBe(0);
    });

    it('stops with 409, and imports nothing, when another shop takes a planned link during the import', async () => {
      const service = serviceOn();
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);
      const rival = {
        _id: new Types.ObjectId('6402300000000000000000a7'),
        shop_name: 'Rival',
        marketplace: 'shopee',
        country: 'TH',
        shop_url: 'https://shopee.co.th/gamma',
        shop_key: 'shopee.co.th/gamma',
        offer_id: SHOPEE_TH,
        cashback_rate: 2,
        source: 'admin',
        enabled: false,
      };
      let added = false;
      const fence = fenceBulkWrites(async () => {
        if (added) return;
        added = true;
        await shops.collection.insertOne(rival as never);
      });
      let failure: unknown;
      try {
        failure = await apply(service, plan_hash).then(
          () => 'imported',
          (error: unknown) => error,
        );
      } finally {
        fence.restore();
      }
      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as Error).message).toBe(CHANGED_DURING_IMPORT);
      // The rival's insert can make the first send a write conflict, which
      // the driver runs again: then the second send meets the duplicate.
      expect(fence.sends()).toBeGreaterThanOrEqual(1);
      expect(fence.sends()).toBeLessThanOrEqual(2);
      const stored = await storedShops();
      expect(stored.map((row) => row.shop_key).sort()).toEqual(
        [
          'shopee.co.th/admin-shop',
          'shopee.co.th/beta',
          'shopee.co.th/gamma',
        ].sort(),
      );
      expect(
        stored.find((row) => row._id.equals(EXISTING_BETA))?.updated_by,
      ).toBe('seed-admin');
      expect(await activity.countDocuments({})).toBe(0);
    });

    describe.each([0, 2, 5])(
      'two applies of one preview at once (%i ms after both reach the write)',
      (delayMs) => {
        it.each(Array.from({ length: RACE_ROUNDS }, (_, round) => round + 1))(
          'round %i: one imports, the other answers 409, every shop stored once, one event',
          async () => {
            const first = serviceOn();
            const second = serviceOn();
            const { plan_hash } = await first.preview(
              { country: 'TH' },
              HQ_ACCESS,
            );
            // Hold each apply's first send until both reach it: both runs
            // are then inside their transactions when they write.
            let arrived = 0;
            let release!: () => void;
            const bothArrived = new Promise<void>((resolve) => {
              release = resolve;
            });
            const original = shops.bulkWrite.bind(shops);
            const spy = jest
              .spyOn(shops, 'bulkWrite')
              .mockImplementation(async (...args: unknown[]) => {
                arrived += 1;
                // The loser's run meets a write conflict and runs again until
                // the winner commits; a run that never stops is cut here.
                if (arrived > 200) {
                  throw new Error('the two applies kept sending their writes');
                }
                if (arrived <= 2) {
                  if (arrived === 2) release();
                  await bothArrived;
                  if (delayMs) {
                    await new Promise((resolve) =>
                      setTimeout(resolve, delayMs),
                    );
                  }
                }
                return (original as (...a: unknown[]) => Promise<never>)(
                  ...args,
                );
              });
            let results: PromiseSettledResult<unknown>[];
            try {
              results = await Promise.allSettled([
                apply(first, plan_hash),
                apply(second, plan_hash),
              ]);
            } finally {
              spy.mockRestore();
            }
            const imported = results.filter(
              (result) => result.status === 'fulfilled',
            );
            const refused = results.filter(
              (result): result is PromiseRejectedResult =>
                result.status === 'rejected',
            );
            expect(imported).toHaveLength(1);
            expect(refused).toHaveLength(1);
            expect(refused[0].reason).toBeInstanceOf(ConflictException);
            expect((refused[0].reason as Error).message).toBe(
              CHANGED_DURING_IMPORT,
            );
            const keys = (await storedShops()).map((row) => row.shop_key);
            expect(keys.sort()).toEqual(
              [
                'shopee.co.th/admin-shop',
                'shopee.co.th/alpha',
                'shopee.co.th/beta',
                'shopee.co.th/gamma',
              ].sort(),
            );
            expect(await activity.countDocuments({})).toBe(1);
          },
        );
      },
    );
  },
);
