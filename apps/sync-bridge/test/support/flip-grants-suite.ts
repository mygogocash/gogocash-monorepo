// The flip grant generator (#3016 V6d; plan section 8.1, ADR-0002), written
// once and run on two engines: PGlite in `npm test`
// (test/flip-grants.test.ts), where the roles come from the real
// packages/db/roles/roles.sql, and a real postgres:17 in the pg tier
// (test/pg/flip-grants.pg.test.ts), where they are uniquely named roles with
// the manifest's attributes and memberships. Each test gets its own database
// and closes it.
//
// Every privilege probe runs in its own transaction under SET LOCAL ROLE, so a
// refused statement ends the transaction and takes the role with it.
// node-postgres discards a pooled connection whose statement failed, and a
// session-level role switch followed by a refusal would run the next
// statement as the harness superuser instead. The forward applier needs the
// session's identity (asRole) and only ever succeeds there.
//
// The mirrored tables are the synthetic app.accounts and its child
// app.accounts__links (./reverse-enqueue-suite.ts), and the real siwenonces
// DDL for the forward-applier case. Every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, ObjectId } from "mongodb";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import { createApplier } from "../../src/apply/applier.ts";
import { applyFlipGrants, functionOwnerGrantStatements, type GrantRoles } from "../../src/flip/grants.ts";
import {
  installEnqueueTriggers,
  MIRROR_METADATA_COLUMNS,
  readTableColumns,
  type MirrorSpec,
} from "../../src/reverse/enqueue-trigger.ts";
import { applyReverseSchema } from "../../src/reverse/schema.ts";
import { SqlError, type SqlClient, type SqlParam, type SqlQueryable } from "../../src/sql/client.ts";
import { ct, deleteOf, groupOf, NS as SIWE_NS, prepareDatabase, testRegistry, upsertOf } from "./applier-suite.ts";
import { asRole } from "./reverse-consumer-suite.ts";
import { ACCOUNTS_DDL, ACCOUNTS_NS, ACCOUNTS_SPEC } from "./reverse-enqueue-suite.ts";

export interface FlipGrantsHarness {
  readonly sql: SqlClient;
  /** The reverse path's three roles; PGlite uses the manifest's names. */
  readonly roles: GrantRoles;
  /** An app Worker role (customer_rw on PGlite): it writes app tables and nothing in sync. */
  readonly app: string;
  /** The USAGE-only group every role joins (domain_usage on PGlite). */
  readonly usage: string;
  /** Creates the roles and their memberships; the suite calls it after its DDL. */
  createRoles(): Promise<void>;
  close(): Promise<void>;
}
export type MakeFlipGrantsSql = () => Promise<FlipGrantsHarness>;

/**
 * Stand-ins for V4's sync.mirror_writes and V5's sync.stray_writes so the
 * grant step can name the tables, echoed_at, and the two stray EXECUTE
 * targets without installing the full reverse DDL.
 */
const LATER_SYNC_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS sync.mirror_writes (
  ns text NOT NULL,
  doc_id text NOT NULL,
  field_group text NOT NULL,
  write_seq bigint NOT NULL,
  paths_hash bytea NOT NULL,
  written_at timestamptz NOT NULL DEFAULT now(),
  echoed_at timestamptz
)`,
  `CREATE TABLE IF NOT EXISTS sync.stray_writes (
  ns text NOT NULL,
  id_hmac bytea NOT NULL,
  token bytea NOT NULL,
  paths text[] NOT NULL,
  detected_at timestamptz NOT NULL DEFAULT now()
)`,
  // Signatures only — bodies are unused; GRANT EXECUTE needs the regprocs.
  `CREATE OR REPLACE FUNCTION sync.stray_writes_take_unpaged(p_limit integer)
RETURNS TABLE (seq bigint, ns text, kind text)
LANGUAGE sql AS $fn$ SELECT NULL::bigint, NULL::text, NULL::text WHERE false $fn$`,
  "REVOKE ALL ON FUNCTION sync.stray_writes_take_unpaged(integer) FROM PUBLIC",
  `CREATE OR REPLACE FUNCTION sync.stray_writes_purge() RETURNS bigint
