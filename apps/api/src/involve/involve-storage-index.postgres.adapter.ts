import type { Pool } from 'pg';

import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import { pgSql, pgTable, type PgRawSql } from 'src/data-access/postgres/pg-sql';

import {
  InvolveStorageIndexPort,
  type DestinationIdentityIndexOutcome,
  type MintReservationRetentionReady,
} from './involve-storage-index.port';

const DESTINATION_IDENTITY_INDEX = 'affiliate_destination_identity_unique_v1';
const DEEPLINKS_TABLE = 'deeplinks';
const EXPECTED_KEY_COLUMNS = [
  'source',
  'user_id',
  'offer_id',
  'merchant_id',
  'destination_hash',
] as const;
const EXPECTED_PREDICATE_CONJUNCTS = new Set([
  'source is not null',
  'destination_hash is not null',
]);

interface PgDestinationIndexRow {
  is_unique: boolean;
  is_valid: boolean;
  is_ready: boolean;
  nulls_not_distinct: boolean;
  key_count: number | string;
  columns: Array<string | null> | null;
  predicate: string | null;
}

function stripOuterParens(input: string): string {
  let s = input.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let matchesWhole = true;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      if (depth === 0 && i < s.length - 1) {
        matchesWhole = false;
        break;
      }
      if (depth < 0) {
        return s;
      }
    }
    if (!matchesWhole || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelAnd(expr: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const upper = expr.toUpperCase();
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '(') {
      depth += 1;
      continue;
    }
    if (ch === ')') {
      depth -= 1;
      continue;
    }
    if (
      depth === 0 &&
      upper.startsWith('AND', i) &&
      (i === 0 || /\s|\)/.test(expr[i - 1])) &&
      (i + 3 === expr.length || /\s|\(/.test(expr[i + 3]))
    ) {
      parts.push(expr.slice(start, i));
      start = i + 3;
      i += 2;
    }
  }
  parts.push(expr.slice(start));
  return parts;
}

function isSafeDestinationPredicate(predicate: string | null): boolean {
  if (predicate === null) {
    // No partial filter is stricter and therefore safe, matching Mongo contract.
    return true;
  }
  const stripped = stripOuterParens(predicate);
  if (stripped.length === 0) return false;
  const parts = splitTopLevelAnd(stripped);
  if (parts.length !== EXPECTED_PREDICATE_CONJUNCTS.size) {
    return false;
  }
  const normalized = new Set(
    parts.map((part) =>
      stripOuterParens(part).replace(/\s+/g, ' ').trim().toLowerCase(),
    ),
  );
  if (normalized.size !== EXPECTED_PREDICATE_CONJUNCTS.size) {
    return false;
  }
  for (const required of EXPECTED_PREDICATE_CONJUNCTS) {
    if (!normalized.has(required)) return false;
  }
  return true;
}

/**
 * `InvolveStorageIndexPort` on PostgreSQL (#6440): schema migrations declare
 * all partial unique and TTL-equivalent indexes, so startup ensure helpers stay
 * migration-owned, while `hasDestinationIdentityIndex` / `ensureDestinationIdentityIndex`
 * verify `affiliate_destination_identity_unique_v1` in `pg_index` before
 * `InvolveService` permits exact-target minting or reservation reconciliation.
 */
export class PostgresInvolveStorageIndexAdapter extends InvolveStorageIndexPort {
  private readonly table: PgRawSql;

  constructor(
    private readonly pool: Pool,
    private readonly schemaName?: string,
  ) {
    super();
    if (schemaName !== undefined) {
      assertSchemaName(schemaName);
    }
    this.table = pgTable(DEEPLINKS_TABLE, schemaName);
  }

  async ensureManualProviderIdentityIndex(): Promise<void> {}

  async ensureManualActivationRetentionIndex(): Promise<void> {}

  async ensureMintReservationRetentionIndex(): Promise<MintReservationRetentionReady> {
    return { failedLegacyDrops: 0 };
  }

  async ensureStuckReservationSweepIndex(): Promise<void> {}

  async ensureDestinationIdentityIndex(): Promise<DestinationIdentityIndexOutcome> {
    if (await this.hasDestinationIdentityIndex()) {
      return 'ready';
    }
    const dupSql = pgSql`
      SELECT 1 AS dup
      FROM ${this.table}
      WHERE source IS NOT NULL AND destination_hash IS NOT NULL
      GROUP BY source, user_id, offer_id, merchant_id, destination_hash
      HAVING COUNT(*) > 1
      LIMIT 1
    `.compile();
    const dupResult = await this.pool.query<{ dup: number }>(
      dupSql.text,
      dupSql.values,
    );
    if (dupResult.rows.length > 0) {
      return 'duplicates';
    }
    throw new Error(
      `Required PostgreSQL unique index ${DESTINATION_IDENTITY_INDEX} on ${DEEPLINKS_TABLE} is missing or invalid; apply migration 0027_deeplinks.sql.`,
    );
  }

  async hasDestinationIdentityIndex(): Promise<boolean> {
    const schemaFilter =
      this.schemaName === undefined
        ? pgSql`n.nspname = current_schema()`
        : pgSql`n.nspname = ${this.schemaName}`;

    const catalogSql = pgSql`
      SELECT
        ix.indisunique AS is_unique,
        ix.indisvalid AS is_valid,
        ix.indisready AS is_ready,
        ix.indnullsnotdistinct AS nulls_not_distinct,
        ix.indnkeyatts AS key_count,
        ARRAY(
          SELECT a.attname::text
          FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
          LEFT JOIN pg_attribute a
            ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
          WHERE k.ord <= ix.indnkeyatts
          ORDER BY k.ord
        ) AS columns,
        pg_get_expr(ix.indpred, ix.indrelid) AS predicate
      FROM pg_index ix
      JOIN pg_class t ON t.oid = ix.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_class c ON c.oid = ix.indexrelid
      WHERE ${schemaFilter}
        AND t.relname = ${DEEPLINKS_TABLE}
        AND c.relname = ${DESTINATION_IDENTITY_INDEX}
      LIMIT 1
    `.compile();

    const { rows } = await this.pool.query<PgDestinationIndexRow>(
      catalogSql.text,
      catalogSql.values,
    );
    const row = rows[0];
    if (!row) return false;

    const cols = row.columns ?? [];
    const exactColumns =
      cols.length === EXPECTED_KEY_COLUMNS.length &&
      cols.every((col, idx) => col === EXPECTED_KEY_COLUMNS[idx]);

    return Boolean(
      row.is_unique === true &&
      row.is_valid === true &&
      row.is_ready === true &&
      row.nulls_not_distinct === true &&
      Number(row.key_count) === EXPECTED_KEY_COLUMNS.length &&
      exactColumns &&
      isSafeDestinationPredicate(row.predicate),
    );
  }
}
