// The bridge as a least-privilege role (#3020): the shared suite
// (test/support/least-privilege-suite.ts) on PGlite, plus static checks of
// the grants fixture (test/support/bridge-rw-grants.sql) it grants.
//
// PGlite has one session, so the harness runs it as the restricted role (SET
// SESSION AUTHORIZATION) and switches to the owner only between bridge
// commands: the owner's session refuses to run while a command holds the
// session, so nothing the bridge runs can borrow the owner's privileges.
//
// One exception, PGlite's and not the bridge's: PGlite 0.3.16 lets no
// non-superuser read its shared catalogs (pg_database, pg_tablespace), and a
// GRANT on one fails, where every PostgreSQL 17 server lets PUBLIC read them
// (the test below pins the gap). The writer lock's confirmation reads
// pg_database, so here each of the lock's statements runs in a transaction
// of its own under SET LOCAL SESSION AUTHORIZATION of the superuser, which
// ends with that transaction; PGlite's transaction lock keeps every other
// statement out meanwhile. The pg tier runs the lock as the role itself, and
// here the applier's checkpoint UPDATE still runs as the role.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { SqlError, type SqlClient, type SqlParam, type SqlQueryable } from "../src/sql/client.ts";
import { applySyncSchema } from "../src/state/store.ts";
import { createWriterLock, openSqlLockSession } from "../src/state/writer-lock.ts";
import { statementsOf } from "./support/applier-suite.ts";
import { grantsFor, leastPrivilegeSuite, prepareOwnerSchema } from "./support/least-privilege-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

leastPrivilegeSuite(async () => {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  const home = (await sql.query<{ home: string }>("SELECT session_user::text AS home")).rows[0]!.home;
  const role = "bridge_rw";
  /** The lock's statements, each in its own transaction as the superuser (the header says why). */
  const lockSql: SqlQueryable = {
    query: <Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) =>
      sql.transaction(async (tx) => {
        await tx.query(`SET LOCAL SESSION AUTHORIZATION ${home}`);
        return tx.query<Row>(text, params);
      }),
  };
  await sql.query(`CREATE ROLE ${role} NOLOGIN`);
  await sql.query(`SET SESSION AUTHORIZATION ${role}`);
  let open = 0;
  const asOwner = async <T>(fn: () => Promise<T>): Promise<T> => {
    assert.equal(open, 0, "the owner's session never runs while a bridge command holds the session");
    await sql.query(`SET SESSION AUTHORIZATION ${home}`);
    try {
      return await fn();
    } finally {
      // RESET does not restore the user on every engine; this does.
      await sql.query(`SET SESSION AUTHORIZATION ${role}`);
    }
  };
  const owner: SqlClient = {
    query: <Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) =>
      asOwner(() => sql.query<Row>(text, params)),
    transaction: (fn) => asOwner(() => sql.transaction(fn)),
  };
  return {
    role,
    owner,
    targets: () => {
      open += 1;
      let ended = false;
      return {
        sql: {
          ...sql,
          end: async () => {
            if (!ended) open -= 1;
            ended = true;
          },
        },
        // As test/support/pglite.ts pgliteWriterLock: the session outlives
        // every lock, so the lock is always granted and close() leaves it.
        lock: createWriterLock(() =>
          openSqlLockSession(lockSql, { ended: new Promise<void>(() => undefined), close: async () => undefined }),
        ),
      };
    },
    close: () => db.close(),
  };
}, "pglite");

test("PGlite's gap the harness works around: a non-superuser cannot read pg_database, which every PostgreSQL 17 server lets PUBLIC read", async () => {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  try {
    await sql.query("CREATE ROLE gap_probe NOLOGIN");
    await sql.query("SET SESSION AUTHORIZATION gap_probe");
    // If this starts to pass, PGlite closed the gap: drop the lock's
    // superuser transaction above and run the lock as the role here too.
    await assert.rejects(
      sql.query("SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()"),
      (error: unknown) => error instanceof SqlError && error.sqlState === "42501",
    );
    // The bridge's own catalog reads are not affected.
    const { rows } = await sql.query<{ n: bigint }>(
      "SELECT count(*) AS n FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid",
    );
    assert.ok(rows[0]!.n > 0n);
  } finally {
    await db.close();
  }
});

test("applySyncSchema: the owner's first call applies the DDL; a repeat finds every object, reports present and runs no DDL", async () => {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  const ran: string[] = [];
  const recorded = (target: SqlQueryable): SqlQueryable => ({
    query: <Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) => {
      ran.push(text);
      return target.query<Row>(text, params);
    },
  });
  const recording: SqlClient = { ...recorded(sql), transaction: (fn) => sql.transaction((tx) => fn(recorded(tx))) };
  const ddl = (statements: readonly string[]) => statements.filter((text) => /^\s*(CREATE|ALTER)\b/.test(text));
  try {
    assert.equal(await applySyncSchema(recording), "applied");
    assert.ok(ddl(ran).length > 0);
    ran.length = 0;
    assert.equal(await applySyncSchema(recording), "present");
    assert.deepEqual(ddl(ran), [], "a repeat runs no DDL");
  } finally {
    await db.close();
  }
});

// ------------------------------------------------------------ the fixture

/** One GRANT statement: its privileges (with their columns, or null for the whole object), its object kind and objects, and its grantee. */
interface Grant {
  readonly privileges: ReadonlyMap<string, readonly string[] | null>;
  readonly kind: "table" | "schema" | "sequence" | "function";
  readonly objects: readonly string[];
  readonly grantee: string;
}

