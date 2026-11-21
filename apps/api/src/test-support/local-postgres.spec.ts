import {
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';

import pg from 'pg';

import {
  externalPostgresConfigured,
  postgresTestBin,
  postgresTestSkipReason,
  redactedDriverError,
  registerCleanup,
  startLocalServer,
  startTestPostgres,
  TEST_SCHEMA_PREFIX,
} from './local-postgres';
import { prismaOnPool } from './prisma-on-pool';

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
    'code %s: keeps the code, the severity and the constraint, and drops detail',
    (code, constraint) => {
      const result = redactedDriverError(
        'a statement failed',
        serverError(code, constraint),
      );
      expectNoSecrets(printable(result), SECRETS);
      expect((result as { code?: string }).code).toBe(code);
      expect((result as { severity?: string }).severity).toBe('ERROR');
      expect((result as { constraint?: string }).constraint).toBe(constraint);
      expect((result as { sqlstateClass?: string }).sqlstateClass).toBe(
        code.slice(0, 2),
      );
      expect(causeOf(result)).toBeUndefined();
      expect((result as { detail?: string }).detail).toBeUndefined();
      for (const field of [
        'detail',
        'hint',
        'where',
        'schema',
        'table',
        'column',
        'routine',
      ]) {
        expect(field in result).toBe(false);
      }
    },
  );

  it('keeps a fixed severity word and drops any other severity', () => {
    const kept = redactedDriverError(
      'a statement failed',
      Object.assign(serverError('23505'), { severity: 'WARNING' }),
    );
    expect((kept as { severity?: string }).severity).toBe('WARNING');
    const dropped = redactedDriverError(
      'a statement failed',
      Object.assign(serverError('23505'), { severity: `${HOST} SECRET` }),
    );
    expect((dropped as { severity?: string }).severity).toBeUndefined();
    expectNoSecrets(printable(dropped), SECRETS);
  });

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
  const base = `postgres://${USER}:${PASSWORD}@${HOST}/${DATABASE}`;

  // The string no longer carries anything but `sslmode` and `channel_binding`,
  // so the driver's constructor cannot be made to throw from the string. An
  // environment variable it reads can: a bad PGSSLNEGOTIATION throws before
  // any promise exists, and the helper's guard must still redact it.
  it('a synchronous throw of the driver prints nothing of the address', async () => {
    const savedNegotiation = process.env.PGSSLNEGOTIATION;
    try {
      process.env.POSTGRES_TEST_URL = `${base}?sslmode=verify-full`;
      const server = await startTestPostgres();
      // Set after the start: a hosted run refuses the variable up front, but
      // the driver reads it again whenever a client is built.
      process.env.PGSSLNEGOTIATION = 'fake_neg';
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
        expectNoSecrets(printable(failure), [...SECRETS, 'fake_neg']);
        expect(causeOf(failure)).toBeUndefined();
      }
      for (const failure of failures.slice(0, 5)) {
        expect(failure.message).toContain('connecting to the test database');
      }
    } finally {
      if (savedNegotiation === undefined) delete process.env.PGSSLNEGOTIATION;
      else process.env.PGSSLNEGOTIATION = savedNegotiation;
    }
  }, 30_000);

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

  // Review follow-up (#6602): libpq variables the driver reads that change the
  // session or the wire protocol. A hosted run refuses them; the message names
  // the variable, never its value.
  const REFUSED_PG_VARIABLES = [
    'PGOPTIONS',
    'PGREPLICATION',
    'PGBINARY',
    'PGCLIENT_ENCODING',
    'PGSSLNEGOTIATION',
  ] as const;

  it.each(REFUSED_PG_VARIABLES)(
    'refuses to run against a named server while %s is set, naming the variable and not its value',
    async (name) => {
      const saved = process.env[name];
      process.env[name] = 'fake_value_7c41';
      try {
        process.env.POSTGRES_TEST_URL = `${base}?sslmode=verify-full`;
        for (const failure of [
          await failureOf(() => postgresTestSkipReason()),
          await failureOf(() => startTestPostgres()),
        ]) {
          expect(failure.message).toContain(name);
          expect(failure.message).toMatch(/unset it/);
          expectNoSecrets(printable(failure), [...SECRETS, 'fake_value_7c41']);
        }
      } finally {
        if (saved === undefined) delete process.env[name];
        else process.env[name] = saved;
      }
    },
  );

  it.each(REFUSED_PG_VARIABLES)(
    'does not refuse an empty %s in a hosted run',
    (name) => {
      const saved = process.env[name];
      process.env[name] = '';
      try {
        process.env.POSTGRES_TEST_URL = `${base}?sslmode=verify-full`;
        expect(postgresTestSkipReason()).toBeNull();
      } finally {
        if (saved === undefined) delete process.env[name];
        else process.env[name] = saved;
      }
    },
  );

  it('leaves the local server alone when those variables are set and no server is named', () => {
    const env: NodeJS.ProcessEnv = {
      POSTGRES_TEST_BIN: path.join(os.tmpdir(), 'no-such-postgres-bin'),
    };
    for (const name of REFUSED_PG_VARIABLES) env[name] = 'fake_value_7c41';
    const reason = postgresTestSkipReason(env);
    expect(reason).toMatch(
      /^no PostgreSQL 19 binaries in .* \(set POSTGRES_TEST_BIN, /,
    );
    expect(externalPostgresConfigured(env)).toBe(false);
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

describe("POSTGRES_TEST_URL read by the driver's own parser", () => {
  const saved = process.env.POSTGRES_TEST_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.POSTGRES_TEST_URL;
    else process.env.POSTGRES_TEST_URL = saved;
    jest.restoreAllMocks();
  });
  const OTHER = 'other.example.invalid';
  const ALL = [...SECRETS, OTHER];
  const base = `postgres://${USER}:${PASSWORD}@${HOST}:5432/${DATABASE}`;
  const KEYS_MESSAGE =
    'POSTGRES_TEST_URL may carry only sslmode and channel_binding in its query: anything else is refused';
  const ESCAPE_MESSAGE =
    'POSTGRES_TEST_URL must not hold a space or a bad percent escape: the driver would read it another way';
  const MISMATCH_MESSAGE =
    'POSTGRES_TEST_URL is read differently by the driver than by Node: use a plain host, user, password and database';

  /** Both entry points throw the fixed text, and no socket is opened. */
  async function expectRefused(url: string, message: string): Promise<void> {
    const connect = jest.spyOn(net.Socket.prototype, 'connect');
    process.env.POSTGRES_TEST_URL = url;
    for (const failure of [
      await failureOf(() => postgresTestSkipReason()),
      await failureOf(() => startTestPostgres()),
    ]) {
      expect(failure.message).toBe(message);
      expectNoSecrets(printable(failure), ALL);
    }
    expect(connect).not.toHaveBeenCalled();
    connect.mockRestore();
  }

  it.each([
    ['options', 'options=-c%20statement_timeout%3D0'],
    ['statement_timeout', 'statement_timeout=0'],
    [
      'idle_in_transaction_session_timeout',
      'idle_in_transaction_session_timeout=0',
    ],
    ['host', `host=${OTHER}`],
    ['ssl=false', 'ssl=false'],
    ['ssl=0', 'ssl=0'],
    ['sslcert', 'sslcert=/nonexistent'],
    ['sslkey', 'sslkey=/nonexistent'],
    ['sslrootcert of an unknown file', 'sslrootcert=/nonexistent/fake_ca.pem'],
    ['sslnegotiation', 'sslnegotiation=direct'],
    ['application_name', 'application_name=x'],
    ['fallback_application_name', 'fallback_application_name=x'],
    ['port', 'port=1'],
    ['user', `user=${OTHER}`],
    ['password', `password=${OTHER}`],
    ['dbname', `dbname=${OTHER}`],
    ['database', `database=${OTHER}`],
    ['client_encoding', 'client_encoding=SQL_ASCII'],
    ['keepalives', 'keepalives=0'],
    ['a key with a different case', 'SSLMODE=require'],
  ])('refuses the query key %s', async (_label, extra) => {
    await expectRefused(`${base}?sslmode=verify-full&${extra}`, KEYS_MESSAGE);
  });

  it('refuses a string where a key comes before sslmode', async () => {
    await expectRefused(
      `${base}?application_name=x&sslmode=verify-full`,
      KEYS_MESSAGE,
    );
  });

  it.each([
    [
      'a space inside the string',
      `${base}?sslmode=verify-full&channel_binding=re quire`,
    ],
    [
      'an encoded key and a space (the driver would read ssl%6Dode)',
      `${base}?ssl%6Dode=require&channel_binding=require x`,
    ],
    [
      'a bad percent escape in the query',
      `${base}?sslmode=verify-full&channel_binding=%zz`,
    ],
    ['a bad percent escape in a key', `${base}?sslmode=verify-full&a%zzb=1`],
    [
      'a bad percent escape in the password',
      `postgres://${USER}:${PASSWORD}%zz@${HOST}:5432/${DATABASE}?sslmode=verify-full`,
    ],
    [
      'a short percent escape in the database',
      `postgres://${USER}:${PASSWORD}@${HOST}:5432/${DATABASE}%4?sslmode=verify-full`,
    ],
    [
      'a percent sign at the end',
      `${base}?sslmode=verify-full&channel_binding=require%`,
    ],
  ])('refuses %s', async (_label, url) => {
    await expectRefused(url, ESCAPE_MESSAGE);
  });

  it('refuses a host the driver would decode to something else', async () => {
    await expectRefused(
      `postgres://${USER}:${PASSWORD}@%2Ftmp%2Ffake_sock/${DATABASE}?sslmode=verify-full`,
      MISMATCH_MESSAGE,
    );
  });

  it('keeps the older refusals when the string also has other keys', async () => {
    process.env.POSTGRES_TEST_URL = `${base}?sslmode=disable&host=${OTHER}`;
    expect((await failureOf(() => startTestPostgres())).message).toMatch(
      /must carry sslmode=require/,
    );
  });

  /** The options the helper hands to the pool, and what a driver client makes of them. */
  async function poolOptionsFor(url: string): Promise<{
    options: Record<string, unknown>;
    client: pg.Client;
    stop: () => Promise<void>;
  }> {
    process.env.POSTGRES_TEST_URL = url;
    const server = await startTestPostgres();
    const pool = server.newPool();
    const options = (pool as unknown as { options: Record<string, unknown> })
      .options;
    return {
      options,
      client: new pg.Client(options as pg.ClientConfig),
      stop: async () => {
        await failureOf(() => server.stop());
      },
    };
  }

  it.each([
    ['sslmode=require', `${base}?sslmode=require`],
    ['sslmode=verify-ca', `${base}?sslmode=verify-ca`],
    ['sslmode=verify-full', `${base}?sslmode=verify-full`],
    [
      'sslmode=verify-full and channel_binding=require',
      `${base}?sslmode=verify-full&channel_binding=require`,
    ],
    [
      'an encoded key that the driver decodes to sslmode',
      `${base}?ssl%6Dode=require`,
    ],
    [
      'the same with a trailing space (cut off before the driver)',
      `${base}?ssl%6Dode=require `,
    ],
    [
      'an encoded password and database',
      `postgres://${USER}:p%41ss%2Fw@${HOST}/${DATABASE}?sslmode=verify-full`,
    ],
  ])(
    'accepts %s, and the pool gets TLS with the certificate checked and no string',
    async (_label, url) => {
      const warnings = jest
        .spyOn(process, 'emitWarning')
        .mockImplementation(() => undefined);
      const connect = jest.spyOn(net.Socket.prototype, 'connect');
      expect(() => {
        process.env.POSTGRES_TEST_URL = url;
        postgresTestSkipReason();
      }).not.toThrow();
      const { options, client, stop } = await poolOptionsFor(url);
      try {
        expect(options.connectionString).toBeUndefined();
        const ssl = options.ssl as { rejectUnauthorized?: unknown };
        expect(typeof ssl).toBe('object');
        expect(ssl).not.toBeNull();
        expect(ssl.rejectUnauthorized).toBe(true);
        expect(options.host).toBe(HOST);
        expect(options.database).toBe(DATABASE);
        expect(options.enableChannelBinding).toBe(true);
        expect(options.user).toBe(USER);
        // What the driver's own client makes of the options.
        const parameters = (
          client as unknown as {
            connectionParameters: {
              ssl: { rejectUnauthorized?: boolean };
              host: string;
              port: number;
            };
          }
        ).connectionParameters;
        expect(parameters.ssl.rejectUnauthorized).toBe(true);
        expect(parameters.host).toBe(HOST);
        expect(parameters.port).toBe(5432);
        expect(connect).not.toHaveBeenCalled();
        for (const call of warnings.mock.calls) {
          expectNoSecrets(String(call[0]), ALL);
        }
      } finally {
        await stop();
      }
    },
    30_000,
  );

  it('accepted strings fail to resolve with a redacted error', async () => {
    for (const mode of ['require', 'verify-full']) {
      process.env.POSTGRES_TEST_URL = `${base}?sslmode=${mode}`;
      const server = await startTestPostgres();
      const failure = await failureOf(() => server.newPool().query('SELECT 1'));
      expect(failure.message).toContain('connecting to the test database');
      expectNoSecrets(printable(failure), ALL);
      await failureOf(() => server.stop());
    }
  }, 30_000);

  it('refuses an sslrootcert that names a file that exists but is not the stand-in certificate', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'pg-foreign-ca-'));
    try {
      const file = path.join(folder, 'ca.pem');
      writeFileSync(file, 'not a certificate\n');
      await expectRefused(
        `${base}?sslmode=verify-full&sslrootcert=${encodeURIComponent(file)}`,
        KEYS_MESSAGE,
      );
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('keeps TLS on the pool even when the shell says PGSSLMODE=disable', async () => {
    const savedMode = process.env.PGSSLMODE;
    process.env.PGSSLMODE = 'disable';
    try {
      const { options, client, stop } = await poolOptionsFor(
        `${base}?sslmode=verify-full`,
      );
      const parameters = (
        client as unknown as {
          connectionParameters: {
            ssl: { rejectUnauthorized?: boolean } | false;
          };
        }
      ).connectionParameters;
      expect(parameters.ssl).toEqual({ rejectUnauthorized: true });
      expect(options.ssl).toEqual({ rejectUnauthorized: true });
      await stop();
    } finally {
      if (savedMode === undefined) delete process.env.PGSSLMODE;
      else process.env.PGSSLMODE = savedMode;
    }
  });

  it('hands the driver the port of the string, or 5432 when it names none', async () => {
    const withPort = await poolOptionsFor(
      `postgres://${USER}:${PASSWORD}@${HOST}:6543/${DATABASE}?sslmode=verify-full`,
    );
    expect(withPort.options.port).toBe(6543);
    await withPort.stop();
    const savedPort = process.env.PGPORT;
    process.env.PGPORT = '1';
    try {
      const without = await poolOptionsFor(
        `postgres://${USER}:${PASSWORD}@${HOST}/${DATABASE}?sslmode=verify-full`,
      );
      expect(without.options.port).toBe(5432);
      await without.stop();
    } finally {
      if (savedPort === undefined) delete process.env.PGPORT;
      else process.env.PGPORT = savedPort;
    }
  });
});

describe('the binaries of the throwaway server (#6864)', () => {
  const VARIABLES = ['POSTGRES_TEST_URL', 'POSTGRES_TEST_BIN', 'PG18_BIN'];
  let saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    saved = Object.fromEntries(
      VARIABLES.map((name) => [name, process.env[name]]),
    );
    for (const name of VARIABLES) delete process.env[name];
  });

  afterEach(() => {
    for (const name of VARIABLES) {
      const value = saved[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  // The folder `npm run test:pg` defaults to (`scripts/postgres-test.mjs`).
  // The helper itself never looks there.
  const bundle19 = path.join(
    os.homedir(),
    '.cache',
    'gogocash-pg19',
    'pgsql',
    'bin',
  );
  // A folder that holds PostgreSQL 19, found without the helper: this run's
  // own POSTGRES_TEST_BIN, else that bundle. None on a machine with neither.
  const holds19 = (folder: string | undefined): folder is string =>
    folder !== undefined &&
    folder !== '' &&
    existsSync(path.join(folder, 'postgres')) &&
    /\(PostgreSQL\) 19\./.test(
      spawnSync(path.join(folder, 'postgres'), ['--version'], {
        encoding: 'utf8',
      }).stdout,
    );
  const folder19 = [process.env.POSTGRES_TEST_BIN, bundle19].find(holds19);
  const NO_BIN =
    'no throwaway PostgreSQL 19 without POSTGRES_TEST_BIN: set it to the folder of the PostgreSQL 19 binaries (npm run test:pg does), or set POSTGRES_TEST_URL for a server';
  // A named server that is never contacted: these tests only read the
  // variables.
  const NAMED_SERVER = `postgres://${USER}:${PASSWORD}@${HOST}:5432/${DATABASE}?sslmode=verify-full`;

  // A plain `npm test` (#6864, the coordinator's decision 2): with no
  // default folder, no server starts and each Postgres spec skips with a
  // reason that names the variable.
  it.each([
    ['is not set', {}],
    ['is empty', { POSTGRES_TEST_BIN: '' }],
  ])(
    'start no server when POSTGRES_TEST_BIN %s, and the skip names it',
    async (_case, env: NodeJS.ProcessEnv) => {
      expect(postgresTestSkipReason(env)).toBe(NO_BIN);
      expect(() => postgresTestBin(env)).toThrow(NO_BIN);
      Object.assign(process.env, env);
      await expect(startTestPostgres()).rejects.toThrow(NO_BIN);
    },
  );

  // Both cases on one machine that has PostgreSQL 19 binaries (the Mac
  // Studio does; elsewhere this skips): the folder is there either way, and
  // only the variable decides whether the helper takes it.
  (folder19 === undefined ? it.skip : it)(
    'come from the folder POSTGRES_TEST_BIN names, and only when it names one',
    () => {
      const folder = folder19 ?? '';
      expect(postgresTestSkipReason({ POSTGRES_TEST_BIN: folder })).toBe(null);
      expect(postgresTestBin({ POSTGRES_TEST_BIN: folder })).toBe(folder);
      expect(postgresTestSkipReason({})).toBe(NO_BIN);
      expect(() => postgresTestBin({})).toThrow(NO_BIN);
    },
  );

  it('names 19 and POSTGRES_TEST_BIN when the folder holds no binaries', () => {
    const missing = path.join(os.tmpdir(), 'no-such-postgres-bin');
    const expected = `no PostgreSQL 19 binaries in ${missing} (set POSTGRES_TEST_BIN, or POSTGRES_TEST_URL for a server)`;
    expect(postgresTestSkipReason({ POSTGRES_TEST_BIN: missing })).toBe(
      expected,
    );
    expect(() => postgresTestBin({ POSTGRES_TEST_BIN: missing })).toThrow(
      expected,
    );
  });

  const LEFTOVER =
    'PG18_BIN is set, but the throwaway PostgreSQL is version 19 now and takes its binaries from POSTGRES_TEST_BIN: unset PG18_BIN (and set POSTGRES_TEST_BIN, or POSTGRES_TEST_URL for a server)';

  it.each([
    ['names a folder', path.join(os.tmpdir(), 'old-postgres-bin')],
    ['names the PostgreSQL 19 folder itself', bundle19],
    ['is empty', ''],
  ])(
    'refuses a leftover PG18_BIN that %s, and names POSTGRES_TEST_BIN',
    async (_case, value) => {
      expect(postgresTestSkipReason({ PG18_BIN: value })).toBe(LEFTOVER);
      // Beside POSTGRES_TEST_BIN too: the old variable is never dropped
      // without a word.
      expect(
        postgresTestSkipReason({
          PG18_BIN: value,
          POSTGRES_TEST_BIN: bundle19,
        }),
      ).toBe(LEFTOVER);
      expect(() =>
        postgresTestBin({ PG18_BIN: value, POSTGRES_TEST_BIN: bundle19 }),
      ).toThrow(LEFTOVER);
      process.env.PG18_BIN = value;
      await expect(startTestPostgres()).rejects.toThrow(LEFTOVER);
    },
  );

  // A run on a named server needs no binaries, so the skip reason lets it
  // through. A spec that also starts a throwaway server of its own there
  // (migrate-cli, the pool redaction, the production-pool contract) asks
  // postgresTestBin for the folder, and that refuses as without the URL.
  it('refuse in postgresTestBin while POSTGRES_TEST_URL names a server too', () => {
    const missing = path.join(os.tmpdir(), 'no-such-postgres-bin');
    const named: NodeJS.ProcessEnv = { POSTGRES_TEST_URL: NAMED_SERVER };
    expect(postgresTestSkipReason(named)).toBe(null);
    expect(() => postgresTestBin(named)).toThrow(NO_BIN);
    expect(() =>
      postgresTestBin({ ...named, PG18_BIN: '', POSTGRES_TEST_BIN: bundle19 }),
    ).toThrow(LEFTOVER);
    expect(() =>
      postgresTestBin({ ...named, POSTGRES_TEST_BIN: missing }),
    ).toThrow(`no PostgreSQL 19 binaries in ${missing}`);
  });

  // The bundle the specs ran on before #6864. Only a machine that keeps it
  // runs this test (the Mac Studio does); elsewhere it skips.
  const previousBin = path.join(
    os.homedir(),
    '.cache',
    'gogocash-pg18',
    'pgsql',
    'bin',
  );
  const hasPrevious = existsSync(path.join(previousBin, 'postgres'));
  if (!hasPrevious) {
    console.warn(
      `[local-postgres spec] the 18.7 refusal test skipped: no binaries in ${previousBin}`,
    );
  }
  if (folder19 === undefined) {
    console.warn(
      `[local-postgres spec] the test of both cases skipped: no PostgreSQL 19 binaries in POSTGRES_TEST_BIN or ${bundle19}`,
    );
  }

  (hasPrevious ? it : it.skip)(
    'refuses the 18.7 bundle with a message that names 19',
    async () => {
      const version = spawnSync(
        path.join(previousBin, 'postgres'),
        ['--version'],
        { encoding: 'utf8' },
      ).stdout;
      const found = /\(PostgreSQL\) (\d+)\./.exec(version)?.[1];
      expect(found).toBe('18');
      const expected = `${previousBin} holds PostgreSQL ${found}, not version 19 (set POSTGRES_TEST_BIN to the PostgreSQL 19 binaries)`;
      expect(postgresTestSkipReason({ POSTGRES_TEST_BIN: previousBin })).toBe(
        expected,
      );
      // And for a throwaway server started beside a named one.
      expect(() =>
        postgresTestBin({
          POSTGRES_TEST_BIN: previousBin,
          POSTGRES_TEST_URL: NAMED_SERVER,
        }),
      ).toThrow(expected);
      process.env.POSTGRES_TEST_BIN = previousBin;
      await expect(startTestPostgres()).rejects.toThrow(expected);
    },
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
  const local = await startLocalServer(postgresTestBin());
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

        // The Prisma client over `@prisma/adapter-pg` on the helper's pool.
        const prismaPool = server.newPool(2);
        const prisma = await prismaOnPool(prismaPool);

        const failures: Array<[string, Error, string, string | undefined]> = [];
        // Prisma wraps the driver's error: its own `code` is `P2010`, the
        // SQLSTATE is in `meta.driverAdapterError.cause.originalCode` and the
        // constraint in `.cause.constraint.index`.
        const prismaFailures: Array<
          [string, Error, string, string | undefined]
        > = [];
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
          prismaFailures.push([
            `Prisma raw statement, ${label}`,
            await catchError(prisma.$queryRawUnsafe(text)),
            code,
            constraint,
          ]);
          // A transaction in Prisma: the failure inside it, not only outside.
          prismaFailures.push([
            `Prisma transaction, ${label}`,
            await catchError(
              prisma.$transaction((tx) => tx.$queryRawUnsafe(text), {
                maxWait: 5_000,
                timeout: 10_000,
              }),
            ),
            code,
            constraint,
          ]);
        }

        // Prisma's own `kind: 'postgres'` field names the driver family. The
        // stand-in's database is called `postgres` too, so that field alone is
        // taken out before the search; any other `postgres` still fails it.
        const withoutDriverKind = (text: string): string =>
          text.replace(/kind: 'postgres'|"kind":"postgres"/g, '');
        for (const [label, error, code, constraint] of prismaFailures) {
          expectNoSecrets(withoutDriverKind(printable(error)), everything);
          const driver = (
            error as {
              meta?: {
                driverAdapterError?: {
                  cause?: {
                    originalCode?: string;
                    constraint?: { index?: string };
                  };
                };
              };
            }
          ).meta?.driverAdapterError?.cause;
          expect([label, (error as { code?: string }).code]).toEqual([
            label,
            'P2010',
          ]);
          expect([label, driver?.originalCode]).toEqual([label, code]);
          expect([label, driver?.constraint?.index]).toEqual([
            label,
            constraint,
          ]);
          expect(causeOf(error)).toBeUndefined();
        }
        expect(prismaFailures).toHaveLength(cases.length * 2);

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
        expect(failures).toHaveLength(cases.length * 4);

        // A pool with a live client, and the client, print as labels.
        const client = await pool.connect();
        try {
          const shown = [
            inspect(pool, { depth: 8, showHidden: true }),
            inspect(client, { depth: 8, showHidden: true }),
            JSON.stringify(pool),
            JSON.stringify(client),
            inspect(prismaPool, { depth: 8 }),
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
        await prisma.$disconnect();
      } finally {
        await server.stop();
      }
    });
  });

  it('takes the stand-in certificate through sslrootcert, with TLS checked, and only while the stand-in runs', async () => {
    let url = '';
    await withStandIn(async () => {
      url = process.env.POSTGRES_TEST_URL as string;
      expect(new URL(url).searchParams.has('sslrootcert')).toBe(true);
      const server = await startTestPostgres();
      try {
        const pool = server.newPool(1);
        const options = (
          pool as unknown as { options: Record<string, unknown> }
        ).options;
        expect(options.connectionString).toBeUndefined();
        const ssl = options.ssl as {
          rejectUnauthorized?: boolean;
          ca?: string;
        };
        expect(ssl.rejectUnauthorized).toBe(true);
        expect(typeof ssl.ca).toBe('string');
        const rows = await pool.query('SELECT 1 AS one');
        expect(rows.rows[0].one).toBe(1);
      } finally {
        await server.stop();
      }
    });
    // The certificate is gone with the stand-in, and so is the permission.
    process.env.POSTGRES_TEST_URL = url;
    try {
      const failure = await failureOf(() => postgresTestSkipReason());
      expect(failure.message).toMatch(/may carry only sslmode/);
    } finally {
      delete process.env.POSTGRES_TEST_URL;
    }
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

describe('the connection-string parser', () => {
  it('is the copy that pg itself resolves, so the two cannot drift apart', () => {
    const fromHelper = createRequire(
      path.join(__dirname, 'local-postgres.ts'),
    ).resolve('pg-connection-string');
    const fromPg = createRequire(require.resolve('pg/package.json')).resolve(
      'pg-connection-string',
    );
    expect(fromHelper).toBe(fromPg);
  });
});
