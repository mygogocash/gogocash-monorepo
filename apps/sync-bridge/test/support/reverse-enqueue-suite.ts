// The reverse mirror's capture (#3016 V1; plan section 8.1, ADR-0002), written
// once and run on two engines: PGlite in `npm test`
// (test/reverse-enqueue.test.ts) and a real postgres:18 in the pg tier
// (test/pg/reverse-enqueue.pg.test.ts). Each test gets its own database and
// its own role names from `makeSql`, and closes them.
//
// The tables are synthetic (app.accounts and its child app.accounts__links),
// shaped like the D1 emitter's output: value columns, a <f>_state presence
// column, _null_present, the fidelity and metadata columns, and a child table
// keyed by parent_id. The forward-applier case uses the real siwenonces DDL
// through the applier suite's set-up. Every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON, ObjectId } from "mongodb";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import { createApplier } from "../../src/apply/applier.ts";
import {
  installEnqueueTriggers,
  MIRROR_METADATA_COLUMNS,
  MirrorSpecError,
  readTableColumns,
  type MirrorSpec,
} from "../../src/reverse/enqueue-trigger.ts";
import { applyReverseSchema } from "../../src/reverse/schema.ts";
import { SqlError, type SqlClient, type SqlQueryable } from "../../src/sql/client.ts";
import {
  ct,
  groupOf,
  NS as SIWE_NS,
  prepareDatabase,
  testRegistry,
  upsertOf,
} from "./applier-suite.ts";

export interface ReverseHarness {
  readonly sql: SqlClient;
  /**
   * The roles a test may create. Roles are cluster-wide, so the pg tier
   * makes the names unique and drops them in `close`; PGlite uses the real
   * names, bridge_rw included.
   */
  readonly roles: { readonly app: string; readonly bridge: string };
  close(): Promise<void>;
}
export type MakeReverseSql = () => Promise<ReverseHarness>;

export const ACCOUNTS_NS = "gogocash.accounts";
const ID_A = "65b0000000000000000000a1";
const ID_B = "65b0000000000000000000b2";
const ID_C = "65b0000000000000000000c3";

export const ACCOUNTS_DDL = [
  "CREATE SCHEMA app",
  `CREATE TABLE app.accounts (
  id text COLLATE "C" PRIMARY KEY CHECK (id ~ '^[0-9a-f]{24}$'),
  tier text,
  balance numeric,
  score double precision,
  "displayName" text,
  email text,
  email_state text CHECK (email_state IN ('missing', 'null', 'empty', 'value')),
  prefs jsonb,
  tags text[],
  links_state text CHECK (links_state IN ('missing', 'null', 'empty', 'value')),
  _null_present text[] NOT NULL DEFAULT '{}',
  _extra_ejson json,
  _extra jsonb,
  _src_ts bigint,
  _image_source text,
  _migrated_at timestamptz(3),
  _row_hash bytea
)`,
  `CREATE TABLE app.accounts__links (
  parent_id text COLLATE "C" NOT NULL,
  ordinal integer NOT NULL,
  url text,
  _null_present text[] NOT NULL DEFAULT '{}',
  _extra_ejson json,
  PRIMARY KEY (parent_id, ordinal)
)`,
];

/** core is the money-like group, profile the identity-like one, links owns the child table. */
export const ACCOUNTS_SPEC: MirrorSpec = {
  ns: ACCOUNTS_NS,
  schema: "app",
  table: "accounts",
  groups: [
    {
      name: "core",
      columns: ["id", "tier", "balance", "score", "_extra_ejson", "_extra"],
      presenceNames: ["tier", "balance", "score"],
    },
    {
      name: "profile",
      columns: ["displayName", "email", "email_state", "prefs", "tags"],
      presenceNames: ["displayName", "prefs", "tags"],
    },
    { name: "links", columns: ["links_state"] },
  ],
  children: [{ table: "accounts__links", group: "links" }],
};

// ---------------------------------------------------------------- helpers

