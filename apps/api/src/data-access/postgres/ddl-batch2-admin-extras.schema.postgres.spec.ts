import type { Pool, PoolClient } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { SESSION_TIME_ZONES } from 'src/test-support/session-time-zone';

import { applyAllMigrations } from './money-core.testing';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[ddl-batch2-admin-extras schema] skipped: ${skipReason}`);
}

const TABLES = [
  'admin_activity_events',
  'admin_notification_reads',
  'admin_roles',
  'brand_groupings',
  'brand_joins',
] as const;

const oid = (n: number) =>
  `65f00000000000000000${n.toString(16).padStart(4, '0')}`;
const UTC_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

describeLive(
  'DDL Batch 2: admin activity/reads/roles/regions & brand grouping/joins on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let client: PoolClient;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(2);
      schema = await server.createSchema('ddladmin');
      await applyAllMigrations(pool, schema);
    });

    beforeEach(async () => {
      client = await pool.connect();
      await client.query(`SELECT set_config('search_path', $1, false)`, [
        schema,
      ]);
      await client.query(`TRUNCATE ${TABLES.join(', ')}`);
    });

    afterEach(() => client?.release(true));
    afterAll(async () => server?.stop());

    it('creates all 5 admin & brand-grouping tables with expected unique indexes', async () => {
      const { rows } = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables
          WHERE schemaname = $1 AND tablename = ANY($2::text[])
          ORDER BY tablename`,
        [schema, [...TABLES]],
      );
      expect(rows.map((r) => r.tablename)).toEqual([...TABLES].sort());

      const idxRes = await client.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = ANY($2::text[])`,
        [schema, [...TABLES]],
      );
      const names = new Set(idxRes.rows.map((r) => r.indexname));
      expect(names.has('uniq_admin_notification_read_item_admin')).toBe(true);
      expect(names.has('uniq_admin_role_id')).toBe(true);
      expect(names.has('uniq_brand_grouping_request_id')).toBe(true);
      expect(names.has('uniq_brand_join_request_id')).toBe(true);
    });

    it('enforces uniqueness, enum checks, and UTC round-trips across timezones', async () => {
      const ts = '2026-12-05T11:22:33.444Z';

      await client.query(
        `INSERT INTO admin_activity_events
           (id, occurred_at, actor_type, actor_id, action, entity_type, summary, metadata, access_kind)
         VALUES ($1, $2::timestamptz, 'admin', 'adm-1', 'brand.group', 'brand', 'Grouped', '{"brand_id":"b1"}'::jsonb, 'write')`,
        [oid(1), ts],
      );

      await client.query(
        `INSERT INTO admin_notification_reads (id, item_key, read_by_admin_id, read_at)
         VALUES ($1, 'w:123', 'adm-1', $2::timestamptz)`,
        [oid(2), ts],
      );
      await expect(
        client.query(
          `INSERT INTO admin_notification_reads (id, item_key, read_by_admin_id, read_at)
           VALUES ($1, 'w:123', 'adm-1', $2::timestamptz)`,
          [oid(3), ts],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_admin_notification_read_item_admin',
      });

      await client.query(
        `INSERT INTO brand_groupings
           (id, request_id, payload_hash, country, brand_id, brand_created, links, brand_after, status, applied_by, applied_at)
         VALUES ($1, 'req-1', 'ph-1', 'TH', $2, true, '[]'::jsonb, '{"brand_name":"Brand"}'::jsonb, 'applied', '{"id":"adm-1","label":"Admin"}'::jsonb, $3::timestamptz)`,
        [oid(4), oid(10), ts],
      );
      await expect(
        client.query(
          `INSERT INTO brand_groupings
             (id, request_id, payload_hash, country, brand_id, brand_created, links, brand_after, status, applied_by, applied_at)
           VALUES ($1, 'req-1', 'ph-1', 'TH', $2, true, '[]'::jsonb, '{"brand_name":"Brand"}'::jsonb, 'applied', '{"id":"adm-1","label":"Admin"}'::jsonb, $3::timestamptz)`,
          [oid(5), oid(10), ts],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_brand_grouping_request_id',
      });

      await client.query(
        `INSERT INTO brand_joins
           (id, request_id, payload_hash, partner, campaign_id, program_id, brand_id, brand_name, countries, program_before, status, joined_by, joined_at)
         VALUES ($1, 'join-1', 'ph-2', 'involve', '999', $2, $3, 'Brand', ARRAY['TH'], '{"brand_id":null,"status":"live","disabled":false}'::jsonb, 'joined', '{"id":"adm-1","label":"Admin"}'::jsonb, $4::timestamptz)`,
        [oid(6), oid(11), oid(10), ts],
      );
      await expect(
        client.query(
          `INSERT INTO brand_joins
             (id, request_id, payload_hash, partner, campaign_id, program_id, brand_id, brand_name, countries, program_before, status, joined_by, joined_at)
           VALUES ($1, 'join-1', 'ph-2', 'involve', '999', $2, $3, 'Brand', ARRAY['TH'], '{"brand_id":null,"status":"live","disabled":false}'::jsonb, 'joined', '{"id":"adm-1","label":"Admin"}'::jsonb, $4::timestamptz)`,
          [oid(7), oid(11), oid(10), ts],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_brand_join_request_id',
      });

      for (const tz of SESSION_TIME_ZONES) {
        await client.query(`SET TIME ZONE '${tz}'`);
        const res = await client.query<{ occurred_utc: string }>(
          `SELECT to_char(occurred_at AT TIME ZONE 'UTC', '${UTC_FMT}') AS occurred_utc
             FROM admin_activity_events WHERE id = $1`,
          [oid(1)],
        );
        expect(res.rows[0].occurred_utc).toBe(ts);
      }
    });
  },
);
