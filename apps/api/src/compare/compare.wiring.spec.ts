import { MODULE_METADATA } from '@nestjs/common/constants';
import type { FactoryProvider, Provider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { CompareModule } from './compare.module';
import { MongoCompareAdapter } from './compare.mongo.adapter';
import { ComparePort } from './compare.port';
import { PostgresCompareAdapter } from './compare.postgres.adapter';

const VALID_POSTGRES_URL =
  'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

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
    throw new Error(`FactoryProvider for ${token.name} not found`);
  }
  return found;
}

describe('CompareModule store wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('imports DataAccessModule and switches ComparePort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, CompareModule),
    ).toContain(DataAccessModule);
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      CompareModule,
    ) as Provider[];
    expect(providers).toContain(MongoCompareAdapter);
    const factory = findFactoryProvider(providers, ComparePort);
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildModule = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(Offer.name), useValue: {} },
          { provide: getModelToken(FeeRate.name), useValue: {} },
          MongoCompareAdapter,
          factory,
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await buildModule(null);
    expect(mongoRef.get(ComparePort)).toBeInstanceOf(MongoCompareAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await buildModule(fakePool);
    expect(pgRef.get(ComparePort)).toBeInstanceOf(PostgresCompareAdapter);

    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });
});
