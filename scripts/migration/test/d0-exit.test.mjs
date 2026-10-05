// d0-exit.mjs, the D0 exit evaluator (#3029, plan §3 exit), and its
// edge-disposition table (lib/edge-dispositions.mjs).
//
// - The table gives every edge-census counter kind a disposition, and agrees
//   with the D2 codec: one document per non-blocking kind trips the counter
//   in the edge census, and toPg puts it in a column the table lists and
//   gives the same bytes back.
// - On the fixture census it reports the planted edges, duplicates and
//   orphans, writes value-free ticket drafts in the house issue style (never
//   files them) and exits 3.
// - A counter kind with no table entry, or an `unknown` one, fails closed.
// - It exits 0 only when every criterion of the plan §3 exit holds.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { toMongo } from "../../../packages/data-model/src/transform/to-mongo.ts";
import { toPg } from "../../../packages/data-model/src/transform/to-pg.ts";
import { modelFor, rawOnlyModel } from "../../../packages/data-model/src/transform/model.ts";
import {
  binary,
  date,
  doc,
  element,
  int32,
  int64,
  minKey,
  objectId,
  regex,
  str,
  timestamp,
  undef,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { allTypesContract } from "../../../packages/data-model/test/property/generators.ts";

import { CRITERIA, D0_EXIT_SCHEMA, UNLISTED_COUNTER, evaluateD0Exit, main } from "../d0-exit.mjs";
import { plantCanary, readCanaryToken, scanSinks } from "../lib/canary-scan.mjs";
import { CODEC_COLUMNS, DISPOSITIONS, EDGE_DISPOSITIONS, PENDING_DECISIONS } from "../lib/edge-dispositions.mjs";
import { edgeCensusScan } from "../lib/edge-census.mjs";
import { createCensus } from "../lib/engine.mjs";
import { isHmacId } from "../lib/hmac-ids.mjs";
import { CANARIES, FIXTURE_DB } from "./fixtures/synthetic-archive-writer.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CENSUS = join(HERE, "../census.mjs");
const REPO_ROOT = resolve(HERE, "../../..");
const HMAC_IDS = /hmac:[0-9a-f]{64}/g;

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "d0-exit-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

/** d0-exit's main() in this process, its output captured. */
async function d0Exit(args, deps = {}) {
  let stdout = "";
  let stderr = "";
  const status = await main(args, {
    ...deps,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { status, stdout, stderr };
}

/** The fixture census, written by the CLI (exit 3: its two planted blockers). */
function fixtureCensus(t, extra = []) {
  const out = join(scratch(t), "census");
  const child = spawnSync(process.execPath, [CENSUS, "--fixture", "--source", "preview", "--out", out, ...extra], {
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(child.status, 3, child.stderr);
  return out;
}

// ---------------------------------------------------------------------------
// The table

/** Labels in the edge census vocabulary that name no counter. */
const NOT_COUNTERS = new Set([
  "levels",
  "oversized_document_ids",
  "binary_subtypes",
  "generic",
  "function",
  "binary_old",
  "uuid_old",
  "uuid",
  "md5",
  "encrypted",
  "column",
  "sensitive",
  "vector",
  "user_defined",
  "reserved",
  "regex_flags",
  "flag_i",
  "flag_l",
  "flag_m",
  "flag_s",
  "flag_u",
  "flag_x",
  "numeric_types",
]);

test("the table gives every edge-census counter kind exactly one disposition", () => {
  const kinds = edgeCensusScan.vocabulary.filter((label) => !NOT_COUNTERS.has(label)).sort();
  assert.equal(kinds.length, 39);
  assert.deepEqual(Object.keys(EDGE_DISPOSITIONS).sort(), kinds);
  for (const [kind, entry] of Object.entries(EDGE_DISPOSITIONS)) {
    assert.ok(DISPOSITIONS.includes(entry.disposition), kind);
    for (const column of entry.columns) assert.ok(CODEC_COLUMNS.includes(column), `${kind}: ${column}`);
    assert.ok(entry.pending === null || PENDING_DECISIONS.includes(entry.pending), kind);
    assert.equal(entry.columns.length === 0, ["block", "unknown"].includes(entry.disposition), kind);
    assert.ok(entry.basis.length > 0, kind);
  }
});

test("the table holds the dispositions D0 relies on", () => {
  const pick = (kind) => {
    const { disposition, columns, pending } = EDGE_DISPOSITIONS[kind];
    return { disposition, columns: [...columns], pending };
  };
  for (const kind of ["key_dotted", "key_dollar_prefixed", "key_duplicate", "string_invalid_utf8"]) {
    assert.deepEqual(pick(kind), { disposition: "fidelity", columns: ["_extra_bson"], pending: null }, kind);
  }
  assert.equal(pick("double_negative_zero").pending, "decision-12");
  assert.ok(pick("double_negative_zero").columns.includes("<f>_neg_zero"));
  assert.deepEqual(pick("date_outside_pg_range").columns, ["_extra_bson", "<f>__t"]);
  assert.equal(pick("numeric_type_split").disposition, "type-tag");
  for (const kind of [
    "key_reserved_collision",
    "level_case_collisions",
    "level_suffix_collisions",
    "level_truncation_collisions",
  ]) {
    assert.equal(pick(kind).disposition, "block", kind);
  }
});

// The D2 cross-check. Each case is one document that trips `kind` in the edge
// census and the codec column it lands in under toPg: `field` is the typed
// path of allTypesContract, or null for a collection without a contract. A
// counter that needs more than one document (a type split) names the others
// it is counted with.
const OID = Uint8Array.from({ length: 12 }, (_, i) => (i < 6 ? 0x22 : i));
const ID = () => objectId("_id", OID);
const double = (name, bits) => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, bits, true);
  return element(0x01, name, bytes);
};
const decimal = (name, hex) => element(0x13, name, Uint8Array.from(Buffer.from(hex, "hex")));
const NEG_ZERO = 0x8000000000000000n;
const NAN = 0x7ff8000000000000n;
const NAN_PAYLOAD = 0x7ff8000000000001n;
const POS_INF = 0x7ff0000000000000n;
const NEG_INF = 0xfff0000000000000n;
const DEC_ONE = "01000000000000000000000000403030";
const DEC_NAN = "0000000000000000000000000000007c";
const DEC_INF = "00000000000000000000000000000078";
const DEC_NEG_ZERO = "000000000000000000000000000040b0";
const BEYOND_PG = 9_300_000_000_000_000n;
const BEYOND_JS = 8_700_000_000_000_000n;
const bytesOf = (...values) => Uint8Array.from(values);

const CODEC_CASES = [
  ["key_dotted", null, doc(ID(), str("a.b", "x")), "_extra_bson"],
  ["key_dollar_prefixed", null, doc(ID(), str("$x", "x")), "_extra_bson"],
  ["key_ejson_wrapper", null, doc(ID(), str("$oid", "x")), "_extra_bson"],
  ["key_integer_like", null, doc(ID(), str("12", "x")), "_extra_bson"],
  ["key_empty", null, doc(ID(), str("", "x")), "_extra_ejson"],
  ["key_non_ascii", null, doc(ID(), str(bytesOf(0xc3, 0xa9), "x")), "_extra_ejson"],
  ["key_invalid_utf8", null, doc(ID(), str(bytesOf(0x61, 0xc3, 0x28), "x")), "_extra_bson"],
  ["key_too_long", null, doc(ID(), str("k".repeat(70), "x")), "_extra_ejson"],
  ["key_duplicate", null, doc(ID(), str("note", "a"), str("note", "b")), "_extra_bson"],
  ["key_case_collision", "f_string", doc(ID(), str("f_string", "a"), str("F_string", "b")), "_extra_ejson"],
  ["array_index_mismatch", null, doc(ID(), element(0x04, "a", doc(str("1", "a"), str("0", "b")))), "_extra_bson"],
  ["string_nul", "f_string", doc(ID(), str("f_string", bytesOf(0x61, 0x00, 0x62))), "_extra_bson"],
  ["string_invalid_utf8", null, doc(ID(), str("note", bytesOf(0x61, 0xc3, 0x28))), "_extra_bson"],
  ["double_negative_zero", "f_money", doc(ID(), str("currency", "THB"), double("f_money", NEG_ZERO)), "<f>_neg_zero"],
  ["double_negative_zero", "f_double", doc(ID(), double("f_double", NEG_ZERO)), "<f>"],
  ["double_negative_zero", null, doc(ID(), double("d", NEG_ZERO)), "_extra_ejson"],
  ["double_nan", "f_double", doc(ID(), double("f_double", NAN)), "<f>"],
  ["double_nan", "f_double", doc(ID(), double("f_double", NAN_PAYLOAD)), "_extra_bson"],
  ["double_nan", null, doc(ID(), double("d", NAN)), "_extra_ejson"],
  ["double_positive_infinity", "f_double", doc(ID(), double("f_double", POS_INF)), "<f>"],
  ["double_negative_infinity", null, doc(ID(), double("d", NEG_INF)), "_extra_ejson"],
  ["int64_beyond_safe_integer", "f_long", doc(ID(), int64("f_long", 2n ** 60n)), "<f>"],
  ["int64_beyond_safe_integer", null, doc(ID(), int64("n", 2n ** 60n)), "_extra_ejson"],
  ["decimal128", "f_decimal", doc(ID(), decimal("f_decimal", DEC_ONE)), "<f>"],
  ["decimal128", null, doc(ID(), decimal("d", DEC_ONE)), "_extra_ejson"],
  ["decimal128_nan", "f_decimal", doc(ID(), decimal("f_decimal", DEC_NAN)), "<f>"],
  ["decimal128_infinity", "f_decimal", doc(ID(), decimal("f_decimal", DEC_INF)), "<f>"],
  ["decimal128_negative_zero", "f_decimal", doc(ID(), decimal("f_decimal", DEC_NEG_ZERO)), "_extra_ejson"],
  [
    "numeric_type_split",
    "f_num",
    doc(ID(), int32("f_num", 5)),
    "<f>__t",
    [doc(ID(), double("f_num", 0x4014000000000000n))],
  ],
  [
    "numeric_type_split",
    "f_double",
    doc(ID(), int32("f_double", 5)),
    "_extra_ejson",
    [doc(ID(), double("f_double", 0x4014000000000000n))],
  ],
  ["date_outside_js_range", "f_date", doc(ID(), date("f_date", BEYOND_JS)), "<f>"],
  ["date_outside_js_range", null, doc(ID(), date("d", BEYOND_JS)), "_extra_bson"],
  ["date_outside_pg_range", "f_date", doc(ID(), date("f_date", BEYOND_PG)), "_extra_bson"],
  ["date_outside_pg_range", "f_tag", doc(ID(), date("f_tag", BEYOND_PG)), "<f>__t"],
  ["binary_non_generic_subtype", "f_bin", doc(ID(), binary("f_bin", 4, new Uint8Array(16))), "<f>__subtype"],
  ["binary_non_generic_subtype", null, doc(ID(), binary("b", 4, new Uint8Array(16))), "_extra_ejson"],
  ["binary_uuid_bad_length", "f_bin", doc(ID(), binary("f_bin", 4, new Uint8Array(3))), "<f>__subtype"],
  ["binary_uuid_bad_length", null, doc(ID(), binary("b", 4, new Uint8Array(3))), "_extra_bson"],
  ["regex_unknown_flag", null, doc(ID(), regex("r", "a", "q")), "_extra_bson"],
  ["regex_flags_unordered", "f_regex", doc(ID(), regex("f_regex", "a", "mi")), "_extra_bson"],
  ["uncommon_types", null, doc(ID(), timestamp("t", 5n)), "_extra_ejson"],
  ["uncommon_types", null, doc(ID(), undef("u")), "_extra_bson"],
  ["uncommon_types", null, doc(ID(), minKey("m")), "_extra_ejson"],
];

test("the table agrees with the D2 codec for every non-blocking kind", () => {
  const typed = modelFor(allTypesContract());
  const raw = rawOnlyModel({ db: "scratch", collection: "tmp" });
  const covered = new Set();
  for (const [kind, field, bytes, column, companions = []] of CODEC_CASES) {
    const label = `${kind} -> ${column}${field === null ? "" : ` (${field})`}`;
    // The document trips the counter in the census ...
    const census = createCensus({
      runKey: new Uint8Array(32).fill(5),
      scans: [edgeCensusScan],
      options: { codeContracts: [] },
    });
    for (const raw of [bytes, ...companions]) census.push("scratch.tmp", raw);
    assert.ok(census.finish().sections.edges.totals[kind] > 0, `${label}: the edge census does not count it`);
    // ... the table lists the column ...
    assert.ok(EDGE_DISPOSITIONS[kind].columns.includes(column), `${label}: not a listed column`);
    // ... and the codec puts it there and gives the same bytes back.
    const model = field === null ? raw : typed;
    const rows = toPg(model, bytes);
    const cell = column.startsWith("<f>") ? `${field}${column.slice(3)}` : column;
    const value = rows.parent.cells[cell];
    assert.ok(value !== null && value !== undefined && value !== false, `${label}: ${cell} is empty`);
    assert.deepEqual(Buffer.from(toMongo(model, rows)), Buffer.from(bytes), `${label}: not byte-exact`);
    covered.add(kind);
  }
  const fidelity = Object.entries(EDGE_DISPOSITIONS)
    .filter(([, entry]) => ["fidelity", "type-tag"].includes(entry.disposition))
    .map(([kind]) => kind)
    .sort();
  assert.deepEqual([...covered].sort(), fidelity);
});

// ---------------------------------------------------------------------------
// The evaluator on the fixture census

test("on the fixture census it reports the planted edges, duplicates and orphans and writes value-free drafts", async (t) => {
  const dir = scratch(t);
  const canary = join(dir, "canary");
  plantCanary(canary);
  const censusDir = fixtureCensus(t, ["--canary-file", join(canary, "canary.bson")]);
  const out = join(dir, "d0");
  const run = await d0Exit(["--census", censusDir, "--out", out]);
  assert.equal(run.status, 3, run.stderr);
  assert.equal(run.stderr, "");
  assert.match(
    run.stdout,
    /^d0-exit: exit not met \(\d+ of 9 criteria not met\); wrote d0-exit\.json, d0-exit\.md and 6 ticket drafts to /,
  );

  const files = filesUnder(out);
  assert.deepEqual(files, [
    "d0-exit.json",
    "d0-exit.md",
    join("tickets", "duplicate-001.md"),
    join("tickets", "duplicate-002.md"),
    join("tickets", "money-risk-001.md"),
    join("tickets", "orphan-001.md"),
    join("tickets", "orphan-002.md"),
    join("tickets", "orphan-003.md"),
  ]);
  assert.equal(statSync(out).mode & 0o777, 0o700);
  for (const file of files) assert.equal(statSync(join(out, file)).mode & 0o777, 0o600, file);

  const report = JSON.parse(readFileSync(join(out, "d0-exit.json"), "utf8"));
  assert.equal(report.schema, D0_EXIT_SCHEMA);
  assert.equal(report.exit, "not_met");
  const status = Object.fromEntries(report.criteria.map((c) => [c.criterion, [c.status, c.count, c.reason ?? null]]));
  assert.deepEqual(Object.keys(status), CRITERIA);
  assert.deepEqual(status, {
    "census-blockers": ["not_met", 2, "census-blockers"],
    // census_edges and scratch.tmp are named by no code contract, but the
    // census emits a contract for each: their dispositions decide them.
    "namespaces-have-contracts": ["met", 0, null],
    "dispositions-decided": ["not_met", status["dispositions-decided"][1], "unknown-dispositions"],
    "edges-disposed": ["not_met", status["edges-disposed"][1], "blocking-or-undisposed"],
    // Two duplicated keys, and one cross-user mycashback collision.
    "duplicates-ticketed": ["not_met", 3, "drafts-to-file"],
    // Five orphaned targets and two unresolvable groups, in three sources.
    "orphans-ticketed": ["not_met", 7, "drafts-to-file"],
    "reconciled-count-recorded": ["met", 4, null],
    "user-key-map-recorded": ["met", 4, null],
    "usermycashbacks-disposition-recorded": ["not_met", 1, "undecided"],
  });
  assert.ok(status["dispositions-decided"][1] > 0);
  // The preview contracts are built from the key census, so each lists every
  // observed path of its namespace: none is unlisted.
  assert.ok(report.unknown_dispositions.length > 0);
  assert.ok(report.unknown_dispositions.every((u) => u.unlisted_paths === 0));
  assert.deepEqual(report.unknown_namespaces, [{ ns: `${FIXTURE_DB}.census_edges` }, { ns: "scratch.tmp" }]);
  assert.deepEqual(report.namespaces_without_contract, []);

  // The planted edges, by disposition. The canary namespace is never judged.
  const at = (list, ns, pointer, counter) =>
    list.find((e) => e.ns === ns && `/${e.path.join("/")}` === pointer && e.counter === counter);
  const edges = report.edges;
  assert.equal(JSON.stringify(edges).includes("sync_canary"), false);
  for (const [pointer, counter] of [
    ["/amount__t", "key_reserved_collision"],
    ["/id", "key_reserved_collision"],
    ["/", "level_case_collisions"],
    ["/", "level_suffix_collisions"],
    ["/", "level_truncation_collisions"],
    ["/txHash", "tx_hash_not_ascii_hex"],
  ]) {
    assert.ok(at(edges.blocking, `${FIXTURE_DB}.census_edges`, pointer, counter), `${pointer} ${counter}`);
  }
  assert.ok(at(edges.blocking, `${FIXTURE_DB}.withdraws`, "/tx_hash", "tx_hash_non_ascii"));
  assert.deepEqual(
    edges.undisposed.map((e) => [e.ns, e.scope, e.counter, e.count, e.reason]),
    [[`${FIXTURE_DB}.census_edges`, "document", "documents_over_8mb", 1, "unknown"]],
  );
  assert.deepEqual(
    edges.pending_decisions.map((e) => [e.ns, `/${e.path.join("/")}`, e.counter, e.count, e.decision]),
    [
      [`${FIXTURE_DB}.census_edges`, "/dz", "double_negative_zero", 1, "decision-12"],
      [`${FIXTURE_DB}.usermycashbacks`, "/balance/*/amount", "double_negative_zero", 1, "decision-12"],
      [`${FIXTURE_DB}.withdraws`, "/<map>", "double_negative_zero", 1, "decision-12"],
    ],
  );
  const kinds = Object.fromEntries(edges.kinds.map((k) => [k.counter, k]));
  assert.deepEqual(kinds.key_dotted, {
    counter: "key_dotted",
    disposition: "fidelity",
    columns: ["_extra_bson"],
    entries: 3,
    count: 3,
  });
  assert.equal(kinds.double_negative_zero.pending, "decision-12");
  assert.equal(kinds.documents_over_8mb.disposition, "unknown");

  // The drafts: house style, the census's HMAC ids and counts only.
  const census = JSON.parse(readFileSync(join(censusDir, "census.json"), "utf8"));
  const censusIds = new Set(JSON.stringify(census).match(HMAC_IDS));
  const draft = (name) => readFileSync(join(out, "tickets", name), "utf8");
  for (const name of files.filter((f) => f.startsWith("tickets")).map((f) => f.slice("tickets/".length))) {
    const text = draft(name);
    assert.match(text, /^<!-- D0 ticket draft from scripts\/migration\/d0-exit\.mjs \(#3029\)\. Not filed\./);
    assert.match(text, /\n# Migration D0: /);
    assert.match(text, /\nLabels: `migration`, `database`, `p[0-2]`, `solve: both`\n/);
    for (const heading of ["What", "Why it matters", "Where to look", "Pre-existing", "Related"]) {
      assert.match(text, new RegExp(`\\n## ${heading}\\n`), `${name}: ${heading}`);
    }
    for (const id of text.match(HMAC_IDS) ?? []) assert.ok(censusIds.has(id), `${name}: an id not in the census`);
  }
  assert.match(draft("duplicate-001.md"), /`buyerId_1`.*`gogocash\.usermycashbacks`/);
  assert.match(draft("duplicate-002.md"), /`id_firebase_1`.*`gogocash\.users`/);
  assert.match(draft("money-risk-001.md"), /`p0`/);
  assert.match(draft("orphan-001.md"), /`\/mycashback_linked_ids\/\*`/);
  const ticket = census.sections.uniqueness.namespaces
    .find((n) => n.ns === `${FIXTURE_DB}.users`)
    .checks.find((c) => c.index.segments[0] === "id_firebase_1").tickets[0];
  for (const id of ticket.ids) assert.ok(draft("duplicate-002.md").includes(id));
  assert.ok(ticket.ids.every(isHmacId));

  // Value-free: no fixture canary anywhere, and the W0 scan of every sink is clean.
  const sinks = join(dir, "sinks");
  mkdirSync(sinks, { mode: 0o700 });
  writeFileSync(join(sinks, "d0-exit-output.log"), run.stdout + run.stderr, { mode: 0o600 });
  for (const file of files) {
    const text = readFileSync(join(out, file), "utf8");
    for (const value of CANARIES) assert.ok(!text.includes(value), `${file} leaked ${value}`);
    assert.doesNotMatch(text.replace(HMAC_IDS, "hmac"), /[0-9a-f]{24}/i, file);
  }
  const scan = scanSinks(readCanaryToken(canary), [out, sinks, censusDir]);
  assert.deepEqual(scan.hits, []);
  assert.ok(scan.files >= files.length + 1);
});

// ---------------------------------------------------------------------------
// Failing closed, and the met exit

/** One key-census path entry, as key-census.mjs writes it. */
const keyPath = (path) => ({
  path,
  types: { double: 1 },
  presence: { missing: 0, null: 0, empty_string: 0, empty_array: 0, empty_object: 0, value: 1 },
  max_array_length: 0,
  max_depth: 0,
});

/** A minimal census whose exit holds: one decided namespace, no edges, no tickets. */
function metInputs() {
  const ns = "test.usermycashbacks";
  const zero = (keys) => Object.fromEntries(keys.map((k) => [k, 0]));
  const census = {
    schema: "migration-census/v1",
    totals: { namespaces: 1, documents: 1 },
    namespaces: [],
    blockers: zero([
      "malformed_documents",
      "namespaces_without_metadata",
      "type_index_checks_not_evaluated",
      "unexpected_nonempty_databases",
      "unique_checks_not_evaluated",
      "unique_checks_with_parallel_arrays",
      "unknown_namespace_types",
    ]),
    sections: {
      namespaces: { databases: [], namespaces: [], canary: [], blockers: {} },
      keys: { namespaces: [{ ns, documents: 1, max_depth: 1, paths: [keyPath(["balance"])] }] },
      edges: {
        namespaces: [
          {
            ns,
            documents: 1,
            max_document_bytes: 10,
            documents_over_8mb: 0,
            documents_over_16mb: 0,
            oversized_document_ids: [],
            counters: { double_negative_zero: 1 },
            paths: [{ path: ["balance"], counters: { double_negative_zero: 1 } }],
            levels: [],
          },
        ],
        totals: { double_negative_zero: 1 },
      },
      uniqueness: {
        namespaces: [{ ns, documents: 1, checks: [] }],
        mycashback_links: [],
        ticket_counts: { duplicate: 0, money_risk: 0 },
        blockers: {},
      },
      references: {
        user_key_map: [
          {
            ns,
            path: ["user_id"],
            relation: "user_id",
            kind: "listed",
            target: { ns: "test.users", status: "absent" },
            references: 0,
            orphans: 0,
            orphan_targets: 0,
            unresolvable: 0,
            tickets: [],
            tickets_omitted: 0,
          },
        ],
        targets: [],
        totals: {},
      },
      writer_map: {
        basis: "reachable-from-code-refs",
        code_collections: 1,
        code_known_namespaces: 1,
        unknown_namespaces: 0,
        views: 0,
        code_only_collections: 0,
        namespaces: [{ ns, status: "code-known", documents: 1 }],
        collections: [],
      },
    },
  };
  const contract = {
    contract_version: 1,
    transform_version: 0,
    relation: "v1",
    namespace: { db: "test", collection: "usermycashbacks" },
    source: "preview",
    code_refs: [],
    options: { timestamps: false, autoIndex: true, versionKey: false, strict: true, collection_resolution: "explicit" },
    paths: [
      {
        segments: ["balance"],
        declared_types: ["double"],
        observed_types: { double: 1 },
        presence: { missing: 0, null: 0, empty_string: 0, empty_array: 0, empty_object: 0, value: 1 },
        disposition: "migrate",
        null_meaning_post_flip: "missing",
        fidelity: "none",
        type_tag: false,
        money: null,
        constraints: [],
        source: "preview",
      },
    ],
    indexes: [],
    collection_disposition: "migrate",
  };
  return { census, contracts: [{ file: "test.usermycashbacks.json", contract }] };
}

function writeCensusDir(dir, { census, contracts }) {
  mkdirSync(join(dir, "contracts"), { recursive: true });
  writeFileSync(join(dir, "census.json"), JSON.stringify(census));
  for (const { file, contract } of contracts) writeFileSync(join(dir, "contracts", file), JSON.stringify(contract));
  return dir;
}

test("it exits 0 only when every criterion holds; a pending decision does not block", async (t) => {
  const inputs = metInputs();
  const { report, drafts } = evaluateD0Exit(inputs);
  assert.equal(report.exit, "met");
  assert.ok(report.criteria.every((c) => c.status === "met"));
  assert.deepEqual(drafts, []);
  assert.deepEqual(
    report.edges.pending_decisions.map((e) => [e.ns, e.counter, e.decision]),
    [["test.usermycashbacks", "double_negative_zero", "decision-12"]],
  );

  const dir = scratch(t);
  const censusDir = writeCensusDir(join(dir, "census"), inputs);
  const run = await d0Exit(["--census", censusDir, "--out", join(dir, "out")]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(
    run.stdout,
    /^d0-exit: exit met \(0 of 9 criteria not met\); wrote d0-exit\.json, d0-exit\.md and 0 ticket drafts to /,
  );
  assert.deepEqual(filesUnder(join(dir, "out")), ["d0-exit.json", "d0-exit.md"]);

  // One undecided path disposition is enough to fail it.
  const undecided = metInputs();
  undecided.contracts[0].contract.paths[0].disposition = "unknown";
  const failed = evaluateD0Exit(undecided).report;
  assert.equal(failed.exit, "not_met");
  assert.deepEqual(failed.unknown_dispositions, [
    { ns: "test.usermycashbacks", collection_disposition: "decided", unknown_paths: 1, unlisted_paths: 0 },
  ]);
});

test("a namespace without a contract fails the exit; one no code names passes once its contract is decided", () => {
  const missing = metInputs();
  missing.contracts = [];
  const report = evaluateD0Exit(missing).report;
  assert.deepEqual(report.criteria.find((c) => c.criterion === "namespaces-have-contracts"), {
    criterion: "namespaces-have-contracts",
    status: "not_met",
    count: 1,
    reason: "namespaces-without-contract",
  });
  assert.deepEqual(report.namespaces_without_contract, [{ ns: "test.usermycashbacks" }]);

  const unnamed = metInputs();
  unnamed.census.sections.writer_map.namespaces[0].status = "unknown";
  const decided = evaluateD0Exit(unnamed).report;
  assert.equal(decided.exit, "met");
  assert.deepEqual(decided.unknown_namespaces, [{ ns: "test.usermycashbacks" }]);
});

test("a writer-map status or a uniqueness section the census never emits is malformed, not skipped", () => {
  for (const status of ["archived", undefined]) {
    const odd = metInputs();
    odd.census.sections.writer_map.namespaces.push({ ns: "test.extra", status, documents: 1 });
    assert.throws(
      () => evaluateD0Exit(odd),
      /^D0ExitError: CENSUS_SHAPE sections\.writer_map\.namespaces\[1\]\.status$/,
      String(status),
    );
  }
  // A view and the W0 canary are listed by the writer map but need no contract.
  const listed = metInputs();
  listed.census.sections.writer_map.namespaces.push(
    { ns: "test.users_view", status: "view", documents: 0 },
    { ns: "sync_canary.census_w0", status: "canary", documents: 1 },
  );
  assert.equal(evaluateD0Exit(listed).report.exit, "met");

  // census v1 always writes mycashback_links, empty or not.
  const noLinks = metInputs();
  delete noLinks.census.sections.uniqueness.mycashback_links;
  assert.throws(() => evaluateD0Exit(noLinks), /^D0ExitError: CENSUS_SHAPE sections\.uniqueness\.mycashback_links$/);
});

test("an observed path the contract does not list is undecided, not decided by omission (exit 3)", async (t) => {
  // Contracts decided over an older archive say nothing of a field that
  // first appears in a newer one: the key census sees it, so it counts.
  const inputs = metInputs();
  inputs.census.sections.keys.namespaces[0].paths.push(keyPath(["note"]));
  const { report } = evaluateD0Exit(inputs);
  assert.deepEqual(report.criteria.find((c) => c.criterion === "dispositions-decided"), {
    criterion: "dispositions-decided",
    status: "not_met",
    count: 1,
    reason: "unknown-dispositions",
  });
  assert.deepEqual(report.unknown_dispositions, [
    { ns: "test.usermycashbacks", collection_disposition: "decided", unknown_paths: 0, unlisted_paths: 1 },
  ]);
  assert.equal(report.exit, "not_met");

  const dir = scratch(t);
  const out = join(dir, "out");
  const run = await d0Exit(["--census", writeCensusDir(join(dir, "census"), inputs), "--out", out]);
  assert.equal(run.status, 3, run.stderr);
  assert.equal(run.stderr, "");
  const written = JSON.parse(readFileSync(join(out, "d0-exit.json"), "utf8"));
  assert.deepEqual(written.unknown_dispositions, report.unknown_dispositions);
  assert.match(readFileSync(join(out, "d0-exit.md"), "utf8"), /unlisted_paths/);

  // The key census is what the check reads, so a census without it is malformed.
  const noKeys = metInputs();
  delete noKeys.census.sections.keys;
  assert.throws(() => evaluateD0Exit(noKeys), /^D0ExitError: CENSUS_SHAPE sections\.keys$/);
});

test("a counter kind with no table entry, or an unknown entry, fails closed", () => {
  const inputs = metInputs();
  const { double_negative_zero: _dropped, ...withoutNegZero } = EDGE_DISPOSITIONS;
  const missing = evaluateD0Exit(inputs, { dispositions: withoutNegZero }).report;
  assert.equal(missing.exit, "not_met");
  assert.deepEqual(missing.edges.undisposed, [
    {
      ns: "test.usermycashbacks",
      scope: "path",
      path: ["balance"],
      counter: "double_negative_zero",
      count: 1,
      reason: "no-table-entry",
    },
  ]);
  assert.deepEqual(
    missing.criteria.find((c) => c.criterion === "edges-disposed"),
    { criterion: "edges-disposed", status: "not_met", count: 1, reason: "blocking-or-undisposed" },
  );

  const unknown = evaluateD0Exit(inputs, {
    dispositions: {
      ...EDGE_DISPOSITIONS,
      double_negative_zero: { disposition: "unknown", columns: [], pending: null, basis: "x" },
    },
  }).report;
  assert.deepEqual(
    unknown.edges.undisposed.map((e) => e.reason),
    ["unknown"],
  );
  assert.equal(unknown.exit, "not_met");

  // A kind the edge census never reports is named by a fixed token, not echoed.
  const foreign = metInputs();
  foreign.census.sections.edges.namespaces[0].paths[0].counters = { "jane.doe@example.com": 1 };
  const report = evaluateD0Exit(foreign).report;
  assert.deepEqual(
    report.edges.undisposed.map((e) => [e.counter, e.reason]),
    [[UNLISTED_COUNTER, "no-table-entry"]],
  );
  assert.equal(JSON.stringify(report).includes("jane"), false);
});

test("duplicates and orphans the census left out of its tickets fail closed", () => {
  const inputs = metInputs();
  inputs.census.sections.references.user_key_map[0].tickets_omitted = 4;
  const report = evaluateD0Exit(inputs).report;
  assert.deepEqual(
    report.criteria.find((c) => c.criterion === "orphans-ticketed"),
    { criterion: "orphans-ticketed", status: "not_met", count: 4, reason: "groups-left-out" },
  );

  // Missing targets the census counted but listed no ticket for, with
  // tickets_omitted 0, are left out too.
  const untold = metInputs();
  Object.assign(untold.census.sections.references.user_key_map[0], {
    references: 3,
    orphans: 3,
    orphan_targets: 3,
    tickets: [],
    tickets_omitted: 0,
  });
  const { report: second, drafts } = evaluateD0Exit(untold);
  assert.deepEqual(
    second.criteria.find((c) => c.criterion === "orphans-ticketed"),
    { criterion: "orphans-ticketed", status: "not_met", count: 3, reason: "groups-left-out" },
  );
  assert.equal(second.tickets.groups_left_out, 3);
  assert.deepEqual(drafts.map((d) => d.file), ["orphan-001.md"]);
  assert.match(drafts[0].text, /The census left 3 more groups out of its tickets/);
});

test("duplicate keys and money-risk collisions the census counted but listed no ticket for fail closed", () => {
  // tickets_omitted 0 and no tickets: the counts alone keep the criterion not
  // met, each in a draft that says how many were left out.
  const duplicates = metInputs();
  duplicates.census.sections.uniqueness.namespaces[0].checks.push({
    index: { segments: ["y_1"] },
    source: "live",
    fields: [{ path: ["y"], key_classes: {} }],
    options: [],
    status: "evaluated",
    indexed_documents: 6,
    duplicate_keys: 3,
    duplicate_documents: 6,
    tickets: [],
    tickets_omitted: 0,
  });
  const first = evaluateD0Exit(duplicates);
  assert.deepEqual(
    first.report.criteria.find((c) => c.criterion === "duplicates-ticketed"),
    { criterion: "duplicates-ticketed", status: "not_met", count: 3, reason: "groups-left-out" },
  );
  assert.equal(first.report.tickets.groups_left_out, 3);
  assert.deepEqual(first.drafts.map((d) => d.file), ["duplicate-001.md"]);
  assert.match(first.drafts[0].text, /The census left 3 more key groups out of its tickets/);

  const links = metInputs();
  links.census.sections.uniqueness.mycashback_links.push({
    ns: "test.users",
    cross_user_collisions: { ids: 2, users: 4, exact_key: 2, normalised_only: 0 },
    tickets: [],
    tickets_omitted: 0,
  });
  const second = evaluateD0Exit(links);
  assert.deepEqual(
    second.report.criteria.find((c) => c.criterion === "duplicates-ticketed"),
    { criterion: "duplicates-ticketed", status: "not_met", count: 2, reason: "groups-left-out" },
  );
  assert.equal(second.report.tickets.groups_left_out, 2);
  assert.deepEqual(second.drafts.map((d) => d.file), ["money-risk-001.md"]);
  assert.match(second.drafts[0].text, /The census left 2 more collisions out of its tickets/);
});

test("a candidate user-key-map source is counted, never drafted, and does not block", () => {
  const inputs = metInputs();
  inputs.census.sections.references.user_key_map.push({
    ns: "test.usermycashbacks",
    path: ["owner"],
    relation: "candidate",
    kind: "candidate",
    target: { ns: "test.users", status: "absent" },
    references: 5,
    orphans: 5,
    orphan_targets: 2,
    unresolvable: 1,
    tickets: [],
    tickets_omitted: 0,
  });
  const { report, drafts } = evaluateD0Exit(inputs);
  assert.equal(report.exit, "met");
  assert.deepEqual(report.criteria.find((c) => c.criterion === "orphans-ticketed"), {
    criterion: "orphans-ticketed",
    status: "met",
    count: 0,
  });
  assert.equal(report.tickets.candidate_orphans, 5);
  assert.equal(report.tickets.orphan_groups, 0);
  assert.deepEqual(drafts, []);
});

test("the W0 canary namespace is never judged for edges", () => {
  const canary = "sync_canary.census_w0";
  const blockingEdges = {
    ns: canary,
    documents: 1,
    max_document_bytes: 10,
    documents_over_8mb: 0,
    documents_over_16mb: 0,
    oversized_document_ids: [],
    counters: { key_reserved_collision: 1 },
    paths: [{ path: ["id"], counters: { key_reserved_collision: 1 } }],
    levels: [],
  };
  const listed = metInputs();
  listed.census.sections.namespaces.canary = [{ ns: canary, documents: 1 }];
  listed.census.sections.edges.namespaces.push(structuredClone(blockingEdges));
  const report = evaluateD0Exit(listed).report;
  assert.equal(report.exit, "met");
  assert.equal(JSON.stringify(report.edges).includes(canary), false);

  // The same counter in a namespace the census did not list as canary blocks.
  const unlisted = metInputs();
  unlisted.census.sections.edges.namespaces.push(structuredClone(blockingEdges));
  const blocked = evaluateD0Exit(unlisted).report;
  assert.deepEqual(
    blocked.edges.blocking.map((e) => [e.ns, e.counter]),
    [[canary, "key_reserved_collision"]],
  );
  assert.equal(blocked.exit, "not_met");
});

// What uniqueness.mjs (reportCheck) emits for a unique it could not
// evaluate (`unsupported_key`, `unsupported_filter` or
// `metadata_after_documents`): no tickets, duplicate_keys or
// tickets_omitted, and no key_classes on its fields.
const NOT_EVALUATED = Object.freeze({
  index: { segments: ["x_1"] },
  source: "live",
  fields: [{ path: ["x"] }],
  options: [],
  status: "not_evaluated",
  reason: "unsupported_filter",
});

test("a unique check the census could not evaluate keeps the exit not met (exit 3), not malformed", async (t) => {
  const inputs = metInputs();
  inputs.census.blockers.unique_checks_not_evaluated = 1;
  inputs.census.sections.uniqueness.namespaces[0].checks.push(structuredClone(NOT_EVALUATED));
  const { report, drafts } = evaluateD0Exit(inputs);
  const status = Object.fromEntries(report.criteria.map((c) => [c.criterion, [c.status, c.count, c.reason ?? null]]));
  assert.deepEqual(status["census-blockers"], ["not_met", 1, "census-blockers"]);
  // Its duplicates are unknown, so the criterion cannot be met either.
  assert.deepEqual(status["duplicates-ticketed"], ["not_met", 1, "checks-not-evaluated"]);
  assert.equal(report.tickets.unique_checks_not_evaluated, 1);
  assert.equal(report.tickets.duplicate_groups, 0);
  assert.deepEqual(drafts, []);
  assert.equal(report.exit, "not_met");

  const dir = scratch(t);
  const out = join(dir, "out");
  const run = await d0Exit(["--census", writeCensusDir(join(dir, "census"), inputs), "--out", out]);
  assert.equal(run.status, 3, run.stderr);
  assert.equal(run.stderr, "");
  assert.deepEqual(filesUnder(out), ["d0-exit.json", "d0-exit.md"]);
  const written = JSON.parse(readFileSync(join(out, "d0-exit.json"), "utf8"));
  assert.deepEqual(
    written.criteria.find((c) => c.criterion === "duplicates-ticketed"),
    { criterion: "duplicates-ticketed", status: "not_met", count: 1, reason: "checks-not-evaluated" },
  );

  // Beside an evaluated check with a duplicate, the unevaluated one decides
  // the reason and both are counted; the duplicate still gets its draft.
  const both = metInputs();
  both.census.sections.uniqueness.namespaces[0].checks.push(structuredClone(NOT_EVALUATED), {
    ...structuredClone(NOT_EVALUATED),
    index: { segments: ["y_1"] },
    fields: [{ path: ["y"], key_classes: {} }],
    status: "evaluated",
    indexed_documents: 2,
    duplicate_keys: 1,
    duplicate_documents: 2,
    tickets: [{ documents: 2, ids: [], ids_omitted: 2 }],
    tickets_omitted: 0,
  });
  delete both.census.sections.uniqueness.namespaces[0].checks[1].reason;
  const mixed = evaluateD0Exit(both);
  assert.deepEqual(
    mixed.report.criteria.find((c) => c.criterion === "duplicates-ticketed"),
    { criterion: "duplicates-ticketed", status: "not_met", count: 2, reason: "checks-not-evaluated" },
  );
  assert.deepEqual(mixed.drafts.map((d) => d.file), ["duplicate-001.md"]);

  // A status the census never emits is malformed.
  const odd = metInputs();
  odd.census.sections.uniqueness.namespaces[0].checks.push({ ...structuredClone(NOT_EVALUATED), status: "skipped" });
  assert.throws(
    () => evaluateD0Exit(odd),
    /^D0ExitError: CENSUS_SHAPE sections\.uniqueness\.namespaces\[0\]\.checks\[0\]\.status$/,
  );
});

test("each recorded criterion fails on its own when the census lacks what it records", () => {
  const criterionOf = (inputs, id) => evaluateD0Exit(inputs).report.criteria.find((c) => c.criterion === id);

  const noUserKeyMap = metInputs();
  noUserKeyMap.census.sections.references.user_key_map = [];
  assert.deepEqual(criterionOf(noUserKeyMap, "user-key-map-recorded"), {
    criterion: "user-key-map-recorded",
    status: "not_met",
    count: 0,
    reason: "missing",
  });

  const noReconciliation = metInputs();
  delete noReconciliation.census.sections.writer_map.code_collections;
  assert.deepEqual(criterionOf(noReconciliation, "reconciled-count-recorded"), {
    criterion: "reconciled-count-recorded",
    status: "not_met",
    count: 0,
    reason: "missing",
  });

  // A namespace no code names, and no contract for it.
  const unnamed = metInputs();
  unnamed.census.sections.writer_map.namespaces.push({ ns: "test.extra", status: "unknown", documents: 1 });
  const report = evaluateD0Exit(unnamed).report;
  assert.deepEqual(report.criteria.find((c) => c.criterion === "namespaces-have-contracts"), {
    criterion: "namespaces-have-contracts",
    status: "not_met",
    count: 1,
    reason: "namespaces-without-contract",
  });
  assert.deepEqual(report.namespaces_without_contract, [{ ns: "test.extra" }]);
  assert.deepEqual(report.unknown_namespaces, [{ ns: "test.extra" }]);

  const undecided = metInputs();
  undecided.contracts[0].contract.collection_disposition = "unknown";
  assert.deepEqual(criterionOf(undecided, "usermycashbacks-disposition-recorded"), {
    criterion: "usermycashbacks-disposition-recorded",
    status: "not_met",
    count: 1,
    reason: "undecided",
  });
  const noContract = metInputs();
  noContract.contracts = [];
  assert.deepEqual(criterionOf(noContract, "usermycashbacks-disposition-recorded"), {
    criterion: "usermycashbacks-disposition-recorded",
    status: "not_met",
    count: 0,
    reason: "no-contract",
  });
});

test("usage errors, a refused --out and an unreadable census exit 2 and write nothing", async (t) => {
  const dir = scratch(t);
  const censusDir = writeCensusDir(join(dir, "census"), metInputs());
  const out = join(dir, "out");
  for (const args of [
    [],
    ["--census", censusDir],
    ["--out", out],
    ["--census", censusDir, "--out", out, "--extra", "x"],
    ["--census", censusDir, "--census", censusDir, "--out", out],
  ]) {
    const run = await d0Exit(args);
    assert.equal(run.status, 2, args.join(" "));
    assert.match(run.stderr, /^usage: node scripts\/migration\/d0-exit\.mjs/);
  }
  assert.equal(existsSync(out), false);

  const inside = await d0Exit(["--census", censusDir, "--out", join(REPO_ROOT, "d0-exit-out")]);
  assert.equal(inside.status, 2);
  assert.match(inside.stderr, /OUT_INSIDE_REPOSITORY/);
  assert.equal(existsSync(join(REPO_ROOT, "d0-exit-out")), false);

  mkdirSync(join(dir, "full"));
  writeFileSync(join(dir, "full", "x"), "");
  const full = await d0Exit(["--census", censusDir, "--out", join(dir, "full")]);
  assert.equal(full.status, 2);
  assert.match(full.stderr, /OUT_NOT_EMPTY/);

  const missing = await d0Exit(["--census", join(dir, "nope"), "--out", out]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /CENSUS_UNREADABLE/);
  assert.equal(existsSync(out), false);
});

test("a census.json or a contract the process cannot read exits 2 and writes nothing", async (t) => {
  if (process.getuid?.() === 0) {
    t.skip("root reads a mode-000 file");
    return;
  }
  const dir = scratch(t);
  const out = join(dir, "out");
  for (const target of ["census.json", join("contracts", "test.usermycashbacks.json")]) {
    const censusDir = writeCensusDir(join(dir, target.replace(/\W/g, "-")), metInputs());
    chmodSync(join(censusDir, target), 0o000);
    const run = await d0Exit(["--census", censusDir, "--out", out]);
    chmodSync(join(censusDir, target), 0o600);
    assert.equal(run.status, 2, `${target}: ${run.stderr}`);
    assert.match(run.stderr, /^d0-exit: CENSUS_UNREADABLE .*\(EACCES\)\n$/, target);
    assert.equal(existsSync(out), false, target);
  }
});

test("a malformed census or an invalid contract exits 1 and writes nothing", async (t) => {
  const dir = scratch(t);
  const wrongSchema = metInputs();
  wrongSchema.census.schema = "migration-census/v0";
  const one = await d0Exit(["--census", writeCensusDir(join(dir, "a"), wrongSchema), "--out", join(dir, "a-out")]);
  assert.equal(one.status, 1);
  assert.match(one.stderr, /CENSUS_SCHEMA/);
  assert.equal(existsSync(join(dir, "a-out")), false);

  const badContract = metInputs();
  badContract.contracts[0].contract.collection_disposition = "maybe";
  const two = await d0Exit(["--census", writeCensusDir(join(dir, "b"), badContract), "--out", join(dir, "b-out")]);
  assert.equal(two.status, 1);
  assert.match(two.stderr, /CONTRACT_INVALID test\.usermycashbacks\.json/);
  assert.equal(existsSync(join(dir, "b-out")), false);

  const renamed = metInputs();
  renamed.contracts[0].file = "test.other.json";
  const three = await d0Exit(["--census", writeCensusDir(join(dir, "c"), renamed), "--out", join(dir, "c-out")]);
  assert.equal(three.status, 1);
  assert.match(three.stderr, /CONTRACT_INVALID test\.other\.json/);
});
