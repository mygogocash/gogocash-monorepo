// The target plan (#3022): the D1 draft DDL split into what runs before the
// load (schemas, tables with their inline primary keys and the D2 codec
// columns) and what runs after it (indexes, the code-declared uniques built
// as live, presence triggers, write rules), with every other deferral-list
// recipe counted and left to the flip.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

import { parseDomains } from "../../../packages/db/src/ddl/domains.ts";
import { readCatalog } from "../src/catalog.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import { planTarget, RAW_ONLY_SCHEMA_PREFIX } from "../src/target.ts";
import { EXPECT_DB, REPO_ROOT, codeContracts, namespaces, rowsOf, wellFormedDocs } from "./support/loader-archive.ts";

const contracts = [...codeContracts().values()];
const domains = parseDomains(JSON.parse(readFileSync(join(REPO_ROOT, "packages/db/ddl/domains.json"), "utf8")));
const deferralList = JSON.parse(readFileSync(join(REPO_ROOT, "packages/db/ddl/draft/deferral-list.json"), "utf8")) as {
  schemas: Record<string, Record<string, Record<string, unknown[]>>>;
};

function deferralCounts(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const tables of Object.values(deferralList.schemas)) {
    for (const recipes of Object.values(tables)) {
      for (const [recipe, entries] of Object.entries(recipes)) {
        counts.set(recipe, (counts.get(recipe) ?? 0) + entries.length);
      }
    }
  }
  return counts;
}

const allPlan = planTarget({ contracts, domains, expectDb: EXPECT_DB, namespaces: [] });

test("there are 195 committed contracts and pg_trgm is the one extension, for the involve_shops text index", () => {
  // #3390 adds erasure_ledger (+1); saved_items for the favourites page (+1).
  assert.equal(contracts.length, 195);
  assert.deepEqual(allPlan.extensions, ["pg_trgm"]);
  // A plan without the text index needs none.
  const present = planTarget({ contracts, domains, expectDb: EXPECT_DB, namespaces: namespaces(), scope: "present" });
  assert.equal(present.resolve(EXPECT_DB, "users").kind, "contract");
  assert.deepEqual(present.extensions, []);
});

test("scope 'all' applies before and after the load on PGlite for every contract", async () => {
  // D1 carries the codec columns itself (#3026): preLoad only creates.
  assert.deepEqual(
    allPlan.preLoad.filter(
      (statement) => !/^CREATE (SCHEMA IF NOT EXISTS|TABLE|OR REPLACE FUNCTION) /.test(statement),
    ),
    [],
  );
  // Each schema's four key functions once, right after its CREATE SCHEMA.
  const schemas = allPlan.preLoad.filter((statement) => statement.startsWith("CREATE SCHEMA "));
  const functions = allPlan.preLoad.filter((statement) => statement.startsWith("CREATE OR REPLACE FUNCTION "));
  assert.equal(functions.length, 4 * (schemas.length - 1), "every schema but sync");
  assert.equal(new Set(functions).size, functions.length);
  const db = new PGlite({ extensions: { pg_trgm } });
  const port = await pglitePort({ db });
  try {
    // As load.ts does: the extensions first, since the text index needs pg_trgm.
    for (const extension of allPlan.extensions) await port.exec(`CREATE EXTENSION IF NOT EXISTS "${extension}";`);
    for (const statement of allPlan.preLoad) await port.exec(statement);
    for (const step of allPlan.postLoad) {
      if (step.sql !== null) await port.exec(step.sql);
    }
    const tables = await port.query(
      "SELECT count(*)::text AS n FROM pg_catalog.pg_tables WHERE schemaname <> ALL (ARRAY['pg_catalog', 'information_schema'])",
    );
    assert.equal(Number(tables[0]!.n), allPlan.tables.length);
    // Every column type of every planned table is one the encoder writes.
    const catalog = await readCatalog(port, allPlan.tables);
    assert.equal(catalog.size, allPlan.tables.length);
    for (const [name, table] of catalog) assert.ok(table.primaryKey.length > 0, `${name} has a primary key`);
  } finally {
    await port.close();
    await db.close();
  }
});

