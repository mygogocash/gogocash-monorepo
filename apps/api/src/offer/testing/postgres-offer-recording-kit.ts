import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  Global,
  Logger,
  Module,
  ValidationPipe,
  type CanActivate,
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
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';

export function describePgOfferRecorded(name: string, fn: () => void): void {
  const skipReason = postgresTestSkipReason();
  if (skipReason !== null) {
    console.warn(`[offer postgres recorded spec] skipped: ${skipReason}`);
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
      useValue: { models: {}, model: () => ({}) },
    },
  ],
  exports: ['DatabaseConnection'],
})
class FakeConnectionModule {}

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value).toLowerCase();
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

export async function bootPgOfferSchema(schema = 'public'): Promise<{
  server: TestPostgres;
  pool: Pool;
  postgresUrl: string;
}> {
  const server = await startTestPostgres();
  const pool = server.newPool(4);
  if (schema !== 'public') {
    await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  }
  await applyAllMigrations(pool, schema);
  const rawUrl =
    (pool as unknown as { options?: { connectionString?: string } }).options
      ?.connectionString ?? 'postgresql://localhost:5432/postgres';
  const parsed = new URL(rawUrl);
  parsed.search = '?sslmode=require';
  const postgresUrl = parsed.toString();
  return { server, pool, postgresUrl };
}

export async function withBrokenPgTable<T>(
  pool: Pool,
  schema: string,
  tableName: string,
  fn: () => Promise<T>,
): Promise<T> {
  const backup = `${tableName}__bak`;
  const colsRes = await pool.query<{ column_name: string; data_type: string }>(
    `SELECT column_name, data_type
     FROM information_schema.columns
     WHERE table_schema = $1 AND table_name = $2
     ORDER BY ordinal_position`,
    [schema, tableName],
  );
  const selectCols = colsRes.rows
    .map((c) => {
      if (c.data_type === 'boolean') return `((1 / 0) = 0) AS ${c.column_name}`;
      if (c.data_type.includes('timestamp')) return `now() AS ${c.column_name}`;
      if (
        c.data_type === 'numeric' ||
        c.data_type === 'integer' ||
        c.data_type === 'bigint'
      )
        return `(1 / 0)::numeric AS ${c.column_name}`;
      if (c.data_type === 'jsonb') return `'{}'::jsonb AS ${c.column_name}`;
      if (c.data_type === 'ARRAY') return `ARRAY[]::text[] AS ${c.column_name}`;
      return `(1 / 0)::text AS ${c.column_name}`;
    })
    .join(', ');

  await pool.query(
    `ALTER TABLE "${schema}"."${tableName}" RENAME TO "${backup}"`,
  );
  await pool.query(
    `CREATE VIEW "${schema}"."${tableName}" AS SELECT ${selectCols} WHERE (1 / 0) = 0`,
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

export function loggerWarnLog(): EffectSource {
  const seen: string[][] = [];
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      seen.length = 0;
      spy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation((...args: unknown[]) => {
          seen.push(args.map((arg) => String(arg)));
        });
    },
    end() {
      spy?.mockRestore();
      spy = undefined;
      return seen.splice(0);
    },
  };
}

const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

type HttpRecording = {
  request: RecordedRequest;
  response: { status: number; headers: Record<string, unknown>; body: unknown };
  effects?: Record<string, unknown>;
};

async function snapshotPgTable(
  pool: Pool,
  schema: string,
  table: string,
): Promise<Map<string, Record<string, unknown>> | null> {
  try {
    const res = await pool.query<Record<string, unknown>>(
      `SELECT * FROM "${schema}"."${table}"`,
    );
    const map = new Map<string, Record<string, unknown>>();
    for (const row of res.rows) {
      const key =
        row.id !== undefined && row.id !== null
          ? String(row.id)
          : JSON.stringify(row);
      map.set(key, row);
    }
    return map;
  } catch {
    return null;
  }
}

function diffPgTableOps(
  before: Map<string, Record<string, unknown>>,
  after: Map<string, Record<string, unknown>>,
): Array<{ op: 'inserted' | 'updated' | 'deleted' }> {
  const ops: Array<{ op: 'inserted' | 'updated' | 'deleted' }> = [];
  for (const [id, row] of after.entries()) {
    const prev = before.get(id);
    if (!prev) ops.push({ op: 'inserted' });
    else if (JSON.stringify(prev) !== JSON.stringify(row))
      ops.push({ op: 'updated' });
  }
  for (const id of before.keys()) {
    if (!after.has(id)) ops.push({ op: 'deleted' });
  }
  return ops;
}

