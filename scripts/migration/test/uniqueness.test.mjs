// Scan 6, uniqueness (#3029, plan §3 and §4): duplicates against every live
// and intended unique, keyed by type class plus canonical value (lowercase
// for a case-insensitive collation), and the mycashback_linked_ids
// normalisation new ObjectId(String(v)).toHexString() with its (a) same-type,
// (b) cross-type and (c) cross-user counts. Every expected count below is
// derived by hand from the documents it runs on.
import assert from "node:assert/strict";
import test from "node:test";

import { BSON_TYPE, walkDocument } from "../../../packages/data-model/src/bson-walk.ts";
import {
  arr,
  ascii,
  bool,
  decimal128,
  doc,
  double,
  int32,
  int64,
  nul,
  objectId,
  str,
  sub,
  symbol,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

import { SCANS, censusFromArchive } from "../census.mjs";
import { createCensus } from "../lib/engine.mjs";
import { hmacIdsFor } from "../lib/hmac-ids.mjs";
import { renderReport } from "../lib/reporter.mjs";
import {
  createUniquenessScan,
  linkedIdKey,
  loadCodeUniques,
  uniqueMembership,
} from "../lib/uniqueness.mjs";
import { pointerOf } from "../lib/walker.mjs";
import {
  CANARIES,
  FIXTURE_DB,
  fixtureArchive,
  fixtureDocuments,
} from "./fixtures/synthetic-archive-writer.mjs";

const RUN_KEY = new Uint8Array(32).fill(17);
const hmac = hmacIdsFor(RUN_KEY);

/** The fixture's synthetic ObjectId layout: 0x65 0x10, eight zero bytes, then n as two bytes. */
const oid = (n) => Uint8Array.from([0x65, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, (n >> 8) & 0xff, n & 0xff]);
const oidHex = (n) => Buffer.from(oid(n)).toString("hex");
/** The per-run HMAC id of the document whose `_id` is oid(n). */
const idOf = (n) => hmac(`objectId:${oidHex(n)}`);

async function* once(bytes) {
  yield bytes;
}

/**
 * Intended uniques exactly as the committed code contracts declare them
 * (#3044), pinned here so the fixture counts do not move when the code does.
 */
const INTENDED = [
  {
    collection: "users",
    name: "uniq_user_mycashback_linked_id",
    key: [["mycashback_linked_ids", 1]],
    unique: true,
    sparse: false,
    partialFilterExpression: { "mycashback_linked_ids.0": { $exists: true } },
  },
  {
    collection: "withdraws",
    name: "uniq_withdraw_tx_hash_ci",
    key: [["tx_hash", 1]],
    unique: true,
    sparse: false,
    partialFilterExpression: { tx_hash: { $exists: true, $type: "string", $gt: "" } },
    collation: { locale: "en", strength: 2 },
  },
];

const result = await censusFromArchive(once(fixtureArchive()), {
  runKey: RUN_KEY,
  expectedDatabases: [FIXTURE_DB],
  scans: [...SCANS.filter((s) => s.id !== "uniqueness"), createUniquenessScan({ intended: INTENDED })],
});
const section = result.sections.uniqueness;

function linksOf(ns) {
  const entry = section.mycashback_links.find((n) => n.ns === ns);
  assert.ok(entry, `no mycashback_links entry for ${ns}`);
  return entry;
}

function checksOf(sectionValue, ns) {
  const entry = sectionValue.namespaces.find((n) => n.ns === ns);
  assert.ok(entry, `no uniqueness entry for ${ns}`);
  return entry.checks;
}

/** The one check over `pointers` (JSON Pointers of its key fields) from `source`. */
function checkOf(checks, pointers, source) {
  const found = checks.filter(
    (c) =>
      c.source === source &&
      c.fields.map((f) => pointerOf(f.path)).join(",") === pointers.join(","),
  );
  assert.equal(found.length, 1, `checks over ${pointers} from ${source}`);
  return found[0];
}

/** A census of hand-built namespaces, through the engine, with no code uniques. */
function censusOf(namespaces, scan = createUniquenessScan({ intended: [] })) {
  const census = createCensus({
    runKey: RUN_KEY,
    scans: [scan],
    options: { expectedDatabases: ["gogocash"] },
  });
  for (const { ns, indexes } of namespaces) {
    census.namespace(ns, { type: "collection", options: {}, indexes });
  }
  for (const { ns, docs } of namespaces) for (const raw of docs) census.push(ns, raw);
  return census.finish();
}

/** Decimal128 bytes from a coefficient and an exponent (BID, little-endian). */
function decimalBytes(coefficient, exponent) {
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, coefficient, true);
  view.setBigUint64(8, BigInt(exponent + 6176) << 49n, true);
  return out;
}

