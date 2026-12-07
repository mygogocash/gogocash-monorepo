#!/usr/bin/env node
/**
 * stage3-rehearsal (#6425 / #6426 follow-on hardening):
 * End-to-end Stage 3 PostgreSQL 19 cutover rehearsal runner extending
 * `mongo-to-pg-copy.mjs`, `verify-mongo-pg-parity.mjs`, and `freeze-runner.mjs`.
 *
 * Security & operational invariants:
 * - Zero DB connections and zero subprocesses during `--dry-run`.
 * - Connection URIs come strictly from env (`COPY_MONGO_URI`/`_FILE`,
 *   `COPY_PG_URI`/`_FILE`, `FREEZE_MONGO_URI`/`_FILE`), never CLI args.
 * - Requires `--confirm-target=<pg-host>` on all non-`--dry-run` invocations.
 * - Never prints URIs, passwords, emails, phones, names, or payout account numbers;
 *   document identifiers in logs use `redactId(...)` only.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  confirmMatches as confirmMatchesFreezeTarget,
  memberCounts,
  readUri as readFreezeEnvUri,
} from "./freeze-runner.mjs";
import {
  CORE_TABLE_ORDER,
  DEFAULT_BATCH_SIZE,
  DEFAULT_SCHEMA,
  MAX_BATCH_SIZE,
  TABLE_SPECS,
  assertSchemaName,
  classifyError,
  coded,
  confirmMatchesPgTarget,
  extractMongoDbName,
  loadDrivers,
  parseResumeFrom,
  readEnvUri,
  redactId,
  resolveTableList,
  runCopy,
  toObjectIdHex,
} from "./mongo-to-pg-copy.mjs";
import {
  SUM_SPECS,
  runParityVerification,
  verifyTableParity,
} from "./verify-mongo-pg-parity.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MIGRATIONS_DIR = path.join(REPO_ROOT, "apps/api/src/data-access/postgres/migrations");
const MAX_CORE_MIGRATION = 42;
const DEFAULT_REHEARSAL_BATCH_SIZE = 2;

const FORBIDDEN_CLI_URI_RE =
  /(?:mongodb(?:\+srv)?:\/\/|postgres(?:ql)?:\/\/|^--?(?:copy-mongo-uri|copy-pg-uri|freeze-mongo-uri|mongo-uri|pg-uri|uri)(?:=|$)|^(?:COPY_MONGO_URI|COPY_PG_URI|FREEZE_MONGO_URI)(?:_FILE)?=)/i;

const REHEARSAL_TABLES = [
  "users",
  "points",
  "daily_checkins",
  "conversions",
  "withdraws",
  "wallet_adjustments",
  "payout_records",
  "withdraw_methods",
  "withdraw_fee_coupons",
  "fee_rates",
  "memberships",
  "user_mycashbacks",
  "categories",
  "brands",
  "offers",
  "coupons",
  "quests",
  "brand_terms_versions",
];

function takeFlagValue(argv, index, flag, errCode) {
  const arg = String(argv[index]);
  if (arg === flag) {
    const next = argv[index + 1];
    if (next === undefined || String(next).startsWith("--")) {
      throw coded(errCode, errCode);
    }
    return { value: String(next), advance: 1 };
  }
  if (arg.startsWith(`${flag}=`)) {
    return { value: arg.slice(flag.length + 1), advance: 0 };
  }
  return null;
}

/**
 * Parse rehearsal CLI flags and fail closed if any URI or secret env flag is
 * supplied on the command line.
 */
