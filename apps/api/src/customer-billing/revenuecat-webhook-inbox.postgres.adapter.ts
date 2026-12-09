import { randomBytes } from 'node:crypto';

import { assertSchemaName } from 'src/data-access/postgres/apply-migration';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';

import {
  RevenueCatWebhookInboxPort,
  type RevenueCatWebhookInboxEvent,
  type RevenueCatWebhookInboxLease,
  type RevenueCatWebhookInboxReceipt,
  type RevenueCatWebhookInboxStatus,
} from './revenuecat-webhook-inbox.port';

const SHA256_HEX = /^[a-f0-9]{64}$/;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type FindEventRow = {
  body_sha256: string;
  status: string;
};

type IdRow = { id: string };

/**
 * Direct-`pg` PostgreSQL adapter for `RevenueCatWebhookInboxPort`
 * (`0050_involve_offer_support_and_billing_gaps.sql`: `revenuecat_webhook_inbox`).
 */
export class PostgresRevenueCatWebhookInboxAdapter extends RevenueCatWebhookInboxPort {
  private readonly db: PgQueryExecutor;
  private readonly inboxTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    if (schema !== undefined) assertSchemaName(schema);
    this.db = toPgExecutor(connection);
    this.inboxTable = pgTable('revenuecat_webhook_inbox', schema);
  }

  async findEvent(
    eventId: string,
  ): Promise<RevenueCatWebhookInboxEvent | null> {
    const row = await this.db.queryOne<FindEventRow>(pgSql`
      SELECT body_sha256, status
      FROM ${this.inboxTable}
      WHERE event_id = ${eventId}
      LIMIT 1
    `);
    return row
      ? {
          body_sha256: row.body_sha256,
          status: row.status as RevenueCatWebhookInboxStatus,
        }
      : null;
  }

  async insertReceived(
    receipt: RevenueCatWebhookInboxReceipt,
  ): Promise<'inserted' | 'duplicate'> {
    if (!SHA256_HEX.test(receipt.body_sha256)) {
      throw new Error('body_sha256 must be 64 lower-case hex characters');
    }
    const id = randomBytes(12).toString('hex');
    const nowIso = new Date().toISOString();
    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.inboxTable} (
          id,
          event_id,
          event_type,
          body_sha256,
          status,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${receipt.event_id},
          ${receipt.event_type},
          ${receipt.body_sha256},
          'received',
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
      return 'inserted';
    } catch (error) {
      if (
        sqlStateOf(error) === '23505' &&
        uniqueViolationName(error) === 'uniq_revenuecat_webhook_event_id'
      ) {
        return 'duplicate';
      }
      throw error;
    }
  }

  async claim({
    eventId,
    leaseId,
    now,
    expiresAt,
  }: RevenueCatWebhookInboxLease & {
    now: Date;
    expiresAt: Date;
  }): Promise<boolean> {
    if (!UUID_V4.test(leaseId)) {
      throw new Error(
        'processing_lease_id must be a lower-case version 4 UUID',
      );
    }
    const nowIso = now.toISOString();
    const expiresIso = expiresAt.toISOString();
    const updatedIso = new Date().toISOString();
    const row = await this.db.queryOne<IdRow>(pgSql`
      UPDATE ${this.inboxTable}
      SET status = 'processing',
          processing_started_at = ${nowIso}::timestamptz,
          processing_expires_at = ${expiresIso}::timestamptz,
          processing_lease_id = ${leaseId},
          failure_code = NULL,
          processed_at = NULL,
          updated_at = ${updatedIso}::timestamptz
      WHERE event_id = ${eventId}
        AND (
          status IN ('received', 'failed')
          OR (status = 'processing' AND processing_expires_at <= ${nowIso}::timestamptz)
        )
      RETURNING id
    `);
    return row !== null;
  }

  async settle({
    eventId,
    leaseId,
    status,
    processedAt,
  }: RevenueCatWebhookInboxLease & {
    status: 'processed' | 'unmatched';
    processedAt: Date;
  }): Promise<void> {
    const processedIso = processedAt.toISOString();
    const updatedIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.inboxTable}
      SET status = ${status},
          processed_at = ${processedIso}::timestamptz,
          failure_code = NULL,
          processing_expires_at = NULL,
          processing_lease_id = NULL,
          processing_started_at = NULL,
          updated_at = ${updatedIso}::timestamptz
      WHERE event_id = ${eventId}
        AND processing_lease_id = ${leaseId}
        AND status = 'processing'
    `);
  }

  async settleFailed({
    eventId,
    leaseId,
    failureCode,
  }: RevenueCatWebhookInboxLease & { failureCode: string }): Promise<void> {
    const updatedIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.inboxTable}
      SET status = 'failed',
          failure_code = ${failureCode},
          processing_expires_at = NULL,
          processing_lease_id = NULL,
          processing_started_at = NULL,
          updated_at = ${updatedIso}::timestamptz
      WHERE event_id = ${eventId}
        AND processing_lease_id = ${leaseId}
        AND status = 'processing'
    `);
  }
}
