import type { Types } from 'mongoose';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  assertHealthyUniqueIndex,
  newObjectIdHex,
  parseOptionalPgDate,
  parsePgDate,
  requireObjectIdHex,
  toObjectId,
} from './notification.postgres.helpers';
import {
  PushOutboxPort,
  type PushOutboxClaim,
  type PushOutboxRetry,
  type PushOutboxRow,
  type PushOutboxSettle,
  type PushOutboxWrite,
} from './push-outbox.port';
import { isRealObjectId, realObjectIds } from './real-object-ids';
import type { PushOutboxStatus } from './schemas/push-outbox.schema';

const TABLE = 'push_outbox';

type PushOutboxPgRow = {
  id: string;
  user_id: string;
  device_id: string;
  transport: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  locale: string;
  status: PushOutboxStatus;
  attempts: number | string;
  lease_token: string | null;
  lease_expires_at: string | null;
  available_at: string;
  completed_at: string | null;
  error_class: string | null;
  created_at: string | null;
  updated_at: string | null;
};

const RETURNING_COLUMNS = pgRaw(`
  t.id,
  t.user_id,
  t.device_id,
  t.transport,
  t.idempotency_key,
  t.payload,
  t.locale,
  t.status,
  t.attempts,
  t.lease_token,
  to_char(t.lease_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS lease_expires_at,
  to_char(t.available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS available_at,
  to_char(t.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS completed_at,
  t.error_class,
  to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
`);

function decodeOutboxRow(row: PushOutboxPgRow): PushOutboxRow {
  const out: PushOutboxRow = {
    _id: toObjectId(row.id),
    user_id: toObjectId(row.user_id),
    device_id: toObjectId(row.device_id),
    transport: row.transport,
    idempotency_key: row.idempotency_key,
    payload: row.payload,
    locale: row.locale,
    status: row.status,
    attempts: Number(row.attempts),
    available_at: parsePgDate(row.available_at),
  };
  if (row.lease_token !== null) out.lease_token = row.lease_token;
  const leaseExpiresAt = parseOptionalPgDate(row.lease_expires_at);
  if (leaseExpiresAt !== undefined) out.lease_expires_at = leaseExpiresAt;
  const completedAt = parseOptionalPgDate(row.completed_at);
  if (completedAt !== undefined) out.completed_at = completedAt;
  if (row.error_class !== null) out.error_class = row.error_class;
  const createdAt = parseOptionalPgDate(row.created_at);
  if (createdAt !== undefined) out.createdAt = createdAt;
  const updatedAt = parseOptionalPgDate(row.updated_at);
  if (updatedAt !== undefined) out.updatedAt = updatedAt;
  return out;
}

/**
 * `PushOutboxPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `push_outbox` (`0045_user_identity_and_erasure_tables.sql`).
 */
