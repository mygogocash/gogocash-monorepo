import { inspect } from 'node:util';
import net from 'node:net';

import { Logger } from '@nestjs/common';

import pg from 'pg';
import { createPostgresPool } from './postgres-pool';

const SECRET_USER = 'neon_secret_user_91a7';
const SECRET_PASS = 'Sup3rS3cretPgP4ss_4f8b';
const SECRET_HOST = 'ep-secret-pooler-7c2d.us-east-2.aws.neon.tech';
const DATABASE = 'gogocash';

const url = (query: string) =>
  `postgres://${SECRET_USER}:${SECRET_PASS}@${SECRET_HOST}:5432/${DATABASE}?${query}`;
const GOOD_URL = url('sslmode=require&channel_binding=require');

const ESCAPE_MESSAGE =
  'POSTGRES_URL must not hold a space or a bad percent escape: the driver would read it another way';
const KEYS_MESSAGE =
  'POSTGRES_URL may carry only sslmode and channel_binding in its query: anything else is refused';
const INCOMPLETE_MESSAGE =
  'POSTGRES_URL must name a host, a user, a password and a database';
const NODE_TLS_MESSAGE =
  'NODE_TLS_REJECT_UNAUTHORIZED=0 is set: Postgres will not connect without checking the certificate';

const SECRETS = [SECRET_USER, SECRET_PASS, SECRET_HOST, GOOD_URL];

function assertNoSecrets(
  text: string,
  extraTokens: readonly string[] = [],
): void {
  for (const token of [...SECRETS, ...extraTokens]) {
    expect(text).not.toContain(token);
  }
  expect(text).not.toContain('postgres://');
  expect(text).not.toContain('postgresql://');
}

