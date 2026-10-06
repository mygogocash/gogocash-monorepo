// The index half of scan 8 (#3029, plan §3): the archive's live indexes,
// from its namespace metadata, joined with the code indexes by name and by
// definition. Every row is value-free: index names, normalised paths, option
// names and counts; a live partial filter is reported only as $type and
// $exists terms, never as a literal.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { parseNamespaceMetadata } from "../../../packages/data-model/src/archive/index.ts";
import { doc, objectId } from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

import { SCANS, censusFromArchive, main } from "../census.mjs";
import { createCensus } from "../lib/engine.mjs";
import {
  IndexReconcileError,
  createIndexScan,
  reconcileIndexes,
} from "../lib/index-reconcile.mjs";
import { renderReport } from "../lib/reporter.mjs";
import {
  CANARIES,
  FIXTURE_DB,
  INDEX_CANARIES,
  fixtureArchive,
  fixtureNamespaces,
} from "./fixtures/synthetic-archive-writer.mjs";

async function* once(bytes) {
  yield bytes;
}

const ID_INDEX = { v: 2, key: { _id: 1 }, name: "_id_" };

/**
 * Index specs as the archive reader returns them: canonical EJSON, so every
 * integer comes back as an Int32 unless the spec spells another wrapper.
 */
function live(...indexes) {
  const text = JSON.stringify({ options: {}, indexes: [ID_INDEX, ...indexes] }, (_key, v) =>
    typeof v === "number" && Number.isInteger(v) ? { $numberInt: String(v) } : v,
  );
  return parseNamespaceMetadata(text).indexes;
}

/** A code-contract index; `source` and `autoIndex_effective` as the generator writes them. */
const code = (name, key, options = {}) => ({
  name,
  key,
  unique: false,
  sparse: false,
  ...options,
  source: "code",
  autoIndex_effective: true,
});

const UNIQ_A = code("uniq_a", [["a", 1]], {
  unique: true,
  partialFilterExpression: { a: { $type: "string", $gt: "" } },
});
const TTL_B = code("ttl_b", [["b", 1]], { expireAfterSeconds: 3600 });

test("a live index identical to its code index is a match; numbers compare by value, filter key order does not count", () => {
  const out = reconcileIndexes(
    live(
      {
        v: 2,
        key: { a: { $numberDouble: "1.0" } },
        name: "uniq_a",
        unique: true,
        partialFilterExpression: { a: { $gt: "", $type: "string" } },
      },
      { v: 2, key: { b: 1 }, name: "ttl_b", expireAfterSeconds: { $numberLong: "3600" } },
    ),
    [UNIQ_A, TTL_B],
  );
  assert.deepEqual(out.indexes, [
    { code_index: "ttl_b", status: "match" },
    { code_index: "uniq_a", status: "match" },
  ]);
  assert.equal(out.live_indexes, 2);
  assert.equal(out.code_indexes, 2);
  // uniq_a is partial, so Mongo enforces it on the filtered documents only.
  assert.deepEqual(out.enforced, [{ path: ["b"], constraint: "ttl" }]);
});

test("a $type operand compares by its type names: codes and names alike, in any order", () => {
  const out = reconcileIndexes(
    live(
      { v: 2, key: { a: 1 }, name: "a_typed", partialFilterExpression: { a: { $type: 2 } } },
      { v: 2, key: { b: 1 }, name: "b_typed", partialFilterExpression: { b: { $type: [10, "string"] } } },
    ),
    [
      code("a_typed", [["a", 1]], { partialFilterExpression: { a: { $type: "string" } } }),
      code("b_typed", [["b", 1]], { partialFilterExpression: { b: { $type: ["string", "null"] } } }),
    ],
  );
  assert.deepEqual(out.indexes, [
    { code_index: "a_typed", status: "match" },
    { code_index: "b_typed", status: "match" },
  ]);
});

test("the same definition under another name is a name mismatch, reported by the code name", () => {
  const out = reconcileIndexes(
    live({
      v: 2,
      key: { a: 1 },
      name: "a_renamed",
      unique: true,
      partialFilterExpression: { a: { $type: "string", $gt: "" } },
    }),
    [UNIQ_A],
  );
  assert.deepEqual(out.indexes, [{ code_index: "uniq_a", status: "name-mismatch", differences: ["name"] }]);
});

test("a live index claimed by its name is no twin for another code index with its definition", () => {
  const out = reconcileIndexes(live({ v: 2, key: { a: 1 }, name: "a_1" }), [
    code("a_1", [["a", 1]]),
    code("a_asc", [["a", 1]]),
  ]);
  assert.deepEqual(out.indexes, [
    { code_index: "a_1", status: "match" },
    { code_index: "a_asc", status: "code-only" },
  ]);
});

