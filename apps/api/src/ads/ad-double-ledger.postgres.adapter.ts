import { Inject, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  isPgUniqueViolation,
  pgDirectExecutorOf,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AdDoubleLedgerPort,
  type AdDoubleReversalRow,
  type AdLedgerRow,
  type GrantCandidateQuery,
} from './ad-double-ledger.port';

export interface PostgresAdDoubleLedgerAdapterOptions {
  readonly schema?: string;
}

type PgPointLedgerRow = {
  id: string;
  user_id: string;
  user_id_kind: string;
  referral_id: string | null;
  referral_id_kind: string | null;
  point: number;
  point_kind: string | null;
  point_raw: unknown;
  conversion_id: number | null;
  type: string;
  type_raw: unknown;
  action: string;
  idempotency_key: string | null;
  created_at_utc: string | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at_utc: string | null;
  stored_null_keys: string[] | null;
  extra: Record<string, unknown> | null;
};

const POINT_SELECT_COLUMNS = pgSql`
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
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
  created_at_kind,
  created_at_raw,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
  stored_null_keys,
  extra
`;

function encodeUserId(value: unknown): {
  readonly value: string;
  readonly kind: 'objectid' | 'string';
} {
  if (value instanceof Types.ObjectId) {
    return { value: value.toHexString().toLowerCase(), kind: 'objectid' };
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return {
      value: String(
        (value as { toHexString: () => unknown }).toHexString(),
      ).toLowerCase(),
      kind: 'objectid',
    };
  }
  return { value: String(value), kind: 'string' };
}

function mapPointRow(
  row: PgPointLedgerRow,
  options: { readonly hydrateSchema: boolean },
): AdLedgerRow {
  const storedNulls = new Set(row.stored_null_keys ?? []);
  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    user_id:
      row.user_id_kind === 'string'
        ? row.user_id
        : new Types.ObjectId(row.user_id),
    point:
      !options.hydrateSchema &&
      row.point_raw !== null &&
      row.point_raw !== undefined
        ? row.point_raw
        : Number(row.point),
    type:
      !options.hydrateSchema &&
      row.type_raw !== null &&
      row.type_raw !== undefined
        ? row.type_raw
        : row.type,
    action: row.action,
  };

  if (row.referral_id !== null) {
    out.referral_id =
      row.referral_id_kind === 'string'
        ? row.referral_id
        : new Types.ObjectId(row.referral_id);
  } else if (storedNulls.has('referral_id')) {
    out.referral_id = null;
  }

  if (row.conversion_id !== null) {
    out.conversion_id = Number(row.conversion_id);
  } else if (storedNulls.has('conversion_id')) {
    out.conversion_id = null;
  }

  if (row.idempotency_key !== null) {
    out.idempotency_key = row.idempotency_key;
  } else if (storedNulls.has('idempotency_key')) {
    out.idempotency_key = null;
  }

  if (
    !options.hydrateSchema &&
    row.created_at_raw !== null &&
    row.created_at_raw !== undefined
  ) {
    out.createdAt = row.created_at_raw;
  } else if (row.created_at_utc !== null) {
    out.createdAt = new Date(row.created_at_utc);
  } else if (storedNulls.has('createdAt')) {
    out.createdAt = null;
  }

  if (row.updated_at_utc !== null) {
    out.updatedAt = new Date(row.updated_at_utc);
  } else if (storedNulls.has('updatedAt')) {
    out.updatedAt = null;
  }

  if (!options.hydrateSchema && row.extra && typeof row.extra === 'object') {
    for (const [k, v] of Object.entries(row.extra)) {
      out[k] = v;
    }
  }

  return out;
}

/**
 * Direct-`pg` PostgreSQL adapter for {@link AdDoubleLedgerPort} backed by
 * `points` (`0003_points.sql` + `0055_schema_markers_and_port_gaps.sql`).
 */
@Injectable()
export class PostgresAdDoubleLedgerAdapter extends AdDoubleLedgerPort {
  private readonly db: PgQueryExecutor;
  protected readonly pointsTable: PgRawSql;

  constructor(
    @Optional()
    @Inject(POSTGRES_POOL)
    pool: PgConnection | Pool,
    options: PostgresAdDoubleLedgerAdapterOptions = {},
  ) {
    super();
    this.db = toPgExecutor(pool);
    this.pointsTable = pgTable('points', options.schema);
  }

  protected executorFor(tx: TransactionToken | null): PgQueryExecutor {
    return tx ? pgDirectExecutorOf(tx) : this.db;
  }