test("mycashback_linked_ids: (a) same-type, (b) cross-type and (c) cross-user counts are 1, 1 and 1", () => {
  const links = linksOf(`${FIXTURE_DB}.users`);
  assert.equal(links.users, 5);
  assert.equal(links.users_with_links, 4);
  assert.equal(links.items, 6);
  assert.deepEqual(links.item_types, { objectId: 4, string: 2 });
  assert.equal(links.null_items, 0);
  assert.equal(links.invalid_items, 0);
  assert.equal(links.unverified_items, 0);
  assert.equal(links.not_array, 0);
  assert.deepEqual(links.same_type_repeats, { items: 1, users: 1 });
  assert.deepEqual(links.cross_type_repeats, { items: 1, users: 1 });
  assert.deepEqual(links.cross_user_collisions, {
    ids: 1,
    users: 2,
    exact_key: 0,
    normalised_only: 1,
  });
});

test("each cross-user collision is a money-risk ticket of HMAC ids and counts only", () => {
  const links = linksOf(`${FIXTURE_DB}.users`);
  assert.deepEqual(links.tickets, [
    {
      risk: "money",
      mycashback_id: idOf(103),
      documents: 2,
      ids: [idOf(3), idOf(4)],
      ids_omitted: 0,
    },
  ]);
  assert.equal(links.tickets_omitted, 0);
  assert.equal(section.ticket_counts.money_risk, 1);
});

test("the type-sensitive unique on mycashback_linked_ids sees none of the three", () => {
  const users = checksOf(section, `${FIXTURE_DB}.users`);
  const linked = checkOf(users, ["/mycashback_linked_ids"], "code");
  assert.deepEqual(linked.index, { segments: ["uniq_user_mycashback_linked_id"] });
  assert.deepEqual(linked.options, ["partial"]);
  assert.equal(linked.status, "evaluated");
  assert.equal(linked.indexed_documents, 4);
  assert.equal(linked.duplicate_keys, 0);
  assert.equal(linked.duplicate_documents, 0);
  // Keys are distinct per document: user 1 holds ObjectId 101 twice.
  assert.deepEqual(linked.fields[0].key_classes, { objectId: 3, string: 2 });
  assert.deepEqual(linked.tickets, []);
});

test("live sparse and partial uniques count only the documents Mongo indexes", () => {
  const users = checksOf(section, `${FIXTURE_DB}.users`);
  const email = checkOf(users, ["/email"], "live");
  assert.deepEqual(email.index, { segments: ["email_1"] });
  assert.deepEqual(email.options, ["sparse"]);
  assert.equal(email.indexed_documents, 3);
  assert.equal(email.duplicate_keys, 0);
  assert.deepEqual(email.fields[0].key_classes, { string: 3 });
  const phone = checkOf(users, ["/phone"], "live");
  assert.deepEqual(phone.options, ["partial"]);
  // The Int64 phone of the fifth user is outside { $type: "string" }.
  assert.equal(phone.indexed_documents, 2);
  assert.deepEqual(phone.fields[0].key_classes, { string: 2 });
});

test("a case-insensitive unique counts its non-ASCII keys; live and code filters are checked apart", () => {
  const withdraws = checksOf(section, `${FIXTURE_DB}.withdraws`);
  for (const source of ["live", "code"]) {
    const txHash = checkOf(withdraws, ["/tx_hash"], source);
    assert.deepEqual(txHash.options, ["case_insensitive", "partial"], source);
    // '' fails $gt: '' and the fourth withdraw has no tx_hash.
    assert.equal(txHash.indexed_documents, 2, source);
    assert.equal(txHash.ci_non_ascii_keys, 1, source);
    assert.equal(txHash.duplicate_keys, 0, source);
  }
});

