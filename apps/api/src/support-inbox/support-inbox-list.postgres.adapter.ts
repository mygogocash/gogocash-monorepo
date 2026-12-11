import { DEFAULT_MARKET } from 'src/utils/market';

import {
  isEmptyCountryAssignment,
  isHqCountrySet,
  type AdminCountrySet,
} from '../admin/scope/admin-geo-scope';
import {
  pgJoin,
  pgSql,
  type PgConnection,
  type PgQueryExecutor,
  type PgSqlFragment,
} from '../data-access/postgres/pg-sql';

import {
  PG_DELIVERED_MESSAGE_CONDITION,
  SUPPORT_MESSAGES_TABLE,
  SUPPORT_THREADS_TABLE,
  USERS_TABLE,
  parseObjectIdHex,
  readThreadChannel,
  readTimestampOrText,
  supportExecutor,
  toNullableUtcDate,
  toUtcDate,
} from './support-inbox-postgres.shared';
import {
  SUPPORT_INBOX_COUNT_KEYS,
  SupportInboxListPort,
  type SupportInboxCountKey,
  type SupportInboxLatestKind,
  type SupportInboxLatestRow,
  type SupportInboxListThread,
  type SupportInboxPageQuery,
  type SupportInboxPageThread,
  type SupportInboxSearchCountQuery,
  type SupportInboxSearchCounts,
  type SupportInboxThreadFilter,
  type SupportInboxUsername,
} from './support-inbox-list.port';

type ListThreadPgRow = {
  id: string;
  channel: string | null;
  channel_user_id: string | null;
  gogocash_user_id: string | null;
  linked_how: string | null;
  status: string | null;
  last_inbound_at: Date | string | null;
  last_inbound_at_text: string | null;
  messaging_window_ends_at: Date | string | null;
  last_message_at: Date | string | null;
  member_last_read_at: Date | string | null;
  staff_last_read_at: Date | string | null;
  closed_at: Date | string | null;
  resolved_via: string | null;
  csat_score: string | null;
  csat_reason: string | null;
  csat_at: Date | string | null;
  support_blocked_until: Date | string | null;
  support_block_present: boolean | null;
  support_block_reason: string | null;
  support_block_at: Date | string | null;
  support_block_by_label: string | null;
  staff_marked_unread: boolean | null;
  staff_following: boolean | null;
  staff_alerts_muted: boolean | null;
  sort_at?: Date | string | null;
};

type LatestMessagePgRow = {
  thread_id: string;
  direction: string;
  kind: string | null;
  body: string | null;
  topic: string | null;
  attachment_ids: string[] | null;
  created_at: Date | string;
};

const LIST_THREAD_COLUMNS = pgSql`t.id, t.channel, t.channel_user_id,
  t.gogocash_user_id, t.linked_how, t.status,
  t.last_inbound_at, t.last_inbound_at_text,
  t.messaging_window_ends_at, t.last_message_at,
  t.member_last_read_at, t.staff_last_read_at,
  t.closed_at, t.resolved_via,
  t.csat_score, t.csat_reason, t.csat_at,
  t.support_blocked_until,
  t.support_block_present, t.support_block_reason,
  t.support_block_at, t.support_block_by_label,
  t.staff_marked_unread, t.staff_following, t.staff_alerts_muted`;

