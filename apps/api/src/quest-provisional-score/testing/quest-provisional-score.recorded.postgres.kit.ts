import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  applyMigrationFile,
  MIGRATIONS_DIR,
} from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import type { EffectSource } from 'src/test-support/recorded-response';

export interface QuestScorePgContext {
  pg: TestPostgres;
  pool: Pool;
  db: PgQueryExecutor;
  schema: string;
  tx: DirectPgTransactionAdapter;
  close: () => Promise<void>;
}

export async function startQuestScorePg(
  schemaPrefix: string,
): Promise<QuestScorePgContext> {
  const pg = await startTestPostgres();
  const pool = pg.newPool();
  const label = schemaPrefix.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const schema = await pg.createSchema(label);
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of files) {
    await applyMigrationFile(pool, file, schema);
  }
  const db = toPgExecutor(pool);
  const tx = new DirectPgTransactionAdapter(pool);
  return {
    pg,
    pool,
    db,
    schema,
    tx,
    close: async () => {
      await pg.stop();
    },
  };
}

const ALL_QUEST_SCORE_TABLES = [
  'quest_conversion_score_events',
  'quest_conversion_score_states',
  'quest_user_score_projections',
  'quest_provisional_score_jobs',
  'quest_provisional_score_leases',
  'user_mycashback_links',
  'user_mycashbacks',
  'withdraws',
  'points',
  'conversions',
  'offers',
  'quests',
  'users',
] as const;

export async function clearQuestScorePgTables(
  ctx: QuestScorePgContext,
): Promise<void> {
  for (const table of ALL_QUEST_SCORE_TABLES) {
    const tbl = pgTable(table, ctx.schema);
    await ctx.db.execute(pgSql`TRUNCATE ${tbl} CASCADE`);
  }
}

export function hexOf(value: unknown): string | null {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  return null;
}

function isoOf(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value.length > 0) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

export async function insertQuestRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const quests = pgTable('quests', ctx.schema);
  const scoring =
    row.provisional_scoring && typeof row.provisional_scoring === 'object'
      ? (row.provisional_scoring as Record<string, unknown>)
      : null;
  const windowEndIsNull =
    scoring !== null &&
    Object.prototype.hasOwnProperty.call(scoring, 'window_end_exclusive_at') &&
    scoring.window_end_exclusive_at === null
      ? true
      : null;
  const hasEndDate = Object.prototype.hasOwnProperty.call(row, 'end_date');
  const hasStartDate = Object.prototype.hasOwnProperty.call(row, 'start_date');
  await ctx.db.execute(pgSql`
    INSERT INTO ${quests} (
      id,
      name,
      start_date,
      end_date,
      publication_status,
      reward_model,
      provisional_scoring_policy,
      provisional_scoring_state,
      provisional_scoring_projection_version,
      provisional_scoring_window_start_at,
      provisional_scoring_window_end_exclusive_at,
      provisional_scoring_window_end_exclusive_at_is_null,
      provisional_scoring_arrival_grace_end_at,
      provisional_scoring_frozen_at,
      provisional_scoring_economics_epoch,
      tasks,
      rewards,
      hidden_backup_offer_ids,
      created_at,
      updated_at
    ) VALUES (
      ${hexOf(row._id)},
      ${typeof row.name === 'string' ? row.name : typeof row.title === 'string' ? row.title : null},
      ${hasStartDate ? isoOf(row.start_date) : null}::timestamptz,
      ${hasEndDate ? isoOf(row.end_date) : null}::timestamptz,
      ${typeof row.publication_status === 'string' ? row.publication_status : null},
      ${typeof row.reward_model === 'string' ? row.reward_model : null},
      ${typeof scoring?.policy === 'string' ? scoring.policy : null},
      ${typeof scoring?.state === 'string' ? scoring.state : null},
      ${typeof scoring?.projection_version === 'number' ? scoring.projection_version : null}::int,
      ${isoOf(scoring?.window_start_at)}::timestamptz,
      ${isoOf(scoring?.window_end_exclusive_at)}::timestamptz,
      ${windowEndIsNull},
      ${isoOf(scoring?.arrival_grace_end_at)}::timestamptz,
      ${isoOf(scoring?.frozen_at)}::timestamptz,
      ${typeof scoring?.economics_epoch === 'number' ? scoring.economics_epoch : null}::int,
      ${Array.isArray(row.tasks) ? JSON.stringify(row.tasks) : null}::jsonb,
      ${Array.isArray(row.rewards) ? JSON.stringify(row.rewards) : null}::jsonb,
      ${Array.isArray(row.hidden_backup_offer_ids) ? row.hidden_backup_offer_ids.map(String) : null}::text[],
      ${isoOf(row.createdAt)}::timestamptz,
      ${isoOf(row.updatedAt)}::timestamptz
    )
  `);
}

