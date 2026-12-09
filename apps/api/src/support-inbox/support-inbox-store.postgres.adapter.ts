import { SUPPORT_RESOLVED_VIA, type SupportChannel } from '@gogocash/contracts';
import { Logger, ServiceUnavailableException } from '@nestjs/common';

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
  readMarkedNullable,
  readThreadChannel,
  readThreadStatus,
  readTimestampOrText,
  supportExecutor,
  toNullableUtcDate,
  toUtcDate,
} from './support-inbox-postgres.shared';
import {
  SupportInboxStorePort,
  type SupportChatLink,
  type SupportInboundMessage,
  type SupportInboundStored,
  type SupportInboxExportChat,
  type SupportInboxExportMessage,
  type SupportInboxStoredChat,
} from './support-inbox-store.port';

const SUPPORT_STORAGE_NOT_READY = 'SUPPORT_STORAGE_NOT_READY';
const SUPPORT_INDEX_BUILD_FAILED = 'SUPPORT_INDEX_BUILD_FAILED';
const SUPPORT_INDEX_RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const RESOLVED_VIA_SET = new Set<string>(SUPPORT_RESOLVED_VIA);

type FullThreadPgRow = {
  id: string;
  channel: string | null;
  channel_user_id: string | null;
  gogocash_user_id: string | null;
  gogocash_user_id_kind: string | null;
  gogocash_user_id_is_null: boolean | null;
  linked_how: string | null;
  linked_how_is_null: boolean | null;
  status: string | null;
  last_inbound_at: Date | string | null;
  last_inbound_at_text: string | null;
  messaging_window_ends_at: Date | string | null;
  last_message_at: Date | string | null;
  last_message_at_is_null: boolean | null;
  member_last_read_at: Date | string | null;
  staff_last_read_at: Date | string | null;
  closed_at: Date | string | null;
  closed_at_is_null: boolean | null;
  resolved_via: string | null;
  resolved_via_is_null: boolean | null;
  csat_score: string | null;
  csat_reason: string | null;
  csat_at: Date | string | null;
  csat_is_null: boolean | null;
  support_blocked_until: Date | string | null;
  support_blocked_until_is_null: boolean | null;
  support_block_reason: string | null;
  support_block_at: Date | string | null;
  support_block_by_admin_id: string | null;
  support_block_by_label: string | null;
  support_block_present: boolean | null;
  support_block_is_null: boolean | null;
  staff_marked_unread: boolean | null;
  staff_following: boolean | null;
  staff_alerts_muted: boolean | null;
  created_at: Date | string | null;
};

type ExportMessagePgRow = {
  channel: string | null;
  direction: string | null;
  kind: string | null;
  kind_is_null: boolean | null;
  body: string | null;
  topic: string | null;
  topic_is_null: boolean | null;
  context_type: string | null;
  outcome: string | null;
  outcome_is_null: boolean | null;
  attachment_ids: string[] | null;
  delivery_state: string | null;
  delivery_state_is_null: boolean | null;
  created_at: Date | string | null;
};

function storedLink(row: FullThreadPgRow): SupportChatLink | null {
  if (!row.gogocash_user_id) return null;
  if (row.gogocash_user_id_kind === 'objectid') {
    return { id: row.gogocash_user_id };
  }
  return { text: row.gogocash_user_id };
}

