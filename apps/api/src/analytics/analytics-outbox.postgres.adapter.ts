import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  AnalyticsOutboxPort,
  type AnalyticsOutboxClaim,
  type AnalyticsOutboxEnqueue,
  type AnalyticsOutboxRow,
  type AnalyticsOutboxWrite,
} from './analytics-outbox.port';
import type { AnalyticsOutboxStatus } from './schemas/analytics-outbox.schema';

const ANALYTICS_OUTBOX_TABLE = pgTable('analytics_outbox');
const OBJECT_ID_HEX_REGEX = /^[0-9a-fA-F]{24}$/;

type AnalyticsOutboxDbRow = {
  id: string;
  source_type: string;
  source_event_id: string;
  event_name: string;
  distinct_id: string;
  payload: unknown;
  occurred_at: Date;
  status: string;
  attempts: number;
  lease_token: string | null;
  lease_expires_at: Date | null;
  available_at: Date;
  completed_at: Date | null;
  last_error: string | null;
  delivered_at: Date | null;
  error_class: string | null;
  created_at: Date | null;
  updated_at: Date | null;
};

function newHexId(): string {
  return randomBytes(12).toString('hex');
}

function normalizeObjectId(id: Types.ObjectId | string): string {
  const text = typeof id === 'string' ? id : id.toHexString();
  if (!OBJECT_ID_HEX_REGEX.test(text)) {
    throw new Error('id must be a 24-character hex id.');
  }
  return text.toLowerCase();
}

function mapOutboxRow(raw: AnalyticsOutboxDbRow): AnalyticsOutboxRow {
  const mapped: AnalyticsOutboxRow = {
    _id: new Types.ObjectId(raw.id),
    source_type: raw.source_type,
    source_event_id: raw.source_event_id,
    event_name: raw.event_name,
    distinct_id: raw.distinct_id,
    payload:
      raw.payload !== null &&
      typeof raw.payload === 'object' &&
      !Array.isArray(raw.payload)
        ? (raw.payload as Record<string, unknown>)
        : {},
    occurred_at: new Date(raw.occurred_at),
    status: raw.status as AnalyticsOutboxStatus,
    attempts: raw.attempts,
    available_at: new Date(raw.available_at),
  };
  if (raw.lease_token !== null) {
    mapped.lease_token = raw.lease_token;
  }
  if (raw.lease_expires_at !== null) {
    mapped.lease_expires_at = new Date(raw.lease_expires_at);
  }
  if (raw.completed_at !== null) {
    mapped.completed_at = new Date(raw.completed_at);
  }
  if (raw.last_error !== null) {
    mapped.last_error = raw.last_error;
  }
  if (raw.delivered_at !== null) {
    mapped.delivered_at = new Date(raw.delivered_at);
  }
  if (raw.error_class !== null) {
    mapped.error_class = raw.error_class;
  }
  if (raw.created_at !== null) {
    mapped.createdAt = new Date(raw.created_at);
  }
  if (raw.updated_at !== null) {
    mapped.updatedAt = new Date(raw.updated_at);
  }
  return mapped;
}

/**
 * `AnalyticsOutboxPort` on PostgreSQL (`analytics_outbox`, migration 0051).
 */
export class PostgresAnalyticsOutboxAdapter extends AnalyticsOutboxPort {
  private readonly pg: PgQueryExecutor;

  constructor(pool: PgConnection) {
    super();
    this.pg = toPgExecutor(pool);
  }

  async claimNext(
    claim: AnalyticsOutboxClaim,
  ): Promise<AnalyticsOutboxRow | null> {
    const updated = await this.pg.queryOne<AnalyticsOutboxDbRow>(
      pgSql`
        WITH next_row AS (
          SELECT id
          FROM ${ANALYTICS_OUTBOX_TABLE}
          WHERE (status IN ('pending', 'retryable') AND available_at <= ${claim.now})
             OR (status = 'leased' AND (lease_expires_at IS NULL OR lease_expires_at <= ${claim.now}))
          ORDER BY created_at ASC NULLS LAST, id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE ${ANALYTICS_OUTBOX_TABLE} AS target
        SET status = 'leased',
            lease_token = ${claim.leaseToken},
            lease_expires_at = ${claim.leaseExpiresAt},
            attempts = target.attempts + 1,
            updated_at = ${claim.now}
        FROM next_row
        WHERE target.id = next_row.id
        RETURNING target.*
      `,
    );
    return updated ? mapOutboxRow(updated) : null;
  }

