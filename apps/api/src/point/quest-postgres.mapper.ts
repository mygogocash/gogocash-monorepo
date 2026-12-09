import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

export const QUEST_SELECT_COLUMNS = pgRaw(`
  id,
  revision_of,
  revision_number,
  revision_source_campaign_revision,
  revision_source_config_revision,
  revision_reason,
  revision_created_by,
  revision_request_key,
  revision_payload_hash,
  publication_status,
  published_at,
  published_by,
  publish_request_key,
  publish_payload_hash,
  blocked_decisions,
  campaign_revision,
  config_revision,
  reward_model,
  quest_type,
  description_en,
  description_th,
  hidden_backup_offer_ids,
  timezone,
  audience_kind,
  audience_tier_ids,
  reward_caps_max_awards_per_user,
  reward_caps_max_referrals_per_user,
  task_v2_state_frozen_at,
  task_v2_state_frozen_revision,
  task_v2_state_frozen_reason,
  legacy_payout_reconciliation_status,
  legacy_payout_reconciliation_version,
  legacy_payout_reconciled_at,
  legacy_payout_config_checksum,
  legacy_payout_resolution_command_key,
  legacy_payout_resolution_plan_checksum,
  legacy_payout_resolution_started_at,
  legacy_special_point_completed_at,
  legacy_special_point_completed_at_is_null,
  legacy_rank_payout_completed_at,
  media_command_key,
  media_attempt_token,
  qa_marker,
  name,
  title,
  start_date,
  end_date,
  status,
  reward_status,
  reward_distribution_mode,
  reward_distribution_delay_days,
  reward_distribution_scheduled_at,
  facebook_post,
  facebook_page,
  line,
  banner_en,
  banner_th,
  sub_banner_en,
  sub_banner_th,
  sub_banner_right_en,
  sub_banner_right_th,
  card_banner_en,
  card_banner_th,
  banner_assets,
  tasks,
  rewards,
  provisional_scoring_policy,
  provisional_scoring_state,
  provisional_scoring_projection_version,
  provisional_scoring_window_start_at,
  provisional_scoring_window_end_exclusive_at,
  provisional_scoring_window_end_exclusive_at_is_null,
  provisional_scoring_arrival_grace_end_at,
  provisional_scoring_frozen_at,
  provisional_scoring_frozen_at_is_null,
  provisional_scoring_economics_epoch,
  created_at,
  updated_at,
  extra
`);

export interface QuestPgRow extends Record<string, unknown> {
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
  title: string | null;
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
  banner_assets: Record<string, unknown> | null;
  tasks: Array<Record<string, unknown>> | null;
  rewards: Array<Record<string, unknown>> | null;
  provisional_scoring_policy: string | null;
  provisional_scoring_state: string | null;
  provisional_scoring_projection_version: number | null;
  provisional_scoring_window_start_at: Date | null;
  provisional_scoring_window_end_exclusive_at: Date | null;
  provisional_scoring_window_end_exclusive_at_is_null: boolean | null;
  provisional_scoring_arrival_grace_end_at: Date | null;
  provisional_scoring_frozen_at: Date | null;
  provisional_scoring_frozen_at_is_null: boolean | null;
  provisional_scoring_economics_epoch: number | null;
  created_at: Date | null;
  updated_at: Date | null;
  extra: Record<string, unknown> | null;
}

