import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { toPg, type PgRows } from "../../../packages/data-model/src/index.ts";
import { doubleBits } from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { keyHex } from "../src/compare/key.ts";
import {
  COMPARE_DIFF_CAP,
  runCompare,
  type CompareOptions,
  type CompareRun,
} from "../src/compare/run-compare.ts";
import {
  sqlTargetReader,
  type TypedRowsReader,
} from "../src/compare/target.ts";
import type { SqlParam, SqlQueryable } from "../src/sql/session.ts";
import {
  applyOpsEntry,
  archiveOf,
  archiveStream,
  batchedWriteEntry,
  bool,
  clusterTimeOf,
  commandOp,
  deleteOp,
  deltaOp,
  doc,
  entry,
  insertOp,
  int32,
  keyOf,
  noopOp,
  objectId,
  partialTxnEntry,
  preparedTxnEntry,
  replaceOp,
  seedRawDocs,
  str,
  sub,
  embed,
  type ArchiveCollection,
  type OpSpec,
  type SeedRow,
  type TxnLink,
} from "./support/archives.ts";
import { applySyncSchema, pgliteConnection } from "./support/pglite.ts";

const CODE_CONTRACTS = fileURLToPath(
  new URL("../../../packages/db/contracts/code/", import.meta.url),
);
const HMAC_ID = /^hmac:[0-9a-f]{64}$/;
const T0 = { t: 200, i: 1 } as const;

const oid = (n: number) =>
  Uint8Array.from([0x65, 0x40, 0, 0, 0, 0, 0, 0, 0, 0, 0, n]);
const user = (n: number, version = 0) =>
  doc(objectId("_id", oid(n)), str("name", `user-${n}`), int32("v", version));
const order = (n: number) => doc(int32("_id", n), int32("total", n * 10));

const USERS = [1, 2, 3, 4, 5].map((n) => user(n));
const ORDERS = [1, 2, 3].map(order);
const DUMP: readonly ArchiveCollection[] = [
  { db: "app", collection: "users", docs: USERS },
  { db: "app", collection: "orders", docs: ORDERS },
  { db: "admin", collection: "system.version", docs: [user(99)] },
];
const CLEAN = archiveOf(DUMP, [entry(T0.t, T0.i, noopOp())]);

const row = (ns: string, d: Uint8Array, t = 150, i = 1): SeedRow => ({
  ns,
  doc: d,
  clusterTime: clusterTimeOf(t, i),
});
const BASE_ROWS: readonly SeedRow[] = [
  ...USERS.map((d) => row("app.users", d)),
  ...ORDERS.map((d) => row("app.orders", d)),
];

type Connection = Awaited<ReturnType<typeof pgliteConnection>>;
let conn: Connection;
let dir: string;
let EMPTY: string;

function recording(inner: SqlQueryable): SqlQueryable & { texts: string[] } {
  const texts: string[] = [];
  return {
    texts,
    query: <Row extends Record<string, unknown>>(
      text: string,
      params?: readonly SqlParam[],
    ) => {
      texts.push(text);
      return inner.query<Row>(text, params);
    },
  };
}

async function compare(
  archive: Uint8Array,
  rows: readonly SeedRow[],
  options: Partial<CompareOptions> = {},
  session: SqlQueryable = conn,
): Promise<CompareRun> {
  await seedRawDocs(conn, rows);
  return runCompare(
    archiveStream(archive),
    sqlTargetReader(
      session,
      options.batchSize === undefined ? {} : { batchSize: options.batchSize },
    ),
    { t0: T0, database: "app", contractsDir: EMPTY, ...options },
  );
}

before(async () => {
  conn = await pgliteConnection();
  await applySyncSchema(conn);
  dir = mkdtempSync(join(tmpdir(), "compare-run-"));
  EMPTY = mkdtempSync(join(dir, "empty-"));
});

beforeEach(async () => {
  await conn.query("TRUNCATE raw.docs");
});

after(async () => {
  await conn.end();
  rmSync(dir, { recursive: true, force: true });
});

