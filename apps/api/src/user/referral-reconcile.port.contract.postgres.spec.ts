import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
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

    await applyAllMigrations(pool, schema);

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
    await pool.query(`TRUNCATE TABLE "${schema}".referralfunneldays`);
    await pool.query(`TRUNCATE TABLE "${schema}".referralclaims`);
    await pool.query(`TRUNCATE TABLE "${schema}".referralvisits`);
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
      const id = (visit._id ?? new Types.ObjectId()).toHexString();
      await pool.query(
        `INSERT INTO "${schema}".referralvisits
           (id, view_id, converted_user_id, referral_code, device, first_seen_at, last_seen_at, consent_granted, steps_reached, trail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
          `view-${id}`,
          visit.converted_user_id
            ? visit.converted_user_id.toHexString()
            : null,
          visit.referral_code ?? 'REF000',
          'web',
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
        `INSERT INTO "${schema}".affiliate_mint_reservations (id, user_id, user_id_kind, status)
         VALUES ($1, $2, 'value', $3)`,
        [new Types.ObjectId().toHexString(), userId.toHexString(), status],
      );
    },
    seedConversion: async (userId, conversionStatus) => {
      const id = new Types.ObjectId().toHexString();
      await pool.query(
        `INSERT INTO "${schema}".conversions
           (id, conversion_id, offer_id, offer_name, merchant_id, user_id, conversion_status, datetime_conversion, currency, sale_amount, payout)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          id,
          Math.floor(Math.random() * 1_000_000_000) + 1,
          1,
          'Test Offer',
          1,
          userId.toHexString(),
          conversionStatus,
          new Date(),
          'THB',
          '100',
          '10',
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
        `SELECT count(*)::text AS count FROM "${schema}".referralclaims
         WHERE claimant_id = $1`,
        [claimantId.toHexString()],
      );
      return Number(res.rows[0]?.count ?? '0');
    },
    readFunnelStepCount: async (day, step) => {
      const res = await pool.query<{ count: string | null }>(
        `SELECT COALESCE(SUM(count), 0)::text AS count FROM "${schema}".referralfunneldays
         WHERE day = $1 AND step = $2`,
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
