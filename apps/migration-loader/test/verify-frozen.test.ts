// Frozen counts in the D3 verify suite (#3022, plan section 6 step 3 and
// section 6.1), on PGlite, under the founder decision of 2026-10-04 (option
// B, archive + target): per loaded namespace the load report, the archive
// read again, the parent count(*) at verify start and the parent count(*)
// after the last check must agree, and so must a --frozen-counts file when
// one is given. The base load is the clean #3029 synthetic archive. A row
// written to a parent table while the verify runs, an edited load report and
// a file that disagrees each fail frozen-counts as their own value-free
// failure. No report or output line carries a fixture canary.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { main } from "../src/cli.ts";
import { loadInputs } from "../src/inputs.ts";
import { loadArchive, type LoadReport } from "../src/load.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import type { LoaderPort } from "../src/ports/types.ts";
import { compareFrozen, parseFrozenCounts, type FrozenInput } from "../src/verify-frozen.ts";
import { verifyLoad, type VerifyReport } from "../src/verify.ts";
import { archiveOf, assertNoCanary, chunks, cleanDocs, EXPECT_DB, expectedCounts } from "./support/loader-archive.ts";

const inputs = loadInputs({ registerStatus: "any" });
const scratch = mkdtempSync(join(tmpdir(), "loader-verify-frozen-"));
const archive = archiveOf(cleanDocs());
/** Every archive namespace's documents, system and excluded ones included. */
const archiveCounts = (): Record<string, number> => Object.fromEntries(expectedCounts(cleanDocs()).documents);
/** The SQL of the last verify check: I1's count of the anomaly register. */
const LAST_CHECK_SQL = 'SELECT count(*)::text AS n FROM "sync"."money_conversion_anomalies"';

let base: PGlite;
let loadReport: LoadReport;

test.before(async () => {
  base = new PGlite();
  const port = await pglitePort({ db: base });
  loadReport = await loadArchive({
    archive: chunks(archive),
    port,
    contracts: inputs.contracts,
    domains: inputs.domains,
    register: inputs.register,
    expectDb: EXPECT_DB,
    spoolDir: mkdtempSync(join(scratch, "load-")),
    runKey: randomBytes(32),
    scope: "present",
  });
  await port.close();
  assert.equal(loadReport.result, "PASS", JSON.stringify(loadReport.failure));
});

