import type { Provider } from '@nestjs/common';
import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  COUPON_INSIGHTS_PORT_PROVIDER,
  MongoCouponInsightsAdapter,
} from './coupon-insights.mongo.adapter';
import { CouponInsightsPort } from './coupon-insights.port';
import { PostgresCouponInsightsAdapter } from './coupon-insights.postgres.adapter';
import { CouponInsightsController } from './coupon-insights.controller';
import { CouponInsightsService } from './coupon-insights.service';
import { OfferModule } from './offer.module';
import {
  CouponActivity,
  CouponActivitySchema,
} from './schemas/coupon-activity.schema';
import { Coupon } from './schemas/coupon.schema';
import { Offer } from './schemas/offer.schema';

/**
 * #6463 Part 14: OfferModule provides the coupon insights port the service
 * reads through. CI boots no Nest app against a database, so the wiring is
 * pinned here: a dropped provider would leave the service without its port and
 * the three coupon insight routes would fail at boot.
 *
 * The adapter takes three models, in this order: `Coupon`, `CouponActivity`,
 * then `Offer`. A model swapped for another, or one named twice, hands the
 * adapter the wrong collection and still compiles, boots and answers. So the
 * constructor's tokens are compared as written, and the resolve test gives each
 * token its own stub and reads which stub each field of the adapter holds (the
 * lesson of #6770's review, L1).
 */
describe('Coupon insights wiring (#6463 Part 14)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  /** The tokens a class asks for in its constructor, in parameter order. */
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

  it('registers CouponInsightsPort via createStorePortProvider in OfferModule and switches on DATA_STORE', async () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS) as Provider[];
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    expect(providers).toContain(MongoCouponInsightsAdapter);
    expect(providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provide: CouponInsightsPort }),
      ]),
    );
    expect(COUPON_INSIGHTS_PORT_PROVIDER).toEqual({
      provide: CouponInsightsPort,
      useClass: MongoCouponInsightsAdapter,
    });

    const storeProviders = providers.filter(
      (provider) =>
        provider === MongoCouponInsightsAdapter ||
        (typeof provider === 'object' &&
          'provide' in provider &&
          provider.provide === CouponInsightsPort),
    );
    const modelProviders = [
      { provide: getModelToken(Coupon.name), useValue: {} },
      { provide: getModelToken(CouponActivity.name), useValue: {} },
      { provide: getModelToken(Offer.name), useValue: {} },
    ];
    const savedStore = process.env.DATA_STORE;
    const savedPgUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      const mongoRef = await Test.createTestingModule({
        providers: [...storeProviders, ...modelProviders],
      }).compile();
      expect(mongoRef.get(CouponInsightsPort)).toBeInstanceOf(
        MongoCouponInsightsAdapter,
      );
      await mongoRef.close();

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
      const fakePool = { query: jest.fn() } as unknown as Pool;
      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          ...storeProviders,
          ...modelProviders,
        ],
      }).compile();
      expect(pgRef.get(CouponInsightsPort)).toBeInstanceOf(
        PostgresCouponInsightsAdapter,
      );
      await pgRef.close();

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ...storeProviders,
            ...modelProviders,
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (savedStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = savedStore;
      if (savedPgUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = savedPgUrl;
    }
  });

  it('still lists the service and the controller the three routes run through', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      CouponInsightsService,
    );
    expect(metadata(MODULE_METADATA.CONTROLLERS)).toContain(
      CouponInsightsController,
    );
  });

  it('registers the three models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    for (const model of [Coupon, CouponActivity, Offer]) {
      expect(tokens).toContain(getModelToken(model.name));
    }
  });

  it('injects the coupon, the activity and the offer model in that order, each once', () => {
    expect(injectedTokensOf(MongoCouponInsightsAdapter)).toEqual([
      getModelToken(Coupon.name),
      getModelToken(CouponActivity.name),
      getModelToken(Offer.name),
    ]);
  });

  it('still declares the unique dedupe_key index the two upserts rely on', () => {
    // The real-MongoDB specs skip in CI. Without this index two overlapping
    // upserts store two rows (398 of 400 pairs did, measured on 8.3.7).
    expect(CouponActivitySchema.indexes()).toContainEqual([
      { dedupe_key: 1 },
      expect.objectContaining({ unique: true }),
    ]);
  });

  it('asks the service for the port by type, and for no model', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', CouponInsightsService),
    ).toEqual([CouponInsightsPort]);
    expect(injectedTokensOf(CouponInsightsService)).toEqual([]);
  });

  it('resolves the service and its port from the module providers without a database, each model in its own field', async () => {
    const stubs = {
      couponModel: { stub: 'Coupon' },
      activityModel: { stub: 'CouponActivity' },
      offerModel: { stub: 'Offer' },
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        CouponInsightsService,
        COUPON_INSIGHTS_PORT_PROVIDER,
        { provide: getModelToken(Coupon.name), useValue: stubs.couponModel },
        {
          provide: getModelToken(CouponActivity.name),
          useValue: stubs.activityModel,
        },
        { provide: getModelToken(Offer.name), useValue: stubs.offerModel },
      ],
    }).compile();

    try {
      const service = moduleRef.get(CouponInsightsService);
      const port = (service as unknown as { insights: unknown }).insights;
      expect(port).toBeInstanceOf(MongoCouponInsightsAdapter);
      expect(port).toBe(moduleRef.get(CouponInsightsPort));
      const held = port as Record<string, unknown>;
      for (const [field, stub] of Object.entries(stubs)) {
        expect(held[field]).toBe(stub);
      }
    } finally {
      await moduleRef.close();
    }
  });
});
