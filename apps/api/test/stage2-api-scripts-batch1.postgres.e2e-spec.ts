import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import type pg from 'pg';

import { PostgresPosthogPersonDeletionAdapter } from 'src/analytics/posthog-person-deletion.postgres.adapter';
import { PosthogPersonDeletionService } from 'src/analytics/posthog-person-deletion.service';
import { runMigrations } from 'src/data-access/postgres/migration-runner';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { runAdjudicateCli } from '../scripts/adjudicate-mycashback-link';
import { main as runApplyBrandLinkageCli } from '../scripts/apply-brand-affiliate-linkage';
import { runConfigureManualOfferProviderCli } from '../scripts/configure-manual-offer-provider';
import { runConfigureQuestScoringCli } from '../scripts/configure-quest-provisional-scoring';
import { runClosureCountCli } from '../scripts/count-account-closure-payouts';
import { runMinimiseCli } from '../scripts/minimise-usermycashbacks';
import { assertQuestScoreOperatorDataStore } from '../scripts/operate-quest-conversion-score';
import {
  createScriptPgPool,
  describePgTarget,
  resolveScriptDataStore,
} from '../scripts/pg-script-client';
import { runDrainScript } from '../scripts/posthog-deletion-drain';
import { runPurgeIdentityDocumentFieldsCli } from '../scripts/purge-identity-document-fields';
import { prepareRun as prepareRequeueQuestScoreRun } from '../scripts/requeue-quest-score-conversions';
import { runSupportRetentionSweepCli } from '../scripts/support-retention-sweep';
import { runSyncPayoutRecordsCli } from '../scripts/sync-payout-records';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[stage2-api-scripts-batch1 postgres spec] skipped: ${skipReason}`,
  );
}

const PG_TEST_URL = 'postgres://user:pass@localhost:5432/gogocash_test';
const PG_TEST_TARGET = 'localhost:5432/gogocash_test';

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
  'Stage 2 #6423 Active API Ops Scripts Batch 1 (PostgreSQL 19)',
  () => {
    let server: TestPostgres;
    let schema: string;
    let adminPool: pg.Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('scripts1');
      const migratePool = server.newPool(2);
      await runMigrations(migratePool, schema, { apply: true });
      adminPool = await createScopedPool(server, schema, 'America/New_York');
    }, 60_000);

    afterAll(async () => {
      await server?.stop();
    });

    it('fails closed on missing POSTGRES_URL, weakened TLS, or unsupported DATA_STORE', () => {
      expect(() => resolveScriptDataStore({ DATA_STORE: 'sqlite' })).toThrow(
        /mongo.*postgres/i,
      );
      expect(() => describePgTarget(undefined)).toThrow(
        /POSTGRES_URL is required/i,
      );
      expect(() =>
        describePgTarget('postgres://u:p@localhost:5432/db?sslmode=disable'),
      ).toThrow(/sslmode/i);
      expect(() =>
        describePgTarget(
          'postgres://u:p@localhost:5432/db?sslrejectunauthorized=false',
        ),
      ).toThrow(/TLS certificate verification/i);
      expect(() =>
        createScriptPgPool('postgres://u:p@localhost:5432/db?sslmode=prefer', {
          applicationName: 'test',
        }),
      ).toThrow(/sslmode/i);
    });

    it('1. posthog-deletion-drain drains/suppresses against PG19 and fails closed on bad POSTGRES_URL', async () => {
      const stdout: string[] = [];
      const stderr: string[] = [];
      const refusedCode = await runDrainScript(['status'], {
        env: { DATA_STORE: 'postgres' },
        stdin: new PassThrough(),
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
      });
      expect(refusedCode).toBe(2);
      expect(stderr.join('\n')).toMatch(/POSTGRES_URL is required/i);

      const deletionId = oid('101');
      await adminPool.query(
        `INSERT INTO posthog_person_deletions (
           id, distinct_id, status, attempts, available_at, error_count, requested_at
         ) VALUES ($1, $2, 'pending', 0, NOW() - INTERVAL '1 minute', 0, NOW() - INTERVAL '2 minutes')`,
        [deletionId, 'anon-distinct-1'],
      );

      const out2: string[] = [];
      const err2: string[] = [];
      const code = await runDrainScript(['status'], {
        env: {
          DATA_STORE: 'postgres',
          POSTGRES_URL: PG_TEST_URL,
          POSTHOG_PERSONAL_API_KEY: 'phx_test_dummy_key',
        },
        stdin: new PassThrough(),
        stdout: (line) => out2.push(line),
        stderr: (line) => err2.push(line),
        connect: async () => {
          const pool = await createScopedPool(server, schema);
          const port = new PostgresPosthogPersonDeletionAdapter(pool);
          const service = new PosthogPersonDeletionService(port);
          return {
            port,
            advance: (now, auth) => service.advanceOne(now, auth),
            close: () => pool.end(),
          };
        },
      });
      expect(code).toBe(0);
      expect(err2).toEqual([]);
      expect(out2.join('\n')).toMatch(/waiting:\s*1/);
    });

    it('2. support-retention-sweep dry-run and apply delete due threads, items, and cursors on PG19', async () => {
      const prevEnv = process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
      process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
      try {
        const dueThreadId = oid('201');
        const activeThreadId = oid('202');
        const dueMsgId = oid('203');
        const userId = oid('204');
        const campaignId = oid('205');
        const dueInboxId = oid('206');
        const dueCursorId = oid('207');

        const dueAt = new Date(Date.now() - 10 * 86_400_000);
        const futureAt = new Date(Date.now() + 10 * 86_400_000);
        const oldAt = new Date(Date.now() - 400 * 86_400_000);

        await adminPool.query(
          `INSERT INTO support_threads (
             id, channel, channel_user_id, gogocash_user_id, gogocash_user_id_kind, retain_until
           ) VALUES
             ($1, 'line', 'line-user-201', $3, 'objectid', $4),
             ($2, 'line', 'line-user-202', $3, 'objectid', $5)`,
          [dueThreadId, activeThreadId, userId, dueAt, futureAt],
        );
        await adminPool.query(
          `INSERT INTO support_messages (id, thread_id, direction, body, created_at)
           VALUES ($1, $2, 'inbound', 'old note', $3)`,
          [dueMsgId, dueThreadId, oldAt],
        );
        await adminPool.query(
          `INSERT INTO campaign_inbox_items (id, user_id, campaign_id, created_at)
           VALUES ($1, $2, $3, $4)`,
          [dueInboxId, userId, campaignId, oldAt],
        );
        await adminPool.query(
          `INSERT INTO campaign_inbox_cursors (id, user_id, read_through_at, updated_at)
           VALUES ($1, $2, $3, $3)`,
          [dueCursorId, userId, oldAt],
        );

        const dryCode = await runSupportRetentionSweepCli(
          ['--dry-run'],
          { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
          { connectPg: () => createScopedPool(server, schema) },
        );
        expect(dryCode).toBe(0);
        const beforeThreads = await adminPool.query<{ count: number }>(
          'SELECT COUNT(*)::int AS count FROM support_threads',
        );
        expect(beforeThreads.rows[0].count).toBe(2);

        const applyCode = await runSupportRetentionSweepCli(
          ['--apply'],
          {
            DATA_STORE: 'postgres',
            POSTGRES_URL: PG_TEST_URL,
            SUPPORT_RETENTION_SWEEP_ENABLED: '1',
          },
          { connectPg: () => createScopedPool(server, schema) },
        );
        expect(applyCode).toBe(0);

        const afterThreads = await adminPool.query<{ id: string }>(
          'SELECT id FROM support_threads ORDER BY id',
        );
        expect(afterThreads.rows.map((r) => r.id)).toEqual([activeThreadId]);
        const afterMsgs = await adminPool.query<{ count: number }>(
          'SELECT COUNT(*)::int AS count FROM support_messages WHERE thread_id = $1',
          [dueThreadId],
        );
        expect(afterMsgs.rows[0].count).toBe(0);
        const afterItems = await adminPool.query<{ count: number }>(
          'SELECT COUNT(*)::int AS count FROM campaign_inbox_items WHERE id = $1',
          [dueInboxId],
        );
        expect(afterItems.rows[0].count).toBe(0);
        const afterCursors = await adminPool.query<{ count: number }>(
          'SELECT COUNT(*)::int AS count FROM campaign_inbox_cursors WHERE id = $1',
          [dueCursorId],
        );
        expect(afterCursors.rows[0].count).toBe(0);
      } finally {
        if (prevEnv === undefined) {
          delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
        } else {
          process.env.SUPPORT_RETENTION_SWEEP_ENABLED = prevEnv;
        }
      }
    });

    it('3. purge-identity-document-fields strips id_card/passport from users.extra on PG19', async () => {
      const userOnlyIds = oid('301');
      const userWithExtra = oid('302');
      await adminPool.query(
        `INSERT INTO users (id, id_firebase, extra)
         VALUES
           ($1, 'fb-301', '{"id_card":"1234567890123","passport":"AA999"}'::jsonb),
           ($2, 'fb-302', '{"id_card":"","other_note":"keep"}'::jsonb)`,
        [userOnlyIds, userWithExtra],
      );

      const dryCode = await runPurgeIdentityDocumentFieldsCli(
        ['--dry-run'],
        { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
        { connectPg: () => createScopedPool(server, schema) },
      );
      expect(dryCode).toBe(0);

      const applyCode = await runPurgeIdentityDocumentFieldsCli(
        ['--apply'],
        { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
        { connectPg: () => createScopedPool(server, schema) },
      );
      expect(applyCode).toBe(0);

      const res = await adminPool.query<{ id: string; extra: unknown }>(
        'SELECT id, extra FROM users WHERE id = ANY($1::text[]) ORDER BY id',
        [[userOnlyIds, userWithExtra]],
      );
      expect(res.rows).toEqual([
        { id: userOnlyIds, extra: null },
        { id: userWithExtra, extra: { other_note: 'keep' } },
      ]);
    });

    it('4. minimise-usermycashbacks enforces PG confirmation, spares linked/money/null-amount rows, and strips unlinked rows', async () => {
      const userId = oid('401');
      const linkedAcc = oid('402');
      const moneyAcc = oid('403');
      const unreadableAcc = oid('404');
      const eligibleAcc = oid('405');

      await adminPool.query(
        `INSERT INTO users (id, id_firebase) VALUES ($1, 'fb-401')`,
        [userId],
      );
      await adminPool.query(
        `INSERT INTO user_mycashback_links (user_id, array_index, mycashback_id)
         VALUES ($1, 0, $2)`,
        [userId, linkedAcc],
      );
      await adminPool.query(
        `INSERT INTO user_mycashbacks (
           id, buyer_id, phone_number, email, first_name, balance_stored, banned_stored, withdrawal_password
         ) VALUES
           ($1, 'tmn.0811111111', '0811111111', 'linked@example.com', 'Linked', FALSE, FALSE, 'secret1'),
           ($2, 'tmn.0822222222', '0822222222', 'money@example.com', 'Money', TRUE, FALSE, 'secret2'),
           ($3, 'tmn.0833333333', '0833333333', 'nullamt@example.com', 'NullAmt', TRUE, FALSE, 'secret3'),
           ($4, 'tmn.0844444444', '0844444444', 'strip@example.com', 'Strip', TRUE, FALSE, 'secret4')`,
        [linkedAcc, moneyAcc, unreadableAcc, eligibleAcc],
      );
      await adminPool.query(
        `INSERT INTO user_mycashback_balances (user_mycashback_id, balance_stored, array_index, entry_id, amount, currency)
         VALUES
           ($1, TRUE, 0, $4, 25.50, 'THB'),
           ($2, TRUE, 0, $5, NULL, 'THB'),
           ($3, TRUE, 0, $6, 0, 'THB')`,
        [
          moneyAcc,
          unreadableAcc,
          eligibleAcc,
          oid('411'),
          oid('412'),
          oid('413'),
        ],
      );

      const badErr: string[] = [];
      const badCode = await runMinimiseCli(
        ['--apply', '--confirm-target=wrong/db'],
        {
          DATA_STORE: 'postgres',
          POSTGRES_URL: PG_TEST_URL,
          RAILWAY_ENVIRONMENT_NAME: 'preview',
        },
        {
          connect: async () => {
            throw new Error('mongo not expected');
          },
          connectPg: () => createScopedPool(server, schema),
          out: () => undefined,
          err: (line) => badErr.push(line),
        },
      );
      expect(badCode).toBe(2);
      expect(badErr.join('\n')).toMatch(
        /--confirm-target=localhost:5432\/gogocash_test/,
      );

      const out: string[] = [];
      const err: string[] = [];
      const okCode = await runMinimiseCli(
        [
          '--apply',
          `--confirm-target=${PG_TEST_TARGET}`,
          '--confirm-environment=preview',
          '--confirm-backup=pg-backup-2026-12-08',
        ],
        {
          DATA_STORE: 'postgres',
          POSTGRES_URL: PG_TEST_URL,
          RAILWAY_ENVIRONMENT_NAME: 'preview',
        },
        {
          connect: async () => {
            throw new Error('mongo not expected');
          },
          connectPg: () => createScopedPool(server, schema),
          out: (line) => out.push(line),
          err: (line) => err.push(line),
        },
      );
      expect(err).toEqual([]);
      expect(okCode).toBe(0);

      const rows = await adminPool.query<{
        id: string;
        email: string | null;
        first_name: string | null;
        withdrawal_password: string | null;
      }>(
        'SELECT id, email, first_name, withdrawal_password FROM user_mycashbacks WHERE id = ANY($1::text[]) ORDER BY id',
        [[linkedAcc, moneyAcc, unreadableAcc, eligibleAcc]],
      );
      expect(rows.rows).toEqual([
        {
          id: linkedAcc,
          email: 'linked@example.com',
          first_name: 'Linked',
          withdrawal_password: null,
        },
        {
          id: moneyAcc,
          email: 'money@example.com',
          first_name: 'Money',
          withdrawal_password: null,
        },
        {
          id: unreadableAcc,
          email: 'nullamt@example.com',
          first_name: 'NullAmt',
          withdrawal_password: null,
        },
        {
          id: eligibleAcc,
          email: null,
          first_name: null,
          withdrawal_password: null,
        },
      ]);
    });

    it('5. adjudicate-mycashback-link validates dry-run/apply and links contested account on PG19', async () => {
      const userId = oid('501');
      const accountId = oid('502');
      await adminPool.query(
        `INSERT INTO users (
           id, id_firebase, mobile, email, mycashback_linked_ids_kind, stored_null_keys
         ) VALUES (
           $1, 'fb-501', '0899990001', 'adj@example.com', 'null',
           ARRAY['mycashback_linked_ids', 'mycashback_linked_at', 'mycashback_linked_by']::text[]
         )`,
        [userId],
      );
      await adminPool.query(
        `INSERT INTO user_mycashbacks (
           id, buyer_id, phone_number, email, balance_stored, banned_stored
         ) VALUES ($1, 'tmn.0899990001', '0899990001', 'adj@example.com', TRUE, FALSE)`,
        [accountId],
      );
      await adminPool.query(
        `INSERT INTO user_mycashback_balances (user_mycashback_id, balance_stored, array_index, amount, currency)
         VALUES ($1, TRUE, 0, 50.25, 'THB')`,
        [accountId],
      );

      const dryCode = await runAdjudicateCli(
        [
          '--user',
          userId,
          '--account',
          accountId,
          '--reason',
          'Verified phone and ticket #1234',
        ],
        { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
        { log: () => undefined, error: () => undefined },
        { connectPg: () => createScopedPool(server, schema) },
      );
      expect(dryCode).toBe(0);

      const applyCode = await runAdjudicateCli(
        [
          '--user',
          userId,
          '--account',
          accountId,
          '--reason',
          'Verified phone and ticket #1234',
          '--apply',
        ],
        {
          DATA_STORE: 'postgres',
          POSTGRES_URL: PG_TEST_URL,
          MYCASHBACK_ADJUDICATION_ENABLED: 'true',
        },
        { log: () => undefined, error: () => undefined },
        { connectPg: () => createScopedPool(server, schema) },
      );
      expect(applyCode).toBe(0);

      const links = await adminPool.query<{ mycashback_id: string }>(
        'SELECT mycashback_id FROM user_mycashback_links WHERE user_id = $1',
        [userId],
      );
      expect(links.rows.map((r) => r.mycashback_id)).toEqual([accountId]);

      const userMeta = await adminPool.query<{
        mycashback_linked_ids_kind: string | null;
        mycashback_linked_ids_raw: unknown;
        mycashback_linked_by: string | null;
        mycashback_linked_at: Date | null;
        updated_at: Date | null;
        stored_null_keys: string[] | null;
      }>(
        `SELECT
           mycashback_linked_ids_kind,
           mycashback_linked_ids_raw,
           mycashback_linked_by,
           mycashback_linked_at,
           updated_at,
           stored_null_keys
         FROM users
         WHERE id = $1`,
        [userId],
      );
      expect(userMeta.rows[0].mycashback_linked_ids_kind).toBe('array');
      expect(userMeta.rows[0].mycashback_linked_ids_raw).toBeNull();
      expect(userMeta.rows[0].mycashback_linked_by).toMatch(
        /^admin:adjudication:/,
      );
      expect(userMeta.rows[0].mycashback_linked_at).toBeInstanceOf(Date);
      expect(userMeta.rows[0].updated_at).toBeInstanceOf(Date);
      expect(userMeta.rows[0].stored_null_keys).toBeNull();
    });

    it('6. sync-payout-records syncs conversion and wallet_adjustment payout records on PG19', async () => {
      const userId = oid('601');
      const convDocId = oid('602');
      const adjDocId = oid('603');
      const now = new Date('2026-10-01T00:00:00.000Z');

      await adminPool.query(
        `INSERT INTO conversions (
           id, conversion_id, offer_id, offer_name, merchant_id, user_id,
           conversion_status, datetime_conversion, currency, sale_amount, payout,
           quest_synthetic_reward, reward_idempotency_key, add_point
         ) VALUES (
           $1, 900101, 1001, 'reward_conversion_quest', 55, $2,
           'approved', $3, 'THB', 100, 8, TRUE, 'rk-602', FALSE
         )`,
        [convDocId, userId, now],
      );
      await adminPool.query(
        `INSERT INTO wallet_adjustments (
           id, user_id, type, amount, currency, reason, reward_kind,
           admin_id, admin_name, idempotency_key, idempotency_effect_hash, created_at
         ) VALUES (
           $1, $2, 'credit', 15, 'THB', 'Manual reward', 'compensation',
           'adm1', 'Admin', 'idem-sync-603', 'hash-603', $3
         )`,
        [adjDocId, userId, now],
      );

      await expect(
        runSyncPayoutRecordsCli(
          ['--apply', '--confirm-target=wrong/db'],
          { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
          { connectPg: () => createScopedPool(server, schema) },
        ),
      ).rejects.toThrow(/--confirm-target=localhost:5432\/gogocash_test/);

      const res = await runSyncPayoutRecordsCli(
        ['--apply', `--confirm-target=${PG_TEST_TARGET}`],
        { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
        { connectPg: () => createScopedPool(server, schema) },
      );
      expect(res.exitCode).toBe(0);

      const synced = await adminPool.query<{
        origin_collection: string;
        origin_id: string;
        amount: string;
      }>(
        'SELECT origin_collection, origin_id, amount::text AS amount FROM payout_records WHERE user_id = $1 ORDER BY origin_id',
        [userId],
      );
      expect(synced.rows).toEqual([
        { origin_collection: 'conversions', origin_id: convDocId, amount: '8' },
        {
          origin_collection: 'walletadjustments',
          origin_id: adjDocId,
          amount: '15',
        },
      ]);
    });

    it('7. configure-quest-provisional-scoring sets Asia/Bangkok window atomically on PG19 under TZ=America/New_York', async () => {
      const questId = oid('701');
      await adminPool.query(
        `INSERT INTO quests (
           id, status, publication_status, start_date, end_date,
           reward_distribution_mode, reward_distribution_delay_days, rewards
         ) VALUES (
           $1, 'active', 'published', '2026-08-01T00:00:00Z', '2026-08-31T16:59:59Z',
           'after_days', 14, '[{"rank":1,"amount":100}]'::jsonb
         )`,
        [questId],
      );

      const logs: string[] = [];
      const errors: string[] = [];
      const applyCode = await runConfigureQuestScoringCli(
        [
          '--quest',
          questId,
          '--month',
          '2026-08',
          '--state',
          'live',
          '--grace-days',
          '6',
          '--apply',
        ],
        { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
        {
          log: (line) => logs.push(line),
          error: (line) => errors.push(line),
          connectPg: () => createScopedPool(server, schema, 'America/New_York'),
        },
      );
      expect(errors).toEqual([]);
      expect(applyCode).toBe(0);

      const row = await adminPool.query<{
        provisional_scoring_policy: string;
        provisional_scoring_state: string;
        provisional_scoring_window_start_at: Date;
        provisional_scoring_window_end_exclusive_at: Date;
        provisional_scoring_arrival_grace_end_at: Date;
      }>(
        `SELECT
           provisional_scoring_policy,
           provisional_scoring_state,
           provisional_scoring_window_start_at,
           provisional_scoring_window_end_exclusive_at,
           provisional_scoring_arrival_grace_end_at
         FROM quests
         WHERE id = $1`,
        [questId],
      );
      expect(row.rows[0].provisional_scoring_policy).toBe('tracked_pending_v1');
      expect(row.rows[0].provisional_scoring_state).toBe('live');
      expect(
        row.rows[0].provisional_scoring_window_start_at.toISOString(),
      ).toBe('2026-07-31T17:00:00.000Z');
      expect(
        row.rows[0].provisional_scoring_window_end_exclusive_at.toISOString(),
      ).toBe('2026-08-31T17:00:00.000Z');
      expect(
        row.rows[0].provisional_scoring_arrival_grace_end_at.toISOString(),
      ).toBe('2026-09-06T17:00:00.000Z');

      const secondErrs: string[] = [];
      const secondCode = await runConfigureQuestScoringCli(
        ['--quest', questId, '--month', '2026-08', '--apply'],
        { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
        {
          log: () => undefined,
          error: (line) => secondErrs.push(line),
          connectPg: () => createScopedPool(server, schema, 'America/New_York'),
        },
      );
      expect(secondCode).toBe(1);
      expect(secondErrs.join('\n')).toMatch(
        /already carries provisional_scoring/,
      );
    });

    it('8. configure-manual-offer-provider verifies policy gates and binds manual+provider offers atomically on PG19', async () => {
      const manualId = oid('801');
      const providerId = oid('802');
      const receiptId = oid('803');
      const updated = new Date('2026-10-05T12:00:00.000Z');

      try {
        await adminPool.query(
          `INSERT INTO offers (
             id, offer_id, merchant_id, offer_name, source, status, disabled,
             disabled_text, tracking_link, max_cap, currency, flow_type,
             tracking_period_mode, tracking_days, confirm_days,
             provider_offer_id_kind, stored_null_keys, updated_at
           ) VALUES
             ($1, 88001, 88001, 'Manual Offer', 'manual', 'approved', FALSE, NULL, 'https://example.com/go', 50, 'THB', 'three_step', 'day', 7, 30, 'null', ARRAY['provider_offer_id', 'provider_merchant_id']::text[], $3),
             ($2, 4648, 103494, 'Provider Offer', 'involve', 'approved', TRUE, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ARRAY['manual_policy_reserved_by_offer_id']::text[], $3)`,
          [manualId, providerId, updated],
        );

        // Incomplete live activation receipt must block --apply before fixing.
        await adminPool.query(
          `INSERT INTO gogosense_activation_events (
             id, source, offer_id, provider_offer_id, provider_merchant_id, expires_at_kind, expires_at
           ) VALUES ($1, 'shop_detail_manual', 88001, 4648, 103494, 'date', NOW() + INTERVAL '1 day')`,
          [receiptId],
        );

        const dryLogs: string[] = [];
        const dryCode = await runConfigureManualOfferProviderCli(
          [
            '--manual-offer-id=88001',
            '--provider-offer-id=4648',
            '--provider-merchant-id=103494',
          ],
          { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
          {
            log: (line) => dryLogs.push(line),
            connectPg: () => createScopedPool(server, schema),
          },
        );
        expect(dryCode).toBe(0);
        const dryReport = JSON.parse(dryLogs.join('\n')) as {
          auditToken: string;
          incompleteLiveReceiptCount: number;
          manualProviderIdentity: { ready: boolean };
        };
        expect(dryReport.manualProviderIdentity.ready).toBe(true);
        expect(dryReport.incompleteLiveReceiptCount).toBe(1);

        await expect(
          runConfigureManualOfferProviderCli(
            [
              '--manual-offer-id=88001',
              '--provider-offer-id=4648',
              '--provider-merchant-id=103494',
              '--apply',
              '--confirm-audit-reviewed',
              `--confirm-target=${PG_TEST_TARGET}`,
              `--confirm-audit-token=${dryReport.auditToken}`,
            ],
            { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
            {
              log: () => undefined,
              connectPg: () => createScopedPool(server, schema),
            },
          ),
        ).rejects.toThrow(/incomplete|zero unexpired target receipts/i);

        await adminPool.query(
          `DELETE FROM gogosense_activation_events WHERE id = $1`,
          [receiptId],
        );

        const applyLogs: string[] = [];
        const applyCode = await runConfigureManualOfferProviderCli(
          [
            '--manual-offer-id=88001',
            '--provider-offer-id=4648',
            '--provider-merchant-id=103494',
            '--apply',
            '--confirm-audit-reviewed',
            `--confirm-target=${PG_TEST_TARGET}`,
            `--confirm-audit-token=${dryReport.auditToken}`,
          ],
          { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
          {
            log: (line) => applyLogs.push(line),
            connectPg: () => createScopedPool(server, schema),
          },
        );
        expect(applyCode).toBe(0);

        const offerRows = await adminPool.query<{
          id: string;
          provider_offer_id: string | null;
          provider_offer_id_kind: string | null;
          provider_offer_id_raw: unknown;
          provider_merchant_id: string | null;
          provider_merchant_id_kind: string | null;
          provider_merchant_id_raw: unknown;
          manual_policy_reserved_by_offer_id: string | null;
          disabled_text: string | null;
          stored_null_keys: string[] | null;
        }>(
          `SELECT
             id,
             provider_offer_id::text,
             provider_offer_id_kind,
             provider_offer_id_raw,
             provider_merchant_id::text,
             provider_merchant_id_kind,
             provider_merchant_id_raw,
             manual_policy_reserved_by_offer_id::text,
             disabled_text,
             stored_null_keys
           FROM offers
           WHERE id = ANY($1::text[])
           ORDER BY id`,
          [[manualId, providerId]],
        );
        expect(offerRows.rows).toEqual([
          {
            id: manualId,
            provider_offer_id: '4648',
            provider_offer_id_kind: null,
            provider_offer_id_raw: null,
            provider_merchant_id: '103494',
            provider_merchant_id_kind: null,
            provider_merchant_id_raw: null,
            manual_policy_reserved_by_offer_id: null,
            disabled_text: null,
            stored_null_keys: null,
          },
          {
            id: providerId,
            provider_offer_id: null,
            provider_offer_id_kind: null,
            provider_offer_id_raw: null,
            provider_merchant_id: null,
            provider_merchant_id_kind: null,
            provider_merchant_id_raw: null,
            manual_policy_reserved_by_offer_id: '88001',
            disabled_text: null,
            stored_null_keys: null,
          },
        ]);

        await expect(
          runConfigureManualOfferProviderCli(
            [
              '--manual-offer-id=88001',
              '--provider-offer-id=4648',
              '--provider-merchant-id=103494',
            ],
            {
              DATA_STORE: 'postgres',
              POSTGRES_URL: PG_TEST_URL,
            },
            {
              connectPg: async () => {
                throw new Error(`connection failed for ${PG_TEST_URL}`);
              },
            },
          ),
        ).rejects.toThrow('connection failed for <redacted>');
      } finally {
        await adminPool.query(
          'DELETE FROM gogosense_activation_events WHERE id = $1',
          [receiptId],
        );
        await adminPool.query('DELETE FROM offers WHERE id = ANY($1::text[])', [
          [manualId, providerId],
        ]);
      }
    });

    it('9. apply-brand-affiliate-linkage links offer, creates initial route, sets route-priority, and enriches top_brand_configs on PG19', async () => {
      const brandId = oid('901');
      const offerDocId = oid('902');
      const topConfigId = oid('903');

      await adminPool.query(
        `INSERT INTO brands (id, brand_name, brand_slug, disabled, stored_null_keys)
         VALUES ($1, 'Brand Nine', 'brand-nine', FALSE, ARRAY['route_mode']::text[])`,
        [brandId],
      );
      await adminPool.query(
        `INSERT INTO offers (
           id, offer_id, merchant_id, offer_name, source, status, disabled,
           disabled_text, brand_id_kind, stored_null_keys, partner_availability, countries
         ) VALUES (
           $1, 99002, 7702, 'Brand Nine TH', 'involve', 'approved', NULL,
           'false', 'null', ARRAY['brand_id']::text[], 'available', 'TH'
         )`,
        [offerDocId],
      );
      await adminPool.query(
        `INSERT INTO top_brand_configs (id, market, brands)
         VALUES ($1, 'TH', $2::jsonb)`,
        [topConfigId, JSON.stringify([{ offerId: offerDocId }])],
      );

      const dir = await mkdtemp(path.join(tmpdir(), 'brand-linkage-pg-'));
      try {
        const mappingPath = path.join(dir, 'mapping.json');
        const mappingRaw = JSON.stringify({
          version: 1,
          mappings: [{ offerId: offerDocId, brandId }],
        });
        await writeFile(mappingPath, mappingRaw, 'utf8');
        const sha = createHash('sha256').update(mappingRaw).digest('hex');

        const logs: string[] = [];
        const exitCode = await runApplyBrandLinkageCli(
          [
            '--apply',
            `--mapping-file=${mappingPath}`,
            '--confirm-audit-reviewed',
            `--confirm-target=${PG_TEST_TARGET}`,
            `--confirm-mapping-sha256=${sha}`,
          ],
          { DATA_STORE: 'postgres', POSTGRES_URL: PG_TEST_URL },
          {
            log: (line) => logs.push(line),
            connectPg: () => createScopedPool(server, schema),
          },
        );
        expect(exitCode).toBe(0);
        const report = JSON.parse(logs.join('\n')) as {
          stats: {
            offersLinked: number;
            initialRoutesEnsured: number;
            brandsMovedToRoutePriority: number;
            topBrandEntriesEnriched: number;
          };
        };
        expect(report.stats).toMatchObject({
          offersLinked: 1,
          initialRoutesEnsured: 1,
          brandsMovedToRoutePriority: 1,
          topBrandEntriesEnriched: 1,
        });

        const updatedOffer = await adminPool.query<{
          brand_id: string | null;
          brand_id_kind: string | null;
          brand_id_raw: unknown;
          stored_null_keys: string[] | null;
        }>(
          'SELECT brand_id, brand_id_kind, brand_id_raw, stored_null_keys FROM offers WHERE id = $1',
          [offerDocId],
        );
        expect(updatedOffer.rows[0]).toEqual({
          brand_id: brandId,
          brand_id_kind: 'objectid',
          brand_id_raw: null,
          stored_null_keys: null,
        });

        const updatedBrand = await adminPool.query<{
          route_mode: string | null;
          stored_null_keys: string[] | null;
        }>('SELECT route_mode, stored_null_keys FROM brands WHERE id = $1', [
          brandId,
        ]);
        expect(updatedBrand.rows[0]).toEqual({
          route_mode: 'route-priority',
          stored_null_keys: null,
        });

        const routes = await adminPool.query<{
          integration_id: string;
          country: string;
        }>(
          'SELECT integration_id, country FROM brand_routes WHERE brand_id = $1',
          [brandId],
        );
        expect(routes.rows).toEqual([
          { integration_id: offerDocId, country: 'TH' },
        ]);

        const topCfg = await adminPool.query<{
          brands: Array<{ offerId: string; brandId?: string }>;
        }>('SELECT brands FROM top_brand_configs WHERE id = $1', [topConfigId]);
        expect(topCfg.rows[0].brands).toEqual([
          { offerId: offerDocId, brandId },
        ]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it('10-12. blocked scripts fail closed cleanly when DATA_STORE=postgres', async () => {
      const closureExit = await runClosureCountCli([], {
        DATA_STORE: 'postgres',
        POSTGRES_URL: PG_TEST_URL,
      });
      expect(closureExit).toBe(2);

      expect(() =>
        assertQuestScoreOperatorDataStore({
          DATA_STORE: 'postgres',
          POSTGRES_URL: PG_TEST_URL,
        }),
      ).toThrow(/DATA_STORE=postgres is not supported/i);

      expect(() =>
        prepareRequeueQuestScoreRun([], {
          DATA_STORE: 'postgres',
          POSTGRES_URL: PG_TEST_URL,
        }),
      ).toThrow(/DATA_STORE=postgres is not supported/i);
    });
  },
);
