import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  Global,
  Logger,
  Module,
  ValidationPipe,
  type CanActivate,
  type DynamicModule,
  type ExecutionContext,
  type INestApplication,
  type Type,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { Lease, LeasePort } from 'src/data-access/lease.port';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';

import {
  COMMAND_SELECT_COLUMNS,
  CLEANUP_SELECT_COLUMNS,
  hexIdOf,
  isoOrNull,
  rowToCleanup,
  rowToCommand,
  type QuestMediaCleanupPgRow,
  type QuestMediaCommandPgRow,
} from '../quest-media-postgres.mapper';
import {
  insertQuestRow,
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  type QuestPgRow,
} from '../quest-postgres.mapper';
import {
  seedActivities,
  storedActivityEvents,
} from './quest-catalog-insights.postgres';

const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');

const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

type Row = Record<string, unknown>;

export function describePgPointRecorded(name: string, fn: () => void): void {
  const skipReason = postgresTestSkipReason();
  if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
    throw new Error(skipReason);
  }
  if (skipReason !== null) {
    console.warn(`[point postgres recorded spec] skipped: ${skipReason}`);
    describe.skip(name, fn);
    return;
  }
  describe(name, fn);
}

@Global()
@Module({
  providers: [
    {
      provide: 'DatabaseConnection',
      useValue: {
        models: {},
        model: () => ({}),
        collection: () => ({}),
      },
    },
    {
      provide: POSTGRES_POOL,
      useValue: null,
    },
  ],
  exports: ['DatabaseConnection', POSTGRES_POOL],
})
class FakeConnectionModule {}

export function freezePgPointClock(now: Date = RECORDED_NOW): void {
  jest.useFakeTimers({
    now,
    doNotFake: [
      'nextTick',
      'setImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
    ],
  });
}

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  return randomBytes(12).toString('hex');
}

function coerceDate(value: unknown): Date | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function coerceIso(value: unknown): string | null {
  return coerceDate(value)?.toISOString() ?? null;
}

export async function bootPgPointSchema(label = 'point'): Promise<{
  server: TestPostgres;
  pool: Pool;
  schema: string;
  postgresUrl: string;
}> {
  const server = await startTestPostgres();
  const schema = await server.createSchema(label);
  const pool = server.newPool(10);
  await applyAllMigrations(pool, schema);
  const rawUrl =
    (pool as unknown as { options?: { connectionString?: string } }).options
      ?.connectionString ?? 'postgresql://localhost:5432/postgres';
  const parsed = new URL(rawUrl);
  parsed.search = '?sslmode=require';
  return { server, pool, schema, postgresUrl: parsed.toString() };
}

