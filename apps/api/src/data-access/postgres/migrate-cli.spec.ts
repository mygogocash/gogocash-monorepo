import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  captureEveryLog,
  type LoggedCall,
} from 'src/test-support/capture-every-log';
import { runPostgresMigrateCli, type MigrateCliOptions } from './migrate-cli';

/**
 * The operator command (#6408 PR C) with no database: what it refuses, what
 * it prints, and that the connection string never reaches any output channel.
 * The runs against a real server are in `migrate-cli.postgres.spec.ts`.
 */

const USER = 'zz_user_6408c';
const PASSWORD = 'zz_pw_6408c_s3cret';
const HOST = 'db.example.invalid';
const DATABASE = 'gogo_c';
const URL_TEXT = `postgres://${USER}:${PASSWORD}@${HOST}:5432/${DATABASE}?sslmode=require`;
const TARGET = `${HOST}/${DATABASE}`;
/** What no output channel may hold. The host and database are the target. */
const SECRETS = [USER, PASSWORD, URL_TEXT, 'postgres://', 'postgresql://'];

const PRODUCTION_REFUSAL =
  'Refusing to start in production with DATA_STORE=postgres unless POSTGRES_PRODUCTION_ENABLED=1';

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function folder(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-cli-spec-'));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { POSTGRES_URL: URL_TEXT, ...extra };
}

/** A pool that never answers a query: its `connect` fails as the test says. */
function failingPool(failure: unknown) {
  return {
    connect: jest.fn().mockRejectedValue(failure),
    end: jest.fn().mockResolvedValue(undefined),
  };
}

async function run(
  argv: string[],
  environment: NodeJS.ProcessEnv,
  extra: Partial<MigrateCliOptions> = {},
) {
  const log = captureEveryLog();
  try {
    const code = await runPostgresMigrateCli({
      argv,
      env: environment,
      ...extra,
    });
    return { code, dump: log.dump(), calls: [...log.calls] };
  } finally {
    log.restore();
  }
}

function expectNoSecrets(dump: string): void {
  for (const secret of SECRETS) expect(dump).not.toContain(secret);
}

