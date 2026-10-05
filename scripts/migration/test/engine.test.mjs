// The census engine (#3029): the shared module contract every scan builds on.
// It walks raw BSON (never a decoded JS object), normalises value-like path
// segments, collapses map-like levels, counts malformed documents instead of
// walking them, and refuses to return a section that is not value-free.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import {
  arr,
  doc,
  element,
  int32,
  objectId,
  str,
  sub,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

import { createCensus, splitNamespace, vocabularyOf } from "../lib/engine.mjs";
import { namespacesScan } from "../lib/namespaces.mjs";
import {
  createRunKey,
  hmacIdsFor,
  idCanonical,
  isHmacId,
} from "../lib/hmac-ids.mjs";
import { ValueFreeError } from "../lib/reporter.mjs";
import {
  MAP_THRESHOLD,
  normalizeSegment,
  pointerOf,
} from "../lib/walker.mjs";

/** The segment an undeclared name of a contracted collection becomes. */
const UNDECLARED_SEGMENT = "<key:undeclared>";

const NS = "gogocash.things";
const RUN_KEY = new Uint8Array(32).fill(7);

/** A scan that records what the engine shows it and reports nothing. */
function recordingScan(log, id = "recording") {
  return {
    id,
    vocabulary: [],
    create(ctx) {
      log.ctx = ctx;
      return {
        namespace(ns, metadata) {
          log.push(["namespace", ns, metadata.type]);
        },
        visit(ns, el, path) {
          log.push([
            "visit",
            ns,
            pointerOf(path),
            el.typeName,
            {
              depth: el.depth,
              inArray: el.inArray,
              firstInParent: el.firstInParent,
              duplicate: el.duplicate,
              children: el.children,
              subtreeDepth: el.subtreeDepth,
            },
          ]);
        },
        document(ns, raw, info) {
          log.push(["document", ns, raw.length, info.depth]);
        },
        finish() {
          return {};
        },
      };
    },
  };
}

test("normalizeSegment turns value-like names into <key:type> tokens", () => {
  const cases = {
    "cafe0000cafe0000cafe0000": "<key:objectId>",
    "a1b2c3d4-0000-4000-8000-000000000001": "<key:uuid>",
    "canary.person@example.invalid": "<key:email>",
    "+66812345678": "<key:e164>",
    "2026-10-02": "<key:date>",
    "2026-10": "<key:date>",
    "2026-10-02T10:00:00Z": "<key:date>",
    "123456789": "<key:digits>",
    "10110": "<key:digits>",
    kX9qZ2mN7pL4: "<key:opaque>",
    U0123456789abcdef0123456789abcdef: "<key:opaque>",
    line20261002: "<key:opaque>",
    "Canary Name": "<key:opaque>",
    ["o".repeat(64)]: "<key:opaque>",
    "": "<key:empty>",
  };
  for (const [name, expected] of Object.entries(cases)) {
    assert.equal(normalizeSegment(name, 1), expected, name);
  }
  assert.equal(normalizeSegment(null, 1), "<key:opaque>", "invalid UTF-8");
  assert.equal(normalizeSegment("\u0e0a", 1), "<key:opaque>", "non-ASCII");
});

test("schema-like names stay readable, and more than 50 siblings make a <map>", () => {
  for (const name of [
    "_id",
    "user_id",
    "createdAt",
    "firstTimeBonusAmount",
    "mycashback_linked_ids",
    "authorization_amount_atomic",
    "$ref",
    "$oid",
    "a.b",
    "123",
    "0",
    "amount__t",
    `long_${"o".repeat(58)}`,
  ]) {
    assert.equal(normalizeSegment(name, 1), name, name);
  }
  assert.equal(normalizeSegment("theme", MAP_THRESHOLD), "theme");
  assert.equal(normalizeSegment("theme", MAP_THRESHOLD + 1), "<map>");
});

