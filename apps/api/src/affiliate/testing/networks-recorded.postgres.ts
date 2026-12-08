import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  Global,
  Logger,
  Module,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  type Type,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { ValidationPipe } from '@nestjs/common';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

export const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive', 'etag']);

export function describeWhenPg(label: string, fn: () => void): void {
  const skipReason = postgresTestSkipReason();
  if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
    throw new Error(skipReason);
  }
  const suite = skipReason === null ? describe : describe.skip;
  if (skipReason !== null) {
    console.warn(`[${label}] skipped: ${skipReason}`);
  }
  suite(label, fn);
}

const DEFAULT_MONGOOSE_CONNECTION_TOKEN = 'DatabaseConnection';

@Global()
@Module({
  providers: [
    {
      provide: DEFAULT_MONGOOSE_CONNECTION_TOKEN,
      useValue: { models: {}, model: () => ({}) },
    },
  ],
  exports: [DEFAULT_MONGOOSE_CONNECTION_TOKEN],
})
class FakeMongooseConnectionModule {}

export function saveEnv(keys: readonly string[]): () => void {
  const saved = new Map<string, string | undefined>();
  for (const k of keys) saved.set(k, process.env[k]);
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

export async function bootPgTestServer(schema = 'public'): Promise<{
  server: TestPostgres;
  pool: Pool;
  stop: () => Promise<void>;
}> {
  const server = await startTestPostgres();
  const pool = server.newPool();
  if (schema !== 'public') {
    await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  }
  await applyAllMigrations(pool, schema);
  return {
    server,
    pool,
    stop: async () => {
      await pool.end().catch(() => undefined);
      await server.stop();
    },
  };
}

export async function withBrokenPgTable<T>(
  pool: Pool,
  schema: string,
  table: string,
  fn: () => Promise<T>,
): Promise<T> {
  const backup = `${table}__bak_${Date.now()}`;
  await pool.query(`ALTER TABLE "${schema}"."${table}" RENAME TO "${backup}"`);
  await pool.query(
    `CREATE VIEW "${schema}"."${table}" AS SELECT * FROM "${schema}"."${backup}" WHERE 1 / 0 = 0`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(`DROP VIEW IF EXISTS "${schema}"."${table}"`);
    await pool.query(
      `ALTER TABLE "${schema}"."${backup}" RENAME TO "${table}"`,
    );
  }
}

function normalizeHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (!TRANSPORT_HEADERS.has(lower)) {
      out[lower] = v;
    }
  }
  return out;
}

export function encodeJson(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  return JSON.parse(JSON.stringify(value));
}

export async function replayPgHttpRecording(options: {
  app: INestApplication;
  dir: string;
  name: string;
  req: RecordedRequest;
  replayed: Set<string>;
  maskHeaders?: boolean;
  normalizeBody?: (body: unknown) => unknown;
}): Promise<void> {
  options.replayed.add(`${options.name}.json`);
  const file = path.join(options.dir, `${options.name}.json`);
  const recorded = JSON.parse(readFileSync(file, 'utf8')) as {
    request: RecordedRequest;
    response: {
      status: number;
      headers: Record<string, string>;
      body: unknown;
    };
  };

  let agent = request(options.app.getHttpServer())[
    options.req.method.toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete'
  ](options.req.path);
  for (const [k, v] of Object.entries(options.req.headers ?? {})) {
    agent = agent.set(k, v);
  }
  if (options.req.body !== undefined) {
    agent = agent.send(options.req.body as string | object);
  }
  const res = await agent;
  const rawBody =
    res.body && Object.keys(res.body).length > 0
      ? res.body
      : res.text
        ? (() => {
            try {
              return JSON.parse(res.text);
            } catch {
              return res.text;
            }
          })()
        : res.body;

  const actualBody = options.normalizeBody
    ? options.normalizeBody(rawBody)
    : rawBody;
  const expectedBody = options.normalizeBody
    ? options.normalizeBody(recorded.response.body)
    : recorded.response.body;

  expect(res.status).toBe(recorded.response.status);
  expect(actualBody).toEqual(expectedBody);
  if (options.maskHeaders !== false) {
    const actualHeaders = normalizeHeaders(
      res.headers as Record<string, string>,
    );
    const expectedHeaders = normalizeHeaders(recorded.response.headers);
    for (const [k, v] of Object.entries(expectedHeaders)) {
      if (k === 'content-length') continue;
      expect(actualHeaders[k]).toBe(v);
    }
  }
}

export function assertReplayedAll(
  dir: string,
  replayed: Set<string>,
  notPostgres: readonly string[] = [],
): void {
  const skip = new Set(notPostgres.map((n) => `${n}.json`));
  const expectedFiles = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json') && !skip.has(f))
        .sort()
    : [];
  const missing = expectedFiles.filter((f) => !replayed.has(f));
  checkEveryStepReplayed(missing, dir, jestRunFilter());
}

export async function createPgHttpApp(options: {
  pool: Pool;
  modules: Type[];
  guards?: Array<Type<CanActivate>>;
  user?: Record<string, unknown>;
  bootstrapWork?: Array<[object, string]>;
  overrideProviders?: Array<{ token: unknown; useValue: unknown }>;
  overrideModules?: Array<{ target: Type; replacement: Type }>;
}): Promise<{ app: INestApplication; close: () => Promise<void> }> {
  const restoredBootstrap: Array<() => void> = [];
  for (const [proto, method] of options.bootstrapWork ?? []) {
    const spy = jest
      .spyOn(proto as Record<string, () => Promise<void>>, method)
      .mockResolvedValue(undefined);
    restoredBootstrap.push(() => spy.mockRestore());
  }

  let builder = Test.createTestingModule({
    imports: [FakeMongooseConnectionModule, ...options.modules],
  })
    .overrideProvider(POSTGRES_POOL)
    .useValue(options.pool);

  for (const guard of options.guards ?? []) {
    builder = builder.overrideGuard(guard).useValue({
      canActivate: (ctx: ExecutionContext) => {
        if (options.user) {
          const req = ctx.switchToHttp().getRequest();
          req.user = options.user;
        }
        return true;
      },
    });
  }
  for (const mod of options.overrideModules ?? []) {
    builder = builder.overrideModule(mod.target).useModule(mod.replacement);
  }
  for (const item of options.overrideProviders ?? []) {
    builder = builder.overrideProvider(item.token).useValue(item.useValue);
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();

  return {
    app,
    close: async () => {
      await app.close();
      await moduleRef.close();
      for (const restore of restoredBootstrap) restore();
    },
  };
}

export function captureNestWarnings(): {
  begin: () => void;
  end: () => string[];
} {
  let active: string[] | null = null;
  let spy: jest.SpyInstance | null = null;
  return {
    begin: () => {
      active = [];
      spy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation((message: unknown) => {
          active?.push(String(message));
        });
    },
    end: () => {
      spy?.mockRestore();
      spy = null;
      const out = active ?? [];
      active = null;
      return out;
    },
  };
}
