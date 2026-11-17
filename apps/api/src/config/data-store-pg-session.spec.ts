import { inspect } from 'node:util';

import { resolveDataStoreConfig } from './data-store.config';

const SECRET_USER = 'neon_secret_user_91a7';
const SECRET_PASS = 'Sup3rS3cretPgP4ss_4f8b';
const SECRET_HOST = 'ep-secret-pooler-7c2d.us-east-2.aws.neon.tech';
const GOOD_URL = `postgres://${SECRET_USER}:${SECRET_PASS}@${SECRET_HOST}:5432/gogocash?sslmode=verify-full`;

/**
 * libpq session variables the driver reads when the pool does not set them.
 * The value is a canary: a refusal may name the variable and never this text.
 */
const SESSION_VALUE = 'zzSessionValue9f3e';
const SESSION_VARIABLES = [
  'PGOPTIONS',
  'PGREPLICATION',
  'PGBINARY',
  'PGCLIENT_ENCODING',
  'PGSSLNEGOTIATION',
] as const;

describe('DATA_STORE=postgres refuses libpq session variables', () => {
  it.each(SESSION_VARIABLES)(
    'refuses %s, names the variable, and leaves the value out of the error',
    (name) => {
      let caught: unknown;
      try {
        resolveDataStoreConfig({
          DATA_STORE: 'postgres',
          POSTGRES_URL: GOOD_URL,
          [name]: SESSION_VALUE,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const error = caught as Error;
      expect(error.message).toContain(name);
      expect(error.message).not.toContain(SESSION_VALUE);
      const printed = [
        error.message,
        error.stack ?? '',
        inspect(error, { depth: 6 }),
      ].join('\n');
      expect(printed).not.toContain(SESSION_VALUE);
      expect(printed).not.toContain(SECRET_PASS);
      expect(printed).not.toContain(GOOD_URL);
    },
  );

  it('does not refuse an empty session variable', () => {
    const env: NodeJS.ProcessEnv = {
      DATA_STORE: 'postgres',
      POSTGRES_URL: GOOD_URL,
    };
    for (const name of SESSION_VARIABLES) env[name] = '';
    expect(resolveDataStoreConfig(env).store).toBe('postgres');
  });

  it('ignores the session variables when DATA_STORE=mongo or unset', () => {
    const set = Object.fromEntries(
      SESSION_VARIABLES.map((name) => [name, SESSION_VALUE]),
    );
    for (const dataStore of [undefined, 'mongo'] as const) {
      const config = resolveDataStoreConfig({
        ...set,
        ...(dataStore === undefined ? {} : { DATA_STORE: dataStore }),
        POSTGRES_URL: 'not-a-url',
        POSTGRES_POOL_SIZE: '0',
      });
      expect(config).toEqual({
        store: 'mongo',
        postgresProductionEnabled: false,
        postgres: null,
      });
      expect(inspect(config, { depth: 6 })).not.toContain(SESSION_VALUE);
    }
  });
});
