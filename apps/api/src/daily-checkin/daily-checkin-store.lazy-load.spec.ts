import { postgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';
import { compileTransactionModules } from 'src/data-access/transaction-store.testing';

import { DailyCheckinModule } from './daily-checkin.module';

/**
 * #6529 Part 4: a MongoDB boot loads neither Postgres row adapter, so it
 * pulls no more Postgres code than before (the adapters bring the
 * `@prisma/client` runtime). The factory requires them in its postgres branch.
 *
 * Each `jest.mock` factory runs when its module is first required, and
 * records it. Jest hoists them above the imports, so a top-level import of an
 * adapter in the provider file records the load while this file loads. The
 * last step is the control: the postgres boot must record both, or the mocks
 * do not match the paths the factory requires and the empty lists prove
 * nothing. Its own file, because Jest keeps one module registry per file.
 */
jest.mock('./daily-checkin.postgres.adapter', () => {
  const holder = globalThis as { mockPostgresRowLoads?: string[] };
  holder.mockPostgresRowLoads = [
    ...(holder.mockPostgresRowLoads ?? []),
    'daily-checkin.postgres.adapter',
  ];
  return jest.requireActual('./daily-checkin.postgres.adapter');
});
jest.mock('src/point/point.postgres.adapter', () => {
  const holder = globalThis as { mockPostgresRowLoads?: string[] };
  holder.mockPostgresRowLoads = [
    ...(holder.mockPostgresRowLoads ?? []),
    'point.postgres.adapter',
  ];
  return jest.requireActual('src/point/point.postgres.adapter');
});

const TOUCHED = [
  'DATA_STORE',
  'POSTGRES_URL',
  'POSTGRES_PRODUCTION_ENABLED',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_ENV',
  'RAILWAY_ENVIRONMENT_NAME',
  'PGOPTIONS',
  'PGREPLICATION',
  'PGBINARY',
  'PGCLIENT_ENCODING',
  'PGSSLNEGOTIATION',
] as const;

function loads(): string[] {
  return [
    ...((globalThis as { mockPostgresRowLoads?: string[] })
      .mockPostgresRowLoads ?? []),
  ].sort();
}

describe('the Postgres row adapters load only on a Postgres boot', () => {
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

  it('DATA_STORE unset, then mongo, load neither; postgres loads both', async () => {
    expect(loads()).toEqual([]);

    for (const key of TOUCHED) delete process.env[key];
    process.env.NODE_ENV = 'test';
    for (const mode of [undefined, 'mongo'] as const) {
      if (mode === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = mode;
      const moduleRef = await compileTransactionModules(undefined, [
        DailyCheckinModule,
      ]);
      await moduleRef.close();
      expect({ mode: mode ?? 'unset', loads: loads() }).toEqual({
        mode: mode ?? 'unset',
        loads: [],
      });
    }

    // A URL the checks accept. Nothing connects to it.
    const user = 'checkin_lazy';
    const password = 'checkin_lazy_pass';
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = `postgres://${user}:${password}@127.0.0.1:5432/checkin_lazy?sslmode=require`;
    jest
      .spyOn(postgresTransactionClient, 'open')
      .mockResolvedValue({} as never);
    const moduleRef = await compileTransactionModules(undefined, [
      DailyCheckinModule,
    ]);
    await moduleRef.close();
    expect(loads()).toEqual([
      'daily-checkin.postgres.adapter',
      'point.postgres.adapter',
    ]);
  });
});
