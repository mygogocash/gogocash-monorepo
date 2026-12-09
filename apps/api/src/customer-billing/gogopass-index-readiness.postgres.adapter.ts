import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import type { GoGoPassIndexInfo } from './gogopass-index.contract';
import { GoGoPassIndexReadinessPort } from './gogopass-index-readiness.port';

const SAFE_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

type PgIndexCatalogRow = {
  name: string;
  is_unique: boolean;
  columns: string[];
  predicate: string | null;
};

function mapReadinessIndex(
  tableName: string,
  row: PgIndexCatalogRow,
): GoGoPassIndexInfo {
  if (
    tableName === 'users' &&
    row.name === 'uniq_user_revenuecat_app_user_id' &&
    row.is_unique &&
    row.columns.join(',') === 'revenuecat_app_user_id' &&
    row.predicate !== null &&
    row.predicate.includes('revenuecat_app_user_id') &&
    row.predicate.includes("''")
  ) {
    return {
      name: 'uniq_user_revenuecat_app_user_id',
      key: { revenuecat_app_user_id: 1 },
      partialFilterExpression: {
        revenuecat_app_user_id: { $type: 'string', $gt: '' },
      },
      unique: true,
    };
  }
  if (
    tableName === 'memberships' &&
    row.name === 'gogopass_revenuecat_refresh' &&
    !row.is_unique &&
    row.columns.join(',') ===
      'source,provider_environment,provider_entitlement_id,provider_product_id,last_verified_at,id' &&
    row.predicate !== null &&
    row.predicate.includes('revenuecat') &&
    row.predicate.includes('provider_app_user_id IS NOT NULL')
  ) {
    return {
      name: 'gogopass_revenuecat_refresh',
      key: {
        source: 1,
        provider_environment: 1,
        provider_entitlement_id: 1,
        provider_product_id: 1,
        last_verified_at: 1,
        _id: 1,
      },
      partialFilterExpression: {
        source: 'revenuecat',
        provider_app_user_id: { $type: 'string' },
      },
    };
  }
  if (
    tableName === 'gogopass_enrollment_permits' &&
    row.name === 'uniq_gogopass_permit_user' &&
    row.is_unique &&
    row.columns.join(',') === 'user_id,user_id_kind' &&
    row.predicate !== null &&
    row.predicate.includes('user_id_kind') &&
    row.predicate.includes('objectid')
  ) {
    return {
      name: 'uniq_gogopass_permit_user',
      key: { user_id: 1 },
      partialFilterExpression: { user_id: { $type: 'objectId' } },
      unique: true,
    };
  }
  if (
    tableName === 'gogopass_enrollment_permits' &&
    row.name === 'uniq_gogopass_permit_app_user' &&
    row.is_unique &&
    row.columns.join(',') === 'app_user_id' &&
    row.predicate !== null &&
    row.predicate.includes('app_user_id') &&
    row.predicate.includes("''")
  ) {
    return {
      name: 'uniq_gogopass_permit_app_user',
      key: { app_user_id: 1 },
      partialFilterExpression: { app_user_id: { $type: 'string', $gt: '' } },
      unique: true,
    };
  }

  const key: Record<string, 1> = {};
  for (const col of row.columns) {
    key[col === 'id' ? '_id' : col] = 1;
  }
  return {
    name: row.name === `${tableName}_pkey` ? '_id_' : row.name,
    key,
    ...(row.is_unique && row.name !== `${tableName}_pkey`
      ? { unique: true }
      : {}),
  };
}

/**
 * Direct-`pg` PostgreSQL adapter for `GoGoPassIndexReadinessPort`
 * (`0005`, `0007`, `0021`, `0042`, `0050` — all 12 indexes in
 * `GOGOPASS_REQUIRED_INDEXES`).
 */
export class PostgresGoGoPassIndexReadinessAdapter extends GoGoPassIndexReadinessPort {
  private readonly db: PgQueryExecutor;
  private readonly schemaName: string | undefined;

  constructor(connection: PgConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.schemaName = schema;
    this.db = toPgExecutor(connection);
  }

  async listIndexes(
    collectionName: string,
  ): Promise<GoGoPassIndexInfo[] | 'missing'> {
    if (!SAFE_IDENTIFIER.test(collectionName)) {
      return 'missing';
    }
    const schemaClause =
      this.schemaName === undefined
        ? pgSql`n.nspname = current_schema()`
        : pgSql`n.nspname = ${this.schemaName}`;

    const rel = await this.db.queryOne<{ relkind: string }>(
      pgSql`SELECT c.relkind::text AS relkind
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE ${schemaClause} AND c.relname = ${collectionName}`,
    );
    if (rel === null) return 'missing';

    // Probe table readability so broken views reject rather than answering stale catalog rows.
    const qualified = pgTable(collectionName, this.schemaName);
    await this.db.query(pgSql`SELECT 1 FROM ${qualified} LIMIT 1`);

    const rows = await this.db.query<PgIndexCatalogRow>(
      pgSql`SELECT c.relname AS name,
                   ix.indisunique AS is_unique,
                   ARRAY(
                     SELECT a.attname::text
                     FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                     JOIN pg_attribute a
                       ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
                     ORDER BY k.ord
                   ) AS columns,
                   pg_get_expr(ix.indpred, ix.indrelid) AS predicate
            FROM pg_index ix
            JOIN pg_class t ON t.oid = ix.indrelid
            JOIN pg_namespace n ON n.oid = t.relnamespace
            JOIN pg_class c ON c.oid = ix.indexrelid
            WHERE ${schemaClause} AND t.relname = ${collectionName}
            ORDER BY c.relname`,
    );
    return rows.map((row) => mapReadinessIndex(collectionName, row));
  }
}
