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
  ExpoReceiptPort,
  type ExpoReceiptClaim,
  type ExpoReceiptRow,
  type ExpoReceiptSettle,
  type ExpoReceiptTicket,
  type ExpoReceiptWrite,
} from './expo-receipt.port';
import { isRealObjectId } from './real-object-ids';
import type { ExpoPushReceiptStatus } from './schemas/expo-push-receipt.schema';

const TABLE = 'expo_push_receipts';

type ExpoReceiptPgRow = {
  id: string;
  receipt_id: string;
  device_id: string;
  status: ExpoPushReceiptStatus;
  attempts: number | string;
  available_at: string;
  lease_token: string | null;
  lease_expires_at: string | null;
  completed_at: string | null;
  error_class: string | null;
  created_at: string | null;
  updated_at: string | null;
};

const RETURNING_COLUMNS = pgRaw(`
  t.id,
  t.receipt_id,
  t.device_id,
  t.status,
  t.attempts,
  to_char(t.available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS available_at,
  t.lease_token,
  to_char(t.lease_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS lease_expires_at,
  to_char(t.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS completed_at,
  t.error_class,
  to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
`);

function decodeReceiptRow(row: ExpoReceiptPgRow): ExpoReceiptRow {
  const out: ExpoReceiptRow = {
    _id: toObjectId(row.id),
    receipt_id: row.receipt_id,
    device_id: toObjectId(row.device_id),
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
 * `ExpoReceiptPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `expo_push_receipts` (`0047_notification_and_campaign_tables.sql`).
 */
export class PostgresExpoReceiptAdapter extends ExpoReceiptPort {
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
      ['receipt_id'],
    );
  }

  async recordTickets(
    tickets: readonly ExpoReceiptTicket[],
    availableAt: Date,
  ): Promise<void> {
    if (tickets.length === 0) return;
    const availableIso = availableAt.toISOString();
    const nowIso = new Date().toISOString();

    // Execute unordered per-ticket so a refused ticket does not roll back
    // surrounding valid tickets, matching Mongo `bulkWrite({ ordered: false })`.
    const results = await Promise.allSettled(
      tickets.map(async ({ receiptId, deviceId }) => {
        const id = newObjectIdHex();
        const deviceHex = requireObjectIdHex(deviceId);
        await this.db.execute(pgSql`
          INSERT INTO ${this.table} (
            id,
            receipt_id,
            device_id,
            status,
            attempts,
            available_at,
            created_at,
            updated_at
          )
          VALUES (
            ${id},
            ${receiptId},
            ${deviceHex},
            'pending',
            0,
            ${availableIso}::timestamptz,
            ${nowIso}::timestamptz,
            ${nowIso}::timestamptz
          )
          ON CONFLICT (receipt_id) DO NOTHING
        `);
      }),
    );

    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (rejected !== undefined) {
      throw rejected.reason;
    }
  }

  async claimNext(claim: ExpoReceiptClaim): Promise<ExpoReceiptRow | null> {
    const nowIso = claim.now.toISOString();
    const updatedIso = new Date().toISOString();
    const row = await this.db.queryOne<ExpoReceiptPgRow>(pgSql`
      WITH candidate AS (
        SELECT id
        FROM ${this.table}
        WHERE (
          (status IN ('pending', 'retryable') AND available_at <= ${nowIso}::timestamptz)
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
    return row ? decodeReceiptRow(row) : null;
  }

  async releaseUnspent(
    id: Types.ObjectId,
    leaseToken: string,
  ): Promise<ExpoReceiptWrite> {
    if (!isRealObjectId(id)) return 'lost';
    const idHex = requireObjectIdHex(id);
    const nowIso = new Date().toISOString();
    const updated = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'retryable',
          attempts = GREATEST(0, attempts - 1),
          lease_token = NULL,
          lease_expires_at = NULL,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${idHex}
        AND lease_token = ${leaseToken}
    `);
    return updated === 1 ? 'applied' : 'lost';
  }

  markCompleted(
    id: Types.ObjectId,
    leaseToken: string,
    settle: ExpoReceiptSettle,
  ): Promise<ExpoReceiptWrite> {
    return this.settle(id, leaseToken, 'completed', settle);
  }

  markQuarantined(
    id: Types.ObjectId,
    leaseToken: string,
    settle: ExpoReceiptSettle,
  ): Promise<ExpoReceiptWrite> {
    return this.settle(id, leaseToken, 'quarantined', settle);
  }

  async markRetryable(
    id: Types.ObjectId,
    leaseToken: string,
    retry: { readonly availableAt: Date; readonly errorClass: string },
  ): Promise<ExpoReceiptWrite> {
    if (!isRealObjectId(id)) return 'lost';
    const idHex = requireObjectIdHex(id);
    const nowIso = new Date().toISOString();
    const updated = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'retryable',
          error_class = ${retry.errorClass},
          available_at = ${retry.availableAt.toISOString()}::timestamptz,
          lease_token = NULL,
          lease_expires_at = NULL,
          updated_at = ${nowIso}::timestamptz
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
    settle: ExpoReceiptSettle,
  ): Promise<ExpoReceiptWrite> {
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