  async rowByKey(key: string): Promise<AdLedgerRow | null> {
    if (key.length === 0) return null;
    const row = await this.db.queryOne<PgPointLedgerRow>(pgSql`
      SELECT ${POINT_SELECT_COLUMNS}
      FROM ${this.pointsTable}
      WHERE idempotency_key = ${key}
        AND idempotency_key > ''
      LIMIT 1
    `);
    return row ? mapPointRow(row, { hydrateSchema: false }) : null;
  }

  async grantCandidates(query: GrantCandidateQuery): Promise<AdLedgerRow[]> {
    const actions = [...query.actions];
    const limit = Math.max(0, Math.trunc(query.limit));
    if (actions.length === 0 || limit === 0) return [];
    const rows = await this.db.query<PgPointLedgerRow>(pgSql`
      SELECT ${POINT_SELECT_COLUMNS}
      FROM ${this.pointsTable}
      WHERE user_id = ${query.member.toHexString().toLowerCase()}
        AND user_id_kind = 'objectid'
        AND type = 'add'
        AND type_raw IS NULL
        AND action = ANY(${actions}::text[])
        AND created_at >= ${query.from.toISOString()}::timestamptz
        AND created_at < ${query.to.toISOString()}::timestamptz
        AND created_at_raw IS NULL
      ORDER BY created_at DESC
      LIMIT ${limit}
    `);
    return rows.map((row) => mapPointRow(row, { hydrateSchema: false }));
  }

  async rowsByKeys(keys: readonly string[]): Promise<AdLedgerRow[]> {
    const keyList = [...keys];
    if (keyList.length === 0) return [];
    const rows = await this.db.query<PgPointLedgerRow>(pgSql`
      SELECT ${POINT_SELECT_COLUMNS}
      FROM ${this.pointsTable}
      WHERE idempotency_key IS NOT NULL
        AND idempotency_key = ANY(${keyList}::text[])
    `);
    return rows.map((row) => mapPointRow(row, { hydrateSchema: false }));
  }

  async awardRows(
    member: Types.ObjectId,
    keyPrefix: string,
  ): Promise<AdLedgerRow[]> {
    const upperBound = `${keyPrefix}\uffff`;
    const rows = await this.db.query<PgPointLedgerRow>(pgSql`
      SELECT ${POINT_SELECT_COLUMNS}
      FROM ${this.pointsTable}
      WHERE idempotency_key IS NOT NULL
        AND idempotency_key >= ${keyPrefix}
        AND idempotency_key < ${upperBound}
        AND user_id = ${member.toHexString().toLowerCase()}
        AND user_id_kind = 'objectid'
    `);
    return rows.map((row) => mapPointRow(row, { hydrateSchema: false }));
  }

  async entryByKey(
    key: string,
    tx: TransactionToken | null,
  ): Promise<AdLedgerRow | null> {
    if (key.length === 0) return null;
    const executor = this.executorFor(tx);
    const row = await executor.queryOne<PgPointLedgerRow>(pgSql`
      SELECT ${POINT_SELECT_COLUMNS}
      FROM ${this.pointsTable}
      WHERE idempotency_key = ${key}
        AND idempotency_key > ''
      LIMIT 1
    `);
    return row ? mapPointRow(row, { hydrateSchema: true }) : null;
  }

  async insertReversal(
    row: AdDoubleReversalRow,
    tx: TransactionToken | null,
  ): Promise<'created' | 'exists'> {
    const executor = this.executorFor(tx);
    const nowIso = new Date().toISOString();
    const existing = await executor.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.pointsTable}
      SET updated_at = ${nowIso}::timestamptz
      WHERE idempotency_key = ${row.idempotency_key}
        AND idempotency_key > ''
      RETURNING id
    `);
    if (existing) {
      return 'exists';
    }

    const encodedUser = encodeUserId(row.user_id);
    const newId = new Types.ObjectId().toHexString();
    try {
      await executor.execute(pgSql`
        INSERT INTO ${this.pointsTable} (
          id,
          user_id,
          user_id_kind,
          conversion_id,
          point,
          type,
          action,
          idempotency_key,
          created_at,
          updated_at
        )
        VALUES (
          ${newId},
          ${encodedUser.value},
          ${encodedUser.kind},
          ${row.conversion_id}::double precision,
          ${row.point}::double precision,
          ${row.type},
          ${row.action},
          ${row.idempotency_key},
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
      return 'created';
    } catch (error) {
      if (tx || !isPgUniqueViolation(error)) {
        throw error;
      }
      return 'exists';
    }
  }
}
