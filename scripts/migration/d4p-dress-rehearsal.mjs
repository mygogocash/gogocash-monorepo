#!/usr/bin/env node
/**
 * D4-P LOCAL dress rehearsal (#3014, #3022). Synthetic data, loopback only.
 *
 * Path (must stay in this file as the pin test reads it):
 *   synthetic-preview-seed.mjs → mongodump --oplog → archive-meta →
 *   roles.sql → etl-load-open.sql → etl-load-defaults.sql (postgres,
 *   FOR ROLE etl_loader) →
 *   migration-loader load (etl_loader) → migration-loader verify (verify_ro) →
 *   etl-load-close.sql → roles.sql →
 *   sync-schema.sql → control-schema.sql →
 *   sync-bridge.ts init → sync-bridge.ts run →
 *   status --wait-lag-zero --timeout
 *
 * Loader flags: --expect-db test --register-status any --target psql
 * --hmac-key-file (throwaway 0600 hex key, never printed).
 * Bridge run: SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS=0 (loopback hosts only:
 * 127.0.0.1, localhost). Images: mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd
 * and postgres:18.6@sha256:6737476511d43c91c7cee9aa027b5d30458b7ed0f3af663ff8715c14ce4355b6.
 *
 * Usage:
 *   node scripts/migration/d4p-dress-rehearsal.mjs [--keep] [--timeout <seconds>]
 *
 * Exit 0 with one JSON line { ok, lag_zero, ... }. Never prints a URI, a
 * document, or a live host. Repo-only and loopback only.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setDefaultResultOrder } from "node:dns";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MONGO_IMAGE =
  "mongo:8.0.28@sha256:5351bff2b5d1563e3fa603a74b9be85ef9323e10aeb0b45cea933a93876e77fd";
const PG_IMAGE =
  "postgres:18.6@sha256:6737476511d43c91c7cee9aa027b5d30458b7ed0f3af663ff8715c14ce4355b6";
const DB = "test";
const MONGO_BIND = process.env.D4P_MONGO_BIND || "127.0.0.1";
const MONGO_PORT = Number(process.env.D4P_MONGO_PORT || "27027");
const PG_PORT = Number(process.env.D4P_PG_PORT || "55432");
const LOADER = join(REPO, "apps/migration-loader/bin/migration-loader.ts");
const BRIDGE = join(REPO, "apps/sync-bridge/bin/sync-bridge.ts");
const SEED = join(REPO, "scripts/migration/synthetic-preview-seed.mjs");
const SYNC_SCHEMA = join(REPO, "apps/sync-bridge/src/state/sync-schema.sql");
const CONTROL_SCHEMA = join(REPO, "apps/sync-bridge/src/state/control-schema.sql");
const ROLES_SQL = join(REPO, "packages/db/roles/roles.sql");
const ETL_LOAD_OPEN = join(REPO, "packages/db/roles/etl-load-open.sql");
const ETL_LOAD_DEFAULTS = join(REPO, "packages/db/roles/etl-load-defaults.sql");
const ETL_LOAD_CLOSE = join(REPO, "packages/db/roles/etl-load-close.sql");
const REGISTER = join(REPO, "docs/migration/disposition-register.json");
const CONTRACTS_DIR = join(REPO, "packages/db/contracts/code");

class RehearsalFail extends Error {
  constructor(code, detail) {
    super(code);
    this.name = "RehearsalFail";
    this.code = code;
    this.detail = detail;
  }
}

function note(msg) {
  const line = `d4p-dress-rehearsal: ${msg}`;
  process.stderr.write(`${line}\n`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    try {
      appendFileSync(summary, `${line}\n`);
    } catch {
      // Step summary is best-effort; stderr still carries the line.
    }
  }
}

function fail(code, detail) {
  const line = `d4p-dress-rehearsal: ${code}${detail ? ` ${detail}` : ""}`;
  process.stdout.write(`${line}\n`);
  process.stderr.write(`${line}\n`);
  process.stderr.write(`::error::${line}\n`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    try {
      appendFileSync(summary, `${line}\n`);
    } catch {
      // Step summary is best-effort; stderr still carries the line.
    }
  }
  process.exitCode = 1;
  throw new RehearsalFail(code, detail);
}

function parseArgv(argv) {
  let keep = false;
  let timeout = 180;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--keep") {
      keep = true;
      continue;
    }
    if (argv[i] === "--timeout") {
      const value = argv[i + 1];
      if (value === undefined || !/^[1-9][0-9]*$/.test(value)) fail("USAGE", "--timeout <seconds>");
      timeout = Number(value);
      i += 1;
      continue;
    }
    fail("USAGE", argv[i]);
  }
  return { keep, timeout };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
  if (result.error) fail("SPAWN", result.error.code ?? result.error.name);
  if (result.status !== 0 && options.allowFail !== true) {
    const tail = `${result.stderr ?? ""}\n${result.stdout ?? ""}`
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(-8)
      .join(" | ");
    fail(
      options.failCode ?? "CMD",
      `${command} exited ${result.status}${tail ? `: ${tail.slice(0, 500)}` : ""}`,
    );
  }
  return result;
}

function rmWork(dir) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    spawnSync("chmod", ["-R", "a+rwx", dir], { encoding: "utf8" });
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      docker(
        ["run", "--rm", "--user", "0", "-v", `${dir}:/wipe`, PG_IMAGE, "bash", "-lc", "rm -rf /wipe/* /wipe/.[!.]*"],
        { allowFail: true },
      );
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        process.stderr.write("d4p-dress-rehearsal: leftover work dir\n");
      }
    }
  }
}

function docker(args, options) {
  return run("docker", args, options);
}

function waitUntil(label, attempts, delayMs, probe) {
  for (let i = 1; i <= attempts; i += 1) {
    try {
      if (probe()) return;
    } catch {
      // keep waiting
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
  }
  fail("TIMEOUT", label);
}

function contractedCollections() {
  return readdirSync(CONTRACTS_DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(CONTRACTS_DIR, name), "utf8")))
    .filter((contract) => contract.collection_disposition !== "exclude-ephemeral")
    .map((contract) => contract.namespace.collection)
    .sort();
}

function writeHmacKey(dir) {
  const path = join(dir, "hmac.key");
  writeFileSync(path, `${randomBytes(32).toString("hex")}\n`);
  chmodSync(path, 0o600);
  return path;
}

/** Throwaway CA + localhost server cert for the post-load bridge TLS restart. */
function writeTls(dir) {
  const caKey = join(dir, "ca.key");
  const caCrt = join(dir, "ca.crt");
  const serverKey = join(dir, "server.key");
  const serverCsr = join(dir, "server.csr");
  const serverCrt = join(dir, "server.crt");
  const ext = join(dir, "server.ext");
  run("openssl", [
    "req", "-x509", "-new", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "1",
    "-subj", "/CN=d4p-dress throwaway CA",
    "-addext", "basicConstraints=critical,CA:TRUE",
    "-addext", "keyUsage=critical,keyCertSign,cRLSign",
    "-keyout", caKey, "-out", caCrt,
  ]);
  run("openssl", [
    "req", "-new", "-newkey", "rsa:2048", "-nodes", "-sha256", "-subj", "/CN=localhost",
    "-keyout", serverKey, "-out", serverCsr,
  ]);
  writeFileSync(
    ext,
    "subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n",
  );
  run("openssl", [
    "x509", "-req", "-sha256", "-days", "1", "-in", serverCsr,
    "-CA", caCrt, "-CAkey", caKey, "-CAcreateserial",
    "-extfile", ext, "-out", serverCrt,
  ]);
  rmSync(caKey, { force: true });
  rmSync(serverCsr, { force: true });
  chmodSync(caCrt, 0o644);
  chmodSync(serverCrt, 0o644);
  chmodSync(serverKey, 0o600);
  return { caCrt, serverCrt, serverKey };
}