test("each unique-not-live entry yields one CREATE UNIQUE INDEX or a SKIPPED code", () => {
  const counts = deferralCounts();
  const all = allPlan.postLoad.filter((step) => step.kind === "unique");
  // Raw-only migrate|unknown contracts' multi-typed _id gets its class-key
  // unique. rate_limit_hits is exclude-ephemeral (#3026), so 12 remain.
  const idKeys = all.filter((step) => step.name.endsWith("___id_"));
  assert.equal(idKeys.length, 12);
  for (const step of idKeys) assert.match(step.sql!, /\."mongo_key"\(id__t, id, false\)\) NULLS NOT DISTINCT;$/);
  const uniques = all.filter((step) => !idKeys.includes(step));
  assert.equal(uniques.length, counts.get("unique-not-live"));
  // #3390 erasure_ledger uniq_erasure_ledger_user_erased_at (+1).
  // saved_items uniq_saved_item_user_kind_ref_v1 (+1).
  assert.equal(uniques.length, 188);
  // A unique over a Mixed, multi-typed or nested path is built on the class
  // key now, and $type on a Mixed path translates; what is still SKIPPED is a
  // filter the translator refuses ($ne, and a filter on a nested path).
  assert.deepEqual(
    uniques.filter((step) => step.skip !== null).map((step) => step.skip).sort(),
    ["nested-filter", "partial-filter"],
  );
  const nested = uniques.find((step) => step.name === "cleanup_key_1_asset_object_key_1")!;
  assert.match(nested.sql!, /\."mongo_key"\("asset_ejson", "asset_state", 'object_key', false\)\) NULLS NOT DISTINCT;$/);
  assert.ok(uniques.some((step) => step.sql?.includes('."mongo_key"(') === true));
  for (const step of uniques) {
    assert.ok((step.sql === null) !== (step.skip === null), `${step.name}: sql xor skip`);
    if (step.sql !== null) assert.match(step.sql, /^CREATE UNIQUE INDEX "[^"]+" ON "[^"]+"\."[^"]+" .* NULLS NOT DISTINCT/);
    else assert.match(step.skip!, /^[a-z0-9-]+$/);
    assert.match(step.table!, /^[a-z_]+\./);
  }
  assert.ok(uniques.some((step) => step.sql !== null));
});

test("deferredToFlip counts every other recipe of deferral-list.json and nothing is applied for them", () => {
  const counts = deferralCounts();
  counts.delete("unique-not-live");
  assert.deepEqual(new Map(Object.entries(allPlan.deferredToFlip)), counts);
  for (const statement of [...allPlan.preLoad, ...allPlan.postLoad.map((step) => step.sql ?? "")]) {
    assert.doesNotMatch(statement, /\bNOT VALID\b|\bSET NOT NULL\b|FOREIGN KEY/);
  }
});

test("postLoad runs index, then unique, then trigger, then write-rules", () => {
  const order = ["index", "unique", "trigger", "write-rules"];
  const kinds = allPlan.postLoad.map((step) => order.indexOf(step.kind));
  assert.ok(kinds.every((kind) => kind >= 0));
  assert.deepEqual(kinds, [...kinds].sort((a, b) => a - b));
  const draftIndexes = ["app_config", "catalog", "content", "engagement", "identity", "money_core", "rewards", "spend"]
    .map((schema) => readFileSync(join(REPO_ROOT, `packages/db/ddl/draft/${schema}.sql`), "utf8"))
    .join("\n")
    .match(/^CREATE INDEX /gm)!.length;
  assert.equal(allPlan.postLoad.filter((step) => step.kind === "index").length, draftIndexes);
  const writeRules = allPlan.postLoad.filter((step) => step.kind === "write-rules");
  assert.equal(writeRules.length, 1);
  assert.notEqual(writeRules[0]!.sql, null);
});

test("the primary key stays inline in CREATE TABLE", () => {
  const creates = allPlan.preLoad.filter((statement) => statement.startsWith("CREATE TABLE"));
  assert.ok(creates.length > 192);
  for (const statement of creates) assert.match(statement, /PRIMARY KEY/);
  assert.ok(!allPlan.postLoad.some((step) => /PRIMARY KEY/.test(step.sql ?? "")));
});

test("each preLoad statement is one CREATE so a schema 42501 skip cannot swallow CREATE TABLE", () => {
  for (const statement of allPlan.preLoad) {
    assert.equal(statement.split(/\n\n(?=CREATE )/).length, 1, statement.slice(0, 80));
  }
  assert.ok(allPlan.preLoad.includes('CREATE SCHEMA IF NOT EXISTS "sync";'));
  assert.ok(
    allPlan.preLoad.some((statement) => statement.startsWith('CREATE TABLE "sync"."money_conversion_anomalies"')),
  );
});

