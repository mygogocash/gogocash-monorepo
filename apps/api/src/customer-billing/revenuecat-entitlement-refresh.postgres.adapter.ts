import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  RevenueCatEntitlementRefreshPort,
  type RefreshMembershipCandidate,
  type RefreshMembershipQuery,
  type RefreshPurchaseCandidate,
} from './revenuecat-entitlement-refresh.port';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

type MembershipCandidateRow = {
  provider_app_user_id: string;
};

type PermitCandidateRow = {
  app_user_id: string;
};

function normalizeObjectIdHex(value: string): string {
  if (!OBJECT_ID_HEX.test(value)) {
    throw new Error(`Invalid ObjectId hex: ${value}`);
  }
  return value.toLowerCase();
}

/**
 * `RevenueCatEntitlementRefreshPort` on PostgreSQL via direct `pg`
 * (`pg-sql.ts`), backed by `memberships` (`0021_memberships.sql`) and
 * `gogopass_enrollment_permits` (`0042_gogopass_billing.sql`).
 */
export class PostgresRevenueCatEntitlementRefreshAdapter extends RevenueCatEntitlementRefreshPort {
  private readonly db: PgQueryExecutor;
  private readonly membershipsTable: PgRawSql;
  private readonly permitsTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.membershipsTable = pgTable('memberships', schema);
    this.permitsTable = pgTable('gogopass_enrollment_permits', schema);
  }

  async findMembershipsDue(
    query: RefreshMembershipQuery,
  ): Promise<RefreshMembershipCandidate[]> {
    const productIds = [...new Set(query.productIds)];
    if (productIds.length === 0) return [];
    const tierId = normalizeObjectIdHex(query.tierId);
    const verifiedBeforeIso = query.verifiedBefore.toISOString();
    const limitClause =
      Number.isFinite(query.limit) && query.limit !== 0
        ? pgSql` LIMIT ${Math.trunc(query.limit)}`
        : pgSql``;

    const rows = await this.db.query<MembershipCandidateRow>(
      pgSql`SELECT provider_app_user_id
            FROM ${this.membershipsTable}
            WHERE source = 'revenuecat'
              AND provider_app_user_id IS NOT NULL
              AND provider_app_user_id <> ''
              AND provider_environment = ${query.environment}
              AND provider_entitlement_id = ${query.entitlementId}
              AND provider_product_id = ANY(${productIds}::text[])
              AND tier_id = ${tierId}
              AND (last_verified_at IS NULL OR last_verified_at < ${verifiedBeforeIso}::timestamptz)
            ORDER BY last_verified_at ASC NULLS FIRST, id ASC${limitClause}`,
    );
    return rows.map((row) => ({
      provider_app_user_id: row.provider_app_user_id,
    }));
  }

  async findPendingPurchases(
    limit: number,
  ): Promise<RefreshPurchaseCandidate[]> {
    const limitClause =
      Number.isFinite(limit) && limit !== 0
        ? pgSql` LIMIT ${Math.trunc(limit)}`
        : pgSql``;
    const rows = await this.db.query<PermitCandidateRow>(
      pgSql`SELECT app_user_id
            FROM ${this.permitsTable}
            WHERE status = 'purchase_started'
              AND app_user_id IS NOT NULL
              AND app_user_id <> ''
            ORDER BY purchase_started_at ASC NULLS FIRST, id ASC${limitClause}`,
    );
    return rows.map((row) => ({ app_user_id: row.app_user_id }));
  }
}