export function parseRehearsalArgs(argv) {
  for (const raw of argv) {
    if (FORBIDDEN_CLI_URI_RE.test(String(raw))) {
      throw coded("UriArgument", "UriArgument");
    }
  }

  let dry = false;
  let selfContained = false;
  let confirm;
  let sawConfirm = false;
  let freezeConfirm;
  let sawFreezeConfirm = false;
  let tablesRaw;
  let batchSize;
  let resumeFrom;
  let schema = DEFAULT_SCHEMA;
  let mongoDb;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === "--dry-run") {
      dry = true;
      continue;
    }
    if (arg === "--self-contained") {
      selfContained = true;
      continue;
    }

    let parsed = takeFlagValue(argv, i, "--confirm-target", "ConfirmTarget");
    if (parsed) {
      confirm = parsed.value;
      sawConfirm = true;
      i += parsed.advance;
      continue;
    }

    parsed = takeFlagValue(argv, i, "--freeze-confirm-target", "ConfirmTarget");
    if (parsed) {
      freezeConfirm = parsed.value;
      sawFreezeConfirm = true;
      i += parsed.advance;
      continue;
    }

    parsed = takeFlagValue(argv, i, "--tables", "BadTables");
    if (parsed) {
      tablesRaw = parsed.value;
      i += parsed.advance;
      continue;
    }

    parsed = takeFlagValue(argv, i, "--batch-size", "BadBatchSize");
    if (parsed) {
      if (!/^[1-9][0-9]*$/.test(parsed.value)) throw coded("BadBatchSize", "BadBatchSize");
      const n = Number(parsed.value);
      if (!Number.isSafeInteger(n) || n < 1 || n > MAX_BATCH_SIZE) {
        throw coded("BadBatchSize", "BadBatchSize");
      }
      batchSize = n;
      i += parsed.advance;
      continue;
    }

    parsed = takeFlagValue(argv, i, "--resume-from", "BadResumeFrom");
    if (parsed) {
      resumeFrom = parsed.value;
      i += parsed.advance;
      continue;
    }

    parsed = takeFlagValue(argv, i, "--schema", "BadSchema");
    if (parsed) {
      schema = assertSchemaName(parsed.value);
      i += parsed.advance;
      continue;
    }

    parsed = takeFlagValue(argv, i, "--mongo-db", "MongoDbMissing");
    if (parsed) {
      mongoDb = parsed.value.trim();
      if (!mongoDb) throw coded("MongoDbMissing", "MongoDbMissing");
      i += parsed.advance;
      continue;
    }

    throw coded("UnknownArgument", "UnknownArgument");
  }

  return {
    dry,
    selfContained,
    confirm: sawConfirm ? confirm : undefined,
    freezeConfirm: sawFreezeConfirm ? freezeConfirm : undefined,
    tablesRaw,
    batchSize: batchSize ?? (selfContained ? DEFAULT_REHEARSAL_BATCH_SIZE : DEFAULT_BATCH_SIZE),
    resumeFrom,
    schema,
    mongoDb,
  };
}

/**
 * Validate environment URIs and `--confirm-target` host safety without opening
 * any network sockets.
 */
export function validateEnvSafety({ args, env, argv = [] }) {
  if (args.selfContained) {
    if (!args.dry) {
      const dummyLocalUri = "postgres://local@127.0.0.1:5432/postgres";
      if (!confirmMatchesPgTarget(dummyLocalUri, args.confirm)) {
        throw coded("ConfirmTarget", "ConfirmTarget");
      }
    }
    const freezeUri =
      env.FREEZE_MONGO_URI || env.FREEZE_MONGO_URI_FILE
        ? readFreezeEnvUri(env, argv)
        : "";
    if (!args.dry && args.freezeConfirm !== undefined) {
      if (!freezeUri || !confirmMatchesFreezeTarget(freezeUri, args.freezeConfirm)) {
        throw coded("ConfirmTarget", "ConfirmTarget");
      }
    }
    return {
      mode: "self-contained",
      mongoUri: "",
      pgUri: "",
      freezeUri,
      mongoDbName: args.mongoDb || "gogocash_rehearsal",
      urisValidated: true,
    };
  }

  const mongoUri = readEnvUri(env, "COPY_MONGO_URI", "COPY_MONGO_URI_FILE", /^mongodb(?:\+srv)?:\/\//, {
    required: !args.dry,
  });
  const pgUri = readEnvUri(env, "COPY_PG_URI", "COPY_PG_URI_FILE", /^postgres(?:ql)?:\/\//, {
    required: !args.dry,
  });
  const freezeUri =
    env.FREEZE_MONGO_URI || env.FREEZE_MONGO_URI_FILE
      ? readFreezeEnvUri(env, argv)
      : "";

  if (!args.dry) {
    if (!confirmMatchesPgTarget(pgUri, args.confirm)) {
      throw coded("ConfirmTarget", "ConfirmTarget");
    }
    if (args.freezeConfirm !== undefined || freezeUri) {
      if (!freezeUri || !confirmMatchesFreezeTarget(freezeUri, args.freezeConfirm)) {
        throw coded("ConfirmTarget", "ConfirmTarget");
      }
    }
  }

  const mongoDbName = args.mongoDb || extractMongoDbName(mongoUri);
  if (!args.dry && !mongoDbName) {
    throw coded("MongoDbMissing", "MongoDbMissing");
  }

  return {
    mode: "external",
    mongoUri,
    pgUri,
    freezeUri,
    mongoDbName,
    urisValidated: Boolean(mongoUri && pgUri),
  };
}