test("only namespaces with a unique index and documents get checks", () => {
  assert.deepEqual(
    section.namespaces.map((n) => n.ns),
    [`${FIXTURE_DB}.users`, `${FIXTURE_DB}.withdraws`],
  );
  assert.equal(section.blockers.unique_checks_not_evaluated, 0);
});

test("linkedIdKey matches the resolver's new ObjectId(String(v)).toHexString()", async () => {
  const { resolveLinkedMyCashbackIds } =
    await import("../../../apps/api/src/user/mycashback-link.ts");
  const { deserialize } = (await import("mongoose")).default.mongo.BSON;
  const edgeCases = doc(
    objectId("_id", oid(9)),
    arr(
      "mycashback_linked_ids",
      (i) => str(i, oidHex(104).toUpperCase()),
      (i) => str(i, "6510abcdef12"),
      (i) => str(i, "canary-not-an-id-0000000"),
      (i) => str(i, `${oidHex(107)} `),
      (i) => int32(i, 5),
      (i) => double(i, 1.5),
      (i) => bool(i, 1),
      (i) => nul(i),
      (i) => symbol(i, oidHex(105)),
      (i) => objectId(i, oid(106)),
    ),
  );
  const userDocs = fixtureDocuments()
    .filter((d) => d.ns === `${FIXTURE_DB}.users`)
    .map((d) => d.raw);
  let compared = 0;
  for (const raw of [...userDocs, edgeCases]) {
    const field = walkDocument(raw).find(
      (el) =>
        Buffer.from(raw.subarray(el.nameStart, el.nameEnd)).toString() === "mycashback_linked_ids",
    );
    const actual = new Set();
    if (field?.type === BSON_TYPE.array) {
      for (const item of walkDocument(raw, field.valueStart, 1)) {
        const { status, key } = linkedIdKey({ bytes: raw, ...item });
        if (status === "valid") actual.add(Buffer.from(key, "latin1").toString("hex"));
        compared += 1;
      }
    }
    const expected = new Set(
      resolveLinkedMyCashbackIds(deserialize(raw)).map((id) => id.toHexString()),
    );
    assert.deepEqual(actual, expected);
  }
  assert.equal(compared, 16);
});

test("linkedIdKey flags the types whose String() form the census does not reproduce", () => {
  const raw = doc(
    arr(
      "x",
      (i) => decimal128(i, decimalBytes(150n, -2)),
      (i) => sub(i),
    ),
  );
  const items = walkDocument(raw, walkDocument(raw)[0].valueStart, 1);
  assert.deepEqual(
    items.map((item) => linkedIdKey({ bytes: raw, ...item }).status),
    ["unverified", "invalid"],
  );
});

test("the committed code contracts supply the intended uniques", () => {
  const intended = loadCodeUniques();
  assert.ok(intended.length > 100, `only ${intended.length} code uniques`);
  assert.ok(intended.every((spec) => spec.unique === true));
  const linked = intended.find((s) => s.name === "uniq_user_mycashback_linked_id");
  assert.equal(linked.collection, "users");
  assert.deepEqual(linked.partialFilterExpression, {
    "mycashback_linked_ids.0": { $exists: true },
  });
  const txHash = intended.find((s) => s.name === "uniq_withdraw_tx_hash_ci");
  assert.equal(txHash.collection, "withdraws");
  assert.equal(txHash.collation.strength, 2);
});

test("the default scan applies the committed code uniques and stays value-free", async () => {
  const full = await censusFromArchive(once(fixtureArchive()), {
    runKey: RUN_KEY,
    expectedDatabases: [FIXTURE_DB],
    scans: SCANS,
  });
  const users = checksOf(full.sections.uniqueness, `${FIXTURE_DB}.users`);
  const linked = checkOf(users, ["/mycashback_linked_ids"], "code");
  assert.equal(linked.indexed_documents, 4);
  // id_firebase_1 is a plain unique, so the five users without one share the null key.
  const firebase = checkOf(users, ["/id_firebase"], "code");
  assert.equal(firebase.duplicate_keys, 1);
  assert.equal(firebase.duplicate_documents, 5);
  const { json, markdown } = renderReport(full);
  for (const canary of CANARIES) {
    assert.ok(!json.includes(canary) && !markdown.includes(canary), `canary ${canary} leaked`);
  }
});

