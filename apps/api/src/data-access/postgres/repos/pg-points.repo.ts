import type { TransactionToken } from '../../transaction.port';
import {
  pgRaw,
  pgSql,
  pgTable,
  type PgQueryExecutor,
  type PgRawSql,
} from '../pg-sql';
import {
  executorFor,
  insertWithDuplicateOutcome,
  type ColumnSpec,
} from './repo-helpers';

export type PgPointIdKind = 'objectid' | 'string';

/** Row shape of `points` from `0003_points.sql`. */
export interface PgPointRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  user_id_kind: PgPointIdKind;
  referral_id: string | null;
  referral_id_kind: PgPointIdKind | null;
  point: number;
  conversion_id: number | null;
  type: string;
  action: string;
  idempotency_key: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgPointInsert = Pick<
  PgPointRow,
  'id' | 'user_id' | 'user_id_kind' | 'point' | 'type' | 'action'
> &
  Partial<
    Omit<
      PgPointRow,
      'id' | 'user_id' | 'user_id_kind' | 'point' | 'type' | 'action'
    >
  >;

const POINT_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'user_id', kind: 'scalar' },
  { column: 'user_id_kind', kind: 'scalar' },
  { column: 'referral_id', kind: 'scalar' },
  { column: 'referral_id_kind', kind: 'scalar' },
  { column: 'point', kind: 'double' },
  { column: 'conversion_id', kind: 'double' },
  { column: 'type', kind: 'scalar' },
  { column: 'action', kind: 'scalar' },
  { column: 'idempotency_key', kind: 'scalar' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_POINT_COLS = pgRaw(
  POINT_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `points` (`0003_points.sql`,
 * decision `2A`). Preserves MongoDB's distinction between `objectid` and
 * `string` mixed ids and skips non-finite values when summing.
 */
export class PgPointsRepo {
  private readonly pointsTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.pointsTable = pgTable('points', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgPointRow | null> {
    return executorFor(this.db, tx).queryOne<PgPointRow>(
      pgSql`SELECT ${SELECT_POINT_COLS} FROM ${this.pointsTable} WHERE id = ${id}`,
    );
  }

  async findByIdempotencyKey(
    key: string,
    tx?: TransactionToken | null,
  ): Promise<PgPointRow | null> {
    return executorFor(this.db, tx).queryOne<PgPointRow>(
      pgSql`SELECT ${SELECT_POINT_COLS} FROM ${this.pointsTable}
        WHERE idempotency_key = ${key} AND idempotency_key > ''`,
    );
  }

  async findByUserId(
    userId: string,
    userIdKind: PgPointIdKind,
    options?: { type?: string; limit?: number; offset?: number },
    tx?: TransactionToken | null,
  ): Promise<PgPointRow[]> {
    const typeClause =
      options?.type !== undefined
        ? pgSql` AND "type" = ${options.type}`
        : pgSql``;
    const limitClause =
      options?.limit !== undefined ? pgSql` LIMIT ${options.limit}` : pgSql``;
    const offsetClause =
      options?.offset !== undefined
        ? pgSql` OFFSET ${options.offset}`
        : pgSql``;
    return executorFor(this.db, tx).query<PgPointRow>(
      pgSql`SELECT ${SELECT_POINT_COLS} FROM ${this.pointsTable}
        WHERE user_id = ${userId} AND user_id_kind = ${userIdKind}${typeClause}
        ORDER BY created_at DESC NULLS LAST, id DESC${limitClause}${offsetClause}`,
    );
  }

  /**
   * Sums finite `point` values for a member (and optional `"type"`), skipping
   * `+Infinity` and `-Infinity` as specified in `0003_points.sql`.
   */
  async sumFiniteByUserId(
    userId: string,
    userIdKind: PgPointIdKind,
    type?: string,
    tx?: TransactionToken | null,
  ): Promise<number> {
    const typeClause =
      type !== undefined ? pgSql` AND "type" = ${type}` : pgSql``;
    const row = await executorFor(this.db, tx).queryOne<{ total: unknown }>(
      pgSql`SELECT COALESCE(
          SUM(point) FILTER (
            WHERE point <> 'Infinity'::double precision
              AND point <> '-Infinity'::double precision
          ),
          0
        ) AS total
        FROM ${this.pointsTable}
        WHERE user_id = ${userId} AND user_id_kind = ${userIdKind}${typeClause}`,
    );
    return Number(row?.total ?? 0);
  }

  async insert(
    row: PgPointInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.pointsTable,
      POINT_COLUMNS,
      row,
      tx,
    );
  }
}
