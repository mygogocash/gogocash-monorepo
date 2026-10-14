import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BRIDGE_SCHEMAS } from "../src/roles/bridge-rw-grants.ts";

// Load-window CREATE for etl_loader plus verify_ro SELECT through
// default privileges. Standing roles.sql stays USAGE-only; these
// companion files open, default, and close the window. PGlite 0.5.8
// is PostgreSQL 18.3, so the files' server_version_num >= 180000 checks
// run here too: GRANT and REVOKE CREATE ON DATABASE are proven in process
// as well as on Postgres 18.6 (pg18-proof and the D4-P dress rehearsal).

const ROOT = resolve(import.meta.dirname, "..");
const ROLES_SQL = readFileSync(join(ROOT, "roles/roles.sql"), "utf8");
const OPEN_SQL = readFileSync(join(ROOT, "roles/etl-load-open.sql"), "utf8");
const DEFAULTS_SQL = readFileSync(
  join(ROOT, "roles/etl-load-defaults.sql"),
  "utf8",
);
const CLOSE_SQL = readFileSync(join(ROOT, "roles/etl-load-close.sql"), "utf8");
const DOMAINS_PATH = join(ROOT, "ddl/domains.json");
const SCHEMAS = Object.keys(
  (
    JSON.parse(readFileSync(DOMAINS_PATH, "utf8")) as {
      schemas: Record<string, string>;
    }
  ).schemas,
);
const LOAD_SCHEMAS = [...SCHEMAS, ...BRIDGE_SCHEMAS];

