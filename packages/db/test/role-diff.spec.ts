import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, describe, expect, it } from "vitest";

import { main } from "../src/cli/role-diff.ts";
import {
  diffRoles,
  formatRoleDiff,
  parseProviderRoles,
  parseRoleManifest,
  parseRoleSnapshot,
  RoleDiffError,
  SNAPSHOT_QUERY,
} from "../src/roles/role-diff.ts";

// The G3 role diff (#3024): the manifest parser, the value-free diff against
// a pg_roles / pg_auth_members snapshot, the CLI, and the snapshot query run
// on real Postgres (PGlite 0.3.16 is PostgreSQL 17.5).

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURES = join(import.meta.dirname, "role-diff-fixtures");
const MANIFEST_FILE = join(FIXTURES, "manifest.sql");
const PROVIDERS_FILE = join(FIXTURES, "providers.json");
const SNAPSHOT_FILE = join(FIXTURES, "snapshot.json");
const COMMITTED_MANIFEST = join(ROOT, "roles/roles.sql");
const COMMITTED_PROVIDERS = join(ROOT, "roles/provider-roles.json");

const manifestSql = readFileSync(MANIFEST_FILE, "utf8");
const readJson = (file: string): unknown =>
  JSON.parse(readFileSync(file, "utf8"));

interface SnapshotRow {
  rolname: string;
  rolsuper: boolean;
  rolinherit: boolean;
  rolcreaterole: boolean;
  rolcreatedb: boolean;
  rolcanlogin: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
  rolconnlimit: number;
  rolvaliduntil_state: "unset" | "past" | "future";
}
interface SnapshotMembership {
  role: string;
  member: string;
  admin_option: boolean;
  inherit_option: boolean;
  set_option: boolean;
}
interface SnapshotJson {
  snapshot_version: number;
  roles: SnapshotRow[];
  memberships: SnapshotMembership[];
}

/** A fresh, mutable copy of the clean fixture snapshot. */
const snapshotJson = (): SnapshotJson =>
  readJson(SNAPSHOT_FILE) as SnapshotJson;

const loginRole = (rolname: string): SnapshotRow => ({
  rolname,
  rolsuper: false,
  rolinherit: true,
  rolcreaterole: false,
  rolcreatedb: false,
  rolcanlogin: true,
  rolreplication: false,
  rolbypassrls: false,
  rolconnlimit: -1,
  rolvaliduntil_state: "unset",
});

const grant = (
  role: string,
  member: string,
  options: Partial<SnapshotMembership> = {},
): SnapshotMembership => ({
  role,
  member,
  admin_option: false,
  inherit_option: true,
  set_option: true,
  ...options,
});

function diffOf(snapshot: SnapshotJson) {
  return diffRoles(
    parseRoleManifest(manifestSql),
    parseRoleSnapshot(snapshot),
    parseProviderRoles(readJson(PROVIDERS_FILE)),
  );
}

function errorOf(run: () => unknown): RoleDiffError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(RoleDiffError);
    return error as RoleDiffError;
  }
  throw new Error("expected a RoleDiffError");
}

const ALL_OFF = {
  SUPERUSER: false,
  CREATEDB: false,
  CREATEROLE: false,
  INHERIT: true,
  LOGIN: false,
  REPLICATION: false,
  BYPASSRLS: false,
};