function toStoredChat(row: FullThreadPgRow): SupportInboxStoredChat {
  const csat =
    row.csat_score !== null && row.csat_at !== null
      ? {
          score: row.csat_score,
          reason: row.csat_reason ?? null,
          at: toUtcDate(row.csat_at, 'csat_at'),
        }
      : null;

  const block =
    row.support_block_present === true
      ? {
          reason: row.support_block_reason ?? '',
          at: toNullableUtcDate(row.support_block_at, 'support_block_at')!,
          by_admin_id: row.support_block_by_admin_id ?? '',
          by_label: row.support_block_by_label ?? '',
        }
      : null;

  return {
    _id: row.id,
    channel: readThreadChannel(row.channel),
    channel_user_id: row.channel_user_id ?? '',
    link: storedLink(row),
    linked_how: row.linked_how ?? null,
    status: readThreadStatus(row.status),
    last_inbound_at: readTimestampOrText(
      row.last_inbound_at,
      row.last_inbound_at_text,
    )!,
    messaging_window_ends_at: toNullableUtcDate(
      row.messaging_window_ends_at,
      'messaging_window_ends_at',
    ),
    last_message_at: toNullableUtcDate(row.last_message_at, 'last_message_at'),
    member_last_read_at: toNullableUtcDate(
      row.member_last_read_at,
      'member_last_read_at',
    ),
    staff_last_read_at: toNullableUtcDate(
      row.staff_last_read_at,
      'staff_last_read_at',
    ),
    closed_at: toNullableUtcDate(row.closed_at, 'closed_at'),
    resolved_via: row.resolved_via ?? null,
    csat,
    support_blocked_until: toNullableUtcDate(
      row.support_blocked_until,
      'support_blocked_until',
    ),
    support_block: block,
    staff_marked_unread: row.staff_marked_unread ?? null,
    staff_following: row.staff_following ?? null,
    staff_alerts_muted: row.staff_alerts_muted ?? null,
  };
}

function toExportChat(row: FullThreadPgRow): SupportInboxExportChat {
  const lastMessageAt = readMarkedNullable(
    toNullableUtcDate(row.last_message_at, 'last_message_at'),
    row.last_message_at_is_null,
  );
  const closedAt = readMarkedNullable(
    toNullableUtcDate(row.closed_at, 'closed_at'),
    row.closed_at_is_null,
  );
  const resolvedVia = readMarkedNullable(
    row.resolved_via,
    row.resolved_via_is_null,
  );
  const blockedUntil = readMarkedNullable(
    toNullableUtcDate(row.support_blocked_until, 'support_blocked_until'),
    row.support_blocked_until_is_null,
  );

  let csat: SupportInboxExportChat['csat'];
  if (row.csat_is_null === true) {
    csat = null;
  } else if (row.csat_score !== null || row.csat_at !== null) {
    csat = {
      score: row.csat_score ?? undefined,
      reason: row.csat_reason ?? null,
      at: row.csat_at ? toUtcDate(row.csat_at, 'csat_at') : undefined,
    };
  }

  let supportBlock: SupportInboxExportChat['support_block'];
  if (row.support_block_is_null === true) {
    supportBlock = null;
  } else if (row.support_block_present === true) {
    supportBlock = {
      ...(row.support_block_reason !== null
        ? { reason: row.support_block_reason }
        : {}),
      ...(row.support_block_at !== null
        ? { at: toUtcDate(row.support_block_at, 'support_block_at') }
        : {}),
    };
  }

  const lastInboundAt = readTimestampOrText(
    row.last_inbound_at,
    row.last_inbound_at_text,
  );

  return {
    channel: row.channel !== null ? (row.channel as SupportChannel) : undefined,
    status: row.status !== null ? row.status : undefined,
    createdAt:
      row.created_at !== null
        ? toUtcDate(row.created_at, 'created_at')
        : undefined,
    last_inbound_at: lastInboundAt ?? undefined,
    last_message_at: lastMessageAt,
    closed_at: closedAt,
    resolved_via: resolvedVia,
    csat,
    support_blocked_until: blockedUntil,
    support_block: supportBlock,
  };
}

function toExportMessage(row: ExportMessagePgRow): SupportInboxExportMessage {
  return {
    channel: row.channel ?? undefined,
    direction: row.direction ?? undefined,
    kind: readMarkedNullable(row.kind, row.kind_is_null),
    body: row.body ?? undefined,
    topic: readMarkedNullable(row.topic, row.topic_is_null),
    context_type: row.context_type ?? null,
    outcome: readMarkedNullable(row.outcome, row.outcome_is_null),
    attachment_count: row.attachment_ids
      ? row.attachment_ids.length
      : undefined,
    delivery_state: readMarkedNullable(
      row.delivery_state,
      row.delivery_state_is_null,
    ),
    createdAt:
      row.created_at !== null
        ? toUtcDate(row.created_at, 'created_at')
        : undefined,
  };
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'number' || typeof code === 'string') {
      return String(code);
    }
  }
  return 'unknown';
}

