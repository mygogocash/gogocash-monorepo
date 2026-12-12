#!/usr/bin/env node
/**
 * Read-only Neon PostgreSQL 19 production readiness check (#6439 / S4.2).
 *
 * Security invariants:
 * - Refuses any URI, secret, key, or password passed on argv.
 * - Never prints or embeds database URLs, hostnames, credentials, keys, or
 *   webhook URLs/tokens in stdout, stderr, or JSON reports.
 * - Reuses the TLS/channel-binding, role-privilege, and target validators
 *   from ./postgres-roles.mjs and ./neon-tcp-probe.mjs.
 */
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseTarget } from "./neon-tcp-probe.mjs";
import {
  DEFAULT_RUNTIME_ROLES,
  PG_IDENTIFIER_REGEX,
  ROLE_NAMES,
  verifyConnectionTlsAndChannelBinding,
  verifyRolePrivileges,
} from "./postgres-roles.mjs";

/** Roles of the model that never run the app, so never a runtime role. */
const FIXED_ROLES = new Map([
  [ROLE_NAMES.migrator, "the migrator"],
  [ROLE_NAMES.apiRwGroup, "the app group"],
  [ROLE_NAMES.readonly, "the read-only role"],
]);

const DEFAULT_REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const ALLOWED_MODES = new Set(["pre-cutover", "cutover"]);

const FORBIDDEN_ARG_PATTERNS = [
  /postgres(?:ql)?:\/\//i,
  /mongodb(?:\+srv)?:\/\//i,
  /https?:\/\//i,
  /\/\/[^/\s]+@/,
  /(?:^|[=:])(?:[0-9a-f]{64})$/i,
  /^--(?:url|uri|postgres-url|postgres-direct-url|password|pass|secret|key|token|backup-key|hold-key|webhook)(?:=|$)/i,
];

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_ROLE_VIOLATIONS_SHOWN = 5;
const HEX_32_RE = /^[0-9a-f]{64}$/i;
const BASE64_32_RE = /^[A-Za-z0-9+/=]{43,44}$/;

/**
 * Redacts connection URLs, passwords, and hex/base64 secret tokens from text.
 *
 * @param {string} text
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
function redactSensitiveText(text, env = {}) {
  let out = String(text ?? "")
    .replace(
      /(?:postgres(?:ql)?|mongodb(?:\+srv)?|https?):\/\/[^\s'"`]+/gi,
      "[REDACTED_URL]",
    )
    .replace(
      /(password|secret|token|key)\s*[:=]\s*[^\s,;'"`]+/gi,
      "$1=[REDACTED]",
    )
    .replace(/\b[0-9a-f]{64}\b/gi, "[REDACTED_HEX]");

  const secretEnvKeys = [
    "POSTGRES_URL",
    "POSTGRES_DIRECT_URL",
    "POSTGRES_BACKUP_KEY",
    "PG_BACKUP_ENCRYPTION_KEY",
    "HOLD_ENCRYPTION_KEY",
    "CALLBACK_HOLD_ENCRYPTION_KEY",
    "SLACK_ALERT_WEBHOOK_URL",
    "BETTERSTACK_HEARTBEAT_URL",
    "OPS_HEARTBEAT_PING_URL",
  ];
  for (const envKey of secretEnvKeys) {
    const val = env[envKey];
    if (typeof val === "string" && val.length >= 6) {
      out = out.split(val).join(`[REDACTED_${envKey}]`);
      if (envKey === "POSTGRES_URL" || envKey === "POSTGRES_DIRECT_URL") {
        try {
          const parsed = new URL(val);
          for (const part of [
            parsed.username,
            parsed.password,
            parsed.hostname,
            decodeURIComponent(parsed.username),
            decodeURIComponent(parsed.password),
          ]) {
            if (part && part.length >= 4) {
              out = out.split(part).join("[REDACTED]");
            }
          }
        } catch {
          // Ignore malformed URL during scrubbing.
        }
      }
    }
  }
  return out;
}

function assertNoForbiddenArg(arg) {
  for (const pattern of FORBIDDEN_ARG_PATTERNS) {
    if (pattern.test(arg)) {
      throw new Error(
        "Refused secret or URI argument on CLI; supply credentials only via environment variables",
      );
    }
  }
}

/**
 * Parses and validates CLI flags while refusing secrets/URIs on argv.
 *
 * @param {string[]} argv
 * @returns {{
 *   mode: 'pre-cutover' | 'cutover',
 *   checkDb: boolean,
 *   rotationOwner: string | undefined,
 *   rotationDate: string | undefined,
 *   maxRotationDays: number,
 *   runtimeRoles: string[],
 *   json: boolean,
 * }}
 */