test.after(async () => {
  await base?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** The table of `ns` whose name ends in `.suffix`, from the load report. */
function tableOf(ns: string, suffix: string): string {
  const entry = loadReport.namespaces.find((found) => found.ns === ns);
  assert.ok(entry, `${ns} reported`);
  const table = Object.keys(entry.rows).find((name) => name.endsWith(`.${suffix}`));
  assert.ok(table, `${ns} has ${suffix}`);
  return table;
}

const quoted = (qualified: string) => {
  const at = qualified.indexOf(".");
  return `"${qualified.slice(0, at)}"."${qualified.slice(at + 1)}"`;
};

/** A copy of the first users row under a new id, its non-primary uniques dropped first. */
async function insertUserCopy(db: PGlite): Promise<void> {
  const users = quoted(tableOf("gogocash.users", "users"));
  const uniques = await db.query<{ name: string }>(
    `SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS name
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE i.indrelid = to_regclass($1) AND i.indisunique AND NOT i.indisprimary`,
    [users],
  );
  for (const { name } of uniques.rows) await db.exec(`DROP INDEX ${name}`);
  await db.exec(
    `CREATE TEMP TABLE planted AS SELECT * FROM ${users} WHERE id = (SELECT min(id) FROM ${users});
     UPDATE planted SET id = 'ffffffffffffffffffffffff';
     INSERT INTO ${users} SELECT * FROM planted;`,
  );
}

interface VerifyAfter {
  /** Changes the clone before the verify starts. */
  readonly plant?: (db: PGlite) => Promise<void>;
  /** Wraps the verify's port, to write to the clone while the verify runs. */
  readonly wrap?: (port: LoaderPort, db: PGlite) => LoaderPort;
  readonly report?: LoadReport;
  readonly frozenCounts?: ReadonlyMap<string, number>;
}

async function verifyAfter(options: VerifyAfter = {}): Promise<VerifyReport> {
  // clone() is typed as the interface; it returns a PGlite.
  const db = (await base.clone()) as PGlite;
  try {
    if (options.plant !== undefined) await options.plant(db);
    const inner = await pglitePort({ db });
    const port = options.wrap === undefined ? inner : options.wrap(inner, db);
    const verified = await verifyLoad({
      archive: chunks(archive),
      port,
      contracts: inputs.contracts,
      domains: inputs.domains,
      register: inputs.register,
      expectDb: EXPECT_DB,
      spoolDir: mkdtempSync(join(scratch, "verify-")),
      runKey: randomBytes(32),
      loadReport: options.report ?? loadReport,
      scope: "present",
      ...(options.frozenCounts === undefined ? {} : { frozenCounts: options.frozenCounts }),
    });
    await port.close();
    assertNoCanary(JSON.stringify(verified), "the verify report");
    return verified;
  } finally {
    await db.close();
  }
}

/** A port that runs `then` once, just before the first query whose SQL is `sql`. */
function beforeQuery(port: LoaderPort, sql: string, then: () => Promise<void>): LoaderPort {
  let fired = false;
  return {
    kind: port.kind,
    exec: (text) => port.exec(text),
    query: async (text, params) => {
      if (!fired && text === sql) {
        fired = true;
        await then();
      }
      return port.query(text, params);
    },
    copyIn: (table, columns, lines) => port.copyIn(table, columns, lines),
    close: () => port.close(),
  };
}

const check = (report: VerifyReport, id: string) => {
  const found = report.checks.find((entry) => entry.id === id);
  assert.ok(found, `check ${id}`);
  return found;
};

/** The frozen-counts sample as (ns, path, kind), sorted. */
const frozenEntries = (report: VerifyReport) => {
  const frozen = check(report, "frozen-counts");
  for (const entry of frozen.sample) assert.equal(entry.id, null);
  return frozen.sample
    .map(({ ns, path, kind }) => ({ ns, path, kind }))
    .sort((a, b) => `${a.ns}|${a.kind}`.localeCompare(`${b.ns}|${b.kind}`));
};

/** The loaded namespaces and their archive documents, from the load report. */
function loaded(): { namespaces: number; documents: number } {
  let namespaces = 0;
  let documents = 0;
  for (const entry of loadReport.namespaces) {
    if (entry.kind !== "contract" && entry.kind !== "raw-only") continue;
    namespaces += 1;
    documents += entry.archive_documents;
  }
  return { namespaces, documents };
}

test("equal counts pass: load report, archive, the parent count(*) at verify start and after the last check", async () => {
  const report = await verifyAfter();
  assert.equal(report.result, "PASS", JSON.stringify(report.checks.filter((c) => c.result === "FAIL")));
  const frozen = check(report, "frozen-counts");
  assert.equal(frozen.result, "PASS");
  assert.equal(frozen.reason, null);
  assert.equal(frozen.failures, 0);
  assert.deepEqual(frozen.sample, []);
  const { namespaces, documents } = loaded();
  assert.ok(namespaces > 0 && documents > 0);
  assert.deepEqual(frozen.frozen, { namespaces, documents, file: false });
});

test("a row inserted into a parent table after the last check is a frozen-counts FAIL target-end, and only that", async () => {
  let wrote = false;
  const report = await verifyAfter({
    wrap: (inner, db) =>
      beforeQuery(inner, LAST_CHECK_SQL, async () => {
        await insertUserCopy(db);
        wrote = true;
      }),
  });
  assert.ok(wrote, "the row was written during the verify");
  assert.equal(report.result, "FAIL");
  assert.deepEqual(frozenEntries(report), [
    { ns: "gogocash.users", path: tableOf("gogocash.users", "users"), kind: "target-end" },
  ]);
  assert.equal(check(report, "frozen-counts").failures, 1);
  // Every other check had already read the table: only the re-read sees the row.
  for (const id of ["I1", "I2", "I3", "I6", "I7", "orphans", "anomalies"]) {
    assert.equal(check(report, id).result, "PASS", id);
  }
});

test("a row in a parent table before the verify starts is a frozen-counts FAIL target-start", async () => {
  const report = await verifyAfter({ plant: insertUserCopy });
  assert.deepEqual(frozenEntries(report), [
    { ns: "gogocash.users", path: tableOf("gogocash.users", "users"), kind: "target-start" },
  ]);
  assert.equal(check(report, "I1").result, "FAIL");
  assert.equal(check(report, "I7").result, "FAIL");
});

test("an edited load-report count fails frozen-counts: the archive documents, or the parent rows the load copied", async () => {
  const users = tableOf("gogocash.users", "users");
  const edit = (change: (entry: LoadReport["namespaces"][number]) => LoadReport["namespaces"][number]): LoadReport => ({
    ...loadReport,
    namespaces: loadReport.namespaces.map((entry) => (entry.ns === "gogocash.users" ? change(entry) : entry)),
  });
  const documents = await verifyAfter({
    report: edit((entry) => ({ ...entry, archive_documents: entry.archive_documents + 1 })),
  });
  assert.equal(documents.result, "FAIL");
  assert.deepEqual(frozenEntries(documents), [{ ns: "gogocash.users", path: users, kind: "load-report" }]);

  // I1 compares only archive_documents, so the rows are frozen-counts' alone.
  const rows = await verifyAfter({
    report: edit((entry) => ({ ...entry, rows: { ...entry.rows, [users]: entry.rows[users]! + 1 } })),
  });
  assert.equal(rows.result, "FAIL");
  assert.deepEqual(frozenEntries(rows), [{ ns: "gogocash.users", path: users, kind: "load-rows" }]);
  assert.equal(check(rows, "I1").result, "PASS");
});

test("a --frozen-counts file is compared when given: equal passes, a disagreeing or missing count fails", async () => {
  const users = tableOf("gogocash.users", "users");
  const counts = archiveCounts();
  assert.ok((counts["gogocash.users"] ?? 0) > 0);
  // Every namespace of the archive, system and excluded ones included.
  const equal = await verifyAfter({ frozenCounts: new Map(Object.entries(counts)) });
  assert.equal(check(equal, "frozen-counts").result, "PASS", JSON.stringify(check(equal, "frozen-counts").sample));
  assert.equal(check(equal, "frozen-counts").frozen?.file, true);

  const disagrees = await verifyAfter({
    frozenCounts: new Map(Object.entries({ ...counts, "gogocash.users": counts["gogocash.users"]! + 1 })),
  });
  assert.equal(disagrees.result, "FAIL");
  assert.deepEqual(frozenEntries(disagrees), [{ ns: "gogocash.users", path: users, kind: "frozen-file" }]);

  const { "gogocash.users": _users, ...withoutUsers } = counts;
  const missing = await verifyAfter({ frozenCounts: new Map(Object.entries(withoutUsers)) });
  assert.deepEqual(frozenEntries(missing), [{ ns: "gogocash.users", path: users, kind: "frozen-file" }]);

  // A namespace the archive does not hold must count 0.
  const extra = await verifyAfter({
    frozenCounts: new Map(Object.entries({ ...counts, "gogocash.ghost": 3, "gogocash.empty": 0 })),
  });
  assert.deepEqual(frozenEntries(extra), [{ ns: "gogocash.ghost", path: "gogocash.ghost", kind: "frozen-file" }]);
});

// ---------------------------------------------------------------- the comparison alone

/** One loaded namespace, gogocash.a with 2 documents in schema.a, every count equal unless changed. */
function oneNamespace(change: Partial<FrozenInput> = {}): FrozenInput {
  return {
    loadReport: {
      ...loadReport,
      namespaces: [{ ns: "gogocash.a", kind: "raw-only", disposition: null, archive_documents: 2, rows: { "schema.a": 2 } }],
    },
    archive: new Map([["gogocash.a", 2]]),
    seen: new Map([["gogocash.a", 2], ["gogocash.skipped", 4]]),
    parents: new Map([["gogocash.a", { schema: "schema", table: "a" }]]),
    start: new Map([["gogocash.a", 2]]),
    end: new Map([["gogocash.a", 2]]),
    file: null,
    ...change,
  };
}

function kindsOf(input: FrozenInput): string[][] {
  const out: string[][] = [];
  compareFrozen(input, (entries) => out.push(entries.map((entry) => `${entry.ns} ${entry.path} ${entry.kind}`)));
  return out;
}

test("compareFrozen: a missing parent table has no count, and one created during the verify fails at both ends", () => {
  assert.deepEqual(kindsOf(oneNamespace()), []);
  const absent = new Map([["gogocash.a", null]]);
  assert.deepEqual(kindsOf(oneNamespace({ start: absent, end: absent })), [["gogocash.a schema.a target-start"]]);
  assert.deepEqual(kindsOf(oneNamespace({ start: absent })), [
    ["gogocash.a schema.a target-start", "gogocash.a schema.a target-end"],
  ]);
  // A namespace read from the archive that the load report does not name.
  assert.deepEqual(kindsOf(oneNamespace({ archive: new Map([["gogocash.a", 2], ["gogocash.b", 1]]) })), [
    ["gogocash.b gogocash.b load-report", "gogocash.b gogocash.b target-start"],
  ]);
  // A file naming a namespace nothing was loaded from compares with the archive's own documents.
  const file = (counts: Record<string, number>) => new Map(Object.entries(counts));
  assert.deepEqual(kindsOf(oneNamespace({ file: file({ "gogocash.a": 2, "gogocash.skipped": 4 }) })), []);
  assert.deepEqual(kindsOf(oneNamespace({ file: file({ "gogocash.a": 2, "gogocash.skipped": 3 }) })), [
    ["gogocash.skipped gogocash.skipped frozen-file"],
  ]);
  assert.deepEqual(
    compareFrozen(oneNamespace({ file: file({ "gogocash.a": 2 }) }), () => assert.fail("no failure")),
    { namespaces: 1, documents: 2, file: true },
  );
});

test("parseFrozenCounts takes only reportable namespaces and non-negative safe integers", () => {
  assert.deepEqual(parseFrozenCounts('{"gogocash.users": 3, "admin.system.version": 0}'), new Map([["gogocash.users", 3], ["admin.system.version", 0]]));
  assert.deepEqual(parseFrozenCounts("{}"), new Map());
  for (const text of ["", "{", "null", "[]", "3", '{"gogocash.users": -1}', '{"gogocash.users": 1.5}', '{"gogocash.users": "3"}', '{"gogocash.users": 9007199254740992}', '{"users": 3}', '{"a b.c": 3}']) {
    assert.equal(parseFrozenCounts(text), null, text);
  }
});

// ---------------------------------------------------------------- the CLI

async function cli(argv: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main([...argv], { out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("verify --frozen-counts on the CLI: a matching file passes, an unreadable or invalid one exits 2", async () => {
  const dir = mkdtempSync(join(scratch, "cli-"));
  const archivePath = join(dir, "clean.archive");
  writeFileSync(archivePath, archive);
  const common = [
    "--archive", archivePath,
    "--expect-db", EXPECT_DB,
    "--target", "pglite",
    "--pglite-dir", join(dir, "pglite"),
    "--register-status", "any",
    "--scope", "present",
  ];
  const load = await cli(["load", ...common, "--out", join(dir, "load")]);
  assert.equal(load.code, 0, load.err);
  const withReport = [...common, "--load-report", join(dir, "load", "load-report.json")];

  const file = (name: string, body: string) => {
    const path = join(dir, name);
    writeFileSync(path, body);
    return path;
  };
  const counts = file("frozen.json", JSON.stringify(archiveCounts()));
  const verify = await cli(["verify", ...withReport, "--frozen-counts", counts, "--out", join(dir, "verify")]);
  assert.equal(verify.code, 0, verify.err);
  assert.match(verify.out, /^verify: PASS \(.*frozen-counts PASS/m);
  assertNoCanary(`${verify.out}\n${verify.err}`, "the CLI output");

  const refused: readonly [string, string][] = [
    ["absent", join(dir, "absent.json")],
    ["not json", file("bad.json", "{")],
    ["an array", file("array.json", "[]")],
    ["a negative count", file("negative.json", JSON.stringify({ "gogocash.users": -1 }))],
    ["a fractional count", file("fraction.json", JSON.stringify({ "gogocash.users": 1.5 }))],
    ["a string count", file("string.json", JSON.stringify({ "gogocash.users": "3" }))],
    ["a key that is no namespace", file("key.json", JSON.stringify({ "not a namespace": 3 }))],
  ];
  for (const [what, path] of refused) {
    const result = await cli(["verify", ...withReport, "--frozen-counts", path, "--out", join(dir, `refused-${what.replaceAll(" ", "-")}`)]);
    assert.equal(result.code, 2, what);
    assert.match(result.err, /frozen-counts/, what);
  }
});