test("numbers are one type class keyed by the shortest decimal; '5' is a string", () => {
  const n = (k) => objectId("_id", oid(k));
  const out = censusOf([
    {
      ns: "gogocash.codes",
      indexes: [{ key: { code: 1 }, name: "code_1", unique: true }],
      docs: [
        doc(n(1), int32("code", 5)),
        doc(n(2), double("code", 5)),
        doc(n(3), int64("code", 5n)),
        doc(n(4), str("code", "5")),
        doc(n(5), double("code", 0.1 + 0.2)),
        doc(n(6), decimal128("code", decimalBytes(150n, -2))),
        doc(n(7), double("code", 1.5)),
        doc(n(8), double("code", -0)),
        doc(n(9), int32("code", 0)),
      ],
    },
  ]);
  const [check] = checksOf(out.sections.uniqueness, "gogocash.codes");
  assert.equal(check.indexed_documents, 9);
  assert.equal(check.duplicate_keys, 3);
  assert.equal(check.duplicate_documents, 7);
  assert.deepEqual(check.fields[0].key_classes, { number: 8, string: 1 });
  assert.deepEqual(check.tickets, [
    { documents: 3, ids: [idOf(1), idOf(2), idOf(3)], ids_omitted: 0 },
    { documents: 2, ids: [idOf(6), idOf(7)], ids_omitted: 0 },
    { documents: 2, ids: [idOf(8), idOf(9)], ids_omitted: 0 },
  ]);
  assert.equal(out.sections.uniqueness.ticket_counts.duplicate, 3);
});

test("missing and null share a key in a plain unique; a sparse unique skips only missing", () => {
  const n = (k) => objectId("_id", oid(k));
  const out = censusOf([
    {
      ns: "gogocash.handles",
      indexes: [
        { key: { handle: 1 }, name: "handle_1", unique: true },
        { key: { alias: 1 }, name: "alias_1", unique: true, sparse: true },
      ],
      docs: [
        doc(n(1), nul("handle")),
        doc(n(2)),
        doc(n(3), str("handle", "canary-handle"), nul("alias")),
        doc(n(4), nul("alias")),
        doc(n(5), str("alias", "canary-alias")),
      ],
    },
  ]);
  const checks = checksOf(out.sections.uniqueness, "gogocash.handles");
  const handle = checkOf(checks, ["/handle"], "live");
  assert.equal(handle.indexed_documents, 5);
  assert.deepEqual(handle.fields[0].key_classes, { null: 4, string: 1 });
  assert.deepEqual(handle.tickets, [
    { documents: 4, ids: [idOf(1), idOf(2), idOf(4), idOf(5)], ids_omitted: 0 },
  ]);
  const alias = checkOf(checks, ["/alias"], "live");
  assert.equal(alias.indexed_documents, 3);
  assert.deepEqual(alias.fields[0].key_classes, { null: 2, string: 1 });
  assert.deepEqual(alias.tickets, [{ documents: 2, ids: [idOf(3), idOf(4)], ids_omitted: 0 }]);
});

test("a case-insensitive unique catches the case variants a binary one misses", () => {
  const n = (k) => objectId("_id", oid(k));
  const out = censusOf([
    {
      ns: "gogocash.contacts",
      indexes: [
        { key: { email: 1 }, name: "email_1", unique: true },
        {
          key: { email: 1 },
          name: "email_ci",
          unique: true,
          collation: { locale: "en", strength: 2 },
        },
      ],
      docs: [
        doc(n(1), str("email", "Canary.Dup@Example.invalid")),
        doc(n(2), str("email", "canary.dup@example.invalid")),
        doc(n(3), str("email", "canary.other@example.invalid")),
        // U+00E9 as UTF-8: a key lower() cannot fold the way ICU does.
        doc(n(4), str("email", [...ascii("canary"), 0xc3, 0xa9, ...ascii("@example.invalid")])),
      ],
    },
  ]);
  const checks = checksOf(out.sections.uniqueness, "gogocash.contacts");
  const binary = checks.find((c) => c.index.segments[0] === "email_1");
  assert.equal(binary.duplicate_keys, 0);
  assert.equal(binary.ci_non_ascii_keys, 0);
  const ci = checks.find((c) => c.index.segments[0] === "email_ci");
  assert.deepEqual(ci.options, ["case_insensitive"]);
  assert.equal(ci.duplicate_keys, 1);
  assert.equal(ci.ci_non_ascii_keys, 1);
  assert.deepEqual(ci.tickets, [{ documents: 2, ids: [idOf(1), idOf(2)], ids_omitted: 0 }]);
});

