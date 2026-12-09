import type { GoGoPassIndexInfo } from 'src/customer-billing/gogopass-index.contract';
import {
  asIsoOrNull,
  normalizeObjectIdHex,
} from 'src/customer-billing/postgres-billing.helpers';
import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgJoin,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../summary/admin-v2-summary';
import {
  type MembershipSummaryMembers,
  type MembershipSummaryMonth,
  type MembershipSummaryPaidMembers,
  MembershipSummaryPort,
} from './membership-summary.port';

const MEMBERSHIPS_TABLE = 'memberships';
const LEDGER_TABLE = 'gogopass_billing_events';
const TIMEOUT_MS = String(ADMIN_V2_SUMMARY_MAX_TIME_MS);

type PgIndexCatalogRow = {
  name: string;
  is_unique: boolean;
  columns: string[];
  predicate: string | null;
};

function mapPgLedgerIndex(row: PgIndexCatalogRow): GoGoPassIndexInfo {
  if (
    row.name === 'uniq_gogopass_billing_event_id' &&
    row.is_unique &&
    row.columns.length === 1 &&
    row.columns[0] === 'event_id' &&
    row.predicate === null
  ) {
    return {
      name: 'uniq_gogopass_billing_event_id',
      key: { event_id: 1 },
      unique: true,
    };
  }
  if (
    row.name === 'uniq_gogopass_billing_store_transaction_event' &&
    row.is_unique &&
    row.columns.join(',') === 'store,store_transaction_id,event_type' &&
    row.predicate !== null &&
    row.predicate.includes('initial') &&
    row.predicate.includes('renewal') &&
    row.predicate.includes('refund') &&
    row.predicate.includes('refund_reversed')
  ) {
    return {
      name: 'uniq_gogopass_billing_store_transaction_event',
      key: { store: 1, store_transaction_id: 1, event_type: 1 },
      partialFilterExpression: {
        event_type: {
          $in: ['initial', 'renewal', 'refund', 'refund_reversed'],
        },
      },
      unique: true,
    };
  }
  if (
    row.name === 'gogopass_billing_user_events' &&
    !row.is_unique &&
    row.columns.join(',') === 'user_id,event_type,observed_at' &&
    row.predicate === '(user_id IS NOT NULL)'
  ) {
    return {
      name: 'gogopass_billing_user_events',
      key: { user_id: 1, event_type: 1, observed_at: 1 },
      partialFilterExpression: { user_id: { $type: 'objectId' } },
    };
  }
  if (
    row.name === 'gogopass_billing_app_user' &&
    !row.is_unique &&
    row.columns.length === 1 &&
    row.columns[0] === 'app_user_id' &&
    row.predicate === '(app_user_id IS NOT NULL)'
  ) {
    return {
      name: 'gogopass_billing_app_user',
      key: { app_user_id: 1 },
      partialFilterExpression: { app_user_id: { $type: 'string' } },
    };
  }
  const key: Record<string, 1> = {};
  for (const col of row.columns) {
    key[col === 'id' ? '_id' : col] = 1;
  }
  return {
    name: row.name === `${LEDGER_TABLE}_pkey` ? '_id_' : row.name,
    key,
    ...(row.is_unique && row.name !== `${LEDGER_TABLE}_pkey`
      ? { unique: true }
      : {}),
  };
}

function buildMembersClauses(
  members: MembershipSummaryPaidMembers,
): PgSqlFragment[] {
  const clauses: PgSqlFragment[] = [];
  if (members.status !== undefined) {
    clauses.push(pgSql`status = ${members.status}`);
  }
  if (members.renews === true) {
    clauses.push(pgSql`will_renew = true`);
  } else if (members.renews === false) {
    clauses.push(pgSql`(will_renew IS NULL OR will_renew = false)`);
  }
  if (members.tierId !== undefined) {
    clauses.push(pgSql`tier_id = ${normalizeObjectIdHex(members.tierId)}`);
  }
  if (members.memberIds !== undefined) {
    const ids = members.memberIds.map((id) => normalizeObjectIdHex(id));
    clauses.push(pgSql`user_id = ANY(${ids}::text[])`);
  }
  return clauses;
}

/**
 * Direct-pg PostgreSQL adapter for {@link MembershipSummaryPort}
 * backed by `memberships` (`0021` + `0043`) and `gogopass_billing_events` (`0042`).
 */
