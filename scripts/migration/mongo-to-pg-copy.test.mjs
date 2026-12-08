import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CORE_TABLE_ORDER,
  DEFAULT_BATCH_SIZE,
  DEFAULT_SCHEMA,
  JSONB_NULL,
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
const MIGRATIONS_DIR = path.join(
  REPO_ROOT,
  "apps/api/src/data-access/postgres/migrations",
);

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
  const cached = path.join(
    os.homedir(),
    ".cache",
    "gogocash-pg19",
    "pgsql",
    "bin",
  );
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
      await client.query("SELECT set_config('search_path', $1, true)", [
        "public",
      ]);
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

function cmpTestVals(a, b) {
  const rank = (v) => {
    if (v === undefined || v === null) return [0, ""];
    if (typeof v === "string") return [2, v];
    if (isObjectIdLike(v)) return [7, toObjectIdHex(v)];
    if (typeof v === "number" || typeof v === "bigint") return [1, Number(v)];
    if (v instanceof Date) return [9, v.getTime()];
    return [10, String(v)];
  };
  const [ta, ka] = rank(a);
  const [tb, kb] = rank(b);
  if (ta !== tb) return ta < tb ? -1 : 1;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function matchTestFilter(doc, filter) {
  if (!filter || typeof filter !== "object") return true;
  if (Array.isArray(filter.$or)) {
    if (!filter.$or.some((sub) => matchTestFilter(doc, sub))) return false;
  }
  for (const [k, cond] of Object.entries(filter)) {
    if (k === "$or") continue;
    if (
      cond &&
      typeof cond === "object" &&
      !isObjectIdLike(cond) &&
      !(cond instanceof Date)
    ) {
      if (cond.$gt !== undefined && !(cmpTestVals(doc[k], cond.$gt) > 0))
        return false;
      if (cond.$gte !== undefined && !(cmpTestVals(doc[k], cond.$gte) >= 0))
        return false;
    } else if (cmpTestVals(doc[k], cond) !== 0) {
      return false;
    }
  }
  return true;
}

function makeFakeMongoClient(collectionsData) {
  const dbObj = {
    collection(name) {
      const docs = [...(collectionsData[name] ?? [])];
      return {
        async countDocuments() {
          return docs.length;
        },
        find(filter = {}) {
          const filtered = docs.filter((d) => matchTestFilter(d, filter));
          let sortSpec = { _id: 1 };
          let limitCount = filtered.length;
          return {
            sort(spec) {
              if (
                spec &&
                typeof spec === "object" &&
                Object.keys(spec).length > 0
              ) {
                sortSpec = spec;
              }
              return this;
            },
            limit(n) {
              limitCount = n;
              return this;
            },
            async toArray() {
              const entries = Object.entries(sortSpec);
              const sorted = [...filtered].sort((a, b) => {
                for (const [field, dir] of entries) {
                  const cmp = cmpTestVals(a[field], b[field]);
                  if (cmp !== 0) return dir < 0 ? -cmp : cmp;
                }
                return 0;
              });
              return sorted.slice(0, limitCount);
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
    membershiptiers: [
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
    writeFileSync(
      mongoFile,
      "mongodb://u:secret@mongo.internal:27017/gogocash\n",
    );
    writeFileSync(
      pgFile,
      "postgresql://u:secret@pg-a.internal:5432,pg-b.internal:5432/app\n",
    );

    const env = cleanEnv({
      COPY_MONGO_URI_FILE: mongoFile,
      COPY_PG_URI_FILE: pgFile,
    });
    const mUri = readEnvUri(
      env,
      "COPY_MONGO_URI",
      "COPY_MONGO_URI_FILE",
      /^mongodb(?:\+srv)?:\/\//,
    );
    const pUri = readEnvUri(
      env,
      "COPY_PG_URI",
      "COPY_PG_URI_FILE",
      /^postgres(?:ql)?:\/\//,
    );
    assert.equal(extractMongoDbName(mUri), "gogocash");
    assert.deepEqual(parseUriHosts(pUri, "postgres(?:ql)?://"), [
      "pg-a.internal",
      "pg-b.internal",
    ]);
    assert.equal(
      confirmMatchesPgTarget(pUri, "pg-a.internal,pg-b.internal"),
      true,
    );
    assert.equal(confirmMatchesPgTarget(pUri, "pg-a.internal"), false);

    assert.equal(assertSchemaName("migration_shadow"), "migration_shadow");
    assert.throws(
      () => assertSchemaName("bad-schema!"),
      (e) => classifyError(e) === "BadSchema",
    );

    const parsed = parseCommonArgs([
      "--tables=users",
      "--batch-size",
      "100",
      "--mongo-db=custom",
    ]);
    assert.equal(parsed.batchSize, 100);
    assert.equal(parsed.mongoDb, "custom");

    const tables = resolveTableList("user_mycashback_links,conversions");
    assert.deepEqual(tables, ["users", "conversions"]);

    const resume = parseResumeFrom(
      "conversions:65A1B2C3D4E5F60718293A4B",
      tables,
    );
    assert.deepEqual(resume, {
      table: "conversions",
      id: "65a1b2c3d4e5f60718293a4b",
    });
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
  assert.equal(
    toObjectIdHex("65A1B2C3D4E5F60718293A4B"),
    "65a1b2c3d4e5f60718293a4b",
  );
  assert.equal(redactId("65a1b2c3d4e5f60718293a4b"), "65a1b2...");
  assert.equal(coded("CustomCode", "secret info").codeName, "CustomCode");

  assert.equal(expandDecimalString("1e-7"), "0.0000001");
  assert.equal(
    serializeExactDecimal(Decimal128.fromString("12345678901234567890.0050")),
    "12345678901234567890.0050",
  );
  assert.equal(serializeExactDecimal(0.1), "0.1");
  assert.throws(
    () => serializeExactDecimal(NaN, "x"),
    (e) => classifyError(e) === "NonFiniteDecimal",
  );
  assert.throws(
    () => serializeExactDecimal(Infinity, "x"),
    (e) => classifyError(e) === "NonFiniteDecimal",
  );
  assert.throws(
    () => serializeExactDecimal(-Infinity, "x"),
    (e) => classifyError(e) === "NonFiniteDecimal",
  );

  const d1 = parseExactDecimal("0.1");
  const d2 = parseExactDecimal("0.2");
  const d3 = parseExactDecimal("9007199254740993.000001");
  const sum = addExactDecimals(addExactDecimals(d1, d2), d3);
  assert.equal(formatScaledDecimal(sum), "9007199254740993.300001");
  assert.equal(canonicalizeDecimalString("0010.500"), "10.5");

  assert.equal(
    toUtcIso(new Date("2026-05-01T00:00:00.5Z")),
    "2026-05-01T00:00:00.500Z",
  );

  const converted = convertBsonToJsonValue({
    b: 2,
    a: Long.fromString("9007199254740995"),
    bin: new Binary(Buffer.from([0xde, 0xad])),
  });
  assert.equal(
    canonicalJson(converted),
    '{"a":"9007199254740995","b":2,"bin":"3q0="}',
  );

  const sql = buildUpsertSql(
    "public",
    "fee_rates",
    TABLE_SPECS.fee_rates.columns,
    1,
    ["id"],
  );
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
      'SELECT user_id, array_index, mycashback_id FROM user_mycashback_links ORDER BY user_id COLLATE "C", array_index',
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
    const couponRes = await pg19.pool.query(
      "SELECT offer_id, offer_id_present FROM coupons",
    );
    assert.equal(couponRes.rows[0].offer_id, null);
    assert.equal(couponRes.rows[0].offer_id_present, true);

    const btvRes = await pg19.pool.query(
      "SELECT actor_id, actor_id_is_null FROM brand_terms_versions",
    );
    assert.equal(btvRes.rows[0].actor_id, null);
    assert.equal(btvRes.rows[0].actor_id_is_null, true);

    // Verify no PII / emails / payout details appear in stdout/stderr
    const out = io.getOut() + io.getErr();
    assert.doesNotMatch(
      out,
      /hidden-email-1@example\.com|Secret Payout Name|999000111222|pgtest_secret/,
    );

    // Test idempotent re-copy (ON CONFLICT DO UPDATE + child link shrink)
    fixtures.users[0].mycashback_linked_ids = [
      new ObjectId("000000000000000000000202"),
    ];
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
    const resumedPts = await pg19.pool.query(
      'SELECT id FROM points ORDER BY id COLLATE "C"',
    );
    assert.deepEqual(
      resumedPts.rows.map((r) => r.id),
      ["000000000000000000000112", "000000000000000000000113"],
    );

    // Additional edge-shape, 0043 ALTER, Batch 1, and Batch 2 PG19 copy coverage
    const { Decimal128: Dec128 } = mongodb;
    const tEdge = new Date("2026-10-05T08:00:00.000Z");
    const oidEdge = (n) => new ObjectId(n.toString(16).padStart(24, "0"));
    const edgeData = {
      market_app_chrome: [
        {
          _id: oidEdge(0x902),
          market: "TH",
          slot: "shop",
          destination: "/s",
          updated_at: tEdge,
          updated_by: "admin",
        },
        {
          _id: oidEdge(0x901),
          market: "TH",
          slot: "home",
          destination: "/h",
          badge: "HOT",
          updated_at: tEdge,
          updated_by: "admin",
        },
      ],
      opsalertdeliveries: [
        {
          _id: oidEdge(0x911),
          event_key: "ops:1",
          recipient: "r",
          channel: "email",
          status: "sent",
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
      featuredsearchterms: [
        {
          _id: oidEdge(0x921),
          term: "shoes",
          sort_order: 2,
          zFirstKey: 1,
          aSecondKey: 2,
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
      affiliate_mint_reservations: [
        {
          _id: "involve:u1:h1",
          source: null,
          user_id: oidEdge(0x101),
          offer_id: Dec128.fromString("42"),
          status: "committed",
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
      support_messages: [
        {
          _id: oidEdge(0x931),
          thread_id: oidEdge(0x930),
          channel: "in_app",
          provider_message_id: "pm:1",
          direction: "outbound",
          body: "hello",
          system_vars: null,
          delivery_kind: "in_app",
          delivery_state: "sent",
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
      useradmins: [
        {
          _id: oidEdge(0x941),
          username: "uadm1",
          password: "pw",
          email: "uadm@example.com",
          session_version: null,
          role: null,
          scope: null,
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
      admin_login_failures: [
        {
          _id: "acct:123",
          account: "acct",
          failures: 2,
          expires_at: tEdge,
          extra_note: "keep",
        },
      ],
      programme_rules: [
        {
          _id: oidEdge(0x951),
          source: "involve",
          programme_id: "100",
          kind: "operator",
          sequence: 1,
          allowed_methods: ["cashback"],
          prohibited_methods: [],
          cashback: "allowed",
          recorded_at: tEdge,
        },
      ],
      fx_rate_snapshots: [
        {
          _id: "USD",
          rates: { THB: 34.1 },
          fetched_at: tEdge,
          source: "bot",
          bot_day: null,
        },
      ],
      quest_task_contributions: [
        {
          _id: oidEdge(0x961),
          quest_id: oidEdge(0x960),
          task_key: "t1",
          progress_scope_key: "u:1",
          source_type: "conversion",
          source_aggregate_id: oidEdge(0x301),
          source_transition_version: 1,
          source_event_id: "e1",
          delta_value: Dec128.fromString("12.345"),
          original_currency: "THB",
          snapshot: { a: 1 },
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
      admin_roles: [
        {
          _id: oidEdge(0x971),
          roleId: "auditor",
          label: "Auditor",
          description: "Read-only",
          system: false,
          permissions: ["read"],
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
      subscriptions: [
        {
          _id: oidEdge(0x981),
          user_id: oidEdge(0x980),
          plan_id: "plan-pro",
          status: "active",
          paused_at: null,
          cancelled_at: undefined,
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
      shop_links: [
        {
          _id: oidEdge(0x991),
          shop_name: "Shop Edge",
          marketplace: "lazada",
          country: "TH",
          shop_url: "https://lazada.co.th/edge",
          shop_key: "lazada:TH:edge",
          offer_id: oidEdge(0x990),
          cashback_rate: Dec128.fromString("4.25"),
          source: "admin",
          enabled: true,
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
      quest_reconciliation_cursors: [
        {
          _id: "quest-task-v2:outbox-reconciliation:v1",
          owner_token: "edge-owner",
          lease_expires_at: tEdge,
          account_high_water_id: oidEdge(0x9a0),
          updatedAt: tEdge,
        },
      ],
      spend_txs: [
        {
          _id: oidEdge(0x9b1),
          user_id: oidEdge(0x980),
          wallet_id: oidEdge(0x9b2),
          category_id: oidEdge(0x9b3),
          type: "expense",
          amount_minor: Dec128.fromString("5000"),
          occurred_on: "2026-10-02",
          source: "manual",
          fingerprint: "fp-edge-1",
          tags: ["coffee"],
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
      notificationdeliveries: [
        {
          _id: oidEdge(0x9c1),
          channel: "email",
          provider_message_id: "resend-edge-1",
          provider_outcome: null,
          createdAt: tEdge,
          updatedAt: tEdge,
        },
      ],
    };
    const edgeMongo = makeFakeMongoClient(edgeData);
    await runCopy(
      {
        mongoClient: edgeMongo,
        pgPool: pg19.pool,
        mongoDbName: "gogocash_test",
        schema: "public",
        tables: [
          "market_app_chrome",
          "ops_alert_deliveries",
          "featured_search_terms",
          "affiliate_mint_reservations",
          "support_messages",
          "user_admins",
          "admin_login_failures",
          "programme_rules",
          "fx_rate_snapshots",
          "quest_task_contributions",
          "admin_roles",
          "subscriptions",
          "shop_links",
          "quest_reconciliation_cursors",
          "spend_txs",
          "notification_deliveries",
        ],
        batchSize: 1,
        ObjectIdCtor: ObjectId,
      },
      makeIo(),
    );
    // Keyless table overwrite + 0-row mirror
    await runCopy(
      {
        mongoClient: makeFakeMongoClient({ opsalertdeliveries: [] }),
        pgPool: pg19.pool,
        mongoDbName: "gogocash_test",
        schema: "public",
        tables: ["ops_alert_deliveries"],
        batchSize: 2,
        ObjectIdCtor: ObjectId,
      },
      makeIo(),
    );
    const opsCnt = await pg19.pool.query(
      "SELECT COUNT(*)::int AS cnt FROM ops_alert_deliveries",
    );
    assert.equal(opsCnt.rows[0].cnt, 0);

    const smRes = await pg19.pool.query(
      "SELECT system_vars::text AS sv, delivery_kind FROM support_messages",
    );
    assert.equal(smRes.rows[0].sv, "null");
    assert.equal(smRes.rows[0].delivery_kind, "in_app");

    const amrRes = await pg19.pool.query(
      "SELECT id, source_kind, source_raw::text AS sr FROM affiliate_mint_reservations",
    );
    assert.equal(amrRes.rows[0].id, "involve:u1:h1");
    assert.equal(amrRes.rows[0].source_kind, "null");
    assert.equal(amrRes.rows[0].sr, "null");

    const uaRes = await pg19.pool.query(
      "SELECT session_version_stored_null, role_stored_null, extra::text AS ex FROM user_admins",
    );
    assert.equal(uaRes.rows[0].session_version_stored_null, true);
    assert.equal(uaRes.rows[0].role_stored_null, true);
    assert.match(uaRes.rows[0].ex, /scope_stored_null/);

    const prRes = await pg19.pool.query("SELECT status FROM programme_rules");
    assert.equal(prRes.rows[0].status, "allowed");

    const fxRes = await pg19.pool.query(
      "SELECT id, bot_day_is_null FROM fx_rate_snapshots",
    );
    assert.deepEqual(fxRes.rows[0], { id: "USD", bot_day_is_null: true });

    const fstRes = await pg19.pool.query(
      "SELECT doc::text AS doc FROM featured_search_terms",
    );
    assert.ok(
      fstRes.rows[0].doc.indexOf("zFirstKey") <
        fstRes.rows[0].doc.indexOf("aSecondKey"),
    );

    const subRes = await pg19.pool.query(
      "SELECT user_id_kind, plan_id_kind, paused_at_is_null, cancelled_at_is_null FROM subscriptions",
    );
    assert.deepEqual(subRes.rows[0], {
      user_id_kind: "objectid",
      plan_id_kind: "string",
      paused_at_is_null: true,
      cancelled_at_is_null: null,
    });

    const slRes = await pg19.pool.query(
      "SELECT offer_id_kind, cashback_rate::text AS rate FROM shop_links",
    );
    assert.deepEqual(slRes.rows[0], {
      offer_id_kind: "objectid",
      rate: "4.25",
    });

    const qrcRes = await pg19.pool.query(
      "SELECT id, owner_token FROM quest_reconciliation_cursors",
    );
    assert.deepEqual(qrcRes.rows[0], {
      id: "quest-task-v2:outbox-reconciliation:v1",
      owner_token: "edge-owner",
    });

    const ndRes = await pg19.pool.query(
      "SELECT user_id, channel, provider_message_id, provider_outcome_is_null FROM notification_deliveries",
    );
    assert.deepEqual(ndRes.rows[0], {
      user_id: null,
      channel: "email",
      provider_message_id: "resend-edge-1",
      provider_outcome_is_null: true,
    });
  } finally {
    await pg19.close();
  }
});

test("all 0001..0060 tables align with schema-snapshot.txt columns, kinds, and NOT NULL constraints", () => {
  const migrationTables = new Set();
  const migFiles = readdirSync(MIGRATIONS_DIR)
    .filter(
      (f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f) && Number(f.slice(0, 4)) <= 60,
    )
    .sort();
  for (const f of migFiles) {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
    for (const m of sql.matchAll(
      /CREATE TABLE(?:\s+IF NOT EXISTS)?\s+([a-z0-9_]+)/gi,
    )) {
      migrationTables.add(m[1]);
    }
  }
  assert.equal(migrationTables.size, 206);

  const snapPath = path.join(
    REPO_ROOT,
    "apps/api/src/data-access/postgres/schema-snapshot.txt",
  );
  const snap = readFileSync(snapPath, "utf8");
  const snapTables = {};
  let cur = null;
  for (const line of snap.split("\n")) {
    const tm = line.match(/^table\s+([a-z0-9_]+)/);
    if (tm) {
      cur = tm[1];
      snapTables[cur] = [];
      continue;
    }
    if (!cur) continue;
    const cm = line.match(/^  column\s+([a-z0-9_]+)\s+(.+)$/);
    if (cm) {
      const rest = cm[2];
      snapTables[cur].push({
        name: cm[1],
        notNull: /\bNOT NULL\b/.test(rest),
        identity: /GENERATED ALWAYS AS IDENTITY/.test(rest),
        type: rest
          .replace(/COLLATE "C"/g, "")
          .replace(/NOT NULL/g, "")
          .replace(/GENERATED ALWAYS AS IDENTITY/g, "")
          .replace(/DEFAULT .*$/g, "")
          .trim(),
      });
    }
  }

  const kindToPg = {
    objectid: "text",
    objectid_or_text: "text",
    text: "text",
    "objectid[]": "text[]",
    "objectid_or_text[]": "text[]",
    "text[]": "text[]",
    bigint: "bigint",
    integer: "integer",
    exact_decimal: "exact_decimal",
    double: "double precision",
    boolean: "boolean",
    timestamptz: "timestamp with time zone",
    "bigint[]": "bigint[]",
    "timestamptz[]": "timestamp with time zone[]",
    jsonb: "jsonb",
    json: "json",
    bytea: "bytea",
  };

  for (const t of migrationTables) {
    const spec = TABLE_SPECS[t];
    assert.ok(spec, `Missing TABLE_SPECS entry for ${t}`);
    if (!spec.derivedFromParent) {
      assert.ok(
        CORE_TABLE_ORDER.includes(t),
        `Missing CORE_TABLE_ORDER entry for ${t}`,
      );
    }
    const pgCols = snapTables[t];
    assert.ok(pgCols, `Missing schema-snapshot table ${t}`);
    assert.deepEqual(
      spec.columns.map((c) => c.name).sort(),
      pgCols.map((c) => c.name).sort(),
      `Column list mismatch for ${t}`,
    );
    for (const pgc of pgCols) {
      const spc = spec.columns.find((c) => c.name === pgc.name);
      assert.equal(
        kindToPg[spc.kind],
        pgc.type,
        `Type mismatch ${t}.${pgc.name}`,
      );
      if (pgc.identity) {
        assert.equal(
          Boolean(spc.identity),
          true,
          `Expected identity=true on ${t}.${pgc.name}`,
        );
      } else {
        assert.equal(
          Boolean(spc.notNull),
          pgc.notNull,
          `notNull mismatch on ${t}.${pgc.name}`,
        );
      }
    }
  }

  assert.deepEqual(
    parseResumeFrom("scheduler_locks:lock-1", ["scheduler_locks"]),
    {
      table: "scheduler_locks",
      id: "lock-1",
    },
  );
  const keylessSql = buildUpsertSql(
    "public",
    "ops_alert_deliveries",
    TABLE_SPECS.ops_alert_deliveries.columns,
    1,
    null,
  );
  assert.doesNotMatch(keylessSql, /ON CONFLICT/);
  assert.ok(JSONB_NULL);

  const repairMapped = TABLE_SPECS.referral_attribution_repairs.mapDoc({
    _id: "65a000000000000000000001",
    seq: 7,
    action: "relink",
    friend_id: "65a000000000000000000002",
    actor_id: "admin-1",
    actor_label: "admin",
    reason: "fix",
    occurred_at: new Date("2026-01-01T00:00:00Z"),
    hash: "abc",
  });
  assert.equal(repairMapped.seq, 7);
  assert.equal(repairMapped.extra, null);

  // Live-prod copy compatibility regressions (#6425, #6434):
  // 1) Legacy production users without id_firebase map cleanly to null
  const legacyUserMapped = TABLE_SPECS.users.mapDoc({
    _id: "65a000000000000000000010",
  });
  assert.equal(legacyUserMapped.row.id_firebase, null);

  // 2) usermycashbacks legacy boolean false sentinel on *At timestamp fields coerces to null
  const mcbSentinelMapped = TABLE_SPECS.user_mycashbacks.mapDoc({
    _id: "65a000000000000000000011",
    balance: [],
    metadata: {
      joinedStairSequenceBonusAt: false,
      joinedVipBonus: false,
      joinedVipBonusAt: false,
    },
  });
  assert.equal(
    mcbSentinelMapped.row.metadata_joined_stair_sequence_bonus_at,
    null,
  );
  assert.equal(mcbSentinelMapped.row.metadata_joined_vip_bonus, false);
  assert.equal(mcbSentinelMapped.row.metadata_joined_vip_bonus_at, null);

  // 3) email_otp_verifications legacy rows omitting failedTotal default to 0
  const otpMapped = TABLE_SPECS.email_otp_verifications.mapDoc({
    _id: "65a000000000000000000012",
    email: "member@example.test",
    otpHash: "hash",
    expiresAt: new Date("2026-12-08T00:00:00Z"),
    attempts: 1,
    verified: false,
  });
  assert.equal(otpMapped.failed_total, 0);

  // 4) posthog_person_deletions legacy rows omitting error_count default to 0
  const phMapped = TABLE_SPECS.posthog_person_deletions.mapDoc({
    _id: "65a000000000000000000013",
    distinct_id: "member-13",
    status: "pending",
    attempts: 0,
    available_at: new Date("2026-12-08T00:00:00Z"),
    requested_at: new Date("2026-12-08T00:00:00Z"),
  });
  assert.equal(phMapped.error_count, 0);

  // 5) Proleptic negative/zero JS UTC years format as PostgreSQL BC ISO strings
  assert.equal(
    toUtcIso(new Date("-001213-05-01T00:00:00.000Z")),
    "1214-05-01T00:00:00.000Z BC",
  );
  assert.equal(
    toUtcIso(new Date("-000525-01-02T03:04:05.678Z")),
    "0526-01-02T03:04:05.678Z BC",
  );
  assert.equal(
    toUtcIso(new Date("0000-01-01T00:00:00.000Z")),
    "0001-01-01T00:00:00.000Z BC",
  );
  assert.equal(
    toUtcIso(new Date("2026-12-08T00:00:00.000Z")),
    "2026-12-08T00:00:00.000Z",
  );
  assert.equal(
    TABLE_SPECS.user_mycashbacks.mapDoc({
      _id: "65a000000000000000000014",
      balance: [],
      dateOfBirth: new Date("-001213-05-01T00:00:00.000Z"),
    }).row.date_of_birth,
    "1214-05-01T00:00:00.000Z BC",
  );
});
