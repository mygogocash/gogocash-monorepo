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

/** Row shape of `memberships` from `0021_memberships.sql`. */
export interface PgMembershipRow extends Record<string, unknown> {
  id: string;
  user_id: string | null;
  tier_id: string | null;
  tier_assignment_started_at: Date | null;
  status: string | null;
  start_date: Date | null;
  end_date: Date | null;
  cancelled_at: Date | null;
  cancellation_reason: string | null;
  source: string | null;
  provider_app_user_id: string | null;
  provider_entitlement_id: string | null;
  provider_product_id: string | null;
  provider_store: string | null;
  provider_management_url: string | null;
  provider_environment: string | null;
  provider_status: string | null;
  will_renew: boolean | null;
  original_purchase_at: Date | null;
  last_verified_at: Date | null;
  provider_observed_at: Date | null;
  benefits_terminated_at: Date | null;
  provider_entitlement_periods: unknown;
  provider_snapshot_sha256: string | null;
  created_at: Date | null;
  updated_at: Date | null;
  stored_null_keys: string[] | null;
  extra: unknown;
}

export type PgMembershipInsert = Pick<PgMembershipRow, 'id'> &
  Partial<Omit<PgMembershipRow, 'id'>>;

export type PgMembershipPatch = Partial<Omit<PgMembershipRow, 'id'>>;

/** Row shape of `membership_tiers` from `0021_memberships.sql`. */
export interface PgMembershipTierRow extends Record<string, unknown> {
  id: string;
  name: string | null;
  price: string | null;
  currency: string | null;
  benefits: string[] | null;
  cashback_bonus_percent: string | null;
  is_active: boolean | null;
  sort_order: number | null;
  assignment_fence: number | null;
  extra: unknown;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgMembershipTierInsert = Pick<PgMembershipTierRow, 'id'> &
  Partial<Omit<PgMembershipTierRow, 'id'>>;

export type PgMembershipTierPatch = Partial<Omit<PgMembershipTierRow, 'id'>>;

const MEMBERSHIP_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'user_id', kind: 'scalar' },
  { column: 'tier_id', kind: 'scalar' },
  { column: 'tier_assignment_started_at', kind: 'timestamptz' },
  { column: 'status', kind: 'scalar' },
  { column: 'start_date', kind: 'timestamptz' },
  { column: 'end_date', kind: 'timestamptz' },
  { column: 'cancelled_at', kind: 'timestamptz' },
  { column: 'cancellation_reason', kind: 'scalar' },
  { column: 'source', kind: 'scalar' },
  { column: 'provider_app_user_id', kind: 'scalar' },
  { column: 'provider_entitlement_id', kind: 'scalar' },
  { column: 'provider_product_id', kind: 'scalar' },
  { column: 'provider_store', kind: 'scalar' },
  { column: 'provider_management_url', kind: 'scalar' },
  { column: 'provider_environment', kind: 'scalar' },
  { column: 'provider_status', kind: 'scalar' },
  { column: 'will_renew', kind: 'scalar' },
  { column: 'original_purchase_at', kind: 'timestamptz' },
  { column: 'last_verified_at', kind: 'timestamptz' },
  { column: 'provider_observed_at', kind: 'timestamptz' },
  { column: 'benefits_terminated_at', kind: 'timestamptz' },
  { column: 'provider_entitlement_periods', kind: 'jsonb' },
  { column: 'provider_snapshot_sha256', kind: 'scalar' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
  { column: 'stored_null_keys', kind: 'text[]' },
  { column: 'extra', kind: 'jsonb' },
];

