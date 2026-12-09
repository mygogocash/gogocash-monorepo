import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  SpendDataErasurePort,
  type SpendSaltEdgeCustomerRef,
} from './spend-data-erasure.port';

const HEX_24 = /^[0-9a-f]{24}$/i;
const ACCOUNT_DELETED_CODE = 'ACCOUNT_DELETED';

type BankConnectionSqlRow = {
  id: string;
  saltedge_customer_id: string;
  extra: Record<string, unknown> | null;
};

function readExtra(extra: unknown): Record<string, unknown> {
  if (extra !== null && typeof extra === 'object' && !Array.isArray(extra)) {
    return extra as Record<string, unknown>;
  }
  return {};
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function decodeSaltEdgeCustomerRef(
  row: BankConnectionSqlRow,
): SpendSaltEdgeCustomerRef {
  const extra = readExtra(row.extra);
  const absents = new Set(readStringArray(extra.__absent_keys));
  const nulls = new Set(readStringArray(extra.__null_keys));
  const rawFields = readExtra(extra.__raw_fields);
  const ref: SpendSaltEdgeCustomerRef = {
    _id: new Types.ObjectId(row.id),
  };
  if (absents.has('saltedge_customer_id')) {
    return ref;
  }
  if (nulls.has('saltedge_customer_id')) {
    ref.saltedge_customer_id = null;
    return ref;
  }
  if (Object.prototype.hasOwnProperty.call(rawFields, 'saltedge_customer_id')) {
    ref.saltedge_customer_id = rawFields.saltedge_customer_id;
    return ref;
  }
  ref.saltedge_customer_id = row.saltedge_customer_id;
  return ref;
}

/**
 * Direct-`pg` Postgres adapter for {@link SpendDataErasurePort} (`#6404 Part 7`),
 * backed by `spend_bank_connections` and `spend_import_jobs` (`0057`) plus
 * `spend_txs`, `spend_wallets`, and `spend_categories` (`0054`).
 */
export class PostgresSpendDataErasureAdapter extends SpendDataErasurePort {
  private readonly db: PgQueryExecutor;
  private readonly jobs: PgRawSql;
  private readonly txs: PgRawSql;
  private readonly wallets: PgRawSql;
  private readonly categories: PgRawSql;
  private readonly bankConnections: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.jobs = pgTable('spend_import_jobs', schema);
    this.txs = pgTable('spend_txs', schema);
    this.wallets = pgTable('spend_wallets', schema);
    this.categories = pgTable('spend_categories', schema);
    this.bankConnections = pgTable('spend_bank_connections', schema);
  }

  async findSaltEdgeCustomerRefs(
    userId: Types.ObjectId,
  ): Promise<SpendSaltEdgeCustomerRef[]> {
    if (!(userId instanceof Types.ObjectId)) {
      return [];
    }
    const hex = userId.toHexString().toLowerCase();
    if (!HEX_24.test(hex)) {
      return [];
    }
    const rows = await this.db.query<BankConnectionSqlRow>(pgSql`
      SELECT id, saltedge_customer_id, extra
      FROM ${this.bankConnections}
      WHERE user_id = ${hex}
        AND COALESCE(extra ->> 'user_id_kind', 'objectid') = 'objectid'
      ORDER BY id
    `);
    return rows.map(decodeSaltEdgeCustomerRef);
  }

  async failInFlightImportJobs(
    userId: Types.ObjectId,
    finishedAt: Date,
  ): Promise<void> {
    if (!(userId instanceof Types.ObjectId)) {
      return;
    }
    const hex = userId.toHexString().toLowerCase();
    if (!HEX_24.test(hex)) {
      return;
    }
    const nowIso = new Date().toISOString();
    const finishedIso = finishedAt.toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.jobs}
      SET status = 'failed',
          error_code = ${ACCOUNT_DELETED_CODE},
          finished_at = ${finishedIso}::timestamptz,
          updated_at = ${nowIso}::timestamptz,
          payload = NULL,
          extra = jsonb_set(
            jsonb_set(
              COALESCE(extra, '{}'::jsonb),
              '{__absent_keys}',
              COALESCE(
                (
                  SELECT jsonb_agg(k)
                  FROM (
                    SELECT DISTINCT k
                    FROM (
                      SELECT jsonb_array_elements_text(
                        COALESCE(extra -> '__absent_keys', '[]'::jsonb)
                      ) AS k
                      UNION ALL
                      SELECT 'payload'::text AS k
                    ) combined
                    WHERE k NOT IN (
                      'status',
                      'error_code',
                      'finished_at',
                      'updatedAt',
                      'updated_at'
                    )
                  ) filtered
                ),
                '[]'::jsonb
              ),
              true
            ),
            '{__null_keys}',
            COALESCE(
              (
                SELECT jsonb_agg(k)
                FROM jsonb_array_elements_text(
                  COALESCE(extra -> '__null_keys', '[]'::jsonb)
                ) AS k
                WHERE k NOT IN (
                  'status',
                  'error_code',
                  'finished_at',
                  'updatedAt',
                  'updated_at',
                  'payload'
                )
              ),
              '[]'::jsonb
            ),
            true
          )
      WHERE user_id = ${hex}
        AND COALESCE(extra ->> 'user_id_kind', 'objectid') = 'objectid'
        AND status IN ('queued', 'running')
    `);
  }

  async deleteAllForMember(userId: Types.ObjectId): Promise<void> {
    if (!(userId instanceof Types.ObjectId)) {
      return;
    }
    const hex = userId.toHexString().toLowerCase();
    if (!HEX_24.test(hex)) {
      return;
    }
    await Promise.all([
      this.db.execute(pgSql`
        DELETE FROM ${this.jobs}
        WHERE user_id = ${hex}
          AND COALESCE(extra ->> 'user_id_kind', 'objectid') = 'objectid'
      `),
      this.db.execute(pgSql`
        DELETE FROM ${this.txs}
        WHERE user_id = ${hex}
          AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
      `),
      this.db.execute(pgSql`
        DELETE FROM ${this.wallets}
        WHERE user_id = ${hex}
          AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
      `),
      this.db.execute(pgSql`
        DELETE FROM ${this.categories}
        WHERE user_id = ${hex}
          AND (user_id_kind IS NULL OR user_id_kind = 'objectid')
      `),
      this.db.execute(pgSql`
        DELETE FROM ${this.bankConnections}
        WHERE user_id = ${hex}
          AND COALESCE(extra ->> 'user_id_kind', 'objectid') = 'objectid'
      `),
    ]);
  }
}
