import {
  pgSql,
  type PgConnection,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AUTOMATIC_CLEANUP_REASONS,
  PolicyMediaCleanupPort,
  type PolicyLifecycleCompensation,
  type PolicyMediaCleanupAsset,
  type PolicyMediaCleanupFence,
  type PolicyMediaCleanupJournalEntry,
  type PolicyMediaCleanupOwnerProof,
  type PolicyMediaCleanupReason,
  type PolicyMediaCleanupRow,
  type PolicyMediaWriteCompensation,
} from './policy-media-cleanup.port';
import {
  decodeJsonValue,
  decodeLifecycleCommandRow,
  decodeWriteCommandRow,
  execOf,
  fromUtcIso,
  LIFECYCLE_COMMAND_SELECT,
  newIdHex,
  policyTable,
  rethrowTxOrRaw,
  toIdHex,
  toIsoUtc,
  utcCol,
  WRITE_COMMAND_SELECT,
  type Row,
} from './policy-postgres.helpers';

const CLEANUP_SELECT = pgSql`id, category_id, owner_type, owner_id, request_key, payload_hash, attempt_token, reason, asset, status, attempts, reconciliation_required, worker_token, ${utcCol('lease_expires_at')}, last_error, ${utcCol('deleted_at')}, ${utcCol('created_at')}, ${utcCol('updated_at')}`;
const HEX_24 = /^[0-9a-f]{24}$/i;

function normalizeIdForFence(value: unknown): string {
  if (typeof value === 'string' && !HEX_24.test(value)) {
    return value;
  }
  try {
    return toIdHex(value);
  } catch {
    return String(value);
  }
}

