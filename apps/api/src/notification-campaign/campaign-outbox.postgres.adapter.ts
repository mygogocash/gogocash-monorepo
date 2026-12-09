import { Types } from 'mongoose';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';

import {
  CampaignOutboxPort,
  type CampaignOutboxBatch,
  type CampaignOutboxClaim,
  type CampaignOutboxRow,
  type CampaignOutboxWrite,
} from './campaign-outbox.port';
import type { CampaignOutboxStatus } from './schemas/campaign-outbox.schema';

const TABLE = 'campaign_outbox';
const INDEX_IDEMPOTENCY = 'uniq_campaign_outbox_idempotency_key';
const INDEX_DISPATCH = 'campaign_outbox_dispatch';
const INDEX_BY_CAMPAIGN = 'campaign_outbox_by_campaign';
const INDEX_RETENTION = 'campaign_outbox_retention';
const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const UNIQUE_VIOLATION = '23505';
const RELATION_OR_UNIQUE_RACE = new Set(['42P07', '23505']);

const RETURNING_COLUMNS = pgRaw(
  `o.id, o.campaign_id, o.send_token, o.batch_number, o.cursor_after,
   o.idempotency_key, o.status, o.attempts, o.lease_token,
   to_char(o.lease_expires_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS lease_expires_at,
   to_char(o.available_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS available_at,
   to_char(o.completed_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS completed_at,
   COALESCE(o.dispatched, 0) AS dispatched,
   o.error_class,
   to_char(o.created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
   to_char(o.updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at`,
);

type OutboxSqlRow = {
  id: string;
  campaign_id: string;
  send_token: string;
  batch_number: number;
  cursor_after: string | null;
  idempotency_key: string;
  status: CampaignOutboxStatus;
  attempts: number;
  lease_token: string | null;
  lease_expires_at: string | null;
  available_at: string;
  completed_at: string | null;
  dispatched: number;
  error_class: string | null;
  created_at: string | null;
  updated_at: string | null;
};

function isValidObjectId(value: unknown): value is Types.ObjectId | string {
  if (value instanceof Types.ObjectId) return true;
  return typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);
}

function toHex(value: Types.ObjectId | string): string {
  return value instanceof Types.ObjectId
    ? value.toHexString()
    : new Types.ObjectId(value).toHexString();
}

function toOutboxRow(row: OutboxSqlRow): CampaignOutboxRow {
  return {
    _id: new Types.ObjectId(row.id),
    campaign_id: new Types.ObjectId(row.campaign_id),
    send_token: row.send_token,
    batch_number: Number(row.batch_number),
    ...(row.cursor_after !== null ? { cursor_after: row.cursor_after } : {}),
    idempotency_key: row.idempotency_key,
    status: row.status,
    attempts: Number(row.attempts),
    ...(row.lease_token !== null ? { lease_token: row.lease_token } : {}),
    ...(row.lease_expires_at !== null
      ? { lease_expires_at: new Date(row.lease_expires_at) }
      : {}),
    available_at: new Date(row.available_at),
    ...(row.completed_at !== null
      ? { completed_at: new Date(row.completed_at) }
      : {}),
    dispatched: Number(row.dispatched),
    ...(row.error_class !== null ? { error_class: row.error_class } : {}),
    ...(row.created_at !== null ? { createdAt: new Date(row.created_at) } : {}),
    ...(row.updated_at !== null ? { updatedAt: new Date(row.updated_at) } : {}),
  };
}

/**
 * `CampaignOutboxPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * against `0047_notification_and_campaign_tables.sql`. Claims the next due or
 * expired-lease batch atomically via `FOR UPDATE SKIP LOCKED` and fences every
 * post-claim write on `(id, lease_token)`.
 */