test("a clean run checks 100% of the archive's documents with no diff", async () => {
  const sql = recording(conn);
  const run = await compare(CLEAN, BASE_ROWS, {}, sql);
  assert.deepEqual(run.diffs, []);
  assert.deepEqual(run.report, {
    relation: "v1",
    database: "app",
    t0: T0,
    t0_observed: T0,
    disposition: "none",
    typed: "not-checked",
    documents: 8,
    other_database_documents: 0,
    excluded: 0,
    checked: 8,
    equal: 8,
    raw_bytes_differ: 0,
    window: {
      entries: 1,
      touched: 0,
      inserted: 0,
      deleted: 0,
      unresolved: 0,
      unresolved_namespaces: 0,
      broken_transactions: 0,
      open_transactions: 0,
      overflow: false,
      deltas: 0,
      deltas_applied: 0,
      deltas_without_pre_image: 0,
      deltas_refused: 0,
    },
    extras: 0,
    rows_after_t0: 0,
    diff_count: 0,
    diffs_truncated: false,
    namespaces: [
      { ns: "app.orders", model: "raw-only", documents: 3, rows: 3, diffs: 0 },
      { ns: "app.users", model: "raw-only", documents: 5, rows: 5, diffs: 0 },
    ],
    complete: true,
  });
  // One batched read per namespace, never one per document.
  const reads = sql.texts.filter((text) =>
    text.startsWith("SELECT id, doc FROM raw.docs"),
  );
  assert.equal(reads.length, 2);
});

test("one planted field change gives exactly one value-free diff", async () => {
  const rows = BASE_ROWS.map((r) =>
    r.ns === "app.users" && r.doc === USERS[2]
      ? row("app.users", user(3, 9))
      : r,
  );
  const run = await compare(CLEAN, rows);
  assert.deepEqual(run.diffs, [
    {
      ns: "app.users",
      id: run.idOfKey(keyOf(user(3))),
      target: "raw",
      path: "v",
      kind: "value",
      window: "exact",
    },
  ]);
  assert.match(run.diffs[0]!.id!, HMAC_ID);
  assert.equal(run.report.diff_count, 1);
  assert.equal(run.report.checked, 8);
  assert.equal(run.report.equal, 7);
  assert.equal(run.report.complete, true);
});

test("a deleted row is missing-in-target", async () => {
  const rows = BASE_ROWS.filter((r) => r.doc !== USERS[3]);
  const run = await compare(CLEAN, rows);
  assert.deepEqual(run.diffs, [
    {
      ns: "app.users",
      id: run.idOfKey(keyOf(user(4))),
      target: "raw",
      path: "",
      kind: "missing-in-target",
      window: "exact",
    },
  ]);
});

test("an extra row, in a dumped namespace or one the archive lacks, is extra-in-target", async () => {
  const ghost = doc(str("_id", "ghost-1"), int32("n", 1));
  const run = await compare(CLEAN, [
    ...BASE_ROWS,
    row("app.users", user(9)),
    row("app.ghost", ghost),
  ]);
  const byNs = new Map(run.diffs.map((d) => [d.ns, d]));
  assert.equal(run.diffs.length, 2);
  assert.deepEqual(byNs.get("app.users"), {
    ns: "app.users",
    id: run.idOfKey(keyOf(user(9))),
    target: "raw",
    path: "",
    kind: "extra-in-target",
    window: "exact",
  });
  assert.deepEqual(byNs.get("app.ghost"), {
    ns: "app.ghost",
    id: run.idOfKey(keyOf(ghost)),
    target: "raw",
    path: "",
    kind: "extra-in-target",
    window: "exact",
  });
  assert.equal(run.report.extras, 2);
  assert.deepEqual(
    run.report.namespaces.find((n) => n.ns === "app.ghost"),
    { ns: "app.ghost", model: "raw-only", documents: 0, rows: 1, diffs: 1 },
  );
});

test("a raw.docs row written after T0 makes the run incomplete", async () => {
  const rows = [
    ...BASE_ROWS.slice(1),
    row("app.users", USERS[0]!, T0.t, T0.i + 1),
  ];
  const run = await compare(CLEAN, rows);
  assert.equal(run.report.rows_after_t0, 1);
  assert.equal(run.report.complete, false);
  assert.deepEqual(run.diffs, []);
});