function decodeCleanupRow(row: Row): PolicyMediaCleanupRow {
  const out: PolicyMediaCleanupRow = {
    _id: String(row.id),
    request_key: String(row.request_key),
    payload_hash: String(row.payload_hash),
    attempt_token: String(row.attempt_token),
    reason: row.reason as PolicyMediaCleanupReason,
    asset: decodeJsonValue(row.asset) as PolicyMediaCleanupAsset,
    status: row.status as 'pending' | 'deleted',
    attempts: Number(row.attempts),
  };
  if (row.category_id !== null && row.category_id !== undefined) {
    out.category_id = String(row.category_id);
  }
  if (row.owner_type !== null && row.owner_type !== undefined) {
    out.owner_type = row.owner_type as PolicyMediaCleanupRow['owner_type'];
  }
  if (row.owner_id !== null && row.owner_id !== undefined) {
    out.owner_id = String(row.owner_id);
  }
  if (
    row.reconciliation_required !== null &&
    row.reconciliation_required !== undefined
  ) {
    out.reconciliation_required = Boolean(row.reconciliation_required);
  }
  if (row.worker_token !== null && row.worker_token !== undefined) {
    out.worker_token = String(row.worker_token);
  }
  const leaseAt = fromUtcIso(row.lease_expires_at);
  if (leaseAt !== undefined) out.lease_expires_at = leaseAt;
  if (row.last_error !== null && row.last_error !== undefined) {
    out.last_error = String(row.last_error);
  }
  const deletedAt = fromUtcIso(row.deleted_at);
  if (deletedAt !== undefined) out.deleted_at = deletedAt;
  const createdAt = fromUtcIso(row.created_at);
  const updatedAt = fromUtcIso(row.updated_at);
  if (createdAt !== undefined || updatedAt !== undefined) {
    Object.assign(out, {
      ...(createdAt !== undefined ? { createdAt } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    });
  }
  return out;
}

function jsonFieldCondition(
  expr: PgSqlFragment,
  field: string,
  value: unknown,
): PgSqlFragment {
  if (value === undefined || value === null) {
    return pgSql`(${expr} -> ${field} IS NULL OR ${expr} -> ${field} = 'null'::jsonb)`;
  }
  return pgSql`${expr} ->> ${field} = ${String(value)}`;
}

function rowFenceSql(row: PolicyMediaCleanupFence): PgSqlFragment {
  return pgSql`id = ${normalizeIdForFence(row._id)}
    AND request_key = ${row.request_key}
    AND payload_hash = ${String(row.payload_hash)}
    AND attempt_token = ${row.attempt_token}
    AND reason = ${row.reason}
    AND status = 'pending'
    AND ${jsonFieldCondition(pgSql`asset`, 'object_key', row.asset?.object_key)}
    AND ${jsonFieldCondition(pgSql`asset`, 'url', row.asset?.url)}
    AND ${jsonFieldCondition(pgSql`asset`, 'sha256', row.asset?.sha256)}`;
}

function ownerStatuses(proof: PolicyMediaCleanupOwnerProof): string[] {
  return proof.owner === 'abandoned'
    ? ['compensating', 'failed']
    : ['committed'];
}

/**
 * Direct `pg` PostgreSQL adapter for {@link PolicyMediaCleanupPort}
 * (`policy_media_cleanup`, `policy_media_write_commands`, `policy_lifecycle_commands`).
 */
export class PostgresPolicyMediaCleanupAdapter extends PolicyMediaCleanupPort {
  constructor(
    private readonly pool: PgConnection,
    private readonly schema?: string,
  ) {
    super();
  }

  private t(name: string) {
    return policyTable(name, this.schema);
  }

  async journalOnce(
    entry: PolicyMediaCleanupJournalEntry,
    tx: TransactionToken | null,
  ): Promise<PolicyMediaCleanupRow | null> {
    const exec = execOf(this.pool, tx);
    const cleanupTable = this.t('policy_media_cleanup');
    const now = toIsoUtc(new Date());
    try {
      const ownerIdHex = toIdHex(entry.owner_id);
      const categoryIdHex = entry.owner_type === 'category' ? ownerIdHex : null;
      const inserted = await exec.query<Row>(pgSql`
        INSERT INTO ${cleanupTable} (
          id,
          category_id,
          owner_type,
          owner_id,
          request_key,
          payload_hash,
          attempt_token,
          reason,
          asset,
          status,
          attempts,
          reconciliation_required,
          last_error,
          created_at,
          updated_at
        ) VALUES (
          ${newIdHex()},
          ${categoryIdHex},
          ${entry.owner_type},
          ${ownerIdHex},
          ${entry.request_key},
          ${entry.payload_hash},
          ${entry.attempt_token},
          ${entry.reason},
          ${JSON.stringify(entry.asset)}::jsonb,
          'pending',
          0,
          ${entry.reconciliation_required},
          ${entry.last_error ?? null},
          ${now}::timestamptz,
          ${now}::timestamptz
        )
        ON CONFLICT (
          request_key,
          payload_hash,
          attempt_token,
          reason,
          (asset ->> 'object_key')
        )
        WHERE jsonb_typeof(asset -> 'object_key') = 'string'
        DO NOTHING
        RETURNING ${CLEANUP_SELECT}
      `);
      if (inserted[0]) return decodeCleanupRow(inserted[0]);

      const existing = await exec.query<Row>(pgSql`
        SELECT ${CLEANUP_SELECT}
        FROM ${cleanupTable}
        WHERE request_key = ${entry.request_key}
          AND payload_hash = ${entry.payload_hash}
          AND attempt_token = ${entry.attempt_token}
          AND reason = ${entry.reason}
          AND asset ->> 'object_key' = ${entry.asset.object_key}
        LIMIT 1
      `);
      return existing[0] ? decodeCleanupRow(existing[0]) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async pendingForRequest(
    requestKey: string,
  ): Promise<PolicyMediaCleanupRow[]> {
    const rows = await execOf(this.pool).query<Row>(pgSql`
      SELECT ${CLEANUP_SELECT}
      FROM ${this.t('policy_media_cleanup')}
      WHERE request_key = ${requestKey}
        AND status = 'pending'
        AND reconciliation_required = false
        AND reason = ANY(${[...AUTOMATIC_CLEANUP_REASONS]})
    `);
    return rows.map(decodeCleanupRow);
  }

  async pendingBatch(limit: number): Promise<PolicyMediaCleanupRow[]> {
    if (limit <= 0) return [];
    const rows = await execOf(this.pool).query<Row>(pgSql`
      SELECT ${CLEANUP_SELECT}
      FROM ${this.t('policy_media_cleanup')}
      WHERE status = 'pending'
        AND reconciliation_required = false
        AND reason = ANY(${[...AUTOMATIC_CLEANUP_REASONS]})
      LIMIT ${limit}
    `);
    return rows.map(decodeCleanupRow);
  }

  async lifecycleCommandOwns(
    proof: PolicyMediaCleanupOwnerProof,
  ): Promise<boolean> {
    const rows = await execOf(this.pool).query<Row>(pgSql`
      SELECT 1
      FROM ${this.t('policy_lifecycle_commands')}
      WHERE request_key = ${proof.owner_key}
        AND attempt_token = ${proof.owner_attempt_token}
        AND status = ANY(${ownerStatuses(proof)})
        AND planned_asset ->> 'owner_key' = ${proof.owner_key}
        AND planned_asset ->> 'owner_attempt_token' = ${proof.owner_attempt_token}
        AND planned_asset ->> 'object_key' = ${proof.object_key}
        AND planned_asset ->> 'url' = ${proof.url}
        AND ${jsonFieldCondition(pgSql`planned_asset`, 'sha256', proof.sha256)}
      LIMIT 1
    `);
    return rows.length > 0;
  }

  async mediaWriteCommandOwns(
    proof: PolicyMediaCleanupOwnerProof,
  ): Promise<boolean> {
    const rows = await execOf(this.pool).query<Row>(pgSql`
      SELECT 1
      FROM ${this.t('policy_media_write_commands')}
      WHERE status = ANY(${ownerStatuses(proof)})
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(planned_assets) = 'array'
              THEN planned_assets
              ELSE '[]'::jsonb
            END
          ) AS el
          WHERE el -> 'asset' ->> 'owner_key' = ${proof.owner_key}
            AND el -> 'asset' ->> 'owner_attempt_token' = ${proof.owner_attempt_token}
            AND el -> 'asset' ->> 'object_key' = ${proof.object_key}
            AND el -> 'asset' ->> 'url' = ${proof.url}
            AND ${jsonFieldCondition(pgSql`el -> 'asset'`, 'sha256', proof.sha256)}
        )
      LIMIT 1
    `);
    return rows.length > 0;
  }

  async quarantine(
    row: PolicyMediaCleanupFence,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_media_cleanup')}
      SET reconciliation_required = true,
          last_error = ${lastError},
          attempts = attempts + 1,
          worker_token = NULL,
          lease_expires_at = NULL
      WHERE ${rowFenceSql(row)}
      RETURNING id
    `);
    return rows.length > 0;
  }

  async release(
    row: PolicyMediaCleanupFence,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_media_cleanup')}
      SET last_error = ${lastError},
          attempts = attempts + 1,
          worker_token = NULL,
          lease_expires_at = NULL
      WHERE ${rowFenceSql(row)}
      RETURNING id
    `);
    return rows.length > 0;
  }

  async stillPending(
    row: PolicyMediaCleanupFence,
    tx: TransactionToken,
  ): Promise<boolean> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT id
      FROM ${this.t('policy_media_cleanup')}
      WHERE ${rowFenceSql(row)}
      LIMIT 1
    `);
    return rows.length > 0;
  }

  async holdUntracked(
    row: PolicyMediaCleanupFence,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_media_cleanup')}
      SET reconciliation_required = true,
          last_error = ${lastError},
          attempts = attempts + 1
      WHERE ${rowFenceSql(row)}
      RETURNING id
    `);
    return rows.length > 0;
  }

  async noteReferenced(
    row: PolicyMediaCleanupFence,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_media_cleanup')}
      SET last_error = ${lastError},
          attempts = attempts + 1
      WHERE ${rowFenceSql(row)}
      RETURNING id
    `);
    return rows.length > 0;
  }

  async claimWorker(
    row: PolicyMediaCleanupFence,
    workerToken: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_media_cleanup')}
      SET worker_token = ${workerToken},
          attempts = attempts + 1
      WHERE ${rowFenceSql(row)}
      RETURNING id
    `);
    return rows.length > 0;
  }

  async completeDeleted(
    row: PolicyMediaCleanupFence,
    workerToken: string,
    deletedAt: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_media_cleanup')}
      SET status = 'deleted',
          deleted_at = ${toIsoUtc(deletedAt)}::timestamptz,
          reconciliation_required = false,
          worker_token = NULL,
          lease_expires_at = NULL,
          last_error = NULL
      WHERE ${rowFenceSql(row)}
        AND worker_token = ${workerToken}
      RETURNING id
    `);
    return rows.length > 0;
  }

  async releaseWorker(
    row: PolicyMediaCleanupFence,
    workerToken: string,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_media_cleanup')}
      SET last_error = ${lastError},
          worker_token = NULL,
          lease_expires_at = NULL
      WHERE ${rowFenceSql(row)}
        AND worker_token = ${workerToken}
      RETURNING id
    `);
    return rows.length > 0;
  }

  async compensatingMediaWrite(
    requestKey: string,
    compensationToken: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaWriteCompensation | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${WRITE_COMMAND_SELECT}
      FROM ${this.t('policy_media_write_commands')}
      WHERE request_key = ${requestKey}
        AND status = 'compensating'
        AND compensation_token = ${compensationToken}
      LIMIT 1
    `);
    return rows[0]
      ? (decodeWriteCommandRow(
          rows[0],
        ) as unknown as PolicyMediaWriteCompensation)
      : null;
  }

  async failMediaWrite(
    requestKey: string,
    compensationToken: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_media_write_commands')}
      SET status = 'failed',
          compensation_token = NULL,
          lease_expires_at = NULL
      WHERE request_key = ${requestKey}
        AND status = 'compensating'
        AND compensation_token = ${compensationToken}
      RETURNING id
    `);
    return rows.length > 0;
  }

  async compensatingLifecycle(
    requestKey: string,
    compensationToken: string,
    tx: TransactionToken,
  ): Promise<PolicyLifecycleCompensation | null> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      SELECT ${LIFECYCLE_COMMAND_SELECT}
      FROM ${this.t('policy_lifecycle_commands')}
      WHERE request_key = ${requestKey}
        AND status = 'compensating'
        AND compensation_token = ${compensationToken}
      LIMIT 1
    `);
    return rows[0]
      ? (decodeLifecycleCommandRow(
          rows[0],
        ) as unknown as PolicyLifecycleCompensation)
      : null;
  }

  async failLifecycle(
    requestKey: string,
    compensationToken: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const rows = await execOf(this.pool, tx).query<Row>(pgSql`
      UPDATE ${this.t('policy_lifecycle_commands')}
      SET status = 'failed',
          planned_asset = NULL,
          upload_state = NULL,
          compensation_token = NULL,
          compensation_claimed_at = NULL,
          lease_expires_at = NULL
      WHERE request_key = ${requestKey}
        AND status = 'compensating'
        AND compensation_token = ${compensationToken}
      RETURNING id
    `);
    return rows.length > 0;
  }
}
