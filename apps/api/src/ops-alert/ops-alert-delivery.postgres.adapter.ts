import { raw, sqltag as sql } from '@prisma/client/runtime/client';

import type { PostgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';
import type {
  EmailCountGroup,
  EmailCountQuery,
} from 'src/notification/notification-delivery.port';

import { OpsAlertDeliveryPort } from './ops-alert-delivery.port';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

const TABLE = 'ops_alert_deliveries';

/** The Prisma client members the ops-alert delivery adapters use. */
export type OpsAlertSql = Pick<
  PostgresTransactionClient,
  '$queryRaw' | '$executeRaw' | '$transaction'
>;

/**
 * The qualified table, or the unqualified name when the connection's
 * search_path is the schema. `schema` is the one place an identifier is
 * built into SQL here, and only after `SCHEMA_NAME` matches.
 */
export function opsAlertDeliveriesTable(schema: string | undefined): {
  schema: string | undefined;
  table: ReturnType<typeof raw>;
} {
  if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
    throw new Error('a schema name is lowercase letters, digits and _');
  }
  return {
    schema,
    table: raw(schema ? `"${schema}".${TABLE}` : TABLE),
  };
}

interface IndexFact {
  definition: string;
  is_unique: boolean;
  is_partial: boolean;
}

interface CountRow {
  event_key: string;
  channel: string;
  status: string;
  kind: string | null;
  count: number | bigint;
  last_sent_at: Date | null;
}

/**
 * `OpsAlertDeliveryPort` on PostgreSQL through Prisma's raw client (#6416
 * Part 1a), from `data-access/postgres/migrations/0010_ops_alert_deliveries.sql`.
 * The same reads as `MongoOpsAlertDeliveryAdapter`. Today only tests build
 * it: no module provides it.
 *
 * Times are bound as ISO text cast `::timestamptz` and read with
 * `AT TIME ZONE 'UTC'`. `@prisma/adapter-pg` 7.10.1 sends a bound `Date` as
 * wall time with no offset, and gives a `timestamptz` back with its offset
 * overwritten.
 *
 * `outcomeCountsByAlert` is one grouped read. The statement timeout is the
 * call's `maxTimeMS`, set for that transaction only. `countIndexReady` reads
 * the catalog, then the relation (so a failing view throws), then the index
 * definitions. A missing relation is false. Any other failure throws.
 */
export class PostgresOpsAlertDeliveryAdapter extends OpsAlertDeliveryPort {
  private readonly schemaName: string | undefined;
  private readonly table: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: OpsAlertSql,
    schema?: string,
  ) {
    super();
    const located = opsAlertDeliveriesTable(schema);
    this.schemaName = located.schema;
    this.table = located.table;
  }

  async outcomeCountsByAlert(
    query: EmailCountQuery,
    options: { maxTimeMS: number },
  ): Promise<EmailCountGroup[]> {
    const timeoutMs = Math.max(0, options.maxTimeMS);
    const rows = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw(
          sql`SELECT set_config('statement_timeout', ${`${timeoutMs}ms`}, true)`,
        );
        return tx.$queryRaw<CountRow[]>(sql`
          SELECT event_key, channel, status, provider_error_kind AS kind,
                 count(*)::int AS count,
                 max(sent_at) AT TIME ZONE 'UTC' AS last_sent_at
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
        `);
      },
      { maxWait: 5_000, timeout: Math.max(timeoutMs + 1_000, 5_000) },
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
    await this.prisma.$queryRaw(
      sql`SELECT event_key FROM ${this.table} LIMIT 1`,
    );
    const indexes = await this.indexFacts();
    return indexes.some(eventIndexIsPlainDescending);
  }

  private async relationKind(): Promise<string | null> {
    const rows =
      this.schemaName === undefined
        ? await this.prisma.$queryRaw<{ relkind: string }[]>(sql`
            SELECT c.relkind::text AS relkind
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = current_schema() AND c.relname = ${TABLE}
          `)
        : await this.prisma.$queryRaw<{ relkind: string }[]>(sql`
            SELECT c.relkind::text AS relkind
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = ${this.schemaName} AND c.relname = ${TABLE}
          `);
    return rows[0]?.relkind ?? null;
  }

  private async indexFacts(): Promise<IndexFact[]> {
    if (this.schemaName === undefined) {
      return this.prisma.$queryRaw<IndexFact[]>(sql`
        SELECT pg_get_indexdef(ix.indexrelid) AS definition,
               ix.indisunique AS is_unique,
               ix.indpred IS NOT NULL AS is_partial
        FROM pg_index ix
        JOIN pg_class t ON t.oid = ix.indrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = current_schema() AND t.relname = ${TABLE}
      `);
    }
    return this.prisma.$queryRaw<IndexFact[]>(sql`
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
