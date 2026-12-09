import {
  pgSql,
  type PgConnection,
  type PgQueryExecutor,
} from '../data-access/postgres/pg-sql';

import {
  SUPPORT_MESSAGES_TABLE,
  SUPPORT_THREADS_TABLE,
  isPgUniqueViolation,
  newObjectIdHex,
  parseObjectIdHex,
  supportExecutor,
} from './support-inbox-postgres.shared';
import {
  SupportInboxSendPort,
  type SupportClaimRow,
  type SupportPendingClaim,
  type SupportReplyNote,
} from './support-inbox-send.port';

type ClaimPgRow = {
  id: string;
  thread_id: string;
  provider_message_id: string;
  provider_retry_key: string | null;
  direction: string;
  body: string;
  delivery_state: string | null;
  delivery_kind: string | null;
};

function toClaimRow(row: ClaimPgRow): SupportClaimRow {
  return {
    id: row.id,
    threadId: row.thread_id,
    providerMessageId: row.provider_message_id,
    providerRetryKey: row.provider_retry_key ?? null,
    direction: row.direction,
    body: row.body,
    deliveryState: (row.delivery_state ??
      null) as SupportClaimRow['deliveryState'],
    deliveryKind: row.delivery_kind ?? null,
  };
}

/**
 * Direct-`pg` `SupportInboxSendPort` adapter backed by `support_threads` and
 * `support_messages` (`migrations/0023_support_chats.sql`).
 */
export class PostgresSupportInboxSendAdapter extends SupportInboxSendPort {
  private readonly pg: PgQueryExecutor;

  constructor(connection: PgConnection) {
    super();
    this.pg = supportExecutor(connection);
  }

  async findClaim(
    channel: string,
    providerMessageId: string,
  ): Promise<SupportClaimRow | null> {
    const row = await this.pg.queryOne<ClaimPgRow>(
      pgSql`SELECT id, thread_id, provider_message_id, provider_retry_key,
               direction, body, delivery_state, delivery_kind
        FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE channel = ${channel}
          AND provider_message_id = ${providerMessageId}
        LIMIT 1`,
    );
    return row ? toClaimRow(row) : null;
  }

  async holdThread(threadId: string, retainUntil: Date): Promise<boolean> {
    const id = parseObjectIdHex(threadId, 'threadId');
    const retainIso = retainUntil.toISOString();
    const nowIso = new Date().toISOString();
    const count = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET retain_until = CASE
              WHEN retain_until IS NULL OR retain_until < ${retainIso}
              THEN ${retainIso}
              ELSE retain_until
            END,
            updated_at = ${nowIso}
        WHERE id = ${id}`,
    );
    return count > 0;
  }

  async insertPendingClaim(
    claim: SupportPendingClaim,
  ): Promise<
    { outcome: 'inserted'; row: SupportClaimRow } | { outcome: 'duplicate' }
  > {
    const threadId = parseObjectIdHex(claim.threadId, 'threadId');
    const id = newObjectIdHex();
    const nowIso = new Date().toISOString();
    try {
      const row = await this.pg.queryOne<ClaimPgRow>(
        pgSql`INSERT INTO ${SUPPORT_MESSAGES_TABLE} (
            id, thread_id, channel, provider_message_id, provider_retry_key,
            direction, body, sent_by_admin_id, kind,
            system_code_is_null, system_vars, topic_is_null, context_is_null,
            outcome_is_null, sender_display_name_is_null,
            delivery_kind, delivery_state, created_at, updated_at
          )
          VALUES (
            ${id}, ${threadId}, ${claim.channel}, ${claim.providerMessageId},
            ${claim.retryKey}, 'outbound', ${claim.body}, ${claim.actorId},
            'text', TRUE, 'null'::jsonb, TRUE, TRUE, TRUE, TRUE,
            ${claim.deliveryKind}, 'pending', ${nowIso}, ${nowIso}
          )
          RETURNING id, thread_id, provider_message_id, provider_retry_key,
                    direction, body, delivery_state, delivery_kind`,
      );
      return { outcome: 'inserted', row: toClaimRow(row!) };
    } catch (error) {
      if (!isPgUniqueViolation(error)) throw error;
      return { outcome: 'duplicate' };
    }
  }

  async reclaimFailedClaim(input: {
    messageId: string;
    actorId: string;
    retryKey: string | null;
  }): Promise<SupportClaimRow | null> {
    const id = parseObjectIdHex(input.messageId, 'messageId');
    const nowIso = new Date().toISOString();
    const retryClause = input.retryKey
      ? pgSql`provider_retry_key = ${input.retryKey},`
      : pgSql``;
    const row = await this.pg.queryOne<ClaimPgRow>(
      pgSql`UPDATE ${SUPPORT_MESSAGES_TABLE}
        SET delivery_state = 'pending',
            delivery_state_is_null = NULL,
            sent_by_admin_id = ${input.actorId},
            sent_by_admin_id_is_null = NULL,
            ${retryClause}
            updated_at = ${nowIso}
        WHERE id = ${id}
          AND delivery_state = 'failed'
        RETURNING id, thread_id, provider_message_id, provider_retry_key,
                  direction, body, delivery_state, delivery_kind`,
    );
    return row ? toClaimRow(row) : null;
  }

  async markClaimState(input: {
    messageId: string;
    state: 'sent' | 'failed';
    visibleAt: Date | null;
  }): Promise<void> {
    const id = parseObjectIdHex(input.messageId, 'messageId');
    const nowIso = new Date().toISOString();
    const visibleClause = input.visibleAt
      ? pgSql`created_at = ${input.visibleAt.toISOString()}, created_at_is_null = NULL,`
      : pgSql``;
    await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_MESSAGES_TABLE}
        SET delivery_state = ${input.state},
            delivery_state_is_null = NULL,
            ${visibleClause}
            updated_at = ${nowIso}
        WHERE id = ${id}`,
    );
  }

  async noteReplyOnThread(note: SupportReplyNote): Promise<void> {
    const id = parseObjectIdHex(note.threadId, 'threadId');
    const nowIso = note.now.toISOString();
    const retainIso = note.retainUntil.toISOString();
    const updatedIso = new Date().toISOString();

    await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET last_message_at = CASE
              WHEN last_message_at IS NULL OR last_message_at < ${nowIso}
              THEN ${nowIso}
              ELSE last_message_at
            END,
            last_message_at_is_null = NULL,
            retain_until = CASE
              WHEN retain_until IS NULL OR retain_until < ${retainIso}
              THEN ${retainIso}
              ELSE retain_until
            END,
            updated_at = ${updatedIso}
        WHERE id = ${id}`,
    );

    const inboundClause =
      note.lastInboundAt === null
        ? pgSql`(last_inbound_at IS NULL AND last_inbound_at_text IS NULL)`
        : pgSql`last_inbound_at = ${note.lastInboundAt.toISOString()}`;

    await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET status = 'waiting_customer',
            updated_at = ${updatedIso}
        WHERE id = ${id}
          AND status = ${note.status}
          AND ${inboundClause}`,
    );
  }
}
