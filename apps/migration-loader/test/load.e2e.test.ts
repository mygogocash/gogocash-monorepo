// The loader end to end on PGlite (#3022): the #3029 synthetic archive and
// variants derived from it with the D2 transform go through the archive
// reader, the disposition register, toPg and COPY in _id order, then the
// post-load constraints. The first failure stops the run and no row is ever
// skipped; every report and every line of output is free of the fixture's
// canaries.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { oplogEntry } from "../../../packages/data-model/test/fixtures/archive-writer.ts";
import { arr, doc, double, objectId, str, sub } from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { main } from "../src/cli.ts";
import { loadInputs } from "../src/inputs.ts";
import { loadArchive, type LoadReport } from "../src/load.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import {
  archiveOf,
  assertNoCanary,
  chunks,
  cleanDocs,
  EXPECT_DB,
  expectedCounts,
  fullArchive,
  modelOf,
  wellFormedDocs,
  withField,
  withoutKeyCheckRejects,
  withoutLinkCollisions,
  type FixtureDoc,
} from "./support/loader-archive.ts";

const HMAC_ID = /^hmac:[0-9a-f]{64}$/;
const inputs = loadInputs({ registerStatus: "any" });
const scratch = mkdtempSync(join(tmpdir(), "loader-e2e-"));
test.after(() => rmSync(scratch, { recursive: true, force: true }));

const reports: LoadReport[] = [];

async function load(archive: Uint8Array, db: PGlite = new PGlite(), extra: { archiveTime?: number; deferUniques?: boolean } = {}) {
  const port = await pglitePort({ db });
  const spoolDir = mkdtempSync(join(scratch, "spool-"));
  try {
    const report = await loadArchive({
      archive: chunks(archive),
      port,
      contracts: inputs.contracts,
      domains: inputs.domains,
      register: inputs.register,
      expectDb: EXPECT_DB,
      spoolDir,
      runKey: randomBytes(32),
      scope: "present",
      ...extra,
    });
    reports.push(report);
    // The spool directory is left empty: every spool is disposed.
    assert.deepEqual(readdirSync(spoolDir), []);
    return { db, report };
  } finally {
    await port.close();
  }
}

const count = async (db: PGlite, table: string) =>
  Number((await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)).rows[0]!.n);

const quoted = (qualified: string) => {
  const at = qualified.indexOf(".");
  return `"${qualified.slice(0, at)}"."${qualified.slice(at + 1)}"`;
};

async function totalRows(db: PGlite, report: LoadReport) {
  let total = 0;
  for (const ns of report.namespaces) {
    for (const table of Object.keys(ns.rows)) total += await count(db, quoted(table));
  }
  return total;
}

function parentTableOf(report: LoadReport, ns: string): string {
  const entry = report.namespaces.find((found) => found.ns === ns);
  assert.ok(entry, `${ns} is reported`);
  const model = modelOf(ns.slice(0, ns.indexOf(".")), ns.slice(ns.indexOf(".") + 1));
  const parent = Object.keys(entry.rows).find((table) => table.endsWith(`.${model.table}`));
  assert.ok(parent, `${ns} has a parent table`);
  return parent;
}

/**
 * The loaded tables whose physical (ctid) order is not their primary-key
 * order, so a failure names every such table, not just the first.
 */
async function tablesOutOfKeyOrder(db: PGlite, report: LoadReport): Promise<string[]> {
  const out: string[] = [];
  const tables = [...new Set(report.namespaces.flatMap((ns) => Object.keys(ns.rows)))].sort();
  for (const table of tables) {
    const pk = await db.query<{ cols: string }>(
      `SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY k.ord) AS cols
         FROM pg_index i
         CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
        WHERE i.indrelid = to_regclass($1) AND i.indisprimary`,
      [quoted(table)],
    );
    const cols = pk.rows[0]!.cols;
    const physical = await db.query(`SELECT ${cols} FROM ${quoted(table)} ORDER BY ctid`);
    const logical = await db.query(`SELECT ${cols} FROM ${quoted(table)} ORDER BY ${cols}`);
    if (JSON.stringify(physical.rows) !== JSON.stringify(logical.rows)) out.push(table);
  }
  return out;
}