const KNOWN_QUEST_INPUT_KEYS = new Set([
  '_id',
  'id',
  'revision_of',
  'revision_number',
  'revision_source_campaign_revision',
  'revision_source_config_revision',
  'revision_reason',
  'revision_created_by',
  'revision_request_key',
  'revision_payload_hash',
  'publication_status',
  'published_at',
  'published_by',
  'publish_request_key',
  'publish_payload_hash',
  'blocked_decisions',
  'campaign_revision',
  'config_revision',
  'reward_model',
  'quest_type',
  'description_en',
  'description_th',
  'hidden_backup_offer_ids',
  'timezone',
  'audience',
  'reward_caps',
  'task_v2_state_frozen_at',
  'task_v2_state_frozen_revision',
  'task_v2_state_frozen_reason',
  'legacy_payout_reconciliation_status',
  'legacy_payout_reconciliation_version',
  'legacy_payout_reconciled_at',
  'legacy_payout_config_checksum',
  'legacy_payout_resolution_command_key',
  'legacy_payout_resolution_plan_checksum',
  'legacy_payout_resolution_started_at',
  'legacy_special_point_completed_at',
  'legacy_rank_payout_completed_at',
  'media_command_key',
  'media_attempt_token',
  'qa_marker',
  'name',
  'title',
  'start_date',
  'end_date',
  'status',
  'reward_status',
  'reward_distribution_mode',
  'reward_distribution_delay_days',
  'reward_distribution_scheduled_at',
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
  'banner_assets',
  'tasks',
  'rewards',
  'provisional_scoring',
  'createdAt',
  'updatedAt',
]);

const HEX24_RE = /^[0-9a-f]{24}$/;

export function toObjectIdHex(value: unknown): string {
  if (typeof value === 'string') return value;
  if (
    value !== null &&
    typeof value === 'object' &&
    '_bsontype' in value &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  ) {
    return (value as Types.ObjectId).toHexString();
  }
  return String(value ?? '');
}

export function toUtcIsoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value as string | number);
  if (Number.isNaN(parsed.getTime())) {
    throw new TypeError(`Invalid timestamp value: ${String(value)}`);
  }
  return parsed.toISOString();
}

function serializeTask(task: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(task)) {
    if (value === undefined) continue;
    if (key === 'offer' && value !== null && typeof value === 'object') {
      if (
        '_bsontype' in value &&
        (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
      ) {
        copy.offer = (value as Types.ObjectId).toHexString();
      } else if ('_id' in value) {
        copy.offer = toObjectIdHex((value as { _id: unknown })._id);
      } else {
        copy.offer = value;
      }
      continue;
    }
    copy[key] = value;
  }
  return copy;
}

function deserializeTask(
  task: Record<string, unknown>,
): Record<string, unknown> {
  const copy = { ...task };
  if (typeof copy.offer === 'string' && HEX24_RE.test(copy.offer)) {
    copy.offer = new Types.ObjectId(copy.offer);
  }
  return copy;
}

