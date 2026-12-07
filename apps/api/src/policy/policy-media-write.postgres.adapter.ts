import { pgSql, type PgConnection } from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  FAILED_ATTEMPT_CLAIMABLE_STATUSES,
  PolicyMediaWritePort,
  RECOVERABLE_MEDIA_WRITE_STATUSES,
  type PolicyMediaWriteCommandRow,
  type PolicyMediaWriteCompensationClaim,
  type PolicyMediaWriteJournalEntry,
  type PolicyMediaWriteRecoveryFence,
  type PolicyMediaWriteUploadedObject,
} from './policy-media-write.port';
import {
  decodeWriteCommandRow as decodeBaseWriteCommandRow,
  execOf,
  newIdHex,
  policyTable,
  rethrowTxOrRaw,
  toIdHex,
  toIsoUtc,
  WRITE_COMMAND_SELECT,
  type Row,
} from './policy-postgres.helpers';

function decodeWriteCommandRow(row: Row): PolicyMediaWriteCommandRow {
  return decodeBaseWriteCommandRow(
    row,
  ) as unknown as PolicyMediaWriteCommandRow;
}

/**
 * Direct `pg` PostgreSQL adapter for {@link PolicyMediaWritePort}
 * (`policy_media_write_commands`).
 */
export class PostgresPolicyMediaWriteAdapter extends PolicyMediaWritePort {
  constructor(
    private readonly pool: PgConnection,
    private readonly schema?: string,
  ) {
    super();
  }

  private t(name: string) {
    return policyTable(name, this.schema);
  }

  async commandFor(
    requestKey: string,
    tx?: TransactionToken,
  ): Promise<PolicyMediaWriteCommandRow | null> {
    const row = await execOf(this.pool, tx).queryOne(
      pgSql`SELECT ${WRITE_COMMAND_SELECT}
              FROM ${this.t('policy_media_write_commands')}
             WHERE request_key = ${requestKey}`,
    );
    return row ? decodeWriteCommandRow(row) : null;
  }

  async expiredCommands(
    now: Date,
    limit: number,
    tx?: TransactionToken,
  ): Promise<PolicyMediaWriteCommandRow[]> {
    const nowIso = toIsoUtc(now);
    const statuses = [...RECOVERABLE_MEDIA_WRITE_STATUSES];
    const rows = await execOf(this.pool, tx).query(
      pgSql`SELECT ${WRITE_COMMAND_SELECT}
              FROM ${this.t('policy_media_write_commands')}
             WHERE status = ANY(${statuses}::text[])
               AND (lease_expires_at IS NULL OR lease_expires_at <= ${nowIso}::timestamptz)
             LIMIT ${limit}`,
    );
    return rows.map(decodeWriteCommandRow);
  }

  async attemptCommand(
    requestKey: string,
    payloadHash: string,
    attemptToken: string,
    tx?: TransactionToken,
  ): Promise<PolicyMediaWriteCommandRow | null> {
    const row = await execOf(this.pool, tx).queryOne(
      pgSql`SELECT ${WRITE_COMMAND_SELECT}
              FROM ${this.t('policy_media_write_commands')}
             WHERE request_key = ${requestKey}
               AND payload_hash = ${payloadHash}
               AND attempt_token = ${attemptToken}`,
    );
    return row ? decodeWriteCommandRow(row) : null;
  }

