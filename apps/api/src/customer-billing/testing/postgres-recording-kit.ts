import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Global, Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';

import { everyLogLine } from './recording-kit';

function pgRecordedSkipReason(): string | null {
  const skipReason = postgresTestSkipReason();
  if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
    throw new Error(skipReason);
  }
  return skipReason;
}

export function describePgRecorded(
  name: string,
  fn: () => void,
  label = 'customer-billing postgres recorded spec',
): void {
  const skipReason = pgRecordedSkipReason();
  if (skipReason !== null) {
    console.warn(`[${label}] skipped: ${skipReason}`);
    describe.skip(name, fn);
    return;
  }
  describe(name, fn);
}

/**
 * Satisfies `@InjectConnection()` / `MongooseModule.forFeature(...)` tokens
 * when booting real Nest modules under `DATA_STORE=postgres` without MongoDB.
 */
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
export class FakeConnectionModule {}

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

export function loadRecordedJson<T = Record<string, unknown>>(
  recordingsDir: string,
  name: string,
): T {
  const filePath = path.join(recordingsDir, `${name}.json`);
  return JSON.parse(readFileSync(filePath, 'utf8')) as T;
}

export async function bootPgSchema(schema: string): Promise<{
  server: TestPostgres;
  pool: Pool;
  postgresUrl: string;
}> {
  const server = await startTestPostgres();
  const pool = server.newPool(4);
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  await applyAllMigrations(pool, schema);
  const rawUrl =
    (pool as unknown as { options?: { connectionString?: string } }).options
      ?.connectionString ?? 'postgresql://localhost:5432/postgres';
  const parsed = new URL(rawUrl);
  parsed.search = '?sslmode=require';
  const postgresUrl = parsed.toString();
  return { server, pool, postgresUrl };
}

export async function truncateBillingTables(
  pool: Pool,
  schema: string,
): Promise<void> {
  await pool.query(
    `TRUNCATE
       "${schema}".user_mycashback_links,
       "${schema}".users,
       "${schema}".membership_tiers,
       "${schema}".memberships,
       "${schema}".gogopass_enrollment_permits,
       "${schema}".revenuecat_webhook_inbox,
       "${schema}".gogopass_billing_events,
       "${schema}".quests`,
  );
}

export async function insertPgUser(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = row._id ? oidHex(row._id) : new Types.ObjectId().toHexString();
  await pool.query(
    `INSERT INTO "${schema}".users (
       id, id_firebase, email, revenuecat_app_user_id,
       disabled, deletion_requested_at, anonymized_at, membership_tier
     ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8)`,
    [
      id,
      row.id_firebase ?? `fb-${id}`,
      row.email ?? null,
      row.revenuecat_app_user_id ?? null,
      row.disabled ?? null,
      isoOrNull(row.deletion_requested_at),
      isoOrNull(row.anonymized_at),
      row.membership_tier ?? null,
    ],
  );
}

