import { pgSql, type PgConnection } from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  PolicyMediaAssetRegistryPort,
  type PolicyMediaDeleteClaimSpec,
  type PolicyMediaRegistryIdentity,
} from './policy-media-asset-registry.port';
import type { PolicyMediaRegistryRow } from './policy-media-asset-registry.types';
import {
  execOf,
  fromUtcIso,
  newIdHex,
  policyTable,
  rethrowTxOrRaw,
  toIdHex,
  toIsoUtc,
  utcCol,
  type Row,
} from './policy-postgres.helpers';

const REGISTRY_SELECT = pgSql`id, url_hash, url, state, revision, provider, ownership, owner_key, owner_attempt_token, bucket, object_key, content_sha256, original_name, content_type, delete_token, ${utcCol('delete_lease_expires_at')}, ${utcCol('deleting_at')}, ${utcCol('deleted_at')}, ${utcCol('last_failure_at')}, last_error, ${utcCol('created_at')}, ${utcCol('updated_at')}`;

function decodeRegistryRow(row: Row): PolicyMediaRegistryRow {
  const out: PolicyMediaRegistryRow = {
    _id: String(row.id),
    url_hash: String(row.url_hash),
    url: String(row.url),
    state: row.state as PolicyMediaRegistryRow['state'],
    revision: Number(row.revision),
    provider: row.provider as 'r2',
    ownership: row.ownership as 'command-owned',
    owner_key: String(row.owner_key),
    owner_attempt_token: String(row.owner_attempt_token),
    bucket: String(row.bucket),
    object_key: String(row.object_key),
    content_sha256: String(row.content_sha256),
    original_name: String(row.original_name),
  };
  if (row.content_type !== null && row.content_type !== undefined) {
    out.content_type = String(row.content_type);
  }
  if (row.delete_token !== null && row.delete_token !== undefined) {
    out.delete_token = String(row.delete_token);
  }
  const leaseAt = fromUtcIso(row.delete_lease_expires_at);
  if (leaseAt !== undefined) out.delete_lease_expires_at = leaseAt;
  const deletingAt = fromUtcIso(row.deleting_at);
  if (deletingAt !== undefined) out.deleting_at = deletingAt;
  const deletedAt = fromUtcIso(row.deleted_at);
  if (deletedAt !== undefined) out.deleted_at = deletedAt;
  const failedAt = fromUtcIso(row.last_failure_at);
  if (failedAt !== undefined) out.last_failure_at = failedAt;
  if (row.last_error !== null && row.last_error !== undefined) {
    out.last_error = String(row.last_error);
  }
  return out;
}

/**
 * Direct `pg` PostgreSQL adapter for {@link PolicyMediaAssetRegistryPort}
 * (`policy_media_asset_registry`, `categories`, `offers`, `brands`).
 */
export class PostgresPolicyMediaAssetRegistryAdapter extends PolicyMediaAssetRegistryPort {
  constructor(
    private readonly pool: PgConnection,
    private readonly schema?: string,
  ) {
    super();
  }

  private t(name: string) {
    return policyTable(name, this.schema);
  }