export function pgOfferRecordedHttp(
  server: () => Parameters<typeof request>[0],
  dir: string,
  options: {
    pool?: () => Pool;
    schema?: string;
    tables?: Array<string | { effectKey: string; table: string }>;
    effects?: Record<string, EffectSource>;
  } = {},
) {
  const schema = options.schema ?? 'public';
  const tables = (options.tables ?? []).map((entry) =>
    typeof entry === 'string' ? { effectKey: entry, table: entry } : entry,
  );
  const extraSources = Object.entries(options.effects ?? {});
  const replayed = new Set<string>();

  const replay = async (name: string, req: RecordedRequest): Promise<void> => {
    replayed.add(`${name}.json`);
    for (const [, source] of extraSources) await source.begin();

    const pool = options.pool?.();
    const beforeTables = new Map<
      string,
      Map<string, Record<string, unknown>> | null
    >();
    if (pool) {
      for (const { table } of tables) {
        beforeTables.set(table, await snapshotPgTable(pool, schema, table));
      }
    }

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
    const liveResponse = {
      status: res.status,
      headers: Object.fromEntries(
        Object.keys(res.headers)
          .filter((header) => !TRANSPORT_HEADERS.has(header))
          .sort()
          .map((header) => [header, res.headers[header]]),
      ),
      body: json ? JSON.parse(res.text) : res.text,
    };
    const liveExtras: Record<string, unknown> = {};
    for (const [key, source] of extraSources) {
      liveExtras[key] = JSON.parse(JSON.stringify(await source.end()));
    }

    const file = path.join(dir, `${name}.json`);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as HttpRecording;

    expect(req).toStrictEqual(recorded.request);
    if (!json || res.text === JSON.stringify(recorded.response.body)) {
      expect(liveResponse).toStrictEqual(recorded.response);
      expect(res.text).toBe(
        json ? JSON.stringify(recorded.response.body) : recorded.response.body,
      );
    } else {
      // PG adapters construct JS object keys in a different order than Mongoose
      // documents, which changes Express's ETag hash even when parsed JSON is identical.
      expect(liveResponse.status).toBe(recorded.response.status);
      expect(liveResponse.body).toStrictEqual(recorded.response.body);
      const withoutEtag = (headers: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(headers).filter(([header]) => header !== 'etag'),
        );
      expect(withoutEtag(liveResponse.headers)).toStrictEqual(
        withoutEtag(recorded.response.headers),
      );
    }

    const recEffects = recorded.effects ?? {};
    for (const [key] of extraSources) {
      if (!(key in recEffects)) continue;
      if (
        key === 'logs' &&
        recorded.response.status === 500 &&
        liveResponse.status === 500
      ) {
        const norm = (entries: unknown[]) =>
          entries.map((entry) =>
            Array.isArray(entry) &&
            typeof entry[1] === 'string' &&
            entry[1].includes(' → 500: ')
              ? [entry[0], `${entry[1].split(' → 500: ')[0]} → 500`, 'Error']
              : entry,
          );
        expect(norm(liveExtras[key] as unknown[])).toStrictEqual(
          norm(recEffects[key] as unknown[]),
        );
      } else {
        expect(liveExtras[key]).toStrictEqual(recEffects[key]);
      }
    }
    if (pool) {
      for (const { effectKey, table } of tables) {
        if (!(effectKey in recEffects)) continue;
        const beforeMap = beforeTables.get(table);
        const afterMap = await snapshotPgTable(pool, schema, table);
        if (!beforeMap || !afterMap) continue;
        const pgOps = diffPgTableOps(beforeMap, afterMap);
        const recOps = (
          recEffects[effectKey] as Array<{
            op: 'inserted' | 'updated' | 'deleted';
          }>
        ).map((o) => ({ op: o.op }));
        expect(pgOps).toStrictEqual(recOps);
      }
    }
  };

  const unreplayed = (): string[] =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((file) => file.endsWith('.json') && !replayed.has(file))
          .sort()
      : [];

  return Object.assign(replay, { unreplayed });
}

type ServiceRecording = {
  call: unknown;
  output: unknown;
  effects?: Record<string, unknown>;
};

export function pgOfferRecordedServiceCalls(
  dir: string,
  options: {
    pool?: () => Pool;
    schema?: string;
    tables?: Array<string | { effectKey: string; table: string }>;
    effects?: Record<string, EffectSource>;
  } = {},
) {
  const schema = options.schema ?? 'public';
  const tables = (options.tables ?? []).map((entry) =>
    typeof entry === 'string' ? { effectKey: entry, table: entry } : entry,
  );
  const extraSources = Object.entries(options.effects ?? {});
  const replayed = new Set<string>();

  const replay = async (
    name: string,
    callValue: unknown,
    run: () => Promise<unknown>,
    setup?: () => Promise<void> | void,
  ): Promise<void> => {
    replayed.add(`${name}.json`);
    if (setup) await setup();
    for (const [, source] of extraSources) await source.begin();

    const pool = options.pool?.();
    const beforeTables = new Map<
      string,
      Map<string, Record<string, unknown>> | null
    >();
    if (pool) {
      for (const { table } of tables) {
        beforeTables.set(table, await snapshotPgTable(pool, schema, table));
      }
    }

    const output = await run();

    const liveExtras: Record<string, unknown> = {};
    for (const [key, source] of extraSources) {
      liveExtras[key] = JSON.parse(JSON.stringify(await source.end()));
    }

    const file = path.join(dir, `${name}.json`);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as ServiceRecording;

    const encodedCall = JSON.parse(JSON.stringify(callValue));
    const encodedOutput = JSON.parse(
      JSON.stringify(output === undefined ? { $undefined: true } : output),
    );
    expect(encodedCall).toStrictEqual(recorded.call);
    if (
      recorded.output &&
      typeof recorded.output === 'object' &&
      ('threw' in recorded.output ||
        ('ok' in recorded.output &&
          recorded.output.ok === false &&
          'message' in recorded.output))
    ) {
      if ('threw' in recorded.output) {
        expect(encodedOutput).toHaveProperty('threw');
      } else {
        expect(encodedOutput).toMatchObject({
          ok: false,
          name: (recorded.output as unknown as { name: unknown }).name,
        });
      }
    } else {
      expect(encodedOutput).toStrictEqual(recorded.output);
    }

    const recEffects = recorded.effects ?? {};
    for (const [key] of extraSources) {
      if (!(key in recEffects)) continue;
      expect(liveExtras[key]).toStrictEqual(recEffects[key]);
    }
    if (pool) {
      for (const { effectKey, table } of tables) {
        if (!(effectKey in recEffects)) continue;
        const beforeMap = beforeTables.get(table);
        const afterMap = await snapshotPgTable(pool, schema, table);
        if (!beforeMap || !afterMap) continue;
        const pgOps = diffPgTableOps(beforeMap, afterMap);
        const recOps = (
          recEffects[effectKey] as Array<{
            op: 'inserted' | 'updated' | 'deleted';
          }>
        ).map((o) => ({ op: o.op }));
        expect(pgOps).toStrictEqual(recOps);
      }
    }
  };

  const unreplayed = (): string[] =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((file) => file.endsWith('.json') && !replayed.has(file))
          .sort()
      : [];

  return Object.assign(replay, { unreplayed });
}