test("the walker visits every element in post-order with its normalised path", () => {
  const log = [];
  const census = createCensus({
    runKey: RUN_KEY,
    scans: [recordingScan(log)],
  });
  const raw = doc(
    objectId("_id", new Uint8Array(12).fill(1)),
    sub("profile", str("city", "canary-city")),
    arr("tags", (i) => str(i, "canary-a"), (i) => str(i, "canary-b")),
    int32("dup", 1),
    int32("dup", 2),
    int32("cafe0000cafe0000cafe0000", 3),
  );
  census.namespace(NS, { type: "collection", options: {}, indexes: [] });
  census.push(NS, raw);
  census.finish();
  const visits = log.filter((entry) => entry[0] === "visit");
  assert.deepEqual(
    visits.map((entry) => [entry[2], entry[3]]),
    [
      ["/_id", "objectId"],
      ["/profile/city", "string"],
      ["/profile", "object"],
      ["/tags/*", "string"],
      ["/tags/*", "string"],
      ["/tags", "array"],
      ["/dup", "int"],
      ["/dup", "int"],
      ["/<key:objectId>", "int"],
    ],
  );
  const facts = Object.fromEntries(
    visits.map((entry, i) => [`${i}:${entry[2]}`, entry[4]]),
  );
  assert.deepEqual(facts["2:/profile"], {
    depth: 1,
    inArray: false,
    firstInParent: true,
    duplicate: false,
    children: 1,
    subtreeDepth: 1,
  });
  assert.equal(facts["4:/tags/*"].firstInParent, false);
  assert.equal(facts["4:/tags/*"].inArray, true);
  assert.equal(facts["7:/dup"].duplicate, true);
  assert.equal(facts["7:/dup"].firstInParent, false);
  assert.deepEqual(log.at(-1), ["document", NS, raw.length, 2]);
  assert.deepEqual(log[0], ["namespace", NS, "collection"]);
});

test("a level with more than 50 distinct keys across documents collapses at finish", () => {
  const log = [];
  const census = createCensus({ runKey: RUN_KEY, scans: [recordingScan(log)] });
  // 55 distinct schema-like keys, at most 30 per document.
  const key = (n) => `canarykey${String(n).padStart(2, "0")}`;
  const keys = Array.from({ length: 55 }, (_, i) => key(i + 1));
  census.push(NS, doc(sub("refs", ...keys.slice(0, 30).map((k) => int32(k, 1)))));
  census.push(NS, doc(sub("refs", ...keys.slice(30).map((k) => int32(k, 1)))));
  census.finish();
  const walked = new Set(
    log.filter((e) => e[0] === "visit").map((e) => e[2]),
  );
  assert.ok(walked.has("/refs/canarykey01"), "literal while under the line");
  assert.ok(walked.has("/refs/<map>"), "the 51st distinct key is a <map>");
  const final = (pointer) =>
    pointerOf(log.ctx.finalPath(NS, pointer.split("/").slice(1)));
  assert.equal(final("/refs/canarykey01"), "/refs/<map>");
  assert.equal(final("/refs/<map>"), "/refs/<map>");
  assert.equal(final("/refs"), "/refs");
});

test("without a code contract the top level is never a <map>: wide collections keep their field names", () => {
  // A namespace no code contract names falls back to the normalisation rules,
  // where the root is exempt from the <map> collapse.
  const log = [];
  const census = createCensus({ runKey: RUN_KEY, scans: [recordingScan(log)] });
  const field = (n) => `field${String.fromCharCode(97 + (n % 26))}${String.fromCharCode(97 + Math.floor(n / 26))}`;
  census.push(NS, doc(...Array.from({ length: 60 }, (_, n) => int32(field(n), 1))));
  census.push(NS, doc(...Array.from({ length: 30 }, (_, n) => int32(field(n + 60), 1))));
  census.finish();
  const pointers = new Set(log.filter((e) => e[0] === "visit").map((e) => e[2]));
  assert.equal(pointers.size, 90);
  assert.ok(!pointers.has("/<map>"));
  assert.equal(pointerOf(log.ctx.finalPath(NS, [field(0)])), `/${field(0)}`);
});

