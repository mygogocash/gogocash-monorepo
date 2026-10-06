// Scan 2, the key census (#3029, plan §3): per path, the BSON type
// distribution, missing / null / '' / [] / {} presence counts, the longest
// array and the deepest nesting, over the synthetic archive. Two runs: the
// CLI's, where the committed code contracts decide which names print, and a
// run with no contracts at all, which exercises the fallback rules every
// uncontracted namespace gets. Value-like keys must arrive as <key:type>,
// undeclared names of a contracted collection as <key:undeclared> and
// map-like levels as <map>, never as the keys.
import assert from "node:assert/strict";
import test from "node:test";

import { censusFromArchive } from "../census.mjs";
import { createCensus } from "../lib/engine.mjs";
import { keyCensusScan } from "../lib/key-census.mjs";
import { pointerOf } from "../lib/walker.mjs";
import {
  CANARIES,
  CONTRACT_GUARDED_CANARIES,
  FIXTURE_DB,
  fixtureArchive,
  fixtureDocuments,
  fixtureNamespaces,
} from "./fixtures/synthetic-archive-writer.mjs";

async function* once(bytes) {
  yield bytes;
}

const RUN_KEY = new Uint8Array(32).fill(9);

const result = await censusFromArchive(once(fixtureArchive()), {
  runKey: RUN_KEY,
  expectedDatabases: [FIXTURE_DB],
});

/** The same fixture with no code contracts: every namespace takes the fallback. */
function fallbackCensus() {
  const census = createCensus({
    runKey: RUN_KEY,
    scans: [keyCensusScan],
    options: { expectedDatabases: [FIXTURE_DB], codeContracts: [] },
  });
  for (const ns of fixtureNamespaces()) {
    census.namespace(`${ns.db}.${ns.collection}`, { type: ns.type, options: {}, indexes: [] });
  }
  for (const { ns, raw } of fixtureDocuments()) census.push(ns, raw);
  return census.finish();
}

const fallback = fallbackCensus();

function keysOf(collection, record = fallback) {
  const entry = record.sections.keys.namespaces.find(
    (n) => n.ns === `${FIXTURE_DB}.${collection}`,
  );
  assert.ok(entry, `no key census for ${collection}`);
  return entry;
}

const contracted = (collection) => keysOf(collection, result);

function at(entry, pointer) {
  const path = entry.paths.find((p) => pointerOf(p.path) === pointer);
  assert.ok(path, `no path ${pointer}`);
  return path;
}

const presence = (overrides) => ({
  missing: 0,
  null: 0,
  empty_string: 0,
  empty_array: 0,
  empty_object: 0,
  value: 0,
  ...overrides,
});

test("missing, null, '' and a value are four different counts", () => {
  const users = keysOf("users");
  assert.equal(users.documents, 5);
  const nickname = at(users, "/nickname");
  assert.deepEqual(
    nickname.presence,
    presence({ missing: 2, null: 1, empty_string: 1, value: 1 }),
  );
  assert.deepEqual(nickname.types, { null: 1, string: 2 });
});

test("[] and {} are counted apart from a value and from missing", () => {
  const users = keysOf("users");
  assert.deepEqual(at(users, "/tags").presence, presence({ missing: 3, empty_array: 1, value: 1 }));
  assert.deepEqual(at(users, "/tags/*").types, { string: 1 });
  assert.deepEqual(at(users, "/tags/*").presence, presence({ value: 1 }));
  assert.deepEqual(at(users, "/profile").presence, presence({ missing: 3, empty_object: 1, value: 1 }));
  // Missing is relative to the documents that hold /profile as an object.
  assert.deepEqual(at(users, "/profile/city").presence, presence({ missing: 1, value: 1 }));
});

test("array elements are '*', with the longest array and the type split", () => {
  const users = keysOf("users");
  const linked = at(users, "/mycashback_linked_ids");
  assert.equal(linked.max_array_length, 2);
  assert.deepEqual(linked.presence, presence({ missing: 1, value: 4 }));
  assert.deepEqual(at(users, "/mycashback_linked_ids/*").types, { objectId: 4, string: 2 });

  const balances = keysOf("usermycashbacks");
  assert.deepEqual(at(balances, "/balance").presence, presence({ empty_array: 1, value: 2 }));
  assert.deepEqual(at(balances, "/balance/*/amount").types, { double: 2, int: 1 });
  assert.deepEqual(at(balances, "/balance/*/currency").presence, presence({ missing: 1, value: 2 }));
  assert.equal(at(balances, "/balance").max_depth, 2);
  assert.equal(balances.max_depth, 3);
});