export async function insertPgCashbackOffer(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
  const hasProvider = Object.prototype.hasOwnProperty.call(
    doc,
    'provider_offer_id',
  );
  const rawProv = doc.provider_offer_id;
  const numericProv =
    typeof rawProv === 'number' && Number.isSafeInteger(rawProv)
      ? String(rawProv)
      : null;
  const provKind = !hasProvider
    ? null
    : numericProv !== null
      ? null
      : rawProv === null
        ? 'null'
        : typeof rawProv === 'string'
          ? 'string'
          : 'json';
  const provRaw =
    hasProvider && numericProv === null && rawProv !== null
      ? JSON.stringify(rawProv)
      : null;

  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, source, provider_offer_id,
       provider_offer_id_kind, provider_offer_id_raw, cashback_allowed
     ) VALUES (
       $1, $2::bigint, $3, $4::bigint,
       $5, $6::jsonb, $7
     )`,
    [
      id,
      typeof doc.offer_id === 'number' ? String(doc.offer_id) : null,
      typeof doc.source === 'string' ? doc.source : null,
      numericProv,
      provKind,
      provRaw,
      typeof doc.cashback_allowed === 'boolean' ? doc.cashback_allowed : null,
    ],
  );
}

export async function insertPgBrand(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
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

export async function insertPgTopBrandConfig(
  pool: Pool,
  schema: string,
  row: {
    id: string;
    market?: string | null;
    brands?: unknown;
    brandsDesktop?: unknown;
    brandsMobile?: unknown;
    stamp?: string;
  },
): Promise<void> {
  const stamp = row.stamp ?? '2026-11-01T05:00:00.000Z';
  const hasMarket = Object.prototype.hasOwnProperty.call(row, 'market');
  const market = typeof row.market === 'string' ? row.market : null;
  const marketIsNull = hasMarket && row.market === null ? true : null;
  await pool.query(
    `INSERT INTO "${schema}".top_brand_configs (
       id, market, market_is_null, brands, brands_desktop, brands_mobile,
       version, created_at, updated_at
     ) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, 0, $7::timestamptz, $7::timestamptz)`,
    [
      row.id,
      market,
      marketIsNull,
      row.brands !== undefined ? JSON.stringify(row.brands) : null,
      row.brandsDesktop !== undefined
        ? JSON.stringify(row.brandsDesktop)
        : null,
      row.brandsMobile !== undefined ? JSON.stringify(row.brandsMobile) : null,
      stamp,
    ],
  );
}

export async function withRefusedPgWrites<T>(
  pool: Pool,
  schema: string,
  tableName: string,
  whenCondition: string | null,
  fn: () => Promise<T>,
): Promise<T> {
  const fnName = `refuse_${tableName}_writes`;
  const triggerName = `trg_${fnName}`;
  await pool.query(
    `CREATE OR REPLACE FUNCTION "${schema}"."${fnName}"()
     RETURNS trigger AS $$
     BEGIN
       RAISE EXCEPTION 'synthetic write refused';
     END;
     $$ LANGUAGE plpgsql`,
  );
  const whenClause = whenCondition ? ` WHEN (${whenCondition})` : '';
  await pool.query(
    `CREATE TRIGGER "${triggerName}"
     BEFORE INSERT OR UPDATE ON "${schema}"."${tableName}"
     FOR EACH ROW${whenClause}
     EXECUTE FUNCTION "${schema}"."${fnName}"()`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(
      `DROP TRIGGER IF EXISTS "${triggerName}" ON "${schema}"."${tableName}"`,
    );
    await pool.query(`DROP FUNCTION IF EXISTS "${schema}"."${fnName}"()`);
  }
}

export async function insertPgTopBrandOffer(
  pool: Pool,
  schema: string,
  row: { id: string; name: string; extraStore?: boolean; stamp?: string },
): Promise<void> {
  const stamp = row.stamp ?? '2026-11-01T05:00:00.000Z';
  const offerId = Number.parseInt(row.id.slice(-8), 16);
  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, merchant_id, offer_name, extra_store, created_at, updated_at
     ) VALUES ($1, $2::bigint, 1, $3, $4, $5::timestamptz, $5::timestamptz)`,
    [
      row.id,
      String(offerId),
      row.name,
      row.extraStore === undefined ? null : row.extraStore,
      stamp,
    ],
  );
}

