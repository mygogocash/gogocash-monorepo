import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from '../src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from '../src/test-support/local-postgres';
import { categoryTermsCopyMatch } from '../src/offer/category-terms';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from '../src/policy/policy-integrity-fence.service';
import { MERCHANT_ORDER_IDENTITY_CONFLICT } from '../src/quest-task-engine/repair-merchant-order-quarantine';
import { parseClickReport } from '../src/involve/unattributed-click-match';

import {
  describePostgresTarget,
  isPostgresScriptStore,
  openScriptPgPool,
  pgNewHexId,
  pgTargetFingerprint,
  redactPostgresSecrets,
} from '../scripts/pg-script-pool';
import { readPartnerRereadArchiveMonthPostgres } from '../scripts/archive-partner-reread-month';
import {
  runCensusLegacyQuarantineCli,
  runLegacyQuarantineCensusPostgres,
} from '../scripts/census-legacy-quarantine';
import {
  runPostReleaseChecksCli,
  runPostReleaseChecksPostgres,
} from '../scripts/check-post-release-partner-syncs';
import {
  loadShopNowPageReadinessPostgres,
  runShopNowPageReadinessCli,
} from '../scripts/check-shop-now-page-readiness';
import {
  createPostgresTermsCopyCleanupEnv,
  runTermsCopyCleanup,
} from '../scripts/clear-category-terms-copies';
import {
  createLegacyRewardEvidencePostgresReaders,
  runGenerate,
} from '../scripts/generate-legacy-reward-evidence';
import { applyImpactSeedsPostgres } from '../scripts/ingest-impact-active-offers';
import { runStoredMediaInventoryPostgres } from '../scripts/inventory-stored-media';
import {
  createPostgresMapMerchantsPort,
  runMapMerchants,
} from '../scripts/map-gototrack-merchants';
import {
  runUnattributedClickMatchCli,
  runUnattributedClickMatchPostgres,
} from '../scripts/match-unattributed-clicks';
import { runInvolvePendingCohortsDryRunPostgres } from '../scripts/reconcile-involve-pending-cohorts';
import { runReconcileLegacyMyCashbackCompanionsPostgres } from '../scripts/reconcile-legacy-mycashback-companions';
import {
  executeLegacyRewardReconciliation,
  executeLegacyRewardRollback,
  PostgresLegacyRewardReconciliationStore,
} from '../scripts/reconcile-legacy-quest-rewards';
import {
  runQuestTaskEventReconciliation,
  runQuestTaskEventReconciliationCli,
} from '../scripts/reconcile-quest-task-events';
import { runMerchantOrderQuarantineRepairPostgres } from '../scripts/repair-merchant-order-quarantine';
import {
  executeLegacyManifestResolution,
  PostgresLegacyManifestResolutionStore,
} from '../scripts/resolve-legacy-reward-manifests';
import { runResolveMyCashbackLinkGapsPostgres } from '../scripts/resolve-mycashback-link-gaps';
import { runReviewQuarantinedAttributionPostgres } from '../scripts/review-quarantined-attribution';

const ZONE_NEW_YORK = 'America/New_York';
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
if (skipReason !== null) {
  console.warn(`[api-scripts-batch2 postgres spec] skipped: ${skipReason}`);
}
const describePostgres = skipReason === null ? describe : describe.skip;
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

