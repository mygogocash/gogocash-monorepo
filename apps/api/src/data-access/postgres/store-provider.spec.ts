import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from '../data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from '../transaction.mongo.adapter';
import { createStorePortProvider } from './store-provider';

abstract class FakePort {
  abstract kind(): string;
}

class FakeMongoAdapter extends FakePort {
  kind(): string {
    return 'mongo';
  }
}

class FakePostgresAdapter extends FakePort {
  constructor(readonly pool: Pool) {
    super();
  }

  kind(): string {
    return 'postgres';
  }
}

describe('createStorePortProvider', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) {
      delete process.env.DATA_STORE;
    } else {
      process.env.DATA_STORE = originalDataStore;
    }
    if (originalPostgresUrl === undefined) {
      delete process.env.POSTGRES_URL;
    } else {
      process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });

  it('provides the MongoDB adapter when DATA_STORE is unset or mongo, even without a Postgres pool', async () => {
    for (const value of [undefined, 'mongo']) {
      if (value === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = value;

      const createPostgres = jest.fn(
        (pool: Pool) => new FakePostgresAdapter(pool),
      );
      const moduleRef = await Test.createTestingModule({
        providers: [
          ...createStorePortProvider(
            FakePort,
            FakeMongoAdapter,
            createPostgres,
          ),
        ],
      }).compile();

      expect(moduleRef.get(FakePort)).toBeInstanceOf(FakeMongoAdapter);
      expect(createPostgres).not.toHaveBeenCalled();
    }
  });

  it('provides the PostgreSQL adapter built on POSTGRES_POOL when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = [
      'postgresql://test_user',
      ':test_password',
      '@db.example.test:5432/gogocash?sslmode=verify-full',
    ].join('');
    const fakePool = { end: jest.fn() } as unknown as Pool;
    const createPostgres = jest.fn(
      (pool: Pool) => new FakePostgresAdapter(pool),
    );

    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: fakePool },
        ...createStorePortProvider(FakePort, FakeMongoAdapter, createPostgres),
      ],
    }).compile();

    const resolved = moduleRef.get(FakePort);
    expect(resolved).toBeInstanceOf(FakePostgresAdapter);
    expect((resolved as FakePostgresAdapter).pool).toBe(fakePool);
    expect(createPostgres).toHaveBeenCalledWith(fakePool);
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is null instead of falling back to MongoDB', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = [
      'postgresql://test_user',
      ':test_password',
      '@db.example.test:5432/gogocash?sslmode=verify-full',
    ].join('');
    const createPostgres = jest.fn(
      (pool: Pool) => new FakePostgresAdapter(pool),
    );

    await expect(
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: null },
          ...createStorePortProvider(
            FakePort,
            FakeMongoAdapter,
            createPostgres,
          ),
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    expect(createPostgres).not.toHaveBeenCalled();
  });
});
