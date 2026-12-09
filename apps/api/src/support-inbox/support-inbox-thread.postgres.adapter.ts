import { DEFAULT_MARKET } from 'src/utils/market';

import {
  isEmptyCountryAssignment,
  isHqCountrySet,
  type AdminCountrySet,
} from '../admin/scope/admin-geo-scope';
import {
  pgRaw,
  pgSql,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from '../data-access/postgres/pg-sql';

import {
  PG_DELIVERED_MESSAGE_CONDITION,
  SUPPORT_MESSAGES_TABLE,
  SUPPORT_THREADS_TABLE,
  USERS_TABLE,
  isPgUniqueViolation,
  newObjectIdHex,
  parseObjectIdHex,
  readMarkedNullable,
  readMessageContext,
  readSystemVars,
  supportExecutor,
  toUtcDate,
  type SupportChatContextRow,
} from './support-inbox-postgres.shared';
import {
  SupportInboxThreadPort,
  type SupportInboxLineChat,
  type SupportInboxMemberThread,
  type SupportInboxTeamFlag,
  type SupportInboxThreadBlock,
  type SupportInboxThreadMessage,
} from './support-inbox-thread.port';

type ThreadMessagePgRow = SupportChatContextRow & {
  id: string;
  direction: string;
  body: string;
  created_at: Date | string | null;
  sent_by_admin_id: string | null;
  sent_by_admin_id_is_null: boolean | null;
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
  attachment_ids: string[] | null;
  attachment_ids_is_null: boolean | null;
  sender_display_name: string | null;
  sender_display_name_is_null: boolean | null;
  delivery_kind: string | null;
  delivery_kind_is_null: boolean | null;
  delivery_state: string | null;
  delivery_state_is_null: boolean | null;
};

type MemberThreadPgRow = {
  id: string;
  gogocash_user_id: string | null;
};

type LineChatPgRow = {
  id: string;
  channel_user_id: string;
};

const THREAD_MESSAGE_COLUMNS = pgSql`id, direction, body, created_at,
  sent_by_admin_id, sent_by_admin_id_is_null,
  kind, kind_is_null,
  system_code, system_code_is_null,
  system_vars, jsonb_typeof(system_vars) AS system_vars_type,
  topic, topic_is_null,
  context_type, context_ref_id, context_is_null,
  snapshot_shop_name, snapshot_shop_name_is_null,
  snapshot_source_status, snapshot_source_status_is_null,
  snapshot_amount_minor, snapshot_amount_minor_is_null,
  snapshot_currency, snapshot_currency_is_null,
  snapshot_occurred_at, snapshot_occurred_at_is_null,
  snapshot_is_null,
  outcome, outcome_is_null,
  attachment_ids, attachment_ids_is_null,
  sender_display_name, sender_display_name_is_null,
  delivery_kind, delivery_kind_is_null,
  delivery_state, delivery_state_is_null`;

const TEAM_FLAG_COLUMNS: Record<
  SupportInboxTeamFlag,
  { col: PgRawSql; nullCol: PgRawSql }
> = {
  staff_marked_unread: {
    col: pgRaw('staff_marked_unread'),
    nullCol: pgRaw('staff_marked_unread_is_null'),
  },
  staff_following: {
    col: pgRaw('staff_following'),
    nullCol: pgRaw('staff_following_is_null'),
  },
  staff_alerts_muted: {
    col: pgRaw('staff_alerts_muted'),
    nullCol: pgRaw('staff_alerts_muted_is_null'),
  },
};

function toThreadMessage(row: ThreadMessagePgRow): SupportInboxThreadMessage {
  const sentByAdminId = readMarkedNullable(
    row.sent_by_admin_id,
    row.sent_by_admin_id_is_null,
  );
  const kind = readMarkedNullable(row.kind, row.kind_is_null);
  const systemCode = readMarkedNullable(
    row.system_code,
    row.system_code_is_null,
  );
  const systemVars = readSystemVars(row.system_vars, row.system_vars_type);
  const topic = readMarkedNullable(row.topic, row.topic_is_null);
  const context = readMessageContext(row);
  const outcome = readMarkedNullable(row.outcome, row.outcome_is_null);
  const attachmentIds = readMarkedNullable(
    row.attachment_ids ? [...row.attachment_ids] : null,
    row.attachment_ids_is_null,
  );
  const senderDisplayName = readMarkedNullable(
    row.sender_display_name,
    row.sender_display_name_is_null,
  );
  const deliveryKind = readMarkedNullable(
    row.delivery_kind,
    row.delivery_kind_is_null,
  );
  const deliveryState = readMarkedNullable(
    row.delivery_state,
    row.delivery_state_is_null,
  );

  return {
    _id: row.id,
    direction: row.direction,
    body: row.body,
    ...(row.created_at !== null
      ? { createdAt: toUtcDate(row.created_at, 'created_at') }
      : {}),
    ...(sentByAdminId !== undefined ? { sent_by_admin_id: sentByAdminId } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(systemCode !== undefined ? { system_code: systemCode } : {}),
    ...(systemVars !== undefined ? { system_vars: systemVars } : {}),
    ...(topic !== undefined ? { topic } : {}),
    ...(context !== undefined ? { context } : {}),
    ...(outcome !== undefined ? { outcome } : {}),
    ...(attachmentIds !== undefined ? { attachment_ids: attachmentIds } : {}),
    ...(senderDisplayName !== undefined
      ? { sender_display_name: senderDisplayName }
      : {}),
    ...(deliveryKind !== undefined ? { delivery_kind: deliveryKind } : {}),
    ...(deliveryState !== undefined ? { delivery_state: deliveryState } : {}),
  };
}

function marketScopeSql(countrySet: AdminCountrySet) {
  if (isHqCountrySet(countrySet)) return pgSql`TRUE`;
  if (isEmptyCountryAssignment(countrySet)) return pgSql`FALSE`;
  const codes = [...countrySet];
  if (codes.includes(DEFAULT_MARKET)) {
    return pgSql`(market IS NULL OR market = ANY(${codes}::text[]))`;
  }
  return pgSql`market = ANY(${codes}::text[])`;
}

/**
 * Direct-`pg` `SupportInboxThreadPort` adapter backed by `support_threads`,
 * `support_messages` (`migrations/0023_support_chats.sql`), and `users`
 * (`migrations/0005_core_users.sql`).
 */
export class PostgresSupportInboxThreadAdapter extends SupportInboxThreadPort {
  private readonly pg: PgQueryExecutor;

  constructor(connection: PgConnection) {
    super();
    this.pg = supportExecutor(connection);
  }

  async listDeliveredMessages(
    threadId: string,
  ): Promise<SupportInboxThreadMessage[]> {
    const id = parseObjectIdHex(threadId, 'threadId');
    const rows = await this.pg.query<ThreadMessagePgRow>(
      pgSql`SELECT ${THREAD_MESSAGE_COLUMNS}
        FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE thread_id = ${id}
          AND ${PG_DELIVERED_MESSAGE_CONDITION}
        ORDER BY created_at ASC NULLS FIRST, id COLLATE "C" ASC`,
    );
    return rows.map(toThreadMessage);
  }

  async listMessagePage(query: {
    threadId: string;
    before?: { at: Date; id: string };
    limit: number;
  }): Promise<SupportInboxThreadMessage[]> {
    const id = parseObjectIdHex(query.threadId, 'threadId');
    let beforeClause = pgSql``;
    if (query.before) {
      const beforeId = parseObjectIdHex(query.before.id, 'before.id');
      const beforeIso = query.before.at.toISOString();
      beforeClause = pgSql`AND (
        created_at < ${beforeIso}
        OR (created_at = ${beforeIso} AND id < ${beforeId})
      )`;
    }
    const rows = await this.pg.query<ThreadMessagePgRow>(
      pgSql`SELECT ${THREAD_MESSAGE_COLUMNS}
        FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE thread_id = ${id}
          ${beforeClause}
        ORDER BY created_at DESC NULLS LAST, id COLLATE "C" DESC
        LIMIT ${query.limit}`,
    );
    return rows.map(toThreadMessage);
  }

  async isMemberInMarkets(query: {
    memberId: string;
    countrySet: AdminCountrySet;
  }): Promise<boolean> {
    const id = parseObjectIdHex(query.memberId, 'memberId');
    const row = await this.pg.queryOne<{ ok: number }>(
      pgSql`SELECT 1 AS ok
        FROM ${USERS_TABLE}
        WHERE id = ${id}
          AND ${marketScopeSql(query.countrySet)}
        LIMIT 1`,
    );
    return row !== null;
  }

  async findMemberId(memberId: string): Promise<string | null> {
    const id = parseObjectIdHex(memberId, 'memberId');
    const row = await this.pg.queryOne<{ id: string }>(
      pgSql`SELECT id
        FROM ${USERS_TABLE}
        WHERE id = ${id}
        LIMIT 1`,
    );
    return row?.id ?? null;
  }

  async linkMember(query: {
    threadId: string;
    memberId: string;
  }): Promise<boolean> {
    const threadId = parseObjectIdHex(query.threadId, 'threadId');
    const memberId = parseObjectIdHex(query.memberId, 'memberId');
    const updatedIso = new Date().toISOString();
    const count = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET gogocash_user_id = ${memberId},
            gogocash_user_id_kind = 'objectid',
            gogocash_user_id_is_null = NULL,
            linked_how = 'admin',
            linked_how_is_null = NULL,
            updated_at = ${updatedIso}
        WHERE id = ${threadId}
          AND (channel IS NULL OR channel <> 'in_app')
          AND gogocash_user_id IS NULL`,
    );
    return count > 0;
  }

  async openMemberThread(query: {
    memberId: string;
    now: Date;
    retainUntil: Date;
  }): Promise<SupportInboxMemberThread | null | 'duplicate'> {
    const linkedUserId = parseObjectIdHex(query.memberId, 'memberId');
    const nowIso = query.now.toISOString();
    const retainIso = query.retainUntil.toISOString();
    const updatedIso = new Date().toISOString();

    const existing = await this.pg.queryOne<MemberThreadPgRow>(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET retain_until = CASE
              WHEN retain_until IS NULL OR retain_until < ${retainIso}
              THEN ${retainIso}
              ELSE retain_until
            END,
            updated_at = ${updatedIso}
        WHERE channel = 'in_app'
          AND channel_user_id = ${query.memberId}
        RETURNING id, gogocash_user_id`,
    );
    if (existing) {
      return {
        _id: existing.id,
        gogocash_user_id: existing.gogocash_user_id ?? null,
      };
    }

    const newId = newObjectIdHex();
    try {
      const inserted = await this.pg.queryOne<MemberThreadPgRow>(
        pgSql`INSERT INTO ${SUPPORT_THREADS_TABLE} (
            id, channel, channel_user_id,
            gogocash_user_id, gogocash_user_id_kind,
            linked_how, status,
            last_inbound_at, last_message_at,
            retain_until, created_at, updated_at
          )
          VALUES (
            ${newId}, 'in_app', ${query.memberId},
            ${linkedUserId}, 'objectid',
            'app_session', 'self_serve',
            ${nowIso}, ${nowIso},
            ${retainIso}, ${updatedIso}, ${updatedIso}
          )
          RETURNING id, gogocash_user_id`,
      );
      return inserted
        ? {
            _id: inserted.id,
            gogocash_user_id: inserted.gogocash_user_id ?? null,
          }
        : null;
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async findMemberThread(
    memberId: string,
  ): Promise<SupportInboxMemberThread | null> {
    const row = await this.pg.queryOne<MemberThreadPgRow>(
      pgSql`SELECT id, gogocash_user_id
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE channel = 'in_app'
          AND channel_user_id = ${memberId}
        LIMIT 1`,
    );
    return row
      ? {
          _id: row.id,
          gogocash_user_id: row.gogocash_user_id ?? null,
        }
      : null;
  }

  async findNewestLineChat(
    memberId: string,
  ): Promise<SupportInboxLineChat | null> {
    const id = parseObjectIdHex(memberId, 'memberId');
    const row = await this.pg.queryOne<LineChatPgRow>(
      pgSql`SELECT id, channel_user_id
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE channel = 'line_oa'
          AND gogocash_user_id = ${id}
          AND gogocash_user_id_kind = 'objectid'
        ORDER BY last_inbound_at DESC NULLS LAST, id COLLATE "C" DESC
        LIMIT 1`,
    );
    return row ? { _id: row.id, channel_user_id: row.channel_user_id } : null;
  }

  async closeThread(query: {
    threadId: string;
    actorId: string;
    now: Date;
    retainUntil: Date;
    stampLastMessage: boolean;
  }): Promise<boolean> {
    const id = parseObjectIdHex(query.threadId, 'threadId');
    const nowIso = query.now.toISOString();
    const retainIso = query.retainUntil.toISOString();
    const updatedIso = new Date().toISOString();
    const lastMessageClause = query.stampLastMessage
      ? pgSql`last_message_at = CASE
                WHEN last_message_at IS NULL OR last_message_at < ${nowIso}
                THEN ${nowIso}
                ELSE last_message_at
              END,
              last_message_at_is_null = NULL,`
      : pgSql``;

    const count = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET status = 'closed',
            closed_at = ${nowIso},
            closed_at_is_null = NULL,
            closed_by_admin_id = ${query.actorId},
            closed_by_admin_id_is_null = NULL,
            resolved_via = 'staff',
            resolved_via_is_null = NULL,
            ${lastMessageClause}
            retain_until = CASE
              WHEN retain_until IS NULL OR retain_until < ${retainIso}
              THEN ${retainIso}
              ELSE retain_until
            END,
            updated_at = ${updatedIso}
        WHERE id = ${id}
          AND (status IS NULL OR status <> 'closed')`,
    );
    return count > 0;
  }

  async insertClosedLine(line: {
    threadId: string;
    providerMessageId: string;
    body: string;
    systemCode: string;
    systemVars: Record<string, string | number | boolean>;
  }): Promise<'inserted' | 'duplicate'> {
    const threadId = parseObjectIdHex(line.threadId, 'threadId');
    const id = newObjectIdHex();
    const nowIso = new Date().toISOString();
    try {
      await this.pg.execute(
        pgSql`INSERT INTO ${SUPPORT_MESSAGES_TABLE} (
            id, thread_id, channel, provider_message_id, direction, body,
            sent_by_admin_id_is_null,
            kind, system_code, system_vars,
            topic_is_null, context_is_null, outcome_is_null,
            sender_display_name_is_null, delivery_kind,
            created_at, updated_at
          )
          VALUES (
            ${id}, ${threadId}, 'in_app', ${line.providerMessageId},
            'outbound', ${line.body},
            TRUE,
            'system', ${line.systemCode},
            ${JSON.stringify(line.systemVars)}::jsonb,
            TRUE, TRUE, TRUE,
            TRUE, 'in_app',
            ${nowIso}, ${nowIso}
          )`,
      );
      return 'inserted';
    } catch (error) {
      if (isPgUniqueViolation(error)) return 'duplicate';
      throw error;
    }
  }

  async markStaffRead(query: { threadId: string; at: Date }): Promise<void> {
    const id = parseObjectIdHex(query.threadId, 'threadId');
    const atIso = query.at.toISOString();
    const updatedIso = new Date().toISOString();
    await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET staff_last_read_at = CASE
              WHEN staff_last_read_at IS NULL OR staff_last_read_at < ${atIso}
              THEN ${atIso}
              ELSE staff_last_read_at
            END,
            staff_last_read_at_is_null = NULL,
            staff_marked_unread = FALSE,
            staff_marked_unread_is_null = NULL,
            updated_at = ${updatedIso}
        WHERE id = ${id}`,
    );
  }

  async setBlock(query: {
    threadId: string;
    block: SupportInboxThreadBlock;
  }): Promise<boolean> {
    const id = parseObjectIdHex(query.threadId, 'threadId');
    const updatedIso = new Date().toISOString();
    const count = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET support_block_present = TRUE,
            support_block_is_null = NULL,
            support_block_reason = ${query.block.reason},
            support_block_at = ${query.block.at.toISOString()},
            support_block_by_admin_id = ${query.block.byAdminId},
            support_block_by_label = ${query.block.byLabel},
            updated_at = ${updatedIso}
        WHERE id = ${id}
          AND channel = 'in_app'`,
    );
    return count > 0;
  }

  async clearBlock(threadId: string): Promise<boolean> {
    const id = parseObjectIdHex(threadId, 'threadId');
    const updatedIso = new Date().toISOString();
    const count = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET support_block_present = NULL,
            support_block_is_null = TRUE,
            support_block_reason = NULL,
            support_block_at = NULL,
            support_block_by_admin_id = NULL,
            support_block_by_label = NULL,
            updated_at = ${updatedIso}
        WHERE id = ${id}
          AND support_block_present IS TRUE`,
    );
    return count > 0;
  }

  async setTeamFlag(query: {
    threadId: string;
    flag: SupportInboxTeamFlag;
    value: boolean;
  }): Promise<boolean> {
    const id = parseObjectIdHex(query.threadId, 'threadId');
    const updatedIso = new Date().toISOString();
    const cols = TEAM_FLAG_COLUMNS[query.flag];
    const condition = query.value
      ? pgSql`${cols.col} IS DISTINCT FROM TRUE`
      : pgSql`${cols.col} IS TRUE`;

    const count = await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET ${cols.col} = ${query.value},
            ${cols.nullCol} = NULL,
            updated_at = ${updatedIso}
        WHERE id = ${id}
          AND ${condition}`,
    );
    return count > 0;
  }

  async threadExists(threadId: string): Promise<boolean> {
    const id = parseObjectIdHex(threadId, 'threadId');
    const row = await this.pg.queryOne<{ ok: number }>(
      pgSql`SELECT 1 AS ok
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE id = ${id}
        LIMIT 1`,
    );
    return row !== null;
  }

  async setMuteUntil(query: {
    threadId: string;
    until: Date | null;
  }): Promise<void> {
    const id = parseObjectIdHex(query.threadId, 'threadId');
    const updatedIso = new Date().toISOString();
    await this.pg.execute(
      pgSql`UPDATE ${SUPPORT_THREADS_TABLE}
        SET support_blocked_until = ${query.until ? query.until.toISOString() : null},
            support_blocked_until_is_null = ${query.until === null ? true : null},
            updated_at = ${updatedIso}
        WHERE id = ${id}`,
    );
  }
}