test("a t0 other than the archive's last oplog ts makes the run incomplete", async () => {
  const run = await compare(CLEAN, BASE_ROWS, { t0: { t: 200, i: 0 } });
  assert.deepEqual(run.report.t0_observed, T0);
  assert.equal(run.report.complete, false);
  await conn.query("TRUNCATE raw.docs");
  const noOplog = await compare(archiveOf(DUMP), BASE_ROWS);
  assert.equal(noOplog.report.t0_observed, null);
  assert.equal(noOplog.report.complete, false);
});

const WINDOW = archiveOf(DUMP, [
  entry(200, 1, insertOp("app.users", user(6))),
  entry(200, 2, deleteOp("app.users", keyOf(user(2)))),
  entry(200, 3, replaceOp("app.users", user(3, 7))),
]);
const T_WINDOW = { t: 200, i: 3 } as const;

test("an in-window insert, delete and replacement are compared exactly", async () => {
  const atT0 = [
    ...ORDERS.map((d) => row("app.orders", d)),
    ...[user(1), user(3, 7), user(4), user(5), user(6)].map((d) =>
      row("app.users", d, 200, 1),
    ),
  ];
  const run = await compare(WINDOW, atT0, { t0: T_WINDOW, batchSize: 2 });
  assert.deepEqual(run.diffs, []);
  assert.deepEqual(run.report.window, {
    entries: 3,
    touched: 3,
    inserted: 1,
    deleted: 1,
    unresolved: 0,
    unresolved_namespaces: 0,
    broken_transactions: 0,
    open_transactions: 0,
    overflow: false,
    deltas: 0,
    deltas_applied: 0,
    deltas_without_pre_image: 0,
    deltas_refused: 0,
  });
  assert.equal(run.report.documents, 8);
  assert.equal(run.report.checked, 8);
  assert.equal(run.report.equal, 8);
  assert.equal(run.report.complete, true);
});

test("a target still at the dump state differs from the T0 truth, exactly", async () => {
  const run = await compare(WINDOW, BASE_ROWS, { t0: T_WINDOW, batchSize: 2 });
  const got = run.diffs
    .map((d) => ({ ...d }))
    .sort((a, b) => (a.kind < b.kind ? -1 : 1));
  assert.deepEqual(got, [
    {
      ns: "app.users",
      id: run.idOfKey(keyOf(user(2))),
      target: "raw",
      path: "",
      kind: "extra-in-target",
      window: "exact",
    },
    {
      ns: "app.users",
      id: run.idOfKey(keyOf(user(6))),
      target: "raw",
      path: "",
      kind: "missing-in-target",
      window: "exact",
    },
    {
      ns: "app.users",
      id: run.idOfKey(keyOf(user(3))),
      target: "raw",
      path: "v",
      kind: "value",
      window: "exact",
    },
  ]);
  assert.equal(run.report.documents, 8);
  assert.equal(run.report.checked, 8);
  assert.equal(run.report.equal, 6);
  assert.equal(run.report.extras, 1);
  assert.equal(run.report.diff_count, 3);
});

const unresolvedDiff = (run: CompareRun, raw: Uint8Array) => ({
  ns: "app.users",
  id: run.idOfKey(keyOf(raw)),
  target: "raw",
  path: "",
  kind: "unresolved",
  window: "unresolved",
});

test("a document a $v:2 update touched is never checked: it is one unresolved diff, whatever the row holds", async () => {
  const archive = archiveOf(DUMP, [
    entry(200, 1, deltaOp("app.users", keyOf(user(4)))),
  ]);
  // The bridge applied the update (the row moved on) or missed it (the row
  // still holds the dump state): the compare cannot tell, so both runs
  // report the same unresolved diff and neither counts the document equal.
  for (const rows of [
    BASE_ROWS.map((r) => (r.doc === USERS[3] ? row("app.users", user(4, 9)) : r)),
    BASE_ROWS,
  ]) {
    await conn.query("TRUNCATE raw.docs");
    const run = await compare(archive, rows);
    assert.deepEqual(run.diffs, [unresolvedDiff(run, user(4))]);
    assert.equal(run.report.window.unresolved, 1);
    assert.equal(run.report.documents, 8);
    assert.equal(run.report.checked, 7);
    assert.equal(run.report.equal, 7);
    assert.equal(run.report.diff_count, 1);
    assert.equal(run.report.complete, true);
  }
});