export function parseReadinessArgs(argv) {
  let mode = "pre-cutover";
  let checkDb = false;
  let rotationOwner;
  let rotationDate;
  let maxRotationDays = 90;
  let runtimeRoles = [...DEFAULT_RUNTIME_ROLES];
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== "string") {
      throw new Error("CLI argument must be a string");
    }
    assertNoForbiddenArg(arg);

    if (arg === "--offline") {
      checkDb = false;
    } else if (arg === "--check-db") {
      checkDb = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg.startsWith("--mode=")) {
      mode = arg.slice("--mode=".length);
    } else if (arg === "--mode") {
      const next = argv[i + 1];
      if (typeof next !== "string") {
        throw new Error("Missing value for --mode");
      }
      assertNoForbiddenArg(next);
      mode = next;
      i += 1;
    } else if (arg.startsWith("--rotation-owner=")) {
      rotationOwner = arg.slice("--rotation-owner=".length);
    } else if (arg === "--rotation-owner") {
      const next = argv[i + 1];
      if (typeof next !== "string") {
        throw new Error("Missing value for --rotation-owner");
      }
      assertNoForbiddenArg(next);
      rotationOwner = next;
      i += 1;
    } else if (arg.startsWith("--rotation-date=")) {
      rotationDate = arg.slice("--rotation-date=".length);
    } else if (arg === "--rotation-date") {
      const next = argv[i + 1];
      if (typeof next !== "string") {
        throw new Error("Missing value for --rotation-date");
      }
      assertNoForbiddenArg(next);
      rotationDate = next;
      i += 1;
    } else if (arg.startsWith("--max-rotation-days=")) {
      const rawDays = arg.slice("--max-rotation-days=".length);
      maxRotationDays = Number(rawDays);
    } else if (arg === "--max-rotation-days") {
      const next = argv[i + 1];
      if (typeof next !== "string") {
        throw new Error("Missing value for --max-rotation-days");
      }
      assertNoForbiddenArg(next);
      maxRotationDays = Number(next);
      i += 1;
    } else if (arg.startsWith("--runtime-roles=")) {
      runtimeRoles = parseRuntimeRoles(arg.slice("--runtime-roles=".length));
    } else if (arg === "--runtime-roles") {
      const next = argv[i + 1];
      if (typeof next !== "string") {
        throw new Error(
          "Missing value for --runtime-roles: expected comma-separated runtime role names",
        );
      }
      assertNoForbiddenArg(next);
      runtimeRoles = parseRuntimeRoles(next);
      i += 1;
    } else {
      throw new Error(`Unknown CLI flag: ${arg.split("=")[0]}`);
    }
  }

  if (!ALLOWED_MODES.has(mode)) {
    throw new Error("Invalid --mode: expected pre-cutover or cutover");
  }
  if (
    !Number.isInteger(maxRotationDays) ||
    maxRotationDays < 1 ||
    maxRotationDays > 3650
  ) {
    throw new Error("Invalid --max-rotation-days: expected integer 1..3650");
  }

  return {
    mode: /** @type {'pre-cutover' | 'cutover'} */ (mode),
    checkDb,
    rotationOwner,
    rotationDate,
    maxRotationDays,
    runtimeRoles,
    json,
  };
}

