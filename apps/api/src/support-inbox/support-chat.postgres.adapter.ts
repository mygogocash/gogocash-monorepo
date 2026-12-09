import {
  pgSql,
  type PgConnection,
  type PgQueryExecutor,
} from '../data-access/postgres/pg-sql';

import {
  PG_DELIVERED_MESSAGE_CONDITION,
  SUPPORT_MESSAGES_TABLE,
  SUPPORT_THREADS_TABLE,
  isPgUniqueViolation,
  newObjectIdHex,
  parseObjectIdHex,
  readMarkedNullable,
  readMessageContext,
  readSystemVars,
  supportExecutor,
  toNullableUtcDate,
  toUtcDate,
  type SupportChatContextRow,
} from './support-inbox-postgres.shared';
import {
  SupportChatPort,
  type InsertAutoReplyResult,
  type InsertMemberMessageResult,
  type NewAutoReply,
  type NewMemberMessage,
  type SupportChatCursor,
  type SupportChatMessage,
  type SupportChatReadPosition,
  type SupportChatReadThread,
  type SupportChatStatusRule,
  type SupportChatThread,
} from './support-chat.port';

type ChatThreadPgRow = {
  id: string;
  gogocash_user_id: string | null;
  gogocash_user_id_is_null: boolean | null;
  status: string | null;
  last_message_at: Date | string | null;
  last_message_at_is_null: boolean | null;
  member_last_read_at: Date | string | null;
  member_last_read_at_is_null: boolean | null;
  member_last_read_id: string | null;
  member_last_read_id_is_null: boolean | null;
  staff_last_read_at: Date | string | null;
  staff_last_read_at_is_null: boolean | null;
  support_blocked_until: Date | string | null;
  support_blocked_until_is_null: boolean | null;
  support_block_present: boolean | null;
};

type ChatMessagePgRow = SupportChatContextRow & {
  id: string;
  thread_id: string;
  direction: string;
  body: string;
  kind: string | null;
  kind_is_null: boolean | null;
  system_code: string | null;
  system_code_is_null: boolean | null;
  system_vars: unknown;
  system_vars_type: string | null;
  topic: string | null;
  topic_is_null: boolean | null;
  outcome: string | null;
  outcome_is_null: boolean | null;
  created_at: Date | string | null;
  created_at_is_null: boolean | null;
};

const CHAT_MESSAGE_COLUMNS = pgSql`id, thread_id, direction, body,
  kind, kind_is_null, system_code, system_code_is_null,
  system_vars, jsonb_typeof(system_vars) AS system_vars_type,
  topic, topic_is_null, outcome, outcome_is_null,
  context_type, context_ref_id, context_is_null,
  snapshot_shop_name, snapshot_shop_name_is_null,
  snapshot_source_status, snapshot_source_status_is_null,
  snapshot_amount_minor, snapshot_amount_minor_is_null,
  snapshot_currency, snapshot_currency_is_null,
  snapshot_occurred_at, snapshot_occurred_at_is_null,
  snapshot_is_null,
  created_at, created_at_is_null`;

const CHAT_THREAD_COLUMNS = pgSql`id,
  gogocash_user_id, gogocash_user_id_is_null,
  status,
  last_message_at, last_message_at_is_null,
  member_last_read_at, member_last_read_at_is_null,
  member_last_read_id, member_last_read_id_is_null,
  staff_last_read_at, staff_last_read_at_is_null,
  support_blocked_until, support_blocked_until_is_null,
  support_block_present`;

function toChatThread(row: ChatThreadPgRow): SupportChatThread {
  const gogocashUserId = readMarkedNullable(
    row.gogocash_user_id,
    row.gogocash_user_id_is_null,
  );
  const lastMessageAt = readMarkedNullable(
    toNullableUtcDate(row.last_message_at, 'last_message_at'),
    row.last_message_at_is_null,
  );
  const memberLastReadAt = readMarkedNullable(
    toNullableUtcDate(row.member_last_read_at, 'member_last_read_at'),
    row.member_last_read_at_is_null,
  );
  const memberLastReadId = readMarkedNullable(
    row.member_last_read_id,
    row.member_last_read_id_is_null,
  );
  const staffLastReadAt = readMarkedNullable(
    toNullableUtcDate(row.staff_last_read_at, 'staff_last_read_at'),
    row.staff_last_read_at_is_null,
  );
  const blockedUntil = readMarkedNullable(
    toNullableUtcDate(row.support_blocked_until, 'support_blocked_until'),
    row.support_blocked_until_is_null,
  );

  return {
    _id: row.id,
    ...(gogocashUserId !== undefined
      ? { gogocash_user_id: gogocashUserId }
      : {}),
    ...(row.status !== null ? { status: row.status } : {}),
    ...(lastMessageAt !== undefined ? { last_message_at: lastMessageAt } : {}),
    ...(memberLastReadAt !== undefined
      ? { member_last_read_at: memberLastReadAt }
      : {}),
    ...(memberLastReadId !== undefined
      ? { member_last_read_id: memberLastReadId }
      : {}),
    ...(staffLastReadAt !== undefined
      ? { staff_last_read_at: staffLastReadAt }
      : {}),
    ...(blockedUntil !== undefined
      ? { support_blocked_until: blockedUntil }
      : {}),
    support_blocked: row.support_block_present === true,
  };
}

