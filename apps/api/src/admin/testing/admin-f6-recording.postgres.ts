import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import {
  Global,
  Module,
  ValidationPipe,
  type CanActivate,
  type DynamicModule,
  type ExecutionContext,
  type INestApplication,
  type Provider,
  type Type,
} from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool, PoolClient, QueryResult } from 'pg';
import request from 'supertest';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import {
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  RECORDED_HQ_ADMIN,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

export const ADMIN_F6_RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
export const ADMIN_F6_RECORDED_SECRET = 'recorded-secret';
export const ADMIN_F6_FORGED_SECRET = 'not-the-recorded-secret';
export const ADMIN_F6_TRANSPORT_HEADERS = new Set([
  'connection',
  'date',
  'etag',
  'keep-alive',
]);
const ADMIN_F6_HTTP_TRANSPORT_HEADERS = new Set([
  'connection',
  'date',
  'keep-alive',
]);

const KNOWN_SECRETS: ReadonlyArray<[string, string]> = [
  ['recorded secret', ADMIN_F6_RECORDED_SECRET],
  ['forged secret', ADMIN_F6_FORGED_SECRET],
];

const TOKEN_PATTERN = /eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*/g;

export interface AdminF6PostgresHandle {
  server: TestPostgres;
  pool: Pool;
  postgresUrl: string;
  stop: () => Promise<void>;
}

/** Boots ephemeral PostgreSQL 19, applies all migrations, and returns connection handle. */
export async function startAdminF6Postgres(
  schema = 'public',
  poolSize = 4,
): Promise<AdminF6PostgresHandle> {
  const server = await startTestPostgres();
  const pool = server.newPool(poolSize);
  await applyAllMigrations(pool, schema);

  const rawUrl =
    (pool as unknown as { options?: { connectionString?: string } }).options
      ?.connectionString ?? 'postgresql://localhost:5432/postgres';
  const parsed = new URL(rawUrl);
  parsed.search = '?sslmode=require';

  return {
    server,
    pool,
    postgresUrl: parsed.toString(),
    stop: async () => {
      await pool.end().catch(() => undefined);
      await server.stop();
    },
  };
}

/** Creates a global fake Mongoose Connection module so Nest DI boots cleanly under DATA_STORE=postgres. */
export function createAdminF6FakeConnectionModule(
  extraProviders: Provider[] = [],
  extraExports: Array<Provider | string | symbol | Function> = [],
) {
  @Global()
  @Module({
    providers: [
      {
        provide: getConnectionToken(),
        useValue: {
          models: {},
          model: () => ({}),
          collection: () => ({}),
        },
      },
      ...extraProviders,
    ],
    exports: [getConnectionToken(), ...extraExports],
  })
  class AdminF6FakeConnectionModule {}

  return AdminF6FakeConnectionModule;
}

/** Verifies every `.json` recording across `dir` (and optional subdirs) was replayed. */
export function checkF6Replayed(
  dir: string,
  replayed: Set<string>,
  subDirs: string[] = [],
): void {
  const missing: string[] = [];
  if (existsSync(dir)) {
    for (const file of readdirSync(dir).sort()) {
      if (file.endsWith('.json') && !replayed.has(file)) {
        missing.push(file);
      }
    }
  }
  for (const sub of subDirs) {
    const subPath = path.join(dir, sub);
    if (!existsSync(subPath)) continue;
    for (const file of readdirSync(subPath).sort()) {
      if (file.endsWith('.json') && !replayed.has(`${sub}/${file}`)) {
        missing.push(`${sub}/${file}`);
      }
    }
  }
  checkEveryStepReplayed(missing, dir, jestRunFilter());
}

/** Converts a signed or unsigned JWT compact token into its deterministic marker. */
function markAdminToken(token: string): string {
  const parts = token.split('.');
  if (parts.length !== 3) return token;
  const [head, body, signature] = parts;
  const headText = Buffer.from(head, 'base64url').toString('utf8');
  const bodyText = Buffer.from(body, 'base64url').toString('utf8');
  const canonical = (text: string, part: string) =>
    Buffer.from(text, 'utf8').toString('base64url') === part;
  if (!canonical(headText, head) || !canonical(bodyText, body)) return token;
  if (signature === '') return `<unsigned token ${headText}.${bodyText}>`;
  for (const [label, secret] of KNOWN_SECRETS) {
    const expected = createHmac('sha256', secret)
      .update(`${head}.${body}`)
      .digest('base64url');
    if (signature === expected) {
      return `<token signed with the ${label} ${headText}.${bodyText}>`;
    }
  }
  return token;
}

export function markAdminTokens(text: string): string {
  return text.replace(TOKEN_PATTERN, markAdminToken);
}

export function markAdminTokensInJson(text: string): string {
  return text.replace(TOKEN_PATTERN, (token) =>
    JSON.stringify(markAdminToken(token)).slice(1, -1),
  );
}

export function markAdminDeep(value: unknown): unknown {
  if (typeof value === 'string') return markAdminTokens(value);
  if (Array.isArray(value)) return value.map(markAdminDeep);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = markAdminDeep(v);
    }
    return out;
  }
  return value;
}

