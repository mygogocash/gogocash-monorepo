// The flip and rollback preflight (#3016 V6a; plan sections 8 and 8.1,
// ADR-0002 "Limits and open edges"), written once and run on two engines:
// PGlite in `npm test` (test/flip-preflight.test.ts) and a real postgres:17
// in the pg tier (test/pg/flip-preflight.pg.test.ts). Each test gets its own
// database and its own role names from `makeSql`, and closes them.
//
// A correct install is the forward store (STREAMING), the reverse schema
// (RUNNING), and capture installed for two synthetic namespaces: the V1
// suite's app.accounts with its child table, and app.notes. Each case then
// breaks one thing and asserts the exact findings, so every break is shown to
// fail with its own code and nothing else. Every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import {
  flipPreflight,
  type FlipPreflightInput,
  type FlipPreflightResult,
} from "../../src/flip/preflight.ts";
import { installEnqueueTriggers, type MirrorSpec } from "../../src/reverse/enqueue-trigger.ts";
import { applyReverseSchema } from "../../src/reverse/schema.ts";
import { markReverseHalted } from "../../src/reverse/state.ts";
import type { SqlClient, SqlQueryable } from "../../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../../src/state/store.ts";
import { ACCOUNTS_DDL, ACCOUNTS_NS, ACCOUNTS_SPEC } from "./reverse-enqueue-suite.ts";

export interface PreflightHarness {
  readonly sql: SqlClient;
  /**
   * Roles are cluster-wide, so the pg tier makes the names unique and drops
   * them in `close`. app and bridge are the app roles the preflight is given;
   * owner is a plain role a case may make own a capture object, and via a
   * plain role a case may put between an app role and owner.
   */
  readonly roles: { readonly app: string; readonly bridge: string; readonly owner: string; readonly via: string };
  close(): Promise<void>;
}
export type MakePreflightSql = () => Promise<PreflightHarness>;

const NOTES_NS = "gogocash.notes";
const NOTES_DDL = `CREATE TABLE app.notes (
  id text COLLATE "C" PRIMARY KEY,
  body text,
  _src_ts bigint
)`;
const NOTES_SPEC: MirrorSpec = {
  ns: NOTES_NS,
  schema: "app",
  table: "notes",
  groups: [{ name: "all", columns: ["id", "body"] }],
};

const START = { t: 1_759_000_000, i: 1 };
const T0 = { t: 1_759_000_100, i: 1 };
const ID_A = "65b0000000000000000000a1";
/** A value planted in a row and in the ownership table; it must never reach a finding. */
const PLANTED = "planted-7f3a@example.invalid";

// ---------------------------------------------------------------- helpers

