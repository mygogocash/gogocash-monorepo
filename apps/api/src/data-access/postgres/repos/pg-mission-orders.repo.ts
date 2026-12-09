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
  patchById,
  type ColumnSpec,
} from './repo-helpers';

export type PgMissionOrderIdKind = 'objectid' | 'string' | 'null' | 'json';

/** Row shape of `mission_orders` from `0031_mission_orders.sql`. */
export interface PgMissionOrderRow extends Record<string, unknown> {
  id: string;
  user_id: string | null;
  user_id_kind: PgMissionOrderIdKind | null;
  user_id_raw: unknown;
  offer_id: string | null;
  offer_id_kind: PgMissionOrderIdKind | null;
  offer_id_raw: unknown;
  customer_snapshot: unknown;
  offer_snapshot: unknown;
  order_id: string | null;
  purchase_date: Date | null;
  purchase_date_kind: string | null;
  purchase_date_raw: unknown;
  order_amount: string | null;
  currency: string | null;
  remarks: string | null;
  evidence_refs: string[] | null;
  evidence_refs_kind: string | null;
  evidence_refs_raw: unknown;
  notes: unknown;
  assigned_to: string | null;
  resolution_note: string | null;
  rejection_reason: string | null;
  rejection_reason_type: string | null;
  resolved_at: Date | null;
  schema_version: number | null;
  legacy_collection: string | null;
  legacy_id: string | null;
  dedupe_key: string | null;
  migration_checksum: string | null;
  source_updated_at: Date | null;
  migrated_at: Date | null;
  seed_marker: string | null;
  seed_record_key: string | null;
  attachments: string[] | null;
  order_id_legacy: string | null;
  purchase_date_legacy: string | null;
  note: string | null;
  tap_id: string | null;
  tap_id_kind: PgMissionOrderIdKind | null;
  tap_id_raw: unknown;
  tap_occurred_at: Date | null;
  tap_partner: string | null;
  tap_flow: string | null;
  tap_client_platform: string | null;
  tap_client_version: string | null;
  status: string | null;
  amount: string | null;
  partner_submitted_at: Date | null;
  partner_submitted_at_kind: string | null;
  partner_submitted_at_raw: unknown;
  partner_submitted_by: string | null;
  partner_submitted_by_name: string | null;
  partner_submitted_to: string | null;
  partner_record_conversion_ids: string[] | null;
  partner_record_conversion_ids_kind: string | null;
  partner_record_conversion_ids_raw: unknown;
  partner_record_status: string | null;
  partner_record_linked_at: Date | null;
  resolved_by: string | null;
  created_at: Date | null;
  created_at_kind: string | null;
  created_at_raw: unknown;
  updated_at: Date | null;
}

export type PgMissionOrderInsert = Pick<PgMissionOrderRow, 'id'> &
  Partial<Omit<PgMissionOrderRow, 'id'>>;

export type PgMissionOrderPatch = Partial<Omit<PgMissionOrderRow, 'id'>>;