/**
 * Parses the comma-separated logins that run the app (for example
 * `gogocash_api_b,gogocash_worker` after a rotation to slot B).
 *
 * @param {string} raw
 * @returns {string[]}
 */
function parseRuntimeRoles(raw) {
  const roles = [
    ...new Set(
      raw
        .split(",")
        .map((role) => role.trim())
        .filter((role) => role.length > 0),
    ),
  ];
  if (roles.length === 0) {
    throw new Error(
      "Invalid --runtime-roles: expected at least one runtime role name",
    );
  }
  if (!roles.every((role) => PG_IDENTIFIER_REGEX.test(role))) {
    throw new Error(
      "Invalid --runtime-roles: each runtime role name must match /^[a-z][a-z0-9_]{1,40}$/",
    );
  }
  const fixed = roles.find((role) => FIXED_ROLES.has(role));
  if (fixed) {
    throw new Error(
      `Invalid --runtime-roles: ${fixed} is ${FIXED_ROLES.get(fixed)}, not a runtime role`,
    );
  }
  return roles;
}

/**
 * Counts SQL migration files in `apps/api/src/data-access/postgres/migrations`.
 *
 * @param {string} [repoRoot]
 * @returns {number}
 */
export function countRepoMigrations(repoRoot = DEFAULT_REPO_ROOT) {
  const migrationsDir = path.join(
    repoRoot,
    "apps/api/src/data-access/postgres/migrations",
  );
  const entries = readdirSync(migrationsDir, { withFileTypes: true });
  return entries.filter((e) => e.isFile() && e.name.endsWith(".sql")).length;
}

function validate32ByteKey(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { valid: false, reason: "missing" };
  }
  const trimmed = raw.trim();
  let bytes;
  if (HEX_32_RE.test(trimmed)) {
    bytes = Buffer.from(trimmed, "hex");
  } else if (BASE64_32_RE.test(trimmed)) {
    const decoded = Buffer.from(trimmed, "base64");
    if (
      decoded.length === 32 &&
      decoded.toString("base64").replace(/=+$/, "") ===
        trimmed.replace(/=+$/, "")
    ) {
      bytes = decoded;
    }
  }
  if (!bytes || bytes.length !== 32) {
    return { valid: false, reason: "must be 64-hex or 32-byte base64" };
  }
  if (Buffer.alloc(32).equals(bytes)) {
    return { valid: false, reason: "all-zero key is forbidden" };
  }
  return { valid: true };
}

function validatePostgresEndpointEnv(name, raw, expectPooler, env) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { name, status: "MISSING", detail: `${name} is not set` };
  }
  const value = raw.trim();
  try {
    verifyConnectionTlsAndChannelBinding(value);
  } catch (error) {
    return {
      name,
      status: "FAIL",
      detail: redactSensitiveText(
        error instanceof Error ? error.message : `${name} failed TLS check`,
        env,
      ),
    };
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { name, status: "FAIL", detail: `${name} is not a valid URL` };
  }

  try {
    const hostForTarget = parsed.hostname.includes(":")
      ? `[${parsed.hostname}]`
      : parsed.hostname;
    parseTarget(`${hostForTarget}:${parsed.port || "5432"}`);
  } catch {
    return {
      name,
      status: "FAIL",
      detail: `${name} has an invalid host or port`,
    };
  }

  const hasPooler = parsed.hostname.toLowerCase().includes("-pooler");
  if (expectPooler && !hasPooler) {
    return {
      name,
      status: "FAIL",
      detail: `${name} hostname must target a -pooler endpoint`,
    };
  }
  if (!expectPooler && hasPooler) {
    return {
      name,
      status: "FAIL",
      detail: `${name} hostname must target a direct (non -pooler) endpoint`,
    };
  }

  return {
    name,
    status: "PASS",
    detail: "sslmode=verify-full and channel_binding=require verified",
  };
}