export function rowToQuest(row: QuestPgRow): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
  };

  if (row.revision_of !== null)
    doc.revision_of = new Types.ObjectId(row.revision_of);
  if (row.revision_number !== null) doc.revision_number = row.revision_number;
  if (row.revision_source_campaign_revision !== null) {
    doc.revision_source_campaign_revision =
      row.revision_source_campaign_revision;
  }
  if (row.revision_source_config_revision !== null) {
    doc.revision_source_config_revision = row.revision_source_config_revision;
  }
  if (row.revision_reason !== null) doc.revision_reason = row.revision_reason;
  if (row.revision_created_by !== null)
    doc.revision_created_by = row.revision_created_by;
  if (row.revision_request_key !== null)
    doc.revision_request_key = row.revision_request_key;
  if (row.revision_payload_hash !== null)
    doc.revision_payload_hash = row.revision_payload_hash;
  if (row.publication_status !== null)
    doc.publication_status = row.publication_status;
  if (row.published_at !== null) doc.published_at = row.published_at;
  if (row.published_by !== null) doc.published_by = row.published_by;
  if (row.publish_request_key !== null)
    doc.publish_request_key = row.publish_request_key;
  if (row.publish_payload_hash !== null)
    doc.publish_payload_hash = row.publish_payload_hash;
  if (row.blocked_decisions !== null)
    doc.blocked_decisions = row.blocked_decisions;
  if (row.campaign_revision !== null)
    doc.campaign_revision = row.campaign_revision;
  if (row.config_revision !== null) doc.config_revision = row.config_revision;
  if (row.reward_model !== null) doc.reward_model = row.reward_model;
  if (row.quest_type !== null) doc.quest_type = row.quest_type;
  if (row.description_en !== null) doc.description_en = row.description_en;
  if (row.description_th !== null) doc.description_th = row.description_th;
  if (row.hidden_backup_offer_ids !== null) {
    doc.hidden_backup_offer_ids = row.hidden_backup_offer_ids.map(String);
  }
  if (row.timezone !== null) doc.timezone = row.timezone;
  if (row.audience_kind !== null || row.audience_tier_ids !== null) {
    const audience: Record<string, unknown> = {};
    if (row.audience_kind !== null) audience.kind = row.audience_kind;
    if (row.audience_tier_ids !== null)
      audience.tier_ids = row.audience_tier_ids;
    doc.audience = audience;
  }
  if (
    row.reward_caps_max_awards_per_user !== null ||
    row.reward_caps_max_referrals_per_user !== null
  ) {
    const caps: Record<string, unknown> = {};
    if (row.reward_caps_max_awards_per_user !== null) {
      caps.max_awards_per_user = row.reward_caps_max_awards_per_user;
    }
    if (row.reward_caps_max_referrals_per_user !== null) {
      caps.max_referrals_per_user = row.reward_caps_max_referrals_per_user;
    }
    doc.reward_caps = caps;
  }
  if (row.task_v2_state_frozen_at !== null) {
    doc.task_v2_state_frozen_at = row.task_v2_state_frozen_at;
  }
  if (row.task_v2_state_frozen_revision !== null) {
    doc.task_v2_state_frozen_revision = row.task_v2_state_frozen_revision;
  }
  if (row.task_v2_state_frozen_reason !== null) {
    doc.task_v2_state_frozen_reason = row.task_v2_state_frozen_reason;
  }
  if (row.legacy_payout_reconciliation_status !== null) {
    doc.legacy_payout_reconciliation_status =
      row.legacy_payout_reconciliation_status;
  }
  if (row.legacy_payout_reconciliation_version !== null) {
    doc.legacy_payout_reconciliation_version =
      row.legacy_payout_reconciliation_version;
  }
  if (row.legacy_payout_reconciled_at !== null) {
    doc.legacy_payout_reconciled_at = row.legacy_payout_reconciled_at;
  }
  if (row.legacy_payout_config_checksum !== null) {
    doc.legacy_payout_config_checksum = row.legacy_payout_config_checksum;
  }
  if (row.legacy_payout_resolution_command_key !== null) {
    doc.legacy_payout_resolution_command_key =
      row.legacy_payout_resolution_command_key;
  }
  if (row.legacy_payout_resolution_plan_checksum !== null) {
    doc.legacy_payout_resolution_plan_checksum =
      row.legacy_payout_resolution_plan_checksum;
  }
  if (row.legacy_payout_resolution_started_at !== null) {
    doc.legacy_payout_resolution_started_at =
      row.legacy_payout_resolution_started_at;
  }
  if (row.legacy_special_point_completed_at !== null) {
    doc.legacy_special_point_completed_at =
      row.legacy_special_point_completed_at;
  } else if (row.legacy_special_point_completed_at_is_null === true) {
    doc.legacy_special_point_completed_at = null;
  }
  if (row.legacy_rank_payout_completed_at !== null) {
    doc.legacy_rank_payout_completed_at = row.legacy_rank_payout_completed_at;
  }
  if (row.media_command_key !== null)
    doc.media_command_key = row.media_command_key;
  if (row.media_attempt_token !== null)
    doc.media_attempt_token = row.media_attempt_token;
  if (row.qa_marker !== null) doc.qa_marker = row.qa_marker;
  if (row.name !== null) doc.name = row.name;
  if (row.title !== null) doc.title = row.title;
  if (row.start_date !== null) doc.start_date = row.start_date;
  if (row.end_date !== null) doc.end_date = row.end_date;
  if (row.status !== null) doc.status = row.status;
  if (row.reward_status !== null) doc.reward_status = row.reward_status;
  if (row.reward_distribution_mode !== null) {
    doc.reward_distribution_mode = row.reward_distribution_mode;
  }
  if (row.reward_distribution_delay_days !== null) {
    doc.reward_distribution_delay_days = row.reward_distribution_delay_days;
  }
  if (row.reward_distribution_scheduled_at !== null) {
    doc.reward_distribution_scheduled_at = row.reward_distribution_scheduled_at;
  }
  if (row.facebook_post !== null) doc.facebook_post = row.facebook_post;
  if (row.facebook_page !== null) doc.facebook_page = row.facebook_page;
  if (row.line !== null) doc.line = row.line;
  if (row.banner_en !== null) doc.banner_en = row.banner_en;
  if (row.banner_th !== null) doc.banner_th = row.banner_th;
  if (row.sub_banner_en !== null) doc.sub_banner_en = row.sub_banner_en;
  if (row.sub_banner_th !== null) doc.sub_banner_th = row.sub_banner_th;
  if (row.sub_banner_right_en !== null)
    doc.sub_banner_right_en = row.sub_banner_right_en;
  if (row.sub_banner_right_th !== null)
    doc.sub_banner_right_th = row.sub_banner_right_th;
  if (row.card_banner_en !== null) doc.card_banner_en = row.card_banner_en;
  if (row.card_banner_th !== null) doc.card_banner_th = row.card_banner_th;
  if (row.banner_assets !== null) doc.banner_assets = row.banner_assets;
  if (row.tasks !== null) doc.tasks = row.tasks.map(deserializeTask);
  if (row.rewards !== null) doc.rewards = row.rewards;

  if (
    row.provisional_scoring_policy !== null ||
    row.provisional_scoring_state !== null ||
    row.provisional_scoring_projection_version !== null ||
    row.provisional_scoring_window_start_at !== null ||
    row.provisional_scoring_window_end_exclusive_at !== null ||
    row.provisional_scoring_window_end_exclusive_at_is_null === true ||
    row.provisional_scoring_arrival_grace_end_at !== null ||
    row.provisional_scoring_frozen_at !== null ||
    row.provisional_scoring_frozen_at_is_null === true ||
    row.provisional_scoring_economics_epoch !== null
  ) {
    const scoring: Record<string, unknown> = {};
    if (row.provisional_scoring_policy !== null) {
      scoring.policy = row.provisional_scoring_policy;
    }
    if (row.provisional_scoring_state !== null) {
      scoring.state = row.provisional_scoring_state;
    }
    if (row.provisional_scoring_projection_version !== null) {
      scoring.projection_version = row.provisional_scoring_projection_version;
    }
    if (row.provisional_scoring_window_start_at !== null) {
      scoring.window_start_at = row.provisional_scoring_window_start_at;
    }
    if (row.provisional_scoring_window_end_exclusive_at !== null) {
      scoring.window_end_exclusive_at =
        row.provisional_scoring_window_end_exclusive_at;
    } else if (
      row.provisional_scoring_window_end_exclusive_at_is_null === true
    ) {
      scoring.window_end_exclusive_at = null;
    }
    if (row.provisional_scoring_arrival_grace_end_at !== null) {
      scoring.arrival_grace_end_at =
        row.provisional_scoring_arrival_grace_end_at;
    }
    if (row.provisional_scoring_frozen_at !== null) {
      scoring.frozen_at = row.provisional_scoring_frozen_at;
    } else if (row.provisional_scoring_frozen_at_is_null === true) {
      scoring.frozen_at = null;
    }
    if (row.provisional_scoring_economics_epoch !== null) {
      scoring.economics_epoch = row.provisional_scoring_economics_epoch;
    }
    doc.provisional_scoring = scoring;
  }

  if (row.created_at !== null) doc.createdAt = row.created_at;
  if (row.updated_at !== null) doc.updatedAt = row.updated_at;
  if (row.extra !== null) {
    for (const [key, value] of Object.entries(row.extra)) {
      if (!(key in doc)) doc[key] = value;
    }
  }

  return doc;
}