const MISSION_ORDER_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'user_id', kind: 'scalar' },
  { column: 'user_id_kind', kind: 'scalar' },
  { column: 'user_id_raw', kind: 'jsonb' },
  { column: 'offer_id', kind: 'scalar' },
  { column: 'offer_id_kind', kind: 'scalar' },
  { column: 'offer_id_raw', kind: 'jsonb' },
  { column: 'customer_snapshot', kind: 'jsonb' },
  { column: 'offer_snapshot', kind: 'jsonb' },
  { column: 'order_id', kind: 'scalar' },
  { column: 'purchase_date', kind: 'timestamptz' },
  { column: 'purchase_date_kind', kind: 'scalar' },
  { column: 'purchase_date_raw', kind: 'jsonb' },
  { column: 'order_amount', kind: 'scalar' },
  { column: 'currency', kind: 'scalar' },
  { column: 'remarks', kind: 'scalar' },
  { column: 'evidence_refs', kind: 'text[]' },
  { column: 'evidence_refs_kind', kind: 'scalar' },
  { column: 'evidence_refs_raw', kind: 'jsonb' },
  { column: 'notes', kind: 'jsonb' },
  { column: 'assigned_to', kind: 'scalar' },
  { column: 'resolution_note', kind: 'scalar' },
  { column: 'rejection_reason', kind: 'scalar' },
  { column: 'rejection_reason_type', kind: 'scalar' },
  { column: 'resolved_at', kind: 'timestamptz' },
  { column: 'schema_version', kind: 'scalar' },
  { column: 'legacy_collection', kind: 'scalar' },
  { column: 'legacy_id', kind: 'scalar' },
  { column: 'dedupe_key', kind: 'scalar' },
  { column: 'migration_checksum', kind: 'scalar' },
  { column: 'source_updated_at', kind: 'timestamptz' },
  { column: 'migrated_at', kind: 'timestamptz' },
  { column: 'seed_marker', kind: 'scalar' },
  { column: 'seed_record_key', kind: 'scalar' },
  { column: 'attachments', kind: 'text[]' },
  { column: 'order_id_legacy', kind: 'scalar' },
  { column: 'purchase_date_legacy', kind: 'scalar' },
  { column: 'note', kind: 'scalar' },
  { column: 'tap_id', kind: 'scalar' },
  { column: 'tap_id_kind', kind: 'scalar' },
  { column: 'tap_id_raw', kind: 'jsonb' },
  { column: 'tap_occurred_at', kind: 'timestamptz' },
  { column: 'tap_partner', kind: 'scalar' },
  { column: 'tap_flow', kind: 'scalar' },
  { column: 'tap_client_platform', kind: 'scalar' },
  { column: 'tap_client_version', kind: 'scalar' },
  { column: 'status', kind: 'scalar' },
  { column: 'amount', kind: 'scalar' },
  { column: 'partner_submitted_at', kind: 'timestamptz' },
  { column: 'partner_submitted_at_kind', kind: 'scalar' },
  { column: 'partner_submitted_at_raw', kind: 'jsonb' },
  { column: 'partner_submitted_by', kind: 'scalar' },
  { column: 'partner_submitted_by_name', kind: 'scalar' },
  { column: 'partner_submitted_to', kind: 'scalar' },
  { column: 'partner_record_conversion_ids', kind: 'text[]' },
  { column: 'partner_record_conversion_ids_kind', kind: 'scalar' },
  { column: 'partner_record_conversion_ids_raw', kind: 'jsonb' },
  { column: 'partner_record_status', kind: 'scalar' },
  { column: 'partner_record_linked_at', kind: 'timestamptz' },
  { column: 'resolved_by', kind: 'scalar' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'created_at_kind', kind: 'scalar' },
  { column: 'created_at_raw', kind: 'jsonb' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_MISSION_ORDER_COLS = pgRaw(
  MISSION_ORDER_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `mission_orders`
 * (`0031_mission_orders.sql`, decision `2A`).
 */
export class PgMissionOrdersRepo {
  private readonly ordersTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.ordersTable = pgTable('mission_orders', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgMissionOrderRow | null> {
    return executorFor(this.db, tx).queryOne<PgMissionOrderRow>(
      pgSql`SELECT ${SELECT_MISSION_ORDER_COLS} FROM ${this.ordersTable} WHERE id = ${id}`,
    );
  }

  async findByIds(
    ids: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgMissionOrderRow[]> {
    if (ids.length === 0) return [];
    return executorFor(this.db, tx).query<PgMissionOrderRow>(
      pgSql`SELECT ${SELECT_MISSION_ORDER_COLS} FROM ${this.ordersTable} WHERE id = ANY(${ids}::text[])`,
    );
  }

  async findByDedupeKey(
    dedupeKey: string,
    tx?: TransactionToken | null,
  ): Promise<PgMissionOrderRow | null> {
    return executorFor(this.db, tx).queryOne<PgMissionOrderRow>(
      pgSql`SELECT ${SELECT_MISSION_ORDER_COLS} FROM ${this.ordersTable}
        WHERE dedupe_key = ${dedupeKey} AND dedupe_key IS NOT NULL`,
    );
  }

  async findByMigrationProvenance(
    legacyCollection: string,
    legacyId: string,
    tx?: TransactionToken | null,
  ): Promise<PgMissionOrderRow | null> {
    return executorFor(this.db, tx).queryOne<PgMissionOrderRow>(
      pgSql`SELECT ${SELECT_MISSION_ORDER_COLS} FROM ${this.ordersTable}
        WHERE legacy_collection = ${legacyCollection}
          AND legacy_id = ${legacyId}
          AND legacy_collection IS NOT NULL
          AND legacy_id IS NOT NULL`,
    );
  }

  async findBySeedRecordKey(
    seedRecordKey: string,
    tx?: TransactionToken | null,
  ): Promise<PgMissionOrderRow | null> {
    return executorFor(this.db, tx).queryOne<PgMissionOrderRow>(
      pgSql`SELECT ${SELECT_MISSION_ORDER_COLS} FROM ${this.ordersTable}
        WHERE seed_record_key = ${seedRecordKey} AND seed_record_key IS NOT NULL`,
    );
  }

  async findByUserId(
    userId: string,
    userIdKind: 'objectid' | 'string',
    options?: { status?: string; limit?: number; offset?: number },
    tx?: TransactionToken | null,
  ): Promise<PgMissionOrderRow[]> {
    const statusClause =
      options?.status !== undefined
        ? pgSql` AND status = ${options.status}`
        : pgSql``;
    const limitClause =
      options?.limit !== undefined ? pgSql` LIMIT ${options.limit}` : pgSql``;
    const offsetClause =
      options?.offset !== undefined
        ? pgSql` OFFSET ${options.offset}`
        : pgSql``;
    return executorFor(this.db, tx).query<PgMissionOrderRow>(
      pgSql`SELECT ${SELECT_MISSION_ORDER_COLS} FROM ${this.ordersTable}
        WHERE user_id = ${userId} AND user_id_kind = ${userIdKind}${statusClause}
        ORDER BY created_at DESC NULLS LAST, id DESC${limitClause}${offsetClause}`,
    );
  }

  async findByStatus(
    status: string,
    options?: { limit?: number; offset?: number },
    tx?: TransactionToken | null,
  ): Promise<PgMissionOrderRow[]> {
    const limitClause =
      options?.limit !== undefined ? pgSql` LIMIT ${options.limit}` : pgSql``;
    const offsetClause =
      options?.offset !== undefined
        ? pgSql` OFFSET ${options.offset}`
        : pgSql``;
    return executorFor(this.db, tx).query<PgMissionOrderRow>(
      pgSql`SELECT ${SELECT_MISSION_ORDER_COLS} FROM ${this.ordersTable}
        WHERE status = ${status}
        ORDER BY created_at DESC NULLS LAST, id DESC${limitClause}${offsetClause}`,
    );
  }

  async insert(
    row: PgMissionOrderInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.ordersTable,
      MISSION_ORDER_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgMissionOrderPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.ordersTable,
      id,
      MISSION_ORDER_COLUMNS,
      patch,
      tx,
    );
  }

  async deleteById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.ordersTable} WHERE id = ${id}`,
    );
    return count === 1;
  }
}
