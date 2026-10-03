// The synthetic archive is the census engine's only input until G1 and G2
// (#3029): every counter in plan §3 is proven on it, so this file proves the
// fixture itself. Duplicate names, invalid UTF-8, interior NUL and the exact
// IEEE-754 patterns cannot come from a JS object, so they are checked here as
// raw bytes, through the same walker and archive reader the census uses.
import assert from "node:assert/strict";
import test from "node:test";

import {
  BsonWalkError,
  validateDocument,
  walkDocument,
} from "../../../packages/data-model/src/bson-walk.ts";
import {
  archiveSource,
  readArchive,
} from "../../../packages/data-model/src/archive/index.ts";

import {
  CANARIES,
  FIXTURE_DB,
  OVERSIZED_DOCUMENT_BYTES,
  fixtureArchive,
  fixtureDocuments,
  fixtureNamespaces,
} from "./fixtures/synthetic-archive-writer.mjs";

const latin1 = (bytes) => Buffer.from(bytes).toString("latin1");

function documentsOf(ns) {
  return fixtureDocuments().filter((entry) => entry.ns === ns);
}

/** The raw name bytes of each top-level element, in stored order. */
function topLevelNames(raw) {
  return walkDocument(raw).map((el) => raw.subarray(el.nameStart, el.nameEnd));
}

function hasSubsequence(haystack, needle) {
  return latin1(haystack).includes(latin1(needle));
}

async function* once(bytes) {
  yield bytes;
}

test("the fixture spans the code-known collections, a view, a system and an unexpected database", () => {
  const names = fixtureNamespaces().map((ns) => `${ns.db}.${ns.collection}`);
  assert.deepEqual(names.sort(), [
    "admin.system.version",
    `${FIXTURE_DB}.census_edges`,
    `${FIXTURE_DB}.rate_limit_hits`,
    `${FIXTURE_DB}.usermycashbacks`,
    `${FIXTURE_DB}.users`,
    `${FIXTURE_DB}.users_view`,
    `${FIXTURE_DB}.withdraws`,
    "scratch.tmp",
  ]);
  const view = fixtureNamespaces().find((ns) => ns.collection === "users_view");
  assert.equal(view.type, "view");
  const counts = Object.fromEntries(
    names.map((ns) => [ns, documentsOf(ns).length]),
  );
  assert.deepEqual(counts, {
    "admin.system.version": 1,
    [`${FIXTURE_DB}.census_edges`]: 12,
    [`${FIXTURE_DB}.rate_limit_hits`]: 2,
    [`${FIXTURE_DB}.usermycashbacks`]: 3,
    [`${FIXTURE_DB}.users`]: 5,
    [`${FIXTURE_DB}.users_view`]: 0,
    [`${FIXTURE_DB}.withdraws`]: 4,
    "scratch.tmp": 1,
  });
});

test("every fixture document is well-formed except the one deliberate bad boolean", () => {
  const malformed = [];
  for (const { ns, raw } of fixtureDocuments()) {
    try {
      validateDocument(raw);
    } catch (error) {
      assert.ok(error instanceof BsonWalkError);
      malformed.push([ns, error.code]);
    }
  }
  assert.deepEqual(malformed, [[`${FIXTURE_DB}.census_edges`, "bad-boolean"]]);
});