describe("parseRoleManifest", () => {
  it("reads roles, attributes and memberships from idempotent SQL", () => {
    const manifest = parseRoleManifest(manifestSql);
    expect(manifest.roles).toEqual([
      {
        name: "app_read",
        attributes: ALL_OFF,
        connectionLimit: -1,
        validUntil: false,
      },
      {
        name: "app_write",
        attributes: ALL_OFF,
        connectionLimit: -1,
        validUntil: false,
      },
      {
        name: "customer_rw",
        attributes: { ...ALL_OFF, INHERIT: false, LOGIN: true },
        connectionLimit: 12,
        validUntil: false,
      },
      {
        name: "ops_break_glass",
        attributes: { ...ALL_OFF, INHERIT: false },
        connectionLimit: -1,
        validUntil: false,
      },
      {
        name: "verify_ro",
        attributes: { ...ALL_OFF, LOGIN: true },
        connectionLimit: -1,
        validUntil: false,
      },
    ]);
    // INHERIT defaults to the member's INHERIT attribute when the grant is
    // made (PostgreSQL 16+), so ops_break_glass (NOINHERIT) gets false and
    // customer_rw gets true only because its grant says WITH INHERIT TRUE.
    expect(manifest.memberships).toEqual([
      {
        role: "app_read",
        member: "app_write",
        admin: false,
        inherit: true,
        set: true,
      },
      {
        role: "app_read",
        member: "verify_ro",
        admin: false,
        inherit: true,
        set: true,
      },
      {
        role: "app_write",
        member: "customer_rw",
        admin: false,
        inherit: true,
        set: true,
      },
      {
        role: "app_write",
        member: "ops_break_glass",
        admin: true,
        inherit: false,
        set: true,
      },
      {
        role: "pg_read_all_stats",
        member: "verify_ro",
        admin: false,
        inherit: true,
        set: true,
      },
    ]);
  });

  it("refuses a password and never echoes it", () => {
    const error = errorOf(() =>
      parseRoleManifest(
        "CREATE ROLE app LOGIN PASSWORD 'hunter2-not-a-real-one';",
      ),
    );
    expect(error.code).toBe("MANIFEST_INVALID");
    expect(error.message).toContain("PASSWORD");
    expect(error.message).not.toContain("hunter2");
  });

  it("refuses a duplicate role", () => {
    const error = errorOf(() =>
      parseRoleManifest("CREATE ROLE app NOLOGIN;\nCREATE ROLE app LOGIN;"),
    );
    expect(error.message).toMatch(/DUPLICATE.*app/);
  });

  it("refuses a reserved pg_ name, as Postgres does", () => {
    const error = errorOf(() =>
      parseRoleManifest("CREATE ROLE pg_backup_ro LOGIN;"),
    );
    expect(error.message).toMatch(/RESERVED.*pg_backup_ro/);
  });

  it("fails closed on SQL it cannot read statically", () => {
    expect(
      errorOf(() =>
        parseRoleManifest(
          "DO $$ BEGIN EXECUTE format('CREATE ROLE %I', 'app'); END $$;",
        ),
      ).message,
    ).toMatch(/DYNAMIC_SQL/);
    expect(
      errorOf(() =>
        parseRoleManifest("SELECT 'CREATE ROLE app' WHERE true \\gexec"),
      ).message,
    ).toMatch(/PSQL_META/);
    expect(
      errorOf(() => parseRoleManifest("-- nothing here\n")).message,
    ).toMatch(/NO_ROLES/);
  });

  it("refuses a grant to a role the manifest does not create", () => {
    expect(
      errorOf(() =>
        parseRoleManifest("CREATE ROLE app NOLOGIN;\nGRANT app TO stranger;"),
      ).message,
    ).toMatch(/UNKNOWN_ROLE.*stranger/);
  });
});

describe("parseRoleSnapshot and parseProviderRoles", () => {
  it("refuses a snapshot carrying a password column, without echoing it", () => {
    const snapshot = snapshotJson();
    (snapshot.roles[0] as unknown as Record<string, unknown>).rolpassword =
      "SCRAM-SHA-256$4096:not-a-real-hash";
    const error = errorOf(() => parseRoleSnapshot(snapshot));
    expect(error.code).toBe("SNAPSHOT_INVALID");
    expect(error.message).toContain("rolpassword");
    expect(error.message).not.toContain("SCRAM");
  });

  it("refuses duplicate roles and memberships of unknown roles", () => {
    const duplicate = snapshotJson();
    duplicate.roles.push(loginRole("verify_ro"));
    expect(errorOf(() => parseRoleSnapshot(duplicate)).message).toMatch(
      /DUPLICATE.*verify_ro/,
    );
    const dangling = snapshotJson();
    dangling.memberships.push(grant("app_read", "ghost"));
    expect(errorOf(() => parseRoleSnapshot(dangling)).message).toMatch(
      /UNKNOWN_ROLE.*ghost/,
    );
  });

  it("needs every allowlist entry labelled, unique and known", () => {
    const base = readJson(PROVIDERS_FILE) as {
      roles: Record<string, unknown>[];
      memberships: Record<string, unknown>[];
    };
    const unlabelled = structuredClone(base);
    delete unlabelled.roles[0]!.status;
    expect(errorOf(() => parseProviderRoles(unlabelled)).message).toMatch(
      /^PROVIDERS_INVALID roles\[0\] missing key status/,
    );
    const duplicate = structuredClone(base);
    duplicate.roles.push({ ...base.roles[0]! });
    expect(errorOf(() => parseProviderRoles(duplicate)).message).toMatch(
      /DUPLICATE_ROLE postgres/,
    );
    const dangling = structuredClone(base);
    dangling.memberships[0]!.member = "stray_console_role";
    expect(errorOf(() => parseProviderRoles(dangling)).message).toMatch(
      /UNKNOWN_ROLE stray_console_role/,
    );
    const widened = structuredClone(base);
    widened.memberships[0]!.options = "any";
    expect(errorOf(() => parseProviderRoles(widened)).message).toMatch(
      /unknown key options/,
    );
  });

  it("refuses an allowlist that also names a manifest role", () => {
    const overlap = structuredClone(readJson(PROVIDERS_FILE)) as {
      roles: Record<string, unknown>[];
    };
    overlap.roles.push({
      name: "verify_ro",
      source: "provider",
      status: "UNVERIFIED",
    });
    expect(
      errorOf(() =>
        diffRoles(
          parseRoleManifest(manifestSql),
          parseRoleSnapshot(snapshotJson()),
          parseProviderRoles(overlap),
        ),
      ).message,
    ).toMatch(/ALLOWLIST_OVERLAP verify_ro/);
  });
});