test("malformed documents are counted by code and never visited; system databases are skipped", () => {
  const log = [];
  const census = createCensus({ runKey: RUN_KEY, scans: [recordingScan(log)] });
  const bad = doc(element(0x08, "flag", [2]));
  census.push(NS, bad);
  census.push(NS, Uint8Array.from([1, 2, 3]));
  census.push("admin.system.users", doc(str("user", "canary-admin")));
  census.push(NS, doc(int32("ok", 1)));
  const result = census.finish();
  assert.equal(log.filter((e) => e[0] === "document").length, 1);
  const things = result.namespaces.find((n) => n.ns === NS);
  assert.deepEqual(things.malformed, { "bad-boolean": 1, truncated: 1 });
  assert.equal(things.documents, 3);
  assert.equal(things.walked_documents, 1);
  assert.equal(things.malformed_documents, 2);
  const admin = result.namespaces.find((n) => n.ns === "admin.system.users");
  assert.equal(admin.skipped_documents, 1);
  assert.equal(admin.walked_documents, 0);
  assert.equal(result.blockers.malformed_documents, 2);
  assert.deepEqual(result.totals, {
    namespaces: 2,
    documents: 4,
    walked_documents: 1,
    skipped_documents: 1,
    malformed_documents: 2,
    bytes: bad.length + 3 + doc(str("user", "canary-admin")).length + doc(int32("ok", 1)).length,
  });
  assert.ok(!JSON.stringify(result).includes("canary"));
});

test("per-run HMAC ids: stable within a run, different across runs, never the key", () => {
  const key = createRunKey();
  assert.equal(key.length, 32);
  const hmac = hmacIdsFor(key);
  const id = hmac("objectId:650000000000000000000001");
  assert.ok(isHmacId(id));
  assert.equal(id, hmac("objectId:650000000000000000000001"));
  assert.notEqual(id, hmacIdsFor(createRunKey())("objectId:650000000000000000000001"));
  assert.equal(
    id,
    `hmac:${createHmac("sha256", key).update("objectId:650000000000000000000001").digest("hex")}`,
  );
  assert.throws(() => hmacIdsFor(new Uint8Array(16)), /RUN_KEY/);
  assert.throws(() => hmacIdsFor("a string key"), /RUN_KEY/);
});

