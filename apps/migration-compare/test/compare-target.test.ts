import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { keyHex } from "../src/compare/key.ts";
import { sqlTargetReader } from "../src/compare/target.ts";
import type { SqlParam, SqlQueryable } from "../src/sql/session.ts";
import {
  clusterTimeOf,
  doc,
  int32,
  keyOf,
  seedRawDocs,
  str,
} from "./support/archives.ts";
import { applySyncSchema, pgliteConnection } from "./support/pglite.ts";

type Connection = Awaited<ReturnType<typeof pgliteConnection>>;

let conn: Connection;

const NS = "app.items";
const item = (n: number) => doc(int32("_id", n), str("label", `item-${n}`));

/** A SqlQueryable that records every statement's text before running it. */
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

before(async () => {
  conn = await pgliteConnection();
  await applySyncSchema(conn);
  const rows = [];
  for (let n = 1; n <= 1201; n += 1) {
    rows.push({ ns: NS, doc: item(n), clusterTime: clusterTimeOf(100, n) });
  }
  rows.push({
    ns: "app.other",
    doc: item(1),
    clusterTime: clusterTimeOf(90, 1),
  });
  await seedRawDocs(conn, rows);
});

after(async () => {
  await conn.end();
});

test("rawDocs reads 1201 keys in exactly 3 batches of at most 500", async () => {
  const sql = recording(conn);
  const reader = sqlTargetReader(sql, { batchSize: 500 });
  const keys = Array.from({ length: 1201 }, (_, k) => keyOf(item(k + 1)));
  const found = await reader.rawDocs(NS, keys);
  const reads = sql.texts.filter((text) =>
    text.startsWith("SELECT id, doc FROM raw.docs"),
  );
  assert.equal(reads.length, 3);
  assert.equal(sql.texts.length, 3);
  assert.equal(found.size, 1201);
  const doc7 = found.get(keyHex(keyOf(item(7))));
  assert.ok(doc7 instanceof Uint8Array);
  assert.equal(Buffer.compare(Buffer.from(doc7), Buffer.from(item(7))), 0);
});

test("rawDocs leaves out keys with no row and queries nothing for no keys", async () => {
  const sql = recording(conn);
  const reader = sqlTargetReader(sql, { batchSize: 500 });
  const found = await reader.rawDocs(NS, [keyOf(item(2)), keyOf(item(5000))]);
  assert.deepEqual([...found.keys()], [keyHex(keyOf(item(2)))]);
  assert.equal((await reader.rawDocs(NS, [])).size, 0);
  assert.equal(sql.texts.length, 1);
});

test("rawKeys pages through one namespace in bytea order, completely", async () => {
  const sql = recording(conn);
  const reader = sqlTargetReader(sql, { batchSize: 500 });
  const keys: Uint8Array[] = [];
  for await (const key of reader.rawKeys(NS)) keys.push(key);
  assert.equal(keys.length, 1201);
  const sorted = [...keys].sort((a, b) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b)),
  );
  assert.deepEqual(keys.map(keyHex), sorted.map(keyHex));
  assert.equal(new Set(keys.map(keyHex)).size, 1201);
  const pages = sql.texts.filter((text) =>
    text.startsWith("SELECT id FROM raw.docs"),
  );
  assert.equal(pages.length, 3);
});

test("rawKeys yields nothing for a namespace with no rows", async () => {
  const reader = sqlTargetReader(conn);
  const keys: Uint8Array[] = [];
  for await (const key of reader.rawKeys("app.none")) keys.push(key);
  assert.deepEqual(keys, []);
});

test("rawCounts and rowsAfter return bigint counts", async () => {
  const reader = sqlTargetReader(conn);
  const counts = await reader.rawCounts();
  assert.deepEqual(
    new Map([...counts].sort(([a], [b]) => (a < b ? -1 : 1))),
    new Map([
      ["app.items", 1201n],
      ["app.other", 1n],
    ]),
  );
  assert.equal(await reader.rowsAfter(clusterTimeOf(100, 1200)), 1n);
  assert.equal(await reader.rowsAfter(clusterTimeOf(100, 0)), 1201n);
  assert.equal(await reader.rowsAfter(clusterTimeOf(200, 0)), 0n);
});

test("refuses a batch size that is not a positive integer", () => {
  assert.throws(() => sqlTargetReader(conn, { batchSize: 0 }), RangeError);
  assert.throws(() => sqlTargetReader(conn, { batchSize: 1.5 }), RangeError);
});
