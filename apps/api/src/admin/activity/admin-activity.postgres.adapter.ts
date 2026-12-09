import type { ClientSession } from 'mongoose';

import {
  pgJoin,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  escapeLikeLiteral,
  fromUtcIso,
  newObjectIdHex,
  resolvePgExecutor,
  toIsoParam,
  utcCol,
} from '../admin-b2-pg.helpers';
import {
  AdminActivityPort,
  type AdminActivityActorLabelRow,
  type AdminActivityChangeRow,
  type AdminActivityEntityHistoryQuery,
  type AdminActivityFilter,
  type AdminActivityPage,
  type AdminActivityReadRow,
  type AdminActivityStoredRow,
} from './admin-activity.port';

type PgActivityRow = {
  id: string;
  occurred_at: string;
  actor_type: AdminActivityStoredRow['actor_type'];
  actor_id: string | null;
  actor_label: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  summary: string;
  metadata: Record<string, unknown> | null;
  access_kind: 'read' | 'write' | null;
  via: AdminActivityStoredRow['via'] | null;
  expire_at?: string | null;
};

const ALL_COLUMNS = pgSql`
  id,
  ${utcCol('occurred_at')},
  actor_type,
  actor_id,
  actor_label,
  action,
  entity_type,
  entity_id,
  summary,
  metadata,
  access_kind,
  via,
  ${utcCol('expire_at')}
`;

const EXPORT_COLUMNS = pgSql`
  id,
  ${utcCol('occurred_at')},
  actor_type,
  actor_id,
  actor_label,
  action,
  entity_type,
  entity_id,
  summary,
  metadata,
  access_kind,
  via
`;

function decodeActivityRow(
  row: PgActivityRow,
  includeExpire: boolean,
): AdminActivityStoredRow {
  const out: AdminActivityStoredRow = {
    _id: row.id,
    occurred_at: fromUtcIso(row.occurred_at)!,
    actor_type: row.actor_type,
    action: row.action,
    entity_type: row.entity_type,
    summary: row.summary,
  };
  if (row.actor_id !== null) out.actor_id = row.actor_id;
  if (row.actor_label !== null) out.actor_label = row.actor_label;
  if (row.entity_id !== null) out.entity_id = row.entity_id;
  if (row.metadata !== null) out.metadata = row.metadata;
  if (row.access_kind !== null) out.access_kind = row.access_kind;
  if (row.via !== null) out.via = row.via;
  if (includeExpire && row.expire_at !== null && row.expire_at !== undefined) {
    out.expire_at = fromUtcIso(row.expire_at)!;
  }
  return out;
}

function eventsWhere(given: AdminActivityFilter): PgSqlFragment {
  const clauses: PgSqlFragment[] = [pgSql`TRUE`];

  if (given.actorId) {
    clauses.push(pgSql`actor_id = ${given.actorId}`);
  }
  if (given.action) {
    clauses.push(pgSql`action = ${given.action}`);
  }
  if (given.entityType && !given.brandId) {
    clauses.push(pgSql`entity_type = ${given.entityType}`);
  }
  if (!given.includeReads) {
    clauses.push(pgSql`(access_kind IS NULL OR access_kind <> 'read')`);
  }
  if (given.from) {
    clauses.push(pgSql`occurred_at >= ${toIsoParam(given.from)}::timestamptz`);
  }
  if (given.to) {
    clauses.push(pgSql`occurred_at <= ${toIsoParam(given.to)}::timestamptz`);
  }
  if (given.brandId) {
    const subjectNeedle = JSON.stringify({ subject_ids: [given.brandId] });
    clauses.push(pgSql`(
      (entity_type = 'brand' AND entity_id = ${given.brandId})
      OR metadata->>'brand_id' = ${given.brandId}
      OR metadata @> ${subjectNeedle}::jsonb
      OR metadata->>'subject_ids' = ${given.brandId}
    )`);
  } else if (given.entityId) {
    const subjectNeedle = JSON.stringify({ subject_ids: [given.entityId] });
    clauses.push(pgSql`(
      entity_id = ${given.entityId}
      OR metadata @> ${subjectNeedle}::jsonb
      OR metadata->>'subject_ids' = ${given.entityId}
    )`);
  }
  if (given.search) {
    const pattern = `%${escapeLikeLiteral(given.search)}%`;
    clauses.push(pgSql`(
      summary ILIKE ${pattern} ESCAPE '\\'
      OR actor_label ILIKE ${pattern} ESCAPE '\\'
      OR action ILIKE ${pattern} ESCAPE '\\'
    )`);
  }
  if (given.markets !== undefined) {
    const markets = [...given.markets];
    clauses.push(pgSql`(
      metadata->>'market' = ANY(${markets}::text[])
      OR (jsonb_typeof(metadata->'market') = 'array' AND (metadata->'market') ?| ${markets}::text[])
    )`);
  }

  return pgJoin(clauses, ' AND ');
}

function historyWhere(query: AdminActivityEntityHistoryQuery): PgSqlFragment {
  const actions = [...query.actions];
  return pgSql`
    entity_type = ${query.entityType}
    AND entity_id = ${query.entityId}
    AND action = ANY(${actions}::text[])
    AND (access_kind IS NULL OR access_kind <> 'read')
  `;
}