describe("diffRoles fixtures", () => {
  it("passes a snapshot that matches the manifest", () => {
    const diff = diffOf(snapshotJson());
    expect(diff.ok).toBe(true);
    expect(diff.missingRoles).toEqual([]);
    expect(diff.extraRoles).toEqual([]);
    expect(diff.attributeDrift).toEqual([]);
    expect(diff.missingMemberships).toEqual([]);
    expect(diff.extraMemberships).toEqual([]);
    expect(diff.membershipDrift).toEqual([]);
    expect(diff.allowlistedRoles.map((role) => role.name)).toEqual([
      "pg_monitor",
      "pg_read_all_settings",
      "pg_read_all_stats",
      "pg_signal_backend",
      "pg_stat_scan_tables",
      "postgres",
    ]);
    expect(diff.counts).toEqual({
      manifestRoles: 5,
      manifestMemberships: 5,
      observedRoles: 11,
      observedMemberships: 8,
      allowlistedRoles: 6,
      allowlistedMemberships: 3,
      creatorAdminGrants: 0,
    });
  });

  it("reports a missing role and its missing memberships", () => {
    const snapshot = snapshotJson();
    snapshot.roles = snapshot.roles.filter(
      (role) => role.rolname !== "verify_ro",
    );
    snapshot.memberships = snapshot.memberships.filter(
      (row) => row.member !== "verify_ro",
    );
    const diff = diffOf(snapshot);
    expect(diff.ok).toBe(false);
    expect(diff.missingRoles).toEqual(["verify_ro"]);
    expect(diff.missingMemberships).toEqual([
      { role: "app_read", member: "verify_ro" },
      { role: "pg_read_all_stats", member: "verify_ro" },
    ]);
  });

  it("fails an unknown extra role", () => {
    const snapshot = snapshotJson();
    snapshot.roles.push(loginRole("stray_console_role"));
    const diff = diffOf(snapshot);
    expect(diff.ok).toBe(false);
    expect(diff.extraRoles).toEqual(["stray_console_role"]);
  });

  it("passes an allowlisted provider extra and names its label", () => {
    const snapshot = snapshotJson();
    snapshot.roles.push(loginRole("provider_internal_fixture"));
    const diff = diffOf(snapshot);
    expect(diff.ok).toBe(true);
    expect(diff.extraRoles).toEqual([]);
    expect(
      diff.allowlistedRoles.filter((role) => role.source === "provider"),
    ).toEqual([
      { name: "postgres", source: "provider", status: "UNVERIFIED" },
      {
        name: "provider_internal_fixture",
        source: "provider",
        status: "UNVERIFIED",
      },
    ]);
  });

  it("reports attribute drift by attribute name", () => {
    const snapshot = snapshotJson();
    const appWrite = snapshot.roles.find(
      (role) => role.rolname === "app_write",
    )!;
    appWrite.rolcreaterole = true;
    const customer = snapshot.roles.find(
      (role) => role.rolname === "customer_rw",
    )!;
    customer.rolconnlimit = -1;
    customer.rolvaliduntil_state = "future";
    const diff = diffOf(snapshot);
    expect(diff.ok).toBe(false);
    expect(diff.attributeDrift).toEqual([
      {
        role: "app_write",
        attribute: "CREATEROLE",
        expected: "NOCREATEROLE",
        observed: "CREATEROLE",
      },
      {
        role: "customer_rw",
        attribute: "CONNECTION LIMIT",
        expected: "12",
        observed: "-1",
      },
      {
        role: "customer_rw",
        attribute: "VALID UNTIL",
        expected: "unset",
        observed: "future",
      },
    ]);
  });

  it("accepts a VALID UNTIL already past only on a role that stays NOLOGIN", () => {
    // PostgreSQL cannot unset VALID UNTIL, so a closed break-glass leaves
    // ops_break_glass NOLOGIN with a bound in the past.
    const closed = snapshotJson();
    closed.roles.find(
      (role) => role.rolname === "ops_break_glass",
    )!.rolvaliduntil_state = "past";
    const closedDiff = diffOf(closed);
    expect(closedDiff.ok).toBe(true);
    expect(closedDiff.attributeDrift).toEqual([]);
    expect(closedDiff.expiredValidUntil).toEqual(["ops_break_glass"]);
    expect(formatRoleDiff(closedDiff)).toContain(
      "role-diff: expired VALID UNTIL on NOLOGIN role ops_break_glass (accepted)",
    );

    const open = snapshotJson();
    const glass = open.roles.find(
      (role) => role.rolname === "ops_break_glass",
    )!;
    glass.rolvaliduntil_state = "past";
    glass.rolcanlogin = true;
    const pending = snapshotJson();
    pending.roles.find(
      (role) => role.rolname === "ops_break_glass",
    )!.rolvaliduntil_state = "future";
    const service = snapshotJson();
    service.roles.find(
      (role) => role.rolname === "customer_rw",
    )!.rolvaliduntil_state = "past";
    for (const [snapshot, role, observed] of [
      [open, "ops_break_glass", "past"],
      [pending, "ops_break_glass", "future"],
      [service, "customer_rw", "past"],
    ] as const) {
      const diff = diffOf(snapshot);
      expect(diff.ok).toBe(false);
      expect(diff.expiredValidUntil).toEqual([]);
      expect(diff.attributeDrift).toContainEqual({
        role,
        attribute: "VALID UNTIL",
        expected: "unset",
        observed,
      });
    }
  });

  it("refuses a snapshot that carries the VALID UNTIL timestamp", () => {
    const snapshot = snapshotJson();
    (
      snapshot.roles[0] as unknown as Record<string, unknown>
    ).rolvaliduntil_state = "2030-01-01 00:00:00+00";
    const error = errorOf(() => parseRoleSnapshot(snapshot));
    expect(error.message).toMatch(
      /rolvaliduntil_state is not unset, past or future/,
    );
    expect(error.message).not.toContain("2030");
  });

  it("reports membership drift: extra, missing and option changes", () => {
    const snapshot = snapshotJson();
    snapshot.memberships = snapshot.memberships.filter(
      (row) => !(row.role === "app_read" && row.member === "app_write"),
    );
    snapshot.memberships.push(grant("app_write", "verify_ro"));
    snapshot.memberships.find(
      (row) => row.member === "ops_break_glass",
    )!.admin_option = false;
    const diff = diffOf(snapshot);
    expect(diff.ok).toBe(false);
    expect(diff.missingMemberships).toEqual([
      { role: "app_read", member: "app_write" },
    ]);
    expect(diff.extraMemberships).toEqual([
      { role: "app_write", member: "verify_ro" },
    ]);
    expect(diff.membershipDrift).toEqual([
      {
        role: "app_write",
        member: "ops_break_glass",
        option: "ADMIN",
        expected: true,
        observed: false,
      },
    ]);
  });

  it("allows the creator's ADMIN grant on a manifest role, nothing wider", () => {
    // A non-superuser with CREATEROLE that creates a role is granted it back
    // WITH ADMIN OPTION, INHERIT FALSE, SET FALSE (PostgreSQL 16+).
    const creatorShape = {
      admin_option: true,
      inherit_option: false,
      set_option: false,
    };
    const held = snapshotJson();
    held.memberships.push(grant("customer_rw", "postgres", creatorShape));
    const heldDiff = diffOf(held);
    expect(heldDiff.ok).toBe(true);
    expect(heldDiff.creatorAdminGrants).toEqual([
      { role: "customer_rw", member: "postgres" },
    ]);

    const widened = snapshotJson();
    widened.memberships.push(
      grant("customer_rw", "postgres", {
        ...creatorShape,
        inherit_option: true,
      }),
    );
    expect(diffOf(widened).extraMemberships).toEqual([
      { role: "customer_rw", member: "postgres" },
    ]);

    const escalated = snapshotJson();
    escalated.memberships.push(grant("postgres", "customer_rw"));
    escalated.memberships.push(grant("pg_write_all_data", "verify_ro"));
    escalated.roles.push({
      ...loginRole("pg_write_all_data"),
      rolcanlogin: false,
    });
    const escalatedDiff = diffOf(escalated);
    expect(escalatedDiff.ok).toBe(false);
    expect(escalatedDiff.extraRoles).toEqual([]);
    expect(escalatedDiff.extraMemberships).toEqual([
      { role: "pg_write_all_data", member: "verify_ro" },
      { role: "postgres", member: "customer_rw" },
    ]);
  });

  it("formats names, attribute names and counts only", () => {
    const snapshot = snapshotJson();
    snapshot.roles.push(loginRole("stray_console_role"));
    snapshot.roles.find((role) => role.rolname === "app_write")!.rolcreaterole =
      true;
    snapshot.memberships.push(grant("app_write", "verify_ro"));
    expect(formatRoleDiff(diffOf(snapshot))).toEqual([
      "role-diff: FAIL",
      "role-diff: manifest 5 roles, 5 memberships; observed 12 roles (6 allowlisted), 9 memberships (3 allowlisted, 0 creator admin grants)",
      "role-diff: extra role stray_console_role",
      "role-diff: attribute drift app_write CREATEROLE (manifest NOCREATEROLE)",
      "role-diff: extra membership verify_ro in app_write",
      "role-diff: allowlisted role postgres (provider, UNVERIFIED)",
    ]);
  });
});

