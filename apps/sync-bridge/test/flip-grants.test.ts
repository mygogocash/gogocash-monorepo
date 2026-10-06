// The flip grant generator (#3016 V6d) on PGlite, with the roles from the
// real packages/db/roles/roles.sql (one fresh in-memory database per test),
// plus the generator's statements and fail-closed input checks, which need
// no database.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import {
  flipGrantStatements,
  functionOwnerGrantStatements,
  GrantSpecError,
  MANIFEST_ROLES,
  type GrantNamespace,
  type GrantRoles,
  type OwnershipRow,
} from "../src/flip/grants.ts";
import { MirrorSpecError, type MirrorSpec, type TableColumns } from "../src/reverse/enqueue-trigger.ts";
import { flipGrantsSuite } from "./support/flip-grants-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { ACCOUNTS_NS, ACCOUNTS_SPEC } from "./support/reverse-enqueue-suite.ts";

const ROLE_MANIFEST = readFileSync(new URL("../../../packages/db/roles/roles.sql", import.meta.url), "utf8");

flipGrantsSuite(async () => {
  const db = new PGlite();
  return {
    sql: pgliteSqlClient(db),
    roles: MANIFEST_ROLES,
    app: "customer_rw",
    usage: "domain_usage",
    // The manifest is one transaction with DO blocks: PGlite's exec runs it
    // as psql would.
    createRoles: async () => {
      await db.exec(ROLE_MANIFEST);
    },
    close: () => db.close(),
  };
}, "pglite");

// ------------------------------------------------------------- statements

const PARENT_COLUMNS = [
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
const CHILD_COLUMNS = ["parent_id", "ordinal", "url", "_null_present", "_extra_ejson"];
/** bridge_rw never writes the loader's and the compare's metadata. */
const FORWARD_COLUMNS = PARENT_COLUMNS.filter((column) => column !== "_migrated_at" && column !== "_row_hash");

const columnsOf = (parent: readonly string[] = PARENT_COLUMNS): TableColumns =>
  new Map<string, readonly string[]>([
    ["accounts", parent],
    ["accounts__links", CHILD_COLUMNS],
  ]);

const ACCOUNTS: GrantNamespace = { spec: ACCOUNTS_SPEC, columns: columnsOf() };

const pg = (fieldGroup: string, ns = ACCOUNTS_NS): OwnershipRow => ({ ns, fieldGroup, owner: "pg" });

const quoted = (columns: readonly string[]) => columns.map((column) => `"${column}"`).join(", ");
const ROLES = `"bridge_rw", "bridge_reverse", "mirror_fn_owner"`;

test("with every group Mongo-owned the generator emits exactly the reverse path's grants", () => {
  assert.deepEqual(flipGrantStatements([ACCOUNTS], []), [
    `GRANT USAGE ON SCHEMA sync TO ${ROLES}`,
    `REVOKE ALL ON sync.ownership, sync.mirror_outbox, sync.mirror_consumer, sync.mirror_writes, sync.stray_writes FROM ${ROLES}`,
    `GRANT SELECT ON sync.ownership TO ${ROLES}`,
    `GRANT INSERT, SELECT (ns, doc_id, field_group, xid) ON sync.mirror_outbox TO "mirror_fn_owner"`,
    `GRANT SELECT, DELETE ON sync.mirror_outbox TO "bridge_reverse"`,
    `GRANT SELECT, UPDATE ON sync.mirror_consumer TO "bridge_reverse"`,
    `GRANT INSERT ON sync.mirror_writes TO "bridge_reverse"`,
    `GRANT SELECT, UPDATE (echoed_at) ON sync.mirror_writes TO "bridge_rw"`,
    `GRANT INSERT ON sync.stray_writes TO "bridge_rw"`,
    `REVOKE ALL ON FUNCTION sync.stray_writes_take_unpaged(integer), sync.stray_writes_purge() FROM ${ROLES}`,
    `GRANT EXECUTE ON FUNCTION sync.stray_writes_take_unpaged(integer), sync.stray_writes_purge() TO "bridge_rw"`,
    `REVOKE ALL ON "app"."accounts" FROM ${ROLES}`,
    `GRANT SELECT (${quoted(FORWARD_COLUMNS)}), INSERT (${quoted(FORWARD_COLUMNS)}), UPDATE (${quoted(FORWARD_COLUMNS.slice(1))}), DELETE ON "app"."accounts" TO "bridge_rw"`,
    `GRANT SELECT (${quoted(PARENT_COLUMNS)}) ON "app"."accounts" TO "bridge_reverse"`,
    `REVOKE ALL ON "app"."accounts__links" FROM ${ROLES}`,
    `GRANT SELECT ("parent_id"), INSERT (${quoted(CHILD_COLUMNS)}), DELETE ON "app"."accounts__links" TO "bridge_rw"`,
    `GRANT SELECT (${quoted(CHILD_COLUMNS)}) ON "app"."accounts__links" TO "bridge_reverse"`,
  ]);
});

test("the statements are deterministic, one per entry, and grant nothing beyond the listed privileges", () => {
  const ownerships = [[], [pg("profile")], [pg("links")], [pg("core"), pg("profile"), pg("links")]];
  for (const ownership of ownerships) {
    const statements = flipGrantStatements([ACCOUNTS], ownership);
    assert.deepEqual(flipGrantStatements([ACCOUNTS], ownership), statements);
    for (const statement of statements) {
      assert.doesNotMatch(statement, /;\s*$/);
      assert.match(statement, /^(GRANT|REVOKE ALL) /);
      assert.doesNotMatch(statement, /\b(TRUNCATE|TRIGGER|MAINTAIN|PUBLIC|GRANT OPTION|ALL PRIVILEGES)\b/);
      assert.doesNotMatch(statement, /^GRANT ALL\b/);
      // REFERENCES only on a key, only to bridge_rw, only where it may not write.
      for (const [, columns] of statement.matchAll(/REFERENCES \(([^)]*)\)/g)) {
        assert.ok(['"id"', '"parent_id"'].includes(columns!), statement);
        assert.ok(statement.endsWith(' TO "bridge_rw"') && !/\b(INSERT|UPDATE|DELETE)\b/.test(statement), statement);
      }
    }
  }
  // Ownership rows that say mongo are the same as no row.
  assert.deepEqual(
    flipGrantStatements([ACCOUNTS], [{ ns: ACCOUNTS_NS, fieldGroup: "core", owner: "mongo" }]),
    flipGrantStatements([ACCOUNTS], []),
  );
});

