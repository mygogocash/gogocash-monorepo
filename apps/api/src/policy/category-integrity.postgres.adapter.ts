import {
  isPgUniqueViolation,
  pgSql,
  type PgConnection,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  CategoryIntegrityPort,
  type CategoryInsert,
  type CategoryIntegrityLatchRow,
  type CategoryMetadataChange,
  type CategoryNamesRow,
  type CategoryRetirement,
  type CategoryRow,
  type CategorySourceRow,
  type InvolveAliasReservation,
  type InvolveTombstoneReservation,
  type LegacyAliasReservation,
  type LegacyCategoryCreate,
  type LifecycleCommandInsert,
  type LifecycleCommandOwner,
  type LifecycleCommandRow,
} from './category-integrity.port';
import { CATEGORY_INTEGRITY_STATE_KEY } from './policy-integrity-fence.service';
import {
  CATEGORY_SELECT,
  decodeCategoryRow,
  decodeJsonValue,
  decodeLifecycleCommandRow,
  decodeSourceRow,
  encodeNameNormalized,
  execOf,
  fromUtcIso,
  LIFECYCLE_COMMAND_SELECT,
  newIdHex,
  policyTable,
  rethrowTxOrRaw,
  SOURCE_SELECT,
  toIdHex,
  toIsoUtc,
  utcCol,
  type Row,
} from './policy-postgres.helpers';

const HEX_24 = /^[0-9a-f]{24}$/i;

function normalizeIdForLookup(value: unknown): string {
  if (typeof value === 'string' && !HEX_24.test(value)) {
    return value;
  }
  try {
    return toIdHex(value);
  } catch {
    return String(value);
  }
}

function asCategoryRow(row: Row): CategoryRow {
  return decodeCategoryRow(row) as unknown as CategoryRow;
}

function asSourceRow(row: Row): CategorySourceRow {
  return decodeSourceRow(row) as unknown as CategorySourceRow;
}

function asLifecycleRow(row: Row): LifecycleCommandRow {
  return decodeLifecycleCommandRow(row) as unknown as LifecycleCommandRow;
}

