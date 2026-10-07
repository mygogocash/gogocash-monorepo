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
  accessSync,
  appendFileSync,
  chmodSync,
  constants as fsConstants,
  existsSync,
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
        process.stderr.write("d4p-dress-rehearsal: leftover work dir (postgres socket ownership)\n");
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

function archiveKeyUtc() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
  return `mongo/synthetic-${stamp}.archive.gz`;
}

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
  const entry = join(dir, "entrypoint.sh");
  writeFileSync(
    entry,
    `#!/bin/sh
set -eu
install -d -o postgres -g postgres -m 0700 /etc/d4p-tls
install -o postgres -g postgres -m 0644 /d4p-tls/server.crt /etc/d4p-tls/server.crt
install -o postgres -g postgres -m 0600 /d4p-tls/server.key /etc/d4p-tls/server.key
exec docker-entrypoint.sh "$@"
`,
  );
  chmodSync(entry, 0o700);
  return { caCrt, entry };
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
  const sockDir = join(work, "pgsock");
  const tlsDir = join(work, "tls");
  const loadOut = join(work, "load");
  const verifyOut = join(work, "verify");
  const seedPath = join(work, "seed.archive.gz");
  const dumpPath = join(work, "dump.archive.gz");
  const metaPath = join(work, "archive-meta.json");
  const psqlWrapper = join(work, "psql");
  const hmacKeyFile = writeHmacKey(work);
  mkdirSync(sockDir, { recursive: true });
  mkdirSync(tlsDir, { recursive: true });
  chmodSync(sockDir, 0o1777);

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
    const tls = writeTls(tlsDir);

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

    docker([
      "run", "-d", "--name", pgName,
      "--publish", `127.0.0.1:${PG_PORT}:5432`,
      "--volume", `${sockDir}:/var/run/postgresql`,
      "--volume", `${tlsDir}:/d4p-tls:ro`,
      "--env", "POSTGRES_HOST_AUTH_METHOD=trust",
      "--env", "POSTGRES_INITDB_ARGS=--locale-provider=builtin --locale=C.UTF-8 --encoding=UTF8 --auth-local=trust --auth-host=trust",
      "--entrypoint", "/d4p-tls/entrypoint.sh",
      PG_IMAGE,
      "postgres",
      "-c", "ssl=on",
      "-c", "ssl_cert_file=/etc/d4p-tls/server.crt",
      "-c", "ssl_key_file=/etc/d4p-tls/server.key",
      "-c", "unix_socket_directories=/var/run/postgresql",
      "-c", "unix_socket_permissions=0777",
    ]);
    started.push(pgName);
    waitUntil("postgres", 60, 2000, () => {
      const comm = docker(["exec", pgName, "cat", "/proc/1/comm"], { allowFail: true });
      const ready = docker(
        ["exec", "--user", "postgres", pgName, "pg_isready", "-q", "-h", "/var/run/postgresql"],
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
    // local all all trust comes from initdb --auth-local=trust, not a
    // rewrite of pg_hba.conf. POSTGRES_HOST_AUTH_METHOD=trust only appends
    // `host` lines; without --auth-local=trust, unix stays peer/scram and
    // etl_loader (LOGIN, no password) is refused. Preview/production stay
    // TCP verify-full with provider auth.
    const localTrust = docker(
      [
        "exec", "--user", "postgres", pgName,
        "psql", "-X", "-At", "-h", "/var/run/postgresql", "-U", "postgres", "-d", "postgres",
        "-c", "SELECT COUNT(*) FROM pg_hba_file_rules WHERE type = 'local' AND auth_method = 'trust';",
      ],
      { failCode: "SCHEMA" },
    );
    if (localTrust.stdout.trim() === "0") {
      fail("SCHEMA", "initdb local trust missing from pg_hba_file_rules");
    }
    const socketPath = join(sockDir, ".s.PGSQL.5432");
    if (!existsSync(socketPath)) fail("SCHEMA", "postgres unix socket missing on the bind mount");
    try {
      accessSync(socketPath, fsConstants.R_OK | fsConstants.W_OK);
    } catch {
      fail("SCHEMA", "postgres unix socket not writable from the runner");
    }

    writeFileSync(
      psqlWrapper,
      `#!/bin/sh
set -eu
exec docker exec -i --user postgres \\
  -e PGHOST=/var/run/postgresql \\
  -e PGUSER="$PGUSER" \\
  -e PGDATABASE="$PGDATABASE" \\
  ${pgName} psql "$@"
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
    // DDL uses the bind-mounted unix socket (ssl false). COPY uses the
    // same in-container unix socket as etl_loader / verify_ro (PGHOST=/var/run/postgresql).
    // unix_socket_permissions=0777 so the host runner can connect; initdb
    // --auth-local=trust so etl_loader is not peer/scram. Do not set
    // PGPORT: the socket is .s.PGSQL.5432. Preview/production stay TCP
    // verify-full with provider auth.
    const loaderEnv = {
      ...process.env,
      PGHOST: sockDir,
      PGDATABASE: "postgres",
    };
    delete loaderEnv.PGPORT;
    delete loaderEnv.PGHOSTADDR;
    delete loaderEnv.PGSERVICE;
    delete loaderEnv.PGSERVICEFILE;
    delete loaderEnv.PGSSLMODE;
    delete loaderEnv.PGSSLSERVERNAME;
    delete loaderEnv.PGSSLROOTCERT;
    const applySql = (file, user = "postgres") => {
      docker(
        [
          "exec", "-i", "--user", "postgres", pgName,
          "psql", "-X", "-v", "ON_ERROR_STOP=1", "-h", "/var/run/postgresql", "-U", user, "-d", "postgres",
        ],
        { input: readFileSync(file), failCode: "SCHEMA" },
      );
    };
    docker(
      [
        "exec", "-i", "--user", "postgres", pgName,
        "psql", "-X", "-v", "ON_ERROR_STOP=1", "-h", "/var/run/postgresql", "-U", "postgres", "-d", "postgres",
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
        "exec", "-i", "--user", "postgres", pgName,
        "psql", "-X", "-At", "-v", "ON_ERROR_STOP=1", "-h", "/var/run/postgresql",
        "-U", "postgres", "-d", "postgres",
        "-c",
        "SELECT has_schema_privilege('etl_loader', 'identity', 'CREATE') || ',' || has_database_privilege('etl_loader', current_database(), 'CREATE');",
      ],
      { failCode: "SCHEMA" },
    );
    if (windowAcl.stdout.trim() !== "t,t") {
      fail("SCHEMA", `etl_loader CREATE window expected t,t got ${windowAcl.stdout.trim()}`);
    }

    note("etl_loader session probe");
    const sessionProbe = docker(
      [
        "exec", "-i", "--user", "postgres", pgName,
        "psql", "-X", "-At", "-v", "ON_ERROR_STOP=1",
        "-h", "/var/run/postgresql", "-d", "postgres", "-U", "etl_loader",
        "-c",
        "CREATE TABLE identity.d4p_window_probe (id integer); DROP TABLE identity.d4p_window_probe; SELECT current_user;",
      ],
      { failCode: "SCHEMA" },
    );
    if (sessionProbe.stdout.trim() !== "etl_loader") {
      fail("SCHEMA", `etl_loader session expected etl_loader got ${sessionProbe.stdout.trim()}`);
    }

    note("host unix etl_loader probe");
    const pgRequireFrom = join(REPO, "apps/migration-loader/package.json");
    run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { createRequire } from "node:module";
const pg = createRequire(${JSON.stringify(pgRequireFrom)})("pg");
const client = new pg.Client({
  host: process.env.PGHOST,
  user: process.env.PGUSER,
  database: process.env.PGDATABASE,
  ssl: false,
});
try {
  await client.connect();
  const row = (await client.query("SELECT current_user AS u")).rows[0];
  if (row.u !== "etl_loader") process.exit(2);
  await client.query("CREATE TABLE identity.d4p_host_probe (id integer)");
  await client.query("DROP TABLE identity.d4p_host_probe");
  await client.end();
} catch (error) {
  const code = error && error.code ? String(error.code) : "connect";
  console.error("d4p-dress-rehearsal: HOST_SOCKET " + code);
  process.exit(1);
}
`,
      ],
      { env: { ...loaderEnv, PGUSER: "etl_loader" }, failCode: "HOST_SOCKET" },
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

    const caCrtAbs = resolve(tls.caCrt);
    const bridgeEnv = {
      ...process.env,
      SYNC_BRIDGE_MONGO_URI: `mongodb://127.0.0.1:${MONGO_PORT}/${DB}?replicaSet=rs0`,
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
