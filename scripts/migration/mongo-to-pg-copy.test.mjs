import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CORE_TABLE_ORDER,
  DEFAULT_BATCH_SIZE,
  DEFAULT_SCHEMA,
  MAX_BATCH_SIZE,
  TABLE_SPECS,
  addExactDecimals,
  assertSchemaName,
  buildUpsertSql,
  canonicalJson,
  canonicalizeDecimalString,
  classifyError,
  coded,
  confirmMatchesPgTarget,
  convertBsonToJsonValue,
  copyTable,
  expandDecimalString,
  extractMongoDbName,
  formatScaledDecimal,
  isObjectIdLike,
  loadDrivers,
  main,
  parseCommonArgs,
  parseExactDecimal,
  parseResumeFrom,
  parseUriHosts,
  readEnvUri,
  redactId,
  resolveTableList,
  runCopy,
  serializeExactDecimal,
  toObjectIdHex,
  toUtcIso,
} from "./mongo-to-pg-copy.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const SCRIPT_PATH = path.join(HERE, "mongo-to-pg-copy.mjs");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "apps/api/src/data-access/postgres/migrations");

function makeIo() {
  let out = "";
  let err = "";
  return {
    stdout: {
      write(chunk) {
        out += String(chunk);
      },
    },
    stderr: {
      write(chunk) {
        err += String(chunk);
      },
    },
    getOut: () => out,
    getErr: () => err,
  };
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith("COPY_")) delete env[k];
  }
  return { ...env, ...extra };
}

function runCli(argv, envExtra = {}) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...argv], {
    env: cleanEnv(envExtra),
    encoding: "utf8",
  });
}

