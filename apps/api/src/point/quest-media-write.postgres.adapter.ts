import { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgDirectDuplicateIn,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresDuplicateIn,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  COMMAND_SELECT_COLUMNS,
  hexIdOf,
  isoOrNull,
  rowToCommand,
  stripNullKeysExpr,
  type QuestMediaCommandPgRow,
} from './quest-media-postgres.mapper';
import type { QuestBannerKey } from './quest-media.validation';
import {
  QuestMediaWritePort,
  type QuestMediaCommit,
  type QuestMediaWriteAttempt,
  type QuestMediaWriteCommandRow,
  type QuestMediaWriteJournalEntry,
} from './quest-media-write.port';
import {
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  type QuestPgRow,
} from './quest-postgres.mapper';
import type { Quest } from './schemas/quest.schema';

const PATCH_TEXT_COLS = new Set([
  'name',
  'title',
  'description_en',
  'description_th',
  'quest_type',
  'reward_model',
  'publication_status',
  'timezone',
  'status',
  'reward_distribution_mode',
  'facebook_post',
  'facebook_page',
  'line',
  'banner_en',
  'banner_th',
  'sub_banner_en',
  'sub_banner_th',
  'sub_banner_right_en',
  'sub_banner_right_th',
  'card_banner_en',
  'card_banner_th',
  'qa_marker',
  'media_command_key',
  'media_attempt_token',
]);

const PATCH_INT_COLS = new Set([
  'campaign_revision',
  'config_revision',
  'reward_distribution_delay_days',
]);

const PATCH_BOOL_COLS = new Set(['reward_status']);

const PATCH_DATE_COLS = new Set([
  'start_date',
  'end_date',
  'published_at',
  'reward_distribution_scheduled_at',
]);

function attemptWhere(attempt: QuestMediaWriteAttempt): PgSqlFragment {
  return pgSql`
    request_key = ${attempt.requestKey}
    AND payload_hash = ${attempt.payloadHash}
    AND attempt_token = ${attempt.attemptToken}
  `;
}

function commitFencesWhere(commit: QuestMediaCommit): PgSqlFragment {
  const clauses: PgSqlFragment[] = [
    pgSql`id = ${hexIdOf(commit.questId, 'questId')}`,
  ];
  if (commit.expectedRevision === 0) {
    clauses.push(pgSql`(campaign_revision = 0 OR campaign_revision IS NULL)`);
  } else {
    clauses.push(pgSql`campaign_revision = ${commit.expectedRevision}`);
  }
  if (commit.economicChange) {
    if (commit.expectedConfigRevision === 0) {
      clauses.push(pgSql`(config_revision = 0 OR config_revision IS NULL)`);
    } else {
      clauses.push(pgSql`config_revision = ${commit.expectedConfigRevision}`);
    }
    clauses.push(pgSql`start_date > ${new Date().toISOString()}::timestamptz`);
  }
  if (commit.requireDraftPublication) {
    clauses.push(pgSql`publication_status = 'draft'`);
  }
  if (commit.taskV2EconomicChange) {
    clauses.push(pgSql`task_v2_state_frozen_at IS NULL`);
  }
  return clauses.reduce((acc, part, idx) =>
    idx === 0 ? part : pgSql`${acc} AND ${part}`,
  );
}

function buildCommitColumns(commit: QuestMediaCommit): {
  merged: Record<string, unknown>;
  bannerAssetsPatch: Record<string, unknown>;
} {
  const merged: Record<string, unknown> = {
    ...commit.questPatch,
    media_command_key: commit.requestKey,
    media_attempt_token: commit.attemptToken,
    campaign_revision: commit.expectedRevision + 1,
  };
  if (commit.qaMarker) merged.qa_marker = commit.qaMarker;
  const bannerAssetsPatch: Record<string, unknown> = {};
  for (const { role, asset } of commit.assets) {
    merged[role] = asset.url;
    bannerAssetsPatch[role] = asset;
  }
  return { merged, bannerAssetsPatch };
}

function patchColumnAssignment(
  key: string,
  val: unknown,
): PgSqlFragment | null {
  if (PATCH_TEXT_COLS.has(key)) {
    return pgSql`${pgRaw(`"${key}"`)} = ${val === null ? null : String(val)}`;
  }
  if (PATCH_INT_COLS.has(key)) {
    return pgSql`${pgRaw(`"${key}"`)} = ${val === null ? null : Number(val)}`;
  }
  if (PATCH_BOOL_COLS.has(key)) {
    return pgSql`${pgRaw(`"${key}"`)} = ${val === null ? null : Boolean(val)}`;
  }
  if (PATCH_DATE_COLS.has(key)) {
    return pgSql`${pgRaw(`"${key}"`)} = ${isoOrNull(val)}::timestamptz`;
  }
  if (key === 'tasks' || key === 'rewards') {
    return pgSql`${pgRaw(`"${key}"`)} = ${val === null ? null : JSON.stringify(val)}::jsonb`;
  }
  return null;
}