test("a multikey unique keys each distinct item; repeats inside one document never collide", () => {
  const n = (k) => objectId("_id", oid(k));
  const out = censusOf([
    {
      ns: "gogocash.tagsets",
      indexes: [{ key: { tags: 1 }, name: "tags_1", unique: true }],
      docs: [
        doc(
          n(1),
          arr(
            "tags",
            (i) => str(i, "t1"),
            (i) => str(i, "t1"),
          ),
        ),
        doc(
          n(2),
          arr("tags", (i) => str(i, "t2")),
        ),
        doc(
          n(3),
          arr(
            "tags",
            (i) => str(i, "t2"),
            (i) => str(i, "t3"),
          ),
        ),
        doc(n(4), arr("tags")),
        doc(n(5), arr("tags")),
      ],
    },
  ]);
  const [check] = checksOf(out.sections.uniqueness, "gogocash.tagsets");
  assert.equal(check.indexed_documents, 5);
  assert.equal(check.duplicate_keys, 2);
  assert.equal(check.duplicate_documents, 4);
  assert.deepEqual(check.fields[0].key_classes, { empty_array: 2, string: 4 });
  assert.deepEqual(check.tickets, [
    { documents: 2, ids: [idOf(2), idOf(3)], ids_omitted: 0 },
    { documents: 2, ids: [idOf(4), idOf(5)], ids_omitted: 0 },
  ]);
});

test("a compound unique combines its fields, and parallel arrays are counted, not indexed", () => {
  const n = (k) => objectId("_id", oid(k));
  const out = censusOf([
    {
      ns: "gogocash.pairs",
      indexes: [{ key: { a: 1, "b.c": -1 }, name: "a_1_b.c_-1", unique: true }],
      docs: [
        doc(n(1), int32("a", 1), sub("b", str("c", "x"))),
        doc(n(2), int64("a", 1n), sub("b", str("c", "x"))),
        doc(n(3), int32("a", 1), sub("b", str("c", "y"))),
        doc(
          n(4),
          arr(
            "a",
            (i) => int32(i, 1),
            (i) => int32(i, 2),
          ),
          sub(
            "b",
            arr(
              "c",
              (i) => str(i, "x"),
              (i) => str(i, "z"),
            ),
          ),
        ),
        doc(
          n(5),
          arr(
            "a",
            (i) => int32(i, 1),
            (i) => int32(i, 2),
          ),
          sub("b", str("c", "x")),
        ),
      ],
    },
  ]);
  const [check] = checksOf(out.sections.uniqueness, "gogocash.pairs");
  assert.deepEqual(
    check.fields.map((f) => pointerOf(f.path)),
    ["/a", "/b/c"],
  );
  assert.equal(check.parallel_arrays, 1);
  assert.equal(check.indexed_documents, 4);
  assert.equal(check.duplicate_keys, 1);
  assert.deepEqual(check.fields[0].key_classes, { number: 5 });
  assert.deepEqual(check.fields[1].key_classes, { string: 4 });
  assert.deepEqual(check.tickets, [
    { documents: 3, ids: [idOf(1), idOf(2), idOf(5)], ids_omitted: 0 },
  ]);
});

