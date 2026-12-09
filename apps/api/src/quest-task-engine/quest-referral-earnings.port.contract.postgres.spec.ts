import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgPoolExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeQuestReferralEarningsPortContract,
  type QuestReferralEarningsHarness,
  type QuestReferralEarningsSeed,
} from './quest-referral-earnings.port.contract';
import { PostgresQuestReferralEarningsAdapter } from './quest-referral-earnings.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[quest-referral-earnings postgres spec] skipped: ${skipReason}`,
  );
}

function toHexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value).toLowerCase();
}

function serializeTasks(tasks: unknown): unknown {
  if (!Array.isArray(tasks)) return tasks;
  return tasks.map((task) => {
    if (!task || typeof task !== 'object') return task;
    const copy = { ...(task as Record<string, unknown>) };
    if (copy.offer instanceof Types.ObjectId) {
      copy.offer = copy.offer.toHexString();
    }
    return copy;
  });
}

function harness(
  getPool: () => Pool,
  schema: string,
  brokenSchema: string,
): QuestReferralEarningsHarness {
  const questsTable = pgTable('quests', schema);
  const offersTable = pgTable('offers', schema);
  const usersTable = pgTable('users', schema);
  const progressTable = pgTable('quest_task_progress', schema);
  const exec = () => toPgPoolExecutor(getPool());

  return {
    port: () => new PostgresQuestReferralEarningsAdapter(getPool(), schema),
    brokenPort: () =>
      new PostgresQuestReferralEarningsAdapter(getPool(), brokenSchema),
    brokenErrorMatch: { code: '42703' },
    reset: async () => {
      await exec().execute(
        pgSql`TRUNCATE TABLE ${progressTable}, ${questsTable}, ${offersTable}, ${usersTable} RESTART IDENTITY CASCADE`,
      );
    },
    seed: async (rows: QuestReferralEarningsSeed) => {
      for (const offer of rows.offers ?? []) {
        await exec().execute(pgSql`
          INSERT INTO ${offersTable} (id, offer_id, countries_iso, countries)
          VALUES (
            ${toHexId(offer._id)},
            ${String(offer.offer_id ?? toHexId(offer._id))},
            ${offer.countries_iso !== undefined ? JSON.stringify(offer.countries_iso) : null}::jsonb,
            ${(offer.countries as string | undefined) ?? null}
          )
        `);
      }

      for (const quest of rows.quests ?? []) {
        const rewardCaps = quest.reward_caps as
          Record<string, unknown> | undefined;
        const maxRef = rewardCaps?.max_referrals_per_user;
        const maxRefIsInt =
          typeof maxRef === 'number' && Number.isInteger(maxRef);

        await exec().execute(pgSql`
          INSERT INTO ${questsTable} (
            id,
            status,
            start_date,
            end_date,
            name,
            reward_caps_max_referrals_per_user,
            reward_caps_max_referrals_per_user_kind,
            reward_caps_max_referrals_per_user_raw,
            tasks
          )
          VALUES (
            ${toHexId(quest._id)},
            ${(quest.status as string | undefined) ?? null},
            ${(quest.start_date as Date | undefined) ?? null},
            ${(quest.end_date as Date | undefined) ?? null},
            ${(quest.name as string | undefined) ?? null},
            ${maxRefIsInt ? maxRef : null},
            ${maxRef !== undefined && !maxRefIsInt ? 'raw' : null},
            ${maxRef !== undefined && !maxRefIsInt ? JSON.stringify(maxRef) : null}::jsonb,
            ${quest.tasks !== undefined ? JSON.stringify(serializeTasks(quest.tasks)) : null}::jsonb
          )
        `);
      }

      for (const user of rows.users ?? []) {
        const hasUsername = Object.prototype.hasOwnProperty.call(
          user,
          'username',
        );
        const usernameIsString = typeof user.username === 'string';
        const hasPhone = Object.prototype.hasOwnProperty.call(
          user,
          'verified_phone_e164',
        );
        const phoneIsNull = hasPhone && user.verified_phone_e164 === null;

        await exec().execute(pgSql`
          INSERT INTO ${usersTable} (
            id,
            id_firebase,
            username,
            username_kind,
            username_raw,
            referred_by,
            created_at,
            verified_phone_e164,
            verified_phone_e164_kind
          )
          VALUES (
            ${toHexId(user._id)},
            ${String(user.id_firebase ?? `fb-${toHexId(user._id)}`)},
            ${hasUsername && usernameIsString ? user.username : null},
            ${hasUsername && !usernameIsString ? 'raw' : null},
            ${hasUsername && !usernameIsString ? JSON.stringify(user.username) : null}::jsonb,
            ${(user.referred_by as string | undefined) ?? null},
            ${(user.createdAt as Date | undefined) ?? null},
            ${typeof user.verified_phone_e164 === 'string' ? user.verified_phone_e164 : null},
            ${phoneIsNull ? 'null' : null}
          )
        `);
      }

      for (const row of rows.progress ?? []) {
        const absentKeys: string[] = [];
        const nullKeys: string[] = [];
        for (const key of [
          'beneficiary_user_id',
          'referee_user_id',
          'progress_scope_key',
          'active_award',
          'award_epoch',
          'cap_reason',
          'active_awarded_points',
        ]) {
          if (
            !Object.prototype.hasOwnProperty.call(row, key) ||
            row[key] === undefined
          ) {
            absentKeys.push(key);
          } else if (row[key] === null) {
            nullKeys.push(key);
          }
        }

        const questIsString = typeof row.quest_id === 'string';
        const extra = questIsString ? { quest_id_kind: 'string' } : null;

        const activeAwardIsBool = typeof row.active_award === 'boolean';
        const awardEpochIsInt =
          typeof row.award_epoch === 'number' &&
          Number.isInteger(row.award_epoch);
        const activePointsIsNum =
          typeof row.active_awarded_points === 'number' &&
          Number.isFinite(row.active_awarded_points);

        await exec().execute(pgSql`
          INSERT INTO ${progressTable} (
            id,
            quest_id,
            task_key,
            progress_scope_key,
            beneficiary_user_id,
            referee_user_id,
            task_type,
            current_value,
            target_value,
            completed,
            active_award,
            active_award_kind,
            active_award_raw,
            award_epoch,
            award_epoch_kind,
            award_epoch_raw,
            cap_reason,
            active_awarded_points,
            active_awarded_points_kind,
            active_awarded_points_raw,
            active_gogopass_bonus_points,
            cap_reached,
            config_revision,
            stored_absent_keys,
            stored_null_keys,
            extra
          )
          VALUES (
            ${toHexId(row._id)},
            ${toHexId(row.quest_id)},
            ${String(row.task_key ?? 'task_friend_referral_001')},
            ${String(row.progress_scope_key ?? `scope:${toHexId(row._id)}`)},
            ${row.beneficiary_user_id ? toHexId(row.beneficiary_user_id) : '000000000000000000000000'},
            ${row.referee_user_id ? toHexId(row.referee_user_id) : null},
            ${String(row.task_type ?? 'friend_referral')},
            ${1},
            ${1},
            ${true},
            ${activeAwardIsBool ? row.active_award : true},
            ${row.active_award !== undefined && row.active_award !== null && !activeAwardIsBool ? 'raw' : null},
            ${row.active_award !== undefined && row.active_award !== null && !activeAwardIsBool ? JSON.stringify(row.active_award) : null}::jsonb,
            ${awardEpochIsInt ? row.award_epoch : 0},
            ${row.award_epoch !== undefined && row.award_epoch !== null && !awardEpochIsInt ? 'raw' : null},
            ${row.award_epoch !== undefined && row.award_epoch !== null && !awardEpochIsInt ? JSON.stringify(row.award_epoch) : null}::jsonb,
            ${typeof row.cap_reason === 'string' ? row.cap_reason : null},
            ${activePointsIsNum ? String(row.active_awarded_points) : '0'},
            ${row.active_awarded_points !== undefined && row.active_awarded_points !== null && !activePointsIsNum ? 'raw' : null},
            ${row.active_awarded_points !== undefined && row.active_awarded_points !== null && !activePointsIsNum ? JSON.stringify(row.active_awarded_points) : null}::jsonb,
            ${'0'},
            ${Boolean(row.cap_reached ?? false)},
            ${1},
            ${absentKeys.length > 0 ? absentKeys : null}::text[],
            ${nullKeys.length > 0 ? nullKeys : null}::text[],
            ${extra ? JSON.stringify(extra) : null}::jsonb
          )
        `);
      }
    },
  };
}

describePostgres(
  'PostgresQuestReferralEarningsAdapter contract on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    const schema = `quest_ref_earn_${process.pid}_${randomBytes(4).toString('hex')}`;
    const brokenSchema = `${schema}_broken`;
    let pg: TestPostgres;
    let pool: Pool;

    beforeAll(async () => {
      pg = await startTestPostgres();
      pool = pg.newPool(4);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
      await applyAllMigrations(pool, schema);
      await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
      await pool.query(
        `CREATE OR REPLACE VIEW "${brokenSchema}".quests AS SELECT 1 AS broken`,
      );
      await pool.query(
        `CREATE OR REPLACE VIEW "${brokenSchema}".quest_task_progress AS SELECT 1 AS broken`,
      );
      await pool.query(
        `CREATE OR REPLACE VIEW "${brokenSchema}".users AS SELECT 1 AS broken`,
      );
    });

    afterAll(async () => {
      if (pool && brokenSchema) {
        await pool
          .query(`DROP SCHEMA IF EXISTS "${brokenSchema}" CASCADE`)
          .catch(() => undefined);
      }
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
    });

    describeQuestReferralEarningsPortContract('postgres', () =>
      harness(() => pool, schema, brokenSchema),
    );
  },
);