export async function bootPgPointApp(options: {
  modules: Array<Type | DynamicModule>;
  guards?: Type[];
  standIns?: Array<[Type, Type | DynamicModule]>;
  providers?: Array<[unknown, unknown]>;
  user?: Record<string, unknown>;
  env?: Record<string, string | undefined>;
  label?: string;
  bootstrapWork?: Array<[Type | string | symbol, string]>;
}): Promise<{
  server: TestPostgres;
  pool: Pool;
  schema: string;
  app: INestApplication;
  moduleRef: Awaited<
    ReturnType<ReturnType<typeof Test.createTestingModule>['compile']>
  >;
  close: () => Promise<void>;
}> {
  const { server, pool, schema, postgresUrl } = await bootPgPointSchema(
    options.label ?? 'point',
  );
  const savedEnv = new Map<string, string | undefined>();
  const setEnv = (key: string, value: string | undefined) => {
    if (!savedEnv.has(key)) {
      savedEnv.set(key, process.env[key]);
    }
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  setEnv('DATA_STORE', 'postgres');
  setEnv('POSTGRES_SCHEMA', schema);
  setEnv('POSTGRES_URL', postgresUrl);
  for (const [key, value] of Object.entries(options.env ?? {})) {
    setEnv(key, value);
  }

  let builder = Test.createTestingModule({
    imports: [FakeConnectionModule, ...options.modules],
  });
  for (const [original, replacement] of options.standIns ?? []) {
    builder = builder.overrideModule(original).useModule(replacement);
  }
  const modBuilder = builder.overrideProvider(POSTGRES_POOL).useValue(pool);
  for (const [token, value] of options.providers ?? []) {
    modBuilder.overrideProvider(token).useValue(value);
  }

  const userObj = options.user ?? {};
  const guard: CanActivate = {
    canActivate(context: ExecutionContext): boolean {
      const req = context.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { ...userObj };
      return true;
    },
  };
  for (const g of options.guards ?? []) {
    modBuilder.overrideGuard(g).useValue(guard);
  }

  let moduleRef: Awaited<ReturnType<typeof modBuilder.compile>>;
  let app: INestApplication;
  try {
    moduleRef = await modBuilder.compile();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();

    for (const [token, method] of options.bootstrapWork ?? []) {
      const instance =
        moduleRef.get<Record<string, () => Promise<unknown>>>(token);
      await instance[method]();
    }
  } catch (error) {
    await server.stop().catch(() => undefined);
    throw error;
  }

  return {
    server,
    pool,
    schema,
    app,
    moduleRef,
    close: async () => {
      await app.close();
      await moduleRef.close();
      await server.stop();
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
}

export async function withBrokenPgTable<T>(
  pool: Pool,
  schema: string,
  tableName: string,
  fn: () => Promise<T>,
): Promise<T> {
  const backup = `${tableName}__bak_${randomBytes(4).toString('hex')}`;
  await pool.query(
    `ALTER TABLE "${schema}"."${tableName}" RENAME TO "${backup}"`,
  );
  await pool.query(
    `CREATE VIEW "${schema}"."${tableName}" AS
     SELECT t.* FROM "${schema}"."${backup}" AS t, (VALUES (0)) AS _v(n)
     WHERE (1 / _v.n) = 1`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(`DROP VIEW IF EXISTS "${schema}"."${tableName}"`);
    await pool.query(
      `ALTER TABLE "${schema}"."${backup}" RENAME TO "${tableName}"`,
    );
  }
}

export async function withReadOnlyPgTable<T>(
  pool: Pool,
  schema: string,
  tableName: string,
  fn: () => Promise<T>,
): Promise<T> {
  const suffix = randomBytes(4).toString('hex');
  const fnName = `readonly_${tableName}_${suffix}`;
  const trgName = `trg_${fnName}`;
  await pool.query(
    `CREATE FUNCTION "${schema}"."${fnName}"() RETURNS trigger AS $$
     BEGIN
       RAISE EXCEPTION 'synthetic read-only table' USING ERRCODE = '25006';
     END;
     $$ LANGUAGE plpgsql`,
  );
  await pool.query(
    `CREATE TRIGGER "${trgName}"
     BEFORE INSERT OR UPDATE OR DELETE ON "${schema}"."${tableName}"
     FOR EACH ROW EXECUTE FUNCTION "${schema}"."${fnName}"()`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(
      `DROP TRIGGER IF EXISTS "${trgName}" ON "${schema}"."${tableName}"`,
    );
    await pool.query(`DROP FUNCTION IF EXISTS "${schema}"."${fnName}"()`);
  }
}

export async function truncatePgTables(
  pool: Pool,
  schema: string,
  tables: readonly string[],
): Promise<void> {
  for (const table of tables) {
    await pool.query(`DELETE FROM "${schema}"."${table}"`);
  }
}

export function loggerWarnLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        call.map((part) =>
          typeof part === 'string' ? part : JSON.stringify(part),
        ),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

export function loggerLogLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        call.map((part) =>
          typeof part === 'string' ? part : JSON.stringify(part),
        ),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

export function loggerErrorLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        String(call[0]).replace(/\u2192/g, '->'),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

type HttpRecording = {
  request: RecordedRequest;
  response: { status: number; headers: Record<string, unknown>; body: unknown };
  effects?: Record<string, unknown>;
};

export type PgHttpServer = Parameters<typeof request>[0];

export function pgPointRecordedHttp(
  server: () => PgHttpServer,
  dir: string,
  options: {
    effects?: Record<string, EffectSource>;
    normalizeRecordedEffect?: (
      key: string,
      recorded: unknown,
      live: unknown,
    ) => { recorded: unknown; live: unknown };
    normalizeLiveResponse?: (
      live: HttpRecording['response'],
      recorded: HttpRecording['response'],
    ) => {
      live: HttpRecording['response'];
      recorded: HttpRecording['response'];
    };
  } = {},
) {
  const replayed = new Set<string>();
  const sources = Object.entries(options.effects ?? {});

  const replay = async (name: string, req: RecordedRequest): Promise<void> => {
    replayed.add(`${name}.json`);
    for (const [, source] of sources) await source.begin();

    const method = req.method.toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete';
    const call = request(server())[method](req.path);
    for (const [header, value] of Object.entries(req.headers ?? {})) {
      call.set(header, value);
    }
    const res = await (req.body === undefined
      ? call
      : call.send(req.body as object));
    const json = /\bjson\b/.test(String(res.headers['content-type']));

    const liveResp: HttpRecording['response'] = {
      status: res.status,
      headers: Object.fromEntries(
        Object.keys(res.headers)
          .filter((header) => !TRANSPORT_HEADERS.has(header))
          .sort()
          .map((header) => [header, res.headers[header]]),
      ),
      body: json ? JSON.parse(res.text) : res.text,
    };

    const liveEffects: Record<string, unknown> = {};
    if (sources.length > 0) {
      for (const [key, source] of sources) {
        liveEffects[key] = await source.end();
      }
    }
    const encodedEffects = JSON.parse(JSON.stringify(liveEffects)) as Record<
      string,
      unknown
    >;

    const file = path.join(dir, `${name}.json`);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as HttpRecording;

    expect(req).toStrictEqual(recorded.request);

    let normalizedLiveResp = liveResp;
    let normalizedRecResp = recorded.response;
    if (options.normalizeLiveResponse) {
      const normalized = options.normalizeLiveResponse(
        normalizedLiveResp,
        normalizedRecResp,
      );
      normalizedLiveResp = normalized.live;
      normalizedRecResp = normalized.recorded;
    }

    expect(normalizedLiveResp.status).toBe(normalizedRecResp.status);
    expect(normalizedLiveResp.body).toStrictEqual(normalizedRecResp.body);

    const liveHeaders = { ...normalizedLiveResp.headers };
    const recHeaders = { ...normalizedRecResp.headers };
    if (
      typeof liveHeaders.etag === 'string' &&
      typeof recHeaders.etag === 'string' &&
      liveHeaders.etag !== recHeaders.etag
    ) {
      // ETag hashes serialized JSON bytes; semantic body equality above pins content.
      delete liveHeaders.etag;
      delete recHeaders.etag;
      if (
        liveHeaders['content-length'] !== undefined &&
        recHeaders['content-length'] !== undefined
      ) {
        liveHeaders['content-length'] = recHeaders['content-length'];
      }
    }
    expect(liveHeaders).toStrictEqual(recHeaders);

    const recEffects = recorded.effects ?? {};
    for (const [key] of sources) {
      if (!(key in recEffects)) continue;
      if (options.normalizeRecordedEffect) {
        const pair = options.normalizeRecordedEffect(
          key,
          recEffects[key],
          encodedEffects[key],
        );
        expect(pair.live).toStrictEqual(pair.recorded);
      } else {
        expect(encodedEffects[key]).toStrictEqual(recEffects[key]);
      }
    }
  };

  const unreplayed = (): string[] =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((file) => file.endsWith('.json') && !replayed.has(file))
          .sort()
      : [];

  return Object.assign(replay, {
    unreplayed,
    markExcluded(fileName: string) {
      replayed.add(fileName);
    },
  });
}

type ServiceRecording = {
  call: unknown;
  output: unknown;
  effects?: Record<string, unknown>;
};

export function pgPointRecordedServiceCalls(
  dir: string,
  options: {
    effects?: Record<string, EffectSource>;
    normalizeStep?: (
      name: string,
      live: {
        call: unknown;
        output: unknown;
        effects: Record<string, unknown>;
      },
      recorded: ServiceRecording,
    ) => {
      live: {
        call: unknown;
        output: unknown;
        effects: Record<string, unknown>;
      };
      recorded: ServiceRecording;
    };
  } = {},
) {
  const replayed = new Set<string>();
  const sources = Object.entries(options.effects ?? {});

  const replay = async (
    name: string,
    callValue: unknown,
    run: () => unknown | Promise<unknown>,
  ): Promise<void> => {
    replayed.add(`${name}.json`);
    for (const [, source] of sources) await source.begin();

    let output: unknown;
    try {
      output = await run();
    } catch (error) {
      output = {
        threw:
          error instanceof Error
            ? {
                name: error.name,
                message: error.message,
                ...('code' in error && typeof error.code === 'string'
                  ? { code: error.code }
                  : {}),
              }
            : String(error),
      };
    }

    const liveEffects: Record<string, unknown> = {};
    for (const [key, source] of sources) {
      liveEffects[key] = JSON.parse(JSON.stringify(await source.end()));
    }

    const encodedCall = JSON.parse(JSON.stringify(callValue)) as unknown;
    const encodedOutput = JSON.parse(
      JSON.stringify(output === undefined ? { $undefined: true } : output),
    ) as unknown;

    const file = path.join(dir, `${name}.json`);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as ServiceRecording;

    let liveBundle = {
      call: encodedCall,
      output: encodedOutput,
      effects: liveEffects,
    };
    let recBundle: ServiceRecording = recorded;
    if (options.normalizeStep) {
      const normalized = options.normalizeStep(name, liveBundle, recBundle);
      liveBundle = normalized.live;
      recBundle = normalized.recorded;
    }

    expect(liveBundle.call).toStrictEqual(recBundle.call);
    if (
      recBundle.output &&
      typeof recBundle.output === 'object' &&
      !Array.isArray(recBundle.output) &&
      'threw' in recBundle.output &&
      (recBundle.output as { threw?: { name?: string } }).threw?.name ===
        'MongoServerError'
    ) {
      expect(liveBundle.output).toMatchObject({
        threw: {
          name: expect.any(String),
          message: expect.any(String),
        },
      });
    } else {
      expect(liveBundle.output).toStrictEqual(recBundle.output);
    }

    const recEffects = recBundle.effects ?? {};
    for (const [key] of sources) {
      if (!(key in recEffects)) continue;
      expect(liveBundle.effects[key]).toStrictEqual(recEffects[key]);
    }
  };

  const unreplayed = (): string[] =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((file) => file.endsWith('.json') && !replayed.has(file))
          .sort()
      : [];

  return Object.assign(replay, {
    unreplayed,
    markExcluded(fileName: string) {
      replayed.add(fileName);
    },
  });
}

export async function insertPgBrand(
  pool: Pool,
  schema: string,
  doc: Row,
): Promise<void> {
  const id = oidHex(doc._id);
  await pool.query(
    `INSERT INTO "${schema}".brands (
       id, brand_name, brand_slug, logo, logo_circle, disabled, main_links, extra
     ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
    [
      id,
      typeof doc.brand_name === 'string' ? doc.brand_name : null,
      typeof doc.brand_slug === 'string' ? doc.brand_slug : null,
      typeof doc.logo === 'string' ? doc.logo : null,
      typeof doc.logo_circle === 'string' ? doc.logo_circle : null,
      typeof doc.disabled === 'boolean' ? doc.disabled : null,
      doc.main_links !== undefined ? JSON.stringify(doc.main_links) : null,
      doc.extra !== undefined ? JSON.stringify(doc.extra) : null,
    ],
  );
}

export async function insertPgOffer(
  pool: Pool,
  schema: string,
  doc: Row,
): Promise<void> {
  const countriesText =
    typeof doc.countries === 'string' ? doc.countries : null;
  const countriesRaw =
    doc.countries !== undefined &&
    doc.countries !== null &&
    typeof doc.countries !== 'string'
      ? JSON.stringify(doc.countries)
      : null;
  const countriesKind = Array.isArray(doc.countries)
    ? 'array'
    : countriesRaw !== null
      ? 'json'
      : countriesText !== null
        ? 'string'
        : doc.countries === null
          ? 'null'
          : null;
  const brandHex =
    doc.brand_id instanceof Types.ObjectId
      ? doc.brand_id.toHexString().toLowerCase()
      : typeof doc.brand_id === 'string'
        ? doc.brand_id.toLowerCase()
        : null;
  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, merchant_id, source, offer_name, offer_name_display,
       logo, logo_desktop, logo_mobile, logo_circle, banner, banner_mobile,
       tracking_link,
       disabled, status, partner_availability, extra_point, max_cap, cashback_allowed, brand_id,
       countries, countries_raw, countries_kind, countries_iso, commissions
     ) VALUES (
       $1, $2::bigint, $3::bigint, $4, $5, $6,
       $7, $8, $9, $10, $11, $12,
       $13,
       $14, $15, $16, $17::numeric, $18::numeric, $19, $20,
       $21, $22::jsonb, $23, $24::jsonb, $25::jsonb
     )`,
    [
      oidHex(doc._id),
      typeof doc.offer_id === 'number' ? String(doc.offer_id) : null,
      typeof doc.merchant_id === 'number' ? String(doc.merchant_id) : null,
      typeof doc.source === 'string' ? doc.source : null,
      typeof doc.offer_name === 'string' ? doc.offer_name : null,
      typeof doc.offer_name_display === 'string'
        ? doc.offer_name_display
        : null,
      typeof doc.logo === 'string' ? doc.logo : null,
      typeof doc.logo_desktop === 'string' ? doc.logo_desktop : null,
      typeof doc.logo_mobile === 'string' ? doc.logo_mobile : null,
      typeof doc.logo_circle === 'string' ? doc.logo_circle : null,
      typeof doc.banner === 'string' ? doc.banner : null,
      typeof doc.banner_mobile === 'string' ? doc.banner_mobile : null,
      typeof doc.tracking_link === 'string' ? doc.tracking_link : null,
      typeof doc.disabled === 'boolean' ? doc.disabled : null,
      typeof doc.status === 'string' ? doc.status : null,
      typeof doc.partner_availability === 'string'
        ? doc.partner_availability
        : null,
      typeof doc.extra_point === 'number' ? String(doc.extra_point) : null,
      typeof doc.max_cap === 'number' ? String(doc.max_cap) : null,
      typeof doc.cashback_allowed === 'boolean' ? doc.cashback_allowed : null,
      brandHex,
      countriesText,
      countriesRaw,
      countriesKind,
      doc.countries_iso !== undefined
        ? JSON.stringify(doc.countries_iso)
        : null,
      doc.commissions !== undefined ? JSON.stringify(doc.commissions) : null,
    ],
  );
}

export async function insertPgDeeplink(
  pool: Pool,
  schema: string,
  doc: Row,
): Promise<void> {
  const rawOfferId = doc.offer_id;
  const offerIdNum = typeof rawOfferId === 'number' ? String(rawOfferId) : null;
  const offerIdText = typeof rawOfferId === 'string' ? rawOfferId : null;
  const offerIdKind =
    rawOfferId === null
      ? 'null'
      : typeof rawOfferId === 'number'
        ? 'number'
        : typeof rawOfferId === 'string'
          ? 'string'
          : null;

  const rawUserId = doc.user_id;
  const userIdHex =
    rawUserId instanceof Types.ObjectId || typeof rawUserId === 'string'
      ? oidHex(rawUserId)
      : null;
  const userIdKind =
    rawUserId === null
      ? 'null'
      : rawUserId instanceof Types.ObjectId
        ? 'objectid'
        : typeof rawUserId === 'string'
          ? 'string'
          : null;

  const clickArr = Array.isArray(doc.click_date)
    ? doc.click_date
        .map((d) => coerceIso(d))
        .filter((x): x is string => x !== null)
    : null;
  const clickKind = Array.isArray(doc.click_date)
    ? 'array'
    : doc.click_date === null
      ? 'null'
      : null;

  await pool.query(
    `INSERT INTO "${schema}".deeplinks (
       id, offer_id, offer_id_text, offer_id_kind, merchant_id,
       user_id, user_id_kind, deeplink,
       click_date, click_date_kind, source, source_kind
     ) VALUES (
       $1, $2::bigint, $3, $4, $5::bigint,
       $6, $7, $8,
       $9::timestamptz[], $10, $11, $12
     )`,
    [
      oidHex(doc._id),
      offerIdNum,
      offerIdText,
      offerIdKind,
      typeof doc.merchant_id === 'number' ? String(doc.merchant_id) : null,
      userIdHex,
      userIdKind,
      typeof doc.deeplink === 'string' ? doc.deeplink : null,
      clickArr,
      clickKind,
      typeof doc.source === 'string' ? doc.source : null,
      typeof doc.source === 'string' ? 'string' : null,
    ],
  );
}

export async function insertPgSocialReward(
  pool: Pool,
  schema: string,
  doc: Row,
): Promise<void> {
  const rawUserId = doc.user_id;
  const userIdVal =
    rawUserId instanceof Types.ObjectId
      ? rawUserId.toHexString().toLowerCase()
      : typeof rawUserId === 'string'
        ? rawUserId
        : null;
  const userIdKind =
    rawUserId instanceof Types.ObjectId
      ? 'objectid'
      : typeof rawUserId === 'string'
        ? 'string'
        : null;
  const known = new Set([
    '_id',
    'user_id',
    'quest_id',
    'reward_status',
    'type',
    'action',
    'legacy_payout_key',
    'createdAt',
    'updatedAt',
  ]);
  const extra: Row = {};
  for (const [k, v] of Object.entries(doc)) {
    if (!known.has(k) && v !== undefined) extra[k] = v;
  }
  await pool.query(
    `INSERT INTO "${schema}".social_rewards (
       id, user_id, user_id_kind, quest_id, reward_status,
       "type", action, legacy_payout_key, extra, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9::jsonb, $10::timestamptz, $11::timestamptz
     )`,
    [
      oidHex(doc._id),
      userIdVal,
      userIdKind,
      doc.quest_id !== undefined && doc.quest_id !== null
        ? oidHex(doc.quest_id)
        : null,
      typeof doc.reward_status === 'boolean' ? doc.reward_status : null,
      typeof doc.type === 'string' ? doc.type : null,
      typeof doc.action === 'string' ? doc.action : null,
      typeof doc.legacy_payout_key === 'string' ? doc.legacy_payout_key : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      coerceIso(doc.createdAt ?? new Date()),
      coerceIso(doc.updatedAt ?? doc.createdAt ?? new Date()),
    ],
  );
}

export async function insertPgMembershipTier(
  pool: Pool,
  schema: string,
  doc: Row,
): Promise<void> {
  const known = new Set([
    '_id',
    'name',
    'price',
    'currency',
    'benefits',
    'cashback_bonus_percent',
    'is_active',
    'sort_order',
    'assignment_fence',
    'createdAt',
    'updatedAt',
  ]);
  const extra: Row = {};
  for (const [k, v] of Object.entries(doc)) {
    if (!known.has(k) && v !== undefined) extra[k] = v;
  }
  await pool.query(
    `INSERT INTO "${schema}".membership_tiers (
       id, name, price, currency, benefits, cashback_bonus_percent,
       is_active, sort_order, assignment_fence, extra, created_at, updated_at
     ) VALUES (
       $1, $2, $3::numeric, $4, $5::text[], $6::numeric,
       $7, $8::float8, $9, $10::jsonb, $11::timestamptz, $12::timestamptz
     )`,
    [
      oidHex(doc._id),
      typeof doc.name === 'string' ? doc.name : null,
      typeof doc.price === 'number' ? String(doc.price) : null,
      typeof doc.currency === 'string' ? doc.currency : null,
      Array.isArray(doc.benefits) ? doc.benefits.map(String) : null,
      typeof doc.cashback_bonus_percent === 'number'
        ? String(doc.cashback_bonus_percent)
        : null,
      typeof doc.is_active === 'boolean' ? doc.is_active : null,
      typeof doc.sort_order === 'number' ? doc.sort_order : null,
      typeof doc.assignment_fence === 'number' ? doc.assignment_fence : null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      coerceIso(doc.createdAt ?? new Date()),
      coerceIso(doc.updatedAt ?? doc.createdAt ?? new Date()),
    ],
  );
}

export async function insertPgQuests(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
  options: { timestampsIfAbsent?: Date } = {},
): Promise<void> {
  const exec = toPgExecutor(pool);
  const questsTable = pgTable('quests', schema);
  for (let i = 0; i < rows.length; i += 1) {
    const ts = options.timestampsIfAbsent
      ? new Date(options.timestampsIfAbsent.getTime() + i * 10)
      : undefined;
    await insertQuestRow(exec, questsTable, rows[i], {
      timestampsIfAbsent: ts,
    });
  }
}

export async function readPgQuests(pool: Pool, schema: string): Promise<Row[]> {
  const exec = toPgExecutor(pool);
  const rows = await exec.query<QuestPgRow>(pgSql`
    SELECT ${QUEST_SELECT_COLUMNS}
    FROM ${pgTable('quests', schema)}
    ORDER BY created_at ASC NULLS LAST, id ASC
  `);
  return rows.map((row) => rowToQuest(row));
}

export async function insertPgQuestMediaCommands(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  const exec = toPgExecutor(pool);
  const commands = pgTable('quest_media_write_commands', schema);
  const known = new Set([
    '_id',
    'request_key',
    'payload_hash',
    'quest_id',
    'expected_revision',
    'expected_config_revision',
    'economic_change',
    'task_v2_economic_change',
    'status',
    'attempt_token',
    'lease_expires_at',
    'attempts',
    'planned_assets',
    'superseded_assets',
    'committed_revision',
    'replacement_cleanup_completed_at',
    'qa_marker',
    'qa_cleanup_nonce_hash',
    'qa_cleanup_objects_deleted_at',
    'last_error',
    'createdAt',
    'updatedAt',
    '__v',
  ]);
  for (const row of rows) {
    const id = row._id
      ? hexIdOf(row._id, '_id')
      : randomBytes(12).toString('hex');
    const questId = row.quest_id
      ? hexIdOf(row.quest_id, 'quest_id')
      : randomBytes(12).toString('hex');
    const extra: Row = {};
    for (const [k, v] of Object.entries(row)) {
      if (!known.has(k) && v !== undefined) extra[k] = v;
    }
    const nullKeys: string[] = [];
    for (const f of [
      'expected_config_revision',
      'economic_change',
      'task_v2_economic_change',
      'lease_expires_at',
      'committed_revision',
      'replacement_cleanup_completed_at',
      'qa_marker',
      'qa_cleanup_nonce_hash',
      'qa_cleanup_objects_deleted_at',
      'last_error',
    ]) {
      if (f in row && row[f] === null) nullKeys.push(f);
    }
    if (nullKeys.length > 0) extra.__null_keys = nullKeys;

    await exec.execute(pgSql`
      INSERT INTO ${commands} (
        id, request_key, payload_hash, quest_id, expected_revision,
        expected_config_revision, economic_change, task_v2_economic_change,
        status, attempt_token, lease_expires_at, attempts,
        planned_assets, superseded_assets, committed_revision,
        replacement_cleanup_completed_at, qa_marker, qa_cleanup_nonce_hash,
        qa_cleanup_objects_deleted_at, last_error,
        created_at, updated_at, version, extra
      ) VALUES (
        ${id},
        ${String(row.request_key)},
        ${String(row.payload_hash ?? 'hash-default')},
        ${questId},
        ${Number(row.expected_revision ?? 0)},
        ${row.expected_config_revision === undefined || row.expected_config_revision === null ? null : Number(row.expected_config_revision)},
        ${typeof row.economic_change === 'boolean' ? row.economic_change : null},
        ${typeof row.task_v2_economic_change === 'boolean' ? row.task_v2_economic_change : null},
        ${String(row.status)},
        ${String(row.attempt_token ?? 'att-default')},
        ${isoOrNull(row.lease_expires_at)}::timestamptz,
        ${row.attempts === undefined || row.attempts === null ? 1 : Number(row.attempts)},
        ${JSON.stringify(row.planned_assets ?? [])}::jsonb,
        ${JSON.stringify(row.superseded_assets ?? [])}::jsonb,
        ${row.committed_revision === undefined || row.committed_revision === null ? null : Number(row.committed_revision)},
        ${isoOrNull(row.replacement_cleanup_completed_at)}::timestamptz,
        ${row.qa_marker === undefined || row.qa_marker === null ? null : String(row.qa_marker)},
        ${row.qa_cleanup_nonce_hash === undefined || row.qa_cleanup_nonce_hash === null ? null : String(row.qa_cleanup_nonce_hash)},
        ${isoOrNull(row.qa_cleanup_objects_deleted_at)}::timestamptz,
        ${row.last_error === undefined || row.last_error === null ? null : String(row.last_error)},
        ${isoOrNull(row.createdAt)}::timestamptz,
        ${isoOrNull(row.updatedAt)}::timestamptz,
        ${typeof row.__v === 'number' ? row.__v : null},
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
      )
    `);
  }
}

export async function readPgQuestMediaCommands(
  pool: Pool,
  schema: string,
): Promise<Row[]> {
  const exec = toPgExecutor(pool);
  const rows = await exec.query<QuestMediaCommandPgRow>(pgSql`
    SELECT ${COMMAND_SELECT_COLUMNS}
    FROM ${pgTable('quest_media_write_commands', schema)}
    ORDER BY id ASC
  `);
  return rows.map((row) => rowToCommand(row) as unknown as Row);
}

export async function insertPgQuestMediaCleanup(
  pool: Pool,
  schema: string,
  rows: readonly Row[],
): Promise<void> {
  const exec = toPgExecutor(pool);
  const cleanup = pgTable('quest_media_cleanup', schema);
  const known = new Set([
    '_id',
    'cleanup_key',
    'payload_hash',
    'quest_id',
    'replacement_revision',
    'asset',
    'reason',
    'status',
    'lease_expires_at',
    'worker_token',
    'delete_confirm_after',
    'initial_delete_completed_at',
    'deleted_at',
    'attempts',
    'last_error',
    'createdAt',
    'updatedAt',
    '__v',
  ]);
  for (const row of rows) {
    const id = row._id
      ? hexIdOf(row._id, '_id')
      : randomBytes(12).toString('hex');
    const questId = row.quest_id
      ? hexIdOf(row.quest_id, 'quest_id')
      : randomBytes(12).toString('hex');
    const extra: Row = {};
    for (const [k, v] of Object.entries(row)) {
      if (!known.has(k) && v !== undefined) extra[k] = v;
    }
    const nullKeys: string[] = [];
    for (const f of [
      'worker_token',
      'lease_expires_at',
      'last_error',
      'deleted_at',
      'delete_confirm_after',
      'initial_delete_completed_at',
    ]) {
      if (f in row && row[f] === null) nullKeys.push(f);
    }
    if (nullKeys.length > 0) extra.__null_keys = nullKeys;

    await exec.execute(pgSql`
      INSERT INTO ${cleanup} (
        id, quest_id, cleanup_key, payload_hash, replacement_revision,
        reason, asset, status, attempts, worker_token, lease_expires_at,
        last_error, deleted_at, delete_confirm_after, initial_delete_completed_at,
        created_at, updated_at, version, extra
      ) VALUES (
        ${id},
        ${questId},
        ${String(row.cleanup_key)},
        ${String(row.payload_hash ?? 'hash-default')},
        ${Number(row.replacement_revision)},
        ${String(row.reason)},
        ${JSON.stringify(row.asset ?? {})}::jsonb,
        ${String(row.status ?? 'pending')},
        ${row.attempts === undefined || row.attempts === null ? 0 : Number(row.attempts)},
        ${row.worker_token === undefined || row.worker_token === null ? null : String(row.worker_token)},
        ${isoOrNull(row.lease_expires_at)}::timestamptz,
        ${row.last_error === undefined || row.last_error === null ? null : String(row.last_error)},
        ${isoOrNull(row.deleted_at)}::timestamptz,
        ${isoOrNull(row.delete_confirm_after)}::timestamptz,
        ${isoOrNull(row.initial_delete_completed_at)}::timestamptz,
        ${isoOrNull(row.createdAt)}::timestamptz,
        ${isoOrNull(row.updatedAt)}::timestamptz,
        ${typeof row.__v === 'number' ? row.__v : null},
        ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
      )
    `);
  }
}

export async function readPgQuestMediaCleanup(
  pool: Pool,
  schema: string,
): Promise<Row[]> {
  const exec = toPgExecutor(pool);
  const rows = await exec.query<QuestMediaCleanupPgRow>(pgSql`
    SELECT ${CLEANUP_SELECT_COLUMNS}
    FROM ${pgTable('quest_media_cleanup', schema)}
    ORDER BY id ASC
  `);
  return rows.map((row) => rowToCleanup(row) as unknown as Row);
}

export { seedActivities, storedActivityEvents };

export async function insertPgPoint(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  const id = oidHex(row._id);

  const rawUserId = row.user_id;
  const userIdKind =
    rawUserId instanceof Types.ObjectId ? 'objectid' : 'string';
  const userIdVal =
    rawUserId instanceof Types.ObjectId
      ? rawUserId.toHexString().toLowerCase()
      : String(rawUserId ?? '');

  const rawRefId = row.referral_id;
  let referralId: string | null = null;
  let referralIdKind: string | null = null;
  if (rawRefId !== null && rawRefId !== undefined) {
    if (rawRefId instanceof Types.ObjectId) {
      referralIdKind = 'objectid';
      referralId = rawRefId.toHexString().toLowerCase();
    } else {
      referralIdKind = 'string';
      referralId = String(rawRefId);
    }
  }

  const isPointNum = typeof row.point === 'number';
  const pointNum = isPointNum ? (row.point as number) : 0;
  const pointKind = isPointNum
    ? 'number'
    : typeof row.point === 'string'
      ? 'text'
      : 'other';
  const pointRaw = isPointNum ? null : JSON.stringify(row.point ?? null);

  const convIdNum =
    typeof row.conversion_id === 'number' && Number.isFinite(row.conversion_id)
      ? row.conversion_id
      : null;

  const extra: Row = {};
  if (typeof row.conversion_id === 'string') {
    extra.conversion_id_text = row.conversion_id;
  }
  const knownKeys = new Set([
    '_id',
    'user_id',
    'referral_id',
    'point',
    'conversion_id',
    'type',
    'action',
    'idempotency_key',
    'createdAt',
    'updatedAt',
  ]);
  for (const [k, v] of Object.entries(row)) {
    if (!knownKeys.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }

  await exec.execute(pgSql`
    INSERT INTO ${pgTable('points', schema)} (
      id, user_id, user_id_kind, referral_id, referral_id_kind,
      point, point_kind, point_raw, conversion_id, type, action, idempotency_key,
      created_at, updated_at, extra
    ) VALUES (
      ${id},
      ${userIdVal},
      ${userIdKind},
      ${referralId},
      ${referralIdKind},
      ${pointNum},
      ${pointKind},
      ${pointRaw}::jsonb,
      ${convIdNum},
      ${String(row.type ?? 'add')},
      ${String(row.action ?? 'purchase')},
      ${row.idempotency_key === undefined || row.idempotency_key === null ? null : String(row.idempotency_key)},
      ${coerceIso(row.createdAt ?? new Date())}::timestamptz,
      ${coerceIso(row.updatedAt ?? row.createdAt ?? new Date())}::timestamptz,
      ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
    )
  `);
}

export async function insertPgUser(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const id = oidHex(row._id);
  const firebaseId =
    typeof row.id_firebase === 'string' ? row.id_firebase : `fb-${id}`;
  const exec = toPgExecutor(pool);
  const extra: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (
      ![
        '_id',
        'id_firebase',
        'username',
        'email',
        'mobile',
        'phone',
        'country',
        'market',
        'wallet_frozen',
        'disabled',
        'anonymized_at',
        'deletion_scheduled_for',
        'referred_by',
        'referral_bonus_eligible',
        'merged_into_user_id',
        'membership_tier',
        'createdAt',
        'updatedAt',
      ].includes(k) &&
      v !== undefined
    ) {
      extra[k] = v;
    }
  }
  await exec.execute(pgSql`
    INSERT INTO ${pgTable('users', schema)} (
      id, id_firebase, username, email, mobile, phone, country, market,
      wallet_frozen, disabled, anonymized_at, deletion_scheduled_for,
      referred_by, referral_bonus_eligible, merged_into_user_id,
      membership_tier,
      created_at, updated_at, stored_null_keys, extra
    ) VALUES (
      ${id},
      ${firebaseId},
      ${row.username === undefined || row.username === null ? null : String(row.username)},
      ${row.email === undefined || row.email === null ? null : String(row.email)},
      ${row.mobile === undefined || row.mobile === null ? null : String(row.mobile)},
      ${row.phone === undefined || row.phone === null ? null : String(row.phone)},
      ${row.country === undefined || row.country === null ? null : String(row.country)},
      ${row.market === undefined || row.market === null ? null : String(row.market)},
      ${typeof row.wallet_frozen === 'boolean' ? row.wallet_frozen : null},
      ${typeof row.disabled === 'boolean' ? row.disabled : null},
      ${coerceIso(row.anonymized_at)}::timestamptz,
      ${coerceIso(row.deletion_scheduled_for)}::timestamptz,
      ${row.referred_by === undefined || row.referred_by === null ? null : oidHex(row.referred_by)},
      ${typeof row.referral_bonus_eligible === 'boolean' ? row.referral_bonus_eligible : null},
      ${row.merged_into_user_id === undefined || row.merged_into_user_id === null ? null : oidHex(row.merged_into_user_id)},
      ${row.membership_tier === undefined || row.membership_tier === null ? null : String(row.membership_tier)},
      ${coerceIso(row.createdAt)}::timestamptz,
      ${coerceIso(row.updatedAt)}::timestamptz,
      ARRAY[]::text[],
      ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
    )
    ON CONFLICT (id) DO NOTHING
  `);
}

let convFallbackSeq = -9_000_000;

export async function insertPgConversion(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  const id = oidHex(row._id);
  const convId =
    typeof row.conversion_id === 'number' ||
    typeof row.conversion_id === 'bigint'
      ? String(row.conversion_id)
      : String(convFallbackSeq--);
  const userHex =
    row.user_id instanceof Types.ObjectId ||
    (typeof row.user_id === 'string' && /^[0-9a-fA-F]{24}$/.test(row.user_id))
      ? oidHex(row.user_id)
      : null;
  const userKind =
    userHex !== null
      ? 'objectid'
      : 'user_id' in row && row.user_id !== undefined
        ? row.user_id === null
          ? 'null'
          : 'string'
        : null;
  const userRaw = userKind === 'string' ? JSON.stringify(row.user_id) : null;

  const payoutNonFinite =
    typeof row.payout === 'number' && !Number.isFinite(row.payout);
  const payoutNum =
    typeof row.payout === 'number' && Number.isFinite(row.payout)
      ? String(row.payout)
      : '0';
  const payoutKind = payoutNonFinite
    ? 'other'
    : 'payout' in row &&
        row.payout !== null &&
        row.payout !== undefined &&
        typeof row.payout !== 'number'
      ? typeof row.payout === 'string'
        ? 'text'
        : 'other'
      : null;
  const payoutRaw = payoutNonFinite
    ? JSON.stringify(String(row.payout))
    : payoutKind !== null
      ? JSON.stringify(row.payout)
      : null;

  const saleNum =
    typeof row.sale_amount === 'number' ? String(row.sale_amount) : '0';
  const saleKind =
    'sale_amount' in row &&
    row.sale_amount !== null &&
    row.sale_amount !== undefined &&
    typeof row.sale_amount !== 'number'
      ? typeof row.sale_amount === 'string'
        ? 'text'
        : 'other'
      : null;
  const saleRaw = saleKind !== null ? JSON.stringify(row.sale_amount) : null;

  const addPointBool =
    typeof row.add_point === 'boolean' ? row.add_point : null;
  const addPointRaw =
    'add_point' in row &&
    row.add_point !== null &&
    row.add_point !== undefined &&
    typeof row.add_point !== 'boolean'
      ? JSON.stringify(row.add_point)
      : null;

  const absentKeys: string[] = [];
  if (!('conversion_id' in row)) absentKeys.push('conversion_id');
  if (!('offer_id' in row)) absentKeys.push('offer_id');
  if (!('merchant_id' in row)) absentKeys.push('merchant_id');
  if (!('sale_amount' in row)) absentKeys.push('sale_amount');
  if (!('user_id' in row)) absentKeys.push('user_id');
  if (!('datetime_conversion' in row)) absentKeys.push('datetime_conversion');
  if (!('payout' in row)) absentKeys.push('payout');
  if (!('add_point' in row)) absentKeys.push('add_point');
  if (!('legacy_point_reconciliation_status' in row)) {
    absentKeys.push('legacy_point_reconciliation_status');
  }
  const nullKeys = Object.entries(row)
    .filter(([, value]) => value === null)
    .map(([key]) => key);
  const convStatus =
    typeof row.conversion_status === 'string'
      ? row.conversion_status
      : 'pending';
  const convStatusRaw =
    typeof row.conversion_status === 'string' &&
    row.conversion_status !== row.conversion_status.trim()
      ? JSON.stringify(row.conversion_status)
      : null;

  await exec.execute(pgSql`
    INSERT INTO ${pgTable('conversions', schema)} (
      id, conversion_id, provider_conversion_id, provider_account,
      offer_id, catalog_offer_id, catalog_offer_source, offer_name,
      merchant_id, market, source, user_id, user_id_kind, user_id_raw,
      aff_sub1, adv_sub1, adv_sub2, adv_sub3, adv_sub5, quest_payout_key,
      conversion_status, conversion_status_raw, partner_status, partner_paid_at, partner_approved_at,
      partner_reversal_open_at, partner_reversal_count,
      datetime_conversion, lifecycle_occurred_at, currency,
      sale_amount, sale_amount_kind, sale_amount_raw,
      payout, payout_kind, payout_raw,
      add_point, add_point_raw, quest_synthetic_reward,
      legacy_point_reconciliation_status, legacy_point_reconciliation_version,
      legacy_point_payout_key, legacy_point_amount, legacy_point_reconciled_at,
      legacy_point_completed_at, legacy_point_balance_only,
      purchase_points_held_at, purchase_points_hold_reason,
      referral_bonus_payout_key, referral_bonus_source_conversion_id,
      referral_bonus_settled_at, referral_bonus_void_reason,
      referral_bonus_slot_freed_at, referral_bonus_reversal_open_at,
      referral_bonus_reversal_count, referral_bonus_reversal_final_at,
      referral_bonus_dispatch_status, referral_bonus_dispatch_outcome,
      referral_bonus_dispatch_settled_at, referral_bonus_dispatch_attempts,
      referral_bonus_dispatch_last_error, referral_bonus_dispatch_next_attempt_at,
      referral_bonus_dispatch_percent,
      created_at, updated_at, stored_null_keys, stored_absent_keys
    ) VALUES (
      ${id},
      ${convId}::bigint,
      ${row.provider_conversion_id === undefined || row.provider_conversion_id === null ? null : String(row.provider_conversion_id)},
      ${row.provider_account === undefined || row.provider_account === null ? null : String(row.provider_account)},
      ${typeof row.offer_id === 'number' ? String(row.offer_id) : '0'}::bigint,
      ${typeof row.catalog_offer_id === 'number' ? String(row.catalog_offer_id) : null}::bigint,
      ${row.catalog_offer_source === undefined || row.catalog_offer_source === null ? null : String(row.catalog_offer_source)},
      ${typeof row.offer_name === 'string' ? row.offer_name : ''},
      ${typeof row.merchant_id === 'number' ? String(row.merchant_id) : '0'}::bigint,
      ${row.market === undefined || row.market === null ? null : String(row.market)},
      ${row.source === undefined || row.source === null ? null : String(row.source)},
      ${userHex},
      ${userKind},
      ${userRaw}::jsonb,
      ${row.aff_sub1 === undefined || row.aff_sub1 === null ? null : String(row.aff_sub1)},
      ${row.adv_sub1 === undefined || row.adv_sub1 === null ? null : String(row.adv_sub1)},
      ${row.adv_sub2 === undefined || row.adv_sub2 === null ? null : String(row.adv_sub2)},
      ${row.adv_sub3 === undefined || row.adv_sub3 === null ? null : String(row.adv_sub3)},
      ${row.adv_sub5 === undefined || row.adv_sub5 === null ? null : String(row.adv_sub5)},
      ${row.quest_payout_key === undefined || row.quest_payout_key === null ? null : String(row.quest_payout_key)},
      ${convStatus},
      ${convStatusRaw}::jsonb,
      ${row.partner_status === undefined || row.partner_status === null ? null : String(row.partner_status)},
      ${coerceIso(row.partner_paid_at)}::timestamptz,
      ${coerceIso(row.partner_approved_at)}::timestamptz,
      ${coerceIso(row.partner_reversal_open_at)}::timestamptz,
      ${typeof row.partner_reversal_count === 'number' ? row.partner_reversal_count : null},
      ${coerceIso(row.datetime_conversion) ?? '1970-01-01T00:00:00.000Z'}::timestamptz,
      ${coerceIso(row.lifecycle_occurred_at)}::timestamptz,
      ${typeof row.currency === 'string' ? row.currency : 'THB'},
      ${saleNum}::numeric,
      ${saleKind},
      ${saleRaw}::jsonb,
      ${payoutNum}::numeric,
      ${payoutKind},
      ${payoutRaw}::jsonb,
      ${addPointBool},
      ${addPointRaw}::jsonb,
      ${typeof row.quest_synthetic_reward === 'boolean' ? row.quest_synthetic_reward : null},
      ${row.legacy_point_reconciliation_status === undefined || row.legacy_point_reconciliation_status === null ? null : String(row.legacy_point_reconciliation_status)},
      ${typeof row.legacy_point_reconciliation_version === 'number' ? row.legacy_point_reconciliation_version : null},
      ${typeof row.legacy_point_payout_key === 'string' ? row.legacy_point_payout_key : null},
      ${typeof row.legacy_point_amount === 'number' ? String(row.legacy_point_amount) : null}::numeric,
      ${coerceIso(row.legacy_point_reconciled_at)}::timestamptz,
      ${coerceIso(row.legacy_point_completed_at)}::timestamptz,
      ${typeof row.legacy_point_balance_only === 'boolean' ? row.legacy_point_balance_only : null},
      ${coerceIso(row.purchase_points_held_at)}::timestamptz,
      ${row.purchase_points_hold_reason === undefined || row.purchase_points_hold_reason === null ? null : String(row.purchase_points_hold_reason)},
      ${row.referral_bonus_payout_key === undefined || row.referral_bonus_payout_key === null ? null : String(row.referral_bonus_payout_key)},
      ${typeof row.referral_bonus_source_conversion_id === 'number' ? String(row.referral_bonus_source_conversion_id) : null}::bigint,
      ${coerceIso(row.referral_bonus_settled_at)}::timestamptz,
      ${row.referral_bonus_void_reason === undefined || row.referral_bonus_void_reason === null ? null : String(row.referral_bonus_void_reason)},
      ${coerceIso(row.referral_bonus_slot_freed_at)}::timestamptz,
      ${coerceIso(row.referral_bonus_reversal_open_at)}::timestamptz,
      ${typeof row.referral_bonus_reversal_count === 'number' ? row.referral_bonus_reversal_count : null},
      ${coerceIso(row.referral_bonus_reversal_final_at)}::timestamptz,
      ${row.referral_bonus_dispatch_status === undefined || row.referral_bonus_dispatch_status === null ? null : String(row.referral_bonus_dispatch_status)},
      ${row.referral_bonus_dispatch_outcome === undefined || row.referral_bonus_dispatch_outcome === null ? null : String(row.referral_bonus_dispatch_outcome)},
      ${coerceIso(row.referral_bonus_dispatch_settled_at)}::timestamptz,
      ${typeof row.referral_bonus_dispatch_attempts === 'number' ? row.referral_bonus_dispatch_attempts : null},
      ${row.referral_bonus_dispatch_last_error === undefined || row.referral_bonus_dispatch_last_error === null ? null : String(row.referral_bonus_dispatch_last_error)},
      ${coerceIso(row.referral_bonus_dispatch_next_attempt_at)}::timestamptz,
      ${typeof row.referral_bonus_dispatch_percent === 'number' ? String(row.referral_bonus_dispatch_percent) : null}::numeric,
      ${coerceIso(row.createdAt)}::timestamptz,
      ${coerceIso(row.updatedAt)}::timestamptz,
      ${nullKeys}::text[],
      ${absentKeys.length > 0 ? absentKeys : null}::text[]
    )
  `);
}

export async function insertPgFeeRate(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  const sysVal = typeof row.system === 'number' ? String(row.system) : null;
  const sysKind =
    'system' in row
      ? typeof row.system === 'number'
        ? 'number'
        : row.system === null
          ? 'null'
          : 'text'
      : null;
  const maxCapVal =
    typeof row.max_cap === 'number' ? String(row.max_cap) : null;
  const maxCapKind =
    'max_cap' in row
      ? typeof row.max_cap === 'number'
        ? 'number'
        : row.max_cap === null
          ? 'null'
          : 'text'
      : null;
  const refVal =
    typeof row.referral_bonus_percent === 'number'
      ? String(row.referral_bonus_percent)
      : null;
  const refKind =
    'referral_bonus_percent' in row
      ? typeof row.referral_bonus_percent === 'number'
        ? 'number'
        : row.referral_bonus_percent === null
          ? 'null'
          : 'text'
      : null;
  await exec.execute(pgSql`
    INSERT INTO ${pgTable('fee_rates', schema)} (
      id,
      system, system_stored, system_kind, system_raw,
      max_cap, max_cap_stored, max_cap_kind, max_cap_raw,
      referral_bonus_percent, referral_bonus_percent_stored, referral_bonus_percent_kind, referral_bonus_percent_raw,
      created_at, updated_at
    ) VALUES (
      ${oidHex(row._id)},
      ${sysVal}::numeric, ${'system' in row ? true : null}, ${sysKind}, ${typeof row.system === 'string' ? row.system : null},
      ${maxCapVal}::numeric, ${'max_cap' in row ? true : null}, ${maxCapKind}, ${typeof row.max_cap === 'string' ? row.max_cap : null},
      ${refVal}::numeric, ${'referral_bonus_percent' in row ? true : null}, ${refKind}, ${typeof row.referral_bonus_percent === 'string' ? row.referral_bonus_percent : null},
      ${coerceIso(row.createdAt)}::timestamptz,
      ${coerceIso(row.updatedAt)}::timestamptz
    )
  `);
}

export async function insertPgReferralPayout(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  await exec.execute(pgSql`
    INSERT INTO ${pgTable('referralpayouts', schema)} (
      id, referrer_id, referee_id, source_conversion_id,
      source_payout_key, source_amount, source_net_cashback,
      percent, bonus_amount, idempotency_key,
      voided_at, paid_at, created_at, updated_at
    ) VALUES (
      ${oidHex(row._id)},
      ${oidHex(row.referrer_id)},
      ${oidHex(row.referee_id)},
      ${typeof row.source_conversion_id === 'number' ? String(row.source_conversion_id) : '0'}::bigint,
      ${String(row.source_payout_key ?? '')},
      ${String(row.source_amount ?? 0)}::numeric,
      ${typeof row.source_net_cashback === 'number' ? String(row.source_net_cashback) : null}::numeric,
      ${String(row.percent ?? 15)}::numeric,
      ${String(row.bonus_amount ?? 0)}::numeric,
      ${String(row.idempotency_key)},
      ${coerceIso(row.voided_at)}::timestamptz,
      ${coerceIso(row.paid_at)}::timestamptz,
      ${coerceIso(row.createdAt)}::timestamptz,
      ${coerceIso(row.updatedAt)}::timestamptz
    )
  `);
}

export async function insertPgWalletAdjustment(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  const reversal = row.partner_reversal as Row | undefined;
  const fallbackConvObj = '000000000000000000002000';
  await exec.execute(pgSql`
    INSERT INTO ${pgTable('wallet_adjustments', schema)} (
      id, user_id, type, amount, currency, reason, reward_kind, reference,
      partner_reversal_kind, partner_reversal_conversion_object_id,
      partner_reversal_conversion_id, partner_reversal_source,
      partner_reversal_episode, partner_reversal_partner_status,
      partner_reversal_reason_type, partner_reversal_brand,
      partner_reversal_subject, partner_reversal_bonus_conversion_object_id,
      partner_reversal_final,
      admin_id, admin_name, idempotency_key, idempotency_effect_hash,
      created_at, updated_at
    ) VALUES (
      ${oidHex(row._id)},
      ${oidHex(row.user_id)},
      ${String(row.type ?? 'debit')},
      ${String(row.amount ?? 0)}::numeric,
      ${row.currency === undefined ? null : String(row.currency)},
      ${String(row.reason ?? 'Seeded adjustment')},
      ${row.reward_kind === undefined || row.reward_kind === null ? null : String(row.reward_kind)},
      ${row.reference === undefined || row.reference === null ? null : String(row.reference)},
      ${reversal ? String(reversal.kind ?? 'take_back') : null},
      ${reversal ? (reversal.conversion_object_id ? oidHex(reversal.conversion_object_id) : fallbackConvObj) : null},
      ${reversal ? String(reversal.conversion_id ?? '0') : null},
      ${reversal ? String(reversal.source ?? 'involve') : null},
      ${reversal ? Number(reversal.episode ?? 1) : null},
      ${reversal ? String(reversal.partner_status ?? 'reversed') : null},
      ${reversal && reversal.reason_type ? String(reversal.reason_type) : null},
      ${reversal ? String(reversal.brand ?? 'Referral bonus') : null},
      ${reversal && reversal.subject ? String(reversal.subject) : null},
      ${reversal && reversal.bonus_conversion_object_id ? oidHex(reversal.bonus_conversion_object_id) : null},
      ${reversal && typeof reversal.final === 'boolean' ? reversal.final : null},
      ${String(row.admin_id ?? 'system:fixture')},
      ${String(row.admin_name ?? 'Fixture admin')},
      ${String(row.idempotency_key ?? oidHex(row._id))},
      ${String(row.idempotency_effect_hash ?? `fixture-hash-${oidHex(row._id)}`)},
      ${coerceIso(row.createdAt)}::timestamptz,
      ${coerceIso(row.updatedAt)}::timestamptz
    )
  `);
}

export async function withRefusedPgRowWrite<T>(
  pool: Pool,
  schema: string,
  tableName: string,
  whenClauseSql: string,
  fn: () => Promise<T>,
): Promise<T> {
  const safeSuffix = randomBytes(4).toString('hex');
  const fnName = `refuse_row_write_${tableName}_${safeSuffix}`;
  const trigName = `refuse_row_trig_${tableName}_${safeSuffix}`;
  await pool.query(`
    CREATE OR REPLACE FUNCTION "${schema}".${fnName}() RETURNS trigger AS $$
    BEGIN
      IF ${whenClauseSql} THEN
        RAISE EXCEPTION 'Simulated Postgres write refusal on ${tableName}' USING ERRCODE = '25006';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER ${trigName}
      BEFORE INSERT OR UPDATE ON "${schema}"."${tableName}"
      FOR EACH ROW
      EXECUTE FUNCTION "${schema}".${fnName}();
  `);
  try {
    return await fn();
  } finally {
    await pool
      .query(
        `DROP TRIGGER IF EXISTS ${trigName} ON "${schema}"."${tableName}";
         DROP FUNCTION IF EXISTS "${schema}".${fnName}();`,
      )
      .catch(() => undefined);
  }
}

export async function insertPgReferralProgramme(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const exec = toPgExecutor(pool);
  await exec.execute(pgSql`
    INSERT INTO ${pgTable('referralprogrammes', schema)} (
      id, singleton_key,
      inviter_reward_percent, inviter_max_cap, inviter_max_conversions,
      friend_purchase_window_days,
      referral_bonus_enabled, referral_bonus_paused,
      inviter_bonus_started_at, referral_v2_started_at,
      bonus_period_starts_at, bonus_period_ends_at,
      bonus_period_max_conversions, bonus_period_max_cap,
      cash_tag_en, cash_tag_th, cash_lead_en, cash_lead_th,
      cash_body_en, cash_body_th, cash_fine_en, cash_fine_th,
      updated_by, created_at, updated_at
    ) VALUES (
      ${oidHex(row._id)},
      ${'singleton_key' in row ? (typeof row.singleton_key === 'string' ? row.singleton_key : null) : 'referral_programme'},
      ${typeof row.inviter_reward_percent === 'number' ? String(row.inviter_reward_percent) : null}::numeric,
      ${typeof row.inviter_max_cap === 'number' ? String(row.inviter_max_cap) : null}::numeric,
      ${typeof row.inviter_max_conversions === 'number' ? row.inviter_max_conversions : null},
      ${typeof row.friend_purchase_window_days === 'number' ? row.friend_purchase_window_days : null},
      ${typeof row.referral_bonus_enabled === 'boolean' ? row.referral_bonus_enabled : null},
      ${typeof row.referral_bonus_paused === 'boolean' ? row.referral_bonus_paused : null},
      ${coerceIso(row.inviter_bonus_started_at)}::timestamptz,
      ${coerceIso(row.referral_v2_started_at)}::timestamptz,
      ${coerceIso(row.bonus_period_starts_at)}::timestamptz,
      ${coerceIso(row.bonus_period_ends_at)}::timestamptz,
      ${typeof row.bonus_period_max_conversions === 'number' ? row.bonus_period_max_conversions : null},
      ${typeof row.bonus_period_max_cap === 'number' ? String(row.bonus_period_max_cap) : null}::numeric,
      ${typeof row.cash_tag_en === 'string' ? row.cash_tag_en : null},
      ${typeof row.cash_tag_th === 'string' ? row.cash_tag_th : null},
      ${typeof row.cash_lead_en === 'string' ? row.cash_lead_en : null},
      ${typeof row.cash_lead_th === 'string' ? row.cash_lead_th : null},
      ${typeof row.cash_body_en === 'string' ? row.cash_body_en : null},
      ${typeof row.cash_body_th === 'string' ? row.cash_body_th : null},
      ${typeof row.cash_fine_en === 'string' ? row.cash_fine_en : null},
      ${typeof row.cash_fine_th === 'string' ? row.cash_fine_th : null},
      ${typeof row.updated_by === 'string' ? row.updated_by : null},
      ${coerceIso(row.createdAt)}::timestamptz,
      ${coerceIso(row.updatedAt)}::timestamptz
    )
  `);
}

export function createPgPointLeaseAdapter(
  pool: Pool,
  schema: string,
): LeasePort {
  const db = toPgExecutor(pool);
  const table = pgTable('quest_provisional_score_leases', schema);
  return {
    async acquire(key: string, ttlMs: number): Promise<Lease | null> {
      const idHex = new Types.ObjectId().toHexString();
      const ownerToken = randomUUID();
      const ttlInterval = `${Math.max(1, Math.trunc(ttlMs))} milliseconds`;
      const nowIso = new Date().toISOString();
      const rows = await db.query<{ owner_token: string }>(pgSql`
        INSERT INTO ${table} (
          id, lease_key, owner_token,
          expires_at, expires_at_stored,
          last_completed_at_stored,
          created_at, updated_at
        ) VALUES (
          ${idHex}, ${key}, ${ownerToken},
          ${nowIso}::timestamptz + ${ttlInterval}::interval, true,
          false,
          ${nowIso}::timestamptz, ${nowIso}::timestamptz
        )
        ON CONFLICT (lease_key) DO UPDATE SET
          owner_token = EXCLUDED.owner_token,
          expires_at = ${nowIso}::timestamptz + ${ttlInterval}::interval,
          expires_at_stored = true,
          created_at = ${nowIso}::timestamptz,
          updated_at = ${nowIso}::timestamptz
        WHERE ${table}.expires_at <= ${nowIso}::timestamptz
           OR ${table}.expires_at IS NULL
        RETURNING owner_token
      `);
      return rows.length > 0 ? new Lease(key, ownerToken, ttlMs) : null;
    },
    async renew(lease: Lease, ttlMs: number): Promise<boolean> {
      const ttlInterval = `${Math.max(1, Math.trunc(ttlMs))} milliseconds`;
      const nowIso = new Date().toISOString();
      const count = await db.execute(pgSql`
        UPDATE ${table}
        SET expires_at = ${nowIso}::timestamptz + ${ttlInterval}::interval,
            expires_at_stored = true,
            updated_at = ${nowIso}::timestamptz
        WHERE lease_key = ${lease.key} AND owner_token = ${lease.ownerToken}
      `);
      return count > 0;
    },
    async release(lease: Lease): Promise<boolean> {
      const nowIso = new Date().toISOString();
      const count = await db.execute(pgSql`
        UPDATE ${table}
        SET expires_at = ${nowIso}::timestamptz,
            expires_at_stored = true,
            updated_at = ${nowIso}::timestamptz
        WHERE lease_key = ${lease.key} AND owner_token = ${lease.ownerToken}
      `);
      return count > 0;
    },
    async assertHeld(): Promise<void> {},
    async assertInRun(): Promise<void> {},
    async storageReady(): Promise<boolean> {
      return true;
    },
  } as LeasePort;
}