LANGUAGE sql AS $fn$ SELECT 0::bigint $fn$`,
  "REVOKE ALL ON FUNCTION sync.stray_writes_purge() FROM PUBLIC",
];

const ID_A = "65b0000000000000000000a1";
const ID_B = "65b0000000000000000000b2";

const PARENT = "app.accounts";
const CHILD = "app.accounts__links";
/** A table in the same schema with no spec: nothing grants anything on it. */
const UNMIRRORED = "app.unmirrored";

const ACCOUNTS_COLUMNS = [
  "id",
  "tier",
  "balance",
  "score",
  "displayName",
  "email",
  "email_state",
  "prefs",
  "tags",
  "links_state",
  "_null_present",
  "_extra_ejson",
  "_extra",
  "_src_ts",
  "_image_source",
  "_migrated_at",
  "_row_hash",
];
/** What bridge_rw may write while every group is Mongo-owned: all but the loader's and the compare's metadata. */
const FORWARD_COLUMNS = ACCOUNTS_COLUMNS.filter((column) => column !== "_migrated_at" && column !== "_row_hash");
const LINKS_COLUMNS = ["parent_id", "ordinal", "url", "_null_present", "_extra_ejson"];
/** ACCOUNTS_SPEC's profile group. */
const PROFILE = ["displayName", "email", "email_state", "prefs", "tags"];

const list = (columns: readonly string[]) => columns.join(",");
const without = (columns: readonly string[], drop: readonly string[]) =>
  columns.filter((column) => !drop.includes(column));

// ---------------------------------------------------------------- helpers

async function withDb(
  makeSql: MakeFlipGrantsSql,
  fn: (h: FlipGrantsHarness) => Promise<void>,
): Promise<void> {
  const h = await makeSql();
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

/**
 * The capture tables and the V4/V5 stand-ins, the synthetic tables with their
 * triggers and an unmirrored table, then the roles: USAGE on app through the
 * usage group (a stand-in for a D1 schema) and table-level DML for the app
 * role, as D1 final would give a Worker.
 */
async function prepare(h: FlipGrantsHarness, laterTables = true): Promise<void> {
  const { sql } = h;
  await applyReverseSchema(sql);
  if (laterTables) for (const statement of LATER_SYNC_DDL) await sql.query(statement);
  for (const statement of ACCOUNTS_DDL) await sql.query(statement);
  await sql.query(`CREATE TABLE ${UNMIRRORED} (id text PRIMARY KEY, amount_minor bigint)`);
  await installEnqueueTriggers(sql, ACCOUNTS_SPEC);
  await h.createRoles();
  await sql.query(`GRANT USAGE ON SCHEMA app TO ${quoteIdent(h.usage)}`);
  await sql.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ${PARENT}, ${CHILD}, ${UNMIRRORED} TO ${quoteIdent(h.app)}`,
  );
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

/** The flip's grant step: ownership as sync.ownership holds it, in one transaction. */
const grant = (h: FlipGrantsHarness, specs: readonly MirrorSpec[] = [ACCOUNTS_SPEC]) =>
  h.sql.transaction((tx) => applyFlipGrants(tx, specs, h.roles));

/** One statement as `role`, in its own transaction; resolves to its row count. */
function as(sql: SqlClient, role: string, text: string, params?: readonly SqlParam[]): Promise<number> {
  return sql.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE ${quoteIdent(role)}`);
    return (await tx.query(text, params)).rowCount;
  });
}

/**
 * `table` as `role` finds it in information_schema, with the forward binder's
 * own two queries (src/apply/bind.ts): its columns, and its primary key, which
 * table_constraints shows only to a role holding more than SELECT there.
 */
function shapeAs(sql: SqlClient, role: string, table: string): Promise<{ columns: string[]; key: string[] }> {
  const [schema, name] = table.split(".");
  return sql.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE ${quoteIdent(role)}`);
    const columns = await tx.query<{ column_name: string }>(
      `SELECT column_name::text FROM information_schema.columns
       WHERE table_schema = $1::text AND table_name = $2::text ORDER BY ordinal_position`,
      [schema, name],
    );
    const key = await tx.query<{ column_name: string }>(
      `SELECT k.column_name::text FROM information_schema.table_constraints c
       JOIN information_schema.key_column_usage k
         ON k.constraint_schema = c.constraint_schema AND k.constraint_name = c.constraint_name
        AND k.table_schema = c.table_schema AND k.table_name = c.table_name
       WHERE c.constraint_type = 'PRIMARY KEY' AND c.table_schema = $1::text AND c.table_name = $2::text
       ORDER BY k.ordinal_position`,
      [schema, name],
    );
    return { columns: columns.rows.map((row) => row.column_name), key: key.rows.map((row) => row.column_name) };
  });
}

async function rejectsWith(promise: Promise<unknown>, sqlState: string, label: string): Promise<void> {
  await assert.rejects(
    promise,
    (error: unknown) => error instanceof SqlError && error.sqlState === sqlState,
    label,
  );
}

/** `text` run as `role` is refused for privilege (42501). */
const refused = (sql: SqlClient, role: string, text: string, params?: readonly SqlParam[]) =>
  rejectsWith(as(sql, role, text, params), "42501", `${role}: ${text}`);

const TABLE_PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"];

/**
 * `role`'s effective privileges on `table` (inherited ones included): a
 * whole-table privilege as its name, a column privilege as NAME(columns) in
 * table order. Read from has_*_privilege, so nothing is refused.
 */
async function privilegesOf(sql: SqlQueryable, role: string, table: string): Promise<string[]> {
  const { rows } = await sql.query<{ privilege: string; whole: boolean; columns: string[] }>(
    `SELECT p.privilege,
            pg_catalog.has_table_privilege($1::text::name, $2::text::regclass, p.privilege) AS whole,
            ARRAY(
              SELECT a.attname::text FROM pg_catalog.pg_attribute a
               WHERE a.attrelid = $2::text::regclass AND a.attnum > 0 AND NOT a.attisdropped
                 AND p.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
                 AND pg_catalog.has_column_privilege($1::text::name, $2::text::regclass, a.attnum, p.privilege)
               ORDER BY a.attnum
            ) AS columns
       FROM pg_catalog.unnest($3::text[]) WITH ORDINALITY AS p(privilege, n)
      ORDER BY p.n`,
    [role, table, TABLE_PRIVILEGES],
  );
  return rows.flatMap((row) => {
    if (row.whole) return [row.privilege];
    return row.columns.length > 0 ? [`${row.privilege}(${list(row.columns)})`] : [];
  });
}

