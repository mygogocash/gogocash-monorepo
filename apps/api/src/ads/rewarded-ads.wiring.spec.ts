import type { FactoryProvider, Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { Point } from 'src/point/schemas/point.schema';

import {
  AD_DOUBLE_LEDGER_PORT_PROVIDER,
  MongoAdDoubleLedgerAdapter,
} from './ad-double-ledger.mongo.adapter';
import { AdDoubleLedgerPort } from './ad-double-ledger.port';
import { PostgresAdDoubleLedgerAdapter } from './ad-double-ledger.postgres.adapter';
import { MongoRewardedAdPermitAdapter } from './rewarded-ad-permit.mongo.adapter';
import { RewardedAdPermitPort } from './rewarded-ad-permit.port';
import { PostgresRewardedAdPermitAdapter } from './rewarded-ad-permit.postgres.adapter';
import { RewardedAdsDoubleModule } from './rewarded-ads-double.module';
import { RewardedAdsModule } from './rewarded-ads.module';
import { RewardedAdPermit } from './schemas/rewarded-ad-permit.schema';

const VALID_POSTGRES_URL =
  'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';

function findFactoryProvider<T>(
  providers: Provider[],
  token: abstract new (...args: never[]) => T,
): FactoryProvider<T> {
  const found = providers.find(
    (entry): entry is FactoryProvider<T> =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      entry.provide === token &&
      'useFactory' in entry,
  );
  if (!found) {
    throw new Error(`missing factory provider for ${token.name}`);
  }
  return found;
}

describe('RewardedAds DATA_STORE store-provider wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  const fakePool = {
    query: jest.fn(),
    connect: jest.fn(),
    end: jest.fn(),
  } as unknown as Pool;

  for (const [label, ModuleClass] of [
    ['RewardedAdsModule', RewardedAdsModule],
    ['RewardedAdsDoubleModule', RewardedAdsDoubleModule],
  ] as const) {
    it(`${label} imports DataAccessModule and switches RewardedAdPermitPort on DATA_STORE, failing closed without POSTGRES_POOL`, async () => {
      const imports = (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        ModuleClass,
      ) ?? []) as unknown[];
      const providers = (Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        ModuleClass,
      ) ?? []) as Provider[];
      expect(imports).toContain(DataAccessModule);
      expect(providers).toContain(MongoRewardedAdPermitAdapter);

      const build = (poolValue: Pool | null) =>
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: poolValue },
            { provide: getModelToken(RewardedAdPermit.name), useValue: {} },
            MongoRewardedAdPermitAdapter,
            findFactoryProvider(providers, RewardedAdPermitPort),
          ],
        }).compile();

      delete process.env.DATA_STORE;
      const mongoRef = await build(null);
      expect(mongoRef.get(RewardedAdPermitPort)).toBeInstanceOf(
        MongoRewardedAdPermitAdapter,
      );
      await mongoRef.close();

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      const pgRef = await build(fakePool);
      expect(pgRef.get(RewardedAdPermitPort)).toBeInstanceOf(
        PostgresRewardedAdPermitAdapter,
      );
      await pgRef.close();

      await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });
  }

  it('RewardedAdsDoubleModule switches AdDoubleLedgerPort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      RewardedAdsDoubleModule,
    ) ?? []) as unknown[];
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      RewardedAdsDoubleModule,
    ) ?? []) as Provider[];

    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(AD_DOUBLE_LEDGER_PORT_PROVIDER);

    const build = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          AD_DOUBLE_LEDGER_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(Point.name), useValue: {} },
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await build(null);
    expect(mongoRef.get(AdDoubleLedgerPort)).toBeInstanceOf(
      MongoAdDoubleLedgerAdapter,
    );
    await mongoRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await build(fakePool);
    expect(pgRef.get(AdDoubleLedgerPort)).toBeInstanceOf(
      PostgresAdDoubleLedgerAdapter,
    );
    await pgRef.close();

    await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