function checkProductionFlag(env, mode) {
  const raw = env.POSTGRES_PRODUCTION_ENABLED;
  const trimmed = typeof raw === "string" ? raw.trim() : undefined;

  if (mode === "pre-cutover") {
    if (
      trimmed === undefined ||
      trimmed === "" ||
      trimmed === "0" ||
      trimmed.toLowerCase() === "false"
    ) {
      return {
        name: "POSTGRES_PRODUCTION_ENABLED",
        status: "PASS",
        detail: "disabled as required for pre-cutover mode",
      };
    }
    return {
      name: "POSTGRES_PRODUCTION_ENABLED",
      status: "FAIL",
      detail: "must be unset, 0, or false in pre-cutover mode",
    };
  }

  if (trimmed === undefined || trimmed === "") {
    return {
      name: "POSTGRES_PRODUCTION_ENABLED",
      status: "MISSING",
      detail: "POSTGRES_PRODUCTION_ENABLED must be set to 1 in cutover mode",
    };
  }
  if (trimmed === "1") {
    return {
      name: "POSTGRES_PRODUCTION_ENABLED",
      status: "PASS",
      detail: "enabled (=1) for cutover mode",
    };
  }
  return {
    name: "POSTGRES_PRODUCTION_ENABLED",
    status: "FAIL",
    detail: "POSTGRES_PRODUCTION_ENABLED must be exactly 1 in cutover mode",
  };
}

function checkKeyEnv(checkName, primaryName, aliasName, env) {
  const raw = env[primaryName] || env[aliasName];
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return {
      name: checkName,
      status: "MISSING",
      detail: `${primaryName} (or ${aliasName}) is not set`,
    };
  }
  const check = validate32ByteKey(raw);
  if (!check.valid) {
    return {
      name: checkName,
      status: "FAIL",
      detail: `${checkName} invalid: ${check.reason}`,
    };
  }
  return {
    name: checkName,
    status: "PASS",
    detail: "valid 32-byte key configured",
  };
}

function checkAlertWebhookEnv(env) {
  const candidates = [
    "SLACK_ALERT_WEBHOOK_URL",
    "BETTERSTACK_HEARTBEAT_URL",
    "OPS_HEARTBEAT_PING_URL",
  ];
  const configured = candidates.filter(
    (key) => typeof env[key] === "string" && env[key].trim().length > 0,
  );
  if (configured.length === 0) {
    return {
      name: "ALERT_WEBHOOK",
      status: "MISSING",
      detail:
        "None of SLACK_ALERT_WEBHOOK_URL, BETTERSTACK_HEARTBEAT_URL, OPS_HEARTBEAT_PING_URL is set",
    };
  }
  for (const key of configured) {
    let parsed;
    try {
      parsed = new URL(env[key].trim());
    } catch {
      return {
        name: "ALERT_WEBHOOK",
        status: "FAIL",
        detail: `${key} is not a valid URL`,
      };
    }
    if (parsed.protocol !== "https:" || !parsed.hostname) {
      return {
        name: "ALERT_WEBHOOK",
        status: "FAIL",
        detail: `${key} must use https:// with a valid hostname`,
      };
    }
  }
  return {
    name: "ALERT_WEBHOOK",
    status: "PASS",
    detail: `HTTPS alert/heartbeat target configured (${configured.join(", ")})`,
  };
}

function checkRotationOwner(rotationOwner) {
  if (typeof rotationOwner !== "string" || rotationOwner.trim().length === 0) {
    return {
      name: "ROTATION_OWNER",
      status: "MISSING",
      detail: "--rotation-owner is required",
    };
  }
  const trimmed = rotationOwner.trim();
  if (trimmed.length > 100 || /[\r\n]/.test(trimmed) || /:\/\//.test(trimmed)) {
    return {
      name: "ROTATION_OWNER",
      status: "FAIL",
      detail: "Invalid --rotation-owner format",
    };
  }
  return {
    name: "ROTATION_OWNER",
    status: "PASS",
    detail: `rotation owner recorded (${trimmed})`,
  };
}