test("an in-window insert then a $v:2 update the applier refuses is one unresolved diff, with a wrong row or none", async () => {
  // deltaOp updates a field the user fixture lacks: never logged against
  // this pre-image, so the delta is refused instead of appended.
  const archive = archiveOf(DUMP, [
    entry(200, 1, insertOp("app.users", user(6))),
    entry(200, 2, deltaOp("app.users", keyOf(user(6)))),
  ]);
  for (const extra of [[row("app.users", user(6, 999))], []]) {
    await conn.query("TRUNCATE raw.docs");
    const run = await compare(archive, [...BASE_ROWS, ...extra], {
      t0: { t: 200, i: 2 },
    });
    assert.deepEqual(run.diffs, [unresolvedDiff(run, user(6))]);
    assert.equal(run.report.checked, 8);
    assert.equal(run.report.window.unresolved, 1);
  }
});

test("an in-window insert then a $v:2 update is replayed and compared exactly", async () => {
  const setVersion: OpSpec = {
    op: "u",
    ns: "app.users",
    o: doc(int32("$v", 2), embed("diff", doc(embed("u", doc(int32("v", 9)))))),
    o2: keyOf(user(6)),
  };
  const archive = archiveOf(DUMP, [
    entry(200, 1, insertOp("app.users", user(6))),
    entry(200, 2, setVersion),
    entry(200, 3, deltaOp("app.users", keyOf(user(1)))),
  ]);
  const t0 = { t: 200, i: 3 };
  const unresolvedUser1 = (run: CompareRun) => unresolvedDiff(run, user(1));

  // The bridge applied the update: the replayed document is equal.
  const applied = await compare(archive, [...BASE_ROWS, row("app.users", user(6, 9))], { t0 });
  assert.deepEqual(applied.diffs, [unresolvedUser1(applied)]);
  assert.equal(applied.report.checked, 8);
  assert.equal(applied.report.equal, 8);
  assert.deepEqual(
    {
      deltas: applied.report.window.deltas,
      applied: applied.report.window.deltas_applied,
      withoutPreImage: applied.report.window.deltas_without_pre_image,
      refused: applied.report.window.deltas_refused,
      unresolved: applied.report.window.unresolved,
    },
    { deltas: 2, applied: 1, withoutPreImage: 1, refused: 0, unresolved: 1 },
  );

  // The bridge missed it (the row holds the inserted state) or lost the
  // document: each is an exact diff, never an unresolved one.
  await conn.query("TRUNCATE raw.docs");
  const missed = await compare(archive, [...BASE_ROWS, row("app.users", user(6))], { t0 });
  assert.deepEqual(
    missed.diffs.map((d) => [d.id, d.path, d.kind, d.window]).sort(),
    [
      [missed.idOfKey(keyOf(user(6))), "v", "value", "exact"],
      [missed.idOfKey(keyOf(user(1))), "", "unresolved", "unresolved"],
    ].sort(),
  );
  await conn.query("TRUNCATE raw.docs");
  const lost = await compare(archive, BASE_ROWS, { t0 });
  assert.deepEqual(
    lost.diffs.map((d) => [d.id, d.kind, d.window]).sort(),
    [
      [lost.idOfKey(keyOf(user(6))), "missing-in-target", "exact"],
      [lost.idOfKey(keyOf(user(1))), "unresolved", "unresolved"],
    ].sort(),
  );
});

test("a prepared transaction's documents are unresolved diffs", async () => {
  const archive = archiveOf(DUMP, [
    preparedTxnEntry(200, 1, [deleteOp("app.users", keyOf(user(5)))]),
  ]);
  const run = await compare(archive, BASE_ROWS);
  assert.deepEqual(run.diffs, [unresolvedDiff(run, user(5))]);
});

const txn = (
  prev: { t: number; i: number } | null,
  txnNumber = 2n,
): TxnLink => ({ session: 1, txnNumber, prev });
const TXN = archiveOf(DUMP, [
  partialTxnEntry(199, 1, [insertOp("app.users", user(7))], txn(null)),
  applyOpsEntry(200, 1, [insertOp("app.users", user(8))], txn({ t: 199, i: 1 })),
]);

