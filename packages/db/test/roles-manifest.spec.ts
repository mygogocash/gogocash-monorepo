import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite, type Transaction } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  SqlClient,
  SqlParam,
  SqlQueryable,
} from "../../../apps/sync-bridge/src/sql/client.ts";
import { applySyncSchema } from "../../../apps/sync-bridge/src/state/store.ts";
import {
  ADMIN_FUNCTION_OWNER,
  functionOwnerGrantManifest,
  ownerGrantManifest,
  PUBLIC_FUNCTION_OWNER,
  PUBLIC_READ_MODEL,
} from "../src/roles/admin-definer-grants.ts";
import {
  BRIDGE_SCHEMAS,
  extractBridgeRwGrantSql,
  generateBridgeRwGrantSql,
} from "../src/roles/bridge-rw-grants.ts";

// The G3 role manifest (#3024): static guards over roles.sql and
// provider-roles.json, then the manifest applied to PGlite 0.5.8
// (PostgreSQL 18.3), twice, as a superuser and as a non-superuser creator.
// Production is Postgres 18.6; the every-PR real-engine proof is
// .depot/workflows/pg18-proof.yml. PGlite's pg_* names are exactly the
// postgresql allowlist (Postgres 18 adds pg_signal_autovacuum_worker).

const ROOT = resolve(import.meta.dirname, "..");
const MANIFEST_PATH = join(ROOT, "roles/roles.sql");
const PROVIDER_PATH = join(ROOT, "roles/provider-roles.json");
const DOMAINS_PATH = join(ROOT, "ddl/domains.json");
const PROGRAM_PATH = resolve(ROOT, "../../docs/migration/approved-program.md");

const MANIFEST = readFileSync(MANIFEST_PATH, "utf8");
const SCHEMAS = Object.keys(
  (
    JSON.parse(readFileSync(DOMAINS_PATH, "utf8")) as {
      schemas: Record<string, string>;
    }
  ).schemas,
);

type ListedRole = {
  name: string;
  kind: string;
  login: boolean;
  memberOf: string[];
  purpose: string;
};

type ProviderRoles = {
  version: number;
  target: string;
  roles: { name: string; source: string; status: string; evidence: string }[];
  memberships: {
    role: string;
    member: string;
    source: string;
    status: string;
    evidence: string;
  }[];
  creator_admin_grants: {
    member: string;
    source: string;
    status: string;
    applies_to: string;
    evidence: string;
  };
};

const PROVIDER = JSON.parse(
  readFileSync(PROVIDER_PATH, "utf8"),
) as ProviderRoles;

// The approved program §4 names the per-Worker roles; the zero-loss plan §2.3
// adds the loader and verify roles, and the nightly pg_dump needs its own
// read role. PostgreSQL reserves the pg_ prefix, so it is backup_ro.
const PLAN_ROLES = ["etl_loader", "verify_ro", "backup_ro", "erasure_orchestrator"];
const GROUP_ROLES = ["domain_usage"];
// The reverse mirror (zero-loss plan §8.1, ADR-0002): the consumer's login
// role, and the NOLOGIN owner of the enqueue functions (ADR-0002's "Function
// owner" row). Their table and column grants come from the sync bridge's
// flip grant generator (apps/sync-bridge/src/flip/grants.ts), not from here.
const REVERSE_ROLES = ["bridge_reverse", "mirror_fn_owner"];
// The admin read model (W1 S4a, gap 4): the NOLOGIN owner of the admin
// session snapshot and the W1 read functions, with SELECT on exactly the
// columns they declare (src/roles/admin-definer-grants.ts). Its grants are
// the generated ADMIN DEFINER GRANTS block; the ownership hand-off is
// roles/admin-definer-owner.sql (test/admin-definers.pglite.spec.ts).
const ADMIN_DEFINER_ROLES = [ADMIN_FUNCTION_OWNER];
// The schemas outside domain_usage's eight that the owner reads: sync.
const OWNER_USAGE_SCHEMAS = [...functionOwnerGrantManifest().usage];
// The public read model (W1 S4b): the NOLOGIN owner of the W1 public read
// functions customer_rw calls, with SELECT on exactly the columns they
// declare and no schema USAGE beyond domain_usage's. Its grants are the
// generated PUBLIC DEFINER GRANTS block; the same hand-off gives it its
// functions. Any GRANT USAGE to it fails the guard below: it is no group.
const PUBLIC_DEFINER_ROLES = [PUBLIC_FUNCTION_OWNER];

function approvedRoles(): string[] {
  const doc = readFileSync(PROGRAM_PATH, "utf8");
  const line = doc.split("\n").find((l) => l.includes("Per-Worker roles:"));
  if (!line)
    throw new Error("approved-program.md has no Per-Worker roles line");
  return [...line.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!);
}

function parseRoleList(sql: string): ListedRole[] {
  const lines = sql.split("\n");
  const begin = lines.findIndex((l) => l.trim() === "-- BEGIN ROLE LIST");
  const end = lines.findIndex((l) => l.trim() === "-- END ROLE LIST");
  if (begin < 0 || end < begin) return [];
  return lines.slice(begin + 1, end).map((line) => {
    const m = /^--\s+(\S+)\s+(\S+)\s+(LOGIN|NOLOGIN)\s+(\S+)\s+(.+)$/.exec(
      line,
    );
    if (!m)
      return { name: "", kind: "", login: false, memberOf: [], purpose: line };
    return {
      name: m[1]!,
      kind: m[2]!,
      login: m[3] === "LOGIN",
      memberOf: m[4] === "-" ? [] : m[4]!.split(","),
      purpose: m[5]!,
    };
  });
}

// Keywords that must never appear outside comments. The first six are the
// elevated attributes and credentials G3 forbids; the rest are statement
// shapes this manifest never needs (the manifest only adds, never alters).
const FORBIDDEN = [
  "PASSWORD",
  "SUPERUSER",
  "BYPASSRLS",
  "CREATEROLE",
  "CREATEDB",
  "REPLICATION",
  "ADMIN",
  "DROP",
  "REVOKE",
  "SECURITY",
  "OWNER",
  "AUTHORIZATION",
];
const GUARDED_GRANT =
  /IF to_reg(?:class|procedure)\('[^']+'\) IS NOT NULL THEN(?: BEGIN GRANT .+?; EXCEPTION WHEN insufficient_privilege THEN NULL; END;| GRANT .+?) END IF;/gi;