export async function insertUserRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const users = pgTable('users', ctx.schema);
  const id = hexOf(row._id)!;
  const disabled =
    typeof row.disabled === 'boolean'
      ? row.disabled
      : row.account_status === 'disabled'
        ? true
        : null;
  await ctx.db.execute(pgSql`
    INSERT INTO ${users} (
      id,
      id_firebase,
      username,
      email,
      disabled,
      merged_into_user_id,
      created_at,
      updated_at
    ) VALUES (
      ${id},
      ${typeof row.id_firebase === 'string' ? row.id_firebase : `fb-${id}`},
      ${typeof row.username === 'string' ? row.username : null},
      ${typeof row.email === 'string' ? row.email : null},
      ${disabled},
      ${hexOf(row.merged_into_user_id)},
      ${isoOf(row.createdAt)}::timestamptz,
      ${isoOf(row.updatedAt)}::timestamptz
    )
  `);
}

let offerSeq = 10_000;

export async function insertOfferRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const offers = pgTable('offers', ctx.schema);
  offerSeq += 1;
  await ctx.db.execute(pgSql`
    INSERT INTO ${offers} (
      id,
      offer_id,
      source,
      offer_name,
      merchant_id,
      extra_point,
      disabled,
      status,
      categories,
      created_at,
      updated_at
    ) VALUES (
      ${hexOf(row._id)},
      ${row.offer_id !== undefined ? String(row.offer_id) : String(offerSeq)}::bigint,
      ${typeof row.source === 'string' ? row.source : 'involve'},
      ${typeof row.offer_name === 'string' ? row.offer_name : 'Offer'},
      ${row.merchant_id !== undefined ? String(row.merchant_id) : null}::bigint,
      ${row.extra_point !== undefined && row.extra_point !== null ? String(row.extra_point) : null}::numeric,
      ${typeof row.disabled === 'boolean' ? row.disabled : null}::boolean,
      ${typeof row.status === 'string' ? row.status : null},
      ${Array.isArray(row.categories) ? JSON.stringify(row.categories) : '[]'}::jsonb,
      ${isoOf(row.createdAt)}::timestamptz,
      ${isoOf(row.updatedAt)}::timestamptz
    )
  `);
}

const CONVERSION_ABSENT_DEFAULTS = [
  'offer_id',
  'offer_name',
  'merchant_id',
  'datetime_conversion',
  'currency',
  'sale_amount',
  'payout',
] as const;

let conversionAbsentSeq = 1;

