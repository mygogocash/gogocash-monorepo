import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAccountRegistrationPortContract,
  type AccountRegistrationContractHarness,
} from './account-registration.port.contract';
import { PostgresAccountRegistrationAdapter } from './account-registration.postgres.adapter';
import {
  toObjectIdHex,
  utcDateBind,
  utcDateOrNullBind,
} from './quest-task-engine.postgres.helpers';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[account-registration postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".users AS
    SELECT (1 / 0)::text AS id,
           NULL::bigint AS withdraw_lock_seq,
           NULL::bigint AS quest_task_award_lock_seq,
           NULL::bigint AS session_version,
           now() AS sessions_revoked_at,
           (1 / 0)::text AS address,
           (1 / 0)::text AS id_crossmint,
           (1 / 0)::text AS id_firebase,
           (1 / 0)::text AS email,
           (1 / 0)::text AS username,
           (1 / 0)::text AS id_twitter,
           (1 / 0)::text AS country,
           (1 / 0)::text AS market,
           (1 / 0)::text AS locale,
           (1 / 0)::text AS privilege,
           (1 / 0)::text AS mobile,
           (1 / 0)::text AS phone,
           (1 / 0)::text AS wallet_address,
           (1 / 0)::text AS verified_phone_e164,
           (1 / 0)::text AS birthdate,
           (1 / 0)::text AS gender,
           (1 / 0)::text AS provider,
           false AS disabled,
           (1 / 0)::text AS id_telegram,
           false AS wallet_frozen,
           now() AS wallet_frozen_at,
           (1 / 0)::text AS wallet_frozen_by,
           (1 / 0)::text AS referred_by,
           0::int AS referral_window_days,
           false AS referral_bonus_eligible,
           (1 / 0)::text AS referral_code,
           0::numeric AS credit_score,
           (1 / 0)::text AS credit_tier,
           (1 / 0)::text AS revenuecat_app_user_id,
           (1 / 0)::text AS membership_tier,
           (1 / 0)::text AS id_line,
           (1 / 0)::text AS id_google,
           (1 / 0)::text AS id_facebook,
           (1 / 0)::text AS id_password,
           ARRAY[]::text[] AS retired_password_uids,
           ARRAY[]::text[] AS firebase_phone_uids,
           false AS email_verified,
           now() AS email_linked_at,
           now() AS email_undeliverable_at,
           (1 / 0)::text AS email_undeliverable_reason,
           (1 / 0)::text AS email_undeliverable_fingerprint,
           now() AS email_undeliverable_cleared_at,
           (1 / 0)::text AS legal_address,
           (1 / 0)::text AS state,
           (1 / 0)::text AS city,
           (1 / 0)::text AS zip,
           (1 / 0)::text AS email_mcb,
           now() AS mycashback_linked_at,
           (1 / 0)::text AS mycashback_linked_by,
           now() AS mycashback_link_released_at,
           (1 / 0)::text AS avatar_url,
           '{}'::jsonb AS consent,
           now() AS age_attested_at,
           (1 / 0)::text AS terms_version_accepted,
           (1 / 0)::text AS terms_content_sha256_accepted,
           now() AS terms_accepted_at,
           now() AS deletion_requested_at,
           now() AS deletion_scheduled_for,
           now() AS anonymized_at,
           (1 / 0)::text AS merged_into_user_id,
           ARRAY[]::text[] AS merged_account_ids,
           (1 / 0)::text AS deletion_follows_user_id,
           (1 / 0)::text AS firebase_uid_pending_delete,
           ARRAY[]::text[] AS firebase_uids_pending_delete,
           ARRAY[]::text[] AS firebase_phones_pending_lookup,
           now() AS created_at,
           now() AS updated_at,
           '{}'::jsonb AS extra
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".terms_acceptances AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS version,
           (1 / 0)::text AS content_sha256,
           now() AS accepted_at,
           (1 / 0)::text AS source
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".terms_decisions AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS version,
           (1 / 0)::text AS content_sha256,
           (1 / 0)::text AS decision,
           now() AS decided_at,
           (1 / 0)::text AS source
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_account_transitions AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS transition_id,
           (1 / 0)::text AS user_id,
           1::int AS version,
           (1 / 0)::text AS registration_source,
           (1 / 0)::text AS referrer_id,
           now() AS occurred_at,
           (1 / 0)::text AS payload_hash,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quest_outbox AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS source_type,
           (1 / 0)::text AS source_event_id,
           (1 / 0)::text AS aggregate_id,
           (1 / 0)::text AS event_type,
           1::int AS transition_version,
           now() AS occurred_at,
           '{}'::jsonb AS payload,
           (1 / 0)::text AS status,
           0::int AS attempts,
           now() AS available_at,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;
  `);
}

function oidJson(hex: string): { $oid: string } {
  return { $oid: hex };
}

function dateJson(iso: string): { $date: string } {
  return { $date: iso };
}

describePostgres('PostgresAccountRegistrationAdapter on PostgreSQL 19', () => {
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
    useDirect = false,
  ): AccountRegistrationContractHarness => ({
    port: () => new PostgresAccountRegistrationAdapter(getPool(), schema),
    brokenPort: () =>
      new PostgresAccountRegistrationAdapter(getPool(), brokenSchema),
    reset: async () => {
      await getPool().query(`
          TRUNCATE
            "${schema}".users,
            "${schema}".terms_acceptances,
            "${schema}".terms_decisions,
            "${schema}".quest_account_transitions,
            "${schema}".quest_outbox
          CASCADE
        `);
    },
    seedUser: async (row) => {
      const adapter = new PostgresAccountRegistrationAdapter(getPool(), schema);
      await adapter.createUser(row, null);
    },
    seedTerms: async (row) => {
      const table = pgTable('terms_acceptances', schema);
      const id = new Types.ObjectId().toHexString();
      const acceptedAt = row.accepted_at as Date | string;
      await getPool().query(
        pgSql`
            INSERT INTO ${table} (
              id, user_id, version, content_sha256, accepted_at, source
            ) VALUES (
              ${id},
              ${toObjectIdHex(row.user_id)},
              ${String(row.version)},
              ${String(row.content_sha256)},
              ${utcDateBind(acceptedAt)},
              ${(row.source as string | undefined) ?? null}
            )
          `.compile(),
      );
      void utcDateOrNullBind;
    },
    stored: async () => {
      const [usersRes, termsRes, decisionsRes, transitionsRes, outboxRes] =
        await Promise.all([
          getPool().query<{
            id: string;
            id_firebase: string;
            email: string | null;
            mobile: string | null;
            referred_by: string | null;
            terms_accepted_at_iso: string | null;
            sessions_revoked_at_iso: string | null;
          }>(`
              SELECT
                id,
                id_firebase,
                email,
                mobile,
                referred_by,
                to_char(terms_accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS terms_accepted_at_iso,
                to_char(sessions_revoked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS sessions_revoked_at_iso
              FROM "${schema}".users
              ORDER BY id ASC
            `),
          getPool().query<{
            user_id: string;
            version: string;
            content_sha256: string;
            accepted_at_iso: string;
            source: string | null;
          }>(`
              SELECT
                user_id,
                version,
                content_sha256,
                to_char(accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS accepted_at_iso,
                source
              FROM "${schema}".terms_acceptances
              ORDER BY id ASC
            `),
          getPool().query<{
            user_id: string;
            version: string;
            content_sha256: string;
            decision: string;
            decided_at_iso: string;
            source: string;
          }>(`
              SELECT
                user_id,
                version,
                content_sha256,
                decision,
                to_char(decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS decided_at_iso,
                source
              FROM "${schema}".terms_decisions
              ORDER BY id ASC
            `),
          getPool().query<{
            transition_id: string;
            user_id: string;
            referrer_id: string | null;
            version: number;
            registration_source: string;
            occurred_at_iso: string;
            payload_hash: string;
          }>(`
              SELECT
                transition_id,
                user_id,
                referrer_id,
                version,
                registration_source,
                to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at_iso,
                payload_hash
              FROM "${schema}".quest_account_transitions
              ORDER BY id ASC
            `),
          getPool().query<{
            source_type: string;
            source_event_id: string;
            aggregate_id: string;
            event_type: string;
            transition_version: number;
            occurred_at_iso: string;
            payload: Record<string, unknown>;
            status: string;
            attempts: number;
            available_at_iso: string | null;
          }>(`
              SELECT
                source_type,
                source_event_id,
                aggregate_id,
                event_type,
                transition_version,
                to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at_iso,
                payload,
                status,
                attempts,
                to_char(available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS available_at_iso
              FROM "${schema}".quest_outbox
              ORDER BY id ASC
            `),
        ]);

      return {
        users: usersRes.rows.map((row) => ({
          _id: oidJson(row.id),
          id_firebase: row.id_firebase,
          ...(row.email !== null ? { email: row.email } : {}),
          ...(row.mobile !== null ? { mobile: row.mobile } : {}),
          ...(row.referred_by !== null ? { referred_by: row.referred_by } : {}),
          ...(row.terms_accepted_at_iso
            ? { terms_accepted_at: dateJson(row.terms_accepted_at_iso) }
            : {}),
          ...(row.sessions_revoked_at_iso
            ? { sessions_revoked_at: dateJson(row.sessions_revoked_at_iso) }
            : {}),
        })),
        terms: termsRes.rows.map((row) => ({
          user_id: oidJson(row.user_id),
          version: row.version,
          content_sha256: row.content_sha256,
          accepted_at: dateJson(row.accepted_at_iso),
          ...(row.source !== null ? { source: row.source } : {}),
        })),
        decisions: decisionsRes.rows.map((row) => ({
          user_id: oidJson(row.user_id),
          version: row.version,
          content_sha256: row.content_sha256,
          decision: row.decision,
          decided_at: dateJson(row.decided_at_iso),
          source: row.source,
        })),
        transitions: transitionsRes.rows.map((row) => ({
          transition_id: row.transition_id,
          user_id: oidJson(row.user_id),
          ...(row.referrer_id !== null
            ? { referrer_id: oidJson(row.referrer_id) }
            : {}),
          version: row.version,
          registration_source: row.registration_source,
          occurred_at: dateJson(row.occurred_at_iso),
          payload_hash: row.payload_hash,
        })),
        outbox: outboxRes.rows.map((row) => ({
          source_type: row.source_type,
          source_event_id: row.source_event_id,
          aggregate_id: row.aggregate_id,
          event_type: row.event_type,
          transition_version: row.transition_version,
          occurred_at: dateJson(row.occurred_at_iso),
          payload: row.payload,
          status: row.status,
          attempts: row.attempts,
          ...(row.available_at_iso
            ? { available_at: dateJson(row.available_at_iso) }
            : {}),
        })),
      };
    },
    transact: async <T>(fn: (tx: TransactionToken) => Promise<T>) => {
      const adapter = useDirect
        ? new DirectPgTransactionAdapter(getPool())
        : new PostgresTransactionAdapter(getPool());
      return adapter.run(fn);
    },
  });

  describeAccountRegistrationPortContract(
    'PostgreSQL (PostgresTransactionAdapter)',
    () => harness(() => pool, false),
  );

  describeAccountRegistrationPortContract(
    'PostgreSQL (DirectPgTransactionAdapter)',
    () => harness(() => pool, true),
  );

  describeZones(`with database TimeZone=${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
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

    describeAccountRegistrationPortContract(`PostgreSQL (${ZONE})`, () =>
      harness(() => zonePool, false),
    );
  });

  describe('referral helpers (Wave 4D-4c)', () => {
    it('resolves referral codes, kept inviters, and allocates unique referral codes', async () => {
      const adapter = new PostgresAccountRegistrationAdapter(pool, schema);
      const inviterId = '68bf99fed9667685c16376a1';
      const inviteeId = '68bf99fed9667685c16376a2';
      const mergedId = '68bf99fed9667685c16376a3';

      await pool.query(
        `TRUNCATE TABLE "${schema}".users, "${schema}".quest_account_transitions, "${schema}".quest_outbox, "${schema}".terms_acceptances, "${schema}".terms_decisions CASCADE`,
      );
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, referral_code, disabled)
         VALUES ($1, 'fb-inviter', 'K7M2QX', false),
                ($2, 'fb-invitee', NULL, false),
                ($3, 'fb-merged', 'MERGED01', false)`,
        [inviterId, inviteeId, mergedId],
      );
      await pool.query(
        `UPDATE "${schema}".users SET merged_into_user_id = $2 WHERE id = $1`,
        [mergedId, inviterId],
      );

      await expect(
        adapter.resolveReferralCodeToUserId('k7m2qx', null),
      ).resolves.toBe(inviterId);
      await expect(
        adapter.resolveReferralCodeToUserId('MISSING', null),
      ).resolves.toBeNull();

      await expect(adapter.resolveKeptInviter(mergedId, null)).resolves.toBe(
        inviterId,
      );

      await pool.query(
        `UPDATE "${schema}".users SET merged_into_user_id_raw = '"not-an-objectid"'::jsonb WHERE id = $1`,
        [inviteeId],
      );
      await expect(
        adapter.resolveKeptInviter(inviteeId, null),
      ).resolves.toBeNull();

      await adapter.ensureReferralCode(inviteeId);
      const firstRow = await pool.query<{ referral_code: string | null }>(
        `SELECT referral_code FROM "${schema}".users WHERE id = $1`,
        [inviteeId],
      );
      const assignedCode = firstRow.rows[0]?.referral_code;
      expect(assignedCode).toMatch(/^[A-Z2-9]{6}$/);

      await adapter.ensureReferralCode(inviteeId);
      const secondRow = await pool.query<{ referral_code: string | null }>(
        `SELECT referral_code FROM "${schema}".users WHERE id = $1`,
        [inviteeId],
      );
      expect(secondRow.rows[0]?.referral_code).toBe(assignedCode);
    });
  });
});