test("the edge documents carry their edge cases byte-exactly", () => {
  const edges = documentsOf(`${FIXTURE_DB}.census_edges`)
    .map((d) => d.raw)
    .filter((raw) => {
      try {
        validateDocument(raw);
        return true;
      } catch {
        return false;
      }
    });
  const names = edges.flatMap(topLevelNames).map(latin1);

  // Two elements named "dup" in one document: impossible from a JS object.
  const withDup = edges.find((raw) =>
    topLevelNames(raw).some((name) => latin1(name) === "dup"),
  );
  assert.equal(
    topLevelNames(withDup).filter((name) => latin1(name) === "dup").length,
    2,
  );
  // An invalid UTF-8 name (C3 28) and a valid non-ASCII one (U+0E0A).
  assert.ok(names.includes(latin1([0xc3, 0x28])));
  assert.ok(names.includes(latin1([0xe0, 0xb8, 0x8a])));
  assert.ok(names.includes(""));
  assert.ok(names.includes("a.b") && names.includes("$weird"));

  const all = edges.map(latin1).join("");
  // Interior NUL inside a string value, and invalid UTF-8 values.
  assert.ok(all.includes(latin1([0x6c, 0x00, 0x6e, 0x75, 0x6c])));
  assert.ok(all.includes(latin1([0xff, 0xfe])));
  assert.ok(all.includes(latin1([0xc0, 0xaf])));
  assert.ok(all.includes(latin1([0xed, 0xa0, 0x80])));
  // -0 and a NaN with a payload, as their exact little-endian bit patterns.
  assert.ok(all.includes(latin1([0, 0, 0, 0, 0, 0, 0, 0x80])));
  assert.ok(all.includes(latin1([1, 0, 0, 0, 0, 0, 0xf8, 0x7f])));
  // Regex flags stored out of order, and an array whose second key is "2".
  assert.ok(all.includes("xs\u0000"));
  assert.ok(all.includes("2\u0000"));
});

test("the cross-document collisions really are across documents", () => {
  const edges = documentsOf(`${FIXTURE_DB}.census_edges`)
    .map((d) => d.raw)
    .filter((raw) => {
      try {
        validateDocument(raw);
        return true;
      } catch {
        return false;
      }
    });
  const holders = (name) =>
    edges
      .map((raw, i) => (topLevelNames(raw).some((n) => latin1(n) === name) ? i : -1))
      .filter((i) => i >= 0);
  // Each pair collides ignoring case, as a generated column, or once
  // truncated to 63 bytes, and its two names never share a document.
  for (const [a, b] of [
    ["dup", "DUP"],
    ["big", "big__t"],
    ["k".repeat(70), "k".repeat(64)],
  ]) {
    assert.equal(holders(a).length, 1, a);
    assert.equal(holders(b).length, 1, b);
    assert.notEqual(holders(a)[0], holders(b)[0], `${a.slice(0, 8)} and ${b.slice(0, 8)}`);
  }
});

test("one document is above the 8 MB alert line", () => {
  const sizes = fixtureDocuments().map((d) => d.raw.length);
  assert.equal(sizes.filter((size) => size > 8 * 1024 * 1024).length, 1);
  assert.ok(sizes.includes(OVERSIZED_DOCUMENT_BYTES));
  assert.ok(OVERSIZED_DOCUMENT_BYTES < 16 * 1024 * 1024);
});

test("a withdraws tx_hash carries a non-ASCII byte sequence", () => {
  const raws = documentsOf(`${FIXTURE_DB}.withdraws`).map((d) => d.raw);
  assert.ok(raws.some((raw) => hasSubsequence(raw, [0xef, 0xbc, 0x90])));
});

test("every canary occurs in the fixture, so a clean output proves something", () => {
  assert.ok(CANARIES.length >= 20, "the canary list must not be empty");
  const all = fixtureDocuments().map((d) => latin1(d.raw)).join("");
  for (const canary of CANARIES) {
    assert.ok(all.includes(canary), `canary ${canary} is not in the fixture`);
  }
});

test("the fixture archive reads back through the #3046 reader", async () => {
  for (const options of [{}, { gzip: true }]) {
    const kinds = { prelude: 0, document: 0, "namespace-eof": 0, oplog: 0 };
    let namespaces = 0;
    const events = readArchive(archiveSource(once(fixtureArchive(options))));
    for await (const event of events) {
      kinds[event.kind] += 1;
      if (event.kind === "prelude") namespaces = event.prelude.namespaces.length;
    }
    assert.deepEqual(kinds, {
      prelude: 1,
      document: 28,
      "namespace-eof": 7,
      oplog: 0,
    });
    assert.equal(namespaces, 8);
  }
});

test("the fixture bytes are deterministic", () => {
  const raws = () => fixtureDocuments().map((d) => d.raw);
  assert.deepEqual(raws(), raws());
});
