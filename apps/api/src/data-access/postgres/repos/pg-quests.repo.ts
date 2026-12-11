import type { TransactionToken } from '../../transaction.port';
import {
  pgRaw,
  pgSql,
  pgTable,
  type PgQueryExecutor,
  type PgRawSql,
} from '../pg-sql';
import {
  executorFor,
  insertWithDuplicateOutcome,
  patchById,
  type ColumnSpec,
} from './repo-helpers';

/** Row shape of `quests` from `0030_quests.sql`. */
export interface PgQuestRow extends Record<string, unknown> {
  id: string;
  revision_of: string | null;
  revision_number: number | null;
  revision_source_campaign_revision: number | null;
  revision_source_config_revision: number | null;
  revision_reason: string | null;
  revision_created_by: string | null;
  revision_request_key: string | null;
  revision_payload_hash: string | null;
  publication_status: string | null;
  published_at: Date | null;
  published_by: string | null;
  publish_request_key: string | null;
  publish_payload_hash: string | null;
  blocked_decisions: string[] | null;
  campaign_revision: number | null;
  config_revision: number | null;
  reward_model: string | null;
  quest_type: string | null;
  description_en: string | null;
  description_th: string | null;
  hidden_backup_offer_ids: string[] | null;
  timezone: string | null;
  audience_kind: string | null;
  audience_tier_ids: string[] | null;
  reward_caps_max_awards_per_user: number | null;
  reward_caps_max_referrals_per_user: number | null;
  task_v2_state_frozen_at: Date | null;
  task_v2_state_frozen_revision: number | null;
  task_v2_state_frozen_reason: string | null;
  legacy_payout_reconciliation_status: string | null;
  legacy_payout_reconciliation_version: number | null;
  legacy_payout_reconciled_at: Date | null;
  legacy_payout_config_checksum: string | null;
  legacy_payout_resolution_command_key: string | null;
  legacy_payout_resolution_plan_checksum: string | null;
  legacy_payout_resolution_started_at: Date | null;
  legacy_special_point_completed_at: Date | null;
  legacy_special_point_completed_at_is_null: boolean | null;
  legacy_rank_payout_completed_at: Date | null;
  media_command_key: string | null;
  media_attempt_token: string | null;
  qa_marker: string | null;
  name: string | null;
  start_date: Date | null;
  end_date: Date | null;
  status: string | null;
  reward_status: boolean | null;
  reward_distribution_mode: string | null;
  reward_distribution_delay_days: number | null;
  reward_distribution_scheduled_at: Date | null;
  facebook_post: string | null;
  facebook_page: string | null;
  line: string | null;
  banner_en: string | null;
  banner_th: string | null;
  sub_banner_en: string | null;
  sub_banner_th: string | null;
  sub_banner_right_en: string | null;
  sub_banner_right_th: string | null;
  card_banner_en: string | null;
  card_banner_th: string | null;
  banner_assets: unknown;
  tasks: unknown;
  rewards: unknown;
  provisional_scoring_policy: string | null;
  provisional_scoring_state: string | null;
  provisional_scoring_projection_version: number | null;
  provisional_scoring_window_start_at: Date | null;
  provisional_scoring_window_end_exclusive_at: Date | null;
  provisional_scoring_window_end_exclusive_at_is_null: boolean | null;
  provisional_scoring_arrival_grace_end_at: Date | null;
  provisional_scoring_frozen_at: Date | null;
  provisional_scoring_economics_epoch: number | null;
  created_at: Date | null;
  updated_at: Date | null;
}

export type PgQuestInsert = Pick<PgQuestRow, 'id'> &
  Partial<Omit<PgQuestRow, 'id'>>;

export type PgQuestPatch = Partial<Omit<PgQuestRow, 'id'>>;

