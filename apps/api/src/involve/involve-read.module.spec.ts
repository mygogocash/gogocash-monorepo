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

import {
  INVOLVE_READ_PORT_PROVIDER,
  MongoInvolveReadAdapter,
} from './involve-read.mongo.adapter';
import { InvolveReadPort } from './involve-read.port';
import { INVOLVE_STORAGE_INDEX_PORT_PROVIDER } from './involve-storage-index.mongo.adapter';
import { InvolveModule } from './involve.module';
import { InvolveService } from './involve.service';
import { Deeplink } from './schemas/deeplink.schema';

/**
 * #6465 Part 4: InvolveModule provides the read port and imports the User
 * data module, and InvolveService injects both, non-optionally. CI boots no
 * Nest app against a database, so the wiring is pinned here.
 */
describe('InvolveReadPort and UserReadPort wiring (#6465 Part 4)', () => {
  const metadata = (key: string, target: object = InvolveModule): unknown[] =>
    (Reflect.getMetadata(key, target) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the read port provider in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      INVOLVE_READ_PORT_PROVIDER,
    );
    expect(INVOLVE_READ_PORT_PROVIDER).toEqual({
      provide: InvolveReadPort,
      useClass: MongoInvolveReadAdapter,
    });
  });

  it('imports the User data module, which exports the User read port', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(UserDataModule);
    expect(metadata(MODULE_METADATA.EXPORTS, UserDataModule)).toContain(
      UserReadPort,
    );
  });

  it('registers the three models the read adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(Conversion.name));
    expect(tokens).toContain(getModelToken(FeeRate.name));
  });

  describe('InvolveService resolved with the real adapters over one stub per model', () => {
    const stubs = () => {
      const user = { _id: new Types.ObjectId() };
      return {
        user,
        offers: {
          find: jest.fn(() => ({
            select: () => ({ exec: async () => [{ categories: 'Fashion' }] }),
          })),
          aggregate: jest.fn(async () => [{ _id: 1, count: 2 }]),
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
          INVOLVE_STORAGE_INDEX_PORT_PROVIDER,
          INVOLVE_READ_PORT_PROVIDER,
          USER_READ_PORT_PROVIDER,
          { provide: CACHE_MANAGER, useValue: {} },
          { provide: getModelToken(Offer.name), useValue: model.offers },
          { provide: getModelToken(User.name), useValue: model.users },
          {
            provide: getModelToken(Conversion.name),
            useValue: model.conversions,
          },
          { provide: getModelToken(FeeRate.name), useValue: model.feeRates },
          // A distinct stub for every other model, so a token crossed with
          // one of the four above fails a test by name.
          { provide: getModelToken(Deeplink.name), useValue: { who: 'link' } },
          {
            provide: getModelToken(Category.name),
            useValue: { who: 'category' },
          },
          {
            provide: getModelToken(InvolveShop.name),
            useValue: { who: 'shop' },
          },
          { provide: CategoryIntegrityService, useValue: {} },
        ],
      }).compile();
    }

    /** How many times each model call was made, for every call a read can make. */
    const counts = (model: ReturnType<typeof stubs>) => ({
      'offers.find': model.offers.find.mock.calls.length,
      'offers.aggregate': model.offers.aggregate.mock.calls.length,
      'users.exists': model.users.exists.mock.calls.length,
      'conversions.aggregate': model.conversions.aggregate.mock.calls.length,
      'feeRates.findOne': model.feeRates.findOne.mock.calls.length,
    });
    const none = {
      'offers.find': 0,
      'offers.aggregate': 0,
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
  });
});
