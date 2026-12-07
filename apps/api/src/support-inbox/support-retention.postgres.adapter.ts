import {
  pgSql,
  type PgConnection,
  type PgQueryExecutor,
} from '../data-access/postgres/pg-sql';

import {
  SUPPORT_MESSAGES_TABLE,
  SUPPORT_THREADS_TABLE,
  parseObjectIdHex,
  supportExecutor,
  toUtcDate,
} from './support-inbox-postgres.shared';
import {
  SupportRetentionPort,
  type SupportRetentionDuePage,
  type SupportRetentionDueThread,
} from './support-retention.port';

type DueThreadPgRow = {
  id: string;
  gogocash_user_id: string | null;
  retain_until: Date | string;
};

/**
 * Direct-`pg` `SupportRetentionPort` adapter backed by `support_threads` and
 * `support_messages` (`migrations/0023_support_chats.sql`).
 */
export class PostgresSupportRetentionAdapter extends SupportRetentionPort {
  private readonly pg: PgQueryExecutor;

  constructor(connection: PgConnection) {
    super();
    this.pg = supportExecutor(connection);
  }

  async countUnscheduledThreads(): Promise<number> {
    const row = await this.pg.queryOne<{ count: number }>(
      pgSql`SELECT COUNT(*)::int AS count
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE retain_until IS NULL`,
    );
    return Number(row?.count ?? 0);
  }

  async listDueThreads(
    page: SupportRetentionDuePage,
  ): Promise<SupportRetentionDueThread[]> {
    const after = page.after;
    const afterId = after ? parseObjectIdHex(after.id, 'after.id') : null;
    const afterClause =
      after && afterId
        ? pgSql`AND (
            retain_until > ${after.retainUntil.toISOString()}
            OR (
              retain_until = ${after.retainUntil.toISOString()}
              AND id > ${afterId}
            )
          )`
        : pgSql``;
    const limitClause = page.limit > 0 ? pgSql`LIMIT ${page.limit}` : pgSql``;

    const rows = await this.pg.query<DueThreadPgRow>(
      pgSql`SELECT id, gogocash_user_id, retain_until
        FROM ${SUPPORT_THREADS_TABLE}
        WHERE retain_until IS NOT NULL
          AND retain_until <= ${page.now.toISOString()}
          ${afterClause}
        ORDER BY retain_until ASC, id COLLATE "C" ASC
        ${limitClause}`,
    );

    return rows.map((row) => ({
      id: row.id,
      memberId: row.gogocash_user_id ?? null,
      retainUntil: toUtcDate(row.retain_until, 'retain_until'),
    }));
  }

  async countMessagesOf(threadId: string): Promise<number> {
    const id = parseObjectIdHex(threadId, 'threadId');
    const row = await this.pg.queryOne<{ count: number }>(
      pgSql`SELECT COUNT(*)::int AS count
        FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE thread_id = ${id}`,
    );
    return Number(row?.count ?? 0);
  }

  async deleteMessagesUpTo(
    threadId: string,
    retainUntil: Date,
  ): Promise<number> {
    const id = parseObjectIdHex(threadId, 'threadId');
    return await this.pg.execute(
      pgSql`DELETE FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE thread_id = ${id}
          AND (
            created_at <= ${retainUntil.toISOString()}
            OR (created_at IS NULL AND created_at_is_null IS NULL)
          )`,
    );
  }

  async deleteThreadIfUnmoved(
    threadId: string,
    retainUntil: Date,
  ): Promise<boolean> {
    const id = parseObjectIdHex(threadId, 'threadId');
    const count = await this.pg.execute(
      pgSql`DELETE FROM ${SUPPORT_THREADS_TABLE}
        WHERE id = ${id}
          AND retain_until = ${retainUntil.toISOString()}`,
    );
    return count > 0;
  }

  async deleteMessagesOf(threadId: string): Promise<number> {
    const id = parseObjectIdHex(threadId, 'threadId');
    return await this.pg.execute(
      pgSql`DELETE FROM ${SUPPORT_MESSAGES_TABLE}
        WHERE thread_id = ${id}`,
    );
  }
}