export async function insertConversionRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const conversions = pgTable('conversions', ctx.schema);
  const seq = conversionAbsentSeq++;
  const absentKeys: string[] = [];
  const nullKeys: string[] = [];
  for (const k of CONVERSION_ABSENT_DEFAULTS) {
    if (!Object.prototype.hasOwnProperty.call(row, k)) {
      absentKeys.push(k);
    }
  }
  if (!Object.prototype.hasOwnProperty.call(row, 'updatedAt')) {
    absentKeys.push('updatedAt');
  } else if (row.updatedAt === null) {
    nullKeys.push('updatedAt');
  }
  if (!Object.prototype.hasOwnProperty.call(row, 'createdAt')) {
    absentKeys.push('createdAt');
  } else if (row.createdAt === null) {
    nullKeys.push('createdAt');
  }
  if (!Object.prototype.hasOwnProperty.call(row, 'conversion_status')) {
    absentKeys.push('conversion_status');
  }
  if (!Object.prototype.hasOwnProperty.call(row, 'offer_id')) {
    absentKeys.push('offer_id');
  }
  if (!Object.prototype.hasOwnProperty.call(row, 'offer_name')) {
    absentKeys.push('offer_name');
  }
  const hasDatetimeConversion = Object.prototype.hasOwnProperty.call(
    row,
    'datetime_conversion',
  );
  if (hasDatetimeConversion && row.datetime_conversion === undefined) {
    absentKeys.push('datetime_conversion');
  } else if (hasDatetimeConversion && row.datetime_conversion === null) {
    nullKeys.push('datetime_conversion');
  }

  const hasConvId = Object.prototype.hasOwnProperty.call(row, 'conversion_id');
  let convIdNum: number;
  let convIdKind: string;
  if (!hasConvId) {
    convIdNum = -seq;
    convIdKind = 'absent';
    absentKeys.push('conversion_id');
  } else if (row.conversion_id === null) {
    convIdNum = -seq;
    convIdKind = 'null';
    nullKeys.push('conversion_id');
  } else {
    convIdNum = Number(row.conversion_id);
    convIdKind = 'number';
  }
  if (
    Object.prototype.hasOwnProperty.call(row, 'source') &&
    row.source === null
  ) {
    nullKeys.push('source');
  }
  if (
    Object.prototype.hasOwnProperty.call(row, 'user_id') &&
    row.user_id === null
  ) {
    nullKeys.push('user_id');
  }

  const userHex = hexOf(row.user_id);
  const hasConversionStatus = typeof row.conversion_status === 'string';
  await ctx.db.execute(pgSql`
    INSERT INTO ${conversions} (
      id,
      conversion_id,
      conversion_id_kind,
      provider_conversion_id,
      provider_account,
      offer_id,
      offer_name,
      merchant_id,
      source,
      user_id,
      user_id_kind,
      conversion_status,
      datetime_conversion,
      currency,
      sale_amount,
      payout,
      flagged,
      flag_reason,
      quest_synthetic_reward,
      lifecycle_transition_version,
      updated_at,
      created_at,
      stored_null_keys,
      stored_absent_keys
    ) VALUES (
      ${hexOf(row._id)},
      ${String(convIdNum)}::bigint,
      ${convIdKind},
      ${typeof row.provider_conversion_id === 'string' ? row.provider_conversion_id : null},
      ${typeof row.provider_account === 'string' ? row.provider_account : null},
      ${row.offer_id !== undefined ? String(row.offer_id) : '1'}::bigint,
      ${typeof row.offer_name === 'string' ? row.offer_name : 'Seed'},
      ${row.merchant_id !== undefined ? String(row.merchant_id) : '1'}::bigint,
      ${typeof row.source === 'string' ? row.source : null},
      ${userHex ?? (typeof row.user_id === 'string' ? row.user_id : null)},
      ${userHex ? 'objectid' : typeof row.user_id === 'string' ? 'string' : null},
      ${hasConversionStatus ? (row.conversion_status as string) : 'pending'},
      ${isoOf(row.datetime_conversion ?? '2026-11-15T05:00:00.000Z')}::timestamptz,
      ${typeof row.currency === 'string' ? row.currency : 'THB'},
      ${row.sale_amount !== undefined ? String(row.sale_amount) : '0'}::numeric,
      ${row.payout !== undefined ? String(row.payout) : '0'}::numeric,
      ${typeof row.flagged === 'boolean' ? row.flagged : null},
      ${typeof row.flag_reason === 'string' ? row.flag_reason : null},
      ${typeof row.quest_synthetic_reward === 'boolean' ? row.quest_synthetic_reward : null},
      ${typeof row.lifecycle_transition_version === 'number' ? row.lifecycle_transition_version : null}::int,
      ${isoOf(row.updatedAt)}::timestamptz,
      ${isoOf(row.createdAt)}::timestamptz,
      ${nullKeys.length > 0 ? nullKeys : null}::text[],
      ${absentKeys.length > 0 ? absentKeys : null}::text[]
    )
  `);
}

export async function insertPointRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const points = pgTable('points', ctx.schema);
  const userHex = hexOf(row.user_id);
  const userIdVal =
    userHex ?? (typeof row.user_id === 'string' ? row.user_id : '');
  const userIdKind = userHex ? 'objectid' : 'string';
  const refHex = hexOf(row.referral_id);
  const refIdVal =
    refHex ?? (typeof row.referral_id === 'string' ? row.referral_id : null);
  const refIdKind = refHex
    ? 'objectid'
    : typeof row.referral_id === 'string'
      ? 'string'
      : null;
  const pointVal =
    row.point !== undefined
      ? Number(row.point)
      : row.points !== undefined
        ? Number(row.points)
        : 0;
  await ctx.db.execute(pgSql`
    INSERT INTO ${points} (
      id,
      user_id,
      user_id_kind,
      referral_id,
      referral_id_kind,
      point,
      conversion_id,
      type,
      action,
      idempotency_key,
      created_at,
      updated_at
    ) VALUES (
      ${hexOf(row._id)},
      ${userIdVal},
      ${userIdKind},
      ${refIdVal},
      ${refIdKind},
      ${pointVal}::double precision,
      ${row.conversion_id !== undefined && row.conversion_id !== null ? Number(row.conversion_id) : null}::double precision,
      ${typeof row.type === 'string' ? row.type : 'add'},
      ${typeof row.action === 'string' ? row.action : 'quest_reward'},
      ${typeof row.idempotency_key === 'string' ? row.idempotency_key : null},
      ${isoOf(row.createdAt)}::timestamptz,
      ${isoOf(row.updatedAt)}::timestamptz
    )
  `);
}

