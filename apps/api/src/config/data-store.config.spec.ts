import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';

import { runBootstrapPreflight } from '../common/bootstrap-preflight';
import {
  describeDataStoreConfig,
  isPostgresProductionEnabled,
  resolveDataStoreConfig,
} from './data-store.config';
import envConfig from './env.config';

const SECRET_USER = 'neon_secret_user_91a7';
const SECRET_PASS = 'Sup3rS3cretPgP4ss_4f8b';
const SECRET_HOST = 'ep-secret-pooler-7c2d.us-east-2.aws.neon.tech';
const pgUrl = (
  query = 'sslmode=require&channel_binding=require',
  scheme = 'postgres',
) =>
  `${scheme}://${SECRET_USER}:${SECRET_PASS}@${SECRET_HOST}:5432/gogocash${query ? `?${query}` : ''}`;
const GOOD_POSTGRES_URL = pgUrl();

const resolve = (env: Record<string, string | undefined>) =>
  resolveDataStoreConfig({ ...env });
const pgEnv = (overrides: Record<string, string | undefined> = {}) => ({
  DATA_STORE: 'postgres',
  POSTGRES_URL: GOOD_POSTGRES_URL,
  ...overrides,
});

describe('data-store config and production boot gate', () => {
  const ENV_KEYS = [
    'NODE_ENV',
    'RAILWAY_ENVIRONMENT_NAME',
    'CLOUDFLARE_APPLICATION_ID',
    'CLOUDFLARE_DEPLOYMENT_ENVIRONMENT',
    'DATA_STORE',
    'POSTGRES_PRODUCTION_ENABLED',
    'POSTGRES_URL',
    'POSTGRES_POOL_SIZE',
    'POSTGRES_STATEMENT_TIMEOUT_MS',
    'POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS',
    'MONGO_URI',
    'JWT_SECRET',
  ] as const;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    jest.restoreAllMocks();
  });

  describe('1. Boot selection and production refusal', () => {
    it('defaults DATA_STORE to mongo when unset and skips Postgres validation', () => {
      for (const env of [
        {
          NODE_ENV: 'production',
          POSTGRES_URL: 'not-a-valid-url',
          POSTGRES_POOL_SIZE: '0',
        },
        {
          NODE_ENV: 'production',
          RAILWAY_ENVIRONMENT_NAME: 'production',
          POSTGRES_URL: 'not-a-valid-url',
          POSTGRES_POOL_SIZE: '0',
        },
      ]) {
        expect(resolve(env)).toEqual({
          store: 'mongo',
          postgresProductionEnabled: false,
          postgres: null,
        });
      }
    });

    it('accepts DATA_STORE=mongo explicitly without validating Postgres settings', () => {
      const resolved = resolve({
        NODE_ENV: 'production',
        DATA_STORE: 'mongo',
        POSTGRES_URL: 'http://insecure.local/db',
      });
      expect(resolved.store).toBe('mongo');
      expect(resolved.postgres).toBeNull();
    });

    it.each(['', 'mysql', 'MONGO', 'sqlite', ' postgres'])(
      'rejects invalid DATA_STORE=%p with a clear message',
      (badStore) => {
        expect(() => resolve({ DATA_STORE: badStore })).toThrow(/DATA_STORE/);
      },
    );

    it.each([undefined, '0', 'false', 'true', ' 1 ', ''])(
      'refuses boot in production (NODE_ENV=production) when switch=%p',
      (flag) => {
        expect(() =>
          resolve(
            pgEnv({
              NODE_ENV: 'production',
              POSTGRES_PRODUCTION_ENABLED: flag,
            }),
          ),
        ).toThrow(/POSTGRES_PRODUCTION_ENABLED/);
      },
    );

    it.each(['production', 'prod'])(
      'refuses boot when RAILWAY_ENVIRONMENT_NAME=%s and switch off',
      (railwayEnv) => {
        expect(() =>
          resolve(
            pgEnv({
              NODE_ENV: 'development',
              RAILWAY_ENVIRONMENT_NAME: railwayEnv,
            }),
          ),
        ).toThrow(/POSTGRES_PRODUCTION_ENABLED/);
      },
    );

    it('allows boot in production when DATA_STORE=postgres and POSTGRES_PRODUCTION_ENABLED=1', () => {
      const resolved = resolve(
        pgEnv({ NODE_ENV: 'production', POSTGRES_PRODUCTION_ENABLED: '1' }),
      );
      expect(resolved.store).toBe('postgres');
      expect(resolved.postgresProductionEnabled).toBe(true);
      expect(resolved.postgres).not.toBeNull();
    });

    it.each(['production-v2', 'prod-eu', 'pr-123', 'canary', 'unknown', '   '])(
      'refuses boot when NODE_ENV=production and RAILWAY_ENVIRONMENT_NAME=%p is missing or unknown',
      (railwayEnv) => {
        expect(() =>
          resolve(
            pgEnv({
              NODE_ENV: 'production',
              RAILWAY_ENVIRONMENT_NAME: railwayEnv,
            }),
          ),
        ).toThrow(/POSTGRES_PRODUCTION_ENABLED/);
      },
    );

    it.each(['production', 'prod'])(
      'refuses boot when Cloudflare Containers CLOUDFLARE_DEPLOYMENT_ENVIRONMENT=%s and switch off',
      (cfEnv) => {
        expect(() =>
          resolve(
            pgEnv({
              NODE_ENV: 'development',
              CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
              CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: cfEnv,
            }),
          ),
        ).toThrow(/POSTGRES_PRODUCTION_ENABLED/);
      },
    );

    it.each([
      'production-v2',
      'prod-eu',
      'canary',
      'unknown',
      '   ',
      undefined,
    ])(
      'refuses boot on Cloudflare Containers when NODE_ENV=production and CLOUDFLARE_DEPLOYMENT_ENVIRONMENT=%p is missing or unknown',
      (cfEnv) => {
        expect(() =>
          resolve(
            pgEnv({
              NODE_ENV: 'production',
              CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
              CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: cfEnv,
            }),
          ),
        ).toThrow(/POSTGRES_PRODUCTION_ENABLED/);
      },
    );

    it('refuses boot when CLOUDFLARE_DEPLOYMENT_ENVIRONMENT=preview is set without runtime CLOUDFLARE_APPLICATION_ID', () => {
      expect(() =>
        resolve(
          pgEnv({
            NODE_ENV: 'production',
            CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
          }),
        ),
      ).toThrow(/POSTGRES_PRODUCTION_ENABLED/);
    });

    it('refuses boot when Railway says production even if Cloudflare preview vars are also present', () => {
      expect(() =>
        resolve(
          pgEnv({
            NODE_ENV: 'production',
            RAILWAY_ENVIRONMENT_NAME: 'production',
            CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
            CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
          }),
        ),
      ).toThrow(/POSTGRES_PRODUCTION_ENABLED/);
    });

    it.each([
      { NODE_ENV: 'development' },
      { NODE_ENV: 'test' },
      { NODE_ENV: 'local' },
      {},
      { NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'preview' },
      { NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'staging' },
      { NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'dev' },
      { NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'development' },
      { NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'local' },
      { NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: 'test' },
      { NODE_ENV: 'production', RAILWAY_ENVIRONMENT_NAME: ' PREVIEW ' },
      {
        NODE_ENV: 'production',
        CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
      },
      {
        NODE_ENV: 'production',
        CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: ' STAGING ',
      },
    ])(
      'allows selecting DATA_STORE=postgres outside production (%j)',
      (env) => {
        const resolved = resolve(pgEnv(env));
        expect(resolved.store).toBe('postgres');
        expect(resolved.postgresProductionEnabled).toBe(false);
        expect(resolved.postgres).not.toBeNull();
      },
    );

    it('only enables isPostgresProductionEnabled for the literal "1"', () => {
      expect(isPostgresProductionEnabled('1')).toBe(true);
      for (const off of [undefined, '0', 'true', ' 1 ']) {
        expect(isPostgresProductionEnabled(off)).toBe(false);
      }
    });

    it('integrates with envConfig(): defaults to mongo, refuses prod postgres when off, allows when on or non-prod', () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      expect(envConfig().DATA_STORE).toBe('mongo');

      process.env.NODE_ENV = 'production';
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = GOOD_POSTGRES_URL;
      expect(() => envConfig()).toThrow(/POSTGRES_PRODUCTION_ENABLED/);

      process.env.POSTGRES_PRODUCTION_ENABLED = '1';
      expect(envConfig().DATA_STORE).toBe('postgres');

      delete process.env.POSTGRES_PRODUCTION_ENABLED;
      process.env.RAILWAY_ENVIRONMENT_NAME = 'preview';
      expect(envConfig().DATA_STORE).toBe('postgres');
    });
  });

  describe('2. Postgres connection settings validation (without connecting)', () => {
    it.each([
      undefined,
      '',
      '   ',
      'not-a-url',
      pgUrl('sslmode=require', 'http'),
      pgUrl('sslmode=require', 'mongodb'),
      pgUrl('sslmode=require', 'mysql'),
      'postgres:///db?sslmode=require',
      `postgres://${SECRET_USER}:${SECRET_PASS}@${SECRET_HOST}:notaport/db?sslmode=require`,
    ])('fails for missing or invalid POSTGRES_URL (%p)', (badUrl) => {
      expect(() => resolve(pgEnv({ POSTGRES_URL: badUrl }))).toThrow(
        /POSTGRES_URL/,
      );
    });

    it.each([
      pgUrl(''),
      pgUrl('sslmode=disable'),
      pgUrl('sslmode=allow'),
      pgUrl('sslmode=prefer'),
      pgUrl('sslmode=invalid'),
      pgUrl('sslmode=require&sslmode=disable'),
    ])('fails when URL does not strictly require TLS (%s)', (badTlsUrl) => {
      expect(() => resolve(pgEnv({ POSTGRES_URL: badTlsUrl }))).toThrow(
        /sslmode/,
      );
    });

    it.each(['require', 'verify-ca', 'verify-full'] as const)(
      'passes with sslmode=%s on postgres:// and postgresql:// with safe defaults',
      (mode) => {
        for (const scheme of ['postgres', 'postgresql']) {
          const url = pgUrl(`sslmode=${mode}`, scheme);
          expect(resolve(pgEnv({ POSTGRES_URL: url })).postgres).toEqual({
            url,
            sslMode: mode,
            enableChannelBinding: true,
            poolSize: 10,
            statementTimeoutMs: 15_000,
            idleInTransactionTimeoutMs: 10_000,
          });
        }
      },
    );

    it('supports channel binding where offered and rejects disabled/invalid channel_binding', () => {
      expect(
        resolve(pgEnv({ POSTGRES_URL: pgUrl('sslmode=require') })).postgres
          ?.enableChannelBinding,
      ).toBe(true);
      expect(
        resolve(
          pgEnv({
            POSTGRES_URL: pgUrl('sslmode=require&channel_binding=prefer'),
          }),
        ).postgres?.enableChannelBinding,
      ).toBe(true);

      for (const badCb of [
        'channel_binding=disable',
        'channel_binding=invalid',
        'channel_binding=prefer&channel_binding=disable',
      ]) {
        expect(() =>
          resolve(pgEnv({ POSTGRES_URL: pgUrl(`sslmode=require&${badCb}`) })),
        ).toThrow(/channel_binding/);
      }
    });

    it('validates POSTGRES_POOL_SIZE bounds (default 10, min 1, max 50)', () => {
      expect(
        resolve(pgEnv({ POSTGRES_POOL_SIZE: '1' })).postgres?.poolSize,
      ).toBe(1);
      expect(
        resolve(pgEnv({ POSTGRES_POOL_SIZE: '50' })).postgres?.poolSize,
      ).toBe(50);
      for (const bad of ['0', '-1', '51', '10.5', '10ms', '', ' 10 ']) {
        expect(() => resolve(pgEnv({ POSTGRES_POOL_SIZE: bad }))).toThrow(
          /POSTGRES_POOL_SIZE/,
        );
      }
    });

    it('validates statement and idle-in-transaction timeouts with safe defaults', () => {
      const bounded = resolve(
        pgEnv({
          POSTGRES_STATEMENT_TIMEOUT_MS: '1',
          POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS: '300000',
        }),
      );
      expect(bounded.postgres?.statementTimeoutMs).toBe(1);
      expect(bounded.postgres?.idleInTransactionTimeoutMs).toBe(300_000);

      for (const bad of ['0', '-5', '300001', '15.5', '5s', '', ' 100 ']) {
        expect(() =>
          resolve(pgEnv({ POSTGRES_STATEMENT_TIMEOUT_MS: bad })),
        ).toThrow(/POSTGRES_STATEMENT_TIMEOUT_MS/);
        expect(() =>
          resolve(pgEnv({ POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS: bad })),
        ).toThrow(/POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS/);
      }
    });
  });

  describe('3. Secret redaction across errors and logger output', () => {
    function captureAllLoggers() {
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
      for (const stream of [process.stdout, process.stderr]) {
        const original = stream.write.bind(stream);
        jest
          .spyOn(stream, 'write')
          .mockImplementation((chunk: unknown, ...rest: unknown[]) => {
            captured.push([chunk]);
            return original(chunk as never, ...(rest as never[]));
          });
      }
      return {
        captured,
        dump: () => inspect(captured, { depth: null }),
      };
    }

    function assertNoSecrets(text: string, rawUrl?: string) {
      if (rawUrl) expect(text).not.toContain(rawUrl);
      for (const token of [
        SECRET_USER,
        SECRET_PASS,
        SECRET_HOST,
        'postgres://',
        'postgresql://',
      ]) {
        expect(text).not.toContain(token);
      }
    }

    function assertErrorHasNoSecrets(caught: unknown, rawUrl?: string) {
      expect(caught).toBeInstanceOf(Error);
      assertNoSecrets(inspect(caught, { depth: null }), rawUrl);

      const visited = new Set<unknown>();
      let current: unknown = caught;
      while (
        current !== undefined &&
        current !== null &&
        !visited.has(current)
      ) {
        visited.add(current);
        if (current instanceof Error) {
          assertNoSecrets(current.message, rawUrl);
          assertNoSecrets(current.stack ?? '', rawUrl);
        } else {
          assertNoSecrets(String(current), rawUrl);
        }
        assertNoSecrets(inspect(current, { depth: null }), rawUrl);

        if (typeof current === 'object') {
          for (const [key, value] of Object.entries(
            current as Record<string, unknown>,
          )) {
            assertNoSecrets(key, rawUrl);
            assertNoSecrets(inspect(value, { depth: null }), rawUrl);
            if (typeof value === 'string') {
              assertNoSecrets(value, rawUrl);
            }
          }
          current = (current as { cause?: unknown }).cause;
        } else {
          break;
        }
      }
    }

    function assertCapturedLogsHaveNoSecrets(
      captured: unknown[][],
      dump: () => string,
      rawUrl?: string,
    ) {
      assertNoSecrets(dump(), rawUrl);
      for (const args of captured) {
        for (const arg of args) {
          if (arg instanceof Error) {
            assertErrorHasNoSecrets(arg, rawUrl);
          } else {
            assertNoSecrets(inspect(arg, { depth: null }), rawUrl);
            if (typeof arg === 'string') {
              assertNoSecrets(arg, rawUrl);
            }
          }
        }
      }
    }

    const FAILURE_CASES: Array<{
      name: string;
      env: Record<string, string | undefined>;
    }> = [
      {
        name: 'production boot refusal',
        env: pgEnv({ NODE_ENV: 'production' }),
      },
      { name: 'missing sslmode', env: pgEnv({ POSTGRES_URL: pgUrl('') }) },
      {
        name: 'sslmode=disable',
        env: pgEnv({ POSTGRES_URL: pgUrl('sslmode=disable') }),
      },
      {
        name: 'sslmode=prefer',
        env: pgEnv({ POSTGRES_URL: pgUrl('sslmode=prefer') }),
      },
      {
        name: 'duplicate sslmode',
        env: pgEnv({ POSTGRES_URL: pgUrl('sslmode=require&sslmode=disable') }),
      },
      {
        name: 'channel_binding=disable',
        env: pgEnv({
          POSTGRES_URL: pgUrl('sslmode=require&channel_binding=disable'),
        }),
      },
      {
        name: 'non-postgres scheme',
        env: pgEnv({ POSTGRES_URL: pgUrl('sslmode=require', 'mysql') }),
      },
      {
        name: 'malformed URL port',
        env: pgEnv({
          POSTGRES_URL: `postgres://${SECRET_USER}:${SECRET_PASS}@${SECRET_HOST}:badport/db?sslmode=require`,
        }),
      },
      {
        name: 'bad POSTGRES_POOL_SIZE',
        env: pgEnv({ POSTGRES_POOL_SIZE: '999' }),
      },
      {
        name: 'bad POSTGRES_STATEMENT_TIMEOUT_MS',
        env: pgEnv({ POSTGRES_STATEMENT_TIMEOUT_MS: '0' }),
      },
      {
        name: 'bad POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS',
        env: pgEnv({ POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS: '0' }),
      },
      {
        name: 'invalid DATA_STORE',
        env: { DATA_STORE: 'sqlite', POSTGRES_URL: GOOD_POSTGRES_URL },
      },
    ];

    it.each(FAILURE_CASES)(
      'never leaks POSTGRES_URL, user, password, or host on $name',
      ({ env }) => {
        const { captured, dump } = captureAllLoggers();
        for (const [k, v] of Object.entries(env)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        for (const run of [
          () => resolve(env),
          () => runBootstrapPreflight(),
          () => envConfig(),
        ]) {
          let caught: unknown;
          try {
            run();
          } catch (err) {
            caught = err;
          }
          assertErrorHasNoSecrets(caught, env.POSTGRES_URL);
        }
        assertCapturedLogsHaveNoSecrets(captured, dump, env.POSTGRES_URL);
      },
    );

    it('never leaks POSTGRES_URL, user, password, or host in boot logs on valid boot', () => {
      const { captured, dump } = captureAllLoggers();
      process.env.NODE_ENV = 'development';
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = GOOD_POSTGRES_URL;

      runBootstrapPreflight();
      expect(envConfig().DATA_STORE).toBe('postgres');
      assertNoSecrets(describeDataStoreConfig(resolveDataStoreConfig()));
      assertCapturedLogsHaveNoSecrets(captured, dump);
    });
  });
});