test("a definition mismatch names the index and the differing options only, never a filter literal", () => {
  const compound = code("a_1_b_-1", [
    ["a", 1],
    ["b", -1],
  ]);
  const out = reconcileIndexes(
    live(
      {
        v: 2,
        key: { a: 1 },
        name: "uniq_a",
        unique: true,
        sparse: true,
        partialFilterExpression: { a: { $type: "string", $gt: "canary-filter-literal" } },
        collation: { locale: "en", strength: 2 },
      },
      // Key order is part of the definition.
      { v: 2, key: { b: -1, a: 1 }, name: "a_1_b_-1" },
      { v: 2, key: { b: 1 }, name: "ttl_b", expireAfterSeconds: 60 },
    ),
    [UNIQ_A, compound, TTL_B],
  );
  assert.deepEqual(out.indexes, [
    { code_index: "a_1_b_-1", status: "definition-mismatch", differences: ["key"] },
    { code_index: "ttl_b", status: "definition-mismatch", differences: ["expireAfterSeconds"] },
    {
      code_index: "uniq_a",
      status: "definition-mismatch",
      differences: ["sparse", "partialFilterExpression", "collation"],
    },
  ]);
  const text = JSON.stringify(out);
  assert.ok(!text.includes("canary"), "a mismatch row echoed a filter literal");
  assert.ok(!text.includes("\"en\""), "a mismatch row echoed a collation locale");
  // A mismatched live TTL still exists: Mongo enforces it on its path. The
  // live uniq_a is partial, so it guards the filtered documents only.
  assert.deepEqual(out.enforced, [{ path: ["b"], constraint: "ttl" }]);
});

test("unique is part of the definition: a non-unique live index is neither a match nor a twin of a code unique", () => {
  const out = reconcileIndexes(
    live(
      // A code unique's name, not unique live.
      { v: 2, key: { c: 1 }, name: "uniq_c" },
      // A code unique's key, not unique live, under another name.
      { v: 2, key: { d: 1 }, name: "d_1" },
      // A non-unique code index's name, unique live.
      { v: 2, key: { e: 1 }, name: "e_1", unique: true },
    ),
    [
      code("uniq_c", [["c", 1]], { unique: true }),
      code("uniq_d", [["d", 1]], { unique: true }),
      code("e_1", [["e", 1]]),
    ],
  );
  assert.deepEqual(out.indexes, [
    {
      live_index: { segments: ["d_1"] },
      status: "live-only",
      fields: [{ path: ["d"], direction: "ascending" }],
      options: [],
    },
    { code_index: "e_1", status: "definition-mismatch", differences: ["unique"] },
    { code_index: "uniq_c", status: "definition-mismatch", differences: ["unique"] },
    { code_index: "uniq_d", status: "code-only" },
  ]);
  assert.deepEqual(out.enforced, [{ path: ["e"], constraint: "unique" }]);
});

test("enforced lists the paths a live index guards whole: single-field and not partial", () => {
  const out = reconcileIndexes(
    live(
      { v: 2, key: { a: 1, b: 1 }, name: "a_1_b_1", unique: true },
      { v: 2, key: { c: 1 }, name: "c_1", unique: true, partialFilterExpression: { c: { $type: "string" } } },
      { v: 2, key: { d: 1 }, name: "d_1", expireAfterSeconds: 60, partialFilterExpression: { kind: { $exists: true } } },
      { v: 2, key: { e: -1 }, name: "e_-1", unique: true, sparse: true, hidden: true },
      { v: 2, key: { f: 1 }, name: "f_1", unique: true, collation: { locale: "en", strength: 2 } },
      { v: 2, key: { g: 1, h: 1 }, name: "g_1_h_1", expireAfterSeconds: 0 },
      { v: 2, key: { i: 1 }, name: "i_1", expireAfterSeconds: 0 },
    ),
    [],
  );
  // A compound unique guards the combination, not its first field; a partial
  // one guards the filtered documents only. Sparse, hidden and a collation do
  // not narrow which values Mongo refuses to duplicate.
  assert.deepEqual(out.enforced, [
    { path: ["e"], constraint: "unique" },
    { path: ["f"], constraint: "unique" },
    { path: ["i"], constraint: "ttl" },
  ]);
});

test("a code index absent live is code-only, and _id_ is never reconciled", () => {
  const out = reconcileIndexes(live(), [UNIQ_A]);
  assert.deepEqual(out.indexes, [{ code_index: "uniq_a", status: "code-only" }]);
  assert.equal(out.live_indexes, 0);
  assert.deepEqual(out.enforced, []);
});

