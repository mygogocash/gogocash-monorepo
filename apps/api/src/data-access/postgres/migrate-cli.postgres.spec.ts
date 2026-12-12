import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

import pg from 'pg';

import { captureEveryLog } from 'src/test-support/capture-every-log';
import {
  postgresTestBin,
  postgresTestSkipReason,
  startLocalServer,
  type LocalServer,
} from 'src/test-support/local-postgres';
import { MIGRATIONS_DIR } from './apply-migration';
import { runPostgresMigrateCli } from './migrate-cli';

/**
 * The operator command against a real PostgreSQL 19 (#6408 PR C): the app's
 * own guarded pool, the app's own checks, and the command line that
 * `package.json` and the container notes name, run as a child process. The
 * database is the throwaway server of `local-postgres.ts`; nothing here can
 * reach another one.
 *
 * The pool refuses `sslrootcert`, so the in-process runs trust the server's
 * stand-in certificate by wrapping `tls.connect` for this file, and the child
 * processes get it through NODE_EXTRA_CA_CERTS. Under `npm run test:pg` a
 * skip is a failure.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[migrate-cli spec] skipped: ${skipReason}`);
}

const API_ROOT = path.resolve(__dirname, '../../..');
const REAL_FILES = fs
  .readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql'))
  .sort();
const REAL_TABLES = [
  'market_app_chrome',
  // 0008 (#6410 Part 1a): one home layout per market.
  'market_home_layout',
  // 0009 (#6410 Part 2a): one popup set per key, and one per market when set.
  'app_open_popup_sets',
  // 0010 (#6417 Part 4a): the admin test-order log. No unique key besides id.
  'tracking_test_orders',
  // 0011 (#6416 Part 1a): the ops alert delivery ledger.
  'ops_alert_deliveries',
  // 0012 (#6416 Part 1b): one row per partner order notice.
  'partner_order_notices',
  // 0013 (#6416 Part 1c): one heartbeat per service, one health row per flow.
  'scheduler_heartbeats',
  'scheduled_flow_health',
  // 0014 (#6416 Part 1d): one shop-orders watch run per Bangkok day.
  'shop_orders_watch_runs',
  // 0015 (#6416 Part 1e): the untagged-order alert singleton.
  'untagged_order_alert_settings',
  // 0016 (#6417 Part 1a): one discover section per type.
  'discover_sections',
  // 0017 (#6417 Part 4b): featured terms, and the case-sensitive blacklist.
  'featured_search_terms',
  'search_blacklists',
  // 0018 (#6418 Part 6a): the five quest provisional-score tables.
  'quest_conversion_score_events',
  'quest_conversion_score_states',
  'quest_provisional_score_jobs',
  'quest_provisional_score_leases',
  'quest_user_score_projections',
  // 0019 (#6417 Part 2a): the admin accounts, DDL only.
  'user_admins',
  // 0020 (#6412 Part 5g): banners, page banners and landing rails.
  'banners',
  'all_brand_banners',
  'specific_page_banners',
  'landing_rail_configs',
  // 0021 (#6417 Part 6a): one membership per member, and the tier catalogue.
  'memberships',
  'membership_tiers',
  // 0022 (#6413 Part 1a): one tracking tap. No unique key besides id.
  'tracking_taps',
  // 0023 (#6415 Part 8a): one support thread, and its messages.
  'support_threads',
  'support_messages',
  // 0024 (#6411 Part 6a): one row per offer category. DDL only.
  'categories',
  // 0025 (#6413 Part 2a): Involve Xtra shops and campaigns.
  'involve_shops',
  'involve_campaigns',
  // 0026 (#6414 Part 4d): the legacy MyCashBack accounts, one per buyer id,
  // and one row per element of an account's balance.
  'user_mycashbacks',
  'user_mycashback_balances',
  // 0027 (#6413 Part 5a): one row per minted or legacy deeplink.
  'deeplinks',
  // 0028 (#6412 Part 6a): one coupon. No unique key besides id.
  'coupons',
  // 0029 (#6413 Part 5b): one mint reservation per service id.
  'affiliate_mint_reservations',
  // 0030 (#6418 Part 8a): one row per quest document. No port writes it yet.
  'quests',
  // 0031 (#6412 Part 5i): one row per member missing-order claim.
  'mission_orders',
  // 0032 (#6412 Part 4a): one brand, and its country routes.
  'brands',
  'brand_routes',
  // 0033 (#6412 Part 5a): the offer catalogue. Three unique keys, no other index.
  'offers',
  // 0034 (#6420 Part 1a): the fee singleton. No unique key besides id.
  'fee_rates',
  // 0035 (#6412 Part 3a): sponsor billing and attribution, DDL only.
  'sponsor_accounts',
  'sponsor_campaigns',
  'sponsor_invoices',
  'sponsor_links',
  'sponsored_missions',
  'attribution_events',
  // 0036 (#6413 Part 4a): the partner feed baseline per network. DDL only.
  'partner_feed_baselines',
  // 0037 (#6415 Part 7a): notification campaigns, with market and schedule indexes.
  'notification_campaigns',
  // 0038 (#6413 Part 2b): GoGoSense identities, settings, events and jobs.
  'gogosense_merchants',
  'gogosense_user_settings',
  'gogosense_detection_events',
  'gogosense_activation_events',
  'gogosense_screenshot_jobs',
  // 0039 (#6411 Part 5a): legal document definitions and revisions.
  'legal_documents',
  'legal_document_revisions',
  // 0040 (#6420 Part 1b): append-only brand terms history.
  'brand_terms_versions',
  // 0041 (#6411 Part 4a): the flash-sale campaigns and per-market locks.
  'flash_sale_campaigns',
  'flash_sale_market_locks',
  // 0042 (#6419 Part 4a): GoGoPass billing and pilot enrollment.
  'gogopass_billing_events',
  'gogopass_enrollment_permits',
  // 0043: admin adapter insertion order, missing tables, and extra columns.
  'top_brand_configs',
  'admin_login_failures',
  'admin_security_locks',
  // 0044: terms acceptances/decisions, countries, admin regions, floating
  // widgets, programme rules, and product access.
  'terms_acceptances',
  'terms_decisions',
  'countries',
  'admin_regions',
  'floating_widget_sets',
  'programme_rules',
  'product_access',
  'product_access_grants',
  // 0045: user identities, MyCashback claim OTPs, quest task activities, PDPA
  // export claims, and notification/push erasure targets.
  'user_identities',
  'mycashback_claim_otps',
  'quest_task_activities',
  'data_export_claims',
  'notification_deliveries',
  'push_devices',
  'notification_preferences',
  'push_outbox',
  // 0046: policy, category integrity, and policy media lifecycle tables.
  'policies',
  'policy_category_sources',
  'policy_integrity_states',
  'policy_lifecycle_commands',
  'policy_media_asset_registry',
  'policy_media_cleanup',
  'policy_media_write_commands',
  // 0047: notification & campaign tables.
  'expo_push_receipts',
  'notification_skip_counts',
  'campaign_inbox_cursors',
  'campaign_inbox_items',
  'campaign_outbox',
  'campaign_recipients',
  // 0048: quest-task-engine v2 tables.
  'quest_account_transitions',
  'quest_task_contributions',
  'quest_conversion_quarantine',
  'quest_task_conversion_state',
  'quest_conversion_transitions',
  'quest_event_ingestions',
  'quest_outbox',
  'quest_source_config_fence',
  'quest_task_progress',
  // 0049: auth, partner, & pdpa tables.
  'email_otp_verifications',
  'mobile_auth_handoffs',
  'reauth_proofs',
  'siwe_nonces',
  'telegram_auth_replays',
  'partner_apps',
  'partner_chain_claims',
  'partner_credentials',
  'partner_circuit_breaker_events',
  'partner_event_receipts',
  'data_export_requests',
  'pdpa_consents',
  // 0050: involve, offer, support-inbox extras, & billing webhook inbox.
  'rejection_reason_note_maps',
  'unmapped_rejection_notes',
  'involve_tracking_liveness_runs',
  'favorite_offers',
  'search_boost_rules',
  'coupon_activities',
  'support_member_notes',
  'support_saved_replies',
  'revenuecat_webhook_inbox',
  // 0051: platform, ops, config, & compliance tables.
  'analytics_outbox',
  'posthog_person_deletions',
  'resend_webhook_events',
  'fx_rate_snapshots',
  'fx_source_health',
  'media_original_archive',
  'scheduler_locks',
  'market_availability',
  'member_sign_in_events',
  'auth_provider_availability',
  'saved_items',
  'rewarded_ad_permits',
  'play_integrity_challenges',
  'play_integrity_verdicts',
  'problem_report_records',
  'problem_report_settings',
  'legacy_reward_manifests',
  'legacy_reward_resolution_commands',
  'tracking_tap_drop_counts',
  // 0052: admin activity, notification reads, roles, & brand grouping/joins.
  'admin_activity_events',
  'admin_notification_reads',
  'admin_roles',
  'brand_groupings',
  'brand_joins',
  'daily_checkins',
  'points',
  'daily_checkin_first_claim_fences',
  // 0053: admin session chains, invite tokens/states, credit scores, member merges, subscriptions, shop links, affiliate product imports.
  'admin_refresh_chains',
  'admin_tokens',
  'admin_invite_states',
  'credit_score_configs',
  'credit_score_audits',
  'member_merges',
  'subscription_plans',
  'subscriptions',
  'shop_links',
  'affiliate_product_imports',
  // 0054: quest reconciliation cursors, merchant-order claims, and PDPA gather tables.
  'quest_reconciliation_cursors',
  'conversion_merchant_order_claims',
  'spend_wallets',
  'spend_categories',
  'spend_txs',
  'commerce_orders',
  'social_rewards',
  // 0057: admin money operations, missingorders, quest media, referralpayouts, withdraw ops, spend import/bank.
  'admin_money_operation_previews',
  'admin_money_operations',
  'missingorders',
  'referralpayouts',
  'quest_media_cleanup',
  'quest_media_write_commands',
  'admin_point_grants',
  'withdraw_payout_identifier_rejections',
  'partner_reread_health',
  'user_contact_otps',
  'spend_bank_connections',
  'spend_import_jobs',
  // 0058: catalog banners/products/carts/payments/inventory and referral funnel tables.
  'catalog_banners',
  'catalog_products',
  'commerce_carts',
  'commerce_payment_attempts',
  'commerce_inventory_reservations',
  'referralvisits',
  'referralprogrammes',
  'referralfunneldays',
  'referrallinkopens',
  'referralcodeentries',
  'referralclaims',
  'referralshares',
  'referral_attribution_repairs',
  // The money core, 0005 to 0007 (#6409).
  'users',
  'user_mycashback_links',
  'conversions',
  'withdraws',
  'wallet_adjustments',
  'payout_records',
  'withdraw_methods',
  'scheduled_rewards',
  'reward_key_refusals',
  'reward_key_releases',
  'withdraw_fee_coupons',
  'withdraw_fee_coupon_redemptions',
  'gogopass_benefit_redemptions',
  // 0064: the shared rate limiter's hit counters.
  'rate_limit_hits',
  // 0065: admin access requests and their review queue.
  'admin_access_requests',
];

function trustCertificate(ca: Buffer): () => void {
  const tlsModule = tls as unknown as {
    connect: (...args: unknown[]) => unknown;
  };
  const original = tlsModule.connect;
  tlsModule.connect = (options: unknown, ...rest: unknown[]) => {
    if (
      typeof options === 'object' &&
      options !== null &&
      !Array.isArray(options)
    ) {
      (options as { ca?: Buffer }).ca = ca;
    }
    return original(options, ...rest);
  };
  return () => {
    tlsModule.connect = original;
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function folderOf(
  names: readonly string[],
  edit: (name: string, bytes: Buffer) => Buffer = (_n, bytes) => bytes,
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-cli-pg-spec-'));
  tempDirs.push(dir);
  for (const name of names) {
    fs.writeFileSync(
      path.join(dir, name),
      edit(name, fs.readFileSync(path.join(MIGRATIONS_DIR, name))),
    );
  }
  return dir;
}

describeLive('postgres-migrate on PostgreSQL 19', () => {
  jest.setTimeout(180_000);
  let server: LocalServer | undefined;
  let restoreTrust: (() => void) | undefined;
  let port = 0;
  let adminUser = '';
  let adminPassword = '';
  let certificatePath = '';
  let ca: Buffer = Buffer.alloc(0);

  function connectionTo(database: string): pg.ClientConfig {
    return {
      host: '127.0.0.1',
      port,
      user: adminUser,
      password: adminPassword,
      database,
      ssl: { rejectUnauthorized: true, ca },
    };
  }

  /** The string an operator would hold: TLS checked, no certificate file. */
  function urlOf(database: string, password = adminPassword): string {
    const url = new URL('postgres://localhost/db');
    url.hostname = '127.0.0.1';
    url.port = String(port);
    url.username = adminUser;
    url.password = password;
    url.pathname = `/${database}`;
    url.searchParams.set('sslmode', 'verify-full');
    return url.href;
  }

  async function newDatabase() {
    const name = `cli_${randomBytes(4).toString('hex')}`;
    const admin = new pg.Client(connectionTo('postgres'));
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${name}`);
    } finally {
      await admin.end().catch(() => undefined);
    }
    return { name, url: urlOf(name), target: `127.0.0.1/${name}` };
  }

  async function query(database: string, text: string) {
    const client = new pg.Client(connectionTo(database));
    await client.connect();
    try {
      return (await client.query(text)).rows as Array<Record<string, unknown>>;
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  async function tablesOf(database: string): Promise<string[]> {
    const rows = await query(
      database,
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' ORDER BY table_name`,
    );
    return rows.map((row) => String(row.table_name));
  }

  async function recordedNames(database: string): Promise<string[]> {
    const rows = await query(
      database,
      'SELECT name FROM schema_migrations ORDER BY name',
    );
    return rows.map((row) => String(row.name));
  }

  /**
   * A login with the production verifier's rights and nothing more (#9080):
   * CONNECT, USAGE on public, SELECT on public.schema_migrations, sessions
   * read-only by default, a 30 s statement timeout and at most 2 connections.
   * `readsRecord: false` leaves out the SELECT.
   */
  async function verifierLogin(
    database: string,
    { readsRecord = true }: { readsRecord?: boolean } = {},
  ) {
    const user = `zz_verify_${randomBytes(4).toString('hex')}`;
    const password = randomBytes(16).toString('hex');
    const owner = new pg.Client(connectionTo(database));
    await owner.connect();
    try {
      await owner.query(
        `CREATE ROLE ${user} WITH LOGIN CONNECTION LIMIT 2 PASSWORD '${password}'`,
      );
      await owner.query(`GRANT CONNECT ON DATABASE ${database} TO ${user}`);
      await owner.query(`GRANT USAGE ON SCHEMA public TO ${user}`);
      if (readsRecord) {
        await owner.query(
          `GRANT SELECT ON TABLE public.schema_migrations TO ${user}`,
        );
      }
      await owner.query(
        `ALTER ROLE ${user} SET default_transaction_read_only = on`,
      );
      await owner.query(`ALTER ROLE ${user} SET statement_timeout = '30s'`);
    } finally {
      await owner.end().catch(() => undefined);
    }
    const url = new URL(urlOf(database));
    url.username = user;
    url.password = password;
    return { user, password, url: url.href };
  }

  interface PrintedVerifyReport {
    target: string;
    mode: string;
    expectedHead: string;
    liveHead: string | null;
    inSync: boolean;
    drift: { pending: string[]; changed: string[]; missing: string[] };
    appliedNow: string[];
  }

  beforeAll(async () => {
    server = await startLocalServer(postgresTestBin());
    const parsed = new URL(server.url);
    const file = parsed.searchParams.get('sslrootcert');
    if (file === null)
      throw new Error('the throwaway server has no certificate');
    certificatePath = file;
    ca = fs.readFileSync(certificatePath);
    port = Number(parsed.port);
    adminUser = decodeURIComponent(parsed.username);
    adminPassword = decodeURIComponent(parsed.password);
    restoreTrust = trustCertificate(ca);
  }, 60_000);

  afterAll(async () => {
    restoreTrust?.();
    await server?.stop();
  }, 30_000);

  /** Runs the command in this process, with every output channel captured. */
  async function runCli(
    argv: string[],
    database: { url: string },
    extra: { migrationsDir?: string } = {},
  ) {
    const log = captureEveryLog();
    try {
      const code = await runPostgresMigrateCli({
        argv,
        env: { POSTGRES_URL: database.url },
        ...extra,
      });
      return { code, calls: log.calls, dump: log.dump() };
    } finally {
      log.restore();
    }
  }

  function printedReport(calls: ReturnType<typeof captureEveryLog>['calls']) {
    const lines = calls.filter((call) => call.via === 'console.log');
    expect(lines).toHaveLength(1);
    return JSON.parse(String(lines[0].args[0])) as {
      target: string;
      schema: string;
      mode: string;
      files: Array<{ name: string; status: string }>;
      appliedNow: string[];
      counts: Record<string, number>;
    };
  }

  function expectNoSecrets(text: string, database?: { url: string }) {
    for (const secret of [adminPassword, adminUser, 'postgres://']) {
      expect(text).not.toContain(secret);
    }
    if (database) expect(text).not.toContain(database.url);
  }

  describe("in this process, through the app's own pool", () => {
    it('runs a dry run by default: lists every file as pending, creates nothing, and prints the target but not the URL', async () => {
      const database = await newDatabase();

      const { code, calls, dump } = await runCli([], database);

      expect(code).toBe(0);
      const report = printedReport(calls);
      expect(report.target).toBe(database.target);
      expect(report.schema).toBe('public');
      expect(report.mode).toBe('dry-run');
      expect(report.files.map((file) => [file.name, file.status])).toEqual(
        REAL_FILES.map((name) => [name, 'pending']),
      );
      expect(report.counts.pending).toBe(REAL_FILES.length);
      expect(await tablesOf(database.name)).toEqual([]);
      expectNoSecrets(dump, database);
    });

    it('refuses --apply without the target, and creates nothing', async () => {
      const database = await newDatabase();

      const { code, dump } = await runCli(['--apply'], database);

      expect(code).toBe(1);
      expect(dump).toContain(`--confirm-target=${database.target}`);
      expect(await tablesOf(database.name)).toEqual([]);
      expectNoSecrets(dump, database);
    });

    it('applies with the right target, and a second apply does nothing', async () => {
      const database = await newDatabase();
      const apply = ['--apply', `--confirm-target=${database.target}`];

      const first = await runCli(apply, database);

      expect(first.code).toBe(0);
      const applied = printedReport(first.calls);
      expect(applied.mode).toBe('apply');
      expect(applied.appliedNow).toEqual(REAL_FILES);
      expect(await tablesOf(database.name)).toEqual(
        [...REAL_TABLES, 'schema_migrations'].sort(),
      );
      expect(await recordedNames(database.name)).toEqual(REAL_FILES);
      const rows = await query(
        database.name,
        'SELECT name, sha256, applied_at FROM schema_migrations ORDER BY name',
      );

      const second = await runCli(apply, database);

      expect(second.code).toBe(0);
      expect(printedReport(second.calls).appliedNow).toEqual([]);
      expect(
        await query(
          database.name,
          'SELECT name, sha256, applied_at FROM schema_migrations ORDER BY name',
        ),
      ).toEqual(rows);
      expectNoSecrets(first.dump + second.dump, database);
    });

    it('exits 1 for a changed file, also in a dry run, and applies nothing after it', async () => {
      const database = await newDatabase();
      const apply = ['--apply', `--confirm-target=${database.target}`];
      await runCli(apply, database, {
        migrationsDir: folderOf(REAL_FILES.slice(0, 2)),
      });
      const tampered = folderOf(REAL_FILES, (name, bytes) => {
        if (name !== REAL_FILES[1]) return bytes;
        const copy = Buffer.from(bytes);
        copy[copy.indexOf('a')] ^= 0x20;
        return copy;
      });

      const dry = await runCli(['--dry-run'], database, {
        migrationsDir: tampered,
      });
      expect(dry.code).toBe(1);
      expect(printedReport(dry.calls).files.map((file) => file.status)).toEqual(
        ['applied', 'changed', ...REAL_FILES.slice(2).map(() => 'pending')],
      );

      const refused = await runCli(apply, database, {
        migrationsDir: tampered,
      });
      expect(refused.code).toBe(1);
      expect(refused.dump).toContain(REAL_FILES[1]);
      expect(await recordedNames(database.name)).toEqual(
        REAL_FILES.slice(0, 2),
      );
      expect(await tablesOf(database.name)).not.toContain('points');
      expectNoSecrets(dry.dump + refused.dump, database);
    });

    it('exits 1 for a file that fails, shows what ran before it and the SQLSTATE, and undoes the file', async () => {
      const database = await newDatabase();
      const dir = folderOf(REAL_FILES);
      const bad = `${String(REAL_FILES.length + 1).padStart(4, '0')}_bad.sql`;
      fs.writeFileSync(
        path.join(dir, bad),
        'CREATE TABLE bad_table (id integer);\nSELECT 1 / 0;\n',
      );

      const { code, calls, dump } = await runCli(
        ['--apply', `--confirm-target=${database.target}`],
        database,
        { migrationsDir: dir },
      );

      expect(code).toBe(1);
      expect(printedReport(calls).appliedNow).toEqual(REAL_FILES);
      expect(dump).toContain(bad);
      expect(dump).toContain('22012');
      expect(dump).not.toContain('division by zero');
      expect(await tablesOf(database.name)).not.toContain('bad_table');
      expect(await recordedNames(database.name)).toEqual(REAL_FILES);
      expectNoSecrets(dump, database);
    });

    /** `--verify` in this process, connecting as `login` only. */
    async function verifyAs(
      login: { url: string },
      migrationsDir: string,
    ): Promise<{ code: number; dump: string; report?: PrintedVerifyReport }> {
      const log = captureEveryLog();
      try {
        const code = await runPostgresMigrateCli({
          argv: ['--verify'],
          env: { POSTGRES_VERIFY_URL: login.url },
          migrationsDir,
        });
        const lines = log.calls.filter((call) => call.via === 'console.log');
        const report =
          lines.length === 1
            ? (JSON.parse(String(lines[0].args[0])) as PrintedVerifyReport)
            : undefined;
        return { code, dump: log.dump(), report };
      } finally {
        log.restore();
      }
    }

    it('--verify as a login with only the verifier rights: reports the two heads, exits 1 when behind, and changes nothing (#9080)', async () => {
      const database = await newDatabase();
      const two = folderOf(REAL_FILES.slice(0, 2));
      const three = folderOf(REAL_FILES.slice(0, 3));
      await runCli(
        ['--apply', `--confirm-target=${database.target}`],
        database,
        {
          migrationsDir: two,
        },
      );
      const login = await verifierLogin(database.name);

      const inStep = await verifyAs(login, two);
      const behind = await verifyAs(login, three);

      expect(inStep.code).toBe(0);
      expect(inStep.report).toMatchObject({
        target: database.target,
        mode: 'verify',
        expectedHead: REAL_FILES[1],
        liveHead: REAL_FILES[1],
        inSync: true,
        drift: { pending: [], changed: [], missing: [] },
        appliedNow: [],
      });
      expect(behind.code).toBe(1);
      expect(behind.report).toMatchObject({
        expectedHead: REAL_FILES[2],
        liveHead: REAL_FILES[1],
        inSync: false,
        drift: { pending: [REAL_FILES[2]], changed: [], missing: [] },
        appliedNow: [],
      });
      // Neither check ran a file or wrote a row.
      expect(await recordedNames(database.name)).toEqual(
        REAL_FILES.slice(0, 2),
      );
      for (const run of [inStep, behind]) {
        expectNoSecrets(run.dump, database);
        expect(run.dump).not.toContain(login.password);
        expect(run.dump).not.toContain(login.url);
      }
    });

    it('--verify as a login that may not read the record: exits 1 with the SQLSTATE and prints no report', async () => {
      const database = await newDatabase();
      const two = folderOf(REAL_FILES.slice(0, 2));
      await runCli(
        ['--apply', `--confirm-target=${database.target}`],
        database,
        {
          migrationsDir: two,
        },
      );
      const login = await verifierLogin(database.name, { readsRecord: false });

      const refused = await verifyAs(login, two);

      expect(refused.code).toBe(1);
      expect(refused.report).toBeUndefined();
      expect(refused.dump).toContain('42501');
      expectNoSecrets(refused.dump, database);
      expect(refused.dump).not.toContain(login.password);
    });
  });

  describe('as a command line, the way package.json and the container run it', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(API_ROOT, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    /** The node arguments of an npm script, which must be a plain node command. */
    function nodeArguments(script: string): string[] {
      const parts = pkg.scripts[script].split(' ');
      expect(parts[0]).toBe('node');
      return parts.slice(1);
    }

    function child(args: string[], url: string, variable = 'POSTGRES_URL') {
      const result = spawnSync(process.execPath, args, {
        cwd: API_ROOT,
        encoding: 'utf8',
        timeout: 120_000,
        // What the container has: no npm, no .env, no PG* variables.
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          DOTENV_CONFIG_PATH: '/nonexistent/postgres-migrate.env',
          NODE_EXTRA_CA_CERTS: certificatePath,
          [variable]: url,
        },
      });
      return {
        code: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        all: `${result.stdout}\n${result.stderr}`,
      };
    }

    it('runs pg:migrate:dry, pg:migrate with --apply, and pg:migrate again, on a real server', async () => {
      const database = await newDatabase();
      const apply = [
        ...nodeArguments('pg:migrate'),
        '--apply',
        `--confirm-target=${database.target}`,
      ];

      const dry = child(nodeArguments('pg:migrate:dry'), database.url);
      expect(dry.stderr).toBe('');
      expect(dry.code).toBe(0);
      const dryReport = JSON.parse(dry.stdout) as {
        target: string;
        files: Array<{ status: string }>;
      };
      expect(dryReport.target).toBe(database.target);
      expect(dryReport.files.every((file) => file.status === 'pending')).toBe(
        true,
      );
      expect(await tablesOf(database.name)).toEqual([]);

      const noTarget = child(
        [...nodeArguments('pg:migrate'), '--apply'],
        database.url,
      );
      expect(noTarget.code).toBe(1);
      expect(await tablesOf(database.name)).toEqual([]);

      const applied = child(apply, database.url);
      expect(applied.stderr).toBe('');
      expect(applied.code).toBe(0);
      expect(await recordedNames(database.name)).toEqual(REAL_FILES);

      const again = child(apply, database.url);
      expect(again.code).toBe(0);
      expect(
        (JSON.parse(again.stdout) as { appliedNow: string[] }).appliedNow,
      ).toEqual([]);

      for (const run of [dry, noTarget, applied, again]) {
        expectNoSecrets(run.all, database);
      }
    });

    it('runs pg:migrate:verify as the read-only login, the way the production check runs it (#9080)', async () => {
      const database = await newDatabase();
      const applied = child(
        [
          ...nodeArguments('pg:migrate'),
          '--apply',
          `--confirm-target=${database.target}`,
        ],
        database.url,
      );
      expect(applied.code).toBe(0);
      const login = await verifierLogin(database.name);

      const verified = child(
        nodeArguments('pg:migrate:verify'),
        login.url,
        'POSTGRES_VERIFY_URL',
      );

      expect(verified.stderr).toBe('');
      expect(verified.code).toBe(0);
      expect(JSON.parse(verified.stdout)).toMatchObject({
        target: database.target,
        mode: 'verify',
        expectedHead: REAL_FILES[REAL_FILES.length - 1],
        liveHead: REAL_FILES[REAL_FILES.length - 1],
        inSync: true,
        appliedNow: [],
      });
      expectNoSecrets(verified.all, database);
      expect(verified.all).not.toContain(login.password);
      expect(verified.all).not.toContain(login.url);
    });

    it('prints no secret when the server refuses the login or nothing answers', async () => {
      const database = await newDatabase();
      const closedPort = await freePort();
      const closedUrl = new URL(database.url);
      closedUrl.port = String(closedPort);
      const wrongPassword = `${adminPassword}zz_wrong`;

      const refused = child(
        nodeArguments('pg:migrate:dry'),
        urlOf(database.name, wrongPassword),
      );
      const unreachable = child(
        nodeArguments('pg:migrate:dry'),
        closedUrl.href,
      );

      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('28P01');
      expect(unreachable.code).toBe(1);
      expect(unreachable.stderr).toContain('ECONNREFUSED');
      for (const run of [refused, unreachable]) {
        expectNoSecrets(run.all, database);
        expect(run.all).not.toContain(wrongPassword);
      }
    });

    it('refuses production without POSTGRES_PRODUCTION_ENABLED=1 before it connects', async () => {
      const database = await newDatabase();
      const result = spawnSync(
        process.execPath,
        nodeArguments('pg:migrate:dry'),
        {
          cwd: API_ROOT,
          encoding: 'utf8',
          timeout: 120_000,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            DOTENV_CONFIG_PATH: '/nonexistent/postgres-migrate.env',
            NODE_EXTRA_CA_CERTS: certificatePath,
            POSTGRES_URL: database.url,
            NODE_ENV: 'production',
            RAILWAY_ENVIRONMENT_NAME: 'production',
          },
        },
      );

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'Refusing to start in production with DATA_STORE=postgres unless POSTGRES_PRODUCTION_ENABLED=1',
      );
      expect(result.stdout).toBe('');
      expectNoSecrets(`${result.stdout}\n${result.stderr}`, database);
    });
  });
});