function toChatMessage(row: ChatMessagePgRow): SupportChatMessage {
  const kind = readMarkedNullable(row.kind, row.kind_is_null);
  const systemCode = readMarkedNullable(
    row.system_code,
    row.system_code_is_null,
  );
  const systemVars = readSystemVars(row.system_vars, row.system_vars_type);
  const topic = readMarkedNullable(row.topic, row.topic_is_null);
  const context = readMessageContext(row) as SupportChatMessage['context'];
  const outcome = readMarkedNullable(row.outcome, row.outcome_is_null);
  const createdAt =
    row.created_at !== null
      ? toUtcDate(row.created_at, 'created_at')
      : undefined;

  return {
    _id: row.id,
    thread_id: row.thread_id,
    direction: row.direction,
    body: row.body,
    ...(kind !== undefined ? { kind } : {}),
    ...(systemCode !== undefined ? { system_code: systemCode } : {}),
    ...(systemVars !== undefined ? { system_vars: systemVars } : {}),
    ...(topic !== undefined ? { topic } : {}),
    ...(context !== undefined ? { context } : {}),
    ...(outcome !== undefined ? { outcome } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
  };
}

/**
 * Direct-`pg` `SupportChatPort` adapter backed by `support_threads` and
 * `support_messages` (`migrations/0023_support_chats.sql`).
 */
export class PostgresSupportChatAdapter extends SupportChatPort {
  private readonly pg: PgQueryExecutor;

  constructor(connection: PgConnection) {
    super();
    this.pg = supportExecutor(connection);
  }

  async listNewerMessages(query: {
    threadId: string;
    after: SupportChatCursor;
    limit: number;
  }): Promise<SupportChatMessage[]> {
    const threadId = parseObjectIdHex(query.threadId, 'threadId');
    const afterId = parseObjectIdHex(query.after.id, 'after.id');
    const afterIso = query.after.at.toISOString();
    const rows = await this.pg.query<ChatMessagePgRow>(
      pgSql`SELECT ${CHAT_MESSAGE_COLUMNS}
        FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE thread_id = ${threadId}
          AND ${PG_DELIVERED_MESSAGE_CONDITION}
          AND (
            created_at > ${afterIso}
            OR (created_at = ${afterIso} AND id > ${afterId})
          )
        ORDER BY created_at ASC, id COLLATE "C" ASC
        LIMIT ${query.limit}`,
    );
    return rows.map(toChatMessage);
  }

  async listOverlapMessages(query: {
    threadId: string;
    before: SupportChatCursor;
    notBefore: Date;
    limit: number;
  }): Promise<SupportChatMessage[]> {
    const threadId = parseObjectIdHex(query.threadId, 'threadId');
    const beforeId = parseObjectIdHex(query.before.id, 'before.id');
    const beforeIso = query.before.at.toISOString();
    const notBeforeIso = query.notBefore.toISOString();
    const rows = await this.pg.query<ChatMessagePgRow>(
      pgSql`SELECT ${CHAT_MESSAGE_COLUMNS}
        FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE thread_id = ${threadId}
          AND ${PG_DELIVERED_MESSAGE_CONDITION}
          AND created_at >= ${notBeforeIso}
          AND (
            created_at < ${beforeIso}
            OR (created_at = ${beforeIso} AND id < ${beforeId})
          )
        ORDER BY created_at DESC NULLS LAST, id COLLATE "C" DESC
        LIMIT ${query.limit}`,
    );
    return rows.map(toChatMessage);
  }

  async listMessagePage(query: {
    threadId: string;
    before: SupportChatCursor | null;
    limit: number;
  }): Promise<SupportChatMessage[]> {
    const threadId = parseObjectIdHex(query.threadId, 'threadId');
    let beforeClause = pgSql``;
    if (query.before) {
      const beforeId = parseObjectIdHex(query.before.id, 'before.id');
      const beforeIso = query.before.at.toISOString();
      beforeClause = pgSql`AND (
        created_at < ${beforeIso}
        OR (created_at = ${beforeIso} AND id < ${beforeId})
      )`;
    }
    const rows = await this.pg.query<ChatMessagePgRow>(
      pgSql`SELECT ${CHAT_MESSAGE_COLUMNS}
        FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE thread_id = ${threadId}
          AND ${PG_DELIVERED_MESSAGE_CONDITION}
          ${beforeClause}
        ORDER BY created_at DESC NULLS LAST, id COLLATE "C" DESC
        LIMIT ${query.limit}`,
    );
    return rows.map(toChatMessage);
  }

  async findMessageByProviderId(
    providerMessageId: string,
  ): Promise<SupportChatMessage | null> {
    const row = await this.pg.queryOne<ChatMessagePgRow>(
      pgSql`SELECT ${CHAT_MESSAGE_COLUMNS}
        FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE channel = 'in_app'
          AND provider_message_id = ${providerMessageId}
        LIMIT 1`,
    );
    return row ? toChatMessage(row) : null;
  }

  async insertMemberMessage(
    message: NewMemberMessage,
  ): Promise<InsertMemberMessageResult> {
    const threadId = parseObjectIdHex(message.threadId, 'threadId');
    const refId = message.context
      ? parseObjectIdHex(message.context.refId, 'context.refId')
      : null;
    const id = newObjectIdHex();
    const nowIso = new Date().toISOString();
    const snap = message.context?.snapshot ?? null;

    try {
      const row = await this.pg.queryOne<ChatMessagePgRow>(
        pgSql`INSERT INTO ${SUPPORT_MESSAGES_TABLE} (
            id, thread_id, channel, provider_message_id, direction, body,
            sent_by_admin_id_is_null,
            kind,
            system_code_is_null, system_vars,
            topic, topic_is_null,
            context_type, context_ref_id, context_is_null,
            snapshot_shop_name, snapshot_shop_name_is_null,
            snapshot_source_status, snapshot_source_status_is_null,
            snapshot_amount_minor, snapshot_amount_minor_is_null,
            snapshot_currency, snapshot_currency_is_null,
            snapshot_occurred_at, snapshot_occurred_at_is_null,
            snapshot_is_null,
            outcome, outcome_is_null,
            sender_display_name_is_null,
            delivery_kind_is_null,
            created_at, updated_at
          )
          VALUES (
            ${id}, ${threadId}, 'in_app', ${message.providerMessageId},
            'inbound', ${message.body},
            TRUE,
            ${message.kind},
            TRUE, 'null'::jsonb,
            ${message.topic}, ${message.topic === null ? true : null},
            ${message.context ? message.context.type : null},
            ${refId},
            ${message.context === null ? true : null},
            ${snap ? snap.shop_name : null},
            ${snap && snap.shop_name === null ? true : null},
            ${snap ? snap.source_status : null},
            ${snap && snap.source_status === null ? true : null},
            ${snap ? snap.amount_minor : null},
            ${snap && snap.amount_minor === null ? true : null},
            ${snap ? snap.currency : null},
            ${snap && snap.currency === null ? true : null},
            ${snap?.occurred_at ? snap.occurred_at.toISOString() : null},
            ${snap && snap.occurred_at === null ? true : null},
            ${message.context?.snapshot === null ? true : null},
            ${message.outcome}, ${message.outcome === null ? true : null},
            TRUE,
            TRUE,
            ${nowIso}, ${nowIso}
          )
          RETURNING ${CHAT_MESSAGE_COLUMNS}`,
      );
      return { outcome: 'inserted', message: toChatMessage(row!) };
    } catch (error) {
      if (!isPgUniqueViolation(error)) throw error;
      const winner = await this.findMessageByProviderId(
        message.providerMessageId,
      );
      if (!winner) throw error;
      return { outcome: 'duplicate', winner };
    }
  }

  async deleteMessage(messageId: string): Promise<boolean> {
    const id = parseObjectIdHex(messageId, 'messageId');
    const count = await this.pg.execute(
      pgSql`DELETE FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE id = ${id}`,
    );
    return count > 0;
  }

  async advanceReadPosition(
    thread: SupportChatReadThread,
    position: { at: Date; id: string | null },
  ): Promise<boolean> {
    const threadId = parseObjectIdHex(thread.id, 'thread.id');
    const posId =
      position.id === null
        ? null
        : parseObjectIdHex(position.id, 'position.id');
    const atIso = position.at.toISOString();
    const nowIso = new Date().toISOString();

    const moved = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET member_last_read_at = ${atIso},
            member_last_read_at_is_null = NULL,
            member_last_read_id = ${posId},
            member_last_read_id_is_null = ${posId === null ? true : null},
            updated_at = ${nowIso}
        WHERE id = ${threadId}
          AND channel = 'in_app'
          AND channel_user_id = ${thread.memberId}
          AND (member_last_read_at IS NULL OR member_last_read_at < ${atIso})`,
    );
    if (moved > 0) return true;

    const idCondition =
      posId !== null
        ? pgSql`member_last_read_id IS NOT NULL AND member_last_read_id < ${posId}`
        : pgSql`member_last_read_id IS NOT NULL`;

    const sameMillisecond = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET member_last_read_id = ${posId},
            member_last_read_id_is_null = ${posId === null ? true : null},
            updated_at = ${nowIso}
        WHERE id = ${threadId}
          AND channel = 'in_app'
          AND channel_user_id = ${thread.memberId}
          AND member_last_read_at = ${atIso}
          AND ${idCondition}`,
    );
    return sameMillisecond > 0;
  }

  async findMemberThread(memberId: string): Promise<SupportChatThread | null> {
    const row = await this.pg.queryOne<ChatThreadPgRow>(
      pgSql`SELECT ${CHAT_THREAD_COLUMNS}
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE channel = 'in_app'
          AND channel_user_id = ${memberId}
        LIMIT 1`,
    );
    return row ? toChatThread(row) : null;
  }

  async countUnreadMessages(query: {
    threadId: string;
    readPosition: SupportChatReadPosition | null;
    limit: number;
  }): Promise<number> {
    const threadId = parseObjectIdHex(query.threadId, 'threadId');
    let cursorClause = pgSql``;
    const position = query.readPosition;
    if (position) {
      const atIso = position.at.toISOString();
      if (position.id !== null) {
        const posId = parseObjectIdHex(position.id, 'readPosition.id');
        cursorClause = pgSql`AND (
          created_at > ${atIso}
          OR (created_at = ${atIso} AND id > ${posId})
        )`;
      } else {
        cursorClause = pgSql`AND created_at > ${atIso}`;
      }
    }

    const row = await this.pg.queryOne<{ count: number }>(
      pgSql`SELECT COUNT(*)::int AS count
        FROM (
          SELECT 1
          FROM ${SUPPORT_MESSAGES_TABLE}
          WHERE thread_id = ${threadId}
            AND direction = 'outbound'
            AND ${PG_DELIVERED_MESSAGE_CONDITION}
            ${cursorClause}
          LIMIT ${query.limit}
        ) AS bounded`,
    );
    return Number(row?.count ?? 0);
  }

  async countMemberMessagesSince(query: {
    threadId: string;
    since: Date;
    limit: number;
  }): Promise<number> {
    const threadId = parseObjectIdHex(query.threadId, 'threadId');
    const sinceIso = query.since.toISOString();
    const row = await this.pg.queryOne<{ count: number }>(
      pgSql`SELECT COUNT(*)::int AS count
        FROM (
          SELECT 1
          FROM ${SUPPORT_MESSAGES_TABLE}
          WHERE thread_id = ${threadId}
            AND direction = 'inbound'
            AND created_at >= ${sinceIso}
          LIMIT ${query.limit}
        ) AS bounded`,
    );
    return Number(row?.count ?? 0);
  }

  async applyMemberMessage(
    threadId: string,
    rule: SupportChatStatusRule,
    stamp: { now: Date; retainUntil: Date },
  ): Promise<SupportChatThread | null> {
    const id = parseObjectIdHex(threadId, 'threadId');
    const nowIso = stamp.now.toISOString();
    const retainIso = stamp.retainUntil.toISOString();
    const updatedIso = new Date().toISOString();

    if (rule === 'open_for_staff') {
      await this.pg.execute(
        pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
          SET status = 'open',
              closed_at = NULL,
              closed_at_is_null = TRUE,
              closed_by_admin_id = NULL,
              closed_by_admin_id_is_null = TRUE,
              resolved_via = NULL,
              resolved_via_is_null = TRUE,
              updated_at = ${updatedIso}
          WHERE id = ${id}`,
      );
    } else if (rule === 'close_as_self_served') {
      await this.pg.execute(
        pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
          SET status = 'closed',
              closed_at = ${nowIso},
              closed_at_is_null = NULL,
              closed_by_admin_id = NULL,
              closed_by_admin_id_is_null = TRUE,
              resolved_via = 'self_serve',
              resolved_via_is_null = NULL,
              updated_at = ${updatedIso}
          WHERE id = ${id}
            AND (status IS NULL OR status <> 'closed')`,
      );
    } else {
      await this.pg.execute(
        pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
          SET status = 'self_serve',
              closed_at = NULL,
              closed_at_is_null = TRUE,
              closed_by_admin_id = NULL,
              closed_by_admin_id_is_null = TRUE,
              resolved_via = NULL,
              resolved_via_is_null = TRUE,
              updated_at = ${updatedIso}
          WHERE id = ${id}
            AND status = 'closed'`,
      );
    }

    const row = await this.pg.queryOne<ChatThreadPgRow>(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET last_inbound_at = ${nowIso},
            last_inbound_at_text = NULL,
            last_message_at = CASE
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
        WHERE id = ${id}
        RETURNING ${CHAT_THREAD_COLUMNS}`,
    );
    return row ? toChatThread(row) : null;
  }

  async claimAutoAck(query: {
    threadId: string;
    cutoff: Date;
    now: Date;
  }): Promise<boolean> {
    const id = parseObjectIdHex(query.threadId, 'threadId');
    const cutoffIso = query.cutoff.toISOString();
    const nowIso = query.now.toISOString();
    const updatedIso = new Date().toISOString();

    const count = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET last_auto_ack_at = ${nowIso},
            last_auto_ack_at_text = NULL,
            last_auto_ack_at_is_null = NULL,
            updated_at = ${updatedIso}
        WHERE id = ${id}
          AND (
            (last_auto_ack_at IS NULL AND last_auto_ack_at_text IS NULL)
            OR last_auto_ack_at < ${cutoffIso}
          )`,
    );
    return count > 0;
  }

  async insertAutoReply(reply: NewAutoReply): Promise<InsertAutoReplyResult> {
    const threadId = parseObjectIdHex(reply.threadId, 'threadId');
    const refId = reply.context
      ? parseObjectIdHex(reply.context.refId, 'context.refId')
      : null;
    const id = newObjectIdHex();
    const nowIso = new Date().toISOString();
    const snap = reply.context?.snapshot ?? null;

    try {
      const row = await this.pg.queryOne<ChatMessagePgRow>(
        pgSql`INSERT INTO ${SUPPORT_MESSAGES_TABLE} (
            id, thread_id, channel, provider_message_id, direction, body,
            sent_by_admin_id_is_null,
            kind, system_code, system_vars,
            topic, topic_is_null,
            context_type, context_ref_id, context_is_null,
            snapshot_shop_name, snapshot_shop_name_is_null,
            snapshot_source_status, snapshot_source_status_is_null,
            snapshot_amount_minor, snapshot_amount_minor_is_null,
            snapshot_currency, snapshot_currency_is_null,
            snapshot_occurred_at, snapshot_occurred_at_is_null,
            snapshot_is_null,
            outcome_is_null,
            sender_display_name_is_null,
            delivery_kind,
            created_at, updated_at
          )
          VALUES (
            ${id}, ${threadId}, 'in_app', ${reply.providerMessageId},
            'outbound', ${reply.body},
            TRUE,
            'auto_reply', ${reply.systemCode},
            ${JSON.stringify(reply.systemVars)}::jsonb,
            ${reply.topic ?? null},
            ${reply.topic === undefined ? true : null},
            ${reply.context ? reply.context.type : null},
            ${refId},
            ${reply.context === undefined ? true : null},
            ${snap ? snap.shop_name : null},
            ${snap && snap.shop_name === null ? true : null},
            ${snap ? snap.source_status : null},
            ${snap && snap.source_status === null ? true : null},
            ${snap ? snap.amount_minor : null},
            ${snap && snap.amount_minor === null ? true : null},
            ${snap ? snap.currency : null},
            ${snap && snap.currency === null ? true : null},
            ${snap?.occurred_at ? snap.occurred_at.toISOString() : null},
            ${snap && snap.occurred_at === null ? true : null},
            ${reply.context?.snapshot === null ? true : null},
            TRUE,
            TRUE,
            'in_app',
            ${nowIso}, ${nowIso}
          )
          RETURNING ${CHAT_MESSAGE_COLUMNS}`,
      );
      return { outcome: 'inserted', message: toChatMessage(row!) };
    } catch (error) {
      if (!isPgUniqueViolation(error)) throw error;
      return { outcome: 'duplicate' };
    }
  }

  async extendThreadActivity(query: {
    threadId: string;
    at: Date;
    retainUntil: Date;
  }): Promise<boolean> {
    const id = parseObjectIdHex(query.threadId, 'threadId');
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
        WHERE id = ${id}`,
    );
    return count > 0;
  }
}