const FORBIDDEN_PHRASES = [
  /\bCREATE\s+(?:USER|GROUP)\b/i,
  /\bALTER\s+(?:ROLE|USER|GROUP|DEFAULT)\b/i,
  /\bSET\s+ROLE\b/i,
];
const ATTRIBUTES = new Set(["LOGIN", "NOLOGIN", "NOINHERIT"]);
const KINDS: Record<string, boolean> = {
  group: false,
  service: true,
  "break-glass": false,
  owner: false,
};

function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, "");
}

// Splits on semicolons outside $$ bodies. Named dollar tags are rejected
// earlier, so $$ is the only quoting that can hide a semicolon.
function splitStatements(code: string): string[] {
  const out: string[] = [];
  let current = "";
  let inBody = false;
  for (let i = 0; i < code.length; i++) {
    if (code.startsWith("$$", i)) {
      inBody = !inBody;
      current += "$$";
      i++;
      continue;
    }
    if (code[i] === ";" && !inBody) {
      if (current.trim()) out.push(current.trim());
      current = "";
      continue;
    }
    current += code[i];
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

const normalise = (s: string) => s.replace(/\s+/g, " ").trim();

function duplicates(values: string[]): string[] {
  return [...new Set(values.filter((v, i) => values.indexOf(v) !== i))];
}

function setDiff(
  label: string,
  actual: string[],
  expected: string[],
): string[] {
  const missing = expected.filter((v) => !actual.includes(v));
  const extra = actual.filter((v) => !expected.includes(v));
  if (missing.length === 0 && extra.length === 0) return [];
  return [
    `${label}: missing ${missing.join(", ") || "none"}; extra ${extra.join(", ") || "none"}`,
  ];
}

// Returns value-free violations; an empty list means the manifest passes.
function checkManifest(sql: string, schemas: string[]): string[] {
  const violations: string[] = [];
  const listed = parseRoleList(sql);
  if (listed.length === 0) violations.push("no documented role list");
  for (const entry of listed) {
    if (!entry.name) {
      violations.push("malformed role list line");
      continue;
    }
    if (!(entry.kind in KINDS)) {
      violations.push(`${entry.name} has an unknown kind`);
    } else if (KINDS[entry.kind] !== entry.login) {
      violations.push(
        `${entry.name}: kind ${entry.kind} and its login column disagree`,
      );
    }
  }
  const listedNames = listed.map((r) => r.name).filter(Boolean);
  for (const name of duplicates(listedNames)) {
    violations.push(`duplicate list entry ${name}`);
  }
  const groups = listed.filter((r) => r.kind === "group").map((r) => r.name);

  const code = stripComments(sql);
  const withoutFunctionExecute = code.replace(
    /\bGRANT\s+EXECUTE\s+ON\s+FUNCTION\b/gi,
    "GRANT ON FUNCTION",
  );
  for (const word of FORBIDDEN) {
    if (new RegExp(`\\b${word}\\b`, "i").test(withoutFunctionExecute)) {
      violations.push(`forbidden keyword ${word}`);
    }
  }
  if (/\bEXECUTE\b/i.test(withoutFunctionExecute)) {
    violations.push("forbidden keyword EXECUTE");
  }
  for (const phrase of FORBIDDEN_PHRASES) {
    const hit = phrase.exec(code);
    if (hit) violations.push(`forbidden statement ${normalise(hit[0])}`);
  }
  if (/\$[A-Za-z_]\w*\$/.test(code)) violations.push("named dollar quotes");

  const created: { name: string; attributes: string[] }[] = [];
  for (const m of code.matchAll(/\bCREATE\s+ROLE\s+([^\s;]+)([^;]*);/gi)) {
    created.push({
      name: m[1]!,
      attributes: m[2]!.trim().split(/\s+/).filter(Boolean),
    });
  }
  const unit =
    /IF\s+NOT\s+EXISTS\s*\(\s*SELECT\s+FROM\s+pg_catalog\.pg_roles\s+WHERE\s+rolname\s*=\s*'([^']+)'\s*\)\s*THEN\s+CREATE\s+ROLE\s+([^\s;]+)[^;]*;\s*END\s+IF\s*;/gi;
  const guarded = new Set<string>();
  for (const m of code.matchAll(unit)) {
    if (m[1] === m[2]) guarded.add(m[1]!);
  }
  const createdNames = created.map((c) => c.name);
  for (const name of duplicates(createdNames)) {
    violations.push(`duplicate CREATE ROLE ${name}`);
  }
  for (const role of created) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(role.name)) {
      violations.push(`${role.name} is not a lowercase unquoted identifier`);
    }
    if (role.name.startsWith("pg_")) {
      violations.push(`${role.name} uses the reserved pg_ prefix`);
    }
    if (!guarded.has(role.name)) {
      violations.push(
        `CREATE ROLE ${role.name} is not guarded by an existence check`,
      );
    }
    if (!listedNames.includes(role.name)) {
      violations.push(`${role.name} is not in the documented role list`);
    }
    const upper = role.attributes.map((a) => a.toUpperCase());
    if (upper.some((a) => !ATTRIBUTES.has(a))) {
      violations.push(
        `${role.name} has attributes outside LOGIN, NOLOGIN and NOINHERIT`,
      );
    }
    const login = upper.includes("LOGIN");
    if (login === upper.includes("NOLOGIN") || !upper.includes("NOINHERIT")) {
      violations.push(
        `${role.name} must state exactly one of LOGIN or NOLOGIN, and NOINHERIT`,
      );
    }
    const entry = listed.find((r) => r.name === role.name);
    if (entry && entry.login !== login) {
      violations.push(`${role.name}: LOGIN differs from the documented list`);
    }
  }
  for (const name of listedNames) {
    if (!createdNames.includes(name))
      violations.push(`${name} has no CREATE ROLE`);
  }

  const statements = splitStatements(code).map(normalise);
  if (statements[0] !== "BEGIN") violations.push("does not start with BEGIN");
  if (statements[statements.length - 1] !== "COMMIT") {
    violations.push("does not end with COMMIT");
  }
  const memberships: string[] = [];
  const createdSchemas: string[] = [];
  const usageSchemas: string[] = [];
  const bridgeUsageSchemas: string[] = [];
  const erasureUsageSchemas: string[] = [];
  const ownerUsageSchemas: string[] = [];
  const driftChecks: { at: number; body: string }[] = [];
  let firstGrant = Infinity;
  for (const [at, statement] of statements.slice(1, -1).entries()) {
    let m: RegExpExecArray | null;
    if (
      (m = /^DO \$\$ DECLARE drifted text; BEGIN (.*) END \$\$$/.exec(
        statement,
      ))
    ) {
      driftChecks.push({ at, body: m[1]! });
      continue;
    }
    if (/^GRANT\b/.test(statement)) firstGrant = Math.min(firstGrant, at);
    if ((m = /^DO \$\$ BEGIN (.*) END \$\$$/.exec(statement))) {
      const leftover = m[1]!
        .replace(unit, "")
        .replace(GUARDED_GRANT, "")
        .trim();
      if (leftover !== "") {
        violations.push(
          "a DO block holds more than existence-guarded CREATE ROLE or GRANT",
        );
      }
      continue;
    }
    if (
      (m = /^GRANT (\S+) TO (\S+) WITH INHERIT TRUE, SET FALSE$/.exec(
        statement,
      ))
    ) {
      const [, group, member] = m;
      for (const name of [group!, member!]) {
        if (!listedNames.includes(name)) {
          violations.push(
            `membership grant references a role outside the manifest: ${name}`,
          );
        }
      }
      if (listedNames.includes(group!) && !groups.includes(group!)) {
        violations.push(
          `membership grant of ${group} which is not a group role`,
        );
      }
      memberships.push(`${group} > ${member}`);
      continue;
    }
    if ((m = /^CREATE SCHEMA IF NOT EXISTS ([a-z_]+)$/.exec(statement))) {
      createdSchemas.push(m[1]!);
      continue;
    }
    if ((m = /^GRANT USAGE ON SCHEMA ([a-z_, ]+) TO (\S+)$/.exec(statement))) {
      const names = m[1]!.split(",").map((s) => s.trim());
      const grantee = m[2]!;
      if (
        grantee === "bridge_rw" &&
        names.every((name) => (BRIDGE_SCHEMAS as readonly string[]).includes(name))
      ) {
        bridgeUsageSchemas.push(...names);
        continue;
      }
      if (
        grantee === "erasure_orchestrator" &&
        names.every((name) => (BRIDGE_SCHEMAS as readonly string[]).includes(name))
      ) {
        erasureUsageSchemas.push(...names);
        continue;
      }
      if (
        grantee === ADMIN_FUNCTION_OWNER &&
        names.every((name) => (BRIDGE_SCHEMAS as readonly string[]).includes(name))
      ) {
        ownerUsageSchemas.push(...names);
        continue;
      }
      usageSchemas.push(...names);
      if (!groups.includes(grantee)) {
        violations.push(`USAGE grantee ${grantee} is not a group role`);
      }
      continue;
    }
    violations.push(
      `unrecognised statement: ${statement.split(" ").slice(0, 3).join(" ")}`,
    );
  }
  for (const pair of duplicates(memberships)) {
    violations.push(`duplicate membership grant ${pair}`);
  }
  const documented = listed.flatMap((r) =>
    r.memberOf.map((g) => `${g} > ${r.name}`),
  );
  violations.push(
    ...setDiff(
      "memberships differ from the documented list",
      memberships,
      documented,
    ),
  );
  violations.push(
    ...setDiff(
      "CREATE SCHEMA set differs from domains.json plus raw and sync",
      createdSchemas,
      [...schemas, ...BRIDGE_SCHEMAS],
    ),
  );
  violations.push(
    ...setDiff(
      "USAGE schema set differs from domains.json",
      usageSchemas,
      schemas,
    ),
  );
  violations.push(
    ...setDiff(
      "bridge_rw USAGE schema set differs from raw and sync",
      bridgeUsageSchemas,
      [...BRIDGE_SCHEMAS],
    ),
  );
  violations.push(
    ...setDiff(
      "erasure_orchestrator USAGE schema set differs from raw and sync",
      erasureUsageSchemas,
      [...BRIDGE_SCHEMAS],
    ),
  );
  violations.push(
    ...setDiff(
      `${ADMIN_FUNCTION_OWNER} USAGE schema set differs from the bridge schemas its functions read`,
      ownerUsageSchemas,
      OWNER_USAGE_SCHEMAS,
    ),
  );

  // The drift check runs before any GRANT, because a re-GRANT rewrites the
  // INHERIT and SET options it checks. It only reads catalogs, and names
  // every listed role with its login attribute.
  if (driftChecks.length === 0) violations.push("no drift check");
  if (driftChecks.length > 1) violations.push("more than one drift check");
  for (const check of driftChecks) {
    if (check.at > firstGrant)
      violations.push("the drift check runs after a GRANT");
    if (
      /\b(?:CREATE|GRANT|ALTER|INSERT|UPDATE|DELETE|TRUNCATE|COPY|PERFORM|SET)\b/i.test(
        check.body,
      )
    ) {
      violations.push("the drift check does more than read catalogs");
    }
    if (!/\bRAISE EXCEPTION\b/.test(check.body)) {
      violations.push("the drift check never raises");
    }
    for (const group of groups) {
      if (!check.body.includes(`'${group}'`)) {
        violations.push(
          `the drift check does not allow membership in ${group}`,
        );
      }
    }
    const pairs = [
      ...check.body.matchAll(/\('([a-z0-9_]+)', (true|false)\)/g),
    ].map((m) => `${m[1]}:${m[2] === "true" ? "LOGIN" : "NOLOGIN"}`);
    violations.push(
      ...setDiff(
        "drift check list differs from the documented role list",
        pairs,
        listed.map((r) => `${r.name}:${r.login ? "LOGIN" : "NOLOGIN"}`),
      ),
    );
  }
  return violations;
}