test("the full fixture fails malformed-source at gogocash.census_edges with 0 rows loaded", async () => {
  const { db, report } = await load(fullArchive());
  try {
    assert.equal(report.result, "FAIL");
    assert.equal(report.failure?.code, "malformed-source");
    assert.equal(report.failure?.ns, "gogocash.census_edges");
    assert.equal(report.failure?.id, null);
    assert.equal(typeof report.failure?.offset, "number");
    assert.deepEqual(report.constraints, []);
    assert.equal(await totalRows(db, report), 0);
  } finally {
    await db.close();
  }
});

test("the well-formed fixture fails key-check at gogocash.usermycashbacks before any COPY", async () => {
  const { db, report } = await load(archiveOf(wellFormedDocs()));
  try {
    assert.equal(report.result, "FAIL");
    assert.equal(report.failure?.code, "key-check");
    assert.equal(report.failure?.ns, "gogocash.usermycashbacks");
    assert.match(report.failure?.id ?? "", HMAC_ID);
    assert.equal(await totalRows(db, report), 0);
  } finally {
    await db.close();
  }
});

test("without the key-check rejects, the planted cross-user link fails COPY on the link owner with 23505", async () => {
  const { db, report } = await load(archiveOf(withoutKeyCheckRejects(wellFormedDocs())));
  try {
    assert.equal(report.result, "FAIL");
    assert.equal(report.failure?.code, "copy-failed");
    assert.equal(report.failure?.table, "identity.mycashback_link_owner");
    assert.equal(report.failure?.sqlstate, "23505");
    assert.equal(await count(db, '"identity"."mycashback_link_owner"'), 0);
    assert.deepEqual(report.constraints, []);
  } finally {
    await db.close();
  }
});

test("the clean variant loads: counts, raw-only schemas, system skipped, ctid order is the PK order", async () => {
  const docs = cleanDocs();
  const expected = expectedCounts(docs);
  // Both droppings came from the transform, not from an index.
  assert.equal(wellFormedDocs().length - docs.length, 2);
  const { db, report } = await load(archiveOf(docs));
  try {
    assert.equal(report.result, "PASS", JSON.stringify(report.failure ?? report.constraints.filter((c) => c.result === "FAIL")));
    assert.equal(report.failure, null);
    assert.equal(report.t0, null);
    assert.equal(report.t0_source, "empty-oplog");
    assert.equal(report.relation, "v1");
    assert.equal(report.archive.server_version, "8.0.28");

    const byNs = new Map(report.namespaces.map((ns) => [ns.ns, ns]));
    assert.equal(byNs.get("admin.system.version")?.kind, "system");
    assert.deepEqual(byNs.get("admin.system.version")?.rows, {});
    assert.equal(byNs.get("scratch.tmp")?.kind, "raw-only");
    assert.ok("raw__scratch.tmp" in byNs.get("scratch.tmp")!.rows);
    assert.equal(byNs.get("gogocash.census_edges")?.kind, "raw-only");
    assert.ok("raw__gogocash.census_edges" in byNs.get("gogocash.census_edges")!.rows);
    assert.equal(byNs.get("gogocash.users_view")?.kind, "excluded");
    assert.equal(byNs.get("gogocash.users")?.kind, "contract");
    assert.equal(byNs.get("gogocash.users")?.disposition, "migrate");
    assert.equal(byNs.get("gogocash.rate_limit_hits")?.kind, "excluded");
    assert.equal(byNs.get("gogocash.rate_limit_hits")?.disposition, "exclude-ephemeral");
    assert.deepEqual(byNs.get("gogocash.rate_limit_hits")?.rows, {});
    const systemSchemas = await db.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM pg_catalog.pg_namespace WHERE nspname LIKE 'raw\\_\\_admin%'",
    );
    assert.equal(systemSchemas.rows[0]!.n, "0");

    // Every non-system, non-excluded namespace: parent count(*) equals the archive.
    for (const [ns, documents] of expected.documents) {
      const entry = byNs.get(ns)!;
      assert.equal(entry.archive_documents, documents, ns);
      if (entry.kind === "system" || entry.kind === "excluded") continue;
      const parent = parentTableOf(report, ns);
      assert.equal(await count(db, quoted(parent)), documents, ns);
      assert.equal(entry.rows[parent], documents, ns);
    }
    // Children, link owners and anomalies equal the toPg totals.
    for (const [table, rows] of expected.children) {
      assert.equal(await count(db, `"money_core"."${table}"`), rows, table);
    }
    assert.ok(expected.linkOwners > 0 && expected.anomalies > 0);
    assert.equal(await count(db, '"identity"."mycashback_link_owner"'), expected.linkOwners);
    assert.equal(await count(db, '"sync"."money_conversion_anomalies"'), expected.anomalies);

    // Physical order is primary-key order for every table the run loaded.
    assert.deepEqual(await tablesOutOfKeyOrder(db, report), [], "every table is loaded in key order");

    // _migrated_at is left NULL; with an empty oplog and no archive key
    // there is no T0, so _src_ts is NULL.
    const users = await db.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM "identity"."users" WHERE _migrated_at IS NULL AND _src_ts IS NULL',
    );
    assert.equal(Number(users.rows[0]!.n), expected.documents.get("gogocash.users"));

    // Every post-load step passed or was skipped with a code; none failed.
    assert.ok(report.constraints.length > 0);
    for (const constraint of report.constraints) {
      assert.notEqual(constraint.result, "FAIL", constraint.name);
      if (constraint.result === "SKIPPED") assert.match(constraint.reason ?? "", /^[a-z0-9-]+$/);
    }
    assert.ok(report.constraints.some((c) => c.kind === "unique" && c.result === "PASS"));
    assert.ok(report.constraints.some((c) => c.kind === "trigger" && c.result === "PASS"));
    assert.ok(report.constraints.some((c) => c.kind === "write-rules" && c.result === "SKIPPED"));
    assert.ok(Object.values(report.deferred_to_flip).every((n) => Number.isInteger(n) && n >= 0));
    for (const key of ["t_etl_ms", "read_transform_ms", "copy_ms", "post_load_ms"] as const) {
      assert.ok(report.timings[key] >= 0, key);
    }
  } finally {
    await db.close();
  }
});