test("a compound unique whose fields share one array keys each item's tuple; parallel arrays block", () => {
  const n = (k) => objectId("_id", oid(k));
  const item = (...elements) => (i) => sub(i, ...elements);
  const out = censusOf([
    {
      ns: "gogocash.carts",
      indexes: [{ key: { "items.a": 1, "items.b": 1 }, name: "items.a_1_items.b_1", unique: true }],
      docs: [
        // One key per item, (1, x) and (2, y): never the cross product (1, y).
        doc(n(1), arr("items", item(int32("a", 1), str("b", "x")), item(int32("a", 2), str("b", "y")))),
        // (1, y) is not a key of document 1, so it is no duplicate.
        doc(n(2), arr("items", item(int32("a", 1), str("b", "y")))),
        // (2, y) is: the same tuple as document 1's second item.
        doc(n(3), arr("items", item(int64("a", 2n), str("b", "y")))),
        // A field an item lacks keys as null in that item's tuple:
        // (null, x) and (3, null), never (3, x).
        doc(n(4), arr("items", item(str("b", "x")), item(int32("a", 3)))),
        doc(n(5), arr("items", item(int32("a", 3), str("b", "x")))),
      ],
    },
    {
      ns: "gogocash.mixed",
      indexes: [{ key: { tags: 1, "items.a": 1 }, name: "tags_1_items.a_1", unique: true }],
      docs: [
        // Two different arrays: mongod refuses the document, even with one
        // item each.
        doc(n(6), arr("tags", (i) => str(i, "canary-tag")), arr("items", item(int32("a", 1)))),
        doc(n(7), str("tags", "t"), arr("items", item(int32("a", 1)), item(int32("a", 2)))),
      ],
    },
  ]);
  const [shared] = checksOf(out.sections.uniqueness, "gogocash.carts");
  assert.equal(shared.parallel_arrays, 0);
  assert.equal(shared.indexed_documents, 5);
  assert.equal(shared.duplicate_keys, 1);
  assert.deepEqual(shared.fields[0].key_classes, { null: 1, number: 6 });
  assert.deepEqual(shared.tickets, [{ documents: 2, ids: [idOf(1), idOf(3)], ids_omitted: 0 }]);
  const [parallel] = checksOf(out.sections.uniqueness, "gogocash.mixed");
  assert.equal(parallel.parallel_arrays, 1);
  assert.equal(parallel.indexed_documents, 1);
  assert.equal(out.sections.uniqueness.blockers.unique_checks_with_parallel_arrays, 1);
  assert.equal(out.blockers.unique_checks_with_parallel_arrays, 1);
});

test("a key path through an array of subdocuments keys each item; only indexed documents count", () => {
  const n = (k) => objectId("_id", oid(k));
  const out = censusOf([
    {
      ns: "gogocash.orders",
      indexes: [
        {
          key: { "items.sku": 1 },
          name: "items.sku_1",
          unique: true,
          collation: { locale: "en", strength: 2 },
          partialFilterExpression: { open: true },
        },
      ],
      docs: [
        doc(
          n(1),
          bool("open", 1),
          arr(
            "items",
            (i) => sub(i, str("sku", "A")),
            (i) => sub(i, str("sku", "b")),
          ),
        ),
        doc(
          n(2),
          bool("open", 1),
          arr("items", (i) => sub(i, str("sku", "a"))),
        ),
        doc(n(3), bool("open", 1), sub("items", str("sku", "c"))),
        // Not indexed: neither its array nor its non-ASCII key may count.
        doc(
          n(4),
          arr("items", (i) => sub(i, str("sku", [0xc3, 0xa9]))),
        ),
      ],
    },
  ]);
  const [check] = checksOf(out.sections.uniqueness, "gogocash.orders");
  assert.equal(check.indexed_documents, 3);
  assert.equal(check.array_traversals, 2);
  assert.equal(check.ci_non_ascii_keys, 0);
  assert.deepEqual(check.fields[0].key_classes, { string: 4 });
  assert.deepEqual(check.tickets, [{ documents: 2, ids: [idOf(1), idOf(2)], ids_omitted: 0 }]);
});