  async journalUploading(
    entry: PolicyMediaWriteJournalEntry,
    tx: TransactionToken,
  ): Promise<void> {
    const ownerId = toIdHex(entry.owner_id);
    const nowIso = toIsoUtc(new Date());
    const leaseIso = toIsoUtc(entry.lease_expires_at);
    const plansJson = JSON.stringify(
      entry.planned_assets.map((plan) => ({
        role: plan.role,
        folder: plan.folder,
        asset: plan.asset,
        upload_state: 'planned',
      })),
    );
    try {
      await postgresExecutorOf(tx).execute(
        pgSql`INSERT INTO ${this.t('policy_media_write_commands')} (
                  id, request_key, payload_hash, owner_type, owner_id,
                  operation, status, attempt_token, lease_expires_at,
                  attempts, planned_assets, created_at, updated_at
                ) VALUES (
                  ${newIdHex()},
                  ${entry.request_key},
                  ${entry.payload_hash},
                  ${entry.owner_type},
                  ${ownerId},
                  ${entry.operation},
                  'uploading',
                  ${entry.attempt_token},
                  ${leaseIso}::timestamptz,
                  1,
                  ${plansJson}::jsonb,
                  ${nowIso}::timestamptz,
                  ${nowIso}::timestamptz
                )`,
      );
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async claimExpired(
    listed: PolicyMediaWriteRecoveryFence,
    now: Date,
    claim: PolicyMediaWriteCompensationClaim,
    tx: TransactionToken,
  ): Promise<boolean> {
    const nowIso = toIsoUtc(now);
    const leaseIso = toIsoUtc(claim.lease_expires_at);
    const compTokenClause =
      listed.status === 'compensating'
        ? listed.compensation_token
          ? pgSql`AND compensation_token = ${listed.compensation_token}`
          : pgSql`AND compensation_token IS NULL`
        : pgSql``;

    const count = await postgresExecutorOf(tx).execute(
      pgSql`UPDATE ${this.t('policy_media_write_commands')}
               SET status = 'compensating',
                   compensation_token = ${claim.compensation_token},
                   lease_expires_at = ${leaseIso}::timestamptz,
                   last_error = ${claim.last_error},
                   updated_at = ${nowIso}::timestamptz
             WHERE request_key = ${listed.request_key}
               AND payload_hash = ${listed.payload_hash}
               AND attempt_token = ${listed.attempt_token}
               AND status = ${listed.status}
               ${compTokenClause}
               AND (lease_expires_at IS NULL OR lease_expires_at <= ${nowIso}::timestamptz)`,
    );
    return count > 0;
  }

  async claimFailedAttempt(
    requestKey: string,
    payloadHash: string,
    attemptToken: string,
    claim: PolicyMediaWriteCompensationClaim,
    tx: TransactionToken,
  ): Promise<boolean> {
    const nowIso = toIsoUtc(new Date());
    const leaseIso = toIsoUtc(claim.lease_expires_at);
    const claimable = [...FAILED_ATTEMPT_CLAIMABLE_STATUSES];
    const count = await postgresExecutorOf(tx).execute(
      pgSql`UPDATE ${this.t('policy_media_write_commands')}
               SET status = 'compensating',
                   compensation_token = ${claim.compensation_token},
                   lease_expires_at = ${leaseIso}::timestamptz,
                   last_error = ${claim.last_error},
                   updated_at = ${nowIso}::timestamptz
             WHERE request_key = ${requestKey}
               AND payload_hash = ${payloadHash}
               AND attempt_token = ${attemptToken}
               AND status = ANY(${claimable}::text[])`,
    );
    return count > 0;
  }

  async confirmUpload(
    requestKey: string,
    payloadHash: string,
    attemptToken: string,
    uploaded: PolicyMediaWriteUploadedObject,
    leaseExpiresAt: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const nowIso = toIsoUtc(new Date());
    const leaseIso = toIsoUtc(leaseExpiresAt);
    const count = await postgresExecutorOf(tx).execute(
      pgSql`UPDATE ${this.t('policy_media_write_commands')}
               SET planned_assets = (
                     SELECT coalesce(
                       jsonb_agg(
                         CASE
                           WHEN (elem ->> 'role') = ${uploaded.role}
                            AND (elem -> 'asset' ->> 'object_key') = ${uploaded.object_key}
                           THEN jsonb_set(elem, '{upload_state}', '"confirmed"'::jsonb)
                           ELSE elem
                         END
                         ORDER BY ord
                       ),
                       '[]'::jsonb
                     )
                     FROM jsonb_array_elements(
                       CASE
                         WHEN jsonb_typeof(planned_assets) = 'array'
                         THEN planned_assets
                         ELSE '[]'::jsonb
                       END
                     ) WITH ORDINALITY AS t(elem, ord)
                   ),
                   lease_expires_at = ${leaseIso}::timestamptz,
                   updated_at = ${nowIso}::timestamptz
             WHERE request_key = ${requestKey}
               AND payload_hash = ${payloadHash}
               AND attempt_token = ${attemptToken}
               AND status = 'uploading'
               AND EXISTS (
                 SELECT 1
                   FROM jsonb_array_elements(
                     CASE
                       WHEN jsonb_typeof(planned_assets) = 'array'
                       THEN planned_assets
                       ELSE '[]'::jsonb
                     END
                   ) AS elem
                  WHERE (elem ->> 'role') = ${uploaded.role}
                    AND (elem ->> 'upload_state') = 'planned'
                    AND (elem -> 'asset' ->> 'object_key') = ${uploaded.object_key}
               )`,
    );
    return count > 0;
  }

  async markCommitting(
    requestKey: string,
    payloadHash: string,
    attemptToken: string,
    leaseExpiresAt: Date,
    tx: TransactionToken,
  ): Promise<boolean> {
    const nowIso = toIsoUtc(new Date());
    const leaseIso = toIsoUtc(leaseExpiresAt);
    const count = await postgresExecutorOf(tx).execute(
      pgSql`UPDATE ${this.t('policy_media_write_commands')}
               SET status = 'committing',
                   lease_expires_at = ${leaseIso}::timestamptz,
                   updated_at = ${nowIso}::timestamptz
             WHERE request_key = ${requestKey}
               AND payload_hash = ${payloadHash}
               AND attempt_token = ${attemptToken}
               AND status = 'uploading'
               AND NOT EXISTS (
                 SELECT 1
                   FROM jsonb_array_elements(
                     CASE
                       WHEN jsonb_typeof(planned_assets) = 'array'
                       THEN planned_assets
                       ELSE '[]'::jsonb
                     END
                   ) AS elem
                  WHERE coalesce(elem ->> 'upload_state', '') <> 'confirmed'
               )`,
    );
    return count > 0;
  }

  async committingCommand(
    requestKey: string,
    payloadHash: string,
    attemptToken: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaWriteCommandRow | null> {
    const row = await postgresExecutorOf(tx).queryOne(
      pgSql`SELECT ${WRITE_COMMAND_SELECT}
              FROM ${this.t('policy_media_write_commands')}
             WHERE request_key = ${requestKey}
               AND payload_hash = ${payloadHash}
               AND attempt_token = ${attemptToken}
               AND status = 'committing'`,
    );
    return row ? decodeWriteCommandRow(row) : null;
  }

  async markCommitted(
    requestKey: string,
    payloadHash: string,
    attemptToken: string,
    ownerId: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const nowIso = toIsoUtc(new Date());
    const responseJson = JSON.stringify({ owner_id: ownerId });
    const count = await postgresExecutorOf(tx).execute(
      pgSql`UPDATE ${this.t('policy_media_write_commands')}
               SET status = 'committed',
                   response = ${responseJson}::jsonb,
                   lease_expires_at = NULL,
                   last_error = NULL,
                   updated_at = ${nowIso}::timestamptz
             WHERE request_key = ${requestKey}
               AND payload_hash = ${payloadHash}
               AND attempt_token = ${attemptToken}
               AND status = 'committing'`,
    );
    return count > 0;
  }
}
