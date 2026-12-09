import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';
import {
  describeEnginePortContract,
  ENGINE_STORE_DOWN,
  type EngineCollection,
  type EngineContractHarness,
  type EngineStoreFault,
} from './quest-provisional-score.engine.port.contract';
import { PostgresQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.postgres.adapter';

/**
 * The engine port's contract on real PostgreSQL 19, backed by `0018`, `0030`,
 * `0003`, `0006`, and `0033`, plus broken-view and non-UTC TimeZone pins.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[quest-provisional-score engine postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;
let seedSeq = 1;

function hexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

function optHexId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return hexId(value);
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function parseDate(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  return value instanceof Date ? value : new Date(String(value));
}

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utc = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

async function createBrokenLeaseView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".quest_provisional_score_leases AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS lease_key,
           (1 / 0)::text AS owner_token,
           now() AS expires_at,
           false AS expires_at_stored,
           now() AS last_completed_at,
           false AS last_completed_at_stored,
           now() AS point_scan_completed_at,
           (1 / 0)::text AS last_completed_id,
           (1 / 0)::text AS reconciliation_cursor_id,
           (1 / 0)::text AS reconciliation_high_water_id,
           now() AS last_reconciliation_at,
           now() AS backoff_until,
           0::int AS backoff_attempts,
           (1 / 0)::text AS last_error_code,
           0::int AS fenced_writes,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;
  `);
}

async function seedEngineCollection(
  pool: Pool,
  schema: string,
  collection: EngineCollection,
  rows: Row[],
): Promise<void> {
  if (rows.length === 0) return;
  switch (collection) {
    case 'quests':
      for (const row of rows) {
        const scoring =
          row.provisional_scoring && typeof row.provisional_scoring === 'object'
            ? (row.provisional_scoring as Row)
            : null;
        const windowEndIsNull =
          scoring !== null &&
          'window_end_exclusive_at' in scoring &&
          scoring.window_end_exclusive_at === null
            ? true
            : null;
        await pool.query(
          `
          INSERT INTO "${schema}".quests (
            id, name, provisional_scoring_policy, provisional_scoring_state,
            provisional_scoring_projection_version,
            provisional_scoring_window_start_at,
            provisional_scoring_window_end_exclusive_at,
            provisional_scoring_window_end_exclusive_at_is_null,
            provisional_scoring_arrival_grace_end_at,
            provisional_scoring_frozen_at,
            provisional_scoring_economics_epoch
          ) VALUES (
            $1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8,
            $9::timestamptz, $10::timestamptz, $11
          )
          `,
          [
            hexId(row._id),
            row.name ?? null,
            scoring?.policy ?? null,
            scoring?.state ?? null,
            scoring?.projection_version ?? null,
            isoOrNull(scoring?.window_start_at),
            isoOrNull(scoring?.window_end_exclusive_at),
            windowEndIsNull,
            isoOrNull(scoring?.arrival_grace_end_at),
            isoOrNull(scoring?.frozen_at),
            scoring?.economics_epoch ?? null,
          ],
        );
      }
      return;
    case 'conversions':
      for (const row of rows) {
        const seq = seedSeq++;
        await pool.query(
          `
          INSERT INTO "${schema}".conversions (
            id, conversion_id, offer_id, offer_name, merchant_id,
            user_id, conversion_status, datetime_conversion,
            currency, sale_amount, payout,
            provider_conversion_id, provider_account, source,
            flagged, flag_reason, quest_synthetic_reward
          ) VALUES (
            $1, $2::bigint, $3::bigint, $4, $5::bigint,
            $6, $7, $8::timestamptz,
            $9, $10::numeric, $11::numeric,
            $12, $13, $14,
            $15, $16, $17
          )
          `,
          [
            hexId(row._id),
            row.conversion_id ?? 900000 + seq,
            row.offer_id ?? 1,
            row.offer_name ?? 'Shop',
            row.merchant_id ?? 8,
            optHexId(row.user_id),
            row.conversion_status ?? 'pending',
            isoOrNull(row.datetime_conversion ?? '2026-11-15T05:00:00.000Z'),
            row.currency ?? 'THB',
            row.sale_amount ?? 0,
            row.payout ?? 10,
            row.provider_conversion_id ?? null,
            row.provider_account ?? null,
            row.source ?? null,
            row.flagged ?? null,
            row.flag_reason ?? null,
            row.quest_synthetic_reward ?? null,
          ],
        );
      }
      return;
    case 'points':
      for (const row of rows) {
        const userKind =
          typeof row.user_id === 'string' &&
          !/^[0-9a-fA-F]{24}$/.test(row.user_id)
            ? 'string'
            : 'objectid';
        const userId =
          userKind === 'objectid' ? hexId(row.user_id) : String(row.user_id);
        await pool.query(
          `
          INSERT INTO "${schema}".points (
            id, user_id, user_id_kind, point, conversion_id,
            type, action, idempotency_key, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4::double precision, $5::double precision,
            $6, $7, $8, $9::timestamptz, $10::timestamptz
          )
          `,
          [
            hexId(row._id),
            userId,
            userKind,
            row.point ?? 1,
            row.conversion_id ?? null,
            row.type ?? 'add',
            row.action ?? null,
            row.idempotency_key ?? null,
            isoOrNull(row.createdAt),
            isoOrNull(row.updatedAt),
          ],
        );
      }
      return;
    case 'offers':
      for (const row of rows) {
        await pool.query(
          `
          INSERT INTO "${schema}".offers (
            id, offer_id, merchant_id, offer_name, extra_point,
            disabled, status, source
          ) VALUES (
            $1, $2::bigint, $3::bigint, $4, $5::numeric,
            $6, $7, $8
          )
          `,
          [
            hexId(row._id),
            row.offer_id ?? null,
            row.merchant_id ?? null,
            row.offer_name ?? null,
            row.extra_point ?? null,
            row.disabled ?? null,
            row.status ?? null,
            row.source ?? null,
          ],
        );
      }
      return;
    case 'events':
      for (const row of rows) {
        await pool.query(
          `
          INSERT INTO "${schema}".quest_conversion_score_events (
            id, event_key, quest_id, conversion_id, canonical_provider_identity,
            user_id, status, classification, reason, frozen_score, delta, epoch,
            fx_currency, fx_rate_to_thb, fx_source, fx_as_of,
            source_payload_hash, score_input_hash, score_conversion_at,
            observed_at, projection_version, event_kind, replay_generation
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9,
            $10::numeric, $11::numeric, $12::int,
            $13, $14::numeric, $15, $16::timestamptz,
            $17, $18, $19::timestamptz, $20::timestamptz, $21::int, $22, $23::int
          )
          `,
          [
            hexId(row._id),
            row.event_key,
            hexId(row.quest_id),
            hexId(row.conversion_id),
            row.canonical_provider_identity,
            hexId(row.user_id),
            row.status,
            row.classification,
            row.reason,
            row.frozen_score,
            row.delta,
            row.epoch,
            row.fx_currency,
            row.fx_rate_to_thb,
            row.fx_source,
            isoOrNull(row.fx_as_of),
            row.source_payload_hash,
            row.score_input_hash,
            isoOrNull(row.score_conversion_at),
            isoOrNull(row.observed_at),
            row.projection_version,
            row.event_kind ?? null,
            row.replay_generation ?? null,
          ],
        );
      }
      return;
    case 'states':
      for (const row of rows) {
        await pool.query(
          `
          INSERT INTO "${schema}".quest_conversion_score_states (
            id, quest_id, conversion_id, canonical_provider_identity, user_id,
            projection_version, status, classification, reason, score_active,
            frozen_score, fx_currency, fx_rate_to_thb, fx_source, fx_as_of,
            epoch, merchant_id, source_payload_hash, score_input_hash,
            score_conversion_at, last_observed_at, source_transition_version
          ) VALUES (
            $1, $2, $3, $4, $5, $6::int, $7, $8, $9, $10,
            $11::numeric, $12, $13::numeric, $14, $15::timestamptz,
            $16::int, $17::bigint, $18, $19,
            $20::timestamptz, $21::timestamptz, $22::int
          )
          `,
          [
            hexId(row._id),
            optHexId(row.quest_id),
            optHexId(row.conversion_id),
            row.canonical_provider_identity ?? null,
            optHexId(row.user_id),
            row.projection_version ?? null,
            row.status,
            row.classification ?? null,
            row.reason ?? null,
            row.score_active ?? null,
            row.frozen_score ?? null,
            row.fx_currency ?? null,
            row.fx_rate_to_thb ?? null,
            row.fx_source ?? null,
            isoOrNull(row.fx_as_of),
            row.epoch ?? null,
            row.merchant_id ?? null,
            row.source_payload_hash ?? null,
            row.score_input_hash ?? null,
            isoOrNull(row.score_conversion_at),
            isoOrNull(row.last_observed_at),
            row.source_transition_version ?? null,
          ],
        );
      }
      return;
    case 'projections':
      for (const row of rows) {
        await pool.query(
          `
          INSERT INTO "${schema}".quest_user_score_projections (
            id, quest_id, user_id, projection_version,
            conversion_points, merchant_bonus_points, threshold_bonus_points,
            referral_points, social_points, score, active_merchant_ids,
            source_high_water, point_source_high_water, projected_at
          ) VALUES (
            $1, $2, $3, $4::int,
            $5::numeric, $6::numeric, $7::numeric,
            $8::numeric, $9::numeric, $10::numeric, $11::bigint[],
            $12, $13, $14::timestamptz
          )
          `,
          [
            hexId(row._id),
            optHexId(row.quest_id),
            optHexId(row.user_id),
            row.projection_version ?? null,
            row.conversion_points ?? 0,
            row.merchant_bonus_points ?? null,
            row.threshold_bonus_points ?? 0,
            row.referral_points ?? 0,
            row.social_points ?? 0,
            row.score ?? null,
            Array.isArray(row.active_merchant_ids)
              ? row.active_merchant_ids.map(Number)
              : [],
            row.source_high_water ?? '0',
            row.point_source_high_water ?? '0',
            isoOrNull(row.projected_at),
          ],
        );
      }
      return;
    case 'leases':
      for (const row of rows) {
        await pool.query(
          `
          INSERT INTO "${schema}".quest_provisional_score_leases (
            id, lease_key, owner_token,
            expires_at, expires_at_stored,
            last_completed_at, last_completed_at_stored,
            point_scan_completed_at, last_completed_id,
            reconciliation_cursor_id, reconciliation_high_water_id,
            last_reconciliation_at, backoff_until, backoff_attempts,
            last_error_code, fenced_writes
          ) VALUES (
            $1, $2, $3,
            $4::timestamptz, $5,
            $6::timestamptz, $7,
            $8::timestamptz, $9,
            $10, $11,
            $12::timestamptz, $13::timestamptz, $14::int,
            $15, $16::int
          )
          `,
          [
            hexId(row._id),
            row.lease_key ?? null,
            row.owner_token ?? null,
            isoOrNull(row.expires_at),
            'expires_at' in row && row.expires_at !== undefined,
            isoOrNull(row.last_completed_at),
            'last_completed_at' in row && row.last_completed_at !== undefined,
            isoOrNull(row.point_scan_completed_at),
            optHexId(row.last_completed_id),
            optHexId(row.reconciliation_cursor_id),
            optHexId(row.reconciliation_high_water_id),
            isoOrNull(row.last_reconciliation_at),
            isoOrNull(row.backoff_until),
            row.backoff_attempts ?? null,
            row.last_error_code ?? null,
            row.fenced_writes ?? null,
          ],
        );
      }
      return;
  }
}

async function readEngineCollection(
  pool: Pool,
  schema: string,
  collection: EngineCollection,
): Promise<Row[]> {
  switch (collection) {
    case 'events': {
      const { rows } = await pool.query<Row>(`
        SELECT id, event_key, quest_id, conversion_id, canonical_provider_identity,
               user_id, status, classification, reason, frozen_score, delta, epoch,
               fx_currency, fx_rate_to_thb, fx_source, ${utc('fx_as_of')},
               source_payload_hash, score_input_hash, ${utc('score_conversion_at')},
               ${utc('observed_at')}, projection_version, event_kind, replay_generation
        FROM "${schema}".quest_conversion_score_events
        ORDER BY id ASC
      `);
      return rows.map((r) => ({
        _id: new Types.ObjectId(String(r.id)),
        event_key: r.event_key,
        quest_id: new Types.ObjectId(String(r.quest_id)),
        conversion_id: new Types.ObjectId(String(r.conversion_id)),
        canonical_provider_identity: r.canonical_provider_identity,
        user_id: new Types.ObjectId(String(r.user_id)),
        status: r.status,
        classification: r.classification,
        reason: r.reason,
        frozen_score: Number(r.frozen_score),
        delta: Number(r.delta),
        epoch: Number(r.epoch),
        fx_currency: r.fx_currency,
        fx_rate_to_thb: Number(r.fx_rate_to_thb),
        fx_source: r.fx_source,
        fx_as_of: parseDate(r.fx_as_of),
        source_payload_hash: r.source_payload_hash,
        score_input_hash: r.score_input_hash,
        score_conversion_at: parseDate(r.score_conversion_at),
        observed_at: parseDate(r.observed_at),
        projection_version: Number(r.projection_version),
        ...(r.event_kind !== null ? { event_kind: r.event_kind } : {}),
        ...(r.replay_generation !== null
          ? { replay_generation: Number(r.replay_generation) }
          : {}),
      }));
    }
    case 'states': {
      const { rows } = await pool.query<Row>(`
        SELECT id, quest_id, conversion_id, canonical_provider_identity, user_id,
               projection_version, status, classification, reason, score_active,
               frozen_score, fx_currency, fx_rate_to_thb, fx_source, ${utc('fx_as_of')},
               epoch, merchant_id, source_payload_hash, score_input_hash,
               ${utc('score_conversion_at')}, ${utc('last_observed_at')},
               source_transition_version
        FROM "${schema}".quest_conversion_score_states
        ORDER BY id ASC
      `);
      return rows.map((r) => ({
        _id: new Types.ObjectId(String(r.id)),
        ...(r.quest_id !== null
          ? { quest_id: new Types.ObjectId(String(r.quest_id)) }
          : {}),
        ...(r.conversion_id !== null
          ? { conversion_id: new Types.ObjectId(String(r.conversion_id)) }
          : {}),
        ...(r.canonical_provider_identity !== null
          ? { canonical_provider_identity: r.canonical_provider_identity }
          : {}),
        ...(r.user_id !== null
          ? { user_id: new Types.ObjectId(String(r.user_id)) }
          : {}),
        ...(r.projection_version !== null
          ? { projection_version: Number(r.projection_version) }
          : {}),
        status: r.status,
        ...(r.classification !== null
          ? { classification: r.classification }
          : {}),
        ...(r.reason !== null ? { reason: r.reason } : {}),
        ...(r.score_active !== null ? { score_active: r.score_active } : {}),
        ...(r.frozen_score !== null
          ? { frozen_score: Number(r.frozen_score) }
          : {}),
        ...(r.fx_currency !== null ? { fx_currency: r.fx_currency } : {}),
        ...(r.fx_rate_to_thb !== null
          ? { fx_rate_to_thb: Number(r.fx_rate_to_thb) }
          : {}),
        ...(r.fx_source !== null ? { fx_source: r.fx_source } : {}),
        ...(r.fx_as_of !== null ? { fx_as_of: parseDate(r.fx_as_of) } : {}),
        ...(r.epoch !== null ? { epoch: Number(r.epoch) } : {}),
        ...(r.merchant_id !== null
          ? { merchant_id: Number(r.merchant_id) }
          : {}),
        ...(r.source_payload_hash !== null
          ? { source_payload_hash: r.source_payload_hash }
          : {}),
        ...(r.score_input_hash !== null
          ? { score_input_hash: r.score_input_hash }
          : {}),
        ...(r.score_conversion_at !== null
          ? { score_conversion_at: parseDate(r.score_conversion_at) }
          : {}),
        ...(r.last_observed_at !== null
          ? { last_observed_at: parseDate(r.last_observed_at) }
          : {}),
        ...(r.source_transition_version !== null
          ? { source_transition_version: Number(r.source_transition_version) }
          : {}),
      }));
    }
    case 'projections': {
      const { rows } = await pool.query<Row>(`
        SELECT id, quest_id, user_id, projection_version,
               conversion_points, merchant_bonus_points, threshold_bonus_points,
               referral_points, social_points, score, active_merchant_ids,
               source_high_water, point_source_high_water, ${utc('projected_at')}
        FROM "${schema}".quest_user_score_projections
        ORDER BY id ASC
      `);
      return rows.map((r) => ({
        _id: new Types.ObjectId(String(r.id)),
        ...(r.quest_id !== null
          ? { quest_id: new Types.ObjectId(String(r.quest_id)) }
          : {}),
        ...(r.user_id !== null
          ? { user_id: new Types.ObjectId(String(r.user_id)) }
          : {}),
        ...(r.projection_version !== null
          ? { projection_version: Number(r.projection_version) }
          : {}),
        conversion_points: Number(r.conversion_points),
        ...(r.merchant_bonus_points !== null
          ? { merchant_bonus_points: Number(r.merchant_bonus_points) }
          : {}),
        threshold_bonus_points: Number(r.threshold_bonus_points),
        referral_points: Number(r.referral_points),
        social_points: Number(r.social_points),
        ...(r.score !== null ? { score: Number(r.score) } : {}),
        active_merchant_ids: Array.isArray(r.active_merchant_ids)
          ? r.active_merchant_ids.map(Number)
          : [],
        source_high_water: r.source_high_water,
        point_source_high_water: r.point_source_high_water,
        ...(r.projected_at !== null
          ? { projected_at: parseDate(r.projected_at) }
          : {}),
      }));
    }
    case 'leases': {
      const { rows } = await pool.query<Row>(`
        SELECT id, lease_key, owner_token,
               ${utc('expires_at')}, expires_at_stored,
               ${utc('last_completed_at')}, last_completed_at_stored,
               ${utc('point_scan_completed_at')}, last_completed_id,
               reconciliation_cursor_id, reconciliation_high_water_id,
               ${utc('last_reconciliation_at')}, ${utc('backoff_until')},
               backoff_attempts, last_error_code, fenced_writes
        FROM "${schema}".quest_provisional_score_leases
        ORDER BY id ASC
      `);
      return rows.map((r) => ({
        _id: new Types.ObjectId(String(r.id)),
        ...(r.lease_key !== null ? { lease_key: r.lease_key } : {}),
        ...(r.owner_token !== null ? { owner_token: r.owner_token } : {}),
        ...(r.expires_at !== null
          ? { expires_at: parseDate(r.expires_at) }
          : r.expires_at_stored
            ? { expires_at: null }
            : {}),
        ...(r.last_completed_at !== null
          ? { last_completed_at: parseDate(r.last_completed_at) }
          : r.last_completed_at_stored
            ? { last_completed_at: null }
            : {}),
        ...(r.point_scan_completed_at !== null
          ? { point_scan_completed_at: parseDate(r.point_scan_completed_at) }
          : {}),
        ...(r.last_completed_id !== null
          ? {
              last_completed_id: new Types.ObjectId(
                String(r.last_completed_id),
              ),
            }
          : {}),
        ...(r.last_error_code !== null
          ? { last_error_code: r.last_error_code }
          : {}),
      }));
    }
    default:
      return [];
  }
}

function storeDownError(): Error {
  return Object.assign(new Error(ENGINE_STORE_DOWN), { code: 'PG_DOWN' });
}

function createFaultyEngineAdapter(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  fault: EngineStoreFault,
): QuestProvisionalScoreEnginePort {
  if (fault === 'acquire') {
    return new PostgresQuestProvisionalScoreEngineAdapter(pool, brokenSchema);
  }
  const adapter = new PostgresQuestProvisionalScoreEngineAdapter(pool, schema);
  const fail = () => Promise.reject(storeDownError());
  if (fault === 'event') adapter.createEvent = fail;
  else if (fault === 'state-update') adapter.updateState = fail;
  else if (fault === 'state-create') adapter.createState = fail;
  else if (fault === 'projection') adapter.upsertProjection = fail;
  return adapter;
}

describePostgres(
  'PostgresQuestProvisionalScoreEngineAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('main');
      brokenSchema = await server.createSchema('broken');
      pool = server.newPool(6);
      await applyAllMigrations(pool, schema);
      await createBrokenLeaseView(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const harness = (
      getPool: () => Pool = () => pool,
    ): EngineContractHarness => ({
      port: () =>
        new PostgresQuestProvisionalScoreEngineAdapter(getPool(), schema),
      reset: async () => {
        await getPool().query(`
          TRUNCATE
            "${schema}".quest_conversion_score_events,
            "${schema}".quest_conversion_score_states,
            "${schema}".quest_user_score_projections,
            "${schema}".quest_provisional_score_leases,
            "${schema}".offers,
            "${schema}".points,
            "${schema}".conversions,
            "${schema}".quests
          CASCADE
        `);
      },
      seed: async (collection, rows) =>
        seedEngineCollection(getPool(), schema, collection, rows),
      rows: async (collection) =>
        readEngineCollection(getPool(), schema, collection),
      transactions: () => new PostgresTransactionAdapter(getPool()),
      broken: (fault) =>
        createFaultyEngineAdapter(getPool(), schema, brokenSchema, fault),
      isStoreFailure: (error) =>
        error instanceof Error &&
        (error.message === ENGINE_STORE_DOWN ||
          typeof (error as { code?: unknown }).code === 'string'),
      capabilities: {
        questNameField: 'name',
      },
    });

    describeEnginePortContract('PostgreSQL', () => harness());

    describeZones(`with database TimeZone=${ZONE}`, () => {
      let zonePool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonePool = server.newPool(6);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeEnginePortContract(`PostgreSQL (${ZONE})`, () =>
        harness(() => zonePool),
      );
    });
  },
);
