import {
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';

import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';

import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  redactedDriverError,
  registerCleanup,
  startLocalServer,
  startTestPostgres,
  TEST_SCHEMA_PREFIX,
} from './local-postgres';

const HOST = 'db.example.invalid';
const USER = 'fake_user';
const PASSWORD = 'fake_pw_9d2f';
const DATABASE = 'fake_db';
const ROLE = 'fake_role';
const SECRETS = [HOST, USER, PASSWORD, DATABASE, ROLE];

function driverError(code: string | undefined): Error {
  const error = Object.assign(
    new Error(
      `getaddrinfo ${code} ${HOST} for user "${USER}" password ${PASSWORD}`,
    ),
    { cause: new Error(`${HOST} ${USER} ${PASSWORD}`) },
  );
  return code ? Object.assign(error, { code }) : error;
}

/** An error as the server sends it after sign-in, full of identifiers. */
function serverError(code: string, constraint?: string): Error {
  const identifiers = `${HOST} ${USER} ${DATABASE} ${ROLE}`;
  return Object.assign(
    new Error(
      `permission denied for database ${DATABASE}; must be member of role "${ROLE}" (${HOST}, ${USER})`,
    ),
    {
      code,
      severity: 'ERROR',
      detail: `Key (${USER})=(${HOST}) exists in ${DATABASE}`,
      hint: `grant ${ROLE} to ${USER}`,
      where: `PL/pgSQL function ${identifiers}`,
      schema: DATABASE,
      table: USER,
      column: ROLE,
      routine: HOST,
      file: `${DATABASE}.c`,
      constraint,
      cause: new Error(identifiers),
    },
  );
}

const causeOf = (error: Error): unknown => (error as { cause?: unknown }).cause;

/** Everything that can be printed about an error, in one text. */
function printable(error: unknown): string {
  const value = error as Error;
  return (
    [
      value.message,
      value.stack ?? '',
      String(value),
      String(causeOf(value)),
      JSON.stringify(value),
      inspect(value, { depth: 10 }),
      inspect(value, { depth: 10, showHidden: true }),
    ]
      .join('\n')
      // The lines of the stack name this repository's files, which hold the
      // word "postgres". The stand-in's database is called that too.
      .split('\n')
      .filter((line) => !/^\s+at /.test(line))
      .join('\n')
  );
}

function expectNoSecrets(text: string, secrets: readonly string[]): void {
  for (const secret of secrets) expect(text).not.toContain(secret);
}

describe('redactedDriverError', () => {
  it.each(['ENOTFOUND', '28P01', undefined])(
    'keeps the step and the code %s, and nothing else of the driver error',
    (code) => {
      const result = redactedDriverError('the step failed', driverError(code));
      for (const text of [result.message, result.stack ?? '']) {
        expectNoSecrets(text, SECRETS);
        expect(text).toContain('the step failed');
        expect(text).toContain(code ?? 'no code');
      }
      expectNoSecrets(printable(result), SECRETS);
      expect(causeOf(result)).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain(HOST);
      expect((result as { code?: string }).code).toBe(code);
    },
  );

  it('takes a value that is not an error', () => {
    expect(redactedDriverError('the step failed', 'text').message).toBe(
      'the step failed: no code',
    );
  });
});

describe('redactedDriverError on server errors', () => {
  it.each([
    ['42501', 'uniq_market_slot'],
    ['23505', 'uniq_market_slot'],
    ['57014', undefined],
    ['22021', undefined],
  ])(
    'code %s: keeps the code and the constraint, and no identifier',
    (code, constraint) => {
      const result = redactedDriverError(
        'a statement failed',
        serverError(code, constraint),
      );
      expectNoSecrets(printable(result), SECRETS);
      expect((result as { code?: string }).code).toBe(code);
      expect((result as { constraint?: string }).constraint).toBe(constraint);
      expect((result as { sqlstateClass?: string }).sqlstateClass).toBe(
        code.slice(0, 2),
      );
      expect(causeOf(result)).toBeUndefined();
      for (const field of [
        'detail',
        'hint',
        'where',
        'schema',
        'table',
        'column',
        'routine',
        'severity',
      ]) {
        expect(field in result).toBe(false);
      }
    },
  );

  it('drops a constraint name or a code that does not look like one', () => {
    const odd = Object.assign(serverError('42501'), {
      constraint: `${USER} on ${HOST}`,
      code: `${HOST} code`,
    });
    const result = redactedDriverError('a statement failed', odd);
    expectNoSecrets(printable(result), SECRETS);
    expect((result as { code?: string }).code).toBeUndefined();
    expect((result as { constraint?: string }).constraint).toBeUndefined();
  });

  it('leaves an error it made as it is', () => {
    const first = redactedDriverError('first step', serverError('23505'));
    expect(redactedDriverError('second step', first)).toBe(first);
  });
});