test("documents that arrive in reverse _id order are still loaded in primary-key order", async () => {
  // The #3029 fixture lists each collection's documents in _id order, so a
  // loader that copied rows in arrival order would pass the clean variant.
  // Reversed, every parent arrives last-key-first, and so do the children,
  // link owners and anomaly rows its documents produce. The fixture has one
  // anomaly row, so one more usermycashbacks document with a 0.1 + 0.2
  // balance (a synthetic id above every fixture id) gives that table two
  // rows to order.
  const oid = (n: number) => Uint8Array.from([0x65, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, (n >> 8) & 0xff, n & 0xff]);
  const extra: FixtureDoc = {
    db: EXPECT_DB,
    collection: "usermycashbacks",
    raw: doc(
      objectId("_id", oid(0x0399)),
      objectId("user_id", oid(1)),
      arr(
        "balance",
        (i) => sub(i, objectId("_id", oid(0x039a)), double("amount", 0.1 + 0.2), str("currency", "THB")),
        (i) => sub(i, objectId("_id", oid(0x039b)), double("amount", 2), str("currency", "THB")),
      ),
      str("buyerId", "synthetic-buyerId-reverse"),
    ),
  };
  const docs = [...cleanDocs(), extra].reverse();
  const expected = expectedCounts(docs);
  assert.ok(expected.linkOwners > 1, "link owners to order");
  assert.ok(expected.anomalies > 1, "anomaly rows to order");
  assert.ok([...expected.children.values()].some((rows) => rows > 1), "child rows to order");
  const { db, report } = await load(archiveOf(docs));
  try {
    assert.equal(report.result, "PASS", JSON.stringify(report.failure));
    const loaded = new Set(report.namespaces.flatMap((ns) => Object.keys(ns.rows)));
    for (const table of ["identity.users", "identity.mycashback_link_owner", "sync.money_conversion_anomalies"]) {
      assert.ok(loaded.has(table), `${table} is loaded`);
    }
    assert.deepEqual(await tablesOutOfKeyOrder(db, report), [], "every table is loaded in key order");
  } finally {
    await db.close();
  }
});

test("an empty oplog with an archive key sets T0 to the key's stamp minus 10 minutes and stamps every parent row with it (plan §6.1)", async () => {
  // mongo/railway-2026-10-01T044029Z.archive.gz: the stamp is taken before
  // mongodump starts, so start = stamp - 600 s is a lower bound of the dump.
  const stampMs = Date.UTC(2026, 9, 1, 4, 40, 29);
  const start = stampMs / 1000 - 600;
  const { db, report } = await load(archiveOf(cleanDocs()), new PGlite(), { archiveTime: stampMs });
  try {
    assert.equal(report.result, "PASS", JSON.stringify(report.failure));
    assert.deepEqual(report.t0, { t: start, i: 0 });
    assert.equal(report.t0_source, "archive-key-minus-10m");
    const packed = (BigInt(start) << 32n).toString();
    for (const ns of report.namespaces) {
      if (ns.kind !== "contract" && ns.kind !== "raw-only") continue;
      const parent = parentTableOf(report, ns.ns);
      const stamps = await db.query<{ ts: string | null }>(`SELECT DISTINCT _src_ts::text AS ts FROM ${quoted(parent)}`);
      assert.deepEqual(
        stamps.rows.map((row) => row.ts),
        [packed],
        parent,
      );
    }
  } finally {
    await db.close();
  }
});

