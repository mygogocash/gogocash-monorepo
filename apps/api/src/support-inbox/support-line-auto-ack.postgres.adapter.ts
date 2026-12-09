import {
  pgSql,
  type PgConnection,
  type PgQueryExecutor,
} from '../data-access/postgres/pg-sql';

import {
  SUPPORT_MESSAGES_TABLE,
  SUPPORT_THREADS_TABLE,
  USERS_TABLE,
  isPgUniqueViolation,
  newObjectIdHex,
  parseObjectIdHex,
  readTimestampOrText,
  supportExecutor,
} from './support-inbox-postgres.shared';
import {
  SupportLineAutoAckPort,
  type InsertLineAutoAckResult,
  type LineAckClaim,
  type LineAckRelease,
  type LineAckThread,
  type NewLineAutoAck,
} from './support-line-auto-ack.port';

type LineThreadPgRow = {
  id: string;
  last_auto_ack_at: Date | string | null;
  last_auto_ack_at_text: string | null;
  gogocash_user_id: string | null;
};

/**
 * Direct-`pg` `SupportLineAutoAckPort` adapter backed by `support_threads`,
 * `support_messages` (`migrations/0023_support_chats.sql`), and `users`
 * (`migrations/0005_core_users.sql`).
 */
export class PostgresSupportLineAutoAckAdapter extends SupportLineAutoAckPort {
  private readonly pg: PgQueryExecutor;

  constructor(connection: PgConnection) {
    super();
    this.pg = supportExecutor(connection);
  }

  async findLineThread(channelUserId: string): Promise<LineAckThread | null> {
    const row = await this.pg.queryOne<LineThreadPgRow>(
      pgSql`SELECT id, last_auto_ack_at, last_auto_ack_at_text, gogocash_user_id
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE channel = 'line_oa'
          AND channel_user_id = ${channelUserId}
        LIMIT 1`,
    );
    if (!row) return null;
    // Like Mongoose hydrated read: a non-date string stored in
    // last_auto_ack_at_text leaves last_auto_ack_at null here.
    const lastAck =
      row.last_auto_ack_at !== null
        ? readTimestampOrText(row.last_auto_ack_at, null)
        : null;
    return {
      _id: row.id,
      last_auto_ack_at: lastAck,
      gogocash_user_id: row.gogocash_user_id ?? null,
    };
  }

  async claimAckSlot(claim: LineAckClaim): Promise<boolean> {
    const threadId = parseObjectIdHex(claim.threadId, 'threadId');
    const nowIso = claim.now.toISOString();
    const updatedIso = new Date().toISOString();

    const previousClause =
      claim.previous === null
        ? pgSql`(last_auto_ack_at IS NULL AND last_auto_ack_at_text IS NULL)`
        : pgSql`last_auto_ack_at = ${claim.previous.toISOString()}`;

    const count = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET last_auto_ack_at = ${nowIso},
            last_auto_ack_at_text = NULL,
            last_auto_ack_at_is_null = NULL,
            updated_at = ${updatedIso}
        WHERE id = ${threadId}
          AND ${previousClause}`,
    );
    return count > 0;
  }

  async releaseAckSlot(release: LineAckRelease): Promise<void> {
    const threadId = parseObjectIdHex(release.threadId, 'threadId');
    const claimedIso = release.claimedAt.toISOString();
    const updatedIso = new Date().toISOString();

    await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET last_auto_ack_at = ${release.previous ? release.previous.toISOString() : null},
            last_auto_ack_at_text = NULL,
            last_auto_ack_at_is_null = ${release.previous === null ? true : null},
            updated_at = ${updatedIso}
        WHERE id = ${threadId}
          AND last_auto_ack_at = ${claimedIso}`,
    );
  }

  async findMemberLocale(memberId: string): Promise<string | null> {
    const id = parseObjectIdHex(memberId, 'memberId');
    const row = await this.pg.queryOne<{ locale: string | null }>(
      pgSql`SELECT locale
        FROM ${USERS_TABLE}
        WHERE id = ${id}
        LIMIT 1`,
    );
    const locale = row?.locale;
    return typeof locale === 'string' ? locale : null;
  }

  async insertAck(ack: NewLineAutoAck): Promise<InsertLineAutoAckResult> {
    const threadId = parseObjectIdHex(ack.threadId, 'threadId');
    const id = newObjectIdHex();
    const nowIso = new Date().toISOString();
    try {
      await this.pg.execute(
        pgSql`INSERT INTO ${SUPPORT_MESSAGES_TABLE} (
            id, thread_id, channel, provider_message_id, direction, body,
            sent_by_admin_id_is_null,
            kind, system_code, system_vars,
            topic_is_null, context_is_null, outcome_is_null,
            sender_display_name_is_null,
            delivery_kind, delivery_state,
            created_at, updated_at
          )
          VALUES (
            ${id}, ${threadId}, 'line_oa', ${ack.providerMessageId},
            'outbound', ${ack.body},
            TRUE,
            'auto_reply', 'ack',
            ${JSON.stringify({ locale: ack.locale, hours: ack.hours })}::jsonb,
            TRUE, TRUE, TRUE,
            TRUE,
            'line_reply', 'sent',
            ${nowIso}, ${nowIso}
          )`,
      );
      return 'inserted';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async extendThreadActivity(query: {
    threadId: string;
    at: Date;
    retainUntil: Date;
  }): Promise<boolean> {
    const threadId = parseObjectIdHex(query.threadId, 'threadId');
    const atIso = query.at.toISOString();
    const retainIso = query.retainUntil.toISOString();
    const updatedIso = new Date().toISOString();

    const count = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET last_message_at = CASE
              WHEN last_message_at IS NULL OR last_message_at < ${atIso}
              THEN ${atIso}
              ELSE last_message_at
            END,
            last_message_at_is_null = NULL,
            retain_until = CASE
              WHEN retain_until IS NULL OR retain_until < ${retainIso}
              THEN ${retainIso}
              ELSE retain_until
            END,
            updated_at = ${updatedIso}
        WHERE id = ${threadId}`,
    );
    return count > 0;
  }
}
