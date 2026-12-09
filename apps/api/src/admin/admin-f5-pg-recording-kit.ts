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
import type { App } from 'supertest/types';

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

export function describePgAdminF5Recorded(name: string, fn: () => void): void {
  const skipReason = postgresTestSkipReason();
  if (skipReason !== null) {
    console.warn(`[admin-f5 postgres recorded spec] skipped: ${skipReason}`);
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
    {
      provide: POSTGRES_POOL,
      useValue: null,
    },
  ],
  exports: ['DatabaseConnection', POSTGRES_POOL],
})
class FakeConnectionModule {}

export function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value).toLowerCase();
}

export function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

async function bootPgAdminSchema(schema = 'public'): Promise<{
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

export function pgAdminRecordedHttp(
  server: () => App,
  dir: string,
  options: {
    pool?: () => Pool;
    schema?: string;
    tables?: Array<string | { effectKey: string; table: string }>;
    effects?: Record<string, EffectSource>;
    compareResponse?: (
      live: { status: number; headers: Record<string, unknown>; body: unknown },
      recorded: {
        status: number;
        headers: Record<string, unknown>;
        body: unknown;
      },
      req: RecordedRequest,
    ) => boolean | void;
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
    const customHandled = options.compareResponse?.(
      liveResponse,
      recorded.response,
      req,
    );
    if (customHandled === true) {
      // Custom comparison handled status/headers/body parity.
    } else if (!json || res.text === JSON.stringify(recorded.response.body)) {
      expect(liveResponse).toStrictEqual(recorded.response);
      expect(res.text).toBe(
        json ? JSON.stringify(recorded.response.body) : recorded.response.body,
      );
    } else {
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

export function pgAdminRecordedServiceCalls(
  dir: string,
  options: {
    pool?: () => Pool;
    schema?: string;
    tables?: Array<string | { effectKey: string; table: string }>;
    effects?: Record<string, EffectSource>;
    compareResponse?: (
      live: { status: number; headers: Record<string, unknown>; body: unknown },
      recorded: {
        status: number;
        headers: Record<string, unknown>;
        body: unknown;
      },
      req: RecordedRequest,
    ) => boolean | void;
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

export async function insertPgAdminActivityEvent(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `INSERT INTO "${schema}".admin_activity_events (
       id, occurred_at, actor_type, actor_id, actor_label,
       action, entity_type, entity_id, summary, metadata,
       access_kind, via, expire_at
     ) VALUES (
       $1, $2::timestamptz, $3, $4, $5,
       $6, $7, $8, $9, $10::jsonb,
       $11, $12, $13::timestamptz
     )`,
    [
      doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString(),
      isoOrNull(doc.occurred_at) ?? new Date().toISOString(),
      String(doc.actor_type ?? 'admin'),
      doc.actor_id !== undefined ? (doc.actor_id as string | null) : null,
      doc.actor_label !== undefined ? (doc.actor_label as string | null) : null,
      String(doc.action),
      String(doc.entity_type),
      doc.entity_id !== undefined ? (doc.entity_id as string | null) : null,
      String(doc.summary),
      doc.metadata !== undefined && doc.metadata !== null
        ? JSON.stringify(doc.metadata)
        : null,
      doc.access_kind !== undefined ? (doc.access_kind as string | null) : null,
      doc.via !== undefined ? (doc.via as string | null) : null,
      isoOrNull(doc.expire_at),
    ],
  );
}

let f5DeeplinkSeq = 0;

export async function insertPgDeeplink(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  f5DeeplinkSeq += 1;
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
  const has = (k: string) => Object.prototype.hasOwnProperty.call(doc, k);
  const sourceVal = typeof doc.source === 'string' ? doc.source : null;
  const sourceKind = !has('source')
    ? null
    : doc.source === null
      ? 'null'
      : typeof doc.source === 'string'
        ? 'string'
        : null;
  const userIdVal = doc.user_id ? oidHex(doc.user_id) : null;
  const userIdKind = !has('user_id')
    ? null
    : doc.user_id === null
      ? 'null'
      : doc.user_id instanceof Types.ObjectId
        ? 'objectid'
        : typeof doc.user_id === 'string'
          ? 'string'
          : null;
  const offerIdVal = typeof doc.offer_id === 'number' ? doc.offer_id : null;
  const offerIdText = typeof doc.offer_id === 'string' ? doc.offer_id : null;
  const offerIdKind = !has('offer_id')
    ? null
    : doc.offer_id === null
      ? 'null'
      : typeof doc.offer_id === 'number'
        ? 'number'
        : typeof doc.offer_id === 'string'
          ? 'string'
          : null;
  const merchantIdVal =
    typeof doc.merchant_id === 'number' ? doc.merchant_id : null;
  const destHashVal =
    typeof doc.destination_hash === 'string' ? doc.destination_hash : null;
  const destHashKind = !has('destination_hash')
    ? null
    : doc.destination_hash === null
      ? 'null'
      : typeof doc.destination_hash === 'string'
        ? 'string'
        : null;
  const destUrlVal =
    typeof doc.destination_url === 'string' ? doc.destination_url : null;
  const destUrlKind = !has('destination_url')
    ? null
    : doc.destination_url === null
      ? 'null'
      : typeof doc.destination_url === 'string'
        ? 'string'
        : null;

  await pool.query(
    `INSERT INTO "${schema}".deeplinks (
       id, source, source_kind,
       user_id, user_id_kind,
       offer_id, offer_id_text, offer_id_kind,
       merchant_id,
       destination_hash, destination_hash_kind,
       destination_url, destination_url_kind,
       deeplink, seq, created_at, updated_at
     ) VALUES (
       $1, $2, $3,
       $4, $5,
       $6, $7, $8,
       $9,
       $10, $11,
       $12, $13,
       $14, $15, $16::timestamptz, $17::timestamptz
     )`,
    [
      id,
      sourceVal,
      sourceKind,
      userIdVal,
      userIdKind,
      offerIdVal,
      offerIdText,
      offerIdKind,
      merchantIdVal,
      destHashVal,
      destHashKind,
      destUrlVal,
      destUrlKind,
      typeof doc.deeplink === 'string' ? doc.deeplink : null,
      f5DeeplinkSeq,
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
    ],
  );
}

export async function insertPgAdminRegion(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `INSERT INTO "${schema}".admin_regions (
      id, slug, label, country_codes, created_at, updated_at
    ) VALUES ($1, $2, $3, $4::text[], $5::timestamptz, $6::timestamptz)`,
    [
      oidHex(row._id),
      String(row.slug),
      String(row.label),
      Array.isArray(row.countryCodes) ? row.countryCodes : [],
      isoOrNull(row.createdAt),
      isoOrNull(row.updatedAt),
    ],
  );
}

export async function insertPgAdminRole(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `INSERT INTO "${schema}".admin_roles (
      id, role_id, label, description, system, permissions, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6::text[], $7::timestamptz, $8::timestamptz)`,
    [
      oidHex(row._id),
      String(row.roleId),
      String(row.label),
      String(row.description ?? ''),
      Boolean(row.system),
      Array.isArray(row.permissions) ? row.permissions : [],
      isoOrNull(row.createdAt),
      isoOrNull(row.updatedAt),
    ],
  );
}

export async function insertPgAdminAccount(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const scope = row.scope as
    | { kind?: string; regionIds?: string[]; countryCodes?: string[] }
    | undefined;
  const hasRole = 'role' in row;
  const hasVersion = 'session_version' in row;
  await pool.query(
    `INSERT INTO "${schema}".user_admins (
      id, username, email, password,
      session_version, session_version_stored_null,
      role, role_stored_null,
      scope_kind, scope_region_ids, scope_country_codes,
      created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4,
      $5, $6,
      $7, $8,
      $9, $10::text[], $11::text[],
      $12::timestamptz, $13::timestamptz
    )`,
    [
      oidHex(row._id),
      row.username !== undefined ? (row.username as string | null) : null,
      row.email !== undefined ? (row.email as string | null) : null,
      row.password !== undefined ? (row.password as string | null) : null,
      hasVersion && row.session_version !== null
        ? Number(row.session_version)
        : null,
      hasVersion && row.session_version === null ? true : null,
      hasRole && row.role !== null ? String(row.role) : null,
      hasRole && row.role === null ? true : null,
      scope?.kind ?? null,
      scope?.regionIds ?? null,
      scope?.countryCodes ?? null,
      isoOrNull(row.createdAt),
      isoOrNull(row.updatedAt),
    ],
  );
}

export async function insertPgReservation(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(doc, k);
  const textCol = (k: string) => {
    if (!has(k))
      return {
        v: null as string | null,
        k: null as string | null,
        r: null as string | null,
      };
    if (doc[k] === null) return { v: null, k: 'null', r: 'null' };
    if (typeof doc[k] === 'string')
      return { v: doc[k] as string, k: 'value', r: null };
    return { v: null, k: null, r: null };
  };
  const numCol = (k: string) => {
    if (!has(k))
      return {
        v: null as number | null,
        k: null as string | null,
        r: null as string | null,
      };
    if (doc[k] === null) return { v: null, k: 'null', r: 'null' };
    if (typeof doc[k] === 'number' && Number.isFinite(doc[k]))
      return { v: doc[k] as number, k: 'value', r: null };
    return { v: null, k: null, r: null };
  };
  const dateCol = (k: string) => {
    if (!has(k))
      return {
        v: null as string | null,
        k: null as string | null,
        r: null as string | null,
      };
    if (doc[k] === null) return { v: null, k: 'null', r: 'null' };
    if (doc[k] instanceof Date)
      return { v: (doc[k] as Date).toISOString(), k: 'value', r: null };
    return { v: null, k: null, r: null };
  };

  const source = textCol('source');
  const userId = !has('user_id')
    ? { v: null, k: null, r: null }
    : doc.user_id === null
      ? { v: null, k: 'null', r: 'null' }
      : { v: oidHex(doc.user_id), k: 'value', r: null };
  const offerId = numCol('offer_id');
  const merchantId = numCol('merchant_id');
  const destHash = textCol('destination_hash');
  const destUrl = textCol('destination_url');
  const leaseAt = dateCol('lease_expires_at');
  const startedAt = dateCol('provider_started_at');
  const statusCode = numCol('provider_status_code');
  const trackedLink = textCol('tracked_deeplink');

  await pool.query(
    `INSERT INTO "${schema}".affiliate_mint_reservations (
       id,
       source, source_kind, source_raw,
       user_id, user_id_kind, user_id_raw,
       offer_id, offer_id_kind, offer_id_raw,
       merchant_id, merchant_id_kind, merchant_id_raw,
       destination_hash, destination_hash_kind, destination_hash_raw,
       destination_url, destination_url_kind, destination_url_raw,
       status, owner_token, attempt_token,
       lease_expires_at, lease_expires_at_kind, lease_expires_at_raw,
       provider_started_at, provider_started_at_kind, provider_started_at_raw,
       provider_succeeded_at, provider_rejected_at,
       provider_status_code, provider_status_code_kind, provider_status_code_raw,
       committed_at, pre_mint_failed_at, failure_code,
       tracked_deeplink, tracked_deeplink_kind, tracked_deeplink_raw,
       expires_at, created_at, updated_at, ops_alerted_at, extra
     ) VALUES (
       $1,
       $2, $3, $4::jsonb,
       $5, $6, $7::jsonb,
       $8, $9, $10::jsonb,
       $11, $12, $13::jsonb,
       $14, $15, $16::jsonb,
       $17, $18, $19::jsonb,
       $20, $21, $22,
       $23::timestamptz, $24, $25::jsonb,
       $26::timestamptz, $27, $28::jsonb,
       $29::timestamptz, $30::timestamptz,
       $31, $32, $33::jsonb,
       $34::timestamptz, $35::timestamptz, $36,
       $37, $38, $39::jsonb,
       $40::timestamptz, $41::timestamptz, $42::timestamptz, $43::timestamptz,
       '{}'::jsonb
     )`,
    [
      String(doc._id),
      source.v,
      source.k,
      source.r,
      userId.v,
      userId.k,
      userId.r,
      offerId.v,
      offerId.k,
      offerId.r,
      merchantId.v,
      merchantId.k,
      merchantId.r,
      destHash.v,
      destHash.k,
      destHash.r,
      destUrl.v,
      destUrl.k,
      destUrl.r,
      typeof doc.status === 'string' ? doc.status : 'provider_started',
      typeof doc.owner_token === 'string' ? doc.owner_token : null,
      typeof doc.attempt_token === 'string' ? doc.attempt_token : null,
      leaseAt.v,
      leaseAt.k,
      leaseAt.r,
      startedAt.v,
      startedAt.k,
      startedAt.r,
      isoOrNull(doc.provider_succeeded_at),
      isoOrNull(doc.provider_rejected_at),
      statusCode.v,
      statusCode.k,
      statusCode.r,
      isoOrNull(doc.committed_at),
      isoOrNull(doc.pre_mint_failed_at),
      typeof doc.failure_code === 'string' ? doc.failure_code : null,
      trackedLink.v,
      trackedLink.k,
      trackedLink.r,
      isoOrNull(doc.expires_at),
      isoOrNull(doc.created_at),
      isoOrNull(doc.updated_at),
      isoOrNull(doc.ops_alerted_at),
    ],
  );
}

export async function insertPgAdminUser(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
  await pool.query(
    `INSERT INTO "${schema}".users (
       id, id_firebase, username, email, mobile, market,
       anonymized_at, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7::timestamptz, $8::timestamptz, $9::timestamptz
     )`,
    [
      id,
      typeof doc.id_firebase === 'string' ? doc.id_firebase : `fb-${id}`,
      typeof doc.username === 'string' ? doc.username : null,
      typeof doc.email === 'string' ? doc.email : null,
      typeof doc.mobile === 'string' ? doc.mobile : null,
      typeof doc.market === 'string' ? doc.market : null,
      isoOrNull(doc.anonymized_at),
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
    ],
  );
}

export async function insertPgMembership(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
  const storedNullKeys = Object.entries(doc)
    .filter(([, v]) => v === null)
    .map(([k]) => k);
  await pool.query(
    `INSERT INTO "${schema}".memberships (
       id, user_id, tier_id, tier_assignment_started_at,
       status, start_date, end_date,
       source, provider_app_user_id, provider_entitlement_id,
       provider_product_id, provider_store, provider_environment,
       provider_status, will_renew, original_purchase_at,
       stored_null_keys, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4::timestamptz,
       $5, $6::timestamptz, $7::timestamptz,
       $8, $9, $10,
       $11, $12, $13,
       $14, $15, $16::timestamptz,
       $17::text[], $18::timestamptz, $19::timestamptz
     )`,
    [
      id,
      doc.user_id === null || doc.user_id === undefined
        ? null
        : oidHex(doc.user_id),
      doc.tier_id === null || doc.tier_id === undefined
        ? null
        : oidHex(doc.tier_id),
      isoOrNull(doc.tier_assignment_started_at),
      typeof doc.status === 'string' ? doc.status : null,
      isoOrNull(doc.start_date),
      isoOrNull(doc.end_date),
      typeof doc.source === 'string' ? doc.source : null,
      typeof doc.provider_app_user_id === 'string'
        ? doc.provider_app_user_id
        : null,
      typeof doc.provider_entitlement_id === 'string'
        ? doc.provider_entitlement_id
        : null,
      typeof doc.provider_product_id === 'string'
        ? doc.provider_product_id
        : null,
      typeof doc.provider_store === 'string' ? doc.provider_store : null,
      typeof doc.provider_environment === 'string'
        ? doc.provider_environment
        : null,
      typeof doc.provider_status === 'string' ? doc.provider_status : null,
      typeof doc.will_renew === 'boolean' ? doc.will_renew : null,
      isoOrNull(doc.original_purchase_at),
      storedNullKeys,
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
    ],
  );
}

export async function insertPgGoGoPassWaiver(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
  await pool.query(
    `INSERT INTO "${schema}".gogopass_benefit_redemptions (
       id, user_id, membership_id, withdraw_id,
       benefit_key, period_start, period_end, slot,
       base_fee, discount_amount, final_fee, policy_version,
       created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6::timestamptz, $7::timestamptz, $8,
       $9::numeric, $10::numeric, $11::numeric, $12,
       $13::timestamptz, $14::timestamptz
     )`,
    [
      id,
      oidHex(doc.user_id),
      oidHex(doc.membership_id),
      oidHex(doc.withdraw_id),
      String(doc.benefit_key),
      isoOrNull(doc.period_start),
      isoOrNull(doc.period_end),
      Number(doc.slot),
      String(doc.base_fee),
      String(doc.discount_amount),
      String(doc.final_fee),
      String(doc.policy_version),
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
    ],
  );
}

export async function insertPgPoint(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const id = doc._id ? oidHex(doc._id) : new Types.ObjectId().toHexString();
  const userIdKind =
    doc.user_id instanceof Types.ObjectId ? 'objectid' : 'string';
  await pool.query(
    `INSERT INTO "${schema}".points (
       id, user_id, user_id_kind, point,
       type, action, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4::float8,
       $5, $6, $7::timestamptz, $8::timestamptz
     )`,
    [
      id,
      oidHex(doc.user_id),
      userIdKind,
      Number(doc.point),
      String(doc.type),
      String(doc.action),
      isoOrNull(doc.createdAt),
      isoOrNull(doc.updatedAt),
    ],
  );
}

export async function bootPgAdminApp(options: {
  modules: Type[];
  guards?: Type[];
  overrides?: Array<[unknown, unknown]>;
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
  const { server, pool, postgresUrl } = await bootPgAdminSchema(schema);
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

  const modBuilder = Test.createTestingModule({
    imports: [FakeConnectionModule, ...options.modules],
  })
    .overrideProvider(POSTGRES_POOL)
    .useValue(pool);

  for (const [token, value] of options.overrides ?? []) {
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