const STEP_BASE_2099 = new Date('2099-11-15T05:00:00.000Z');

export function stepClock2099(name: string): Date {
  return new Date(
    STEP_BASE_2099.getTime() + Number.parseInt(name, 10) * 60_000,
  );
}

export type PgQueryHook = {
  match: RegExp | ((sql: string, params: unknown[]) => boolean);
  call?: number | 'every';
  reject?: unknown;
  resolve?: QueryResult<Record<string, unknown>>;
  instead?: (
    origQuery: (sqlOrConfig: unknown, params?: unknown[]) => Promise<unknown>,
    sql: string,
    params: unknown[],
  ) => Promise<unknown>;
  after?: (sql: string, params: unknown[]) => Promise<void> | void;
};

/**
 * Installs temporary SQL-level hooks on both `pool.query` and pooled
 * `PoolClient.query` calls for simulating PG failures or concurrency races.
 */
export function installPgQueryHooks(
  pool: Pool,
  hooks: PgQueryHook[],
): () => void {
  const counts = hooks.map(() => 0);
  const wrapTarget = (target: {
    query: (...args: unknown[]) => unknown;
  }): (() => void) => {
    const orig = target.query.bind(target);
    const patched = async (
      sqlOrConfig: unknown,
      params?: unknown[],
    ): Promise<unknown> => {
      const sql =
        typeof sqlOrConfig === 'string'
          ? sqlOrConfig
          : String((sqlOrConfig as { text?: string })?.text ?? '');
      const boundParams = Array.isArray(params)
        ? params
        : ((sqlOrConfig as { values?: unknown[] })?.values ?? []);

      for (let i = 0; i < hooks.length; i++) {
        const hook = hooks[i];
        const matched =
          hook.match instanceof RegExp
            ? hook.match.test(sql)
            : hook.match(sql, boundParams);
        if (!matched) continue;
        counts[i] += 1;
        const targetCall = hook.call ?? 1;
        if (targetCall === 'every' || counts[i] === targetCall) {
          if (hook.instead !== undefined) {
            return hook.instead(orig, sql, boundParams);
          }
          if (hook.reject !== undefined) {
            throw hook.reject;
          }
          if (hook.resolve !== undefined) {
            return hook.resolve;
          }
          const result = await orig(sqlOrConfig, params);
          if (hook.after) {
            await hook.after(sql, boundParams);
          }
          return result;
        }
      }
      return orig(sqlOrConfig, params);
    };
    (target as { query: unknown }).query = patched;
    return () => {
      (target as { query: unknown }).query = orig;
    };
  };

  const restorePool = wrapTarget(
    pool as unknown as { query: (...args: unknown[]) => unknown },
  );
  const origConnect = pool.connect.bind(pool);
  const clientRestorers: Array<() => void> = [];
  (pool as unknown as { connect: () => Promise<PoolClient> }).connect =
    async () => {
      const client = await origConnect();
      const restoreClient = wrapTarget(
        client as unknown as { query: (...args: unknown[]) => unknown },
      );
      clientRestorers.push(restoreClient);
      const origRelease = client.release.bind(client);
      (
        client as unknown as { release: (err?: boolean | Error) => void }
      ).release = (err?: boolean | Error) => {
        restoreClient();
        return origRelease(err);
      };
      return client;
    };

  return () => {
    restorePool();
    (pool as unknown as { connect: typeof origConnect }).connect = origConnect;
    for (const r of clientRestorers) r();
  };
}

