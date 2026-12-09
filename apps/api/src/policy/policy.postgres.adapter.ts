import { pgSql, type PgConnection } from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  decodePolicyRow,
  execOf,
  newIdHex,
  POLICY_SELECT,
  policyTable,
  rethrowTxOrRaw,
  toIdHex,
  toIsoUtc,
} from './policy-postgres.helpers';
import { PolicyPort, type PolicyRow, type PolicyWrite } from './policy.port';

const ACTIVE_CATEGORY_SQL = pgSql`(
  (lifecycle_status_kind = 'enum' AND lifecycle_status = 'active')
  OR lifecycle_status_kind IS NULL
)`;

/**
 * Direct `pg` PostgreSQL adapter for {@link PolicyPort} (`policies` and
 * `categories` tables in `0046_policy_tables.sql` / `0024_categories.sql`).
 */
export class PostgresPolicyAdapter extends PolicyPort {
  constructor(
    private readonly pool: PgConnection,
    private readonly schema?: string,
  ) {
    super();
  }

  private t(name: string) {
    return policyTable(name, this.schema);
  }

  async activeCategoryExists(
    categoryId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const id = toIdHex(categoryId);
    const row = await execOf(this.pool, tx).queryOne<{ ok: number }>(
      pgSql`SELECT 1 AS ok FROM ${this.t('categories')} WHERE id = ${id} AND ${ACTIVE_CATEGORY_SQL} LIMIT 1`,
    );
    return row !== null;
  }

  async categoryPolicy(categoryId: string): Promise<PolicyRow | null> {
    const id = toIdHex(categoryId);
    const row = await execOf(this.pool).queryOne(
      pgSql`SELECT ${POLICY_SELECT} FROM ${this.t('policies')} WHERE category_id = ${id}`,
    );
    return row ? (decodePolicyRow(row) as PolicyRow) : null;
  }

  async activeCategoryPolicies(): Promise<PolicyRow[]> {
    const categories = await execOf(this.pool).query<{ id: string }>(
      pgSql`SELECT id FROM ${this.t('categories')} WHERE ${ACTIVE_CATEGORY_SQL}`,
    );
    if (categories.length === 0) return [];
    const ids = categories.map((c) => c.id);
    const rows = await execOf(this.pool).query(
      pgSql`SELECT ${POLICY_SELECT}
              FROM ${this.t('policies')}
             WHERE category_id = ANY(${ids}::text[])
             ORDER BY updated_at DESC NULLS LAST`,
    );
    return rows.map((row) => decodePolicyRow(row) as PolicyRow);
  }

  async policyExists(
    categoryId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const id = toIdHex(categoryId);
    const row = await execOf(this.pool, tx).queryOne<{ ok: number }>(
      pgSql`SELECT 1 AS ok FROM ${this.t('policies')} WHERE category_id = ${id} LIMIT 1`,
    );
    return row !== null;
  }

  async writePolicy(
    categoryId: string,
    write: PolicyWrite,
    tx: TransactionToken | null,
  ): Promise<PolicyRow | null> {
    const id = toIdHex(categoryId);
    const now = toIsoUtc(new Date());
    const executor = execOf(this.pool, tx);
    const bannerSet = write.banner !== undefined;
    const termsSet = write.terms !== undefined;
    const bannerVal = bannerSet ? JSON.stringify(write.banner) : null;
    const termsVal = termsSet ? JSON.stringify(write.terms) : null;
    const clearBanner = Boolean(write.clearBanner);
    const clearTerms = Boolean(write.clearTerms);

    try {
      if (!write.insert) {
        const updated = await executor.queryOne(
          pgSql`UPDATE ${this.t('policies')}
                   SET banner = CASE
                         WHEN ${clearBanner} THEN NULL
                         WHEN ${bannerSet} THEN ${bannerVal}::jsonb
                         ELSE banner
                       END,
                       terms = CASE
                         WHEN ${clearTerms} THEN NULL
                         WHEN ${termsSet} THEN ${termsVal}::jsonb
                         ELSE terms
                       END,
                       updated_at = ${now}::timestamptz
                 WHERE category_id = ${id}
                 RETURNING ${POLICY_SELECT}`,
        );
        return updated ? (decodePolicyRow(updated) as PolicyRow) : null;
      }

      const row = await executor.queryOne(
        pgSql`INSERT INTO ${this.t('policies')} (
                  id, category_id, banner, terms, created_at, updated_at
                ) VALUES (
                  ${newIdHex()},
                  ${id},
                  ${clearBanner ? null : bannerVal}::jsonb,
                  ${clearTerms ? null : termsVal}::jsonb,
                  ${now}::timestamptz,
                  ${now}::timestamptz
                )
                ON CONFLICT (category_id) DO UPDATE
                  SET banner = CASE
                        WHEN ${clearBanner} THEN NULL
                        WHEN ${bannerSet} THEN EXCLUDED.banner
                        ELSE ${this.t('policies')}.banner
                      END,
                      terms = CASE
                        WHEN ${clearTerms} THEN NULL
                        WHEN ${termsSet} THEN EXCLUDED.terms
                        ELSE ${this.t('policies')}.terms
                      END,
                      updated_at = EXCLUDED.updated_at
                RETURNING ${POLICY_SELECT}`,
      );
      return row ? (decodePolicyRow(row) as PolicyRow) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async deletePolicy(categoryId: string): Promise<boolean> {
    const id = toIdHex(categoryId);
    const count = await execOf(this.pool).execute(
      pgSql`DELETE FROM ${this.t('policies')} WHERE category_id = ${id}`,
    );
    return count > 0;
  }
}