const unquote = (name: string) => name.trim().replace(/^"(.*)"$/, "$1");

/** Splits at the commas outside parentheses. */
function topLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current.trim());
  return parts;
}

function parseGrant(statement: string): Grant {
  const match = /^GRANT\s+([\s\S]+?)\s+ON\s+(?:(SCHEMA|SEQUENCE|FUNCTION)\s+)?([\s\S]+?)\s+TO\s+([a-z_][a-z0-9_]*)$/.exec(statement);
  assert.ok(match, `not a plain GRANT ... ON ... TO <role>: ${statement}`);
  const privileges = new Map<string, readonly string[] | null>();
  for (const item of topLevel(match[1]!)) {
    const privilege = /^([A-Z]+)(?:\s*\(([^)]*)\))?$/.exec(item);
    assert.ok(privilege, `a privilege the checks cannot read: ${item}`);
    assert.ok(!privileges.has(privilege[1]!), `${privilege[1]} twice in one statement`);
    privileges.set(privilege[1]!, privilege[2] === undefined ? null : privilege[2].split(",").map(unquote));
  }
  const kind = (match[2]?.toLowerCase() ?? "table") as Grant["kind"];
  return { privileges, kind, objects: topLevel(match[3]!), grantee: match[4]! };
}

const fixture = () => grantsFor("bridge_rw").map(parseGrant);

const ALLOWED: Readonly<Record<Grant["kind"], readonly string[]>> = {
  table: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  schema: ["USAGE"],
  sequence: ["USAGE"],
  function: ["EXECUTE"],
};

test("the grants fixture: plain GRANTs to bridge_rw only, no grant option, and only the privileges the bridge uses", () => {
  const grants = fixture();
  assert.ok(grants.length > 0);
  for (const grant of grants) {
    assert.equal(grant.grantee, "bridge_rw");
    for (const privilege of grant.privileges.keys()) {
      assert.ok(ALLOWED[grant.kind].includes(privilege), `${privilege} on a ${grant.kind}: ${grant.objects.join(", ")}`);
    }
  }
  assert.doesNotMatch(grantsFor("bridge_rw").join("\n"), /WITH GRANT OPTION|ALL PRIVILEGES|IN SCHEMA|ON DATABASE|TRUNCATE|REFERENCES|TRIGGER|MAINTAIN/i);
});

test("the grants fixture covers every table and sequence the bridge's schema creates, and each typed table column by column as the D1 emitter writes it", async () => {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  try {
    await prepareOwnerSchema(sql);
    const grants = fixture();
    const onTables = new Map<string, Grant>();
    for (const grant of grants.filter((g) => g.kind === "table")) {
      for (const object of grant.objects) {
        const merged = new Map(onTables.get(object)?.privileges ?? []);
        for (const [privilege, columns] of grant.privileges) merged.set(privilege, columns);
        onTables.set(object, { ...grant, privileges: merged });
      }
    }

    // The bridge's own tables: every table sync-schema.sql creates, and the
    // D1 money register the binder writes.
    const ddl = readFileSync(new URL("../src/state/sync-schema.sql", import.meta.url), "utf8");
    const bridgeTables = statementsOf(ddl).flatMap((statement) => {
      const created = /^CREATE TABLE IF NOT EXISTS ([a-z_.]+) \(/.exec(statement);
      return created === null ? [] : [created[1]!];
    });
    assert.ok(bridgeTables.length >= 7);
    const granted = [...onTables.keys()].filter((name) => /^(sync|raw)\./.test(name)).sort();
    assert.deepEqual(granted, [...bridgeTables, "sync.money_conversion_anomalies"].sort());

    const sequences = await sql.query<{ name: string }>(
      `SELECT n.nspname || '.' || c.relname AS name FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind = 'S' AND n.nspname IN ('sync', 'raw') ORDER BY 1`,
    );
    const grantedSequences = grants.filter((g) => g.kind === "sequence").flatMap((g) => g.objects).sort();
    assert.deepEqual(grantedSequences, sequences.rows.map((row) => row.name));

    // Typed tables: column-level only, every column but the loader's and the
    // compare's; a child table is replaced, never upserted.
    const NOT_THE_BRIDGES = new Set(["_migrated_at", "_row_hash"]);
    const typed = [...onTables.entries()].filter(([name]) => !/^(sync|raw)\./.test(name));
    assert.deepEqual(typed.map(([name]) => name).sort(), [
      "identity.siwenonces",
      "money_core.usermycashbacks",
      "money_core.usermycashbacks__balance",
    ]);
    for (const [name, grant] of typed) {
      const [schema, table] = name.split(".");
      const { rows } = await sql.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position",
        [schema!, table!],
      );
      const written = rows.map((row) => row.column_name).filter((column) => !NOT_THE_BRIDGES.has(column));
      const child = table!.includes("__");
      assert.deepEqual(grant.privileges.get("INSERT"), written, `${name}: INSERT lists every column the bridge writes, in table order`);
      assert.deepEqual(grant.privileges.get("SELECT"), child ? ["parent_id"] : written, `${name}: SELECT`);
      assert.deepEqual(grant.privileges.get("UPDATE"), child ? undefined : written.filter((column) => column !== "id"), `${name}: UPDATE`);
      assert.equal(grant.privileges.get("DELETE"), null, `${name}: DELETE`);
    }
  } finally {
    await db.close();
  }
});
