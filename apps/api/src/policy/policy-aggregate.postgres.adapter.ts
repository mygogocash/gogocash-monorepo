import {
  pgSql,
  type PgConnection,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  PolicyAggregatePort,
  type PolicyAggregateAttemptClaim,
  type PolicyAggregateAttemptFence,
  type PolicyAggregateCategoryEdit,
  type PolicyAggregateCommandRow,
  type PolicyAggregateCommandUpload,
  type PolicyAggregateCompensationClaim,
  type PolicyAggregateCompensationRenewal,
  type PolicyAggregateLegacyCategoryName,
  type PolicyAggregateNewCategory,
  type PolicyAggregateNewCommand,
  type PolicyAggregatePolicyChange,
  type PolicyAggregateStoredRow,
  type PolicyAggregateUploadPlan,
} from './policy-aggregate.port';
import {
  CATEGORY_SELECT,
  decodeCategoryRow,
  decodeJsonValue,
  decodeLifecycleCommandRow,
  decodePolicyRow,
  decodeSourceRow,
  encodeIconKey,
  encodeNameNormalized,
  execOf,
  inspectPostgresTransactionCapability,
  jsonParam,
  LIFECYCLE_COMMAND_SELECT,
  newIdHex,
  POLICY_SELECT,
  policyTable,
  rethrowTxOrRaw,
  SOURCE_SELECT,
  toIdHex,
  toIsoUtc,
  type Row,
} from './policy-postgres.helpers';
import type { PolicyTransactionCapability } from './policy-transaction-capability';

const HEX_24 = /^[0-9a-f]{24}$/i;

function normalizeIdForLookup(value: string): string {
  return HEX_24.test(value) ? toIdHex(value) : value;
}

function asCommandRow(row: Row): PolicyAggregateCommandRow {
  return decodeLifecycleCommandRow(row) as unknown as PolicyAggregateCommandRow;
}

function asStoredRow(row: Row): PolicyAggregateStoredRow {
  return row as PolicyAggregateStoredRow;
}

function fenceSql(fence: PolicyAggregateAttemptFence): PgSqlFragment {
  return pgSql`request_key = ${fence.request_key}
    AND payload_hash = ${fence.payload_hash}
    AND attempt_token = ${fence.attempt_token}`;
}

function expiredLeaseSql(now: Date): PgSqlFragment {
  return pgSql`(lease_expires_at IS NULL OR lease_expires_at <= ${toIsoUtc(now)}::timestamptz)`;
}

function carriesNoMediaSql(): PgSqlFragment {
  return pgSql`NOT (coalesce(jsonb_typeof(planned_asset), '') = 'object' AND planned_asset ? 'object_key')
    AND upload_state IS NULL`;
}

function carriesMediaSql(): PgSqlFragment {
  return pgSql`((coalesce(jsonb_typeof(planned_asset), '') = 'object' AND planned_asset ? 'object_key') OR upload_state IS NOT NULL)`;
}

function activeCategorySql(): PgSqlFragment {
  return pgSql`(lifecycle_status_kind IS NULL OR (lifecycle_status_kind IN ('enum', 'raw') AND lifecycle_status = 'active'))`;
}

function setNestedPath(
  root: Record<string, unknown>,
  parts: string[],
  value: unknown,
): void {
  let cursor = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    const next = cursor[key];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      cursor[key] = {};
    }
    cursor = cursor[key] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1]] = value;
}

function unsetNestedPath(root: Record<string, unknown>, parts: string[]): void {
  let cursor = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const next = cursor[parts[i]];
    if (!next || typeof next !== 'object' || Array.isArray(next)) return;
    cursor = next as Record<string, unknown>;
  }
  delete cursor[parts[parts.length - 1]];
}

