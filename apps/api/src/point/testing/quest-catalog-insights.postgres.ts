import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  isPgUniqueViolation,
  pgSql,
  pgTable,
  toPgExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  insertQuestRow,
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  toObjectIdHex,
  toUtcIsoOrNull,
  type QuestPgRow,
} from '../quest-postgres.mapper';
import type { CatalogSeed } from '../quest-task-catalog.port.contract';

interface StoredActivityPgRow extends Record<string, unknown> {
  id: string;
  quest_id: string;
  task_key: string;
  event_type: string;
  actor_key: string;
  actor_kind: string;
  day_bucket: string;
  dedupe_key: string;
  occurrences: number;
  last_occurred_at: Date;
  task_type: string | null;
  occurred_at: Date;
  created_at: Date | null;
  updated_at: Date | null;
}

export function expectPgBrokenError(error: unknown): void {
  expect(error).toBeInstanceOf(Error);
  expect(typeof (error as { code?: unknown }).code).toBe('string');
}

export function expectPgDuplicateError(error: unknown): void {
  expect(isPgUniqueViolation(error)).toBe(true);
}

export async function createBrokenCatalogViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".quests AS
    SELECT
      (1 / 0)::text AS id,
      (1 / 0)::text AS revision_of,
      0::int AS revision_number,
      0::int AS revision_source_campaign_revision,
      0::int AS revision_source_config_revision,
      (1 / 0)::text AS revision_reason,
      (1 / 0)::text AS revision_created_by,
      (1 / 0)::text AS revision_request_key,
      (1 / 0)::text AS revision_payload_hash,
      (1 / 0)::text AS publication_status,
      now() AS published_at,
      (1 / 0)::text AS published_by,
      (1 / 0)::text AS publish_request_key,
      (1 / 0)::text AS publish_payload_hash,
      ARRAY[]::text[] AS blocked_decisions,
      0::int AS campaign_revision,
      0::int AS config_revision,
      (1 / 0)::text AS reward_model,
      (1 / 0)::text AS quest_type,
      (1 / 0)::text AS description_en,
      (1 / 0)::text AS description_th,
      ARRAY[]::text[] AS hidden_backup_offer_ids,
      (1 / 0)::text AS timezone,
      (1 / 0)::text AS audience_kind,
      ARRAY[]::text[] AS audience_tier_ids,
      0::int AS reward_caps_max_awards_per_user,
      0::int AS reward_caps_max_referrals_per_user,
      now() AS task_v2_state_frozen_at,
      0::int AS task_v2_state_frozen_revision,
      (1 / 0)::text AS task_v2_state_frozen_reason,
      (1 / 0)::text AS legacy_payout_reconciliation_status,
      0::int AS legacy_payout_reconciliation_version,
      now() AS legacy_payout_reconciled_at,
      (1 / 0)::text AS legacy_payout_config_checksum,
      (1 / 0)::text AS legacy_payout_resolution_command_key,
      (1 / 0)::text AS legacy_payout_resolution_plan_checksum,
      now() AS legacy_payout_resolution_started_at,
      now() AS legacy_special_point_completed_at,
      false AS legacy_special_point_completed_at_is_null,
      now() AS legacy_rank_payout_completed_at,
      (1 / 0)::text AS media_command_key,
      (1 / 0)::text AS media_attempt_token,
      (1 / 0)::text AS qa_marker,
      (1 / 0)::text AS name,
      (1 / 0)::text AS title,
      now() AS start_date,
      now() AS end_date,
      (1 / 0)::text AS status,
      false AS reward_status,
      (1 / 0)::text AS reward_distribution_mode,
      0::int AS reward_distribution_delay_days,
      now() AS reward_distribution_scheduled_at,
      (1 / 0)::text AS facebook_post,
      (1 / 0)::text AS facebook_page,
      (1 / 0)::text AS line,
      (1 / 0)::text AS banner_en,
      (1 / 0)::text AS banner_th,
      (1 / 0)::text AS sub_banner_en,
      (1 / 0)::text AS sub_banner_th,
      (1 / 0)::text AS sub_banner_right_en,
      (1 / 0)::text AS sub_banner_right_th,
      (1 / 0)::text AS card_banner_en,
      (1 / 0)::text AS card_banner_th,
      '{}'::jsonb AS banner_assets,
      '[]'::jsonb AS tasks,
      '[]'::jsonb AS rewards,
      (1 / 0)::text AS provisional_scoring_policy,
      (1 / 0)::text AS provisional_scoring_state,
      0::int AS provisional_scoring_projection_version,
      now() AS provisional_scoring_window_start_at,
      now() AS provisional_scoring_window_end_exclusive_at,
      false AS provisional_scoring_window_end_exclusive_at_is_null,
      now() AS provisional_scoring_arrival_grace_end_at,
      now() AS provisional_scoring_frozen_at,
      false AS provisional_scoring_frozen_at_is_null,
      0::int AS provisional_scoring_economics_epoch,
      now() AS created_at,
      now() AS updated_at,
      '{}'::jsonb AS extra
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".offers AS
    SELECT
      (1 / 0)::text AS id,
      0::bigint AS offer_id,
      0::bigint AS merchant_id,
      (1 / 0)::text AS offer_name,
      (1 / 0)::text AS offer_name_display,
      (1 / 0)::text AS logo,
      (1 / 0)::text AS logo_circle,
      (1 / 0)::text AS logo_mobile,
      (1 / 0)::text AS logo_desktop,
      (1 / 0)::text AS banner,
      (1 / 0)::text AS banner_mobile,
      false AS disabled,
      (1 / 0)::text AS status,
      0::numeric AS extra_point,
      (1 / 0)::text AS brand_id,
      true AS cashback_allowed,
      '[]'::jsonb AS countries_iso,
      (1 / 0)::text AS countries
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".brands AS
    SELECT
      (1 / 0)::text AS id,
      (1 / 0)::text AS brand_name,
      false AS disabled
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_task_activities AS
    SELECT
      (1 / 0)::text AS id,
      (1 / 0)::text AS quest_id,
      (1 / 0)::text AS task_key,
      (1 / 0)::text AS event_type,
      (1 / 0)::text AS actor_key,
      (1 / 0)::text AS actor_kind,
      (1 / 0)::text AS day_bucket,
      (1 / 0)::text AS dedupe_key,
      1::int AS occurrences,
      now() AS last_occurred_at,
      (1 / 0)::text AS task_type,
      now() AS occurred_at,
      now() AS created_at,
      now() AS updated_at
    WHERE (1 / 0) = 0;
  `);
}

export async function resetCatalogTables(
  pool: Pool,
  schema: string,
): Promise<void> {
  const db = toPgExecutor(pool);
  await db.execute(
    pgSql`TRUNCATE TABLE ${pgTable('quest_task_activities', schema)}, ${pgTable('quests', schema)}, ${pgTable('offers', schema)}, ${pgTable('brands', schema)}`,
  );
}

export async function seedCatalog(
  pool: Pool,
  schema: string,
  rows: CatalogSeed,
): Promise<void> {
  const db = toPgExecutor(pool);
  const questsTable = pgTable('quests', schema);
  const offersTable = pgTable('offers', schema);
  const brandsTable = pgTable('brands', schema);

  for (const quest of rows.quests ?? []) {
    await insertQuestRow(db, questsTable, quest);
  }

  for (const offer of rows.offers ?? []) {
    const id = offer._id
      ? toObjectIdHex(offer._id)
      : new Types.ObjectId().toHexString();
    await db.execute(pgSql`
      INSERT INTO ${offersTable} (
        id,
        offer_id,
        merchant_id,
        offer_name,
        offer_name_display,
        logo,
        logo_circle,
        logo_mobile,
        logo_desktop,
        banner,
        banner_mobile,
        disabled,
        status,
        extra_point,
        brand_id,
        cashback_allowed,
        countries_iso,
        countries,
        source
      ) VALUES (
        ${id},
        ${offer.offer_id != null ? String(offer.offer_id) : null}::bigint,
        ${offer.merchant_id != null ? String(offer.merchant_id) : null}::bigint,
        ${(offer.offer_name as string | null | undefined) ?? null},
        ${(offer.offer_name_display as string | null | undefined) ?? null},
        ${(offer.logo as string | null | undefined) ?? null},
        ${(offer.logo_circle as string | null | undefined) ?? null},
        ${(offer.logo_mobile as string | null | undefined) ?? null},
        ${(offer.logo_desktop as string | null | undefined) ?? null},
        ${(offer.banner as string | null | undefined) ?? null},
        ${(offer.banner_mobile as string | null | undefined) ?? null},
        ${(offer.disabled as boolean | null | undefined) ?? null},
        ${(offer.status as string | null | undefined) ?? null},
        ${offer.extra_point != null ? String(offer.extra_point) : null}::numeric,
        ${offer.brand_id != null ? toObjectIdHex(offer.brand_id) : null},
        ${(offer.cashback_allowed as boolean | null | undefined) ?? null},
        ${offer.countries_iso !== undefined && offer.countries_iso !== null ? JSON.stringify(offer.countries_iso) : null}::jsonb,
        ${(offer.countries as string | null | undefined) ?? null},
        ${(offer.source as string | null | undefined) ?? (offer.offer_id == null ? `seed:${id}` : null)}
      )
    `);
  }

  for (const brand of rows.brands ?? []) {
    const id = brand._id
      ? toObjectIdHex(brand._id)
      : new Types.ObjectId().toHexString();
    await db.execute(pgSql`
      INSERT INTO ${brandsTable} (
        id,
        brand_name,
        disabled
      ) VALUES (
        ${id},
        ${(brand.brand_name as string | null | undefined) ?? null},
        ${(brand.disabled as boolean | null | undefined) ?? null}
      )
    `);
  }
}

export async function storedQuests(
  pool: Pool,
  schema: string,
): Promise<Record<string, unknown>[]> {
  const db = toPgExecutor(pool);
  const rows = await db.query<QuestPgRow>(pgSql`
    SELECT ${QUEST_SELECT_COLUMNS}
    FROM ${pgTable('quests', schema)}
    ORDER BY id ASC
  `);
  return rows.map(rowToQuest);
}

export async function storedActivityEvents(
  pool: Pool,
  schema: string,
): Promise<Record<string, unknown>[]> {
  const db = toPgExecutor(pool);
  const rows = await db.query<StoredActivityPgRow>(pgSql`
    SELECT
      id,
      quest_id,
      task_key,
      event_type,
      actor_key,
      actor_kind,
      day_bucket,
      dedupe_key,
      occurrences,
      last_occurred_at,
      task_type,
      occurred_at,
      created_at,
      updated_at
    FROM ${pgTable('quest_task_activities', schema)}
    ORDER BY id ASC
  `);
  return rows.map((row) => {
    const out: Record<string, unknown> = {
      _id: new Types.ObjectId(row.id),
      quest_id: new Types.ObjectId(row.quest_id),
      task_key: row.task_key,
      event_type: row.event_type,
      actor_key: row.actor_key,
      actor_kind: row.actor_kind,
      day_bucket: row.day_bucket,
      dedupe_key: row.dedupe_key,
      occurrences: row.occurrences,
      last_occurred_at: row.last_occurred_at,
      occurred_at: row.occurred_at,
    };
    if (row.task_type !== null) out.task_type = row.task_type;
    if (row.created_at !== null) out.createdAt = row.created_at;
    if (row.updated_at !== null) out.updatedAt = row.updated_at;
    return out;
  });
}

export async function seedActivities(
  pool: Pool,
  schema: string,
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  const db = toPgExecutor(pool);
  const table = pgTable('quest_task_activities', schema);
  for (const row of rows) {
    const id = row._id
      ? toObjectIdHex(row._id)
      : new Types.ObjectId().toHexString();
    const occurredAt =
      toUtcIsoOrNull(row.occurred_at) ?? new Date().toISOString();
    const lastOccurredAt = toUtcIsoOrNull(row.last_occurred_at) ?? occurredAt;
    await db.execute(pgSql`
      INSERT INTO ${table} (
        id,
        quest_id,
        task_key,
        event_type,
        actor_key,
        actor_kind,
        day_bucket,
        dedupe_key,
        occurrences,
        last_occurred_at,
        task_type,
        occurred_at
      ) VALUES (
        ${id},
        ${toObjectIdHex(row.quest_id)},
        ${String(row.task_key)},
        ${String(row.event_type)},
        ${String(row.actor_key)},
        ${String(row.actor_kind)},
        ${String(row.day_bucket)},
        ${String(row.dedupe_key)},
        ${Number(row.occurrences ?? 1)},
        ${lastOccurredAt}::timestamptz,
        ${(row.task_type as string | null | undefined) ?? null},
        ${occurredAt}::timestamptz
      )
    `);
  }
}