test("a collation is compared on the fields code sets, simple is no collation, and a text index on its fields", () => {
  const ci = code("tx_ci", [["tx", 1]], { unique: true, collation: { locale: "en", strength: 2 } });
  const simple = code("s_1", [["s", 1]], { collation: { locale: "simple" } });
  const plain = code("p_1", [["p", 1]]);
  const text = code("shopName_text", [["shopName", "text"]]);
  const out = reconcileIndexes(
    live(
      {
        v: 2,
        key: { tx: 1 },
        name: "tx_ci",
        unique: true,
        // The server reports every ICU default beside the fields code sets.
        collation: {
          locale: "en",
          caseLevel: false,
          caseFirst: "off",
          strength: 2,
          numericOrdering: false,
          alternate: "non-ignorable",
          maxVariable: "punct",
          normalization: false,
          backwards: false,
          version: "57.1",
        },
      },
      { v: 2, key: { s: 1 }, name: "s_1" },
      { v: 2, key: { p: 1 }, name: "p_1", collation: { locale: "en", strength: 3 } },
      {
        v: 2,
        key: { _fts: "text", _ftsx: 1 },
        name: "shopName_text",
        weights: { shopName: 1 },
        default_language: "english",
        language_override: "language",
        textIndexVersion: 3,
      },
    ),
    [ci, simple, plain, text],
  );
  assert.deepEqual(out.indexes, [
    { code_index: "p_1", status: "definition-mismatch", differences: ["collation"] },
    { code_index: "s_1", status: "match" },
    { code_index: "shopName_text", status: "match" },
    { code_index: "tx_ci", status: "match" },
  ]);
});

test("a live-only index is reported with its key, its options and its $type and $exists terms", () => {
  const out = reconcileIndexes(
    live(
      { v: 2, key: { email: 1 }, name: "email_1", unique: true, sparse: true },
      {
        v: 2,
        key: { user_id: 1, createdAt: -1 },
        name: "user_id_1_createdAt_-1",
        partialFilterExpression: { user_id: { $exists: true, $type: [2, "objectId"] } },
      },
      { v: 2, key: { expiresAt: 1 }, name: "expiresAt_1", expireAfterSeconds: 0 },
      { v: 2, key: { amount: 1 }, name: "amount_1", hidden: true, partialFilterExpression: { amount: { $type: "number" } } },
    ),
    [],
  );
  assert.deepEqual(out.indexes, [
    {
      live_index: { segments: ["amount_1"] },
      status: "live-only",
      fields: [{ path: ["amount"], direction: "ascending" }],
      options: ["hidden", "partial"],
      filter: [{ path: ["amount"], types: ["number"] }],
    },
    {
      live_index: { segments: ["email_1"] },
      status: "live-only",
      fields: [{ path: ["email"], direction: "ascending" }],
      options: ["sparse", "unique"],
    },
    {
      live_index: { segments: ["expiresAt_1"] },
      status: "live-only",
      fields: [{ path: ["expiresAt"], direction: "ascending" }],
      options: ["ttl"],
      expire_after_seconds: 0,
    },
    {
      live_index: { segments: ["user_id_1_createdAt_-1"] },
      status: "live-only",
      fields: [
        { path: ["user_id"], direction: "ascending" },
        { path: ["createdAt"], direction: "descending" },
      ],
      options: ["partial"],
      filter: [
        { path: ["user_id"], exists: "yes" },
        { path: ["user_id"], types: ["string", "objectId"] },
      ],
    },
  ]);
  assert.deepEqual(out.enforced, [
    { path: ["email"], constraint: "unique" },
    { path: ["expiresAt"], constraint: "ttl" },
  ]);
});