function replaceOnce(source: string, from: string, to: string): string {
  const out = source.replace(from, to);
  if (out === source) throw new Error(`mutation anchor not found: ${from}`);
  return out;
}

function dropLine(source: string, needle: string): string {
  const lines = source.split("\n");
  const index = lines.findIndex((l) => l.includes(needle));
  if (index < 0) throw new Error(`mutation anchor not found: ${needle}`);
  lines.splice(index, 1);
  return lines.join("\n");
}

function duplicateLine(source: string, needle: string): string {
  const lines = source.split("\n");
  const index = lines.findIndex((l) => l.includes(needle));
  if (index < 0) throw new Error(`mutation anchor not found: ${needle}`);
  lines.splice(index, 0, lines[index]!);
  return lines.join("\n");
}

function beforeCommit(source: string, statement: string): string {
  return replaceOnce(source, "\nCOMMIT;", `\n${statement}\n\nCOMMIT;`);
}

const LISTED = parseRoleList(MANIFEST);
const LISTED_NAMES = LISTED.map((r) => r.name);

describe("roles.sql static guards", () => {
  it("passes every guard as shipped", () => {
    expect(checkManifest(MANIFEST, SCHEMAS)).toEqual([]);
  });

  it("embeds the generated bridge_rw grants, including codec columns", () => {
    expect(extractBridgeRwGrantSql(MANIFEST)).toBe(generateBridgeRwGrantSql());
    const grants = extractBridgeRwGrantSql(MANIFEST) ?? "";
    expect(grants).toContain("_extra_bson");
    expect(grants).toContain("creditScoreType_neg_zero");
    expect(grants).toContain("rating_neg_zero");
    expect(grants).toContain("amount_neg_zero");
    expect(grants).not.toContain("_migrated_at");
    expect(grants).not.toContain("_row_hash");
    expect(grants).toContain("GRANT USAGE ON SCHEMA raw, sync TO bridge_rw");
    expect(grants).toContain(
      "GRANT EXECUTE ON FUNCTION pg_catalog.pg_current_wal_insert_lsn()",
    );
  });

  it("lists exactly the approved, plan, reverse-mirror, read model and group roles", () => {
    const approved = approvedRoles();
    expect(approved).toHaveLength(9);
    expect([...LISTED_NAMES].sort()).toEqual(
      [
        ...approved,
        ...PLAN_ROLES,
        ...REVERSE_ROLES,
        ...ADMIN_DEFINER_ROLES,
        ...PUBLIC_DEFINER_ROLES,
        ...GROUP_ROLES,
      ].sort(),
    );
  });

  it("lists the admin read model's function owner as a NOLOGIN owner, only in domain_usage, with USAGE on sync alone beyond it", () => {
    expect(LISTED.find((r) => r.name === ADMIN_FUNCTION_OWNER)).toMatchObject({
      kind: "owner",
      login: false,
      memberOf: ["domain_usage"],
    });
    expect(OWNER_USAGE_SCHEMAS).toEqual(["sync"]);
    expect(
      stripComments(MANIFEST).match(
        new RegExp(`\\bGRANT USAGE ON SCHEMA [a-z_, ]+ TO ${ADMIN_FUNCTION_OWNER};`, "g"),
      ),
    ).toEqual([`GRANT USAGE ON SCHEMA sync TO ${ADMIN_FUNCTION_OWNER};`]);
  });

  it("lists the public read model's function owner as a NOLOGIN owner, only in domain_usage, with no schema USAGE beyond it", () => {
    expect(LISTED.find((r) => r.name === PUBLIC_FUNCTION_OWNER)).toMatchObject({
      kind: "owner",
      login: false,
      memberOf: ["domain_usage"],
    });
    expect(ownerGrantManifest(PUBLIC_READ_MODEL).usage).toEqual([]);
    expect(
      stripComments(MANIFEST).match(
        new RegExp(`\\bGRANT USAGE ON SCHEMA [a-z_, ]+ TO ${PUBLIC_FUNCTION_OWNER};`, "g"),
      ),
    ).toBeNull();
  });

  it("lists the reverse-mirror consumer as a service and the function owner as a NOLOGIN owner, both only in domain_usage", () => {
    expect(LISTED.find((r) => r.name === "bridge_reverse")).toMatchObject({
      kind: "service",
      login: true,
      memberOf: ["domain_usage"],
    });
    expect(LISTED.find((r) => r.name === "mirror_fn_owner")).toMatchObject({
      kind: "owner",
      login: false,
      memberOf: ["domain_usage"],
    });
  });

  it("keeps ops_break_glass NOLOGIN until a ledgered break-glass", () => {
    const role = LISTED.find((r) => r.name === "ops_break_glass");
    expect(role).toMatchObject({ kind: "break-glass", login: false });
  });

  const mutations: [string, (sql: string) => string, RegExp][] = [
    [
      "a password",
      (s) =>
        replaceOnce(
          s,
          "CREATE ROLE customer_rw LOGIN NOINHERIT;",
          "CREATE ROLE customer_rw LOGIN NOINHERIT PASSWORD 'redacted';",
        ),
      /forbidden keyword PASSWORD/,
    ],
    [
      "SUPERUSER",
      (s) =>
        replaceOnce(
          s,
          "CREATE ROLE admin_rw LOGIN NOINHERIT;",
          "CREATE ROLE admin_rw LOGIN NOINHERIT SUPERUSER;",
        ),
      /forbidden keyword SUPERUSER/,
    ],
    [
      "BYPASSRLS",
      (s) =>
        replaceOnce(
          s,
          "CREATE ROLE ingress_rw LOGIN NOINHERIT;",
          "CREATE ROLE ingress_rw LOGIN NOINHERIT BYPASSRLS;",
        ),
      /forbidden keyword BYPASSRLS/,
    ],
    [
      "CREATEROLE",
      (s) =>
        replaceOnce(
          s,
          "CREATE ROLE jobs_rw LOGIN NOINHERIT;",
          "CREATE ROLE jobs_rw LOGIN NOINHERIT CREATEROLE;",
        ),
      /forbidden keyword CREATEROLE/,
    ],
    [
      "CREATEDB",
      (s) =>
        replaceOnce(
          s,
          "CREATE ROLE signer_ro LOGIN NOINHERIT;",
          "CREATE ROLE signer_ro LOGIN NOINHERIT CREATEDB;",
        ),
      /forbidden keyword CREATEDB/,
    ],
    [
      "REPLICATION",
      (s) =>
        replaceOnce(
          s,
          "CREATE ROLE bridge_rw LOGIN NOINHERIT;",
          "CREATE ROLE bridge_rw LOGIN NOINHERIT REPLICATION;",
        ),
      /forbidden keyword REPLICATION/,
    ],
    [
      "an attribute outside LOGIN, NOLOGIN and NOINHERIT",
      (s) =>
        replaceOnce(
          s,
          "CREATE ROLE shadow_ro LOGIN NOINHERIT;",
          "CREATE ROLE shadow_ro LOGIN NOINHERIT CONNECTION LIMIT 5;",
        ),
      /shadow_ro has attributes outside LOGIN, NOLOGIN and NOINHERIT/,
    ],
    [
      "a created role missing from the documented list",
      (s) => dropLine(s, "-- backup_ro "),
      /backup_ro is not in the documented role list/,
    ],
    [
      "a listed role that is never created",
      (s) => dropLine(s, "CREATE ROLE verify_ro "),
      /verify_ro has no CREATE ROLE/,
    ],
    [
      "a duplicate CREATE ROLE",
      (s) => duplicateLine(s, "CREATE ROLE jobs_rw "),
      /duplicate CREATE ROLE jobs_rw/,
    ],
    [
      "a duplicate list entry",
      (s) => duplicateLine(s, "-- ops_ro "),
      /duplicate list entry ops_ro/,
    ],
    [
      "a CREATE ROLE outside an existence guard",
      (s) => beforeCommit(s, "CREATE ROLE stray_rw LOGIN NOINHERIT;"),
      /CREATE ROLE stray_rw is not guarded by an existence check/,
    ],
    [
      "a membership in a role outside the manifest",
      (s) =>
        beforeCommit(
          s,
          "GRANT pg_write_all_data TO customer_rw WITH INHERIT TRUE, SET FALSE;",
        ),
      /membership grant references a role outside the manifest: pg_write_all_data/,
    ],
    [
      "a membership the list does not document",
      (s) =>
        beforeCommit(
          s,
          "GRANT domain_usage TO domain_usage WITH INHERIT TRUE, SET FALSE;",
        ),
      /memberships differ from the documented list/,
    ],
    [
      "a table-level grant",
      (s) =>
        beforeCommit(
          s,
          "GRANT SELECT ON ALL TABLES IN SCHEMA identity TO domain_usage;",
        ),
      /unrecognised statement: GRANT SELECT ON/,
    ],
    [
      "an ADMIN option",
      (s) =>
        replaceOnce(
          s,
          "GRANT domain_usage TO customer_rw WITH INHERIT TRUE, SET FALSE;",
          "GRANT domain_usage TO customer_rw WITH ADMIN TRUE, INHERIT TRUE, SET FALSE;",
        ),
      /forbidden keyword ADMIN/,
    ],
    [
      "a reserved pg_ role name",
      (s) => s.replaceAll("backup_ro", "pg_backup_ro"),
      /pg_backup_ro uses the reserved pg_ prefix/,
    ],
    [
      "a missing domain schema",
      (s) => dropLine(s, "CREATE SCHEMA IF NOT EXISTS money_core;"),
      /CREATE SCHEMA set differs from domains.json.*missing money_core/,
    ],
    [
      "USAGE granted to a login role",
      (s) =>
        replaceOnce(
          s,
          "rewards, money_core TO domain_usage;",
          "rewards, money_core TO customer_rw;",
        ),
      /USAGE grantee customer_rw is not a group role/,
    ],
    [
      "a drift check whose list differs from the role list",
      (s) =>
        replaceOnce(
          s,
          "('ops_break_glass', false)",
          "('ops_break_glass', true)",
        ),
      /drift check list differs from the documented role list/,
    ],
    [
      "a function owner that can log in",
      (s) =>
        replaceOnce(
          s,
          "CREATE ROLE mirror_fn_owner NOLOGIN NOINHERIT;",
          "CREATE ROLE mirror_fn_owner LOGIN NOINHERIT;",
        ),
      /mirror_fn_owner: LOGIN differs from the documented list/,
    ],
    [
      "an admin function owner that can log in",
      (s) =>
        replaceOnce(
          s,
          `CREATE ROLE ${ADMIN_FUNCTION_OWNER} NOLOGIN NOINHERIT;`,
          `CREATE ROLE ${ADMIN_FUNCTION_OWNER} LOGIN NOINHERIT;`,
        ),
      /admin_fn_owner: LOGIN differs from the documented list/,
    ],
    [
      "USAGE on raw for the admin function owner",
      (s) =>
        replaceOnce(
          s,
          `GRANT USAGE ON SCHEMA sync TO ${ADMIN_FUNCTION_OWNER};`,
          `GRANT USAGE ON SCHEMA raw, sync TO ${ADMIN_FUNCTION_OWNER};`,
        ),
      /admin_fn_owner USAGE schema set differs from the bridge schemas its functions read: missing none; extra raw/,
    ],
    [
      "a drift check that omits the admin function owner",
      (s) => dropLine(s, `('${ADMIN_FUNCTION_OWNER}', false)`),
      /drift check list differs from the documented role list: missing admin_fn_owner:NOLOGIN/,
    ],
    [
      "a public function owner that can log in",
      (s) =>
        replaceOnce(
          s,
          `CREATE ROLE ${PUBLIC_FUNCTION_OWNER} NOLOGIN NOINHERIT;`,
          `CREATE ROLE ${PUBLIC_FUNCTION_OWNER} LOGIN NOINHERIT;`,
        ),
      /public_fn_owner: LOGIN differs from the documented list/,
    ],
    [
      "a drift check that omits the public function owner",
      (s) => dropLine(s, `('${PUBLIC_FUNCTION_OWNER}', false)`),
      /drift check list differs from the documented role list: missing public_fn_owner:NOLOGIN/,
    ],
    [
      "USAGE on sync for the public function owner",
      (s) => beforeCommit(s, `GRANT USAGE ON SCHEMA sync TO ${PUBLIC_FUNCTION_OWNER};`),
      /USAGE grantee public_fn_owner is not a group role/,
    ],
    [
      "a drift check that omits a reverse-mirror role",
      (s) => dropLine(s, "('bridge_reverse', true)"),
      /drift check list differs from the documented role list: missing bridge_reverse:LOGIN/,
    ],
    [
      "a drift check after a GRANT",
      (s) => {
        // Slices, not String.replace, which would read $$ as an escape.
        const block = /-- Drift check:[\s\S]*?\n\$\$;\n/.exec(s)!;
        const rest =
          s.slice(0, block.index) + s.slice(block.index + block[0].length);
        const at = rest.lastIndexOf("\nCOMMIT;");
        return `${rest.slice(0, at)}\n${block[0]}${rest.slice(at)}`;
      },
      /the drift check runs after a GRANT/,
    ],
    [
      "a missing drift check",
      (s) => s.replace(/DO \$\$\nDECLARE[\s\S]*?\n\$\$;\n/, ""),
      /no drift check/,
    ],
  ];

  it.each(mutations)("fails on %s", (_name, mutate, expected) => {
    const mutated = mutate(MANIFEST);
    expect(mutated).not.toBe(MANIFEST);
    const violations = checkManifest(mutated, SCHEMAS);
    expect(violations.join("\n")).toMatch(expected);
  });
});