export class PostgresCampaignOutboxAdapter extends CampaignOutboxPort {
  private readonly db: PgQueryExecutor;
  private readonly table: ReturnType<typeof pgTable>;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable(TABLE, schema);
  }

  async ensureIndexes(): Promise<void> {
    await this.db.query(pgSql`SELECT id FROM ${this.table} LIMIT 1`);
    await this.createIndexSafe(
      pgSql`CREATE UNIQUE INDEX IF NOT EXISTS ${pgRaw(INDEX_IDEMPOTENCY)} ON ${this.table} (idempotency_key)`,
    );
    await this.createIndexSafe(
      pgSql`CREATE INDEX IF NOT EXISTS ${pgRaw(INDEX_DISPATCH)} ON ${this.table} (status, available_at, lease_expires_at)`,
    );
    await this.createIndexSafe(
      pgSql`CREATE INDEX IF NOT EXISTS ${pgRaw(INDEX_BY_CAMPAIGN)} ON ${this.table} (campaign_id, status)`,
    );
    await this.createIndexSafe(
      pgSql`CREATE INDEX IF NOT EXISTS ${pgRaw(INDEX_RETENTION)} ON ${this.table} (status, completed_at)`,
    );
  }

  async enqueueBatch(
    batch: CampaignOutboxBatch,
  ): Promise<'queued' | 'duplicate'> {
    if (
      !isValidObjectId(batch?.campaignId) ||
      typeof batch?.sendToken !== 'string' ||
      batch.sendToken.length === 0 ||
      typeof batch?.idempotencyKey !== 'string' ||
      batch.idempotencyKey.length === 0 ||
      !Number.isInteger(batch?.batchNumber) ||
      batch.batchNumber < 1 ||
      !(batch?.availableAt instanceof Date) ||
      Number.isNaN(batch.availableAt.getTime())
    ) {
      throw new Error('Invalid campaign outbox batch');
    }
    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    const cursorAfter =
      typeof batch.cursorAfter === 'string' && batch.cursorAfter.length > 0
        ? batch.cursorAfter
        : null;
    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.table} (
          id,
          campaign_id,
          send_token,
          batch_number,
          cursor_after,
          idempotency_key,
          status,
          attempts,
          available_at,
          dispatched,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${toHex(batch.campaignId)},
          ${batch.sendToken},
          ${batch.batchNumber},
          ${cursorAfter},
          ${batch.idempotencyKey},
          'retryable',
          0,
          ${batch.availableAt.toISOString()}::timestamptz,
          0,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
      return 'queued';
    } catch (error) {
      if (sqlStateOf(error) === UNIQUE_VIOLATION) {
        return 'duplicate';
      }
      throw error;
    }
  }

  async completeForCampaign(
    campaignId: Types.ObjectId,
    at: Date,
  ): Promise<number> {
    if (!isValidObjectId(campaignId)) return 0;
    const nowIso = new Date().toISOString();
    return this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'completed',
          completed_at = ${at.toISOString()}::timestamptz,
          error_class = 'campaign_cancelled',
          lease_token = NULL,
          lease_expires_at = NULL,
          updated_at = ${nowIso}::timestamptz
      WHERE campaign_id = ${toHex(campaignId)}
        AND status IN ('retryable', 'leased')
    `);
  }

  async claimNext(
    claim: CampaignOutboxClaim,
  ): Promise<CampaignOutboxRow | null> {
    const nowIso = claim.now.toISOString();
    const leaseExpiresIso = claim.leaseExpiresAt.toISOString();
    const updatedIso = new Date().toISOString();
    const row = await this.db.queryOne<OutboxSqlRow>(pgSql`
      WITH candidate AS (
        SELECT id
        FROM ${this.table}
        WHERE (
          (status = 'retryable' AND available_at <= ${nowIso}::timestamptz)
          OR (
            status = 'leased'
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at <= ${nowIso}::timestamptz
          )
        )
        ORDER BY available_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE ${this.table} AS o
      SET status = 'leased',
          lease_token = ${claim.leaseToken},
          lease_expires_at = ${leaseExpiresIso}::timestamptz,
          attempts = o.attempts + 1,
          updated_at = ${updatedIso}::timestamptz
      FROM candidate
      WHERE o.id = candidate.id
      RETURNING ${RETURNING_COLUMNS}
    `);
    return row ? toOutboxRow(row) : null;
  }

  async complete(
    id: Types.ObjectId,
    leaseToken: string,
    done: { readonly at: Date; readonly dispatched: number },
  ): Promise<CampaignOutboxWrite> {
    if (!isValidObjectId(id) || typeof leaseToken !== 'string') return 'lost';
    const updatedIso = new Date().toISOString();
    const count = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'completed',
          completed_at = ${done.at.toISOString()}::timestamptz,
          dispatched = ${done.dispatched},
          lease_token = NULL,
          lease_expires_at = NULL,
          updated_at = ${updatedIso}::timestamptz
      WHERE id = ${toHex(id)}
        AND lease_token = ${leaseToken}
    `);
    return count === 1 ? 'applied' : 'lost';
  }

  async parkUntil(
    id: Types.ObjectId,
    leaseToken: string,
    availableAt: Date,
  ): Promise<CampaignOutboxWrite> {
    if (!isValidObjectId(id) || typeof leaseToken !== 'string') return 'lost';
    const updatedIso = new Date().toISOString();
    const count = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'retryable',
          available_at = ${availableAt.toISOString()}::timestamptz,
          attempts = GREATEST(attempts - 1, 0),
          lease_token = NULL,
          lease_expires_at = NULL,
          updated_at = ${updatedIso}::timestamptz
      WHERE id = ${toHex(id)}
        AND lease_token = ${leaseToken}
    `);
    return count === 1 ? 'applied' : 'lost';
  }

  async settle(
    id: Types.ObjectId,
    leaseToken: string,
    status: 'completed' | 'quarantined',
    settle: { readonly at: Date; readonly errorClass?: string },
  ): Promise<CampaignOutboxWrite> {
    if (!isValidObjectId(id) || typeof leaseToken !== 'string') return 'lost';
    const updatedIso = new Date().toISOString();
    const sets: PgSqlFragment[] = [
      pgSql`status = ${status}`,
      pgSql`completed_at = ${settle.at.toISOString()}::timestamptz`,
      pgSql`lease_token = NULL`,
      pgSql`lease_expires_at = NULL`,
      pgSql`updated_at = ${updatedIso}::timestamptz`,
    ];
    if (typeof settle.errorClass === 'string' && settle.errorClass !== '') {
      sets.push(pgSql`error_class = ${settle.errorClass}`);
    }
    const count = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${toHex(id)}
        AND lease_token = ${leaseToken}
    `);
    return count === 1 ? 'applied' : 'lost';
  }

  async pruneCompleted(cutoff: Date): Promise<number> {
    return this.db.execute(pgSql`
      DELETE FROM ${this.table}
      WHERE status = 'completed'
        AND completed_at IS NOT NULL
        AND completed_at <= ${cutoff.toISOString()}::timestamptz
    `);
  }

  private async createIndexSafe(stmt: PgSqlFragment): Promise<void> {
    try {
      await this.db.execute(stmt);
    } catch (error) {
      const code = sqlStateOf(error);
      if (!code || !RELATION_OR_UNIQUE_RACE.has(code)) {
        throw error;
      }
    }
  }
}