function checkRotationDate(rotationDate, maxRotationDays, now) {
  if (typeof rotationDate !== "string" || rotationDate.trim().length === 0) {
    return {
      name: "ROTATION_DATE",
      status: "MISSING",
      detail: "--rotation-date (YYYY-MM-DD) is required",
    };
  }
  const trimmed = rotationDate.trim();
  const match = ISO_DATE_RE.exec(trimmed);
  if (!match) {
    return {
      name: "ROTATION_DATE",
      status: "FAIL",
      detail: "--rotation-date must be YYYY-MM-DD",
    };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsedMs = Date.UTC(year, month - 1, day);
  const roundTrip = new Date(parsedMs);
  if (
    roundTrip.getUTCFullYear() !== year ||
    roundTrip.getUTCMonth() + 1 !== month ||
    roundTrip.getUTCDate() !== day
  ) {
    return {
      name: "ROTATION_DATE",
      status: "FAIL",
      detail: "--rotation-date is not a valid calendar date",
    };
  }

  const diffDays = (now.getTime() - parsedMs) / 86_400_000;
  if (diffDays < -1) {
    return {
      name: "ROTATION_DATE",
      status: "FAIL",
      detail: "--rotation-date cannot be in the future",
    };
  }
  if (diffDays > maxRotationDays) {
    return {
      name: "ROTATION_DATE",
      status: "FAIL",
      detail: `last rotation is ${Math.floor(diffDays)} days old (exceeds ${maxRotationDays}d window)`,
    };
  }
  return {
    name: "ROTATION_DATE",
    status: "PASS",
    detail: `rotated ${Math.max(0, Math.floor(diffDays))} day(s) ago (limit ${maxRotationDays}d)`,
  };
}

function defaultCreatePool(connectionString, repoRoot) {
  const apiReq = createRequire(path.join(repoRoot, "apps/api/package.json"));
  const pg = apiReq("pg");
  const PoolCtor = pg.Pool ?? pg.default?.Pool;
  return new PoolCtor({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10_000,
  });
}

/**
 * One line for the report: the count, then the first few violations.
 *
 * @param {string[]} violations
 * @returns {string}
 */
function summarizeRoleViolations(violations) {
  const shown = violations.slice(0, MAX_ROLE_VIOLATIONS_SHOWN).join("; ");
  const hidden = violations.length - MAX_ROLE_VIOLATIONS_SHOWN;
  return `${violations.length} role violation(s): ${shown}${hidden > 0 ? ` (+${hidden} more)` : ""}`;
}

async function runReadOnlyDbChecks({
  env,
  repoRoot,
  createPool,
  directCheck,
  poolCheck,
  runtimeRoles,
}) {
  let targetUrl;
  if (directCheck.status === "PASS" && env.POSTGRES_DIRECT_URL) {
    targetUrl = env.POSTGRES_DIRECT_URL.trim();
  } else if (poolCheck.status === "PASS" && env.POSTGRES_URL) {
    targetUrl = env.POSTGRES_URL.trim();
  }

  if (!targetUrl) {
    return [
      {
        name: "DB_VERSION",
        status: "FAIL",
        detail:
          "Skipped: no TLS-verified POSTGRES_DIRECT_URL or POSTGRES_URL available",
      },
      {
        name: "DB_SSL",
        status: "FAIL",
        detail:
          "Skipped: no TLS-verified POSTGRES_DIRECT_URL or POSTGRES_URL available",
      },
      {
        name: "DB_ROLES",
        status: "FAIL",
        detail:
          "Skipped: no TLS-verified POSTGRES_DIRECT_URL or POSTGRES_URL available",
      },
      {
        name: "DB_MIGRATIONS",
        status: "FAIL",
        detail:
          "Skipped: no TLS-verified POSTGRES_DIRECT_URL or POSTGRES_URL available",
      },
    ];
  }

  const poolFactory =
    typeof createPool === "function"
      ? createPool
      : (url) => defaultCreatePool(url, repoRoot);

  const pool = poolFactory(targetUrl);
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN READ ONLY");

    const versionRes = await client.query(
      `SELECT current_setting('server_version_num')::int AS version_num`,
    );
    const versionNum = Number(versionRes.rows?.[0]?.version_num ?? 0);
    const versionCheck =
      versionNum >= 190000
        ? {
            name: "DB_VERSION",
            status: "PASS",
            detail: `server_version_num=${versionNum} (>= 190000)`,
          }
        : {
            name: "DB_VERSION",
            status: "FAIL",
            detail: `server_version_num=${versionNum} must be >= 190000 (PostgreSQL 19+)`,
          };

    const sslRes = await client.query(
      "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()",
    );
    const sslActive = sslRes.rows?.[0]?.ssl === true;
    const clientStream = client?.connection?.stream;
    const clientProto =
      typeof clientStream?.getProtocol === "function"
        ? clientStream.getProtocol()
        : undefined;
    const clientTlsAuthorized =
      Boolean(clientStream?.encrypted) && clientStream?.authorized === true;
    const sslCheck = sslActive
      ? { name: "DB_SSL", status: "PASS", detail: "pg_stat_ssl.ssl=true" }
      : clientTlsAuthorized
        ? {
            name: "DB_SSL",
            status: "PASS",
            detail: `client TLS active (${clientProto ?? "TLS"}, authorized; proxy-terminated)`,
          }
        : {
            name: "DB_SSL",
            status: "FAIL",
            detail:
              "TLS connection is not active in pg_stat_ssl or client stream",
          };

    // The same catalog checks the rotation runbook runs (step 8): every
    // statement is a SELECT, so it stays inside the READ ONLY transaction.
    const roleReport = await verifyRolePrivileges(client, {
      schema: "public",
      runtimeRoles,
    });
    const rolesCheck = roleReport.ok
      ? {
          name: "DB_ROLES",
          status: "PASS",
          // A count, not the names: the output names no database user.
          detail: `role model verified on public for ${runtimeRoles.length} runtime role(s)`,
        }
      : {
          name: "DB_ROLES",
          status: "FAIL",
          detail: summarizeRoleViolations(roleReport.violations),
        };

    const expectedCount = countRepoMigrations(repoRoot);
    const migRes = await client.query(
      "SELECT count(*)::int AS applied_count FROM schema_migrations",
    );
    const appliedCount = Number(migRes.rows?.[0]?.applied_count ?? -1);
    const migCheck =
      appliedCount === expectedCount
        ? {
            name: "DB_MIGRATIONS",
            status: "PASS",
            detail: `schema_migrations=${appliedCount} matches repo=${expectedCount}`,
          }
        : {
            name: "DB_MIGRATIONS",
            status: "FAIL",
            detail: `schema_migrations=${appliedCount} does not match repo=${expectedCount}`,
          };

    return [versionCheck, sslCheck, rolesCheck, migCheck];
  } catch (error) {
    const safeDetail = redactSensitiveText(
      error instanceof Error ? error.message : "Database verification error",
      env,
    );
    return [
      { name: "DB_VERSION", status: "FAIL", detail: safeDetail },
      { name: "DB_SSL", status: "FAIL", detail: safeDetail },
      { name: "DB_ROLES", status: "FAIL", detail: safeDetail },
      { name: "DB_MIGRATIONS", status: "FAIL", detail: safeDetail },
    ];
  } finally {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback cleanup failures on disconnect.
      }
      try {
        client.release();
      } catch {
        // Ignore client release cleanup failures.
      }
    }
    try {
      await pool.end();
    } catch {
      // Ignore pool shutdown failures.
    }
  }
}

