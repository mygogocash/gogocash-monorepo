import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeSpendDataErasurePortContract,
  SPEND_COLLECTIONS,
  type SpendCollection,
  type SpendDataErasureContractHarness,
  type SpendRow,
} from './spend-data-erasure.port.contract';
import { PostgresSpendDataErasureAdapter } from './spend-data-erasure.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[spend-data-erasure postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const JOB_COLUMNS = new Set([
  'user_id',
  'mapper',
  'import_hash',
  'status',
  'error_code',
  'parsed_sum_minor',
  'file_sum_minor',
  'row_ok',
  'row_reject',
  'started_at',
  'attempts',
  'finished_at',
  'payload',
  'filename',
  'createdAt',
  'updatedAt',
]);

const TX_COLUMNS = new Set([
  'user_id',
  'wallet_id',
  'category_id',
  'type',
  'amount_minor',
  'occurred_on',
  'note',
  'merchant',
  'external_ref',
  'tags',
  'source',
  'import_id',
  'fingerprint',
  'createdAt',
  'updatedAt',
]);

const WALLET_COLUMNS = new Set([
  'user_id',
  'name',
  'kind',
  'currency',
  'source',
  'import_id',
  'createdAt',
  'updatedAt',
]);

const CATEGORY_COLUMNS = new Set([
  'user_id',
  'name',
  'type',
  'source',
  'emoji',
  'hue',
  'createdAt',
  'updatedAt',
]);

const CONNECTION_COLUMNS = new Set([
  'user_id',
  'saltedge_customer_id',
  'connection_id',
  'provider_code',
  'status',
  'createdAt',
  'updatedAt',
]);

function extractUserId(value: unknown): { hex: string | null; kind: string } {
  if (value instanceof Types.ObjectId) {
    return { hex: value.toHexString().toLowerCase(), kind: 'objectid' };
  }
  if (typeof value === 'string') {
    return { hex: value, kind: 'string' };
  }
  return { hex: null, kind: 'raw' };
}

function buildMeta(
  row: SpendRow,
  known: ReadonlySet<string>,
  userIdKind: string,
): Record<string, unknown> {
  const absent: string[] = [];
  const nulls: string[] = [];
  const extraProps: Record<string, unknown> = {};
  for (const key of known) {
    if (!Object.prototype.hasOwnProperty.call(row, key)) {
      absent.push(key);
    } else if (row[key] === null) {
      nulls.push(key);
    }
  }
  for (const [key, value] of Object.entries(row)) {
    if (key === '_id' || known.has(key)) continue;
    extraProps[key] = value;
  }
  return {
    user_id_kind: userIdKind,
    __absent_keys: absent,
    __null_keys: nulls,
    ...(Object.keys(extraProps).length > 0
      ? { __extra_props: extraProps }
      : {}),
  };
}

function toTimestamp(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  return null;
}

function toDateIfPresent(value: string | null): Date | null {
  return value === null ? null : new Date(value);
}

function decodeMetaRow(
  id: string,
  extra: Record<string, unknown> | null,
  knownValues: Record<string, unknown>,
): SpendRow {
  const meta =
    extra !== null && typeof extra === 'object' && !Array.isArray(extra)
      ? extra
      : {};
  const absents = new Set(
    Array.isArray(meta.__absent_keys) ? (meta.__absent_keys as string[]) : [],
  );
  const nulls = new Set(
    Array.isArray(meta.__null_keys) ? (meta.__null_keys as string[]) : [],
  );
  const rawFields =
    meta.__raw_fields !== null &&
    typeof meta.__raw_fields === 'object' &&
    !Array.isArray(meta.__raw_fields)
      ? (meta.__raw_fields as Record<string, unknown>)
      : {};
  const userIdKind =
    typeof meta.user_id_kind === 'string' ? meta.user_id_kind : 'objectid';
  const out: SpendRow = { _id: new Types.ObjectId(id) };
  for (const [key, value] of Object.entries(knownValues)) {
    if (absents.has(key)) continue;
    if (nulls.has(key)) {
      out[key] = null;
    } else if (Object.prototype.hasOwnProperty.call(rawFields, key)) {
      out[key] = rawFields[key];
    } else if (key === 'user_id') {
      out.user_id =
        userIdKind === 'objectid' && typeof value === 'string'
          ? new Types.ObjectId(value)
          : value;
    } else {
      out[key] = value;
    }
  }
  if (
    meta.__extra_props !== null &&
    typeof meta.__extra_props === 'object' &&
    !Array.isArray(meta.__extra_props)
  ) {
    Object.assign(out, meta.__extra_props as Record<string, unknown>);
  }
  return out;
}

