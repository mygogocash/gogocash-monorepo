import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import type {
  EmailCountGroup,
  EmailCountQuery,
} from 'src/notification/notification-delivery.port';

import { OpsAlertDeliveryPort } from './ops-alert-delivery.port';

const TABLE = 'ops_alert_deliveries';

/**
 * The qualified table, or the unqualified name when the connection's
 * search_path is the schema. `schema` is validated via {@link pgTable}
 * before it is built into SQL.
 */
export function opsAlertDeliveriesTable(schema: string | undefined): {
  schema: string | undefined;
  table: PgRawSql;
} {
  return {
    schema,
    table: pgTable(TABLE, schema),
  };
}

type IndexFact = {
  definition: string;
  is_unique: boolean;
  is_partial: boolean;
};

type CountRow = {
  event_key: string;
  channel: string;
  status: string;
  kind: string | null;
  count: number | bigint;
  last_sent_at: Date | null;
};

/**
 * `OpsAlertDeliveryPort` on PostgreSQL through direct `pg` (`pg-sql.ts`,
 * #6416 Part 1a, #6529 3A), from
 * `data-access/postgres/migrations/0011_ops_alert_deliveries.sql`.
 * The same reads as `MongoOpsAlertDeliveryAdapter`.
 *
 * `outcomeCountsByAlert` is one grouped read. The statement timeout is the
 * call's `maxTimeMS`, set for that transaction only. `countIndexReady` reads
 * the catalog, then the relation (so a failing view throws), then the index
 * definitions. A missing relation is false. Any other failure throws.
 */
export class PostgresOpsAlertDeliveryAdapter extends OpsAlertDeliveryPort {
  private readonly db: PgPoolExecutor;
  private readonly schemaName: string | undefined;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    const located = opsAlertDeliveriesTable(schema);
    this.db = toPgPoolExecutor(connection);
    this.schemaName = located.schema;
    this.table = located.table;
  }

  async outcomeCountsByAlert(
    query: EmailCountQuery,
    options: { maxTimeMS: number },
  ): Promise<EmailCountGroup[]> {
    const timeoutMs = Math.max(0, options.maxTimeMS);
    const rows = await this.db.runWithStatementTimeout(`${timeoutMs}ms`, (tx) =>
      tx.query<CountRow>(pgSql`
          SELECT event_key, channel, status, provider_error_kind AS kind,
                 count(*)::int AS count,
                 max(sent_at) AS last_sent_at
          FROM ${this.table}
          WHERE event_key IN (
                  SELECT jsonb_array_elements_text(${JSON.stringify([...query.keys])}::jsonb)
                )
            AND channel IN (
                  SELECT jsonb_array_elements_text(${JSON.stringify([...query.channels])}::jsonb)
                )
            AND created_at >= ${query.from.toISOString()}::timestamptz
            AND created_at < ${query.to.toISOString()}::timestamptz
          GROUP BY event_key, channel, status, provider_error_kind
        `),
    );
    return rows.map(toGroup);
  }

  /**
   * True when this schema holds an index on `(event_key, created_at DESC)`
   * that is not unique and has no predicate. Any name. The relation must
   * exist; a missing relation is false, and a read that fails throws.
   */
  async countIndexReady(): Promise<boolean> {
    const kind = await this.relationKind();
    if (kind === null) return false;
    await this.db.query(pgSql`SELECT event_key FROM ${this.table} LIMIT 1`);
    const indexes = await this.indexFacts();
    return indexes.some(eventIndexIsPlainDescending);
  }

  private async relationKind(): Promise<string | null> {
    const rows =
      this.schemaName === undefined
        ? await this.db.query<{ relkind: string }>(pgSql`
            SELECT c.relkind::text AS relkind
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = current_schema() AND c.relname = ${TABLE}
          `)
        : await this.db.query<{ relkind: string }>(pgSql`
            SELECT c.relkind::text AS relkind
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = ${this.schemaName} AND c.relname = ${TABLE}
          `);
    return rows[0]?.relkind ?? null;
  }

  private async indexFacts(): Promise<IndexFact[]> {
    if (this.schemaName === undefined) {
      return this.db.query<IndexFact>(pgSql`
        SELECT pg_get_indexdef(ix.indexrelid) AS definition,
               ix.indisunique AS is_unique,
               ix.indpred IS NOT NULL AS is_partial
        FROM pg_index ix
        JOIN pg_class t ON t.oid = ix.indrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = current_schema() AND t.relname = ${TABLE}
      `);
    }
    return this.db.query<IndexFact>(pgSql`
      SELECT pg_get_indexdef(ix.indexrelid) AS definition,
             ix.indisunique AS is_unique,
             ix.indpred IS NOT NULL AS is_partial
      FROM pg_index ix
      JOIN pg_class t ON t.oid = ix.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = ${this.schemaName} AND t.relname = ${TABLE}
    `);
  }
}

function toGroup(row: CountRow): EmailCountGroup {
  const id: EmailCountGroup['_id'] = {
    event_key: row.event_key,
    channel: row.channel,
    status: row.status,
  };
  if (row.kind !== null) id.kind = row.kind;
  return {
    _id: id,
    count: Number(row.count),
    last_sent_at: row.last_sent_at,
  };
}

/** The column list inside `USING btree (...)`, or null when it is not btree. */
function btreeColumns(
  definition: string,
): Array<{ name: string; descending: boolean }> | null {
  const match = /USING btree \(([^)]*)\)/i.exec(definition);
  if (match === null) return null;
  return match[1].split(',').map((piece) => {
    const descending = /\bDESC\b/i.test(piece);
    const name = piece
      .replace(/\bCOLLATE\s+"[^"]*"/gi, '')
      .replace(/\b(?:DESC|ASC)\b/gi, '')
      .replace(/"/g, '')
      .trim();
    return { name, descending };
  });
}

/**
 * `(event_key, created_at DESC)`, not unique, no predicate. `created_at`
 * without DESC (ASC) is not this index.
 */
export function eventIndexIsPlainDescending(fact: IndexFact): boolean {
  if (fact.is_unique || fact.is_partial) return false;
  const columns = btreeColumns(fact.definition);
  if (columns === null || columns.length !== 2) return false;
  return (
    columns[0].name === 'event_key' &&
    columns[0].descending === false &&
    columns[1].name === 'created_at' &&
    columns[1].descending === true
  );
}
