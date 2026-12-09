import 'reflect-metadata';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { Category } from 'src/offer/schemas/category.schema';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';
import {
  MongoUserReadAdapter,
  USER_READ_PORT_PROVIDER,
} from 'src/user/user-read.mongo.adapter';
import { UserReadPort } from 'src/user/user-read.port';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { INVOLVE_CLICK_WRITE_PORT_PROVIDER } from './involve-click-write.mongo.adapter';
import {
  INVOLVE_READ_PORT_PROVIDER,
  MongoInvolveReadAdapter,
} from './involve-read.mongo.adapter';
import { InvolveReadPort } from './involve-read.port';
import { INVOLVE_STORAGE_INDEX_PORT_PROVIDER } from './involve-storage-index.mongo.adapter';
import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';
import { Deeplink } from './schemas/deeplink.schema';
import { AFFILIATE_CATALOGUE_PORT_PROVIDER } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { INVOLVE_MINT_RESERVATION_PORT_PROVIDER } from './involve-mint-reservation.mongo.adapter';
import { INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER } from './involve-catalogue-sync.mongo.adapter';
import { INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER } from './involve-tracking-liveness.mongo.adapter';
import { InvolveTrackingLivenessRun } from './schemas/involve-tracking-liveness-run.schema';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Brand } from 'src/brand/schemas/brand.schema';

/**
 * #6465 Parts 4, 5a and 5b: InvolveModule provides the read port and imports
 * the User data module, and InvolveService injects both, non-optionally. The
 * read adapter injects five models (the offers, the conversions, the fee
 * rates, from Part 5a the Xtra shops and from Part 5b the links). CI boots no
 * Nest app against a database, so the wiring is pinned here, with one
 * distinct stub per model: a token crossed with another fails the test named
 * for the model.
 */
