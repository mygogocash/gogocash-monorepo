import type { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import type { QuestMediaCleanupRow } from './quest-media-cleanup.port';
import {
  CLEANUP_SELECT_COLUMNS,
  COMMAND_SELECT_COLUMNS,
  escapeLikePattern,
  hexIdOf,
  rowToCleanup,
  rowToCommand,
  type QuestMediaCleanupPgRow,
  type QuestMediaCommandPgRow,
} from './quest-media-postgres.mapper';
import {
  QuestMediaQaPort,
  type QuestMediaQaCommandFence,
  type QuestMediaQaCommandRow,
  type QuestMediaQaIntents,
  type QuestMediaQaQuest,
  type QuestMediaQaQuestRow,
} from './quest-media-qa.port';
import {
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  type QuestPgRow,
} from './quest-postgres.mapper';

/**
 * Direct-`pg` Postgres adapter for `QuestMediaQaPort` backed by
 * `quest_media_write_commands`, `quest_media_cleanup` (`0057`), and
 * `quests` (`0030`).
 */
export class QuestMediaQaPostgresAdapter extends QuestMediaQaPort {
  private readonly db: PgQueryExecutor;
  private readonly commands: PgRawSql;
  private readonly quests: PgRawSql;
  private readonly cleanup: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.commands = pgTable('quest_media_write_commands', schema);
    this.quests = pgTable('quests', schema);
    this.cleanup = pgTable('quest_media_cleanup', schema);
  }

  async commandByRequestKey(
    requestKey: string,
  ): Promise<QuestMediaQaCommandRow | null> {
    const row = await this.db.queryOne<QuestMediaCommandPgRow>(pgSql`
      SELECT ${COMMAND_SELECT_COLUMNS}
      FROM ${this.commands}
      WHERE request_key = ${requestKey}
      LIMIT 1
    `);
    return row ? rowToCommand(row) : null;
  }

  async questOfCommand(
    questId: Types.ObjectId,
    requestKey: string,
    attemptToken: string,
  ): Promise<QuestMediaQaQuestRow | null> {
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${hexIdOf(questId, 'questId')}
        AND media_command_key = ${requestKey}
        AND media_attempt_token = ${attemptToken}
      LIMIT 1
    `);
    return row ? (rowToQuest(row) as unknown as QuestMediaQaQuestRow) : null;
  }

  async pendingCleanupOfRequest(requestKey: string): Promise<number> {
    const prefixPattern = `qa-cleanup:${escapeLikePattern(requestKey)}:%`;
    const row = await this.db.queryOne<{ cnt: number }>(pgSql`
      SELECT COUNT(*)::int AS cnt
      FROM ${this.cleanup}
      WHERE status = 'pending'
        AND (
          cleanup_key = ${requestKey}
          OR cleanup_key LIKE ${prefixPattern} ESCAPE '\\'
        )
    `);
    return row?.cnt ?? 0;
  }

  async qaTombstones(
    cleanupKey: string,
    questId: Types.ObjectId,
    revision: number,
  ): Promise<QuestMediaCleanupRow[]> {
    const rows = await this.db.query<QuestMediaCleanupPgRow>(pgSql`
      SELECT ${CLEANUP_SELECT_COLUMNS}
      FROM ${this.cleanup}
      WHERE cleanup_key = ${cleanupKey}
        AND quest_id = ${hexIdOf(questId, 'questId')}
        AND replacement_revision = ${revision}
        AND reason = 'qa-acceptance'
    `);
    return rows.map(rowToCleanup);
  }

  async committedQaCommand(
    requestKey: string,
    questId: Types.ObjectId,
    qaMarker: string,
  ): Promise<QuestMediaQaCommandRow | null> {
    const row = await this.db.queryOne<QuestMediaCommandPgRow>(pgSql`
      SELECT ${COMMAND_SELECT_COLUMNS}
      FROM ${this.commands}
      WHERE request_key = ${requestKey}
        AND quest_id = ${hexIdOf(questId, 'questId')}
        AND status = 'committed'
        AND qa_marker = ${qaMarker}
      LIMIT 1
    `);
    return row ? rowToCommand(row) : null;
  }

  async qaQuest(
    quest: QuestMediaQaQuest,
  ): Promise<QuestMediaQaQuestRow | null> {
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${hexIdOf(quest.questId, 'questId')}
        AND qa_marker = ${quest.qaMarker}
        AND media_command_key = ${quest.requestKey}
        AND media_attempt_token = ${quest.attemptToken}
        AND campaign_revision = ${quest.revision}
      LIMIT 1
    `);
    return row ? (rowToQuest(row) as unknown as QuestMediaQaQuestRow) : null;
  }

  async deleteQaQuest(quest: QuestMediaQaQuest): Promise<'deleted' | 'stale'> {
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      DELETE FROM ${this.quests}
      WHERE id = ${hexIdOf(quest.questId, 'questId')}
        AND qa_marker = ${quest.qaMarker}
        AND media_command_key = ${quest.requestKey}
        AND media_attempt_token = ${quest.attemptToken}
        AND campaign_revision = ${quest.revision}
      RETURNING id
    `);
    return row ? 'deleted' : 'stale';
  }

  async deletedTombstoneCount(cleanupKey: string): Promise<number> {
    const row = await this.db.queryOne<{ cnt: number }>(pgSql`
      SELECT COUNT(*)::int AS cnt
      FROM ${this.cleanup}
      WHERE cleanup_key = ${cleanupKey}
        AND status = 'deleted'
    `);
    return row?.cnt ?? 0;
  }

  async markQaObjectsDeleted(
    fence: QuestMediaQaCommandFence,
    at: Date,
  ): Promise<'marked' | 'lost'> {
    const row = await this.db.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.commands}
      SET
        qa_cleanup_objects_deleted_at = ${at.toISOString()}::timestamptz,
        updated_at = ${new Date().toISOString()}::timestamptz
      WHERE request_key = ${fence.requestKey}
        AND quest_id = ${hexIdOf(fence.questId, 'questId')}
        AND attempt_token = ${fence.attemptToken}
        AND status = 'committed'
        AND qa_marker = ${fence.qaMarker}
        AND qa_cleanup_nonce_hash = ${fence.nonceHash}
      RETURNING id
    `);
    return row ? 'marked' : 'lost';
  }

  async pendingTombstonesOfQuest(questId: Types.ObjectId): Promise<number> {
    const row = await this.db.queryOne<{ cnt: number }>(pgSql`
      SELECT COUNT(*)::int AS cnt
      FROM ${this.cleanup}
      WHERE quest_id = ${hexIdOf(questId, 'questId')}
        AND status = 'pending'
    `);
    return row?.cnt ?? 0;
  }

  async deleteTombstonesOfQuest(questId: Types.ObjectId): Promise<number> {
    return this.db.execute(pgSql`
      DELETE FROM ${this.cleanup}
      WHERE quest_id = ${hexIdOf(questId, 'questId')}
    `);
  }

  async tombstonesOfQuest(questId: Types.ObjectId): Promise<number> {
    const row = await this.db.queryOne<{ cnt: number }>(pgSql`
      SELECT COUNT(*)::int AS cnt
      FROM ${this.cleanup}
      WHERE quest_id = ${hexIdOf(questId, 'questId')}
    `);
    return row?.cnt ?? 0;
  }

  async deleteQaCommands(intents: QuestMediaQaIntents): Promise<number> {
    return this.db.execute(pgSql`
      DELETE FROM ${this.commands}
      WHERE quest_id = ${hexIdOf(intents.questId, 'questId')}
        AND status = 'committed'
        AND qa_marker = ${intents.qaMarker}
        AND qa_cleanup_nonce_hash = ${intents.nonceHash}
    `);
  }

  async qaCommandCount(intents: QuestMediaQaIntents): Promise<number> {
    const row = await this.db.queryOne<{ cnt: number }>(pgSql`
      SELECT COUNT(*)::int AS cnt
      FROM ${this.commands}
      WHERE quest_id = ${hexIdOf(intents.questId, 'questId')}
        AND status = 'committed'
        AND qa_marker = ${intents.qaMarker}
        AND qa_cleanup_nonce_hash = ${intents.nonceHash}
    `);
    return row?.cnt ?? 0;
  }
}