async function withDb(
  makeSql: MakeReverseSql,
  fn: (h: ReverseHarness) => Promise<void>,
): Promise<void> {
  const h = await makeSql();
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

/** The capture tables, the synthetic tables with their triggers, and both roles with table privileges only. */
async function prepare(h: ReverseHarness): Promise<void> {
  const { sql, roles } = h;
  await applyReverseSchema(sql);
  for (const statement of ACCOUNTS_DDL) await sql.query(statement);
  await installEnqueueTriggers(sql, ACCOUNTS_SPEC);
  for (const role of [roles.app, roles.bridge]) {
    await sql.query(`CREATE ROLE ${quoteIdent(role)} NOLOGIN`);
    await sql.query(`GRANT USAGE ON SCHEMA app TO ${quoteIdent(role)}`);
    await sql.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON app.accounts, app.accounts__links TO ${quoteIdent(role)}`,
    );
  }
}

/** Runs `fn` with session_user and current_user set to `role`, then restores the caller. */
async function asRole<T>(sql: SqlClient, role: string, fn: () => Promise<T>): Promise<T> {
  const { rows } = await sql.query<{ home: string }>("SELECT session_user::text AS home");
  const home = rows[0]!.home;
  await sql.query(`SET SESSION AUTHORIZATION ${quoteIdent(role)}`);
  try {
    return await fn();
  } finally {
    // RESET and SET LOCAL do not restore the user on every engine; this does.
    await sql.query(`SET SESSION AUTHORIZATION ${quoteIdent(home)}`);
  }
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

interface OutboxRow {
  readonly ns: string;
  readonly doc_id: string;
  readonly field_group: string;
  readonly xid: string;
}

async function outboxOf(sql: SqlQueryable): Promise<OutboxRow[]> {
  const { rows } = await sql.query<Record<string, unknown>>(
    "SELECT ns, doc_id, field_group, xid::text AS xid FROM sync.mirror_outbox ORDER BY seq",
  );
  return rows.map((row) => ({
    ns: row.ns as string,
    doc_id: row.doc_id as string,
    field_group: row.field_group as string,
    xid: row.xid as string,
  }));
}

/** The outbox as sorted `doc_id/field_group` keys, the shape most cases assert. */
async function keysOf(sql: SqlQueryable): Promise<string[]> {
  return (await outboxOf(sql)).map((row) => `${row.doc_id}/${row.field_group}`).sort();
}

const clearOutbox = (sql: SqlQueryable) => sql.query("DELETE FROM sync.mirror_outbox");

async function rejectsWith(promise: Promise<unknown>, sqlState: string): Promise<void> {
  await assert.rejects(
    promise,
    (error: unknown) => error instanceof SqlError && error.sqlState === sqlState,
  );
}

const insertAccount = (
  sql: SqlQueryable,
  id: string,
  cells: Readonly<Record<string, string | null>> = {},
) => {
  const names = ["id", ...Object.keys(cells)];
  const values = [id, ...Object.values(cells)];
  return sql.query(
    `INSERT INTO app.accounts (${names.map(quoteIdent).join(", ")})
     VALUES (${values.map((_, i) => `$${i + 1}`).join(", ")})`,
    values,
  );
};

const setAccount = (sql: SqlQueryable, id: string, assignments: string, params: readonly string[] = []) =>
  sql.query(`UPDATE app.accounts SET ${assignments} WHERE id = $${params.length + 1}::text`, [
    ...params,
    id,
  ]);

// ------------------------------------------------------------------ suite

export function reverseEnqueueSuite(makeSql: MakeReverseSql, label: string): void {
  test(`${label}: an INSERT enqueues each PG-owned group that holds a value, with the writer's transaction id`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await own(h.sql, { core: "mongo", profile: "pg", links: "mongo" });

      const xid = await h.sql.transaction(async (tx) => {
        await insertAccount(tx, ID_A, { tier: "gold", displayName: "Synthetic A" });
        // profile absent: nothing to mirror, and core is Mongo-owned.
        await insertAccount(tx, ID_B, { tier: "silver" });
        // An explicit null is a value for presence (§4.2).
        await insertAccount(tx, ID_C, { _null_present: "{displayName}" });
        const { rows } = await tx.query<{ xid: string }>("SELECT pg_current_xact_id()::text AS xid");
        return rows[0]!.xid;
      });

      assert.deepEqual(await outboxOf(h.sql), [
        { ns: ACCOUNTS_NS, doc_id: ID_A, field_group: "profile", xid },
        { ns: ACCOUNTS_NS, doc_id: ID_C, field_group: "profile", xid },
      ]);
    });
  });

  test(`${label}: a bridge-role UPDATE of a PG-owned column enqueues; session_user suppresses nothing`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await insertAccount(h.sql, ID_A, { tier: "gold", displayName: "Synthetic A" });
      await own(h.sql, { profile: "pg" });
      await clearOutbox(h.sql);

      const user = await asRole(h.sql, h.roles.bridge, async () => {
        await setAccount(h.sql, ID_A, `"displayName" = $1::text`, ["Synthetic A2"]);
        const { rows } = await h.sql.query<{ u: string }>("SELECT session_user::text AS u");
        return rows[0]!.u;
      });

      assert.equal(user, h.roles.bridge);
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/profile`]);
    });
  });

  test(`${label}: an UPDATE of Mongo-owned columns only enqueues nothing`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await insertAccount(h.sql, ID_A, { tier: "gold", balance: "1.5", displayName: "Synthetic A" });
      await own(h.sql, { core: "mongo", profile: "pg", links: "mongo" });
      await clearOutbox(h.sql);

      await setAccount(
        h.sql,
        ID_A,
        `tier = 'platinum', balance = 2.5, score = 0.25, _extra = '{"k":1}', _extra_ejson = '{"k":1}', links_state = 'empty'`,
      );

      assert.deepEqual(await outboxOf(h.sql), []);
    });
  });

  test(`${label}: ownership is read at run time; a flip is one UPDATE and no DDL`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await insertAccount(h.sql, ID_A, { displayName: "Synthetic A" });
      await own(h.sql, { core: "mongo", profile: "mongo", links: "mongo" });
      await clearOutbox(h.sql);
      const ddl = async () =>
        (
          await h.sql.query<{ fingerprint: string }>(
            `SELECT string_agg(t.tgname || ':' || md5(pg_get_triggerdef(t.oid)) || ':' || md5(pg_get_functiondef(t.tgfoid)), ',' ORDER BY t.tgname) AS fingerprint
             FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgrelid IN ('app.accounts'::regclass, 'app.accounts__links'::regclass)`,
          )
        ).rows[0]!.fingerprint;
      const before = await ddl();

      await setAccount(h.sql, ID_A, `"displayName" = 'while Mongo owns it'`);
      assert.deepEqual(await outboxOf(h.sql), []);

      await h.sql.query(
        "UPDATE sync.ownership SET owner = 'pg' WHERE ns = $1::text AND field_group = 'profile'",
        [ACCOUNTS_NS],
      );
      await setAccount(h.sql, ID_A, `"displayName" = 'after the flip'`);
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/profile`]);

      await h.sql.query(
        "UPDATE sync.ownership SET owner = 'mongo' WHERE ns = $1::text AND field_group = 'profile'",
        [ACCOUNTS_NS],
      );
      await clearOutbox(h.sql);
      await setAccount(h.sql, ID_A, `"displayName" = 'after the flip back'`);
      assert.deepEqual(await outboxOf(h.sql), []);
      assert.equal(await ddl(), before);
    });
  });

  test(`${label}: a no-op UPDATE and a metadata-only UPDATE enqueue nothing`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await insertAccount(h.sql, ID_A, {
        tier: "gold",
        balance: "1.5",
        score: "0.1",
        displayName: "Synthetic A",
        prefs: '{"a": 1}',
        tags: "{x,y}",
      });
      await own(h.sql, { core: "pg", profile: "pg", links: "pg" });
      await clearOutbox(h.sql);

      await setAccount(h.sql, ID_A, `tier = tier, "displayName" = "displayName", _null_present = _null_present`);
      await setAccount(
        h.sql,
        ID_A,
        `tier = 'gold', balance = 1.5, score = 0.1, "displayName" = 'Synthetic A', prefs = '{"a": 1}', tags = '{x,y}'`,
      );
      await setAccount(
        h.sql,
        ID_A,
        `_src_ts = 42, _row_hash = '\\x01'::bytea, _image_source = 'delta', _migrated_at = now()`,
      );

      assert.deepEqual(await outboxOf(h.sql), []);
    });
  });

  test(`${label}: a change to _null_present alone enqueues the groups whose fields it names`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await insertAccount(h.sql, ID_A, { _null_present: "{displayName}" });
      await own(h.sql, { core: "pg", profile: "pg", links: "pg" });
      await clearOutbox(h.sql);

      // Explicit null to missing: the column stays NULL.
      await setAccount(h.sql, ID_A, "_null_present = '{}'");
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/profile`]);

      await clearOutbox(h.sql);
      await setAccount(h.sql, ID_A, "_null_present = '{tier}'");
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/core`]);

      // The same set, written twice: no field's presence changed.
      await clearOutbox(h.sql);
      await setAccount(h.sql, ID_A, "_null_present = '{tier,tier}'");
      assert.deepEqual(await outboxOf(h.sql), []);

      // A name no group claims: every PG-owned group, never none.
      await setAccount(h.sql, ID_A, "_null_present = '{tier,unclaimed}'");
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/core`, `${ID_A}/links`, `${ID_A}/profile`]);
    });
  });

  test(`${label}: the diff is byte-exact: 1.0 to 1.00, 0 to -0 and jsonb 1 to 1.0 each enqueue`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await insertAccount(h.sql, ID_A, { balance: "1.0", score: "0", prefs: '{"a": 1}' });
      await own(h.sql, { core: "pg", profile: "pg" });

      for (const [assignment, group] of [
        ["balance = 1.00", "core"],
        ["score = '-0'::float8", "core"],
        [`prefs = '{"a": 1.0}'`, "profile"],
      ] as const) {
        await clearOutbox(h.sql);
        await setAccount(h.sql, ID_A, assignment);
        assert.deepEqual(await keysOf(h.sql), [`${ID_A}/${group}`], assignment);
      }
    });
  });

  test(`${label}: one row per changed group, and one per (transaction, document, group)`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await insertAccount(h.sql, ID_A);
      await own(h.sql, { core: "pg", profile: "pg" });
      await clearOutbox(h.sql);

      await setAccount(h.sql, ID_A, `tier = 'gold', "displayName" = 'Synthetic A'`);
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/core`, `${ID_A}/profile`]);

      await clearOutbox(h.sql);
      await h.sql.transaction(async (tx) => {
        await setAccount(tx, ID_A, `"displayName" = 'first'`);
        await setAccount(tx, ID_A, `"displayName" = 'second'`);
      });
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/profile`]);

      await setAccount(h.sql, ID_A, `"displayName" = 'third'`);
      const rows = await outboxOf(h.sql);
      assert.equal(rows.length, 2);
      assert.notEqual(rows[0]!.xid, rows[1]!.xid);
    });
  });

  test(`${label}: a DELETE enqueues every PG-owned group; a child row enqueues its parent`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await insertAccount(h.sql, ID_A, { tier: "gold" });
      await insertAccount(h.sql, ID_B, { tier: "silver" });
      await own(h.sql, { core: "mongo", profile: "pg", links: "pg" });
      await clearOutbox(h.sql);

      const child = (assignments: string) => h.sql.query(assignments);

      await child(`INSERT INTO app.accounts__links (parent_id, ordinal, url) VALUES ('${ID_A}', 0, 'https://example.invalid/a')`);
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/links`]);

      await clearOutbox(h.sql);
      await child("UPDATE app.accounts__links SET url = url, ordinal = ordinal");
      assert.deepEqual(await outboxOf(h.sql), []);

      await child("UPDATE app.accounts__links SET url = 'https://example.invalid/a2'");
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/links`]);

      // A row moving between parents changes both documents.
      await clearOutbox(h.sql);
      await child(`UPDATE app.accounts__links SET parent_id = '${ID_B}'`);
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/links`, `${ID_B}/links`]);

      await clearOutbox(h.sql);
      await child("DELETE FROM app.accounts__links");
      assert.deepEqual(await keysOf(h.sql), [`${ID_B}/links`]);

      // Every PG-owned group of the row, even one that held no value.
      await clearOutbox(h.sql);
      await h.sql.query("DELETE FROM app.accounts WHERE id = $1::text", [ID_A]);
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/links`, `${ID_A}/profile`]);

      // A Mongo-owned child group enqueues nothing.
      await own(h.sql, { links: "mongo" });
      await clearOutbox(h.sql);
      await child(`INSERT INTO app.accounts__links (parent_id, ordinal, url) VALUES ('${ID_B}', 0, 'https://example.invalid/b')`);
      assert.deepEqual(await outboxOf(h.sql), []);
    });
  });

  test(`${label}: an app role with no sync privilege is captured but cannot read or write the outbox`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await own(h.sql, { profile: "pg" });

      await asRole(h.sql, h.roles.app, () =>
        insertAccount(h.sql, ID_A, { displayName: "Synthetic A", tags: "{x}" }),
      );
      // One refusal per role switch: a failed statement makes node-postgres
      // discard its pooled connection, and the next statement would run on a
      // fresh one as the harness user, not as the app role.
      for (const statement of [
        "SELECT count(*) FROM sync.mirror_outbox",
        "INSERT INTO sync.mirror_outbox (ns, doc_id, field_group, xid) VALUES ('x.y', 'd', 'g', pg_current_xact_id())",
        "SELECT count(*) FROM sync.ownership",
        "UPDATE sync.ownership SET owner = 'mongo'",
      ]) {
        await asRole(h.sql, h.roles.app, () => rejectsWith(h.sql.query(statement), "42501"));
      }

      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/profile`]);
      // The AFTER trigger changed nothing in the row it saw.
      const { rows } = await h.sql.query<Record<string, unknown>>(
        `SELECT "displayName", tags, _null_present FROM app.accounts WHERE id = $1::text`,
        [ID_A],
      );
      assert.deepEqual(rows, [{ displayName: "Synthetic A", tags: ["x"], _null_present: [] }]);

      const functions = await h.sql.query<{ prosecdef: boolean; proconfig: string[] | null }>(
        `SELECT p.prosecdef, p.proconfig FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
         WHERE NOT t.tgisinternal AND t.tgrelid IN ('app.accounts'::regclass, 'app.accounts__links'::regclass)`,
      );
      assert.equal(functions.rows.length, 4);
      for (const fn of functions.rows) {
        assert.equal(fn.prosecdef, true);
        assert.deepEqual(fn.proconfig, ["search_path=pg_catalog, pg_temp"]);
      }
    });
  });

  test(`${label}: replica mode does not skip capture, and TRUNCATE is refused while a group is PG-owned`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await insertAccount(h.sql, ID_A, { displayName: "Synthetic A" });
      await own(h.sql, { profile: "pg" });
      await clearOutbox(h.sql);

      await h.sql.query("SET session_replication_role = replica");
      try {
        await setAccount(h.sql, ID_A, `"displayName" = 'in replica mode'`);
      } finally {
        await h.sql.query("SET session_replication_role = origin");
      }
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/profile`]);

      await rejectsWith(h.sql.query("TRUNCATE app.accounts__links"), "42501");
      await rejectsWith(h.sql.query("TRUNCATE app.accounts"), "42501");

      await own(h.sql, { profile: "mongo" });
      await h.sql.query("TRUNCATE app.accounts, app.accounts__links");
    });
  });

  test(`${label}: the outbox and ownership tables hold names, keys and transaction ids only`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      const columns = async (table: string) =>
        (
          await h.sql.query<{ c: string }>(
            `SELECT column_name || ' ' || data_type AS c FROM information_schema.columns
             WHERE table_schema = 'sync' AND table_name = $1::text ORDER BY ordinal_position`,
            [table],
          )
        ).rows.map((row) => row.c);
      assert.deepEqual(await columns("mirror_outbox"), [
        "seq bigint",
        "ns text",
        "doc_id text",
        "field_group text",
        "xid xid8",
        "enqueued_at timestamp with time zone",
      ]);
      assert.deepEqual(await columns("ownership"), [
        "ns text",
        "field_group text",
        "owner text",
        "since_token bytea",
        "since_lsn pg_lsn",
      ]);
    });
  });

  test(`${label}: the schema and the triggers install twice; ownership refuses a bad owner and a duplicate key`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await applyReverseSchema(h.sql);
      await installEnqueueTriggers(h.sql, ACCOUNTS_SPEC);
      await insertAccount(h.sql, ID_A);
      await own(h.sql, { profile: "pg" });
      await clearOutbox(h.sql);

      await setAccount(h.sql, ID_A, `"displayName" = 'once'`);
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/profile`]);

      await rejectsWith(
        h.sql.query("INSERT INTO sync.ownership (ns, field_group, owner) VALUES ('x.y', 'g', 'both')"),
        "23514",
      );
      await rejectsWith(
        h.sql.query(
          `INSERT INTO sync.ownership (ns, field_group, owner) VALUES ('${ACCOUNTS_NS}', 'profile', 'mongo')`,
        ),
        "23505",
      );
    });
  });

  test(`${label}: a column added after the install is captured as every PG-owned group, never silently missed`, async () => {
    await withDb(makeSql, async (h) => {
      await prepare(h);
      await insertAccount(h.sql, ID_A, { tier: "gold", displayName: "Synthetic A" });
      await h.sql.query(
        `INSERT INTO app.accounts__links (parent_id, ordinal, url) VALUES ('${ID_A}', 0, 'https://example.invalid/a')`,
      );
      await own(h.sql, { core: "mongo", profile: "pg", links: "pg" });
      // Both functions run once before the DDL, so a session's cached copy
      // has to follow the table's new shape.
      await setAccount(h.sql, ID_A, `"displayName" = 'before the DDL'`);
      await h.sql.query("UPDATE app.accounts__links SET url = 'https://example.invalid/a1'");
      await clearOutbox(h.sql);

      // DDL without re-running the install: no group names these columns.
      await h.sql.query("ALTER TABLE app.accounts ADD COLUMN nickname text");
      await h.sql.query("ALTER TABLE app.accounts__links ADD COLUMN title text");

      // A change to the new parent column alone cannot be attributed.
      await setAccount(h.sql, ID_A, "nickname = 'synthetic nickname'");
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/links`, `${ID_A}/profile`]);

      // A child table belongs whole to one group, new columns included.
      await clearOutbox(h.sql);
      await h.sql.query("UPDATE app.accounts__links SET title = 'synthetic title'");
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/links`]);

      // A new document whose only PG-side value outside core is in the new column.
      await clearOutbox(h.sql);
      await insertAccount(h.sql, ID_B, { nickname: "synthetic nickname b" });
      assert.deepEqual(await keysOf(h.sql), [`${ID_B}/links`, `${ID_B}/profile`]);

      // Rewrites of the same bytes and metadata-only writes still enqueue nothing.
      await clearOutbox(h.sql);
      await insertAccount(h.sql, ID_C, { tier: "silver" });
      await setAccount(h.sql, ID_A, `nickname = nickname, _src_ts = 7, _row_hash = '\\x02'::bytea`);
      await h.sql.query("UPDATE app.accounts__links SET title = title, _extra_ejson = _extra_ejson");
      assert.deepEqual(await outboxOf(h.sql), []);

      // Re-running the install fails loudly until the spec assigns the column.
      await assert.rejects(
        installEnqueueTriggers(h.sql, ACCOUNTS_SPEC),
        (error: unknown) => error instanceof MirrorSpecError && error.code === "column-unassigned",
      );

      // A dropped column the function names fails the write rather than
      // capturing less (undefined_column).
      await h.sql.query("ALTER TABLE app.accounts DROP COLUMN _row_hash");
      await rejectsWith(setAccount(h.sql, ID_A, `"displayName" = 'after the drop'`), "42703");
    });
  });

  test(`${label}: a whole-table group wider than 100 columns captures (the D1 draft has tables of 176)`, async () => {
    await withDb(makeSql, async (h) => {
      await applyReverseSchema(h.sql);
      const columns = Array.from({ length: 150 }, (_, i) => `c${String(i + 1).padStart(3, "0")}`);
      await h.sql.query("CREATE SCHEMA app");
      await h.sql.query(
        `CREATE TABLE app.wide (id text COLLATE "C" PRIMARY KEY, ${columns.map((c) => `${c} text`).join(", ")}, _null_present text[] NOT NULL DEFAULT '{}')`,
      );
      const ns = "gogocash.wide";
      await installEnqueueTriggers(h.sql, {
        ns,
        schema: "app",
        table: "wide",
        groups: [{ name: "all", columns: ["id", ...columns], presenceNames: columns }],
      });
      await own(h.sql, { all: "pg" }, ns);

      await h.sql.query("INSERT INTO app.wide (id, c150) VALUES ($1::text, 'last column')", [ID_A]);
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/all`]);

      await clearOutbox(h.sql);
      await h.sql.query("UPDATE app.wide SET c150 = 'changed' WHERE id = $1::text", [ID_A]);
      assert.deepEqual(await keysOf(h.sql), [`${ID_A}/all`]);
    });
  });

  test(`${label}: forward-applied writes do not echo: an identical PG-owned value with a Mongo-owned change enqueues nothing`, async () => {
    await withDb(makeSql, async (h) => {
      const { sql, roles } = h;
      await prepareDatabase(sql);
      await applyReverseSchema(sql);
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
              (column) =>
                column !== "nonce" && column !== "_null_present" && !MIRROR_METADATA_COLUMNS.includes(column),
            ),
          },
          { name: "nonce", columns: ["nonce"], presenceNames: ["nonce"] },
        ],
      };
      await installEnqueueTriggers(sql, spec);

      // The forward applier runs as the bridge role, with the privileges it
      // needs for the bridge's own tables and none on the reverse ones.
      const bridge = quoteIdent(roles.bridge);
      await sql.query(`CREATE ROLE ${bridge} NOLOGIN`);
      await sql.query(`GRANT USAGE ON SCHEMA sync, raw, identity TO ${bridge}`);
      await sql.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON raw.docs, identity.siwenonces, sync.checkpoint,
           sync.checkpoint_history, sync.delete_log, sync.unmapped_events, sync.stream_counts,
           sync.image_rebuilds, sync.money_conversion_anomalies TO ${bridge}`,
      );
      await sql.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA sync TO ${bridge}`);
      await sql.query(`REVOKE ALL ON SEQUENCE sync.mirror_outbox_seq_seq FROM ${bridge}`);

      const id = "65c0000000000000000000d4";
      const doc = (address: string, nonce: string, updatedAtMs: number) =>
        new Uint8Array(
          BSON.serialize({
            _id: new ObjectId(id),
            __v: 0,
            address,
            createdAt: new Date(1_759_000_000_123),
            nonce,
            updatedAt: new Date(updatedAtMs),
          }),
        );
      const applier = createApplier({ sql, registry: testRegistry() });
      const apply = (seconds: number, token: number, image: Uint8Array) =>
        asRole(sql, roles.bridge, () =>
          applier.apply(groupOf(ct(seconds), token, [upsertOf(SIWE_NS, id, image)])),
        );

      // Before the flip every group is Mongo-owned.
      await apply(1, 1, doc("0xsynthetic", "nonce-1", 1_759_000_000_124));
      assert.deepEqual(await outboxOf(sql), []);

      await own(sql, { nonce: "pg" }, SIWE_NS);
      // The echo of a reverse write: the same nonce comes back with a
      // Mongo-owned change and a new _src_ts.
      await apply(2, 2, doc("0xsynthetic-2", "nonce-1", 1_759_000_000_200));
      assert.deepEqual(await outboxOf(sql), []);

      // A forward write that changes a PG-owned value is captured, whatever
      // the session user: never silently absorbed.
      await apply(3, 3, doc("0xsynthetic-2", "nonce-2", 1_759_000_000_300));
      assert.deepEqual(await keysOf(sql), [`${id}/nonce`]);
    });
  });
}
