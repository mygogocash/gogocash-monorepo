import { ADMIN_V2_INBOX_SAVED_REPLIES_MAX } from '@gogocash/contracts';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
  type PgPoolExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  newObjectIdHex,
  parseObjectIdHex,
  toUtcDate,
} from './support-inbox-postgres.shared';
import {
  SupportInboxNotesPort,
  type NewMemberNote,
  type NewSavedReply,
  type StoredMemberNote,
  type StoredSavedReply,
} from './support-inbox-notes.port';

const SUPPORT_MEMBER_NOTES_LIST_MAX = 200;
const SUPPORT_NOTES_READ_TIMEOUT = '5000ms';
const SUPPORT_SAVED_REPLIES_LIST_BOUND = 2 * ADMIN_V2_INBOX_SAVED_REPLIES_MAX;
const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

const NOTE_COLUMNS = pgRaw(
  `id,
   user_id,
   text,
   author_id,
   author_label,
   to_char(created_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS created_at_utc`,
);

const REPLY_COLUMNS = pgRaw(
  `id,
   title,
   body,
   updated_by_label,
   to_char(updated_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS updated_at_utc`,
);

type NoteSqlRow = {
  id: string;
  user_id: string;
  text: string;
  author_id: string;
  author_label: string;
  created_at_utc: string;
};

type SavedReplySqlRow = {
  id: string;
  title: string;
  body: string;
  updated_by_label: string;
  updated_at_utc: string;
};

type CountSqlRow = { total: number };

function mapNoteRow(row: NoteSqlRow): StoredMemberNote {
  return {
    _id: row.id,
    user_id: row.user_id,
    text: row.text,
    author_id: row.author_id,
    author_label: row.author_label,
    createdAt: toUtcDate(row.created_at_utc, 'created_at'),
  };
}

function mapReplyRow(row: SavedReplySqlRow): StoredSavedReply {
  return {
    _id: row.id,
    title: row.title,
    body: row.body,
    updated_by_label: row.updated_by_label,
    updatedAt: toUtcDate(row.updated_at_utc, 'updated_at'),
  };
}

/**
 * Direct-`pg` PostgreSQL adapter for `SupportInboxNotesPort`
 * (`0050_involve_offer_support_and_billing_gaps.sql`: `support_member_notes`,
 * `support_saved_replies`).
 */
export class PostgresSupportInboxNotesAdapter extends SupportInboxNotesPort {
  private readonly db: PgPoolExecutor;
  private readonly notesTable: PgRawSql;
  private readonly repliesTable: PgRawSql;

  constructor(connection: PgPoolConnection, schema?: string) {
    super();
    this.db = toPgPoolExecutor(connection);
    this.notesTable = pgTable('support_member_notes', schema);
    this.repliesTable = pgTable('support_saved_replies', schema);
  }

  async listMemberNotes(
    accountIds: readonly string[],
  ): Promise<StoredMemberNote[]> {
    const ids = [
      ...new Set(accountIds.map((id) => parseObjectIdHex(id, 'accountId'))),
    ];
    if (ids.length === 0) return [];
    const rows = await this.db.runWithStatementTimeout(
      SUPPORT_NOTES_READ_TIMEOUT,
      (tx) =>
        tx.query<NoteSqlRow>(pgSql`
          SELECT ${NOTE_COLUMNS}
          FROM ${this.notesTable}
          WHERE user_id = ANY(${ids}::text[])
          ORDER BY created_at DESC, id DESC
          LIMIT ${SUPPORT_MEMBER_NOTES_LIST_MAX}
        `),
    );
    return rows.map(mapNoteRow);
  }

  async addMemberNote(note: NewMemberNote): Promise<StoredMemberNote> {
    const id = newObjectIdHex();
    const userId = parseObjectIdHex(note.userId, 'userId');
    const nowIso = new Date().toISOString();
    const rows = await this.db.query<NoteSqlRow>(pgSql`
      INSERT INTO ${this.notesTable} (
        id,
        user_id,
        text,
        author_id,
        author_label,
        created_at,
        updated_at
      ) VALUES (
        ${id},
        ${userId},
        ${note.text},
        ${note.authorId},
        ${note.authorLabel},
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      RETURNING ${NOTE_COLUMNS}
    `);
    return mapNoteRow(rows[0]!);
  }

  async deleteMemberNote(
    noteId: string,
    accountIds: readonly string[],
  ): Promise<number> {
    const id = parseObjectIdHex(noteId, 'noteId');
    const ids = [
      ...new Set(
        accountIds.map((accountId) => parseObjectIdHex(accountId, 'accountId')),
      ),
    ];
    if (ids.length === 0) return 0;
    return await this.db.execute(pgSql`
      DELETE FROM ${this.notesTable}
      WHERE id = ${id}
        AND user_id = ANY(${ids}::text[])
    `);
  }

  async listSavedReplies(): Promise<StoredSavedReply[]> {
    const rows = await this.db.runWithStatementTimeout(
      SUPPORT_NOTES_READ_TIMEOUT,
      (tx) =>
        tx.query<SavedReplySqlRow>(pgSql`
          SELECT ${REPLY_COLUMNS}
          FROM ${this.repliesTable}
          ORDER BY id ASC
          LIMIT ${SUPPORT_SAVED_REPLIES_LIST_BOUND}
        `),
    );
    return rows.map(mapReplyRow);
  }

  async countSavedReplies(): Promise<number> {
    const row = await this.db.runWithStatementTimeout(
      SUPPORT_NOTES_READ_TIMEOUT,
      (tx) =>
        tx.queryOne<CountSqlRow>(pgSql`
          SELECT COUNT(*)::int AS total
          FROM ${this.repliesTable}
        `),
    );
    return row?.total ?? 0;
  }

  async addSavedReply(reply: NewSavedReply): Promise<StoredSavedReply> {
    const id = newObjectIdHex();
    const nowIso = new Date().toISOString();
    const rows = await this.db.query<SavedReplySqlRow>(pgSql`
      INSERT INTO ${this.repliesTable} (
        id,
        title,
        body,
        updated_by_admin_id,
        updated_by_label,
        created_at,
        updated_at
      ) VALUES (
        ${id},
        ${reply.title},
        ${reply.body},
        ${reply.updatedByAdminId},
        ${reply.updatedByLabel},
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      RETURNING ${REPLY_COLUMNS}
    `);
    return mapReplyRow(rows[0]!);
  }

  async updateSavedReply(
    replyId: string,
    reply: NewSavedReply,
  ): Promise<StoredSavedReply | null> {
    const id = parseObjectIdHex(replyId, 'replyId');
    const nowIso = new Date().toISOString();
    const row = await this.db.queryOne<SavedReplySqlRow>(pgSql`
      UPDATE ${this.repliesTable}
      SET title = ${reply.title},
          body = ${reply.body},
          updated_by_admin_id = ${reply.updatedByAdminId},
          updated_by_label = ${reply.updatedByLabel},
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
      RETURNING ${REPLY_COLUMNS}
    `);
    return row ? mapReplyRow(row) : null;
  }

  async deleteSavedReply(replyId: string): Promise<number> {
    const id = parseObjectIdHex(replyId, 'replyId');
    return await this.db.execute(pgSql`
      DELETE FROM ${this.repliesTable}
      WHERE id = ${id}
    `);
  }

  async deleteNotesForUser(userId: string): Promise<number> {
    const id = parseObjectIdHex(userId, 'userId');
    return await this.db.execute(pgSql`
      DELETE FROM ${this.notesTable}
      WHERE user_id = ${id}
    `);
  }
}