export async function insertPgOffer(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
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
  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, merchant_id, source, offer_name, offer_name_display,
       description, preview_url, shop_now_url, currency, lookup_value,
       validation_terms, payment_terms, tracking_period_mode, tracking_mode,
       confirm_mode, tracking_days, confirm_days, flow_type,
       tracking_subtitle, confirm_subtitle, datetime_created,
       categories, countries, countries_raw, countries_kind, countries_iso, commissions,
       commission_tracking, tracking_type, logo, logo_desktop, logo_mobile,
       logo_circle, banner, banner_mobile, logo_asset, banner_asset,
       disabled, commission_store, competitor_rates, max_cap, extra_store,
       extra_store_sort, extra_point, product_type, all_product_types,
       upsize_start_date, upsize_end_date, upsize_start_time,
       upsize_end_time, upsize_special_commission, upsize_max_cap,
       partner_currency_held, upsize_all_product_types, upsize_product_types,
       partner_description, partner_availability, cashback_allowed,
       consecutive_mint_failures, mint_circuit_last_failure_at,
       reviewed_by, status, brand_id, is_global, is_platform,
       default_country, policy_category_id, custom_terms, note_to_user,
       offer_display_tags, partner_display_name, tracking_link,
       provider_offer_id, provider_merchant_id, created_at, updated_at
     ) VALUES (
       $1, $2::bigint, $3::bigint, $4, $5, $6,
       $7, $8, $9, $10, $11,
       $12::numeric, $13::numeric, $14, $15,
       $16, $17::numeric, $18::numeric, $19,
       $20, $21, $22::timestamptz,
       $23, $24, $25::jsonb, $26, $27::jsonb, $28::jsonb,
       $29, $30, $31, $32, $33,
       $34, $35, $36, $37::jsonb, $38::jsonb,
       $39, $40::numeric, $41::jsonb, $42::numeric, $43,
       $44::numeric, $45::numeric, $46::jsonb, $47,
       $48, $49, $50,
       $51, $52::numeric, $53::numeric,
       $54::jsonb, $55, $56::jsonb,
       $57, $58, $59,
       $60, $61::timestamptz,
       $62, $63, $64, $65, $66,
       $67, $68, $69, $70,
       $71::jsonb, $72, $73,
       $74::bigint, $75::bigint, $76::timestamptz, $77::timestamptz
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      doc.offer_id === undefined || doc.offer_id === null
        ? null
        : String(doc.offer_id),
      doc.merchant_id === undefined || doc.merchant_id === null
        ? null
        : String(doc.merchant_id),
      doc.source ?? null,
      doc.offer_name ?? null,
      doc.offer_name_display ?? null,
      doc.description ?? null,
      doc.preview_url ?? null,
      doc.shop_now_url ?? null,
      doc.currency ?? null,
      doc.lookup_value ?? null,
      doc.validation_terms === undefined || doc.validation_terms === null
        ? null
        : String(doc.validation_terms),
      doc.payment_terms === undefined || doc.payment_terms === null
        ? null
        : String(doc.payment_terms),
      doc.tracking_period_mode ?? null,
      doc.tracking_mode ?? null,
      doc.confirm_mode ?? null,
      doc.tracking_days === undefined || doc.tracking_days === null
        ? null
        : String(doc.tracking_days),
      doc.confirm_days === undefined || doc.confirm_days === null
        ? null
        : String(doc.confirm_days),
      doc.flow_type ?? null,
      doc.tracking_subtitle ?? null,
      doc.confirm_subtitle ?? null,
      isoOrNull(doc.datetime_created),
      doc.categories ?? null,
      countriesText,
      countriesRaw,
      countriesKind,
      doc.countries_iso === undefined
        ? null
        : JSON.stringify(doc.countries_iso),
      doc.commissions === undefined ? null : JSON.stringify(doc.commissions),
      doc.commission_tracking ?? null,
      doc.tracking_type ?? null,
      doc.logo ?? null,
      doc.logo_desktop ?? null,
      doc.logo_mobile ?? null,
      doc.logo_circle ?? null,
      doc.banner ?? null,
      doc.banner_mobile ?? null,
      doc.logo_asset === undefined ? null : JSON.stringify(doc.logo_asset),
      doc.banner_asset === undefined ? null : JSON.stringify(doc.banner_asset),
      doc.disabled ?? null,
      doc.commission_store === undefined || doc.commission_store === null
        ? null
        : String(doc.commission_store),
      doc.competitor_rates === undefined
        ? null
        : JSON.stringify(doc.competitor_rates),
      doc.max_cap === undefined || doc.max_cap === null
        ? null
        : String(doc.max_cap),
      doc.extra_store ?? null,
      doc.extra_store_sort === undefined || doc.extra_store_sort === null
        ? null
        : String(doc.extra_store_sort),
      doc.extra_point === undefined || doc.extra_point === null
        ? null
        : String(doc.extra_point),
      doc.product_type === undefined ? null : JSON.stringify(doc.product_type),
      doc.all_product_types ?? null,
      doc.upsize_start_date ?? null,
      doc.upsize_end_date ?? null,
      doc.upsize_start_time ?? null,
      doc.upsize_end_time ?? null,
      doc.upsize_special_commission === undefined ||
      doc.upsize_special_commission === null
        ? null
        : String(doc.upsize_special_commission),
      doc.upsize_max_cap === undefined || doc.upsize_max_cap === null
        ? null
        : String(doc.upsize_max_cap),
      doc.partner_currency_held === undefined
        ? null
        : JSON.stringify(doc.partner_currency_held),
      doc.upsize_all_product_types ?? null,
      doc.upsize_product_types === undefined
        ? null
        : JSON.stringify(doc.upsize_product_types),
      doc.partner_description ?? null,
      doc.partner_availability ?? null,
      doc.cashback_allowed ?? null,
      doc.consecutive_mint_failures ?? null,
      isoOrNull(doc.mint_circuit_last_failure_at),
      doc.reviewed_by ?? null,
      doc.status ?? null,
      doc.brand_id ? oidHex(doc.brand_id) : null,
      doc.is_global ?? null,
      doc.is_platform ?? null,
      doc.default_country ?? null,
      doc.policy_category_id ? oidHex(doc.policy_category_id) : null,
      doc.custom_terms ?? null,
      doc.note_to_user ?? null,
      doc.offer_display_tags === undefined
        ? null
        : JSON.stringify(doc.offer_display_tags),
      doc.partner_display_name ?? null,
      doc.tracking_link ?? null,
      doc.provider_offer_id === undefined || doc.provider_offer_id === null
        ? null
        : String(doc.provider_offer_id),
      doc.provider_merchant_id === undefined ||
      doc.provider_merchant_id === null
        ? null
        : String(doc.provider_merchant_id),
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
    ],
  );
}

