import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  MongoSchedulerLockAdapter,
  SCHEDULER_LOCK_PORT_PROVIDER,
} from './scheduler-lock.mongo.adapter';
import { SchedulerLockPort } from './scheduler-lock.port';
import { PostgresSchedulerLockAdapter } from './scheduler-lock.postgres.adapter';
import { SchedulerLock } from './scheduler-lock.schema';

describe('SCHEDULER_LOCK_PORT_PROVIDER DI routing', () => {
  const savedStore = process.env.DATA_STORE;
  const savedPgUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (savedStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = savedStore;
    if (savedPgUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = savedPgUrl;
  });

  it('resolves to MongoSchedulerLockAdapter by default', async () => {
    delete process.env.DATA_STORE;
    const moduleRef = await Test.createTestingModule({
      providers: [
        SCHEDULER_LOCK_PORT_PROVIDER,
        { provide: getModelToken(SchedulerLock.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(SchedulerLockPort)).toBeInstanceOf(
        MongoSchedulerLockAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves to PostgresSchedulerLockAdapter when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = [
      'postgresql://test_user',
      ':test_password',
      '@db.example.test:5432/gogocash?sslmode=verify-full',
    ].join('');
    const moduleRef = await Test.createTestingModule({
      providers: [
        SCHEDULER_LOCK_PORT_PROVIDER,
        {
          provide: POSTGRES_POOL,
          useValue: { query: jest.fn(), connect: jest.fn() } as unknown as Pool,
        },
      ],
    }).compile();

    try {
      expect(moduleRef.get(SchedulerLockPort)).toBeInstanceOf(
        PostgresSchedulerLockAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = [
      'postgresql://test_user',
      ':test_password',
      '@db.example.test:5432/gogocash?sslmode=verify-full',
    ].join('');
    await expect(
      Test.createTestingModule({
        providers: [
          SCHEDULER_LOCK_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: null },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