export async function insertJobRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const jobs = pgTable('quest_provisional_score_jobs', ctx.schema);
  const hasAvail = Object.prototype.hasOwnProperty.call(row, 'available_at');
  const hasLeaseExp = Object.prototype.hasOwnProperty.call(
    row,
    'lease_expires_at',
  );
  await ctx.db.execute(pgSql`
    INSERT INTO ${jobs} (
      id,
      job_key,
      quest_id,
      conversion_id,
      source_payload_hash,
      observed_at,
      source_authoritative,
      source_transition_version,
      status,
      attempts,
      lease_token,
      lease_expires_at,
      lease_expires_at_stored,
      available_at,
      available_at_stored,
      completed_at,
      last_error_code,
      created_at,
      updated_at,
      version
    ) VALUES (
      ${hexOf(row._id)},
      ${String(row.job_key)},
      ${hexOf(row.quest_id)},
      ${hexOf(row.conversion_id)},
      ${typeof row.source_payload_hash === 'string' ? row.source_payload_hash : null},
      ${isoOf(row.observed_at)}::timestamptz,
      ${typeof row.source_authoritative === 'boolean' ? row.source_authoritative : null},
      ${typeof row.source_transition_version === 'number' ? row.source_transition_version : null}::int,
      ${typeof row.status === 'string' ? row.status : null},
      ${typeof row.attempts === 'number' ? row.attempts : null}::int,
      ${typeof row.lease_token === 'string' ? row.lease_token : null},
      ${isoOf(row.lease_expires_at)}::timestamptz,
      ${hasLeaseExp},
      ${isoOf(row.available_at)}::timestamptz,
      ${hasAvail},
      ${isoOf(row.completed_at)}::timestamptz,
      ${typeof row.last_error_code === 'string' ? row.last_error_code : null},
      ${isoOf(row.createdAt)}::timestamptz,
      ${isoOf(row.updatedAt)}::timestamptz,
      ${typeof row.__v === 'number' ? row.__v : null}::int
    )
  `);
}

export async function insertLeaseRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const leases = pgTable('quest_provisional_score_leases', ctx.schema);
  const hasExp = Object.prototype.hasOwnProperty.call(row, 'expires_at');
  const hasLastComp = Object.prototype.hasOwnProperty.call(
    row,
    'last_completed_at',
  );
  await ctx.db.execute(pgSql`
    INSERT INTO ${leases} (
      id,
      lease_key,
      owner_token,
      expires_at,
      expires_at_stored,
      last_completed_at,
      last_completed_at_stored,
      point_scan_completed_at,
      last_completed_id,
      reconciliation_cursor_id,
      reconciliation_high_water_id,
      last_reconciliation_at,
      backoff_until,
      backoff_attempts,
      last_error_code,
      fenced_writes,
      created_at,
      updated_at,
      version
    ) VALUES (
      ${hexOf(row._id)},
      ${typeof row.lease_key === 'string' ? row.lease_key : null},
      ${typeof row.owner_token === 'string' ? row.owner_token : null},
      ${isoOf(row.expires_at)}::timestamptz,
      ${hasExp},
      ${isoOf(row.last_completed_at)}::timestamptz,
      ${hasLastComp},
      ${isoOf(row.point_scan_completed_at)}::timestamptz,
      ${hexOf(row.last_completed_id)},
      ${hexOf(row.reconciliation_cursor_id)},
      ${hexOf(row.reconciliation_high_water_id)},
      ${isoOf(row.last_reconciliation_at)}::timestamptz,
      ${isoOf(row.backoff_until)}::timestamptz,
      ${typeof row.backoff_attempts === 'number' ? row.backoff_attempts : null}::int,
      ${typeof row.last_error_code === 'string' ? row.last_error_code : null},
      ${typeof row.fenced_writes === 'number' ? row.fenced_writes : null}::int,
      ${isoOf(row.createdAt)}::timestamptz,
      ${isoOf(row.updatedAt)}::timestamptz,
      ${typeof row.__v === 'number' ? row.__v : null}::int
    )
  `);
}