/** Saves and applies `process.env` overrides; returns restore callback. */
export function applyEnvOverrides(
  overrides: Record<string, string | undefined>,
): () => void {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of prev.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

/** Freezes Date while leaving node/pg/timer scheduling intact. */
export function freezeAdminF6Clock(now: Date = ADMIN_F6_RECORDED_NOW): void {
  jest.useFakeTimers({
    now,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

export interface AdminF6HttpAppOptions {
  pool: Pool;
  modules: Type[];
  guards: Type[];
  user?: Record<string, unknown>;
  standIns?: Array<[Type, Type | DynamicModule]>;
  providers?: Array<[unknown, unknown]>;
}

/** Boots a recorded NestJS HTTP app against an ephemeral PG19 pool. */
export async function startAdminF6HttpApp(
  options: AdminF6HttpAppOptions,
): Promise<{ app: INestApplication; caller: Record<string, unknown> }> {
  const caller: Record<string, unknown> =
    options.user ?? structuredClone(RECORDED_HQ_ADMIN);
  const builder = Test.createTestingModule({
    imports: options.modules,
  })
    .overrideProvider(POSTGRES_POOL)
    .useValue(options.pool);

  const letIn: CanActivate = {
    canActivate: (context: ExecutionContext) => {
      context.switchToHttp().getRequest().user = { ...caller };
      return true;
    },
  };
  for (const guard of options.guards) {
    builder.overrideGuard(guard).useValue(letIn);
  }
  for (const [real, standIn] of options.standIns ?? []) {
    builder.overrideModule(real).useModule(standIn);
  }
  for (const [token, value] of options.providers ?? []) {
    builder.overrideProvider(token).useValue(value);
  }

  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return { app, caller };
}

/** Reads newly inserted `admin_activity_events` rows in insertion order, matching `newRowsIn`. */
export async function readNewAdminActivityRows(
  pool: Pool,
  beforeIds: ReadonlySet<string>,
  schema = 'public',
): Promise<Array<Record<string, unknown>>> {
  const res = await pool.query<{
    id: string;
    occurred_at: Date | string;
    actor_type: string;
    actor_id: string | null;
    actor_label: string | null;
    action: string;
    entity_type: string;
    entity_id: string | null;
    summary: string;
    metadata: Record<string, unknown> | null;
    access_kind: string | null;
    via: string | null;
    expire_at: Date | string | null;
  }>(
    `SELECT id, occurred_at, actor_type, actor_id, actor_label, action, entity_type, entity_id, summary, metadata, access_kind, via, expire_at
     FROM "${schema}".admin_activity_events
     ORDER BY ctid ASC`,
  );
  const out: Array<Record<string, unknown>> = [];
  for (const r of res.rows) {
    if (beforeIds.has(r.id)) continue;
    const row: Record<string, unknown> = {
      occurred_at: new Date(r.occurred_at).toISOString(),
      actor_type: r.actor_type,
    };
    if (r.actor_id !== null) row.actor_id = r.actor_id;
    if (r.actor_label !== null) row.actor_label = r.actor_label;
    row.action = r.action;
    row.entity_type = r.entity_type;
    if (r.entity_id !== null) row.entity_id = r.entity_id;
    row.summary = r.summary;
    if (r.metadata !== null && Object.keys(r.metadata).length > 0) {
      row.metadata = r.metadata;
    }
    if (r.access_kind !== null) row.access_kind = r.access_kind;
    if (r.via !== null) row.via = r.via;
    if (r.expire_at !== null) {
      row.expire_at = new Date(r.expire_at).toISOString();
    }
    out.push(row);
  }
  return out;
}

export interface AdminF6HttpReplayOptions {
  pool: Pool;
  httpServer: Parameters<typeof request>[0];
  dir: string;
  name: string;
  req: RecordedRequest;
  replayed: Set<string>;
  schema?: string;
  hooks?: PgQueryHook[];
  includeActivityRows?: boolean;
  extraEffects?: (ctx: {
    beforeRun: () => Promise<void>;
    afterRun: () => Promise<Record<string, unknown>>;
  }) => void;
  beforeStep?: () => Promise<void>;
  afterStep?: () => Promise<Record<string, unknown>>;
  logsEffect?: EffectSource;
  normalizeRecorded?: (recorded: {
    request: RecordedRequest;
    response: {
      status: number;
      headers: Record<string, unknown>;
      body: unknown;
    };
    effects?: Record<string, unknown>;
  }) => void;
  normalizeLiveEffects?: (effects: Record<string, unknown>) => void;
  skipRawTextCheck?: boolean;
}

/** Replays one HTTP recorded JSON step against the PG-backed NestJS HTTP server. */
export async function replayAdminF6HttpStep(
  opts: AdminF6HttpReplayOptions,
): Promise<void> {
  const schema = opts.schema ?? 'public';
  const file = `${opts.name}.json`;
  opts.replayed.add(file);

  const recorded = JSON.parse(
    readFileSync(path.join(opts.dir, file), 'utf8'),
  ) as {
    request: RecordedRequest;
    response: {
      status: number;
      headers: Record<string, unknown>;
      body: unknown;
    };
    effects?: Record<string, unknown>;
  };

  let beforeActIds = new Set<string>();
  if (opts.includeActivityRows !== false) {
    const pre = await opts.pool.query<{ id: string }>(
      `SELECT id FROM "${schema}".admin_activity_events`,
    );
    beforeActIds = new Set(pre.rows.map((r) => r.id));
  }
  if (opts.beforeStep) {
    await opts.beforeStep();
  }

  const logsEffect = opts.logsEffect ?? everyLogEffect();
  await logsEffect.begin();
  const restoreHooks = installPgQueryHooks(opts.pool, opts.hooks ?? []);

  let res: request.Response;
  let logs: unknown[] = [];
  try {
    const method = opts.req.method.toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete';
    const call = request(opts.httpServer)[method](opts.req.path);
    for (const [header, value] of Object.entries(opts.req.headers ?? {})) {
      call.set(header, value);
    }
    res = await (opts.req.body === undefined
      ? call
      : call.send(opts.req.body as object));
  } finally {
    logs = (await logsEffect.end()) as unknown[];
    restoreHooks();
  }

  const json = /\bjson\b/.test(String(res.headers['content-type']));
  const body = json ? JSON.parse(res.text) : res.text;
  const headers = Object.fromEntries(
    Object.keys(res.headers)
      .filter((header) => !ADMIN_F6_HTTP_TRANSPORT_HEADERS.has(header))
      .sort()
      .map((header) => [header, res.headers[header]]),
  );

  const liveEffects: Record<string, unknown> = {};
  if (opts.includeActivityRows !== false) {
    liveEffects.admin_activity_events = await readNewAdminActivityRows(
      opts.pool,
      beforeActIds,
      schema,
    );
  }
  if (opts.afterStep) {
    Object.assign(liveEffects, await opts.afterStep());
  }
  liveEffects.logs = JSON.parse(JSON.stringify(logs));
  if (opts.normalizeLiveEffects) {
    opts.normalizeLiveEffects(liveEffects);
  }

  const expectedEffects: Record<string, unknown> = {};
  if (recorded.effects) {
    if (
      opts.includeActivityRows !== false &&
      'admin_activity_events' in recorded.effects
    ) {
      expectedEffects.admin_activity_events =
        recorded.effects.admin_activity_events;
    }
    for (const k of Object.keys(liveEffects)) {
      if (k !== 'admin_activity_events' && k in recorded.effects) {
        expectedEffects[k] = recorded.effects[k];
      }
    }
  }
  if (opts.normalizeRecorded) {
    opts.normalizeRecorded({
      request: recorded.request,
      response: recorded.response,
      effects: expectedEffects,
    });
  }

  expect({
    request: opts.req,
    response: { status: res.status, headers, body },
  }).toStrictEqual({
    request: recorded.request,
    response: recorded.response,
  });
  if (!opts.skipRawTextCheck) {
    expect(res.text).toBe(
      json
        ? JSON.stringify(recorded.response.body)
        : (recorded.response.body as string),
    );
  }
  if (
    Object.keys(expectedEffects).length > 0 ||
    Object.keys(liveEffects).length > 0
  ) {
    expect(JSON.parse(JSON.stringify(liveEffects))).toStrictEqual(
      expectedEffects,
    );
  }
}