function decodeStateRow(row: Row): CategoryIntegrityLatchRow {
  const out: CategoryIntegrityLatchRow = {
    _id: String(row.id),
    key: row.key,
    migration_version: Number(row.migration_version),
    status: row.status,
    write_epoch: Number(row.write_epoch),
  };
  const appliedAt = fromUtcIso(row.applied_at);
  if (appliedAt !== undefined) out.applied_at = appliedAt;
  if (
    row.migration_attempt_token !== null &&
    row.migration_attempt_token !== undefined
  ) {
    out.migration_attempt_token = row.migration_attempt_token;
  }
  const leaseAt = fromUtcIso(row.migration_lease_expires_at);
  if (leaseAt !== undefined) out.migration_lease_expires_at = leaseAt;
  if (row.counts !== null && row.counts !== undefined) {
    out.counts = decodeJsonValue(row.counts);
  }
  if (row.quarantine !== null && row.quarantine !== undefined) {
    out.quarantine = decodeJsonValue(row.quarantine);
  }
  if (row.last_error !== null && row.last_error !== undefined) {
    out.last_error = row.last_error;
  }
  const createdAt = fromUtcIso(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = fromUtcIso(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

function expectedRevisionSql(expectedRevision: unknown): PgSqlFragment {
  if (typeof expectedRevision === 'number') {
    return pgSql`revision_kind IN ('number', 'raw') AND revision = ${expectedRevision}`;
  }
  if (typeof expectedRevision === 'string') {
    const trimmed = expectedRevision.trim();
    const numeric = trimmed === '' ? Number.NaN : Number(trimmed);
    if (Number.isFinite(numeric)) {
      return pgSql`revision_kind IN ('number', 'raw') AND revision = ${numeric}`;
    }
    return pgSql`false`;
  }
  if (expectedRevision === undefined || expectedRevision === null) {
    return pgSql`revision_kind IS NULL`;
  }
  return pgSql`false`;
}

function revisionFilterSql(
  categoryId: unknown,
  lifecycleStatus: 'active' | 'retired',
  expectedRevision: number,
): PgSqlFragment {
  return pgSql`id = ${normalizeIdForLookup(categoryId)}
    AND lifecycle_status_kind IN ('enum', 'raw')
    AND lifecycle_status = ${lifecycleStatus}
    AND ${expectedRevisionSql(expectedRevision)}`;
}

/**
 * Direct `pg` PostgreSQL adapter for {@link CategoryIntegrityPort}
 * (`policy_integrity_states`, `categories`, `offers`, `policy_category_sources`,
 * `policies`, `policy_lifecycle_commands`).
 */
export class PostgresCategoryIntegrityAdapter extends CategoryIntegrityPort {
  constructor(
    private readonly pool: PgConnection,
    private readonly schema?: string,
  ) {
    super();
  }

  private t(name: string) {
    return policyTable(name, this.schema);
  }

  async activationLatch(): Promise<CategoryIntegrityLatchRow | null> {
    const rows = await execOf(this.pool).query<Row>(pgSql`
      SELECT id, key, migration_version, status, ${utcCol('applied_at')},
             migration_attempt_token, ${utcCol('migration_lease_expires_at')},
             counts, quarantine, last_error, write_epoch,
             ${utcCol('created_at')}, ${utcCol('updated_at')}
      FROM ${this.t('policy_integrity_states')}
      WHERE key = ${CATEGORY_INTEGRITY_STATE_KEY}
      LIMIT 1
    `);
    return rows[0] ? decodeStateRow(rows[0]) : null;
  }

  async categoryNames(
    categoryId: unknown,
    tx?: TransactionToken,
  ): Promise<CategoryNamesRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT id, name, name_normalized, name_normalized_kind
      FROM ${this.t('categories')}
      WHERE id = ${normalizeIdForLookup(categoryId)}
      LIMIT 1
    `);
    const row = rows[0];
    if (!row) return null;
    const out: CategoryNamesRow = { _id: String(row.id) };
    if (row.name !== null && row.name !== undefined) {
      out.name = String(row.name);
    }
    if (row.name_normalized_kind === 'string') {
      out.name_normalized = row.name_normalized;
    } else if (row.name_normalized_kind === 'null') {
      out.name_normalized = null;
    }
    return out;
  }

  async aliasKeys(
    categoryId: unknown,
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT DISTINCT source_key
      FROM ${this.t('policy_category_sources')}
      WHERE category_id = ${normalizeIdForLookup(categoryId)}
    `);
    return rows.map((row) => row.source_key);
  }

  async offerIdsByPolicyCategory(
    categoryIdText: string,
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT DISTINCT id
      FROM ${this.t('offers')}
      WHERE policy_category_id = ${categoryIdText}
    `);
    return rows.map((row) => String(row.id));
  }

  async offerIdsByNormalizedCategory(
    keys: string[],
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    if (keys.length === 0) return [];
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT DISTINCT id
      FROM ${this.t('offers')}
      WHERE categories_normalized = ANY(${keys})
    `);
    return rows.map((row) => String(row.id));
  }

  async createLegacyCategory(name: string): Promise<LegacyCategoryCreate> {
    try {
      const now = toIsoUtc(new Date());
      const rows = await execOf(this.pool).query<Row>(pgSql`
        INSERT INTO ${this.t('categories')} (
          id,
          name,
          lifecycle_status,
          lifecycle_status_kind,
          revision,
          revision_kind,
          created_at,
          updated_at
        ) VALUES (
          ${newIdHex()},
          ${name},
          'active',
          'enum',
          1,
          'number',
          ${now}::timestamptz,
          ${now}::timestamptz
        )
        RETURNING ${CATEGORY_SELECT}
      `);
      return { outcome: 'created', category: asCategoryRow(rows[0]) };
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        return { outcome: 'duplicate' };
      }
      throw error;
    }
  }

  async categoryByNormalizedName(
    normalized: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${CATEGORY_SELECT}
      FROM ${this.t('categories')}
      WHERE name_normalized_kind = 'string'
        AND name_normalized = ${normalized}
      LIMIT 1
    `);
    return rows[0] ? asCategoryRow(rows[0]) : null;
  }

  async aliasByKey(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${SOURCE_SELECT}
      FROM ${this.t('policy_category_sources')}
      WHERE source_key = ${sourceKey}
      LIMIT 1
    `);
    return rows[0] ? asSourceRow(rows[0]) : null;
  }

  async insertCategory(
    category: CategoryInsert,
    tx: TransactionToken,
  ): Promise<CategoryRow> {
    const norm = encodeNameNormalized(category.name_normalized);
    try {
      const now = toIsoUtc(new Date());
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        INSERT INTO ${this.t('categories')} (
          id,
          name,
          name_normalized,
          name_normalized_kind,
          lifecycle_status,
          lifecycle_status_kind,
          revision,
          revision_kind,
          created_at,
          updated_at
        ) VALUES (
          ${toIdHex(category._id)},
          ${category.name},
          ${norm.name_normalized},
          ${norm.name_normalized_kind},
          ${category.lifecycle_status},
          'enum',
          ${category.revision},
          'number',
          ${now}::timestamptz,
          ${now}::timestamptz
        )
        RETURNING ${CATEGORY_SELECT}
      `);
      return asCategoryRow(rows[0]);
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async reserveLegacyAlias(
    reservation: LegacyAliasReservation,
    tx: TransactionToken,
  ): Promise<void> {
    try {
      const now = toIsoUtc(new Date());
      await execOf(this.pool, tx).query(pgSql`
        INSERT INTO ${this.t('policy_category_sources')} (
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
          ${toIdHex(reservation.category_id)},
          'legacy',
          ${reservation.source_key},
          ${reservation.request_key},
          true,
          false,
          1,
          ${now}::timestamptz,
          ${now}::timestamptz
        )
        ON CONFLICT (source, source_key) DO NOTHING
      `);
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async activeCategory(
    categoryId: unknown,
    tx?: TransactionToken,
  ): Promise<CategoryRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${CATEGORY_SELECT}
      FROM ${this.t('categories')}
      WHERE id = ${normalizeIdForLookup(categoryId)}
        AND lifecycle_status_kind IN ('enum', 'raw')
        AND lifecycle_status = 'active'
      LIMIT 1
    `);
    return rows[0] ? asCategoryRow(rows[0]) : null;
  }

  async otherCategoryByNormalizedName(
    categoryId: unknown,
    normalized: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${CATEGORY_SELECT}
      FROM ${this.t('categories')}
      WHERE id <> ${normalizeIdForLookup(categoryId)}
        AND name_normalized_kind = 'string'
        AND name_normalized = ${normalized}
      LIMIT 1
    `);
    return rows[0] ? asCategoryRow(rows[0]) : null;
  }

  async tombstonedAlias(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${SOURCE_SELECT}
      FROM ${this.t('policy_category_sources')}
      WHERE source_key = ${sourceKey}
        AND tombstoned = true
      LIMIT 1
    `);
    return rows[0] ? asSourceRow(rows[0]) : null;
  }

  async inactiveAlias(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${SOURCE_SELECT}
      FROM ${this.t('policy_category_sources')}
      WHERE source_key = ${sourceKey}
        AND active = false
      LIMIT 1
    `);
    return rows[0] ? asSourceRow(rows[0]) : null;
  }

  async aliasOfAnotherCategory(
    sourceKey: string,
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${SOURCE_SELECT}
      FROM ${this.t('policy_category_sources')}
      WHERE source_key = ${sourceKey}
        AND category_id <> ${normalizeIdForLookup(categoryId)}
      LIMIT 1
    `);
    return rows[0] ? asSourceRow(rows[0]) : null;
  }

  async updateCategoryMetadata(
    categoryId: unknown,
    expectedRevision: unknown,
    change: CategoryMetadataChange,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const assignments: PgSqlFragment[] = [
      pgSql`revision = COALESCE(revision, 0) + 1`,
      pgSql`revision_text = NULL`,
      pgSql`revision_kind = CASE WHEN COALESCE(revision, 0) + 1 >= 1 THEN 'number' ELSE 'raw' END`,
      pgSql`updated_at = ${toIsoUtc(new Date())}::timestamptz`,
    ];
    if (change.set.name !== undefined) {
      assignments.push(pgSql`name = ${change.set.name}`);
    }
    if (change.set.name_normalized !== undefined) {
      const norm = encodeNameNormalized(change.set.name_normalized);
      assignments.push(
        pgSql`name_normalized = ${norm.name_normalized}, name_normalized_kind = ${norm.name_normalized_kind}`,
      );
    } else if ('name_normalized' in change.unset) {
      assignments.push(
        pgSql`name_normalized = NULL, name_normalized_kind = NULL`,
      );
    }
    if (change.set.image !== undefined) {
      assignments.push(
        pgSql`image = ${JSON.stringify(change.set.image)}::jsonb`,
      );
    } else if ('image' in change.unset) {
      assignments.push(pgSql`image = NULL`);
    }
    if ('image_asset' in change.unset) {
      assignments.push(pgSql`image_asset = NULL`);
    }
    if (change.set.banner !== undefined) {
      assignments.push(
        pgSql`banner = ${JSON.stringify(change.set.banner)}::jsonb`,
      );
    } else if ('banner' in change.unset) {
      assignments.push(pgSql`banner = NULL`);
    }
    if ('banner_asset' in change.unset) {
      assignments.push(pgSql`banner_asset = NULL`);
    }
    try {
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        UPDATE ${this.t('categories')}
        SET ${assignments.reduce((acc, cur, idx) =>
          idx === 0 ? cur : pgSql`${acc}, ${cur}`,
        )}
        WHERE id = ${normalizeIdForLookup(categoryId)}
          AND lifecycle_status_kind IN ('enum', 'raw')
          AND lifecycle_status = 'active'
          AND ${expectedRevisionSql(expectedRevision)}
        RETURNING ${CATEGORY_SELECT}
      `);
      return rows[0] ? asCategoryRow(rows[0]) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async touchActiveCategory(
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    try {
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        UPDATE ${this.t('categories')}
        SET revision = revision + 1,
            revision_kind = 'number',
            updated_at = ${toIsoUtc(new Date())}::timestamptz
        WHERE id = ${normalizeIdForLookup(categoryId)}
          AND lifecycle_status_kind IN ('enum', 'raw')
          AND lifecycle_status = 'active'
          AND revision_kind = 'number'
          AND revision >= 1
        RETURNING ${CATEGORY_SELECT}
      `);
      return rows[0] ? asCategoryRow(rows[0]) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async touchActiveCategoryByName(
    normalized: string,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    try {
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        UPDATE ${this.t('categories')}
        SET revision = revision + 1,
            revision_kind = 'number',
            updated_at = ${toIsoUtc(new Date())}::timestamptz
        WHERE name_normalized_kind = 'string'
          AND name_normalized = ${normalized}
          AND lifecycle_status_kind IN ('enum', 'raw')
          AND lifecycle_status = 'active'
          AND revision_kind = 'number'
          AND revision >= 1
        RETURNING ${CATEGORY_SELECT}
      `);
      return rows[0] ? asCategoryRow(rows[0]) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async retainedAlias(
    sourceKey: string,
    tx: TransactionToken,
  ): Promise<CategorySourceRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${SOURCE_SELECT}
      FROM ${this.t('policy_category_sources')}
      WHERE source_key = ${sourceKey}
        AND active = true
        AND tombstoned = false
      LIMIT 1
    `);
    return rows[0] ? asSourceRow(rows[0]) : null;
  }

  async bumpCategoryRevision(
    categoryId: unknown,
    expectedRevision: number,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    try {
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        UPDATE ${this.t('categories')}
        SET revision = revision + 1,
            revision_kind = CASE WHEN revision + 1 >= 1 THEN 'number' ELSE 'raw' END,
            updated_at = ${toIsoUtc(new Date())}::timestamptz
        WHERE ${revisionFilterSql(categoryId, 'active', expectedRevision)}
        RETURNING ${CATEGORY_SELECT}
      `);
      return rows[0] ? asCategoryRow(rows[0]) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async retireCategoryAliases(
    categoryId: unknown,
    retiredAt: Date,
    tx: TransactionToken,
  ): Promise<void> {
    try {
      await execOf(this.pool, tx).query(pgSql`
        UPDATE ${this.t('policy_category_sources')}
        SET active = false,
            tombstoned = true,
            retired_at = ${toIsoUtc(retiredAt)}::timestamptz,
            revision = revision + 1,
            updated_at = ${toIsoUtc(new Date())}::timestamptz
        WHERE category_id = ${normalizeIdForLookup(categoryId)}
      `);
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async reserveInvolveAlias(
    reservation: InvolveAliasReservation,
    tx: TransactionToken,
  ): Promise<void> {
    try {
      const now = toIsoUtc(new Date());
      await execOf(this.pool, tx).query(pgSql`
        INSERT INTO ${this.t('policy_category_sources')} (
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
          ${toIdHex(reservation.category_id)},
          'involve',
          ${reservation.source_key},
          ${reservation.request_key},
          true,
          false,
          1,
          ${now}::timestamptz,
          ${now}::timestamptz
        )
        ON CONFLICT (source, source_key) DO NOTHING
      `);
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async reserveInvolveTombstone(
    reservation: InvolveTombstoneReservation,
    tx: TransactionToken,
  ): Promise<void> {
    try {
      const now = toIsoUtc(new Date());
      await execOf(this.pool, tx).query(pgSql`
        INSERT INTO ${this.t('policy_category_sources')} (
          id,
          category_id,
          source,
          source_key,
          request_key,
          active,
          tombstoned,
          revision,
          retired_at,
          created_at,
          updated_at
        ) VALUES (
          ${newIdHex()},
          ${toIdHex(reservation.category_id)},
          'involve',
          ${reservation.source_key},
          ${reservation.request_key},
          false,
          true,
          1,
          ${toIsoUtc(reservation.retired_at)}::timestamptz,
          ${now}::timestamptz,
          ${now}::timestamptz
        )
        ON CONFLICT (source, source_key) DO NOTHING
      `);
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async lifecycleCommand(
    requestKey: string,
    tx?: TransactionToken,
  ): Promise<LifecycleCommandRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${LIFECYCLE_COMMAND_SELECT}
      FROM ${this.t('policy_lifecycle_commands')}
      WHERE request_key = ${requestKey}
      LIMIT 1
    `);
    return rows[0] ? asLifecycleRow(rows[0]) : null;
  }

  async categoryAtRevision(
    categoryId: unknown,
    lifecycleStatus: 'active' | 'retired',
    expectedRevision: number,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${CATEGORY_SELECT}
      FROM ${this.t('categories')}
      WHERE ${revisionFilterSql(categoryId, lifecycleStatus, expectedRevision)}
      LIMIT 1
    `);
    return rows[0] ? asCategoryRow(rows[0]) : null;
  }

  async categoryById(
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${CATEGORY_SELECT}
      FROM ${this.t('categories')}
      WHERE id = ${normalizeIdForLookup(categoryId)}
      LIMIT 1
    `);
    return rows[0] ? asCategoryRow(rows[0]) : null;
  }

  async insertLifecycleCommand(
    command: LifecycleCommandInsert,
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
          attempts,
          created_at,
          updated_at
        ) VALUES (
          ${newIdHex()},
          ${command.request_key},
          ${command.payload_hash},
          ${toIdHex(command.category_id)},
          ${command.operation},
          ${command.status},
          ${command.attempt_token},
          ${command.attempts},
          ${now}::timestamptz,
          ${now}::timestamptz
        )
      `);
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async commitLifecycleCommand(
    owner: LifecycleCommandOwner,
    response: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<LifecycleCommandRow | null> {
    try {
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        UPDATE ${this.t('policy_lifecycle_commands')}
        SET status = 'committed',
            response = ${JSON.stringify(response)}::jsonb,
            updated_at = ${toIsoUtc(new Date())}::timestamptz
        WHERE request_key = ${owner.request_key}
          AND payload_hash = ${owner.payload_hash}
          AND operation = ${owner.operation}
          AND status = 'processing'
          AND attempt_token = ${owner.attempt_token}
        RETURNING ${LIFECYCLE_COMMAND_SELECT}
      `);
      return rows[0] ? asLifecycleRow(rows[0]) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async clearCategoryContent(
    categoryId: unknown,
    expectedRevision: number,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    try {
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        UPDATE ${this.t('categories')}
        SET banner = NULL,
            banner_asset = NULL,
            revision = revision + 1,
            revision_kind = CASE WHEN revision + 1 >= 1 THEN 'number' ELSE 'raw' END,
            updated_at = ${toIsoUtc(new Date())}::timestamptz
        WHERE ${revisionFilterSql(categoryId, 'active', expectedRevision)}
        RETURNING ${CATEGORY_SELECT}
      `);
      return rows[0] ? asCategoryRow(rows[0]) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async deleteCategoryPolicy(
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<number> {
    try {
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        DELETE FROM ${this.t('policies')}
        WHERE category_id = ${normalizeIdForLookup(categoryId)}
        RETURNING id
      `);
      return rows.length;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async retireCategory(
    categoryId: unknown,
    expectedRevision: number,
    retirement: CategoryRetirement,
    tx: TransactionToken,
  ): Promise<CategoryRow | null> {
    try {
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        UPDATE ${this.t('categories')}
        SET lifecycle_status = 'retired',
            lifecycle_status_kind = 'enum',
            retired_at = ${toIsoUtc(retirement.retired_at)}::timestamptz,
            retired_at_kind = 'date',
            purge_after = ${toIsoUtc(retirement.purge_after)}::timestamptz,
            purge_after_text = NULL,
            purge_after_kind = 'date',
            revision = revision + 1,
            revision_kind = CASE WHEN revision + 1 >= 1 THEN 'number' ELSE 'raw' END,
            updated_at = ${toIsoUtc(new Date())}::timestamptz
        WHERE ${revisionFilterSql(categoryId, 'active', expectedRevision)}
        RETURNING ${CATEGORY_SELECT}
      `);
      return rows[0] ? asCategoryRow(rows[0]) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async deleteCategoryPolicies(
    categoryId: unknown,
    tx: TransactionToken,
  ): Promise<void> {
    try {
      await execOf(this.pool, tx).query(pgSql`
        DELETE FROM ${this.t('policies')}
        WHERE category_id = ${normalizeIdForLookup(categoryId)}
      `);
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async purgeRetiredCategory(
    categoryId: unknown,
    expectedRevision: number,
    purgeBy: Date,
    tx: TransactionToken,
  ): Promise<number> {
    try {
      const rows = await execOf(this.pool, tx).query<Row>(pgSql`
        DELETE FROM ${this.t('categories')}
        WHERE ${revisionFilterSql(categoryId, 'retired', expectedRevision)}
          AND purge_after_kind = 'date'
          AND purge_after <= ${toIsoUtc(purgeBy)}::timestamptz
        RETURNING id
      `);
      return rows.length;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async purgeCategoryAliases(
    categoryId: unknown,
    purgedAt: Date,
    tx: TransactionToken,
  ): Promise<void> {
    try {
      await execOf(this.pool, tx).query(pgSql`
        UPDATE ${this.t('policy_category_sources')}
        SET active = false,
            tombstoned = true,
            purged_at = ${toIsoUtc(purgedAt)}::timestamptz,
            revision = revision + 1,
            updated_at = ${toIsoUtc(new Date())}::timestamptz
        WHERE category_id = ${normalizeIdForLookup(categoryId)}
      `);
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }
}