describe('InvolveReadPort and UserReadPort wiring (#6465 Parts 4, 5a and 5b)', () => {
  const metadata = (key: string, target: object = InvolveModule): unknown[] =>
    (Reflect.getMetadata(key, target) as unknown[] | undefined) ?? [];

  it('lists the read port provider in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      INVOLVE_READ_PORT_PROVIDER,
    );
    expect(INVOLVE_READ_PORT_PROVIDER).toEqual(
      expect.objectContaining({
        provide: InvolveReadPort,
        useFactory: expect.any(Function),
      }),
    );
  });

  it('imports the User data module, which exports the User read port', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(UserDataModule);
    expect(metadata(MODULE_METADATA.EXPORTS, UserDataModule)).toContain(
      UserReadPort,
    );
  });

  it('registers the five models the read adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(Conversion.name));
    expect(tokens).toContain(getModelToken(FeeRate.name));
    expect(tokens).toContain(getModelToken(InvolveShop.name));
    expect(tokens).toContain(getModelToken(Deeplink.name));
  });

  describe('InvolveService resolved with the real adapters over one stub per model', () => {
    const stubs = () => {
      const user = { _id: new Types.ObjectId() };
      // An offer row for the reads that pass a projection (the Xtra offer), and
      // none for the legacy read, which selects through `select`.
      const offerRow = { _id: new Types.ObjectId(), merchant_id: 77 };
      return {
        user,
        offers: {
          find: jest.fn(() => ({
            select: () => ({ exec: async () => [{ categories: 'Fashion' }] }),
          })),
          aggregate: jest.fn(async () => [{ _id: 1, count: 2 }]),
          // The cashback guard's reads: no programme is flagged.
          exists: jest.fn(async () => null),
          distinct: jest.fn(async () => []),
          findOne: jest.fn((_filter: unknown, projection?: unknown) => {
            const row = projection === undefined ? null : offerRow;
            return {
              select: () => ({ lean: async () => null }),
              lean: async () => row,
            };
          }),
        },
        shops: {
          findOne: jest.fn(() => ({
            lean: async () => ({
              trackingLink: 'https://invol.co/xtra/shop-909?offer_id=4242',
              shopName: 'Mall Shop',
            }),
          })),
        },
        deeplinks: {
          updateOne: jest.fn(async () => ({})),
          // A member's links, read as documents: none is stored.
          findOne: jest.fn(async () => null),
        },
        users: { exists: jest.fn(async () => ({ _id: user._id })) },
        conversions: {
          aggregate: jest.fn(() => ({ exec: async () => [] })),
        },
        feeRates: {
          findOne: jest.fn(() => ({
            exec: async () => ({ system: 30, max_cap: 1000 }),
          })),
        },
      };
    };

    async function resolve(model: ReturnType<typeof stubs>) {
      return Test.createTestingModule({
        providers: [
          InvolveService,
          // #6398 Part 7a: InvolveService takes the catalogue port.
          AFFILIATE_CATALOGUE_PORT_PROVIDER,
          // #6465 Part 8: InvolveService takes the mint reservation port.
          INVOLVE_MINT_RESERVATION_PORT_PROVIDER,
          INVOLVE_CATALOGUE_SYNC_PORT_PROVIDER,
          // #6465 Part 11: and the tracking-hop writes.
          INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER,
          {
            provide: getModelToken(InvolveTrackingLivenessRun.name),
            useValue: {},
          },
          INVOLVE_STORAGE_INDEX_PORT_PROVIDER,
          INVOLVE_READ_PORT_PROVIDER,
          INVOLVE_CLICK_WRITE_PORT_PROVIDER,
          USER_READ_PORT_PROVIDER,
          { provide: CACHE_MANAGER, useValue: {} },
          { provide: getModelToken(Offer.name), useValue: model.offers },
          { provide: getModelToken(Brand.name), useValue: {} },
          { provide: getModelToken(PartnerFeedBaseline.name), useValue: {} },
          { provide: getModelToken(User.name), useValue: model.users },
          {
            provide: getModelToken(Conversion.name),
            useValue: model.conversions,
          },
          { provide: getModelToken(FeeRate.name), useValue: model.feeRates },
          // A distinct stub for every other model, so a token crossed with
          // one of the five above fails a test by name.
          {
            provide: getModelToken(Deeplink.name),
            useValue: model.deeplinks,
          },
          {
            provide: getModelToken(Category.name),
            useValue: { who: 'category' },
          },
          {
            provide: getModelToken(InvolveShop.name),
            useValue: model.shops,
          },
          { provide: CategoryIntegrityService, useValue: {} },
        ],
      }).compile();
    }

    /** How many times each model call was made, for every call a read can make. */
    const counts = (model: ReturnType<typeof stubs>) => ({
      'offers.find': model.offers.find.mock.calls.length,
      'offers.aggregate': model.offers.aggregate.mock.calls.length,
      'offers.findOne': model.offers.findOne.mock.calls.length,
      'offers.exists': model.offers.exists.mock.calls.length,
      'offers.distinct': model.offers.distinct.mock.calls.length,
      'shops.findOne': model.shops.findOne.mock.calls.length,
      'deeplinks.updateOne': model.deeplinks.updateOne.mock.calls.length,
      'deeplinks.findOne': model.deeplinks.findOne.mock.calls.length,
      'users.exists': model.users.exists.mock.calls.length,
      'conversions.aggregate': model.conversions.aggregate.mock.calls.length,
      'feeRates.findOne': model.feeRates.findOne.mock.calls.length,
    });
    const none = {
      'offers.find': 0,
      'offers.aggregate': 0,
      'offers.findOne': 0,
      'offers.exists': 0,
      'offers.distinct': 0,
      'shops.findOne': 0,
      'deeplinks.updateOne': 0,
      'deeplinks.findOne': 0,
      'users.exists': 0,
      'conversions.aggregate': 0,
      'feeRates.findOne': 0,
    };

    it('resolves the service, and each port to its Mongo adapter, without a database', async () => {
      const moduleRef = await resolve(stubs());
      try {
        expect(moduleRef.get(InvolveReadPort)).toBeInstanceOf(
          MongoInvolveReadAdapter,
        );
        expect(moduleRef.get(UserReadPort)).toBeInstanceOf(
          MongoUserReadAdapter,
        );
        expect(moduleRef.get(InvolveService)).toBeInstanceOf(InvolveService);
      } finally {
        await moduleRef.close();
      }
    });

    it('reads the category list on the Offer model and on no other', async () => {
      const model = stubs();
      const moduleRef = await resolve(model);
      try {
        await moduleRef.get(InvolveService).getCategoryList();

        expect(counts(model)).toEqual({ ...none, 'offers.find': 1 });
      } finally {
        await moduleRef.close();
      }
    });

    it('runs the duplicate check on the Offer model and on no other', async () => {
      const model = stubs();
      const moduleRef = await resolve(model);
      try {
        await moduleRef.get(InvolveService).checkOfferDuplicate();

        expect(counts(model)).toEqual({ ...none, 'offers.aggregate': 1 });
      } finally {
        await moduleRef.close();
      }
    });

    it('checks the member on the User model, the fee on the FeeRate model and the orders on the Conversion model, and reads no offer directly', async () => {
      const model = stubs();
      const moduleRef = await resolve(model);
      try {
        await moduleRef
          .get(InvolveService)
          .getConversationAllPage(
            { page: 1 } as never,
            model.user._id.toString(),
          );

        expect(counts(model)).toEqual({
          ...none,
          'users.exists': 1,
          'feeRates.findOne': 1,
          'conversions.aggregate': 1,
        });
        expect(model.users.exists).toHaveBeenCalledWith({
          _id: model.user._id,
        });
      } finally {
        await moduleRef.close();
      }
    });

    it('reads the legacy mint offer on the Offer model and on no other', async () => {
      const model = stubs();
      const moduleRef = await resolve(model);
      try {
        await expect(
          moduleRef.get(InvolveService).checkLegacyMintDestination({
            offer_id: 5031,
            merchant_id: 103877,
            deeplink: '',
          } as never),
        ).rejects.toMatchObject({
          response: { code: 'OFFER_NOT_AVAILABLE' },
        });

        expect(counts(model)).toEqual({ ...none, 'offers.findOne': 1 });
      } finally {
        await moduleRef.close();
      }
    });

    it('reads the Xtra offer on the Offer model, the Xtra shop on the InvolveShop model, and writes the click on the Deeplink model', async () => {
      const model = stubs();
      const moduleRef = await resolve(model);
      try {
        await moduleRef
          .get(InvolveService)
          .registerXtraClick(model.user._id.toString(), 4242, 909);

        expect(counts(model)).toEqual({
          ...none,
          'offers.findOne': 1,
          'shops.findOne': 1,
          'deeplinks.updateOne': 1,
        });
      } finally {
        await moduleRef.close();
      }
    });

    it('reads the cashback guard on the Offer model and the cached exact link on the Deeplink model, and on no other', async () => {
      const model = stubs();
      const moduleRef = await resolve(model);
      try {
        await expect(
          moduleRef
            .get(InvolveService)
            .readCachedAffiliateForUser(
              { offer_id: 4242, merchant_id: 909, deeplink: '' } as never,
              model.user._id.toString(),
            ),
        ).resolves.toBeNull();

        expect(counts(model)).toEqual({
          ...none,
          'offers.exists': 1,
          'offers.distinct': 1,
          'deeplinks.findOne': 1,
        });
      } finally {
        await moduleRef.close();
      }
    });

    it('reads the exact and the legacy general link on the Deeplink model, after the cashback guard on the Offer model', async () => {
      const model = stubs();
      const moduleRef = await resolve(model);
      try {
        await expect(
          moduleRef
            .get(InvolveService)
            .readCachedDestinationForUser(
              { offer_id: 4242, merchant_id: 909, deeplink: '' } as never,
              model.user._id.toString(),
            ),
        ).resolves.toBeNull();

        expect(counts(model)).toEqual({
          ...none,
          'offers.exists': 1,
          'offers.distinct': 1,
          'deeplinks.findOne': 2,
        });
      } finally {
        await moduleRef.close();
      }
    });

    it('checks the member of create-affiliate on the User model, and never asks it findOne', async () => {
      const model = stubs();
      const moduleRef = await resolve(model);
      try {
        // The mint after the check meets stubs that hold no mint state, and
        // stops there. Only the member check is read.
        await moduleRef
          .get(InvolveService)
          .createAffiliate(
            { offer_id: 1, merchant_id: 2, deeplink: '' } as never,
            model.user._id.toString(),
          )
          .catch(() => undefined);

        expect(model.users.exists).toHaveBeenCalledTimes(1);
        expect(model.users.exists).toHaveBeenCalledWith({
          _id: model.user._id,
        });
        expect('findOne' in model.users).toBe(false);
      } finally {
        await moduleRef.close();
      }
    });
  });
});