describe('registerCleanup', () => {
  const events = ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const counts = () => events.map((event) => process.listenerCount(event));

  it('adds its handlers and removes them again', () => {
    const before = counts();
    const guard = registerCleanup(
      () => undefined,
      async () => undefined,
    );
    expect(counts()).toEqual(before.map((count) => count + 1));
    guard.remove();
    expect(counts()).toEqual(before);
  });

  it('does not stack listeners over repeated starts', () => {
    const before = counts();
    for (let round = 0; round < 3; round += 1) {
      registerCleanup(
        () => undefined,
        async () => undefined,
      ).remove();
    }
    expect(counts()).toEqual(before);
  });

  it('runs the cleanup once however often it is called', () => {
    const cleanUp = jest.fn();
    const guard = registerCleanup(cleanUp, async () => undefined);
    guard.cleanUp();
    guard.cleanUp();
    guard.remove();
    expect(cleanUp).toHaveBeenCalledTimes(1);
  });
});

describe('a server address that cannot be reached', () => {
  const saved = process.env.POSTGRES_TEST_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.POSTGRES_TEST_URL;
    else process.env.POSTGRES_TEST_URL = saved;
  });

  it('fails without the host, the user or the password', async () => {
    // The `.invalid` top-level domain never resolves, so nothing is contacted.
    process.env.POSTGRES_TEST_URL = `postgres://${USER}:${PASSWORD}@${HOST}:5432/${DATABASE}?sslmode=verify-full`;
    const server = await startTestPostgres();
    const failures: Error[] = [];
    failures.push(
      await server.createSchema('one').then(
        () => new Error('createSchema worked'),
        (error: Error) => error,
      ),
    );
    const pool = server.newPool();
    failures.push(
      await pool.query('SELECT 1').then(
        () => new Error('query worked'),
        (error: Error) => error,
      ),
    );
    failures.push(
      await pool.connect().then(
        () => new Error('connect worked'),
        (error: Error) => error,
      ),
    );
    for (const failure of failures) {
      expectNoSecrets(printable(failure), SECRETS);
      expect(failure.message).toContain('connecting to the test database');
      expect(causeOf(failure)).toBeUndefined();
    }
    for (const secret of SECRETS) {
      expect(inspect(pool, { depth: 6 })).not.toContain(secret);
      expect(JSON.stringify(pool)).not.toContain(secret);
    }
    // The schema was listed before its CREATE failed, so `stop` tries to drop
    // it, cannot connect, and says so without the host.
    const stopFailure = await server.stop().then(
      () => new Error('stop worked'),
      (error: Error) => error,
    );
    expect(stopFailure.message).toContain('could not be dropped');
    expect(stopFailure.message).toContain(TEST_SCHEMA_PREFIX);
    expectNoSecrets(printable(stopFailure), SECRETS);
  }, 30_000);

  it('hands a listener of the pool a redacted error event', async () => {
    process.env.POSTGRES_TEST_URL = `postgres://${USER}:${PASSWORD}@${HOST}:5432/${DATABASE}?sslmode=verify-full`;
    const server = await startTestPostgres();
    const pool = server.newPool();
    const seen: unknown[] = [];
    pool.on('error', (error) => seen.push(error));
    pool.emit('error', serverError('28000', 'uniq_market_slot'));
    expect(seen).toHaveLength(1);
    expectNoSecrets(printable(seen[0]), SECRETS);
    expect((seen[0] as { code?: string }).code).toBe('28000');
    expect((seen[0] as { constraint?: string }).constraint).toBe(
      'uniq_market_slot',
    );
    await server.stop();
  });
});

/** What a call gave back or threw, as an error, so a raw throw shows up. */
async function failureOf(run: () => unknown): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  return new Error('the call worked');
}