  async registerActive(
    identity: PolicyMediaRegistryIdentity,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null> {
    const exec = postgresExecutorOf(tx);
    const now = toIsoUtc(new Date());
    const contentType = identity.content_type ?? null;
    try {
      const updated = await exec.queryOne(
        pgSql`UPDATE ${this.t('policy_media_asset_registry')}
                 SET revision = revision + 1,
                     updated_at = ${now}::timestamptz
               WHERE url_hash = ${identity.url_hash}
                 AND url = ${identity.url}
                 AND state = 'active'
                 AND provider = ${identity.provider}
                 AND ownership = ${identity.ownership}
                 AND owner_key = ${identity.owner_key}
                 AND owner_attempt_token = ${identity.owner_attempt_token}
                 AND bucket = ${identity.bucket}
                 AND object_key = ${identity.object_key}
                 AND content_sha256 = ${identity.content_sha256}
                 AND original_name = ${identity.original_name}
                 AND content_type IS NOT DISTINCT FROM ${contentType}
               RETURNING ${REGISTRY_SELECT}`,
      );
      if (updated) return decodeRegistryRow(updated);

      const inserted = await exec.queryOne(
        pgSql`INSERT INTO ${this.t('policy_media_asset_registry')} (
                  id, url_hash, url, state, revision, provider, ownership,
                  owner_key, owner_attempt_token, bucket, object_key,
                  content_sha256, original_name, content_type,
                  created_at, updated_at
                ) VALUES (
                  ${newIdHex()},
                  ${identity.url_hash},
                  ${identity.url},
                  'active',
                  1,
                  ${identity.provider},
                  ${identity.ownership},
                  ${identity.owner_key},
                  ${identity.owner_attempt_token},
                  ${identity.bucket},
                  ${identity.object_key},
                  ${identity.content_sha256},
                  ${identity.original_name},
                  ${contentType},
                  ${now}::timestamptz,
                  ${now}::timestamptz
                )
                RETURNING ${REGISTRY_SELECT}`,
      );
      return inserted ? decodeRegistryRow(inserted) : null;
    } catch (error) {
      rethrowTxOrRaw(tx, error);
    }
  }

  async touchActive(
    urlHash: string,
    url: string,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null> {
    const now = toIsoUtc(new Date());
    const row = await postgresExecutorOf(tx).queryOne(
      pgSql`UPDATE ${this.t('policy_media_asset_registry')}
               SET revision = revision + 1,
                   updated_at = ${now}::timestamptz
             WHERE url_hash = ${urlHash}
               AND url = ${url}
               AND state = 'active'
             RETURNING ${REGISTRY_SELECT}`,
    );
    return row ? decodeRegistryRow(row) : null;
  }

  async findForTouch(
    urlHash: string,
    tx: TransactionToken | null,
  ): Promise<PolicyMediaRegistryRow | null> {
    const row = await execOf(this.pool, tx).queryOne(
      pgSql`SELECT ${REGISTRY_SELECT}
              FROM ${this.t('policy_media_asset_registry')}
             WHERE url_hash = ${urlHash}`,
    );
    return row ? decodeRegistryRow(row) : null;
  }

  async findForDelete(
    urlHash: string,
    tx: TransactionToken | null,
  ): Promise<PolicyMediaRegistryRow | null> {
    const row = await execOf(this.pool, tx).queryOne(
      pgSql`SELECT ${REGISTRY_SELECT}
              FROM ${this.t('policy_media_asset_registry')}
             WHERE url_hash = ${urlHash}`,
    );
    return row ? decodeRegistryRow(row) : null;
  }

  async countCategories(url: string, tx: TransactionToken): Promise<number> {
    const urlJson = JSON.stringify(url);
    const row = await postgresExecutorOf(tx).queryOne<{ count: number }>(
      pgSql`SELECT count(*)::int AS count
              FROM ${this.t('categories')}
             WHERE image = ${urlJson}::jsonb
                OR banner = ${urlJson}::jsonb
                OR image_asset ->> 'url' = ${url}
                OR banner_asset ->> 'url' = ${url}`,
    );
    return Number(row?.count ?? 0);
  }

  async countOffers(url: string, tx: TransactionToken): Promise<number> {
    const row = await postgresExecutorOf(tx).queryOne<{ count: number }>(
      pgSql`SELECT count(*)::int AS count
              FROM ${this.t('offers')}
             WHERE logo = ${url}
                OR logo_desktop = ${url}
                OR logo_mobile = ${url}
                OR logo_circle = ${url}
                OR banner = ${url}
                OR banner_mobile = ${url}
                OR logo_asset ->> 'url' = ${url}
                OR banner_asset ->> 'url' = ${url}`,
    );
    return Number(row?.count ?? 0);
  }

  async countBrands(url: string, tx: TransactionToken): Promise<number> {
    const row = await postgresExecutorOf(tx).queryOne<{ count: number }>(
      pgSql`SELECT count(*)::int AS count
              FROM ${this.t('brands')}
             WHERE logo = ${url}
                OR logo_circle = ${url}
                OR banner = ${url}
                OR logo_asset ->> 'url' = ${url}
                OR logo_circle_asset ->> 'url' = ${url}
                OR banner_asset ->> 'url' = ${url}`,
    );
    return Number(row?.count ?? 0);
  }

  async claimDelete(
    spec: PolicyMediaDeleteClaimSpec,
    tx: TransactionToken,
  ): Promise<PolicyMediaRegistryRow | null> {
    const id = toIdHex(spec.id);
    const nowIso = toIsoUtc(spec.now);
    const leaseIso = toIsoUtc(spec.deleteLeaseExpiresAt);
    const row = await postgresExecutorOf(tx).queryOne(
      pgSql`UPDATE ${this.t('policy_media_asset_registry')}
               SET state = 'deleting',
                   delete_token = ${spec.deleteToken},
                   delete_lease_expires_at = ${leaseIso}::timestamptz,
                   deleting_at = ${nowIso}::timestamptz,
                   deleted_at = NULL,
                   last_error = NULL,
                   last_failure_at = NULL,
                   revision = revision + 1,
                   updated_at = ${nowIso}::timestamptz
             WHERE id = ${id}
               AND url_hash = ${spec.urlHash}
               AND url = ${spec.url}
               AND revision = ${spec.revision}
               AND (
                 state = 'active'
                 OR (
                   state = 'deleting'
                   AND (
                     delete_token IS NULL
                     OR delete_lease_expires_at IS NULL
                     OR delete_lease_expires_at <= ${nowIso}::timestamptz
                   )
                 )
               )
             RETURNING ${REGISTRY_SELECT}`,
    );
    return row ? decodeRegistryRow(row) : null;
  }

  async finalizeDeleted(
    url: string,
    urlHash: string,
    deleteToken: string,
    deletedAt: Date,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const deletedIso = toIsoUtc(deletedAt);
    const count = await execOf(this.pool, tx).execute(
      pgSql`UPDATE ${this.t('policy_media_asset_registry')}
               SET state = 'deleted',
                   deleted_at = ${deletedIso}::timestamptz,
                   delete_token = NULL,
                   delete_lease_expires_at = NULL,
                   last_error = NULL,
                   last_failure_at = NULL,
                   revision = revision + 1,
                   updated_at = ${deletedIso}::timestamptz
             WHERE url_hash = ${urlHash}
               AND url = ${url}
               AND state = 'deleting'
               AND delete_token = ${deleteToken}`,
    );
    return count > 0;
  }

  async failDelete(
    url: string,
    urlHash: string,
    deleteToken: string,
    lastError: string,
    failedAt: Date,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const failedIso = toIsoUtc(failedAt);
    const count = await execOf(this.pool, tx).execute(
      pgSql`UPDATE ${this.t('policy_media_asset_registry')}
               SET state = 'deleting',
                   last_error = ${lastError},
                   last_failure_at = ${failedIso}::timestamptz,
                   delete_token = NULL,
                   delete_lease_expires_at = NULL,
                   revision = revision + 1,
                   updated_at = ${failedIso}::timestamptz
             WHERE url_hash = ${urlHash}
               AND url = ${url}
               AND state = 'deleting'
               AND delete_token = ${deleteToken}`,
    );
    return count > 0;
  }
}