test("a committed multi-entry transaction the bridge lost is two exact missing-in-target diffs", async () => {
  const run = await compare(TXN, BASE_ROWS);
  assert.deepEqual(
    run.diffs.map((d) => [d.id, d.kind, d.window]).sort(),
    [
      [run.idOfKey(keyOf(user(7))), "missing-in-target", "exact"],
      [run.idOfKey(keyOf(user(8))), "missing-in-target", "exact"],
    ].sort(),
  );
  assert.equal(run.report.window.unresolved, 0);
  assert.equal(run.report.window.broken_transactions, 0);
  assert.equal(run.report.documents, 10);
  assert.equal(run.report.complete, true);

  await conn.query("TRUNCATE raw.docs");
  const applied = await compare(TXN, [
    ...BASE_ROWS,
    row("app.users", user(7), 200, 1),
    row("app.users", user(8), 200, 1),
  ]);
  assert.deepEqual(applied.diffs, []);
  assert.equal(applied.report.checked, 10);
  assert.equal(applied.report.equal, 10);
});

test("a multi-entry retryable insertMany in the window is exact and keeps the run complete", async () => {
  // The 8.0.28 shape: multiOpType:1 entries chained by prevOpTime.
  const archive = archiveOf(DUMP, [
    batchedWriteEntry(199, 1, [insertOp("app.users", user(7))], txn(null, 3n)),
    batchedWriteEntry(199, 2, [insertOp("app.users", user(8))], txn({ t: 199, i: 1 }, 3n)),
    batchedWriteEntry(200, 1, [insertOp("app.users", user(9))], txn({ t: 199, i: 2 }, 3n)),
  ]);
  const run = await compare(archive, [
    ...BASE_ROWS,
    row("app.users", user(7), 200, 1),
    row("app.users", user(9), 200, 1),
  ]);
  assert.deepEqual(run.diffs, [
    {
      ns: "app.users",
      id: run.idOfKey(keyOf(user(8))),
      target: "raw",
      path: "",
      kind: "missing-in-target",
      window: "exact",
    },
  ]);
  assert.equal(run.report.window.broken_transactions, 0);
  assert.equal(run.report.window.unresolved, 0);
  assert.equal(run.report.window.inserted, 3);
  assert.equal(run.report.checked, 11);
  assert.equal(run.report.complete, true);
});

test("a transaction whose chain starts before the window makes the run incomplete", async () => {
  const archive = archiveOf(DUMP, [
    applyOpsEntry(200, 1, [insertOp("app.users", user(8))], txn({ t: 199, i: 9 })),
  ]);
  const run = await compare(archive, BASE_ROWS);
  assert.equal(run.report.window.broken_transactions, 1);
  assert.equal(run.report.complete, false);
  assert.deepEqual(run.diffs, [unresolvedDiff(run, user(8))]);
});

test("a window document dropped past maxRetainedBytes makes the run incomplete", async () => {
  const archive = archiveOf(DUMP, [
    entry(200, 1, insertOp("app.users", user(6))),
  ]);
  const rows = [...BASE_ROWS, row("app.users", user(6), 200, 1)];
  const run = await compare(archive, rows, { maxRetainedBytes: 8 });
  assert.equal(run.report.window.overflow, true);
  assert.equal(run.report.complete, false);
  await conn.query("TRUNCATE raw.docs");
  const roomy = await compare(archive, rows, { maxRetainedBytes: 4096 });
  assert.equal(roomy.report.window.overflow, false);
  assert.equal(roomy.report.complete, true);
  assert.deepEqual(roomy.diffs, []);
});

test("a window-inserted key is never an extra when its namespace is streamed for a genuine extra", async () => {
  const archive = archiveOf(DUMP, [
    entry(200, 1, insertOp("app.users", user(6))),
  ]);
  const run = await compare(archive, [
    ...BASE_ROWS,
    row("app.users", user(6), 200, 1),
    row("app.users", user(9)),
  ]);
  assert.deepEqual(run.diffs, [
    {
      ns: "app.users",
      id: run.idOfKey(keyOf(user(9))),
      target: "raw",
      path: "",
      kind: "extra-in-target",
      window: "exact",
    },
  ]);
  assert.equal(run.report.extras, 1);
});