test("partial filters: $in, equality with $ne, and $or through a dotted path", () => {
  const n = (k) => objectId("_id", oid(k));
  const out = censusOf([
    {
      ns: "gogocash.jobs",
      indexes: [
        {
          key: { kind: 1 },
          name: "kind_inflight",
          unique: true,
          partialFilterExpression: { status: { $in: ["queued", "running"] } },
        },
        {
          key: { channel: 1, target: 1 },
          name: "live_claim",
          unique: true,
          partialFilterExpression: { verified: false, otpHash: { $ne: "consumed" } },
        },
        {
          key: { ref: 1 },
          name: "ref_flagged",
          unique: true,
          partialFilterExpression: { $or: [{ kind: "a" }, { "meta.flag": { $exists: true } }] },
        },
      ],
      docs: [
        doc(n(1), str("kind", "k"), str("status", "queued")),
        doc(n(2), str("kind", "k"), str("status", "running")),
        doc(n(3), str("kind", "k"), str("status", "done")),
        doc(n(4), str("kind", "k")),
        doc(
          n(5),
          str("channel", "sms"),
          str("target", "canary-target"),
          bool("verified", 0),
          str("otpHash", "h1"),
        ),
        doc(n(6), str("channel", "sms"), str("target", "canary-target"), bool("verified", 0)),
        doc(
          n(7),
          str("channel", "sms"),
          str("target", "canary-target"),
          bool("verified", 0),
          str("otpHash", "consumed"),
        ),
        doc(n(8), str("channel", "sms"), str("target", "canary-target"), bool("verified", 1)),
        doc(n(9), str("ref", "r"), str("kind", "a")),
        doc(n(10), str("ref", "r"), sub("meta", int32("flag", 1))),
        doc(n(11), str("ref", "r")),
      ],
    },
  ]);
  const checks = checksOf(out.sections.uniqueness, "gogocash.jobs");
  const byName = (name) => checks.find((c) => c.index.segments[0] === name);
  const inflight = byName("kind_inflight");
  assert.equal(inflight.indexed_documents, 2);
  assert.deepEqual(inflight.tickets, [{ documents: 2, ids: [idOf(1), idOf(2)], ids_omitted: 0 }]);
  const claim = byName("live_claim");
  // $ne matches a missing otpHash; equality to false excludes verified: true.
  assert.equal(claim.indexed_documents, 2);
  assert.deepEqual(claim.tickets, [{ documents: 2, ids: [idOf(5), idOf(6)], ids_omitted: 0 }]);
  const flagged = byName("ref_flagged");
  assert.equal(flagged.indexed_documents, 2);
  assert.deepEqual(flagged.tickets, [{ documents: 2, ids: [idOf(9), idOf(10)], ids_omitted: 0 }]);
});

test("a filter the census cannot evaluate is reported as not evaluated, and blocks", () => {
  const out = censusOf([
    {
      ns: "gogocash.odd",
      indexes: [
        {
          key: { name: 1 },
          name: "name_re",
          unique: true,
          partialFilterExpression: { name: { $regex: "^a" } },
        },
      ],
      docs: [doc(objectId("_id", oid(1)), str("name", "canary-name"))],
    },
  ]);
  const [check] = checksOf(out.sections.uniqueness, "gogocash.odd");
  assert.equal(check.status, "not_evaluated");
  assert.equal(check.reason, "unsupported_filter");
  assert.equal(check.indexed_documents, undefined);
  assert.equal(out.sections.uniqueness.blockers.unique_checks_not_evaluated, 1);
  assert.equal(out.blockers.unique_checks_not_evaluated, 1);
});