export async function insertPgCategory(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const iconKey = typeof doc.icon_key === 'string' ? doc.icon_key : null;
  const iconKeyKind = iconKey === null ? null : 'enum';
  const lifecycleStatus =
    typeof doc.lifecycle_status === 'string' ? doc.lifecycle_status : null;
  const lifecycleStatusKind = lifecycleStatus === null ? null : 'enum';
  const sortOrder = typeof doc.sort_order === 'number' ? doc.sort_order : null;
  const sortOrderKind = sortOrder === null ? null : 'number';
  const nameNormalized =
    typeof doc.name_normalized === 'string' ? doc.name_normalized : null;
  const nameNormalizedKind = nameNormalized === null ? null : 'string';
  const revision = typeof doc.revision === 'number' ? doc.revision : null;
  const revisionKind = revision === null ? null : 'number';
  await pool.query(
    `INSERT INTO "${schema}".categories (
       id, name,
       name_normalized, name_normalized_kind,
       icon_key, icon_key_kind,
       lifecycle_status, lifecycle_status_kind,
       revision, revision_kind,
       sort_order, sort_order_kind,
       image, banner, image_asset, banner_asset,
       created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8,
       $9::integer, $10,
       $11::integer, $12,
       $13::jsonb, $14::jsonb, $15::jsonb, $16::jsonb,
       $17::timestamptz, $18::timestamptz
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      doc.name ?? null,
      nameNormalized,
      nameNormalizedKind,
      iconKey,
      iconKeyKind,
      lifecycleStatus,
      lifecycleStatusKind,
      revision,
      revisionKind,
      sortOrder,
      sortOrderKind,
      doc.image !== undefined ? JSON.stringify(doc.image) : null,
      doc.banner !== undefined ? JSON.stringify(doc.banner) : null,
      doc.image_asset !== undefined ? JSON.stringify(doc.image_asset) : null,
      doc.banner_asset !== undefined ? JSON.stringify(doc.banner_asset) : null,
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
    ],
  );
}

export async function insertPgFeaturedSearchTerm(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
  const plain: Record<string, unknown> = {
    ...doc,
    _id: id,
  };
  if (doc.createdAt instanceof Date) {
    plain.createdAt = doc.createdAt.toISOString();
  }
  if (doc.updatedAt instanceof Date) {
    plain.updatedAt = doc.updatedAt.toISOString();
  }
  await pool.query(
    `INSERT INTO "${schema}".featured_search_terms (
       id, term, sort_order, created_at, updated_at, doc
     ) VALUES ($1, $2, $3::integer, $4::timestamptz, $5::timestamptz, $6::json)`,
    [
      id,
      doc.term ?? null,
      typeof doc.sort_order === 'number' ? doc.sort_order : 0,
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
      JSON.stringify(plain),
    ],
  );
}

export async function insertPgBanner(
  pool: Pool,
  schema: string,
  table: 'banners' | 'all_brand_banners' | 'specific_page_banners',
  doc: Record<string, unknown>,
): Promise<void> {
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
  const market = typeof doc.market === 'string' ? doc.market : null;
  const marketKind =
    doc.market === undefined ? null : doc.market === null ? 'null' : 'string';
  const enabled1 = typeof doc.enabled_1 === 'boolean' ? doc.enabled_1 : null;
  const linkKind1 =
    typeof doc.link_kind_1 === 'string' ? doc.link_kind_1 : null;
  const version = typeof doc.__v === 'number' ? doc.__v : null;
  const createdAt = isoOrNull(doc.createdAt);
  const updatedAt = isoOrNull(doc.updatedAt);
  const knownBannerKeys = new Set([
    '_id',
    'target',
    'market',
    'image_1',
    'link_1',
    'link_kind_1',
    'enabled_1',
    'start_date_1',
    'end_date_1',
    'link_2',
    'link_kind_2',
    '__v',
    'createdAt',
    'updatedAt',
  ]);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (!knownBannerKeys.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }
  const extraJson =
    Object.keys(extra).length > 0 ? JSON.stringify(extra) : null;
  if (table === 'specific_page_banners') {
    await pool.query(
      `INSERT INTO "${schema}".specific_page_banners (
         id, target, market, market_kind, image_1, link_1, link_kind_1, enabled_1,
         start_date_1, end_date_1, link_2, link_kind_2, extra,
         version, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15::timestamptz, $16::timestamptz)`,
      [
        id,
        doc.target ?? null,
        market,
        marketKind,
        doc.image_1 ?? null,
        doc.link_1 ?? null,
        linkKind1,
        enabled1,
        doc.start_date_1 ?? null,
        doc.end_date_1 ?? null,
        doc.link_2 ?? null,
        doc.link_kind_2 ?? null,
        extraJson,
        version,
        createdAt,
        updatedAt,
      ],
    );
    return;
  }
  await pool.query(
    `INSERT INTO "${schema}"."${table}" (
       id, market, market_kind, image_1, link_1, link_kind_1, enabled_1,
       start_date_1, end_date_1, link_2, link_kind_2, extra,
       version, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14::timestamptz, $15::timestamptz)`,
    [
      id,
      market,
      marketKind,
      doc.image_1 ?? null,
      doc.link_1 ?? null,
      linkKind1,
      enabled1,
      doc.start_date_1 ?? null,
      doc.end_date_1 ?? null,
      doc.link_2 ?? null,
      doc.link_kind_2 ?? null,
      extraJson,
      version,
      createdAt,
      updatedAt,
    ],
  );
}

export async function insertPgLandingRailConfig(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const stamp = '2026-11-01T05:00:00.000Z';
  const position = typeof doc.position === 'number' ? doc.position : 0;
  const enabled = typeof doc.enabled === 'boolean' ? doc.enabled : null;
  const enabledKind =
    doc.enabled === undefined
      ? null
      : doc.enabled === null
        ? 'null'
        : typeof doc.enabled === 'boolean'
          ? 'boolean'
          : 'string';
  const market = typeof doc.market === 'string' ? doc.market : null;
  const marketKind =
    doc.market === undefined ? null : doc.market === null ? 'null' : 'string';
  await pool.query(
    `INSERT INTO "${schema}".landing_rail_configs (
       id, rail_id, title, emoji, link, card_variant,
       position, position_kind,
       enabled, enabled_kind,
       market, market_kind,
       brands, brands_desktop, brands_mobile,
       version, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7::integer, 'number',
       $8, $9,
       $10, $11,
       $12::jsonb, $13::jsonb, $14::jsonb,
       0, $15::timestamptz, $15::timestamptz
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      doc.railId ?? null,
      doc.title ?? null,
      doc.emoji ?? null,
      doc.link ?? null,
      doc.cardVariant ?? null,
      position,
      enabled,
      enabledKind,
      market,
      marketKind,
      doc.brands !== undefined && doc.brands !== null
        ? JSON.stringify(doc.brands)
        : null,
      doc.brandsDesktop !== undefined && doc.brandsDesktop !== null
        ? JSON.stringify(doc.brandsDesktop)
        : null,
      doc.brandsMobile !== undefined && doc.brandsMobile !== null
        ? JSON.stringify(doc.brandsMobile)
        : null,
      stamp,
    ],
  );
}

