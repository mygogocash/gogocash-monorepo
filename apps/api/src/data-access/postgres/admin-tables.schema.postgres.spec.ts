import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-tables schema] skipped: ${skipReason}`);
}

const VALIDATED_EXTRA_CONSTRAINTS = [
  'offers_extra_object',
  'user_admins_extra_object',
  'brands_extra_object',
  'user_mycashbacks_extra_object',
  'users_extra_object',
  'quests_extra_object',
] as const;

describeLive(
  '0043 admin adapter order and missing tables on PostgreSQL',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('admintables0043');
      pool = server.newPool(2);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await pool?.end();
      await server?.stop();
    });

    it('validates all 0043 extra-object check constraints and sets seq via trigger', async () => {
      const constraints = await pool.query<{
        conname: string;
        convalidated: boolean;
      }>(
        `SELECT c.conname, c.convalidated
         FROM pg_constraint c
         JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = $1 AND c.conname = ANY($2::text[])
        ORDER BY c.conname`,
        [schema, [...VALIDATED_EXTRA_CONSTRAINTS]],
      );
      expect(constraints.rows).toEqual(
        [...VALIDATED_EXTRA_CONSTRAINTS].sort().map((conname) => ({
          conname,
          convalidated: true,
        })),
      );

      const first = await pool.query<{ seq: string }>(
        `INSERT INTO "${schema}".banners (id) VALUES ($1) RETURNING seq::text`,
        ['64a000000000000000000001'],
      );
      const second = await pool.query<{ seq: string }>(
        `INSERT INTO "${schema}".banners (id) VALUES ($1) RETURNING seq::text`,
        ['64a000000000000000000002'],
      );
      expect(Number(second.rows[0]?.seq)).toBeGreaterThan(
        Number(first.rows[0]?.seq),
      );
    });

    it('stores top_brand_configs including null vs missing market and preserves non-unique rows', async () => {
      await pool.query(
        `INSERT INTO "${schema}".top_brand_configs (id, market, market_is_null, brands)
       VALUES
         ('64b000000000000000000001', NULL, NULL, '[]'::jsonb),
         ('64b000000000000000000002', NULL, true, '[]'::jsonb),
         ('64b000000000000000000003', 'TH', false, '[{"offerId":"64b000000000000000000099"}]'::jsonb)`,
      );

      const rows = await pool.query<{
        id: string;
        seq: string;
        market: string | null;
      }>(
        `SELECT id, seq::text, market FROM "${schema}".top_brand_configs ORDER BY seq`,
      );
      expect(rows.rows).toHaveLength(3);
      expect(rows.rows.map((r) => r.id)).toEqual([
        '64b000000000000000000001',
        '64b000000000000000000002',
        '64b000000000000000000003',
      ]);
    });

    it('enforces admin_login_failures and admin_security_locks bounds and America/New_York UTC timestamps', async () => {
      const client = await pool.connect();
      try {
        await client.query(`SET TIME ZONE 'America/New_York'`);
        const expiresAt = '2026-12-07T15:00:00.000Z';
        await client.query(
          `INSERT INTO "${schema}".admin_login_failures (id, account, failures, locked_until, expires_at)
         VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz)`,
          ['sha256:abc', 'hash-account', 3, expiresAt, expiresAt],
        );
        const read = await client.query<{ exp: string }>(
          `SELECT to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS exp
           FROM "${schema}".admin_login_failures WHERE id = $1`,
          ['sha256:abc'],
        );
        expect(read.rows[0]?.exp).toBe(expiresAt);
      } finally {
        client.release();
      }

      await expect(
        pool.query(
          `INSERT INTO "${schema}".admin_login_failures (id, failures, expires_at)
         VALUES ('bad', -1, now())`,
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'admin_login_failures_failures_min',
      });

      await pool.query(
        `INSERT INTO "${schema}".admin_security_locks (id, sequence) VALUES ('superadmin-roster', 0)`,
      );
      await expect(
        pool.query(
          `INSERT INTO "${schema}".admin_security_locks (id, sequence) VALUES ('neg', -1)`,
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'admin_security_locks_sequence_min',
      });
    });
  },
);
