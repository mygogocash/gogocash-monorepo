import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { captureEveryLog } from 'src/test-support/capture-every-log';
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
    return { code, dump: log.dump() };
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
