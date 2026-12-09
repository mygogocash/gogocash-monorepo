import type { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgJoin,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import {
  indexFacts,
  matchesBtreeIndex,
  newObjectIdHex,
  parseOptionalPgDate,
  pgUtcSelect,
  relationKind,
  requireObjectIdHex,
  toObjectId,
} from './notification.postgres.helpers';
import {
  NotificationDeliveryPort,
  type EmailCountGroup,
  type EmailCountQuery,
  type NotificationDeliveryActivity,
  type NotificationDeliveryClaim,
  type NotificationDeliveryPageWindow,
  type NotificationDeliveryRow,
  type NotificationDeliverySettlement,
  type NotificationDeliverySlot,
  type NotificationDeliveryUndeliverableSkip,
} from './notification-delivery.port';
import type { NotificationEventVars } from './notification-event.catalog';

const TABLE = 'notification_deliveries';

const COUNT_INDEX_COLUMNS = [
  { name: 'event_key', descending: false },
  { name: 'channel', descending: false },
  { name: 'created_at', descending: true },
] as const;

const ALLOWED_VARS_KEYS = [
  'amount',
  'currency',
  'merchant',
  'method',
  'reference',
  'points',
  'questName',
  'reason',
  'occurredAt',
  'detail',
  'inviterReward',
  'dueAt',
  'withdrawableWhen',
] as const satisfies ReadonlyArray<keyof NotificationEventVars>;

type VisiblePagePgRow = {
  id: string;
  user_id: string;
  event_key: string;
  channel: string;
  idempotency_key: string;
  status: string;
  skip_reason: string | null;
  undeliverable_reason: string | null;
  provider_message_id: string | null;
  created_at: string | null;
  updated_at: string | null;
  sent_at: string | null;
  provider_error_kind: string | null;
  vars: NotificationEventVars | null;
  provider_outcome: Record<string, unknown> | null;
};

type CountPgRow = {
  event_key: string;
  channel: string;
  status: string;
  kind: string | null;
  count: string | number | bigint;
  last_sent_at: string | null;
};

function sanitizeVars(vars: NotificationEventVars): string | null {
  if (!vars || typeof vars !== 'object') {
    throw new Error('Delivery activity vars must be an object');
  }
  const clean: Record<string, string> = {};
  for (const key of ALLOWED_VARS_KEYS) {
    const val = vars[key];
    if (typeof val === 'string') {
      clean[key] = val;
    }
  }
  return Object.keys(clean).length > 0 ? JSON.stringify(clean) : null;
}

function assertStringField(
  value: unknown,
  field: string,
  nonEmpty = false,
): string {
  if (typeof value !== 'string' || (nonEmpty && value === '')) {
    throw new Error(`Invalid delivery field: ${field}`);
  }
  return value;
}

function assertValidDate(value: unknown, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new Error(`Invalid delivery date field: ${field}`);
  }
  return value;
}

/**
 * `NotificationDeliveryPort` on PostgreSQL via direct `pg` (`pg-sql.ts`),
 * backed by `notification_deliveries` (`0045_user_identity_and_erasure_tables.sql`).
 */
