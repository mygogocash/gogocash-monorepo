import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Quest } from 'src/point/schemas/quest.schema';

import { ShareModule } from './share.module';
import { MongoShareAdapter } from './share.mongo.adapter';
import { SharePort } from './share.port';
import { PostgresShareAdapter } from './share.postgres.adapter';

describe('ShareModule Postgres wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('imports DataAccessModule', () => {
    const imports =
      (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        ShareModule,
      ) as unknown[]) ?? [];
    expect(imports).toContain(DataAccessModule);
  });

  it('defaults to MongoShareAdapter when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...createStorePortProvider(
          SharePort,
          MongoShareAdapter,
          (pool) => new PostgresShareAdapter(pool),
        ),
        { provide: getModelToken(Quest.name), useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(SharePort)).toBeInstanceOf(MongoShareAdapter);
    await moduleRef.close();
  });

  it('resolves PostgresShareAdapter when DATA_STORE=postgres and POSTGRES_POOL is provided', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const fakePool = { query: jest.fn() } as unknown as Pool;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...createStorePortProvider(
          SharePort,
          MongoShareAdapter,
          (pool) => new PostgresShareAdapter(pool),
        ),
        { provide: getModelToken(Quest.name), useValue: {} },
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    expect(moduleRef.get(SharePort)).toBeInstanceOf(PostgresShareAdapter);
    await moduleRef.close();
  });

  it('fails closed when DATA_STORE=postgres without POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    await expect(
      Test.createTestingModule({
        providers: [
          ...createStorePortProvider(
            SharePort,
            MongoShareAdapter,
            (pool) => new PostgresShareAdapter(pool),
          ),
          { provide: getModelToken(Quest.name), useValue: {} },
          { provide: POSTGRES_POOL, useValue: null },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
