import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { describeAdDoubleLedgerPortContract } from './ad-double-ledger.port.contract';
import { PostgresAdDoubleLedgerAdapter } from './ad-double-ledger.postgres.adapter';

/**
 * `AdDoubleLedgerPort` on PostgreSQL 19 (`points` from `0003_points.sql` +
 * `0055_schema_markers_and_port_gaps.sql`), running the shared contract plus
 * `America/New_York` session TimeZone UTC verification and broken-view checks.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[ad-double-ledger postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type SeedRow = Record<string, unknown>;

const KNOWN_POINT_KEYS = new Set([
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
  '__v',
]);

async function insertPointSeed(
  db: PgQueryExecutor,
  schema: string,
  doc: SeedRow,
): Promise<void> {
  const points = pgTable('points', schema);
  const id =
    doc._id instanceof Types.ObjectId
      ? doc._id.toHexString()
      : typeof doc._id === 'string'
        ? doc._id
        : new Types.ObjectId().toHexString();

  const userIsObjectId = doc.user_id instanceof Types.ObjectId;
  const userId = userIsObjectId
    ? (doc.user_id as Types.ObjectId).toHexString().toLowerCase()
    : String(doc.user_id);
  const userIdKind = userIsObjectId ? 'objectid' : 'string';

  const hasReferral = Object.prototype.hasOwnProperty.call(doc, 'referral_id');
  const referralIsObjectId = doc.referral_id instanceof Types.ObjectId;
  const referralId =
    !hasReferral || doc.referral_id === null
      ? null
      : referralIsObjectId
        ? (doc.referral_id as Types.ObjectId).toHexString().toLowerCase()
        : String(doc.referral_id);
  const referralIdKind =
    !hasReferral || doc.referral_id === null
      ? null
      : referralIsObjectId
        ? 'objectid'
        : 'string';

  const storedNullKeys: string[] = [];
  if (hasReferral && doc.referral_id === null)
    storedNullKeys.push('referral_id');
  if (
    Object.prototype.hasOwnProperty.call(doc, 'conversion_id') &&
    doc.conversion_id === null
  ) {
    storedNullKeys.push('conversion_id');
  }
  if (
    Object.prototype.hasOwnProperty.call(doc, 'idempotency_key') &&
    doc.idempotency_key === null
  ) {
    storedNullKeys.push('idempotency_key');
  }

  const rawPoint = doc.point;
  const pointIsNumber = typeof rawPoint === 'number';
  const pointNum = pointIsNumber ? rawPoint : Number(rawPoint);
  const pointKind = pointIsNumber ? null : 'raw';
  const pointRawJson = pointIsNumber ? null : JSON.stringify(rawPoint);

  const rawType = doc.type;
  const typeIsString = typeof rawType === 'string';
  const typeText = typeIsString ? rawType : String(rawType);
  const typeRawJson = typeIsString ? null : JSON.stringify(rawType);

  const createdAtRaw = doc.createdAt;
  const createdAtDate =
    createdAtRaw instanceof Date ? createdAtRaw.toISOString() : null;
  const createdAtRawJson =
    createdAtRaw !== undefined && !(createdAtRaw instanceof Date)
      ? JSON.stringify(createdAtRaw)
      : null;

  const updatedAtDate =
    doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : null;

  const extraObj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (!KNOWN_POINT_KEYS.has(k)) {
      extraObj[k] = v;
    }
  }
  const extraJson =
    Object.keys(extraObj).length > 0 ? JSON.stringify(extraObj) : null;

  await db.execute(pgSql`
    INSERT INTO ${points} (
      id,
      user_id,
      user_id_kind,
      referral_id,
      referral_id_kind,
      point,
      point_kind,
      point_raw,
      conversion_id,
      type,
      type_raw,
      action,
      idempotency_key,
      created_at,
      created_at_raw,
      updated_at,
      stored_null_keys,
      extra
    )
    VALUES (
      ${id},
      ${userId},
      ${userIdKind},
      ${referralId},
      ${referralIdKind},
      ${pointNum}::double precision,
      ${pointKind},
      ${pointRawJson}::jsonb,
      ${typeof doc.conversion_id === 'number' ? doc.conversion_id : null}::double precision,
      ${typeText},
      ${typeRawJson}::jsonb,
      ${String(doc.action)},
      ${typeof doc.idempotency_key === 'string' ? doc.idempotency_key : null},
      ${createdAtDate}::timestamptz,
      ${createdAtRawJson}::jsonb,
      ${updatedAtDate}::timestamptz,
      ${storedNullKeys.length > 0 ? storedNullKeys : null}::text[],
      ${extraJson}::jsonb
    )
  `);
}

function createRacedAdapter(
  pool: Pool,
  db: PgQueryExecutor,
  schema: string,
  rival: SeedRow,
): PostgresAdDoubleLedgerAdapter {
  let raced = false;
  class RacedPostgresAdDoubleLedgerAdapter extends PostgresAdDoubleLedgerAdapter {
    protected override executorFor(
      tx: TransactionToken | null,
    ): PgQueryExecutor {
      const inner = super.executorFor(tx);
      return {
        query: (stmt: PgSqlFragment) => inner.query(stmt),
        queryOne: (stmt: PgSqlFragment) => inner.queryOne(stmt),
        execute: async (stmt: PgSqlFragment) => {
          const compiled = stmt.compile();
          if (!raced && compiled.text.includes('INSERT INTO')) {
            raced = true;
            await insertPointSeed(db, schema, rival);
          }
          return inner.execute(stmt);
        },
      };
    }
  }
  return new RacedPostgresAdDoubleLedgerAdapter(pool, { schema });
}

describePostgres('PostgresAdDoubleLedgerAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let db: PgQueryExecutor;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresAdDoubleLedgerAdapter;
  let brokenAdapter: PostgresAdDoubleLedgerAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(10);
    db = toPgExecutor(pool);
    schema = await server.createSchema('addoubleledger');
    brokenSchema = await server.createSchema('addoublebroken');
    await applyAllMigrations(pool, schema);
    await applyAllMigrations(pool, brokenSchema);

    await pool.query(`
      DROP TABLE IF EXISTS "${brokenSchema}".points CASCADE;
      CREATE VIEW "${brokenSchema}".points AS
      SELECT
        ''::text AS id,
        ''::text AS user_id,
        ''::text AS user_id_kind,
        ''::text AS referral_id,
        ''::text AS referral_id_kind,
        0::double precision AS point,
        ''::text AS point_kind,
        'null'::jsonb AS point_raw,
        0::double precision AS conversion_id,
        ''::text AS type,
        'null'::jsonb AS type_raw,
        ''::text AS action,
        ''::text AS idempotency_key,
        now() AS created_at,
        ''::text AS created_at_kind,
        'null'::jsonb AS created_at_raw,
        now() AS updated_at,
        '{}'::text[] AS stored_null_keys,
        '{}'::jsonb AS extra
      FROM (VALUES (1)) AS _v(n)
      WHERE (_v.n / (_v.n - 1)) = 1;
    `);

    adapter = new PostgresAdDoubleLedgerAdapter(pool, { schema });
    brokenAdapter = new PostgresAdDoubleLedgerAdapter(pool, {
      schema: brokenSchema,
    });
  });

  afterAll(async () => {
    await pool?.end();
    await server?.stop();
  });

  describeAdDoubleLedgerPortContract('PostgreSQL', () => ({
    port: () => adapter,
    transactions: () => new DirectPgTransactionAdapter(pool),
    reset: async () => {
      const points = pgTable('points', schema);
      await db.execute(pgSql`TRUNCATE ${points}`);
    },
    store: async (...rows) => {
      for (const row of rows) {
        await insertPointSeed(db, schema, row);
      }
    },
    stored: async () => {
      const points = pgTable('points', schema);
      const rows = await db.query<{
        id: string;
        user_id: string;
        user_id_kind: string;
        conversion_id: number | null;
        point: number;
        point_raw: unknown;
        type: string;
        action: string;
        idempotency_key: string | null;
        created_at_utc: string | null;
        updated_at_utc: string | null;
        extra: Record<string, unknown> | null;
      }>(pgSql`
        SELECT
          user_id,
          user_id_kind,
          conversion_id,
          point,
          point_raw,
          type,
          action,
          idempotency_key,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
          extra
        FROM ${points}
        ORDER BY idempotency_key COLLATE "C" ASC NULLS FIRST, id ASC
      `);
      return rows.map((row) => {
        const out: Record<string, unknown> = {
          user_id:
            row.user_id_kind === 'string'
              ? row.user_id
              : new Types.ObjectId(row.user_id),
          conversion_id:
            row.conversion_id === null ? undefined : Number(row.conversion_id),
          point:
            row.point_raw !== null && row.point_raw !== undefined
              ? row.point_raw
              : Number(row.point),
          type: row.type,
          action: row.action,
          idempotency_key: row.idempotency_key ?? undefined,
          createdAt: row.created_at_utc
            ? new Date(row.created_at_utc)
            : undefined,
          updatedAt: row.updated_at_utc
            ? new Date(row.updated_at_utc)
            : undefined,
          ...(row.extra ?? {}),
        };
        for (const k of Object.keys(out)) {
          if (out[k] === undefined) delete out[k];
        }
        return out;
      });
    },
    brokenPort: () => brokenAdapter,
    racedPort: (rival) => createRacedAdapter(pool, db, schema, rival),
    isStoreDuplicate: (error) => isPgUniqueViolation(error),
    isStoreDownError: (error) =>
      sqlStateOf(error) !== undefined && !isPgUniqueViolation(error),
  }));

  describeZones(`session TimeZone=${ZONE}`, () => {
    it('projects UTC instants identically under non-UTC session TimeZone', async () => {
      const points = pgTable('points', schema);
      await db.execute(pgSql`TRUNCATE ${points}`);
      const member = new Types.ObjectId('6500000000000000000000b1');
      const created = new Date('2026-11-20T03:00:00.123Z');
      await insertPointSeed(db, schema, {
        _id: new Types.ObjectId('6500000000000000000000c1'),
        user_id: member,
        conversion_id: 0,
        point: 15,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: 'tz-check-key',
        createdAt: created,
        updatedAt: created,
      });

      await withSessionTimeZone(ZONE, async () => {
        const tzPool = server.newPool(2);
        try {
          const tzAdapter = new PostgresAdDoubleLedgerAdapter(tzPool, {
            schema,
          });
          const row = await tzAdapter.rowByKey('tz-check-key');
          expect(row).toBeDefined();
          expect((row!.createdAt as Date).toISOString()).toBe(
            created.toISOString(),
          );
          const candidates = await tzAdapter.grantCandidates({
            member,
            actions: ['quest_task_v2'],
            from: new Date('2026-11-20T03:00:00.000Z'),
            to: new Date('2026-11-20T04:00:00.000Z'),
            limit: 10,
          });
          expect(candidates).toHaveLength(1);
          expect((candidates[0]!.createdAt as Date).toISOString()).toBe(
            created.toISOString(),
          );
        } finally {
          await tzPool.end();
        }
      });
    });
  });
});