export async function insertPgTier(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = row._id ? oidHex(row._id) : new Types.ObjectId().toHexString();
  await pool.query(
    `INSERT INTO "${schema}".membership_tiers (id, name, is_active, extra)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [
      id,
      row.name ?? null,
      row.is_active ?? null,
      row.code ? JSON.stringify({ code: row.code }) : null,
    ],
  );
}

export async function insertPgQuest(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = row._id ? oidHex(row._id) : new Types.ObjectId().toHexString();
  const provisional = row.provisional_scoring as { state?: string } | undefined;
  await pool.query(
    `INSERT INTO "${schema}".quests (
       id, name, publication_status, status, end_date, reward_model,
       provisional_scoring_state, tasks
     ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6, $7, $8::jsonb)`,
    [
      id,
      row.title ?? row.name ?? null,
      row.publication_status ?? null,
      row.status ?? null,
      isoOrNull(row.end_date),
      row.reward_model ?? null,
      provisional?.state ?? null,
      row.tasks === undefined ? null : JSON.stringify(row.tasks),
    ],
  );
}

export async function insertPgMembership(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = row._id ? oidHex(row._id) : new Types.ObjectId().toHexString();
  const periods = Array.isArray(row.provider_entitlement_periods)
    ? JSON.stringify(
        row.provider_entitlement_periods.map((p: Record<string, unknown>) => ({
          ...p,
          start_date: isoOrNull(p.start_date),
          end_date: isoOrNull(p.end_date),
          tier_id: oidHex(p.tier_id),
        })),
      )
    : null;
  await pool.query(
    `INSERT INTO "${schema}".memberships (
       id, user_id, tier_id, tier_assignment_started_at, status,
       start_date, end_date, cancelled_at, cancellation_reason, source,
       provider_app_user_id, provider_entitlement_id, provider_product_id,
       provider_store, provider_management_url, provider_environment,
       provider_status, will_renew, original_purchase_at, last_verified_at,
       provider_observed_at, benefits_terminated_at,
       provider_entitlement_periods, provider_snapshot_sha256
     ) VALUES (
       $1, $2, $3, $4::timestamptz, $5,
       $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10,
       $11, $12, $13,
       $14, $15, $16,
       $17, $18, $19::timestamptz, $20::timestamptz,
       $21::timestamptz, $22::timestamptz,
       $23::jsonb, $24
     )`,
    [
      id,
      row.user_id ? oidHex(row.user_id) : null,
      row.tier_id ? oidHex(row.tier_id) : null,
      isoOrNull(row.tier_assignment_started_at),
      row.status ?? null,
      isoOrNull(row.start_date),
      isoOrNull(row.end_date),
      isoOrNull(row.cancelled_at),
      row.cancellation_reason ?? null,
      row.source ?? null,
      typeof row.provider_app_user_id === 'string'
        ? row.provider_app_user_id
        : null,
      row.provider_entitlement_id ?? null,
      row.provider_product_id ?? null,
      row.provider_store ?? null,
      row.provider_management_url ?? null,
      row.provider_environment ?? null,
      row.provider_status ?? null,
      row.will_renew ?? null,
      isoOrNull(row.original_purchase_at),
      isoOrNull(row.last_verified_at),
      isoOrNull(row.provider_observed_at),
      isoOrNull(row.benefits_terminated_at),
      periods,
      row.provider_snapshot_sha256 ?? null,
    ],
  );
}

export async function insertPgPermit(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = row._id ? oidHex(row._id) : new Types.ObjectId().toHexString();
  const hasNullInactive =
    Object.prototype.hasOwnProperty.call(row, 'last_provider_inactive_at') &&
    row.last_provider_inactive_at === null;
  const hasUserId = row.user_id !== undefined && row.user_id !== null;
  const history =
    row.reconciliation_history === undefined
      ? null
      : JSON.stringify(row.reconciliation_history);
  await pool.query(
    `INSERT INTO "${schema}".gogopass_enrollment_permits (
       id, slot, status, user_id, user_id_kind, app_user_id,
       reserved_until, reservation_attempt_id, activated_at,
       purchase_started_at, provider_inactive_observations,
       last_provider_inactive_at, last_provider_inactive_at_is_null,
       last_provider_status, reconciliation_history
     ) VALUES (
       $1, $2::numeric, $3, $4, $5, $6,
       $7::timestamptz, $8, $9::timestamptz,
       $10::timestamptz, $11::numeric,
       $12::timestamptz, $13,
       $14, $15::jsonb
     )`,
    [
      id,
      row.slot === undefined || row.slot === null ? null : String(row.slot),
      row.status ?? null,
      hasUserId ? oidHex(row.user_id) : null,
      hasUserId ? 'objectid' : null,
      typeof row.app_user_id === 'string' ? row.app_user_id : null,
      isoOrNull(row.reserved_until),
      row.reservation_attempt_id ?? null,
      isoOrNull(row.activated_at),
      isoOrNull(row.purchase_started_at),
      row.provider_inactive_observations === undefined ||
      row.provider_inactive_observations === null
        ? null
        : String(row.provider_inactive_observations),
      isoOrNull(row.last_provider_inactive_at),
      hasNullInactive ? true : null,
      row.last_provider_status ?? null,
      history,
    ],
  );
}

export async function insertPgInbox(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = row._id ? oidHex(row._id) : new Types.ObjectId().toHexString();
  await pool.query(
    `INSERT INTO "${schema}".revenuecat_webhook_inbox (
       id, event_id, event_type, body_sha256, status,
       processing_lease_id, processing_started_at, processing_expires_at,
       processed_at, failure_code, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7::timestamptz, $8::timestamptz,
       $9::timestamptz, $10, $11::timestamptz, $12::timestamptz
     )`,
    [
      id,
      row.event_id ?? null,
      row.event_type ?? null,
      row.body_sha256 ?? null,
      row.status ?? null,
      row.processing_lease_id ?? null,
      isoOrNull(row.processing_started_at),
      isoOrNull(row.processing_expires_at),
      isoOrNull(row.processed_at),
      row.failure_code ?? null,
      isoOrNull(row.createdAt) ?? new Date().toISOString(),
      isoOrNull(row.updatedAt) ?? new Date().toISOString(),
    ],
  );
}

export async function insertPgLedger(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const id = row._id ? oidHex(row._id) : new Types.ObjectId().toHexString();
  const hasNullEnv =
    Object.prototype.hasOwnProperty.call(row, 'environment') &&
    row.environment === null
      ? true
      : null;
  const hasNullPrice =
    Object.prototype.hasOwnProperty.call(row, 'price_minor') &&
    row.price_minor === null
      ? true
      : null;
  const hasNullPurchased =
    Object.prototype.hasOwnProperty.call(row, 'purchased_at') &&
    row.purchased_at === null
      ? true
      : null;
  const hasNullUser =
    Object.prototype.hasOwnProperty.call(row, 'user_id') && row.user_id === null
      ? true
      : null;
  await pool.query(
    `INSERT INTO "${schema}".gogopass_billing_events (
       id, provider, verification, event_id, provider_event_type, event_type,
       store, store_transaction_id, original_transaction_id, product_id,
       new_product_id, period_type, environment, environment_is_null,
       price_minor, price_minor_is_null, currency, reason, is_family_share,
       purchased_at, purchased_at_is_null, expires_at, observed_at,
       received_at, app_user_id, user_id, user_id_is_null, created_at, version
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10,
       $11, $12, $13, $14,
       $15::numeric, $16, $17, $18, $19,
       $20::timestamptz, $21, $22::timestamptz, $23::timestamptz,
       $24::timestamptz, $25, $26, $27, $28::timestamptz, $29::int
     )`,
    [
      id,
      row.provider ?? 'revenuecat',
      row.verification ?? 'reported',
      row.event_id ?? null,
      row.provider_event_type ?? null,
      row.event_type ?? null,
      row.store ?? null,
      row.store_transaction_id ?? null,
      row.original_transaction_id ?? null,
      row.product_id ?? null,
      row.new_product_id ?? null,
      row.period_type ?? null,
      row.environment ?? null,
      hasNullEnv,
      row.price_minor === undefined || row.price_minor === null
        ? null
        : String(row.price_minor),
      hasNullPrice,
      row.currency ?? null,
      row.reason ?? null,
      row.is_family_share ?? null,
      isoOrNull(row.purchased_at),
      hasNullPurchased,
      isoOrNull(row.expires_at),
      isoOrNull(row.observed_at),
      isoOrNull(row.received_at),
      row.app_user_id ?? null,
      row.user_id ? oidHex(row.user_id) : null,
      hasNullUser,
      isoOrNull(row.createdAt) ?? new Date().toISOString(),
      typeof row.__v === 'number' ? row.__v : 0,
    ],
  );
}

/**
 * Temporarily makes `tableName` fail on reads/writes by renaming it aside and
 * substituting a broken view (1/0). Restores the original table in `finally`.
 */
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
      if (c.data_type === 'numeric' || c.data_type === 'integer')
        return `(1 / 0)::numeric AS ${c.column_name}`;
      if (c.data_type === 'jsonb') return `'{}'::jsonb AS ${c.column_name}`;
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

/**
 * Temporarily hides `indexName` by renaming it aside, then restores it in `finally`.
 */
export async function withRenamedPgIndex<T>(
  pool: Pool,
  schema: string,
  indexName: string,
  fn: () => Promise<T>,
): Promise<T> {
  const backup = `${indexName}__bak`;
  await pool.query(
    `ALTER INDEX "${schema}"."${indexName}" RENAME TO "${backup}"`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(
      `ALTER INDEX "${schema}"."${backup}" RENAME TO "${indexName}"`,
    );
  }
}

export async function withRenamedPgTable<T>(
  pool: Pool,
  schema: string,
  tableName: string,
  fn: () => Promise<T>,
): Promise<T> {
  const backup = `${tableName}__bak`;
  await pool.query(
    `ALTER TABLE "${schema}"."${tableName}" RENAME TO "${backup}"`,
  );
  try {
    return await fn();
  } finally {
    await pool.query(
      `ALTER TABLE "${schema}"."${backup}" RENAME TO "${tableName}"`,
    );
  }
}

export async function withReplacedPgIndex<T>(
  pool: Pool,
  schema: string,
  indexName: string,
  createLookalikeSql: string,
  fn: () => Promise<T>,
): Promise<T> {
  const defRes = await pool.query<{ indexdef: string }>(
    `SELECT pg_get_indexdef(c.oid) AS indexdef
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relname = $2`,
    [schema, indexName],
  );
  const originalDef = defRes.rows[0]?.indexdef;
  if (!originalDef) {
    throw new Error(`Missing index ${schema}.${indexName}`);
  }
  await pool.query(`DROP INDEX "${schema}"."${indexName}"`);
  await pool.query(createLookalikeSql);
  try {
    return await fn();
  } finally {
    await pool.query(`DROP INDEX IF EXISTS "${schema}"."${indexName}"`);
    await pool.query(originalDef);
  }
}

/**
 * Temporarily rejects INSERT/UPDATE on `tableName` (optionally filtered by a
 * `WHEN (...)` SQL predicate on `NEW`) using a BEFORE trigger.
 */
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
): Array<{ op: 'inserted' | 'updated' | 'deleted'; id: string }> {
  const ops: Array<{ op: 'inserted' | 'updated' | 'deleted'; id: string }> = [];
  for (const [id, row] of after.entries()) {
    const prev = before.get(id);
    if (!prev) {
      ops.push({ op: 'inserted', id });
    } else if (JSON.stringify(prev) !== JSON.stringify(row)) {
      ops.push({ op: 'updated', id });
    }
  }
  for (const id of before.keys()) {
    if (!after.has(id)) {
      ops.push({ op: 'deleted', id });
    }
  }
  return ops;
}

export function pgRecordedHttp(
  server: () => Parameters<typeof request>[0],
  dir: string,
  options: {
    pool: () => Pool;
    schema: string;
    tables?: Array<string | { effectKey: string; table: string }>;
    effects?: Record<string, EffectSource>;
  },
) {
  const rawTables = options.tables ?? [
    'users',
    'memberships',
    'gogopass_enrollment_permits',
    'revenuecat_webhook_inbox',
    'gogopass_billing_events',
  ];
  const tables = rawTables.map((entry) =>
    typeof entry === 'string' ? { effectKey: entry, table: entry } : entry,
  );
  const logsSource = everyLogLine(() => options.schema);
  const extraSources = Object.entries(options.effects ?? {});
  const replayed = new Set<string>();

  const replay = async (name: string, req: RecordedRequest): Promise<void> => {
    replayed.add(`${name}.json`);
    await logsSource.begin();
    for (const [, source] of extraSources) await source.begin();

    const pool = options.pool();
    const beforeTables = new Map<
      string,
      Map<string, Record<string, unknown>> | null
    >();
    for (const { table } of tables) {
      beforeTables.set(
        table,
        await snapshotPgTable(pool, options.schema, table),
      );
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
    const liveLogs = JSON.parse(JSON.stringify(await logsSource.end()));
    const liveExtras: Record<string, unknown> = {};
    for (const [key, source] of extraSources) {
      liveExtras[key] = JSON.parse(JSON.stringify(await source.end()));
    }

    const file = path.join(dir, `${name}.json`);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as HttpRecording;

    if (liveResponse.status === 500 && recorded.response.status !== 500) {
      console.error(`[pgRecordedHttp ${name}] unexpected 500 logs:`, liveLogs);
    }
    expect(req).toStrictEqual(recorded.request);
    expect(liveResponse).toStrictEqual(recorded.response);
    expect(res.text).toBe(
      json ? JSON.stringify(recorded.response.body) : recorded.response.body,
    );

    const recEffects = recorded.effects ?? {};
    if ('logs' in recEffects) {
      const normalizeLogs = (entries: unknown[]) =>
        entries.map((entry) => {
          if (!Array.isArray(entry) || typeof entry[1] !== 'string')
            return entry;
          if (
            recorded.response.status === 500 &&
            liveResponse.status === 500 &&
            entry[1].includes(' → 500: ')
          ) {
            return [
              entry[0],
              `${entry[1].split(' → 500: ')[0]} → 500`,
              'Error',
            ];
          }
          if (
            entry[1].startsWith('GoGoPass billing ledger write failed for ')
          ) {
            return [entry[0], entry[1].replace(/: .+$/, ': <StoreError>')];
          }
          return entry;
        });
      expect(normalizeLogs(liveLogs as unknown[])).toStrictEqual(
        normalizeLogs(recEffects.logs as unknown[]),
      );
    }
    for (const [key] of extraSources) {
      if (key in recEffects) {
        expect(liveExtras[key]).toStrictEqual(recEffects[key]);
      }
    }
    for (const { effectKey, table } of tables) {
      if (!(effectKey in recEffects)) continue;
      const beforeMap = beforeTables.get(table);
      const afterMap = await snapshotPgTable(pool, options.schema, table);
      if (!beforeMap || !afterMap) continue;
      const pgOps = diffPgTableOps(beforeMap, afterMap).map((o) => o.op);
      const recOps = (
        recEffects[effectKey] as Array<{
          op: 'inserted' | 'updated' | 'deleted';
        }>
      ).map((o) => o.op);
      expect(pgOps).toStrictEqual(recOps);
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

export function pgRecordedServiceCalls(
  dir: string,
  options: {
    pool: () => Pool;
    schema: string;
    ledgerTable?: string;
    effects?: Record<string, EffectSource>;
  },
) {
  const ledgerTable = options.ledgerTable ?? 'gogopass_billing_events';
  const logsSource = everyLogLine(() => options.schema);
  const extraSources = Object.entries(options.effects ?? {});
  const replayed = new Set<string>();

  const replay = async (
    name: string,
    input: unknown,
    call: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ): Promise<void> => {
    replayed.add(`${name}.json`);
    if (prepare) await prepare();

    await logsSource.begin();
    for (const [, source] of extraSources) await source.begin();

    const pool = options.pool();
    let tableAvailable = true;
    let beforeLedger = new Map<string, Record<string, unknown>>();
    try {
      beforeLedger = await snapshotPgTable(pool, options.schema, ledgerTable);
    } catch {
      tableAvailable = false;
    }

    const output = await call();

    const liveLogs = JSON.parse(JSON.stringify(await logsSource.end()));
    const liveExtras: Record<string, unknown> = {};
    for (const [key, source] of extraSources) {
      liveExtras[key] = JSON.parse(JSON.stringify(await source.end()));
    }

    let pgLedgerOps: Array<{ op: 'inserted' | 'updated' | 'deleted' }> = [];
    if (tableAvailable) {
      try {
        const afterLedger = await snapshotPgTable(
          pool,
          options.schema,
          ledgerTable,
        );
        pgLedgerOps = diffPgTableOps(beforeLedger, afterLedger).map((o) => ({
          op: o.op,
        }));
      } catch {
        pgLedgerOps = [];
      }
    }

    const file = path.join(dir, `${name}.json`);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as ServiceRecording;

    const encodedCall = JSON.parse(JSON.stringify(input));
    const encodedOutput = JSON.parse(
      JSON.stringify(output === undefined ? { $undefined: true } : output),
    );
    expect(encodedCall).toStrictEqual(recorded.call);
    // On synthetic store failures (`threw`), the error message is driver-specific.
    if (
      recorded.output &&
      typeof recorded.output === 'object' &&
      'threw' in recorded.output
    ) {
      expect(encodedOutput).toHaveProperty('threw');
    } else {
      expect(encodedOutput).toStrictEqual(recorded.output);
    }

    const recEffects = recorded.effects ?? {};
    if ('logs' in recEffects) {
      const normalizeLogs = (entries: unknown[]) =>
        entries.map((entry) => {
          if (!Array.isArray(entry) || typeof entry[1] !== 'string')
            return entry;
          if (
            entry[1].startsWith('GoGoPass billing ledger write failed for ')
          ) {
            return [entry[0], entry[1].replace(/: .+$/, ': <StoreError>')];
          }
          if (
            entry[1].startsWith(
              'GoGoPass billing ledger index readiness check failed',
            )
          ) {
            return [
              entry[0],
              'GoGoPass billing ledger index readiness check failed: <StoreError>',
            ];
          }
          return entry;
        });
      expect(normalizeLogs(liveLogs as unknown[])).toStrictEqual(
        normalizeLogs(recEffects.logs as unknown[]),
      );
    }
    for (const [key] of extraSources) {
      if (key in recEffects) {
        expect(liveExtras[key]).toStrictEqual(recEffects[key]);
      }
    }
    if ('ledgerRows' in recEffects) {
      const recOps = (
        recEffects.ledgerRows as Array<{
          op: 'inserted' | 'updated' | 'deleted';
        }>
      ).map((o) => ({ op: o.op }));
      expect(pgLedgerOps).toStrictEqual(recOps);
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