function hexId(seed: string): string {
  return seed.padEnd(24, '0').slice(0, 24);
}

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
  timeZone?: string,
): Pool {
  const setupSql = timeZone
    ? `SET search_path TO "${schema}"; SET TIME ZONE '${timeZone}';`
    : `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
    connect: (async () => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
      } catch (error) {
        client.release();
        throw error;
      }
      return client as PoolClient;
    }) as Pool['connect'],
  } as Pool;
}

describePostgres(
  'Active API Ops Scripts Batch 2 (#6423) on real PostgreSQL 19',
  () => {
    jest.setTimeout(60_000);
    let pg: TestPostgres;
    let basePool: Pool;
    let tempDir: string;

    beforeAll(async () => {
      pg = await startTestPostgres();
      basePool = pg.newPool(4);
      tempDir = mkdtempSync(join(tmpdir(), 'gc-batch2-pg-'));
    }, 60_000);

    afterAll(async () => {
      rmSync(tempDir, { recursive: true, force: true });
      await basePool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
    }, 30_000);

    async function createIsolatedSchema(timeZone?: string) {
      const schema = `s_${randomBytes(6).toString('hex')}`;
      await basePool.query(`CREATE SCHEMA "${schema}"`);
      await applyAllMigrations(basePool, schema);
      const pool = makeSchemaPool(basePool, schema, timeZone);
      return {
        schema,
        pool,
        drop: () => basePool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`),
      };
    }

    it('pg-script-pool fails closed on missing/invalid POSTGRES_URL and redacts secrets', async () => {
      expect(isPostgresScriptStore({})).toBe(false);
      expect(() => isPostgresScriptStore({ DATA_STORE: 'postgres' })).toThrow();
      expect(() =>
        openScriptPgPool({
          DATA_STORE: 'postgres',
          POSTGRES_URL: 'postgresql://user:s3cr3t@db.example.com:5432/prod',
        }),
      ).toThrow();
      expect(() =>
        openScriptPgPool({
          DATA_STORE: 'postgres',
          POSTGRES_URL:
            'postgres://user:s3cr3t@db.example.com:5432/?sslmode=require',
        }),
      ).toThrow();

      const validUrl =
        'postgres://ops:supersecret@db.internal:5432/gogocash?sslmode=require';
      expect(
        isPostgresScriptStore({
          DATA_STORE: 'postgres',
          POSTGRES_URL: validUrl,
        }),
      ).toBe(true);
      expect(describePostgresTarget(validUrl)).toEqual({
        host: 'db.internal',
        port: '5432',
        database: 'gogocash',
        label: 'db.internal:5432/gogocash',
      });
      expect(pgTargetFingerprint(validUrl)).toMatch(/^[0-9a-f]{16}$/);
      expect(
        redactPostgresSecrets(`err ${validUrl} failed`, validUrl),
      ).not.toContain('supersecret');
      expect(pgNewHexId()).toMatch(/^[0-9a-f]{24}$/);

      // CLI entrypoints fail closed with non-zero code / error when POSTGRES_URL is absent
      const prevErr = console.error;
      console.error = () => undefined;
      try {
        expect(
          await runCensusLegacyQuarantineCli([], { DATA_STORE: 'postgres' }),
        ).toBe(2);
        expect(
          await runPostReleaseChecksCli(['--since=2026-10-01T00:00:00Z'], {
            DATA_STORE: 'postgres',
          }),
        ).toBe(2);
        expect(
          await runShopNowPageReadinessCli([], { DATA_STORE: 'postgres' }),
        ).toBe(2);
        expect(
          await runUnattributedClickMatchCli(['--report=/tmp/missing.csv'], {
            DATA_STORE: 'postgres',
          }),
        ).toBe(2);
        await expect(
          runQuestTaskEventReconciliationCli({
            QUEST_TASK_V2_ENABLED: 'true',
            DATA_STORE: 'postgres',
          }),
        ).rejects.toThrow();
      } finally {
        console.error = prevErr;
      }
    });

    it('Group A scripts read real PostgreSQL 19 state accurately', async () => {
      const ctx = await createIsolatedSchema();
      try {
        const { pool } = ctx;
        const userA = hexId('aaaaaaaaaaaaaaaaaaaaaaaa');
        const userB = hexId('bbbbbbbbbbbbbbbbbbbbbbbb');
        const mcbA = hexId('111111111111111111111111');
        const brandA = hexId('222222222222222222222222');

        await pool.query(
          `INSERT INTO users (id, id_firebase, email, mobile)
           VALUES ($1, 'fb-a', 'a@example.com', '08123456789'),
                  ($2, 'fb-b', 'b@example.com', '08999999999')`,
          [userA, userB],
        );
        await pool.query(
          `INSERT INTO user_mycashbacks (id, buyer_id, phone_number, email, balance_stored, banned_stored)
           VALUES ($1, 'tmn.08123456789', '08123456789', 'a@example.com', true, false)`,
          [mcbA],
        );
        await pool.query(
          `INSERT INTO user_mycashback_links (user_id, array_index, mycashback_id)
           VALUES ($1, 0, $2)`,
          [userA, mcbA],
        );
        await pool.query(
          `INSERT INTO categories (id, name, image, banner, lifecycle_status)
           VALUES ($1, 'Electronics', '"https://storage.googleapis.com/cat/img.png"'::jsonb, '"cat-drive-id"'::jsonb, 'active')`,
          [hexId('333333333333333333333333')],
        );
        await pool.query(
          `INSERT INTO banners (id, image_1)
           VALUES ($1, 'local-media:banners/banner-local.png')`,
          [hexId('444444444444444444444444')],
        );
        await pool.query(
          `INSERT INTO offers (
             id, offer_id, offer_id_kind, merchant_id, offer_name, source, source_kind,
             brand_id, shop_now_url, tracking_link, merchant_domains, logo,
             partner_last_sync_state, partner_last_synced_at, updated_at, created_at
           )
           VALUES (
             $1, 501, 'number', 9001, 'Shopee TH', 'involve', 'string',
             $2, 'https://shopee.co.th/shop', 'https://invol.co/cl', ARRAY['shopee.co.th'],
             'https://storage.googleapis.com/brands/shopee.png',
             'succeeded', '2026-10-02T00:00:00Z', '2026-10-02T00:00:00Z', '2026-10-02T00:00:00Z'
           ),
           (
             $3, 502, 'number', 9002, 'Brand Other Offer', 'optimise', 'string',
             $2, NULL, NULL, NULL, NULL,
             'succeeded', '2026-10-02T00:00:00Z', '2026-10-02T00:00:00Z', '2026-10-02T00:00:00Z'
           )`,
          [
            hexId('555555555555555555555551'),
            brandA,
            hexId('555555555555555555555552'),
          ],
        );
        await pool.query(
          `INSERT INTO policy_integrity_states (id, key, migration_version, status, write_epoch, updated_at)
           VALUES ($1, $2, $3, 'ready', 1, '2026-10-02T00:00:00Z')`,
          [
            hexId('666666666666666666666666'),
            CATEGORY_INTEGRITY_STATE_KEY,
            CATEGORY_INTEGRITY_MIGRATION_VERSION,
          ],
        );
        await pool.query(
          `INSERT INTO mission_orders (id, status, partner_submitted_at, attachments)
           VALUES ($1, 'under_review', NULL, ARRAY['https://storage.googleapis.com/claims/c1.jpg'])`,
          [hexId('777777777777777777777777')],
        );

        // Conversions for census, review-quarantined-attribution, and click matching
        await pool.query(
          `INSERT INTO conversions (
             id, conversion_id, offer_id, offer_name, merchant_id, source,
             conversion_status, flag_reason, user_id, aff_sub1, currency,
             sale_amount, payout, datetime_conversion, raw, created_at
           )
           VALUES
             ($1, 7001, 501, 'Shopee TH', 9001, 'involve', 'quarantined', 'activation_receipt_unresolved',
              NULL, 'tmn.08123456789', 'THB', 100, 12.34, '2026-11-01T10:00:00Z',
              '{"original_conversion_status":"approved"}'::jsonb, '2026-11-01T10:05:00Z'),
             ($2, 7002, 501, 'Shopee TH', 9001, 'involve', 'quarantined', 'unmatched_attribution',
              $3, 'user_id:' || $3, 'THB', 200, 20.00, '2026-11-02T10:00:00Z',
              '{"original_conversion_status":"pending"}'::jsonb, '2026-11-02T10:05:00Z'),
             ($4, 7003, 502, 'Brand Other Offer', 9002, 'involve', 'quarantined', 'unmatched_attribution',
              $5, 'user_id:' || $5, 'THB', 300, 30.00, '2026-11-02T10:00:00Z',
              '{"original_conversion_status":"pending"}'::jsonb, '2026-11-02T10:05:00Z')`,
          [
            hexId('888888888888888888888881'),
            hexId('888888888888888888888882'),
            userA,
            hexId('888888888888888888888883'),
            userB,
          ],
        );

        // Deeplinks: userA clicked offer 501 (same_offer + legacy no-destination), userB clicked offer 501 (same_brand_other_offer for 502 + legacy no-destination)
        await pool.query(
          `INSERT INTO deeplinks (
             id, offer_id, offer_id_kind, merchant_id, user_id, user_id_kind,
             source, source_kind, destination_url, destination_url_kind,
             destination_hash, destination_hash_kind, click_date, click_date_kind, created_at
           )
           VALUES (
             $1, 501, 'number', 9001, $2, 'objectid',
             'involve', 'string', NULL, NULL,
             NULL, NULL, ARRAY['2026-11-02T09:50:00Z']::timestamptz[], 'array', '2026-11-02T09:50:00Z'
           )`,
          [hexId('999999999999999999999991'), userA],
        );
        await pool.query(
          `INSERT INTO deeplinks (
             id, offer_id, offer_id_kind, merchant_id, user_id, user_id_kind,
             source, source_kind, destination_url, destination_url_kind,
             click_date, click_date_kind, created_at
           )
           VALUES (
             $1, 501, 'number', 9001, $2, 'objectid',
             'involve', 'string', NULL, NULL,
             ARRAY['2026-11-02T09:50:00Z']::timestamptz[], 'array', '2026-11-02T09:50:00Z'
           )`,
          [hexId('999999999999999999999992'), userB],
        );

        // 1) census-legacy-quarantine
        const census = await runLegacyQuarantineCensusPostgres(pool);
        expect(census.total).toBe(1);
        expect(census.tmn.distinct_tags).toBe(1);
        expect(census.tmn.distinct_tags_found).toBe(1);
        expect(census.tmn.distinct_tags_linked).toBe(1);

        // 2) check-post-release-partner-syncs
        const syncReport = await runPostReleaseChecksPostgres(pool, {
          since: new Date('2026-10-01T00:00:00Z'),
        });
        expect(syncReport.claims.would_move).toBe(1);
        expect(syncReport.claims.status).toBe('NOT_YET');
        expect(syncReport.categoryIntegrity.status).toBe('PASS');
        expect(
          syncReport.catalogue.find((c) => c.source === 'optimise')?.status,
        ).toBe('PASS');

        // 3) check-shop-now-page-readiness
        const readiness = await loadShopNowPageReadinessPostgres(
          pool,
          new Date('2026-11-03T00:00:00Z'),
        );
        expect(readiness.programmes.length).toBeGreaterThanOrEqual(1);
        expect(readiness.legacyNoDestinationMembers).toBe(2);

        // 4) inventory-stored-media
        const media = await runStoredMediaInventoryPostgres(pool);
        expect(media.totals.gcs).toBeGreaterThanOrEqual(3);
        expect(media.totals.local).toBeGreaterThanOrEqual(1);
        expect(media.totals.drive_id).toBeGreaterThanOrEqual(1);

        // 5) review-quarantined-attribution
        const review = await runReviewQuarantinedAttributionPostgres(pool);
        expect(review.total).toBe(2);
        expect(review.evidence_buckets.same_offer).toBe(1);
        expect(review.evidence_buckets.same_brand_other_offer).toBe(1);

        // 6) match-unattributed-clicks (5 calibrated members + 1 held Xtra click)
        const baseClick = new Date('2026-11-05T12:00:00.000Z');
        for (let i = 1; i <= 5; i += 1) {
          const uid = hexId(`c0000000000000000000000${i}`);
          const cid = 8100 + i;
          await pool.query(
            `INSERT INTO conversions (
               id, conversion_id, offer_id, offer_name, merchant_id, source,
               conversion_status, user_id, aff_sub1, currency, sale_amount, payout, datetime_conversion
             )
             VALUES ($1, $2, 501, 'Shopee TH', 9001, 'involve', 'pending', $3, 'user_id:' || $3, 'THB', 100, 10, $4)`,
            [hexId(`d0000000000000000000000${i}`), cid, uid, baseClick],
          );
          await pool.query(
            `INSERT INTO deeplinks (
               id, offer_id, offer_id_kind, merchant_id, user_id, user_id_kind,
               source, source_kind, click_date, click_date_kind
             )
             VALUES ($1, 501, 'number', 9001, $2, 'objectid', 'involve', 'string', $3::timestamptz[], 'array')`,
            [hexId(`e0000000000000000000000${i}`), uid, [baseClick]],
          );
        }
        const xtraUser = hexId('f11111111111111111111111');
        const heldClickAt = new Date('2026-11-05T12:10:00.000Z');
        await pool.query(
          `INSERT INTO conversions (
             id, conversion_id, offer_id, offer_name, merchant_id, source,
             conversion_status, flag_reason, currency, sale_amount, payout,
             datetime_conversion, raw
           )
           VALUES ($1, 8200, 501, 'Shopee TH', 9001, 'involve', 'quarantined',
                   'unattributed_manual_link', 'THB', 200, 25, $2,
                   '{"original_conversion_status":"pending"}'::jsonb)`,
          [hexId('f22222222222222222222222'), heldClickAt],
        );
        await pool.query(
          `INSERT INTO deeplinks (
             id, offer_id, offer_id_kind, merchant_id, user_id, user_id_kind,
             source, source_kind, click_date, click_date_kind
           )
           VALUES ($1, 501, 'number', 9001, $2, 'objectid', 'involve_xtra_click', 'string', $3::timestamptz[], 'array')`,
          [
            hexId('f33333333333333333333333'),
            xtraUser,
            [new Date(heldClickAt.getTime() + 15_000)],
          ],
        );

        const csvLines = [
          'conversion_id,click_time',
          ...[1, 2, 3, 4, 5].map(
            (i) => `${8100 + i},${baseClick.toISOString()}`,
          ),
          `8200,${heldClickAt.toISOString()}`,
        ].join('\n');
        const clickMatch = await runUnattributedClickMatchPostgres(
          pool,
          parseClickReport(csvLines),
        );
        expect(
          (clickMatch.calibration as { calibrated: boolean }).calibrated,
        ).toBe(true);
        const matchedHeld = (
          clickMatch.results as Array<Record<string, unknown>>
        ).find((r) => r.conversion_id === '8200');
        expect(matchedHeld?.outcome).toBe('matched');
        expect(matchedHeld?.user_id).toBe(xtraUser);
      } finally {
        await ctx.drop();
      }
    });

    it('Group B scripts execute real Postgres reads, CAS updates, upserts, and fail-closed backups', async () => {
      const ctx = await createIsolatedSchema();
      try {
        const { pool } = ctx;
        const userA = hexId('a10000000000000000000001');

        // 7) archive-partner-reread-month
        await pool.query(
          `INSERT INTO conversions (
             id, user_id, conversion_id, offer_id, offer_name, merchant_id,
             conversion_status, source, datetime_conversion, currency, sale_amount, payout
           )
           VALUES ($1, $2, 9101, 501, 'Shopee', 9001, 'approved', 'involve', '2026-06-30T23:30:00Z', 'THB', 100, 10)`,
          [hexId('a20000000000000000000001'), userA],
        );
        await pool.query(
          `INSERT INTO tracking_taps (id, user_id, partner, result, occurred_at)
           VALUES ($1, $2, 'involve', 'success', '2026-06-15T05:00:00Z')`,
          [hexId('a30000000000000000000001'), userA],
        );
        await pool.query(
          `INSERT INTO mission_orders (id, user_id, user_id_kind, status, purchase_date, purchase_date_legacy)
           VALUES ($1, $2, 'objectid', 'pending', NULL, '2026-06-20')`,
          [hexId('a40000000000000000000001'), userA],
        );
        const archive = await readPartnerRereadArchiveMonthPostgres(
          pool,
          '2026-06',
        );
        expect(archive.tooMany).toEqual([]);
        expect(archive.found).toEqual({ conversions: 1, taps: 1, claims: 1 });
        expect(archive.rows).toHaveLength(3);

        // 8) ingest-impact-active-offers
        await pool.query(
          `INSERT INTO fee_rates (id, system, system_stored, system_kind)
           VALUES ($1, 20, true, 'number')`,
          [hexId('a50000000000000000000001')],
        );
        const impactCsv = [
          'Advertiser URL,Advertiser Category,Program ID,Program Name,Contract Status,Tracking Link,Allows Deep Linking,Payout,Currency',
          'https://example-shop.com,Shopping,12345,Example Impact Shop,Active,https://sheetspopaipro.sjv.io/c/6999675/3834578/12345,Yes,10% Online Sale,THB',
        ].join('\n');
        const firstIngest = await applyImpactSeedsPostgres(
          pool,
          impactCsv,
          new Date('2026-11-01T00:00:00Z'),
        );
        expect(firstIngest.feePercent).toBe(20);
        expect(firstIngest.inserted).toBe(1);
        expect(firstIngest.existing).toBe(0);

        // Operator enables the offer; re-ingest must preserve disabled=false, status & clean stale stored_null_keys
        await pool.query(
          `UPDATE offers
           SET disabled = false,
               status = 'active',
               stored_null_keys = ARRAY[
                 'sync_mode',
                 'partner_last_synced_at',
                 'partner_last_sync_state',
                 'affiliate_network_id',
                 'updatedAt',
                 'cashback_allowed'
               ]::text[]
           WHERE source = 'impact' AND offer_id = 12345`,
        );
        const secondIngest = await applyImpactSeedsPostgres(
          pool,
          impactCsv,
          new Date('2026-11-02T00:00:00Z'),
        );
        expect(secondIngest.inserted).toBe(0);
        expect(secondIngest.existing).toBe(1);
        const { rows: impactOffers } = await pool.query<{
          disabled: boolean;
          status: string;
          commission_store: unknown;
          stored_null_keys: string[] | null;
        }>(
          `SELECT disabled, status, commission_store, stored_null_keys FROM offers WHERE source = 'impact' AND offer_id = 12345`,
        );
        expect(impactOffers[0].disabled).toBe(false);
        expect(impactOffers[0].status).toBe('active');
        expect(Number(impactOffers[0].commission_store)).toBe(8);
        expect(impactOffers[0].stored_null_keys?.slice().sort()).toEqual([
          'cashback_allowed',
          'partner_last_sync_error',
        ]);

        // 9) repair-merchant-order-quarantine
        const qRowId = hexId('a60000000000000000000001');
        await pool.query(
          `INSERT INTO conversions (
             id, conversion_id, offer_id, offer_name, merchant_id, source,
             provider_account, provider_conversion_id, conversion_status,
             lifecycle_transition_id, currency, sale_amount, payout, datetime_conversion,
             adv_sub2
           )
           VALUES ($1, 9901, 501, 'Shopee', 9001, 'involve', 'default', 'pc-9901',
                   'approved', 'tx-9901', 'THB', 100, 10, '2026-11-01T00:00:00Z', 'ORD-9901')`,
          [hexId('a70000000000000000000001')],
        );
        await pool.query(
          `INSERT INTO quest_conversion_quarantine (
             id, ambiguity_key, source, provider_account, provider_conversion_id,
             reason, observed_high_water_version, payload, status
           )
           VALUES (
             $1, 'amb-9901', 'involve', 'default', 'pc-9901',
             $2, 1,
             '{"source":"involve","provider_account":"default","provider_conversion_id":"pc-9901","merchant_id":9001,"adv_sub2":"ORD-9901","conversion_id":9901}'::jsonb,
             'pending'
           )`,
          [qRowId, MERCHANT_ORDER_IDENTITY_CONFLICT],
        );
        const repairDry = await runMerchantOrderQuarantineRepairPostgres(pool, {
          apply: false,
        });
        expect(repairDry.report.resolved).toBe(0);
        expect(repairDry.report.byAction.resolve).toBe(1);

        const repairApply = await runMerchantOrderQuarantineRepairPostgres(
          pool,
          { apply: true, now: new Date('2026-11-03T00:00:00Z') },
        );
        expect(repairApply.report.resolved).toBe(1);
        const { rows: qAfter } = await pool.query<{
          status: string;
          resolution_transition_id: string | null;
        }>(
          `SELECT status, resolution_transition_id FROM quest_conversion_quarantine WHERE id = $1`,
          [qRowId],
        );
        expect(qAfter[0].status).toBe('resolved');
        expect(qAfter[0].resolution_transition_id).toBe('tx-9901');

        // 10) clear-category-terms-copies: dry-run works natively; --apply fails closed when backup table missing
        const catId = hexId('a80000000000000000000001');
        const termsText = 'First term line\nSecond term line';
        await pool.query(
          `INSERT INTO categories (id, name, lifecycle_status, sort_order, sort_order_kind)
           VALUES ($1, 'Travel', 'active', 1, 'number')`,
          [catId],
        );
        await pool.query(
          `INSERT INTO policies (id, category_id, terms)
           VALUES ($1, $2, $3::jsonb)`,
          [
            hexId('a90000000000000000000001'),
            catId,
            JSON.stringify({ translations: { en: termsText } }),
          ],
        );
        await pool.query(
          `INSERT INTO offers (
             id, offer_id, offer_id_kind, offer_name, source, source_kind,
             policy_category_id, custom_terms
           )
           VALUES ($1, 777, 'number', 'Travel Brand', 'involve', 'string', $2, $3)`,
          [hexId('aa0000000000000000000001'), catId, termsText],
        );
        expect(
          categoryTermsCopyMatch(termsText, {
            translations: { en: termsText },
          }),
        ).not.toBeNull();
        const termsEnv = createPostgresTermsCopyCleanupEnv(pool);
        const termsDry = await runTermsCopyCleanup({
          ...termsEnv,
          apply: false,
          expectPlan: null,
          runId: 'test-run',
          now: new Date('2026-11-03T00:00:00Z'),
          log: () => undefined,
        });
        expect(termsDry.clearPicked).toBe(1);
        await expect(
          runTermsCopyCleanup({
            ...termsEnv,
            apply: true,
            expectPlan: termsDry.planDigest,
            runId: 'test-run',
            now: new Date('2026-11-03T00:00:00Z'),
            log: () => undefined,
          }),
        ).rejects.toThrow(/offer_terms_copy_backups_4968/);
      } finally {
        await ctx.drop();
      }
    });

    it('Group C scripts reconcile MyCashback, cohorts, GoGoTrack merchants, quest evidence, manifests & legacy rewards on PG19', async () => {
      const ctx = await createIsolatedSchema();
      try {
        const { pool } = ctx;
        const userA = hexId('b10000000000000000000001');
        const userB = hexId('b10000000000000000000002');
        const userC = hexId('b10000000000000000000003');
        const mcbA1 = hexId('b20000000000000000000001');
        const mcbA2 = hexId('b20000000000000000000003');
        const mcbB = hexId('b20000000000000000000002');
        const w1 = hexId('b30000000000000000000001');
        const tail1 = w1.slice(-8);

        await pool.query(
          `INSERT INTO users (id, id_firebase, email, mobile)
           VALUES ($1, 'fb-c1', 'c1@example.com', '08111111111'),
                  ($2, 'fb-c2', NULL, '08222222222'),
                  ($3, 'fb-c3', 'c2@example.com', NULL)`,
          [userA, userB, userC],
        );
        await pool.query(
          `INSERT INTO user_mycashbacks (id, buyer_id, phone_number, email, balance_stored, banned_stored)
           VALUES ($1, 'tmn.08111111111.1', '08111111111', 'c1@example.com', true, false),
                  ($2, 'tmn.08111111111.2', '08111111111', 'c1b@example.com', true, false),
                  ($3, 'tmn.08222222222', '08222222222', 'c2@example.com', true, false)`,
          [mcbA1, mcbA2, mcbB],
        );
        await pool.query(
          `INSERT INTO user_mycashback_balances (user_mycashback_id, balance_stored, array_index, amount, currency)
           VALUES ($1, true, 0, 150, 'THB'),
                  ($2, true, 0, 50, 'THB'),
                  ($3, true, 0, 200, 'THB')`,
          [mcbA1, mcbA2, mcbB],
        );
        await pool.query(
          `INSERT INTO withdraws (
             id, amount_total, amount_net, percent_fee, status, method,
             user_id, conversion_id, currency, mycashback_id
           )
           VALUES ($1, 150, 150, 0, 'paid', 'bank', $2, ARRAY[]::bigint[], 'THB', ARRAY[$3])`,
          [w1, userB, mcbB],
        );

        // 11) resolve-mycashback-link-gaps (userA exclusive-bundle + userB contested-settled-owner)
        const gapDry = await runResolveMyCashbackLinkGapsPostgres(pool, {
          dryRun: true,
        });
        expect(gapDry.scanned).toBe(3);
        expect(gapDry.wouldLink).toBe(2);

        // 12) reconcile-legacy-mycashback-companions (dry-run -> apply void -> apply unvoid)
        const sheet = [
          'withdraw_id_tail,DECISION_void_or_keep,operator_note',
          `${tail1},void,duplicate companion`,
        ].join('\n');
        const voidDry = await runReconcileLegacyMyCashbackCompanionsPostgres(
          pool,
          {
            sheetText: sheet,
            apply: false,
            unvoid: false,
            log: () => undefined,
          },
        );
        expect(voidDry.changed).toBe(0);
        // Seed stale migrated compat markers on the companion row before void/unvoid
        await pool.query(
          `UPDATE withdraws
           SET updated_at_kind = 'raw',
               updated_at_raw = '"legacy-ts"'::jsonb,
               stored_absent_keys = ARRAY['updatedAt', 'mycashback_voided_at', 'mycashback_void_reason', 'extra_absent']::text[],
               stored_null_keys = ARRAY['updatedAt', 'mycashback_voided_at', 'mycashback_void_reason', 'extra_null']::text[]
           WHERE right(id, 8) = $1`,
          [tail1],
        );
        const voidApply = await runReconcileLegacyMyCashbackCompanionsPostgres(
          pool,
          {
            sheetText: sheet,
            apply: true,
            unvoid: false,
            now: new Date('2026-11-04T00:00:00Z'),
            log: () => undefined,
          },
        );
        expect(voidApply.changed).toBe(1);
        expect(voidApply.stillSettling).toBe(0);
        const { rows: voidedRows } = await pool.query<{
          updated_at_kind: string | null;
          updated_at_raw: unknown;
          stored_absent_keys: string[] | null;
          stored_null_keys: string[] | null;
        }>(
          `SELECT updated_at_kind, updated_at_raw, stored_absent_keys, stored_null_keys
           FROM withdraws WHERE right(id, 8) = $1`,
          [tail1],
        );
        expect(voidedRows[0].updated_at_kind).toBeNull();
        expect(voidedRows[0].updated_at_raw).toBeNull();
        expect(voidedRows[0].stored_absent_keys).toEqual(['extra_absent']);
        expect(voidedRows[0].stored_null_keys).toEqual(['extra_null']);

        const unvoidApply =
          await runReconcileLegacyMyCashbackCompanionsPostgres(pool, {
            sheetText: sheet,
            apply: true,
            unvoid: true,
            log: () => undefined,
          });
        expect(unvoidApply.changed).toBe(1);
        expect(unvoidApply.stillSettling).toBe(1);
        const { rows: unvoidedRows } = await pool.query<{
          updated_at_kind: string | null;
          updated_at_raw: unknown;
          stored_absent_keys: string[] | null;
          stored_null_keys: string[] | null;
        }>(
          `SELECT updated_at_kind, updated_at_raw, stored_absent_keys, stored_null_keys
           FROM withdraws WHERE right(id, 8) = $1`,
          [tail1],
        );
        expect(unvoidedRows[0].updated_at_kind).toBeNull();
        expect(unvoidedRows[0].updated_at_raw).toBeNull();
        expect(unvoidedRows[0].stored_absent_keys).toEqual(['extra_absent']);
        expect(unvoidedRows[0].stored_null_keys?.slice().sort()).toEqual([
          'extra_null',
          'mycashback_void_reason',
          'mycashback_voided_at',
        ]);

        // 13) reconcile-involve-pending-cohorts
        await pool.query(
          `INSERT INTO conversions (
             id, conversion_id, offer_id, offer_name, merchant_id, source,
             conversion_status, currency, sale_amount, payout, datetime_conversion, updated_at
           )
           VALUES
             ($1, 1001, 501, 'Shopee', 9001, 'involve', 'pending', 'THB', 100, 12.349, '2026-06-30T23:15:00Z', '2026-07-01T00:00:00Z'),
             ($2, -5, 501, 'Referral', 9001, 'involve', 'pending', 'THB', 0, 5.00, '2026-06-20T00:00:00Z', '2026-06-20T00:00:00Z')`,
          [
            hexId('b40000000000000000000001'),
            hexId('b40000000000000000000002'),
          ],
        );
        const cohorts = await runInvolvePendingCohortsDryRunPostgres(
          pool,
          { from: '2026-06', to: '2026-06' },
          new Date('2026-11-01T00:00:00Z'),
        );
        expect(cohorts.rows).toHaveLength(1);
        expect(cohorts.rows[0].cohort).toBe('2026-06');
        expect(cohorts.rows[0].totalCount).toBe(1);
        expect(cohorts.totalLockedPayoutThb).toBe(12.34);

        // 14) map-gototrack-merchants
        await pool.query(
          `INSERT INTO offers (
             id, offer_id, offer_id_kind, merchant_id, offer_name, source, source_kind,
             disabled, status, commission_store
           )
           VALUES ($1, 2001, 'number', 3001, 'Lazada TH', 'involve', 'string', false, 'active', 5.5)`,
          [hexId('b50000000000000000000001')],
        );
        await pool.query(
          `INSERT INTO gogosense_merchants (
             id, merchant_id, brand_id, brand_slug, merchant_name, offer_id,
             network_merchant_id, enabled, supply_status
           )
           VALUES ($1, 'gm-lazada', 'brand-lazada', 'lazada', 'Lazada', 2001, 0, false, 'catalog_offer')`,
          [hexId('b60000000000000000000001')],
        );
        const mapPort = createPostgresMapMerchantsPort(pool, {
          async loadOfferIndex() {
            return new Map([[2001, { offer_id: 2001, merchant_id: 3001 }]]);
          },
        });
        const mapDry = await runMapMerchants(mapPort, {
          mode: 'map',
          dryRun: true,
        });
        expect(mapDry.exitCode).toBe(0);
        expect(mapDry.plans).toHaveLength(1);
        const approvePath = join(tempDir, 'approve-map.json');
        writeFileSync(
          approvePath,
          JSON.stringify({
            generatedAt: '2026-11-01T00:00:00Z',
            operations: mapDry.plans,
          }),
        );
        const mapApply = await runMapMerchants(mapPort, {
          mode: 'map',
          dryRun: false,
          approveFile: approvePath,
        });
        expect(mapApply.writes).toBe(1);
        const mapEnable = await runMapMerchants(mapPort, {
          mode: 'enable',
          selectors: ['gm-lazada'],
        });
        expect(mapEnable.exitCode).toBe(0);
        const { rows: gmAfter } = await pool.query<{
          network_merchant_id: unknown;
          enabled: boolean;
        }>(
          `SELECT network_merchant_id, enabled FROM gogosense_merchants WHERE merchant_id = 'gm-lazada'`,
        );
        expect(Number(gmAfter[0].network_merchant_id)).toBe(3001);
        expect(gmAfter[0].enabled).toBe(true);

        // 15) reconcile-quest-task-events
        const taskRecResult = await runQuestTaskEventReconciliation(
          {
            requeueRetryable: async (n) => n - 499,
            reconcileMissingOutbox: async () => 2,
            resolveAuthoritativeQuarantine: async () => 0,
          },
          500,
          100,
        );
        expect(taskRecResult).toEqual({
          requeued_retryable: 1,
          repaired_outbox: 2,
          resolved_quarantine: 0,
        });

        // 16 + 17 + 18) generate-legacy-reward-evidence + resolve-legacy-reward-manifests + reconcile-legacy-quest-rewards
        const questId = hexId('b70000000000000000000001');
        const qStart = new Date('2026-08-01T00:00:00.000Z');
        const qEnd = new Date('2026-08-31T23:59:59.000Z');
        await pool.query(
          `INSERT INTO quests (
             id, reward_model, start_date, end_date, rewards,
             facebook_page, facebook_post, line,
             legacy_payout_reconciliation_status, legacy_payout_reconciliation_version
           )
           VALUES (
             $1, 'legacy_v1', $2, $3,
             '[{"rank":1,"reward":500,"currency":"THB"}]'::jsonb,
             'fb-p', 'fb-post', 'line-q',
             'pending', 1
           )`,
          [questId, qStart, qEnd],
        );

        const readers = createLegacyRewardEvidencePostgresReaders(pool);
        const evidenceOutPath = join(tempDir, 'evidence.json');
        const genDry = await runGenerate(
          {
            mode: 'dry-run',
            questId,
            reviewedBy: 'ops-tester',
            reviewReference: 'TICKET-6423',
            allowZeroPointWinners: false,
            attestExclusionsReviewed: false,
          },
          {
            ...readers,
            env: { QUEST_WINNER_GENERATOR_ENABLED: 'true' },
            now: new Date('2026-09-02T00:00:00.000Z'),
            stdout: () => undefined,
            fetchLeaderboard: async () => [{ user_id: userA, point: 120 }],
            fetchSpecial: async () => [
              { user_id: userA, special_point_next_round: 25 },
            ],
            writeFile: async (p, d) => writeFileSync(p, d, 'utf8'),
          },
        );
        expect(genDry.wrote).toBe(false);

        const genApply = await runGenerate(
          {
            mode: 'apply',
            questId,
            reviewedBy: 'ops-tester',
            reviewReference: 'TICKET-6423',
            out: evidenceOutPath,
            confirmQuest: questId,
            confirmLeaderboardHash: genDry.leaderboardHash,
            allowZeroPointWinners: false,
            attestExclusionsReviewed: true,
          },
          {
            ...readers,
            env: { QUEST_WINNER_GENERATOR_ENABLED: 'true' },
            now: new Date('2026-09-02T00:00:00.000Z'),
            stdout: () => undefined,
            fetchLeaderboard: async () => [{ user_id: userA, point: 120 }],
            fetchSpecial: async () => [
              { user_id: userA, special_point_next_round: 25 },
            ],
            writeFile: async (p, d) => writeFileSync(p, d, 'utf8'),
          },
        );
        expect(genApply.wrote).toBe(true);
        const parsedEvidence = JSON.parse(
          readFileSync(evidenceOutPath, 'utf8'),
        );

        const targetFp = 'pg19-test-fp';
        const manifestStore = new PostgresLegacyManifestResolutionStore(pool);
        const resDry = await executeLegacyManifestResolution(
          manifestStore,
          parsedEvidence,
          {
            mode: 'dry-run',
            questId,
            evidenceFile: evidenceOutPath,
          },
          targetFp,
        );
        const resApply1 = await executeLegacyManifestResolution(
          manifestStore,
          parsedEvidence,
          {
            mode: 'apply',
            questId,
            evidenceFile: evidenceOutPath,
            confirmQuest: questId,
            confirmTarget: targetFp,
            confirmChecksum: resDry.plan.plan_checksum,
          },
          targetFp,
        );
        expect(resApply1.outcome).toBe('inserted');
        const resApply2 = await executeLegacyManifestResolution(
          manifestStore,
          parsedEvidence,
          {
            mode: 'apply',
            questId,
            evidenceFile: evidenceOutPath,
            confirmQuest: questId,
            confirmTarget: targetFp,
            confirmChecksum: resDry.plan.plan_checksum,
          },
          targetFp,
        );
        expect(resApply2.outcome).toBe('already_applied');

        // Insert a special_point_quest row + conversion to reconcile and rollback
        await pool.query(
          `INSERT INTO points (id, user_id, user_id_kind, point, type, action, created_at)
           VALUES ($1, $2, 'objectid', 25, 'add', 'special_point_quest', '2026-08-20T00:00:00Z')`,
          [hexId('b80000000000000000000001'), userA],
        );

        const recStore = new PostgresLegacyRewardReconciliationStore(pool);
        const recDry = await executeLegacyRewardReconciliation(
          recStore,
          { mode: 'dry-run', runId: 'run-dry-1' },
          targetFp,
        );
        expect(recDry.mode).toBe('dry-run');

        const recApply = await executeLegacyRewardReconciliation(
          recStore,
          {
            mode: 'apply',
            runId: 'run-apply-1',
            confirmChecksum: recDry.evidence_checksum,
            confirmTarget: targetFp,
          },
          targetFp,
        );
        expect(recApply.mode).toBe('apply');
        expect(recApply.indexes_verified.length).toBeGreaterThanOrEqual(6);
        expect(recApply.applied.updated).toBeGreaterThanOrEqual(1);

        const rollbackReport = await executeLegacyRewardRollback(
          recStore,
          recApply,
          {
            mode: 'rollback',
            runId: 'run-rb-1',
            confirmChecksum: recApply.rollback_checksum,
            confirmTarget: targetFp,
          },
          targetFp,
        );
        expect(rollbackReport.mode).toBe('rollback');
        expect(rollbackReport.applied.updated).toBeGreaterThanOrEqual(1);
      } finally {
        await ctx.drop();
      }
    });

    describeZones(
      'UTC cohort & month boundaries under TZ=America/New_York',
      () => {
        it('keeps UTC cohorts & archive bounds invariant under America/New_York session timezone', async () => {
          const ctx = await createIsolatedSchema(ZONE_NEW_YORK);
          try {
            const { pool } = ctx;
            const userA = hexId('c10000000000000000000001');
            // 2026-06-30T23:30:00Z is 2026-06-30 19:30 EDT;
            // 2026-07-01T01:30:00Z is 2026-06-30 21:30 EDT (previous day in NY, MUST belong to UTC 2026-07!)
            await pool.query(
              `INSERT INTO conversions (
               id, user_id, conversion_id, offer_id, offer_name, merchant_id,
               source, conversion_status, currency, sale_amount, payout, datetime_conversion, updated_at
             )
             VALUES
               ($1, $2, 12001, 501, 'Shopee', 9001, 'involve', 'pending', 'THB', 100, 10, '2026-06-30T23:30:00Z', '2026-06-30T23:30:00Z'),
               ($3, $2, 12002, 501, 'Shopee', 9001, 'involve', 'pending', 'THB', 100, 20, '2026-07-01T01:30:00Z', '2026-07-01T01:30:00Z')`,
              [
                hexId('c20000000000000000000001'),
                userA,
                hexId('c20000000000000000000002'),
              ],
            );

            const archiveJune = await readPartnerRereadArchiveMonthPostgres(
              pool,
              '2026-06',
            );
            expect(archiveJune.found.conversions).toBe(1);
            expect(archiveJune.rows[0].conversion_id).toBe(12001);

            const cohorts = await runInvolvePendingCohortsDryRunPostgres(
              pool,
              undefined,
              new Date('2026-11-01T00:00:00Z'),
            );
            expect(cohorts.rows.map((r) => [r.cohort, r.totalCount])).toEqual([
              ['2026-06', 1],
              ['2026-07', 1],
            ]);
          } finally {
            await ctx.drop();
          }
        });
      },
    );
  },
);
