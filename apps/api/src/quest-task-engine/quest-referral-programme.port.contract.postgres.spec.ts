import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeQuestReferralProgrammePortContract,
  type QuestReferralProgrammeHarness,
} from './quest-referral-programme.port.contract';
import { PostgresQuestReferralProgrammeAdapter } from './quest-referral-programme.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[quest-referral-programme postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): PgConnection {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
  };
}

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  const qSchema = `"${brokenSchema}"`;
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS ${qSchema};
    CREATE VIEW ${qSchema}.referralprogrammes AS
    SELECT (1 / 0)::text AS id,
           NULL::text AS cash_tag_en, NULL::text AS cash_tag_th,
           NULL::text AS cash_lead_en, NULL::text AS cash_lead_th,
           NULL::text AS cash_body_en, NULL::text AS cash_body_th,
           NULL::text AS cash_fine_en, NULL::text AS cash_fine_th,
           NULL::numeric AS inviter_reward_percent,
           NULL::numeric AS inviter_max_cap,
           NULL::integer AS inviter_max_conversions,
           NULL::integer AS friend_purchase_window_days,
           NULL::boolean AS referral_bonus_enabled,
           NULL::boolean AS referral_bonus_paused,
           NULL::timestamptz AS inviter_bonus_started_at,
           NULL::timestamptz AS referral_v2_started_at,
           NULL::timestamptz AS bonus_period_starts_at,
           NULL::timestamptz AS bonus_period_ends_at,
           NULL::integer AS bonus_period_max_conversions,
           NULL::numeric AS bonus_period_max_cap,
           NULL::text AS singleton_key,
           NULL::text AS updated_by,
           NULL::timestamptz AS created_at,
           NULL::timestamptz AS updated_at,
           NULL::integer AS version,
           NULL::jsonb AS extra
    WHERE (1 / 0) = 0;
  `);
}

function harness(
  getPool: () => Pool,
  schema: string,
  brokenSchema: string,
): QuestReferralProgrammeHarness {
  const table = pgTable('referralprogrammes', schema);
  const exec = () => toPgPoolExecutor(getPool());

  return {
    port: () => new PostgresQuestReferralProgrammeAdapter(getPool(), schema),
    brokenPort: () =>
      new PostgresQuestReferralProgrammeAdapter(getPool(), brokenSchema),
    brokenErrorMatch: { code: '42703' },
    reset: async () => {
      await exec().execute(pgSql`TRUNCATE TABLE ${table} RESTART IDENTITY`);
    },
    seed: async (rows) => {
      for (const row of rows) {
        const idHex =
          row._id instanceof Types.ObjectId
            ? row._id.toHexString()
            : String(row._id).toLowerCase();

        const extra: Record<string, unknown> = {};
        const putOrExtra = (key: string, ok: boolean): unknown => {
          const val = row[key];
          if (val === undefined) return null;
          if (ok) return val;
          extra[key] = val;
          return null;
        };

        const inviterPercent = putOrExtra(
          'inviter_reward_percent',
          typeof row.inviter_reward_percent === 'number',
        );
        const windowDays = putOrExtra(
          'friend_purchase_window_days',
          typeof row.friend_purchase_window_days === 'number' &&
            Number.isInteger(row.friend_purchase_window_days),
        );
        const bonusEnabled = putOrExtra(
          'referral_bonus_enabled',
          typeof row.referral_bonus_enabled === 'boolean',
        );
        const bonusPaused = putOrExtra(
          'referral_bonus_paused',
          typeof row.referral_bonus_paused === 'boolean',
        );
        const v2Started = putOrExtra(
          'referral_v2_started_at',
          row.referral_v2_started_at instanceof Date,
        );
        const singletonKey =
          typeof row.singleton_key === 'string' ? row.singleton_key : null;

        const known = new Set([
          '_id',
          'inviter_reward_percent',
          'friend_purchase_window_days',
          'referral_bonus_enabled',
          'referral_bonus_paused',
          'referral_v2_started_at',
          'singleton_key',
        ]);
        for (const [k, v] of Object.entries(row)) {
          if (!known.has(k) && v !== undefined) {
            extra[k] = v;
          }
        }

        await exec().execute(pgSql`
          INSERT INTO ${table} (
            id, singleton_key,
            inviter_reward_percent, friend_purchase_window_days,
            referral_bonus_enabled, referral_bonus_paused,
            referral_v2_started_at, extra
          ) VALUES (
            ${idHex},
            ${singletonKey},
            ${inviterPercent !== null ? String(inviterPercent) : null}::numeric,
            ${windowDays as number | null}::integer,
            ${bonusEnabled as boolean | null},
            ${bonusPaused as boolean | null},
            ${v2Started instanceof Date ? v2Started.toISOString() : null}::timestamptz,
            ${Object.keys(extra).length > 0 ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      }
    },
    rows: async () => {
      const stored = await exec().query<Record<string, unknown>>(pgSql`
        SELECT id, singleton_key,
               inviter_reward_percent, friend_purchase_window_days,
               referral_bonus_enabled, referral_bonus_paused,
               ${pgRaw(`to_char(referral_v2_started_at AT TIME ZONE 'UTC', ${UTC_FMT}) AS referral_v2_started_at`)},
               extra
        FROM ${table}
        ORDER BY ctid ASC
      `);
      return stored.map((row) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(String(row.id)),
        };
        if (row.singleton_key !== null) out.singleton_key = row.singleton_key;
        if (row.inviter_reward_percent !== null) {
          out.inviter_reward_percent = Number(row.inviter_reward_percent);
        }
        if (row.friend_purchase_window_days !== null) {
          out.friend_purchase_window_days = row.friend_purchase_window_days;
        }
        if (row.referral_bonus_enabled !== null) {
          out.referral_bonus_enabled = row.referral_bonus_enabled;
        }
        if (row.referral_bonus_paused !== null) {
          out.referral_bonus_paused = row.referral_bonus_paused;
        }
        if (typeof row.referral_v2_started_at === 'string') {
          out.referral_v2_started_at = new Date(row.referral_v2_started_at);
        }
        if (
          row.extra &&
          typeof row.extra === 'object' &&
          !Array.isArray(row.extra)
        ) {
          for (const [k, v] of Object.entries(
            row.extra as Record<string, unknown>,
          )) {
            out[k] = v;
          }
        }
        return out;
      });
    },
  };
}