describe("role-diff CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "role-diff-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function run(argv: string[], stdin?: string) {
    const out: string[] = [];
    const err: string[] = [];
    const code = main(argv, {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      ...(stdin === undefined ? {} : { stdin: () => stdin }),
    });
    return { code, out, err };
  }
  const fixtureArgs = [
    "--manifest",
    MANIFEST_FILE,
    "--providers",
    PROVIDERS_FILE,
  ];

  it("exits 0 on a match and 1 on drift", () => {
    const pass = run([...fixtureArgs, "--snapshot", SNAPSHOT_FILE]);
    expect(pass.err).toEqual([]);
    expect(pass.code).toBe(0);
    expect(pass.out[0]).toBe("role-diff: PASS");

    const drifted = snapshotJson();
    drifted.roles.push(loginRole("stray_console_role"));
    const file = join(dir, "drifted.json");
    writeFileSync(file, JSON.stringify(drifted));
    const fail = run([...fixtureArgs, "--snapshot", file]);
    expect(fail.code).toBe(1);
    expect(fail.out).toContain("role-diff: extra role stray_console_role");
  });

  it("reads the snapshot from stdin and prints JSON with input digests", () => {
    const result = run(
      [...fixtureArgs, "--snapshot", "-", "--json"],
      readFileSync(SNAPSHOT_FILE, "utf8"),
    );
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n")) as Record<string, unknown>;
    expect(report.result).toBe("PASS");
    expect(report.inputs).toEqual({
      manifest_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      providers_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      snapshot_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(report.extra_roles).toEqual([]);
    expect(report.expired_valid_until).toEqual([]);
  });

  it("exits 2 on usage and input errors without echoing input", () => {
    expect(run(fixtureArgs).code).toBe(2);
    const leaky = snapshotJson();
    (leaky.roles[0] as unknown as Record<string, unknown>).rolpassword =
      "md5-not-a-real-hash";
    const file = join(dir, "leaky.json");
    writeFileSync(file, JSON.stringify(leaky));
    const result = run([...fixtureArgs, "--snapshot", file]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toContain("rolpassword");
    expect(result.err.join("\n")).not.toContain("md5-not");
  });

  it("prints the snapshot query", () => {
    const result = run(["--print-query"]);
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toBe(SNAPSHOT_QUERY.trimEnd());
  });
});

describe("snapshot query on PostgreSQL 17", () => {
  const db = new PGlite();
  afterAll(async () => {
    await db.close();
  });

  async function observe() {
    const result = await db.query<{ snapshot: unknown }>(SNAPSHOT_QUERY);
    return parseRoleSnapshot(result.rows[0]!.snapshot);
  }
  // The committed allowlist lists every PGlite 17.5 predefined role, plus
  // Postgres 18's pg_signal_autovacuum_worker (absent here). Extra
  // allowlisted names that this engine does not observe are not a failure.
  const providers = () => parseProviderRoles(readJson(COMMITTED_PROVIDERS));

  it("agrees with the parser after the manifest is applied twice", async () => {
    await db.exec(manifestSql);
    await db.exec(manifestSql);
    const diff = diffRoles(
      parseRoleManifest(manifestSql),
      await observe(),
      providers(),
    );
    expect(diff.extraRoles).toEqual([]);
    expect(diff.attributeDrift).toEqual([]);
    expect(diff.membershipDrift).toEqual([]);
    expect(diff.missingMemberships).toEqual([]);
    expect(diff.extraMemberships).toEqual([]);
    expect(diff.ok).toBe(true);
  });

  it("sees drift made on the live catalog", async () => {
    await db.exec(`
      ALTER ROLE app_write CREATEROLE;
      CREATE ROLE stray_console_role LOGIN;
      REVOKE app_read FROM verify_ro;
    `);
    const diff = diffRoles(
      parseRoleManifest(manifestSql),
      await observe(),
      providers(),
    );
    expect(diff.ok).toBe(false);
    expect(diff.extraRoles).toEqual(["stray_console_role"]);
    expect(diff.attributeDrift).toEqual([
      {
        role: "app_write",
        attribute: "CREATEROLE",
        expected: "NOCREATEROLE",
        observed: "CREATEROLE",
      },
    ]);
    expect(diff.missingMemberships).toEqual([
      { role: "app_read", member: "verify_ro" },
    ]);
  });
});

describe("committed manifest and allowlist", () => {
  const manifest = () =>
    parseRoleManifest(readFileSync(COMMITTED_MANIFEST, "utf8"));
  const providers = () => parseProviderRoles(readJson(COMMITTED_PROVIDERS));

  it("parse, with every PlanetScale entry labelled UNVERIFIED", () => {
    expect(manifest().roles.length).toBeGreaterThan(0);
    const allowlist = providers();
    expect(allowlist.roles.map((role) => role.name)).toContain("postgres");
    const planetscale = [
      ...allowlist.roles,
      ...allowlist.memberships,
      ...(allowlist.creatorAdminGrants ? [allowlist.creatorAdminGrants] : []),
    ].filter((entry) => entry.source === "planetscale");
    expect(planetscale.length).toBeGreaterThan(0);
    for (const entry of planetscale) expect(entry.status).toBe("UNVERIFIED");
  });

  it("diff clean on PostgreSQL 17 when a superuser applies roles.sql", async () => {
    const db = new PGlite();
    try {
      await db.exec(readFileSync(COMMITTED_MANIFEST, "utf8"));
      const result = await db.query<{ snapshot: unknown }>(SNAPSHOT_QUERY);
      const diff = diffRoles(
        manifest(),
        parseRoleSnapshot(result.rows[0]!.snapshot),
        providers(),
      );
      expect(
        formatRoleDiff(diff).filter(
          (line) => !line.includes("allowlisted role"),
        ),
      ).toEqual([
        "role-diff: PASS",
        expect.stringMatching(/^role-diff: manifest \d+ roles/),
      ]);
      expect(diff.ok).toBe(true);
    } finally {
      await db.close();
    }
  });

  const snapshotOf = async (db: PGlite) =>
    parseRoleSnapshot(
      (await db.query<{ snapshot: unknown }>(SNAPSHOT_QUERY)).rows[0]!.snapshot,
    );

  it("diff clean after a closed break-glass, whose VALID UNTIL PostgreSQL cannot unset", async () => {
    // A ledgered break-glass enables LOGIN on ops_break_glass with a VALID
    // UNTIL bound and disables LOGIN afterwards. PostgreSQL 17 has no way
    // back to an unset VALID UNTIL (`VALID UNTIL NULL` is a syntax error,
    // and 'infinity' or RESET ALL leave it set), so the bound stays, in the
    // past. That state must still diff clean, and roles.sql must still apply.
    const db = new PGlite();
    try {
      const sql = readFileSync(COMMITTED_MANIFEST, "utf8");
      await db.exec(sql);
      await db.exec(
        "ALTER ROLE ops_break_glass LOGIN VALID UNTIL '2000-01-01 00:00:00+00';",
      );
      await db.exec("ALTER ROLE ops_break_glass NOLOGIN;");
      await expect(
        db.exec("ALTER ROLE ops_break_glass VALID UNTIL NULL;"),
      ).rejects.toThrow(/syntax error/);
      await db.exec(sql);
      const diff = diffRoles(manifest(), await snapshotOf(db), providers());
      expect(diff.attributeDrift).toEqual([]);
      expect(diff.ok).toBe(true);
      expect(diff.expiredValidUntil).toEqual(["ops_break_glass"]);
      expect(formatRoleDiff(diff)).toContain(
        "role-diff: expired VALID UNTIL on NOLOGIN role ops_break_glass (accepted)",
      );
    } finally {
      await db.close();
    }
  });

  it("still fails a VALID UNTIL that has not passed, or one on a login role", async () => {
    const db = new PGlite();
    try {
      await db.exec(readFileSync(COMMITTED_MANIFEST, "utf8"));
      await db.exec(`
        ALTER ROLE ops_break_glass VALID UNTIL '2999-01-01 00:00:00+00';
        ALTER ROLE customer_rw VALID UNTIL '2000-01-01 00:00:00+00';
      `);
      const diff = diffRoles(manifest(), await snapshotOf(db), providers());
      expect(diff.ok).toBe(false);
      expect(diff.attributeDrift).toEqual([
        {
          role: "customer_rw",
          attribute: "VALID UNTIL",
          expected: "unset",
          observed: "past",
        },
        {
          role: "ops_break_glass",
          attribute: "VALID UNTIL",
          expected: "unset",
          observed: "future",
        },
      ]);
      expect(diff.expiredValidUntil).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it("diff clean when a non-superuser CREATEROLE role applies roles.sql", async () => {
    // The PlanetScale default role may not be a superuser (UNVERIFIED), and
    // then every role it creates is granted back to it. creator_admin_grants
    // accounts for exactly those rows; here PGlite plays the provider with a
    // stand-in creator, because its own postgres role is a superuser.
    // The stand-in owns the database so it may CREATE SCHEMA: on PGlite
    // 0.3.16, GRANT CREATE ON DATABASE fails with "tuple concurrently
    // deleted", while ALTER DATABASE ... OWNER TO works.
    const db = new PGlite();
    try {
      const { rows } = await db.query<{ name: string }>(
        "SELECT current_database() AS name",
      );
      await db.exec(`
        CREATE ROLE creator_stand_in LOGIN CREATEROLE;
        ALTER DATABASE "${rows[0]!.name}" OWNER TO creator_stand_in;
        SET ROLE creator_stand_in;
      `);
      await db.exec(readFileSync(COMMITTED_MANIFEST, "utf8"));
      await db.exec("RESET ROLE;");
      const result = await db.query<{ snapshot: unknown }>(SNAPSHOT_QUERY);
      const committed = providers();
      const allowlist = {
        ...committed,
        roles: [
          ...committed.roles,
          { name: "creator_stand_in", source: "test", status: "UNVERIFIED" },
        ],
        creatorAdminGrants: {
          member: "creator_stand_in",
          source: "test",
          status: "UNVERIFIED",
        },
      };
      const diff = diffRoles(
        manifest(),
        parseRoleSnapshot(result.rows[0]!.snapshot),
        allowlist,
      );
      expect(diff.extraMemberships).toEqual([]);
      expect(diff.ok).toBe(true);
      expect(diff.counts.creatorAdminGrants).toBe(manifest().roles.length);
    } finally {
      await db.close();
    }
  });
});