/** The callback form; a synchronous throw is caught and returned too. */
function failureOfCallback(
  run: (callback: (error: Error | null | undefined) => void) => void,
): Promise<Error> {
  return new Promise((resolve) => {
    try {
      run((error) => resolve(error ?? new Error('the call worked')));
    } catch (error) {
      resolve(error as Error);
    }
  });
}

describe('an address the driver cannot use', () => {
  const saved = process.env.POSTGRES_TEST_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.POSTGRES_TEST_URL;
    else process.env.POSTGRES_TEST_URL = saved;
  });
  const CERT = '/nonexistent/fake_ca.pem';
  const base = `postgres://${USER}:${PASSWORD}@${HOST}/${DATABASE}`;

  // These pass the helper's own check of the address and then make the
  // constructor of the driver's client throw, before any promise exists.
  it.each([
    ['a non-numeric port', `${base}?sslmode=verify-full&port=abc`, ['abc']],
    [
      'an unreadable sslrootcert',
      `${base}?sslmode=verify-full&sslrootcert=${CERT}`,
      [CERT, 'fake_ca', '/nonexistent'],
    ],
    [
      'a bad sslnegotiation value',
      `${base}?sslmode=verify-full&sslnegotiation=fake_neg`,
      ['fake_neg'],
    ],
  ])(
    'a synchronous throw of the driver (%s) prints nothing of the address',
    async (_label, url, extra) => {
      process.env.POSTGRES_TEST_URL = url;
      const server = await startTestPostgres();
      const pool = server.newPool();
      const failures = [
        await failureOf(() => pool.connect()),
        await failureOfCallback((callback) => {
          pool.connect(callback as never);
        }),
        await failureOf(() => pool.query('SELECT 1')),
        await failureOfCallback((callback) => {
          pool.query('SELECT 1', callback as never);
        }),
        await failureOf(() => server.createSchema('one')),
        await failureOf(() => server.stop()),
      ];
      for (const failure of failures) {
        expect(typeof failure.message).toBe('string');
        expect(failure.message).not.toBe('the call worked');
        expectNoSecrets(printable(failure), [...SECRETS, ...extra]);
        expect(causeOf(failure)).toBeUndefined();
      }
      for (const failure of failures.slice(0, 5)) {
        expect(failure.message).toContain('connecting to the test database');
      }
    },
    30_000,
  );

  it.each([
    [
      'a non-numeric port in the authority',
      `postgres://${USER}:${PASSWORD}@${HOST}:abc/${DATABASE}?sslmode=verify-full`,
    ],
    ['text that is not a URL', `${USER} ${PASSWORD} ${HOST} ${DATABASE}`],
    [
      'another scheme',
      `http://${USER}:${PASSWORD}@${HOST}/${DATABASE}?sslmode=verify-full`,
    ],
  ])('refuses %s with a fixed message', async (_label, url) => {
    process.env.POSTGRES_TEST_URL = url;
    for (const failure of [
      await failureOf(() => postgresTestSkipReason()),
      await failureOf(() => startTestPostgres()),
    ]) {
      expect(failure.message).toBe(
        'POSTGRES_TEST_URL is not a postgres:// or postgresql:// URL',
      );
      expectNoSecrets(printable(failure), [...SECRETS, 'abc']);
    }
  });
});

describe('POSTGRES_TEST_URL that is empty', () => {
  const saved = process.env.POSTGRES_TEST_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.POSTGRES_TEST_URL;
    else process.env.POSTGRES_TEST_URL = saved;
  });

  it.each(['', '   ', '\n', ' \r\n\t '])(
    'fails, and does not fall back to a local server (%j)',
    async (value) => {
      process.env.POSTGRES_TEST_URL = value;
      const asked = await failureOf(() => postgresTestSkipReason());
      expect(asked.message).toBe('POSTGRES_TEST_URL is set but empty');
      const started = await failureOf(() => startTestPostgres());
      expect(started.message).toBe('POSTGRES_TEST_URL is set but empty');
      expect(
        await failureOf(() => externalPostgresConfigured()),
      ).toHaveProperty('message', 'POSTGRES_TEST_URL is set but empty');
    },
  );

  it('is not an error when the variable is absent', () => {
    delete process.env.POSTGRES_TEST_URL;
    expect(externalPostgresConfigured()).toBe(false);
  });
});