test("scope 'present' plans the fixture's namespaces: contracts, raw-only schemas, system and views", () => {
  const plan = planTarget({ contracts, domains, expectDb: EXPECT_DB, namespaces: namespaces(), scope: "present" });
  const users = plan.resolve(EXPECT_DB, "users");
  assert.equal(users.kind, "contract");
  assert.equal("schema" in users && users.schema, "identity");
  const scratch = plan.resolve("scratch", "tmp");
  assert.equal(scratch.kind, "raw-only");
  assert.equal("schema" in scratch && scratch.schema, `${RAW_ONLY_SCHEMA_PREFIX}scratch`);
  const edges = plan.resolve(EXPECT_DB, "census_edges");
  assert.equal(edges.kind, "raw-only");
  assert.equal("schema" in edges && edges.schema, "raw__gogocash");
  assert.equal(plan.resolve("admin", "system.version").kind, "system");
  // mongodump --oplog's namespace carries oplog entries, never rows.
  const withOplog = planTarget({
    contracts,
    domains,
    expectDb: EXPECT_DB,
    namespaces: [...namespaces(), { db: "", collection: "oplog", type: "collection", metadata: "" }],
    scope: "present",
  });
  assert.equal(withOplog.resolve("", "oplog").kind, "system");
  assert.equal(withOplog.tables.length, plan.tables.length);
  assert.equal(plan.resolve(EXPECT_DB, "users_view").kind, "excluded");
  assert.throws(() => plan.resolve(EXPECT_DB, "not_in_the_prelude"), /namespace-unplanned/);
  const writeRules = plan.postLoad.filter((step) => step.kind === "write-rules");
  assert.equal(writeRules.length, 1);
  assert.equal(writeRules[0]!.sql, null);
  assert.match(writeRules[0]!.skip!, /^[a-z0-9-]+$/);
  assert.deepEqual(plan.linkOwner, { schema: "identity", table: "mycashback_link_owner" });
  assert.deepEqual(plan.anomalies, { schema: "sync", table: "money_conversion_anomalies" });
});

test("the codec columns cover every cell toPg writes for the fixture", async () => {
  const plan = planTarget({ contracts, domains, expectDb: EXPECT_DB, namespaces: namespaces(), scope: "present" });
  const db = new PGlite();
  const port = await pglitePort({ db });
  try {
    for (const statement of plan.preLoad) await port.exec(statement);
    const catalog = await readCatalog(port, plan.tables);
    const columnsOf = (schema: string, table: string) => {
      const found = catalog.get(`${schema}.${table}`);
      assert.ok(found, `${schema}.${table} is planned`);
      return new Set(found.columns.map((column) => column.name));
    };
    let checked = 0;
    for (const item of wellFormedDocs()) {
      const target = plan.resolve(item.db, item.collection);
      if (!("schema" in target)) continue;
      const { rows } = rowsOf(item);
      const parent = columnsOf(target.schema, target.table);
      for (const cell of Object.keys(rows.parent.cells)) assert.ok(parent.has(cell), `${target.table}.${cell}`);
      for (const child of rows.children) {
        const columns = columnsOf(target.schema, child.table);
        for (const cell of Object.keys(child.cells)) assert.ok(columns.has(cell), `${child.table}.${cell}`);
      }
      const link = columnsOf(plan.linkOwner.schema, plan.linkOwner.table);
      for (const row of rows.linkOwners) for (const cell of Object.keys(row)) assert.ok(link.has(cell));
      const anomalies = columnsOf(plan.anomalies.schema, plan.anomalies.table);
      for (const row of rows.anomalies) for (const cell of Object.keys(row)) assert.ok(anomalies.has(cell));
      checked += 1;
    }
    assert.ok(checked >= 20);
    // The codec columns exist where the D2 codec needs them, straight from
    // the emitter's CREATE TABLE.
    const balance = catalog.get("money_core.usermycashbacks__balance")!;
    const types = new Map(balance.columns.map((column) => [column.name, column.type]));
    assert.equal(types.get("_extra_bson"), "bytea");
    assert.equal(types.get("amount_neg_zero"), "boolean");
    assert.deepEqual(balance.primaryKey, ["parent_id", "ordinal"]);
    assert.deepEqual(catalog.get("identity.users")!.primaryKey, ["id"]);
    const edges = catalog.get("raw__gogocash.census_edges")!;
    assert.deepEqual(edges.primaryKey, ["id__t", "id"]);
    assert.equal(new Map(edges.columns.map((column) => [column.name, column.type])).get("_extra_bson"), "bytea");
  } finally {
    await port.close();
    await db.close();
  }
});

test("a codec column the emitter cannot name fails the plan with draft-rule", () => {
  const long = "x".repeat(56);
  const widened = contracts.map((contract) =>
    contract.namespace.collection === "siwenonces"
      ? {
          ...contract,
          paths: [...contract.paths, { ...contract.paths[0]!, segments: [long], declared_types: ["double", "int"] as const }],
        }
      : contract,
  ) as typeof contracts;
  assert.throws(
    () => planTarget({ contracts: widened, domains, expectDb: EXPECT_DB, namespaces: [] }),
    (error: unknown) =>
      error instanceof Error &&
      (error as Error & { code?: string }).code === "draft-rule" &&
      error.message === "draft-rule: CODEC_COLUMN_UNAVAILABLE",
  );
});

test("a raw-only schema may not shadow a domain schema", () => {
  const bad = parseDomains({
    ...JSON.parse(readFileSync(join(REPO_ROOT, "packages/db/ddl/domains.json"), "utf8")),
  });
  const shadow = { ...bad, schemas: { ...bad.schemas, raw__gogocash: "W9" } };
  assert.throws(
    () => planTarget({ contracts, domains: shadow, expectDb: EXPECT_DB, namespaces: namespaces(), scope: "present" }),
    /schema-collision/,
  );
});
