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
  console.warn(`[policy schema] skipped: ${skipReason}`);
}

describeLive(
  '0046 policy, category-integrity, and policy-media tables on PostgreSQL',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('policy0046');
      pool = server.newPool(2);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await pool?.end();
      await server?.stop();
    });

    it('builds the required policy tables and offer category lookup indexes', async () => {
      const offerIndexes = await pool.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes
        WHERE schemaname = $1 AND tablename = 'offers'
          AND indexname IN ('policy_category_id_1', 'categories_normalized_1')
        ORDER BY indexname`,
        [schema],
      );
      expect(offerIndexes.rows.map((r) => r.indexname)).toEqual([
        'categories_normalized_1',
        'policy_category_id_1',
      ]);
    });

    it('enforces uniqueness and partial cleanup deduplication across the 7 policy tables', async () => {
      await pool.query(
        `INSERT INTO "${schema}".policies (id, category_id, banner, terms)
       VALUES ('64f000000000000000000001', '64f000000000000000000010', '{"locale":"th"}'::jsonb, NULL)`,
      );
      await expect(
        pool.query(
          `INSERT INTO "${schema}".policies (id, category_id)
         VALUES ('64f000000000000000000002', '64f000000000000000000010')`,
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'policies_category_id_1',
      });

      await pool.query(
        `INSERT INTO "${schema}".policy_category_sources (id, category_id, source, source_key, request_key, active, tombstoned, revision)
       VALUES ('64f000000000000000000003', '64f000000000000000000010', 'policy-admin', 'sk1', 'rk1', true, false, 1)`,
      );
      await pool.query(
        `INSERT INTO "${schema}".policy_integrity_states (id, key, migration_version, status, write_epoch)
       VALUES ('64f000000000000000000004', 'category-integrity-v2', 2, 'ready', 0)`,
      );
      await pool.query(
        `INSERT INTO "${schema}".policy_lifecycle_commands (id, request_key, payload_hash, category_id, operation, status, attempt_token, attempts)
       VALUES ('64f000000000000000000005', 'rk1', 'ph1', '64f000000000000000000010', 'aggregate-save', 'committed', 'at1', 0)`,
      );
      await pool.query(
        `INSERT INTO "${schema}".policy_media_asset_registry (id, url_hash, url, state, revision, provider, ownership, owner_key, owner_attempt_token, bucket, object_key, content_sha256, original_name)
       VALUES ('64f000000000000000000006', 'uh1', 'https://cdn.example/a.png', 'active', 1, 'r2', 'command-owned', 'ok1', 'oat1', 'b', 'obj1', 'sha1', 'a.png')`,
      );
      await pool.query(
        `INSERT INTO "${schema}".policy_media_write_commands (id, request_key, payload_hash, owner_type, owner_id, operation, status, attempt_token, attempts, planned_assets)
       VALUES ('64f000000000000000000007', 'wrk1', 'ph2', 'brand', '64f000000000000000000010', 'brand-create', 'committed', 'at2', 1, '[]'::jsonb)`,
      );

      await pool.query(
        `INSERT INTO "${schema}".policy_media_cleanup (id, request_key, payload_hash, attempt_token, reason, asset, status, attempts, reconciliation_required)
       VALUES ('64f000000000000000000008', 'crk1', 'cph1', 'cat1', 'offer-replaced', '{"object_key":"k/1.png"}'::jsonb, 'pending', 0, false)`,
      );
      await expect(
        pool.query(
          `INSERT INTO "${schema}".policy_media_cleanup (id, request_key, payload_hash, attempt_token, reason, asset, status, attempts, reconciliation_required)
         VALUES ('64f000000000000000000009', 'crk1', 'cph1', 'cat1', 'offer-replaced', '{"object_key":"k/1.png"}'::jsonb, 'pending', 0, false)`,
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'policy_media_cleanup_dedup_key_v1',
      });
    });
  },
);
