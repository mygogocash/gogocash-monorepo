import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { MongoPayoutShadowHistogramStore } from './mongo-payout-shadow-histogram.store';
import {
  MongoPayoutShadowHistogramAdapter,
  PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
} from './payout-shadow-histogram.mongo.adapter';
import { PayoutShadowHistogramModule } from './payout-shadow-histogram.module';
import { PayoutShadowHistogramStorePort } from './payout-shadow-histogram.port';
import { PostgresPayoutShadowHistogramAdapter } from './payout-shadow-histogram.postgres.adapter';
import { FeeRate } from './schemas/feeRate.schema';
import { StablecoinWithdrawFeeSeed } from './stablecoin-withdraw-fee.seed';
import {
  MongoStablecoinWithdrawFeeSeedAdapter,
  STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER,
} from './stablecoin-withdraw-fee-seed.mongo.adapter';
import { StablecoinWithdrawFeeSeedPort } from './stablecoin-withdraw-fee-seed.port';
import { PostgresStablecoinWithdrawFeeSeedAdapter } from './stablecoin-withdraw-fee-seed.postgres.adapter';
import { fakePayoutShadowHistogramStore } from './testing/fake-payout-shadow-histogram-store';
import { WithdrawModule } from './withdraw.module';

/**
 * #6405 Part 8: the modules provide each Mongo adapter under its port, and
 * the two callers take the port, not the model or the connection.
 */
describe('withdraw leaf ports wiring (#6405 Part 8)', () => {
  it('PayoutShadowHistogramModule imports DataAccessModule and switches PayoutShadowHistogramStorePort via DATA_STORE', async () => {
    expect(PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER).toMatchObject({
      provide: PayoutShadowHistogramStorePort,
      useFactory: expect.any(Function),
    });
    const imports =
      Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        PayoutShadowHistogramModule,
      ) ?? [];
    expect(imports).toContain(DataAccessModule);
    const providers =
      Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        PayoutShadowHistogramModule,
      ) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
        MongoPayoutShadowHistogramStore,
      ]),
    );

    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;
    const savedStore = process.env.DATA_STORE;
    const savedUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
      const pgRef = await Test.createTestingModule({
        providers: [
          PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: fakePool },
        ],
      }).compile();
      expect(pgRef.get(PayoutShadowHistogramStorePort)).toBeInstanceOf(
        PostgresPayoutShadowHistogramAdapter,
      );
      await pgRef.close();

      await expect(
        Test.createTestingModule({
          providers: [
            PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (savedStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = savedStore;
      if (savedUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = savedUrl;
    }
  });

  it('MongoPayoutShadowHistogramStore takes the port only', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', MongoPayoutShadowHistogramStore),
    ).toEqual([PayoutShadowHistogramStorePort]);
  });

  it('a Nest-built histogram store counts through the adapter on the connection', async () => {
    const fake = fakePayoutShadowHistogramStore();
    const moduleRef = await Test.createTestingModule({
      providers: [
        PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER,
        MongoPayoutShadowHistogramStore,
        { provide: getConnectionToken(), useValue: fake.connection },
      ],
    }).compile();
    expect(moduleRef.get(PayoutShadowHistogramStorePort)).toBeInstanceOf(
      MongoPayoutShadowHistogramAdapter,
    );
    const store = moduleRef.get(MongoPayoutShadowHistogramStore);
    await store.ensureIndexes();
    await store.record(
      { dto: 'CreateWithdrawDto', field: 'bank_name', reason: 'too_long' },
      new Date('2026-08-25T12:00:00.000Z'),
    );
    expect(fake.stored()).toEqual([
      {
        _id: '2026-08-25::CreateWithdrawDto::bank_name::too_long',
        count: 1,
        day: '2026-08-25',
        dto: 'CreateWithdrawDto',
        field: 'bank_name',
        reason: 'too_long',
        updatedAt: new Date('2026-08-25T12:00:00.000Z'),
        expiresAt: new Date('2026-11-23T12:00:00.000Z'),
      },
    ]);
    expect(fake.indexes()).toHaveLength(2);
  });

  const VALID_POSTGRES_URL =
    'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('WithdrawModule provides the seed and its FactoryProvider under StablecoinWithdrawFeeSeedPort', () => {
    expect(STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER).toMatchObject({
      provide: StablecoinWithdrawFeeSeedPort,
      useFactory: expect.any(Function),
    });
    const imports =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, WithdrawModule) ?? [];
    expect(imports).toContain(DataAccessModule);
    const providers =
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, WithdrawModule) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        StablecoinWithdrawFeeSeed,
        STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER,
      ]),
    );
  });

  it('StablecoinWithdrawFeeSeed takes the port only, and the provider switches on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    expect(
      Reflect.getMetadata('design:paramtypes', StablecoinWithdrawFeeSeed),
    ).toEqual([StablecoinWithdrawFeeSeedPort]);
    const feeRateModel = { findOne: jest.fn(), updateOne: jest.fn() };
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const build = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          StablecoinWithdrawFeeSeed,
          STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(FeeRate.name), useValue: feeRateModel },
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const moduleRef = await build(null);
    const adapter = moduleRef.get(StablecoinWithdrawFeeSeedPort);
    expect(adapter).toBeInstanceOf(MongoStablecoinWithdrawFeeSeedAdapter);
    expect((adapter as unknown as { feeRateModel: unknown }).feeRateModel).toBe(
      feeRateModel,
    );
    await moduleRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await build(fakePool);
    expect(pgRef.get(StablecoinWithdrawFeeSeedPort)).toBeInstanceOf(
      PostgresStablecoinWithdrawFeeSeedAdapter,
    );
    await pgRef.close();

    await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