describe('POSTGRES_TEST_URL without TLS', () => {
  const saved = process.env.POSTGRES_TEST_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.POSTGRES_TEST_URL;
    else process.env.POSTGRES_TEST_URL = saved;
  });
  const base = `postgres://${USER}:${PASSWORD}@${HOST}:5432/${DATABASE}`;
  const REFUSED = [
    '',
    '?sslmode=disable',
    '?sslmode=allow',
    '?sslmode=prefer',
    '?sslmode=no-verify',
    '?sslmode=REQUIRE',
    '?sslmode=',
    '?ssl=true',
    '?sslmode=require&sslmode=disable',
    '?sslmode=disable&sslmode=require',
  ];

  it.each(REFUSED)(
    'refuses %j with a message that names the rule only',
    async (query) => {
      process.env.POSTGRES_TEST_URL = `${base}${query}`;
      for (const failure of [
        await failureOf(() => postgresTestSkipReason()),
        await failureOf(() => startTestPostgres()),
      ]) {
        expect(failure.message).toMatch(/must carry sslmode=require/);
        expectNoSecrets(printable(failure), SECRETS);
      }
    },
  );

  // Third security review: the driver fills a missing host, user or password
  // from PGHOST, PGUSER, PGPASSWORD or a password file, so an incomplete
  // string could reach another server. It is refused.
  it.each([
    `postgres:///${DATABASE}?sslmode=verify-full`,
    `postgres://${HOST}:5432/${DATABASE}?sslmode=verify-full`,
    `postgres://${USER}@${HOST}:5432/${DATABASE}?sslmode=verify-full`,
    `postgres://:${PASSWORD}@${HOST}:5432/${DATABASE}?sslmode=verify-full`,
    // No database: the driver would take PGDATABASE, or the user's name.
    `postgres://${USER}:${PASSWORD}@${HOST}:5432?sslmode=verify-full`,
    `postgres://${USER}:${PASSWORD}@${HOST}:5432/?sslmode=verify-full`,
  ])(
    'refuses an incomplete string (case %#): host, user, password and database must all be there',
    async (url) => {
      process.env.POSTGRES_TEST_URL = url;
      for (const failure of [
        await failureOf(() => postgresTestSkipReason()),
        await failureOf(() => startTestPostgres()),
      ]) {
        expect(failure.message).toMatch(
          /must name a host, a user, a password and a database/,
        );
        expectNoSecrets(printable(failure), SECRETS);
      }
    },
  );

  // Fourth security review: with NODE_TLS_REJECT_UNAUTHORIZED=0 Node skips
  // the certificate check whatever the string says. The run is refused.
  it('refuses to run against a named server while Node is told not to check certificates', async () => {
    const savedTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      process.env.POSTGRES_TEST_URL = `${base}?sslmode=verify-full`;
      for (const failure of [
        await failureOf(() => postgresTestSkipReason()),
        await failureOf(() => startTestPostgres()),
      ]) {
        expect(failure.message).toMatch(/NODE_TLS_REJECT_UNAUTHORIZED/);
        expectNoSecrets(printable(failure), SECRETS);
      }
    } finally {
      if (savedTls === undefined)
        delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = savedTls;
    }
  });

  // Second security review: `uselibpqcompat` makes the driver read `require`
  // as "encrypt, but do not check the certificate". Any use of it is refused.
  it.each([
    '?sslmode=require&uselibpqcompat=true',
    '?sslmode=verify-full&uselibpqcompat=true',
    '?uselibpqcompat=false&sslmode=verify-full',
    '?sslmode=verify-ca&uselibpqcompat',
  ])(
    'refuses %j: the libpq compatibility switch is not allowed',
    async (query) => {
      process.env.POSTGRES_TEST_URL = `${base}${query}`;
      for (const failure of [
        await failureOf(() => postgresTestSkipReason()),
        await failureOf(() => startTestPostgres()),
      ]) {
        expect(failure.message).toMatch(/must not carry uselibpqcompat/);
        expectNoSecrets(printable(failure), SECRETS);
      }
    },
  );

  it.each(['require', 'verify-ca', 'verify-full'])(
    'accepts sslmode=%s, and no driver warning holds the address',
    async (mode) => {
      const warnings = jest
        .spyOn(process, 'emitWarning')
        .mockImplementation(() => undefined);
      try {
        process.env.POSTGRES_TEST_URL = `${base}?sslmode=${mode}`;
        expect(postgresTestSkipReason()).toBeNull();
        const server = await startTestPostgres();
        expect(server.source).toBe('url');
        const failure = await failureOf(() =>
          server.newPool().query('SELECT 1'),
        );
        // Nothing resolves under `.invalid`, so this fails, redacted.
        expect(failure.message).toContain('connecting to the test database');
        expectNoSecrets(printable(failure), SECRETS);
        for (const call of warnings.mock.calls) {
          expectNoSecrets(String(call[0]), SECRETS);
        }
        await failureOf(() => server.stop());
      } finally {
        warnings.mockRestore();
      }
    },
    30_000,
  );
});