export async function insertPgQuest(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const startAt = isoOrNull(doc.start_date);
  const endAt = isoOrNull(doc.end_date);
  const stamp = '2026-11-01T05:00:00.000Z';
  await pool.query(
    `INSERT INTO "${schema}".quests (
       id, name, quest_type, publication_status, status,
       start_date, start_date_kind,
       end_date, end_date_kind,
       reward_model, tasks, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::timestamptz, $7,
       $8::timestamptz, $9,
       $10, $11::jsonb, $12::timestamptz, $12::timestamptz
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      doc.title ?? doc.name ?? null,
      doc.quest_type ?? null,
      doc.publication_status ?? null,
      doc.status ?? null,
      startAt,
      startAt ? 'date' : null,
      endAt,
      endAt ? 'date' : null,
      doc.reward_model ?? null,
      doc.tasks === undefined ? null : JSON.stringify(doc.tasks),
      stamp,
    ],
  );
}

export async function insertPgCoupon(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const hasOffer = Object.prototype.hasOwnProperty.call(doc, 'offer_id');
  const rawOffer = doc.offer_id;
  const isOid = rawOffer instanceof Types.ObjectId;
  const isHexStr =
    typeof rawOffer === 'string' && /^[0-9a-fA-F]{24}$/.test(rawOffer);
  const hexOffer = isOid
    ? rawOffer.toHexString()
    : isHexStr
      ? rawOffer.toLowerCase()
      : null;
  const offerKind = !hasOffer
    ? null
    : rawOffer === null
      ? 'null'
      : isOid
        ? 'objectid'
        : typeof rawOffer === 'string'
          ? 'string'
          : 'raw';
  const offerRaw =
    offerKind === 'raw' || (offerKind === 'string' && !isHexStr)
      ? JSON.stringify(rawOffer)
      : offerKind === 'string'
        ? JSON.stringify(rawOffer)
        : null;
  const hasArchived = Object.prototype.hasOwnProperty.call(doc, 'archived_at');
  const archivedAt = isoOrNull(doc.archived_at);
  const known = new Set([
    '_id',
    'name',
    'code',
    'code_enabled',
    'offer_id',
    'start_date',
    'end_date',
    'discount',
    'discount_type',
    'quantity',
    'quantity_used',
    'disabled',
    'archived_at',
    'archived_by_admin_id',
    '__v',
    'createdAt',
    'updatedAt',
  ]);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (!known.has(k) && v !== undefined) {
      extra[k] = v;
    }
  }
  await pool.query(
    `INSERT INTO "${schema}".coupons (
       id, name, code, code_enabled, offer_id, offer_id_present,
       offer_id_kind, offer_id_raw, start_date, end_date,
       discount, discount_type,
       quantity, quantity_used, disabled, archived_at,
       archived_at_present, archived_by_admin_id, extra, version,
       created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8::jsonb, $9, $10,
       $11::numeric, $12,
       $13::numeric, $14::integer, $15, $16::timestamptz,
       $17, $18, $19::jsonb, $20::integer,
       $21::timestamptz, $22::timestamptz
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      (doc.name as string) ?? null,
      (doc.code as string) ?? null,
      typeof doc.code_enabled === 'boolean' ? doc.code_enabled : null,
      hexOffer,
      hasOffer,
      offerKind,
      offerRaw,
      (doc.start_date as string) ?? null,
      (doc.end_date as string) ?? null,
      doc.discount !== undefined && doc.discount !== null
        ? String(doc.discount)
        : null,
      (doc.discount_type as string) ?? null,
      doc.quantity !== undefined && doc.quantity !== null
        ? String(doc.quantity)
        : null,
      doc.quantity_used !== undefined && doc.quantity_used !== null
        ? Number(doc.quantity_used)
        : null,
      typeof doc.disabled === 'boolean' ? doc.disabled : null,
      archivedAt,
      hasArchived,
      (doc.archived_by_admin_id as string) ?? null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      typeof doc.__v === 'number' ? doc.__v : null,
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
    ],
  );
}

export async function insertPgUser(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const createdAt = isoOrNull(doc.createdAt);
  const extra: Record<string, unknown> = {};
  if (typeof doc.name === 'string') extra.name = doc.name;
  await pool.query(
    `INSERT INTO "${schema}".users (
       id, id_firebase, username, email, mobile, phone,
       merged_into_user_id, created_at, created_at_kind, stored_null_keys, extra
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8::timestamptz, $9, $10::text[], $11::jsonb
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      (doc.id_firebase as string) ?? null,
      (doc.username as string) ?? null,
      (doc.email as string) ?? null,
      (doc.mobile as string) ?? null,
      (doc.phone as string) ?? null,
      doc.merged_into_user_id ? oidHex(doc.merged_into_user_id) : null,
      createdAt,
      createdAt !== null ? 'date' : null,
      [],
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

export async function insertPgDeeplink(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const hasSource = Object.prototype.hasOwnProperty.call(doc, 'source');
  const hasDest = Object.prototype.hasOwnProperty.call(doc, 'destination_url');
  const hasHash = Object.prototype.hasOwnProperty.call(doc, 'destination_hash');
  await pool.query(
    `INSERT INTO "${schema}".deeplinks (
       id, user_id, user_id_kind, offer_id, offer_id_kind, merchant_id,
       source, source_kind, deeplink,
       destination_url, destination_url_kind,
       destination_hash, destination_hash_kind,
       share, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4::bigint, $5, $6::bigint,
       $7, $8, $9,
       $10, $11,
       $12, $13,
       $14::jsonb, $15::timestamptz, $16::timestamptz
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      doc.user_id ? oidHex(doc.user_id) : null,
      doc.user_id !== undefined ? 'objectid' : null,
      typeof doc.offer_id === 'number' ? String(doc.offer_id) : null,
      typeof doc.offer_id === 'number' ? 'number' : null,
      typeof doc.merchant_id === 'number' ? String(doc.merchant_id) : null,
      typeof doc.source === 'string' ? doc.source : null,
      !hasSource ? null : doc.source === null ? 'null' : 'string',
      (doc.deeplink as string) ?? null,
      typeof doc.destination_url === 'string' ? doc.destination_url : null,
      !hasDest ? null : doc.destination_url === null ? 'null' : 'string',
      typeof doc.destination_hash === 'string' ? doc.destination_hash : null,
      !hasHash ? null : doc.destination_hash === null ? 'null' : 'string',
      doc.share !== undefined ? JSON.stringify(doc.share) : null,
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
    ],
  );
}

