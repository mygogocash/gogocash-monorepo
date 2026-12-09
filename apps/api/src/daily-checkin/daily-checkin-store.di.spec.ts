import { inspect } from 'node:util';

import type { Provider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import pg from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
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
import { User } from 'src/user/schemas/user.schema';

import {
  DAILY_CHECKIN_STORE_PORT_PROVIDER,
  POINT_STORE_PORT_PROVIDER,
} from './daily-checkin-store.providers';
import {
  DAILY_CHECKIN_MEMBER_PORT_PROVIDER,
  MongoDailyCheckinMemberAdapter,
} from './daily-checkin-member.mongo.adapter';
import { DailyCheckinMemberPort } from './daily-checkin-member.port';
import { PostgresDailyCheckinMemberAdapter } from './daily-checkin-member.postgres.adapter';
import { DailyCheckinModule } from './daily-checkin.module';
import { MongoDailyCheckinAdapter } from './daily-checkin.mongo.adapter';
import { DailyCheckinPort } from './daily-checkin.port';
import { DailyCheckinPostgresAdapter } from './daily-checkin.postgres.adapter';
import { DailyCheckinService } from './daily-checkin.service';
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

/** Settings to change on a setup the providers accept; `undefined` removes one. */
type Changes = Partial<EnvSnapshot>;

// A URL the checks accept. Nothing connects to it.
const USER = 'checkin_di_user';
const PASSWORD = 'checkin_di_pass_7b31';
const HOST = '127.0.0.1';
const POSTGRES_URL = `postgres://${USER}:${PASSWORD}@${HOST}:5432/checkin_di?sslmode=require&channel_binding=require`;

const ROW_PROVIDERS = [
  ['the check-in rows port', DAILY_CHECKIN_STORE_PORT_PROVIDER],
  ['the Point port', POINT_STORE_PORT_PROVIDER],
  ['the member existence port', DAILY_CHECKIN_MEMBER_PORT_PROVIDER],
] as const;

/** Each row port: its provider, its token, and the Postgres adapter it gives. */
const ROW_PORTS = [
  [
    'the check-in rows port',
    DAILY_CHECKIN_STORE_PORT_PROVIDER,
    DailyCheckinPort,
    DailyCheckinPostgresAdapter,
  ],
  [
    'the Point port',
    POINT_STORE_PORT_PROVIDER,
    PointPort,
    PointPostgresAdapter,
  ],
] as const;

/**
 * Changes to the setup the providers accept (`DATA_STORE=postgres`, a good
 * `POSTGRES_URL`, `NODE_ENV=test`) that `resolveDataStoreConfig` refuses. Each
 * differs from the accepted setup in that one setting alone.
 */
const REFUSED_CHANGES: ReadonlyArray<readonly [string, Changes]> = [
  ['DATA_STORE=sqlite', { DATA_STORE: 'sqlite' }],
  ['DATA_STORE=POSTGRES', { DATA_STORE: 'POSTGRES' }],
  ['DATA_STORE=Mongo', { DATA_STORE: 'Mongo' }],
  ['an empty DATA_STORE', { DATA_STORE: '' }],
  [
    'the production gate (NODE_ENV=production without POSTGRES_PRODUCTION_ENABLED=1)',
    { NODE_ENV: 'production' },
  ],
  ['a missing POSTGRES_URL', { POSTGRES_URL: undefined }],
];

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

/** The Postgres setup the providers accept, with `changes` made to it. */
function usePostgresWith(changes: Changes): void {
  useStore('postgres');
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

/** What `resolveDataStoreConfig` says to the current environment. */
function resolverRefusal(): string {
  try {
    resolveDataStoreConfig(process.env);
  } catch (error) {
    if (error instanceof Error && error.message !== '') return error.message;
    throw new Error('the resolver refused with no message');
  }
  throw new Error('the resolver accepts this setup, so it is no refusal');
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

/**
 * The member port resolved through the module: the MongoDB adapter on the
 * `User` model when Mongo is selected, and the Postgres adapter on Postgres.
 */
function expectMemberPortWiredToUsers(mod: {
  get: (token: never) => unknown;
}): void {
  const members = mod.get(DailyCheckinMemberPort as never);
  expect(members).toBeInstanceOf(MongoDailyCheckinMemberAdapter);
  expectSame(
    'userModel',
    field(members, 'userModel'),
    mod.get(getModelToken(User.name) as never),
  );
  expectSame(
    "the service's member port",
    field(mod.get(DailyCheckinService as never), 'members'),
    members,
  );
}

function expectMemberPortWiredToPostgres(
  mod: { get: (token: never) => unknown },
  pool: unknown,
): void {
  const members = mod.get(DailyCheckinMemberPort as never);
  expect(members).toBeInstanceOf(PostgresDailyCheckinMemberAdapter);
  expectSame('member pool', field(members, 'pool'), pool);
  expectSame(
    "the service's member port",
    field(mod.get(DailyCheckinService as never), 'members'),
    members,
  );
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
): Promise<TestingModule> {
  const providers: Provider[] = [
    provider,
    { provide: getModelToken(DailyCheckin.name), useValue: {} },
    { provide: getModelToken(DailyCheckinFence.name), useValue: {} },
    { provide: getModelToken(Point.name), useValue: {} },
    { provide: getModelToken(User.name), useValue: {} },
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
        expectMemberPortWiredToUsers(mod);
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
      expectSame('the Point client', field(points, 'prisma'), client);
      expectSame('the transaction pool', field(transactions, 'pool'), pool);
      expectMemberPortWiredToPostgres(mod, pool);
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

  it('the Point port refuses a client that does not load, and the message names no address', async () => {
    useStore('postgres');
    jest
      .spyOn(postgresTransactionClient, 'open')
      .mockRejectedValue(
        new Error(`postgres://${USER}:${PASSWORD}@${HOST}:5432/checkin_di`),
      );
    const text = await bootFailure(() =>
      bootProvider(POINT_STORE_PORT_PROVIDER, { standIn: 'pool' }),
    );
    expect(text).toContain(POSTGRES_CLIENT_MISSING_MESSAGE);
    expectNoAddress(text);
  });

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

  // Each row port follows the resolver for every setting it refuses (#6744,
  // from the #6743 review, F1). The pool is there and the client loads, so
  // only the switch can refuse: a provider that read `process.env.DATA_STORE`
  // itself would build a MongoDB adapter, or boot on Postgres, instead.
  describe.each(ROW_PORTS)(
    '%s follows the resolver',
    (_name, provider, token, adapter) => {
      it.each(REFUSED_CHANGES)('refuses %s', async (_change, changes) => {
        usePostgresWith(changes);
        const refusal = resolverRefusal();
        const { opened } = standInClient();

        const text = await bootFailure(() =>
          bootProvider(provider, { standIn: 'pool' }),
        );

        expect(text).toContain(refusal);
        expect(opened).toEqual([]);
        expectNoAddress(text);
      });

      // The accepted setups that each refusal above differs from in one setting.
      it.each([
        ['the accepted setup', {}],
        [
          'NODE_ENV=production once POSTGRES_PRODUCTION_ENABLED=1 lifts the gate',
          { NODE_ENV: 'production', POSTGRES_PRODUCTION_ENABLED: '1' },
        ],
      ] as const)(
        'boots with the Postgres adapter on %s',
        async (_setup, changes) => {
          usePostgresWith(changes);
          const { client } = standInClient();
          const moduleRef = await bootProvider(provider, { standIn: 'pool' });
          try {
            const port = moduleRef.get(token);
            expect(port).toBeInstanceOf(adapter);
            if (port instanceof PointPostgresAdapter) {
              expectSame('the client', field(port, 'prisma'), client);
            }
          } finally {
            await moduleRef.close();
          }
        },
      );
    },
  );
});