/**
 * Runs the S4.2 read-only Neon production readiness check.
 *
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   mode?: 'pre-cutover' | 'cutover',
 *   checkDb?: boolean,
 *   rotationOwner?: string,
 *   rotationDate?: string,
 *   maxRotationDays?: number,
 *   runtimeRoles?: readonly string[],
 *   now?: Date,
 *   repoRoot?: string,
 *   createPool?: (connectionString: string) => any,
 * }} [options]
 * @returns {Promise<{
 *   ok: boolean,
 *   mode: 'pre-cutover' | 'cutover',
 *   checkDb: boolean,
 *   checks: Array<{ name: string, status: 'PASS' | 'FAIL' | 'MISSING', detail: string }>,
 * }>}
 */
export async function runReadinessCheck(options = {}) {
  const env = options.env ?? process.env;
  const mode = options.mode ?? "pre-cutover";
  const checkDb = Boolean(options.checkDb);
  const maxRotationDays = options.maxRotationDays ?? 90;
  const now = options.now ?? new Date();
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const runtimeRoles = [...(options.runtimeRoles ?? DEFAULT_RUNTIME_ROLES)];

  const poolCheck = validatePostgresEndpointEnv(
    "POSTGRES_URL",
    env.POSTGRES_URL,
    true,
    env,
  );
  const directCheck = validatePostgresEndpointEnv(
    "POSTGRES_DIRECT_URL",
    env.POSTGRES_DIRECT_URL,
    false,
    env,
  );

  const checks = [
    poolCheck,
    directCheck,
    checkProductionFlag(env, mode),
    checkKeyEnv(
      "BACKUP_ENCRYPTION_KEY",
      "POSTGRES_BACKUP_KEY",
      "PG_BACKUP_ENCRYPTION_KEY",
      env,
    ),
    checkKeyEnv(
      "HOLD_ENCRYPTION_KEY",
      "HOLD_ENCRYPTION_KEY",
      "CALLBACK_HOLD_ENCRYPTION_KEY",
      env,
    ),
    checkAlertWebhookEnv(env),
    checkRotationOwner(options.rotationOwner),
    checkRotationDate(options.rotationDate, maxRotationDays, now),
  ];

  if (checkDb) {
    const dbChecks = await runReadOnlyDbChecks({
      env,
      repoRoot,
      createPool: options.createPool,
      directCheck,
      poolCheck,
      runtimeRoles,
    });
    checks.push(...dbChecks);
  }

  const scrubbedChecks = checks.map((entry) => ({
    name: entry.name,
    status: entry.status,
    detail: redactSensitiveText(entry.detail, env),
  }));

  return {
    ok: scrubbedChecks.every((entry) => entry.status === "PASS"),
    mode,
    checkDb,
    checks: scrubbedChecks,
  };
}