export class PostgresNotificationDeliveryAdapter extends NotificationDeliveryPort {
  private readonly db: PgPoolExecutor;
  private readonly schemaName: string | undefined;
  private readonly table: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.schemaName = schema;
    this.table = pgTable(TABLE, schema);
  }

  async countVisible(userId: Types.ObjectId, channel: string): Promise<number> {
    const userHex = requireObjectIdHex(userId);
    const row = await this.db.queryOne<{ count: string | number }>(pgSql`
      SELECT count(*)::int AS count
      FROM ${this.table}
      WHERE user_id = ${userHex}
        AND channel = ${channel}
        AND status <> 'failed'
    `);
    return Number(row?.count ?? 0);
  }

  async findVisiblePage(
    userId: Types.ObjectId,
    channel: string,
    window: NotificationDeliveryPageWindow,
  ): Promise<NotificationDeliveryRow[]> {
    const userHex = requireObjectIdHex(userId);
    const rows = await this.db.query<VisiblePagePgRow>(pgSql`
      SELECT id,
             user_id,
             event_key,
             channel,
             idempotency_key,
             status,
             skip_reason,
             undeliverable_reason,
             provider_message_id,
             ${pgUtcSelect('created_at')},
             ${pgUtcSelect('updated_at')},
             ${pgUtcSelect('sent_at')},
             provider_error_kind,
             vars,
             provider_outcome
      FROM ${this.table}
      WHERE user_id = ${userHex}
        AND channel = ${channel}
        AND status <> 'failed'
      ORDER BY created_at DESC NULLS LAST, id ASC
      LIMIT ${window.limit}
      OFFSET ${window.skip}
    `);
    return rows.map((row) => {
      const out: Record<string, unknown> = {
        _id: toObjectId(row.id),
        user_id: toObjectId(row.user_id),
        event_key: row.event_key,
        channel: row.channel,
        idempotency_key: row.idempotency_key,
        status: row.status,
      };
      if (row.skip_reason !== null) out.skip_reason = row.skip_reason;
      if (row.undeliverable_reason !== null) {
        out.undeliverable_reason = row.undeliverable_reason;
      }
      if (row.provider_message_id !== null) {
        out.provider_message_id = row.provider_message_id;
      }
      const createdAt = parseOptionalPgDate(row.created_at);
      if (createdAt !== undefined) out.createdAt = createdAt;
      const updatedAt = parseOptionalPgDate(row.updated_at);
      if (updatedAt !== undefined) out.updatedAt = updatedAt;
      const sentAt = parseOptionalPgDate(row.sent_at);
      if (sentAt !== undefined) out.sent_at = sentAt;
      if (row.provider_error_kind !== null) {
        out.provider_error_kind = row.provider_error_kind;
      }
      if (row.vars !== null) out.vars = row.vars;
      if (row.provider_outcome !== null) {
        out.provider_outcome = row.provider_outcome;
      }
      return out as NotificationDeliveryRow;
    });
  }

  async outcomeCountsByMessage(
    query: EmailCountQuery,
    options: { maxTimeMS: number },
  ): Promise<EmailCountGroup[]> {
    const timeoutMs = Math.max(0, options.maxTimeMS);
    const rows = await this.db.runWithStatementTimeout(`${timeoutMs}ms`, (tx) =>
      tx.query<CountPgRow>(pgSql`
        SELECT event_key,
               channel,
               status,
               provider_error_kind AS kind,
               count(*)::int AS count,
               to_char(max(sent_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_sent_at
        FROM ${this.table}
        WHERE event_key IN (
                SELECT jsonb_array_elements_text(${JSON.stringify([...query.keys])}::jsonb)
              )
          AND channel IN (
                SELECT jsonb_array_elements_text(${JSON.stringify([...query.channels])}::jsonb)
              )
          AND created_at >= ${query.from.toISOString()}::timestamptz
          AND created_at < ${query.to.toISOString()}::timestamptz
        GROUP BY event_key, channel, status, provider_error_kind
      `),
    );

    return rows.map((row) => {
      const id: EmailCountGroup['_id'] = {
        event_key: row.event_key,
        channel: row.channel,
        status: row.status,
      };
      if (row.kind !== null) id.kind = row.kind;
      return {
        _id: id,
        count: Number(row.count),
        last_sent_at:
          row.last_sent_at !== null ? new Date(row.last_sent_at) : null,
      };
    });
  }

  async countIndexReady(): Promise<boolean> {
    const kind = await relationKind(this.db, TABLE, this.schemaName);
    if (kind === null) return false;
    await this.db.query(pgSql`SELECT event_key FROM ${this.table} LIMIT 1`);
    const facts = await indexFacts(this.db, TABLE, this.schemaName);
    return facts.some((fact) =>
      matchesBtreeIndex(fact, { unique: false, columns: COUNT_INDEX_COLUMNS }),
    );
  }

  async claimSlot(slot: NotificationDeliverySlot): Promise<'claimed' | 'held'> {
    const id = newObjectIdHex();
    const userHex = requireObjectIdHex(slot.userId);
    const eventKey = assertStringField(slot.eventKey, 'eventKey');
    const channel = assertStringField(slot.channel, 'channel');
    const idempotencyKey = assertStringField(
      slot.idempotencyKey,
      'idempotencyKey',
      true,
    );
    const sentAt = assertValidDate(slot.sentAt, 'sentAt');
    const nowIso = new Date().toISOString();

    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.table} (
          id,
          user_id,
          event_key,
          channel,
          idempotency_key,
          status,
          sent_at,
          created_at,
          updated_at
        )
        VALUES (
          ${id},
          ${userHex},
          ${eventKey},
          ${channel},
          ${idempotencyKey},
          'sent',
          ${sentAt.toISOString()}::timestamptz,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
      return 'claimed';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'held';
      throw error;
    }
  }

  async releaseSlot(idempotencyKey: string): Promise<boolean> {
    if (typeof idempotencyKey !== 'string' || idempotencyKey === '') {
      return false;
    }
    const deleted = await this.db.execute(pgSql`
      DELETE FROM ${this.table}
      WHERE idempotency_key = ${idempotencyKey}
    `);
    return deleted === 1;
  }

  async claimOccurrence(
    claim: NotificationDeliveryClaim,
  ): Promise<'claimed' | 'duplicate'> {
    const id = newObjectIdHex();
    const userHex = requireObjectIdHex(claim.userId);
    const eventKey = assertStringField(claim.eventKey, 'eventKey');
    const channel = assertStringField(claim.channel, 'channel');
    const idempotencyKey = assertStringField(
      claim.idempotencyKey,
      'idempotencyKey',
    );
    const nowIso = new Date().toISOString();

    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.table} (
          id,
          user_id,
          event_key,
          channel,
          idempotency_key,
          status,
          created_at,
          updated_at
        )
        VALUES (
          ${id},
          ${userHex},
          ${eventKey},
          ${channel},
          ${idempotencyKey},
          'claimed',
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
      return 'claimed';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async recordActivity(
    row: NotificationDeliveryActivity,
  ): Promise<'written' | 'duplicate'> {
    const id = newObjectIdHex();
    const userHex = requireObjectIdHex(row.userId);
    const eventKey = assertStringField(row.eventKey, 'eventKey');
    const channel = assertStringField(row.channel, 'channel');
    const idempotencyKey = assertStringField(
      row.idempotencyKey,
      'idempotencyKey',
    );
    const sentAt = assertValidDate(row.sentAt, 'sentAt');
    const varsJson = sanitizeVars(row.vars);
    const nowIso = new Date().toISOString();

    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.table} (
          id,
          user_id,
          event_key,
          channel,
          idempotency_key,
          status,
          sent_at,
          vars,
          created_at,
          updated_at
        )
        VALUES (
          ${id},
          ${userHex},
          ${eventKey},
          ${channel},
          ${idempotencyKey},
          'sent',
          ${sentAt.toISOString()}::timestamptz,
          ${varsJson}::jsonb,
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
      return 'written';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async recordUndeliverableSkip(
    row: NotificationDeliveryUndeliverableSkip,
  ): Promise<'written' | 'duplicate'> {
    const id = newObjectIdHex();
    const userHex = requireObjectIdHex(row.userId);
    const eventKey = assertStringField(row.eventKey, 'eventKey');
    const channel = assertStringField(row.channel, 'channel');
    const idempotencyKey = assertStringField(
      row.idempotencyKey,
      'idempotencyKey',
    );
    const reason = assertStringField(
      row.undeliverableReason,
      'undeliverableReason',
    );
    const nowIso = new Date().toISOString();

    try {
      await this.db.execute(pgSql`
        INSERT INTO ${this.table} (
          id,
          user_id,
          event_key,
          channel,
          idempotency_key,
          status,
          skip_reason,
          undeliverable_reason,
          created_at,
          updated_at
        )
        VALUES (
          ${id},
          ${userHex},
          ${eventKey},
          ${channel},
          ${idempotencyKey},
          'skipped',
          'undeliverable',
          ${reason},
          ${nowIso}::timestamptz,
          ${nowIso}::timestamptz
        )
      `);
      return 'written';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async settleAfterSend(
    idempotencyKey: string,
    settlement: NotificationDeliverySettlement,
  ): Promise<'applied' | 'lost'> {
    const nowIso = new Date().toISOString();
    const sets: PgSqlFragment[] = [pgSql`updated_at = ${nowIso}::timestamptz`];
    if (settlement.status === 'sent') {
      sets.push(pgSql`status = 'sent'`);
      sets.push(
        pgSql`sent_at = ${settlement.sentAt.toISOString()}::timestamptz`,
      );
      if (settlement.providerMessageId !== undefined) {
        sets.push(pgSql`provider_message_id = ${settlement.providerMessageId}`);
      }
    } else {
      sets.push(pgSql`status = 'failed'`);
      if (settlement.providerErrorKind !== undefined) {
        sets.push(pgSql`provider_error_kind = ${settlement.providerErrorKind}`);
      }
    }

    const updated = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET ${pgJoin(sets, ', ')}
      WHERE idempotency_key = ${idempotencyKey}
    `);
    return updated === 1 ? 'applied' : 'lost';
  }
}