/**
 * `AdminActivityPort` on PostgreSQL (`admin_activity_events`, migration `0052`).
 */
export class PostgresAdminActivityAdapter extends AdminActivityPort {
  private readonly connection: PgConnection;
  private readonly executor: PgQueryExecutor;
  private readonly eventsTable: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema = 'public') {
    super();
    this.connection = connection;
    this.executor = toPgExecutor(connection);
    this.eventsTable = pgTable('admin_activity_events', schema);
  }

  private async insertEvent(
    exec: PgQueryExecutor,
    row: {
      occurred_at: Date;
      actor_type: string;
      actor_id?: string;
      actor_label?: string;
      action: string;
      entity_type: string;
      entity_id?: string;
      summary: string;
      metadata: Record<string, unknown>;
      access_kind?: 'read' | 'write';
      via?: string;
      expire_at?: Date;
    },
  ): Promise<void> {
    const id = newObjectIdHex();
    const metadataJson =
      row.metadata === undefined ? null : JSON.stringify(row.metadata);
    await exec.execute(pgSql`
      INSERT INTO ${this.eventsTable} (
        id,
        occurred_at,
        actor_type,
        actor_id,
        actor_label,
        action,
        entity_type,
        entity_id,
        summary,
        metadata,
        access_kind,
        via,
        expire_at
      ) VALUES (
        ${id},
        ${toIsoParam(row.occurred_at)}::timestamptz,
        ${row.actor_type},
        ${row.actor_id ?? null},
        ${row.actor_label ?? null},
        ${row.action},
        ${row.entity_type},
        ${row.entity_id ?? null},
        ${row.summary},
        ${metadataJson}::jsonb,
        ${row.access_kind ?? null},
        ${row.via ?? null},
        ${toIsoParam(row.expire_at)}::timestamptz
      )
    `);
  }

  async insertChange(row: AdminActivityChangeRow): Promise<void> {
    await this.insertEvent(this.executor, row);
  }

  async insertRead(row: AdminActivityReadRow): Promise<void> {
    await this.insertEvent(this.executor, row);
  }

  async insertRequiredChange(
    row: AdminActivityChangeRow,
    tx: TransactionToken | null,
    _idleSession?: ClientSession,
  ): Promise<void> {
    const exec = resolvePgExecutor(this.connection, tx);
    await this.insertEvent(exec, row);
  }

  async findEvents(
    filter: AdminActivityFilter,
    page: AdminActivityPage,
  ): Promise<AdminActivityStoredRow[]> {
    const rows = await this.executor.query<PgActivityRow>(pgSql`
      SELECT ${ALL_COLUMNS}
      FROM ${this.eventsTable}
      WHERE ${eventsWhere(filter)}
      ORDER BY occurred_at DESC
      LIMIT ${page.limit}
      OFFSET ${page.skip}
    `);
    return rows.map((row) => decodeActivityRow(row, true));
  }

  async countEvents(filter: AdminActivityFilter): Promise<number> {
    const row = await this.executor.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.eventsTable}
      WHERE ${eventsWhere(filter)}
    `);
    return row?.count ?? 0;
  }

  async findEventsForExport(
    filter: AdminActivityFilter,
    limit: number,
  ): Promise<AdminActivityStoredRow[]> {
    const rows = await this.executor.query<PgActivityRow>(pgSql`
      SELECT ${EXPORT_COLUMNS}
      FROM ${this.eventsTable}
      WHERE ${eventsWhere(filter)}
      ORDER BY occurred_at DESC
      LIMIT ${limit}
    `);
    return rows.map((row) => decodeActivityRow(row, false));
  }

  async findEntityHistory(
    query: AdminActivityEntityHistoryQuery,
    page: AdminActivityPage,
  ): Promise<AdminActivityStoredRow[]> {
    const rows = await this.executor.query<PgActivityRow>(pgSql`
      SELECT ${ALL_COLUMNS}
      FROM ${this.eventsTable}
      WHERE ${historyWhere(query)}
      ORDER BY occurred_at DESC
      LIMIT ${page.limit}
      OFFSET ${page.skip}
    `);
    return rows.map((row) => decodeActivityRow(row, true));
  }

  async countEntityHistory(
    query: AdminActivityEntityHistoryQuery,
  ): Promise<number> {
    const row = await this.executor.queryOne<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.eventsTable}
      WHERE ${historyWhere(query)}
    `);
    return row?.count ?? 0;
  }

  async findActorLabels(query: {
    entityType: string;
    entityIds: readonly string[];
    action: string;
  }): Promise<AdminActivityActorLabelRow[]> {
    const entityIds = [...query.entityIds];
    const rows = await this.executor.query<{
      id: string;
      entity_id: string | null;
      actor_label: string | null;
    }>(pgSql`
      SELECT id, entity_id, actor_label
      FROM ${this.eventsTable}
      WHERE entity_type = ${query.entityType}
        AND entity_id = ANY(${entityIds}::text[])
        AND action = ${query.action}
    `);
    return rows.map((row) => ({
      _id: row.id,
      ...(row.entity_id !== null ? { entity_id: row.entity_id } : {}),
      ...(row.actor_label !== null ? { actor_label: row.actor_label } : {}),
    }));
  }
}