test("idCanonical tags an id with its BSON type and spells it as hex", () => {
  const log = [];
  const seen = [];
  const scan = {
    id: "ids-probe",
    vocabulary: [],
    create() {
      return {
        document(_ns, _raw, info) {
          seen.push(info.id === null ? null : idCanonical(info.id));
        },
        finish: () => ({}),
      };
    },
  };
  const census = createCensus({ runKey: RUN_KEY, scans: [scan, recordingScan(log)] });
  const oid = Uint8Array.from([0x65, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  census.push(NS, doc(objectId("_id", oid)));
  census.push(NS, doc(str("_id", "ab")));
  census.push(NS, doc(int32("x", 1)));
  census.finish();
  assert.deepEqual(seen, ["objectId:651000000000000000000001", "string:6162", null]);
});

test("the run key never reaches the result, and the context exposes it to no one", () => {
  const log = [];
  const census = createCensus({ runKey: RUN_KEY, scans: [recordingScan(log)] });
  census.push(NS, doc(int32("x", 1)));
  const result = census.finish();
  const text = JSON.stringify(result);
  assert.ok(!text.includes(Buffer.from(RUN_KEY).toString("hex")));
  assert.ok(!text.includes(Buffer.from(RUN_KEY).toString("base64")));
  assert.deepEqual(Object.keys(log.ctx).sort(), [
    "finalPath",
    "hmac",
    "namespaceNames",
    "normalizeSegment",
    "options",
    "pointer",
    "totals",
  ]);
  assert.ok(Object.isFrozen(log.ctx));
});

test("finish() refuses a scan whose section carries a value", () => {
  const leaky = {
    id: "leaky",
    vocabulary: [],
    create() {
      return { finish: () => ({ example: "canary.person@example.invalid" }) };
    },
  };
  const census = createCensus({ runKey: RUN_KEY, scans: [leaky] });
  census.push(NS, doc(int32("x", 1)));
  assert.throws(() => census.finish(), ValueFreeError);
});

test("a scan's declared vocabulary is what lets its labels through", () => {
  const labelled = {
    id: "labelled",
    vocabulary: ["bucket", "le_1e_7"],
    create() {
      return { finish: () => ({ bucket: "le_1e_7" }) };
    },
  };
  assert.ok(vocabularyOf([labelled]).has("le_1e_7"));
  const census = createCensus({ runKey: RUN_KEY, scans: [labelled] });
  const result = census.finish();
  assert.deepEqual(result.sections.labelled, { bucket: "le_1e_7" });
});

test("namespace names that are not plain names are refused before any walk", () => {
  const census = createCensus({ runKey: RUN_KEY, scans: [] });
  for (const ns of ["gogocash.canary person", "nodot", "gogocash."]) {
    assert.throws(() => census.push(ns, doc(int32("x", 1))), /NAMESPACE_NOT_REPORTABLE/);
    assert.throws(
      () => census.namespace(ns, { type: "collection", options: {}, indexes: [] }),
      /NAMESPACE_NOT_REPORTABLE/,
    );
  }
  assert.deepEqual(splitNamespace("gogocash.system.views"), {
    db: "gogocash",
    collection: "system.views",
  });
});

test("duplicate scan ids and pushes after finish are refused", () => {
  const log = [];
  assert.throws(
    () => createCensus({ runKey: RUN_KEY, scans: [recordingScan(log), recordingScan(log)] }),
    /DUPLICATE_SCAN_ID/,
  );
  const census = createCensus({ runKey: RUN_KEY, scans: [] });
  census.finish();
  assert.throws(() => census.push(NS, doc(int32("x", 1))), /CENSUS_FINISHED/);
});

/** A code contract in the committed shape, reduced to what the engine reads. */
function contractOf(collection, paths) {
  return {
    namespace: { db: "gogocash", collection },
    paths: paths.map(([pointer, ...declared_types]) => ({
      segments: pointer.split("/").slice(1),
      declared_types,
    })),
  };
}

const visitedPointers = (log) =>
  new Set(log.filter((e) => e[0] === "visit").map((e) => e[2]));

test("a contracted collection prints only declared names: undeclared keys are <key:undeclared>, Mixed is a <map>", () => {
  const things = contractOf("things", [
    ["/_id", "objectId"],
    ["/profile", "object"],
    ["/profile/city", "string"],
    ["/prefs", "mixed"],
    ["/tags", "array"],
    ["/tags/*/label", "string"],
    ["/rows", "array"],
    ["/rows/*", "mixed"],
    ["/rows/*/kind", "string"],
  ]);
  const log = [];
  const census = createCensus({
    runKey: RUN_KEY,
    scans: [recordingScan(log)],
    options: { codeContracts: [things] },
  });
  census.push(
    NS,
    doc(
      objectId("_id", new Uint8Array(12).fill(1)),
      // Schema-looking handles used as keys: each would pass the literal rule.
      sub("profile", str("city", "canary-city"), int32("canary_somchai", 1)),
      sub("prefs", int32("canary_ploy", 1), sub("nested", int32("theme", 1))),
      arr("tags", (i) => sub(i, str("label", "canary-a"), int32("canary_nok", 1))),
      arr("rows", (i) => sub(i, str("kind", "canary-b"), int32("canary_joy", 1))),
      sub("legacy", int32("canary_mint", 1)),
      int32("cafe0000cafe0000cafe0000", 1),
    ),
  );
  census.finish();
  assert.deepEqual([...visitedPointers(log)].sort(), [
    "/<key:undeclared>",
    "/<key:undeclared>/<key:undeclared>",
    "/_id",
    "/prefs",
    "/prefs/<map>",
    "/prefs/<map>/<key:undeclared>",
    "/profile",
    "/profile/<key:undeclared>",
    "/profile/city",
    "/rows",
    "/rows/*",
    "/rows/*/<map>",
    "/rows/*/kind",
    "/tags",
    "/tags/*",
    "/tags/*/<key:undeclared>",
    "/tags/*/label",
  ]);
  const final = (pointer) => pointerOf(log.ctx.finalPath(NS, pointer.split("/").slice(1)));
  assert.equal(final("/profile/<key:undeclared>"), "/profile/<key:undeclared>");
  assert.equal(final("/prefs/<map>/<key:undeclared>"), "/prefs/<map>/<key:undeclared>");
});

test("undeclared top-level names collapse to <map> past MAP_THRESHOLD across documents; declared names stay literal", () => {
  // 60 declared top-level fields, as wide as users (61) or withdraws (72).
  const declared = Array.from({ length: 60 }, (_, n) => `field_${String(n).padStart(2, "0")}`);
  const handles = Array.from({ length: 60 }, (_, n) => `canary_handle_${String(n).padStart(2, "0")}`);
  const log = [];
  const census = createCensus({
    runKey: RUN_KEY,
    scans: [recordingScan(log)],
    options: {
      codeContracts: [contractOf("things", declared.map((name) => [`/${name}`, "int"]))],
    },
  });
  // At most 30 undeclared names per document: a <map> only across documents.
  census.push(NS, doc(...declared.map((k) => int32(k, 1)), ...handles.slice(0, 30).map((k) => int32(k, 1))));
  census.push(NS, doc(...handles.slice(30).map((k) => int32(k, 1))));
  census.finish();
  const walked = visitedPointers(log);
  for (const name of declared) assert.ok(walked.has(`/${name}`), name);
  assert.ok(walked.has("/<key:undeclared>"), "undeclared while under the line");
  assert.ok(walked.has("/<map>"), "the 51st distinct undeclared name is a <map>");
  assert.ok(![...walked].some((pointer) => pointer.includes("canary")));
  const final = (pointer) => pointerOf(log.ctx.finalPath(NS, pointer.split("/").slice(1)));
  assert.equal(final("/<key:undeclared>"), "/<map>");
  assert.equal(final("/field_00"), "/field_00");
});

test("below MAP_THRESHOLD undeclared top-level names of a contracted collection are one <key:undeclared>", () => {
  const log = [];
  const census = createCensus({
    runKey: RUN_KEY,
    scans: [recordingScan(log)],
    options: { codeContracts: [contractOf("things", [["/_id", "objectId"]])] },
  });
  census.push(NS, doc(objectId("_id", new Uint8Array(12).fill(2)), int32("canary_somchai", 1)));
  census.push(NS, doc(int32("canary_ploy", 1), int32("canary_nok", 2)));
  census.finish();
  assert.deepEqual([...visitedPointers(log)].sort(), ["/<key:undeclared>", "/_id"]);
  assert.equal(pointerOf(log.ctx.finalPath(NS, [UNDECLARED_SEGMENT])), "/<key:undeclared>");
});

test("a raw-only contract (no declared paths) and a namespace no contract names keep the fallback rules", () => {
  for (const codeContracts of [[contractOf("things", [])], []]) {
    const log = [];
    const census = createCensus({
      runKey: RUN_KEY,
      scans: [recordingScan(log)],
      options: { codeContracts },
    });
    census.push(NS, doc(int32("key", 1), int32("cafe0000cafe0000cafe0000", 1)));
    census.finish();
    assert.deepEqual([...visitedPointers(log)].sort(), ["/<key:objectId>", "/key"]);
  }
});

test("by default the committed code contracts decide what is literal", () => {
  const log = [];
  const census = createCensus({ runKey: RUN_KEY, scans: [recordingScan(log)] });
  // users declares email and consent (Mixed); nickname is not declared.
  census.push(
    "gogocash.users",
    doc(
      str("email", "canary.person@example.invalid"),
      str("nickname", "canary-nick"),
      sub("consent", int32("canary_somchai", 1)),
    ),
  );
  census.finish();
  assert.deepEqual([...visitedPointers(log)].sort(), [
    "/<key:undeclared>",
    "/consent",
    "/consent/<map>",
    "/email",
  ]);
});

test("scan 1 reports the change-stream pre- and post-image option as a label, never a boolean", () => {
  const census = createCensus({ runKey: RUN_KEY, scans: [namespacesScan] });
  const meta = (options) => ({ type: "collection", options, indexes: [] });
  census.namespace("gogocash.on", meta({ changeStreamPreAndPostImages: { enabled: true } }));
  census.namespace("gogocash.off", meta({ changeStreamPreAndPostImages: { enabled: false } }));
  census.namespace("gogocash.unset", meta({}));
  census.namespace("gogocash.legacy", meta({ recordPreImages: true }));
  // Documents for a namespace the prelude never described: nothing is claimed.
  census.push("gogocash.unlisted", doc(int32("x", 1)));
  const result = census.finish();
  const images = Object.fromEntries(
    result.sections.namespaces.namespaces.map((n) => [n.ns, n.pre_post_images]),
  );
  assert.deepEqual(images, {
    "gogocash.legacy": "enabled",
    "gogocash.off": "disabled",
    "gogocash.on": "enabled",
    "gogocash.unlisted": "unknown",
    "gogocash.unset": "disabled",
  });
});