export async function insertQuestRow(
  db: PgQueryExecutor,
  questsTable: PgRawSql,
  input: Record<string, unknown>,
  options: { onConflictIdDoNothing?: boolean; timestampsIfAbsent?: Date } = {},
): Promise<QuestPgRow | null> {
  const id = input._id
    ? toObjectIdHex(input._id)
    : new Types.ObjectId().toHexString();
  const audience =
    (input.audience as Record<string, unknown> | undefined) ?? undefined;
  const rewardCaps =
    (input.reward_caps as Record<string, unknown> | undefined) ?? undefined;
  const scoring =
    (input.provisional_scoring as Record<string, unknown> | undefined) ??
    undefined;

  const extraEntries = Object.entries(input).filter(
    ([key, value]) => !KNOWN_QUEST_INPUT_KEYS.has(key) && value !== undefined,
  );
  if (
    'task_v2_state_frozen_at' in input &&
    input.task_v2_state_frozen_at === null
  ) {
    extraEntries.push(['task_v2_state_frozen_at', null]);
  }
  const extra =
    extraEntries.length > 0 ? Object.fromEntries(extraEntries) : null;

  const specialPointRaw = input.legacy_special_point_completed_at;
  const specialPointAt =
    specialPointRaw === null || specialPointRaw === undefined
      ? null
      : toUtcIsoOrNull(specialPointRaw);
  const specialPointIsNull = specialPointRaw === null ? true : null;

  const windowEndRaw = scoring?.window_end_exclusive_at;
  const windowEndAt =
    windowEndRaw === null || windowEndRaw === undefined
      ? null
      : toUtcIsoOrNull(windowEndRaw);
  const windowEndIsNull = windowEndRaw === null ? true : null;

  const frozenRaw = scoring?.frozen_at;
  const frozenAt =
    frozenRaw === null || frozenRaw === undefined
      ? null
      : toUtcIsoOrNull(frozenRaw);
  const frozenIsNull = frozenRaw === null ? true : null;

  const createdAtIso =
    toUtcIsoOrNull(input.createdAt) ??
    options.timestampsIfAbsent?.toISOString() ??
    null;
  const updatedAtIso =
    toUtcIsoOrNull(input.updatedAt) ??
    options.timestampsIfAbsent?.toISOString() ??
    null;

  const serializedTasks = Array.isArray(input.tasks)
    ? JSON.stringify(
        input.tasks.map((task) =>
          serializeTask(task as Record<string, unknown>),
        ),
      )
    : null;
  const serializedRewards = Array.isArray(input.rewards)
    ? JSON.stringify(input.rewards)
    : null;
  const serializedBannerAssets =
    input.banner_assets !== null &&
    input.banner_assets !== undefined &&
    typeof input.banner_assets === 'object'
      ? JSON.stringify(input.banner_assets)
      : null;

  const hiddenBackupIds = Array.isArray(input.hidden_backup_offer_ids)
    ? input.hidden_backup_offer_ids.map((item) =>
        item instanceof Types.ObjectId
          ? item.toHexString().toLowerCase()
          : String(item),
      )
    : null;

  const conflictClause = options.onConflictIdDoNothing
    ? pgRaw('ON CONFLICT (id) DO NOTHING')
    : pgRaw('');

  return db.queryOne<QuestPgRow>(pgSql`
    INSERT INTO ${questsTable} (
      id,
      revision_of,
      revision_number,
      revision_source_campaign_revision,
      revision_source_config_revision,
      revision_reason,
      revision_created_by,
      revision_request_key,
      revision_payload_hash,
      publication_status,
      published_at,
      published_by,
      publish_request_key,
      publish_payload_hash,
      blocked_decisions,
      campaign_revision,
      config_revision,
      reward_model,
      quest_type,
      description_en,
      description_th,
      hidden_backup_offer_ids,
      timezone,
      audience_kind,
      audience_tier_ids,
      reward_caps_max_awards_per_user,
      reward_caps_max_referrals_per_user,
      task_v2_state_frozen_at,
      task_v2_state_frozen_revision,
      task_v2_state_frozen_reason,
      legacy_payout_reconciliation_status,
      legacy_payout_reconciliation_version,
      legacy_payout_reconciled_at,
      legacy_payout_config_checksum,
      legacy_payout_resolution_command_key,
      legacy_payout_resolution_plan_checksum,
      legacy_payout_resolution_started_at,
      legacy_special_point_completed_at,
      legacy_special_point_completed_at_is_null,
      legacy_rank_payout_completed_at,
      media_command_key,
      media_attempt_token,
      qa_marker,
      name,
      title,
      start_date,
      end_date,
      status,
      reward_status,
      reward_distribution_mode,
      reward_distribution_delay_days,
      reward_distribution_scheduled_at,
      facebook_post,
      facebook_page,
      line,
      banner_en,
      banner_th,
      sub_banner_en,
      sub_banner_th,
      sub_banner_right_en,
      sub_banner_right_th,
      card_banner_en,
      card_banner_th,
      banner_assets,
      tasks,
      rewards,
      provisional_scoring_policy,
      provisional_scoring_state,
      provisional_scoring_projection_version,
      provisional_scoring_window_start_at,
      provisional_scoring_window_end_exclusive_at,
      provisional_scoring_window_end_exclusive_at_is_null,
      provisional_scoring_arrival_grace_end_at,
      provisional_scoring_frozen_at,
      provisional_scoring_frozen_at_is_null,
      provisional_scoring_economics_epoch,
      created_at,
      updated_at,
      extra
    ) VALUES (
      ${id},
      ${input.revision_of !== undefined && input.revision_of !== null ? toObjectIdHex(input.revision_of) : null},
      ${(input.revision_number as number | null | undefined) ?? null},
      ${(input.revision_source_campaign_revision as number | null | undefined) ?? null},
      ${(input.revision_source_config_revision as number | null | undefined) ?? null},
      ${(input.revision_reason as string | null | undefined) ?? null},
      ${(input.revision_created_by as string | null | undefined) ?? null},
      ${(input.revision_request_key as string | null | undefined) ?? null},
      ${(input.revision_payload_hash as string | null | undefined) ?? null},
      ${(input.publication_status as string | null | undefined) ?? null},
      ${toUtcIsoOrNull(input.published_at)}::timestamptz,
      ${(input.published_by as string | null | undefined) ?? null},
      ${(input.publish_request_key as string | null | undefined) ?? null},
      ${(input.publish_payload_hash as string | null | undefined) ?? null},
      ${(input.blocked_decisions as string[] | null | undefined) ?? null}::text[],
      ${(input.campaign_revision as number | null | undefined) ?? null},
      ${(input.config_revision as number | null | undefined) ?? null},
      ${(input.reward_model as string | null | undefined) ?? null},
      ${(input.quest_type as string | null | undefined) ?? null},
      ${(input.description_en as string | null | undefined) ?? null},
      ${(input.description_th as string | null | undefined) ?? null},
      ${hiddenBackupIds}::text[],
      ${(input.timezone as string | null | undefined) ?? null},
      ${(audience?.kind as string | null | undefined) ?? null},
      ${(audience?.tier_ids as string[] | null | undefined) ?? null}::text[],
      ${(rewardCaps?.max_awards_per_user as number | null | undefined) ?? null},
      ${(rewardCaps?.max_referrals_per_user as number | null | undefined) ?? null},
      ${toUtcIsoOrNull(input.task_v2_state_frozen_at)}::timestamptz,
      ${(input.task_v2_state_frozen_revision as number | null | undefined) ?? null},
      ${(input.task_v2_state_frozen_reason as string | null | undefined) ?? null},
      ${(input.legacy_payout_reconciliation_status as string | null | undefined) ?? null},
      ${(input.legacy_payout_reconciliation_version as number | null | undefined) ?? null},
      ${toUtcIsoOrNull(input.legacy_payout_reconciled_at)}::timestamptz,
      ${(input.legacy_payout_config_checksum as string | null | undefined) ?? null},
      ${(input.legacy_payout_resolution_command_key as string | null | undefined) ?? null},
      ${(input.legacy_payout_resolution_plan_checksum as string | null | undefined) ?? null},
      ${toUtcIsoOrNull(input.legacy_payout_resolution_started_at)}::timestamptz,
      ${specialPointAt}::timestamptz,
      ${specialPointIsNull},
      ${toUtcIsoOrNull(input.legacy_rank_payout_completed_at)}::timestamptz,
      ${(input.media_command_key as string | null | undefined) ?? null},
      ${(input.media_attempt_token as string | null | undefined) ?? null},
      ${(input.qa_marker as string | null | undefined) ?? null},
      ${(input.name as string | null | undefined) ?? null},
      ${(input.title as string | null | undefined) ?? null},
      ${toUtcIsoOrNull(input.start_date)}::timestamptz,
      ${toUtcIsoOrNull(input.end_date)}::timestamptz,
      ${(input.status as string | null | undefined) ?? null},
      ${(input.reward_status as boolean | null | undefined) ?? null},
      ${(input.reward_distribution_mode as string | null | undefined) ?? null},
      ${(input.reward_distribution_delay_days as number | null | undefined) ?? null},
      ${toUtcIsoOrNull(input.reward_distribution_scheduled_at)}::timestamptz,
      ${(input.facebook_post as string | null | undefined) ?? null},
      ${(input.facebook_page as string | null | undefined) ?? null},
      ${(input.line as string | null | undefined) ?? null},
      ${(input.banner_en as string | null | undefined) ?? null},
      ${(input.banner_th as string | null | undefined) ?? null},
      ${(input.sub_banner_en as string | null | undefined) ?? null},
      ${(input.sub_banner_th as string | null | undefined) ?? null},
      ${(input.sub_banner_right_en as string | null | undefined) ?? null},
      ${(input.sub_banner_right_th as string | null | undefined) ?? null},
      ${(input.card_banner_en as string | null | undefined) ?? null},
      ${(input.card_banner_th as string | null | undefined) ?? null},
      ${serializedBannerAssets}::jsonb,
      ${serializedTasks}::jsonb,
      ${serializedRewards}::jsonb,
      ${(scoring?.policy as string | null | undefined) ?? null},
      ${(scoring?.state as string | null | undefined) ?? null},
      ${(scoring?.projection_version as number | null | undefined) ?? null},
      ${toUtcIsoOrNull(scoring?.window_start_at)}::timestamptz,
      ${windowEndAt}::timestamptz,
      ${windowEndIsNull},
      ${toUtcIsoOrNull(scoring?.arrival_grace_end_at)}::timestamptz,
      ${frozenAt}::timestamptz,
      ${frozenIsNull},
      ${(scoring?.economics_epoch as number | null | undefined) ?? null},
      ${createdAtIso}::timestamptz,
      ${updatedAtIso}::timestamptz,
      ${extra ? JSON.stringify(extra) : null}::jsonb
    )
    ${conflictClause}
    RETURNING ${QUEST_SELECT_COLUMNS}
  `);
}

