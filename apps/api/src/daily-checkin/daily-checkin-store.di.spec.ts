import { inspect } from 'node:util';

import type { Provider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import pg from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  PostgresTransactionAdapter,
  postgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  MongoTransactionAdapter,
  POSTGRES_CLIENT_MISSING_MESSAGE,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { compileTransactionModules } from 'src/data-access/transaction-store.testing';
import { MongoPointAdapter } from 'src/point/point.mongo.adapter';
import { PointPort } from 'src/point/point.port';
import { PointPostgresAdapter } from 'src/point/point.postgres.adapter';
import { Point } from 'src/point/schemas/point.schema';

import {
  DAILY_CHECKIN_STORE_PORT_PROVIDER,
  POINT_STORE_PORT_PROVIDER,
} from './daily-checkin-store.providers';
import { DailyCheckinModule } from './daily-checkin.module';
import { MongoDailyCheckinAdapter } from './daily-checkin.mongo.adapter';
import { DailyCheckinPort } from './daily-checkin.port';
import { DailyCheckinPostgresAdapter } from './daily-checkin.postgres.adapter';
import { DailyCheckinFence } from './schemas/daily-checkin-fence.schema';
import { DailyCheckin } from './schemas/daily-checkin.schema';

/**
 * #6529 Part 4: the claim module's check-in rows port and Point port follow
 * `DATA_STORE`, as its transaction port does (#6696). No server here: the
 * pool is built and never connects, and the Prisma client is a stand-in, so
 * CI runs every case. The claim on a real PostgreSQL is
 * `daily-checkin-claim.module.postgres.spec.ts` (`npm run test:pg`).
 */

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

type EnvSnapshot = Record<(typeof TOUCHED)[number], string | undefined>;

// A URL the checks accept. Nothing connects to it.
const USER = 'checkin_di_user';
const PASSWORD = 'checkin_di_pass_7b31';
const HOST = '127.0.0.1';
const POSTGRES_URL = `postgres://${USER}:${PASSWORD}@${HOST}:5432/checkin_di?sslmode=require&channel_binding=require`;

const ROW_PROVIDERS = [
  ['the check-in rows port', DAILY_CHECKIN_STORE_PORT_PROVIDER],
  ['the Point port', POINT_STORE_PORT_PROVIDER],
] as const;

function snapshotEnv(): EnvSnapshot {
  return Object.fromEntries(
    TOUCHED.map((key) => [key, process.env[key]]),
  ) as EnvSnapshot;
}

function restoreEnv(saved: EnvSnapshot): void {
  for (const key of TOUCHED) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function useStore(mode: 'unset' | 'mongo' | 'postgres'): void {
  for (const key of TOUCHED) delete process.env[key];
  process.env.NODE_ENV = 'test';
  if (mode === 'unset') return;
  process.env.DATA_STORE = mode;
  if (mode === 'postgres') process.env.POSTGRES_URL = POSTGRES_URL;
}

/** Every `pg.Pool` built from here on. */
function recordPools(): pg.Pool[] {
  const pools: pg.Pool[] = [];
  const Actual = pg.Pool;
  jest.spyOn(pg, 'Pool').mockImplementation((config?: pg.PoolConfig) => {
    const pool = new Actual(config);
    pools.push(pool);
    return pool;
  });
  return pools;
}

/**
 * Stands in for the Prisma client `postgresTransactionClient.open` loads, and
 * records the pool of every call.
 */
function standInClient(): { client: object; opened: unknown[] } {
  const client = { $queryRaw: jest.fn(), $executeRaw: jest.fn() };
  const opened: unknown[] = [];
  jest
    .spyOn(postgresTransactionClient, 'open')
    .mockImplementation(async (pool) => {
      opened.push(pool);
      return client as never;
    });
  return { client, opened };
}

function field(target: unknown, name: string): unknown {
  return (target as Record<string, unknown>)[name];
}

/** `actual === expected`, reported by name, so a failure never prints a model stand-in. */
function expectSame(name: string, actual: unknown, expected: unknown): void {
  expect({ [name]: actual === expected }).toEqual({ [name]: true });
}

/** The boot's error, printed in full, or a line saying the boot succeeded. */
async function bootFailure(
  boot: () => Promise<{ close(): Promise<void> }>,
): Promise<string> {
  let booted: { close(): Promise<void> };
  try {
    booted = await boot();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `${message}\n${inspect(error, { depth: 6 })}`;
  }
  await booted.close();
  return 'the boot succeeded';
}

function expectNoAddress(text: string): void {
  expect(text).not.toContain(USER);
  expect(text).not.toContain(PASSWORD);
  expect(text).not.toContain('postgres://');
  expect(text).not.toContain('postgresql://');
}

/** One row-port provider alone, with its models stood in. */
function bootProvider(
  provider: Provider,
  pool: 'no pool provider' | null | object,
): Promise<{ close(): Promise<void> }> {
  const providers: Provider[] = [
    provider,
    { provide: getModelToken(DailyCheckin.name), useValue: {} },
    { provide: getModelToken(DailyCheckinFence.name), useValue: {} },
    { provide: getModelToken(Point.name), useValue: {} },
  ];
  if (pool !== 'no pool provider') {
    providers.push({ provide: POSTGRES_POOL, useValue: pool });
  }
  return Test.createTestingModule({ providers }).compile();
}

let saved: EnvSnapshot;

beforeEach(() => {
  saved = snapshotEnv();
});

afterEach(() => {
  restoreEnv(saved);
  jest.restoreAllMocks();
});

describe('the claim module row ports with DATA_STORE unset or mongo', () => {
  it.each(['unset', 'mongo'] as const)(
    "DATA_STORE %s gives today's two MongoDB adapters on the module's own models, and nothing of Postgres runs",
    async (mode) => {
      useStore(mode);
      const pools = recordPools();
      const open = jest.spyOn(postgresTransactionClient, 'open');

      const moduleRef = await compileTransactionModules(undefined, [
        DailyCheckinModule,
      ]);
      try {
        const mod = moduleRef.select(DailyCheckinModule);
        const checkins = mod.get(DailyCheckinPort);
        const points = mod.get(PointPort);
        expect(checkins).toBeInstanceOf(MongoDailyCheckinAdapter);
        expectSame(
          'checkinModel',
          field(checkins, 'checkinModel'),
          mod.get(getModelToken(DailyCheckin.name)),
        );
        expectSame(
          'fenceModel',
          field(checkins, 'fenceModel'),
          mod.get(getModelToken(DailyCheckinFence.name)),
        );
        expect(points).toBeInstanceOf(MongoPointAdapter);
        expectSame(
          'pointModel',
          field(points, 'pointModel'),
          mod.get(getModelToken(Point.name)),
        );
        expect(mod.get(TransactionPort)).toBeInstanceOf(
          MongoTransactionAdapter,
        );
        expect(mod.get(POSTGRES_POOL)).toBeNull();
        expect(pools).toEqual([]);
        expect(open).not.toHaveBeenCalled();
      } finally {
        await moduleRef.close();
      }
    },
  );
});

describe('the claim module row ports with DATA_STORE=postgres', () => {
  it('gives the two Postgres adapters on the client the transaction port opens, for the one pool', async () => {
    useStore('postgres');
    const pools = recordPools();
    const { client, opened } = standInClient();

    const moduleRef = await compileTransactionModules(undefined, [
      DailyCheckinModule,
    ]);
    try {
      const mod = moduleRef.select(DailyCheckinModule);
      const pool = mod.get(POSTGRES_POOL);
      expectSame('one pool for the process', pools.length === 1, true);
      expectSame('that pool', pools[0], pool);

      const checkins = mod.get(DailyCheckinPort);
      const points = mod.get(PointPort);
      const transactions = mod.get(TransactionPort);
      expect(checkins).toBeInstanceOf(DailyCheckinPostgresAdapter);
      expect(points).toBeInstanceOf(PointPostgresAdapter);
      expect(transactions).toBeInstanceOf(PostgresTransactionAdapter);
      expectSame('the check-in rows client', field(checkins, 'prisma'), client);
      expectSame('the Point client', field(points, 'prisma'), client);
      expectSame('the transaction pool', field(transactions, 'pool'), pool);
      expect(opened.length).toBeGreaterThan(0);
      expectSame(
        'every client opened on that pool',
        opened.every((each) => each === pool),
        true,
      );
    } finally {
      await moduleRef.close();
    }
  });
});

describe('DATA_STORE=postgres fails the boot, never falling back to MongoDB', () => {
  it.each(ROW_PROVIDERS)(
    '%s refuses a pool that is null',
    async (_name, provider) => {
      useStore('postgres');
      const open = jest.spyOn(postgresTransactionClient, 'open');
      const text = await bootFailure(() => bootProvider(provider, null));
      expect(text).toContain(POSTGRES_POOL_MISSING_MESSAGE);
      expect(open).not.toHaveBeenCalled();
    },
  );

  it.each(ROW_PROVIDERS)(
    '%s refuses a module that provides no pool',
    async (_name, provider) => {
      useStore('postgres');
      const text = await bootFailure(() =>
        bootProvider(provider, 'no pool provider'),
      );
      expect(text).toContain(POSTGRES_POOL_MISSING_MESSAGE);
    },
  );

  it.each(ROW_PROVIDERS)(
    '%s refuses a client that does not load, and the message names no address',
    async (_name, provider) => {
      useStore('postgres');
      jest
        .spyOn(postgresTransactionClient, 'open')
        .mockRejectedValue(
          new Error(`postgres://${USER}:${PASSWORD}@${HOST}:5432/checkin_di`),
        );
      const text = await bootFailure(() =>
        bootProvider(provider, { standIn: 'pool' }),
      );
      expect(text).toContain(POSTGRES_CLIENT_MISSING_MESSAGE);
      expectNoAddress(text);
    },
  );

  // The transaction port is stood in, so only the row ports can refuse: a
  // row port that fell back to MongoDB would let this boot succeed.
  it('the module refuses a missing pool through its row ports alone', async () => {
    useStore('postgres');
    const text = await bootFailure(() =>
      compileTransactionModules(
        (builder) =>
          builder
            .overrideProvider(POSTGRES_POOL)
            .useValue(null)
            .overrideProvider(TransactionPort)
            .useValue({ run: jest.fn() }),
        [DailyCheckinModule],
      ),
    );
    expect(text).toContain(POSTGRES_POOL_MISSING_MESSAGE);
  });

  it('the module refuses a client that does not load through its row ports alone', async () => {
    useStore('postgres');
    jest
      .spyOn(postgresTransactionClient, 'open')
      .mockRejectedValue(
        new Error(`postgres://${USER}:${PASSWORD}@${HOST}:5432/checkin_di`),
      );
    const text = await bootFailure(() =>
      compileTransactionModules(
        (builder) =>
          builder
            .overrideProvider(TransactionPort)
            .useValue({ run: jest.fn() }),
        [DailyCheckinModule],
      ),
    );
    expect(text).toContain(POSTGRES_CLIENT_MISSING_MESSAGE);
    expectNoAddress(text);
  });
});