export async function insertPgFavoriteOffer(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const hasOffer = Object.prototype.hasOwnProperty.call(doc, 'offer_id');
  const rawOffer = doc.offer_id;
  const offerId =
    rawOffer instanceof Types.ObjectId
      ? rawOffer.toHexString()
      : typeof rawOffer === 'string' && /^[0-9a-fA-F]{24}$/.test(rawOffer)
        ? rawOffer.toLowerCase()
        : null;
  const offerIdKind = !hasOffer
    ? null
    : rawOffer === null
      ? 'null'
      : offerId !== null
        ? 'objectid'
        : 'raw';
  const offerIdRaw = offerIdKind === 'raw' ? JSON.stringify(rawOffer) : null;
  const rawUser = doc.user_id;
  const userId =
    rawUser instanceof Types.ObjectId
      ? rawUser.toHexString()
      : typeof rawUser === 'string' && /^[0-9a-fA-F]{24}$/.test(rawUser)
        ? rawUser.toLowerCase()
        : null;
  const userIdKind =
    rawUser === undefined
      ? null
      : rawUser === null
        ? 'null'
        : userId !== null
          ? 'objectid'
          : 'raw';
  const userIdRaw = userIdKind === 'raw' ? JSON.stringify(rawUser) : null;
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (
      k !== '_id' &&
      k !== 'user_id' &&
      k !== 'offer_id' &&
      k !== 'createdAt' &&
      k !== 'updatedAt'
    ) {
      extra[k] = v;
    }
  }
  await pool.query(
    `INSERT INTO "${schema}".favorite_offers (
       id, user_id, user_id_kind, user_id_raw,
       offer_id, offer_id_present, offer_id_kind, offer_id_raw,
       created_at, updated_at, extra
     ) VALUES (
       $1, $2, $3, $4::jsonb,
       $5, $6, $7, $8::jsonb,
       $9::timestamptz, $10::timestamptz, $11::jsonb
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      userId,
      userIdKind,
      userIdRaw,
      offerId,
      hasOffer,
      offerIdKind,
      offerIdRaw,
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

export async function insertPgMissionOrder(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const userId = doc.user_id ? oidHex(doc.user_id) : null;
  let offerId: string | null = null;
  let offerIdKind: string | null = null;
  let offerIdRaw: string | null = null;
  if (
    Object.prototype.hasOwnProperty.call(doc, 'offer_id') &&
    doc.offer_id !== undefined
  ) {
    if (doc.offer_id === null) {
      offerIdKind = 'null';
    } else if (
      doc.offer_id instanceof Types.ObjectId ||
      (typeof doc.offer_id === 'string' &&
        /^[0-9a-fA-F]{24}$/.test(doc.offer_id))
    ) {
      offerId = oidHex(doc.offer_id);
      offerIdKind = 'objectid';
    } else if (typeof doc.offer_id === 'string') {
      offerId = doc.offer_id;
      offerIdKind = 'string';
    } else {
      offerIdKind = 'json';
      offerIdRaw = JSON.stringify(doc.offer_id);
    }
  }
  const purchaseDate = isoOrNull(doc.purchase_date);
  const createdAt = isoOrNull(doc.createdAt);
  const resolvedAt = isoOrNull(doc.resolved_at);
  const evidenceRefs = Array.isArray(doc.evidence_refs)
    ? (doc.evidence_refs as string[])
    : null;
  const known = new Set([
    '_id',
    'user_id',
    'offer_id',
    'customer_snapshot',
    'offer_snapshot',
    'order_id',
    'orderId',
    'purchase_date',
    'purchaseDate',
    'order_amount',
    'amount',
    'currency',
    'remarks',
    'note',
    'evidence_refs',
    'notes',
    'status',
    'rejection_reason_type',
    'resolved_at',
    'schema_version',
    'dedupe_key',
    'createdAt',
    'updatedAt',
  ]);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (!known.has(k) && v !== undefined) {
      extra[k] = v instanceof Date ? v.toISOString() : v;
    }
  }
  await pool.query(
    `INSERT INTO "${schema}".mission_orders (
       id,
       user_id, user_id_kind,
       offer_id, offer_id_kind, offer_id_raw,
       customer_snapshot, offer_snapshot,
       order_id, order_id_legacy,
       purchase_date, purchase_date_kind, purchase_date_legacy,
       order_amount, amount, currency, remarks, note,
       evidence_refs, evidence_refs_kind,
       notes, status, rejection_reason_type, resolved_at,
       schema_version, dedupe_key,
       created_at, created_at_kind,
       updated_at, extra
     ) VALUES (
       $1,
       $2, $3,
       $4, $5, $6::jsonb,
       $7::jsonb, $8::jsonb,
       $9, $10,
       $11::timestamptz, $12, $13,
       $14, $15, $16, $17, $18,
       $19::text[], $20,
       $21::jsonb, $22, $23, $24::timestamptz,
       $25, $26,
       $27::timestamptz, $28,
       $29::timestamptz, $30::jsonb
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      userId,
      userId ? 'objectid' : null,
      offerId,
      offerIdKind,
      offerIdRaw,
      doc.customer_snapshot ? JSON.stringify(doc.customer_snapshot) : null,
      doc.offer_snapshot ? JSON.stringify(doc.offer_snapshot) : null,
      typeof doc.order_id === 'string' ? doc.order_id : null,
      typeof doc.orderId === 'string' ? doc.orderId : null,
      purchaseDate,
      purchaseDate ? 'date' : null,
      typeof doc.purchaseDate === 'string' ? doc.purchaseDate : null,
      typeof doc.order_amount === 'number' ? String(doc.order_amount) : null,
      typeof doc.amount === 'string' ? doc.amount : null,
      typeof doc.currency === 'string' ? doc.currency : null,
      typeof doc.remarks === 'string' ? doc.remarks : null,
      typeof doc.note === 'string' ? doc.note : null,
      evidenceRefs,
      evidenceRefs ? 'array' : null,
      Array.isArray(doc.notes) ? JSON.stringify(doc.notes) : null,
      typeof doc.status === 'string' ? doc.status : null,
      typeof doc.rejection_reason_type === 'string'
        ? doc.rejection_reason_type
        : null,
      resolvedAt,
      typeof doc.schema_version === 'number' ? doc.schema_version : null,
      typeof doc.dedupe_key === 'string' ? doc.dedupe_key : null,
      createdAt,
      createdAt ? 'date' : null,
      isoOrNull(doc.updatedAt),
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

let conversionInsertSeq = 0;

export async function insertPgConversion(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  conversionInsertSeq += 1;
  const userIdHexCandidate = doc.user_id ? oidHex(doc.user_id) : null;
  const userIdRawStr =
    userIdHexCandidate && /^[0-9a-f]{24}$/i.test(userIdHexCandidate)
      ? userIdHexCandidate.toLowerCase()
      : null;
  const userIdRaw =
    userIdRawStr === null && doc.user_id !== undefined
      ? JSON.stringify(doc.user_id)
      : null;
  const convIdNum =
    typeof doc.conversion_id === 'number'
      ? doc.conversion_id
      : conversionInsertSeq;
  const convIdKind = typeof doc.conversion_id === 'string' ? 'raw' : null;
  const convIdRaw =
    typeof doc.conversion_id === 'string'
      ? JSON.stringify(doc.conversion_id)
      : null;
  const offerIdNum =
    typeof doc.offer_id === 'number' && Number.isSafeInteger(doc.offer_id)
      ? doc.offer_id
      : null;
  const offerIdRaw =
    offerIdNum === null && doc.offer_id !== undefined
      ? JSON.stringify(doc.offer_id)
      : null;
  await pool.query(
    `INSERT INTO "${schema}".conversions (
       id, conversion_id, conversion_id_kind, conversion_id_raw,
       offer_id, offer_id_raw, offer_name, merchant_id,
       user_id, user_id_kind, user_id_raw,
       adv_sub2, conversion_status, datetime_conversion,
       currency, sale_amount, payout, stored_null_keys
     ) VALUES (
       $1, $2, $3, $4::jsonb,
       $5, $6::jsonb, $7, $8,
       $9, $10, $11::jsonb,
       $12, $13, $14::timestamptz,
       $15, $16, $17, $18::text[]
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      convIdNum,
      convIdKind,
      convIdRaw,
      offerIdNum ?? 0,
      offerIdRaw,
      typeof doc.offer_name === 'string' ? doc.offer_name : '',
      typeof doc.merchant_id === 'number' ? doc.merchant_id : 601,
      userIdRawStr,
      userIdRaw !== null ? 'raw' : null,
      userIdRaw,
      typeof doc.adv_sub2 === 'string' ? doc.adv_sub2 : null,
      typeof doc.conversion_status === 'string' ? doc.conversion_status : null,
      isoOrNull(doc.datetime_conversion),
      typeof doc.currency === 'string' ? doc.currency : 'THB',
      '0',
      '0',
      [],
    ],
  );
}

export async function insertPgTrackingTap(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const validFlows = new Set([
    'involve_create_affiliate',
    'involve_create_affiliate_ai',
    'affiliate_tracking_link',
    'affiliate_tracking_link_backup',
    'involve_xtra_click',
    'involve_manual_click',
    'gototrack_activate',
    'sponsor_go',
  ]);
  const validResults = new Set(['success', 'failure']);
  const validPlatforms = new Set(['ios', 'android', 'web', 'miniapp']);
  const extra: Record<string, unknown> = {};
  let flowCol: string | null = null;
  if (typeof doc.flow === 'string') {
    if (validFlows.has(doc.flow)) flowCol = doc.flow;
    else extra.flow = doc.flow;
  }
  let resultCol: string | null = null;
  if (typeof doc.result === 'string') {
    if (validResults.has(doc.result)) resultCol = doc.result;
    else extra.result = doc.result;
  }
  let platformCol: string | null = null;
  let platformKind: string | null = null;
  let platformRaw: string | null = null;
  if (typeof doc.client_platform === 'string') {
    if (validPlatforms.has(doc.client_platform)) {
      platformCol = doc.client_platform;
    } else {
      platformKind = 'string';
      platformRaw = JSON.stringify(doc.client_platform);
    }
  }
  const versionCol =
    typeof doc.client_version === 'string' ? doc.client_version : null;
  await pool.query(
    `INSERT INTO "${schema}".tracking_taps (
       id, user_id, offer_id, partner, result, occurred_at, flow,
       client_platform, client_platform_kind, client_platform_raw,
       client_version, client_version_kind, extra
     ) VALUES (
       $1, $2, $3::bigint, $4, $5, $6::timestamptz, $7,
       $8, $9, $10::jsonb,
       $11, $12, $13::jsonb
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      doc.user_id ? oidHex(doc.user_id) : null,
      typeof doc.offer_id === 'number' ? String(doc.offer_id) : null,
      typeof doc.partner === 'string' ? doc.partner : null,
      resultCol,
      isoOrNull(doc.occurred_at),
      flowCol,
      platformCol,
      platformKind,
      platformRaw,
      versionCol,
      null,
      Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
    ],
  );
}

export async function insertPgSearchBlacklist(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
  const plain = { ...doc, _id: id };
  await pool.query(
    `INSERT INTO "${schema}".search_blacklists (
       id, term, created_at, updated_at, doc
     ) VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5::json)`,
    [
      id,
      typeof doc.term === 'string' ? doc.term : null,
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
      JSON.stringify(plain),
    ],
  );
}

export async function insertPgSearchBoostRule(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
  const offerId =
    doc.offer_id instanceof Types.ObjectId
      ? doc.offer_id.toHexString()
      : typeof doc.offer_id === 'string'
        ? doc.offer_id
        : '';
  const keywords = Array.isArray(doc.keywords)
    ? (doc.keywords as string[])
    : [];
  const weight = typeof doc.weight === 'number' ? String(doc.weight) : null;
  const boostWeight =
    typeof doc.boost_weight === 'number'
      ? String(doc.boost_weight)
      : typeof doc.weight === 'number'
        ? String(doc.weight)
        : '0';
  await pool.query(
    `INSERT INTO "${schema}".search_boost_rules (
       id, offer_id, treatment, keywords, weight, boost_weight, reason, is_active
     ) VALUES ($1, $2, $3, $4::text[], $5::numeric, $6::numeric, $7, $8)`,
    [
      id,
      offerId,
      typeof doc.treatment === 'string' ? doc.treatment : 'boost',
      keywords,
      weight,
      boostWeight,
      typeof doc.reason === 'string' ? doc.reason : null,
      typeof doc.is_active === 'boolean' ? doc.is_active : true,
    ],
  );
}

export async function bootPgOfferApp(options: {
  modules: Type[];
  guards?: Type[];
  user?: Record<string, unknown>;
  env?: Record<string, string | undefined>;
  schema?: string;
}): Promise<{
  server: TestPostgres;
  pool: Pool;
  app: INestApplication;
  close: () => Promise<void>;
}> {
  const schema = options.schema ?? 'public';
  const { server, pool, postgresUrl } = await bootPgOfferSchema(schema);
  const savedEnv = new Map<string, string | undefined>();
  const setEnv = (k: string, v: string | undefined) => {
    savedEnv.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  };
  setEnv('DATA_STORE', 'postgres');
  setEnv('POSTGRES_SCHEMA', schema);
  setEnv('POSTGRES_URL', postgresUrl);
  for (const [k, v] of Object.entries(options.env ?? {})) {
    setEnv(k, v);
  }

  const builder = Test.createTestingModule({
    imports: [FakeConnectionModule, ...options.modules],
  }).overrideProvider(POSTGRES_POOL);
  const modBuilder = builder.useValue(pool);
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
  const moduleRef = await modBuilder.compile();
  const app = moduleRef.createNestApplication({ logger: false, rawBody: true });
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();

  return {
    server,
    pool,
    app,
    close: async () => {
      await app.close();
      await moduleRef.close();
      await server.stop();
      for (const [k, v] of savedEnv) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
  };
}