function applyPolicyChange(
  current: { banner?: unknown; terms?: unknown },
  change: PolicyAggregatePolicyChange,
): { banner: unknown; terms: unknown } {
  const doc: Record<string, unknown> = {};
  if (current.banner !== undefined) {
    doc.banner = structuredClone(current.banner);
  }
  if (current.terms !== undefined) {
    doc.terms = structuredClone(current.terms);
  }
  for (const [key, value] of Object.entries(change.$set)) {
    setNestedPath(doc, key.split('.'), value);
  }
  if (change.$unset) {
    for (const key of Object.keys(change.$unset)) {
      unsetNestedPath(doc, key.split('.'));
    }
  }
  return { banner: doc.banner, terms: doc.terms };
}

/**
 * Direct `pg` PostgreSQL adapter for {@link PolicyAggregatePort}
 * (`policy_lifecycle_commands`, `categories`, `policies`, `policy_category_sources`).
 */
export class PostgresPolicyAggregateAdapter extends PolicyAggregatePort {
  constructor(
    private readonly pool: PgConnection,
    private readonly schema?: string,
  ) {
    super();
  }

  private t(name: string) {
    return policyTable(name, this.schema);
  }

  inspectTransactionCapability(): Promise<PolicyTransactionCapability> {
    return inspectPostgresTransactionCapability(this.pool);
  }

  async expiredCommands(
    now: Date,
    limit: number,
  ): Promise<PolicyAggregateCommandRow[]> {
    if (limit <= 0) return [];
    const rows = await execOf(this.pool).query<Row>(pgSql`
      SELECT ${LIFECYCLE_COMMAND_SELECT}
      FROM ${this.t('policy_lifecycle_commands')}
      WHERE status = ANY(${['processing', 'compensating']})
        AND ${expiredLeaseSql(now)}
      LIMIT ${limit}
    `);
    return rows.map(asCommandRow);
  }

  async commandByRequestKey(
    requestKey: string,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${LIFECYCLE_COMMAND_SELECT}
      FROM ${this.t('policy_lifecycle_commands')}
      WHERE request_key = ${requestKey}
      LIMIT 1
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }

  async createCommand(
    command: PolicyAggregateNewCommand,
    tx: TransactionToken,
  ): Promise<void> {
    try {
      const now = toIsoUtc(new Date());
      await execOf(this.pool, tx).query(pgSql`
        INSERT INTO ${this.t('policy_lifecycle_commands')} (
          id,
          request_key,
          payload_hash,
          category_id,
          operation,
          status,
          attempt_token,
          lease_expires_at,
          attempts,
          created_at,
          updated_at
        ) VALUES (
          ${newIdHex()},
          ${command.request_key},
          ${command.payload_hash},
          ${toIdHex(command.category_id)},
          'aggregate-save',
          ${command.status},
          ${command.attempt_token},
          ${toIsoUtc(command.lease_expires_at)}::timestamptz,
          ${command.attempts},
          ${now}::timestamptz,
          ${now}::timestamptz
        )
      `);
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async failExpiredAttempt(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    lastError: string,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_lifecycle_commands')}
      SET status = 'failed',
          last_error = ${lastError},
          lease_expires_at = NULL,
          updated_at = ${toIsoUtc(new Date())}::timestamptz
      WHERE ${fenceSql(fence)}
        AND status = 'processing'
        AND ${expiredLeaseSql(now)}
      RETURNING ${LIFECYCLE_COMMAND_SELECT}
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }

  async reclaimExpiredAttempt(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    claim: PolicyAggregateAttemptClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_lifecycle_commands')}
      SET attempt_token = ${claim.attempt_token},
          lease_expires_at = ${toIsoUtc(claim.lease_expires_at)}::timestamptz,
          compensation_token = NULL,
          compensation_claimed_at = NULL,
          last_error = NULL,
          attempts = attempts + 1,
          updated_at = ${toIsoUtc(new Date())}::timestamptz
      WHERE ${fenceSql(fence)}
        AND status = 'processing'
        AND ${expiredLeaseSql(now)}
        AND ${carriesNoMediaSql()}
      RETURNING ${LIFECYCLE_COMMAND_SELECT}
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }

  async reclaimFailedAttempt(
    fence: PolicyAggregateAttemptFence,
    claim: PolicyAggregateAttemptClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_lifecycle_commands')}
      SET status = 'processing',
          attempt_token = ${claim.attempt_token},
          lease_expires_at = ${toIsoUtc(claim.lease_expires_at)}::timestamptz,
          compensation_token = NULL,
          compensation_claimed_at = NULL,
          last_error = NULL,
          attempts = attempts + 1,
          updated_at = ${toIsoUtc(new Date())}::timestamptz
      WHERE ${fenceSql(fence)}
        AND status = 'failed'
        AND ${carriesNoMediaSql()}
      RETURNING ${LIFECYCLE_COMMAND_SELECT}
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }

  async beginCompensation(
    fence: PolicyAggregateAttemptFence,
    claim: PolicyAggregateCompensationClaim,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_lifecycle_commands')}
      SET status = 'compensating',
          compensation_token = ${claim.compensation_token},
          last_error = ${claim.last_error},
          lease_expires_at = ${toIsoUtc(claim.lease_expires_at)}::timestamptz,
          compensation_claimed_at = NULL,
          updated_at = ${toIsoUtc(new Date())}::timestamptz
      WHERE ${fenceSql(fence)}
        AND status = 'processing'
      RETURNING ${LIFECYCLE_COMMAND_SELECT}
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }

  async moveExpiredToCompensation(
    fence: PolicyAggregateAttemptFence,
    now: Date,
    claim: PolicyAggregateCompensationClaim,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_lifecycle_commands')}
      SET status = 'compensating',
          compensation_token = ${claim.compensation_token},
          last_error = ${claim.last_error},
          lease_expires_at = ${toIsoUtc(claim.lease_expires_at)}::timestamptz,
          compensation_claimed_at = NULL,
          updated_at = ${toIsoUtc(new Date())}::timestamptz
      WHERE ${fenceSql(fence)}
        AND status = 'processing'
        AND ${expiredLeaseSql(now)}
        AND ${carriesMediaSql()}
      RETURNING ${LIFECYCLE_COMMAND_SELECT}
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }

  async renewExpiredCompensation(
    fence: PolicyAggregateAttemptFence,
    compensationToken: string,
    now: Date,
    renewal: PolicyAggregateCompensationRenewal,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateCommandRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_lifecycle_commands')}
      SET compensation_token = ${renewal.compensation_token},
          lease_expires_at = ${toIsoUtc(renewal.lease_expires_at)}::timestamptz,
          compensation_claimed_at = NULL,
          updated_at = ${toIsoUtc(new Date())}::timestamptz
      WHERE ${fenceSql(fence)}
        AND status = 'compensating'
        AND compensation_token = ${compensationToken}
        AND ${expiredLeaseSql(now)}
      RETURNING ${LIFECYCLE_COMMAND_SELECT}
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }

  async activeCategory(
    categoryId: string,
  ): Promise<PolicyAggregateStoredRow | null> {
    const rows = await execOf(this.pool).query<Row>(pgSql`
      SELECT ${CATEGORY_SELECT}
      FROM ${this.t('categories')}
      WHERE id = ${normalizeIdForLookup(categoryId)}
        AND ${activeCategorySql()}
      LIMIT 1
    `);
    return rows[0] ? asStoredRow(decodeCategoryRow(rows[0])) : null;
  }

  async categoryPolicy(
    categoryId: string,
  ): Promise<PolicyAggregateStoredRow | null> {
    const rows = await execOf(this.pool).query<Row>(pgSql`
      SELECT ${POLICY_SELECT}
      FROM ${this.t('policies')}
      WHERE category_id = ${normalizeIdForLookup(categoryId)}
      LIMIT 1
    `);
    return rows[0] ? asStoredRow(decodePolicyRow(rows[0])) : null;
  }

  async tombstonedSource(
    sourceKey: string,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${SOURCE_SELECT}
      FROM ${this.t('policy_category_sources')}
      WHERE source_key = ${sourceKey}
        AND tombstoned = true
      LIMIT 1
    `);
    return rows[0] ? asStoredRow(decodeSourceRow(rows[0])) : null;
  }

  async activeSourceOfAnotherCategory(
    sourceKey: string,
    categoryId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null> {
    const excludeClause = categoryId
      ? pgSql`AND category_id <> ${normalizeIdForLookup(categoryId)}`
      : pgSql``;
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${SOURCE_SELECT}
      FROM ${this.t('policy_category_sources')}
      WHERE source_key = ${sourceKey}
        AND active = true
        ${excludeClause}
      LIMIT 1
    `);
    return rows[0] ? asStoredRow(decodeSourceRow(rows[0])) : null;
  }

  async activeCategoryNamed(
    nameNormalized: string,
    excludeId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateStoredRow | null> {
    const excludeClause = excludeId
      ? pgSql`AND id <> ${normalizeIdForLookup(excludeId)}`
      : pgSql``;
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${CATEGORY_SELECT}
      FROM ${this.t('categories')}
      WHERE ${activeCategorySql()}
        AND name_normalized_kind = 'string'
        AND name_normalized = ${nameNormalized}
        ${excludeClause}
      LIMIT 1
    `);
    return rows[0] ? asStoredRow(decodeCategoryRow(rows[0])) : null;
  }

  async activeLegacyCategoryNames(
    excludeId: string | null,
    tx: TransactionToken | null,
  ): Promise<PolicyAggregateLegacyCategoryName[]> {
    const excludeClause = excludeId
      ? pgSql`AND id <> ${normalizeIdForLookup(excludeId)}`
      : pgSql``;
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT id, name
      FROM ${this.t('categories')}
      WHERE ${activeCategorySql()}
        AND name_normalized_kind IS NULL
        ${excludeClause}
    `);
    return rows.map((row) => ({
      _id: String(row.id),
      ...(row.name !== null && row.name !== undefined
        ? { name: row.name }
        : {}),
    }));
  }

  async ownedCommand(
    fence: PolicyAggregateAttemptFence,
    upload: PolicyAggregateCommandUpload | null,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const mediaFilter = upload
      ? pgSql`AND upload_state = 'confirmed'
              AND planned_asset ->> 'object_key' = ${upload.object_key}`
      : pgSql`AND ${carriesNoMediaSql()}`;
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${LIFECYCLE_COMMAND_SELECT}
      FROM ${this.t('policy_lifecycle_commands')}
      WHERE ${fenceSql(fence)}
        AND status = 'processing'
        ${mediaFilter}
      LIMIT 1
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }

  async activeCategoryInRun(
    categoryId: string,
    tx: TransactionToken,
  ): Promise<PolicyAggregateStoredRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${CATEGORY_SELECT}
      FROM ${this.t('categories')}
      WHERE id = ${normalizeIdForLookup(categoryId)}
        AND ${activeCategorySql()}
      LIMIT 1
    `);
    return rows[0] ? asStoredRow(decodeCategoryRow(rows[0])) : null;
  }

  async categoryPolicyInRun(
    categoryId: string,
    tx: TransactionToken,
  ): Promise<PolicyAggregateStoredRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${POLICY_SELECT}
      FROM ${this.t('policies')}
      WHERE category_id = ${normalizeIdForLookup(categoryId)}
      LIMIT 1
    `);
    return rows[0] ? asStoredRow(decodePolicyRow(rows[0])) : null;
  }

  async createCategory(
    category: PolicyAggregateNewCategory,
    tx: TransactionToken,
  ): Promise<PolicyAggregateStoredRow> {
    const norm = encodeNameNormalized(category.name_normalized);
    const icon = encodeIconKey(category.icon_key);
    try {
      const updatedAt = toIsoUtc(new Date());
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        INSERT INTO ${this.t('categories')} (
          id,
          name,
          name_normalized,
          name_normalized_kind,
          icon_key,
          icon_key_kind,
          lifecycle_status,
          lifecycle_status_kind,
          revision,
          revision_kind,
          banner,
          banner_asset,
          created_at,
          updated_at
        ) VALUES (
          ${toIdHex(category.category_id)},
          ${category.name},
          ${norm.name_normalized},
          ${norm.name_normalized_kind},
          ${icon.icon_key},
          ${icon.icon_key_kind},
          'active',
          'enum',
          1,
          'number',
          ${category.banner ? JSON.stringify(category.banner.url) : null}::jsonb,
          ${category.banner ? jsonParam(category.banner.asset) : null}::jsonb,
          ${updatedAt}::timestamptz,
          ${updatedAt}::timestamptz
        )
        RETURNING ${CATEGORY_SELECT}
      `);
      return asStoredRow(decodeCategoryRow(rows[0]));
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async editCategory(
    categoryId: string,
    edit: PolicyAggregateCategoryEdit,
    tx: TransactionToken,
  ): Promise<PolicyAggregateStoredRow | null> {
    const norm = encodeNameNormalized(edit.name_normalized);
    const icon = encodeIconKey(edit.icon_key);
    const bannerSet = edit.banner
      ? pgSql`, banner = ${JSON.stringify(edit.banner.url)}::jsonb, banner_asset = ${jsonParam(edit.banner.asset)}::jsonb`
      : pgSql``;
    try {
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        UPDATE ${this.t('categories')}
        SET name = ${edit.name},
            name_normalized = ${norm.name_normalized},
            name_normalized_kind = ${norm.name_normalized_kind},
            icon_key = ${icon.icon_key},
            icon_key_kind = ${icon.icon_key_kind},
            lifecycle_status = 'active',
            lifecycle_status_kind = 'enum',
            revision = coalesce(revision, 0) + 1,
            revision_kind = CASE WHEN coalesce(revision, 0) + 1 >= 1 THEN 'number' ELSE 'raw' END,
            updated_at = ${toIsoUtc(new Date())}::timestamptz
            ${bannerSet}
        WHERE id = ${normalizeIdForLookup(categoryId)}
          AND ${activeCategorySql()}
        RETURNING ${CATEGORY_SELECT}
      `);
      return rows[0] ? asStoredRow(decodeCategoryRow(rows[0])) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async savePolicy(
    categoryId: string,
    change: PolicyAggregatePolicyChange,
    tx: TransactionToken,
  ): Promise<PolicyAggregateStoredRow> {
    const exec = execOf(this.pool, tx);
    const policies = this.t('policies');
    const categoryIdHex = toIdHex(categoryId);
    try {
      const now = toIsoUtc(new Date());
      const existing = await exec.query<Row>(pgSql`
        SELECT ${POLICY_SELECT}
        FROM ${policies}
        WHERE category_id = ${categoryIdHex}
        LIMIT 1
      `);
      if (existing[0]) {
        const next = applyPolicyChange(
          {
            banner: decodeJsonValue(existing[0].banner),
            terms: decodeJsonValue(existing[0].terms),
          },
          change,
        );
        const updated = await exec.query<Row>(pgSql`
          UPDATE ${policies}
          SET banner = ${jsonParam(next.banner)}::jsonb,
              terms = ${jsonParam(next.terms)}::jsonb,
              updated_at = ${now}::timestamptz
          WHERE category_id = ${categoryIdHex}
          RETURNING ${POLICY_SELECT}
        `);
        return updated[0] ? asStoredRow(decodePolicyRow(updated[0])) : {};
      }
      const next = applyPolicyChange({}, change);
      const inserted = await exec.query<Row>(pgSql`
        INSERT INTO ${policies} (id, category_id, banner, terms, created_at, updated_at)
        VALUES (
          ${newIdHex()},
          ${categoryIdHex},
          ${jsonParam(next.banner)}::jsonb,
          ${jsonParam(next.terms)}::jsonb,
          ${now}::timestamptz,
          ${now}::timestamptz
        )
        RETURNING ${POLICY_SELECT}
      `);
      return inserted[0] ? asStoredRow(decodePolicyRow(inserted[0])) : {};
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async saveSource(
    categoryId: string,
    sourceKey: string,
    requestKey: string,
    tx: TransactionToken,
  ): Promise<void> {
    const exec = execOf(this.pool, tx);
    const sources = this.t('policy_category_sources');
    const categoryIdHex = toIdHex(categoryId);
    try {
      const now = toIsoUtc(new Date());
      const updated = await exec.query<Row>(pgSql`
        UPDATE ${sources}
        SET request_key = ${requestKey},
            active = true,
            updated_at = ${now}::timestamptz
        WHERE category_id = ${categoryIdHex}
          AND source = 'policy-admin'
          AND source_key = ${sourceKey}
        RETURNING id
      `);
      if (updated.length > 0) return;
      await exec.query(pgSql`
        INSERT INTO ${sources} (
          id,
          category_id,
          source,
          source_key,
          request_key,
          active,
          tombstoned,
          revision,
          created_at,
          updated_at
        ) VALUES (
          ${newIdHex()},
          ${categoryIdHex},
          'policy-admin',
          ${sourceKey},
          ${requestKey},
          true,
          false,
          1,
          ${now}::timestamptz,
          ${now}::timestamptz
        )
      `);
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async commitCommand(
    fence: PolicyAggregateAttemptFence,
    upload: PolicyAggregateCommandUpload | null,
    response: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const uploadFilter = upload
      ? pgSql`AND upload_state = 'confirmed'
              AND planned_asset ->> 'object_key' = ${upload.object_key}`
      : pgSql``;
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_lifecycle_commands')}
      SET status = 'committed',
          response = ${JSON.stringify(response)}::jsonb,
          lease_expires_at = NULL,
          compensation_token = NULL,
          compensation_claimed_at = NULL,
          last_error = NULL,
          updated_at = ${toIsoUtc(new Date())}::timestamptz
      WHERE ${fenceSql(fence)}
        AND status = 'processing'
        ${uploadFilter}
      RETURNING ${LIFECYCLE_COMMAND_SELECT}
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }

  async planUpload(
    fence: PolicyAggregateAttemptFence,
    plan: PolicyAggregateUploadPlan,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_lifecycle_commands')}
      SET planned_asset = ${jsonParam(plan.asset)}::jsonb,
          upload_state = 'planned',
          lease_expires_at = ${toIsoUtc(plan.lease_expires_at)}::timestamptz,
          updated_at = ${toIsoUtc(new Date())}::timestamptz
      WHERE ${fenceSql(fence)}
        AND status = 'processing'
        AND ${carriesNoMediaSql()}
      RETURNING ${LIFECYCLE_COMMAND_SELECT}
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }

  async confirmUpload(
    fence: PolicyAggregateAttemptFence,
    upload: PolicyAggregateCommandUpload,
    leaseExpiresAt: Date,
    tx: TransactionToken,
  ): Promise<PolicyAggregateCommandRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_lifecycle_commands')}
      SET upload_state = 'confirmed',
          lease_expires_at = ${toIsoUtc(leaseExpiresAt)}::timestamptz,
          updated_at = ${toIsoUtc(new Date())}::timestamptz
      WHERE ${fenceSql(fence)}
        AND status = 'processing'
        AND upload_state = 'planned'
        AND planned_asset ->> 'object_key' = ${upload.object_key}
      RETURNING ${LIFECYCLE_COMMAND_SELECT}
    `);
    return rows[0] ? asCommandRow(rows[0]) : null;
  }
}