export class PostgresMembershipSummaryAdapter extends MembershipSummaryPort {
  private readonly db: PgPoolExecutor;
  private readonly membershipsTable: PgRawSql;
  private readonly ledgerTable: PgRawSql;
  private readonly schemaName: string | undefined;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.schemaName = schema;
    this.db = toPgPoolExecutor(connection);
    this.membershipsTable = pgTable(MEMBERSHIPS_TABLE, schema);
    this.ledgerTable = pgTable(LEDGER_TABLE, schema);
  }

  async listLedgerIndexes(): Promise<GoGoPassIndexInfo[] | 'missing'> {
    const schemaClause =
      this.schemaName === undefined
        ? pgSql`n.nspname = current_schema()`
        : pgSql`n.nspname = ${this.schemaName}`;

    const rel = await this.db.queryOne<{ relkind: string }>(
      pgSql`SELECT c.relkind::text AS relkind
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE ${schemaClause} AND c.relname = ${LEDGER_TABLE}`,
    );
    if (rel === null) return 'missing';

    // Probe table readability so broken views reject rather than returning stale catalog metadata.
    await this.db.query(pgSql`SELECT id FROM ${this.ledgerTable} LIMIT 1`);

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
            WHERE ${schemaClause} AND t.relname = ${LEDGER_TABLE}
            ORDER BY c.relname`,
    );
    return rows.map(mapPgLedgerIndex);
  }

  async countLeftInMonth(
    members: MembershipSummaryMembers,
    month: MembershipSummaryMonth,
  ): Promise<number> {
    const memberClauses = buildMembersClauses(members);
    const startIso = asIsoOrNull(month.monthStart)!;
    const endIso = asIsoOrNull(month.nextMonthStart)!;
    const leftClause = pgSql`(
      (
        status = 'expired'
        AND end_date_text IS NULL
        AND end_date >= ${startIso}::timestamptz
        AND end_date < ${endIso}::timestamptz
      ) OR (
        status = 'cancelled'
        AND cancelled_at_text IS NULL
        AND cancelled_at >= ${startIso}::timestamptz
        AND cancelled_at < ${endIso}::timestamptz
      )
    )`;
    const whereClause = pgJoin([...memberClauses, leftClause], ' AND ');

    return this.db.runWithStatementTimeout(
      TIMEOUT_MS,
      async (tx: PgQueryExecutor) => {
        const row = await tx.queryOne<{ count: number }>(
          pgSql`SELECT COUNT(*)::int AS count
                FROM ${this.membershipsTable}
                WHERE ${whereClause}`,
        );
        return row ? Number(row.count) : 0;
      },
    );
  }

  async listChargedMemberIds(
    month: MembershipSummaryMonth,
  ): Promise<Array<string | null>> {
    const startIso = asIsoOrNull(month.monthStart)!;
    const endIso = asIsoOrNull(month.nextMonthStart)!;

    return this.db.runWithStatementTimeout(
      TIMEOUT_MS,
      async (tx: PgQueryExecutor) => {
        const rows = await tx.query<{ member_id: string | null }>(
          pgSql`SELECT DISTINCT lower(user_id) AS member_id
                FROM ${this.ledgerTable}
                WHERE event_type IN ('initial', 'renewal')
                  AND price_minor > 0
                  AND environment = 'production'
                  AND (
                    (purchased_at >= ${startIso}::timestamptz AND purchased_at < ${endIso}::timestamptz)
                    OR (purchased_at IS NULL AND observed_at >= ${startIso}::timestamptz AND observed_at < ${endIso}::timestamptz)
                  )`,
        );
        return rows.map((row) =>
          row.member_id === null ? null : row.member_id.toLowerCase(),
        );
      },
    );
  }

  async countChargedMembers(
    members: MembershipSummaryPaidMembers,
    memberIds: readonly string[],
  ): Promise<number> {
    const memberClauses = buildMembersClauses(members);
    const chargedIds = memberIds.map((id) => normalizeObjectIdHex(id));
    const whereClause = pgJoin(
      [...memberClauses, pgSql`user_id = ANY(${chargedIds}::text[])`],
      ' AND ',
    );

    return this.db.runWithStatementTimeout(
      TIMEOUT_MS,
      async (tx: PgQueryExecutor) => {
        const row = await tx.queryOne<{ count: number }>(
          pgSql`SELECT COUNT(*)::int AS count
                FROM ${this.membershipsTable}
                WHERE ${whereClause}`,
        );
        return row ? Number(row.count) : 0;
      },
    );
  }
}