const QUEST_COLUMNS: readonly ColumnSpec[] = [
  { column: 'id', kind: 'scalar' },
  { column: 'revision_of', kind: 'scalar' },
  { column: 'revision_number', kind: 'scalar' },
  { column: 'revision_source_campaign_revision', kind: 'scalar' },
  { column: 'revision_source_config_revision', kind: 'scalar' },
  { column: 'revision_reason', kind: 'scalar' },
  { column: 'revision_created_by', kind: 'scalar' },
  { column: 'revision_request_key', kind: 'scalar' },
  { column: 'revision_payload_hash', kind: 'scalar' },
  { column: 'publication_status', kind: 'scalar' },
  { column: 'published_at', kind: 'timestamptz' },
  { column: 'published_by', kind: 'scalar' },
  { column: 'publish_request_key', kind: 'scalar' },
  { column: 'publish_payload_hash', kind: 'scalar' },
  { column: 'blocked_decisions', kind: 'text[]' },
  { column: 'campaign_revision', kind: 'scalar' },
  { column: 'config_revision', kind: 'scalar' },
  { column: 'reward_model', kind: 'scalar' },
  { column: 'quest_type', kind: 'scalar' },
  { column: 'description_en', kind: 'scalar' },
  { column: 'description_th', kind: 'scalar' },
  { column: 'hidden_backup_offer_ids', kind: 'text[]' },
  { column: 'timezone', kind: 'scalar' },
  { column: 'audience_kind', kind: 'scalar' },
  { column: 'audience_tier_ids', kind: 'text[]' },
  { column: 'reward_caps_max_awards_per_user', kind: 'scalar' },
  { column: 'reward_caps_max_referrals_per_user', kind: 'scalar' },
  { column: 'task_v2_state_frozen_at', kind: 'timestamptz' },
  { column: 'task_v2_state_frozen_revision', kind: 'scalar' },
  { column: 'task_v2_state_frozen_reason', kind: 'scalar' },
  { column: 'legacy_payout_reconciliation_status', kind: 'scalar' },
  { column: 'legacy_payout_reconciliation_version', kind: 'scalar' },
  { column: 'legacy_payout_reconciled_at', kind: 'timestamptz' },
  { column: 'legacy_payout_config_checksum', kind: 'scalar' },
  { column: 'legacy_payout_resolution_command_key', kind: 'scalar' },
  { column: 'legacy_payout_resolution_plan_checksum', kind: 'scalar' },
  { column: 'legacy_payout_resolution_started_at', kind: 'timestamptz' },
  { column: 'legacy_special_point_completed_at', kind: 'timestamptz' },
  { column: 'legacy_special_point_completed_at_is_null', kind: 'scalar' },
  { column: 'legacy_rank_payout_completed_at', kind: 'timestamptz' },
  { column: 'media_command_key', kind: 'scalar' },
  { column: 'media_attempt_token', kind: 'scalar' },
  { column: 'qa_marker', kind: 'scalar' },
  { column: 'name', kind: 'scalar' },
  { column: 'start_date', kind: 'timestamptz' },
  { column: 'end_date', kind: 'timestamptz' },
  { column: 'status', kind: 'scalar' },
  { column: 'reward_status', kind: 'scalar' },
  { column: 'reward_distribution_mode', kind: 'scalar' },
  { column: 'reward_distribution_delay_days', kind: 'scalar' },
  { column: 'reward_distribution_scheduled_at', kind: 'timestamptz' },
  { column: 'facebook_post', kind: 'scalar' },
  { column: 'facebook_page', kind: 'scalar' },
  { column: 'line', kind: 'scalar' },
  { column: 'banner_en', kind: 'scalar' },
  { column: 'banner_th', kind: 'scalar' },
  { column: 'sub_banner_en', kind: 'scalar' },
  { column: 'sub_banner_th', kind: 'scalar' },
  { column: 'sub_banner_right_en', kind: 'scalar' },
  { column: 'sub_banner_right_th', kind: 'scalar' },
  { column: 'card_banner_en', kind: 'scalar' },
  { column: 'card_banner_th', kind: 'scalar' },
  { column: 'banner_assets', kind: 'jsonb' },
  { column: 'tasks', kind: 'jsonb' },
  { column: 'rewards', kind: 'jsonb' },
  { column: 'provisional_scoring_policy', kind: 'scalar' },
  { column: 'provisional_scoring_state', kind: 'scalar' },
  { column: 'provisional_scoring_projection_version', kind: 'scalar' },
  { column: 'provisional_scoring_window_start_at', kind: 'timestamptz' },
  {
    column: 'provisional_scoring_window_end_exclusive_at',
    kind: 'timestamptz',
  },
  {
    column: 'provisional_scoring_window_end_exclusive_at_is_null',
    kind: 'scalar',
  },
  { column: 'provisional_scoring_arrival_grace_end_at', kind: 'timestamptz' },
  { column: 'provisional_scoring_frozen_at', kind: 'timestamptz' },
  { column: 'provisional_scoring_economics_epoch', kind: 'scalar' },
  { column: 'created_at', kind: 'timestamptz' },
  { column: 'updated_at', kind: 'timestamptz' },
];