const MEMBERSHIP_TIER_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'name', kind: 'scalar' },
  { column: 'price', kind: 'decimal' },
  { column: 'currency', kind: 'scalar' },
  { column: 'benefits', kind: 'text[]' },
  { column: 'cashback_bonus_percent', kind: 'decimal' },
  { column: 'is_active', kind: 'scalar' },
  { column: 'sort_order', kind: 'double' },
  { column: 'assignment_fence', kind: 'scalar' },
  { column: 'extra', kind: 'jsonb' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_MEMBERSHIP_COLS = pgRaw(
  MEMBERSHIP_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);
const SELECT_TIER_COLS = pgRaw(
  MEMBERSHIP_TIER_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `memberships` and `membership_tiers`
 * (`0021_memberships.sql`, decision `2A`).
 */
export class PgMembershipsRepo {
  private readonly membershipsTable: PgRawSql;
  private readonly tiersTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.membershipsTable = pgTable('memberships', schema);
    this.tiersTable = pgTable('membership_tiers', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgMembershipRow | null> {
    return executorFor(this.db, tx).queryOne<PgMembershipRow>(
      pgSql`SELECT ${SELECT_MEMBERSHIP_COLS} FROM ${this.membershipsTable} WHERE id = ${id}`,
    );
  }

  async findByUserId(
    userId: string | null,
    tx?: TransactionToken | null,
  ): Promise<PgMembershipRow | null> {
    return executorFor(this.db, tx).queryOne<PgMembershipRow>(
      pgSql`SELECT ${SELECT_MEMBERSHIP_COLS} FROM ${this.membershipsTable}
        WHERE user_id IS NOT DISTINCT FROM ${userId}::text`,
    );
  }

  /**
   * Lists RevenueCat refresh candidates ordered by `last_verified_at ASC NULLS FIRST, id ASC`
   * (served by `gogopass_revenuecat_refresh`).
   */
  async findRevenueCatRefreshCandidates(
    limit: number,
    options?: {
      environment?: string;
      entitlementId?: string;
      productId?: string;
    },
    tx?: TransactionToken | null,
  ): Promise<PgMembershipRow[]> {
    const envClause =
      options?.environment !== undefined
        ? pgSql` AND provider_environment = ${options.environment}`
        : pgSql``;
    const entClause =
      options?.entitlementId !== undefined
        ? pgSql` AND provider_entitlement_id = ${options.entitlementId}`
        : pgSql``;
    const prodClause =
      options?.productId !== undefined
        ? pgSql` AND provider_product_id = ${options.productId}`
        : pgSql``;
    return executorFor(this.db, tx).query<PgMembershipRow>(
      pgSql`SELECT ${SELECT_MEMBERSHIP_COLS} FROM ${this.membershipsTable}
        WHERE source = 'revenuecat'
          AND provider_app_user_id IS NOT NULL${envClause}${entClause}${prodClause}
        ORDER BY last_verified_at ASC NULLS FIRST, id ASC
        LIMIT ${limit}`,
    );
  }

  async insert(
    row: PgMembershipInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.membershipsTable,
      MEMBERSHIP_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgMembershipPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.membershipsTable,
      id,
      MEMBERSHIP_COLUMNS,
      patch,
      tx,
    );
  }

  async deleteById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.membershipsTable} WHERE id = ${id}`,
    );
    return count === 1;
  }

  async findTierById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgMembershipTierRow | null> {
    return executorFor(this.db, tx).queryOne<PgMembershipTierRow>(
      pgSql`SELECT ${SELECT_TIER_COLS} FROM ${this.tiersTable} WHERE id = ${id}`,
    );
  }

  async listTiers(
    options?: { activeOnly?: boolean },
    tx?: TransactionToken | null,
  ): Promise<PgMembershipTierRow[]> {
    const activeClause = options?.activeOnly
      ? pgSql` WHERE is_active IS TRUE`
      : pgSql``;
    return executorFor(this.db, tx).query<PgMembershipTierRow>(
      pgSql`SELECT ${SELECT_TIER_COLS} FROM ${this.tiersTable}${activeClause}
        ORDER BY sort_order ASC NULLS LAST, id ASC`,
    );
  }

  async insertTier(
    row: PgMembershipTierInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.tiersTable,
      MEMBERSHIP_TIER_COLUMNS,
      row,
      tx,
    );
  }

  async updateTierFields(
    id: string,
    patch: PgMembershipTierPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(
      this.db,
      this.tiersTable,
      id,
      MEMBERSHIP_TIER_COLUMNS,
      patch,
      tx,
    );
  }

  async deleteTierById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.tiersTable} WHERE id = ${id}`,
    );
    return count === 1;
  }

  async incrementTierAssignmentFence(
    tierId: string,
    tx: TransactionToken,
  ): Promise<{ fence: number } | null> {
    const row = await executorFor(this.db, tx).queryOne<{
      assignment_fence: number;
    }>(
      pgSql`UPDATE ${this.tiersTable}
        SET assignment_fence = coalesce(assignment_fence, 0) + 1
        WHERE id = ${tierId}
        RETURNING assignment_fence`,
    );
    return row ? { fence: Number(row.assignment_fence) } : null;
  }
}