describe("provider-roles.json", () => {
  it("labels every PlanetScale entry verified, citing the 2026-10-07 preview ledger entry", () => {
    const planetscale = [
      ...PROVIDER.roles,
      ...PROVIDER.memberships,
      PROVIDER.creator_admin_grants,
    ].filter((e) => e.source === "planetscale");
    expect(planetscale.length).toBeGreaterThan(0);
    for (const entry of planetscale) {
      expect(entry.status).toBe("verified");
      expect(entry.evidence).toContain(
        "docs/migration/ledger/entries/2026-10-07-d4p-create-preview-database.md",
      );
    }
  });

  it("names each role once, and never a manifest role", () => {
    const names = PROVIDER.roles.map((r) => r.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n) => LISTED_NAMES.includes(n))).toEqual([]);
  });

  it("gives every entry a source, status and evidence", () => {
    for (const entry of [...PROVIDER.roles, ...PROVIDER.memberships]) {
      expect(["planetscale", "postgresql"]).toContain(entry.source);
      expect(["UNVERIFIED", "verified"]).toContain(entry.status);
      expect(entry.evidence.length).toBeGreaterThan(20);
    }
  });
});

// ---------------------------------------------------------------------------
// PGlite apply proof.

type RoleRow = {
  rolname: string;
  rolsuper: boolean;
  rolinherit: boolean;
  rolcreaterole: boolean;
  rolcreatedb: boolean;
  rolcanlogin: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
  rolconnlimit: number;
  rolvaliduntil: string | null;
  rolconfig: string | null;
};