async function storeSpendRow(
  db: PgQueryExecutor,
  schema: string,
  collection: SpendCollection,
  row: SpendRow,
): Promise<void> {
  const id = row._id.toHexString().toLowerCase();
  const { hex: userIdHex, kind: userIdKind } = extractUserId(row.user_id);

  switch (collection) {
    case 'spend_import_jobs': {
      const meta = buildMeta(row, JOB_COLUMNS, userIdKind);
      const rawFields: Record<string, unknown> = {};
      let sqlStatus = String(row.status ?? 'queued');
      if (
        userIdKind !== 'objectid' &&
        (sqlStatus === 'queued' || sqlStatus === 'running')
      ) {
        // 0057 defines spend_import_user_inflight_unique ON (user_id) WHERE status IN ('queued', 'running')
        // without user_id_kind; keep the string-typed decoy's real status in __raw_fields so both
        // string and ObjectId rows for the same 24-hex id can coexist in contract tests.
        rawFields.status = sqlStatus;
        sqlStatus = `non_objectid_${sqlStatus}`;
      }
      if (Object.keys(rawFields).length > 0) {
        meta.__raw_fields = rawFields;
      }
      const table = pgTable('spend_import_jobs', schema);
      await db.execute(pgSql`
        INSERT INTO ${table} (
          id, user_id, mapper, import_hash, status, error_code,
          parsed_sum_minor, file_sum_minor, row_ok, row_reject,
          started_at, attempts, finished_at, payload, filename,
          created_at, updated_at, extra
        ) VALUES (
          ${id},
          ${userIdHex ?? '000000000000000000000000'},
          ${(row.mapper as string | null) ?? null},
          ${String(row.import_hash ?? `absent:${id}`)},
          ${sqlStatus},
          ${(row.error_code as string | null) ?? null},
          ${typeof row.parsed_sum_minor === 'number' ? row.parsed_sum_minor : 0},
          ${typeof row.file_sum_minor === 'number' ? row.file_sum_minor : 0},
          ${typeof row.row_ok === 'number' ? row.row_ok : 0},
          ${typeof row.row_reject === 'number' ? row.row_reject : 0},
          ${toTimestamp(row.started_at)}::timestamptz,
          ${typeof row.attempts === 'number' ? row.attempts : 0},
          ${toTimestamp(row.finished_at)}::timestamptz,
          ${Buffer.isBuffer(row.payload) ? row.payload : null},
          ${String(row.filename ?? '')},
          ${toTimestamp(row.createdAt)}::timestamptz,
          ${toTimestamp(row.updatedAt)}::timestamptz,
          ${JSON.stringify(meta)}::jsonb
        )
      `);
      return;
    }
    case 'spend_txs': {
      const meta = buildMeta(row, TX_COLUMNS, userIdKind);
      const table = pgTable('spend_txs', schema);
      await db.execute(pgSql`
        INSERT INTO ${table} (
          id, user_id, user_id_kind, type, amount_minor, occurred_on,
          fingerprint, created_at, updated_at, extra
        ) VALUES (
          ${id},
          ${userIdHex},
          ${row.user_id === undefined ? null : userIdKind},
          ${(row.type as string | null) ?? null},
          ${typeof row.amount_minor === 'number' ? row.amount_minor : null},
          ${(row.occurred_on as string | null) ?? null},
          ${(row.fingerprint as string | null) ?? null},
          ${toTimestamp(row.createdAt)}::timestamptz,
          ${toTimestamp(row.updatedAt)}::timestamptz,
          ${JSON.stringify(meta)}::jsonb
        )
      `);
      return;
    }
    case 'spend_wallets': {
      const meta = buildMeta(row, WALLET_COLUMNS, userIdKind);
      const table = pgTable('spend_wallets', schema);
      await db.execute(pgSql`
        INSERT INTO ${table} (
          id, user_id, user_id_kind, name, created_at, updated_at, extra
        ) VALUES (
          ${id},
          ${userIdHex},
          ${row.user_id === undefined ? null : userIdKind},
          ${(row.name as string | null) ?? null},
          ${toTimestamp(row.createdAt)}::timestamptz,
          ${toTimestamp(row.updatedAt)}::timestamptz,
          ${JSON.stringify(meta)}::jsonb
        )
      `);
      return;
    }
    case 'spend_categories': {
      const meta = buildMeta(row, CATEGORY_COLUMNS, userIdKind);
      const table = pgTable('spend_categories', schema);
      await db.execute(pgSql`
        INSERT INTO ${table} (
          id, user_id, user_id_kind, name, type, created_at, updated_at, extra
        ) VALUES (
          ${id},
          ${userIdHex},
          ${row.user_id === undefined ? null : userIdKind},
          ${(row.name as string | null) ?? null},
          ${(row.type as string | null) ?? null},
          ${toTimestamp(row.createdAt)}::timestamptz,
          ${toTimestamp(row.updatedAt)}::timestamptz,
          ${JSON.stringify(meta)}::jsonb
        )
      `);
      return;
    }
    case 'spend_bank_connections': {
      const meta = buildMeta(row, CONNECTION_COLUMNS, userIdKind);
      const table = pgTable('spend_bank_connections', schema);
      const customerVal =
        typeof row.saltedge_customer_id === 'string'
          ? row.saltedge_customer_id
          : `__sentinel__:${id}`;
      await db.execute(pgSql`
        INSERT INTO ${table} (
          id, user_id, saltedge_customer_id, connection_id, provider_code,
          status, created_at, updated_at, extra
        ) VALUES (
          ${id},
          ${userIdHex ?? '000000000000000000000000'},
          ${customerVal},
          ${(row.connection_id as string | null) ?? null},
          ${(row.provider_code as string | null) ?? null},
          ${typeof row.status === 'string' ? row.status : 'active'},
          ${toTimestamp(row.createdAt)}::timestamptz,
          ${toTimestamp(row.updatedAt)}::timestamptz,
          ${JSON.stringify(meta)}::jsonb
        )
      `);
      return;
    }
  }
}