test("a PG-owned group's columns leave bridge_rw's INSERT and UPDATE, the key stays insertable, and DELETE goes", () => {
  const profile = ["displayName", "email", "email_state", "prefs", "tags"];
  const mongoOwned = FORWARD_COLUMNS.filter((column) => !profile.includes(column));
  const statements = flipGrantStatements([ACCOUNTS], [pg("profile")]);
  // It still reads every column it read before: forward ownership compares
  // the stored PG-owned columns (#3016 F1).
  assert.ok(
    statements.includes(
      `GRANT SELECT (${quoted(FORWARD_COLUMNS)}), INSERT (${quoted(mongoOwned)}), UPDATE (${quoted(mongoOwned.slice(1))}) ON "app"."accounts" TO "bridge_rw"`,
    ),
  );
  // The child table belongs to links, still Mongo-owned.
  assert.ok(
    statements.includes(`GRANT SELECT ("parent_id"), INSERT (${quoted(CHILD_COLUMNS)}), DELETE ON "app"."accounts__links" TO "bridge_rw"`),
  );
  // bridge_reverse reads every column whoever owns it.
  assert.ok(statements.includes(`GRANT SELECT (${quoted(PARENT_COLUMNS)}) ON "app"."accounts" TO "bridge_reverse"`));

  // The key's own group flipped: the upsert still names the key, never updates it.
  const keyFlipped = flipGrantStatements([ACCOUNTS], [pg("core")]);
  const coreless = FORWARD_COLUMNS.filter(
    (column) => !["tier", "balance", "score", "_extra_ejson", "_extra"].includes(column),
  );
  assert.ok(
    keyFlipped.includes(
      `GRANT SELECT (${quoted(FORWARD_COLUMNS)}), INSERT (${quoted(coreless)}), UPDATE (${quoted(coreless.slice(1))}) ON "app"."accounts" TO "bridge_rw"`,
    ),
  );
});

test("every group PG-owned leaves bridge_rw reads only, with REFERENCES on the key; a PG-owned child table likewise", () => {
  const statements = flipGrantStatements([ACCOUNTS], [pg("core"), pg("profile"), pg("links")]);
  // SELECT for the reads forward ownership makes, and REFERENCES on the key
  // so information_schema still shows the table's primary key; no write.
  assert.deepEqual(
    statements.filter((statement) => statement.endsWith(' TO "bridge_rw"')),
    [
      `GRANT SELECT, UPDATE (echoed_at) ON sync.mirror_writes TO "bridge_rw"`,
      `GRANT INSERT ON sync.stray_writes TO "bridge_rw"`,
      `GRANT EXECUTE ON FUNCTION sync.stray_writes_take_unpaged(integer), sync.stray_writes_purge() TO "bridge_rw"`,
      `GRANT SELECT (${quoted(FORWARD_COLUMNS)}), REFERENCES ("id") ON "app"."accounts" TO "bridge_rw"`,
      `GRANT SELECT (${quoted(CHILD_COLUMNS)}), REFERENCES ("parent_id") ON "app"."accounts__links" TO "bridge_rw"`,
    ],
  );
  // Only links flipped: its child table is read-only, and the parent keeps
  // INSERT and UPDATE but loses DELETE, which would remove the links group.
  const childOnly = flipGrantStatements([ACCOUNTS], [pg("links")]);
  assert.deepEqual(
    childOnly.filter((statement) => statement.endsWith('ON "app"."accounts__links" TO "bridge_rw"')),
    [`GRANT SELECT (${quoted(CHILD_COLUMNS)}), REFERENCES ("parent_id") ON "app"."accounts__links" TO "bridge_rw"`],
  );
  const parentWrite = childOnly.find((statement) => statement.endsWith('ON "app"."accounts" TO "bridge_rw"'));
  assert.ok(parentWrite !== undefined && parentWrite.includes("INSERT (") && !parentWrite.includes("DELETE"));
  assert.ok(!parentWrite.includes("REFERENCES"));
});