test("an archive time that is not whole epoch milliseconds after 1970-01-01T00:10Z is refused before any read", async () => {
  for (const archiveTime of [Number.NaN, 1.5, -1, 599_999, 2 ** 53]) {
    const db = new PGlite();
    try {
      await assert.rejects(load(archiveOf(cleanDocs()), db, { archiveTime }), /^RangeError: archive-time-invalid$/, String(archiveTime));
      const tables = await db.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM pg_catalog.pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')",
      );
      assert.equal(tables.rows[0]!.n, "0", "nothing was created");
    } finally {
      await db.close();
    }
  }
});

test("an oplog block sets T0 to its latest ts and stamps every parent row with the packed _src_ts", async () => {
  const oplog = [oplogEntry(1_767_225_600, 7), oplogEntry(1_767_225_601, 2), oplogEntry(1_767_225_600, 9)];
  const { db, report } = await load(archiveOf(cleanDocs(), { oplog }));
  try {
    assert.equal(report.result, "PASS");
    assert.deepEqual(report.t0, { t: 1_767_225_601, i: 2 });
    assert.equal(report.t0_source, "last-oplog-ts");
    const packed = ((1_767_225_601n << 32n) | 2n).toString();
    for (const ns of report.namespaces) {
      if (ns.kind !== "contract" && ns.kind !== "raw-only") continue;
      const parent = parentTableOf(report, ns.ns);
      const stamps = await db.query<{ ts: string | null; n: string }>(
        `SELECT _src_ts::text AS ts, count(*)::text AS n FROM ${quoted(parent)} GROUP BY 1`,
      );
      assert.deepEqual(
        stamps.rows.map((row) => row.ts),
        [packed],
        parent,
      );
    }
    const child = await db.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM information_schema.columns WHERE table_name = 'usermycashbacks__balance' AND column_name = '_src_ts'",
    );
    assert.equal(child.rows[0]!.n, "0");
  } finally {
    await db.close();
  }
});

test("--defer-uniques skips unique post-load steps as deferred-empty-oplog and still loads every row", async () => {
  const { db, report } = await load(archiveOf(cleanDocs()), new PGlite(), { deferUniques: true });
  try {
    assert.equal(report.result, "PASS", JSON.stringify(report.failure));
    const uniques = report.constraints.filter((c) => c.kind === "unique");
    assert.ok(uniques.length > 0, "the present plan builds at least one unique");
    for (const step of uniques) {
      if (step.reason !== null && step.result === "SKIPPED" && step.reason !== "deferred-empty-oplog") continue;
      assert.equal(step.result, "SKIPPED", step.name);
      assert.equal(step.reason, "deferred-empty-oplog");
    }
    assert.ok(report.constraints.some((c) => c.kind === "index" && c.result === "PASS"));
    assert.ok(report.constraints.some((c) => c.kind === "trigger" && c.result === "PASS"));
    const expected = expectedCounts(cleanDocs());
    assert.equal(await count(db, '"identity"."users"'), expected.documents.get("gogocash.users"));
  } finally {
    await db.close();
  }
});

test("two users sharing a referral_code fail the unique step uniq_user_referral_code with 23505 after every row loaded (I6)", async () => {
  let n = 0;
  const docs = cleanDocs().map((item): FixtureDoc => {
    if (item.db !== EXPECT_DB || item.collection !== "users" || n >= 2) return item;
    n += 1;
    return { ...item, raw: withField(item.raw, str("referral_code", "SHARED-CODE")) };
  });
  assert.equal(n, 2);
  const expected = expectedCounts(docs);
  const { db, report } = await load(archiveOf(docs));
  try {
    assert.equal(report.result, "FAIL");
    const failed = report.constraints.filter((c) => c.result === "FAIL");
    assert.deepEqual(
      failed.map((c) => [c.kind, c.name, c.table, c.sqlstate]),
      [["unique", "uniq_user_referral_code", "identity.users", "23505"]],
    );
    assert.equal(report.failure?.code, "constraint-failed");
    assert.equal(report.failure?.sqlstate, "23505");
    assert.equal(report.failure?.table, "identity.users");
    // Every row was loaded before the unique build ran.
    assert.equal(await count(db, '"identity"."users"'), expected.documents.get("gogocash.users"));
    for (const ns of report.namespaces) {
      if (ns.kind === "contract" || ns.kind === "raw-only") {
        assert.equal(ns.rows[parentTableOf(report, ns.ns)], expected.documents.get(ns.ns), ns.ns);
      }
    }
  } finally {
    await db.close();
  }
});