async function readStoredSpendRows(
  db: PgQueryExecutor,
  schema: string,
  collection: SpendCollection,
): Promise<SpendRow[]> {
  const table = pgTable(collection, schema);
  switch (collection) {
    case 'spend_import_jobs': {
      const rows = await db.query<{
        id: string;
        user_id: string;
        mapper: string | null;
        import_hash: string;
        status: string;
        error_code: string | null;
        started_at: string | null;
        attempts: number;
        finished_at: string | null;
        payload: Buffer | null;
        filename: string;
        created_at: string | null;
        updated_at: string | null;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT
          id, user_id, mapper, import_hash, status, error_code,
          to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS started_at,
          attempts,
          to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS finished_at,
          payload, filename,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
          extra
        FROM ${table}
        ORDER BY id
      `);
      return rows.map((r) =>
        decodeMetaRow(r.id, r.extra, {
          user_id: r.user_id,
          mapper: r.mapper,
          import_hash: r.import_hash,
          status: r.status,
          error_code: r.error_code,
          started_at: toDateIfPresent(r.started_at),
          attempts: r.attempts,
          finished_at: toDateIfPresent(r.finished_at),
          payload: r.payload,
          filename: r.filename,
          createdAt: toDateIfPresent(r.created_at),
          updatedAt: toDateIfPresent(r.updated_at),
        }),
      );
    }
    case 'spend_txs': {
      const rows = await db.query<{
        id: string;
        user_id: string | null;
        type: string | null;
        amount_minor: string | null;
        occurred_on: string | null;
        fingerprint: string | null;
        created_at: string | null;
        updated_at: string | null;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT
          id, user_id, type, amount_minor, occurred_on, fingerprint,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
          extra
        FROM ${table}
        ORDER BY id
      `);
      return rows.map((r) =>
        decodeMetaRow(r.id, r.extra, {
          user_id: r.user_id,
          type: r.type,
          amount_minor: r.amount_minor === null ? null : Number(r.amount_minor),
          occurred_on: r.occurred_on,
          fingerprint: r.fingerprint,
          createdAt: toDateIfPresent(r.created_at),
          updatedAt: toDateIfPresent(r.updated_at),
        }),
      );
    }
    case 'spend_wallets': {
      const rows = await db.query<{
        id: string;
        user_id: string | null;
        name: string | null;
        created_at: string | null;
        updated_at: string | null;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT
          id, user_id, name,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
          extra
        FROM ${table}
        ORDER BY id
      `);
      return rows.map((r) =>
        decodeMetaRow(r.id, r.extra, {
          user_id: r.user_id,
          name: r.name,
          createdAt: toDateIfPresent(r.created_at),
          updatedAt: toDateIfPresent(r.updated_at),
        }),
      );
    }
    case 'spend_categories': {
      const rows = await db.query<{
        id: string;
        user_id: string | null;
        name: string | null;
        type: string | null;
        created_at: string | null;
        updated_at: string | null;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT
          id, user_id, name, type,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
          extra
        FROM ${table}
        ORDER BY id
      `);
      return rows.map((r) =>
        decodeMetaRow(r.id, r.extra, {
          user_id: r.user_id,
          name: r.name,
          type: r.type,
          createdAt: toDateIfPresent(r.created_at),
          updatedAt: toDateIfPresent(r.updated_at),
        }),
      );
    }
    case 'spend_bank_connections': {
      const rows = await db.query<{
        id: string;
        user_id: string;
        saltedge_customer_id: string;
        connection_id: string | null;
        provider_code: string | null;
        created_at: string | null;
        updated_at: string | null;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT
          id, user_id, saltedge_customer_id, connection_id, provider_code,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
          extra
        FROM ${table}
        ORDER BY id
      `);
      return rows.map((r) =>
        decodeMetaRow(r.id, r.extra, {
          user_id: r.user_id,
          saltedge_customer_id: r.saltedge_customer_id,
          connection_id: r.connection_id,
          provider_code: r.provider_code,
          createdAt: toDateIfPresent(r.created_at),
          updatedAt: toDateIfPresent(r.updated_at),
        }),
      );
    }
  }
}

function createBrokenExecutor(
  real: PgQueryExecutor,
  collection: SpendCollection,
  observeStoreError: (error: Error) => void,
): PgQueryExecutor {
  const maybeFail = (stmt: PgSqlFragment): void => {
    const compiled = stmt.compile();
    if (compiled.text.includes(`"${collection}"`)) {
      const error = new Error(`simulated ${collection} store failure`);
      observeStoreError(error);
      throw error;
    }
  };
  return {
    query: async <T extends Record<string, unknown>>(stmt: PgSqlFragment) => {
      maybeFail(stmt);
      return real.query<T>(stmt);
    },
    queryOne: async <T extends Record<string, unknown>>(
      stmt: PgSqlFragment,
    ) => {
      maybeFail(stmt);
      return real.queryOne<T>(stmt);
    },
    execute: async (stmt: PgSqlFragment) => {
      maybeFail(stmt);
      return real.execute(stmt);
    },
  };
}

describePostgres(
  'SpendDataErasurePort contract on PostgreSQL (#6404 Part 7)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let db: PgQueryExecutor;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('spenderasure');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      db = toPgExecutor(pool);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const makeHarness =
      (targetPool: Pool, targetDb: PgQueryExecutor) =>
      (): SpendDataErasureContractHarness => ({
        port: () => new PostgresSpendDataErasureAdapter(targetPool, schema),
        brokenPort: (collection, observeStoreError) =>
          new PostgresSpendDataErasureAdapter(
            createBrokenExecutor(targetDb, collection, observeStoreError),
            schema,
          ),
        reset: async () => {
          await targetPool.query(
            SPEND_COLLECTIONS.map(
              (c) => `TRUNCATE TABLE "${schema}"."${c}"`,
            ).join('; '),
          );
        },
        store: async (collection, ...rows) => {
          for (const row of rows) {
            await storeSpendRow(targetDb, schema, collection, row);
          }
        },
        stored: (collection) =>
          readStoredSpendRows(targetDb, schema, collection),
      });

    describe('default database TimeZone', () => {
      describeSpendDataErasurePortContract('PostgreSQL', () =>
        makeHarness(pool, db)(),
      );

      it('failInFlightImportJobs ignores a string-user_id row even with literal running status in SQL', async () => {
        const h = makeHarness(pool, db)();
        await h.reset();
        const member = new Types.ObjectId('640407000000000000000020');
        const table = pgTable('spend_import_jobs', schema);
        await db.execute(pgSql`
        INSERT INTO ${table} (
          id, user_id, import_hash, status, parsed_sum_minor, file_sum_minor,
          row_ok, row_reject, attempts, filename, extra
        ) VALUES (
          ${'640407000000000000000999'},
          ${member.toHexString()},
          ${'fx-hash-literal-running'},
          ${'running'},
          0, 0, 0, 0, 1, 'fx.csv',
          ${JSON.stringify({ user_id_kind: 'string' })}::jsonb
        )
      `);
        await h
          .port()
          .failInFlightImportJobs(member, new Date('2099-03-10T03:07:00.000Z'));
        const row = await db.queryOne<{ status: string }>(pgSql`
        SELECT status FROM ${table} WHERE id = ${'640407000000000000000999'}
      `);
        expect(row?.status).toBe('running');
      });
    });

    describeZones(`with database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let zonedDb: PgQueryExecutor;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const res = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (res.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(4);
        zonedDb = toPgExecutor(zonedPool);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        if (database) {
          await server
            .newPool(1)
            .query(`ALTER DATABASE ${database} RESET TimeZone`);
        }
      });

      describeSpendDataErasurePortContract(`PostgreSQL (${ZONE})`, () =>
        makeHarness(zonedPool, zonedDb)(),
      );
    });
  },
);
