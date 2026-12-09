import type pg from 'pg';

import { runMigrations } from 'src/data-access/postgres/migration-runner';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  runReconcileReferralAttributionCli,
  runReconcileReferralAttributionPostgres,
} from '../scripts/reconcile-referral-attribution';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[reconcile-referral-attribution postgres spec] skipped: ${skipReason}`,
  );
}

function oid(hexSuffix: string): string {
  return hexSuffix.padStart(24, '0').toLowerCase();
}

async function createScopedPool(
  server: TestPostgres,
  schema: string,
  timeZone = 'America/New_York',
): Promise<pg.Pool> {
  const pool = server.newPool(4);
  const initialized = new WeakSet<object>();
  const rawConnect = pool.connect.bind(pool);
  const initClient = async (client: pg.PoolClient): Promise<void> => {
    if (!initialized.has(client)) {
      await client.query(`SET search_path TO "${schema}"`);
      await client.query(`SET TIME ZONE '${timeZone}'`);
      initialized.add(client);
    }
  };
  (pool as { connect: typeof pool.connect }).connect = (async () => {
    const client = await rawConnect();
    await initClient(client);
    return client;
  }) as typeof pool.connect;
  (pool as { query: typeof pool.query }).query = (async (
    ...args: unknown[]
  ) => {
    const client = await (pool.connect as () => Promise<pg.PoolClient>)();
    try {
      return await (
        client.query as (...queryArgs: unknown[]) => Promise<unknown>
      ).apply(client, args);
    } finally {
      client.release();
    }
  }) as typeof pool.query;
  return pool;
}

describePostgres(
  'Stage 2 #6423 reconcile-referral-attribution script (PostgreSQL 19)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let pool: pg.Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('reconcilescript');
      const migratePool = server.newPool(2);
      try {
        await runMigrations(migratePool, schema, { apply: true });
      } finally {
        await migratePool.end().catch(() => undefined);
      }
      pool = await createScopedPool(server, schema, 'America/New_York');
    });

    afterAll(async () => {
      await pool?.end().catch(() => undefined);
      await server?.stop();
    });

    async function resetTables(): Promise<void> {
      await pool.query(
        `TRUNCATE "${schema}".referralfunneldays,
                  "${schema}".referralclaims,
                  "${schema}".referralvisits,
                  "${schema}".quest_outbox,
                  "${schema}".conversions,
                  "${schema}".affiliate_mint_reservations,
                  "${schema}".users CASCADE`,
      );
    }

    async function seedScenario(suffix: string): Promise<{
      inviterId: string;
      friendAId: string;
      friendBId: string;
    }> {
      const inviterId = oid(`aa${suffix}1`);
      const friendAId = oid(`bb${suffix}2`);
      const friendBId = oid(`cc${suffix}3`);
      const code = `K7M2${suffix.toUpperCase().padStart(2, '0').slice(0, 2)}`;

      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, referral_code, referred_by, verified_phone_e164, created_at)
         VALUES
           ($1, $2, $3, NULL, '+66800000001', '2026-01-01T00:00:00.000Z'::timestamptz),
           ($4, $5, NULL, NULL, '+66800000002', '2026-01-02T00:00:00.000Z'::timestamptz),
           ($6, $7, NULL, NULL, NULL, '2026-01-02T00:00:00.000Z'::timestamptz)`,
        [
          inviterId,
          `fb-${inviterId}`,
          code,
          friendAId,
          `fb-${friendAId}`,
          friendBId,
          `fb-${friendBId}`,
        ],
      );

      await pool.query(
        `INSERT INTO "${schema}".referralvisits
           (id, view_id, referral_code, device, converted_user_id, converted_at, first_seen_at, last_seen_at, consent_granted, steps_reached, trail)
         VALUES
           ($1, $2, $3, 'ios', $4, '2026-01-02T00:00:00.000Z'::timestamptz, '2026-01-01T06:00:00.000Z'::timestamptz, '2026-01-01T06:00:00.000Z'::timestamptz, true, '{}'::text[], '[]'::jsonb),
           ($5, $6, $3, 'android', $7, '2026-01-02T00:00:00.000Z'::timestamptz, '2026-01-01T07:00:00.000Z'::timestamptz, '2026-01-01T07:00:00.000Z'::timestamptz, true, '{}'::text[], '[]'::jsonb)`,
        [
          oid(`11${suffix}1`),
          `view-${suffix}-1`,
          code,
          friendAId,
          oid(`11${suffix}2`),
          `view-${suffix}-2`,
          friendBId,
        ],
      );

      await pool.query(
        `INSERT INTO "${schema}".affiliate_mint_reservations (id, user_id, user_id_kind, status)
         VALUES ($1, $2, 'value', 'committed')`,
        [oid(`22${suffix}1`), friendAId],
      );
      await pool.query(
        `INSERT INTO "${schema}".conversions
           (id, conversion_id, offer_id, offer_name, merchant_id, user_id, conversion_status, datetime_conversion, currency, sale_amount, payout)
         VALUES ($1, $2, 1, 'Test Offer', 1, $3, 'approved', '2026-01-02T01:00:00.000Z'::timestamptz, 'THB', '100', '10')`,
        [oid(`33${suffix}1`), Number.parseInt(suffix, 16) + 1000, friendAId],
      );

      return { inviterId, friendAId, friendBId };
    }

    it('dry-run reads PG19 tables without writing, then --apply repairs referred_by, claims, outbox, and funnel days', async () => {
      await resetTables();
      const { inviterId, friendAId, friendBId } = await seedScenario('01');

      const dryLogs: string[] = [];
      const dryRun = await runReconcileReferralAttributionPostgres(
        pool,
        { apply: false, limit: 500 },
        { schema, log: (line) => dryLogs.push(line) },
      );

      expect(dryRun.summary.examined).toBe(2);
      expect(dryRun.summary.creditable).toBe(2);
      expect(dryRun.summary.credited).toBe(0);
      expect(dryRun.steps).toEqual({ examined: 2, stepsClaimed: 3 });
      expect(dryLogs.some((line) => line.includes('dry run'))).toBe(true);
      for (const line of dryLogs) {
        expect(line).not.toContain(inviterId);
        expect(line).not.toContain(friendAId);
        expect(line).not.toContain('+66800000001');
      }

      const dryUsers = await pool.query<{ referred_by: string | null }>(
        `SELECT referred_by FROM "${schema}".users WHERE id IN ($1, $2)`,
        [friendAId, friendBId],
      );
      expect(dryUsers.rows.map((row) => row.referred_by)).toEqual([null, null]);

      const dryClaims = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${schema}".referralclaims`,
      );
      expect(dryClaims.rows[0]?.count).toBe('0');

      const applyLogs: string[] = [];
      const applied = await runReconcileReferralAttributionPostgres(
        pool,
        { apply: true, limit: 500 },
        { schema, log: (line) => applyLogs.push(line) },
      );

      expect(applied.summary.examined).toBe(2);
      expect(applied.summary.credited).toBe(2);
      expect(applied.summary.pointsQueued).toBe(2);
      expect(applied.steps).toEqual({ examined: 2, stepsClaimed: 3 });

      const updatedUsers = await pool.query<{
        id: string;
        referred_by: string | null;
      }>(
        `SELECT id, referred_by FROM "${schema}".users WHERE id IN ($1, $2) ORDER BY id`,
        [friendAId, friendBId],
      );
      expect(updatedUsers.rows).toEqual([
        { id: friendAId, referred_by: inviterId },
        { id: friendBId, referred_by: inviterId },
      ]);

      const claims = await pool.query<{ status: string; inviter_id: string }>(
        `SELECT status, inviter_id FROM "${schema}".referralclaims ORDER BY id`,
      );
      expect(claims.rows).toEqual([
        { status: 'approved', inviter_id: inviterId },
        { status: 'approved', inviter_id: inviterId },
      ]);

      const outbox = await pool.query<{ event_type: string; status: string }>(
        `SELECT event_type, status FROM "${schema}".quest_outbox`,
      );
      expect(outbox.rows).toHaveLength(2);
      expect(outbox.rows.every((row) => row.status === 'pending')).toBe(true);

      const visits = await pool.query<{ steps_reached: unknown }>(
        `SELECT steps_reached FROM "${schema}".referralvisits WHERE converted_user_id = $1`,
        [friendAId],
      );
      expect(visits.rows[0]?.steps_reached).toEqual([
        'phone_verified',
        'first_activation',
        'first_conversion_approved',
      ]);

      const funnel = await pool.query<{ step: string; count: number }>(
        `SELECT step, count FROM "${schema}".referralfunneldays ORDER BY step`,
      );
      expect(funnel.rows).toEqual([
        { step: 'first_activation', count: 1 },
        { step: 'first_conversion_approved', count: 1 },
        { step: 'phone_verified', count: 1 },
      ]);
    });

    it('honors --limit=N and runs CLI end-to-end against public PG19 schema', async () => {
      await resetTables();
      await seedScenario('02');

      const limited = await runReconcileReferralAttributionPostgres(
        pool,
        { apply: true, limit: 1 },
        { schema, log: () => undefined },
      );
      expect(limited.summary.examined).toBe(1);
      expect(limited.summary.credited).toBe(1);

      const publicMigratePool = server.newPool(2);
      let publicUrl = '';
      try {
        await runMigrations(publicMigratePool, 'public', { apply: true });
        publicUrl =
          (
            publicMigratePool as unknown as {
              options?: { connectionString?: string };
            }
          ).options?.connectionString ?? '';
      } finally {
        await publicMigratePool.end().catch(() => undefined);
      }

      const cliLogs: string[] = [];
      const cliResult = await runReconcileReferralAttributionCli(
        ['--dry-run', '--limit=5'],
        { DATA_STORE: 'postgres', POSTGRES_URL: publicUrl },
        { log: (line) => cliLogs.push(line) },
      );

      expect(cliResult.summary).toMatchObject({ examined: 0, credited: 0 });
      expect(cliLogs).toHaveLength(2);
    });
  },
);
