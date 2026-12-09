import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import {
  applyMigrationFile,
  MIGRATIONS_DIR,
} from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed as checkEveryRecordedStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

export type AdminF7PgContext = {
  pg: TestPostgres;
  pool: Pool;
  db: PgQueryExecutor;
  schema: string;
  tx: DirectPgTransactionAdapter;
  close: () => Promise<void>;
};

export async function startAdminF7Pg(
  schemaPrefix: string,
): Promise<AdminF7PgContext> {
  const pg = await startTestPostgres();
  const pool = pg.newPool();
  const label = schemaPrefix.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const schema = await pg.createSchema(label);
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    await applyMigrationFile(pool, file, schema);
  }
  const db = toPgExecutor(pool);
  const tx = new DirectPgTransactionAdapter(pool);
  return {
    pg,
    pool,
    db,
    schema,
    tx,
    close: async () => {
      await pool.end();
      await pg.stop();
    },
  };
}

export async function truncateAdminF7Tables(
  ctx: AdminF7PgContext,
  tables: readonly string[],
): Promise<void> {
  const refs = tables.map((t) => pgTable(t, ctx.schema));
  const joined = refs.map((r) => r.sqlText).join(', ');
  await ctx.db.execute(
    pgSql`TRUNCATE TABLE ${pgRaw(joined)} RESTART IDENTITY CASCADE`,
  );
}

export function hexOf(value: string | Types.ObjectId): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value).toLowerCase();
}

export function readRecordedJson<T = unknown>(dir: string, name: string): T {
  const file = path.join(dir, name.endsWith('.json') ? name : `${name}.json`);
  if (!existsSync(file)) {
    throw new Error(`Missing recording ${file}.`);
  }
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

export function installAdminF7AppGlobals(app: INestApplication): void {
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
}

const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

function stripVersionKey(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripVersionKey);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__v') continue;
      out[k] = stripVersionKey(v);
    }
    return out;
  }
  return value;
}

export async function replayAdminF7Http(
  app: INestApplication,
  dir: string,
  name: string,
  req: RecordedRequest,
  replayed: Set<string>,
  options: {
    ignoreEtag?: boolean;
    ignoreVersionKey?: boolean;
    compareExactText?: boolean;
  } = {},
): Promise<void> {
  replayed.add(`${name}.json`);
  const method = req.method.toLowerCase() as
    'get' | 'post' | 'put' | 'patch' | 'delete';
  const call = request(app.getHttpServer())[method](req.path);
  for (const [header, value] of Object.entries(req.headers ?? {})) {
    call.set(header, value);
  }
  const res = await (req.body === undefined
    ? call
    : call.send(req.body as object));
  const json = /\bjson\b/.test(String(res.headers['content-type']));
  const rawBody = json ? JSON.parse(res.text) : res.text;
  const live = {
    request: JSON.parse(JSON.stringify(req)),
    response: {
      status: res.status,
      headers: Object.fromEntries(
        Object.keys(res.headers)
          .filter(
            (h) =>
              !TRANSPORT_HEADERS.has(h) &&
              !(options.ignoreEtag && (h === 'etag' || h === 'content-length')),
          )
          .sort()
          .map((h) => [h, res.headers[h]]),
      ),
      body: options.ignoreVersionKey ? stripVersionKey(rawBody) : rawBody,
    },
  };
  const recorded = readRecordedJson<{
    request: unknown;
    response: {
      status: number;
      headers: Record<string, string>;
      body: unknown;
    };
  }>(dir, name);
  const expectedHeaders = Object.fromEntries(
    Object.entries(recorded.response.headers).filter(
      ([h]) =>
        !(options.ignoreEtag && (h === 'etag' || h === 'content-length')),
    ),
  );
  const expectedBody = options.ignoreVersionKey
    ? stripVersionKey(recorded.response.body)
    : recorded.response.body;
  expect(live).toStrictEqual({
    request: recorded.request,
    response: {
      status: recorded.response.status,
      headers: expectedHeaders,
      body: expectedBody,
    },
  });
  if (!options.ignoreEtag && options.compareExactText !== false) {
    const body = recorded.response.body;
    expect(res.text).toBe(json ? JSON.stringify(body) : body);
  }
}

export function checkEveryStepReplayed(
  replayed: Set<string>,
  dir: string,
): void {
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
    : [];
  const orphans = files.filter((f) => !replayed.has(f));
  checkEveryRecordedStepReplayed(orphans, dir, jestRunFilter());
}