type MemberRow = {
  role: string;
  member: string;
  admin_option: boolean;
  inherit_option: boolean;
  set_option: boolean;
};

async function snapshot(db: PGlite) {
  const roles = await db.query<RoleRow>(
    `SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb,
            rolcanlogin, rolreplication, rolbypassrls, rolconnlimit,
            rolvaliduntil::text AS rolvaliduntil, rolconfig::text AS rolconfig
       FROM pg_catalog.pg_roles ORDER BY rolname`,
  );
  const members = await db.query<MemberRow>(
    `SELECT r.rolname AS role, m.rolname AS member, a.admin_option,
            a.inherit_option, a.set_option
       FROM pg_catalog.pg_auth_members AS a
       JOIN pg_catalog.pg_roles AS r ON r.oid = a.roleid
       JOIN pg_catalog.pg_roles AS m ON m.oid = a.member
      ORDER BY 1, 2`,
  );
  const schemas = await db.query<{ nspname: string; nspacl: string | null }>(
    `SELECT nspname, nspacl::text AS nspacl FROM pg_catalog.pg_namespace
      WHERE nspname = ANY($1) ORDER BY nspname`,
    [SCHEMAS],
  );
  return { roles: roles.rows, members: members.rows, schemas: schemas.rows };
}

/** The sync bridge's SqlClient contract over PGlite, for its schema applier. */
function bridgeClient(db: PGlite): SqlClient {
  const run = async (
    on: PGlite | Transaction,
    text: string,
    params?: readonly SqlParam[],
  ) => {
    const result = await on.query<Record<string, unknown>>(
      text,
      params === undefined ? [] : [...params],
    );
    return {
      rows: result.rows,
      rowCount: Math.max(result.affectedRows ?? 0, result.rows.length),
    };
  };
  return {
    query: ((text: string, params?: readonly SqlParam[]) =>
      run(db, text, params)) as SqlQueryable["query"],
    transaction: (fn) =>
      db.transaction((tx) =>
        fn({
          query: ((text: string, params?: readonly SqlParam[]) =>
            run(tx, text, params)) as SqlQueryable["query"],
        }),
      ),
  };
}