test("a live-only index the contract cannot hold value-free is withheld, and says why", () => {
  const out = reconcileIndexes(
    live(
      { v: 2, key: { nickname: 1 }, name: "nickname_1", partialFilterExpression: { nickname: { $gt: "canary-live-only" } } },
      { v: 2, key: { status: 1 }, name: "status_eq", partialFilterExpression: { status: "canary-equality" } },
      {
        v: 2,
        key: { kind: 1 },
        name: "kind_and",
        partialFilterExpression: { $and: [{ kind: { $type: "string" } }] },
      },
      { v: 2, key: { tx: 1 }, name: "tx_1", unique: true, collation: { locale: "th", strength: 1 } },
      { v: 2, key: { a: 1 }, name: "cafe0000cafe0000cafe0000" },
      { v: 2, key: { "refs.6510aaaabbbbccccddddeeee": 1 }, name: "refs_key" },
      { v: 2, key: { loc: "2d" }, name: "loc_2d" },
      { v: 2, key: { _fts: "text", _ftsx: 1 }, name: "body_text", weights: { body: 1 } },
      { v: 2, key: { b: 1 }, name: "b_ttl", expireAfterSeconds: { $numberDouble: "1.5" } },
    ),
    [],
  );
  const withheld = Object.fromEntries(
    out.indexes.map((row) => [row.live_index.segments[0], row.withheld]),
  );
  assert.deepEqual(withheld, {
    "<key:objectId>": ["name"],
    b_ttl: ["ttl"],
    body_text: ["key"],
    kind_and: ["partial_filter"],
    loc_2d: ["key"],
    nickname_1: ["partial_filter"],
    refs_key: ["field"],
    status_eq: ["partial_filter"],
    tx_1: ["collation"],
  });
  const tx = out.indexes.find((row) => row.live_index.segments[0] === "tx_1");
  assert.deepEqual(tx.options, ["case_insensitive", "collation", "unique"]);
  for (const row of out.indexes) {
    if (row.withheld.includes("partial_filter")) assert.equal(row.filter, undefined);
  }
  const text = JSON.stringify(out);
  for (const literal of ["canary-live-only", "canary-equality", "6510aaaa", "cafe0000", "\"th\""]) {
    assert.ok(!text.includes(literal), `a row echoed ${literal}`);
  }
});

const THINGS = {
  contract_version: 1,
  transform_version: 0,
  relation: "v1",
  namespace: { db: null, collection: "things" },
  source: "code",
  code_refs: [],
  options: { timestamps: false, autoIndex: true, versionKey: "__v", strict: true, collection_resolution: "explicit" },
  paths: [],
  indexes: [UNIQ_A, TTL_B],
  collection_disposition: "unknown",
};

test("the scan covers every data namespace, skips system databases and views, and marks missing index metadata", () => {
  const census = createCensus({
    runKey: new Uint8Array(32).fill(9),
    scans: [createIndexScan({ codeContracts: [THINGS] })],
    options: { expectedDatabases: ["gogocash"], codeContracts: [THINGS] },
  });
  census.namespace("gogocash.things", {
    type: "collection",
    options: {},
    indexes: live({ v: 2, key: { a: 1 }, name: "uniq_a", unique: true, partialFilterExpression: { a: { $type: "string", $gt: "" } } }),
  });
  census.namespace("gogocash.things_view", { type: "view", options: { viewOn: "things" }, indexes: [] });
  census.namespace("admin.system.version", { type: "collection", options: {}, indexes: live() });
  // A collection entry that lists no index, not even _id_: the archive reader
  // reads absent index metadata as this, so it is not evidence of none.
  census.namespace("gogocash.noindexes", { type: "collection", options: {}, indexes: [] });
  census.push("gogocash.nometa", doc(objectId("_id", new Uint8Array(12).fill(1))));
  const result = census.finish();

  assert.deepEqual(result.sections.indexes, {
    basis: "archive-metadata",
    namespaces: [
      { ns: "gogocash.noindexes", metadata: "missing" },
      { ns: "gogocash.nometa", metadata: "missing" },
      {
        ns: "gogocash.things",
        metadata: "present",
        live_indexes: 1,
        code_indexes: 2,
        indexes: [
          { code_index: "ttl_b", status: "code-only" },
          { code_index: "uniq_a", status: "match" },
        ],
        // uniq_a is partial: no path is guarded whole.
        enforced: [],
      },
    ],
    status_counts: {
      match: 1,
      "name-mismatch": 0,
      "definition-mismatch": 0,
      "live-only": 0,
      "code-only": 1,
    },
    withheld_indexes: 0,
  });
  // The report renders: code index names are in the scan's vocabulary.
  const { markdown } = renderReport(result);
  assert.match(markdown, /uniq_a/);
});

test("a code index name the report could not print is refused when the scan is built", () => {
  for (const name of ["a|b", "a`b", "a b", ""]) {
    assert.throws(
      () => createIndexScan({ codeContracts: [{ ...THINGS, indexes: [code(name, [["a", 1]])] }] }),
      (error) => error instanceof IndexReconcileError && error.code === "INDEX_NAME_UNSAFE",
      JSON.stringify(name),
    );
  }
});