async function withTcpTrap(fn) {
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn(port, () => connections);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function allocatePort() {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

function findPg19BinDir() {
  const explicit = process.env.POSTGRES_TEST_BIN;
  if (explicit && existsSync(path.join(explicit, "postgres"))) return explicit;
  const cached = path.join(os.homedir(), ".cache", "gogocash-pg19", "pgsql", "bin");
  if (existsSync(path.join(cached, "postgres"))) return cached;
  throw new Error(
    "PG19 binary not found; set POSTGRES_TEST_BIN or install ~/.cache/gogocash-pg19/pgsql/bin",
  );
}

async function startThrowawayPg19() {
  const binDir = findPg19BinDir();
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gogocash-pg19-copy-"));
  const dataDir = path.join(tmpDir, "data");
  const pwFile = path.join(tmpDir, "pgpass");
  writeFileSync(pwFile, "pgtest_secret\n", { mode: 0o600 });

  const init = spawnSync(
    path.join(binDir, "initdb"),
    [
      "-D",
      dataDir,
      "-U",
      "pgtest",
      "--auth=scram-sha-256",
      `--pwfile=${pwFile}`,
      "-E",
      "UTF8",
      "--locale=C",
    ],
    { encoding: "utf8" },
  );
  if (init.status !== 0) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(`initdb failed: ${init.stderr}`);
  }

  const port = await allocatePort();
  const pgProc = spawn(
    path.join(binDir, "postgres"),
    [
      "-D",
      dataDir,
      "-p",
      String(port),
      "-h",
      "127.0.0.1",
      "-c",
      "listen_addresses=127.0.0.1",
      "-c",
      "unix_socket_directories=",
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
      "-c",
      "full_page_writes=off",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const pgUri = `postgres://pgtest:pgtest_secret@127.0.0.1:${port}/postgres`;
  const { pg } = loadDrivers();
  const pool = new pg.Pool({ connectionString: pgUri, max: 4 });

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      await pool.query("SELECT 1");
      ready = true;
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!ready) {
    await pool.end().catch(() => undefined);
    pgProc.kill("SIGKILL");
    rmSync(tmpDir, { recursive: true, force: true });
    throw new Error("PG19 failed to start within 15s");
  }

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort();
  const client = await pool.connect();
  try {
    for (const file of files) {
      const sql = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      await client.query("BEGIN");
      await client.query("SELECT set_config('search_path', $1, true)", ["public"]);
      await client.query(sql);
      await client.query("COMMIT");
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
    await pool.end().catch(() => undefined);
    pgProc.kill("SIGKILL");
    rmSync(tmpDir, { recursive: true, force: true });
    throw error;
  }
  client.release();

  return {
    pool,
    pgUri,
    host: "127.0.0.1",
    async close() {
      await pool.end().catch(() => undefined);
      await new Promise((resolve) => {
        pgProc.once("exit", resolve);
        pgProc.kill("SIGTERM");
        setTimeout(() => {
          pgProc.kill("SIGKILL");
          resolve();
        }, 3_000);
      });
      rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function makeFakeMongoClient(collectionsData) {
  const dbObj = {
    collection(name) {
      const docs = [...(collectionsData[name] ?? [])];
      docs.sort((a, b) => {
        const ah = toObjectIdHex(a._id);
        const bh = toObjectIdHex(b._id);
        return ah < bh ? -1 : ah > bh ? 1 : 0;
      });
      return {
        async countDocuments() {
          return docs.length;
        },
        find(filter = {}) {
          let filtered = docs;
          if (filter._id) {
            if (filter._id.$gt !== undefined) {
              const gtHex = toObjectIdHex(filter._id.$gt);
              filtered = filtered.filter((d) => toObjectIdHex(d._id) > gtHex);
            }
            if (filter._id.$gte !== undefined) {
              const gteHex = toObjectIdHex(filter._id.$gte);
              filtered = filtered.filter((d) => toObjectIdHex(d._id) >= gteHex);
            }
          }
          let limitCount = filtered.length;
          return {
            sort() {
              return this;
            },
            limit(n) {
              limitCount = n;
              return this;
            },
            async toArray() {
              return filtered.slice(0, limitCount);
            },
          };
        },
      };
    },
  };
  return {
    db() {
      return dbObj;
    },
    async close() {},
  };
}

function makeFullFixtures() {
  const { mongodb } = loadDrivers();
  const { ObjectId, Decimal128, Long, Double, Binary } = mongodb;

  const t1 = new Date("2026-10-01T00:00:00.123Z");
  const t2 = new Date("2026-10-02T12:34:56.789Z");
  const t3 = new Date("2026-10-03T06:00:00.000Z");

  const oid = (n) => new ObjectId(n.toString(16).padStart(24, "0"));

  const user1 = oid(0x101);
  const user2 = oid(0x102);
  const user3 = oid(0x103);
  const mcb1 = oid(0x201);
  const mcb2 = oid(0x202);
  const mcb3 = oid(0x203);
  const conv1 = oid(0x301);
  const conv2 = oid(0x302);
  const wd1 = oid(0x401);
  const wd2 = oid(0x402);
  const coupon1 = oid(0x501);
  const membership1 = oid(0x601);
  const tier1 = oid(0x651);
  const brand1 = oid(0x701);
  const cat1 = oid(0x751);
  const offer1 = oid(0x801);
  const quest1 = oid(0x901);
  const sponsorAcc1 = oid(0xa01);
  const sponsorCamp1 = oid(0xa02);
  const sponsorInv1 = oid(0xa03);
  const sponsorLink1 = oid(0xa04);
  const sponsorMiss1 = oid(0xa05);

  return {
    users: [
      {
        _id: user1,
        id_firebase: "fb-user-1",
        username: "member-one",
        email: "hidden-email-1@example.com",
        wallet_address: "0x0000000000000000000000000000000000000001",
        mycashback_linked_ids: [mcb1, mcb2],
        mycashback_link_consent_at: t1,
        bonus_tier_percent: Decimal128.fromString("12.50"),
        withdraw_lock_seq: Long.fromString("9007199254740993"),
        quest_task_award_lock_seq: 4,
        blocked: false,
        legacy_custom_note: "preserve-me",
        createdAt: t1,
        updatedAt: t2,
      },
      {
        _id: user2,
        id_firebase: "fb-user-2",
        username: "member-two",
        email: null,
        mycashback_linked_ids: [],
        bonus_tier_percent: null,
        createdAt: t2,
        updatedAt: t3,
      },
      {
        _id: user3,
        id_firebase: "fb-user-3",
        username: "member-three",
        mycashback_linked_ids: [mcb3],
        createdAt: t3,
      },
    ],
    points: [
      {
        _id: oid(0x111),
        user_id: user1,
        referral_id: null,
        point: 0.1,
        conversion_id: 1001,
        type: "earn",
        action: "conversion",
        idempotency_key: "pt-key-1",
        createdAt: t1,
        updatedAt: t1,
      },
      {
        _id: oid(0x112),
        user_id: "legacy-string-user",
        referral_id: user2,
        point: new Double(0.2),
        conversion_id: 1002,
        type: "earn",
        action: "conversion",
        idempotency_key: "pt-key-2",
        createdAt: t2,
        updatedAt: t2,
      },
      {
        _id: oid(0x113),
        user_id: user3,
        point: Infinity,
        type: "legacy",
        action: "manual",
        idempotency_key: "pt-key-3",
        createdAt: t3,
      },
    ],
    daily_checkins: [
      {
        _id: oid(0x121),
        user_id: user1,
        day_key: "2026-10-01",
        cycle_id: "2026-10-01",
        cycle_day: 1,
        streak_length: 1,
        points: 10,
        schedule_version: "v1",
        point_idempotency_key: "dc-1",
        next_day_key: "2026-10-02",
        createdAt: t1,
      },
    ],
    conversions: [
      {
        _id: conv1,
        conversion_id: 70001,
        offer_id: 5001,
        offer_name: "Shop A",
        merchant_id: 3001,
        user_id: user1,
        conversion_status: "approved",
        datetime_conversion: t1,
        currency: "THB",
        sale_amount: Decimal128.fromString("100.50"),
        payout: Decimal128.fromString("10.25"),
        base_payout: Decimal128.fromString("8.00"),
        bonus_payout: Decimal128.fromString("2.25"),
        locked_cashback: Decimal128.fromString("9.00"),
        order_number_keys: ["ORD-1"],
        raw: { z: 1, a: { c: 3, b: 2 } },
        createdAt: t1,
        updatedAt: t2,
      },
      {
        _id: conv2,
        conversion_id: Long.fromString("9007199254740999"),
        offer_id: 5001,
        offer_name: "Shop A",
        merchant_id: 3001,
        user_id: user2,
        conversion_status: "pending",
        datetime_conversion: t2,
        currency: "THB",
        sale_amount: Decimal128.fromString("0.000001"),
        payout: Decimal128.fromString("0.000001"),
        createdAt: t2,
      },
    ],
    withdraws: [
      {
        _id: wd1,
        account_number: "999000111222",
        account_name: "Secret Payout Name",
        bank_name: "Secret Bank",
        amount_total: Decimal128.fromString("50.50"),
        amount_net: Decimal128.fromString("45.25"),
        percent_fee: Decimal128.fromString("10"),
        status: "approved",
        method: "bank",
        user_id: user1,
        conversion_id: [70001],
        currency: "THB",
        withdraw_fee_base: Decimal128.fromString("5.25"),
        withdraw_fee_discount: Decimal128.fromString("0.00"),
        withdraw_fee_final: Decimal128.fromString("5.25"),
        gogopass_fee_waiver: Decimal128.fromString("0"),
        createdAt: t1,
        updatedAt: t2,
      },
      {
        _id: wd2,
        amount_total: Decimal128.fromString("10.00"),
        amount_net: Decimal128.fromString("9.50"),
        percent_fee: Decimal128.fromString("5"),
        status: "pending",
        method: "promptpay",
        user_id: user2,
        conversion_id: [],
        currency: "THB",
        createdAt: t2,
      },
    ],
    walletadjustments: [
      {
        _id: oid(0x411),
        user_id: user1,
        type: "credit",
        amount: Decimal128.fromString("12.3456"),
        currency: "THB",
        reason: "compensation",
        admin_id: "adm-1",
        admin_name: "Admin One",
        idempotency_key: "wa-1",
        idempotency_effect_hash: "hash-1",
        createdAt: t1,
      },
      {
        _id: oid(0x412),
        user_id: user2,
        type: "debit",
        amount: Decimal128.fromString("0.3456"),
        currency: null,
        reason: "clawback",
        admin_id: "adm-1",
        admin_name: "Admin One",
        idempotency_key: "wa-2",
        idempotency_effect_hash: "hash-2",
        createdAt: t2,
      },
    ],
    payout_records: [
      {
        _id: oid(0x421),
        record_type: "withdraw",
        kind: "bank",
        user_id: user1,
        amount: Decimal128.fromString("45.25"),
        currency: "THB",
        status: "approved",
        occurred_at: t1,
        origin_collection: "withdraws",
        origin_id: wd1,
        first_synced_at: t1,
        last_synced_at: t1,
        createdAt: t1,
      },
    ],
    withdrawmethods: [
      {
        _id: oid(0x431),
        user_id: user1,
        method: "bank",
        account_no: "999000111222",
        account_name: "Secret Payout Name",
        bank_name: "Secret Bank",
        bank_code: "004",
        createdAt: t1,
      },
    ],
    scheduled_rewards: [
      {
        _id: oid(0x441),
        user_id: user1,
        reward_kind: "cash",
        amount_minor: Decimal128.fromString("500"),
        currency: "THB",
        reason: "promo",
        admin_id: "adm-1",
        admin_name: "Admin One",
        pay_at: t2,
        status: "scheduled",
        attempts: 0,
        idempotency_key: "sr-1",
        idempotency_effect_hash: "sr-hash-1",
        createdAt: t1,
      },
    ],
    reward_key_refusals: [
      {
        _id: oid(0x451),
        idempotency_key: "rk-1",
        user_id: user1,
        actor_id: "adm-1",
        actor_label: "Admin One",
        code: "DUP",
        source: "quest",
        createdAt: t1,
      },
    ],
    reward_key_releases: [
      {
        _id: oid(0x461),
        idempotency_key: "rk-1",
        user_id: user1,
        refusal_code: "DUP",
        asked_by_id: "adm-1",
        asked_by: "Admin One",
        released_by_id: "adm-2",
        released_by: "Admin Two",
        reason: "retry",
        released_at: t2,
      },
    ],
    withdraw_fee_coupons: [
      {
        _id: coupon1,
        code: "FREEFEE1",
        name: "Free Fee 1",
        discount_mode: "flat",
        discount_value: Decimal128.fromString("5"),
        currency: "THB",
        start_at: t1,
        end_at: t3,
        quantity_used: 1,
        usage_per_user: 1,
        createdAt: t1,
      },
    ],
    withdraw_fee_coupon_redemptions: [
      {
        _id: oid(0x511),
        coupon_id: coupon1,
        code_snapshot: "FREEFEE1",
        user_id: user1,
        withdraw_id: wd1,
        base_fee: Decimal128.fromString("10"),
        discount_amount: Decimal128.fromString("5"),
        final_fee: Decimal128.fromString("5"),
        createdAt: t1,
      },
    ],
    gogopass_benefit_redemptions: [
      {
        _id: oid(0x521),
        user_id: user1,
        membership_id: membership1,
        withdraw_id: wd1,
        benefit_key: "waiver",
        period_start: t1,
        period_end: t2,
        slot: 1,
        base_fee: Decimal128.fromString("10.00"),
        discount_amount: Decimal128.fromString("2.00"),
        final_fee: Decimal128.fromString("8.00"),
        policy_version: "v1",
      },
    ],
    feerates: [
      {
        _id: oid(0x531),
        system: 20,
        global_withdraw_min: 100,
        global_withdraw_fee: 10,
        min: 100,
        max_cap: 500,
        extra_config: { v: 1 },
        createdAt: t1,
      },
    ],
    memberships: [
      {
        _id: membership1,
        user_id: user1,
        plan: "gogopass",
        status: "active",
        tier_id: tier1,
        extra_field: new Binary(Buffer.from("hi")),
        createdAt: t1,
      },
    ],
    membership_tiers: [
      {
        _id: tier1,
        key: "plus",
        name: "GoGoPass Plus",
        rank: 1,
        active: true,
        bonus_percent: 5,
        extra_note: "tier-extra",
      },
    ],
    usermycashbacks: [
      {
        _id: mcb1,
        buyerId: "buyer-1",
        balance: [
          {
            _id: oid(0x211),
            currency: "THB",
            amount: Decimal128.fromString("10.50"),
            lastUpdated: t1,
          },
        ],
        createdAt: t1,
      },
      {
        _id: mcb2,
        buyerId: "buyer-2",
        balance: null,
        createdAt: t2,
      },
    ],
    gogopass_billing_events: [
      {
        _id: oid(0x661),
        event_id: "evt-1",
        provider: "revenuecat",
        event_type: "initial",
        user_id: user1,
        observed_at: t1,
        payload: { b: 2, a: 1 },
      },
    ],
    gogopass_enrollment_permits: [
      {
        _id: oid(0x671),
        slot: 1,
        user_id: user1,
        status: "available",
        createdAt: t1,
      },
    ],
    categories: [
      {
        _id: cat1,
        category_id: 11,
        category_name: "Electronics",
        lifecycle_status: null,
        revision: 2,
      },
    ],
    brands: [
      {
        _id: brand1,
        name: "Brand One",
        slug: "brand-one",
        is_active: true,
        countries: ["TH"],
        createdAt: t1,
      },
    ],
    brand_routes: [
      {
        _id: oid(0x711),
        brand_id: brand1,
        integration_id: oid(0x712),
        country: "TH",
      },
    ],
    offers: [
      {
        _id: offer1,
        offer_id: 5001,
        merchant_id: 3001,
        offer_name: "Shop A",
        source: "involve",
        commissions: [{ label: "Default", rate: "5%" }],
        commission_tiers: [],
        max_cap: null,
        brand_id: brand1,
        categories: "Electronics",
        countries: "TH",
        status: "Active",
        createdAt: t1,
      },
    ],
    coupons: [
      {
        _id: oid(0x811),
        offer_id: null,
        title: "Save 10%",
        code: "SAVE10",
        countries: ["TH"],
        is_active: true,
        archived_at: null,
      },
    ],
    involve_shops: [
      {
        _id: oid(0x821),
        offer_id: 5001,
        merchant_id: 3001,
        name: "Involve Shop A",
        countries: ["TH"],
      },
    ],
    involve_campaigns: [
      {
        _id: oid(0x831),
        campaign_id: 8001,
        name: "Campaign A",
        status: "active",
      },
    ],
    deeplinks: [
      {
        _id: oid(0x841),
        user_id: user1,
        offer_id: 5001,
        url: "https://shop.example/p",
        short_code: "sc1",
        createdAt: t1,
      },
    ],
    quests: [
      {
        _id: quest1,
        title: "First Order",
        status: "active",
        reward_points: 100,
        tasks: [{ key: "t1", target: 1 }],
        createdAt: t1,
      },
    ],
    missionorders: [
      {
        _id: oid(0x911),
        user_id: user1,
        quest_id: quest1,
        conversion_id: 70001,
        status: "completed",
        createdAt: t1,
      },
    ],
    brand_terms_versions: [
      {
        _id: oid(0x921),
        brand_id: brand1,
        version: 1,
        actor_id: null,
        terms_text: "No coupon abuse",
        effective_from: t1,
      },
    ],
    flash_sale_campaigns: [
      {
        _id: oid(0x931),
        title: "10.10 Flash",
        starts_at: t1,
        ends_at: t2,
        enabled: true,
        created_by: "adm-1",
        updated_by: "adm-1",
      },
    ],
    sponsor_accounts: [
      {
        _id: sponsorAcc1,
        name: "Sponsor Co",
        status: "active",
        currency: "THB",
      },
    ],
    sponsor_campaigns: [
      {
        _id: sponsorCamp1,
        account_id: sponsorAcc1,
        name: "Sponsored Launch",
        month: "2026-10",
        sku: "spark",
        slot_fee_satang: 10000,
        status: "live",
      },
    ],
    sponsor_invoices: [
      {
        _id: sponsorInv1,
        account_id: sponsorAcc1,
        campaign_id: sponsorCamp1,
        kind: "slot",
        amount_satang: 10000,
        status: "paid",
      },
    ],
    sponsor_links: [
      {
        _id: sponsorLink1,
        mission_id: sponsorMiss1,
        campaign_id: sponsorCamp1,
        code: "clk-1",
        destination_kind: "saas_redirect",
        destination_url: "https://sponsor.example",
      },
    ],
    sponsored_missions: [
      {
        _id: sponsorMiss1,
        campaign_id: sponsorCamp1,
        quest_id: quest1,
        status: "live",
      },
    ],
    attribution_events: [
      {
        _id: oid(0xaa1),
        user_id: user1,
        offer_id: 5001,
        event_type: "detect",
        occurred_at: t1,
      },
    ],
  };
}

test("loadDrivers resolves mongodb and pg via apps/api/package.json", () => {
  const { mongodb, pg } = loadDrivers();
  assert.equal(typeof mongodb.MongoClient, "function");
  assert.equal(typeof mongodb.ObjectId, "function");
  assert.equal(typeof pg.Pool, "function");
  assert.equal(DEFAULT_BATCH_SIZE, 500);
  assert.equal(MAX_BATCH_SIZE, 10_000);
  assert.equal(DEFAULT_SCHEMA, "public");
  assert.ok(CORE_TABLE_ORDER.includes("users"));
  assert.ok(TABLE_SPECS.user_mycashback_links.derivedFromParent === "users");
});

test("CLI rejects any URI argument before connecting", async () => {
  await withTcpTrap(async (port, getHits) => {
    const res = runCli([`mongodb://127.0.0.1:${port}/db`], {
      COPY_MONGO_URI: `mongodb://127.0.0.1:${port}/db`,
      COPY_PG_URI: `postgres://u:p@127.0.0.1:${port}/pg`,
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /failed: UriArgument/);
    assert.equal(getHits(), 0);
    assert.doesNotMatch(res.stderr, /mongodb:\/\//);

    const eqArg = runCli([`--mongo=postgres://127.0.0.1:${port}/pg`]);
    assert.notEqual(eqArg.status, 0);
    assert.match(eqArg.stderr, /failed: UriArgument/);
    assert.equal(getHits(), 0);
  });
});

test("dry-run opens zero DB connections and prints redacted plan", async () => {
  await withTcpTrap(async (port, getHits) => {
    const io = makeIo();
    const oidHex = "65a1b2c3d4e5f60718293a4b";
    const code = await main(
      [
        "--dry-run",
        "--tables=users,conversions",
        "--batch-size=250",
        `--resume-from=conversions:${oidHex}`,
        "--schema=public",
      ],
      cleanEnv({
        COPY_MONGO_URI: `mongodb://secretUser:secretPass@127.0.0.1:${port}/prod`,
        COPY_PG_URI: `postgres://pgUser:pgPass@127.0.0.1:${port}/pgdb`,
      }),
      io,
    );
    assert.equal(code, 0);
    assert.equal(getHits(), 0);
    const out = io.getOut();
    assert.match(out, /dry-run: schema=public batch_size=250/);
    assert.match(out, /dry-run: tables=users,conversions/);
    assert.match(out, /resume_from=conversions:65a1b2\.\.\./);
    assert.doesNotMatch(out, /65a1b2c3d4e5f60718293a4b/);
    assert.doesNotMatch(out, /secretUser|secretPass|pgUser|pgPass/);
  });
});

test("confirm-target mismatch fails closed before opening any TCP connection", async () => {
  await withTcpTrap(async (port, getHits) => {
    const io = makeIo();
    await assert.rejects(
      main(
        ["--confirm-target=wrong.host"],
        cleanEnv({
          COPY_MONGO_URI: `mongodb://u:p@127.0.0.1:${port}/gogocash`,
          COPY_PG_URI: `postgres://u:p@127.0.0.1:${port}/postgres`,
        }),
        io,
      ),
      (err) => classifyError(err) === "ConfirmTarget",
    );
    assert.equal(getHits(), 0);

    const cliRes = runCli(["--confirm-target=wrong.host"], {
      COPY_MONGO_URI: `mongodb://u:p@127.0.0.1:${port}/gogocash`,
      COPY_PG_URI: `postgres://u:p@127.0.0.1:${port}/postgres`,
    });
    assert.notEqual(cliRes.status, 0);
    assert.match(cliRes.stderr, /failed: ConfirmTarget/);
    assert.equal(getHits(), 0);
  });
});

test("env URI reading supports *_FILE, validates schema, parses args & resume-from", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gogocash-uri-file-"));
  try {
    const mongoFile = path.join(tmpDir, "mongo.uri");
    const pgFile = path.join(tmpDir, "pg.uri");
    writeFileSync(mongoFile, "mongodb://u:secret@mongo.internal:27017/gogocash\n");
    writeFileSync(pgFile, "postgresql://u:secret@pg-a.internal:5432,pg-b.internal:5432/app\n");

    const env = cleanEnv({
      COPY_MONGO_URI_FILE: mongoFile,
      COPY_PG_URI_FILE: pgFile,
    });
    const mUri = readEnvUri(env, "COPY_MONGO_URI", "COPY_MONGO_URI_FILE", /^mongodb(?:\+srv)?:\/\//);
    const pUri = readEnvUri(env, "COPY_PG_URI", "COPY_PG_URI_FILE", /^postgres(?:ql)?:\/\//);
    assert.equal(extractMongoDbName(mUri), "gogocash");
    assert.deepEqual(parseUriHosts(pUri, "postgres(?:ql)?://"), ["pg-a.internal", "pg-b.internal"]);
    assert.equal(confirmMatchesPgTarget(pUri, "pg-a.internal,pg-b.internal"), true);
    assert.equal(confirmMatchesPgTarget(pUri, "pg-a.internal"), false);

    assert.equal(assertSchemaName("migration_shadow"), "migration_shadow");
    assert.throws(() => assertSchemaName("bad-schema!"), (e) => classifyError(e) === "BadSchema");

    const parsed = parseCommonArgs(["--tables=users", "--batch-size", "100", "--mongo-db=custom"]);
    assert.equal(parsed.batchSize, 100);
    assert.equal(parsed.mongoDb, "custom");

    const tables = resolveTableList("user_mycashback_links,conversions");
    assert.deepEqual(tables, ["users", "conversions"]);

    const resume = parseResumeFrom("conversions:65A1B2C3D4E5F60718293A4B", tables);
    assert.deepEqual(resume, { table: "conversions", id: "65a1b2c3d4e5f60718293a4b" });
    assert.throws(
      () => parseResumeFrom("unknown:65a1b2c3d4e5f60718293a4b", tables),
      (e) => classifyError(e) === "UnknownTable",
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("lossless exact_decimal, BigInt math, ObjectId, UTC ISO, JSONB & redaction helpers", () => {
  const { mongodb } = loadDrivers();
  const { ObjectId, Decimal128, Long, Binary } = mongodb;

  assert.equal(isObjectIdLike(new ObjectId("65a1b2c3d4e5f60718293a4b")), true);
  assert.equal(toObjectIdHex("65A1B2C3D4E5F60718293A4B"), "65a1b2c3d4e5f60718293a4b");
  assert.equal(redactId("65a1b2c3d4e5f60718293a4b"), "65a1b2...");
  assert.equal(coded("CustomCode", "secret info").codeName, "CustomCode");

  assert.equal(expandDecimalString("1e-7"), "0.0000001");
  assert.equal(serializeExactDecimal(Decimal128.fromString("12345678901234567890.0050")), "12345678901234567890.0050");
  assert.equal(serializeExactDecimal(0.1), "0.1");
  assert.throws(() => serializeExactDecimal(NaN, "x"), (e) => classifyError(e) === "NonFiniteDecimal");
  assert.throws(() => serializeExactDecimal(Infinity, "x"), (e) => classifyError(e) === "NonFiniteDecimal");
  assert.throws(() => serializeExactDecimal(-Infinity, "x"), (e) => classifyError(e) === "NonFiniteDecimal");

  const d1 = parseExactDecimal("0.1");
  const d2 = parseExactDecimal("0.2");
  const d3 = parseExactDecimal("9007199254740993.000001");
  const sum = addExactDecimals(addExactDecimals(d1, d2), d3);
  assert.equal(formatScaledDecimal(sum), "9007199254740993.300001");
  assert.equal(canonicalizeDecimalString("0010.500"), "10.5");

  assert.equal(toUtcIso(new Date("2026-05-01T00:00:00.5Z")), "2026-05-01T00:00:00.500Z");

  const converted = convertBsonToJsonValue({
    b: 2,
    a: Long.fromString("9007199254740995"),
    bin: new Binary(Buffer.from([0xde, 0xad])),
  });
  assert.equal(canonicalJson(converted), '{"a":"9007199254740995","b":2,"bin":"3q0="}');

  const sql = buildUpsertSql("public", "fee_rates", TABLE_SPECS.fee_rates.columns, 1, ["id"]);
  assert.match(sql, /ON CONFLICT \("id"\) DO UPDATE SET/);
  assert.doesNotMatch(sql, /"row_id"/);
});

test("real PG19 integration: idempotent copy across core money & catalog tables, child expansion, batching & resume", async () => {
  const pg19 = await startThrowawayPg19();
  try {
    const { mongodb } = loadDrivers();
    const { ObjectId, Decimal128 } = mongodb;
    const fixtures = makeFullFixtures();
    const mongoClient = makeFakeMongoClient(fixtures);

    const io = makeIo();
    const summary = await runCopy(
      {
        mongoClient,
        pgPool: pg19.pool,
        mongoDbName: "gogocash_test",
        schema: "public",
        tables: [...CORE_TABLE_ORDER],
        batchSize: 2,
        ObjectIdCtor: ObjectId,
      },
      io,
    );

    assert.equal(Object.keys(summary).length, CORE_TABLE_ORDER.length);

    // Check child table user_mycashback_links & user_mycashback_balances
    const linksRes = await pg19.pool.query(
      "SELECT user_id, array_index, mycashback_id FROM user_mycashback_links ORDER BY user_id COLLATE \"C\", array_index",
    );
    assert.equal(linksRes.rows.length, 3);
    assert.equal(linksRes.rows[0].array_index, 0);
    assert.equal(linksRes.rows[1].array_index, 1);

    const balRes = await pg19.pool.query(
      "SELECT currency, amount::text FROM user_mycashback_balances",
    );
    assert.equal(balRes.rows.length, 1);
    assert.equal(balRes.rows[0].currency, "THB");
    assert.equal(balRes.rows[0].amount, "10.50");

    // Verify *_present and *_is_null markers
    const couponRes = await pg19.pool.query("SELECT offer_id, offer_id_present FROM coupons");
    assert.equal(couponRes.rows[0].offer_id, null);
    assert.equal(couponRes.rows[0].offer_id_present, true);

    const btvRes = await pg19.pool.query("SELECT actor_id, actor_id_is_null FROM brand_terms_versions");
    assert.equal(btvRes.rows[0].actor_id, null);
    assert.equal(btvRes.rows[0].actor_id_is_null, true);

    // Verify no PII / emails / payout details appear in stdout/stderr
    const out = io.getOut() + io.getErr();
    assert.doesNotMatch(out, /hidden-email-1@example\.com|Secret Payout Name|999000111222|pgtest_secret/);

    // Test idempotent re-copy (ON CONFLICT DO UPDATE + child link shrink)
    fixtures.users[0].mycashback_linked_ids = [new ObjectId("000000000000000000000202")];
    fixtures.conversions[0].payout = Decimal128.fromString("11.75");
    await copyTable({
      mongoDb: mongoClient.db("gogocash_test"),
      pgPool: pg19.pool,
      schema: "public",
      tableName: "users",
      batchSize: 1,
      ObjectIdCtor: ObjectId,
      io: makeIo(),
    });
    await copyTable({
      mongoDb: mongoClient.db("gogocash_test"),
      pgPool: pg19.pool,
      schema: "public",
      tableName: "conversions",
      batchSize: 1,
      ObjectIdCtor: ObjectId,
      io: makeIo(),
    });

    const updatedLinks = await pg19.pool.query(
      "SELECT array_index, mycashback_id FROM user_mycashback_links WHERE user_id = $1 ORDER BY array_index",
      ["000000000000000000000101"],
    );
    assert.deepEqual(updatedLinks.rows, [
      { array_index: 0, mycashback_id: "000000000000000000000202" },
    ]);

    const updatedConv = await pg19.pool.query(
      "SELECT payout::text FROM conversions WHERE id = $1",
      ["000000000000000000000301"],
    );
    assert.equal(updatedConv.rows[0].payout, "11.75");

    // Test --resume-from skips preceding tables and earlier IDs
    await pg19.pool.query("TRUNCATE TABLE points");
    const resumeIo = makeIo();
    await runCopy(
      {
        mongoClient,
        pgPool: pg19.pool,
        mongoDbName: "gogocash_test",
        schema: "public",
        tables: ["users", "points"],
        batchSize: 1,
        resumeFrom: "points:000000000000000000000112",
        ObjectIdCtor: ObjectId,
      },
      resumeIo,
    );
    const resumedPts = await pg19.pool.query("SELECT id FROM points ORDER BY id COLLATE \"C\"");
    assert.deepEqual(
      resumedPts.rows.map((r) => r.id),
      ["000000000000000000000112", "000000000000000000000113"],
    );
  } finally {
    await pg19.close();
  }
});