function withTaskDefaults(
  task: Record<string, unknown>,
): Record<string, unknown> {
  return {
    enabled: true,
    notes: '',
    sort_order: 0,
    source_offer_remediation_required: false,
    wording: '',
    wording_en: '',
    wording_th: '',
    ...task,
  };
}

function withCommittedQuestDefaults(
  row: Record<string, unknown>,
  options: { inserted: boolean },
): Quest {
  const rawAudience = row.audience as Record<string, unknown> | undefined;
  const rawCaps = row.reward_caps as Record<string, unknown> | undefined;
  const rawTasks = Array.isArray(row.tasks) ? row.tasks : [];
  const hydrated: Record<string, unknown> = {
    blocked_decisions: [],
    config_revision: 0,
    timezone: 'Asia/Bangkok',
    reward_status: false,
    reward_distribution_mode: 'campaign_end',
    reward_distribution_delay_days: 0,
    reward_distribution_scheduled_at: null,
    rewards: [],
    ...row,
    audience: {
      kind: 'all',
      tier_ids: [],
      ...(rawAudience ?? {}),
    },
    reward_caps: {
      max_awards_per_user: null,
      max_referrals_per_user: null,
      ...(rawCaps ?? {}),
    },
    tasks: rawTasks.map((t) => withTaskDefaults(t as Record<string, unknown>)),
  };
  if (options.inserted && !('__v' in hydrated)) {
    hydrated.__v = 0;
  }
  return hydrated as unknown as Quest;
}

/**
 * Direct-`pg` Postgres adapter for `QuestMediaWritePort` backed by
 * `quest_media_write_commands` (`0057`) and `quests` (`0030`).
 */