test("the function owner's install-time grants name no V4 or V5 table and are a subset of the flip's", () => {
  const install = functionOwnerGrantStatements();
  assert.deepEqual(install, [
    `GRANT USAGE ON SCHEMA sync TO "mirror_fn_owner"`,
    `GRANT SELECT ON sync.ownership TO "mirror_fn_owner"`,
    `GRANT INSERT, SELECT (ns, doc_id, field_group, xid) ON sync.mirror_outbox TO "mirror_fn_owner"`,
  ]);
  assert.ok(!install.join("\n").match(/mirror_writes|stray_writes|REVOKE/));
  const flip = flipGrantStatements([ACCOUNTS], []);
  assert.ok(flip.includes(install[2]!));
  assert.throws(
    () => functionOwnerGrantStatements({ ...MANIFEST_ROLES, functionOwner: "Owner" }),
    (error: unknown) => error instanceof GrantSpecError && error.code === "role-name",
  );
});

test("role names are parameters, quoted, and must be distinct lower-case identifiers", () => {
  const roles: GrantRoles = { forward: "bridge_rw_x1", reverse: "bridge_reverse_x1", functionOwner: "mirror_fn_owner_x1" };
  const statements = flipGrantStatements([ACCOUNTS], [], roles);
  assert.ok(statements[0] === `GRANT USAGE ON SCHEMA sync TO "bridge_rw_x1", "bridge_reverse_x1", "mirror_fn_owner_x1"`);
  assert.ok(!statements.join("\n").includes('"bridge_rw"'));

  const refuses = (patch: Partial<GrantRoles>, code: string) =>
    assert.throws(
      () => flipGrantStatements([ACCOUNTS], [], { ...MANIFEST_ROLES, ...patch }),
      (error: unknown) => error instanceof GrantSpecError && error.code === code,
      code,
    );
  for (const name of ["", "Bridge_rw", "bridge-rw", "1bridge", "a".repeat(64), 'bridge"rw', "pg_bridge", "public"]) {
    refuses({ reverse: name }, "role-name");
  }
  refuses({ reverse: "bridge_rw" }, "roles-not-distinct");
  refuses({ functionOwner: "bridge_reverse" }, "roles-not-distinct");
});

test("the generator fails closed on ownership rows it cannot attribute", () => {
  const refuses = (ownership: readonly OwnershipRow[], code: string) =>
    assert.throws(
      () => flipGrantStatements([ACCOUNTS], ownership),
      (error: unknown) => error instanceof GrantSpecError && error.code === code,
      code,
    );
  refuses([pg("wallets")], "ownership-unknown");
  refuses([pg("profile", "gogocash.wallets")], "ownership-unknown");
  refuses([pg("profile"), { ns: ACCOUNTS_NS, fieldGroup: "profile", owner: "mongo" }], "ownership-duplicate");
  refuses([{ ns: ACCOUNTS_NS, fieldGroup: "profile", owner: "postgres" as "pg" }], "ownership-owner");
  // The message names the rule and identifiers only.
  assert.throws(
    () => flipGrantStatements([ACCOUNTS], [pg("wallets")]),
    (error: unknown) => error instanceof GrantSpecError && error.message === `ownership-unknown ${ACCOUNTS_NS}.wallets`,
  );
});

test("the generator fails closed on specs the capture would refuse, and on a namespace or table named twice", () => {
  // The capture's own check runs first: a column outside every group.
  assert.throws(
    () => flipGrantStatements([{ spec: ACCOUNTS_SPEC, columns: columnsOf([...PARENT_COLUMNS, "nickname"]) }], []),
    (error: unknown) => error instanceof MirrorSpecError && error.code === "column-unassigned",
  );
  const refuses = (namespaces: readonly GrantNamespace[], code: string) =>
    assert.throws(
      () => flipGrantStatements(namespaces, []),
      (error: unknown) => error instanceof GrantSpecError && error.code === code,
      code,
    );
  refuses([ACCOUNTS, ACCOUNTS], "ns-duplicate");
  const twin: MirrorSpec = { ...ACCOUNTS_SPEC, ns: "gogocash.accounts_twin" };
  refuses([ACCOUNTS, { spec: twin, columns: columnsOf() }], "table-duplicate");
  // A child table that is another namespace's parent.
  const childAsParent: MirrorSpec = {
    ns: "gogocash.links",
    schema: "app",
    table: "accounts__links",
    groups: [{ name: "all", columns: ["parent_id", "ordinal", "url", "_extra_ejson"] }],
    idColumn: "parent_id",
  };
  refuses([ACCOUNTS, { spec: childAsParent, columns: columnsOf() }], "table-duplicate");
});