/** Locate PostgreSQL 19 binaries via `POSTGRES_TEST_BIN` or local cache. */
export function findPg19BinDir(env = process.env) {
  const explicit = env.POSTGRES_TEST_BIN;
  if (explicit && existsSync(path.join(explicit, "postgres"))) return explicit;
  const cached = path.join(os.homedir(), ".cache", "gogocash-pg19", "pgsql", "bin");
  if (existsSync(path.join(cached, "postgres"))) return cached;
  throw coded(
    "Pg19BinaryMissing",
    "Pg19BinaryMissing: set POSTGRES_TEST_BIN or install ~/.cache/gogocash-pg19/pgsql/bin",
  );
}

async function allocateFreePort() {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return addr.port;
}

/**
 * Apply SQL migrations `0001..maxMigration` inside a single schema cleanly.
 */
export async function applyCoreMigrations(
  pool,
  { schema = DEFAULT_SCHEMA, maxMigration = MAX_CORE_MIGRATION, migrationsDir = MIGRATIONS_DIR } = {},
) {
  assertSchemaName(schema);
  const files = readdirSync(migrationsDir)
    .filter((f) => {
      const m = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(f);
      if (!m) return false;
      const num = Number(m[1]);
      return num >= 1 && num <= maxMigration;
    })
    .sort();

  if (files.length === 0) {
    throw coded("MigrationsMissing", "MigrationsMissing");
  }

  const client = await pool.connect();
  try {
    for (const file of files) {
      const sql = readFileSync(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      await client.query("SELECT set_config('search_path', $1, true)", [schema]);
      await client.query(sql);
      await client.query("COMMIT");
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return {
    appliedCount: files.length,
    firstMigration: files[0],
    lastMigration: files[files.length - 1],
    files,
  };
}

/**
 * Boot an isolated throwaway PG19 instance and run migrations `0001..0042`.
 */
export async function startThrowawayPg19({
  schema = DEFAULT_SCHEMA,
  maxMigration = MAX_CORE_MIGRATION,
  env = process.env,
} = {}) {
  const binDir = findPg19BinDir(env);
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gogocash-stage3-rehearsal-"));
  const dataDir = path.join(tmpDir, "data");
  const pwFile = path.join(tmpDir, "pgpass");
  const secret = randomBytes(24).toString("hex");
  writeFileSync(pwFile, `${secret}\n`, { mode: 0o600 });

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

  const port = await allocateFreePort();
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

  const pgUri = `postgres://pgtest:${secret}@127.0.0.1:${port}/postgres`;
  const { pg } = loadDrivers();
  const pool = new pg.Pool({ connectionString: pgUri, max: 4 });

  const close = async () => {
    await pool.end().catch(() => undefined);
    await new Promise((resolve) => {
      if (pgProc.exitCode !== null) {
        resolve();
        return;
      }
      pgProc.once("exit", resolve);
      pgProc.kill("SIGTERM");
      setTimeout(() => {
        pgProc.kill("SIGKILL");
        resolve();
      }, 3_000);
    });
    rmSync(tmpDir, { recursive: true, force: true });
  };

  try {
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
      throw new Error("PG19 failed to start within 15s");
    }

    const migrations = await applyCoreMigrations(pool, { schema, maxMigration });
    return {
      pool,
      pgUri,
      host: "127.0.0.1",
      port,
      schema,
      migrations,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * Deterministic rehearsal dataset spanning core money, balance, and catalog tables,
 * including `mycashback_linked_ids` child expansion, `exact_decimal`, `Infinity`,
 * `Long`, and `*_is_null` edge markers.
 */
export function buildRehearsalFixtures() {
  const { mongodb } = loadDrivers();
  const { ObjectId, Decimal128, Long, Double } = mongodb;
  const oid = (n) => new ObjectId(("aa" + n.toString(16).padStart(4, "0")).padEnd(24, "0"));

  const t1 = new Date("2026-10-01T00:00:00.123Z");
  const t2 = new Date("2026-10-02T12:34:56.789Z");
  const t3 = new Date("2026-10-03T06:00:00.000Z");

  const user1 = oid(0x101);
  const user2 = oid(0x102);
  const user3 = oid(0x103);
  const mcb1 = oid(0x201);
  const mcb2 = oid(0x202);
  const conv1 = oid(0x301);
  const conv2 = oid(0x302);
  const conv3 = oid(0x303);
  const conv4 = oid(0x304);
  const wd1 = oid(0x401);
  const wd2 = oid(0x402);
  const brand1 = oid(0x701);
  const cat1 = oid(0x751);
  const offer1 = oid(0x801);
  const coupon1 = oid(0x501);
  const quest1 = oid(0x901);

  return {
    users: [
      {
        _id: user1,
        id_firebase: "fb-rehearsal-1",
        username: "pii-rehearsal-one",
        email: "rehearsal-pii-1@example.com",
        phone: "+66899990001",
        mycashback_linked_ids: [mcb1, mcb2],
        mycashback_link_consent_at: t1,
        bonus_tier_percent: Decimal128.fromString("12.50"),
        withdraw_lock_seq: Long.fromString("9007199254740993"),
        quest_task_award_lock_seq: 3,
        blocked: false,
        createdAt: t1,
        updatedAt: t2,
      },
      {
        _id: user2,
        id_firebase: "fb-rehearsal-2",
        username: "pii-rehearsal-two",
        email: null,
        mycashback_linked_ids: [],
        bonus_tier_percent: null,
        createdAt: t2,
        updatedAt: t3,
      },
      {
        _id: user3,
        id_firebase: "fb-rehearsal-3",
        username: "pii-rehearsal-three",
        mycashback_linked_ids: [],
        createdAt: t3,
      },
    ],
    points: [
      {
        _id: oid(0x111),
        user_id: user1,
        point: 0.1,
        conversion_id: 1,
        type: "earn",
        action: "conversion",
        idempotency_key: "reh-p-1",
        createdAt: t1,
      },
      {
        _id: oid(0x112),
        user_id: user2,
        point: new Double(0.2),
        conversion_id: 2,
        type: "earn",
        action: "conversion",
        idempotency_key: "reh-p-2",
        createdAt: t2,
      },
      {
        _id: oid(0x113),
        user_id: user1,
        point: 1e-7,
        type: "earn",
        action: "conversion",
        idempotency_key: "reh-p-3",
        createdAt: t2,
      },
      {
        _id: oid(0x114),
        user_id: user2,
        point: Infinity,
        type: "legacy",
        action: "manual",
        idempotency_key: "reh-p-4",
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
        point_idempotency_key: "reh-dc-1",
        next_day_key: "2026-10-02",
        createdAt: t1,
      },
      {
        _id: oid(0x122),
        user_id: user2,
        day_key: "2026-10-02",
        cycle_id: "2026-10-01",
        cycle_day: 2,
        streak_length: 2,
        points: 15,
        schedule_version: "v1",
        point_idempotency_key: "reh-dc-2",
        next_day_key: "2026-10-03",
        createdAt: t2,
      },
    ],
    conversions: [
      {
        _id: conv1,
        conversion_id: 80001,
        offer_id: 5001,
        offer_name: "Rehearsal Shop A",
        merchant_id: 3001,
        user_id: user1,
        conversion_status: "approved",
        currency: "THB",
        sale_amount: Decimal128.fromString("1000.00"),
        payout: Decimal128.fromString("50.123456"),
        base_payout: Decimal128.fromString("45.00"),
        bonus_payout: Decimal128.fromString("5.123456"),
        locked_cashback: 0,
        datetime_conversion: t1,
        createdAt: t1,
      },
      {
        _id: conv2,
        conversion_id: 80002,
        offer_id: 5001,
        offer_name: "Rehearsal Shop A",
        merchant_id: 3001,
        user_id: user2,
        conversion_status: "approved",
        currency: "THB",
        sale_amount: 250.5,
        payout: 12.25,
        base_payout: 10,
        bonus_payout: 2.25,
        locked_cashback: 0,
        datetime_conversion: t2,
        createdAt: t2,
      },
      {
        _id: conv3,
        conversion_id: 80003,
        offer_id: 5002,
        offer_name: "Rehearsal Shop B",
        merchant_id: 3002,
        user_id: user1,
        conversion_status: "pending",
        currency: "USD",
        sale_amount: 100,
        payout: 8.75,
        base_payout: 8.75,
        bonus_payout: 0,
        locked_cashback: 2.5,
        datetime_conversion: t2,
        createdAt: t2,
      },
      {
        _id: conv4,
        conversion_id: 80004,
        offer_id: 5002,
        offer_name: "Rehearsal Shop B",
        merchant_id: 3002,
        user_id: user3,
        conversion_status: "approved",
        currency: "THB",
        sale_amount: 400,
        payout: 20,
        base_payout: 20,
        bonus_payout: 0,
        locked_cashback: 0,
        datetime_conversion: t3,
        createdAt: t3,
      },
    ],
    withdraws: [
      {
        _id: wd1,
        account_number: "999888777666",
        account_name: "Rehearsal Secret Recipient",
        bank_name: "SCB",
        amount_total: Decimal128.fromString("50.00"),
        amount_net: Decimal128.fromString("45.50"),
        percent_fee: Decimal128.fromString("9"),
        withdraw_fee_base: 4.5,
        withdraw_fee_discount: 0,
        withdraw_fee_final: 4.5,
        gogopass_fee_waiver: 0,
        currency: "THB",
        method: "promptpay",
        status: "completed",
        user_id: user1,
        conversion_id: [80001],
        createdAt: t1,
      },
      {
        _id: wd2,
        amount_total: Decimal128.fromString("10.00"),
        amount_net: Decimal128.fromString("8.80"),
        percent_fee: Decimal128.fromString("12"),
        withdraw_fee_base: 1.2,
        withdraw_fee_discount: 0,
        withdraw_fee_final: 1.2,
        gogopass_fee_waiver: 0,
        currency: "THB",
        method: "promptpay",
        status: "pending",
        user_id: user2,
        conversion_id: [],
        createdAt: t2,
      },
    ],
    walletadjustments: [
      {
        _id: oid(0x411),
        user_id: user1,
        amount: Decimal128.fromString("25.00"),
        currency: "THB",
        type: "credit",
        reason: "rehearsal_credit",
        admin_id: "adm-1",
        admin_name: "Rehearsal Admin",
        idempotency_key: "reh-wa-1",
        idempotency_effect_hash: "reh-hash-1",
        createdAt: t1,
      },
      {
        _id: oid(0x412),
        user_id: user2,
        amount: Decimal128.fromString("5.50"),
        currency: "THB",
        type: "debit",
        reason: "rehearsal_debit",
        admin_id: "adm-1",
        admin_name: "Rehearsal Admin",
        idempotency_key: "reh-wa-2",
        idempotency_effect_hash: "reh-hash-2",
        createdAt: t2,
      },
    ],
    payout_records: [
      {
        _id: oid(0x421),
        record_type: "withdraw",
        kind: "promptpay",
        user_id: user1,
        amount: Decimal128.fromString("45.50"),
        currency: "THB",
        status: "completed",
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
        method: "promptpay",
        account_no: "0899990001",
        account_name: "Rehearsal Secret Holder",
        bank_name: "SCB",
        bank_code: "014",
        createdAt: t1,
      },
    ],
    withdraw_fee_coupons: [
      {
        _id: coupon1,
        code: "REH-FEE-FREE",
        name: "Rehearsal Fee Free",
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
    feerates: [
      {
        _id: oid(0x451),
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
        _id: oid(0x601),
        user_id: user1,
        plan: "gogopass",
        status: "active",
        tier_id: oid(0x651),
        createdAt: t1,
      },
    ],
    usermycashbacks: [
      {
        _id: mcb1,
        buyerId: "reh-buyer-1",
        balance: [
          {
            _id: oid(0x211),
            currency: "MYR",
            amount: Decimal128.fromString("12.50"),
            lastUpdated: t1,
          },
        ],
        createdAt: t1,
      },
      {
        _id: mcb2,
        buyerId: "reh-buyer-2",
        balance: null,
        createdAt: t2,
      },
    ],
    categories: [
      {
        _id: cat1,
        category_id: 11,
        category_name: "Electronics",
        lifecycle_status: null,
        revision: 1,
      },
    ],
    brands: [
      {
        _id: brand1,
        name: "Brand Rehearsal",
        slug: "brand-rehearsal",
        is_active: true,
        countries: ["TH"],
        createdAt: t1,
      },
    ],
    offers: [
      {
        _id: offer1,
        source: "involve",
        offer_id: 5001,
        offer_name: "Rehearsal Shop A",
        merchant_id: 3001,
        brand_id: brand1,
        categories: "Electronics",
        countries: "TH",
        status: "Active",
        commissions: [{ label: "Default", rate: "5%" }],
        commission_tiers: [],
        max_cap: null,
        createdAt: t1,
      },
    ],
    coupons: [
      {
        _id: oid(0x811),
        offer_id: null,
        code: "REH10",
        title: "10% Off",
        countries: ["TH"],
        is_active: true,
        archived_at: null,
      },
    ],
    quests: [
      {
        _id: quest1,
        title: "Rehearsal Quest",
        status: "active",
        reward_points: 100,
        tasks: [{ key: "t1", target: 1 }],
        createdAt: t1,
      },
    ],
    brand_terms_versions: [
      {
        _id: oid(0x551),
        brand_id: brand1,
        version: 1,
        actor_id: null,
        terms_text: "No coupon abuse",
        effective_from: t1,
      },
    ],
  };
}

/** Strictly read-only MongoDB-shaped wrapper over rehearsal fixtures. */
export function createFixtureMongoClient(collectionsData) {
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

function resolveRehearsalCopyTables(tablesRaw, hasCustomTables) {
  if (hasCustomTables) {
    return resolveTableList(tablesRaw, { includeDerivedChildren: false });
  }
  return REHEARSAL_TABLES.filter((t) => CORE_TABLE_ORDER.includes(t));
}

function expandParityTables(copyTables) {
  const parityTables = [];
  const seen = new Set();
  for (const name of copyTables) {
    if (!seen.has(name)) {
      seen.add(name);
      parityTables.push(name);
    }
    const child = TABLE_SPECS[name]?.childTable;
    if (child && !seen.has(child)) {
      seen.add(child);
      parityTables.push(child);
    }
  }
  return parityTables;
}

async function runDriftProofSuite({
  mongoClient,
  pgPool,
  mongoDbName,
  schema,
  copyTables,
  batchSize,
  ObjectIdCtor,
  fixtures,
  io,
}) {
  const mongoDb = mongoClient.db(mongoDbName);
  const proofs = {
    rowDriftDetected: false,
    rowDriftRecovered: false,
    centDriftDetected: false,
    checksumDriftDetected: false,
  };

  if (copyTables.includes("points") && fixtures.points.length >= 2) {
    const targetHex = toObjectIdHex(fixtures.points[1]._id);
    await pgPool.query(`DELETE FROM "${schema}"."points" WHERE id = $1`, [targetHex]);
    const res = await verifyTableParity({
      mongoDb,
      pgPool,
      schema,
      tableName: "points",
      batchSize,
      ObjectIdCtor,
      io,
    });
    proofs.rowDriftDetected =
      res.ok === false && res.drifts.some((d) => d.kind === "count_drift");
    if (!proofs.rowDriftDetected) {
      throw coded("DriftProofFailed", "DriftProofFailed:row_drift_not_detected");
    }
    io.stdout.write(
      `step: drift-proof-row detected (${redactId(targetHex)})\n`,
    );

    await runCopy(
      {
        mongoClient,
        pgPool,
        mongoDbName,
        schema,
        tables: ["points"],
        batchSize,
        ObjectIdCtor,
      },
      io,
    );
    const repaired = await verifyTableParity({
      mongoDb,
      pgPool,
      schema,
      tableName: "points",
      batchSize,
      ObjectIdCtor,
      io,
    });
    proofs.rowDriftRecovered = repaired.ok === true;
    if (!proofs.rowDriftRecovered) {
      throw coded("DriftProofFailed", "DriftProofFailed:row_repair_failed");
    }
    io.stdout.write("step: drift-proof-row repaired and parity restored\n");
  }

  if (copyTables.includes("withdraws") && fixtures.withdraws.length >= 1) {
    const wdHex = toObjectIdHex(fixtures.withdraws[0]._id);
    await pgPool.query(
      `UPDATE "${schema}"."withdraws" SET amount_net = amount_net + 0.01 WHERE id = $1`,
      [wdHex],
    );
    const centRes = await verifyTableParity({
      mongoDb,
      pgPool,
      schema,
      tableName: "withdraws",
      batchSize,
      ObjectIdCtor,
      io,
    });
    proofs.centDriftDetected =
      centRes.ok === false &&
      centRes.drifts.some((d) => d.kind === "sum_drift" && d.column === "amount_net");
    if (!proofs.centDriftDetected) {
      throw coded("DriftProofFailed", "DriftProofFailed:cent_drift_not_detected");
    }
    io.stdout.write(
      `step: drift-proof-cent detected (${redactId(wdHex)}[amount_net])\n`,
    );
  }

  if (copyTables.includes("conversions") && fixtures.conversions.length >= 2) {
    const conv0 = toObjectIdHex(fixtures.conversions[0]._id);
    const conv1 = toObjectIdHex(fixtures.conversions[1]._id);
    await pgPool.query(
      `UPDATE "${schema}"."conversions" SET payout = payout + 0.01 WHERE id = $1`,
      [conv0],
    );
    await pgPool.query(
      `UPDATE "${schema}"."conversions" SET payout = payout - 0.01 WHERE id = $1`,
      [conv1],
    );
    const compRes = await verifyTableParity({
      mongoDb,
      pgPool,
      schema,
      tableName: "conversions",
      batchSize,
      ObjectIdCtor,
      io,
    });
    proofs.checksumDriftDetected =
      compRes.ok === false &&
      !compRes.drifts.some((d) => d.kind === "sum_drift") &&
      compRes.drifts.some((d) => d.kind === "checksum_drift");
    if (!proofs.checksumDriftDetected) {
      throw coded("DriftProofFailed", "DriftProofFailed:checksum_drift_not_detected");
    }
    io.stdout.write("step: drift-proof-checksum detected compensating 0.01 drift\n");
  }

  return proofs;
}

/**
 * Execute the full automated Stage 3 rehearsal (either self-contained on PG19 or
 * against validated external `COPY_MONGO_URI` + `COPY_PG_URI` targets).
 */
export async function runRehearsal(
  {
    args,
    env = process.env,
    argv = [],
    io = { stdout: process.stdout, stderr: process.stderr },
    pgStarter = startThrowawayPg19,
  },
) {
  const safety = validateEnvSafety({ args, env, argv });
  const copyTables = args.selfContained
    ? resolveRehearsalCopyTables(args.tablesRaw, args.tablesRaw !== undefined)
    : resolveTableList(args.tablesRaw, { includeDerivedChildren: false });
  const parityTables = expandParityTables(copyTables);
  if (args.resumeFrom) {
    parseResumeFrom(args.resumeFrom, copyTables);
  }

  if (args.dry) {
    const sumTables = parityTables.filter((t) => Boolean(SUM_SPECS[t]));
    io.stdout.write(
      `dry-run: mode=${safety.mode} schema=${args.schema} batch_size=${args.batchSize}\n`,
    );
    io.stdout.write(`dry-run: tables=${copyTables.join(",")}\n`);
    io.stdout.write(`dry-run: sum_tables=${sumTables.join(",")}\n`);
    io.stdout.write(
      "dry-run: stages=pg19-migrate,fixtures,copy-initial,copy-resume,parity-clean,drift-proof-row,drift-proof-cent\n",
    );
    io.stdout.write(
      `dry-run: uris=${safety.urisValidated ? "validated" : "not-all-set"}\n`,
    );
    io.stdout.write("dry-run: no change\n");
    return {
      ok: true,
      dry: true,
      mode: safety.mode,
      tables: copyTables,
      parityTables,
    };
  }

  const { mongodb, pg } = loadDrivers();
  const { MongoClient, ObjectId } = mongodb;

  if (args.selfContained) {
    const pg19 = await pgStarter({
      schema: args.schema,
      maxMigration: MAX_CORE_MIGRATION,
      env,
    });
    const fixtures = buildRehearsalFixtures();
    const mongoClient = createFixtureMongoClient(fixtures);

    try {
      io.stdout.write(
        `step: pg19 migrated ${pg19.migrations.appliedCount} files (${pg19.migrations.firstMigration}..${pg19.migrations.lastMigration})\n`,
      );

      const initialCopy = await runCopy(
        {
          mongoClient,
          pgPool: pg19.pool,
          mongoDbName: safety.mongoDbName,
          schema: args.schema,
          tables: copyTables,
          batchSize: args.batchSize,
          resumeFrom: args.resumeFrom,
          ObjectIdCtor: ObjectId,
        },
        io,
      );

      let resumeProof = { exercised: false, resumeFrom: null };
      if (copyTables.includes("conversions") && fixtures.conversions.length >= 3) {
        const resumeIdHex = toObjectIdHex(fixtures.conversions[2]._id);
        await pg19.pool.query(
          `DELETE FROM "${args.schema}"."conversions" WHERE id COLLATE "C" >= $1 COLLATE "C"`,
          [resumeIdHex],
        );
        const resumed = await runCopy(
          {
            mongoClient,
            pgPool: pg19.pool,
            mongoDbName: safety.mongoDbName,
            schema: args.schema,
            tables: copyTables,
            batchSize: args.batchSize,
            resumeFrom: `conversions:${resumeIdHex}`,
            ObjectIdCtor: ObjectId,
          },
          io,
        );
        resumeProof = {
          exercised: true,
          resumeFrom: `conversions:${redactId(resumeIdHex)}`,
          resumedRows: resumed.conversions?.rows ?? 0,
        };
        io.stdout.write(
          `step: resume-from verified (${resumeProof.resumeFrom} rows=${resumeProof.resumedRows})\n`,
        );
      }

      // Idempotent replay after resume confirms ON CONFLICT DO UPDATE keeps parity exact.
      await runCopy(
        {
          mongoClient,
          pgPool: pg19.pool,
          mongoDbName: safety.mongoDbName,
          schema: args.schema,
          tables: copyTables,
          batchSize: args.batchSize,
          ObjectIdCtor: ObjectId,
        },
        io,
      );

      const parityClean = await runParityVerification(
        {
          mongoClient,
          pgPool: pg19.pool,
          mongoDbName: safety.mongoDbName,
          schema: args.schema,
          tables: parityTables,
          batchSize: args.batchSize,
          ObjectIdCtor: ObjectId,
        },
        io,
      );
      if (!parityClean.ok) {
        throw coded(
          "ParityDriftDetected",
          `ParityDriftDetected:${parityClean.failedTables.join(",")}`,
        );
      }
      io.stdout.write("step: parity verified clean\n");

      const driftProofs = await runDriftProofSuite({
        mongoClient,
        pgPool: pg19.pool,
        mongoDbName: safety.mongoDbName,
        schema: args.schema,
        copyTables,
        batchSize: args.batchSize,
        ObjectIdCtor: ObjectId,
        fixtures,
        io,
      });

      io.stdout.write("step: stage3 rehearsal complete\n");
      return {
        ok: true,
        dry: false,
        mode: "self-contained",
        migrations: pg19.migrations,
        initialCopy,
        resumeProof,
        parityClean,
        driftProofs,
      };
    } finally {
      await Promise.all([
        mongoClient.close().catch(() => undefined),
        pg19.close().catch(() => undefined),
      ]);
    }
  }

  const mongoClient = new MongoClient(safety.mongoUri, {
    readPreference: "secondaryPreferred",
    serverSelectionTimeoutMS: 10_000,
    socketTimeoutMS: 60_000,
  });
  const pgPool = new pg.Pool({
    connectionString: safety.pgUri,
    max: 4,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 60_000,
  });
  const freezeClient = safety.freezeUri
    ? new MongoClient(safety.freezeUri, {
        readPreference: "secondaryPreferred",
        serverSelectionTimeoutMS: 10_000,
        socketTimeoutMS: 30_000,
      })
    : null;

  try {
    await mongoClient.connect();
    await pgPool.query("SELECT 1");
    if (freezeClient) {
      await freezeClient.connect();
      const helloRes = await freezeClient.db("admin").command({ hello: 1 });
      const counts = memberCounts(helloRes);
      io.stdout.write(`step: freeze-check members=${counts.total} writable=${counts.writable}\n`);
    }

    const copyResults = await runCopy(
      {
        mongoClient,
        pgPool,
        mongoDbName: safety.mongoDbName,
        schema: args.schema,
        tables: copyTables,
        batchSize: args.batchSize,
        resumeFrom: args.resumeFrom,
        ObjectIdCtor: ObjectId,
      },
      io,
    );
    const parity = await runParityVerification(
      {
        mongoClient,
        pgPool,
        mongoDbName: safety.mongoDbName,
        schema: args.schema,
        tables: parityTables,
        batchSize: args.batchSize,
        ObjectIdCtor: ObjectId,
      },
      io,
    );
    if (!parity.ok) {
      io.stderr.write(
        `stage3-rehearsal: drift detected in tables=${parity.failedTables.join(",")}\n`,
      );
      return {
        ok: false,
        dry: false,
        mode: "external",
        copyResults,
        parity,
      };
    }
    io.stdout.write("step: stage3 rehearsal complete\n");
    return {
      ok: true,
      dry: false,
      mode: "external",
      copyResults,
      parity,
    };
  } finally {
    await Promise.all([
      mongoClient.close().catch(() => undefined),
      freezeClient ? freezeClient.close().catch(() => undefined) : Promise.resolve(),
      pgPool.end().catch(() => undefined),
    ]);
  }
}

export async function main(
  argv,
  env = process.env,
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  const args = parseRehearsalArgs(argv);
  const result = await runRehearsal({ args, env, argv, io });
  return result.ok ? 0 : 1;
}

function sameInvokedFile(invoked, modulePath) {
  try {
    return realpathSync(invoked) === realpathSync(modulePath);
  } catch {
    return false;
  }
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && sameInvokedFile(process.argv[1], here)) {
  main(process.argv.slice(2), process.env, {
    stdout: process.stdout,
    stderr: process.stderr,
  })
    .then((code) => {
      process.exit(code);
    })
    .catch((error) => {
      const codeName = classifyError(error);
      process.stderr.write(`stage3-rehearsal: refused (${codeName})\n`);
      process.exit(1);
    });
}