export class QuestMediaWritePostgresAdapter extends QuestMediaWritePort {
  private readonly db: PgQueryExecutor;
  private readonly commands: PgRawSql;
  private readonly quests: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.commands = pgTable('quest_media_write_commands', schema);
    this.quests = pgTable('quests', schema);
  }

  async ensureIndexes(): Promise<void> {
    await this.db.query(pgSql`SELECT 1 FROM ${this.commands} LIMIT 0`);
  }

  async commandByRequestKey(
    requestKey: string,
  ): Promise<QuestMediaWriteCommandRow | null> {
    const row = await this.db.queryOne<QuestMediaCommandPgRow>(pgSql`
      SELECT ${COMMAND_SELECT_COLUMNS}
      FROM ${this.commands}
      WHERE request_key = ${requestKey}
      LIMIT 1
    `);
    return row ? rowToCommand(row) : null;
  }

  async insertCommand(
    row: QuestMediaWriteJournalEntry,
  ): Promise<'inserted' | 'duplicate'> {
    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    const inserted = await this.db.queryOne<{ id: string }>(pgSql`
      INSERT INTO ${this.commands} (
        id,
        request_key,
        payload_hash,
        quest_id,
        expected_revision,
        expected_config_revision,
        economic_change,
        task_v2_economic_change,
        status,
        attempt_token,
        lease_expires_at,
        attempts,
        planned_assets,
        superseded_assets,
        committed_revision,
        replacement_cleanup_completed_at,
        qa_marker,
        qa_cleanup_nonce_hash,
        version,
        created_at,
        updated_at
      ) VALUES (
        ${id},
        ${row.request_key},
        ${row.payload_hash},
        ${hexIdOf(row.quest_id, 'quest_id')},
        ${row.expected_revision},
        ${row.expected_config_revision ?? null},
        ${row.economic_change ?? null},
        ${row.task_v2_economic_change ?? null},
        ${row.status},
        ${row.attempt_token},
        ${isoOrNull(row.lease_expires_at)}::timestamptz,
        ${row.attempts},
        ${JSON.stringify(row.planned_assets ?? [])}::jsonb,
        ${JSON.stringify(row.superseded_assets ?? [])}::jsonb,
        ${row.committed_revision ?? null},
        ${isoOrNull(row.replacement_cleanup_completed_at)}::timestamptz,
        ${row.qa_marker ?? null},
        ${row.qa_cleanup_nonce_hash ?? null},
        0,
        ${nowIso}::timestamptz,
        ${nowIso}::timestamptz
      )
      ON CONFLICT (request_key) DO NOTHING
      RETURNING id
    `);
    return inserted ? 'inserted' : 'duplicate';
  }

  async retryFailedCommand(
    failed: QuestMediaWriteAttempt,
    row: QuestMediaWriteJournalEntry,
  ): Promise<'replaced' | 'lost'> {
    const nowIso = new Date().toISOString();
    const updated = await this.db.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.commands}
      SET
        request_key = ${row.request_key},
        payload_hash = ${row.payload_hash},
        quest_id = ${hexIdOf(row.quest_id, 'quest_id')},
        expected_revision = ${row.expected_revision},
        expected_config_revision = ${row.expected_config_revision ?? null},
        economic_change = ${row.economic_change ?? null},
        task_v2_economic_change = ${row.task_v2_economic_change ?? null},
        status = ${row.status},
        attempt_token = ${row.attempt_token},
        lease_expires_at = ${isoOrNull(row.lease_expires_at)}::timestamptz,
        attempts = ${row.attempts},
        planned_assets = ${JSON.stringify(row.planned_assets ?? [])}::jsonb,
        superseded_assets = ${JSON.stringify(row.superseded_assets ?? [])}::jsonb,
        committed_revision = ${row.committed_revision ?? null},
        replacement_cleanup_completed_at = ${isoOrNull(row.replacement_cleanup_completed_at)}::timestamptz,
        qa_marker = ${row.qa_marker ?? null},
        qa_cleanup_nonce_hash = ${row.qa_cleanup_nonce_hash ?? null},
        updated_at = ${nowIso}::timestamptz
      WHERE ${attemptWhere(failed)}
        AND status = 'failed'
      RETURNING id
    `);
    return updated ? 'replaced' : 'lost';
  }

  async confirmUpload(
    attempt: QuestMediaWriteAttempt,
    role: QuestBannerKey,
    objectKey: string,
    leaseUntil: Date,
  ): Promise<'confirmed' | 'lost'> {
    const nowIso = new Date().toISOString();
    const updated = await this.db.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.commands}
      SET
        planned_assets = (
          SELECT jsonb_agg(
            CASE
              WHEN elem ->> 'role' = ${role}
                AND elem ->> 'upload_state' = 'planned'
                AND elem -> 'asset' ->> 'object_key' = ${objectKey}
                AND ord = (
                  SELECT MIN(m_ord)
                  FROM jsonb_array_elements(planned_assets) WITH ORDINALITY AS m(m_elem, m_ord)
                  WHERE m_elem ->> 'role' = ${role}
                    AND m_elem ->> 'upload_state' = 'planned'
                    AND m_elem -> 'asset' ->> 'object_key' = ${objectKey}
                )
              THEN jsonb_set(elem, '{upload_state}', '"confirmed"'::jsonb)
              ELSE elem
            END
            ORDER BY ord
          )
          FROM jsonb_array_elements(planned_assets) WITH ORDINALITY AS t(elem, ord)
        ),
        lease_expires_at = ${leaseUntil.toISOString()}::timestamptz,
        updated_at = ${nowIso}::timestamptz
      WHERE ${attemptWhere(attempt)}
        AND status = 'uploading'
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements(planned_assets) AS elem
          WHERE elem ->> 'role' = ${role}
            AND elem ->> 'upload_state' = 'planned'
            AND elem -> 'asset' ->> 'object_key' = ${objectKey}
        )
      RETURNING id
    `);
    return updated ? 'confirmed' : 'lost';
  }

  async beginCommit(
    attempt: QuestMediaWriteAttempt,
    leaseUntil: Date,
  ): Promise<'committing' | 'lost'> {
    const nowIso = new Date().toISOString();
    const updated = await this.db.queryOne<{ id: string }>(pgSql`
      UPDATE ${this.commands}
      SET
        status = 'committing',
        lease_expires_at = ${leaseUntil.toISOString()}::timestamptz,
        updated_at = ${nowIso}::timestamptz
      WHERE ${attemptWhere(attempt)}
        AND status = 'uploading'
        AND NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(planned_assets) AS elem
          WHERE elem ->> 'upload_state' = 'planned'
        )
      RETURNING id
    `);
    return updated ? 'committing' : 'lost';
  }

  async beginCompensation(
    attempt: QuestMediaWriteAttempt,
    leaseUntil: Date,
    lastError: string,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.commands}
      SET
        status = 'compensating',
        lease_expires_at = ${leaseUntil.toISOString()}::timestamptz,
        last_error = ${lastError},
        updated_at = ${nowIso}::timestamptz
      WHERE ${attemptWhere(attempt)}
        AND status IN ('uploading', 'committing', 'compensating')
    `);
  }

  async markFailed(
    attempt: QuestMediaWriteAttempt,
    lastError: string,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.commands}
      SET
        status = 'failed',
        last_error = ${lastError},
        lease_expires_at = NULL,
        extra = ${stripNullKeysExpr(['lease_expires_at'])},
        updated_at = ${nowIso}::timestamptz
      WHERE ${attemptWhere(attempt)}
        AND status = 'compensating'
    `);
  }

  async currentQuest(questId: Types.ObjectId): Promise<Quest | null> {
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${hexIdOf(questId, 'questId')}
      LIMIT 1
    `);
    return row ? (rowToQuest(row) as unknown as Quest) : null;
  }

  async commitQuestMedia(
    commit: QuestMediaCommit,
    tx: TransactionToken | null,
  ): Promise<Quest | 'stale'> {
    const executor = tx ? postgresExecutorOf(tx) : this.db;
    const nowIso = new Date().toISOString();
    const { merged, bannerAssetsPatch } = buildCommitColumns(commit);
    const assignments: PgSqlFragment[] = [
      pgSql`updated_at = ${nowIso}::timestamptz`,
    ];
    const extraPatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(merged)) {
      if (v === undefined) continue;
      const clause = patchColumnAssignment(k, v);
      if (clause) assignments.push(clause);
      else extraPatch[k] = v;
    }
    if (Object.keys(bannerAssetsPatch).length > 0) {
      assignments.push(
        pgSql`banner_assets = COALESCE(banner_assets, '{}'::jsonb) || ${JSON.stringify(bannerAssetsPatch)}::jsonb`,
      );
    }
    if (commit.economicChange) {
      assignments.push(
        pgSql`config_revision = COALESCE(config_revision, 0) + 1`,
      );
    }
    if (Object.keys(extraPatch).length > 0) {
      assignments.push(
        pgSql`extra = COALESCE(extra, '{}'::jsonb) || ${JSON.stringify(extraPatch)}::jsonb`,
      );
    }
    const setSql = assignments.reduce((acc, part, idx) =>
      idx === 0 ? part : pgSql`${acc}, ${part}`,
    );
    const updated = await executor.queryOne<QuestPgRow>(pgSql`
      UPDATE ${this.quests}
      SET ${setSql}
      WHERE ${commitFencesWhere(commit)}
      RETURNING ${QUEST_SELECT_COLUMNS}
    `);
    if (updated) {
      return withCommittedQuestDefaults(rowToQuest(updated), {
        inserted: false,
      });
    }
    if (commit.expectedRevision !== 0) {
      return 'stale';
    }
    // Missing quest at expectedRevision === 0: upsert with defaults matching Quest schema.
    const insertCols: Record<string, unknown> = {
      config_revision: 0,
      timezone: 'Asia/Bangkok',
      reward_status: false,
      reward_distribution_mode: 'campaign_end',
      reward_distribution_delay_days: 0,
      tasks: [],
      rewards: [],
      ...merged,
    };
    const colNames: PgSqlFragment[] = [
      pgSql`id`,
      pgSql`blocked_decisions`,
      pgSql`audience_kind`,
      pgSql`audience_tier_ids`,
      pgSql`created_at`,
      pgSql`updated_at`,
    ];
    const colVals: PgSqlFragment[] = [
      pgSql`${hexIdOf(commit.questId, 'questId')}`,
      pgSql`ARRAY[]::text[]`,
      pgSql`'all'`,
      pgSql`ARRAY[]::text[]`,
      pgSql`${nowIso}::timestamptz`,
      pgSql`${nowIso}::timestamptz`,
    ];
    const insExtra: Record<string, unknown> = {
      __v: 0,
      reward_caps: {
        max_awards_per_user: null,
        max_referrals_per_user: null,
      },
      reward_distribution_scheduled_at: null,
    };
    for (const [k, v] of Object.entries(insertCols)) {
      if (v === undefined) continue;
      if (PATCH_TEXT_COLS.has(k)) {
        colNames.push(pgSql`${pgRaw(`"${k}"`)}`);
        colVals.push(pgSql`${v === null ? null : String(v)}`);
      } else if (PATCH_INT_COLS.has(k)) {
        colNames.push(pgSql`${pgRaw(`"${k}"`)}`);
        colVals.push(pgSql`${v === null ? null : Number(v)}`);
      } else if (PATCH_BOOL_COLS.has(k)) {
        colNames.push(pgSql`${pgRaw(`"${k}"`)}`);
        colVals.push(pgSql`${v === null ? null : Boolean(v)}`);
      } else if (PATCH_DATE_COLS.has(k)) {
        colNames.push(pgSql`${pgRaw(`"${k}"`)}`);
        colVals.push(pgSql`${isoOrNull(v)}::timestamptz`);
      } else if (k === 'tasks' || k === 'rewards') {
        colNames.push(pgSql`${pgRaw(`"${k}"`)}`);
        colVals.push(pgSql`${v === null ? null : JSON.stringify(v)}::jsonb`);
      } else {
        insExtra[k] = v;
      }
    }
    if (Object.keys(bannerAssetsPatch).length > 0) {
      colNames.push(pgSql`banner_assets`);
      colVals.push(pgSql`${JSON.stringify(bannerAssetsPatch)}::jsonb`);
    }
    if (Object.keys(insExtra).length > 0) {
      colNames.push(pgSql`extra`);
      colVals.push(pgSql`${JSON.stringify(insExtra)}::jsonb`);
    }
    const colsSql = colNames.reduce((acc, part, idx) =>
      idx === 0 ? part : pgSql`${acc}, ${part}`,
    );
    const valsSql = colVals.reduce((acc, part, idx) =>
      idx === 0 ? part : pgSql`${acc}, ${part}`,
    );
    try {
      const inserted = await executor.queryOne<QuestPgRow>(pgSql`
        INSERT INTO ${this.quests} (${colsSql})
        VALUES (${valsSql})
        RETURNING ${QUEST_SELECT_COLUMNS}
      `);
      return inserted
        ? withCommittedQuestDefaults(rowToQuest(inserted), { inserted: true })
        : 'stale';
    } catch (error) {
      if (!isPgUniqueViolation(error)) throw error;
      if (tx) {
        pgDirectDuplicateIn(tx, error);
        throw postgresDuplicateIn(tx, error);
      }
      return 'stale';
    }
  }

  async acceptedQuest(
    command: QuestMediaWriteCommandRow,
  ): Promise<Quest | null> {
    const revClause = command.committed_revision
      ? pgSql`AND campaign_revision = ${command.committed_revision}`
      : pgSql``;
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${hexIdOf(command.quest_id, 'quest_id')}
        AND media_command_key = ${command.request_key}
        AND media_attempt_token = ${command.attempt_token}
        ${revClause}
      LIMIT 1
    `);
    return row ? (rowToQuest(row) as unknown as Quest) : null;
  }

  async markCommitted(
    attempt: QuestMediaWriteAttempt,
    revision: number,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.commands}
      SET
        status = 'committed',
        committed_revision = ${revision},
        lease_expires_at = NULL,
        last_error = NULL,
        extra = ${stripNullKeysExpr(['lease_expires_at', 'last_error'])},
        updated_at = ${nowIso}::timestamptz
      WHERE ${attemptWhere(attempt)}
    `);
  }

  async recordReplacementCleanupDone(
    attempt: QuestMediaWriteAttempt,
    at: Date,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.execute(pgSql`
      UPDATE ${this.commands}
      SET
        replacement_cleanup_completed_at = ${at.toISOString()}::timestamptz,
        updated_at = ${nowIso}::timestamptz
      WHERE ${attemptWhere(attempt)}
        AND status = 'committed'
    `);
  }

  async expiredCommands(
    now: Date,
    limit: number,
  ): Promise<QuestMediaWriteCommandRow[]> {
    const nowIso = now.toISOString();
    const rows = await this.db.query<QuestMediaCommandPgRow>(pgSql`
      SELECT ${COMMAND_SELECT_COLUMNS}
      FROM ${this.commands}
      WHERE status IN ('uploading', 'committing', 'compensating')
        AND (
          lease_expires_at <= ${nowIso}::timestamptz
          OR (
            lease_expires_at IS NULL
            AND NOT COALESCE((extra -> '__null_keys') ? 'lease_expires_at', false)
          )
        )
      ORDER BY id ASC
      LIMIT ${limit}
    `);
    return rows.map(rowToCommand);
  }

  async commandsAwaitingReplacementCleanup(
    limit: number,
  ): Promise<QuestMediaWriteCommandRow[]> {
    const rows = await this.db.query<QuestMediaCommandPgRow>(pgSql`
      SELECT ${COMMAND_SELECT_COLUMNS}
      FROM ${this.commands}
      WHERE status = 'committed'
        AND jsonb_array_length(superseded_assets) > 0
        AND replacement_cleanup_completed_at IS NULL
      ORDER BY id ASC
      LIMIT ${limit}
    `);
    return rows.map(rowToCommand);
  }
}