test("a raw-only namespace prints top-level names only; every name below is masked", async () => {
  const invite = (code: number) =>
    doc(
      objectId("_id", oid(80)),
      sub("referrals", int32("somchai_k1988", 1), int32("GOGO7XQ", code)),
    );
  const archive = archiveOf(
    [{ db: "app", collection: "invites", docs: [invite(2)] }],
    [entry(T0.t, T0.i, noopOp())],
  );
  const run = await compare(archive, [row("app.invites", invite(3))]);
  assert.deepEqual(
    run.diffs.map((d) => [d.path, d.kind]),
    [["referrals.<key:undeclared>", "value"]],
  );
  assert.ok(!JSON.stringify(run.diffs).includes("GOGO7XQ"));
});

test("a namespace dropped in the window is unresolved and the run incomplete", async () => {
  const archive = archiveOf(DUMP, [
    entry(200, 1, commandOp("app", doc(str("drop", "orders")))),
  ]);
  const rows = BASE_ROWS.filter((r) => r.doc !== ORDERS[0]);
  const run = await compare(archive, rows);
  assert.equal(run.report.window.unresolved_namespaces, 1);
  assert.equal(run.report.complete, false);
  assert.deepEqual(
    run.diffs.map((d) => [d.ns, d.kind, d.window]),
    [["app.orders", "missing-in-target", "unresolved"]],
  );
});

test("an exclude-ephemeral namespace is counted, not compared", async () => {
  const contractsDir = mkdtempSync(join(dir, "excluded-"));
  const hits = JSON.parse(
    readFileSync(join(CODE_CONTRACTS, "rate_limit_hits.json"), "utf8"),
  ) as { collection_disposition: string };
  hits.collection_disposition = "exclude-ephemeral";
  writeFileSync(
    join(contractsDir, "rate_limit_hits.json"),
    JSON.stringify(hits),
  );
  const archive = archiveOf(
    [
      {
        db: "app",
        collection: "rate_limit_hits",
        docs: [user(20), user(21)],
      },
      { db: "app", collection: "users", docs: USERS },
    ],
    [entry(T0.t, T0.i, insertOp("app.rate_limit_hits", user(22)))],
  );
  const run = await compare(
    archive,
    [
      ...USERS.map((d) => row("app.users", d)),
      row("app.rate_limit_hits", user(23)),
    ],
    { contractsDir },
  );
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.documents, 7);
  assert.equal(run.report.excluded, 2);
  assert.equal(run.report.checked, 5);
  assert.equal(run.report.complete, true);
  assert.deepEqual(
    run.report.namespaces.find((n) => n.ns === "app.rate_limit_hits"),
    {
      ns: "app.rate_limit_hits",
      model: "excluded",
      documents: 2,
      rows: 1,
      diffs: 0,
    },
  );
});

test("the typed path compares toMongo(rows) and masks undeclared names", async () => {
  const contractsDir = mkdtempSync(join(dir, "typed-"));
  copyFileSync(
    join(CODE_CONTRACTS, "usermycashbacks.json"),
    join(contractsDir, "usermycashbacks.json"),
  );
  const HANDLE = "canary_handle_typed";
  const cashback = (n: number) =>
    doc(objectId("_id", oid(30 + n)), int32("__v", 0), int32(HANDLE, 1));
  const docs = [cashback(1), cashback(2)];
  const truth = new Map(docs.map((d) => [keyHex(keyOf(d)), d]));
  const tables: string[] = [];
  const typed: TypedRowsReader = {
    async rows(ns, model, keys) {
      assert.equal(ns, "gogocash.usermycashbacks");
      tables.push(model.table);
      const out = new Map<string, PgRows>();
      for (const key of keys) {
        const raw = truth.get(keyHex(key));
        if (raw === undefined) continue;
        const rows = toPg(model, raw);
        if (raw === docs[1]) {
          // One cell changed: the extras column that holds the handle.
          const extras = rows.parent.cells._extra_ejson as string;
          const cells = {
            ...rows.parent.cells,
            _extra_ejson: extras.replace('"1"', '"2"'),
          };
          out.set(keyHex(key), { ...rows, parent: { ...rows.parent, cells } });
        } else {
          out.set(keyHex(key), rows);
        }
      }
      return out;
    },
  };
  const archive = archiveOf(
    [{ db: "gogocash", collection: "usermycashbacks", docs }],
    [entry(T0.t, T0.i, noopOp())],
  );
  const run = await compare(
    archive,
    docs.map((d) => row("gogocash.usermycashbacks", d)),
    { contractsDir, typed, database: "gogocash" },
  );
  assert.deepEqual(run.diffs, [
    {
      ns: "gogocash.usermycashbacks",
      id: run.idOfKey(keyOf(docs[1]!)),
      target: "typed",
      path: "<key:undeclared>",
      kind: "value",
      window: "exact",
    },
  ]);
  assert.equal(run.report.typed, "checked");
  assert.deepEqual(tables, ["usermycashbacks"]);
  assert.equal(run.report.namespaces[0]!.model, "contract");
  assert.ok(!JSON.stringify(run).includes(HANDLE));
});