// psql turns the COMMIT after a failed statement into a rollback; PGlite stops
// at the error and leaves the transaction open, so close it here.
async function apply(db: PGlite): Promise<void> {
  try {
    await db.exec(MANIFEST);
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}

const manifestMemberships = (): MemberRow[] =>
  LISTED.flatMap((r) =>
    r.memberOf.map((group) => ({
      role: group,
      member: r.name,
      admin_option: false,
      inherit_option: true,
      set_option: false,
    })),
  );

const postgresMemberships = (): MemberRow[] =>
  PROVIDER.memberships
    .filter((m) => m.source === "postgresql")
    .map((m) => ({
      role: m.role,
      member: m.member,
      admin_option: false,
      inherit_option: true,
      set_option: true,
    }));

const byPair = (a: MemberRow, b: MemberRow) =>
  `${a.role}\u0000${a.member}`.localeCompare(`${b.role}\u0000${b.member}`);

describe("roles.sql on PostgreSQL 18 as the bootstrap superuser", () => {
  const db = new PGlite();
  let first: Awaited<ReturnType<typeof snapshot>>;
  let second: Awaited<ReturnType<typeof snapshot>>;

  beforeAll(async () => {
    await apply(db);
    first = await snapshot(db);
    await apply(db);
    second = await snapshot(db);
  });
  afterAll(async () => {
    await db.close();
  });

  it("is idempotent: a second apply changes no role, membership or schema ACL", () => {
    expect(second).toEqual(first);
  });

  it("leaves only manifest roles and allowlisted provider roles", () => {
    const allowlisted = new Set(PROVIDER.roles.map((r) => r.name));
    const extra = first.roles
      .map((r) => r.rolname)
      .filter((n) => !LISTED_NAMES.includes(n) && !allowlisted.has(n));
    expect(extra).toEqual([]);
  });

  it("PGlite PostgreSQL 18 predefined roles are exactly the postgresql allowlist", () => {
    const predefined = first.roles
      .map((r) => r.rolname)
      .filter((n) => n.startsWith("pg_"));
    const allowlisted = PROVIDER.roles
      .filter((r) => r.source === "postgresql")
      .map((r) => r.name);
    for (const name of predefined) {
      expect(allowlisted, name).toContain(name);
    }
    expect(allowlisted).toContain("pg_signal_autovacuum_worker");
    const pgliteMissing = allowlisted.filter((n) => !predefined.includes(n));
    expect(pgliteMissing).toEqual([]);
  });

  it("gives every manifest role only its listed login attribute", () => {
    for (const listed of LISTED) {
      const row = first.roles.find((r) => r.rolname === listed.name);
      expect(row, listed.name).toEqual({
        rolname: listed.name,
        rolsuper: false,
        rolinherit: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: listed.login,
        rolreplication: false,
        rolbypassrls: false,
        rolconnlimit: -1,
        rolvaliduntil: null,
        rolconfig: null,
      });
    }
  });

  it("creates both reverse-mirror roles with no elevated attribute, and the function owner without LOGIN", () => {
    const rows = first.roles.filter((r) => REVERSE_ROLES.includes(r.rolname));
    expect(rows.map((r) => r.rolname).sort()).toEqual(
      [...REVERSE_ROLES].sort(),
    );
    for (const row of rows) {
      expect(row, row.rolname).toMatchObject({
        rolsuper: false,
        rolinherit: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
        rolbypassrls: false,
        rolcanlogin: row.rolname === "bridge_reverse",
      });
    }
  });

  it("creates exactly the listed memberships, inherited and without SET or ADMIN", () => {
    expect([...first.members].sort(byPair)).toEqual(
      [...manifestMemberships(), ...postgresMemberships()].sort(byPair),
    );
  });

  it("grants USAGE on raw only to bridge_rw and erasure_orchestrator, and on sync also to the admin function owner", async () => {
    const readers: Record<string, Set<string>> = {
      raw: new Set(["bridge_rw", "erasure_orchestrator"]),
      sync: new Set(["bridge_rw", "erasure_orchestrator", ADMIN_FUNCTION_OWNER]),
    };
    for (const listed of LISTED) {
      for (const schema of BRIDGE_SCHEMAS) {
        const { rows } = await db.query<{ usage: boolean; create: boolean }>(
          `SELECT has_schema_privilege($1, $2, 'USAGE') AS usage,
                  has_schema_privilege($1, $2, 'CREATE') AS create`,
          [listed.name, schema],
        );
        expect(rows[0], `${listed.name} on ${schema}`).toEqual({
          usage: readers[schema]!.has(listed.name),
          create: false,
        });
      }
    }
  });

  it("grants every manifest role USAGE on each domain schema and nothing more", async () => {
    await db.exec("BEGIN; CREATE TABLE identity.grant_probe (id integer);");
    try {
      for (const listed of LISTED) {
        for (const schema of SCHEMAS) {
          const { rows } = await db.query<{ usage: boolean; create: boolean }>(
            `SELECT has_schema_privilege($1, $2, 'USAGE') AS usage,
                    has_schema_privilege($1, $2, 'CREATE') AS create`,
            [listed.name, schema],
          );
          expect(rows[0], `${listed.name} on ${schema}`).toEqual({
            usage: true,
            create: false,
          });
        }
        const { rows } = await db.query<{ any: boolean }>(
          `SELECT has_table_privilege($1, 'identity.grant_probe',
                  'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS any`,
          [listed.name],
        );
        expect(rows[0]!.any, listed.name).toBe(false);
      }
    } finally {
      await db.exec("ROLLBACK");
    }
  });

  it("leaves PUBLIC's database and schema public defaults until D1 final (#3026)", async () => {
    for (const listed of LISTED) {
      const { rows } = await db.query(
        `SELECT has_database_privilege($1, current_database(), 'CONNECT') AS connect,
                has_database_privilege($1, current_database(), 'TEMPORARY') AS temporary,
                has_database_privilege($1, current_database(), 'CREATE') AS create_database,
                has_schema_privilege($1, 'public', 'USAGE') AS public_usage,
                has_schema_privilege($1, 'public', 'CREATE') AS public_create`,
        [listed.name],
      );
      expect(rows[0], listed.name).toEqual({
        connect: true,
        temporary: true,
        create_database: false,
        public_usage: true,
        public_create: false,
      });
    }
  });

  it("grants bridge_rw table privileges once the objects exist", async () => {
    // The bridge's own sync and raw tables, as its init creates them, so every
    // column the generated grants name exists (the admin function owner's
    // column grants on sync.checkpoint and sync.checkpoint_history included).
    const local = new PGlite();
    try {
      await apply(local);
      await applySyncSchema(bridgeClient(local));
      await apply(local);
      const { rows } = await local.query<{
        sel: boolean;
        ins: boolean;
        upd: boolean;
        del: boolean;
      }>(
        `SELECT has_table_privilege('bridge_rw', 'sync.checkpoint', 'SELECT') AS sel,
                has_table_privilege('bridge_rw', 'sync.checkpoint', 'INSERT') AS ins,
                has_table_privilege('bridge_rw', 'sync.checkpoint', 'UPDATE') AS upd,
                has_table_privilege('bridge_rw', 'sync.checkpoint', 'DELETE') AS del`,
      );
      expect(rows[0]).toEqual({
        sel: true,
        ins: true,
        upd: true,
        del: false,
      });
      const owner = await local.query<{ state: boolean; table: boolean }>(
        `SELECT has_column_privilege($1, 'sync.checkpoint', 'state', 'SELECT') AS state,
                has_table_privilege($1, 'sync.checkpoint', 'SELECT') AS table`,
        [ADMIN_FUNCTION_OWNER],
      );
      expect(owner.rows[0]).toEqual({ state: true, table: false });
    } finally {
      await local.close();
    }
  });

  it("rejects the pg_ prefix, which is why the backup role is backup_ro", async () => {
    await expect(db.exec("CREATE ROLE pg_backup_ro LOGIN")).rejects.toThrow(
      /reserved/,
    );
  });
});

describe("roles.sql over pre-existing roles", () => {
  it("refuses to adopt a role that holds an elevated attribute, and rolls back", async () => {
    const db = new PGlite();
    try {
      await db.exec("CREATE ROLE customer_rw LOGIN NOINHERIT CREATEDB");
      await expect(apply(db)).rejects.toThrow(
        /existing roles differ from the manifest: customer_rw/,
      );
      const { rows } = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_catalog.pg_roles WHERE rolname = ANY($1)`,
        [LISTED_NAMES],
      );
      expect(rows[0]!.n).toBe(1);
    } finally {
      await db.close();
    }
  });

  it("refuses to adopt a role that is a member of a role outside the manifest", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE verify_ro LOGIN NOINHERIT; GRANT pg_write_all_data TO verify_ro;",
      );
      await expect(apply(db)).rejects.toThrow(
        /existing roles differ from the manifest: verify_ro/,
      );
    } finally {
      await db.close();
    }
  });

  it("refuses to adopt a manifest membership with other options, and leaves them unchanged", async () => {
    // A re-GRANT with INHERIT and SET rewrites an existing membership's
    // options, so the drift check must see them before any GRANT runs.
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE domain_usage NOLOGIN NOINHERIT;
        CREATE ROLE customer_rw LOGIN NOINHERIT;
        GRANT domain_usage TO customer_rw WITH INHERIT FALSE, SET TRUE;
      `);
      await expect(apply(db)).rejects.toThrow(
        /existing roles differ from the manifest: customer_rw/,
      );
      const { members } = await snapshot(db);
      expect([...members].sort(byPair)).toEqual(
        [
          ...postgresMemberships(),
          {
            role: "domain_usage",
            member: "customer_rw",
            admin_option: false,
            inherit_option: false,
            set_option: true,
          },
        ].sort(byPair),
      );
    } finally {
      await db.close();
    }
  });

  it("adopts existing reverse-mirror roles that match the manifest", async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE ROLE domain_usage NOLOGIN NOINHERIT;
        CREATE ROLE bridge_reverse LOGIN NOINHERIT;
        CREATE ROLE mirror_fn_owner NOLOGIN NOINHERIT;
        GRANT domain_usage TO bridge_reverse WITH INHERIT TRUE, SET FALSE;
      `);
      await apply(db);
      const { members } = await snapshot(db);
      expect(
        members.filter((m) => REVERSE_ROLES.includes(m.member)).sort(byPair),
      ).toEqual(
        manifestMemberships()
          .filter((m) => REVERSE_ROLES.includes(m.member))
          .sort(byPair),
      );
    } finally {
      await db.close();
    }
  });

  it.each([
    [
      "a function owner that can log in",
      "CREATE ROLE mirror_fn_owner LOGIN NOINHERIT",
      "mirror_fn_owner",
    ],
    [
      "a consumer that bypasses row security",
      "CREATE ROLE bridge_reverse LOGIN NOINHERIT BYPASSRLS",
      "bridge_reverse",
    ],
    [
      "a function owner that inherits by default",
      "CREATE ROLE mirror_fn_owner NOLOGIN INHERIT",
      "mirror_fn_owner",
    ],
    [
      "an admin function owner that can log in",
      "CREATE ROLE admin_fn_owner LOGIN NOINHERIT",
      "admin_fn_owner",
    ],
    [
      "a public function owner that can log in",
      "CREATE ROLE public_fn_owner LOGIN NOINHERIT",
      "public_fn_owner",
    ],
    [
      "a consumer that is a member of pg_read_all_data",
      "CREATE ROLE bridge_reverse LOGIN NOINHERIT; GRANT pg_read_all_data TO bridge_reverse",
      "bridge_reverse",
    ],
  ])("refuses to adopt %s", async (_name, setup, role) => {
    const db = new PGlite();
    try {
      await db.exec(setup);
      await expect(apply(db)).rejects.toThrow(
        new RegExp(`existing roles differ from the manifest: ${role}$`),
      );
    } finally {
      await db.close();
    }
  });

  it("refuses a login on ops_break_glass outside a break-glass", async () => {
    const db = new PGlite();
    try {
      await db.exec("CREATE ROLE ops_break_glass LOGIN NOINHERIT");
      await expect(apply(db)).rejects.toThrow(
        /existing roles differ from the manifest: ops_break_glass/,
      );
    } finally {
      await db.close();
    }
  });
});

// The 2026-10-07 gogocash-preview snapshot observed the default postgres role
// as a non-superuser creator. This applies the manifest as a CREATEROLE role
// that owns the database, and records the creator ADMIN grants PostgreSQL 16+
// adds.
describe("roles.sql applied by a non-superuser creator", () => {
  const db = new PGlite();
  let first: Awaited<ReturnType<typeof snapshot>>;
  let second: Awaited<ReturnType<typeof snapshot>>;

  beforeAll(async () => {
    await db.exec(`
      CREATE ROLE provider_admin LOGIN CREATEROLE;
      DO $$ BEGIN
        EXECUTE format('ALTER DATABASE %I OWNER TO provider_admin', current_database());
      END $$;
    `);
    await db.exec("SET ROLE provider_admin");
    await apply(db);
    first = await snapshot(db);
    await apply(db);
    second = await snapshot(db);
    await db.exec("RESET ROLE");
  });
  afterAll(async () => {
    await db.close();
  });

  it("applies twice without a superuser", () => {
    expect(second).toEqual(first);
    for (const listed of LISTED) {
      expect(first.roles.find((r) => r.rolname === listed.name)?.rolsuper).toBe(
        false,
      );
    }
  });

  it("adds one creator ADMIN grant per manifest role, as provider-roles.json records", () => {
    const creator = first.members.filter((m) => m.member === "provider_admin");
    expect(creator.map((m) => m.role).sort()).toEqual([...LISTED_NAMES].sort());
    for (const grant of creator) {
      expect(grant).toMatchObject({
        admin_option: true,
        inherit_option: false,
        set_option: false,
      });
    }
    expect(PROVIDER.creator_admin_grants).toMatchObject({
      member: "postgres",
      status: "verified",
      applies_to: "every role roles.sql creates",
    });
  });

  it("otherwise creates the same memberships as the superuser apply", () => {
    const rest = first.members.filter((m) => m.member !== "provider_admin");
    expect([...rest].sort(byPair)).toEqual(
      [...manifestMemberships(), ...postgresMemberships()].sort(byPair),
    );
  });
});
