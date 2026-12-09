import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import type { UndeliverableAddressMark } from '../email-undeliverable';
import { RESEND_OUTCOME_FIELDS } from './resend-webhook-event';
import {
  ResendWebhookPort,
  type NewResendWebhookEvent,
  type ResendAddressMarkWrite,
  type ResendLedgerOutcome,
  type ResendLedgerWrite,
  type ResendMemberAddress,
  type ResendMemberSend,
  type ResendOutcomeField,
  type StoredResendWebhookEvent,
} from './resend-webhook.port';

const OUTCOME_FIELDS = new Set<string>(Object.values(RESEND_OUTCOME_FIELDS));
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

function newObjectIdHex(): string {
  return randomBytes(12).toString('hex');
}

function toUtcIso(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new TypeError('Invalid Date passed to PostgresResendWebhookAdapter');
  }
  return date.toISOString();
}

function fromUtcIso(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function utcCol(col: string, alias: string = col) {
  return pgSql`to_char(${pgRaw(col)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${pgRaw(alias)}`;
}

function requireObjectIdHex(value: Types.ObjectId | string): string {
  if (value instanceof Types.ObjectId) {
    return value.toHexString().toLowerCase();
  }
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  throw new TypeError(`Invalid ObjectId: ${String(value)}`);
}

type InboxDbRow = {
  id: string;
  webhook_id: string;
  event_type: string;
  provider_message_id: string | null;
  occurred_at: unknown;
  outcome: StoredResendWebhookEvent['outcome'];
  tag_event: string | null;
  tag_category: string | null;
  created_at: unknown;
  updated_at: unknown;
};

type MemberSendDbRow = {
  id: string;
  user_id: string | null;
  sent_at: unknown;
  created_at: unknown;
};

type MemberAddressDbRow = {
  id: string;
  email: string | null;
  stored_null_keys: string[] | null;
};

type LedgerUpdateResultRow = {
  outcome_is_null: boolean | null;
  matched: boolean;
};

/**
 * Direct-`pg` Postgres implementation of {@link ResendWebhookPort} backed by
 * `resend_webhook_events` (`0051`), `notification_deliveries` (`0045`+`0055`+`0060`),
 * `ops_alert_deliveries` (`0011`+`0055`+`0060`), and `users` (`0005`+`0055`).
 */
export class PostgresResendWebhookAdapter extends ResendWebhookPort {
  private readonly inboxTable: PgRawSql;
  private readonly notificationDeliveriesTable: PgRawSql;
  private readonly opsAlertDeliveriesTable: PgRawSql;
  private readonly usersTable: PgRawSql;
  private readonly exec: PgQueryExecutor;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.inboxTable = pgTable('resend_webhook_events', schema);
    this.notificationDeliveriesTable = pgTable(
      'notification_deliveries',
      schema,
    );
    this.opsAlertDeliveriesTable = pgTable('ops_alert_deliveries', schema);
    this.usersTable = pgTable('users', schema);
    this.exec = toPgExecutor(connection);
  }

  async ensureStorage(): Promise<void> {
    await Promise.all([
      this.exec.execute(pgSql`
        CREATE UNIQUE INDEX IF NOT EXISTS uniq_resend_webhook_event_id
        ON ${this.inboxTable} (webhook_id)
      `),
      this.exec.execute(pgSql`
        CREATE INDEX IF NOT EXISTS ttl_resend_webhook_event_created_at
        ON ${this.inboxTable} (created_at)
      `),
      this.exec.execute(pgSql`
        CREATE INDEX IF NOT EXISTS notification_deliveries_provider_message_id_idx
        ON ${this.notificationDeliveriesTable} (provider_message_id)
      `),
      this.exec.execute(pgSql`
        CREATE INDEX IF NOT EXISTS ops_alert_deliveries_provider_message_id_idx
        ON ${this.opsAlertDeliveriesTable} (provider_message_id)
      `),
    ]);
  }

  async findByWebhookId(
    webhookId: string,
  ): Promise<StoredResendWebhookEvent | null> {
    const row = await this.exec.queryOne<InboxDbRow>(pgSql`
      SELECT
        id,
        webhook_id,
        event_type,
        provider_message_id,
        ${utcCol('occurred_at')},
        outcome,
        tag_event,
        tag_category,
        ${utcCol('created_at')},
        ${utcCol('updated_at')}
      FROM ${this.inboxTable}
      WHERE webhook_id COLLATE "C" = ${webhookId}
      LIMIT 1
    `);
    if (!row) return null;

    const occurredAt = fromUtcIso(row.occurred_at);
    if (!occurredAt) {
      throw new Error('resend_webhook_events.occurred_at missing');
    }
    const out: StoredResendWebhookEvent = {
      _id: new Types.ObjectId(row.id),
      webhook_id: row.webhook_id,
      event_type: row.event_type,
      occurred_at: occurredAt,
      outcome: row.outcome,
    };
    if (row.provider_message_id !== null) {
      out.provider_message_id = row.provider_message_id;
    }
    if (row.tag_event !== null) {
      out.tag_event = row.tag_event;
    }
    if (row.tag_category !== null) {
      out.tag_category = row.tag_category;
    }
    const createdAt = fromUtcIso(row.created_at);
    if (createdAt !== undefined) out.createdAt = createdAt;
    const updatedAt = fromUtcIso(row.updated_at);
    if (updatedAt !== undefined) out.updatedAt = updatedAt;
    return out;
  }

  async insertOnce(row: NewResendWebhookEvent): Promise<{ created: boolean }> {
    const id = newObjectIdHex();
    const nowIso = toUtcIso(new Date());
    const inserted = await this.exec.queryOne<{ id: string }>(pgSql`
      INSERT INTO ${this.inboxTable} (
        id,
        webhook_id,
        event_type,
        provider_message_id,
        occurred_at,
        outcome,
        tag_event,
        tag_category,
        created_at,
        updated_at
      ) VALUES (
        ${id},
        ${row.webhook_id},
        ${row.event_type},
        ${row.provider_message_id ?? null},
        ${toUtcIso(row.occurred_at)}::timestamptz,
        ${row.outcome},
        ${row.tag_event ?? null},
        ${row.tag_category ?? null},
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (webhook_id) DO NOTHING
      RETURNING id
    `);
    return { created: inserted !== null };
  }

  async recordMemberOutcome(
    providerMessageId: string,
    outcome: ResendLedgerOutcome,
  ): Promise<ResendLedgerWrite> {
    return this.recordOutcomeOnTable(
      this.notificationDeliveriesTable,
      providerMessageId,
      outcome,
    );
  }

  async recordOpsAlertOutcome(
    providerMessageId: string,
    outcome: ResendLedgerOutcome,
  ): Promise<ResendLedgerWrite> {
    return this.recordOutcomeOnTable(
      this.opsAlertDeliveriesTable,
      providerMessageId,
      outcome,
    );
  }

  private async recordOutcomeOnTable(
    table: PgRawSql,
    providerMessageId: string,
    outcome: ResendLedgerOutcome,
  ): Promise<ResendLedgerWrite> {
    const field: ResendOutcomeField = outcome.field;
    if (!OUTCOME_FIELDS.has(field)) {
      throw new TypeError(
        `Unsupported provider_outcome field: ${String(field)}`,
      );
    }

    const details: Record<string, string> = {};
    if (outcome.bounceType) details.bounce_type = outcome.bounceType;
    if (outcome.bounceSubType) details.bounce_sub_type = outcome.bounceSubType;
    if (outcome.failedReason) details.failed_reason = outcome.failedReason;
    if (outcome.suppressedType)
      details.suppressed_type = outcome.suppressedType;

    const atIso = toUtcIso(outcome.at);
    const nowIso = toUtcIso(new Date());
    const detailsJson = JSON.stringify(details);

    const row = await this.exec.queryOne<LedgerUpdateResultRow>(pgSql`
      WITH target AS (
        SELECT id, provider_outcome, provider_outcome_is_null
        FROM ${table}
        WHERE provider_message_id COLLATE "C" = ${providerMessageId}
          AND channel COLLATE "C" = 'email'
        ORDER BY id ASC
        LIMIT 1
        FOR UPDATE
      ),
      updated AS (
        UPDATE ${table} AS t
        SET
          provider_outcome = (
            COALESCE(target.provider_outcome, '{}'::jsonb)
            || jsonb_build_object(
              ${field}::text,
              CASE
                WHEN (COALESCE(target.provider_outcome, '{}'::jsonb) ->> ${field}::text) IS NULL
                  THEN ${atIso}::text
                ELSE to_char(
                  LEAST(
                    (COALESCE(target.provider_outcome, '{}'::jsonb) ->> ${field}::text)::timestamptz,
                    ${atIso}::timestamptz
                  ) AT TIME ZONE 'UTC',
                  'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
                )
              END
            )
            || ${detailsJson}::jsonb
          ),
          stored_absent_keys = CASE
            WHEN t.stored_absent_keys IS NULL THEN NULL
            ELSE array_remove(t.stored_absent_keys, 'provider_outcome')
          END,
          updated_at = ${nowIso}::timestamptz
        FROM target
        WHERE t.id = target.id
          AND target.provider_outcome_is_null IS NOT TRUE
        RETURNING t.id
      )
      SELECT
        (SELECT provider_outcome_is_null FROM target) AS outcome_is_null,
        EXISTS(SELECT 1 FROM updated) AS matched
    `);

    if (row?.outcome_is_null === true) {
      throw new Error(
        `Cannot create field '${field}' in element {provider_outcome: null}`,
      );
    }
    return row?.matched ? 'matched' : 'unmatched';
  }

  async findMemberSend(
    providerMessageId: string,
  ): Promise<ResendMemberSend | null> {
    const row = await this.exec.queryOne<MemberSendDbRow>(pgSql`
      SELECT
        id,
        user_id,
        ${utcCol('sent_at')},
        ${utcCol('created_at')}
      FROM ${this.notificationDeliveriesTable}
      WHERE provider_message_id COLLATE "C" = ${providerMessageId}
        AND channel COLLATE "C" = 'email'
      LIMIT 1
    `);
    if (!row) return null;

    const out: ResendMemberSend = {
      _id: new Types.ObjectId(row.id),
    };
    if (row.user_id !== null) {
      out.user_id = new Types.ObjectId(row.user_id);
    }
    const sentAt = fromUtcIso(row.sent_at);
    if (sentAt !== undefined) out.sent_at = sentAt;
    const createdAt = fromUtcIso(row.created_at);
    if (createdAt !== undefined) out.createdAt = createdAt;
    return out;
  }

  async findMemberAddress(
    userId: Types.ObjectId,
  ): Promise<ResendMemberAddress | null> {
    const idHex = requireObjectIdHex(userId);
    const row = await this.exec.queryOne<MemberAddressDbRow>(pgSql`
      SELECT id, email, stored_null_keys
      FROM ${this.usersTable}
      WHERE id = ${idHex}
      LIMIT 1
    `);
    if (!row) return null;

    const out: ResendMemberAddress = {
      _id: new Types.ObjectId(row.id),
    };
    if (row.email !== null) {
      out.email = row.email;
    } else if (
      Array.isArray(row.stored_null_keys) &&
      row.stored_null_keys.includes('email')
    ) {
      out.email = null;
    }
    return out;
  }

  async markMemberAddressUndeliverable(
    mark: UndeliverableAddressMark,
  ): Promise<ResendAddressMarkWrite> {
    const idHex = requireObjectIdHex(mark.userId);
    const atIso = toUtcIso(mark.at);
    const nowIso = toUtcIso(new Date());
    const clearClause = mark.sentAt
      ? pgSql`(email_undeliverable_cleared_at IS NULL OR email_undeliverable_cleared_at < ${toUtcIso(mark.sentAt)}::timestamptz)`
      : pgSql`email_undeliverable_cleared_at IS NULL`;

    const updated = await this.exec.execute(pgSql`
      UPDATE ${this.usersTable}
      SET
        email_undeliverable_at = ${atIso}::timestamptz,
        email_undeliverable_reason = ${mark.reason},
        email_undeliverable_fingerprint = ${mark.fingerprint},
        stored_null_keys = CASE
          WHEN stored_null_keys IS NULL THEN NULL
          ELSE array_remove(
            array_remove(
              array_remove(stored_null_keys, 'email_undeliverable_at'),
              'email_undeliverable_reason'
            ),
            'email_undeliverable_fingerprint'
          )
        END,
        updated_at = ${nowIso}::timestamptz
      WHERE id = ${idHex}
        AND email COLLATE "C" = ${mark.email}
        AND email_undeliverable_fingerprint IS DISTINCT FROM ${mark.fingerprint}
        AND ${clearClause}
    `);

    return updated > 0 ? 'marked' : 'unchanged';
  }
}