export class PostgresPushOutboxAdapter extends PushOutboxPort {
  private readonly db: PgPoolExecutor;
  private readonly schemaName: string | undefined;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.schemaName = schema;
    this.table = pgTable(TABLE, schema);
  }

  async ensureIndexes(): Promise<void> {
    await assertHealthyUniqueIndex(
      this.db,
      this.table,
      TABLE,
      this.schemaName,
      ['idempotency_key'],
    );
  }

  async enqueueRetry(retry: PushOutboxRetry): Promise<'queued' | 'duplicate'> {
    const id = newObjectIdHex();
    const userHex = requireObjectIdHex(retry.userId);
    const deviceHex = requireObjectIdHex(retry.deviceId);
    const nowIso = new Date().toISOString();
    const errorClass =
      retry.errorClass !== undefined && retry.errorClass !== ''
        ? retry.errorClass
        : null;

    const inserted = await this.db.queryOne<{ id: string }>(pgSql`
      INSERT INTO ${this.table} (
        id,
        user_id,
        device_id,
        transport,
        idempotency_key,
        payload,
        locale,
        status,
        attempts,
        available_at,
        error_class,
        created_at,
        updated_at
      )
      VALUES (
        ${id},
        ${userHex},
        ${deviceHex},
        ${retry.transport},
        ${retry.idempotencyKey},
        ${JSON.stringify({ ...retry.payload })}::jsonb,
        ${retry.locale},
        'retryable',
        1,
        ${retry.availableAt.toISOString()}::timestamptz,
        ${errorClass},
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id
    `);
    return inserted ? 'queued' : 'duplicate';
  }

  async completeForDevices(
    deviceIds: readonly Types.ObjectId[],
    at: Date,
  ): Promise<number> {
    const real = realObjectIds(deviceIds);
    if (real.length === 0) return 0;
    const hexes = real.map(requireObjectIdHex);
    const nowIso = new Date().toISOString();
    return this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'completed',
          completed_at = ${at.toISOString()}::timestamptz,
          error_class = 'device_pruned',
          lease_token = NULL,
          lease_expires_at = NULL,
          updated_at = ${nowIso}::timestamptz
      WHERE device_id = ANY(${hexes}::text[])
        AND status IN ('retryable', 'leased')
    `);
  }

  async claimNext(claim: PushOutboxClaim): Promise<PushOutboxRow | null> {
    const nowIso = claim.now.toISOString();
    const updatedIso = new Date().toISOString();
    const row = await this.db.queryOne<PushOutboxPgRow>(pgSql`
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
        ORDER BY available_at ASC, id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE ${this.table} AS t
      SET status = 'leased',
          lease_token = ${claim.leaseToken},
          lease_expires_at = ${claim.leaseExpiresAt.toISOString()}::timestamptz,
          attempts = t.attempts + 1,
          updated_at = ${updatedIso}::timestamptz
      FROM candidate
      WHERE t.id = candidate.id
      RETURNING ${RETURNING_COLUMNS}
    `);
    return row ? decodeOutboxRow(row) : null;
  }

  markCompleted(
    id: Types.ObjectId,
    leaseToken: string,
    settle: PushOutboxSettle,
  ): Promise<PushOutboxWrite> {
    return this.settle(id, leaseToken, 'completed', settle);
  }

  markQuarantined(
    id: Types.ObjectId,
    leaseToken: string,
    settle: PushOutboxSettle,
  ): Promise<PushOutboxWrite> {
    return this.settle(id, leaseToken, 'quarantined', settle);
  }

  async markRetryable(
    id: Types.ObjectId,
    leaseToken: string,
    retry: { readonly availableAt: Date; readonly errorClass?: string },
  ): Promise<PushOutboxWrite> {
    if (!isRealObjectId(id)) return 'lost';
    const idHex = requireObjectIdHex(id);
    const nowIso = new Date().toISOString();
    const sets: PgSqlFragment[] = [
      pgSql`status = 'retryable'`,
      pgSql`available_at = ${retry.availableAt.toISOString()}::timestamptz`,
      pgSql`lease_token = NULL`,
      pgSql`lease_expires_at = NULL`,
      pgSql`updated_at = ${nowIso}::timestamptz`,
    ];
    if (retry.errorClass !== undefined && retry.errorClass !== '') {
      sets.push(pgSql`error_class = ${retry.errorClass}`);
    }
    const updated = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${idHex}
        AND lease_token = ${leaseToken}
    `);
    return updated === 1 ? 'applied' : 'lost';
  }

  async deleteCompletedUpTo(cutoff: Date): Promise<number> {
    return this.db.execute(pgSql`
      DELETE FROM ${this.table}
      WHERE status = 'completed'
        AND completed_at IS NOT NULL
        AND completed_at <= ${cutoff.toISOString()}::timestamptz
    `);
  }

  private async settle(
    id: Types.ObjectId,
    leaseToken: string,
    status: 'completed' | 'quarantined',
    settle: PushOutboxSettle,
  ): Promise<PushOutboxWrite> {
    if (!isRealObjectId(id)) return 'lost';
    const idHex = requireObjectIdHex(id);
    const nowIso = new Date().toISOString();
    const sets: PgSqlFragment[] = [
      pgSql`status = ${status}`,
      pgSql`completed_at = ${settle.at.toISOString()}::timestamptz`,
      pgSql`lease_token = NULL`,
      pgSql`lease_expires_at = NULL`,
      pgSql`updated_at = ${nowIso}::timestamptz`,
    ];
    if (settle.errorClass !== undefined && settle.errorClass !== '') {
      sets.push(pgSql`error_class = ${settle.errorClass}`);
    }
    const updated = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET ${pgJoin(sets, ', ')}
      WHERE id = ${idHex}
        AND lease_token = ${leaseToken}
    `);
    return updated === 1 ? 'applied' : 'lost';
  }
}