const withoutUrl = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  delete env.POSTGRES_TEST_URL;
  return env;
};
const hasBinaries = postgresTestSkipReason(withoutUrl()) === null;
const describeServer = hasBinaries ? describe : describe.skip;

/** The parts of a connection string, to look for in what is printed. */
function partsOf(url: string): {
  host: string;
  port: string;
  user: string;
  password: string;
  database: string;
} {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: parsed.port,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.slice(1),
  };
}

/**
 * Runs `run` with `POSTGRES_TEST_URL` set to the address of a throwaway server
 * of its own, so the helper takes the path it takes for a hosted server. The
 * variable is put back afterwards and the server is removed.
 */
async function withStandIn(
  run: (standIn: ReturnType<typeof partsOf>) => Promise<void>,
): Promise<void> {
  const saved = process.env.POSTGRES_TEST_URL;
  const local = await startLocalServer(
    process.env.PG18_BIN ?? '/opt/homebrew/opt/postgresql@18/bin',
  );
  try {
    process.env.POSTGRES_TEST_URL = local.url;
    await run(partsOf(local.url));
  } finally {
    if (saved === undefined) delete process.env.POSTGRES_TEST_URL;
    else process.env.POSTGRES_TEST_URL = saved;
    await local.stop();
  }
}

describeServer('external mode against a throwaway stand-in server', () => {
  jest.setTimeout(90_000);

  it('prints nothing of the server in any error, pool or client', async () => {
    await withStandIn(async (standIn) => {
      const server = await startTestPostgres();
      expect(server.source).toBe('url');
      try {
        const schema = await server.createSchema('redact');
        const pool = server.newPool(2);
        await pool.query(
          `CREATE TABLE "${schema}".redaction_probe (k text CONSTRAINT redaction_probe_key UNIQUE)`,
        );
        await pool.query(
          `INSERT INTO "${schema}".redaction_probe VALUES ('fake_secret_value')`,
        );
        const identifiers = [
          'fake_secret_table',
          'fake_secret_value',
          schema,
          ROLE,
        ];
        const everything = [
          ...identifiers,
          standIn.host,
          standIn.user,
          standIn.password,
          standIn.database,
        ];

        // The stand-in does put the identifier in its own error, so the
        // absence below is the redaction's work.
        const rawClient = new pg.Client({
          connectionString: process.env.POSTGRES_TEST_URL,
        });
        await rawClient.connect();
        const raw = await rawClient
          .query('SELECT * FROM fake_secret_table')
          .then(
            () => new Error('raw query worked'),
            (error: Error) => error,
          );
        await rawClient.end();
        expect(raw.message).toContain('fake_secret_table');

        const missing = 'SELECT * FROM fake_secret_table';
        const duplicate = `INSERT INTO "${schema}".redaction_probe VALUES ('fake_secret_value')`;
        const badRole = `SET ROLE ${ROLE}`;
        const cases: Array<[string, string, string, string | undefined]> = [
          ['missing table', missing, '42P01', undefined],
          ['unique violation', duplicate, '23505', 'redaction_probe_key'],
          ['missing role', badRole, '22023', undefined],
        ];

        const kyselyPool = server.newPool(2);
        const db = new Kysely<unknown>({
          dialect: new PostgresDialect({ pool: kyselyPool }),
        });

        const failures: Array<[string, Error, string, string | undefined]> = [];
        const catchError = (work: Promise<unknown>): Promise<Error> =>
          work.then(
            () => new Error('the statement worked'),
            (error: Error) => error,
          );
        for (const [label, text, code, constraint] of cases) {
          failures.push([
            `pool query, ${label}`,
            await catchError(pool.query(text)),
            code,
            constraint,
          ]);
          const client = await pool.connect();
          failures.push([
            `checked-out client, ${label}`,
            await catchError(client.query(text)),
            code,
            constraint,
          ]);
          failures.push([
            `client with a callback, ${label}`,
            await new Promise<Error>((resolve) => {
              client.query(text, (error) =>
                resolve(error ?? new Error('the statement worked')),
              );
            }),
            code,
            constraint,
          ]);
          client.release(true);
          failures.push([
            `pool query with a callback, ${label}`,
            await new Promise<Error>((resolve) => {
              pool.query(text, (error) =>
                resolve(error ?? new Error('the statement worked')),
              );
            }),
            code,
            constraint,
          ]);
          failures.push([
            `Kysely, ${label}`,
            await catchError(sql.raw(text).execute(db)),
            code,
            constraint,
          ]);
          // A transaction in Kysely: the failure inside it, not only outside.
          failures.push([
            `Kysely transaction, ${label}`,
            await catchError(
              db.transaction().execute((trx) => sql.raw(text).execute(trx)),
            ),
            code,
            constraint,
          ]);
        }

        for (const [label, error, code, constraint] of failures) {
          const text = printable(error);
          expectNoSecrets(text, everything);
          expect([label, (error as { code?: string }).code]).toEqual([
            label,
            code,
          ]);
          expect([
            label,
            (error as { constraint?: string }).constraint,
          ]).toEqual([label, constraint]);
          expect(causeOf(error)).toBeUndefined();
        }
        expect(failures).toHaveLength(cases.length * 6);

        // A pool with a live client, and the client, print as labels.
        const client = await pool.connect();
        try {
          const shown = [
            inspect(pool, { depth: 8, showHidden: true }),
            inspect(client, { depth: 8, showHidden: true }),
            JSON.stringify(pool),
            JSON.stringify(client),
            inspect(kyselyPool, { depth: 8 }),
          ].join('\n');
          for (const part of Object.values(standIn)) {
            expect(shown).not.toContain(part);
          }
          expect(inspect(pool)).toBe('[test database pool]');
          expect(inspect(client)).toBe('[test database client]');
          // An `error` event of the client reaches a listener redacted.
          const seen: unknown[] = [];
          client.on('error', (error) => seen.push(error));
          client.emit('error', serverError('08006', 'uniq_market_slot'));
          expect(seen).toHaveLength(1);
          expectNoSecrets(printable(seen[0]), SECRETS);
          expect((seen[0] as { code?: string }).code).toBe('08006');
          // A streamed statement is refused, with no server text.
          expect(() => client.query(new pg.Query('SELECT 1') as never)).toThrow(
            /not supported/,
          );
        } finally {
          client.release(true);
        }

        // The public value carries no address.
        const publicText = [
          inspect(server, { depth: 6, showHidden: true }),
          JSON.stringify(server),
          Object.keys(server).join(','),
        ].join('\n');
        for (const part of Object.values(standIn)) {
          expect(publicText).not.toContain(part);
        }
        await db.destroy();
      } finally {
        await server.stop();
      }
    });
  });

  it('cuts a trailing newline off the value and still connects', async () => {
    for (const tail of ['\n', '\r\n', '  \n']) {
      await withStandIn(async () => {
        process.env.POSTGRES_TEST_URL = `${process.env.POSTGRES_TEST_URL}${tail}`;
        const server = await startTestPostgres();
        try {
          const schema = await server.createSchema('trim');
          expect(schema.startsWith(TEST_SCHEMA_PREFIX)).toBe(true);
        } finally {
          await server.stop();
        }
      });
    }
  });

  it('gives up on a clean-up that waits on a lock, and lists the schema', async () => {
    await withStandIn(async () => {
      const server = await startTestPostgres({ stopDeadlineMs: 1_500 });
      const schema = await server.createSchema('locked');
      const pool = server.newPool(1);
      await pool.query(`CREATE TABLE "${schema}".held (k int)`);
      // A transaction of another client holds a lock that DROP SCHEMA needs.
      const holder = new pg.Client({
        connectionString: process.env.POSTGRES_TEST_URL,
      });
      await holder.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(`LOCK TABLE "${schema}".held IN ACCESS SHARE MODE`);
        const started = Date.now();
        const failure = await failureOf(() => server.stop());
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(failure.message).toContain('clean-up did not finish');
        expect(failure.message).toContain('see the runbook');
        expect(failure.message).toContain(schema);
        // The stand-in's user is `chrome_test` and its database `postgres`.
        // Both are in the message's fixed text (the schema prefix and the
        // runbook name), so only the host, port and password are checked.
        const address = partsOf(process.env.POSTGRES_TEST_URL as string);
        expectNoSecrets(printable(failure), [
          address.host,
          address.port,
          address.password,
        ]);
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        await holder.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await holder.end();
      }
      const left = new pg.Client({
        connectionString: process.env.POSTGRES_TEST_URL,
      });
      await left.connect();
      const rows = await left.query(
        `SELECT count(*)::int AS n FROM pg_namespace WHERE nspname LIKE '${TEST_SCHEMA_PREFIX}%'`,
      );
      await left.end();
      expect(rows.rows[0].n).toBe(0);
    });
  }, 60_000);

  it('drops its schemas, and only its schemas', async () => {
    await withStandIn(async () => {
      const server = await startTestPostgres();
      const pool = server.newPool(1);
      const before = await pool.query(
        `SELECT count(*)::int AS n FROM pg_namespace WHERE nspname LIKE '${TEST_SCHEMA_PREFIX}%'`,
      );
      expect(before.rows[0].n).toBe(0);
      const schema = await server.createSchema('droptest');
      expect(schema.startsWith(TEST_SCHEMA_PREFIX)).toBe(true);
      await server.stop();
      const other = await startTestPostgres();
      const after = await other
        .newPool(1)
        .query(
          `SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = '${schema}'`,
        );
      expect(after.rows[0].n).toBe(0);
      await other.stop();
    });
  });
});