describe('Postgres pool from the checked settings', () => {
  const constructed: pg.PoolConfig[] = [];
  let connect: jest.SpiedFunction<typeof net.Socket.prototype.connect>;
  let poolSpy: jest.SpyInstance<pg.Pool, [config?: pg.PoolConfig]>;

  beforeEach(() => {
    constructed.length = 0;
    connect = jest
      .spyOn(net.Socket.prototype, 'connect')
      .mockImplementation(() => {
        throw new Error('the pool tried to open a socket');
      });
    poolSpy = jest
      .spyOn(pg, 'Pool')
      .mockImplementation((config?: pg.PoolConfig) => {
        constructed.push({ ...(config ?? {}) });
        const fake = {
          on() {
            return fake;
          },
          end: async () => undefined,
        };
        return fake as unknown as pg.Pool;
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function postgresEnv(
    overrides: Record<string, string | undefined> = {},
  ): NodeJS.ProcessEnv {
    return {
      DATA_STORE: 'postgres',
      POSTGRES_URL: GOOD_URL,
      ...overrides,
    };
  }

  it('does not construct a pool when DATA_STORE is mongo', () => {
    const pool = createPostgresPool({
      DATA_STORE: 'mongo',
      POSTGRES_URL: GOOD_URL,
      POSTGRES_POOL_SIZE: '4',
    });
    expect(pool).toBeNull();
    expect(constructed).toHaveLength(0);
    expect(connect).not.toHaveBeenCalled();
  });

  it('builds the pool from the validated settings and not from the raw URL', () => {
    const pool = createPostgresPool(
      postgresEnv({
        POSTGRES_POOL_SIZE: '7',
        POSTGRES_STATEMENT_TIMEOUT_MS: '2500',
        POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS: '4000',
      }),
    );
    expect(pool).not.toBeNull();
    expect(constructed).toHaveLength(1);
    const options = constructed[0];
    expect(options.connectionString).toBeUndefined();
    expect(options.max).toBe(7);
    expect(options.statement_timeout).toBe(2500);
    expect(options.idle_in_transaction_session_timeout).toBe(4000);
    expect(options.ssl).toEqual({ rejectUnauthorized: true });
    expect(
      (options as { enableChannelBinding?: boolean }).enableChannelBinding,
    ).toBe(true);
    expect(options.host).toBe(SECRET_HOST);
    expect(options.user).toBe(SECRET_USER);
    expect(options.database).toBe(DATABASE);
    expect(options.port).toBe(5432);
    expect(options.password).toBe(SECRET_PASS);
    expect(connect).not.toHaveBeenCalled();

    const client = new pg.Client(options);
    const parameters = (
      client as unknown as {
        connectionParameters: {
          statement_timeout: unknown;
          idle_in_transaction_session_timeout: unknown;
          ssl: { rejectUnauthorized?: boolean };
          host: string;
          user: string;
          database: string;
        };
      }
    ).connectionParameters;
    expect(parameters.statement_timeout).toBe(2500);
    expect(parameters.idle_in_transaction_session_timeout).toBe(4000);
    expect(parameters.ssl).toEqual({ rejectUnauthorized: true });
    expect(parameters.host).toBe(SECRET_HOST);
    expect(parameters.user).toBe(SECRET_USER);
    expect(parameters.database).toBe(DATABASE);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(['disable', 'no-verify'] as const)(
    'keeps TLS verified and uses the URL host when PGSSLMODE=%s and PGHOST are set',
    (pgSslMode) => {
      const savedSslMode = process.env.PGSSLMODE;
      const savedHost = process.env.PGHOST;
      const overrideHost = 'other.example.invalid';
      process.env.PGSSLMODE = pgSslMode;
      process.env.PGHOST = overrideHost;
      try {
        const pool = createPostgresPool(
          postgresEnv({ PGSSLMODE: pgSslMode, PGHOST: overrideHost }),
        );
        expect(pool).not.toBeNull();
        expect(constructed).toHaveLength(1);
        const options = constructed[0];
        expect(options.ssl).toEqual({ rejectUnauthorized: true });
        expect(options.host).toBe(SECRET_HOST);

        const client = new pg.Client(options);
        const parameters = (
          client as unknown as {
            connectionParameters: {
              ssl: { rejectUnauthorized?: boolean } | boolean;
              host: string;
            };
          }
        ).connectionParameters;
        expect(parameters.ssl).toEqual({ rejectUnauthorized: true });
        expect(parameters.host).toBe(SECRET_HOST);
        expect(connect).not.toHaveBeenCalled();
      } finally {
        if (savedSslMode === undefined) delete process.env.PGSSLMODE;
        else process.env.PGSSLMODE = savedSslMode;
        if (savedHost === undefined) delete process.env.PGHOST;
        else process.env.PGHOST = savedHost;
      }
    },
  );

  it('survives an error emitted on the built pool without throwing or crashing', async () => {
    poolSpy.mockRestore();
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => {
      uncaught.push(error);
    };
    process.on('uncaughtException', onUncaught);
    let pool: pg.Pool | null = null;
    try {
      pool = createPostgresPool(postgresEnv());
      expect(pool).not.toBeNull();
      expect(() => {
        pool?.emit('error', new Error('idle connection closed'));
      }).not.toThrow();
      expect(uncaught).toHaveLength(0);
      expect(connect).not.toHaveBeenCalled();
    } finally {
      process.off('uncaughtException', onUncaught);
      await pool?.end();
    }
  });

  it.each([
    [
      'an encoded sslmode key followed by a space',
      `${url('ssl%6Dode=require')}&channel_binding=require x`,
      ESCAPE_MESSAGE,
    ],
    [
      'a bad percent escape',
      url('sslmode=require&channel_binding=%zz'),
      ESCAPE_MESSAGE,
    ],
  ])('refuses %s before any connection', (_label, rawUrl, message) => {
    expect(() =>
      createPostgresPool(postgresEnv({ POSTGRES_URL: rawUrl })),
    ).toThrow(message);
    expect(constructed).toHaveLength(0);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    ['statement_timeout', 'statement_timeout=0'],
    [
      'idle_in_transaction_session_timeout',
      'idle_in_transaction_session_timeout=0',
    ],
    ['options', 'options=-c%20statement_timeout%3D0'],
    ['uselibpqcompat', 'uselibpqcompat=true'],
    ['host', 'host=other.example.invalid'],
  ])(
    'refuses the query key %s that would override the pool',
    (_label, extra) => {
      expect(() =>
        createPostgresPool(
          postgresEnv({ POSTGRES_URL: url(`sslmode=require&${extra}`) }),
        ),
      ).toThrow(KEYS_MESSAGE);
      expect(constructed).toHaveLength(0);
      expect(connect).not.toHaveBeenCalled();
    },
  );

  it('refuses a URL that leaves the password for the shell to fill in', () => {
    expect(() =>
      createPostgresPool(
        postgresEnv({
          POSTGRES_URL: `postgres://${SECRET_USER}@${SECRET_HOST}/${DATABASE}?sslmode=require`,
        }),
      ),
    ).toThrow(INCOMPLETE_MESSAGE);
    expect(constructed).toHaveLength(0);
    expect(connect).not.toHaveBeenCalled();
  });

  it('refuses to build a pool when certificate checks are switched off', () => {
    expect(() =>
      createPostgresPool(postgresEnv({ NODE_TLS_REJECT_UNAUTHORIZED: '0' })),
    ).toThrow(NODE_TLS_MESSAGE);
    expect(constructed).toHaveLength(0);
    expect(connect).not.toHaveBeenCalled();
  });

  it('accepts an encoded sslmode the driver agrees with and still checks the certificate', () => {
    createPostgresPool(
      postgresEnv({
        POSTGRES_URL: `${url('ssl%6Dode=require')} `,
      }),
    );
    expect(constructed).toHaveLength(1);
    expect(constructed[0].connectionString).toBeUndefined();
    expect(constructed[0].ssl).toEqual({ rejectUnauthorized: true });
    expect(constructed[0].host).toBe(SECRET_HOST);
    expect(connect).not.toHaveBeenCalled();
  });

  it('never writes the URL, user, password or host at any log level or on stdout or stderr', () => {
    const captured: unknown[][] = [];
    const record = (...args: unknown[]) => {
      captured.push(args);
    };
    for (const method of [
      'log',
      'error',
      'warn',
      'debug',
      'verbose',
      'fatal',
    ] as const) {
      jest.spyOn(Logger, method).mockImplementation(record);
      jest.spyOn(Logger.prototype, method).mockImplementation(record);
    }
    for (const method of ['log', 'error', 'warn', 'info', 'debug'] as const) {
      jest.spyOn(console, method).mockImplementation(record);
    }
    const writes: string[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      jest.spyOn(stream, 'write').mockImplementation((chunk: unknown) => {
        writes.push(String(chunk));
        return true;
      });
    }

    const encodedSocketHost = '%2Ftmp%2Ffake_sock';
    const decodedSocketHost = '/tmp/fake_sock';
    const encodedSocketUrl = `postgres://${SECRET_USER}:${SECRET_PASS}@${encodedSocketHost}:5432/${DATABASE}?sslmode=require`;
    const badPasswordUrl = `postgres://${SECRET_USER}:${SECRET_PASS}%C3%28@${SECRET_HOST}:5432/${DATABASE}?sslmode=require`;
    const portZeroUrl = `postgres://${SECRET_USER}:${SECRET_PASS}@${SECRET_HOST}:0/${DATABASE}?sslmode=require`;
    const extraTokens = [
      encodedSocketHost,
      encodedSocketHost.toLowerCase(),
      decodedSocketHost,
      '%C3%28',
      encodedSocketUrl,
      badPasswordUrl,
      portZeroUrl,
    ];

    for (const env of [
      postgresEnv(),
      { DATA_STORE: 'mongo', POSTGRES_URL: GOOD_URL },
    ] satisfies Array<Record<string, string | undefined>>) {
      createPostgresPool(env);
    }

    const refusedCases: Array<Record<string, string | undefined>> = [
      postgresEnv({ POSTGRES_URL: url('sslmode=require&statement_timeout=0') }),
      postgresEnv({ POSTGRES_URL: url('sslmode=require&channel_binding=%zz') }),
      postgresEnv({ POSTGRES_URL: encodedSocketUrl }),
      postgresEnv({ POSTGRES_URL: badPasswordUrl }),
      postgresEnv({ POSTGRES_URL: portZeroUrl }),
    ];
    for (const env of refusedCases) {
      let caught: unknown;
      try {
        createPostgresPool(env);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      assertNoSecrets(inspect(caught, { depth: 6 }), extraTokens);
      if (caught instanceof Error) {
        assertNoSecrets(caught.message, extraTokens);
        assertNoSecrets(caught.stack ?? '', extraTokens);
      }
    }
    assertNoSecrets(inspect(captured, { depth: 6 }), extraTokens);
    assertNoSecrets(writes.join('\n'), extraTokens);
    expect(connect).not.toHaveBeenCalled();
  });
});
