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
  TABLE_SPECS,
  classifyError,
  loadDrivers,
  resolveTableList,
  runCopy,
  toObjectIdHex,
} from "./mongo-to-pg-copy.mjs";
import {
  SUM_SPECS,
  buildCanonicalRow,
  buildPgSelectSql,
  main,
  runParityVerification,
  verifyTableParity,
} from "./verify-mongo-pg-parity.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const SCRIPT_PATH = path.join(HERE, "verify-mongo-pg-parity.mjs");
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
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gogocash-pg19-parity-"));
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

function makeParityFixtures() {
  const { mongodb } = loadDrivers();
  const { ObjectId, Decimal128, Long, Double } = mongodb;
  const oid = (n) => new ObjectId(("aa" + n.toString(16).padStart(4, "0")).padEnd(24, "0"));
  const t1 = new Date("2026-10-01T00:00:00.123Z");
  const t2 = new Date("2026-10-02T12:34:56.789Z");

  const user1 = oid(0x101);
  const user2 = oid(0x102);
  const mcb1 = oid(0x201);
  const conv1 = oid(0x301);
  const conv2 = oid(0x302);
  const conv3 = oid(0x303);
  const wd1 = oid(0x401);
  const wd2 = oid(0x402);
  const coupon1 = oid(0x501);
  const brand1 = oid(0x701);

  return {
    users: [
      {
        _id: user1,
        id_firebase: "fb-u-1",
        username: "u-one",
        email: "pii-user-1@example.com",
        phone: "+66812345678",
        mycashback_linked_ids: [mcb1],
        createdAt: t1,
      },
      {
        _id: user2,
        id_firebase: "fb-u-2",
        username: "u-two",
        email: null,
        mycashback_linked_ids: [],
        createdAt: t2,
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
        idempotency_key: "p1",
        createdAt: t1,
      },
      {
        _id: oid(0x112),
        user_id: user2,
        point: new Double(0.2),
        conversion_id: 2,
        type: "earn",
        action: "conversion",
        idempotency_key: "p2",
        createdAt: t2,
      },
      {
        _id: oid(0x113),
        user_id: user1,
        point: 1e-7,
        type: "earn",
        action: "conversion",
        idempotency_key: "p3",
        createdAt: t2,
      },
      {
        _id: oid(0x114),
        user_id: user2,
        point: Infinity,
        type: "legacy",
        action: "manual",
        idempotency_key: "p4",
        createdAt: t2,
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
        sale_amount: Decimal128.fromString("9007199254740993.10"),
        payout: Decimal128.fromString("10.10"),
        base_payout: Decimal128.fromString("8.05"),
        bonus_payout: Decimal128.fromString("2.05"),
        locked_cashback: Decimal128.fromString("9.00"),
        raw: { b: 2, a: { y: 1, x: 0 } },
        createdAt: t1,
      },
      {
        _id: conv2,
        conversion_id: Long.fromString("9007199254740999"),
        offer_id: 5001,
        offer_name: "Shop A",
        merchant_id: 3001,
        user_id: user2,
        conversion_status: "approved",
        datetime_conversion: t2,
        currency: "THB",
        sale_amount: Decimal128.fromString("0.20"),
        payout: Decimal128.fromString("20.20"),
        base_payout: Decimal128.fromString("20.20"),
        createdAt: t2,
      },
      {
        _id: conv3,
        conversion_id: 70003,
        offer_id: 5001,
        offer_name: "Shop A",
        merchant_id: 3001,
        user_id: user2,
        conversion_status: "pending",
        datetime_conversion: t2,
        currency: "USD",
        sale_amount: Decimal128.fromString("1.000001"),
        payout: Decimal128.fromString("0.000001"),
        createdAt: t2,
      },
    ],
    withdraws: [
      {
        _id: wd1,
        account_number: "999888777666",
        account_name: "Secret Payout Recipient",
        bank_name: "Secret Bank",
        amount_total: Decimal128.fromString("50.10"),
        amount_net: Decimal128.fromString("45.05"),
        percent_fee: Decimal128.fromString("10"),
        status: "approved",
        method: "bank",
        user_id: user1,
        conversion_id: [70001],
        currency: "THB",
        withdraw_fee_base: Decimal128.fromString("5.05"),
        withdraw_fee_discount: Decimal128.fromString("0.00"),
        withdraw_fee_final: Decimal128.fromString("5.05"),
        gogopass_fee_waiver: Decimal128.fromString("0.00"),
        createdAt: t1,
      },
      {
        _id: wd2,
        amount_total: Decimal128.fromString("10.20"),
        amount_net: Decimal128.fromString("9.25"),
        percent_fee: Decimal128.fromString("5"),
        status: "approved",
        method: "bank",
        user_id: user2,
        conversion_id: [],
        currency: "THB",
        withdraw_fee_base: Decimal128.fromString("0.95"),
        withdraw_fee_final: Decimal128.fromString("0.95"),
        createdAt: t2,
      },
    ],
    walletadjustments: [
      {
        _id: oid(0x411),
        user_id: user1,
        type: "credit",
        amount: Decimal128.fromString("0.10"),
        currency: "THB",
        reason: "adj1",
        admin_id: "a1",
        admin_name: "Admin",
        idempotency_key: "wa-p1",
        idempotency_effect_hash: "wah-1",
        createdAt: t1,
      },
      {
        _id: oid(0x412),
        user_id: user2,
        type: "credit",
        amount: Decimal128.fromString("0.20"),
        currency: "THB",
        reason: "adj2",
        admin_id: "a1",
        admin_name: "Admin",
        idempotency_key: "wa-p2",
        idempotency_effect_hash: "wah-2",
        createdAt: t2,
      },
    ],
    usermycashbacks: [
      {
        _id: mcb1,
        provider: "mycashback",
        external_user_id: "mcb-1",
        balance: [
          {
            _id: oid(0x211),
            currency: "THB",
            amount: Decimal128.fromString("15.50"),
            lastUpdated: t1,
          },
        ],
        createdAt: t1,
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
    coupons: [
      {
        _id: coupon1,
        offer_id: null,
        title: "Coupon Null Marker",
        code: "NULLM",
        is_active: true,
      },
    ],
    brand_terms_versions: [
      {
        _id: oid(0x551),
        brand_id: brand1,
        version: 1,
        actor_id: null,
        effective_from: t1,
      },
    ],
  };
}

test("verifier rejects CLI URI arguments and --resume-from before connecting", async () => {
  await withTcpTrap(async (port, getHits) => {
    const uriRes = runCli([`postgres://u:p@127.0.0.1:${port}/pg`], {
      COPY_MONGO_URI: `mongodb://127.0.0.1:${port}/db`,
      COPY_PG_URI: `postgres://u:p@127.0.0.1:${port}/pg`,
    });
    assert.notEqual(uriRes.status, 0);
    assert.match(uriRes.stderr, /failed: UriArgument/);
    assert.doesNotMatch(uriRes.stderr, /postgres:\/\//);
    assert.equal(getHits(), 0);

    const resumeRes = runCli(["--resume-from=users:000000000000000000000101"]);
    assert.notEqual(resumeRes.status, 0);
    assert.match(resumeRes.stderr, /failed: UnknownArgument/);
    assert.equal(getHits(), 0);
  });
});

test("verifier dry-run opens zero TCP connections and reports plan", async () => {
  await withTcpTrap(async (port, getHits) => {
    const io = makeIo();
    const code = await main(
      ["--dry-run", "--tables=conversions,withdraws", "--batch-size=100"],
      cleanEnv({
        COPY_MONGO_URI: `mongodb://s:p@127.0.0.1:${port}/db`,
        COPY_PG_URI: `postgres://s:p@127.0.0.1:${port}/pg`,
      }),
      io,
    );
    assert.equal(code, 0);
    assert.equal(getHits(), 0);
    const out = io.getOut();
    assert.match(out, /dry-run: schema=public batch_size=100/);
    assert.match(out, /dry-run: sum_tables=conversions,withdraws/);
    assert.match(out, /dry-run: no change/);
    assert.doesNotMatch(out, /127\.0\.0\.1|s:p/);
  });
});

test("verifier confirm-target mismatch fails closed before TCP connect", async () => {
  await withTcpTrap(async (port, getHits) => {
    await assert.rejects(
      main(
        ["--confirm-target=other-host.internal"],
        cleanEnv({
          COPY_MONGO_URI: `mongodb://u:p@127.0.0.1:${port}/db`,
          COPY_PG_URI: `postgres://u:p@127.0.0.1:${port}/pg`,
        }),
        makeIo(),
      ),
      (e) => classifyError(e) === "ConfirmTarget",
    );
    assert.equal(getHits(), 0);
  });
});

test("SUM_SPECS, buildCanonicalRow, and buildPgSelectSql preserve key order & C collation", () => {
  assert.deepEqual(Object.keys(SUM_SPECS), [
    "conversions",
    "withdraws",
    "wallet_adjustments",
    "points",
  ]);
  const sql = buildPgSelectSql("public", TABLE_SPECS.user_mycashback_links, { hasCursor: true });
  assert.match(sql, /ORDER BY "user_id" COLLATE "C" ASC, "array_index" ASC LIMIT \$3/);

  const convRowA = {
    ...TABLE_SPECS.conversions.mapDoc({
      _id: "000000000000000000000301",
      conversion_id: 1,
      offer_id: 2,
      offer_name: "Shop",
      merchant_id: 3,
      conversion_status: "approved",
      datetime_conversion: new Date("2026-10-01T00:00:00.000Z"),
      currency: "THB",
      sale_amount: "10.50",
      payout: "1.25",
      raw: { b: 2, a: 1 },
    }),
  };
  const convRowB = {
    ...convRowA,
    sale_amount: "10.50",
    raw: '{"a":1,"b":2}',
  };
  const cA = buildCanonicalRow(TABLE_SPECS.conversions, convRowA, { fromPg: false });
  const cB = buildCanonicalRow(TABLE_SPECS.conversions, convRowB, { fromPg: true });
  assert.equal(cA.canonical, cB.canonical);
});

test("real PG19 integration: parity passes across copied tables and detects count, sum, compensating checksum, child link & null-marker drifts", async () => {
  const pg19 = await startThrowawayPg19();
  try {
    const { mongodb } = loadDrivers();
    const { ObjectId } = mongodb;
    const fixtures = makeParityFixtures();
    const mongoClient = makeFakeMongoClient(fixtures);

    const allTables = resolveTableList(undefined, { includeDerivedChildren: true });
    assert.ok(allTables.includes("user_mycashback_links"));
    assert.ok(allTables.includes("user_mycashback_balances"));

    await runCopy(
      {
        mongoClient,
        pgPool: pg19.pool,
        mongoDbName: "gogocash_test",
        schema: "public",
        tables: [...CORE_TABLE_ORDER],
        batchSize: 2,
        ObjectIdCtor: ObjectId,
      },
      makeIo(),
    );

    // 1. Clean parity run across all 40 tables (with chunk size = 1 to force multi-chunk ORDER BY id COLLATE "C")
    const passIo = makeIo();
    const passResult = await runParityVerification(
      {
        mongoClient,
        pgPool: pg19.pool,
        mongoDbName: "gogocash_test",
        schema: "public",
        tables: allTables,
        batchSize: 1,
        ObjectIdCtor: ObjectId,
      },
      passIo,
    );
    assert.equal(passResult.ok, true, `Expected parity ok, got stderr: ${passIo.getErr()}`);
    assert.deepEqual(passResult.failedTables, []);
    assert.doesNotMatch(
      passIo.getOut() + passIo.getErr(),
      /pii-user-1@example\.com|\+66812345678|Secret Payout Recipient|999888777666|pgtest_secret/,
    );

    // 2. Count drift: delete 1 point row in PG
    await pg19.pool.query("DELETE FROM points WHERE id = $1", [
      fixtures.points[1]._id.toHexString(),
    ]);
    const countIo = makeIo();
    const countRes = await verifyTableParity({
      mongoDb: mongoClient.db("gogocash_test"),
      pgPool: pg19.pool,
      schema: "public",
      tableName: "points",
      batchSize: 2,
      ObjectIdCtor: ObjectId,
      io: countIo,
    });
    assert.equal(countRes.ok, false);
    assert.ok(countRes.drifts.some((d) => d.kind === "count_drift"));
    assert.ok(countRes.drifts.some((d) => d.kind === "sum_drift"));
    assert.match(countIo.getErr(), /aa0112\.\.\./);
    assert.doesNotMatch(countIo.getErr(), /aa0112000000000000000000/);

    // Restore points via copy
    await runCopy(
      {
        mongoClient,
        pgPool: pg19.pool,
        mongoDbName: "gogocash_test",
        schema: "public",
        tables: ["points"],
        batchSize: 2,
        ObjectIdCtor: ObjectId,
      },
      makeIo(),
    );

    // 3. Exact decimal sum drift: 0.000001 change on withdraws.amount_net
    await pg19.pool.query(
      "UPDATE withdraws SET amount_net = amount_net + 0.000001 WHERE id = $1",
      [fixtures.withdraws[0]._id.toHexString()],
    );
    const sumIo = makeIo();
    const sumRes = await runParityVerification(
      {
        mongoClient,
        pgPool: pg19.pool,
        mongoDbName: "gogocash_test",
        schema: "public",
        tables: ["withdraws"],
        batchSize: 2,
        ObjectIdCtor: ObjectId,
      },
      sumIo,
    );
    assert.equal(sumRes.ok, false);
    assert.deepEqual(sumRes.failedTables, ["withdraws"]);
    const sumDrift = sumRes.results[0].drifts.find(
      (d) => d.kind === "sum_drift" && d.column === "amount_net",
    );
    assert.ok(sumDrift);
    assert.equal(sumDrift.mongoSum, "54.3");
    assert.equal(sumDrift.pgSqlSum, "54.300001");
    assert.match(sumIo.getErr(), /aa0401\.\.\.\[amount_net\]/);
    assert.doesNotMatch(sumIo.getErr(), /Secret Payout Recipient|999888777666/);

    // 4. Compensating sum drift (+0.01 / -0.01) in conversions: SQL SUM matches, SHA-256 chunk checksum catches it!
    await pg19.pool.query(
      "UPDATE conversions SET payout = payout + 0.01 WHERE id = $1",
      [fixtures.conversions[0]._id.toHexString()],
    );
    await pg19.pool.query(
      "UPDATE conversions SET payout = payout - 0.01 WHERE id = $1",
      [fixtures.conversions[1]._id.toHexString()],
    );
    const compIo = makeIo();
    const compRes = await verifyTableParity({
      mongoDb: mongoClient.db("gogocash_test"),
      pgPool: pg19.pool,
      schema: "public",
      tableName: "conversions",
      batchSize: 2,
      ObjectIdCtor: ObjectId,
      io: compIo,
    });
    assert.equal(compRes.ok, false);
    assert.equal(
      compRes.drifts.some((d) => d.kind === "sum_drift"),
      false,
    );
    assert.ok(compRes.drifts.some((d) => d.kind === "checksum_drift"));
    assert.match(compIo.getErr(), /aa0301\.\.\.\[payout\]/);
    assert.match(compIo.getErr(), /aa0302\.\.\.\[payout\]/);

    // 5. *_is_null marker drift & user_mycashback_links child row drift
    await pg19.pool.query(
      "UPDATE brand_terms_versions SET actor_id_is_null = NULL WHERE id = $1",
      [fixtures.brand_terms_versions[0]._id.toHexString()],
    );
    await pg19.pool.query(
      "DELETE FROM user_mycashback_links WHERE user_id = $1",
      [fixtures.users[0]._id.toHexString()],
    );
    const edgeIo = makeIo();
    const edgeRes = await runParityVerification(
      {
        mongoClient,
        pgPool: pg19.pool,
        mongoDbName: "gogocash_test",
        schema: "public",
        tables: ["brand_terms_versions", "users", "user_mycashback_links"],
        batchSize: 2,
        ObjectIdCtor: ObjectId,
      },
      edgeIo,
    );
    assert.equal(edgeRes.ok, false);
    assert.deepEqual(edgeRes.failedTables, ["brand_terms_versions", "user_mycashback_links"]);
    assert.match(edgeIo.getErr(), /aa0551\.\.\.\[actor_id_is_null\]/);
    assert.match(edgeIo.getErr(), /aa0101\.\.\./);
  } finally {
    await pg19.close();
  }
});