/** Waits for a child to end, or `ms` to pass. */
function waitForExit(
  child: ChildProcessWithoutNullStreams,
  ms: number,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

describeServer('a throwaway server and a signal', () => {
  it.each(['SIGTERM', 'SIGHUP'] as const)(
    'is removed when the process gets %s',
    async (signal) => {
      const temp = mkdtempSync(path.join(os.tmpdir(), 'pg-signal-test-'));
      let child: ChildProcessWithoutNullStreams | undefined;
      const postgresLines = () =>
        spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
          .stdout.split('\n')
          .filter((line) => line.includes(`postgres -D ${temp}`));
      try {
        const helper = path.join(__dirname, 'local-postgres.ts');
        const script = `
          const { startTestPostgres } = await import(${JSON.stringify(helper)});
          const server = await startTestPostgres();
          await server.createSchema('signal');
          console.log('ready');
          setInterval(() => undefined, 1000);
        `;
        child = spawn(process.execPath, ['--input-type=module', '-e', script], {
          env: { ...withoutUrl(), TMPDIR: temp },
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        const started = child;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('no start')), 40_000);
          started.stdout.on('data', (chunk: Buffer) => {
            if (chunk.toString().includes('ready')) {
              clearTimeout(timer);
              resolve();
            }
          });
          started.once('exit', () => reject(new Error('child ended early')));
        });
        const folders = readdirSync(temp);
        expect(folders).toHaveLength(1);
        const dir = path.join(temp, folders[0]);
        const running = () =>
          postgresLines().filter((line) => line.includes(`postgres -D ${dir}`))
            .length;
        expect(running()).toBeGreaterThan(0);

        const ended = new Promise<string | null>((resolve) =>
          started.once('exit', (_code, received) => resolve(received)),
        );
        started.kill(signal);
        // The process still ends with the signal's own status.
        await expect(ended).resolves.toBe(signal);
        // The postmaster may need a moment to go.
        for (let wait = 0; wait < 50 && running() > 0; wait += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(running()).toBe(0);
        expect(existsSync(dir)).toBe(false);
      } finally {
        // Whatever failed above (an assertion, the start timeout), the child
        // does not outlive the test. SIGTERM first: the helper's own handler
        // then removes its server. If the child is still there, SIGKILL it and
        // wait for it, then stop any server left in this test's own temp
        // folder. Only then is the folder removed.
        if (child && child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM');
          await waitForExit(child, 15_000);
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
            await waitForExit(child, 5_000);
          }
        }
        for (const line of postgresLines()) {
          const pid = Number(line.trim().split(/\s+/)[0]);
          if (Number.isInteger(pid) && pid > 0) {
            try {
              // SIGQUIT is the immediate shutdown that takes the backends too.
              process.kill(pid, 'SIGQUIT');
            } catch {
              // Already gone.
            }
          }
        }
        for (let wait = 0; wait < 30 && postgresLines().length > 0; wait += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        rmSync(temp, { recursive: true, force: true });
      }
    },
    90_000,
  );
});
