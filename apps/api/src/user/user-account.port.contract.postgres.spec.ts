import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeUserAccountPortContract,
  type UserAccountContractHarness,
} from './user-account.port.contract';
import {
  decodeUserRow,
  insertEncodedUserRow,
  PostgresUserAccountAdapter,
} from './user-account.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[user-account postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function installBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".users AS
    SELECT
      ''::text COLLATE "C" AS id,
      0::bigint AS seq,
      0::integer AS version,
      '{}'::text[] COLLATE "C" AS stored_null_keys,
      0::bigint AS withdraw_lock_seq,
      0::bigint AS quest_task_award_lock_seq,
      0::bigint AS session_version,
      ''::text COLLATE "C" AS session_version_text,
      NULL::timestamptz AS sessions_revoked_at,
      ''::text AS address,
      ''::text AS id_crossmint,
      ''::text COLLATE "C" AS id_firebase,
      ''::text COLLATE "C" AS email,
      ''::text AS username,
      ''::text AS id_twitter,
      ''::text AS country,
      ''::text COLLATE "C" AS country_kind,
      NULL::jsonb AS country_raw,
      ''::text AS market,
      ''::text AS locale,
      ''::text COLLATE "C" AS locale_kind,
      NULL::jsonb AS locale_raw,
      ''::text AS privilege,
      ''::text COLLATE "C" AS mobile,
      ''::text COLLATE "C" AS phone,
      ''::text COLLATE "C" AS wallet_address,
      ''::text COLLATE "C" AS verified_phone_e164,
      ''::text COLLATE "C" AS verified_phone_e164_kind,
      NULL::jsonb AS verified_phone_e164_raw,
      ''::text AS birthdate,
      ''::text AS gender,
      ''::text AS provider,
      false::boolean AS disabled,
      ''::text COLLATE "C" AS disabled_text,
      ''::text COLLATE "C" AS disabled_kind,
      ''::text COLLATE "C" AS id_telegram,
      false::boolean AS wallet_frozen,
      NULL::timestamptz AS wallet_frozen_at,
      ''::text AS wallet_frozen_by,
      ''::text AS referred_by,
      ''::text COLLATE "C" AS referred_by_kind,
      NULL::jsonb AS referred_by_raw,
      0::integer AS referral_window_days,
      false::boolean AS referral_bonus_eligible,
      ''::text COLLATE "C" AS referral_code,
      0::numeric AS credit_score,
      ''::text AS credit_tier,
      ''::text COLLATE "C" AS revenuecat_app_user_id,
      ''::text AS membership_tier,
      ''::text COLLATE "C" AS id_line,
      ''::text COLLATE "C" AS id_google,
      ''::text COLLATE "C" AS id_facebook,
      ''::text COLLATE "C" AS id_password,
      '{}'::text[] AS retired_password_uids,
      '{}'::text[] AS firebase_phone_uids,
      false::boolean AS email_verified,
      NULL::jsonb AS email_verified_raw,
      NULL::timestamptz AS email_linked_at,
      NULL::timestamptz AS email_undeliverable_at,
      ''::text AS email_undeliverable_reason,
      ''::text AS email_undeliverable_fingerprint,
      NULL::timestamptz AS email_undeliverable_cleared_at,
      ''::text AS legal_address,
      ''::text AS state,
      ''::text AS city,
      ''::text AS zip,
      ''::text AS email_mcb,
      NULL::timestamptz AS mycashback_linked_at,
      ''::text AS mycashback_linked_by,
      NULL::timestamptz AS mycashback_link_released_at,
      ''::text COLLATE "C" AS mycashback_linked_ids_kind,
      NULL::jsonb AS mycashback_linked_ids_raw,
      ''::text AS avatar_url,
      NULL::jsonb AS consent,
      NULL::timestamptz AS age_attested_at,
      ''::text AS terms_version_accepted,
      ''::text AS terms_content_sha256_accepted,
      NULL::timestamptz AS terms_accepted_at,
      NULL::timestamptz AS deletion_requested_at,
      NULL::timestamptz AS deletion_scheduled_for,
      NULL::jsonb AS deletion_scheduled_for_raw,
      ''::text COLLATE "C" AS deletion_scheduled_for_kind,
      ''::text COLLATE "C" AS deletion_scheduled_for_text,
      NULL::timestamptz AS anonymized_at,
      NULL::jsonb AS anonymized_at_raw,
      ''::text COLLATE "C" AS merged_into_user_id,
      NULL::jsonb AS merged_into_user_id_raw,
      '{}'::text[] AS merged_account_ids,
      NULL::jsonb AS merged_account_ids_raw,
      ''::text COLLATE "C" AS deletion_follows_user_id,
      ''::text AS firebase_uid_pending_delete,
      ''::text COLLATE "C" AS firebase_uid_pending_delete_kind,
      NULL::jsonb AS firebase_uid_pending_delete_raw,
      '{}'::text[] AS firebase_uids_pending_delete,
      ''::text COLLATE "C" AS firebase_uids_pending_delete_kind,
      NULL::jsonb AS firebase_uids_pending_delete_raw,
      '{}'::text[] AS firebase_phones_pending_lookup,
      NULL::timestamptz AS created_at,
      ''::text COLLATE "C" AS created_at_kind,
      NULL::jsonb AS created_at_raw,
      NULL::timestamptz AS updated_at,
      NULL::jsonb AS extra
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".user_mycashback_links AS
    SELECT
      ''::text COLLATE "C" AS user_id,
      0::integer AS array_index,
      ''::text COLLATE "C" AS mycashback_id
    WHERE (1 / 0) = 0
  `);
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): UserAccountContractHarness {
  const exec = toPgExecutor(pool);
  const usersTable = pgTable('users', schema);
  const linksTable = pgTable('user_mycashback_links', schema);
  const utc = (col: string, alias: string = col) =>
    `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${alias}`;

  return {
    port: () => new PostgresUserAccountAdapter(pool, schema),
    brokenPort: () => new PostgresUserAccountAdapter(pool, brokenSchema),
    brokenErrorMatch: { message: expect.any(String) },
    refusedWriteErrorMatch: { code: 'P0001' },
    reset: async () => {
      await exec.query(pgSql`TRUNCATE TABLE ${usersTable} CASCADE`);
    },
    seed: async (row) => {
      await insertEncodedUserRow(exec, usersTable, linksTable, row);
    },
    stored: async () => {
      const result = await pool.query(`
        SELECT
          u.id, u.seq, u.version, u.stored_null_keys,
          u.withdraw_lock_seq, u.quest_task_award_lock_seq,
          u.session_version, u.session_version_text,
          ${utc('u.sessions_revoked_at', 'sessions_revoked_at')},
          u.address, u.id_crossmint, u.id_firebase, u.email, u.username,
          u.id_twitter, u.country, u.country_kind, u.country_raw,
          u.market, u.locale, u.locale_kind, u.locale_raw,
          u.privilege, u.mobile, u.phone, u.wallet_address,
          u.verified_phone_e164, u.verified_phone_e164_kind, u.verified_phone_e164_raw,
          u.birthdate, u.gender, u.provider,
          u.disabled, u.disabled_text, u.disabled_kind,
          u.id_telegram, u.wallet_frozen,
          ${utc('u.wallet_frozen_at', 'wallet_frozen_at')},
          u.wallet_frozen_by, u.referred_by, u.referred_by_kind, u.referred_by_raw,
          u.referral_window_days, u.referral_bonus_eligible, u.referral_code,
          u.credit_score, u.credit_tier, u.revenuecat_app_user_id, u.membership_tier,
          u.id_line, u.id_google, u.id_facebook, u.id_password,
          u.retired_password_uids, u.firebase_phone_uids,
          u.email_verified, u.email_verified_raw,
          ${utc('u.email_linked_at', 'email_linked_at')},
          ${utc('u.email_undeliverable_at', 'email_undeliverable_at')},
          u.email_undeliverable_reason, u.email_undeliverable_fingerprint,
          ${utc('u.email_undeliverable_cleared_at', 'email_undeliverable_cleared_at')},
          u.legal_address, u.state, u.city, u.zip, u.email_mcb,
          ${utc('u.mycashback_linked_at', 'mycashback_linked_at')},
          u.mycashback_linked_by,
          ${utc('u.mycashback_link_released_at', 'mycashback_link_released_at')},
          u.mycashback_linked_ids_kind, u.mycashback_linked_ids_raw,
          u.avatar_url, u.consent,
          ${utc('u.age_attested_at', 'age_attested_at')},
          u.terms_version_accepted, u.terms_content_sha256_accepted,
          ${utc('u.terms_accepted_at', 'terms_accepted_at')},
          ${utc('u.deletion_requested_at', 'deletion_requested_at')},
          ${utc('u.deletion_scheduled_for', 'deletion_scheduled_for')},
          u.deletion_scheduled_for_raw, u.deletion_scheduled_for_kind, u.deletion_scheduled_for_text,
          ${utc('u.anonymized_at', 'anonymized_at')},
          u.anonymized_at_raw, u.merged_into_user_id, u.merged_into_user_id_raw,
          u.merged_account_ids, u.merged_account_ids_raw,
          u.deletion_follows_user_id,
          u.firebase_uid_pending_delete, u.firebase_uid_pending_delete_kind, u.firebase_uid_pending_delete_raw,
          u.firebase_uids_pending_delete, u.firebase_uids_pending_delete_kind, u.firebase_uids_pending_delete_raw,
          u.firebase_phones_pending_lookup,
          ${utc('u.created_at', 'created_at')},
          u.created_at_kind, u.created_at_raw,
          ${utc('u.updated_at', 'updated_at')},
          u.extra,
          lagg.mycashback_link_ids
        FROM "${schema}".users u
        LEFT JOIN LATERAL (
          SELECT array_agg(l.mycashback_id ORDER BY l.array_index ASC) AS mycashback_link_ids
          FROM "${schema}".user_mycashback_links l
          WHERE l.user_id = u.id
        ) lagg ON TRUE
        ORDER BY u.seq ASC NULLS LAST, u.id ASC
      `);
      return result.rows.map((row) =>
        decodeUserRow(row as Parameters<typeof decodeUserRow>[0]),
      );
    },
    refuseScheduleWrites: async (run) => {
      await pool.query(`
        CREATE OR REPLACE FUNCTION "${schema}".refuse_user_schedule_write()
        RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'refused schedule write' USING ERRCODE = 'P0001';
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER refuse_schedule_write_trg
          BEFORE INSERT OR UPDATE ON "${schema}".users
          FOR EACH ROW
          EXECUTE FUNCTION "${schema}".refuse_user_schedule_write();
      `);
      try {
        await run();
      } finally {
        await pool.query(`
          DROP TRIGGER IF EXISTS refuse_schedule_write_trg ON "${schema}".users;
          DROP FUNCTION IF EXISTS "${schema}".refuse_user_schedule_write();
        `);
      }
    },
  };
}

describePostgres(
  'PostgresUserAccountAdapter on PostgreSQL (#6399 Part 7a)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('uapmain');
      brokenSchema = await server.createSchema('uapbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await installBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses an invalid schema name', () => {
      expect(
        () =>
          new PostgresUserAccountAdapter({} as PgPoolConnection, 'bad-schema!'),
      ).toThrow(/schema/i);
    });

    describe('contract assertions', () => {
      let inner: UserAccountContractHarness;
      beforeAll(() => {
        inner = createHarness(pool, schema, brokenSchema);
      });
      describeUserAccountPortContract('PostgreSQL', {
        port: () => inner.port(),
        brokenPort: () => inner.brokenPort(),
        brokenErrorMatch: { message: expect.any(String) },
        refusedWriteErrorMatch: { code: 'P0001' },
        reset: () => inner.reset(),
        seed: (row) => inner.seed(row),
        stored: () => inner.stored(),
        refuseScheduleWrites: (run) => inner.refuseScheduleWrites(run),
      });
    });

    describeZones(`with database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const res = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (res.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(4);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      let zonedInner: UserAccountContractHarness;
      beforeAll(() => {
        zonedInner = createHarness(zonedPool, schema, brokenSchema);
      });
      describeUserAccountPortContract(`PostgreSQL (${ZONE})`, {
        port: () => zonedInner.port(),
        brokenPort: () => zonedInner.brokenPort(),
        brokenErrorMatch: { message: expect.any(String) },
        refusedWriteErrorMatch: { code: 'P0001' },
        reset: () => zonedInner.reset(),
        seed: (row) => zonedInner.seed(row),
        stored: () => zonedInner.stored(),
        refuseScheduleWrites: (run) => zonedInner.refuseScheduleWrites(run),
      });
    });
  },
);