/** Every table and column ACL in app, identity and sync, and sync's schema ACL: what a grant run can change. */
async function aclSnapshot(sql: SqlQueryable): Promise<unknown> {
  const tables = await sql.query(
    `SELECT c.oid::regclass::text AS rel, c.relacl::text AS acl,
            ARRAY(
              SELECT a.attname::text || ' ' || a.attacl::text FROM pg_catalog.pg_attribute a
               WHERE a.attrelid = c.oid AND a.attnum > 0 AND a.attacl IS NOT NULL
               ORDER BY a.attnum
            ) AS columns
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('app', 'identity', 'sync') AND c.relkind = 'r'
      ORDER BY 1`,
  );
  const schema = await sql.query(
    "SELECT nspacl::text AS acl FROM pg_catalog.pg_namespace WHERE nspname = 'sync'",
  );
  return { tables: tables.rows, schema: schema.rows };
}

/** Every table in schema app, qualified. */
async function appTables(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ rel: string }>(
    `SELECT c.oid::regclass::text AS rel FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'app' AND c.relkind = 'r' ORDER BY 1`,
  );
  return rows.map((row) => row.rel);
}

/** The enqueue functions of the mirrored tables and the TRUNCATE guard, as regprocedure text. */
async function enqueueFunctions(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ fn: string }>(
    `SELECT DISTINCT t.tgfoid::regprocedure::text AS fn FROM pg_catalog.pg_trigger t
      WHERE t.tgrelid IN ($1::text::regclass, $2::text::regclass) AND NOT t.tgisinternal
      ORDER BY 1`,
    [PARENT, CHILD],
  );
  return rows.map((row) => row.fn);
}

/** TRUNCATE of the mirrored tables, with every group set back to Mongo, succeeds; both are rolled back. */
async function truncatesWhileMongoOwned(sql: SqlClient): Promise<void> {
  const rollback = new Error("rollback");
  await assert.rejects(
    sql.transaction(async (tx) => {
      await tx.query("UPDATE sync.ownership SET owner = 'mongo'");
      await tx.query(`TRUNCATE ${PARENT}, ${CHILD}`);
      throw rollback;
    }),
    (error: unknown) => error === rollback,
    "TRUNCATE while Mongo-owned",
  );
  const { rows } = await sql.query<{ pg: string }>("SELECT count(*)::text AS pg FROM sync.ownership WHERE owner = 'pg'");
  assert.notEqual(rows[0]?.pg, "0", "the ownership change was rolled back");
}

async function outboxKeys(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ key: string }>(
    "SELECT doc_id || '/' || field_group AS key FROM sync.mirror_outbox ORDER BY 1",
  );
  return rows.map((row) => row.key);
}

// ------------------------------------------------------------------ suite