test("uniqueMembership decides which documents mongod indexes, as the census does", () => {
  const n = (k) => objectId("_id", oid(k));
  // Sparse: a missing field is left out, an explicit null is indexed.
  const sparse = uniqueMembership({ name: "uniq_phone", key: [["phone", 1]], sparse: true });
  assert.equal(sparse.reason, null);
  assert.equal(sparse.indexes(doc(n(1))), "not-indexed");
  assert.equal(sparse.indexes(doc(n(2), nul("phone"))), "indexed");
  assert.equal(sparse.indexes(doc(n(3), str("phone", "p"))), "indexed");
  // { $type: "string", $gt: "" }: an empty string and a number are left out.
  const nonEmpty = uniqueMembership({
    name: "uniq_code",
    key: [["code", 1]],
    sparse: false,
    partialFilterExpression: { code: { $type: "string", $gt: "" } },
  });
  assert.equal(nonEmpty.reason, null);
  assert.equal(nonEmpty.indexes(doc(n(4), str("code", ""))), "not-indexed");
  assert.equal(nonEmpty.indexes(doc(n(5), int32("code", 5))), "not-indexed");
  assert.equal(nonEmpty.indexes(doc(n(6))), "not-indexed");
  assert.equal(nonEmpty.indexes(doc(n(7), str("code", "a"))), "indexed");
  // $in on another field than the key.
  const inflight = uniqueMembership({
    name: "uniq_inflight",
    key: [["kind", 1]],
    sparse: false,
    partialFilterExpression: { status: { $in: ["queued", "running"] } },
  });
  assert.equal(inflight.indexes(doc(n(8), str("kind", "k"), str("status", "queued"))), "indexed");
  assert.equal(inflight.indexes(doc(n(9), str("kind", "k"), str("status", "done"))), "not-indexed");
  assert.equal(inflight.indexes(doc(n(10), str("kind", "k"))), "not-indexed");
  // Boolean equality.
  const active = uniqueMembership({
    name: "uniq_identity",
    key: [["provider", 1]],
    sparse: false,
    partialFilterExpression: { released: false },
  });
  assert.equal(active.indexes(doc(n(11), bool("released", 0))), "indexed");
  assert.equal(active.indexes(doc(n(12), bool("released", 1))), "not-indexed");
  assert.equal(active.indexes(doc(n(13))), "not-indexed");
  // A compound sparse unique indexes a document with any one field present.
  const pair = uniqueMembership({ name: "uniq_pair", key: [["a", 1], ["b", 1]], sparse: true });
  assert.equal(pair.indexes(doc(n(14), str("b", "x"))), "indexed");
  assert.equal(pair.indexes(doc(n(15), str("a", "x"))), "indexed");
  assert.equal(pair.indexes(doc(n(16))), "not-indexed");
  // Two fields through different arrays: mongod refuses the document.
  const parallel = uniqueMembership({ name: "uniq_ab", key: [["a", 1], ["b", 1]], sparse: false });
  assert.equal(
    parallel.indexes(
      doc(
        n(17),
        arr("a", (i) => int32(i, 1), (i) => int32(i, 2)),
        arr("b", (i) => int32(i, 3), (i) => int32(i, 4)),
      ),
    ),
    "parallel",
  );
  assert.equal(parallel.indexes(doc(n(18), int32("a", 1))), "indexed");
});

test("uniqueMembership names a filter or key it cannot evaluate and refuses to decide", () => {
  const regex = uniqueMembership({
    name: "uniq_re",
    key: [["code", 1]],
    sparse: false,
    partialFilterExpression: { code: { $regex: "^a" } },
  });
  assert.equal(regex.reason, "unsupported_filter");
  assert.throws(() => regex.indexes(doc(objectId("_id", oid(1)), str("code", "a"))));
  const wildcard = uniqueMembership({ name: "uniq_any", key: [["$**", 1]], sparse: false });
  assert.equal(wildcard.reason, "unsupported_key");
  assert.throws(() => wildcard.indexes(doc(objectId("_id", oid(2)))));
});

test("ticket id lists are capped, documents without an _id are counted, and nothing is silent", () => {
  const docs = Array.from({ length: 25 }, (_, k) =>
    doc(objectId("_id", oid(k + 1)), str("code", "same")),
  );
  docs.push(doc(str("code", "same")));
  const out = censusOf([
    { ns: "gogocash.many", indexes: [{ key: { code: 1 }, name: "code_1", unique: true }], docs },
  ]);
  const [check] = checksOf(out.sections.uniqueness, "gogocash.many");
  assert.equal(check.documents_without_id, 1);
  assert.equal(check.tickets.length, 1);
  assert.equal(check.tickets[0].documents, 26);
  assert.deepEqual(
    check.tickets[0].ids,
    Array.from({ length: 20 }, (_, k) => idOf(k + 1)),
  );
  assert.equal(check.tickets[0].ids_omitted, 6);
});

test("no uniqueness output holds a fixture or test value", () => {
  const local = censusOf([
    {
      ns: "gogocash.contacts",
      indexes: [{ key: { email: 1 }, name: "email_1", unique: true }],
      docs: [
        doc(objectId("_id", oid(1)), str("email", "canary.local@example.invalid")),
        doc(objectId("_id", oid(2)), str("email", "canary.local@example.invalid")),
      ],
    },
  ]);
  for (const record of [result, local]) {
    const { json, markdown } = renderReport(record);
    const text = `${json}${markdown}${JSON.stringify(record.sections.uniqueness)}`;
    for (const canary of [...CANARIES, "canary.local@example.invalid", oidHex(103)]) {
      assert.ok(!text.includes(canary), `canary ${canary} leaked`);
    }
  }
});