describe('postgres-migrate, what it refuses before any connection', () => {
  const production = {
    NODE_ENV: 'production',
    RAILWAY_ENVIRONMENT_NAME: 'production',
  };

  it.each([
    ['production', production],
    [
      'NODE_ENV=production with no environment name',
      { NODE_ENV: 'production' },
    ],
    [
      'NODE_ENV=production with a name nobody knows',
      { NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'nowhere' },
    ],
    ['RAILWAY_ENVIRONMENT_NAME=prod', { RAILWAY_ENVIRONMENT_NAME: 'prod' }],
    [
      'POSTGRES_PRODUCTION_ENABLED=true, which is not 1',
      { ...production, POSTGRES_PRODUCTION_ENABLED: 'true' },
    ],
    [
      'DATA_STORE=mongo, which does not switch the gate off',
      { ...production, DATA_STORE: 'mongo' },
    ],
  ])(
    'refuses %s unless POSTGRES_PRODUCTION_ENABLED=1, and creates no pool',
    async (_label, extra) => {
      const createPool = jest.fn();

      const { code, dump } = await run([], env(extra), { createPool });

      expect(code).toBe(1);
      // The app's own rule and the app's own message.
      expect(dump).toContain(PRODUCTION_REFUSAL);
      expect(createPool).not.toHaveBeenCalled();
      expectNoSecrets(dump);
    },
  );

  it.each([
    [
      'production with POSTGRES_PRODUCTION_ENABLED=1',
      { ...production, POSTGRES_PRODUCTION_ENABLED: '1' },
    ],
    [
      'the Railway preview environment',
      { NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'preview' },
    ],
    ['a local run', {}],
  ])(
    'goes on to the database for %s, without DATA_STORE=postgres',
    async (_label, extra) => {
      const pool = failingPool(new Error('stop here'));
      const createPool = jest.fn().mockReturnValue(pool);

      const { code } = await run([], env(extra), { createPool });

      expect(createPool).toHaveBeenCalledTimes(1);
      // The app's settings, with the store forced to Postgres.
      expect(createPool).toHaveBeenCalledWith(
        expect.objectContaining({
          DATA_STORE: 'postgres',
          POSTGRES_URL: URL_TEXT,
        }),
      );
      expect(code).toBe(1);
    },
  );

  // Each entry is the whole environment of the run.
  it.each([
    ['no POSTGRES_URL', {}, /POSTGRES_URL is required/],
    [
      'a string that is not a URL',
      { POSTGRES_URL: `not a url ${PASSWORD}` },
      /POSTGRES_URL/,
    ],
    [
      'a URL with no TLS',
      { POSTGRES_URL: `postgres://${USER}:${PASSWORD}@${HOST}/${DATABASE}` },
      /must require TLS/,
    ],
    [
      'a query key the pool would let override its settings',
      { POSTGRES_URL: `${URL_TEXT}&statement_timeout=0` },
      /only sslmode and channel_binding/,
    ],
    [
      'a bad percent escape',
      { POSTGRES_URL: `${URL_TEXT}&x=%zz` },
      /bad percent escape/,
    ],
    [
      'PGOPTIONS in the environment',
      env({ PGOPTIONS: `-c search_path=${PASSWORD}` }),
      /PGOPTIONS is set/,
    ],
    [
      'NODE_TLS_REJECT_UNAUTHORIZED=0',
      env({ NODE_TLS_REJECT_UNAUTHORIZED: '0' }),
      /NODE_TLS_REJECT_UNAUTHORIZED=0 is set/,
    ],
  ] as Array<[string, NodeJS.ProcessEnv, RegExp]>)(
    "refuses %s with the app's own message, and prints no secret",
    async (_label, environment, message) => {
      const createPool = jest.fn();

      const { code, dump } = await run([], environment, { createPool });

      expect(code).toBe(1);
      expect(dump).toMatch(message);
      expect(createPool).not.toHaveBeenCalled();
      expectNoSecrets(dump);
    },
  );
});

describe('postgres-migrate, arguments', () => {
  it('refuses --apply without --confirm-target, says which target it expects, and creates no pool', async () => {
    const createPool = jest.fn();

    const { code, dump } = await run(['--apply'], env(), { createPool });

    expect(code).toBe(1);
    expect(dump).toContain(`--confirm-target=${TARGET}`);
    expect(createPool).not.toHaveBeenCalled();
    expectNoSecrets(dump);
  });

  it('refuses --apply with another target, and creates no pool', async () => {
    const createPool = jest.fn();

    const { code, dump } = await run(
      ['--apply', `--confirm-target=other.example.invalid/${DATABASE}`],
      env(),
      { createPool },
    );

    expect(code).toBe(1);
    expect(dump).toContain(`--confirm-target=${TARGET}`);
    expect(createPool).not.toHaveBeenCalled();
    expectNoSecrets(dump);
  });

  it('goes on with --apply when the target is the one the settings name', async () => {
    const pool = failingPool(new Error('stop here'));
    const createPool = jest.fn().mockReturnValue(pool);

    await run(['--apply', `--confirm-target=${TARGET}`], env(), { createPool });

    expect(createPool).toHaveBeenCalledTimes(1);
  });

  it('refuses --apply together with --dry-run', async () => {
    const createPool = jest.fn();

    const { code } = await run(
      ['--apply', '--dry-run', `--confirm-target=${TARGET}`],
      env(),
      { createPool },
    );

    expect(code).toBe(1);
    expect(createPool).not.toHaveBeenCalled();
  });

  it.each([
    ['a flag it does not know', '--force'],
    ['the connection string given as an argument', URL_TEXT],
    ['a word with no dashes', 'zz-everything'],
  ])('refuses %s without printing it', async (_label, argument) => {
    const createPool = jest.fn();

    const { code, dump } = await run([argument], env(), { createPool });

    expect(code).toBe(1);
    expect(createPool).not.toHaveBeenCalled();
    expect(dump).not.toContain(argument);
    expectNoSecrets(dump);
  });
});

