import 'reflect-metadata';
import {
  MODULE_METADATA,
  PROPERTY_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { BrandReadPort } from 'src/brand/brand-read.port';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { BRAND_NAME_LOOKUP_PORT_PROVIDER } from './brand-name-lookup.mongo.adapter';
import { BrandNameLookupPort } from './brand-name-lookup.port';
import {
  MongoOfferCouponReadAdapter,
  OFFER_COUPON_READ_PORT_PROVIDER,
} from './offer-coupon-read.mongo.adapter';
import { OfferCouponReadPort } from './offer-coupon-read.port';
import { PostgresOfferCouponReadAdapter } from './offer-coupon-read.postgres.adapter';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { Coupon } from './schemas/coupon.schema';
import { Offer } from './schemas/offer.schema';

/**
 * #6463 Part 13: OfferModule provides the coupon port and the brand-name port
 * OfferService reads coupons through. CI boots no Nest app against a database,
 * so the wiring is pinned here: a dropped provider would leave the service's
 * port undefined and the three coupon routes would fail.
 *
 * The adapter takes two models, in this order: `Coupon`, then `Offer`. A pair
 * swapped, or one named twice, hands the adapter the wrong collection and still
 * compiles, boots and answers. So the constructor's tokens are compared as
 * written, and the resolve test gives each token its own stub and reads which
 * stub each field of the adapter holds (the lesson of #6770's review, L1).
 */
describe('Coupon reads wiring (#6463 Part 13)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  /**
   * The tokens a class asks for in its constructor, in parameter order. Nest
   * lists them last parameter first, so the list is sorted by `index`.
   */
  const injectedTokensOf = (cls: unknown): unknown[] =>
    (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
        index: number;
        param: unknown;
      }[]
    )
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((dep) => dep.param);

  it('lists the coupon port factory provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      OFFER_COUPON_READ_PORT_PROVIDER,
    );
    expect(OFFER_COUPON_READ_PORT_PROVIDER).toEqual({
      provide: OfferCouponReadPort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        getModelToken(Coupon.name),
        getModelToken(Offer.name),
      ],
    });
  });

  it('still lists the brand-name port the shop names are read through', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      BRAND_NAME_LOOKUP_PORT_PROVIDER,
    );
    expect(BRAND_NAME_LOOKUP_PORT_PROVIDER).toEqual({
      provide: BrandNameLookupPort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        { token: BrandReadPort, optional: true },
      ],
    });
  });

  it('registers the two models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    for (const model of [Coupon, Offer]) {
      expect(tokens).toContain(getModelToken(model.name));
    }
  });

  it('injects the coupon and the offer model in that order, each once', () => {
    expect(injectedTokensOf(MongoOfferCouponReadAdapter)).toEqual([
      getModelToken(Coupon.name),
      getModelToken(Offer.name),
    ]);
  });

  it('asks for the coupon port and the brand-name port by type, as properties of OfferService', () => {
    const properties = (
      (Reflect.getMetadata(PROPERTY_DEPS_METADATA, OfferService) ??
        []) as Array<{ key: string; type: unknown }>
    ).map((dep) => [dep.key, dep.type]);

    expect(properties).toContainEqual(['couponRead', OfferCouponReadPort]);
    expect(properties).toContainEqual(['brandNames', BrandNameLookupPort]);
  });

  it('resolves the port from the module provider without a database, each model in its own field', async () => {
    const stubs = {
      couponModel: { stub: 'Coupon' },
      offerModel: { stub: 'Offer' },
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_COUPON_READ_PORT_PROVIDER,
        { provide: getModelToken(Coupon.name), useValue: stubs.couponModel },
        { provide: getModelToken(Offer.name), useValue: stubs.offerModel },
      ],
    }).compile();

    try {
      const port = moduleRef.get(OfferCouponReadPort);
      expect(port).toBeInstanceOf(MongoOfferCouponReadAdapter);
      const held = port as unknown as Record<string, unknown>;
      for (const [field, stub] of Object.entries(stubs)) {
        expect(held[field]).toBe(stub);
      }
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves PostgresOfferCouponReadAdapter when DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
      const pgModule = await Test.createTestingModule({
        providers: [
          OFFER_COUPON_READ_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
          { provide: getModelToken(Coupon.name), useValue: {} },
          { provide: getModelToken(Offer.name), useValue: {} },
        ],
      }).compile();
      try {
        expect(pgModule.get(OfferCouponReadPort)).toBeInstanceOf(
          PostgresOfferCouponReadAdapter,
        );
      } finally {
        await pgModule.close();
      }

      await expect(
        Test.createTestingModule({
          providers: [
            OFFER_COUPON_READ_PORT_PROVIDER,
            { provide: getModelToken(Coupon.name), useValue: {} },
            { provide: getModelToken(Offer.name), useValue: {} },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });
});