interface OfferCountryRow extends Record<string, unknown> {
  id: string;
  countries_iso: unknown;
  countries: string | null;
}

export async function populateTaskOfferCountries(
  db: PgQueryExecutor,
  offersTable: PgRawSql,
  quest: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const tasks = quest.tasks;
  if (!Array.isArray(tasks) || tasks.length === 0) return quest;

  const offerIds = new Set<string>();
  for (const task of tasks) {
    if (
      task &&
      typeof task === 'object' &&
      'offer' in task &&
      task.offer != null
    ) {
      const hex = toObjectIdHex((task as { offer: unknown }).offer);
      if (HEX24_RE.test(hex)) offerIds.add(hex);
    }
  }
  if (offerIds.size === 0) return quest;

  const offerRows = await db.query<OfferCountryRow>(pgSql`
    SELECT id, countries_iso, countries
    FROM ${offersTable}
    WHERE id = ANY(${[...offerIds]}::text[])
  `);
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of offerRows) {
    const projected: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
    };
    if (row.countries_iso !== null) projected.countries_iso = row.countries_iso;
    if (row.countries !== null) projected.countries = row.countries;
    byId.set(row.id, projected);
  }

  return {
    ...quest,
    tasks: tasks.map((task) => {
      if (
        !task ||
        typeof task !== 'object' ||
        !('offer' in task) ||
        task.offer == null
      ) {
        return task;
      }
      const hex = toObjectIdHex((task as { offer: unknown }).offer);
      const populated = byId.get(hex);
      return populated
        ? { ...(task as Record<string, unknown>), offer: populated }
        : task;
    }),
  };
}
