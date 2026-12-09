import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import {
  MongoOfferStorageAdapter,
  OFFER_STORAGE_PORT_PROVIDER,
} from './offer-storage.mongo.adapter';
import { OfferStoragePort } from './offer-storage.port';
import { PostgresOfferStorageAdapter } from './offer-storage.postgres.adapter';
import { OfferModule } from './offer.module';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';
import { Offer } from './schemas/offer.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from './schemas/specific-page-banner.schema';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';

/**
 * #6463 Part 7: OfferModule provides the storage port the two reporters and
 * OfferService read at boot. CI boots no Nest app against a database, so the
 * wiring is pinned here.
 */
describe('OfferStoragePort wiring (#6463 Part 7)', () => {
  const savedStore = process.env.DATA_STORE;
  const savedPgUrl = process.env.POSTGRES_URL;
  const savedProdEnabled = process.env.POSTGRES_PRODUCTION_ENABLED;

  afterEach(() => {
    if (savedStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = savedStore;
    if (savedPgUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = savedPgUrl;
    if (savedProdEnabled === undefined) {
      delete process.env.POSTGRES_PRODUCTION_ENABLED;
    } else {
      process.env.POSTGRES_PRODUCTION_ENABLED = savedProdEnabled;
    }
  });

  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  it('lists the storage port factory provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      OFFER_STORAGE_PORT_PROVIDER,
    );
    expect(OFFER_STORAGE_PORT_PROVIDER).toMatchObject({
      provide: OfferStoragePort,
    });
  });

  it('registers the three models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(LandingRailConfig.name));
    expect(tokens).toContain(getModelToken(SPECIFIC_PAGE_BANNER_MODEL));
    expect(tokens).toContain(getModelToken(Offer.name));
  });

  it('resolves the reporters from the port without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_STORAGE_PORT_PROVIDER,
        LandingRailMarketIndexReporter,
        SpecificPageBannerMarketIndexReporter,
        { provide: getModelToken(LandingRailConfig.name), useValue: {} },
        { provide: getModelToken(SPECIFIC_PAGE_BANNER_MODEL), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(OfferStoragePort)).toBeInstanceOf(
        MongoOfferStorageAdapter,
      );
      expect(moduleRef.get(LandingRailMarketIndexReporter)).toBeInstanceOf(
        LandingRailMarketIndexReporter,
      );
      expect(
        moduleRef.get(SpecificPageBannerMarketIndexReporter),
      ).toBeInstanceOf(SpecificPageBannerMarketIndexReporter);
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves PostgresOfferStorageAdapter with POSTGRES_POOL when DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_PRODUCTION_ENABLED = '1';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full&channel_binding=require';

    const query = jest
      .fn()
      .mockResolvedValueOnce({ rows: [] }) // UPDATE landing_rail_configs
      .mockResolvedValueOnce({
        rows: [
          {
            is_unique: true,
            is_valid: true,
            is_ready: true,
            nulls_not_distinct: true,
            key_count: 2,
            columns: ['rail_id', 'market'],
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            is_unique: true,
            is_valid: true,
            is_ready: true,
            nulls_not_distinct: true,
            key_count: 2,
            columns: ['target', 'market'],
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] }) // UPDATE landing_rail_configs
      .mockResolvedValueOnce({ rows: [] }) // missing uniq_railid_market
      .mockResolvedValueOnce({ rows: [{ is_unique: false }] }); // invalid specific banner index
    const mockPool = { query } as unknown as Pool;

    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_STORAGE_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: mockPool },
      ],
    }).compile();

    try {
      const adapter = moduleRef.get(OfferStoragePort);
      expect(adapter).toBeInstanceOf(PostgresOfferStorageAdapter);
      await expect(adapter.ensureLandingRailMarketIndex()).resolves.toEqual({
        dbName: 'postgres',
        droppedLegacyName: null,
      });
      await expect(
        adapter.ensureSpecificPageBannerMarketIndex(),
      ).resolves.toEqual({
        dbName: 'postgres',
        droppedNames: [],
      });
      await expect(adapter.dropLegacyOfferIndex()).resolves.toBe(false);
      expect(query).toHaveBeenCalledTimes(3);

      await expect(adapter.ensureLandingRailMarketIndex()).rejects.toThrow(
        'uniq_railid_market',
      );
      await expect(
        adapter.ensureSpecificPageBannerMarketIndex(),
      ).rejects.toThrow('uniq_specific_page_banner_target_market');
    } finally {
      await moduleRef.close();
    }

    await expect(
      Test.createTestingModule({
        providers: [
          OFFER_STORAGE_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: null },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
