import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  QuestMediaCleanupPort,
  type QuestMediaCleanupRow,
  type QuestMediaCleanupTombstone,
} from './quest-media-cleanup.port';
import {
  CLEANUP_SELECT_COLUMNS,
  hexIdOf,
  questBannerFieldsReferenceClause,
  rowToCleanup,
  stripNullKeysExpr,
  type QuestMediaCleanupPgRow,
} from './quest-media-postgres.mapper';

/**
 * Direct-`pg` Postgres adapter for `QuestMediaCleanupPort` backed by
 * `quest_media_cleanup`, `quest_media_write_commands` (`0057`), and
 * `quests` (`0030`).
 */
export class QuestMediaCleanupPostgresAdapter extends QuestMediaCleanupPort {
  private readonly db: PgQueryExecutor;
  private readonly cleanup: PgRawSql;
  private readonly commands: PgRawSql;
  private readonly quests: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.cleanup = pgTable('quest_media_cleanup', schema);
    this.commands = pgTable('quest_media_write_commands', schema);
    this.quests = pgTable('quests', schema);
  }

  async ensureIndexes(): Promise<void> {
    await this.db.query(pgSql`SELECT 1 FROM ${this.cleanup} LIMIT 0`);
  }

  async recordTombstone(tombstone: QuestMediaCleanupTombstone): Promise<void> {
    const id = new Types.ObjectId().toHexString();
    const questHex = hexIdOf(tombstone.questId, 'questId');
    const nowIso = new Date().toISOString();
    await this.db.execute(pgSql`
      INSERT INTO ${this.cleanup} (
        id,
        quest_id,
        cleanup_key,
        payload_hash,
        replacement_revision,
        reason,
        asset,
        status,
        attempts,
        version,
        created_at,
        updated_at
      ) VALUES (
        ${id},
        ${questHex},
        ${tombstone.cleanupKey},
        ${tombstone.payloadHash},
        ${tombstone.replacementRevision},
        ${tombstone.reason},
        ${JSON.stringify(tombstone.asset)}::jsonb,
        'pending',
        0,
        0,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (cleanup_key, (asset ->> 'object_key'))
      DO UPDATE SET updated_at = ${nowIso}::timestamptz
    `);
  }

  async hasPendingTombstones(cleanupKey: string): Promise<boolean> {
    const row = await this.db.queryOne<{ ok: number }>(pgSql`
      SELECT 1 AS ok
      FROM ${this.cleanup}
      WHERE cleanup_key = ${cleanupKey}
        AND status = 'pending'
      LIMIT 1
    `);
    return row !== null;
  }

  async pendingTombstones(
    cleanupKey: string,
    afterId: Types.ObjectId | undefined,
    limit: number,
  ): Promise<QuestMediaCleanupRow[]> {
    const afterClause = afterId
      ? pgSql`AND id > ${hexIdOf(afterId, 'afterId')}`
      : pgSql``;
    const rows = await this.db.query<QuestMediaCleanupPgRow>(pgSql`
      SELECT ${CLEANUP_SELECT_COLUMNS}
      FROM ${this.cleanup}
      WHERE cleanup_key = ${cleanupKey}
        AND status = 'pending'
        ${afterClause}
      ORDER BY id ASC
      LIMIT ${limit}
    `);
    return rows.map(rowToCleanup);
  }

  async claimTombstone(
    id: Types.ObjectId,
    workerToken: string,
    now: Date,
    leaseUntil: Date,
  ): Promise<QuestMediaCleanupRow | null> {
    const row = await this.db.queryOne<QuestMediaCleanupPgRow>(pgSql`
      UPDATE ${this.cleanup}
      SET
        worker_token = ${workerToken},
        lease_expires_at = ${leaseUntil.toISOString()}::timestamptz,
        attempts = attempts + 1,
        extra = ${stripNullKeysExpr(['worker_token', 'lease_expires_at'])},
        updated_at = ${new Date().toISOString()}::timestamptz
      WHERE id = ${hexIdOf(id)}
        AND status = 'pending'
        AND (
          lease_expires_at <= ${now.toISOString()}::timestamptz
          OR (
            lease_expires_at IS NULL
            AND NOT COALESCE((extra -> '__null_keys') ? 'lease_expires_at', false)
          )
        )
        AND (
          delete_confirm_after <= ${now.toISOString()}::timestamptz
          OR (
            delete_confirm_after IS NULL
            AND NOT COALESCE((extra -> '__null_keys') ? 'delete_confirm_after', false)
          )
        )
      RETURNING ${CLEANUP_SELECT_COLUMNS}
    `);
    return row ? rowToCleanup(row) : null;
  }

  async ownerCommandHolds(
    asset: Parameters<QuestMediaCleanupPort['ownerCommandHolds']>[0],
  ): Promise<boolean> {
    const row = await this.db.queryOne<{ ok: number }>(pgSql`
      SELECT 1 AS ok
      FROM ${this.commands}
      WHERE request_key = ${asset.owner_key}
        AND attempt_token = ${asset.owner_attempt_token}
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(planned_assets) AS elem
          WHERE elem -> 'asset' ->> 'object_key' = ${asset.object_key}
            AND elem -> 'asset' ->> 'url' = ${asset.url}
        )
      LIMIT 1
    `);
    return row !== null;
  }

  async questStillReferences(url: string): Promise<boolean> {
    const row = await this.db.queryOne<{ ok: number }>(pgSql`
      SELECT 1 AS ok
      FROM ${this.quests}
      WHERE ${questBannerFieldsReferenceClause(url)}
      LIMIT 1
    `);
    return row !== null;
  }

  async markFirstDeleteDone(
    id: Types.ObjectId,
    workerToken: string,
    doneAt: Date,
    confirmAfter: Date,
  ): Promise<void> {
    await this.db.execute(pgSql`
      UPDATE ${this.cleanup}
      SET
        initial_delete_completed_at = ${doneAt.toISOString()}::timestamptz,
        delete_confirm_after = ${confirmAfter.toISOString()}::timestamptz,
        worker_token = NULL,
        lease_expires_at = NULL,
        last_error = NULL,
        extra = ${stripNullKeysExpr([
          'worker_token',
          'lease_expires_at',
          'last_error',
          'delete_confirm_after',
          'initial_delete_completed_at',
        ])},
        updated_at = ${new Date().toISOString()}::timestamptz
      WHERE id = ${hexIdOf(id)}
        AND status = 'pending'
        AND worker_token = ${workerToken}
    `);
  }

  async markTombstoneDeleted(
    id: Types.ObjectId,
    workerToken: string,
    deletedAt: Date,
  ): Promise<void> {
    await this.db.execute(pgSql`
      UPDATE ${this.cleanup}
      SET
        status = 'deleted',
        deleted_at = ${deletedAt.toISOString()}::timestamptz,
        worker_token = NULL,
        lease_expires_at = NULL,
        last_error = NULL,
        extra = ${stripNullKeysExpr([
          'worker_token',
          'lease_expires_at',
          'last_error',
          'deleted_at',
        ])},
        updated_at = ${new Date().toISOString()}::timestamptz
      WHERE id = ${hexIdOf(id)}
        AND status = 'pending'
        AND worker_token = ${workerToken}
    `);
  }

  async releaseTombstone(
    id: Types.ObjectId,
    workerToken: string,
    lastError: string,
  ): Promise<void> {
    await this.db.execute(pgSql`
      UPDATE ${this.cleanup}
      SET
        last_error = ${lastError},
        worker_token = NULL,
        lease_expires_at = NULL,
        extra = ${stripNullKeysExpr([
          'worker_token',
          'lease_expires_at',
          'last_error',
        ])},
        updated_at = ${new Date().toISOString()}::timestamptz
      WHERE id = ${hexIdOf(id)}
        AND status = 'pending'
        AND worker_token = ${workerToken}
    `);
  }

  async dueTombstones(limit: number): Promise<QuestMediaCleanupRow[]> {
    const nowIso = new Date().toISOString();
    const rows = await this.db.query<QuestMediaCleanupPgRow>(pgSql`
      SELECT ${CLEANUP_SELECT_COLUMNS}
      FROM ${this.cleanup}
      WHERE status = 'pending'
        AND (
          lease_expires_at <= ${nowIso}::timestamptz
          OR (
            lease_expires_at IS NULL
            AND NOT COALESCE((extra -> '__null_keys') ? 'lease_expires_at', false)
          )
        )
        AND (
          delete_confirm_after <= ${nowIso}::timestamptz
          OR (
            delete_confirm_after IS NULL
            AND NOT COALESCE((extra -> '__null_keys') ? 'delete_confirm_after', false)
          )
        )
      ORDER BY id ASC
      LIMIT ${limit}
    `);
    return rows.map(rowToCleanup);
  }
}