const fixture = await censusFromArchive(once(fixtureArchive()), {
  runKey: new Uint8Array(32).fill(4),
  expectedDatabases: [FIXTURE_DB],
  scans: SCANS,
});
const entryOf = (ns) => {
  const found = fixture.sections.indexes.namespaces.find((n) => n.ns === ns);
  assert.ok(found, `no indexes entry for ${ns}`);
  return found;
};
const statusOf = (ns) =>
  Object.fromEntries(
    entryOf(ns).indexes.map((row) => [
      row.code_index ?? row.live_index.segments[0],
      row.withheld === undefined ? row.status : `${row.status} withheld:${row.withheld.join(",")}`,
    ]),
  );

test("the fixture's indexes reconcile as planted", () => {
  assert.deepEqual(statusOf(`${FIXTURE_DB}.users`), {
    email_1: "live-only",
    id_firebase_1: "code-only",
    nickname_1: "live-only withheld:partial_filter",
    phone_1: "live-only",
    uniq_user_id_facebook: "code-only",
    uniq_user_id_google: "code-only",
    uniq_user_id_line: "code-only",
    uniq_user_id_password: "code-only",
    uniq_user_id_telegram: "code-only",
    uniq_user_mycashback_linked_id: "code-only",
    uniq_user_referral_code: "match",
    uniq_user_verified_phone_e164: "code-only",
  });
  const withdraws = statusOf(`${FIXTURE_DB}.withdraws`);
  assert.equal(withdraws["status_1_createdAt_-1"], "name-mismatch");
  assert.equal(withdraws.withdraw_mode_1_status_1, "definition-mismatch");
  assert.equal(withdraws.user_id_1, "live-only");
  assert.equal(withdraws.tx_hash_1, "live-only withheld:collation,partial_filter");
  assert.equal(withdraws.uniq_withdraw_tx_hash_ci, "code-only");
  const mismatch = entryOf(`${FIXTURE_DB}.withdraws`).indexes.find(
    (row) => row.code_index === "withdraw_mode_1_status_1",
  );
  assert.deepEqual(mismatch.differences, ["partialFilterExpression"]);

  assert.deepEqual(entryOf(`${FIXTURE_DB}.rate_limit_hits`), {
    ns: `${FIXTURE_DB}.rate_limit_hits`,
    metadata: "present",
    live_indexes: 1,
    code_indexes: 0,
    indexes: [
      {
        live_index: { segments: ["expiresAt_1"] },
        status: "live-only",
        fields: [{ path: ["expiresAt"], direction: "ascending" }],
        options: ["ttl"],
        expire_after_seconds: 0,
      },
    ],
    enforced: [{ path: ["expiresAt"], constraint: "ttl" }],
  });
  // usermycashbacks has only _id_ live; census_edges and scratch.tmp have no code.
  assert.ok(entryOf(`${FIXTURE_DB}.usermycashbacks`).indexes.every((row) => row.status === "code-only"));
  assert.deepEqual(entryOf(`${FIXTURE_DB}.census_edges`).indexes, []);
  assert.deepEqual(entryOf("scratch.tmp").indexes, []);
  assert.ok(!fixture.sections.indexes.namespaces.some((n) => n.ns.startsWith("admin.")));
  assert.ok(!fixture.sections.indexes.namespaces.some((n) => n.ns.endsWith("users_view")));
  assert.equal(fixture.sections.indexes.withheld_indexes, 2);
});

test("the fixture canary scan is clean: index literals never reach an output, and only the two planted blockers trip", async (t) => {
  // The index canaries are really in the archive's namespace metadata.
  const metadata = fixtureNamespaces().map((ns) => ns.metadata).join("\n");
  for (const canary of INDEX_CANARIES) assert.ok(metadata.includes(canary), `${canary} is not in the fixture`);

  const dir = mkdtempSync(join(tmpdir(), "index-reconcile-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "run");
  let stdout = "";
  let stderr = "";
  const status = await main(["--fixture", "--source", "live", "--out", out], {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  assert.equal(status, 3, stderr);
  const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory());
  assert.equal(files.length, 8);
  for (const entry of files) {
    const text = readFileSync(join(entry.parentPath, entry.name), "utf8");
    for (const canary of [...CANARIES, ...INDEX_CANARIES]) {
      assert.ok(!text.includes(canary), `${entry.name} leaked ${canary}`);
    }
  }
  for (const canary of [...CANARIES, ...INDEX_CANARIES]) {
    assert.ok(!stdout.includes(canary) && !stderr.includes(canary), `the console leaked ${canary}`);
  }
  const result = JSON.parse(readFileSync(join(out, "census.json"), "utf8"));
  assert.ok(result.sections.indexes, "census.json has no indexes section");
  assert.deepEqual(
    Object.entries(result.blockers).filter(([, n]) => n > 0),
    [
      ["malformed_documents", 1],
      ["unexpected_nonempty_databases", 1],
    ],
  );
});