export async function insertStateRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const states = pgTable('quest_conversion_score_states', ctx.schema);
  await ctx.db.execute(pgSql`
    INSERT INTO ${states} (
      id,
      quest_id,
      conversion_id,
      canonical_provider_identity,
      user_id,
      projection_version,
      status,
      classification,
      reason,
      score_active,
      frozen_score,
      fx_currency,
      fx_rate_to_thb,
      fx_source,
      fx_as_of,
      epoch,
      merchant_id,
      source_payload_hash,
      score_input_hash,
      score_conversion_at,
      last_observed_at,
      source_transition_version,
      created_at,
      updated_at
    ) VALUES (
      ${hexOf(row._id)},
      ${hexOf(row.quest_id)},
      ${hexOf(row.conversion_id)},
      ${typeof row.canonical_provider_identity === 'string' ? row.canonical_provider_identity : null},
      ${hexOf(row.user_id)},
      ${typeof row.projection_version === 'number' ? row.projection_version : null}::int,
      ${typeof row.status === 'string' ? row.status : 'approved'},
      ${typeof row.classification === 'string' ? row.classification : null},
      ${typeof row.reason === 'string' ? row.reason : null},
      ${typeof row.score_active === 'boolean' ? row.score_active : null},
      ${row.frozen_score !== undefined && row.frozen_score !== null ? String(row.frozen_score) : null}::numeric,
      ${typeof row.fx_currency === 'string' ? row.fx_currency : null},
      ${row.fx_rate_to_thb !== undefined && row.fx_rate_to_thb !== null ? String(row.fx_rate_to_thb) : null}::numeric,
      ${typeof row.fx_source === 'string' ? row.fx_source : null},
      ${isoOf(row.fx_as_of)}::timestamptz,
      ${typeof row.epoch === 'number' ? row.epoch : null}::int,
      ${row.merchant_id !== undefined && row.merchant_id !== null ? String(row.merchant_id) : null}::bigint,
      ${typeof row.source_payload_hash === 'string' ? row.source_payload_hash : null},
      ${typeof row.score_input_hash === 'string' ? row.score_input_hash : null},
      ${isoOf(row.score_conversion_at)}::timestamptz,
      ${isoOf(row.last_observed_at)}::timestamptz,
      ${typeof row.source_transition_version === 'number' ? row.source_transition_version : null}::int,
      ${isoOf(row.createdAt)}::timestamptz,
      ${isoOf(row.updatedAt)}::timestamptz
    )
  `);
}

export async function insertEventRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const events = pgTable('quest_conversion_score_events', ctx.schema);
  await ctx.db.execute(pgSql`
    INSERT INTO ${events} (
      id,
      event_key,
      quest_id,
      conversion_id,
      canonical_provider_identity,
      user_id,
      status,
      classification,
      reason,
      frozen_score,
      delta,
      epoch,
      fx_currency,
      fx_rate_to_thb,
      fx_source,
      fx_as_of,
      source_payload_hash,
      score_input_hash,
      score_conversion_at,
      observed_at,
      projection_version,
      event_kind,
      replay_generation,
      created_at,
      updated_at
    ) VALUES (
      ${hexOf(row._id)},
      ${String(row.event_key)},
      ${hexOf(row.quest_id)},
      ${hexOf(row.conversion_id)},
      ${String(row.canonical_provider_identity)},
      ${hexOf(row.user_id)},
      ${String(row.status)},
      ${String(row.classification)},
      ${String(row.reason)},
      ${String(row.frozen_score)}::numeric,
      ${String(row.delta)}::numeric,
      ${Number(row.epoch)}::int,
      ${String(row.fx_currency)},
      ${String(row.fx_rate_to_thb)}::numeric,
      ${String(row.fx_source)},
      ${isoOf(row.fx_as_of)}::timestamptz,
      ${String(row.source_payload_hash)},
      ${String(row.score_input_hash)},
      ${isoOf(row.score_conversion_at)}::timestamptz,
      ${isoOf(row.observed_at)}::timestamptz,
      ${Number(row.projection_version)}::int,
      ${typeof row.event_kind === 'string' ? row.event_kind : null},
      ${typeof row.replay_generation === 'number' ? row.replay_generation : null}::int,
      ${isoOf(row.createdAt)}::timestamptz,
      ${isoOf(row.updatedAt)}::timestamptz
    )
  `);
}

