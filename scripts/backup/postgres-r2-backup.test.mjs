import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  createEncryptedPgDump,
  DEFAULT_OFFLINE_TABLE_FLOORS,
  runOfflinePostgresRestoreDrill,
  runPostgresRestoreDrill,
  verifyBackupFreshness,
} from "./postgres-restore-drill.mjs";

const PG_BIN =
  process.env.POSTGRES_TEST_BIN ||
  path.join(os.homedir(), ".cache", "gogocash-pg19", "pgsql", "bin");

function hasPg19Binaries() {
  return (
    existsSync(path.join(PG_BIN, "initdb")) &&
    existsSync(path.join(PG_BIN, "pg_ctl")) &&
    existsSync(path.join(PG_BIN, "pg_dump")) &&
    existsSync(path.join(PG_BIN, "pg_restore")) &&
    existsSync(path.join(PG_BIN, "psql"))
  );
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close((err) => {
        if (err) reject(err);
        else resolve(addr.port);
      });
    });
  });
}

async function startTempPgServer(prefix) {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), prefix));
  chmodSync(rootDir, 0o700);
  const dataDir = path.join(rootDir, "data");
  const sockDir = path.join(rootDir, "sock");
  const logFile = path.join(rootDir, "postgres.log");
  execFileSync(
    path.join(PG_BIN, "initdb"),
    [
      "-D",
      dataDir,
      "-U",
      "postgres",
      "--auth=trust",
      "--encoding=UTF8",
      "--locale=C",
    ],
    { stdio: "pipe" },
  );
  const port = await getFreePort();
  execFileSync("mkdir", ["-p", sockDir]);
  execFileSync(
    path.join(PG_BIN, "pg_ctl"),
    [
      "-D",
      dataDir,
      "-l",
      logFile,
      "-o",
      `-k ${sockDir} -p ${port} -h 127.0.0.1`,
      "start",
    ],
    { stdio: "pipe" },
  );
  const dbUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
  return {
    dbUrl,
    stop: () => {
      try {
        execFileSync(
          path.join(PG_BIN, "pg_ctl"),
          ["-D", dataDir, "-m", "immediate", "stop"],
          { stdio: "pipe" },
        );
      } catch {
        // ignore if already stopped
      }
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

test("verifyBackupFreshness fails loudly with MISSING_BACKUP when dump or sidecars are missing", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pg-r2-missing-"));
  try {
    assert.throws(
      () =>
        verifyBackupFreshness({
          encPath: path.join(dir, "missing.dump.enc"),
          sha256Path: path.join(dir, "missing.dump.enc.sha256"),
          metaPath: path.join(dir, "missing.dump.enc.meta.json"),
          maxAgeHours: 26,
        }),
      (err) => err?.code === "MISSING_BACKUP",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("verifyBackupFreshness fails loudly with STALE_BACKUP when dump exceeds maxAgeHours", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pg-r2-stale-"));
  try {
    const encPath = path.join(dir, "test.dump.enc");
    const sha256Path = path.join(dir, "test.dump.enc.sha256");
    const metaPath = path.join(dir, "test.dump.enc.meta.json");
    const payload = Buffer.from("encrypted-bytes");
    writeFileSync(encPath, payload);
    const sha = crypto.createHash("sha256").update(payload).digest("hex");
    writeFileSync(sha256Path, `${sha}  test.dump.enc\n`);
    writeFileSync(
      metaPath,
      JSON.stringify({
        createdAt: "2026-12-06T00:00:00.000Z",
        sha256: sha,
      }),
    );
    assert.throws(
      () =>
        verifyBackupFreshness({
          encPath,
          sha256Path,
          metaPath,
          maxAgeHours: 26,
          now: new Date("2026-12-08T06:00:00.000Z"),
        }),
      (err) => err?.code === "STALE_BACKUP",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "local PG 19 full round-trip: encrypted dump hides sentinel, tampered ciphertext fails DECRYPT_FAILED, and restore drill passes exact parity",
  { skip: !hasPg19Binaries() },
  async () => {
    const source = await startTempPgServer("pg-r2-src-");
    const backupDir = mkdtempSync(path.join(os.tmpdir(), "pg-r2-out-"));
    try {
      const sentinel = "SENTINEL_SECRET_MEMBER_ROW_991827";
      execFileSync(
        path.join(PG_BIN, "psql"),
        [
          source.dbUrl,
          "-v",
          "ON_ERROR_STOP=1",
          "-c",
          `CREATE TABLE backup_drill_ledger (
             id text COLLATE "C" PRIMARY KEY,
             amount text NOT NULL,
             note text NOT NULL
           );
           INSERT INTO backup_drill_ledger (id, amount, note) VALUES
             ('65f000000000000000000001', '125.50', '${sentinel}'),
             ('65f000000000000000000002', '999.00', 'second-row');`,
        ],
        { stdio: "pipe" },
      );

      const keyHex = crypto.randomBytes(32).toString("hex");
      const now = new Date("2026-12-08T08:00:00.000Z");
      const dump = await createEncryptedPgDump({
        pgUrl: source.dbUrl,
        outputDir: backupDir,
        backupName: "drill-test",
        encryptionKey: keyHex,
        pgBinDir: PG_BIN,
        now,
      });

      const cipherBytes = readFileSync(dump.encPath);
      assert.equal(
        cipherBytes.includes(Buffer.from(sentinel, "utf8")),
        false,
        "ciphertext must not contain plaintext sentinel",
      );

      const receipt = await runPostgresRestoreDrill({
        sourcePgUrl: source.dbUrl,
        encPath: dump.encPath,
        sha256Path: dump.sha256Path,
        metaPath: dump.metaPath,
        encryptionKey: keyHex,
        pgBinDir: PG_BIN,
        maxAgeHours: 26,
        now,
        tables: ["backup_drill_ledger"],
      });
      assert.equal(receipt.status, "PASS");
      assert.equal(receipt.tablesVerified, 1);
      assert.equal(receipt.rowsVerified, 2);
      assert.equal(receipt.date, "2026-12-08");

      // Tamper ciphertext and update sha256 to prove GCM authentication fails with DECRYPT_FAILED
      const tampered = Buffer.from(cipherBytes);
      tampered[tampered.length - 1] ^= 0xff;
      writeFileSync(dump.encPath, tampered);
      const tamperedSha = crypto
        .createHash("sha256")
        .update(tampered)
        .digest("hex");
      writeFileSync(dump.sha256Path, `${tamperedSha}  drill-test.dump.enc\n`);

      await assert.rejects(
        () =>
          runPostgresRestoreDrill({
            sourcePgUrl: source.dbUrl,
            encPath: dump.encPath,
            sha256Path: dump.sha256Path,
            metaPath: dump.metaPath,
            encryptionKey: keyHex,
            pgBinDir: PG_BIN,
            maxAgeHours: 26,
            now,
            tables: ["backup_drill_ledger"],
          }),
        (err) => err?.code === "DECRYPT_FAILED",
      );
    } finally {
      source.stop();
      rmSync(backupDir, { recursive: true, force: true });
    }
  },
);

test("CLI --drill-offline without --enc-path fails loudly with MISSING_BACKUP", () => {
  const res = spawnSync(
    process.execPath,
    ["scripts/backup/postgres-restore-drill.mjs", "--drill-offline"],
    { encoding: "utf8" },
  );
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /MISSING_BACKUP/);
});

test("CLI --drill-offline rejects invalid --max-age-hours (NaN / negative) loudly with INVALID_MAX_AGE", () => {
  for (const bad of ["oops", "-1", "Infinity"]) {
    const res = spawnSync(
      process.execPath,
      [
        "scripts/backup/postgres-restore-drill.mjs",
        "--drill-offline",
        "--enc-path=/tmp/nonexistent.dump.enc",
        `--max-age-hours=${bad}`,
      ],
      { encoding: "utf8" },
    );
    assert.notEqual(res.status, 0, `expected failure for --max-age-hours=${bad}`);
    assert.match(res.stderr, /INVALID_MAX_AGE/);
  }
});

test("DEFAULT_OFFLINE_TABLE_FLOORS pins core production Neon tables", () => {
  for (const table of [
    "schema_migrations",
    "users",
    "conversions",
    "user_mycashbacks",
    "points",
    "offers",
    "withdraws",
  ]) {
    assert.ok(
      Number.isInteger(DEFAULT_OFFLINE_TABLE_FLOORS[table]) &&
        DEFAULT_OFFLINE_TABLE_FLOORS[table] > 0,
      `missing positive floor for ${table}`,
    );
  }
});

test(
  "local PG 19 offline restore drill verifies table floors without touching source DB, and fails closed on MISSING_TABLE / BELOW_FLOOR",
  { skip: !hasPg19Binaries() },
  async () => {
    const source = await startTempPgServer("pg-r2-off-src-");
    const backupDir = mkdtempSync(path.join(os.tmpdir(), "pg-r2-off-out-"));
    try {
      execFileSync(
        path.join(PG_BIN, "psql"),
        [
          source.dbUrl,
          "-v",
          "ON_ERROR_STOP=1",
          "-c",
          `CREATE TABLE schema_migrations (name text PRIMARY KEY, sha256 text NOT NULL);
           CREATE TABLE users (id text PRIMARY KEY);
           INSERT INTO schema_migrations VALUES ('0001_init.sql', 'abc'), ('0002_users.sql', 'def');
           INSERT INTO users VALUES ('u1'), ('u2'), ('u3');`,
        ],
        { stdio: "pipe" },
      );

      const keyHex = crypto.randomBytes(32).toString("hex");
      const now = new Date("2026-12-09T08:00:00.000Z");
      const dump = await createEncryptedPgDump({
        pgUrl: source.dbUrl,
        outputDir: backupDir,
        backupName: "offline-drill-test",
        encryptionKey: keyHex,
        pgBinDir: PG_BIN,
        now,
      });

      // Stop source DB BEFORE running offline drill to prove zero live-DB dependency.
      source.stop();

      const receipt = await runOfflinePostgresRestoreDrill({
        encPath: dump.encPath,
        sha256Path: dump.sha256Path,
        metaPath: dump.metaPath,
        encryptionKey: keyHex,
        pgBinDir: PG_BIN,
        maxAgeHours: 36,
        now,
        tableFloors: { schema_migrations: 2, users: 3 },
      });
      assert.equal(receipt.status, "PASS");
      assert.equal(receipt.tablesVerified, 2);
      assert.equal(receipt.rowsVerified, 5);
      assert.deepEqual(receipt.tableCounts, { schema_migrations: 2, users: 3 });

      await assert.rejects(
        () =>
          runOfflinePostgresRestoreDrill({
            encPath: dump.encPath,
            sha256Path: dump.sha256Path,
            metaPath: dump.metaPath,
            encryptionKey: keyHex,
            pgBinDir: PG_BIN,
            maxAgeHours: 36,
            now,
            tableFloors: { users: 10 },
          }),
        (err) => err?.code === "BELOW_FLOOR",
      );

      await assert.rejects(
        () =>
          runOfflinePostgresRestoreDrill({
            encPath: dump.encPath,
            sha256Path: dump.sha256Path,
            metaPath: dump.metaPath,
            encryptionKey: keyHex,
            pgBinDir: PG_BIN,
            maxAgeHours: 36,
            now,
            tableFloors: { offers: 1 },
          }),
        (err) => err?.code === "MISSING_TABLE",
      );
    } finally {
      source.stop();
      rmSync(backupDir, { recursive: true, force: true });
    }
  },
);

test("CLI --verify-freshness without --enc-path fails loudly with MISSING_BACKUP", () => {
  const res = spawnSync(
    process.execPath,
    ["scripts/backup/postgres-restore-drill.mjs", "--verify-freshness"],
    { encoding: "utf8" },
  );
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /MISSING_BACKUP/);
});

test(
  "failing Postgres connection never leaks URI credentials or passwords to stderr or error messages",
  { skip: !hasPg19Binaries() },
  async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "pg-r2-redact-"));
    const secretPw = "SUPER_SECRET_PASSWORD_999";
    try {
      const badUri = `postgresql://drilluser:${secretPw}@127.0.0.1:1/nonexistent`;
      const keyHex = crypto.randomBytes(32).toString("hex");
      await assert.rejects(
        () =>
          createEncryptedPgDump({
            pgUrl: badUri,
            outputDir: dir,
            backupName: "bad-conn",
            encryptionKey: keyHex,
            pgBinDir: PG_BIN,
          }),
        (err) => {
          assert.equal(String(err?.message ?? "").includes(secretPw), false);
          return true;
        },
      );

      const cliRes = spawnSync(
        process.execPath,
        [
          "scripts/backup/postgres-restore-drill.mjs",
          "--create-dump",
          `--output-dir=${dir}`,
          "--backup-name=bad-cli",
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            POSTGRES_TEST_BIN: PG_BIN,
            POSTGRES_BACKUP_URI: badUri,
            POSTGRES_BACKUP_KEY: keyHex,
          },
        },
      );
      assert.notEqual(cliRes.status, 0);
      assert.equal(cliRes.stderr.includes(secretPw), false);
      assert.equal(cliRes.stdout.includes(secretPw), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

function parseActiveDockerfileInstructions(source) {
  const instructions = [];
  let current = "";
  for (const rawLine of source.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!current && (!trimmed || trimmed.startsWith("#"))) {
      continue;
    }
    if (trimmed.startsWith("#") && current) {
      continue;
    }
    if (trimmed.endsWith("\\")) {
      current += `${trimmed.slice(0, -1).trim()} `;
      continue;
    }
    current += trimmed;
    if (current.trim()) {
      instructions.push(current.trim().replace(/\s+/g, " "));
    }
    current = "";
  }
  if (current.trim()) {
    instructions.push(current.trim().replace(/\s+/g, " "));
  }
  return instructions;
}

function hasDynamicPg19RepoInstall(instructions) {
  return instructions.some((line) => {
    if (
      !line.startsWith("RUN ") ||
      !line.includes("postgresql-client-19") ||
      line.includes("bookworm-pgdg")
    ) {
      return false;
    }
    const pgdgIndex = line.indexOf("${VERSION_CODENAME}-pgdg");
    if (pgdgIndex === -1) return false;
    const sourceMatch =
      /(?:^|[;&|]\s*)(?:\.|source)\s+\/etc\/os-release\b/.exec(line);
    return sourceMatch !== null && sourceMatch.index < pgdgIndex;
  });
}

test("hasDynamicPg19RepoInstall requires actually sourcing /etc/os-release before VERSION_CODENAME-pgdg", () => {
  const valid =
    'RUN set -eux; . /etc/os-release; echo "${VERSION_CODENAME}-pgdg"; apt-get install -y postgresql-client-19';
  assert.equal(hasDynamicPg19RepoInstall([valid]), true);

  const catInsteadOfSource = valid.replace(
    ". /etc/os-release",
    "cat /etc/os-release",
  );
  assert.equal(hasDynamicPg19RepoInstall([catInsteadOfSource]), false);

  const sourceAfterPgdg =
    'RUN set -eux; echo "${VERSION_CODENAME}-pgdg"; . /etc/os-release; apt-get install -y postgresql-client-19';
  assert.equal(hasDynamicPg19RepoInstall([sourceAfterPgdg]), false);
});

test("Dockerfile.postgres and railway.postgres.json keep R2 checksum pin, PG19 client, co-located drill script, non-root user, and restricted context", () => {
  const dockerfile = readFileSync("scripts/backup/Dockerfile.postgres", "utf8");
  const instructions = parseActiveDockerfileInstructions(dockerfile);
  assert.ok(
    instructions.some((line) => line === "ARG AWSCLI_VERSION=2.22.35"),
    "active ARG AWSCLI_VERSION=2.22.35 must be present",
  );
  assert.ok(
    hasDynamicPg19RepoInstall(instructions),
    "active RUN installing postgresql-client-19 must source /etc/os-release before VERSION_CODENAME-pgdg instead of hardcoding bookworm-pgdg",
  );
  assert.ok(
    instructions.some(
      (line) => line === "ENV POSTGRES_TEST_BIN=/usr/lib/postgresql/19/bin",
    ),
    "active ENV POSTGRES_TEST_BIN=/usr/lib/postgresql/19/bin must be present",
  );
  assert.ok(
    instructions.some(
      (line) =>
        line ===
        "COPY scripts/backup/postgres-r2-backup.sh /usr/local/bin/postgres-r2-backup",
    ),
    "active COPY for postgres-r2-backup.sh must be present",
  );
  assert.ok(
    instructions.some(
      (line) =>
        line ===
        "COPY scripts/backup/postgres-restore-drill.mjs /usr/local/bin/postgres-restore-drill.mjs",
    ),
    "active COPY for postgres-restore-drill.mjs must be present",
  );
  const userInstructions = instructions.filter((line) =>
    line.startsWith("USER "),
  );
  assert.equal(
    userInstructions.at(-1),
    "USER pgbackup",
    "final active USER instruction must drop privileges to pgbackup",
  );
  assert.equal(
    instructions.at(-1),
    'CMD ["/usr/local/bin/postgres-r2-backup", "--dump"]',
    "final instruction must invoke postgres-r2-backup --dump",
  );

  const dockerignore = readFileSync(
    "scripts/backup/Dockerfile.postgres.dockerignore",
    "utf8",
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  assert.equal(dockerignore[0], "**");
  assert.ok(dockerignore.includes("!scripts/backup/postgres-r2-backup.sh"));
  assert.ok(
    dockerignore.includes("!scripts/backup/postgres-restore-drill.mjs"),
  );

  const railwayCfg = JSON.parse(
    readFileSync("scripts/backup/railway.postgres.json", "utf8"),
  );
  assert.equal(
    railwayCfg.build?.dockerfilePath,
    "scripts/backup/Dockerfile.postgres",
  );
  assert.equal(
    railwayCfg.deploy?.startCommand,
    "/usr/local/bin/postgres-r2-backup --dump",
  );
  assert.equal(railwayCfg.deploy?.restartPolicyType, "NEVER");
  assert.equal(railwayCfg.deploy?.cronSchedule, "0 17 * * *");
});