const FULL_THREAD_COLUMNS = pgSql`id, channel, channel_user_id,
  gogocash_user_id, gogocash_user_id_kind, gogocash_user_id_is_null,
  linked_how, linked_how_is_null,
  status, last_inbound_at, last_inbound_at_text,
  messaging_window_ends_at,
  last_message_at, last_message_at_is_null,
  member_last_read_at, staff_last_read_at,
  closed_at, closed_at_is_null,
  resolved_via, resolved_via_is_null,
  csat_score, csat_reason, csat_at, csat_is_null,
  support_blocked_until, support_blocked_until_is_null,
  support_block_reason, support_block_at, support_block_by_admin_id,
  support_block_by_label, support_block_present, support_block_is_null,
  staff_marked_unread, staff_following, staff_alerts_muted,
  created_at`;

/**
 * Direct-`pg` `SupportInboxStorePort` adapter backed by `support_threads` and
 * `support_messages` (`migrations/0023_support_chats.sql`).
 */
export class PostgresSupportInboxStoreAdapter extends SupportInboxStorePort {
  private readonly logger = new Logger('SupportInboxService');
  private readonly pg: PgQueryExecutor;
  private ready = false;
  private failedAt = 0;
  private inflight?: Promise<void>;

  constructor(
    connection: PgConnection,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    super();
    this.pg = supportExecutor(connection);
  }

