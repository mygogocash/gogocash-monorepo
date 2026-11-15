// node --test timed-copy.test.mjs (no database). The database side is proved
// by a run against a local throwaway Postgres; see README.md.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { generate } from "./generate.mjs";
import {
  BUDGET_MS,
  assertTarget,
  compareIndexes,
  compareTables,
  indexKeys,
  indexShape,
  jsonbText,
  parseCollections,
  planCollection,
  readInputs,
  rowHash,
  rowLines,
  verdict,
} from "./model.mjs";

const FIXTURE = [
  "## S0.10 and S0.11 Production facts and switches (#6348)",
  "### Every collection",
  "| Collection | Documents | Avg bytes | Indexes |",
  "| --- | --: | --: | --- |",
  "| `empty_one` | 0 | - | `_id_`, `code_1` U |",
  "| `tracking_taps` | 2,673 | 400 | `_id_`, `user_id_1_offer_id_1_created_at_-1`, `token_1` UP, `custom_name_v1` U |",
  "</details>",
  "| `after_the_table` | 9 | 9 | `_id_` |",
].join("\n");

test("parseCollections reads the S0.10 table: names, counts, sizes, index names and flags", () => {
  assert.deepEqual(parseCollections(FIXTURE), [
    {
      name: "empty_one",
      docs: 0,
      avgBytes: null,
      indexes: [
        { name: "_id_", flags: "" },
        { name: "code_1", flags: "U" },
      ],
    },
    {
      name: "tracking_taps",
      docs: 2673,
      avgBytes: 400,
      indexes: [
        { name: "_id_", flags: "" },
        { name: "user_id_1_offer_id_1_created_at_-1", flags: "" },
        { name: "token_1", flags: "UP" },
        { name: "custom_name_v1", flags: "U" },
      ],
    },
  ]);
});

test("the real inputs are S0.10 as recorded: 193 collections, 1,669,597 documents, 653 indexes", () => {
  const inputs = readInputs();
  assert.equal(inputs.length, 193);
  assert.equal(
    inputs.reduce((sum, c) => sum + c.docs, 0),
    1_669_597,
  );
  assert.equal(
    inputs.reduce((sum, c) => sum + c.indexes.length, 0),
    653,
  );
  const umc = inputs.find((c) => c.name === "usermycashbacks");
  assert.deepEqual([umc.docs, umc.avgBytes], [1_410_613, 1012]);
});

test("indexKeys reads MongoDB's generated index names and refuses custom ones", () => {
  assert.deepEqual(indexKeys("user_id_1_withdraw_mode_1_status_1"), [
    { field: "user_id", desc: false },
    { field: "withdraw_mode", desc: false },
    { field: "status", desc: false },
  ]);
  assert.deepEqual(indexKeys("createdAt_-1"), [
    { field: "createdAt", desc: true },
  ]);
  assert.deepEqual(indexKeys("metadata.subject_ids_1_occurred_at_-1"), [
    { field: "metadata.subject_ids", desc: false },
    { field: "occurred_at", desc: true },
  ]);
  assert.deepEqual(indexKeys("aff_sub1_1_conversion_status_1"), [
    { field: "aff_sub1", desc: false },
    { field: "conversion_status", desc: false },
  ]);
  assert.deepEqual(indexKeys("shopName_text"), [
    { field: "shopName", text: true },
  ]);
  assert.equal(indexKeys("uniq_withdraw_tx_hash_ci"), null);
  assert.equal(indexKeys("conversion_order_number_keys_v1"), null);
});

test("jsonbText writes Postgres's jsonb text: keys by length then bytes, ', ' and ': '", () => {
  assert.equal(
    jsonbText({ bb: 1, a: "x", ab: true, c: null, n: { z: [1, "y"], y: false } }),
    '{"a": "x", "c": null, "n": {"y": false, "z": [1, "y"]}, "ab": true, "bb": 1}',
  );
});

test("rowHash is the first 8 bytes of the line's md5 as a signed 64-bit integer", () => {
  // md5('abc') = 900150983cd24fb0...
  assert.equal(rowHash("abc"), -8070080442485551184n);
});

test("every index of every collection becomes one Postgres index: 653 in all", () => {
  const plans = readInputs().map((c, i) => planCollection(c, i));
  assert.equal(
    plans.reduce((sum, p) => sum + p.indexSql.length, 0),
    653,
  );
  const unique = plans.flatMap((p) => p.indexSql).filter((s) => /^CREATE UNIQUE INDEX/.test(s));
  const declared = readInputs().flatMap((c) => c.indexes).filter((x) => x.flags.includes("U"));
  // Every `_id_` becomes a unique key too.
  assert.equal(unique.length, declared.length + 193);
});