describePostgres(
  'PostgresQuestReferralProgrammeAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schema = `quest_ref_prog_pg_${process.pid}_${randomBytes(4).toString('hex')}`;
    const brokenSchema = `${schema}_broken`;
    let pg: TestPostgres;
    let pool: Pool;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(4);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await applyAllMigrations(pool, schema);
      await createBrokenView(pool, brokenSchema);
    });

    afterAll(async () => {
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
    });

    describeQuestReferralProgrammePortContract('postgres', () =>
      harness(() => pool, schema, brokenSchema),
    );

    describeZones(`in TimeZone=${ZONE}`, () => {
      let tzPool: PgConnection;
      beforeAll(() => {
        tzPool = makeSchemaPool(pool, schema, ZONE);
      });

      it('preserves UTC Date values on referral_v2_started_at regardless of session TimeZone', async () => {
        const h = harness(() => pool, schema, brokenSchema);
        await h.reset();
        const line = new Date('2026-10-01T03:00:00.000Z');
        await h.seed([
          {
            _id: new Types.ObjectId('000000000000000000000041'),
            referral_v2_started_at: line,
          },
        ]);

        const adapter = new PostgresQuestReferralProgrammeAdapter(
          tzPool,
          schema,
        );
        const row = await adapter.readProgramme();
        expect(row?.referral_v2_started_at).toEqual(line);
      });
    });
  },
);