test("the fixture as it is violates the code-declared non-sparse unique id_firebase_1, and the run fails rather than skip it", async () => {
  const docs = withoutLinkCollisions(withoutKeyCheckRejects(wellFormedDocs()));
  const { db, report } = await load(archiveOf(docs));
  try {
    assert.equal(report.result, "FAIL");
    const failed = report.constraints.filter((c) => c.result === "FAIL").map((c) => c.name);
    assert.ok(failed.includes("id_firebase_1"));
    assert.ok(failed.includes("buyerId_1"));
  } finally {
    await db.close();
  }
});

test("a users document carrying id_card fails purge-before-migrate (purged-path-present)", async () => {
  let planted = false;
  const docs = cleanDocs().map((item): FixtureDoc => {
    if (planted || item.collection !== "users") return item;
    planted = true;
    return { ...item, raw: withField(item.raw, str("id_card", "SYNTHETIC-ID-CARD")) };
  });
  const { db, report } = await load(archiveOf(docs));
  try {
    assert.equal(report.result, "FAIL");
    assert.equal(report.failure?.code, "purged-path-present");
    assert.equal(report.failure?.ns, "gogocash.users");
    assert.equal(report.failure?.path, "users.id_card");
    assert.match(report.failure?.id ?? "", HMAC_ID);
    assert.equal(await totalRows(db, report), 0);
    assert.ok(!JSON.stringify(report).includes("SYNTHETIC-ID-CARD"));
  } finally {
    await db.close();
  }
});

test("a second load into the same target is a usage error, target-not-empty", async () => {
  const db = new PGlite();
  try {
    const first = await load(archiveOf(cleanDocs()), db);
    assert.equal(first.report.result, "PASS");
    const port = await pglitePort({ db });
    try {
      await assert.rejects(
        loadArchive({
          archive: chunks(archiveOf(cleanDocs())),
          port,
          contracts: inputs.contracts,
          domains: inputs.domains,
          register: inputs.register,
          expectDb: EXPECT_DB,
          spoolDir: mkdtempSync(join(scratch, "spool-")),
          runKey: randomBytes(32),
          scope: "present",
        }),
        (error: Error & { code?: string }) => error.name === "LoaderUsageError" && error.code === "target-not-empty",
      );
    } finally {
      await port.close();
    }
    assert.equal(await count(db, '"identity"."users"'), expectedCounts(cleanDocs()).documents.get("gogocash.users"));
  } finally {
    await db.close();
  }
});

test("no fixture canary appears in any report or in the CLI's output", async () => {
  assert.ok(reports.length >= 8);
  for (const report of reports) assertNoCanary(JSON.stringify(report), "a load report");
  const lines: string[] = [];
  const io = { out: (line: string) => lines.push(line), err: (line: string) => lines.push(line) };
  for (const [name, bytes] of [
    ["full", fullArchive()],
    ["clean", archiveOf(cleanDocs())],
  ] as const) {
    const archive = join(scratch, `${name}.archive`);
    writeFileSync(archive, bytes);
    const out = join(scratch, `out-${name}`);
    const code = await main(
      [
        "load",
        "--archive",
        archive,
        "--expect-db",
        EXPECT_DB,
        "--target",
        "pglite",
        "--register-status",
        "any",
        "--scope",
        "present",
        "--out",
        out,
      ],
      io,
    );
    assert.equal(code, name === "full" ? 1 : 0, lines.join("\n"));
    assert.deepEqual(readdirSync(out), ["load-report.json"]);
    assertNoCanary(readFileSync(join(out, "load-report.json"), "utf8"), "load-report.json");
  }
  assert.ok(lines.length > 0);
  assertNoCanary(lines.join("\n"), "the CLI output");
});