const SELECT_QUEST_COLS = pgRaw(
  QUEST_COLUMNS.map((c) => `"${c.column}"`).join(', '),
);

/**
 * Canonical shared Postgres repository for `quests` (`0030_quests.sql`,
 * decision `2A`).
 */
export class PgQuestsRepo {
  private readonly questsTable: PgRawSql;

  constructor(
    private readonly db: PgQueryExecutor,
    schema?: string,
  ) {
    this.questsTable = pgTable('quests', schema);
  }

  async findById(
    id: string,
    tx?: TransactionToken | null,
  ): Promise<PgQuestRow | null> {
    return executorFor(this.db, tx).queryOne<PgQuestRow>(
      pgSql`SELECT ${SELECT_QUEST_COLS} FROM ${this.questsTable} WHERE id = ${id}`,
    );
  }

  async findByIds(
    ids: readonly string[],
    tx?: TransactionToken | null,
  ): Promise<PgQuestRow[]> {
    if (ids.length === 0) return [];
    return executorFor(this.db, tx).query<PgQuestRow>(
      pgSql`SELECT ${SELECT_QUEST_COLS} FROM ${this.questsTable} WHERE id = ANY(${ids}::text[])`,
    );
  }

  async findByRevisionRequestKey(
    key: string,
    tx?: TransactionToken | null,
  ): Promise<PgQuestRow | null> {
    return executorFor(this.db, tx).queryOne<PgQuestRow>(
      pgSql`SELECT ${SELECT_QUEST_COLS} FROM ${this.questsTable}
        WHERE revision_request_key = ${key} AND revision_request_key IS NOT NULL`,
    );
  }

  async findByPublishRequestKey(
    key: string,
    tx?: TransactionToken | null,
  ): Promise<PgQuestRow | null> {
    return executorFor(this.db, tx).queryOne<PgQuestRow>(
      pgSql`SELECT ${SELECT_QUEST_COLS} FROM ${this.questsTable}
        WHERE publish_request_key = ${key} AND publish_request_key IS NOT NULL`,
    );
  }

  async findByRevisionOfAndNumber(
    revisionOf: string | null,
    revisionNumber: number | null,
    tx?: TransactionToken | null,
  ): Promise<PgQuestRow | null> {
    return executorFor(this.db, tx).queryOne<PgQuestRow>(
      pgSql`SELECT ${SELECT_QUEST_COLS} FROM ${this.questsTable}
        WHERE (revision_of IS NOT NULL OR revision_number IS NOT NULL)
          AND revision_of IS NOT DISTINCT FROM ${revisionOf}::text
          AND revision_number IS NOT DISTINCT FROM ${revisionNumber}::integer`,
    );
  }

  async listByPublicationStatus(
    publicationStatus: string,
    options?: { activeAt?: Date; limit?: number; offset?: number },
    tx?: TransactionToken | null,
  ): Promise<PgQuestRow[]> {
    const activeAt = options?.activeAt?.toISOString();
    const activeClause =
      activeAt !== undefined
        ? pgSql` AND start_date <= ${activeAt}::timestamptz AND end_date >= ${activeAt}::timestamptz`
        : pgSql``;
    const limitClause =
      options?.limit !== undefined ? pgSql` LIMIT ${options.limit}` : pgSql``;
    const offsetClause =
      options?.offset !== undefined
        ? pgSql` OFFSET ${options.offset}`
        : pgSql``;
    return executorFor(this.db, tx).query<PgQuestRow>(
      pgSql`SELECT ${SELECT_QUEST_COLS} FROM ${this.questsTable}
        WHERE publication_status = ${publicationStatus}${activeClause}
        ORDER BY start_date DESC NULLS LAST, id DESC${limitClause}${offsetClause}`,
    );
  }

  async insert(
    row: PgQuestInsert,
    tx: TransactionToken | null = null,
  ): Promise<'inserted' | 'duplicate'> {
    return insertWithDuplicateOutcome(
      this.db,
      this.questsTable,
      QUEST_COLUMNS,
      row,
      tx,
    );
  }

  async updateFields(
    id: string,
    patch: PgQuestPatch,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    return patchById(this.db, this.questsTable, id, QUEST_COLUMNS, patch, tx);
  }

  async deleteById(
    id: string,
    tx: TransactionToken | null = null,
  ): Promise<boolean> {
    const count = await executorFor(this.db, tx).execute(
      pgSql`DELETE FROM ${this.questsTable} WHERE id = ${id}`,
    );
    return count === 1;
  }
}