function archiveKeyUtc() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  return `mongo/synthetic-${stamp}.archive.gz`;
}

function mongoshEval(mongoName, js, options = {}) {
  return docker(
    [
      "exec", mongoName,
      "mongosh", "--quiet", "--host", "127.0.0.1", "--port", String(MONGO_PORT),
      "--eval", js,
    ],
    options,
  );
}

async function main() {
  setDefaultResultOrder("ipv4first");
  const args = parseArgv(process.argv.slice(2));
  if (spawnSync("docker", ["--version"], { encoding: "utf8" }).status !== 0) {
    fail("DOCKER_MISSING", "docker is required for this rehearsal");
  }

  const id = `${process.pid}-${randomBytes(3).toString("hex")}`;
  const mongoName = `d4p-dress-mongo-${id}`;
  const pgName = `d4p-dress-pg-${id}`;
  const work = mkdtempSync(join(tmpdir(), "d4p-dress-"));
  const tlsDir = join(work, "tls");
  const loadOut = join(work, "load");
  const verifyOut = join(work, "verify");
  const seedPath = join(work, "seed.archive.gz");
  const dumpPath = join(work, "dump.archive.gz");
  const metaPath = join(work, "archive-meta.json");
  const psqlWrapper = join(work, "psql");
  const hmacKeyFile = writeHmacKey(work);

  let keep = args.keep;
  let runProc = null;
  const started = [];

  const cleanup = () => {
    if (runProc !== null && runProc.exitCode === null) {
      runProc.kill("SIGTERM");
    }
    if (keep) return;
    docker(["rm", "-f", "-v", mongoName], { allowFail: true });
    docker(["rm", "-f", "-v", pgName], { allowFail: true });
  };
  process.on("SIGINT", () => {
    keep = false;
    cleanup();
    process.exit(130);
  });
  process.on("SIGTERM", () => {
    keep = false;
    cleanup();
    process.exit(143);
  });

  try {
    docker(["pull", "--quiet", MONGO_IMAGE], { failCode: "PULL_MONGO" });
    docker(["pull", "--quiet", PG_IMAGE], { failCode: "PULL_PG" });

    docker([
      "run", "-d", "--name", mongoName, "--network", "host",
      "--env", "GLIBC_TUNABLES=glibc.pthread.rseq=1",
      MONGO_IMAGE,
      "--replSet", "rs0",
      "--bind_ip", MONGO_BIND,
      "--port", String(MONGO_PORT),
      "--setParameter", "ttlMonitorEnabled=false",
    ]);
    started.push(mongoName);
    waitUntil("mongod", 60, 2000, () => {
      const ping = mongoshEval(mongoName, "db.adminCommand({ ping: 1 }).ok", { allowFail: true });
      return ping.status === 0 && ping.stdout.trim() === "1";
    });
    mongoshEval(
      mongoName,
      `try { rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "127.0.0.1:${MONGO_PORT}" }] }) } catch (e) { e.message }`,
    );
    waitUntil("rs0-primary", 60, 2000, () => {
      const hello = mongoshEval(mongoName, "db.hello().isWritablePrimary === true", { allowFail: true });
      return hello.status === 0 && hello.stdout.trim() === "true";
    });

    // Same postgres:18.6 start as pg18-proof (no ssl, no unix bind, no
    // custom entrypoint). That job already CREATE TABLEs as etl_loader over
    // in-container TCP 127.0.0.1. Dress ssl=on + unix was a separate fail
    // surface (Node 26 IP SNI, peer vs etl_loader, 127.0.0.1 scram before
    // the appended host-trust line). Load/verify stay on that path.
    // Production/preview TCP stays sslmode=verify-full with provider auth.
    docker([
      "run", "-d", "--name", pgName,
      "--publish", `127.0.0.1:${PG_PORT}:5432`,
      "--env", "POSTGRES_HOST_AUTH_METHOD=trust",
      "--env", "POSTGRES_INITDB_ARGS=--locale-provider=builtin --locale=C.UTF-8 --encoding=UTF8",
      PG_IMAGE,
      "-c", "shared_preload_libraries=pg_stat_statements",
    ]);
    started.push(pgName);
    waitUntil("postgres", 60, 2000, () => {
      const comm = docker(["exec", pgName, "cat", "/proc/1/comm"], { allowFail: true });
      const ready = docker(
        ["exec", pgName, "pg_isready", "--host=127.0.0.1", "--username=postgres"],
        { allowFail: true },
      );
      return comm.stdout.trim() === "postgres" && ready.status === 0;
    });
    waitUntil("postgres-tcp", 30, 1000, () => {
      const tcp = spawnSync(
        process.execPath,
        ["-e", `require("net").connect(${PG_PORT},"127.0.0.1",()=>process.exit(0)).on("error",()=>process.exit(1)).setTimeout(800,()=>process.exit(1))`],
        { encoding: "utf8" },
      );
      return tcp.status === 0;
    });
    note("postgres ready");

    writeFileSync(
      psqlWrapper,
      `#!/bin/sh
set -eu
exec docker exec -i \\
  -e PGSSLMODE=disable \\
  -e PGPORT=5432 \\
  -e PGUSER="$PGUSER" \\
  -e PGDATABASE="$PGDATABASE" \\
  ${pgName} psql --host=127.0.0.1 "$@"
`,
    );
    chmodSync(psqlWrapper, 0o700);

    note("seed");
    run(process.execPath, [
      SEED, "--seed", "1", "--docs-per-collection", "1", "--db", DB, "--out", seedPath,
    ], { failCode: "SEED" });

    docker(
      ["exec", "-i", mongoName, "mongorestore", "--host", "127.0.0.1", "--port", String(MONGO_PORT), "--gzip", "--archive"],
      { input: readFileSync(seedPath), failCode: "RESTORE" },
    );

    const names = contractedCollections();
    const prepareJs = join(work, "prepare.js");
    writeFileSync(
      prepareJs,
      `
const dbName = ${JSON.stringify(DB)};
const contracted = ${JSON.stringify(names)};
const app = db.getSiblingDB(dbName);
for (const name of contracted) {
  const listed = app.getCollectionInfos({ name, type: "collection" });
  if (listed.length === 0) app.createCollection(name);
}
for (const info of app.getCollectionInfos({ type: "collection" })) {
  if (info.name.startsWith("system.")) continue;
  app.runCommand({ collMod: info.name, changeStreamPreAndPostImages: { enabled: true } });
}
db.adminCommand({ setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: 259200 } } } });
const nonempty = contracted.find((name) => app.getCollection(name).countDocuments() > 0) || contracted[0];
print(nonempty);
`,
    );
    docker(["cp", prepareJs, `${mongoName}:/tmp/prepare.js`]);
    const prepared = docker(
      ["exec", mongoName, "mongosh", "--quiet", "--host", "127.0.0.1", "--port", String(MONGO_PORT), "/tmp/prepare.js"],
      { failCode: "PREPARE" },
    );
    const pingColl = prepared.stdout.trim().split("\n").at(-1);
    if (!pingColl) fail("PREPARE", "no ping collection");

    const dumpOnce = () => {
      const pingEval = `const c = db.getSiblingDB(${JSON.stringify(DB)}).getCollection(${JSON.stringify(pingColl)}); while (true) { c.updateMany({}, { $inc: { __v: 1 } }); sleep(30); }`;
      const ping = spawn(
        "docker",
        ["exec", mongoName, "mongosh", "--quiet", "--host", "127.0.0.1", "--port", String(MONGO_PORT), "--eval", pingEval],
        { stdio: "ignore" },
      );
      try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
        const dumpLine = `mongodump --oplog --gzip --archive=/tmp/d4p-dump.archive.gz --host=127.0.0.1 --port=${MONGO_PORT}`;
        docker(["exec", mongoName, "bash", "-lc", dumpLine], { failCode: "DUMP" });
      } finally {
        ping.kill("SIGTERM");
        try {
          ping.kill("SIGKILL");
        } catch {
          // already gone
        }
      }
      docker(["cp", `${mongoName}:/tmp/d4p-dump.archive.gz`, dumpPath], { failCode: "DUMP_CP" });
    };

    const readMeta = () => {
      const result = run(process.execPath, [LOADER, "archive-meta", "--archive", dumpPath], { failCode: "ARCHIVE_META" });
      const line = result.stdout.trim().split("\n").find((row) => row.startsWith("{"));
      if (line === undefined) fail("ARCHIVE_META", "no json");
      return JSON.parse(line);
    };

    note("mongodump --oplog");
    dumpOnce();
    let meta = readMeta();
    if (meta.oplog?.first_ts == null && meta.oplog?.last_ts == null) {
      dumpOnce();
      meta = readMeta();
    }
    if (meta.oplog?.first_ts == null && meta.oplog?.last_ts == null) {
      fail("EMPTY_OPLOG", "archive-meta oplog bounds were null after retry");
    }
    writeFileSync(metaPath, `${JSON.stringify(meta)}\n`);

    const key = archiveKeyUtc();
    // Host node-pg uses pg18-proof's loopback TCP without TLS
    // (MIGRATION_LOADER_LOOPBACK_PLAIN). COPY uses in-container TCP with
    // sslmode=disable (PGSSLMODE=disable). applySql uses the same docker
    // exec --host=127.0.0.1 path as pg18-proof. Production/preview stay TCP
    // sslmode=verify-full with provider auth.
    const loaderEnv = {
      ...process.env,
      PGHOST: "127.0.0.1",
      PGPORT: String(PG_PORT),
      PGDATABASE: "postgres",
      MIGRATION_LOADER_LOOPBACK_PLAIN: "1",
    };
    delete loaderEnv.PGHOSTADDR;
    delete loaderEnv.PGSERVICE;
    delete loaderEnv.PGSERVICEFILE;
    delete loaderEnv.PGSSLMODE;
    delete loaderEnv.PGSSLSERVERNAME;
    delete loaderEnv.PGSSLROOTCERT;
    const applySql = (file, user = "postgres") => {
      docker(
        [
          "exec", "-i", pgName,
          "psql", "-X", "-v", "ON_ERROR_STOP=1",
          "--host=127.0.0.1", "--dbname=postgres", "--username", user,
        ],
        { input: readFileSync(file), failCode: "SCHEMA" },
      );
    };
    docker(
      [
        "exec", "-i", pgName,
        "psql", "-X", "-v", "ON_ERROR_STOP=1",
        "--host=127.0.0.1", "--dbname=postgres", "--username=postgres",
      ],
      {
        input: `CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
CREATE EXTENSION IF NOT EXISTS unaccent;
`,
        failCode: "EXTENSIONS",
      },
    );

    note("roles.sql + etl-load-open");
    applySql(ROLES_SQL);
    applySql(ETL_LOAD_OPEN);
    applySql(ETL_LOAD_DEFAULTS);
    const windowAcl = docker(
      [
        "exec", "-i", pgName,
        "psql", "-X", "-At", "-v", "ON_ERROR_STOP=1",
        "--host=127.0.0.1", "--dbname=postgres", "--username=postgres",
        "-c",
        "SELECT has_schema_privilege('etl_loader', 'identity', 'CREATE') AND has_database_privilege('etl_loader', current_database(), 'CREATE');",
      ],
      { failCode: "SCHEMA" },
    );
    // psql -At prints a boolean column as t/f; text-cast booleans are true/false.
    const windowOk = windowAcl.stdout.trim();
    if (windowOk !== "t" && windowOk !== "true") {
      fail("SCHEMA", `etl_loader CREATE window expected t got ${windowOk}`);
    }

    note("etl_loader session probe");
    const sessionProbe = docker(
      [
        "exec", "-i", pgName,
        "psql", "-X", "-Atq", "-v", "ON_ERROR_STOP=1",
        "--host=127.0.0.1", "--dbname=postgres", "--username=etl_loader",
        "-c",
        "CREATE TABLE identity.d4p_window_probe (id integer); DROP TABLE identity.d4p_window_probe; SELECT current_user;",
      ],
      { failCode: "SCHEMA" },
    );
    const sessionUser = sessionProbe.stdout.trim().split("\n").filter(Boolean).at(-1);
    if (sessionUser !== "etl_loader") {
      fail("SCHEMA", `etl_loader session expected etl_loader got ${sessionUser ?? ""}`);
    }
    docker(
      [
        "exec", "-i", pgName,
        "psql", "-X", "-Atq", "-v", "ON_ERROR_STOP=1",
        "--host=127.0.0.1", "--dbname=postgres", "--username=etl_loader",
        "-c",
        "CREATE OR REPLACE FUNCTION identity.d4p_window_fn() RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$ BEGIN RETURN current_user; END; $$; DROP FUNCTION identity.d4p_window_fn();",
      ],
      { failCode: "SCHEMA" },
    );

    note("host etl_loader pg smoke");
    run(
      process.execPath,
      [join(REPO, "scripts/migration/pg18-driver-smoke.mjs")],
      {
        env: {
          ...loaderEnv,
          PGUSER: "etl_loader",
          PG18_PROOF_URL: `postgres://etl_loader@127.0.0.1:${PG_PORT}/postgres?sslmode=disable`,
        },
        failCode: "LOAD_CONNECT",
      },
    );
    note("host etl_loader CREATE TABLE");
    run(
      process.execPath,
      [join(REPO, "scripts/migration/pg18-etl-ddl-smoke.mjs")],
      { env: { ...loaderEnv, PGUSER: "etl_loader" }, failCode: "LOAD_CONNECT" },
    );

    note("migration-loader load");
    // migration-loader load
    run(
      process.execPath,
      [
        LOADER, "load",
        "--archive", dumpPath,
        "--expect-db", DB,
        "--target", "psql",
        "--out", loadOut,
        "--archive-key", key,
        "--register-status", "any",
        "--hmac-key-file", hmacKeyFile,
        "--psql", psqlWrapper,
      ],
      { env: { ...loaderEnv, PGUSER: "etl_loader" }, failCode: "LOAD" },
    );
    note("migration-loader verify");
    // migration-loader verify
    run(
      process.execPath,
      [
        LOADER, "verify",
        "--archive", dumpPath,
        "--expect-db", DB,
        "--target", "psql",
        "--load-report", join(loadOut, "load-report.json"),
        "--out", verifyOut,
        "--archive-key", key,
        "--register-status", "any",
        "--hmac-key-file", hmacKeyFile,
        "--psql", psqlWrapper,
      ],
      { env: { ...loaderEnv, PGUSER: "verify_ro" }, failCode: "VERIFY" },
    );

    note("etl-load-close + roles.sql");
    applySql(ETL_LOAD_CLOSE);
    applySql(ROLES_SQL);
    note("sync-schema.sql + control-schema.sql");
    applySql(SYNC_SCHEMA);
    applySql(CONTROL_SCHEMA);

    // The bridge refuses anything but sslmode=verify-full. Load used the
    // pg18-proof no-TLS server; install throwaway certs, ALTER SYSTEM, and
    // restart so ssl=on is a postmaster setting. SAN includes localhost so
    // Node 26 is not asked to send an IP as SNI.
    note("tls for bridge");
    mkdirSync(tlsDir, { recursive: true });
    const tls = writeTls(tlsDir);
    docker(["exec", pgName, "install", "-d", "-o", "postgres", "-g", "postgres", "-m", "0700", "/etc/d4p-tls"]);
    docker(["cp", tls.serverCrt, `${pgName}:/etc/d4p-tls/server.crt`], { failCode: "SCHEMA" });
    docker(["cp", tls.serverKey, `${pgName}:/etc/d4p-tls/server.key`], { failCode: "SCHEMA" });
    docker(["exec", pgName, "chown", "-R", "postgres:postgres", "/etc/d4p-tls"], { failCode: "SCHEMA" });
    docker(["exec", pgName, "chmod", "0644", "/etc/d4p-tls/server.crt"], { failCode: "SCHEMA" });
    docker(["exec", pgName, "chmod", "0600", "/etc/d4p-tls/server.key"], { failCode: "SCHEMA" });
    docker(
      [
        "exec", "-i", pgName,
        "psql", "-X", "-v", "ON_ERROR_STOP=1",
        "--host=127.0.0.1", "--dbname=postgres", "--username=postgres",
      ],
      {
        input: `ALTER SYSTEM SET ssl = 'on';
ALTER SYSTEM SET ssl_cert_file = '/etc/d4p-tls/server.crt';
ALTER SYSTEM SET ssl_key_file = '/etc/d4p-tls/server.key';
`,
        failCode: "SCHEMA",
      },
    );
    docker(["restart", "-t", "10", pgName], { failCode: "SCHEMA" });
    waitUntil("postgres-tls", 60, 2000, () => {
      const comm = docker(["exec", pgName, "cat", "/proc/1/comm"], { allowFail: true });
      const ready = docker(
        ["exec", pgName, "pg_isready", "--host=127.0.0.1", "--username=postgres"],
        { allowFail: true },
      );
      return comm.stdout.trim() === "postgres" && ready.status === 0;
    });
    waitUntil("postgres-tls-tcp", 30, 1000, () => {
      const tcp = spawnSync(
        process.execPath,
        ["-e", `require("net").connect(${PG_PORT},"127.0.0.1",()=>process.exit(0)).on("error",()=>process.exit(1)).setTimeout(800,()=>process.exit(1))`],
        { encoding: "utf8" },
      );
      return tcp.status === 0;
    });
    const sslOn = docker(
      [
        "exec", "-i", pgName,
        "psql", "-X", "-At", "-v", "ON_ERROR_STOP=1",
        "--host=127.0.0.1", "--dbname=postgres", "--username=postgres",
        "-c", "SHOW ssl;",
      ],
      { failCode: "SCHEMA" },
    );
    if (sslOn.stdout.trim() !== "on") {
      fail("SCHEMA", `ssl expected on after restart, got ${sslOn.stdout.trim()}`);
    }
    note("postgres tls ready");

    const caCrtAbs = resolve(tls.caCrt);
    const nodeOptions = [process.env.NODE_OPTIONS, "--dns-result-order=ipv4first"]
      .filter((value) => value && value.length > 0)
      .join(" ");
    const bridgeEnv = {
      ...process.env,
      NODE_OPTIONS: nodeOptions,
      SYNC_BRIDGE_MONGO_URI: `mongodb://127.0.0.1:${MONGO_PORT}/${DB}?replicaSet=rs0`,
      // localhost (not 127.0.0.1): Node 26 forbids IP SNI; the cert SAN is
      // DNS:localhost. ipv4first keeps the A record so the IPv4 publish hits.
      SYNC_BRIDGE_PG_URL: `postgresql://postgres@localhost:${PG_PORT}/postgres?sslmode=verify-full&sslrootcert=${caCrtAbs}`,
      SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS: "0",
      SYNC_BRIDGE_REGISTER_FILE: REGISTER,
      SYNC_BRIDGE_REGISTER_STATUS: "any",
      SYNC_BRIDGE_HMAC_KEY_FILE: hmacKeyFile,
    };

    note("sync-bridge.ts init");
    // sync-bridge.ts init
    run(process.execPath, [BRIDGE, "init", "--archive-meta", metaPath], { env: bridgeEnv, failCode: "INIT" });

    note("sync-bridge.ts run");
    // sync-bridge.ts run
    runProc = spawn(process.execPath, [BRIDGE, "run"], {
      env: bridgeEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let runErr = "";
    runProc.stderr.setEncoding("utf8");
    runProc.stderr.on("data", (chunk) => {
      if (runErr.length < 4000) runErr += chunk;
    });
    const runExit = new Promise((resolveExit) => {
      runProc.once("exit", (code, signal) => resolveExit({ code, signal }));
    });

    waitUntil("bridge-run", 30, 1000, () => runProc.exitCode === null && runProc.pid != null);

    note("status --wait-lag-zero --timeout");
    const status = run(
      process.execPath,
      [BRIDGE, "status", "--wait-lag-zero", "--timeout", String(args.timeout)],
      { env: bridgeEnv, allowFail: true },
    );
    const lagZero = status.status === 0;
    if (!lagZero) {
      process.stderr.write(`d4p-dress-rehearsal: status exited ${status.status}\n`);
      if (runProc.exitCode !== null) {
        process.stderr.write(`d4p-dress-rehearsal: run exited ${runProc.exitCode}\n`);
      }
    }

    process.stdout.write(
      `${JSON.stringify({
        ok: lagZero,
        lag_zero: lagZero,
        archive_key: key,
        oplog_entries: meta.oplog?.entries ?? 0,
        mongo: mongoName,
        postgres: pgName,
      })}\n`,
    );

    if (runProc.exitCode === null) runProc.kill("SIGTERM");
    await Promise.race([runExit, new Promise((r) => setTimeout(r, 5000))]);
    if (!lagZero) {
      process.exitCode = 1;
      return;
    }
    process.exitCode = 0;
  } finally {
    cleanup();
    if (!keep) rmWork(work);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    if (process.exitCode === undefined || process.exitCode === 0) process.exitCode = 1;
    if (!(error instanceof RehearsalFail)) {
      const line = `d4p-dress-rehearsal: unexpected ${error instanceof Error ? error.name : "non-Error"}`;
      process.stderr.write(`${line}\n`);
      process.stderr.write(`::error::${line}\n`);
    }
  });
}