test("value-like keys arrive as <key:type>, never as the key", () => {
  const settings = keysOf("users").paths
    .map((p) => pointerOf(p.path))
    .filter((pointer) => pointer.startsWith("/settings/"))
    .sort();
  assert.deepEqual(settings, [
    "/settings/<key:date>",
    "/settings/<key:digits>",
    "/settings/<key:e164>",
    "/settings/<key:email>",
    "/settings/<key:objectId>",
    "/settings/<key:opaque>",
    "/settings/<key:uuid>",
    "/settings/theme",
  ]);
});

test("more than 50 keys at a level, in one document or across many, is a <map>", () => {
  const users = keysOf("users");
  const byCode = at(users, "/byCode/<map>");
  assert.deepEqual(byCode.types, { int: 60 });
  assert.deepEqual(byCode.presence, presence({ value: 60 }));
  // 55 distinct keys, no document holding more than 30 of them.
  const refs = at(users, "/refs/<map>");
  assert.deepEqual(refs.types, { int: 55 });
  assert.deepEqual(refs.presence, presence({ value: 55 }));
  const pointers = users.paths.map((p) => pointerOf(p.path));
  assert.equal(pointers.filter((p) => p.startsWith("/refs/")).length, 1);
  assert.equal(pointers.filter((p) => p.startsWith("/byCode/")).length, 1);
});

test("duplicate field names count every element; presence counts each parent once", () => {
  const edges = keysOf("census_edges");
  const dup = at(edges, "/dup");
  assert.deepEqual(dup.types, { int: 2 });
  assert.deepEqual(dup.presence, presence({ missing: 10, value: 2 }));
  assert.equal(edges.documents, 11, "the malformed document is not walked");
});

test("paths are sorted, and no key census output holds a fixture value", () => {
  const users = contracted("users");
  const pointers = users.paths.map((p) => pointerOf(p.path));
  assert.deepEqual(pointers, [...pointers].sort());
  const text = JSON.stringify(result.sections.keys);
  for (const canary of CANARIES) {
    assert.ok(!text.includes(canary), `canary ${canary} leaked`);
  }
});

test("a contracted collection prints its declared names and nothing else", () => {
  // phone, name, tags, profile, created_at, refs, settings, nickname, byCode
  // and followers are not in the users code contract.
  assert.deepEqual(
    contracted("users").paths.map((p) => pointerOf(p.path)),
    [
      "/<key:undeclared>",
      "/<key:undeclared>/*",
      "/<key:undeclared>/<map>",
      "/_id",
      "/consent",
      "/consent/<map>",
      "/createdAt",
      "/email",
      "/mycashback_linked_ids",
      "/mycashback_linked_ids/*",
      "/referred_by",
    ],
  );
  const undeclared = at(contracted("users"), "/<key:undeclared>");
  assert.deepEqual(undeclared.types, { array: 2, long: 1, null: 1, object: 7, string: 10 });
  assert.deepEqual(
    undeclared.presence,
    presence({ null: 1, empty_string: 1, empty_array: 1, empty_object: 1, value: 17 }),
  );
});

test("a declared Mixed path is a <map>; a declared subdocument's other keys are <key:undeclared>", () => {
  // users.consent is Mixed: its handle keys are a map, whatever their number.
  assert.deepEqual(at(contracted("users"), "/consent/<map>").types, { int: 2 });
  const balances = contracted("usermycashbacks");
  assert.deepEqual(at(balances, "/metadata/firstTimeBonusAmount").types, { double: 1 });
  assert.deepEqual(at(balances, "/metadata/<key:undeclared>").types, { int: 1 });
  assert.deepEqual(
    balances.paths.map((p) => pointerOf(p.path)).filter((p) => p.startsWith("/metadata/")),
    ["/metadata/<key:undeclared>", "/metadata/firstTimeBonusAmount"],
  );
});

test("more than 50 undeclared top-level names across documents are a <map>; declared columns stay", () => {
  const withdraws = contracted("withdraws");
  assert.deepEqual(
    withdraws.paths.map((p) => pointerOf(p.path)),
    [
      "/<map>",
      "/_id",
      "/authorization_amount_atomic",
      "/createdAt",
      "/currency",
      "/tx_hash",
      "/user_id",
    ],
  );
  // 52 handle names (13 per withdraw) and the undeclared amount.
  assert.deepEqual(at(withdraws, "/<map>").types, { bool: 52, double: 2, int: 1, long: 1 });
});

test("without contracts the fallback keeps every fixture value out except schema-like data names", () => {
  // CONTRACT_GUARDED_CANARIES read like schema; only a code contract can tell
  // them from field names (plan §3 scan 2), which is the fallback's limit.
  const text = JSON.stringify(fallback.sections.keys);
  const guarded = new Set(CONTRACT_GUARDED_CANARIES);
  for (const canary of CANARIES.filter((c) => !guarded.has(c))) {
    assert.ok(!text.includes(canary), `canary ${canary} leaked`);
  }
});