export function flipGrantsSuite(makeSql: MakeFlipGrantsSql, label: string): void {
  test(`${label}: with every group Mongo-owned, bridge_rw writes every mirrored column but the key, bridge_reverse only reads, and the function owner gets nothing`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql, roles } = h;
      await prepare(h);
      await grant(h);

      assert.deepEqual(await privilegesOf(sql, roles.forward, PARENT), [
        `SELECT(${list(FORWARD_COLUMNS)})`,
        `INSERT(${list(FORWARD_COLUMNS)})`,
        `UPDATE(${list(without(FORWARD_COLUMNS, ["id"]))})`,
        "DELETE",
      ]);
      assert.deepEqual(await privilegesOf(sql, roles.forward, CHILD), [
        "SELECT(parent_id)",
        `INSERT(${list(LINKS_COLUMNS)})`,
        "DELETE",
      ]);
      assert.deepEqual(await privilegesOf(sql, roles.reverse, PARENT), [`SELECT(${list(ACCOUNTS_COLUMNS)})`]);
      assert.deepEqual(await privilegesOf(sql, roles.reverse, CHILD), [`SELECT(${list(LINKS_COLUMNS)})`]);
      for (const table of await appTables(sql)) {
        assert.deepEqual(await privilegesOf(sql, roles.functionOwner, table), [], table);
      }

      // The sync tables: the consumer's documented set (ADR-0002), the
      // function owner's two, and bridge_rw's ownership read and V4/V5 rows.
      const syncTable = async (table: string) =>
        Promise.all([roles.forward, roles.reverse, roles.functionOwner].map((role) => privilegesOf(sql, role, table)));
      assert.deepEqual(await syncTable("sync.ownership"), [["SELECT"], ["SELECT"], ["SELECT"]]);
      // The owner's SELECT covers only the enqueue's ON CONFLICT arbiter.
      assert.deepEqual(await syncTable("sync.mirror_outbox"), [
        [],
        ["SELECT", "DELETE"],
        ["SELECT(ns,doc_id,field_group,xid)", "INSERT"],
      ]);
      assert.deepEqual(await syncTable("sync.mirror_consumer"), [[], ["SELECT", "UPDATE"], []]);
      assert.deepEqual(await syncTable("sync.mirror_writes"), [
        ["SELECT", "UPDATE(echoed_at)"],
        ["INSERT"],
        [],
      ]);
      assert.deepEqual(await syncTable("sync.stray_writes"), [["INSERT"], [], []]);
      const fnPriv = await sql.query<{ take: boolean; purge: boolean }>(
        `SELECT has_function_privilege($1, 'sync.stray_writes_take_unpaged(integer)', 'EXECUTE') AS take,
                has_function_privilege($1, 'sync.stray_writes_purge()', 'EXECUTE') AS purge`,
        [roles.forward],
      );
      assert.deepEqual(fnPriv.rows[0], { take: true, purge: true });
      for (const role of [roles.reverse, roles.functionOwner]) {
        const denied = await sql.query<{ take: boolean; purge: boolean }>(
          `SELECT has_function_privilege($1, 'sync.stray_writes_take_unpaged(integer)', 'EXECUTE') AS take,
                  has_function_privilege($1, 'sync.stray_writes_purge()', 'EXECUTE') AS purge`,
          [role],
        );
        assert.deepEqual(denied.rows[0], { take: false, purge: false }, role);
      }
      const usage = await sql.query<{ usage: boolean }>(
        "SELECT pg_catalog.has_schema_privilege(r::name, 'sync', 'USAGE') AS usage FROM pg_catalog.unnest($1::text[]) AS r",
        [[roles.forward, roles.reverse, roles.functionOwner]],
      );
      assert.deepEqual(usage.rows.map((row) => row.usage), [true, true, true]);

      // The forward binder's statement shapes run: an upsert by key, the
      // child rows replaced by delete and insert, and a delete.
      const upsert = `INSERT INTO ${PARENT} (id, tier, email, _src_ts) VALUES ($1::text, 'gold', 'synthetic@example.invalid', 1)
        ON CONFLICT (id) DO UPDATE SET tier = EXCLUDED.tier, email = EXCLUDED.email, _src_ts = EXCLUDED._src_ts`;
      assert.equal(await as(sql, roles.forward, upsert, [ID_A]), 1);
      assert.equal(await as(sql, roles.forward, upsert, [ID_A]), 1);
      assert.equal(await as(sql, roles.forward, `DELETE FROM ${CHILD} WHERE parent_id = $1::text`, [ID_A]), 0);
      assert.equal(
        await as(sql, roles.forward, `INSERT INTO ${CHILD} (parent_id, ordinal, url) VALUES ($1::text, 0, 'https://example.invalid/a')`, [ID_A]),
        1,
      );
      assert.equal(await as(sql, roles.forward, `DELETE FROM ${CHILD} WHERE parent_id = $1::text`, [ID_A]), 1);
      assert.equal(await as(sql, roles.forward, `DELETE FROM ${PARENT} WHERE id = $1::text`, [ID_A]), 1);
      // The loader's and the compare's metadata stay out of reach.
      await refused(sql, roles.forward, `SELECT _row_hash FROM ${PARENT}`);
      await refused(sql, roles.forward, `UPDATE ${PARENT} SET _migrated_at = now()`);
    });
  });

  test(`${label}: after a flip, bridge_rw's UPDATE of a PG-owned column is refused (42501) while a Mongo-owned column succeeds, and it still reads every mirrored column`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql, roles } = h;
      await prepare(h);
      await sql.query(`INSERT INTO ${PARENT} (id, tier, email) VALUES ($1::text, 'gold', 'synthetic@example.invalid')`, [ID_A]);
      await sql.query(`INSERT INTO ${CHILD} (parent_id, ordinal, url) VALUES ($1::text, 0, 'https://example.invalid/a')`, [ID_A]);
      await own(sql, { profile: "pg" });
      await grant(h);

      const mongoOwned = without(FORWARD_COLUMNS, PROFILE);
      assert.deepEqual(await privilegesOf(sql, roles.forward, PARENT), [
        `SELECT(${list(FORWARD_COLUMNS)})`,
        `INSERT(${list(mongoOwned)})`,
        `UPDATE(${list(without(mongoOwned, ["id"]))})`,
      ]);
      // What forward ownership reads (#3016 F1): the table's shape, the
      // stored PG-owned columns and child rows its change detection compares,
      // and whether the row exists before a split delete.
      assert.deepEqual(await shapeAs(sql, roles.forward, PARENT), { columns: FORWARD_COLUMNS, key: ["id"] });
      assert.equal(await as(sql, roles.forward, `SELECT 1 FROM ${PARENT} WHERE id = $1::text`, [ID_A]), 1);
      assert.equal(
        await as(sql, roles.forward, `SELECT "displayName", email, email_state, prefs, tags, _null_present FROM ${PARENT} WHERE id = $1::text`, [ID_A]),
        1,
      );

      assert.equal(await as(sql, roles.forward, `UPDATE ${PARENT} SET tier = 'silver' WHERE id = $1::text`, [ID_A]), 1);
      await refused(sql, roles.forward, `UPDATE ${PARENT} SET email = 'other@example.invalid' WHERE id = $1::text`, [ID_A]);
      await refused(sql, roles.forward, `UPDATE ${PARENT} SET "displayName" = 'Synthetic' WHERE id = $1::text`, [ID_A]);
      // A whole-row upsert, as the forward binder writes today, names a
      // PG-owned column and is refused; the Mongo-owned subset lands.
      await refused(
        sql,
        roles.forward,
        `INSERT INTO ${PARENT} (id, tier, email) VALUES ($1::text, 'gold', 'other@example.invalid')
         ON CONFLICT (id) DO UPDATE SET tier = EXCLUDED.tier, email = EXCLUDED.email`,
        [ID_A],
      );
      assert.equal(
        await as(
          sql,
          roles.forward,
          `INSERT INTO ${PARENT} (id, tier, _src_ts) VALUES ($1::text, 'platinum', 2)
           ON CONFLICT (id) DO UPDATE SET tier = EXCLUDED.tier, _src_ts = EXCLUDED._src_ts`,
          [ID_A],
        ),
        1,
      );
      // A delete writes every group; the key is never updated.
      await refused(sql, roles.forward, `DELETE FROM ${PARENT} WHERE id = $1::text`, [ID_A]);
      await refused(sql, roles.forward, `UPDATE ${PARENT} SET id = $2::text WHERE id = $1::text`, [ID_A, ID_B]);

      const row = await sql.query<{ tier: string; email: string }>(`SELECT tier, email FROM ${PARENT} WHERE id = $1::text`, [ID_A]);
      assert.deepEqual(row.rows, [{ tier: "platinum", email: "synthetic@example.invalid" }]);

      // The links group still belongs to Mongo, so its child rows are
      // writable; once it flips they are read-only. REFERENCES on the parent
      // column keeps the table's primary key visible to the binder.
      assert.equal(await as(sql, roles.forward, `DELETE FROM ${CHILD} WHERE parent_id = $1::text`, [ID_A]), 1);
      await own(sql, { links: "pg" });
      await grant(h);
      await sql.query(`INSERT INTO ${CHILD} (parent_id, ordinal, url) VALUES ($1::text, 0, 'https://example.invalid/c')`, [ID_A]);
      assert.deepEqual(await privilegesOf(sql, roles.forward, CHILD), [`SELECT(${list(LINKS_COLUMNS)})`, "REFERENCES(parent_id)"]);
      assert.deepEqual(await shapeAs(sql, roles.forward, CHILD), { columns: LINKS_COLUMNS, key: ["parent_id", "ordinal"] });
      assert.equal(await as(sql, roles.forward, `SELECT * FROM ${CHILD} WHERE parent_id = $1::text`, [ID_A]), 1);
      await refused(sql, roles.forward, `INSERT INTO ${CHILD} (parent_id, ordinal, url) VALUES ($1::text, 1, 'https://example.invalid/b')`, [ID_A]);
      await refused(sql, roles.forward, `UPDATE ${CHILD} SET url = 'https://example.invalid/d' WHERE parent_id = $1::text`, [ID_A]);
      await refused(sql, roles.forward, `DELETE FROM ${CHILD} WHERE parent_id = $1::text`, [ID_A]);

      // Every group PG-owned: the forward bridge writes nothing on the table
      // but still reads it, and still finds its shape and key.
      await own(sql, { core: "pg" });
      await grant(h);
      assert.deepEqual(await privilegesOf(sql, roles.forward, PARENT), [`SELECT(${list(FORWARD_COLUMNS)})`, "REFERENCES(id)"]);
      assert.deepEqual(await shapeAs(sql, roles.forward, PARENT), { columns: FORWARD_COLUMNS, key: ["id"] });
      assert.equal(await as(sql, roles.forward, `SELECT 1 FROM ${PARENT} WHERE id = $1::text`, [ID_A]), 1);
      await refused(sql, roles.forward, `UPDATE ${PARENT} SET tier = 'gold' WHERE id = $1::text`, [ID_A]);
      await refused(sql, roles.forward, `UPDATE ${PARENT} SET _null_present = '{}' WHERE id = $1::text`, [ID_A]);
      await refused(sql, roles.forward, `INSERT INTO ${PARENT} (id) VALUES ($1::text)`, [ID_B]);
      await refused(sql, roles.forward, `DELETE FROM ${PARENT} WHERE id = $1::text`, [ID_A]);
      await refused(sql, roles.forward, `SELECT _row_hash FROM ${PARENT}`);
    });
  });

  test(`${label}: bridge_reverse cannot write any app table, and reads only the mirrored columns and its sync rows`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql, roles } = h;
      await prepare(h);
      await sql.query(`INSERT INTO ${PARENT} (id, tier) VALUES ($1::text, 'gold')`, [ID_A]);
      await sql.query(`INSERT INTO ${CHILD} (parent_id, ordinal) VALUES ($1::text, 0)`, [ID_A]);
      await own(sql, { profile: "pg", links: "pg" });
      await grant(h);

      for (const table of await appTables(sql)) {
        const held = await privilegesOf(sql, roles.reverse, table);
        assert.deepEqual(held.filter((privilege) => !privilege.startsWith("SELECT")), [], table);
      }
      assert.deepEqual(await privilegesOf(sql, roles.reverse, UNMIRRORED), []);

      assert.equal(await as(sql, roles.reverse, `SELECT * FROM ${PARENT}`), 1);
      assert.equal(await as(sql, roles.reverse, `SELECT * FROM ${CHILD}`), 1);
      await refused(sql, roles.reverse, `INSERT INTO ${PARENT} (id) VALUES ($1::text)`, [ID_B]);
      await refused(sql, roles.reverse, `UPDATE ${PARENT} SET email = 'synthetic@example.invalid' WHERE id = $1::text`, [ID_A]);
      await refused(sql, roles.reverse, `DELETE FROM ${PARENT} WHERE id = $1::text`, [ID_A]);
      await refused(sql, roles.reverse, `INSERT INTO ${CHILD} (parent_id, ordinal) VALUES ($1::text, 1)`, [ID_A]);
      await refused(sql, roles.reverse, `DELETE FROM ${CHILD} WHERE parent_id = $1::text`, [ID_A]);
      await refused(sql, roles.reverse, `SELECT * FROM ${UNMIRRORED}`);
      // With every group back to Mongo inside the probe's transaction the
      // TRUNCATE guard lets it through, so this 42501 is the missing privilege.
      await rejectsWith(
        sql.transaction(async (tx) => {
          await tx.query("UPDATE sync.ownership SET owner = 'mongo'");
          await tx.query(`SET LOCAL ROLE ${quoteIdent(roles.reverse)}`);
          await tx.query(`TRUNCATE ${CHILD}`);
        }),
        "42501",
        "bridge_reverse TRUNCATE of a Mongo-owned table",
      );

      // Its sync rows: it deletes what it mirrored, never enqueues or flips.
      assert.equal(await as(sql, roles.reverse, "DELETE FROM sync.mirror_outbox WHERE ns = $1::text", [ACCOUNTS_NS]), 0);
      await refused(
        sql,
        roles.reverse,
        "INSERT INTO sync.mirror_outbox (ns, doc_id, field_group, xid) VALUES ($1::text, $2::text, 'profile', pg_catalog.pg_current_xact_id())",
        [ACCOUNTS_NS, ID_A],
      );
      await refused(sql, roles.reverse, "UPDATE sync.ownership SET owner = 'mongo'");
      await refused(sql, roles.reverse, "SELECT * FROM sync.stray_writes");
    });
  });

  test(`${label}: the function owner cannot read app tables, yet as the enqueue functions' owner it captures and guards TRUNCATE`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql, roles } = h;
      await prepare(h);
      await own(sql, { profile: "pg" });
      await grant(h);
      const functions = await enqueueFunctions(sql);
      assert.equal(functions.length, 3);
      for (const fn of functions) await sql.query(`ALTER FUNCTION ${fn} OWNER TO ${quoteIdent(roles.functionOwner)}`);

      for (const table of await appTables(sql)) {
        assert.deepEqual(await privilegesOf(sql, roles.functionOwner, table), [], table);
      }
      await refused(sql, roles.functionOwner, `SELECT id FROM ${PARENT}`);
      await refused(sql, roles.functionOwner, `SELECT parent_id FROM ${CHILD}`);
      await refused(sql, roles.functionOwner, `SELECT * FROM ${UNMIRRORED}`);
      await refused(sql, roles.functionOwner, "SELECT * FROM sync.mirror_outbox");
      await refused(sql, roles.functionOwner, "UPDATE sync.ownership SET owner = 'mongo'");

      // An app write is captured through functions that run as the owner,
      // with only its two sync grants and USAGE.
      assert.equal(
        await as(sql, h.app, `INSERT INTO ${PARENT} (id, "displayName") VALUES ($1::text, 'Synthetic')`, [ID_A]),
        1,
      );
      assert.equal(await as(sql, h.app, `INSERT INTO ${CHILD} (parent_id, ordinal) VALUES ($1::text, 0)`, [ID_A]), 1);
      assert.deepEqual(await outboxKeys(sql), [`${ID_A}/profile`]);
      await rejectsWith(sql.transaction((tx) => tx.query(`TRUNCATE ${PARENT}`)), "42501", "TRUNCATE while PG-owned");
      // The guard reads sync.ownership as its owner: with every group back to
      // Mongo the same TRUNCATE goes through (and is rolled back here), so the
      // refusal above was the guard's own, not a grant the owner lacks.
      await truncatesWhileMongoOwned(sql);
    });
  });

  test(`${label}: applying twice is a no-op, and a rollback to Mongo ownership restores bridge_rw's grants exactly`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql, roles } = h;
      await prepare(h);
      const appBefore = await privilegesOf(sql, h.app, PARENT);
      // Broader grants from before: the first apply narrows them to exactly
      // the generated set, on the sync tables and the mirrored ones alike.
      await sql.query(`GRANT DELETE, UPDATE ON sync.mirror_writes TO ${quoteIdent(roles.forward)}`);
      await sql.query(`GRANT SELECT ON sync.stray_writes TO ${quoteIdent(roles.functionOwner)}`);
      await sql.query(`GRANT UPDATE ON ${PARENT} TO ${quoteIdent(roles.reverse)}`);

      await grant(h);
      assert.deepEqual(await privilegesOf(sql, roles.forward, "sync.mirror_writes"), ["SELECT", "UPDATE(echoed_at)"]);
      assert.deepEqual(await privilegesOf(sql, roles.functionOwner, "sync.stray_writes"), []);
      assert.deepEqual(await privilegesOf(sql, roles.reverse, PARENT), [`SELECT(${list(ACCOUNTS_COLUMNS)})`]);
      const mongoOwned = await aclSnapshot(sql);
      await grant(h);
      assert.deepEqual(await aclSnapshot(sql), mongoOwned);

      await own(sql, { profile: "pg", links: "pg" });
      await grant(h);
      const flipped = await aclSnapshot(sql);
      assert.notDeepEqual(flipped, mongoOwned);
      await grant(h);
      assert.deepEqual(await aclSnapshot(sql), flipped);

      // Rollback step 5: the ownership rows go back to Mongo with the grants.
      await own(sql, { profile: "mongo", links: "mongo" });
      await grant(h);
      assert.deepEqual(await aclSnapshot(sql), mongoOwned);
      assert.deepEqual(await privilegesOf(sql, roles.forward, PARENT), [
        `SELECT(${list(FORWARD_COLUMNS)})`,
        `INSERT(${list(FORWARD_COLUMNS)})`,
        `UPDATE(${list(without(FORWARD_COLUMNS, ["id"]))})`,
        "DELETE",
      ]);
      // Only the three roles are touched.
      assert.deepEqual(await privilegesOf(sql, h.app, PARENT), appBefore);
    });
  });

  test(`${label}: at install, before V4's and V5's tables exist, the function owner's own grants let it capture and guard TRUNCATE`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql, roles } = h;
      await prepare(h, false);
      await sql.transaction(async (tx) => {
        for (const statement of functionOwnerGrantStatements(h.roles)) await tx.query(statement);
      });
      for (const fn of await enqueueFunctions(sql)) {
        await sql.query(`ALTER FUNCTION ${fn} OWNER TO ${quoteIdent(roles.functionOwner)}`);
      }
      assert.deepEqual(await privilegesOf(sql, roles.functionOwner, "sync.ownership"), ["SELECT"]);
      assert.deepEqual(await privilegesOf(sql, roles.functionOwner, "sync.mirror_outbox"), [
        "SELECT(ns,doc_id,field_group,xid)",
        "INSERT",
      ]);
      for (const table of await appTables(sql)) {
        assert.deepEqual(await privilegesOf(sql, roles.functionOwner, table), [], table);
      }

      // Every group Mongo-owned: an app write enqueues nothing, and TRUNCATE
      // passes the guard. A PG-owned group: the write is captured, and
      // TRUNCATE is refused.
      assert.equal(await as(sql, h.app, `INSERT INTO ${PARENT} (id, "displayName") VALUES ($1::text, 'Synthetic')`, [ID_A]), 1);
      assert.deepEqual(await outboxKeys(sql), []);
      await own(sql, { profile: "pg" });
      assert.equal(await as(sql, h.app, `UPDATE ${PARENT} SET "displayName" = 'Other' WHERE id = $1::text`, [ID_A]), 1);
      assert.deepEqual(await outboxKeys(sql), [`${ID_A}/profile`]);
      await rejectsWith(sql.transaction((tx) => tx.query(`TRUNCATE ${PARENT}`)), "42501", "TRUNCATE while PG-owned");
      await truncatesWhileMongoOwned(sql);

      // The statements only add: run again, they change nothing.
      const before = await aclSnapshot(sql);
      await sql.transaction(async (tx) => {
        for (const statement of functionOwnerGrantStatements(h.roles)) await tx.query(statement);
      });
      assert.deepEqual(await aclSnapshot(sql), before);
    });
  });

  test(`${label}: before V4's and V5's tables exist the grant step fails (42P01) and changes nothing`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql } = h;
      await prepare(h, false);
      const before = await aclSnapshot(sql);
      await rejectsWith(grant(h), "42P01", "grant without sync.mirror_writes");
      assert.deepEqual(await aclSnapshot(sql), before);
    });
  });

  test(`${label}: a privilege that reaches the roles through a group or PUBLIC fails the grant step (grant-not-effective) and changes nothing`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql, roles } = h;
      await prepare(h);
      await grant(h);
      const notEffective = async (table: string, label: string) => {
        const before = await aclSnapshot(sql);
        await assert.rejects(
          grant(h),
          (error: unknown) => error instanceof Error && error.message === `grant-not-effective ${table}`,
          label,
        );
        assert.deepEqual(await aclSnapshot(sql), before, label);
      };

      // REVOKE ALL takes back only the applying role's grants. UPDATE given
      // to the usage group reaches bridge_reverse and the function owner.
      await sql.query(`GRANT UPDATE ON ${PARENT} TO ${quoteIdent(h.usage)}`);
      await notEffective(PARENT, "usage group UPDATE");
      await sql.query(`REVOKE UPDATE ON ${PARENT} FROM ${quoteIdent(h.usage)}`);

      // PUBLIC's SELECT would let the function owner read an app table.
      await sql.query(`GRANT SELECT ON ${CHILD} TO PUBLIC`);
      await notEffective(CHILD, "PUBLIC SELECT");
      await sql.query(`REVOKE SELECT ON ${CHILD} FROM PUBLIC`);

      // bridge_rw inheriting the app role's table DML: harmless while Mongo
      // owns every group, refused once a group is PG-owned.
      await sql.query(`GRANT ${quoteIdent(h.app)} TO ${quoteIdent(roles.forward)} WITH INHERIT TRUE, SET FALSE`);
      await grant(h);
      await own(sql, { profile: "pg" });
      await notEffective(PARENT, "bridge_rw inherits UPDATE on a PG-owned group");
      await sql.query(`REVOKE ${quoteIdent(h.app)} FROM ${quoteIdent(roles.forward)}`);
      await grant(h);
    });
  });

  test(`${label}: an ownership row for a group no spec defines fails the grant step and changes nothing`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql } = h;
      await prepare(h);
      await own(sql, { wallets: "pg" });
      const before = await aclSnapshot(sql);
      await assert.rejects(grant(h), (error: unknown) => error instanceof Error && /^ownership-unknown /.test(error.message));
      assert.deepEqual(await aclSnapshot(sql), before);
    });
  });

  test(`${label}: the real forward applier runs as bridge_rw on the generated grants alone, and again after a flip and rollback`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql, roles } = h;
      await prepareDatabase(sql);
      await applyReverseSchema(sql);
      for (const statement of LATER_SYNC_DDL) await sql.query(statement);
      const columns = await readTableColumns(sql, "identity", ["siwenonces"]);
      const all = columns.get("siwenonces") ?? [];
      const spec: MirrorSpec = {
        ns: SIWE_NS,
        schema: "identity",
        table: "siwenonces",
        groups: [
          {
            name: "core",
            columns: all.filter(
              (column) => column !== "nonce" && column !== "_null_present" && !MIRROR_METADATA_COLUMNS.includes(column),
            ),
          },
          { name: "nonce", columns: ["nonce"], presenceNames: ["nonce"] },
        ],
      };
      await installEnqueueTriggers(sql, spec);
      await h.createRoles();

      // The forward state's own grants (the #3020 fixture's shape); nothing
      // on identity.siwenonces, which only the generated grants cover.
      const forward = quoteIdent(roles.forward);
      await sql.query(`GRANT USAGE ON SCHEMA sync, raw, identity TO ${forward}`);
      await sql.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON raw.docs, sync.checkpoint, sync.checkpoint_history,
           sync.delete_log, sync.unmapped_events, sync.stream_counts, sync.image_rebuilds,
           sync.money_conversion_anomalies TO ${forward}`,
      );
      await sql.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA sync TO ${forward}`);
      await sql.query(`REVOKE ALL ON SEQUENCE sync.mirror_outbox_seq_seq FROM ${forward}`);
      await grant(h, [spec]);

      const id = "65c0000000000000000000d4";
      const doc = (nonce: string, updatedAtMs: number) =>
        new Uint8Array(
          BSON.serialize({
            _id: new ObjectId(id),
            __v: 0,
            address: "0xsynthetic",
            createdAt: new Date(1_759_000_000_123),
            nonce,
            updatedAt: new Date(updatedAtMs),
          }),
        );
      const applier = createApplier({ sql, registry: testRegistry() });
      const apply = (seconds: number, token: number, event: ReturnType<typeof upsertOf>) =>
        asRole(sql, roles.forward, () => applier.apply(groupOf(ct(seconds), token, [event])));
      const rows = async () =>
        (await sql.query<{ nonce: string }>("SELECT nonce FROM identity.siwenonces WHERE id = $1::text", [id])).rows;

      await apply(1, 1, upsertOf(SIWE_NS, id, doc("nonce-1", 1_759_000_000_124)));
      assert.deepEqual(await rows(), [{ nonce: "nonce-1" }]);
      const mongoOwned = await aclSnapshot(sql);

      await own(sql, { nonce: "pg" }, SIWE_NS);
      await grant(h, [spec]);
      const updatable = await sql.query<{ nonce: boolean; address: boolean; remove: boolean }>(
        `SELECT pg_catalog.has_column_privilege($1::text::name, 'identity.siwenonces', 'nonce', 'UPDATE') AS nonce,
                pg_catalog.has_column_privilege($1::text::name, 'identity.siwenonces', 'address', 'UPDATE') AS address,
                pg_catalog.has_table_privilege($1::text::name, 'identity.siwenonces', 'DELETE') AS remove`,
        [roles.forward],
      );
      assert.deepEqual(updatable.rows, [{ nonce: false, address: true, remove: false }]);

      await own(sql, { nonce: "mongo" }, SIWE_NS);
      await grant(h, [spec]);
      assert.deepEqual(await aclSnapshot(sql), mongoOwned);
      await apply(2, 2, upsertOf(SIWE_NS, id, doc("nonce-2", 1_759_000_000_200)));
      assert.deepEqual(await rows(), [{ nonce: "nonce-2" }]);
      await apply(3, 3, deleteOf(SIWE_NS, id));
      assert.deepEqual(await rows(), []);
    });
  });
}
