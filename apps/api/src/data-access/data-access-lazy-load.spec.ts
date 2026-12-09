import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { DataAccessModule, POSTGRES_POOL } from './data-access.module';
import { TRANSACTION_PORT_PROVIDER } from './transaction.mongo.adapter';
import { TransactionPort } from './transaction.port';

/**
 * #6696 review (L1): a Mongo boot loads neither `postgres-pool` nor
 * `transaction.postgres.adapter`. Both are required lazily in the `postgres`
 * branch so `DATA_STORE` unset / `mongo` never touches `pg`.
 */
jest.mock('./postgres/postgres-pool', () => {
  const holder = globalThis as { mockDataAccessPgLoads?: string[] };
  holder.mockDataAccessPgLoads = [
    ...(holder.mockDataAccessPgLoads ?? []),
    'postgres-pool',
  ];
  return jest.requireActual('./postgres/postgres-pool');
});

jest.mock('./postgres/transaction.postgres.adapter', () => {
  const holder = globalThis as { mockDataAccessPgLoads?: string[] };
  holder.mockDataAccessPgLoads = [
    ...(holder.mockDataAccessPgLoads ?? []),
    'transaction.postgres.adapter',
  ];
  return jest.requireActual('./postgres/transaction.postgres.adapter');
});

const TOUCHED = [
  'DATA_STORE',
  'POSTGRES_URL',
  'POSTGRES_PRODUCTION_ENABLED',
  'NODE_ENV',
] as const;

function loads(): string[] {
  return [
    ...((globalThis as { mockDataAccessPgLoads?: string[] })
      .mockDataAccessPgLoads ?? []),
  ].sort();
}

describe('DataAccessModule & TRANSACTION_PORT_PROVIDER lazy Postgres loading (#6696 L1)', () => {
  const saved = Object.fromEntries(
    TOUCHED.map((key) => [key, process.env[key]]),
  );

  afterAll(() => {
    for (const key of TOUCHED) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    jest.restoreAllMocks();
  });

  it('DATA_STORE unset and mongo load neither; postgres loads both', async () => {
    expect(loads()).toEqual([]);

    for (const key of TOUCHED) delete process.env[key];
    process.env.NODE_ENV = 'test';

    for (const mode of [undefined, 'mongo'] as const) {
      if (mode === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = mode;
      const moduleRef = await Test.createTestingModule({
        imports: [DataAccessModule],
        providers: [
          { provide: getConnectionToken(), useValue: {} },
          TRANSACTION_PORT_PROVIDER,
        ],
      }).compile();
      expect(moduleRef.get(POSTGRES_POOL)).toBeNull();
      expect(moduleRef.get(TransactionPort)).toBeDefined();
      await moduleRef.close();
      expect(loads()).toEqual([]);
    }

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@127.0.0.1:1/db?sslmode=require';
    const pgRef = await Test.createTestingModule({
      imports: [DataAccessModule],
      providers: [
        { provide: getConnectionToken(), useValue: {} },
        TRANSACTION_PORT_PROVIDER,
      ],
    }).compile();
    expect(pgRef.get(POSTGRES_POOL)).not.toBeNull();
    expect(pgRef.get(TransactionPort)).toBeDefined();
    await pgRef.close();
    expect(loads()).toEqual(['postgres-pool', 'transaction.postgres.adapter']);
  });
});