function toListThread(row: ListThreadPgRow): SupportInboxListThread {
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
          by_label: row.support_block_by_label ?? '',
        }
      : null;

  return {
    _id: row.id,
    channel: readThreadChannel(row.channel),
    channel_user_id: row.channel_user_id ?? '',
    gogocash_user_id: row.gogocash_user_id ?? null,
    linked_how: row.linked_how ?? null,
    status: row.status ?? '',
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

function userMarketSql(
  alias: string,
  countrySet: AdminCountrySet,
): PgSqlFragment {
  if (isHqCountrySet(countrySet)) return pgSql`TRUE`;
  if (isEmptyCountryAssignment(countrySet)) return pgSql`FALSE`;
  const codes = [...countrySet];
  const col = alias === 'u' ? pgSql`u.market` : pgSql`market`;
  if (codes.includes(DEFAULT_MARKET)) {
    return pgSql`(${col} IS NULL OR ${col} = ANY(${codes}::text[]))`;
  }
  return pgSql`${col} = ANY(${codes}::text[])`;
}

function scopeClauseSql(countrySet: AdminCountrySet): PgSqlFragment {
  if (isHqCountrySet(countrySet)) return pgSql`TRUE`;
  return pgSql`(
    t.gogocash_user_id_kind = 'objectid'
    AND EXISTS (
      SELECT 1
      FROM ${USERS_TABLE} u
      WHERE u.id = t.gogocash_user_id
        AND ${userMarketSql('u', countrySet)}
    )
  )`;
}

function threadFilterSql(
  filter: SupportInboxThreadFilter,
  tableAlias = 't',
): PgSqlFragment {
  const parts: PgSqlFragment[] = [pgSql`TRUE`];
  const channelCol = tableAlias === 't' ? pgSql`t.channel` : pgSql`channel`;
  const statusCol = tableAlias === 't' ? pgSql`t.status` : pgSql`status`;
  if (filter.channel) {
    parts.push(pgSql`${channelCol} = ${filter.channel}`);
  }
  if (filter.statuses !== undefined) {
    const statuses = [...new Set(filter.statuses)];
    parts.push(pgSql`${statusCol} = ANY(${statuses}::text[])`);
  }
  return pgJoin(parts, ' AND ');
}

function searchClauseSql(search: string | undefined): PgSqlFragment {
  if (!search) return pgSql`TRUE`;
  return pgSql`(
    EXISTS (
      SELECT 1
      FROM ${USERS_TABLE} su
      WHERE t.gogocash_user_id_kind = 'objectid'
        AND su.id = t.gogocash_user_id
        AND su.username IS NOT NULL
        AND strpos(lower(su.username), lower(${search})) > 0
    )
    OR (
      t.gogocash_user_id IS NOT NULL
      AND strpos(lower(t.gogocash_user_id), lower(${search})) > 0
    )
    OR (
      t.channel_user_id IS NOT NULL
      AND strpos(lower(t.channel_user_id), lower(${search})) > 0
    )
    OR EXISTS (
      SELECT 1
      FROM (
        SELECT lm.body
        FROM ${SUPPORT_MESSAGES_TABLE} lm
        WHERE lm.thread_id = t.id
          AND ${PG_DELIVERED_MESSAGE_CONDITION}
        ORDER BY lm.created_at DESC NULLS LAST, lm.id COLLATE "C" DESC
        LIMIT 1
      ) latest_delivered
      WHERE latest_delivered.body IS NOT NULL
        AND strpos(lower(latest_delivered.body), lower(${search})) > 0
    )
  )`;
}

function latestKindCondition(kind: SupportInboxLatestKind): PgSqlFragment {
  if (kind === 'delivered') {
    return PG_DELIVERED_MESSAGE_CONDITION;
  }
  if (kind === 'topic_tap') {
    return pgSql`(m.direction = 'inbound' AND m.kind = 'topic' AND m.topic IS NOT NULL)`;
  }
  return pgSql`m.direction = 'inbound'`;
}

/**
 * Direct-`pg` `SupportInboxListPort` adapter backed by `support_threads`,
 * `support_messages` (`migrations/0023_support_chats.sql`), and `users`
 * (`migrations/0005_core_users.sql`).
 */
export class PostgresSupportInboxListAdapter extends SupportInboxListPort {
  private readonly pg: PgQueryExecutor;

  constructor(connection: PgConnection) {
    super();
    this.pg = supportExecutor(connection);
  }

  async listNewestInbound(query: {
    countrySet: AdminCountrySet;
    limit: number;
  }): Promise<SupportInboxListThread[]> {
    const limitClause = query.limit > 0 ? pgSql`LIMIT ${query.limit}` : pgSql``;
    const rows = await this.pg.query<ListThreadPgRow>(
      pgSql`SELECT ${LIST_THREAD_COLUMNS}
        FROM ${SUPPORT_THREADS_TABLE} t
        WHERE ${scopeClauseSql(query.countrySet)}
        ORDER BY t.last_inbound_at DESC NULLS LAST
        ${limitClause}`,
    );
    return rows.map(toListThread);
  }

  async listPage(
    query: SupportInboxPageQuery,
  ): Promise<SupportInboxPageThread[]> {
    let cursorClause = pgSql`TRUE`;
    if (query.before) {
      const beforeId = parseObjectIdHex(query.before.id, 'before.id');
      const beforeIso = query.before.at.toISOString();
      cursorClause = pgSql`(
        COALESCE(t.last_message_at, t.last_inbound_at) < ${beforeIso}
        OR (
          COALESCE(t.last_message_at, t.last_inbound_at) = ${beforeIso}
          AND t.id < ${beforeId}
        )
      )`;
    }
    const limitClause = query.limit > 0 ? pgSql`LIMIT ${query.limit}` : pgSql``;

    const rows = await this.pg.query<ListThreadPgRow>(
      pgSql`SELECT ${LIST_THREAD_COLUMNS},
               COALESCE(t.last_message_at, t.last_inbound_at) AS sort_at
        FROM ${SUPPORT_THREADS_TABLE} t
        WHERE ${threadFilterSql(query, 't')}
          AND ${scopeClauseSql(query.countrySet)}
          AND ${cursorClause}
          AND ${searchClauseSql(query.search)}
        ORDER BY sort_at DESC NULLS LAST, t.id COLLATE "C" DESC
        ${limitClause}`,
    );

    return rows.map((row) => ({
      ...toListThread(row),
      sort_at: toNullableUtcDate(row.sort_at, 'sort_at'),
    }));
  }

  async newestMessagePerThread(
    threadIds: readonly string[],
    kind: SupportInboxLatestKind,
  ): Promise<SupportInboxLatestRow[]> {
    if (threadIds.length === 0) return [];
    const ids = [...new Set(threadIds)].map((id) =>
      parseObjectIdHex(id, 'threadId'),
    );
    const condition = latestKindCondition(kind);

    const rows = await this.pg.query<LatestMessagePgRow>(
      pgSql`SELECT picked.thread_id, picked.direction, picked.kind,
               picked.body, picked.topic, picked.attachment_ids,
               picked.created_at
        FROM unnest(${ids}::text[]) AS target(id)
        CROSS JOIN LATERAL (
          SELECT m.thread_id, m.direction, m.kind, m.body,
                 m.topic, m.attachment_ids, m.created_at
          FROM ${SUPPORT_MESSAGES_TABLE} m
          WHERE m.thread_id = target.id
            AND ${condition}
          ORDER BY m.created_at DESC NULLS LAST, m.id COLLATE "C" DESC
          LIMIT 1
        ) AS picked`,
    );

    return rows.map((row) => ({
      threadId: row.thread_id,
      message: {
        direction: row.direction,
        kind: row.kind ?? null,
        body: row.body ?? null,
        topic: row.topic ?? null,
        attachment_ids: row.attachment_ids ? [...row.attachment_ids] : null,
        createdAt: toUtcDate(row.created_at, 'created_at'),
      },
    }));
  }

  async usernamesByUserId(
    userIds: readonly string[],
  ): Promise<SupportInboxUsername[]> {
    const ids = [...new Set(userIds.filter((id) => id.length > 0))].map((id) =>
      parseObjectIdHex(id, 'userId'),
    );
    if (ids.length === 0) return [];

    const rows = await this.pg.query<{
      id: string;
      username: string | null;
    }>(
      pgSql`SELECT id, username
        FROM ${USERS_TABLE}
        WHERE id = ANY(${ids}::text[])`,
    );

    return rows.map((row) => ({
      userId: row.id,
      username: typeof row.username === 'string' ? row.username : '',
    }));
  }

  async countThreads(query: {
    filter: SupportInboxThreadFilter;
    countrySet: AdminCountrySet;
  }): Promise<number> {
    const row = await this.pg.queryOne<{ count: number }>(
      pgSql`SELECT COUNT(*)::int AS count
        FROM ${SUPPORT_THREADS_TABLE} t
        WHERE ${threadFilterSql(query.filter, 't')}
          AND ${scopeClauseSql(query.countrySet)}`,
    );
    return Number(row?.count ?? 0);
  }

  async countSearchedThreads(
    query: SupportInboxSearchCountQuery,
  ): Promise<SupportInboxSearchCounts> {
    const filterAll = threadFilterSql(query.filters.all, 'm');
    const filterWaiting = threadFilterSql(query.filters.waiting, 'm');
    const filterInApp = threadFilterSql(query.filters.in_app, 'm');
    const filterLineOa = threadFilterSql(query.filters.line_oa, 'm');
    const filterMessenger = threadFilterSql(query.filters.messenger, 'm');

    const row = await this.pg.queryOne<{
      cnt_all: number;
      cnt_waiting: number;
      cnt_in_app: number;
      cnt_line_oa: number;
      cnt_messenger: number;
      member_ids: string[] | null;
    }>(
      pgSql`WITH matched AS (
          SELECT t.id, t.channel, t.status, t.gogocash_user_id
          FROM ${SUPPORT_THREADS_TABLE} t
          WHERE ${scopeClauseSql(query.countrySet)}
            AND ${searchClauseSql(query.search)}
        ),
        top_members AS (
          SELECT m.gogocash_user_id
          FROM matched m
          WHERE m.gogocash_user_id IS NOT NULL
          GROUP BY m.gogocash_user_id
          ORDER BY m.gogocash_user_id COLLATE "C" DESC
          LIMIT ${query.memberLimit}
        )
        SELECT
          COUNT(*) FILTER (WHERE ${filterAll})::int AS cnt_all,
          COUNT(*) FILTER (WHERE ${filterWaiting})::int AS cnt_waiting,
          COUNT(*) FILTER (WHERE ${filterInApp})::int AS cnt_in_app,
          COUNT(*) FILTER (WHERE ${filterLineOa})::int AS cnt_line_oa,
          COUNT(*) FILTER (WHERE ${filterMessenger})::int AS cnt_messenger,
          ARRAY(SELECT gogocash_user_id FROM top_members) AS member_ids
        FROM matched m`,
    );

    const counts: Record<SupportInboxCountKey, number> = {
      all: Number(row?.cnt_all ?? 0),
      waiting: Number(row?.cnt_waiting ?? 0),
      in_app: Number(row?.cnt_in_app ?? 0),
      line_oa: Number(row?.cnt_line_oa ?? 0),
      messenger: Number(row?.cnt_messenger ?? 0),
    };
    // Ensure key coverage stays exhaustive against SUPPORT_INBOX_COUNT_KEYS.
    for (const key of SUPPORT_INBOX_COUNT_KEYS) {
      counts[key] = Math.trunc(counts[key] || 0);
    }

    return {
      counts,
      memberIds: [...(row?.member_ids ?? [])],
    };
  }
}