/**
 * The CLI. `deps.runReadinessCheck` lets a test check what the parsed flags
 * reach without a database.
 *
 * @param {string[]} argv
 * @param {{ runReadinessCheck?: typeof runReadinessCheck }} [deps]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, deps = {}) {
  const runCheck = deps.runReadinessCheck ?? runReadinessCheck;
  let parsed;
  try {
    parsed = parseReadinessArgs(argv);
  } catch (error) {
    process.stderr.write(
      `${redactSensitiveText(error instanceof Error ? error.message : "Invalid arguments")}\n`,
    );
    return 2;
  }

  const report = await runCheck({
    env: process.env,
    mode: parsed.mode,
    checkDb: parsed.checkDb,
    rotationOwner: parsed.rotationOwner,
    rotationDate: parsed.rotationDate,
    maxRotationDays: parsed.maxRotationDays,
    runtimeRoles: parsed.runtimeRoles,
  });

  if (parsed.json) {
    process.stdout.write(
      `${redactSensitiveText(JSON.stringify(report), process.env)}\n`,
    );
  } else {
    const lines = [
      `[neon-prod-readiness] mode=${report.mode} checkDb=${report.checkDb} status=${report.ok ? "PASS" : "FAIL"}`,
      ...report.checks.map(
        (c) => `- ${c.status.padEnd(7)} ${c.name}: ${c.detail}`,
      ),
    ];
    process.stdout.write(
      `${redactSensitiveText(lines.join("\n"), process.env)}\n`,
    );
  }

  return report.ok ? 0 : 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = await main(process.argv.slice(2));
}
