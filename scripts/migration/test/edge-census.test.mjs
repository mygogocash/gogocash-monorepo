// Scan 3, the BSON edge census (#3029, plan §3): every counter the plan lists,
// asserted per path on the synthetic archive. Each nonzero counter will need
// a contract disposition (block, type-tag or fidelity column), so an
// undercount here is a silent loss later.
import assert from "node:assert/strict";
import test from "node:test";

import {
  ascii,
  doc,
  int32,
  sub,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

import { censusFromArchive } from "../census.mjs";
import { edgeCensusScan } from "../lib/edge-census.mjs";
import { createCensus } from "../lib/engine.mjs";
import { hmacIdsFor } from "../lib/hmac-ids.mjs";
import { pointerOf, truncatedIdentifier } from "../lib/walker.mjs";
import {
  CANARIES,
  FIXTURE_DB,
  fixtureArchive,
} from "./fixtures/synthetic-archive-writer.mjs";

async function* once(bytes) {
  yield bytes;
}

const RUN_KEY = new Uint8Array(32).fill(11);
const result = await censusFromArchive(once(fixtureArchive()), {
  runKey: RUN_KEY,
  expectedDatabases: [FIXTURE_DB],
});

function edgesOf(collection) {
  const entry = result.sections.edges.namespaces.find(
    (n) => n.ns === `${FIXTURE_DB}.${collection}`,
  );
  assert.ok(entry, `no edge census for ${collection}`);
  return entry;
}

/** pointer -> counters, for every listed path of a namespace. */
function countersOf(collection) {
  return Object.fromEntries(
    edgesOf(collection).paths.map((p) => [pointerOf(p.path), p.counters]),
  );
}

function at(collection, pointer) {
  const path = edgesOf(collection).paths.find(
    (p) => pointerOf(p.path) === pointer,
  );
  assert.ok(path, `no edge path ${pointer} in ${collection}`);
  return path;
}

test("key-shape counters: dotted, $-prefixed, EJSON wrapper, integer-like, empty", () => {
  const c = countersOf("census_edges");
  assert.deepEqual(c["/a.b"], { key_dotted: 1 });
  assert.deepEqual(c["/$weird"], { key_dollar_prefixed: 1 });
  assert.deepEqual(c["/wrap/$oid"], { key_dollar_prefixed: 1, key_ejson_wrapper: 1 });
  assert.deepEqual(c["/123"], { key_integer_like: 1 });
  assert.deepEqual(c["/<key:empty>"], { key_empty: 1 });
});

test("non-ASCII, invalid UTF-8 and over-long names, all normalised to <key:opaque>", () => {
  // Two over-long names: 70 k's in one document and 64 k's in another.
  assert.deepEqual(countersOf("census_edges")["/<key:opaque>"], {
    key_invalid_utf8: 1,
    key_non_ascii: 1,
    key_too_long: 2,
  });
});

test("duplicate names, case-insensitive collisions and reserved column collisions", () => {
  const c = countersOf("census_edges");
  assert.deepEqual(c["/dup"], { key_duplicate: 1 });
  assert.deepEqual(c["/email"], { key_case_collision: 1 });
  assert.deepEqual(c["/id"], { key_reserved_collision: 1 });
  assert.deepEqual(c["/amount__t"], { key_reserved_collision: 1 });
  assert.equal(c["/Email"], undefined, "the first of a colliding pair is not counted");
  // DUP, big__t and the 64 k's collide only with names of other documents,
  // so no per-object counter sees them.
  assert.equal(c["/DUP"], undefined);
  assert.equal(c["/big__t"], undefined);
});

test("collisions across documents are counted per level, over every document's names", () => {
  // The top level of census_edges, over all its documents: Email/email and
  // dup/DUP ignoring case; amount__t next to amount and big__t next to big
  // (a generated column of a sibling); 70 and 64 k's, equal once truncated
  // to PG's 63-byte identifier limit.
  assert.deepEqual(edgesOf("census_edges").levels, [
    {
      path: [],
      counters: {
        level_case_collisions: 2,
        level_suffix_collisions: 2,
        level_truncation_collisions: 1,
      },
    },
  ]);
  for (const collection of ["users", "withdraws", "usermycashbacks", "rate_limit_hits"]) {
    assert.deepEqual(edgesOf(collection).levels, [], collection);
  }
  const counters = edgesOf("census_edges").counters;
  assert.equal(counters.level_case_collisions, 2);
  assert.equal(counters.level_suffix_collisions, 2);
  assert.equal(counters.level_truncation_collisions, 1);
  assert.equal(result.sections.edges.totals.level_case_collisions, 2);
});

/** An edge census of hand-built documents in one namespace no contract names. */
function edgeLevels(docs) {
  const census = createCensus({
    runKey: RUN_KEY,
    scans: [edgeCensusScan],
    options: { codeContracts: [] },
  });
  for (const raw of docs) census.push("gogocash.things", raw);
  return census.finish().sections.edges.namespaces[0].levels;
}

test("truncation keeps whole characters, as PG's identifier clipping does", () => {
  const thai = "\u0e0a"; // three bytes in UTF-8
  assert.equal(truncatedIdentifier("k".repeat(63)), "k".repeat(63));
  assert.equal(truncatedIdentifier("k".repeat(64)), "k".repeat(63));
  assert.equal(truncatedIdentifier(`${"k".repeat(62)}${thai}`), "k".repeat(62));
  // 62 k's and a Thai letter (U+0E0A, then U+0E0B): both keep 62 k's.
  const kks = ascii("k".repeat(62));
  const levels = edgeLevels([
    doc(sub("o", int32([...kks, 0xe0, 0xb8, 0x8a], 1))),
    doc(sub("o", int32([...kks, 0xe0, 0xb8, 0x8b], 1))),
  ]);
  assert.deepEqual(levels, [{ path: ["o"], counters: { level_truncation_collisions: 1 } }]);
});

test("map keys and value-like names are never columns; a level of data-keyed names is unchecked", () => {
  // Case variants of emails, and of 60 keys that make a <map>: no collision.
  const keys = Array.from({ length: 60 }, (_, n) => `canarykey${String(n).padStart(2, "0")}`);
  assert.deepEqual(
    edgeLevels([
      doc(
        sub("emails", int32("canary.a@example.invalid", 1), int32("CANARY.A@example.invalid", 1)),
        sub("byCode", ...keys.map((k) => int32(k, 1))),
        sub("byCodeUpper", ...keys.map((k) => int32(k.toUpperCase(), 1))),
      ),
    ]),
    [],
  );
  // More than LEVEL_NAME_CAP (1000) distinct non-ASCII names under one
  // <key:opaque> segment, at most 50 per document so no level is a <map>.
  const name = (n) => [0xe0, 0xb8, 0x8a, ...ascii(String(n))];
  const docs = Array.from({ length: 21 }, (_, d) =>
    doc(sub("o", ...Array.from({ length: 50 }, (_, n) => int32(name(d * 50 + n), 1)))),
  );
  assert.deepEqual(edgeLevels(docs), [{ path: ["o"], counters: { level_names_unchecked: 1 } }]);
});

test("U+0000 and invalid UTF-8 in string values", () => {
  const c = countersOf("census_edges");
  assert.deepEqual(c["/nul"], { string_nul: 1 });
  assert.deepEqual(c["/bad"], { string_invalid_utf8: 1 });
  assert.deepEqual(c["/overlong"], { string_invalid_utf8: 1 });
  assert.deepEqual(c["/surrogate"], { string_invalid_utf8: 1 });
  assert.equal(c["/thai"], undefined, "valid non-ASCII UTF-8 is not an edge");
});

test("-0, NaN and both infinities; Int64 beyond 2^53", () => {
  const c = countersOf("census_edges");
  assert.deepEqual(c["/dz"], { double_negative_zero: 1 });
  assert.deepEqual(c["/dnan"], { double_nan: 1 });
  assert.deepEqual(c["/dpinf"], { double_positive_infinity: 1 });
  assert.deepEqual(c["/dninf"], { double_negative_infinity: 1 });
  assert.deepEqual(c["/big"], { int64_beyond_safe_integer: 1 });
});

test("Decimal128, with its NaN, infinity and -0", () => {
  const c = countersOf("census_edges");
  assert.deepEqual(c["/dec"], { decimal128: 1 });
  assert.deepEqual(c["/decnan"], { decimal128: 1, decimal128_nan: 1 });
  assert.deepEqual(c["/decinf"], { decimal128: 1, decimal128_infinity: 1 });
  assert.deepEqual(c["/decnz"], { decimal128: 1, decimal128_negative_zero: 1 });
});

test("the Int32 / Int64 / Double split at one path", () => {
  const n = at("census_edges", "/n");
  assert.deepEqual(n.counters, { numeric_type_split: 3 });
  assert.deepEqual(n.numeric_types, { double: 1, int: 1, long: 1 });
  // The withdraws code contract does not declare amount, and the fixture's
  // 52 undeclared handle names make its top level a <map>, so the CLI run
  // reports amount there; the 52 booleans are not numbers.
  const amount = at("withdraws", "/<map>");
  assert.deepEqual(amount.counters, { double_negative_zero: 1, numeric_type_split: 4 });
  assert.deepEqual(amount.numeric_types, { double: 2, int: 1, long: 1 });
  const balance = at("usermycashbacks", "/balance/*/amount");
  assert.deepEqual(balance.counters, { double_negative_zero: 1, numeric_type_split: 3 });
});

test("dates outside the JS range and outside the PG timestamptz range", () => {
  const c = countersOf("census_edges");
  assert.deepEqual(c["/d_js"], { date_outside_js_range: 1 });
  assert.deepEqual(c["/d_pg"], { date_outside_pg_range: 1 });
  assert.deepEqual(c["/d_both"], { date_outside_js_range: 1, date_outside_pg_range: 1 });
  assert.equal(c["/d_ok"], undefined);
});

test("Binary subtypes per path, with UUIDs of the wrong length", () => {
  assert.deepEqual(at("census_edges", "/uuid").binary_subtypes, { uuid: 1 });
  assert.deepEqual(at("census_edges", "/uuid").counters, { binary_non_generic_subtype: 1 });
  assert.deepEqual(at("census_edges", "/uuid_bad").counters, {
    binary_non_generic_subtype: 1,
    binary_uuid_bad_length: 1,
  });
  assert.deepEqual(at("census_edges", "/bin").binary_subtypes, { generic: 1 });
  assert.deepEqual(at("census_edges", "/bin").counters, {});
  assert.deepEqual(at("census_edges", "/udef").binary_subtypes, { user_defined: 1 });
  assert.deepEqual(at("census_edges", "/old").binary_subtypes, { binary_old: 1 });
});

test("regex flags per path, with unknown and out-of-order flags", () => {
  assert.deepEqual(at("census_edges", "/re").regex_flags, { flag_s: 1, flag_x: 1 });
  assert.deepEqual(at("census_edges", "/re").counters, {});
  assert.deepEqual(at("census_edges", "/re2").counters, { regex_flags_unordered: 1 });
  assert.deepEqual(at("census_edges", "/re3").counters, { regex_unknown_flag: 1 });
  assert.deepEqual(at("census_edges", "/re3").regex_flags, { flag_i: 1 });
});

test("uncommon and deprecated BSON types each count at their path", () => {
  const c = countersOf("census_edges");
  for (const pointer of ["/u", "/sym", "/js", "/jsws", "/dbp", "/ts", "/mn", "/mx"]) {
    assert.deepEqual(c[pointer], { uncommon_types: 1 }, pointer);
  }
});

test("an array whose stored keys are not 0, 1, 2, ...", () => {
  assert.deepEqual(countersOf("census_edges")["/arrbad/*"], { array_index_mismatch: 1 });
});

test("a non-ASCII tx_hash, which lower() cannot match as ICU strength 2", () => {
  // The non-ASCII value is not ASCII hex either; 0x-prefixed hex and '' pass.
  assert.deepEqual(countersOf("withdraws")["/tx_hash"], {
    tx_hash_non_ascii: 1,
    tx_hash_not_ascii_hex: 1,
  });
});

test("an ASCII tx_hash that is not hex, which plan §4's ci unique cannot assume", () => {
  assert.deepEqual(countersOf("census_edges")["/txHash"], { tx_hash_not_ascii_hex: 1 });
});

test("the maximum document size, the 8 MB alert and the HMAC id of the oversized document", () => {
  const edges = edgesOf("census_edges");
  assert.equal(edges.documents_over_8mb, 1);
  assert.equal(edges.documents_over_16mb, 0);
  assert.ok(edges.max_document_bytes > 8 * 1024 * 1024);
  const expected = hmacIdsFor(RUN_KEY)(`objectId:${"6510".padEnd(20, "0")}01ff`);
  assert.deepEqual(edges.oversized_document_ids, [expected]);
  assert.equal(edgesOf("users").documents_over_8mb, 0);
});

test("namespace and run totals add up every path counter", () => {
  const edges = edgesOf("census_edges");
  assert.equal(edges.counters.uncommon_types, 8);
  assert.equal(edges.counters.string_invalid_utf8, 3);
  assert.equal(edges.counters.documents_over_8mb, 1);
  assert.equal(result.sections.edges.totals.double_negative_zero, 3);
  assert.equal(result.sections.edges.totals.numeric_type_split, 10);
});

test("the malformed document is counted by the engine, not walked", () => {
  const ns = result.namespaces.find((n) => n.ns === `${FIXTURE_DB}.census_edges`);
  assert.deepEqual(ns.malformed, { "bad-boolean": 1 });
  assert.equal(result.blockers.malformed_documents, 1);
});

test("no edge census output holds a fixture value", () => {
  const text = JSON.stringify(result.sections.edges);
  for (const canary of CANARIES) {
    assert.ok(!text.includes(canary), `canary ${canary} leaked`);
  }
});