  async enqueue(row: AnalyticsOutboxEnqueue): Promise<AnalyticsOutboxRow> {
    const id = newHexId();
    const now = new Date();
    const payloadJson = JSON.stringify(row.payload);
    const inserted = await this.pg.queryOne<AnalyticsOutboxDbRow>(
      pgSql`
        INSERT INTO ${ANALYTICS_OUTBOX_TABLE} (
          id,
          source_type,
          source_event_id,
          event_name,
          distinct_id,
          payload,
          occurred_at,
          status,
          attempts,
          available_at,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${row.sourceType},
          ${row.sourceEventId},
          ${row.eventName},
          ${row.distinctId},
          ${payloadJson}::jsonb,
          ${row.occurredAt},
          'pending',
          0,
          ${row.availableAt},
          ${now},
          ${now}
        )
        ON CONFLICT (source_type, source_event_id) DO NOTHING
        RETURNING *
      `,
    );
    if (inserted) {
      return mapOutboxRow(inserted);
    }

    const existing = await this.pg.queryOne<AnalyticsOutboxDbRow>(
      pgSql`
        SELECT *
        FROM ${ANALYTICS_OUTBOX_TABLE}
        WHERE source_type = ${row.sourceType}
          AND source_event_id = ${row.sourceEventId}
      `,
    );
    if (!existing) {
      throw new Error('analytics outbox enqueue answered no row');
    }
    return mapOutboxRow(existing);
  }

  async deleteDeliveredUpTo(cutoff: Date): Promise<number> {
    return this.pg.execute(
      pgSql`
        DELETE FROM ${ANALYTICS_OUTBOX_TABLE}
        WHERE status = 'completed'
          AND delivered_at <= ${cutoff}
      `,
    );
  }

  async markCompleted(
    id: Types.ObjectId,
    leaseToken: string,
    now: Date,
  ): Promise<AnalyticsOutboxWrite> {
    const hexId = normalizeObjectId(id);
    const count = await this.pg.execute(
      pgSql`
        UPDATE ${ANALYTICS_OUTBOX_TABLE}
        SET status = 'completed',
            completed_at = ${now},
            delivered_at = ${now},
            lease_token = NULL,
            lease_expires_at = NULL,
            last_error = NULL,
            error_class = NULL,
            updated_at = ${now}
        WHERE id = ${hexId}
          AND lease_token = ${leaseToken}
      `,
    );
    return count === 1 ? 'applied' : 'lost';
  }

  async discard(
    id: Types.ObjectId,
    leaseToken: string,
  ): Promise<AnalyticsOutboxWrite> {
    const hexId = normalizeObjectId(id);
    const count = await this.pg.execute(
      pgSql`
        DELETE FROM ${ANALYTICS_OUTBOX_TABLE}
        WHERE id = ${hexId}
          AND lease_token = ${leaseToken}
      `,
    );
    return count === 1 ? 'applied' : 'lost';
  }

  async parkUntil(
    id: Types.ObjectId,
    leaseToken: string,
    park: {
      readonly availableAt: Date;
      readonly message: string;
      readonly errorClass: string;
    },
  ): Promise<AnalyticsOutboxWrite> {
    const hexId = normalizeObjectId(id);
    const now = new Date();
    const count = await this.pg.execute(
      pgSql`
        UPDATE ${ANALYTICS_OUTBOX_TABLE}
        SET status = 'retryable',
            available_at = ${park.availableAt},
            last_error = ${park.message},
            error_class = ${park.errorClass},
            attempts = GREATEST(0, attempts - 1),
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = ${now}
        WHERE id = ${hexId}
          AND lease_token = ${leaseToken}
      `,
    );
    return count === 1 ? 'applied' : 'lost';
  }

  async markQuarantined(
    id: Types.ObjectId,
    leaseToken: string,
    failure: { readonly message: string; readonly errorClass: string },
  ): Promise<AnalyticsOutboxWrite> {
    const hexId = normalizeObjectId(id);
    const now = new Date();
    const count = await this.pg.execute(
      pgSql`
        UPDATE ${ANALYTICS_OUTBOX_TABLE}
        SET status = 'quarantined',
            last_error = ${failure.message},
            error_class = ${failure.errorClass},
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = ${now}
        WHERE id = ${hexId}
          AND lease_token = ${leaseToken}
      `,
    );
    return count === 1 ? 'applied' : 'lost';
  }

  async markRetryable(
    id: Types.ObjectId,
    leaseToken: string,
    retry: {
      readonly availableAt: Date;
      readonly message: string;
      readonly errorClass: string;
    },
  ): Promise<AnalyticsOutboxWrite> {
    const hexId = normalizeObjectId(id);
    const now = new Date();
    const count = await this.pg.execute(
      pgSql`
        UPDATE ${ANALYTICS_OUTBOX_TABLE}
        SET status = 'retryable',
            available_at = ${retry.availableAt},
            last_error = ${retry.message},
            error_class = ${retry.errorClass},
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = ${now}
        WHERE id = ${hexId}
          AND lease_token = ${leaseToken}
      `,
    );
    return count === 1 ? 'applied' : 'lost';
  }
}
