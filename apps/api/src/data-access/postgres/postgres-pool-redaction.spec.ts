import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';

import pg from 'pg';

import { createPostgresPool } from './postgres-pool';

const SECRET_USER = 'neon_secret_user_91a7';
const SECRET_PASS = 'Sup3rS3cretPgP4ss_4f8b';
const SECRET_HOST = 'ep-secret-pooler-7c2d.us-east-2.aws.neon.tech';
const DATABASE = 'zz_db_name_rt44';
const GOOD_URL = `postgres://${SECRET_USER}:${SECRET_PASS}@${SECRET_HOST}:5432/${DATABASE}?sslmode=verify-full`;
const SECRETS = [SECRET_USER, SECRET_PASS, SECRET_HOST, DATABASE, GOOD_URL];
const POOL_LABEL = '[postgres pool]';

function assertNoSecrets(text: string): void {
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  expect(text).not.toContain('postgres://');
  expect(text).not.toContain('postgresql://');
}

function printed(error: unknown, extra: unknown[] = []): string {
  const parts = [inspect(error, { depth: 6 }), inspect(extra, { depth: 6 })];
  if (error instanceof Error) {
    parts.push(error.message, error.stack ?? '');
  }
  return parts.join('\n');
}

describe('Postgres pool redaction without a server', () => {
  function pool() {
    const created = createPostgresPool({
      DATA_STORE: 'postgres',
      POSTGRES_URL: GOOD_URL,
    });
    if (created === null) throw new Error('expected a pool');
    return created;
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('util.inspect shows a fixed label and no host, user or database', async () => {
    const created = pool();
    try {
      expect(inspect(created)).toBe(POOL_LABEL);
      assertNoSecrets(inspect(created, { depth: 6 }));
    } finally {
      await created.end();
    }
  });

  it('toJSON shows a fixed label and no host, user or database', async () => {
    const created = pool();
    try {
      expect(JSON.stringify(created)).toBe(JSON.stringify(POOL_LABEL));
      assertNoSecrets(JSON.stringify(created));
    } finally {
      await created.end();
    }
  });

  it('redacts a pool error event and keeps SQLSTATE 40001', async () => {
    const created = pool();
    const seen: unknown[][] = [];
    created.on('error', (...args: unknown[]) => {
      seen.push(args);
    });
    const raw = Object.assign(
      new Error(
        `password authentication failed for user "${SECRET_USER}" on ${SECRET_HOST}/${DATABASE}`,
      ),
      {
        code: '40001',
        host: SECRET_HOST,
        address: SECRET_HOST,
        cert: { subject: { CN: SECRET_HOST } },
      },
    );
    const captured: unknown[][] = [];
    const record = (...args: unknown[]) => {
      captured.push(args);
    };
    try {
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
      created.emit('error', raw);
      expect(seen).toHaveLength(1);
      const error = seen[0][0];
      expect((error as { code?: string }).code).toBe('40001');
      const text = [
        printed(error, seen[0]),
        inspect(captured, { depth: 6 }),
        writes.join('\n'),
      ].join('\n');
      assertNoSecrets(text);
      expect(text).not.toContain(SECRET_PASS);
    } finally {
      await created.end();
    }
  });

  it('refuses a query config callback and a submittable before either can leak', async () => {
    const created = pool();
    const Client = (
      created as unknown as {
        options: { Client: new (config?: pg.ClientConfig) => pg.Client };
      }
    ).options.Client;
    const client = new Client({
      host: SECRET_HOST,
      port: 5432,
      user: SECRET_USER,
      password: SECRET_PASS,
      database: DATABASE,
    });
    const refused =
      'a statement on the database failed: a query with its own callback or a submittable is refused';
    const refuse = (run: () => unknown): void => {
      let caught: unknown;
      try {
        run();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe(refused);
      assertNoSecrets(printed(caught));
    };
    try {
      let callbackSaw: unknown = 'not called';
      refuse(() =>
        client.query({
          text: `SELECT '${SECRET_USER}'`,
          callback: (error: unknown) => {
            callbackSaw = error;
          },
        } as pg.QueryConfig),
      );
      expect(callbackSaw).toBe('not called');

      const submitted = new pg.Query(`SELECT '${SECRET_USER}'`);
      const events: unknown[] = [];
      submitted.on('error', (error: unknown) => {
        events.push(error);
      });
      refuse(() => client.query(submitted as unknown as pg.QueryConfig));
      expect(events).toEqual([]);
    } finally {
      await client.end();
      await created.end();
    }
  });
});