test("a typed row the reader lacks is missing-in-target on the typed side", async () => {
  const contractsDir = mkdtempSync(join(dir, "typed-missing-"));
  copyFileSync(
    join(CODE_CONTRACTS, "usermycashbacks.json"),
    join(contractsDir, "usermycashbacks.json"),
  );
  const d = doc(objectId("_id", oid(50)), int32("__v", 0));
  const archive = archiveOf(
    [{ db: "gogocash", collection: "usermycashbacks", docs: [d] }],
    [entry(T0.t, T0.i, noopOp())],
  );
  const run = await compare(archive, [row("gogocash.usermycashbacks", d)], {
    contractsDir,
    database: "gogocash",
    typed: { rows: async () => new Map() },
  });
  assert.deepEqual(
    run.diffs.map((x) => [x.target, x.kind, x.path]),
    [["typed", "missing-in-target", ""]],
  );
});

test("HMAC ids are per run: two runs give different ids", async () => {
  const rows = BASE_ROWS.map((r) =>
    r.doc === USERS[2] ? row("app.users", user(3, 9)) : r,
  );
  const first = await compare(CLEAN, rows);
  await conn.query("TRUNCATE raw.docs");
  const second = await compare(CLEAN, rows);
  assert.match(first.diffs[0]!.id!, HMAC_ID);
  assert.match(second.diffs[0]!.id!, HMAC_ID);
  assert.notEqual(first.diffs[0]!.id, second.diffs[0]!.id);
  assert.notEqual(
    first.idOfKey(keyOf(user(3))),
    second.idOfKey(keyOf(user(3))),
  );
});

test("diffs past the cap are dropped while diff_count stays the total", async () => {
  const rows = BASE_ROWS.filter((r) => r.ns !== "app.orders");
  const run = await compare(CLEAN, rows, { diffCap: 1 });
  assert.equal(run.report.diff_count, 3);
  assert.equal(run.report.diffs_truncated, true);
  assert.equal(run.diffs.length, 1);
  assert.equal(COMPARE_DIFF_CAP, 10_000);
});

test("a malformed raw.docs row is a whole-document malformed diff with the truth's id", async () => {
  // The bytes of user(2) with its declared length cut short.
  const cut = USERS[1]!.slice(0, USERS[1]!.length - 1);
  new DataView(cut.buffer).setInt32(0, cut.length + 1, true);
  const run = await compare(CLEAN, [
    ...BASE_ROWS.filter((r) => r.doc !== USERS[1]),
    { ns: "app.users", doc: cut, key: keyOf(USERS[1]!), clusterTime: clusterTimeOf(150, 1) },
  ]);
  assert.deepEqual(run.diffs, [
    {
      ns: "app.users",
      id: run.idOfKey(keyOf(USERS[1]!)),
      target: "raw",
      path: "",
      kind: "malformed",
      window: "exact",
    },
  ]);
  assert.equal(run.report.complete, true);
});