describe('postgres-migrate, a failure never prints the connection string', () => {
  const failures: Array<[string, unknown, string]> = [
    [
      'a login the server refused',
      Object.assign(
        new Error(`password authentication failed for user "${USER}"`),
        {
          code: '28P01',
          severity: 'FATAL',
          detail: `role ${USER} has password ${PASSWORD}`,
          host: HOST,
        },
      ),
      '28P01',
    ],
    [
      'a URL that Node could not parse',
      Object.assign(new TypeError('Invalid URL'), {
        code: 'ERR_INVALID_URL',
        input: URL_TEXT,
      }),
      'ERR_INVALID_URL',
    ],
    [
      'an error that keeps the string as its cause',
      Object.assign(new Error('connect failed'), {
        code: 'ECONNRESET',
        cause: new Error(URL_TEXT),
      }),
      'ECONNRESET',
    ],
    [
      'a refused connection that names the address',
      Object.assign(new Error(`connect ECONNREFUSED ${HOST}:5432`), {
        code: 'ECONNREFUSED',
      }),
      'ECONNREFUSED',
    ],
  ];

  it.each(failures)(
    'prints the code of %s and none of the string, the user or the password',
    async (_label, failure, code) => {
      const pool = failingPool(failure);

      const result = await run([], env(), {
        createPool: () => pool as never,
      });

      expect(result.code).toBe(1);
      expect(result.dump).toContain(code);
      expectNoSecrets(result.dump);
      // The pool is closed whatever happened.
      expect(pool.end).toHaveBeenCalledTimes(1);
    },
  );

  it('prints a refusal of the folder with the file name, and takes no connection', async () => {
    const pool = failingPool(new Error('must not be reached'));
    const dir = folder({
      '0001_first.sql': 'SELECT 1;',
      '0002-second.sql': 'SELECT 2;',
    });

    const { code, dump } = await run([], env(), {
      createPool: () => pool as never,
      migrationsDir: dir,
    });

    expect(code).toBe(1);
    expect(dump).toContain('0002-second.sql');
    expect(pool.connect).not.toHaveBeenCalled();
    expect(pool.end).toHaveBeenCalledTimes(1);
    expectNoSecrets(dump);
  });

  it('refuses a -pooler. host without connecting, and prefers POSTGRES_MIGRATE_URL (#6736 L3)', async () => {
    const createPool = jest.fn(() => {
      throw new Error('must not be called');
    });
    const pooledUrl = `postgres://${USER}:${PASSWORD}@ep-cool-123-pooler.ap-southeast-1.aws.neon.tech:5432/${DATABASE}?sslmode=require`;
    const { code, dump } = await run(
      [],
      { POSTGRES_URL: pooledUrl },
      {
        createPool,
      },
    );
    expect(code).toBe(1);
    expect(createPool).not.toHaveBeenCalled();
    expect(dump).toContain('POSTGRES_MIGRATE_URL');
    expectNoSecrets(dump);
    expect(dump).not.toContain('ep-cool-123-pooler');

    const directUrl = `postgres://${USER}:${PASSWORD}@ep-cool-123.ap-southeast-1.aws.neon.tech:5432/${DATABASE}?sslmode=require`;
    const seenEnvUrls: Array<string | undefined> = [];
    const { code: okCode } = await run(
      [],
      { POSTGRES_URL: pooledUrl, POSTGRES_MIGRATE_URL: directUrl },
      {
        createPool: (e) => {
          seenEnvUrls.push(e.POSTGRES_URL);
          return failingPool(new Error('stub'));
        },
      },
    );
    expect(okCode).toBe(1);
    expect(seenEnvUrls).toEqual([directUrl]);
  });

  it('returns exit code 1 on dry-run when recorded files are missing (#6736 L2)', async () => {
    const dir = folder({ '0001_first.sql': 'SELECT 1;' });
    const firstSha = require('node:crypto')
      .createHash('sha256')
      .update('SELECT 1;')
      .digest('hex');
    const fakeClient = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('to_regclass')) return { rows: [{ found: true }] };
        if (sql.includes('FROM')) {
          return {
            rows: [
              { name: '0001_first.sql', sha256: firstSha },
              { name: '0002_missing.sql', sha256: 'b'.repeat(64) },
            ],
          };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const fakePool = {
      connect: jest.fn(async () => fakeClient),
      end: jest.fn(async () => undefined),
    };
    const { code, dump } = await run(['--dry-run'], env(), {
      createPool: () => fakePool as never,
      migrationsDir: dir,
    });
    expect(code).toBe(1);
    expect(dump).toContain('0002_missing.sql');
    expect(fakePool.end).toHaveBeenCalledTimes(1);
  });
});