export async function insertProjectionRow(
  ctx: QuestScorePgContext,
  row: Record<string, unknown>,
): Promise<void> {
  const projections = pgTable('quest_user_score_projections', ctx.schema);
  const merchantIds = Array.isArray(row.active_merchant_ids)
    ? row.active_merchant_ids.map((n) => String(n))
    : [];
  await ctx.db.execute(pgSql`
    INSERT INTO ${projections} (
      id,
      quest_id,
      user_id,
      projection_version,
      conversion_points,
      merchant_bonus_points,
      threshold_bonus_points,
      referral_points,
      social_points,
      score,
      active_merchant_ids,
      source_high_water,
      point_source_high_water,
      projected_at,
      created_at,
      updated_at
    ) VALUES (
      ${hexOf(row._id)},
      ${hexOf(row.quest_id)},
      ${hexOf(row.user_id)},
      ${typeof row.projection_version === 'number' ? row.projection_version : null}::int,
      ${row.conversion_points !== undefined ? String(row.conversion_points) : '0'}::numeric,
      ${row.merchant_bonus_points !== undefined && row.merchant_bonus_points !== null ? String(row.merchant_bonus_points) : null}::numeric,
      ${row.threshold_bonus_points !== undefined ? String(row.threshold_bonus_points) : '0'}::numeric,
      ${row.referral_points !== undefined ? String(row.referral_points) : '0'}::numeric,
      ${row.social_points !== undefined ? String(row.social_points) : '0'}::numeric,
      ${row.score !== undefined && row.score !== null ? String(row.score) : null}::numeric,
      ${merchantIds}::bigint[],
      ${typeof row.source_high_water === 'string' ? row.source_high_water : ''},
      ${typeof row.point_source_high_water === 'string' ? row.point_source_high_water : ''},
      ${isoOf(row.projected_at)}::timestamptz,
      ${isoOf(row.createdAt)}::timestamptz,
      ${isoOf(row.updatedAt)}::timestamptz
    )
  `);
}

const OID_COLS = new Set([
  'id',
  '_id',
  'quest_id',
  'conversion_id',
  'user_id',
  'last_completed_id',
  'reconciliation_cursor_id',
  'reconciliation_high_water_id',
  'merged_into_user_id',
]);

const NUMERIC_COLS = new Set([
  'frozen_score',
  'delta',
  'fx_rate_to_thb',
  'merchant_id',
  'conversion_points',
  'merchant_bonus_points',
  'threshold_bonus_points',
  'referral_points',
  'social_points',
  'score',
  'points',
  'sale_amount',
  'payout',
  'cashback',
]);

