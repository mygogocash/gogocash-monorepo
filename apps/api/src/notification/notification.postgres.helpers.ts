import type { InjectionToken, Provider } from '@nestjs/common';
import { Types, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  pgRaw,
  pgSql,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { isRealObjectId } from './real-object-ids';

export type PgIndexFact = {
  definition: string;
  is_unique: boolean;
  is_partial: boolean;
};

/** Generates a 24-character lowercase ObjectId hex string. */
export function newObjectIdHex(): string {
  return new Types.ObjectId().toHexString();
}

/** Validates an ObjectId-shaped value and returns its 24-hex lowercase form. */
export function requireObjectIdHex(id: unknown): string {
  if (!isRealObjectId(id)) {
    throw new Error(`Expected 24-char ObjectId, received ${String(id)}`);
  }
  return id instanceof Types.ObjectId
    ? id.toHexString()
    : String(id).toLowerCase();
}

/** Hydrates a 24-hex Postgres text identifier back into a Mongoose ObjectId. */
export function toObjectId(hex: string): Types.ObjectId {
  return new Types.ObjectId(hex);
}

/** Formats a timestamptz column as UTC ISO-8601 text regardless of session TZ. */
export function pgUtcSelect(column: string, alias: string = column): PgRawSql {
  return pgRaw(
    `to_char("${column}" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "${alias}"`,
  );
}

/** Converts a UTC ISO-8601 timestamp string from `pgUtcSelect` into a Date. */
export function parsePgDate(value: string): Date {
  return new Date(value);
}

/** Converts a nullable UTC ISO-8601 timestamp string into an optional Date. */
export function parseOptionalPgDate(
  value: string | null | undefined,
): Date | undefined {
  return typeof value === 'string' ? new Date(value) : undefined;
}

/** Looks up the PostgreSQL `relkind` for a table in `schemaName` or `current_schema()`. */
export async function relationKind(
  db: PgQueryExecutor,
  tableName: string,
  schemaName: string | undefined,
): Promise<string | null> {
  const rows =
    schemaName === undefined
      ? await db.query<{ relkind: string }>(pgSql`
          SELECT c.relkind::text AS relkind
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema() AND c.relname = ${tableName}
        `)
      : await db.query<{ relkind: string }>(pgSql`
          SELECT c.relkind::text AS relkind
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = ${schemaName} AND c.relname = ${tableName}
        `);
  return rows[0]?.relkind ?? null;
}

/** Lists all `pg_index` definitions for a table in `schemaName` or `current_schema()`. */
export async function indexFacts(
  db: PgQueryExecutor,
  tableName: string,
  schemaName: string | undefined,
): Promise<PgIndexFact[]> {
  if (schemaName === undefined) {
    return db.query<PgIndexFact>(pgSql`
      SELECT pg_get_indexdef(ix.indexrelid) AS definition,
             ix.indisunique AS is_unique,
             ix.indpred IS NOT NULL AS is_partial
      FROM pg_index ix
      JOIN pg_class t ON t.oid = ix.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = current_schema() AND t.relname = ${tableName}
    `);
  }
  return db.query<PgIndexFact>(pgSql`
    SELECT pg_get_indexdef(ix.indexrelid) AS definition,
           ix.indisunique AS is_unique,
           ix.indpred IS NOT NULL AS is_partial
    FROM pg_index ix
    JOIN pg_class t ON t.oid = ix.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = ${schemaName} AND t.relname = ${tableName}
  `);
}

/** Extracts column names and sort direction from a `USING btree (...)` definition. */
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

/** True when a non-partial btree index matches the expected uniqueness and key order. */
export function matchesBtreeIndex(
  fact: PgIndexFact,
  expected: {
    readonly unique: boolean;
    readonly columns: ReadonlyArray<{
      readonly name: string;
      readonly descending: boolean;
    }>;
  },
): boolean {
  if (fact.is_unique !== expected.unique || fact.is_partial) {
    return false;
  }
  const columns = btreeColumns(fact.definition);
  if (columns === null || columns.length !== expected.columns.length) {
    return false;
  }
  return expected.columns.every(
    (col, index) =>
      columns[index].name === col.name &&
      columns[index].descending === col.descending,
  );
}

/**
 * Verifies the queue table is readable (failing views throw) and carries its
 * required non-partial unique index for idempotency.
 */
export async function assertHealthyUniqueIndex(
  db: PgPoolExecutor,
  table: PgRawSql,
  tableName: string,
  schemaName: string | undefined,
  expectedColumns: readonly string[],
): Promise<void> {
  const kind = await relationKind(db, tableName, schemaName);
  if (kind === null) {
    throw new Error(`Relation ${tableName} does not exist`);
  }
  await db.query(pgSql`SELECT id FROM ${table} LIMIT 1`);
  const indexes = await indexFacts(db, tableName, schemaName);
  const ready = indexes.some((fact) =>
    matchesBtreeIndex(fact, {
      unique: true,
      columns: expectedColumns.map((name) => ({ name, descending: false })),
    }),
  );
  if (!ready) {
    throw new Error(
      `Required unique index (${expectedColumns.join(', ')}) missing on ${tableName}`,
    );
  }
}

/**
 * Builds a single `FactoryProvider` switching on `DATA_STORE` while keeping
 * cross-module provider identity (`*_PORT_PROVIDER`) and optional model injection.
 */
export function createNotificationStoreProvider<TPort, TDoc>(options: {
  port: abstract new (...args: never[]) => TPort;
  modelName: string;
  modelToken: InjectionToken;
  createMongoAdapter: (model: Model<TDoc>) => TPort;
  createPostgresAdapter: (pool: Pool) => TPort;
}): Provider {
  return {
    provide: options.port,
    useFactory: (
      pool: Pool | null | undefined,
      model: Model<TDoc> | undefined,
    ): TPort => {
      if (resolveDataStoreConfig(process.env).store !== 'postgres') {
        if (!model) {
          throw new Error(
            `${options.modelName} Mongoose model is required when DATA_STORE is not postgres`,
          );
        }
        return options.createMongoAdapter(model);
      }
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return options.createPostgresAdapter(pool);
    },
    inject: [
      { token: POSTGRES_POOL, optional: true },
      { token: options.modelToken, optional: true },
    ],
  };
}
