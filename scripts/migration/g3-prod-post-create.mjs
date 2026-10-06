#!/usr/bin/env node
/**
 * g3-prod-post-create — founder-only C1–C9 and roles.sql against a local URL.
 *
 * WHAT IT CONNECTS TO. A DATABASE_URL or PGCONN the founder supplies on their
 * own machine. It never invents a host, never reads a password manager, and
 * never prints the URL, a password, or a hostname. Agents must not run this
 * against live gogocash-prod.
 *
 * WHAT IT WRITES.
 *   checks        C1–C9 in checklist order. C1–C5, C7–C9 and C3 are read-only
 *                 SQL / roles:diff. C6 and C6b in this command are SELECT-only
 *                 (are the extensions installed). C3 FAIL from roles:diff is
 *                 the expected result before roles.sql.
 *   c6            CREATE EXTENSION for the trusted plan set (not
 *                 pg_stat_statements). Catalog write only.
 *   c6b           CREATE EXTENSION pg_stat_statements. Run after the
 *                 PlanetScale dashboard toggle and restart.
 *   apply-roles   packages/db/roles/roles.sql. Not part of checks.
 *   roles-diff    step 6 snapshot + roles:diff. Must PASS after apply-roles.
 *
 * Exit 0 when every requested check is PASS or SKIPPED (C6b SKIPPED in
 * checks until --include-c6b). Exit 1 on any FAIL. Exit 2 on usage or a
 * refused connection env.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STEPS = Object.freeze([
  "checks",
  "c6",
  "c6b",
  "apply-roles",
  "roles-diff",
]);

export const C2_EXPECTED = "f|t|t|t|t|t|t";
export const C4_NAMES = Object.freeze([
  "pgextwlist",
  "pginsights",
  "pg_pscale_utils",
  "pg_strict",
]);
export const C6_NAMES = Object.freeze([
  "pgcrypto",
  "uuid-ossp",
  "citext",
  "pg_trgm",
  "unaccent",
]);
export const C5_DEFAULTS = Object.freeze({
  citext: "1.8",
  pg_stat_statements: "1.12",
  pg_trgm: "1.6",
  pgcrypto: "1.4",
  unaccent: "1.1",
  "uuid-ossp": "1.1",
});
export const C7_REQUIRED = Object.freeze([
  "pg_strict.require_where_on_update",
  "pg_strict.require_where_on_delete",
]);

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ROLES_SQL = join(REPO_ROOT, "packages/db/roles/roles.sql");
const URI = /\b(?:postgres(?:ql)?):\/\/[^\s"'\\]+/gi;
const CONNINFO_HOST = /\bhost\s*=\s*\S+/gi;

export function redact(text) {
  return String(text ?? "")
    .replace(URI, "[redacted-url]")
    .replace(CONNINFO_HOST, "host=[redacted]");
}

export function parseArgs(argv) {
  const args = [...argv];
  let includeC6b = false;
  let outPath = null;
  const rest = [];
  while (args.length > 0) {
    const arg = args.shift();
    if (arg === "--include-c6b") includeC6b = true;
    else if (arg === "--out") {
      const next = args.shift();
      if (!next) throw usage("--out needs a path");
      outPath = next;
    } else rest.push(arg);
  }
  const step = rest[0];
  if (rest.length !== 1 || !STEPS.includes(step)) {
    throw usage(
      `usage: g3-prod-post-create.mjs <${STEPS.join("|")}> [--include-c6b] [--out <file>]`,
    );
  }
  return { step, includeC6b, outPath };
}

function usage(message) {
  const error = new Error(message);
  error.code = "usage";
  return error;
}

export function resolveConninfo(env) {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    const error = new Error("NODE_TLS_REJECT_UNAUTHORIZED=0 is refused");
    error.code = "tls";
    throw error;
  }
  const url = env.DATABASE_URL?.trim() ?? "";
  const conn = env.PGCONN?.trim() ?? "";
  if (!url && !conn) {
    const error = new Error("set DATABASE_URL or PGCONN locally; never paste it");
    error.code = "usage";
    throw error;
  }
  const chosen = url || conn;
  if (!/sslmode\s*=\s*verify-full/i.test(chosen)) {
    const error = new Error("connection must set sslmode=verify-full");
    error.code = "tls";
    throw error;
  }
  return chosen;
}

function defaultRun(argv, options) {
  return spawnSync(argv[0], argv.slice(1), {
    encoding: "utf8",
    env: options.env,
    cwd: options.cwd,
    input: options.input,
  });
}

function psql(conn, flags, sqlOrFile, io) {
  const argv = ["psql", conn, "-X", ...flags];
  if (sqlOrFile.kind === "c") argv.push("-c", sqlOrFile.sql);
  else argv.push("-f", sqlOrFile.path);
  const result = io.run(argv, { env: io.env, cwd: REPO_ROOT });
  return {
    status: result.status ?? 1,
    stdout: redact(result.stdout ?? ""),
    stderr: redact(result.stderr ?? ""),
    error: result.error,
  };
}

function line(io, text) {
  io.out(redact(text));
}

function verdict(ok) {
  return ok ? "PASS" : "FAIL";
}

function namesFromAllowlist(value) {
  if (!Array.isArray(value)) return [];
  return value.map((row) => (typeof row === "string" ? row : row?.name)).filter(Boolean);
}

function evaluateC3(diffStatus, jsonText) {
  let parsed = null;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return {
      ok: false,
      reason: "roles:diff JSON unreadable",
      extraRoles: [],
      extraMemberships: [],
    };
  }
  const allowlisted = namesFromAllowlist(parsed.allowlisted_roles);
  const missing = Array.isArray(parsed.missing_roles) ? parsed.missing_roles : [];
  const extraRoles = Array.isArray(parsed.extra_roles) ? parsed.extra_roles : [];
  const extraMemberships = Array.isArray(parsed.extra_memberships)
    ? parsed.extra_memberships
    : [];
  const expectedFail =
    diffStatus === 1 &&
    parsed.result === "FAIL" &&
    missing.length > 0 &&
    allowlisted.includes("postgres") &&
    allowlisted.includes("pg_signal_autovacuum_worker");
  return {
    ok: expectedFail,
    reason: expectedFail
      ? "roles:diff exit 1 as expected before roles.sql"
      : `roles:diff exit ${diffStatus} result=${parsed.result ?? "unset"} (want FAIL/1 before roles.sql)`,
    extraRoles,
    extraMemberships,
    allowlisted,
    missing,
  };
}

function runC3(conn, io) {
  const dir = mkdtempSync(join(tmpdir(), "g3-c3-"));
  try {
    const queryPath = join(dir, "g3-pre-roles.sql");
    const snapPath = join(dir, "g3-pre-roles.json");
    const print = io.run(
      [
        "npm",
        "run",
        "--silent",
        "roles:diff",
        "-w",
        "@gogocash/db",
        "--",
        "--print-query",
      ],
      { env: io.env, cwd: REPO_ROOT },
    );
    if ((print.status ?? 1) !== 0) {
      return {
        id: "C3",
        ok: false,
        raw: redact(print.stderr || print.stdout || "roles:diff --print-query failed"),
        note: "could not print snapshot query",
      };
    }
    writeFileSync(queryPath, print.stdout ?? "");
    const snap = psql(conn, ["-At"], { kind: "f", path: queryPath }, io);
    if (snap.status !== 0 || snap.error) {
      return {
        id: "C3",
        ok: false,
        raw: snap.stderr || snap.stdout || String(snap.error ?? "psql snapshot failed"),
        note: "snapshot query failed",
      };
    }
    writeFileSync(snapPath, snap.stdout);
    const diff = io.run(
      [
        "npm",
        "run",
        "--silent",
        "roles:diff",
        "-w",
        "@gogocash/db",
        "--",
        "--snapshot",
        snapPath,
        "--json",
      ],
      { env: io.env, cwd: REPO_ROOT },
    );
    const judged = evaluateC3(diff.status ?? 1, diff.stdout ?? "");
    return {
      id: "C3",
      ok: judged.ok,
      raw: redact(diff.stdout || diff.stderr || ""),
      note: judged.reason,
      extraRoles: judged.extraRoles,
      extraMemberships: judged.extraMemberships,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runRolesDiff(conn, io) {
  const dir = mkdtempSync(join(tmpdir(), "g3-roles-diff-"));
  try {
    const queryPath = join(dir, "g3-role-snapshot.sql");
    const snapPath = join(dir, "g3-role-snapshot.json");
    const print = io.run(
      [
        "npm",
        "run",
        "--silent",
        "roles:diff",
        "-w",
        "@gogocash/db",
        "--",
        "--print-query",
      ],
      { env: io.env, cwd: REPO_ROOT },
    );
    if ((print.status ?? 1) !== 0) {
      return { ok: false, raw: redact(print.stderr || print.stdout || "") };
    }
    writeFileSync(queryPath, print.stdout ?? "");
    const snap = psql(conn, ["-At"], { kind: "f", path: queryPath }, io);
    if (snap.status !== 0 || snap.error) {
      return { ok: false, raw: snap.stderr || snap.stdout };
    }
    writeFileSync(snapPath, snap.stdout);
    const diff = io.run(
      [
        "npm",
        "run",
        "--silent",
        "roles:diff",
        "-w",
        "@gogocash/db",
        "--",
        "--snapshot",
        snapPath,
        "--json",
      ],
      { env: io.env, cwd: REPO_ROOT },
    );
    let parsed = null;
    try {
      parsed = JSON.parse(diff.stdout ?? "");
    } catch {
      parsed = null;
    }
    return {
      ok: (diff.status ?? 1) === 0 && parsed?.result === "PASS",
      raw: redact(diff.stdout || diff.stderr || ""),
      extraRoles: parsed?.extra_roles ?? [],
      extraMemberships: parsed?.extra_memberships ?? [],
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function checkC1(raw) {
  const value = raw.trim().split("\n")[0] ?? "";
  return { ok: value.startsWith("18.6"), raw: value };
}

function checkC2(raw) {
  const value = raw.trim().split("\n")[0] ?? "";
  return { ok: value === C2_EXPECTED, raw: value };
}

function checkC4(raw) {
  const found = [...raw.matchAll(/\b(pgextwlist|pginsights|pg_pscale_utils|pg_strict)\b/g)].map(
    (m) => m[1],
  );
  const unique = [...new Set(found)];
  return {
    ok: C4_NAMES.every((name) => unique.includes(name)),
    raw: raw.trim(),
  };
}

function checkC5(raw) {
  const missing = [];
  for (const [name, version] of Object.entries(C5_DEFAULTS)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const row = new RegExp(`${escaped}\\s*\\|\\s*${version}\\b`);
    const alt = new RegExp(`${escaped}[^\\n]*${version}`);
    if (!row.test(raw) && !alt.test(raw)) missing.push(name);
  }
  return { ok: missing.length === 0, raw: raw.trim() };
}

function checkC6Installed(raw, names) {
  const found = names.filter((name) => raw.includes(name));
  return { ok: names.every((name) => found.includes(name)), raw: raw.trim() };
}

function checkC7(raw) {
  return {
    ok: C7_REQUIRED.every((name) => raw.includes(name)),
    raw: raw.trim(),
  };
}

function checkC8(raw) {
  return { ok: raw.trim() !== "", raw: raw.trim() };
}

function checkC9(raw) {
  return {
    ok: /^\s*on\s*$/m.test(raw) || /\bdata_checksums\s+\|\s+on\b/i.test(raw),
    raw: raw.trim(),
  };
}

function reportCheck(io, id, judged, note) {
  line(io, `${id} ${verdict(judged.ok)}`);
  if (note) line(io, `  note: ${note}`);
  line(io, `  raw: ${judged.raw || "(empty)"}`);
  return judged.ok;
}

export function main(argv, ioInput = {}) {
  const io = {
    out: ioInput.out ?? ((text) => process.stdout.write(`${text}\n`)),
    err: ioInput.err ?? ((text) => process.stderr.write(`${text}\n`)),
    env: ioInput.env ?? process.env,
    run: ioInput.run ?? defaultRun,
  };
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    io.err(error.message);
    return 2;
  }
  let conn;
  try {
    conn = resolveConninfo(io.env);
  } catch (error) {
    io.err(error.message);
    return 2;
  }

  const lines = [];
  const capture = {
    ...io,
    out: (text) => {
      lines.push(text);
      io.out(text);
    },
  };

  let ok = true;
  if (args.step === "checks") ok = runChecks(conn, capture, args.includeC6b);
  else if (args.step === "c6") ok = runCreate(conn, capture, C6_NAMES, "C6");
  else if (args.step === "c6b")
    ok = runCreate(conn, capture, ["pg_stat_statements"], "C6b");
  else if (args.step === "apply-roles") ok = runApplyRoles(conn, capture);
  else ok = runPostDiff(conn, capture);

  if (args.outPath) {
    mkdirSync(dirname(resolve(args.outPath)), { recursive: true, mode: 0o700 });
    writeFileSync(args.outPath, `${lines.join("\n")}\n`, { mode: 0o600 });
  }
  return ok ? 0 : 1;
}

function runChecks(conn, io, includeC6b) {
  let ok = true;
  const c1 = psql(conn, ["-At"], { kind: "c", sql: "SHOW server_version;" }, io);
  ok =
    reportCheck(
      io,
      "C1",
      checkC1(c1.stdout),
      "want server_version starting with 18.6",
    ) && ok;

  const c2 = psql(
    conn,
    ["-At"],
    {
      kind: "c",
      sql: "SELECT rolsuper, rolcreaterole, rolcreatedb, rolinherit, rolcanlogin, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = 'postgres';",
    },
    io,
  );
  ok =
    reportCheck(
      io,
      "C2",
      checkC2(c2.stdout),
      `want ${C2_EXPECTED} (NOSUPERUSER CREATEDB CREATEROLE INHERIT LOGIN REPLICATION BYPASSRLS)`,
    ) && ok;

  const c3 = runC3(conn, io);
  ok =
    reportCheck(
      io,
      "C3",
      { ok: c3.ok, raw: c3.raw },
      c3.note,
    ) && ok;
  if (c3.extraRoles?.length) {
    line(io, `  extra_roles: ${c3.extraRoles.join(", ")}`);
    line(
      io,
      "  follow-up: allowlist PR for PlanetScale-only roles; cite this snapshot; do not guess names",
    );
  }
  if (c3.extraMemberships?.length) {
    line(
      io,
      `  extra_memberships: ${c3.extraMemberships
        .map((row) =>
          typeof row === "string" ? row : `${row.member}->${row.role}`,
        )
        .join(", ")}`,
    );
  }

  const c4 = psql(
    conn,
    [],
    {
      kind: "c",
      sql: "SELECT extname FROM pg_extension WHERE extname IN ('pgextwlist','pginsights','pg_pscale_utils','pg_strict') ORDER BY 1;",
    },
    io,
  );
  ok = reportCheck(io, "C4", checkC4(c4.stdout), "want all four always-on names") && ok;

  const c5 = psql(
    conn,
    [],
    {
      kind: "c",
      sql: "SELECT name, default_version, installed_version FROM pg_available_extensions WHERE name IN ('pg_trgm','pgcrypto','uuid-ossp','citext','unaccent','pg_stat_statements') ORDER BY 1;",
    },
    io,
  );
  ok =
    reportCheck(
      io,
      "C5",
      checkC5(c5.stdout),
      "want six rows with docs default_version values",
    ) && ok;

  const c6 = psql(
    conn,
    ["-At"],
    {
      kind: "c",
      sql: "SELECT extname FROM pg_extension WHERE extname IN ('pgcrypto','uuid-ossp','citext','pg_trgm','unaccent') ORDER BY 1;",
    },
    io,
  );
  ok =
    reportCheck(
      io,
      "C6",
      checkC6Installed(c6.stdout, C6_NAMES),
      "read-only: installed trusted plan set. CREATE is the c6 step, not checks",
    ) && ok;

  if (includeC6b) {
    const c6b = psql(
      conn,
      ["-At"],
      {
        kind: "c",
        sql: "SELECT extname FROM pg_extension WHERE extname = 'pg_stat_statements';",
      },
      io,
    );
    ok =
      reportCheck(
        io,
        "C6b",
        checkC6Installed(c6b.stdout, ["pg_stat_statements"]),
        "read-only after dashboard toggle + restart + c6b",
      ) && ok;
  } else {
    line(io, "C6b SKIPPED");
    line(
      io,
      "  note: enable pg_stat_statements in the PlanetScale dashboard, wait for restart, then run c6b; re-check with --include-c6b",
    );
  }

  const c7 = psql(
    conn,
    [],
    {
      kind: "c",
      sql: "SELECT name FROM pg_settings WHERE name LIKE 'pg_strict.%' ORDER BY 1;",
    },
    io,
  );
  ok =
    reportCheck(
      io,
      "C7",
      checkC7(c7.stdout),
      "want pg_strict.require_where_on_update and pg_strict.require_where_on_delete",
    ) && ok;

  const c8 = psql(
    conn,
    [],
    {
      kind: "c",
      sql: "SELECT datcollate, datctype, datlocprovider FROM pg_database WHERE datname = current_database(); SHOW icu_validation_level;",
    },
    io,
  );
  ok =
    reportCheck(
      io,
      "C8",
      checkC8(c8.stdout),
      "record the tuple; ICU nondeterministic collations stay UNVERIFIED until S7",
    ) && ok;

  const c9 = psql(
    conn,
    [],
    {
      kind: "c",
      sql: "SHOW server_version; SHOW data_checksums; SELECT version();",
    },
    io,
  );
  ok =
    reportCheck(
      io,
      "C9",
      checkC9(c9.stdout),
      "want data_checksums on",
    ) && ok;

  return ok;
}

function runCreate(conn, io, names, id) {
  const statements = names
    .map((name) =>
      name.includes("-")
        ? `CREATE EXTENSION IF NOT EXISTS "${name}";`
        : `CREATE EXTENSION IF NOT EXISTS ${name};`,
    )
    .join(" ");
  const result = psql(conn, ["-v", "ON_ERROR_STOP=1"], { kind: "c", sql: statements }, io);
  const ok = result.status === 0 && !result.error;
  reportCheck(
    io,
    id,
    { ok, raw: (result.stdout || result.stderr || `exit ${result.status}`).trim() },
    `CREATE EXTENSION IF NOT EXISTS (${names.join(", ")})`,
  );
  return ok;
}

function runApplyRoles(conn, io) {
  const result = psql(
    conn,
    ["-v", "ON_ERROR_STOP=1"],
    { kind: "f", path: ROLES_SQL },
    io,
  );
  const ok = result.status === 0 && !result.error;
  reportCheck(
    io,
    "apply-roles",
    { ok, raw: (result.stdout || result.stderr || `exit ${result.status}`).trim() },
    `psql -f ${ROLES_SQL} (sets no password)`,
  );
  return ok;
}

function runPostDiff(conn, io) {
  const judged = runRolesDiff(conn, io);
  reportCheck(
    io,
    "roles-diff",
    { ok: judged.ok, raw: judged.raw },
    "want PASS after roles.sql. Extra PlanetScale roles go in a follow-up allowlist PR that cites this snapshot",
  );
  if (judged.extraRoles?.length) {
    line(io, `  extra_roles: ${judged.extraRoles.join(", ")}`);
  }
  if (judged.extraMemberships?.length) {
    line(
      io,
      `  extra_memberships: ${judged.extraMemberships
        .map((row) =>
          typeof row === "string" ? row : `${row.member}->${row.role}`,
        )
        .join(", ")}`,
    );
  }
  return judged.ok;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
