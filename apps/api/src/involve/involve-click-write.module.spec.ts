import 'reflect-metadata';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { User } from 'src/user/schemas/user.schema';
import { USER_READ_PORT_PROVIDER } from 'src/user/user-read.mongo.adapter';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  INVOLVE_CLICK_WRITE_PORT_PROVIDER,
  MongoInvolveClickWriteAdapter,
} from './involve-click-write.mongo.adapter';
import { InvolveClickWritePort } from './involve-click-write.port';
import { INVOLVE_READ_PORT_PROVIDER } from './involve-read.mongo.adapter';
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
 * #6465 Part 6: InvolveModule provides the click write port, and
 * InvolveService injects it non-optionally. The adapter injects three models
 * (the offers, the links and the users). CI boots no Nest app against a
 * database, so the wiring is pinned here, with one distinct stub per model:
 * a token crossed with another fails the test named for the model.
 */
describe('InvolveClickWritePort wiring (#6465 Part 6)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, InvolveModule) as unknown[] | undefined) ?? [];

  it('lists the click write port provider in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      INVOLVE_CLICK_WRITE_PORT_PROVIDER,
    );
    expect(INVOLVE_CLICK_WRITE_PORT_PROVIDER).toEqual(
      expect.objectContaining({
        provide: InvolveClickWritePort,
        useFactory: expect.any(Function),
      }),
    );
  });

  it('registers the three models the click write adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(Deeplink.name));
    expect(tokens).toContain(getModelToken(User.name));
  });

  /** One stub per model: each answers only the calls its own writes make. */
  const stubs = () => {
    const receipts = { insertOne: jest.fn(async () => ({})) };
    return {
      receipts,
      offers: {
        findOneAndUpdate: jest.fn(() => ({ lean: async () => null })),
        updateOne: jest.fn(async () => ({ matchedCount: 0 })),
      },
      deeplinks: {
        create: jest.fn(async () => ({ _id: 'link' })),
        updateOne: jest.fn(async () => ({ matchedCount: 0 })),
        findOneAndUpdate: jest.fn(async () => null),
        db: { collection: jest.fn(() => receipts) },
      },
      users: { findOne: jest.fn(async () => null) },
    };
  };

  const providers = (model: ReturnType<typeof stubs>) => [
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
    USER_READ_PORT_PROVIDER,
    { provide: CACHE_MANAGER, useValue: {} },
    { provide: getModelToken(Offer.name), useValue: model.offers },
    { provide: getModelToken(Brand.name), useValue: {} },
    { provide: getModelToken(PartnerFeedBaseline.name), useValue: {} },
    { provide: getModelToken(Deeplink.name), useValue: model.deeplinks },
    { provide: getModelToken(User.name), useValue: model.users },
    // A distinct stub for every other model, so a token crossed with one of
    // the three above fails a test by name.
    { provide: getModelToken(Category.name), useValue: { who: 'category' } },
    {
      provide: getModelToken(Conversion.name),
      useValue: { who: 'conversion' },
    },
    { provide: getModelToken(FeeRate.name), useValue: { who: 'rate' } },
    { provide: getModelToken(InvolveShop.name), useValue: { who: 'shop' } },
    { provide: CategoryIntegrityService, useValue: {} },
  ];

  const resolve = (model: ReturnType<typeof stubs>) =>
    Test.createTestingModule({
      providers: [...providers(model), INVOLVE_CLICK_WRITE_PORT_PROVIDER],
    }).compile();

  /** How many times each model call was made. */
  const counts = (model: ReturnType<typeof stubs>) => ({
    'offers.findOneAndUpdate': model.offers.findOneAndUpdate.mock.calls.length,
    'offers.updateOne': model.offers.updateOne.mock.calls.length,
    'deeplinks.create': model.deeplinks.create.mock.calls.length,
    'deeplinks.updateOne': model.deeplinks.updateOne.mock.calls.length,
    'deeplinks.findOneAndUpdate':
      model.deeplinks.findOneAndUpdate.mock.calls.length,
    'deeplinks.db.collection': model.deeplinks.db.collection.mock.calls.length,
    'receipts.insertOne': model.receipts.insertOne.mock.calls.length,
    'users.findOne': model.users.findOne.mock.calls.length,
  });
  const none = {
    'offers.findOneAndUpdate': 0,
    'offers.updateOne': 0,
    'deeplinks.create': 0,
    'deeplinks.updateOne': 0,
    'deeplinks.findOneAndUpdate': 0,
    'deeplinks.db.collection': 0,
    'receipts.insertOne': 0,
    'users.findOne': 0,
  };

  const MEMBER = '0fa100000000000000000001';
  const CARD = '0fb100000000000000000001';
  const NOW = new Date('2026-11-19T05:00:00.000Z');
  const READ = {
    source: 'involve',
    userId: MEMBER,
    offerId: 7001,
    merchantId: 8001,
    destinationHash: 'a'.repeat(64),
  };
  const HIDE = {
    now: NOW,
    actor: { type: 'system' as const, id: 'circuit', label: 'Circuit' },
  };

  it('resolves the service, and the port to its Mongo adapter, without a database', async () => {
    const moduleRef = await resolve(stubs());
    try {
      expect(moduleRef.get(InvolveClickWritePort)).toBeInstanceOf(
        MongoInvolveClickWriteAdapter,
      );
      expect(moduleRef.get(InvolveService)).toBeInstanceOf(InvolveService);
    } finally {
      await moduleRef.close();
    }
  });

  it('cannot resolve the service without the click write port: it is not optional', async () => {
    await expect(
      Test.createTestingModule({ providers: providers(stubs()) }).compile(),
    ).rejects.toThrow(/InvolveClickWritePort/);
  });

  it('reads the affiliate-AI member on the User model and on no other', async () => {
    const model = stubs();
    const moduleRef = await resolve(model);
    try {
      await moduleRef
        .get(InvolveClickWritePort)
        .findMemberIdByEmail('member@example.test');

      expect(counts(model)).toEqual({ ...none, 'users.findOne': 1 });
    } finally {
      await moduleRef.close();
    }
  });

  it('writes a link, its taps and the Xtra click on the Deeplink model and on no other', async () => {
    const model = stubs();
    const moduleRef = await resolve(model);
    try {
      const port = moduleRef.get(InvolveClickWritePort);
      await port.createDestinationLink({
        offerId: 7001,
        merchantId: 8001,
        userId: MEMBER,
        deeplink: 'https://invol.co/minted-7001',
        source: 'involve',
        destinationUrl: '',
        destinationHash: 'a'.repeat(64),
        clickedAt: NOW,
      });
      await port.touchExactDestination(READ, NOW);
      await port.appendExactTap(READ, NOW);
      await port.appendLegacyTap('0fd200000000000000000001', NOW);
      await port.recordXtraClick({
        userId: MEMBER,
        offerId: 7001,
        merchantId: 8001,
        deeplink: 'https://invol.co/xtra-3001',
        clickedAt: NOW,
      });

      expect(counts(model)).toEqual({
        ...none,
        'deeplinks.create': 1,
        'deeplinks.findOneAndUpdate': 1,
        'deeplinks.updateOne': 3,
      });
    } finally {
      await moduleRef.close();
    }
  });

  it("stores the manual receipt through the Deeplink model's connection and on no model", async () => {
    const model = stubs();
    const moduleRef = await resolve(model);
    try {
      await moduleRef.get(InvolveClickWritePort).insertManualActivationReceipt({
        id: '0fc100000000000000000001',
        user_id: MEMBER,
        merchant_id: '9001',
        offer_id: 9001,
        network_merchant_id: 9101,
        provider_offer_id: 7001,
        provider_merchant_id: 8001,
        catalog_offer_id: 9001,
        catalog_offer_source: 'manual',
        catalog_max_cap: 500,
        catalog_currency: 'THB',
        catalog_policy_version: 1,
        tracking_days: 30,
        confirm_days: 60,
        retention_days: 90,
        source: 'shop_detail_manual',
        deeplink: 'https://invol.co/manual-9001',
        expires_at: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      });

      expect(counts(model)).toEqual({
        ...none,
        'deeplinks.db.collection': 1,
        'receipts.insertOne': 1,
      });
    } finally {
      await moduleRef.close();
    }
  });

  it('counts a failed mint, hides, repairs and closes the circuit on the Offer model and on no other', async () => {
    const model = stubs();
    const moduleRef = await resolve(model);
    try {
      const port = moduleRef.get(InvolveClickWritePort);
      await port.countBrandMintFailure(CARD, NOW);
      await port.hideLiveBrandAfterMintFailures(CARD, HIDE);
      await port.hideListedBrandAfterMintFailures(CARD, HIDE);
      await port.markBrandUnavailableAfterMintFailures(CARD, NOW);
      await port.closeBrandMintCircuit(CARD, NOW);
      await port.saveTrackingRelink(CARD, {
        tracking_link: 'https://invol.co/relinked-7501',
        provider_offer_id: 7501,
        provider_merchant_id: 8501,
        partner_last_sync_state: 'succeeded',
        partner_last_sync_error: null,
        partner_last_synced_at: NOW,
      });

      expect(counts(model)).toEqual({
        ...none,
        'offers.findOneAndUpdate': 1,
        'offers.updateOne': 5,
      });
    } finally {
      await moduleRef.close();
    }
  });

  it('hands the service the one port instance the module provides', async () => {
    const model = stubs();
    const moduleRef = await resolve(model);
    try {
      // The service reaches the store through the provided port: the
      // affiliate-AI lookup lands on the User model's stub.
      await expect(
        moduleRef
          .get(InvolveService)
          .createAffiliateAi(
            { email: 'a@example.test', offer_id: 7001, merchant_id: 8001 },
            'a@example.test',
          ),
      ).rejects.toThrow('User not found');

      expect(counts(model)).toEqual({ ...none, 'users.findOne': 1 });
    } finally {
      await moduleRef.close();
    }
  });
});
