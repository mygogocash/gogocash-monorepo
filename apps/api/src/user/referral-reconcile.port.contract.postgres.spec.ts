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

import { PostgresReferralReconcileAdapter } from './referral-reconcile.postgres.adapter';
import { describeReferralReconcilePortContract } from './referral-reconcile.port.contract';

const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[referral-reconcile postgres spec] skipped: ${skipReason}`);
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
  CREATE TABLE referral_visits (
    id text COLLATE "C" PRIMARY KEY,
    converted_user_id text COLLATE "C",
    referral_code text COLLATE "C",
    first_seen_at timestamptz,
    last_seen_at timestamptz,
    consent_granted boolean,
    steps_reached text[],
    step_trail jsonb
  );
  CREATE TABLE referral_claims (
    id text COLLATE "C" PRIMARY KEY,
    claimant_id text COLLATE "C" NOT NULL,
    inviter_id text COLLATE "C" NOT NULL,
    decided_at timestamptz,
    decided_by text,
    evidence text,
    referral_code text COLLATE "C",
    status text NOT NULL
  );
  CREATE TABLE referral_funnel_days (
    day text COLLATE "C" PRIMARY KEY,
    step_counts jsonb NOT NULL DEFAULT '{}'::jsonb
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
  CREATE TABLE affiliate_mint_reservations (
    id text COLLATE "C" PRIMARY KEY,
    user_id text COLLATE "C" NOT NULL,
    status text NOT NULL
  );
  CREATE TABLE conversions (
    id text COLLATE "C" PRIMARY KEY,
    user_id text COLLATE "C" NOT NULL,
    conversion_status text NOT NULL
  );
`;

describePostgres('PostgresReferralReconcileAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let prisma: PostgresTransactionClient;
  let adapter: PostgresReferralReconcileAdapter;
  let brokenAdapter: PostgresReferralReconcileAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('reconcilemain');
    brokenSchema = await server.createSchema('reconcilebroken');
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
      `CREATE VIEW "${brokenSchema}".users AS SELECT 1 / 0 AS id, ''::text AS referred_by, ''::text AS referral_code`,
    );

    adapter = new PostgresReferralReconcileAdapter(prisma, schema);
    brokenAdapter = new PostgresReferralReconcileAdapter(prisma, brokenSchema);
  });

  afterAll(async () => {
    await pool?.end().catch(() => undefined);
    await server?.stop().catch(() => undefined);
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE TABLE "${schema}".conversions`);
    await pool.query(`TRUNCATE TABLE "${schema}".affiliate_mint_reservations`);
    await pool.query(`TRUNCATE TABLE "${schema}".quest_outbox`);
    await pool.query(`TRUNCATE TABLE "${schema}".referral_funnel_days`);
    await pool.query(`TRUNCATE TABLE "${schema}".referral_claims`);
    await pool.query(`TRUNCATE TABLE "${schema}".referral_visits`);
    await pool.query(`TRUNCATE TABLE "${schema}".users CASCADE`);
  });

  describeReferralReconcilePortContract('postgres (America/New_York)', {
    port: () => adapter,
    seedUser: async (user) => {
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, referral_code, referred_by, verified_phone_e164, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          user._id.toHexString(),
          user.id_firebase ?? `fb-${user._id.toHexString()}`,
          user.referral_code ?? null,
          user.referred_by ?? null,
          user.verified_phone_e164 ?? null,
          user.createdAt ?? null,
        ],
      );
    },
    seedVisit: async (visit) => {
      await pool.query(
        `INSERT INTO "${schema}".referral_visits
           (id, converted_user_id, referral_code, first_seen_at, last_seen_at, consent_granted, steps_reached, step_trail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          (visit._id ?? new Types.ObjectId()).toHexString(),
          visit.converted_user_id
            ? visit.converted_user_id.toHexString()
            : null,
          visit.referral_code ?? null,
          visit.first_seen_at ?? new Date(),
          visit.last_seen_at ?? new Date(),
          visit.consent_granted ?? false,
          visit.steps_reached ?? [],
          JSON.stringify([]),
        ],
      );
    },
    seedActivation: async (userId, status) => {
      await pool.query(
        `INSERT INTO "${schema}".affiliate_mint_reservations (id, user_id, status)
         VALUES ($1, $2, $3)`,
        [new Types.ObjectId().toHexString(), userId.toHexString(), status],
      );
    },
    seedConversion: async (userId, conversionStatus) => {
      await pool.query(
        `INSERT INTO "${schema}".conversions (id, user_id, conversion_status)
         VALUES ($1, $2, $3)`,
        [
          new Types.ObjectId().toHexString(),
          userId.toHexString(),
          conversionStatus,
        ],
      );
    },
    readUserReferredBy: async (userId) => {
      const res = await pool.query<{ referred_by: string | null }>(
        `SELECT referred_by FROM "${schema}".users WHERE id = $1`,
        [userId.toHexString()],
      );
      return res.rows[0]?.referred_by ?? null;
    },
    countOutboxRows: async (sourceType, sourceEventId) => {
      const res = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${schema}".quest_outbox
         WHERE source_type = $1 AND source_event_id = $2`,
        [sourceType, sourceEventId],
      );
      return Number(res.rows[0]?.count ?? '0');
    },
    countClaimsForClaimant: async (claimantId) => {
      const res = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${schema}".referral_claims
         WHERE claimant_id = $1`,
        [claimantId.toHexString()],
      );
      return Number(res.rows[0]?.count ?? '0');
    },
    readFunnelStepCount: async (day, step) => {
      const res = await pool.query<{ count: string | null }>(
        `SELECT step_counts ->> $2 AS count FROM "${schema}".referral_funnel_days
         WHERE day = $1`,
        [day, step],
      );
      return Number(res.rows[0]?.count ?? '0');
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
      const found = await adapter.findUsersWithoutInviter([id], 5);
      expect(found).toHaveLength(1);
      expect(found[0].createdAt?.toISOString()).toBe(instant.toISOString());
    });
  });

  it('surfaces errors from broken views instead of swallowing them', async () => {
    await expect(
      brokenAdapter.readReferredBy(new Types.ObjectId().toHexString()),
    ).rejects.toThrow();
  });
});