async function withDb(
  makeSql: MakePreflightSql,
  fn: (h: PreflightHarness) => Promise<void>,
): Promise<void> {
  const h = await makeSql();
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

async function createRoles(h: PreflightHarness): Promise<void> {
  for (const role of Object.values(h.roles)) await h.sql.query(`CREATE ROLE ${quoteIdent(role)} NOLOGIN`);
}

/** The correct install: forward store, reverse schema, both namespaces' capture, and the roles with DML only. */
async function prepare(h: PreflightHarness): Promise<void> {
  const { sql, roles } = h;
  await applySyncSchema(sql);
  await createCheckpointStore(sql).init({ startAt: START, t0: T0 });
  await applyReverseSchema(sql);
  for (const statement of ACCOUNTS_DDL) await sql.query(statement);
  await sql.query(NOTES_DDL);
  await installEnqueueTriggers(sql, ACCOUNTS_SPEC);
  await installEnqueueTriggers(sql, NOTES_SPEC);
  await createRoles(h);
  for (const role of [roles.app, roles.bridge]) {
    await sql.query(`GRANT USAGE ON SCHEMA app TO ${quoteIdent(role)}`);
    await sql.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON app.accounts, app.accounts__links, app.notes TO ${quoteIdent(role)}`,
    );
  }
}

/** A flip of accounts' profile group to Postgres, every spec, both app roles, and lag 0. */
function inputOf(h: PreflightHarness, overrides: Partial<FlipPreflightInput> = {}): FlipPreflightInput {
  return {
    specs: [ACCOUNTS_SPEC, NOTES_SPEC],
    scope: { to: "pg", groups: [{ ns: ACCOUNTS_NS, group: "profile" }] },
    appRoles: [h.roles.app, h.roles.bridge],
    barrier: { ok: true },
    ...overrides,
  };
}

/** Each finding as `code ns subject detail`, with `-` for a null field. */
function linesOf(result: FlipPreflightResult): string[] {
  return result.findings.map((finding) =>
    [finding.code, finding.ns, finding.subject, finding.detail].map((field) => field ?? "-").join(" "),
  );
}

async function expectFindings(
  h: PreflightHarness,
  expected: readonly string[],
  overrides: Partial<FlipPreflightInput> = {},
): Promise<void> {
  const result = await flipPreflight(h.sql, inputOf(h, overrides));
  assert.deepEqual(linesOf(result), expected);
  assert.equal(result.ok, expected.length === 0);
}

async function own(
  sql: SqlQueryable,
  owners: Readonly<Record<string, "mongo" | "pg">>,
  ns = ACCOUNTS_NS,
): Promise<void> {
  for (const [group, owner] of Object.entries(owners)) {
    await sql.query(
      `INSERT INTO sync.ownership (ns, field_group, owner) VALUES ($1::text, $2::text, $3::text)
       ON CONFLICT (ns, field_group) DO UPDATE SET owner = EXCLUDED.owner`,
      [ns, group, owner],
    );
  }
}

/** The function a table's trigger runs, as schema.name(). */
async function triggerFunction(sql: SqlQueryable, table: string, trigger: string): Promise<string> {
  const { rows } = await sql.query<{ fn: string }>(
    `SELECT pg_catalog.format('%I.%I()', n.nspname, p.proname) AS fn
       FROM pg_catalog.pg_trigger t
       JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
       JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE t.tgrelid = $1::text::regclass AND t.tgname = $2::text`,
    [table, trigger],
  );
  return rows[0]!.fn;
}

// ------------------------------------------------------------------ suite

export function flipPreflightSuite(makeSql: MakePreflightSql, engine: string): void {
  // Generous timeouts: the machine running a tier may be heavily loaded.
  const bare = (name: string, fn: (h: PreflightHarness) => Promise<void>) =>
    test(`${engine}: ${name}`, { timeout: 120_000 }, () => withDb(makeSql, fn));
  const it = (name: string, fn: (h: PreflightHarness) => Promise<void>) =>
    bare(name, async (h) => {
      await prepare(h);
      await fn(h);
    });

  it("a correct install passes, for a flip and for a rollback", async (h) => {
    await expectFindings(h, []);
    // A field-group flip already done on another group is not a half flip.
    await own(h.sql, { core: "pg" });
    await expectFindings(h, []);
    // The rollback of both groups, once both are Postgres-owned.
    await own(h.sql, { profile: "pg" });
    await expectFindings(h, [], {
      scope: {
        to: "mongo",
        groups: [
          { ns: ACCOUNTS_NS, group: "core" },
          { ns: ACCOUNTS_NS, group: "profile" },
        ],
      },
    });
  });

  it("a dropped enqueue trigger or TRUNCATE guard fails with trigger-missing", async (h) => {
    await h.sql.query("DROP TRIGGER mirror_enqueue ON app.accounts");
    await expectFindings(h, ["trigger-missing gogocash.accounts app.accounts mirror_enqueue"]);
    await h.sql.query("DROP TRIGGER mirror_truncate_guard ON app.accounts__links");
    await expectFindings(h, [
      "trigger-missing gogocash.accounts app.accounts mirror_enqueue",
      "trigger-missing gogocash.accounts app.accounts__links mirror_truncate_guard",
    ]);
  });

  it("DISABLE TRIGGER fails with trigger-disabled", async (h) => {
    await h.sql.query("ALTER TABLE app.accounts__links DISABLE TRIGGER mirror_enqueue");
    await expectFindings(h, ["trigger-disabled gogocash.accounts app.accounts__links mirror_enqueue"]);
  });

  it("ENABLE REPLICA or plain ENABLE instead of ALWAYS fails with trigger-not-always", async (h) => {
    await h.sql.query("ALTER TABLE app.accounts ENABLE REPLICA TRIGGER mirror_enqueue");
    await expectFindings(h, ["trigger-not-always gogocash.accounts app.accounts mirror_enqueue"]);
    await h.sql.query("ALTER TABLE app.accounts ENABLE ALWAYS TRIGGER mirror_enqueue");
    await h.sql.query("ALTER TABLE app.notes ENABLE TRIGGER mirror_truncate_guard");
    await expectFindings(h, ["trigger-not-always gogocash.notes app.notes mirror_truncate_guard"]);
  });

  it("a column added to the parent after the install fails with column-unassigned; a child column passes", async (h) => {
    // A child row's diff covers every column but its metadata, so a new
    // child column is inside capture with no re-install (ADR-0002).
    await h.sql.query("ALTER TABLE app.accounts__links ADD COLUMN label text");
    await expectFindings(h, []);
    await h.sql.query("ALTER TABLE app.accounts ADD COLUMN nickname text");
    await expectFindings(h, ["column-unassigned gogocash.accounts - accounts.nickname"]);
  });

  it("a dropped or renamed column fails with column-unknown", async (h) => {
    await h.sql.query("ALTER TABLE app.accounts DROP COLUMN score");
    await expectFindings(h, ["column-unknown gogocash.accounts - accounts.score"]);
    await h.sql.query("ALTER TABLE app.notes RENAME COLUMN body TO text_body");
    await expectFindings(h, [
      "column-unknown gogocash.accounts - accounts.score",
      "column-unknown gogocash.notes - notes.body",
    ]);
  });

  it("a dropped metadata column, a replaced body or an unpinned function fails with function-stale", async (h) => {
    // The spec names no metadata column, so the generator's check passes, but
    // the installed function still assigns _row_hash: every write would fail
    // with 42703 once a group is PG-owned.
    await h.sql.query("ALTER TABLE app.accounts DROP COLUMN _row_hash");
    await expectFindings(h, ["function-stale gogocash.accounts app.accounts body"]);

    // A hand edit that keeps the name, SECURITY DEFINER and the pinned
    // search_path but captures nothing.
    const notes = await triggerFunction(h.sql, "app.notes", "mirror_enqueue");
    await h.sql.query(
      `CREATE OR REPLACE FUNCTION ${notes} RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$BEGIN RETURN NULL; END;$fn$`,
    );
    await expectFindings(h, [
      "function-stale gogocash.accounts app.accounts body",
      "function-stale gogocash.notes app.notes body",
    ]);
    await installEnqueueTriggers(h.sql, NOTES_SPEC);

    // Still SECURITY DEFINER, but with the caller's search_path; and pinned,
    // but running as the caller.
    await h.sql.query(`ALTER FUNCTION ${notes} RESET search_path`);
    await expectFindings(h, [
      "function-stale gogocash.accounts app.accounts body",
      "function-stale gogocash.notes app.notes unpinned",
    ]);
    const links = await triggerFunction(h.sql, "app.accounts__links", "mirror_enqueue");
    await h.sql.query(`ALTER FUNCTION ${links} SECURITY INVOKER`);
    await expectFindings(h, [
      "function-stale gogocash.accounts app.accounts body",
      "function-stale gogocash.accounts app.accounts__links unpinned",
      "function-stale gogocash.notes app.notes unpinned",
    ]);
  });

  it("an enqueue trigger on fewer events, or a guard for another namespace, fails with trigger-shape", async (h) => {
    const accounts = await triggerFunction(h.sql, "app.accounts", "mirror_enqueue");
    await h.sql.query("DROP TRIGGER mirror_enqueue ON app.accounts");
    await h.sql.query(`CREATE TRIGGER mirror_enqueue AFTER INSERT ON app.accounts FOR EACH ROW EXECUTE FUNCTION ${accounts}`);
    await h.sql.query("ALTER TABLE app.accounts ENABLE ALWAYS TRIGGER mirror_enqueue");
    await expectFindings(h, ["trigger-shape gogocash.accounts app.accounts mirror_enqueue"]);

    await h.sql.query("DROP TRIGGER mirror_truncate_guard ON app.notes");
    await h.sql.query(
      `CREATE TRIGGER mirror_truncate_guard BEFORE TRUNCATE ON app.notes FOR EACH STATEMENT EXECUTE FUNCTION sync.mirror_truncate_guard('gogocash.accounts')`,
    );
    await h.sql.query("ALTER TABLE app.notes ENABLE ALWAYS TRIGGER mirror_truncate_guard");
    await expectFindings(h, [
      "trigger-shape gogocash.accounts app.accounts mirror_enqueue",
      "trigger-shape gogocash.notes app.notes mirror_truncate_guard",
    ]);

    // The right events and mode, but another table's function.
    await h.sql.query("DROP TRIGGER mirror_enqueue ON app.notes");
    await h.sql.query(
      `CREATE TRIGGER mirror_enqueue AFTER INSERT OR UPDATE OR DELETE ON app.notes FOR EACH ROW EXECUTE FUNCTION ${accounts}`,
    );
    await h.sql.query("ALTER TABLE app.notes ENABLE ALWAYS TRIGGER mirror_enqueue");
    await expectFindings(h, [
      "trigger-shape gogocash.accounts app.accounts mirror_enqueue",
      "trigger-shape gogocash.notes app.notes mirror_enqueue",
      "trigger-shape gogocash.notes app.notes mirror_truncate_guard",
    ]);
  });

  it("a column list, a WHEN clause, an AFTER TRUNCATE guard or another guard function fails with trigger-shape", async (h) => {
    // Each break is undone by a re-install, so each is shown alone. An UPDATE
    // OF column list skips capture on every UPDATE that sets other columns.
    const accounts = await triggerFunction(h.sql, "app.accounts", "mirror_enqueue");
    await h.sql.query(
      "CREATE FUNCTION app.not_the_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$BEGIN RETURN NULL; END;$fn$",
    );
    const breaks: readonly (readonly [string, string, string])[] = [
      [
        `CREATE OR REPLACE TRIGGER mirror_enqueue AFTER INSERT OR UPDATE OF id OR DELETE ON app.accounts FOR EACH ROW EXECUTE FUNCTION ${accounts}`,
        "ALTER TABLE app.accounts ENABLE ALWAYS TRIGGER mirror_enqueue",
        "trigger-shape gogocash.accounts app.accounts mirror_enqueue",
      ],
      [
        `CREATE OR REPLACE TRIGGER mirror_enqueue AFTER INSERT OR UPDATE OR DELETE ON app.accounts FOR EACH ROW WHEN (false) EXECUTE FUNCTION ${accounts}`,
        "ALTER TABLE app.accounts ENABLE ALWAYS TRIGGER mirror_enqueue",
        "trigger-shape gogocash.accounts app.accounts mirror_enqueue",
      ],
      [
        `CREATE OR REPLACE TRIGGER mirror_truncate_guard AFTER TRUNCATE ON app.notes FOR EACH STATEMENT EXECUTE FUNCTION sync.mirror_truncate_guard('${NOTES_NS}')`,
        "ALTER TABLE app.notes ENABLE ALWAYS TRIGGER mirror_truncate_guard",
        "trigger-shape gogocash.notes app.notes mirror_truncate_guard",
      ],
      [
        `CREATE OR REPLACE TRIGGER mirror_truncate_guard BEFORE TRUNCATE ON app.notes FOR EACH STATEMENT EXECUTE FUNCTION app.not_the_guard('${NOTES_NS}')`,
        "ALTER TABLE app.notes ENABLE ALWAYS TRIGGER mirror_truncate_guard",
        "trigger-shape gogocash.notes app.notes mirror_truncate_guard",
      ],
    ];
    for (const [replace, enable, finding] of breaks) {
      await h.sql.query(replace);
      await h.sql.query(enable);
      await expectFindings(h, [finding]);
      await installEnqueueTriggers(h.sql, ACCOUNTS_SPEC);
      await installEnqueueTriggers(h.sql, NOTES_SPEC);
      await expectFindings(h, []);
    }
  });

  it("an ownership row for a group no spec defines fails with ownership-orphan", async (h) => {
    await own(h.sql, { ghost: "mongo" });
    await expectFindings(h, ["ownership-orphan gogocash.accounts - ghost"]);
    await own(h.sql, { core: "pg" }, "gogocash.unmirrored");
    await expectFindings(h, [
      "ownership-orphan gogocash.accounts - ghost",
      "ownership-orphan gogocash.unmirrored - core",
    ]);
  });

  it("scoped groups split between owners fail with ownership-half-flipped; all moved already, ownership-at-target", async (h) => {
    const both = (to: "pg" | "mongo") => ({
      scope: {
        to,
        groups: [
          { ns: ACCOUNTS_NS, group: "core" },
          { ns: ACCOUNTS_NS, group: "profile" },
        ],
      },
    });
    await expectFindings(h, [], both("pg"));
    await own(h.sql, { core: "pg" });
    await expectFindings(h, ["ownership-half-flipped gogocash.accounts - -"], both("pg"));
    await expectFindings(h, ["ownership-half-flipped gogocash.accounts - -"], both("mongo"));
    await own(h.sql, { profile: "pg" });
    await expectFindings(h, ["ownership-at-target gogocash.accounts - -"], both("pg"));
    // A row flipped back to mongo counts as Mongo-owned, as a missing row does.
    await own(h.sql, { core: "mongo", profile: "mongo" });
    await expectFindings(h, ["ownership-at-target gogocash.accounts - -"], both("mongo"));
    await expectFindings(h, [], both("pg"));
    // Each namespace of a multi-namespace step is judged on its own groups.
    await own(h.sql, { all: "pg" }, NOTES_NS);
    await expectFindings(h, ["ownership-at-target gogocash.notes - -"], {
      scope: {
        to: "pg",
        groups: [
          { ns: ACCOUNTS_NS, group: "core" },
          { ns: NOTES_NS, group: "all" },
        ],
      },
    });
  });

  it("an outbox row for a namespace in scope fails with outbox-not-empty; other namespaces pass", async (h) => {
    // notes is already flipped and its consumer has a backlog: not in scope.
    await own(h.sql, { all: "pg" }, NOTES_NS);
    await h.sql.query(`INSERT INTO app.notes (id, body) VALUES ('${ID_A}', 'synthetic')`);
    await expectFindings(h, []);
    // accounts' core is PG-owned and changed: the flip of profile must wait.
    await own(h.sql, { core: "pg" });
    await h.sql.query(`INSERT INTO app.accounts (id, tier) VALUES ('${ID_A}', 'gold')`);
    await expectFindings(h, ["outbox-not-empty gogocash.accounts - -"]);
  });

  it("an unresolved createIndexes, dropIndexes or modify row blocks a flip to Postgres; a create row and a rollback do not", async (h) => {
    await h.sql.query(
      `INSERT INTO sync.unmapped_events (ns, operation_type, cluster_time, token)
       VALUES ('gogocash.accounts', 'create', 1, '\\x01')`,
    );
    await expectFindings(h, []);
    await h.sql.query(
      `INSERT INTO sync.unmapped_events (ns, operation_type, cluster_time, token)
       VALUES ('gogocash.accounts', 'createIndexes', 2, '\\x02'),
              ('not a namespace', 'dropIndexes', 3, '\\x03'),
              ('gogocash.notes', 'modify', 4, '\\x04')`,
    );
    await expectFindings(h, [
      "index-drift gogocash.accounts - createIndexes",
      "index-drift - - dropIndexes",
      "index-drift gogocash.notes - modify",
    ]);
    // core is Postgres-owned, so rolling it back to mongo is a real step.
    // The same rows must not refuse that rollback.
    await own(h.sql, { core: "pg" });
    await expectFindings(h, [], {
      scope: { to: "mongo", groups: [{ ns: ACCOUNTS_NS, group: "core" }] },
    });
  });

  it("a HALTED consumer row fails with consumer-halted; a pre-V3 row passes; no row fails with consumer-state-missing", async (h) => {
    assert.equal(
      await markReverseHalted(h.sql, { code: "mongo-write-failed", kind: "rejection", ns: ACCOUNTS_NS, detail: 11000 }),
      true,
    );
    await expectFindings(h, ["consumer-halted gogocash.accounts - mongo-write-failed"]);
    // The V2 table: the lock row with no state column, which could not halt.
    await h.sql.query("DROP TABLE sync.mirror_consumer");
    await h.sql.query("CREATE TABLE sync.mirror_consumer (id smallint PRIMARY KEY CHECK (id = 1))");
    await h.sql.query("INSERT INTO sync.mirror_consumer (id) VALUES (1)");
    await expectFindings(h, []);
    await h.sql.query("DELETE FROM sync.mirror_consumer");
    await expectFindings(h, ["consumer-state-missing - - -"]);
    await h.sql.query("DROP TABLE sync.mirror_consumer");
    await expectFindings(h, ["consumer-state-missing - - -"]);
  });

  it("a forward checkpoint that is not STREAMING fails with checkpoint-not-streaming; none, checkpoint-missing", async (h) => {
    await createCheckpointStore(h.sql).markHalted("image-missing", "apply");
    await expectFindings(h, ["checkpoint-not-streaming - - HALTED"]);
    await h.sql.query("DELETE FROM sync.checkpoint");
    await expectFindings(h, ["checkpoint-missing - - -"]);
  });

  it("an app-owned table or capture function fails with owner-app-role, and so does an inherited owner", async (h) => {
    const { app, bridge, owner } = h.roles;
    await h.sql.query(`ALTER TABLE app.accounts OWNER TO ${quoteIdent(app)}`);
    await expectFindings(h, [`owner-app-role - app.accounts ${app}`]);
    await h.sql.query(`ALTER TABLE app.accounts OWNER TO CURRENT_USER`);

    const notes = await triggerFunction(h.sql, "app.notes", "mirror_enqueue");
    await h.sql.query(`ALTER FUNCTION ${notes} OWNER TO ${quoteIdent(bridge)}`);
    await expectFindings(h, [`owner-app-role - ${notes} ${bridge}`]);
    await h.sql.query(`ALTER FUNCTION ${notes} OWNER TO CURRENT_USER`);

    // A schema's owner can drop any object in it, triggers' functions included.
    await h.sql.query(`ALTER SCHEMA app OWNER TO ${quoteIdent(bridge)}`);
    await expectFindings(h, [`owner-app-role - app ${bridge}`]);
    await h.sql.query(`ALTER SCHEMA app OWNER TO CURRENT_USER`);

    // A membership that confers neither the owner's privileges nor SET ROLE
    // is not ownership; one that inherits them is.
    await h.sql.query(`ALTER TABLE sync.mirror_outbox OWNER TO ${quoteIdent(owner)}`);
    await h.sql.query(`GRANT ${quoteIdent(owner)} TO ${quoteIdent(app)} WITH INHERIT FALSE, SET FALSE`);
    await expectFindings(h, []);
    await h.sql.query(`GRANT ${quoteIdent(owner)} TO ${quoteIdent(app)} WITH INHERIT TRUE`);
    await expectFindings(h, [`owner-app-role - sync.mirror_outbox ${app}`]);
  });

  it("an app role that can SET ROLE to the owner or grant itself the owner, directly or through a role, fails with owner-app-role", async (h) => {
    const { app, owner, via } = h.roles;
    const [A, O, V] = [app, owner, via].map(quoteIdent);
    await h.sql.query(`ALTER TABLE sync.mirror_outbox OWNER TO ${O}`);
    const finding = `owner-app-role - sync.mirror_outbox ${app}`;

    // SET ROLE owner, with no inherited privilege.
    await h.sql.query(`GRANT ${O} TO ${A} WITH INHERIT FALSE, SET TRUE`);
    await expectFindings(h, [finding]);
    await h.sql.query(`REVOKE ${O} FROM ${A}`);

    // ADMIN OPTION alone: GRANT owner TO app WITH INHERIT TRUE is one statement.
    await h.sql.query(`GRANT ${O} TO ${A} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
    await expectFindings(h, [finding]);
    await h.sql.query(`REVOKE ${O} FROM ${A}`);

    // ADMIN OPTION on a role that inherits the owner's privileges.
    await h.sql.query(`GRANT ${O} TO ${V} WITH INHERIT TRUE, SET FALSE`);
    await h.sql.query(`GRANT ${V} TO ${A} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
    await expectFindings(h, [finding]);
    await h.sql.query(`REVOKE ${V} FROM ${A}`);
    await h.sql.query(`REVOKE ${O} FROM ${V}`);

    // SET ROLE to, or inheriting from, a role that holds ADMIN OPTION on the owner.
    await h.sql.query(`GRANT ${O} TO ${V} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`);
    await h.sql.query(`GRANT ${V} TO ${A} WITH INHERIT FALSE, SET TRUE`);
    await expectFindings(h, [finding]);
    await h.sql.query(`REVOKE ${V} FROM ${A}`);
    await h.sql.query(`GRANT ${V} TO ${A} WITH INHERIT TRUE, SET FALSE`);
    await expectFindings(h, [finding]);
    await h.sql.query(`REVOKE ${V} FROM ${A}`);

    // A membership with no option in that role confers none of its ADMIN
    // OPTION: Postgres finds no grantor, so this is not ownership.
    await h.sql.query(`GRANT ${V} TO ${A} WITH INHERIT FALSE, SET FALSE`);
    await expectFindings(h, []);
  });

  it("an app role that does not exist fails with app-role-unknown", async (h) => {
    const ghost = `${h.roles.app}_ghost`;
    await expectFindings(h, [`app-role-unknown - - ${ghost}`], {
      appRoles: [h.roles.app, ghost, h.roles.bridge],
    });
  });

  it("a barrier that did not reach lag 0 fails with barrier-not-lag-0", async (h) => {
    await expectFindings(h, ["barrier-not-lag-0 - - barrier-timeout"], {
      barrier: { ok: false, code: "barrier-timeout" },
    });
  });

  bare("an empty database is reported, not thrown", async (h) => {
    await createRoles(h);
    await expectFindings(h, [
      "table-missing gogocash.accounts - accounts",
      "table-missing gogocash.notes - notes",
      "function-stale - sync.mirror_truncate_guard() missing",
      "reverse-schema-missing - sync.ownership -",
      "reverse-schema-missing - sync.mirror_outbox -",
      "checkpoint-missing - - -",
      "consumer-state-missing - - -",
    ]);
  });

  it("findings carry codes and identifiers only, never a value", async (h) => {
    await own(h.sql, { profile: "pg" });
    await h.sql.query(`INSERT INTO app.accounts (id, email) VALUES ('${ID_A}', '${PLANTED}')`);
    await h.sql.query(
      `INSERT INTO sync.ownership (ns, field_group, owner) VALUES ('${PLANTED}', '${PLANTED}', 'pg')`,
    );
    const result = await flipPreflight(
      h.sql,
      inputOf(h, {
        scope: { to: "pg", groups: [{ ns: ACCOUNTS_NS, group: "core" }] },
        barrier: { ok: false, code: PLANTED },
      }),
    );
    assert.deepEqual(linesOf(result), [
      "barrier-not-lag-0 - - -",
      "ownership-orphan - - -",
      "outbox-not-empty gogocash.accounts - -",
    ]);
    assert.equal(JSON.stringify(result).includes("planted"), false);
  });
}