test("a malformed truth document is a malformed diff with no id", async () => {
  const malformed = doc(objectId("_id", oid(60)), bool("flag", 2));
  const archive = archiveOf(
    [{ db: "app", collection: "users", docs: [...USERS, malformed] }],
    [entry(T0.t, T0.i, noopOp())],
  );
  const run = await compare(
    archive,
    USERS.map((d) => row("app.users", d)),
  );
  assert.deepEqual(run.diffs, [
    {
      ns: "app.users",
      id: null,
      target: "raw",
      path: "",
      kind: "malformed",
      window: "exact",
    },
  ]);
  assert.equal(run.report.documents, 6);
  assert.equal(run.report.checked, 5);
  assert.equal(run.report.complete, false);
});

test("the truth is dispose(ns, raw), and the report says a disposition was applied", async () => {
  const disposed = (n: number) => doc(objectId("_id", oid(n)), int32("v", 0));
  const dispose = (ns: string, raw: Uint8Array) => {
    if (ns !== "app.users") return raw;
    const n =
      USERS.findIndex(
        (u) => Buffer.compare(Buffer.from(u), Buffer.from(raw)) === 0,
      ) + 1;
    assert.ok(n > 0);
    return disposed(n);
  };
  const rows = [
    ...[1, 2, 3, 4, 5].map((n) => row("app.users", disposed(n))),
    ...ORDERS.map((d) => row("app.orders", d)),
  ];
  const run = await compare(CLEAN, rows, { dispose });
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.disposition, "applied");
});

test("v1-equal rows whose bytes differ are counted, not reported as diffs", async () => {
  const nan = (bits: bigint) => doc(int32("_id", 70), doubleBits("x", bits));
  const archive = archiveOf(
    [{ db: "app", collection: "nan", docs: [nan(0x7ff8000000000001n)] }],
    [entry(T0.t, T0.i, noopOp())],
  );
  const run = await compare(archive, [
    row("app.nan", nan(0x7ff8000000000002n)),
  ]);
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.equal, 1);
  assert.equal(run.report.raw_bytes_differ, 1);
});

test("only the compared database is compared: another database's documents, writes and drops are skipped", async () => {
  const archive = archiveOf(
    [
      ...DUMP,
      { db: "shop", collection: "users", docs: [user(40), user(41)] },
    ],
    [
      entry(199, 1, insertOp("shop.users", user(42))),
      applyOpsEntry(199, 2, [deleteOp("shop.users", keyOf(user(40)))]),
      entry(199, 3, commandOp("shop", doc(str("drop", "users")))),
      entry(199, 4, commandOp("shop", doc(str("renameCollection", "shop.a"), str("to", "shop.b")))),
      entry(T0.t, T0.i, commandOp("crm", doc(int32("dropDatabase", 1)))),
    ],
  );
  const run = await compare(archive, BASE_ROWS);
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.database, "app");
  assert.equal(run.report.documents, 8);
  assert.equal(run.report.checked, 8);
  assert.equal(run.report.other_database_documents, 2);
  assert.equal(run.report.window.touched, 0);
  assert.equal(run.report.window.unresolved_namespaces, 0);
  assert.deepEqual(
    run.report.namespaces.map((n) => n.ns),
    ["app.orders", "app.users"],
  );
  assert.equal(run.report.complete, true);

  // The same archive scoped to the other database misses its documents.
  await conn.query("TRUNCATE raw.docs");
  const shop = await compare(archive, BASE_ROWS, { database: "shop" });
  assert.equal(shop.report.complete, false);
  assert.equal(shop.report.other_database_documents, 8);
});

test("a raw.docs row of another database is extra-in-target: the bridge mirrors one database", async () => {
  const run = await compare(CLEAN, [...BASE_ROWS, row("shop.users", user(40))]);
  assert.deepEqual(run.diffs, [
    {
      ns: "shop.users",
      id: run.idOfKey(keyOf(user(40))),
      target: "raw",
      path: "",
      kind: "extra-in-target",
      window: "exact",
    },
  ]);
});

test("a database that is not a user database name is refused before any read", async () => {
  for (const database of ["", "admin", "config", "local", "a.b", "a b", "a$b", "x".repeat(64)]) {
    await assert.rejects(
      compare(CLEAN, [], { database }),
      (error: unknown) =>
        error instanceof Error &&
        error.name === "CompareInputError" &&
        error.message === "database-invalid",
      JSON.stringify(database),
    );
  }
});