describe('postgres-migrate --verify, the read-only check (#9080)', () => {
  // The verifier's own login: another user and password than the owner's.
  const VERIFY_USER = 'zz_verify_9080';
  const VERIFY_PASSWORD = 'zz_pw_9080_v3rify';
  const VERIFY_URL = `postgres://${VERIFY_USER}:${VERIFY_PASSWORD}@${HOST}:5432/${DATABASE}?sslmode=require`;
  const VERIFY_SECRETS = [VERIFY_USER, VERIFY_PASSWORD, VERIFY_URL];

  const FILES = {
    '0001_first.sql': 'SELECT 1;',
    '0002_second.sql': 'SELECT 2;',
    '0003_third.sql': 'SELECT 3;',
  };
  const NAMES = Object.keys(FILES);
  const sha256 = (text: string) =>
    createHash('sha256').update(text).digest('hex');
  const recorded = (names: readonly string[]) =>
    names.map((name) => ({
      name,
      sha256: sha256(FILES[name as keyof typeof FILES]),
    }));

  /** Every statement the verifier may send, in its order. */
  const READ_ONLY_STATEMENTS = [
    'BEGIN READ ONLY',
    `SELECT to_regclass(format('%I.schema_migrations', $1::text)) IS NOT NULL AS found`,
    'SELECT name, sha256 FROM "public".schema_migrations',
    'ROLLBACK',
  ];

  /**
   * A pool of one client that answers the record read with `record` (null:
   * the record table does not exist) and keeps every statement it was sent.
   */
  function recordPool(
    record: Array<{ name: string; sha256: string }> | null,
    failOn?: { text: string; error: unknown },
  ) {
    const statements: string[] = [];
    const client = {
      query: jest.fn(async (text: string) => {
        statements.push(text);
        if (failOn !== undefined && text.includes(failOn.text)) {
          throw failOn.error;
        }
        if (text.includes('to_regclass')) {
          return { rows: [{ found: record !== null }] };
        }
        if (text.includes('schema_migrations')) return { rows: record ?? [] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const pool = {
      connect: jest.fn(async () => client),
      end: jest.fn(async () => undefined),
    };
    return { pool, client, statements };
  }

  function verifyEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return { POSTGRES_VERIFY_URL: VERIFY_URL, ...extra };
  }

  interface VerifyReport {
    target: string;
    schema: string;
    mode: string;
    expectedHead: string;
    liveHead: string | null;
    inSync: boolean;
    drift: { pending: string[]; changed: string[]; missing: string[] };
    appliedNow: string[];
    counts: Record<string, number>;
  }

  function printedReport(calls: readonly LoggedCall[]): VerifyReport {
    const lines = calls.filter((call) => call.via === 'console.log');
    expect(lines).toHaveLength(1);
    return JSON.parse(String(lines[0].args[0])) as VerifyReport;
  }

  function expectNoVerifySecrets(dump: string): void {
    expectNoSecrets(dump);
    for (const secret of VERIFY_SECRETS) expect(dump).not.toContain(secret);
  }

  async function verify(
    record: Array<{ name: string; sha256: string }> | null,
  ) {
    const fake = recordPool(record);
    const result = await run(['--verify'], verifyEnv(), {
      createPool: () => fake.pool as never,
      migrationsDir: folder(FILES),
    });
    return { ...result, ...fake };
  }

  it.each([
    ['--apply', ['--verify', '--apply']],
    [
      '--apply and --confirm-target',
      ['--verify', '--apply', `--confirm-target=${TARGET}`],
    ],
    ['--dry-run', ['--verify', '--dry-run']],
    ['--confirm-target', ['--verify', `--confirm-target=${TARGET}`]],
  ])(
    'refuses --verify together with %s, and creates no pool',
    async (_label, argv) => {
      const createPool = jest.fn();

      const { code, dump } = await run(argv, verifyEnv(), { createPool });

      expect(code).toBe(1);
      expect(dump).toContain('--verify');
      expect(createPool).not.toHaveBeenCalled();
      expectNoVerifySecrets(dump);
    },
  );

  it('reads POSTGRES_VERIFY_URL only: unset, it refuses, though POSTGRES_URL and POSTGRES_MIGRATE_URL are set', async () => {
    const createPool = jest.fn();

    const { code, dump } = await run(
      ['--verify'],
      { POSTGRES_URL: URL_TEXT, POSTGRES_MIGRATE_URL: URL_TEXT },
      { createPool },
    );

    expect(code).toBe(1);
    expect(dump).toContain('POSTGRES_VERIFY_URL');
    expect(createPool).not.toHaveBeenCalled();
    expectNoVerifySecrets(dump);
  });

  it('connects with POSTGRES_VERIFY_URL, and the owner address never reaches the pool', async () => {
    const seen: NodeJS.ProcessEnv[] = [];

    await run(
      ['--verify'],
      verifyEnv({ POSTGRES_URL: URL_TEXT, POSTGRES_MIGRATE_URL: URL_TEXT }),
      {
        createPool: (environment) => {
          seen.push(environment);
          return failingPool(new Error('stop here')) as never;
        },
      },
    );

    expect(seen).toHaveLength(1);
    expect(seen[0].POSTGRES_URL).toBe(VERIFY_URL);
    expect(seen[0].POSTGRES_MIGRATE_URL).toBeUndefined();
    expect(seen[0].DATA_STORE).toBe('postgres');
  });

  it("keeps the app's production gate", async () => {
    const createPool = jest.fn();

    const { code, dump } = await run(
      ['--verify'],
      verifyEnv({
        NODE_ENV: 'production',
        RAILWAY_ENVIRONMENT_NAME: 'production',
      }),
      { createPool },
    );

    expect(code).toBe(1);
    expect(dump).toContain(PRODUCTION_REFUSAL);
    expect(createPool).not.toHaveBeenCalled();
  });

  it('refuses a -pooler. host and names POSTGRES_VERIFY_URL', async () => {
    const createPool = jest.fn();
    const pooled = VERIFY_URL.replace(
      HOST,
      'ep-cool-123-pooler.ap-southeast-1.aws.neon.tech',
    );

    const { code, dump } = await run(
      ['--verify'],
      { POSTGRES_VERIFY_URL: pooled },
      { createPool },
    );

    expect(code).toBe(1);
    expect(dump).toContain('POSTGRES_VERIFY_URL');
    expect(dump).not.toContain('ep-cool-123-pooler');
    expect(createPool).not.toHaveBeenCalled();
    expectNoVerifySecrets(dump);
  });

  it('in step: exits 0, the expected head is the live head, and it sends only the read-only statements', async () => {
    const { code, calls, dump, statements, client, pool } = await verify(
      recorded(NAMES),
    );

    expect(code).toBe(0);
    expect(printedReport(calls)).toMatchObject({
      target: TARGET,
      schema: 'public',
      mode: 'verify',
      expectedHead: '0003_third.sql',
      liveHead: '0003_third.sql',
      inSync: true,
      drift: { pending: [], changed: [], missing: [] },
      appliedNow: [],
      counts: { applied: 3, pending: 0, changed: 0, missing: 0 },
    });
    expect(statements).toEqual(READ_ONLY_STATEMENTS);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(pool.end).toHaveBeenCalledTimes(1);
    expectNoVerifySecrets(dump);
  });

  it('behind the code: exits 1, names the pending file, and still only reads', async () => {
    const { code, calls, dump, statements } = await verify(
      recorded(NAMES.slice(0, 2)),
    );

    expect(code).toBe(1);
    expect(printedReport(calls)).toMatchObject({
      mode: 'verify',
      expectedHead: '0003_third.sql',
      liveHead: '0002_second.sql',
      inSync: false,
      drift: { pending: ['0003_third.sql'], changed: [], missing: [] },
      appliedNow: [],
      counts: { applied: 2, pending: 1, changed: 0, missing: 0 },
    });
    expect(statements).toEqual(READ_ONLY_STATEMENTS);
    expectNoVerifySecrets(dump);
  });

  it('a database with no record table: exits 1, has no live head, and every file is pending', async () => {
    const { code, calls, statements } = await verify(null);

    expect(code).toBe(1);
    expect(printedReport(calls)).toMatchObject({
      expectedHead: '0003_third.sql',
      liveHead: null,
      inSync: false,
      drift: { pending: NAMES, changed: [], missing: [] },
    });
    // The record table is looked for, not read, and nothing is created.
    expect(statements).toEqual([
      READ_ONLY_STATEMENTS[0],
      READ_ONLY_STATEMENTS[1],
      READ_ONLY_STATEMENTS[3],
    ]);
  });

  it('a file changed after it ran: exits 1 and names it', async () => {
    const record = recorded(NAMES);
    record[1] = { name: record[1].name, sha256: 'b'.repeat(64) };

    const { code, calls } = await verify(record);

    expect(code).toBe(1);
    expect(printedReport(calls)).toMatchObject({
      liveHead: '0003_third.sql',
      inSync: false,
      drift: { pending: [], changed: ['0002_second.sql'], missing: [] },
    });
  });

  it('a database ahead of the code: exits 1, and the live head is the recorded name with no file', async () => {
    const record = [
      ...recorded(NAMES),
      { name: '0004_later.sql', sha256: 'c'.repeat(64) },
    ];

    const { code, calls } = await verify(record);

    expect(code).toBe(1);
    expect(printedReport(calls)).toMatchObject({
      expectedHead: '0003_third.sql',
      liveHead: '0004_later.sql',
      inSync: false,
      drift: { pending: [], changed: [], missing: ['0004_later.sql'] },
    });
  });

  it('a login that may not read the record: exits 1 with the SQLSTATE and no secret', async () => {
    const denied = Object.assign(
      new Error(`permission denied for table schema_migrations`),
      { code: '42501', severity: 'ERROR', detail: `role ${VERIFY_USER}` },
    );
    const fake = recordPool(recorded(NAMES), {
      text: 'FROM "public".schema_migrations',
      error: denied,
    });

    const { code, dump } = await run(['--verify'], verifyEnv(), {
      createPool: () => fake.pool as never,
      migrationsDir: folder(FILES),
    });

    expect(code).toBe(1);
    expect(dump).toContain('42501');
    expectNoVerifySecrets(dump);
    expect(fake.pool.end).toHaveBeenCalledTimes(1);
  });
});
