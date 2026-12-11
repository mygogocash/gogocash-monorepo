#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);

const MAGIC_HEADER = Buffer.from("GOGOCASH_PG_ENC_V1", "ascii"); // 18 bytes
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SAFE_SQL_IDENT = /^[a-z][a-z0-9_]{1,40}$/;

const DEFAULT_PG_BIN =
  process.env.POSTGRES_TEST_BIN ||
  path.join(os.homedir(), ".cache", "gogocash-pg19", "pgsql", "bin");

function codedError(code, message) {
  const err = new Error(`${code}: ${redactUriSecrets(message)}`);
  err.code = code;
  return err;
}

function redactUriSecrets(text) {
  return String(text).replace(
    /postgres(?:ql)?:\/\/[^\s'"`]+/gi,
    "postgresql://[REDACTED]",
  );
}

function libpqEnv(dbUrl) {
  let parsed;
  try {
    parsed = new URL(dbUrl);
  } catch {
    throw codedError("INVALID_PG_URL", "Invalid Postgres connection URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw codedError(
      "INVALID_PG_URL",
      "Postgres URL must use postgres:// or postgresql://",
    );
  }
  const env = { ...process.env };
  for (const key of [
    "PGHOST",
    "PGPORT",
    "PGUSER",
    "PGPASSWORD",
    "PGDATABASE",
    "PGSSLMODE",
    "PGCHANNELBINDING",
  ]) {
    delete env[key];
  }
  if (parsed.hostname) env.PGHOST = decodeURIComponent(parsed.hostname);
  if (parsed.port) env.PGPORT = parsed.port;
  if (parsed.username) env.PGUSER = decodeURIComponent(parsed.username);
  if (parsed.password) env.PGPASSWORD = decodeURIComponent(parsed.password);
  const dbName = parsed.pathname.replace(/^\/+/, "");
  if (dbName) env.PGDATABASE = decodeURIComponent(dbName);
  const sslMode = parsed.searchParams.get("sslmode");
  if (sslMode) env.PGSSLMODE = sslMode;
  const channelBinding = parsed.searchParams.get("channel_binding");
  if (channelBinding) env.PGCHANNELBINDING = channelBinding;
  return env;
}

function execPgBin(pgBinDir, binName, args, dbUrl) {
  try {
    return execFileSync(path.join(pgBinDir, binName), args, {
      encoding: "utf8",
      env: dbUrl ? libpqEnv(dbUrl) : process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(redactUriSecrets(rawMsg));
  }
}

function parseEncryptionKey(rawKey) {
  if (Buffer.isBuffer(rawKey)) {
    if (rawKey.length !== 32) {
      throw codedError("INVALID_KEY", "Encryption key must be 32 bytes");
    }
    return rawKey;
  }
  if (typeof rawKey !== "string" || !rawKey.trim()) {
    throw codedError("INVALID_KEY", "Encryption key is required");
  }
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const b64 = Buffer.from(trimmed, "base64");
  if (b64.length === 32) {
    return b64;
  }
  throw codedError(
    "INVALID_KEY",
    "Encryption key must be 32 bytes (64 hex chars or 44-char base64)",
  );
}

function assertValidTableIdent(name) {
  if (typeof name !== "string" || !SAFE_SQL_IDENT.test(name)) {
    throw codedError(
      "INVALID_IDENTIFIER",
      `Invalid SQL identifier: ${String(name)}`,
    );
  }
  return name;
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

function readPgVersion(pgBinDir) {
  const out = execFileSync(path.join(pgBinDir, "pg_dump"), ["--version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return out.trim();
}

function encryptDumpFile({ plainPath, encPath, encryptionKey, backupName }) {
  const key = parseEncryptionKey(encryptionKey);
  const plaintext = readFileSync(plainPath);
  const iv = crypto.randomBytes(IV_BYTES);
  const aad = Buffer.concat([
    MAGIC_HEADER,
    Buffer.from(`:${backupName || path.basename(encPath)}`, "utf8"),
  ]);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const output = Buffer.concat([MAGIC_HEADER, iv, tag, ciphertext]);
  writeFileSync(encPath, output, { mode: 0o600 });
  const sha256 = crypto.createHash("sha256").update(output).digest("hex");
  return { sha256, plainBytes: plaintext.length, cipherBytes: output.length };
}

function decryptDumpFile({ encPath, plainPath, encryptionKey, backupName }) {
  const key = parseEncryptionKey(encryptionKey);
  const raw = readFileSync(encPath);
  const minLen = MAGIC_HEADER.length + IV_BYTES + TAG_BYTES + 1;
  if (
    raw.length < minLen ||
    !raw.subarray(0, MAGIC_HEADER.length).equals(MAGIC_HEADER)
  ) {
    throw codedError("DECRYPT_FAILED", "Invalid encrypted dump header");
  }
  const ivStart = MAGIC_HEADER.length;
  const tagStart = ivStart + IV_BYTES;
  const ctStart = tagStart + TAG_BYTES;
  const iv = raw.subarray(ivStart, tagStart);
  const tag = raw.subarray(tagStart, ctStart);
  const ciphertext = raw.subarray(ctStart);
  const aad = Buffer.concat([
    MAGIC_HEADER,
    Buffer.from(`:${backupName || path.basename(encPath)}`, "utf8"),
  ]);
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    writeFileSync(plainPath, plaintext, { mode: 0o600 });
  } catch {
    throw codedError("DECRYPT_FAILED", "AES-256-GCM authentication failed");
  }
}

export async function createEncryptedPgDump({
  pgUrl,
  outputDir,
  backupName,
  encryptionKey,
  pgBinDir = DEFAULT_PG_BIN,
  now = new Date(),
}) {
  if (typeof pgUrl !== "string" || !pgUrl.trim()) {
    throw codedError("MISSING_PG_URL", "Source Postgres URL is required");
  }
  mkdirSync(outputDir, { recursive: true, mode: 0o700 });
  const workDir = mkdtempSync(path.join(os.tmpdir(), "pg-dump-work-"));
  chmodSync(workDir, 0o700);
  const plainPath = path.join(workDir, `${backupName}.dump`);
  const encFileName = `${backupName}.dump.enc`;
  const encPath = path.join(outputDir, encFileName);
  const sha256Path = path.join(outputDir, `${encFileName}.sha256`);
  const metaPath = path.join(outputDir, `${encFileName}.meta.json`);

  try {
    execPgBin(
      pgBinDir,
      "pg_dump",
      ["--format=custom", "--no-owner", "--no-acl", `--file=${plainPath}`],
      pgUrl,
    );

    const { sha256, plainBytes, cipherBytes } = encryptDumpFile({
      plainPath,
      encPath,
      encryptionKey,
      backupName: encFileName,
    });
    const pgVersion = readPgVersion(pgBinDir);
    const createdAt = now.toISOString();
    writeFileSync(sha256Path, `${sha256}  ${encFileName}\n`, { mode: 0o600 });
    writeFileSync(
      metaPath,
      `${JSON.stringify(
        {
          version: 1,
          format: "pg_dump-custom-aes-256-gcm",
          createdAt,
          pgVersion,
          backupName: encFileName,
          sha256,
          plainBytes,
          cipherBytes,
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
    return { encPath, sha256Path, metaPath, sha256, createdAt, pgVersion };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export function verifyBackupFreshness({
  encPath,
  sha256Path,
  metaPath,
  maxAgeHours = 26,
  now = new Date(),
}) {
  if (
    typeof maxAgeHours !== "number" ||
    !Number.isFinite(maxAgeHours) ||
    maxAgeHours < 0
  ) {
    throw codedError(
      "INVALID_MAX_AGE",
      "maxAgeHours must be a finite non-negative number",
    );
  }
  if (
    !existsSync(encPath) ||
    !existsSync(sha256Path) ||
    !existsSync(metaPath)
  ) {
    throw codedError(
      "MISSING_BACKUP",
      "Encrypted dump or required .sha256 / .meta.json sidecar is missing",
    );
  }
  let meta;
  try {
    meta = JSON.parse(readFileSync(metaPath, "utf8"));
  } catch {
    throw codedError("STALE_BACKUP", "Invalid backup metadata JSON");
  }
  const createdMs = Date.parse(meta?.createdAt);
  if (!Number.isFinite(createdMs)) {
    throw codedError(
      "STALE_BACKUP",
      "Backup metadata is missing valid createdAt",
    );
  }
  const ageHours = (now.getTime() - createdMs) / 3_600_000;
  if (ageHours > maxAgeHours || ageHours < -1) {
    throw codedError(
      "STALE_BACKUP",
      `Backup age ${ageHours.toFixed(2)}h exceeds maxAgeHours=${maxAgeHours}`,
    );
  }
  const shaLine = readFileSync(sha256Path, "utf8").trim();
  const expectedSha = shaLine.split(/\s+/)[0]?.toLowerCase() ?? "";
  const actualSha = crypto
    .createHash("sha256")
    .update(readFileSync(encPath))
    .digest("hex");
  if (!expectedSha || expectedSha !== actualSha) {
    throw codedError(
      "CHECKSUM_MISMATCH",
      "Encrypted dump SHA-256 does not match .sha256 sidecar",
    );
  }
  return {
    ok: true,
    ageHours,
    sha256: actualSha,
    createdAt: meta.createdAt,
  };
}

function runPsqlQuery(pgBinDir, dbUrl, sql) {
  return execPgBin(
    pgBinDir,
    "psql",
    ["-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1", "-c", sql],
    dbUrl,
  );
}

function listPublicTables(pgBinDir, dbUrl) {
  const out = runPsqlQuery(
    pgBinDir,
    dbUrl,
    `SELECT tablename
     FROM pg_tables
     WHERE schemaname = 'public'
     ORDER BY tablename COLLATE "C" ASC`,
  );
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((name) => assertValidTableIdent(name));
}

function checksumTable(pgBinDir, dbUrl, tableName) {
  const safe = assertValidTableIdent(tableName);
  const countOut = runPsqlQuery(
    pgBinDir,
    dbUrl,
    `SELECT count(*)::text FROM public."${safe}"`,
  );
  const rowCount = Number(countOut.trim() || "0");
  const rowsOut = runPsqlQuery(
    pgBinDir,
    dbUrl,
    `SELECT row_to_json(t)::text
     FROM public."${safe}" AS t
     ORDER BY row_to_json(t)::text COLLATE "C"`,
  );
  const hash = crypto.createHash("sha256");
  for (const line of rowsOut.split("\n")) {
    if (!line) continue;
    hash.update(line);
    hash.update("\n");
  }
  return { rowCount, sha256: hash.digest("hex") };
}

export async function runPostgresRestoreDrill({
  sourcePgUrl,
  encPath,
  sha256Path,
  metaPath,
  encryptionKey,
  pgBinDir = DEFAULT_PG_BIN,
  maxAgeHours = 26,
  now = new Date(),
  tables,
}) {
  verifyBackupFreshness({ encPath, sha256Path, metaPath, maxAgeHours, now });

  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  const workDir = mkdtempSync(path.join(os.tmpdir(), "pg-restore-drill-"));
  chmodSync(workDir, 0o700);
  const plainDumpPath = path.join(workDir, "restored.dump");
  const dataDir = path.join(workDir, "pgdata");
  const sockDir = path.join(workDir, "pgsock");
  const logFile = path.join(workDir, "postgres.log");
  let pgStarted = false;

  try {
    decryptDumpFile({
      encPath,
      plainPath: plainDumpPath,
      encryptionKey,
      backupName: meta.backupName || path.basename(encPath),
    });

    execFileSync(
      path.join(pgBinDir, "initdb"),
      [
        "-D",
        dataDir,
        "-U",
        "postgres",
        "--auth=trust",
        "--encoding=UTF8",
        "--locale=C",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    mkdirSync(sockDir, { mode: 0o700 });
    const port = await getFreePort();
    execFileSync(
      path.join(pgBinDir, "pg_ctl"),
      [
        "-D",
        dataDir,
        "-l",
        logFile,
        "-o",
        `-k ${sockDir} -p ${port} -h 127.0.0.1`,
        "start",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    pgStarted = true;

    const targetUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
    execPgBin(
      pgBinDir,
      "pg_restore",
      [
        "--no-owner",
        "--no-acl",
        "--exit-on-error",
        "-d",
        "postgres",
        plainDumpPath,
      ],
      targetUrl,
    );

    const targetTables =
      Array.isArray(tables) && tables.length > 0
        ? tables.map(assertValidTableIdent)
        : listPublicTables(pgBinDir, sourcePgUrl);
    let totalRows = 0;
    for (const table of targetTables) {
      const srcSum = checksumTable(pgBinDir, sourcePgUrl, table);
      const dstSum = checksumTable(pgBinDir, targetUrl, table);
      if (
        srcSum.rowCount !== dstSum.rowCount ||
        srcSum.sha256 !== dstSum.sha256
      ) {
        throw codedError(
          "PARITY_MISMATCH",
          `Restored table ${table} diverged from source (srcRows=${srcSum.rowCount}, dstRows=${dstSum.rowCount})`,
        );
      }
      totalRows += dstSum.rowCount;
    }
    return {
      date: now.toISOString().slice(0, 10),
      timestamp: now.toISOString(),
      pgVersion: meta.pgVersion || readPgVersion(pgBinDir),
      tablesVerified: targetTables.length,
      rowsVerified: totalRows,
      status: "PASS",
    };
  } finally {
    if (pgStarted) {
      try {
        execFileSync(
          path.join(pgBinDir, "pg_ctl"),
          ["-D", dataDir, "-m", "immediate", "stop"],
          { stdio: ["ignore", "pipe", "pipe"] },
        );
      } catch {
        // ignore stop failure during cleanup
      }
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}

export const DEFAULT_OFFLINE_TABLE_FLOORS = Object.freeze({
  schema_migrations: 60,
  users: 500,
  conversions: 10000,
  user_mycashbacks: 1000000,
  points: 10000,
  offers: 100,
  withdraws: 50,
});

function countTableRows(pgBinDir, dbUrl, tableName) {
  const safe = assertValidTableIdent(tableName);
  const countOut = runPsqlQuery(
    pgBinDir,
    dbUrl,
    `SELECT count(*)::text FROM public."${safe}"`,
  );
  return Number(countOut.trim() || "0");
}

function parseTableFloors(raw) {
  if (!raw) return DEFAULT_OFFLINE_TABLE_FLOORS;
  let parsed;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    throw codedError("INVALID_FLOORS", "Table floors must be valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw codedError(
      "INVALID_FLOORS",
      "Table floors must be a JSON object mapping table names to non-negative integers",
    );
  }
  const entries = Object.entries(parsed);
  if (entries.length === 0) {
    throw codedError("INVALID_FLOORS", "Table floors must specify at least one table");
  }
  const normalized = {};
  for (const [table, floor] of entries) {
    const safe = assertValidTableIdent(table);
    if (typeof floor !== "number" || !Number.isInteger(floor) || floor < 0) {
      throw codedError(
        "INVALID_FLOORS",
        `Floor for table ${safe} must be a non-negative integer`,
      );
    }
    normalized[safe] = floor;
  }
  return normalized;
}

export async function runOfflinePostgresRestoreDrill({
  encPath,
  sha256Path,
  metaPath,
  encryptionKey,
  pgBinDir = DEFAULT_PG_BIN,
  maxAgeHours = 36,
  now = new Date(),
  tableFloors = DEFAULT_OFFLINE_TABLE_FLOORS,
}) {
  verifyBackupFreshness({ encPath, sha256Path, metaPath, maxAgeHours, now });
  const floors = parseTableFloors(tableFloors);

  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  const workDir = mkdtempSync(path.join(os.tmpdir(), "pg-offline-drill-"));
  chmodSync(workDir, 0o700);
  const plainDumpPath = path.join(workDir, "restored.dump");
  const dataDir = path.join(workDir, "pgdata");
  const sockDir = path.join(workDir, "pgsock");
  const logFile = path.join(workDir, "postgres.log");
  let pgStarted = false;

  try {
    decryptDumpFile({
      encPath,
      plainPath: plainDumpPath,
      encryptionKey,
      backupName: meta.backupName || path.basename(encPath),
    });

    execFileSync(
      path.join(pgBinDir, "initdb"),
      [
        "-D",
        dataDir,
        "-U",
        "postgres",
        "--auth=trust",
        "--encoding=UTF8",
        "--locale=C",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    mkdirSync(sockDir, { mode: 0o700 });
    const port = await getFreePort();
    execFileSync(
      path.join(pgBinDir, "pg_ctl"),
      [
        "-D",
        dataDir,
        "-l",
        logFile,
        "-o",
        `-k ${sockDir} -p ${port} -h 127.0.0.1`,
        "start",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    pgStarted = true;

    const targetUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
    execPgBin(
      pgBinDir,
      "pg_restore",
      [
        "--no-owner",
        "--no-acl",
        "--exit-on-error",
        "-d",
        "postgres",
        plainDumpPath,
      ],
      targetUrl,
    );

    const restoredTables = new Set(listPublicTables(pgBinDir, targetUrl));
    const tableCounts = {};
    let totalRows = 0;
    for (const [table, floor] of Object.entries(floors)) {
      if (!restoredTables.has(table)) {
        throw codedError(
          "MISSING_TABLE",
          `Required table ${table} missing from restored Postgres backup`,
        );
      }
      const count = countTableRows(pgBinDir, targetUrl, table);
      if (count < floor) {
        throw codedError(
          "BELOW_FLOOR",
          `Restored table ${table} has ${count} rows, below required floor ${floor}`,
        );
      }
      tableCounts[table] = count;
      totalRows += count;
    }

    return {
      date: now.toISOString().slice(0, 10),
      timestamp: now.toISOString(),
      pgVersion: meta.pgVersion || readPgVersion(pgBinDir),
      tablesRestored: restoredTables.size,
      tablesVerified: Object.keys(floors).length,
      rowsVerified: totalRows,
      tableCounts,
      status: "PASS",
    };
  } finally {
    if (pgStarted) {
      try {
        execFileSync(
          path.join(pgBinDir, "pg_ctl"),
          ["-D", dataDir, "-m", "immediate", "stop"],
          { stdio: ["ignore", "pipe", "pipe"] },
        );
      } catch {
        // ignore stop failure during cleanup
      }
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function runCli() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const prefix = `--${name}=`;
    const found = args.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : undefined;
  };
  const hasFlag = (name) => args.includes(`--${name}`);

  if (hasFlag("verify-freshness")) {
    const encPath = flag("enc-path");
    if (!encPath) {
      throw codedError("MISSING_BACKUP", "--enc-path is required");
    }
    const sha256Path = flag("sha256-path") || `${encPath}.sha256`;
    const metaPath = flag("meta-path") || `${encPath}.meta.json`;
    const rawMaxAge = flag("max-age-hours");
    const maxAgeHours = rawMaxAge === undefined ? 26 : Number(rawMaxAge);
    if (!Number.isFinite(maxAgeHours) || maxAgeHours < 0) {
      throw codedError(
        "INVALID_MAX_AGE",
        "--max-age-hours must be a finite non-negative number",
      );
    }
    const res = verifyBackupFreshness({
      encPath,
      sha256Path,
      metaPath,
      maxAgeHours,
    });
    process.stdout.write(`${JSON.stringify(res)}\n`);
    return;
  }

  if (hasFlag("create-dump")) {
    const outputDir = flag("output-dir");
    const backupName = flag("backup-name");
    const pgUrl =
      process.env.POSTGRES_BACKUP_URI || process.env.POSTGRES_URL || "";
    const encryptionKey = process.env.POSTGRES_BACKUP_KEY || "";
    const res = await createEncryptedPgDump({
      pgUrl,
      outputDir,
      backupName,
      encryptionKey,
    });
    process.stdout.write(`${JSON.stringify(res)}\n`);
    return;
  }

  if (hasFlag("drill")) {
    const encPath = flag("enc-path");
    if (!encPath) {
      throw codedError("MISSING_BACKUP", "--enc-path is required");
    }
    const sha256Path = flag("sha256-path") || `${encPath}.sha256`;
    const metaPath = flag("meta-path") || `${encPath}.meta.json`;
    const rawMaxAge = flag("max-age-hours");
    const maxAgeHours = rawMaxAge === undefined ? 26 : Number(rawMaxAge);
    if (!Number.isFinite(maxAgeHours) || maxAgeHours < 0) {
      throw codedError(
        "INVALID_MAX_AGE",
        "--max-age-hours must be a finite non-negative number",
      );
    }
    const sourcePgUrl =
      process.env.POSTGRES_BACKUP_URI || process.env.POSTGRES_URL || "";
    const encryptionKey = process.env.POSTGRES_BACKUP_KEY || "";
    const receipt = await runPostgresRestoreDrill({
      sourcePgUrl,
      encPath,
      sha256Path,
      metaPath,
      encryptionKey,
      maxAgeHours,
    });
    process.stdout.write(`${JSON.stringify(receipt)}\n`);
    return;
  }

  if (hasFlag("drill-offline")) {
    const encPath = flag("enc-path");
    if (!encPath) {
      throw codedError("MISSING_BACKUP", "--enc-path is required");
    }
    const sha256Path = flag("sha256-path") || `${encPath}.sha256`;
    const metaPath = flag("meta-path") || `${encPath}.meta.json`;
    const rawMaxAge = flag("max-age-hours");
    const maxAgeHours = rawMaxAge === undefined ? 36 : Number(rawMaxAge);
    if (!Number.isFinite(maxAgeHours) || maxAgeHours < 0) {
      throw codedError(
        "INVALID_MAX_AGE",
        "--max-age-hours must be a finite non-negative number",
      );
    }
    const floorsJson = flag("floors-json");
    const encryptionKey = process.env.POSTGRES_BACKUP_KEY || "";
    const receipt = await runOfflinePostgresRestoreDrill({
      encPath,
      sha256Path,
      metaPath,
      encryptionKey,
      maxAgeHours,
      tableFloors: floorsJson
        ? parseTableFloors(floorsJson)
        : DEFAULT_OFFLINE_TABLE_FLOORS,
    });
    process.stdout.write(`${JSON.stringify(receipt)}\n`);
    return;
  }

  throw codedError(
    "USAGE",
    "Specify one of --create-dump, --verify-freshness, --drill, or --drill-offline",
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli().catch((err) => {
    process.stderr.write(`${redactUriSecrets(err.message)}\n`);
    process.exit(1);
  });
}