test("typed tables: usermycashbacks, conversions and withdraws have columns; the rest are one jsonb document", () => {
  const inputs = readInputs();
  const plan = (name) => planCollection(inputs.find((c) => c.name === name), 0);
  for (const name of ["usermycashbacks", "conversions", "withdraws"]) {
    const columns = plan(name).columns.map((c) => c.name);
    assert.ok(columns.length > 5, name);
    assert.equal(columns[0], "id");
    assert.equal(columns.at(-1), "rest");
  }
  assert.deepEqual(
    plan("points").columns.map((c) => [c.name, c.type]),
    [
      ["id", "text"],
      ["doc", "jsonb"],
    ],
  );
  const withdraws = plan("withdraws").indexSql.join("\n");
  assert.match(withdraws, /UNIQUE INDEX .*\(lower\("tx_hash"\)\) WHERE "tx_hash" > ''/);
  assert.match(withdraws, /WHERE "withdraw_mode" = 'manual' AND "status" = 'pending'/);
  assert.match(plan("conversions").indexSql.join("\n"), /USING gin \("order_number_keys"\)/);
  assert.match(plan("involve_shops").indexSql.join("\n"), /USING gin \(to_tsvector\('simple', \(doc ->> 'shopName'\)\)\)/);
});

const small = () => parseCollections(FIXTURE)[1];

test("rows: deterministic per seed, the average size, and only characters that need no escaping", () => {
  const plan = planCollection(small(), 7);
  const a = [...rowLines(plan, 1)];
  const b = [...rowLines(plan, 1)];
  const c = [...rowLines(plan, 2)];
  assert.equal(a.length, 2673);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  for (const line of a) {
    assert.equal(Buffer.byteLength(line), 400);
    assert.match(line, /^[\x20-\x7e\t]+$/);
    assert.doesNotMatch(line, /\\/);
    assert.equal(line.split("\t").length, plan.columns.length);
  }
});

test("rows: the fields of unique indexes, and the ids, never repeat", () => {
  const plan = planCollection(small(), 7);
  const docs = [...rowLines(plan, 1)].map((line) => line.split("\t"));
  assert.equal(new Set(docs.map(([id]) => id)).size, docs.length);
  const tokens = docs.map(([, doc]) => JSON.parse(doc).token);
  assert.equal(new Set(tokens).size, docs.length);
  const custom = docs.map(([, doc]) => JSON.parse(doc).custom_name_v1);
  assert.equal(new Set(custom).size, docs.length);
});

