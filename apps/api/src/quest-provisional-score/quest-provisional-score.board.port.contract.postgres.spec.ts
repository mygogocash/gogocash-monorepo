import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeBoardPortContract,
  type BoardCollection,
  type BoardContractHarness,
} from './quest-provisional-score.board.port.contract';
import { PostgresQuestProvisionalScoreBoardAdapter } from './quest-provisional-score.board.postgres.adapter';

/**
 * The board port's contract on real PostgreSQL 19, backed by `0030_quests.sql`,
 * `0005_core_users.sql`, and `0018_quest_provisional_score.sql`, plus a
 * non-UTC session TimeZone pin (`America/New_York`).
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[quest-provisional-score board postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

function hexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".quests AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS name,
           (1 / 0)::text AS reward_model,
           (1 / 0)::text AS status,
           (1 / 0)::text AS timezone,
           now() AS start_date,
           now() AS end_date,
           '[]'::jsonb AS tasks,
           '[]'::jsonb AS rewards,
           (1 / 0)::text AS provisional_scoring_policy,
           (1 / 0)::text AS provisional_scoring_state,
           1::int AS provisional_scoring_projection_version,
           now() AS provisional_scoring_window_start_at,
           now() AS provisional_scoring_window_end_exclusive_at,
           false AS provisional_scoring_window_end_exclusive_at_is_null,
           now() AS provisional_scoring_arrival_grace_end_at,
           now() AS provisional_scoring_frozen_at,
           1::int AS provisional_scoring_economics_epoch
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".users AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS id_firebase,
           (1 / 0)::text AS username
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_user_score_projections AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS quest_id,
           (1 / 0)::text AS user_id,
           1::int AS projection_version,
           0::numeric AS conversion_points,
           0::numeric AS merchant_bonus_points,
           0::numeric AS threshold_bonus_points,
           0::numeric AS referral_points,
           0::numeric AS social_points,
           0::numeric AS score,
           ARRAY[]::bigint[] AS active_merchant_ids,
           '0'::text AS source_high_water,
           '0'::text AS point_source_high_water,
           now() AS projected_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_provisional_score_jobs AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS job_key,
           (1 / 0)::text AS quest_id,
           (1 / 0)::text AS status,
           now() AS created_at,
           now() AS completed_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_provisional_score_leases AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS lease_key,
           now() AS expires_at,
           now() AS last_completed_at,
           false AS last_completed_at_stored,
           now() AS point_scan_completed_at,
           (1 / 0)::text AS last_completed_id,
           (1 / 0)::text AS reconciliation_high_water_id,
           now() AS last_reconciliation_at,
           now() AS backoff_until,
           0::int AS backoff_attempts,
           (1 / 0)::text AS last_error_code
    WHERE (1 / 0) = 0;
  `);
}

async function seedBoardCollection(
  pool: Pool,
  schema: string,
  collection: BoardCollection,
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
        const hasWindowEnd =
          scoring !== null && 'window_end_exclusive_at' in scoring;
        const windowEndIsNull =
          hasWindowEnd && scoring.window_end_exclusive_at === null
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
    case 'users':
      for (const row of rows) {
        const id = hexId(row._id);
        await pool.query(
          `INSERT INTO "${schema}".users (id, id_firebase, username) VALUES ($1, $2, $3)`,
          [id, row.id_firebase ?? `fb-${id}`, row.username ?? null],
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
            source_high_water, point_source_high_water, projected_at, created_at
          ) VALUES (
            $1, $2, $3, $4, $5::numeric, $6::numeric, $7::numeric,
            $8::numeric, $9::numeric, $10::numeric, $11::bigint[],
            $12, $13, $14::timestamptz, $15::timestamptz
          )
          `,
          [
            hexId(row._id),
            row.quest_id !== undefined ? hexId(row.quest_id) : null,
            row.user_id !== undefined ? hexId(row.user_id) : null,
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
            isoOrNull(row.createdAt),
          ],
        );
      }
      return;
    case 'jobs':
      for (const row of rows) {
        await pool.query(
          `
          INSERT INTO "${schema}".quest_provisional_score_jobs (
            id, job_key, quest_id, status, attempts,
            lease_expires_at_stored, available_at_stored,
            completed_at, created_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz
          )
          `,
          [
            hexId(row._id),
            row.job_key ?? `job-${hexId(row._id)}`,
            row.quest_id !== undefined ? hexId(row.quest_id) : null,
            row.status ?? null,
            row.attempts ?? null,
            row.lease_expires_at !== undefined,
            row.available_at !== undefined,
            isoOrNull(row.completed_at),
            isoOrNull(row.createdAt),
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
            reconciliation_high_water_id, last_reconciliation_at,
            backoff_until, backoff_attempts, last_error_code, created_at
          ) VALUES (
            $1, $2, $3, $4::timestamptz, $5, $6::timestamptz, $7,
            $8::timestamptz, $9, $10, $11::timestamptz, $12::timestamptz,
            $13, $14, $15::timestamptz
          )
          `,
          [
            hexId(row._id),
            row.lease_key ?? null,
            row.owner_token ?? null,
            isoOrNull(row.expires_at),
            row.expires_at !== undefined,
            isoOrNull(row.last_completed_at),
            row.last_completed_at !== undefined,
            isoOrNull(row.point_scan_completed_at),
            row.last_completed_id !== undefined
              ? hexId(row.last_completed_id)
              : null,
            row.reconciliation_high_water_id !== undefined
              ? hexId(row.reconciliation_high_water_id)
              : null,
            isoOrNull(row.last_reconciliation_at),
            isoOrNull(row.backoff_until),
            row.backoff_attempts ?? null,
            row.last_error_code ?? null,
            isoOrNull(row.createdAt),
          ],
        );
      }
      return;
  }
}

describePostgres(
  'PostgresQuestProvisionalScoreBoardAdapter on PostgreSQL 19',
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
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const harness = (
      getPool: () => Pool = () => pool,
    ): BoardContractHarness => ({
      port: () =>
        new PostgresQuestProvisionalScoreBoardAdapter(getPool(), schema),
      reset: async () => {
        await getPool().query(`
          TRUNCATE
            "${schema}".quest_provisional_score_leases,
            "${schema}".quest_provisional_score_jobs,
            "${schema}".quest_user_score_projections,
            "${schema}".quests,
            "${schema}".users
          CASCADE
        `);
      },
      seed: async (collection, rows) =>
        seedBoardCollection(getPool(), schema, collection, rows),
      brokenPort: () =>
        new PostgresQuestProvisionalScoreBoardAdapter(getPool(), brokenSchema),
      isStoreFailure: (error) =>
        error instanceof Error &&
        typeof (error as { code?: unknown }).code === 'string',
      capabilities: {
        questNameField: 'name',
        omitFrozenAtNull: true,
        skipStringScoreDecoy: true,
        skipNullUserIdSeed: true,
      },
    });

    describeBoardPortContract('PostgreSQL', () => harness());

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
        zonePool = server.newPool(4);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeBoardPortContract(`PostgreSQL (${ZONE})`, () =>
        harness(() => zonePool),
      );
    });
  },
);
