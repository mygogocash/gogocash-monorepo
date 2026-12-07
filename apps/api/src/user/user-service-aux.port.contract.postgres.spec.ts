import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  postgresTransactionClient,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { PostgresUserServiceAuxAdapter } from './user-service-aux.postgres.adapter';
import { describeUserServiceAuxPortContract } from './user-service-aux.port.contract';

const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[user-service-aux postgres spec] skipped: ${skipReason}`);
}

async function applySql(pool: Pool, sqlText: string, schema: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('search_path', $1, true)`, [schema]);
    await client.query(sqlText);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const AUX_TABLES_DDL = `
  CREATE TABLE user_my_cashbacks (
    id text COLLATE "C" PRIMARY KEY
  );
  CREATE TABLE quest_outbox (
    id text COLLATE "C" PRIMARY KEY,
    source_type text COLLATE "C" NOT NULL,
    source_event_id text COLLATE "C" NOT NULL,
    user_id text COLLATE "C" NOT NULL,
    referrer_id text COLLATE "C",
    occurred_at timestamptz NOT NULL,
    payload jsonb NOT NULL,
    UNIQUE (source_type, source_event_id)
  );
  CREATE TABLE referral_shares (
    id text COLLATE "C" PRIMARY KEY,
    channel text NOT NULL,
    referral_code text COLLATE "C" NOT NULL,
    referrer_user_id text COLLATE "C" NOT NULL,
    created_at timestamptz NOT NULL
  );
  CREATE TABLE referral_link_opens (
    id text COLLATE "C" PRIMARY KEY,
    link_shape text,
    resolved boolean NOT NULL,
    value text,
    created_at timestamptz NOT NULL
  );
  CREATE TABLE referral_visits (
    id text COLLATE "C" PRIMARY KEY,
    view_id text COLLATE "C",
    consent_id text COLLATE "C",
    converted_user_id text COLLATE "C",
    referral_code text COLLATE "C",
    device text,
    link_shape text,
    first_seen_at timestamptz,
    last_seen_at timestamptz,
    consent_granted boolean,
    steps_reached text[],
    step_trail jsonb
  );
  CREATE TABLE referral_funnel_days (
    day text COLLATE "C" PRIMARY KEY,
    step_counts jsonb NOT NULL DEFAULT '{}'::jsonb
  );
  CREATE TABLE referral_code_entries (
    id text COLLATE "C" PRIMARY KEY,
    user_id text COLLATE "C" NOT NULL,
    typed text NOT NULL,
    source text NOT NULL,
    resolved_inviter_id text COLLATE "C",
    created_at timestamptz NOT NULL
  );
  CREATE TABLE referral_claims (
    id text COLLATE "C" PRIMARY KEY,
    claimant_id text COLLATE "C" NOT NULL,
    inviter_id text COLLATE "C" NOT NULL,
    decided_at timestamptz,
    decided_by text,
    evidence text,
    masked text,
    named_by text,
    referral_code text COLLATE "C",
    status text NOT NULL,
    created_at timestamptz
  );
  CREATE UNIQUE INDEX uniq_referral_claim_pending
    ON referral_claims (claimant_id) WHERE status = 'pending';
  CREATE TABLE referral_programmes (
    id text COLLATE "C" PRIMARY KEY,
    referral_bonus_paused boolean
  );
  CREATE TABLE quest_task_activities (
    id text COLLATE "C" PRIMARY KEY,
    user_id text COLLATE "C" NOT NULL
  );
  CREATE TABLE withdraw_methods (
    id text COLLATE "C" PRIMARY KEY,
    user_id text COLLATE "C" NOT NULL
  );
  CREATE TABLE data_export_claims (
    id text COLLATE "C" PRIMARY KEY,
    user_id text COLLATE "C" NOT NULL
  );
  CREATE TABLE notification_deliveries (
    id text COLLATE "C" PRIMARY KEY,
    user_id text COLLATE "C" NOT NULL
  );
  CREATE TABLE push_devices (
    id text COLLATE "C" PRIMARY KEY,
    user_id text COLLATE "C" NOT NULL
  );
  CREATE TABLE notification_preferences (
    id text COLLATE "C" PRIMARY KEY,
    user_id text COLLATE "C" NOT NULL
  );
  CREATE TABLE push_outbox (
    id text COLLATE "C" PRIMARY KEY,
    user_id text COLLATE "C" NOT NULL
  );
`;

describePostgres('PostgresUserServiceAuxAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let prisma: PostgresTransactionClient;
  let adapter: PostgresUserServiceAuxAdapter;
  let brokenAdapter: PostgresUserServiceAuxAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('auxmain');
    brokenSchema = await server.createSchema('auxbroken');
    pool = server.newPool(4);
    prisma = await postgresTransactionClient.open(pool);

    const usersSql = readFileSync(
      path.join(
        __dirname,
        '../data-access/postgres/migrations/0005_core_users.sql',
      ),
      'utf8',
    );
    await applySql(pool, usersSql, schema);
    await applySql(pool, AUX_TABLES_DDL, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".users AS SELECT 1 / 0 AS id, ''::text AS referred_by`,
    );

    adapter = new PostgresUserServiceAuxAdapter(prisma, schema);
    brokenAdapter = new PostgresUserServiceAuxAdapter(prisma, brokenSchema);
  });

  afterAll(async () => {
    await pool?.end().catch(() => undefined);
    await server?.stop().catch(() => undefined);
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE TABLE "${schema}".referral_programmes`);
    await pool.query(`TRUNCATE TABLE "${schema}".referral_claims`);
    await pool.query(`TRUNCATE TABLE "${schema}".referral_visits`);
    await pool.query(`TRUNCATE TABLE "${schema}".quest_outbox`);
    await pool.query(`TRUNCATE TABLE "${schema}".users CASCADE`);
  });

  describeUserServiceAuxPortContract('postgres (America/New_York)', {
    port: () => adapter,
    seedUser: async (user) => {
      await pool.query(
        `INSERT INTO "${schema}".users
           (id, id_firebase, email, id_google, username, avatar_url, disabled, referral_code, referred_by, merged_into_user_id, email_undeliverable_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          user._id.toHexString(),
          user.id_firebase ?? `fb-${user._id.toHexString()}`,
          user.email ?? null,
          user.id_google ?? null,
          user.username ?? null,
          user.avatar_url ?? null,
          user.disabled ?? null,
          user.referral_code ?? null,
          user.referred_by ?? null,
          user.merged_into_user_id ?? null,
          user.email_undeliverable_at ?? null,
          user.createdAt ?? null,
        ],
      );
    },
    seedReferralProgramme: async (paused) => {
      await pool.query(
        `INSERT INTO "${schema}".referral_programmes (id, referral_bonus_paused)
         VALUES ($1, $2)`,
        [new Types.ObjectId().toHexString(), paused],
      );
    },
  });

  it('preserves UTC timestamps across America/New_York session timezone', async () => {
    const id = new Types.ObjectId();
    const instant = new Date('2026-11-01T05:30:00.000Z');
    await pool.query(
      `INSERT INTO "${schema}".users (id, id_firebase, created_at)
       VALUES ($1, $2, $3)`,
      [id.toHexString(), `fb-${id.toHexString()}`, instant],
    );

    await withSessionTimeZone('America/New_York', async () => {
      const user = (await adapter.findUserById(id)) as {
        createdAt?: Date;
      } | null;
      expect(user?.createdAt?.toISOString()).toBe(instant.toISOString());
    });
  });

  it('surfaces errors from broken views instead of swallowing them', async () => {
    await expect(
      brokenAdapter.readReferredBy(new Types.ObjectId().toHexString()),
    ).rejects.toThrow();
  });
});
