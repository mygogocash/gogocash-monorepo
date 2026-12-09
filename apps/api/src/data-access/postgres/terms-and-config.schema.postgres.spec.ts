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
  console.warn(`[terms-and-config schema] skipped: ${skipReason}`);
}

describeLive(
  '0044 terms, country, widget, programme-rules, and product-access tables on PostgreSQL',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('termsconfig0044');
      pool = server.newPool(2);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await pool?.end();
      await server?.stop();
    });

    it('enforces terms_acceptances and terms_decisions keys, hashes, and enums', async () => {
      const sha = 'a'.repeat(64);
      const client = await pool.connect();
      try {
        await client.query(`SET TIME ZONE 'America/New_York'`);
        await client.query(
          `INSERT INTO "${schema}".terms_acceptances (id, user_id, version, content_sha256, accepted_at, source)
         VALUES ($1, $2, 'v1', $3, '2026-12-07T10:00:00.000Z'::timestamptz, NULL)`,
          ['64c000000000000000000001', '64c000000000000000000010', sha],
        );
        await expect(
          client.query(
            `INSERT INTO "${schema}".terms_acceptances (id, user_id, version, content_sha256, accepted_at)
           VALUES ($1, $2, 'v1', $3, now())`,
            ['64c000000000000000000002', '64c000000000000000000010', sha],
          ),
        ).rejects.toMatchObject({
          code: '23505',
          constraint: 'uniq_user_terms_acceptance',
        });

        await client.query(
          `INSERT INTO "${schema}".terms_decisions (id, user_id, version, content_sha256, decision, decided_at, source)
         VALUES ($1, $2, 'v1', $3, 'not_now', '2026-12-07T10:00:00.000Z'::timestamptz, 'reauthentication_notice')`,
          ['64c000000000000000000003', '64c000000000000000000010', sha],
        );
      } finally {
        client.release();
      }

      await expect(
        pool.query(
          `INSERT INTO "${schema}".terms_decisions (id, user_id, version, content_sha256, decision, decided_at, source)
         VALUES ($1, $2, 'v1', $3, 'later', now(), 'registration')`,
          ['64c000000000000000000004', '64c000000000000000000010', sha],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'terms_decisions_decision_check',
      });
    });

    it('enforces uniqueness on countries, admin_regions, floating_widget_sets, programme_rules, and product_access*', async () => {
      await pool.query(
        `INSERT INTO "${schema}".countries (id, iso2, name, timezone, locale_ids, payout_rails, fee_lane, updated_at, updated_by)
       VALUES ($1, 'TH', 'Thailand', 'Asia/Bangkok', ARRAY['th','en'], ARRAY['promptpay'], 'th_std', now(), 'admin')`,
        ['64d000000000000000000001'],
      );
      await expect(
        pool.query(
          `INSERT INTO "${schema}".countries (id, iso2, name, timezone, locale_ids, payout_rails, fee_lane, updated_at, updated_by)
         VALUES ($1, 'TH', 'Dup', 'Asia/Bangkok', ARRAY['th'], ARRAY['promptpay'], 'th_std', now(), 'admin')`,
          ['64d000000000000000000002'],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_country_iso2',
      });

      await pool.query(
        `INSERT INTO "${schema}".admin_regions (id, slug, label, country_codes)
       VALUES ($1, 'sea', 'SEA', ARRAY['TH','VN'])`,
        ['64d000000000000000000003'],
      );

      await pool.query(
        `INSERT INTO "${schema}".floating_widget_sets (id, key, market, widgets)
       VALUES
         ('64d000000000000000000004', 'k1', NULL, '[]'::jsonb),
         ('64d000000000000000000005', 'k2', NULL, '[]'::jsonb),
         ('64d000000000000000000006', 'k3', 'TH', '[]'::jsonb)`,
      );
      await expect(
        pool.query(
          `INSERT INTO "${schema}".floating_widget_sets (id, key, market, widgets)
         VALUES ('64d000000000000000000007', 'k4', 'TH', '[]'::jsonb)`,
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uniq_floating_widget_set_market',
      });

      await pool.query(
        `INSERT INTO "${schema}".programme_rules (id, source, programme_id, kind, sequence, allowed_methods, prohibited_methods, status, recorded_at)
       VALUES ($1, 'involve', 'p1', 'operator', 1, ARRAY['coupon'], ARRAY['sem'], 'active', now())`,
        ['64d000000000000000000008'],
      );
      await expect(
        pool.query(
          `INSERT INTO "${schema}".programme_rules (id, source, programme_id, kind, sequence, allowed_methods, prohibited_methods, status, recorded_at)
         VALUES ($1, 'involve', 'p1', 'operator', 1, ARRAY[]::text[], ARRAY[]::text[], 'active', now())`,
          ['64d000000000000000000009'],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'programme_rules_sequence_unique_v1',
      });

      await pool.query(
        `INSERT INTO "${schema}".product_access (id, product, mode, updated_by)
       VALUES ($1, 'spend', 'allowlist', 'admin')`,
        ['64d000000000000000000010'],
      );
      await pool.query(
        `INSERT INTO "${schema}".product_access_grants (id, product, user_id, granted_by)
       VALUES ($1, 'spend', $2, 'admin')`,
        ['64d000000000000000000011', '64d000000000000000000012'],
      );
      await expect(
        pool.query(
          `INSERT INTO "${schema}".product_access_grants (id, product, user_id, granted_by)
         VALUES ($1, 'spend', $2, 'admin')`,
          ['64d000000000000000000013', '64d000000000000000000012'],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'product_access_grants_product_user_idx',
      });
    });
  },
);