async function execSql(db: PGlite, sql: string): Promise<void> {
  try {
    await db.exec(sql);
  } catch (error) {
    await db.exec("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, "");
}

describe("etl-load companion SQL static contract", () => {
  it("opens CREATE on every D1 schema plus raw and sync, only to etl_loader", () => {
    const grant = stripComments(OPEN_SQL).replace(/\s+/g, " ");
    expect(grant).toMatch(
      new RegExp(
        `GRANT CREATE ON SCHEMA ${LOAD_SCHEMAS.join(", ")} TO etl_loader`,
      ),
    );
    const schemaCreates = [
      ...grant.matchAll(/GRANT CREATE ON SCHEMA ([^;]+) TO ([a-z_]+)/g),
    ];
    expect(schemaCreates).toHaveLength(1);
    expect(schemaCreates[0]![2]).toBe("etl_loader");
  });

  it("names CREATE ON DATABASE through current_database(), never a literal database", () => {
    expect(OPEN_SQL).toMatch(/GRANT CREATE ON DATABASE %I TO etl_loader/);
    expect(OPEN_SQL).toMatch(/current_database\(\)/);
    expect(OPEN_SQL).toMatch(/etl_loader lacks CREATE on the current database/);
    expect(OPEN_SQL).toMatch(/etl_loader lacks USAGE, CREATE on sync/);
    expect(CLOSE_SQL).toMatch(/REVOKE CREATE ON DATABASE %I FROM etl_loader/);
    expect(CLOSE_SQL).toMatch(/current_database\(\)/);
    expect(CLOSE_SQL).toMatch(/etl_loader still has CREATE on the current database/);
    const openCode = stripComments(OPEN_SQL);
    const closeCode = stripComments(CLOSE_SQL);
    expect(openCode).not.toMatch(/gogocash-preview|gogocash-prod/i);
    expect(closeCode).not.toMatch(/gogocash-preview|gogocash-prod/i);
  });

  it("gives etl_loader and verify_ro USAGE on raw and sync in the open file", () => {
    const body = stripComments(OPEN_SQL).replace(/\s+/g, " ");
    expect(body).toMatch(/GRANT USAGE ON SCHEMA raw, sync TO etl_loader, verify_ro/);
  });

  it("sets default SELECT on tables and USAGE on schemas for verify_ro for role etl_loader", () => {
    const body = stripComments(DEFAULTS_SQL).replace(/\s+/g, " ");
    expect(body).toMatch(
      /ALTER DEFAULT PRIVILEGES FOR ROLE etl_loader GRANT SELECT ON TABLES TO verify_ro/,
    );
    expect(body).toMatch(
      /ALTER DEFAULT PRIVILEGES FOR ROLE etl_loader GRANT USAGE ON SCHEMAS TO verify_ro/,
    );
    expect(DEFAULTS_SQL).toMatch(/Apply as the provider default role/);
  });

  it("closes by REASSIGN OWNED under a temporary INHERIT and SET grant it revokes, never ADMIN, then REVOKEing CREATE", () => {
    const body = stripComments(CLOSE_SQL);
    expect(body).toMatch(
      /GRANT etl_loader TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;\s*REASSIGN OWNED BY etl_loader TO CURRENT_USER;\s*REVOKE etl_loader FROM CURRENT_USER;/,
    );
    // A non-superuser CREATEROLE applier cannot grant ADMIN back to itself (0LP01).
    expect(body).not.toMatch(/ADMIN TRUE|WITH ADMIN|ADMIN OPTION/i);
    expect(stripComments(DEFAULTS_SQL)).toMatch(
      /GRANT etl_loader TO CURRENT_USER WITH INHERIT TRUE, SET FALSE;[\s\S]*ALTER DEFAULT PRIVILEGES FOR ROLE etl_loader[\s\S]*REVOKE etl_loader FROM CURRENT_USER;/,
    );
    expect(stripComments(DEFAULTS_SQL)).not.toMatch(/ADMIN/i);
    expect(stripComments(CLOSE_SQL).replace(/\s+/g, " ")).toMatch(
      new RegExp(
        `REVOKE CREATE ON SCHEMA ${LOAD_SCHEMAS.join(", ")} FROM etl_loader`,
      ),
    );
    expect(stripComments(CLOSE_SQL).replace(/\s+/g, " ")).toMatch(
      /REVOKE USAGE ON SCHEMA raw, sync FROM etl_loader/,
    );
    expect(CLOSE_SQL).toMatch(/GRANT SELECT ON ALL TABLES IN SCHEMA/);
  });

  it("carries no passwords or connection strings", () => {
    for (const sql of [OPEN_SQL, DEFAULTS_SQL, CLOSE_SQL]) {
      expect(sql).not.toMatch(/\bPASSWORD\b/i);
      expect(sql).not.toMatch(/postgres:\/\//);
    }
  });

  it("is documented from standing roles.sql", () => {
    expect(ROLES_SQL).toMatch(/etl-load-open\.sql/);
    expect(ROLES_SQL).toMatch(/etl-load-defaults\.sql/);
    expect(ROLES_SQL).toMatch(/etl-load-close\.sql/);
    expect(ROLES_SQL).toMatch(/same gap exists on production/);
  });
});

describe("etl-load window on PGlite after roles.sql", () => {
  const db = new PGlite();

  beforeAll(async () => {
    await execSql(db, ROLES_SQL);
  });
  afterAll(async () => {
    await db.close();
  });

  it("refuses CREATE TABLE as etl_loader before the window opens", async () => {
    await expect(
      db.exec(`
        SET ROLE etl_loader;
        CREATE TABLE identity.window_probe (id integer);
      `),
    ).rejects.toThrow(/permission denied/);
    await db.exec("ROLLBACK").catch(() => undefined);
    await db.exec("RESET ROLE");
  });

  it("lets etl_loader create a table after open, and verify_ro SELECT it", async () => {
    await execSql(db, OPEN_SQL);
    await execSql(db, DEFAULTS_SQL);
    await db.exec("SET ROLE etl_loader");
    await db.exec(`
      CREATE TABLE identity.window_probe (id integer);
      INSERT INTO identity.window_probe VALUES (1);
      CREATE TABLE sync.window_probe (id integer);
      INSERT INTO sync.window_probe VALUES (1);
    `);
    await db.exec("RESET ROLE");

    const { rows: createAcl } = await db.query<{ create: boolean }>(
      `SELECT has_schema_privilege('etl_loader', 'identity', 'CREATE') AS create`,
    );
    expect(createAcl[0]!.create).toBe(true);

    await db.exec("SET ROLE verify_ro");
    const { rows } = await db.query<{ id: number }>(
      "SELECT id FROM identity.window_probe",
    );
    expect(rows).toEqual([{ id: 1 }]);
    await db.exec("RESET ROLE");
  });

  it("returns ownership to the applier, revokes CREATE, and keeps verify_ro SELECT", async () => {
    await execSql(db, CLOSE_SQL);
    await execSql(db, ROLES_SQL);

    const { rows: owner } = await db.query<{ tableowner: string }>(
      `SELECT tableowner FROM pg_catalog.pg_tables
        WHERE schemaname = 'identity' AND tablename = 'window_probe'`,
    );
    expect(owner[0]!.tableowner).toBe("postgres");

    const { rows: createAcl } = await db.query<{ create: boolean }>(
      `SELECT has_schema_privilege('etl_loader', 'identity', 'CREATE') AS create`,
    );
    expect(createAcl[0]!.create).toBe(false);

    await expect(
      db.exec(`
        SET ROLE etl_loader;
        CREATE TABLE identity.window_probe_2 (id integer);
      `),
    ).rejects.toThrow(/permission denied/);
    await db.exec("ROLLBACK").catch(() => undefined);
    await db.exec("RESET ROLE");

    await db.exec("SET ROLE verify_ro");
    const { rows } = await db.query<{ id: number }>(
      "SELECT id FROM identity.window_probe",
    );
    expect(rows).toEqual([{ id: 1 }]);
    await db.exec("RESET ROLE");
  });

  it("lets a second roles.sql apply grant bridge_rw on a table that now exists", async () => {
    await db.exec(`
      CREATE TABLE sync.checkpoint (
        id smallint PRIMARY KEY,
        state text NOT NULL,
        caught_up_at timestamptz,
        caught_up_through bigint CHECK (caught_up_through >= 0)
      );
    `);
    await execSql(db, ROLES_SQL);
    const { rows } = await db.query<{ sel: boolean; ins: boolean }>(
      `SELECT has_table_privilege('bridge_rw', 'sync.checkpoint', 'SELECT') AS sel,
              has_table_privilege('bridge_rw', 'sync.checkpoint', 'INSERT') AS ins`,
    );
    expect(rows[0]).toEqual({ sel: true, ins: true });
  });
});

// PlanetScale's provider default role is a non-superuser CREATEROLE role:
// it holds ADMIN, not SET or INHERIT, on the roles it created, and it cannot
// grant ADMIN back to itself (0LP01). The window above runs as PGlite's
// superuser, which bypasses both rules, so this block runs the same window as
// such a creator: roles.sql, open, defaults, a table etl_loader owns, close,
// roles.sql again (W1 S4a security review I3).
describe("etl-load window applied by a non-superuser CREATEROLE creator", () => {
  const CREATOR = "provider_admin";
  const db = new PGlite();

  const etlMembership = () =>
    db.query<{ member: string; grantor: string; admin: boolean; inherit: boolean; set: boolean }>(
      `SELECT m.rolname AS member, g.rolname AS grantor,
              a.admin_option AS admin, a.inherit_option AS inherit, a.set_option AS set
         FROM pg_catalog.pg_auth_members AS a
         JOIN pg_catalog.pg_roles AS r ON r.oid = a.roleid
         JOIN pg_catalog.pg_roles AS m ON m.oid = a.member
         JOIN pg_catalog.pg_roles AS g ON g.oid = a.grantor
        WHERE r.rolname = 'etl_loader'
        ORDER BY m.rolname, g.rolname`,
    );

  beforeAll(async () => {
    await db.exec(`
      CREATE ROLE ${CREATOR} LOGIN CREATEROLE;
      DO $$ BEGIN
        EXECUTE format('ALTER DATABASE %I OWNER TO ${CREATOR}', current_database());
      END $$;
    `);
    await db.exec(`SET ROLE ${CREATOR}`);
    await execSql(db, ROLES_SQL);
    await execSql(db, OPEN_SQL);
    await execSql(db, DEFAULTS_SQL);
    // The creator holds no SET on etl_loader, so the loader's own table is
    // created through the superuser, as the loader's login would create it.
    await db.exec(`RESET ROLE; SET ROLE etl_loader; CREATE TABLE identity.creator_probe (id integer); INSERT INTO identity.creator_probe VALUES (1); RESET ROLE; SET ROLE ${CREATOR};`);
  });
  afterAll(async () => {
    await db.close();
  });

  it("closes the window: ownership returns to the creator, CREATE is revoked, verify_ro still reads, and the creator's membership ends as it began", async () => {
    const before = (await etlMembership()).rows;
    expect(before).toContainEqual({ member: CREATOR, grantor: "postgres", admin: true, inherit: false, set: false });

    await execSql(db, CLOSE_SQL);
    await execSql(db, ROLES_SQL);

    const { rows: owner } = await db.query<{ tableowner: string }>(
      `SELECT tableowner FROM pg_catalog.pg_tables WHERE schemaname = 'identity' AND tablename = 'creator_probe'`,
    );
    expect(owner[0]!.tableowner).toBe(CREATOR);
    const { rows: acl } = await db.query<{ schema: boolean; database: boolean }>(
      `SELECT has_schema_privilege('etl_loader', 'identity', 'CREATE') AS schema,
              has_database_privilege('etl_loader', current_database(), 'CREATE') AS database`,
    );
    expect(acl[0]).toEqual({ schema: false, database: false });
    expect((await etlMembership()).rows).toEqual(before);

    await db.exec("RESET ROLE; SET ROLE verify_ro");
    const { rows } = await db.query<{ id: number }>("SELECT id FROM identity.creator_probe");
    expect(rows).toEqual([{ id: 1 }]);
    await db.exec(`RESET ROLE; SET ROLE ${CREATOR}`);
  });
});