  ensureIndexes(): Promise<void> {
    if (this.ready) return Promise.resolve();
    if (this.inflight) return this.inflight;
    if (
      this.failedAt > 0 &&
      this.nowMs() - this.failedAt < SUPPORT_INDEX_RETRY_COOLDOWN_MS
    ) {
      return Promise.resolve();
    }
    this.inflight = this.verifyTables().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  async assertStorageReady(): Promise<void> {
    await this.ensureIndexes();
    if (!this.ready) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: SUPPORT_STORAGE_NOT_READY,
        message: 'Support storage is not ready. Try again shortly.',
      });
    }
  }

  private async verifyTables(): Promise<void> {
    try {
      const row = await this.pg.queryOne<{
        threads_rel: string | null;
        messages_rel: string | null;
      }>(
        pgSql`SELECT to_regclass('support_threads')::text AS threads_rel,
                 to_regclass('support_messages')::text AS messages_rel`,
      );
      if (row?.threads_rel && row?.messages_rel) {
        this.ready = true;
        this.failedAt = 0;
        return;
      }
      this.failedAt = this.nowMs();
      this.logger.error(
        `${SUPPORT_INDEX_BUILD_FAILED} collection=support_chats code=MISSING_TABLE`,
      );
    } catch (error) {
      this.failedAt = this.nowMs();
      this.logger.error(
        `${SUPPORT_INDEX_BUILD_FAILED} collection=support_chats code=${errorCodeOf(error)}`,
      );
    }
  }

  async findChat(chatId: string): Promise<SupportInboxStoredChat | null> {
    const id = parseObjectIdHex(chatId, 'chatId');
    const row = await this.pg.queryOne<FullThreadPgRow>(
      pgSql`SELECT ${FULL_THREAD_COLUMNS}
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE id = ${id}
        LIMIT 1`,
    );
    return row ? toStoredChat(row) : null;
  }

  async findChatByKey(
    channel: SupportChannel,
    channelUserId: string,
  ): Promise<{ id: string; channel: SupportChannel } | null> {
    const row = await this.pg.queryOne<{ id: string; channel: string }>(
      pgSql`SELECT id, channel
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE channel = ${channel}
          AND channel_user_id = ${channelUserId}
        LIMIT 1`,
    );
    return row ? { id: row.id, channel: row.channel as SupportChannel } : null;
  }

  async gatherMemberChats(memberId: string): Promise<{
    chats: SupportInboxExportChat[];
    messages: SupportInboxExportMessage[];
  }> {
    const id = parseObjectIdHex(memberId, 'memberId');
    const threads = await this.pg.query<FullThreadPgRow>(
      pgSql`SELECT ${FULL_THREAD_COLUMNS}
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE (gogocash_user_id = ${id} AND gogocash_user_id_kind = 'objectid')
           OR (channel = 'in_app' AND channel_user_id = ${id})`,
    );
    const ids = threads.map((row) => row.id);
    if (ids.length === 0) {
      return { chats: [], messages: [] };
    }
    const messages = await this.pg.query<ExportMessagePgRow>(
      pgSql`SELECT channel, direction, kind, kind_is_null, body,
               topic, topic_is_null, context_type, outcome, outcome_is_null,
               attachment_ids, delivery_state, delivery_state_is_null,
               created_at
        FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE thread_id = ANY(${ids}::text[])
        ORDER BY created_at ASC NULLS FIRST, id COLLATE "C" ASC`,
    );
    return {
      chats: threads.map(toExportChat),
      messages: messages.map(toExportMessage),
    };
  }

  async eraseMemberChats(
    memberId: string,
  ): Promise<{ chatsDeleted: number; messagesDeleted: number }> {
    const id = parseObjectIdHex(memberId, 'memberId');
    const threads = await this.pg.query<{ id: string }>(
      pgSql`SELECT id
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE (gogocash_user_id = ${id} AND gogocash_user_id_kind = 'objectid')
           OR (channel = 'in_app' AND channel_user_id = ${id})`,
    );
    const ids = threads.map((row) => row.id);
    let chatsDeleted = 0;
    let messagesDeleted = 0;

    if (ids.length > 0) {
      messagesDeleted = await this.pg.execute(
        pgSql`DELETE FROM ${SUPPORT_MESSAGES_TABLE}
          WHERE thread_id = ANY(${ids}::text[])`,
      );
      chatsDeleted = await this.pg.execute(
        pgSql`DELETE FROM ${SUPPORT_THREADS_TABLE}
          WHERE id = ANY(${ids}::text[])`,
      );

      const back = await this.pg.query<{ id: string }>(
        pgSql`SELECT id
          FROM ${SUPPORT_THREADS_TABLE}
          WHERE id = ANY(${ids}::text[])`,
      );
      const recreated = new Set(back.map((row) => row.id));
      const gone = ids.filter((threadId) => !recreated.has(threadId));
      if (gone.length > 0) {
        messagesDeleted += await this.pg.execute(
          pgSql`DELETE FROM ${SUPPORT_MESSAGES_TABLE}
            WHERE thread_id = ANY(${gone}::text[])`,
        );
      }
    }

    messagesDeleted += await this.pg.execute(
      pgSql`DELETE FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE channel = 'in_app'
          AND starts_with(provider_message_id, ${`in_app:${id}:`})`,
    );
    return { chatsDeleted, messagesDeleted };
  }

  private async upsertThreadForInbound(
    input: SupportInboundMessage,
    candidateId: string,
    mode: 'reserve_retain' | 'open_with_inbound',
  ): Promise<{
    id: string;
    channel: string | null;
    channel_user_id: string | null;
    gogocash_user_id: string | null;
  }> {
    const inboundIso = input.inboundAt.toISOString();
    const windowIso = input.messagingWindowEndsAt
      ? input.messagingWindowEndsAt.toISOString()
      : null;
    const retainIso = input.retainUntil.toISOString();
    const updatedIso = new Date().toISOString();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const updated =
        mode === 'reserve_retain'
          ? await this.pg.queryOne<{
              id: string;
              channel: string | null;
              channel_user_id: string | null;
              gogocash_user_id: string | null;
            }>(
              pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
                SET retain_until = CASE
                      WHEN retain_until IS NULL OR retain_until < ${retainIso}
                      THEN ${retainIso}
                      ELSE retain_until
                    END,
                    updated_at = ${updatedIso}
                WHERE channel = ${input.channel}
                  AND channel_user_id = ${input.channelUserId}
                RETURNING id, channel, channel_user_id, gogocash_user_id`,
            )
          : await this.pg.queryOne<{
              id: string;
              channel: string | null;
              channel_user_id: string | null;
              gogocash_user_id: string | null;
            }>(
              pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
                SET last_inbound_at = ${inboundIso},
                    last_inbound_at_text = NULL,
                    messaging_window_ends_at = ${windowIso},
                    status = 'open',
                    last_message_at = CASE
                      WHEN last_message_at IS NULL OR last_message_at < ${inboundIso}
                      THEN ${inboundIso}
                      ELSE last_message_at
                    END,
                    last_message_at_is_null = NULL,
                    retain_until = CASE
                      WHEN retain_until IS NULL OR retain_until < ${retainIso}
                      THEN ${retainIso}
                      ELSE retain_until
                    END,
                    updated_at = ${updatedIso}
                WHERE channel = ${input.channel}
                  AND channel_user_id = ${input.channelUserId}
                RETURNING id, channel, channel_user_id, gogocash_user_id`,
            );
      if (updated) {
        return updated;
      }

      try {
        const inserted = await this.pg.queryOne<{
          id: string;
          channel: string | null;
          channel_user_id: string | null;
          gogocash_user_id: string | null;
        }>(
          pgSql`INSERT INTO ${SUPPORT_THREADS_TABLE} (
              id, channel, channel_user_id,
              gogocash_user_id_is_null, linked_how_is_null,
              status, last_inbound_at, messaging_window_ends_at,
              last_message_at,
              member_last_read_at_is_null, member_last_read_id_is_null,
              staff_last_read_at_is_null, last_member_push_at_is_null,
              last_auto_ack_at_is_null, closed_at_is_null,
              closed_by_admin_id_is_null, resolved_via_is_null,
              csat_is_null, support_blocked_until_is_null,
              support_block_is_null, staff_marked_unread_is_null,
              staff_following_is_null, staff_alerts_muted_is_null,
              retain_until, assigned_admin_id_is_null,
              created_at, updated_at
            )
            VALUES (
              ${candidateId}, ${input.channel}, ${input.channelUserId},
              TRUE, TRUE,
              'open', ${inboundIso}, ${windowIso},
              ${inboundIso},
              TRUE, TRUE,
              TRUE, TRUE,
              TRUE, TRUE,
              TRUE, TRUE,
              TRUE, TRUE,
              TRUE, TRUE,
              TRUE, TRUE,
              ${retainIso}, TRUE,
              ${updatedIso}, ${updatedIso}
            )
            RETURNING id, channel, channel_user_id, gogocash_user_id`,
        );
        return inserted!;
      } catch (error) {
        if (!isPgUniqueViolation(error)) throw error;
      }
    }

    throw new Error('Failed to upsert support thread for inbound message.');
  }

  async storeInbound(
    input: SupportInboundMessage,
  ): Promise<SupportInboundStored | null> {
    const existing = await this.pg.queryOne<{ id: string }>(
      pgSql`SELECT id
        FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE channel = ${input.channel}
          AND provider_message_id = ${input.providerMessageId}
        LIMIT 1`,
    );
    if (existing) return null;

    const createdThread = await this.upsertThreadForInbound(
      input,
      newObjectIdHex(),
      'reserve_retain',
    );

    const messageId = newObjectIdHex();
    const nowIso = new Date().toISOString();
    try {
      await this.pg.execute(
        pgSql`INSERT INTO ${SUPPORT_MESSAGES_TABLE} (
            id, thread_id, channel, provider_message_id, direction, body,
            sent_by_admin_id_is_null, kind,
            system_code_is_null, system_vars, topic_is_null,
            context_is_null, outcome_is_null,
            sender_display_name_is_null, delivery_kind_is_null,
            created_at, updated_at
          )
          VALUES (
            ${messageId}, ${createdThread.id}, ${input.channel},
            ${input.providerMessageId}, 'inbound', ${input.body},
            TRUE, 'text',
            TRUE, 'null'::jsonb, TRUE,
            TRUE, TRUE,
            TRUE, TRUE,
            ${nowIso}, ${nowIso}
          )`,
      );
    } catch (error) {
      if (isPgUniqueViolation(error)) return null;
      throw error;
    }

    const thread = await this.upsertThreadForInbound(
      input,
      createdThread.id,
      'open_with_inbound',
    );
    if (thread.id !== createdThread.id) {
      await this.pg.execute(
        pgSql`UPDATE ${SUPPORT_MESSAGES_TABLE}
          SET thread_id = ${thread.id},
              updated_at = ${new Date().toISOString()}
          WHERE id = ${messageId}`,
      );
    }

    return {
      chat: {
        channel: (thread.channel ?? input.channel) as SupportChannel,
        channelUserId: thread.channel_user_id ?? input.channelUserId,
        linked: Boolean(thread.gogocash_user_id),
      },
      linkByLineId: async (memberId: string) => {
        const memberHex = parseObjectIdHex(memberId, 'memberId');
        const current = await this.pg.queryOne<{
          resolved_via: string | null;
        }>(
          pgSql`SELECT resolved_via
            FROM ${SUPPORT_THREADS_TABLE}
            WHERE id = ${thread.id}
            LIMIT 1`,
        );
        if (!current) {
          throw new Error('Support chat no longer exists.');
        }
        const resolvedVia = current.resolved_via;
        if (resolvedVia !== null && !RESOLVED_VIA_SET.has(resolvedVia)) {
          throw new Error('Support chat has an invalid resolved_via value.');
        }
        const count = await this.pg.execute(
          pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
            SET gogocash_user_id = ${memberHex},
                gogocash_user_id_kind = 'objectid',
                gogocash_user_id_is_null = NULL,
                linked_how = 'id_line',
                linked_how_is_null = NULL,
                updated_at = ${new Date().toISOString()}
            WHERE id = ${thread.id}`,
        );
        if (count === 0) {
          throw new Error('Support chat no longer exists.');
        }
      },
    };
  }

  async insertEcho(echo: {
    chatId: string;
    channel: SupportChannel;
    providerMessageId: string;
    body: string;
  }): Promise<'inserted' | 'duplicate'> {
    const chatId = parseObjectIdHex(echo.chatId, 'chatId');
    const id = newObjectIdHex();
    const nowIso = new Date().toISOString();
    try {
      await this.pg.execute(
        pgSql`INSERT INTO ${SUPPORT_MESSAGES_TABLE} (
            id, thread_id, channel, provider_message_id, direction, body,
            sent_by_admin_id_is_null, kind,
            system_code_is_null, system_vars, topic_is_null,
            context_is_null, outcome_is_null,
            sender_display_name_is_null, delivery_kind_is_null,
            created_at, updated_at
          )
          VALUES (
            ${id}, ${chatId}, ${echo.channel}, ${echo.providerMessageId},
            'outbound', ${echo.body},
            TRUE, 'text',
            TRUE, 'null'::jsonb, TRUE,
            TRUE, TRUE,
            TRUE, TRUE,
            ${nowIso}, ${nowIso}
          )`,
      );
      return 'inserted';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async noteEchoOnChat(echo: {
    chatId: string;
    at: Date;
    retainUntil: Date;
  }): Promise<void> {
    const id = parseObjectIdHex(echo.chatId, 'chatId');
    const atIso = echo.at.toISOString();
    const retainIso = echo.retainUntil.toISOString();
    const updatedIso = new Date().toISOString();

    await this.pg.execute(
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
  }
}
