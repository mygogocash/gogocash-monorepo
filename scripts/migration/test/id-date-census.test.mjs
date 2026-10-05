// Scans 4 and 5 (#3029, plan §3): the `_id` and `*_id` type splits, checked
// against `$type` partial indexes, and the date census (BSON dates, string
// formats and their parse rate), over the synthetic archive. Both scans
// classify a field by its stored name, so a field the collection's code
// contract does not declare (reported as <key:undeclared>) is still an id
// path, a date path or a `$type` check's field.
import assert from "node:assert/strict";
import test from "node:test";

import {
  doc,
  int32,
  str,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

import { censusFromArchive } from "../census.mjs";
import { createCensus } from "../lib/engine.mjs";
import { idCensusScan } from "../lib/id-date-census.mjs";
import { pointerOf } from "../lib/walker.mjs";
import {
  CANARIES,
  FIXTURE_DB,
  fixtureArchive,
} from "./fixtures/synthetic-archive-writer.mjs";

async function* once(bytes) {
  yield bytes;
}

const result = await censusFromArchive(once(fixtureArchive()), {
  runKey: new Uint8Array(32).fill(13),
  expectedDatabases: [FIXTURE_DB],
});

function entryOf(section, collection, db = FIXTURE_DB) {
  const entry = result.sections[section].namespaces.find(
    (n) => n.ns === `${db}.${collection}`,
  );
  assert.ok(entry, `no ${section} entry for ${collection}`);
  return entry;
}

function at(entry, pointer, list = "paths") {
  const path = entry[list].find((p) => pointerOf(p.path) === pointer);
  assert.ok(path, `no ${list} entry ${pointer}`);
  return path;
}

test("_id types per namespace, with string ids split into 24-hex and other", () => {
  assert.deepEqual(entryOf("ids", "users").id_types, { objectId: 5 });
  const balances = entryOf("ids", "usermycashbacks");
  assert.deepEqual(balances.id_types, { objectId: 2, string: 1 });
  assert.equal(balances.id_string_hex24, 0);
  assert.equal(balances.id_missing, 0);
  assert.deepEqual(entryOf("ids", "census_edges").id_types, { objectId: 11 });
  assert.deepEqual(entryOf("ids", "tmp", "scratch").id_types, { objectId: 1 });
});

test("system databases are not walked, so they carry no id census", () => {
  assert.equal(
    result.sections.ids.namespaces.find((n) => n.ns.startsWith("admin.")),
    undefined,
  );
});

test("every *_id path gets an ObjectId / 24-hex string / other string split", () => {
  const userId = at(entryOf("ids", "withdraws"), "/user_id");
  assert.deepEqual(userId.types, { objectId: 2, string: 2 });
  assert.equal(userId.string_hex24, 1);
  assert.equal(userId.string_other, 1);
  // usermycashbacks.user_id is not in the collection's code contract.
  const balances = entryOf("ids", "usermycashbacks");
  assert.deepEqual(at(balances, "/<key:undeclared>").types, { objectId: 1, string: 1 });
  assert.equal(at(balances, "/<key:undeclared>").string_hex24, 1);
  assert.deepEqual(at(balances, "/balance/*/_id").types, { objectId: 3 });
  const linked = at(entryOf("ids", "users"), "/mycashback_linked_ids/*");
  assert.deepEqual(linked.types, { objectId: 4, string: 2 });
  assert.equal(linked.string_hex24, 2);
  assert.equal(
    entryOf("ids", "users").paths.find((p) => pointerOf(p.path) === "/_id"),
    undefined,
    "the top-level _id is reported as id_types",
  );
});

test("$type partial indexes are cross-checked against the observed types", () => {
  const withdraws = entryOf("ids", "withdraws");
  const userId = at(withdraws, "/user_id", "type_index_checks");
  assert.deepEqual(userId.index_types, ["objectId"]);
  assert.equal(userId.in_index_type, 2);
  assert.equal(userId.outside_index_type, 2);
  const txHash = at(withdraws, "/tx_hash", "type_index_checks");
  assert.deepEqual(txHash.index_types, ["string"]);
  assert.equal(txHash.in_index_type, 3);
  assert.equal(txHash.outside_index_type, 0);
  // users.phone is undeclared, so its values sit under <key:undeclared>;
  // the check still matches them by the stored name the index spells.
  const phone = at(entryOf("ids", "users"), "/phone", "type_index_checks");
  assert.deepEqual(phone.index_types, ["string"]);
  assert.equal(phone.in_index_type, 2);
  assert.equal(phone.outside_index_type, 1);
  assert.equal(entryOf("ids", "users").type_index_checks_not_evaluated, 0);
});

/** A one-scan census over hand-built documents and partial filters. */
function typeChecksOf(filters, docs) {
  const census = createCensus({
    runKey: new Uint8Array(32).fill(13),
    scans: [idCensusScan],
    options: { codeContracts: [] },
  });
  census.namespace("gogocash.things", {
    type: "collection",
    options: {},
    indexes: filters.map((partialFilterExpression, i) => ({
      key: { [`k${i}`]: 1 },
      name: `k${i}_1`,
      partialFilterExpression,
    })),
  });
  for (const raw of docs) census.push("gogocash.things", raw);
  const result = census.finish();
  return { entry: result.sections.ids.namespaces[0], blockers: result.blockers };
}

test("$type conditions under $or and nested $and are cross-checked too", () => {
  const { entry, blockers } = typeChecksOf(
    [
      { $or: [{ a: { $type: "string" } }, { $and: [{ b: { $type: "int" } }] }] },
      { $and: [{ $or: [{ c: { $type: ["int", "string"] } }] }] },
    ],
    [
      doc(str("a", "canary-a"), int32("b", 1), int32("c", 2)),
      doc(int32("a", 3), str("b", "canary-b"), str("c", "canary-c")),
    ],
  );
  const checks = Object.fromEntries(
    entry.type_index_checks.map((c) => [pointerOf(c.path), [c.in_index_type, c.outside_index_type]]),
  );
  assert.deepEqual(checks, { "/a": [1, 1], "/b": [1, 1], "/c": [2, 0] });
  assert.equal(entry.type_index_checks_not_evaluated, 0);
  assert.equal(blockers.type_index_checks_not_evaluated, 0);
});

test("a $type the scan does not walk is counted as not evaluated, never as checked", () => {
  const { entry, blockers } = typeChecksOf(
    [
      { $nor: [{ a: { $type: "string" } }] },
      { b: { $not: { $type: "string" } } },
      { c: { $type: "no-such-type" } },
      { d: { $type: "string" } },
    ],
    [doc(str("a", "canary-a"), str("b", "canary-b"), str("c", "canary-c"), str("d", "canary-d"))],
  );
  assert.deepEqual(
    entry.type_index_checks.map((c) => pointerOf(c.path)),
    ["/d"],
  );
  assert.equal(entry.type_index_checks_not_evaluated, 3);
  assert.equal(blockers.type_index_checks_not_evaluated, 3);
  assert.ok(!JSON.stringify(entry).includes("canary"));
});

test("BSON dates are counted per path", () => {
  assert.equal(at(entryOf("dates", "users"), "/createdAt").date, 3);
  assert.equal(at(entryOf("dates", "withdraws"), "/createdAt").date, 4);
  assert.equal(at(entryOf("dates", "rate_limit_hits"), "/expiresAt").date, 2);
  for (const pointer of ["/d_js", "/d_pg", "/d_both", "/d_ok"]) {
    assert.equal(at(entryOf("dates", "census_edges"), pointer).date, 1, pointer);
  }
});

test("string dates by format, with the parse rate", () => {
  // users.created_at is undeclared; its date-like stored name still makes
  // the epoch digits and the unparsable string count.
  const createdAt = at(entryOf("dates", "users"), "/<key:undeclared>");
  assert.deepEqual(createdAt.string_formats, {
    epoch_ms_digits: 1,
    iso8601_ms_z: 1,
    iso8601_offset: 1,
    iso8601_z: 1,
    other: 1,
  });
  assert.equal(createdAt.string_parsed, 4);
  assert.equal(createdAt.string_unparsed, 1);
  assert.equal(createdAt.date, 0);
});

test("an ISO date string under a name that does not look like a date is still found", () => {
  // usermycashbacks.label is undeclared.
  const label = at(entryOf("dates", "usermycashbacks"), "/<key:undeclared>");
  assert.deepEqual(label.string_formats, { date_only: 1 });
  assert.equal(label.string_parsed, 1);
});

test("plain strings under ordinary names are not date paths", () => {
  const pointers = entryOf("dates", "users").paths.map((p) => pointerOf(p.path));
  assert.ok(!pointers.includes("/email"));
  assert.ok(!pointers.includes("/nickname"));
});

test("no id or date census output holds a fixture value", () => {
  const text = JSON.stringify([result.sections.ids, result.sections.dates]);
  for (const canary of CANARIES) {
    assert.ok(!text.includes(canary), `canary ${canary} leaked`);
  }
});