test("generate writes COPY files and a manifest with a count, bytes and a checksum per collection", () => {
  const out = mkdtempSync(path.join(os.tmpdir(), "timed-copy-test-"));
  try {
    const inputs = parseCollections(FIXTURE);
    const manifest = generate({ inputs, outDir: out, seed: 1, chunkRows: 1000 });
    assert.equal(manifest.collections.length, 2);
    const taps = manifest.collections.find((c) => c.name === "tracking_taps");
    assert.equal(taps.rows, 2673);
    assert.equal(taps.files.length, 3);
    assert.equal(taps.bytes, 2673 * 400);
    const lines = taps.files.flatMap((f) =>
      readFileSync(path.join(out, f), "utf8").split("\n").filter(Boolean),
    );
    assert.equal(lines.length, 2673);
    const sum = lines.reduce((s, line) => s + rowHash(line), 0n);
    assert.equal(taps.checksum, sum.toString());
    const empty = manifest.collections.find((c) => c.name === "empty_one");
    assert.deepEqual([empty.rows, empty.checksum, empty.files], [0, "0", []]);
    const again = generate({ inputs, outDir: out, seed: 1, chunkRows: 1000 });
    assert.equal(again.collections[1].checksum, taps.checksum);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("assertTarget: localhost and the throwaway direct endpoint only, and no refusal quotes the URL", () => {
  assert.equal(assertTarget("postgres://spike@localhost:5544/postgres"), "local");
  assert.equal(assertTarget("postgres://spike@127.0.0.1:5544/postgres"), "local");
  const neon = (host, extra = "") =>
    `postgresql://role:pw-123@${host}/neondb?sslmode=require${extra}`;
  assert.equal(
    assertTarget(neon("ep-broad-frost-a1bjfgbw.ap-southeast-1.aws.neon.tech")),
    "neon-throwaway-direct",
  );
  const refused = [
    neon("ep-broad-frost-a1bjfgbw-pooler.ap-southeast-1.aws.neon.tech"),
    neon("ep-other-thing-a1b2c3d4.ap-southeast-1.aws.neon.tech"),
    neon("ep-broad-frost-a1bjfgbw.ap-southeast-1.aws.neon.tech", "&options=endpoint%3Dep-other-thing-a1b2c3d4"),
    neon("ep-broad-frost-a1bjfgbw.ap-southeast-1.aws.neon.tech", "&project=quiet-wind-76450848"),
    "postgres://u:pw-123@db.example.com:5432/x",
    "not a url pw-123",
    // pg-connection-string lets a `host` parameter replace the URL's host.
    "postgres://u:pw-123@localhost/neondb?host=ep-other-thing-a1b2c3d4.ap-southeast-1.aws.neon.tech",
    neon("ep-broad-frost-a1bjfgbw.ap-southeast-1.aws.neon.tech", "&host=ep-other-thing-a1b2c3d4.ap-southeast-1.aws.neon.tech"),
    "postgres://u:pw-123@localhost/postgres?hostaddr=10.0.0.1",
    "postgres://u:pw-123@localhost/postgres?HOST=db.example.com",
  ];
  for (const url of refused) {
    assert.throws(
      () => assertTarget(url),
      (error) => error.name === "Refused" && !error.message.includes("pw-123") && !error.message.includes("neon.tech"),
    );
  }
});

test("compareTables: a table matches only when both its row count and its checksum match", () => {
  const want = [
    { name: "a", rows: 2, checksum: "10" },
    { name: "b", rows: 3, checksum: "20" },
  ];
  const same = compareTables(want, [
    { table: "a", rows: 2, checksum: "10" },
    { table: "b", rows: 3, checksum: "20" },
  ]);
  assert.deepEqual([same.matched, same.ok], [2, true]);
  const badChecksum = compareTables(want, [
    { table: "a", rows: 2, checksum: "11" },
    { table: "b", rows: 3, checksum: "20" },
  ]);
  assert.deepEqual([badChecksum.matched, badChecksum.ok, badChecksum.tables[0].match], [1, false, false]);
  const badCount = compareTables(want, [
    { table: "a", rows: 1, checksum: "10" },
    { table: "b", rows: 3, checksum: "20" },
  ]);
  assert.deepEqual([badCount.matched, badCount.ok], [1, false]);
  const missing = compareTables(want, [{ table: "a", rows: 2, checksum: "10" }]);
  assert.equal(missing.ok, false);
});

test("indexShape and compareIndexes: every planned index by name, table, uniqueness, partial filter and method", () => {
  const plan = planCollection(readInputs().find((c) => c.name === "withdraws"), 192);
  const planned = plan.indexSql.map((sql) => indexShape(sql, plan.name));
  assert.equal(planned.length, 13);
  assert.deepEqual(planned[0], { name: "t192_0", table: "withdraws", unique: true, partial: false, method: "btree" });
  assert.equal(planned.filter((p) => p.unique).length, 7);
  assert.equal(planned.filter((p) => p.partial).length, 6);
  const conversions = planCollection(readInputs().find((c) => c.name === "conversions"), 0);
  assert.equal(indexShape(conversions.indexSql.at(-1), "conversions").method, "gin");

  assert.equal(compareIndexes(planned, planned.map((p) => ({ ...p }))).ok, true);
  const flip = (k, f) => planned.map((p, i) => (i === k ? { ...p, ...f } : { ...p }));
  for (const found of [
    planned.slice(1),
    flip(1, { unique: !planned[1].unique }),
    flip(2, { partial: !planned[2].partial }),
    flip(3, { method: "hash" }),
    flip(4, { table: "conversions" }),
    [...planned, { name: "extra", table: "withdraws", unique: false, partial: false, method: "btree" }],
  ]) {
    assert.equal(compareIndexes(planned, found).ok, false);
  }
});

test("verdict: load plus index build plus check, inside the budget up to and including it", () => {
  assert.equal(BUDGET_MS, 600_000);
  const times = { load_ms: 100, index_ms: 200 };
  assert.deepEqual(verdict(times, 300, 600), {
    load_ms: 100,
    index_ms: 200,
    check_ms: 300,
    total_ms: 600,
    budget_ms: 600,
    result: "inside the budget",
  });
  assert.equal(verdict(times, 300, 599).result, "over the budget");
  assert.equal(verdict({ load_ms: 300_000, index_ms: 300_000 }, 1).result, "over the budget");
  assert.equal(verdict({ load_ms: 63_844, index_ms: 26_098 }, 5_796).total_ms, 95_738);
});