function serializePgRowToMongoShape(
  raw: Record<string, unknown>,
  options: { omitVersion?: boolean } = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [col, val] of Object.entries(raw)) {
    if (
      col.endsWith('_stored') ||
      col.endsWith('_is_null') ||
      (col.endsWith('_kind') && col !== 'event_kind') ||
      col.endsWith('_raw') ||
      col === 'stored_null_keys' ||
      col === 'stored_absent_keys'
    ) {
      continue;
    }
    if (col === 'version') {
      if (!options.omitVersion && val !== null && val !== undefined) {
        out.__v = Number(val);
      }
      continue;
    }
    if (val === null || val === undefined) {
      if (col === 'expires_at' && raw.expires_at_stored === true) {
        out.expires_at = null;
      } else if (col === 'available_at' && raw.available_at_stored === true) {
        out.available_at = null;
      } else if (
        col === 'lease_expires_at' &&
        raw.lease_expires_at_stored === true
      ) {
        out.lease_expires_at = null;
      } else if (
        col === 'last_completed_at' &&
        raw.last_completed_at_stored === true
      ) {
        out.last_completed_at = null;
      }
      continue;
    }
    const key =
      col === 'id'
        ? '_id'
        : col === 'created_at'
          ? 'createdAt'
          : col === 'updated_at'
            ? 'updatedAt'
            : col;

    if (
      OID_COLS.has(col) &&
      typeof val === 'string' &&
      /^[0-9a-f]{24}$/i.test(val)
    ) {
      out[key] = { $oid: val.toLowerCase() };
    } else if (val instanceof Date) {
      out[key] = { $date: val.toISOString() };
    } else if (col === 'active_merchant_ids' && Array.isArray(val)) {
      out[key] = val.map((item) => Number(item));
    } else if (NUMERIC_COLS.has(col)) {
      out[key] = Number(val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

export function pgRowChanges(
  ctx: QuestScorePgContext,
  tableName: string,
  options: {
    omitInsertedId?: boolean;
    omitVersion?: boolean;
    transform?: (
      changes: Array<{ op: string; row: Record<string, unknown> }>,
    ) => Array<{ op: string; row: Record<string, unknown> }>;
  } = {},
): EffectSource {
  let before = new Map<string, string>();
  const tbl = pgTable(tableName, ctx.schema);
  const snapshot = async () => {
    const rows = await ctx.db.query<Record<string, unknown>>(
      pgSql`SELECT * FROM ${tbl} ORDER BY id ASC`,
    );
    return rows.map(
      (r) =>
        [
          String(r.id),
          serializePgRowToMongoShape(r, { omitVersion: options.omitVersion }),
        ] as const,
    );
  };
  return {
    async begin() {
      before = new Map(
        (await snapshot()).map(([id, doc]) => [id, JSON.stringify(doc)]),
      );
    },
    async end() {
      const afterRows = await snapshot();
      const seen = new Set<string>();
      const changes: Array<{ op: string; row: Record<string, unknown> }> = [];
      for (const [id, after] of afterRows) {
        seen.add(id);
        const prior = before.get(id);
        if (prior === undefined) {
          if (options.omitInsertedId) {
            const { _id: _omitted, ...inserted } = after;
            changes.push({ op: 'inserted', row: inserted });
          } else {
            changes.push({ op: 'inserted', row: after });
          }
        } else if (prior !== JSON.stringify(after)) {
          changes.push({ op: 'updated', row: after });
        }
      }
      for (const [id, prior] of before) {
        if (!seen.has(id)) {
          changes.push({ op: 'deleted', row: JSON.parse(prior) });
        }
      }
      const transformed = options.transform
        ? options.transform(changes)
        : changes;
      return transformed.sort((a, b) =>
        JSON.stringify(a) < JSON.stringify(b) ? -1 : 1,
      );
    },
  };
}

export function loggerCaptureEffect(
  options: { format?: 'args' | 'text' } = {},
): EffectSource {
  const format = options.format ?? 'args';
  const lines: Array<Record<string, unknown>> = [];
  let logSpy: jest.SpyInstance | undefined;
  let warnSpy: jest.SpyInstance | undefined;
  let errorSpy: jest.SpyInstance | undefined;
  const normalizeArg = (arg: unknown): unknown => {
    if (
      typeof arg === 'string' ||
      typeof arg === 'number' ||
      typeof arg === 'boolean' ||
      arg === null
    ) {
      return arg;
    }
    try {
      return JSON.parse(JSON.stringify(arg));
    } catch {
      return String(arg);
    }
  };
  const push = (level: string, args: unknown[]) => {
    if (format === 'text') {
      lines.push({ level, text: args.map(String).join(' ') });
    } else {
      lines.push({ level, args: args.map(normalizeArg) });
    }
  };
  return {
    begin() {
      lines.length = 0;
      logSpy?.mockRestore();
      warnSpy?.mockRestore();
      errorSpy?.mockRestore();
      logSpy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation((...args: unknown[]) => {
          push('log', args);
        });
      warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation((...args: unknown[]) => {
          push('warn', args);
        });
      errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation((...args: unknown[]) => {
          push('error', args);
        });
    },
    end() {
      logSpy?.mockRestore();
      warnSpy?.mockRestore();
      errorSpy?.mockRestore();
      logSpy = undefined;
      warnSpy = undefined;
      errorSpy = undefined;
      return lines.splice(0);
    },
  };
}

export function listRecordedStepNames(dir: string): string[] {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.replace(/\.json$/, ''))
    .sort();
}

export function readRecordedStep(
  dir: string,
  name: string,
): { output: unknown; effects: Record<string, unknown> } {
  return JSON.parse(readFileSync(path.join(dir, `${name}.json`), 'utf8')) as {
    output: unknown;
    effects: Record<string, unknown>;
  };
}
