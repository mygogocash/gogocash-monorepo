// The synthetic preview re-seed generator (#3014 P2). The preview database
// is seeded from this archive and never from production data, so these specs
// prove that the archive is deterministic, covers every committed code
// contract, holds only synthetic values, is well-formed BSON in a readable
// mongodump container, carries every committed index that the server can
// build, and that the generator stays offline. Every planted value below is
// a low-entropy literal: check:hidden-code and gitleaks scan this file too.
//
// Nothing here needs Mongo except the last test, which runs only when
// WORKLOAD_MONGO_URI names a throwaway loopback rs0 (see d4p-workload.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { BSON, MongoClient } from "mongodb";

import {
  archiveSource,
  readArchive,
} from "../../../packages/data-model/src/archive/index.ts";
import {
  validateDocument,
  walkDocument,
} from "../../../packages/data-model/src/bson-walk.ts";
import {
  arr,
  binary,
  date,
  doc,
  int32,
  objectId,
  regex,
  str,
  sub,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

import {
  SEED_SCHEMA,
  SYNTHETIC_EMAIL_DOMAIN,
  SYNTHETIC_OID_PREFIX,
  SYNTHETIC_PHONE_PREFIX,
  SYNTHETIC_STRING_PREFIX,
  SeedError,
  buildSeedArchive,
  findNonSyntheticValues,
  syntheticDocument,
} from "../lib/synthetic-seed.mjs";
import { loadCodeContracts } from "../lib/writer-map.mjs";
import { assertWorkloadThrowaway } from "../d4p-workload.mjs";
import {
  main,
  omitPurgeBeforeMigratePaths,
  parseArgs,
  purgeBeforeMigratePaths,
} from "../synthetic-preview-seed.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
const LIB = join(HERE, "../lib/synthetic-seed.mjs");
const CLI = join(HERE, "../synthetic-preview-seed.mjs");

const MAX_BSON_DOCUMENT = 16 * 1024 * 1024;
/**
 * The committed indexes the archive leaves out, pinned. MongoDB does not
 * accept `$ne` in a partial filter (docs/migration/data-contracts.md), so
 * mongorestore would stop on this one; the rs0 test proves the refusal.
 */
const LEFT_OUT = ["mycashbackclaimotps.uniq_live_mycashback_claim_contact"];
const JAN_1_2026 = Date.UTC(2026, 0, 1);
const DAY = 86_400_000;

const contracts = loadCodeContracts();

const builds = new Map();
/** One build per option set, shared by the specs that read it. */
function built(options) {
  const key = JSON.stringify(options);
  if (!builds.has(key)) builds.set(key, buildSeedArchive(contracts, options));
  return builds.get(key);
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A contract index as the createIndexes spec mongorestore would send. */
function expectedSpec(index) {
  return {
    v: 2,
    key: Object.fromEntries(index.key),
    name: index.name,
    ...(index.unique === true ? { unique: true } : {}),
    ...(index.sparse === true ? { sparse: true } : {}),
    ...(index.partialFilterExpression === undefined
      ? {}
      : { partialFilterExpression: index.partialFilterExpression }),
    ...(index.expireAfterSeconds === undefined
      ? {}
      : { expireAfterSeconds: index.expireAfterSeconds }),
    ...(index.collation === undefined ? {} : { collation: index.collation }),
  };
}

/** The metadata indexes the archive should carry for a contract. */
function expectedIndexes(contract) {
  const collection = contract.namespace.collection;
  return [
    { v: 2, key: { _id: 1 }, name: "_id_" },
    ...contract.indexes
      .filter((index) => !LEFT_OUT.includes(`${collection}.${index.name}`))
      .map(expectedSpec),
  ];
}

const committedIndexes = contracts.reduce((sum, c) => sum + c.indexes.length, 0);

async function* once(bytes) {
  yield bytes;
}

/** The archive read back through the census reader: prelude, documents, EOFs. */
async function readBack(archive) {
  let prelude = null;
  const namespaces = new Map();
  const entry = (ns) => {
    if (!namespaces.has(ns)) namespaces.set(ns, { docs: [], eof: false });
    return namespaces.get(ns);
  };
  for await (const event of readArchive(archiveSource(once(archive)))) {
    if (event.kind === "prelude") prelude = event.prelude;
    else if (event.kind === "document") {
      entry(`${event.db}.${event.collection}`).docs.push(event.bytes);
    } else if (event.kind === "namespace-eof") {
      entry(`${event.db}.${event.collection}`).eof = true;
    } else {
      assert.fail(`unexpected archive event ${event.kind}`);
    }
  }
  return { prelude, namespaces };
}

const entriesOf = (namespaces) =>
  [...namespaces].flatMap(([ns, { docs }]) => docs.map((raw) => ({ ns, raw })));

/** Every leaf of a decoded document as [path, value], arrays as `*`. */
function* leaves(value, path = "") {
  if (Array.isArray(value)) {
    for (const item of value) yield* leaves(item, `${path}.*`);
  } else if (
    value !== null &&
    typeof value === "object" &&
    value.constructor === Object
  ) {
    for (const [name, child] of Object.entries(value)) {
      yield* leaves(child, path === "" ? name : `${path}.${name}`);
    }
  } else {
    yield [path, value];
  }
}

const decode = (raw) => BSON.deserialize(raw, { promoteValues: true });

// CRC-64/XZ (Go's hash/crc64 with the ECMA table), bit by bit: the
// independent reference for the EOF CRC that mongorestore compares.
function referenceCrc64(bytes) {
  const reflected = 0xc96c5795d7870f42n;
  const mask = 0xffffffffffffffffn;
  let crc = mask;
  for (const byte of bytes) {
    crc ^= BigInt(byte);
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1n ? (crc >> 1n) ^ reflected : crc >> 1n;
    }
  }
  return crc ^ mask;
}

/** Raw frames of the decompressed archive: headers with their body documents. */
function framesOf(archive) {
  const bytes = gunzipSync(archive);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 4;
  const next = () => {
    const length = view.getInt32(offset, true);
    if (length === -1) {
      offset += 4;
      return null;
    }
    const frame = bytes.subarray(offset, offset + length);
    offset += length;
    return frame;
  };
  next(); // the archive header
  while (next() !== null); // namespace metadata, up to the prelude terminator
  const blocks = [];
  while (offset < bytes.length) {
    const header = BSON.deserialize(next(), { useBigInt64: true });
    const docs = [];
    for (let frame = next(); frame !== null; frame = next()) docs.push(frame);
    blocks.push({ header, docs });
  }
  return blocks;
}

const STRING_SHAPES = (value) =>
  value.startsWith(SYNTHETIC_STRING_PREFIX) ||
  value.endsWith(`@${SYNTHETIC_EMAIL_DOMAIN}`) ||
  value.startsWith(SYNTHETIC_PHONE_PREFIX);

test("the interface constants are the ones the preview checklist cites", () => {
  assert.equal(SEED_SCHEMA, "synthetic-preview-seed/v1");
  assert.equal(SYNTHETIC_EMAIL_DOMAIN, "example.invalid");
  assert.equal(SYNTHETIC_PHONE_PREFIX, "+668000");
  assert.equal(SYNTHETIC_STRING_PREFIX, "syn-");
  assert.deepEqual([...SYNTHETIC_OID_PREFIX], [0x53, 0x59, 0x4e, 0x00]);
  assert.ok(Object.isFrozen(SYNTHETIC_OID_PREFIX));
  const error = new SeedError("SEED_PROBE", "detail");
  assert.ok(error instanceof Error);
  assert.equal(error.code, "SEED_PROBE");
});

test("(1) the same seed gives byte-identical archives and a different seed does not", () => {
  const first = buildSeedArchive(contracts, { seed: 1 });
  const again = buildSeedArchive(contracts, { seed: 1 });
  const other = built({ seed: 2 });
  assert.ok(first.archive instanceof Uint8Array);
  assert.ok(first.archive.length > 0);
  assert.deepEqual(Buffer.from(first.archive), Buffer.from(again.archive));
  assert.equal(first.summary.archive_sha256, again.summary.archive_sha256);
  assert.equal(first.summary.archive_sha256, sha256(first.archive));
  // zlib stamps its build's operating system into byte 9 of the gzip header
  // (19 on macOS, 3 on Linux); 255 ("unknown", RFC 1952) keeps the digest
  // equal on a founder's Mac and a Linux runner.
  assert.deepEqual([...first.archive.subarray(0, 3)], [0x1f, 0x8b, 0x08]);
  assert.equal(first.archive[9], 0xff);
  assert.notEqual(other.summary.archive_sha256, first.summary.archive_sha256);
  assert.notDeepEqual(Buffer.from(other.archive), Buffer.from(first.archive));
});

test("(2) one namespace per committed code contract, each with docsPerCollection documents and an EOF", async () => {
  for (const options of [
    { seed: 1 },
    { seed: 9, docsPerCollection: 5, db: "seed_probe" },
  ]) {
    const { archive, summary } = built(options);
    const db = options.db ?? "test";
    const docs = options.docsPerCollection ?? 3;
    const { prelude, namespaces } = await readBack(archive);
    const expected = contracts.map((c) => `${db}.${c.namespace.collection}`).sort();
    assert.equal(expected.length, loadCodeContracts().length);
    assert.deepEqual(
      prelude.namespaces.map((ns) => `${ns.db}.${ns.collection}`),
      expected,
    );
    const byCollection = new Map(contracts.map((c) => [c.namespace.collection, c]));
    for (const ns of prelude.namespaces) {
      assert.equal(ns.type, "collection");
      // Parsed as mongorestore parses it: Extended JSON, key order kept.
      const metadata = BSON.EJSON.parse(ns.metadata, { relaxed: true });
      const contract = byCollection.get(ns.collection);
      assert.deepEqual(Object.keys(metadata), ["options", "indexes"]);
      assert.deepEqual(metadata.options, {});
      assert.deepEqual(metadata.indexes, expectedIndexes(contract), ns.collection);
      for (const [position, spec] of metadata.indexes.slice(1).entries()) {
        const declared = expectedIndexes(contract)[position + 1];
        assert.deepEqual(Object.keys(spec.key), Object.keys(declared.key), `${ns.collection}.${spec.name} key order`);
      }
    }
    assert.deepEqual([...namespaces.keys()].sort(), expected);
    for (const [ns, { docs: raws, eof }] of namespaces) {
      assert.equal(raws.length, docs, `${ns} document count`);
      assert.equal(eof, true, `${ns} has an EOF`);
    }
    assert.deepEqual(summary, {
      schema: SEED_SCHEMA,
      seed: options.seed,
      db,
      namespaces: expected.length,
      documents: expected.length * docs,
      indexes: committedIndexes - LEFT_OUT.length,
      indexes_left_out: LEFT_OUT,
      archive_sha256: sha256(archive),
    });
  }
});

test("(2b) every EOF header carries the CRC-64/ECMA of its namespace's documents", () => {
  assert.equal(
    referenceCrc64(Buffer.from("123456789", "ascii")),
    0x995dc9bbdf1939fan,
  );
  const blocks = framesOf(built({ seed: 1 }).archive);
  const bodies = new Map();
  let eofs = 0;
  for (const { header, docs } of blocks) {
    const ns = `${header.db}.${header.collection}`;
    if (header.EOF === true) {
      eofs += 1;
      assert.equal(docs.length, 0);
      const body = Buffer.concat(bodies.get(ns) ?? []);
      assert.equal(header.CRC, BigInt.asIntN(64, referenceCrc64(body)), ns);
    } else {
      assert.equal(header.EOF, false);
      bodies.set(ns, [...(bodies.get(ns) ?? []), ...docs]);
    }
  }
  assert.equal(eofs, contracts.length);
});

test("(2c) each namespace's EOF follows its documents, so mongorestore never waits for a free worker", () => {
  // mongorestore hands a namespace to one of its parallel workers (four by
  // default) when the namespace's first block arrives, and frees that worker
  // only at the namespace's EOF. An archive that opened every namespace before
  // the first EOF hung mongorestore 100.17.0 on the fifth namespace (#3029).
  for (const options of [{ seed: 1 }, { seed: 9, docsPerCollection: 5, db: "seed_probe" }]) {
    const open = new Set();
    let widest = 0;
    let closed = 0;
    for (const { header } of framesOf(built(options).archive)) {
      const ns = `${header.db}.${header.collection}`;
      if (header.EOF === true) {
        assert.ok(open.delete(ns), `${ns} has an EOF while it is not open`);
        closed += 1;
      } else {
        open.add(ns);
        widest = Math.max(widest, open.size);
      }
    }
    assert.equal(open.size, 0);
    assert.equal(closed, contracts.length);
    assert.equal(widest, 1, "namespaces open at once");
  }
});

test("(3) every value is synthetic and the self-check finds nothing", async () => {
  const { namespaces } = await readBack(built({ seed: 1 }).archive);
  const entries = entriesOf(namespaces);
  assert.deepEqual(findNonSyntheticValues(entries), []);
  let ids = 0;
  let strings = 0;
  for (const { ns, raw } of entries) {
    for (const [path, value] of leaves(decode(raw))) {
      if (value instanceof BSON.ObjectId) {
        ids += 1;
        assert.deepEqual(
          [...value.id.subarray(0, 4)],
          [...SYNTHETIC_OID_PREFIX],
          `${ns} ${path}`,
        );
      } else if (typeof value === "string") {
        strings += 1;
        assert.ok(STRING_SHAPES(value), `${ns} ${path} is not synthetic`);
      }
    }
  }
  assert.ok(ids >= contracts.length * 3, "every document has an ObjectId _id or more");
  assert.ok(strings > 0);
});

test("(3b) planted real-looking values are found by rule, and the findings never echo them", () => {
  const plantedEmail = "planted.person@example.com";
  const plantedPhone = "+66810000001";
  const foreignId = [0x65, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
  const plantedName = "planted.name@example.com";
  const entries = [
    {
      ns: "test.planted",
      raw: doc(
        objectId("_id", foreignId),
        str("email", plantedEmail),
        sub("contact", str("phone", plantedPhone)),
        arr("notes", (i) => str(i, "planted note")),
        binary("blob", 0, [1, 2, 3]),
        date("born", 0n),
        regex("pattern", "planted", "i"),
        sub("map", str(plantedName, "syn-planted-0-1")),
      ),
    },
    { ns: "test.malformed", raw: Uint8Array.from([9, 0, 0, 0, 2, 0]) },
  ];
  const findings = findNonSyntheticValues(entries);
  assert.deepEqual(findings, [
    { ns: "test.planted", path: "_id", rule: "object-id-prefix" },
    { ns: "test.planted", path: "email", rule: "email-domain" },
    { ns: "test.planted", path: "contact.phone", rule: "phone-range" },
    { ns: "test.planted", path: "notes.*", rule: "string-shape" },
    { ns: "test.planted", path: "blob", rule: "binary-payload" },
    { ns: "test.planted", path: "born", rule: "date-range" },
    { ns: "test.planted", path: "pattern", rule: "unexpected-type" },
    { ns: "test.planted", path: "map.?", rule: "field-name" },
    { ns: "test.malformed", path: "", rule: "malformed-document" },
  ]);
  const text = JSON.stringify(findings);
  for (const planted of [
    plantedEmail,
    plantedPhone,
    plantedName,
    "example.com",
    "planted note",
    Buffer.from(foreignId).toString("hex"),
  ]) {
    assert.ok(!text.includes(planted), "findings must stay value-free");
  }
});

test("(4) every document is well-formed BSON under 16 MiB", async () => {
  const { namespaces } = await readBack(built({ seed: 1 }).archive);
  for (const { ns, raw } of entriesOf(namespaces)) {
    assert.doesNotThrow(() => validateDocument(raw), ns);
    assert.ok(raw.length < MAX_BSON_DOCUMENT, ns);
    const first = walkDocument(raw)[0];
    assert.equal(
      Buffer.from(raw.subarray(first.nameStart, first.nameEnd)).toString("latin1"),
      "_id",
      `${ns} stores _id first`,
    );
  }
});

test("(5) neither module can reach a database or the network", () => {
  const banned = new Set([
    "mongodb",
    "mongoose",
    "node:net",
    "node:http",
    "node:https",
    "node:dns",
    "node:tls",
    "node:dgram",
  ]);
  for (const file of [LIB, CLI]) {
    const source = readFileSync(file, "utf8");
    const specifiers = [
      ...source.matchAll(/\bfrom\s+["']([^"']+)["']/g),
      ...source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g),
      ...source.matchAll(/\brequire\s*\(\s*["']([^"']+)["']/g),
    ].map((match) => match[1]);
    assert.ok(specifiers.length > 0, file);
    for (const specifier of specifiers) {
      assert.ok(!banned.has(specifier), `${file} imports ${specifier}`);
      assert.ok(!specifier.startsWith("mongodb/"), `${file} imports ${specifier}`);
    }
    assert.doesNotMatch(source, /process\.env\s*[.[]/);
    assert.doesNotMatch(source, /\benv\s*[.[]/);
    assert.doesNotMatch(source, /\b[A-Z_]*_UR[IL]\b/);
    assert.doesNotMatch(source, /Date\.now|Math\.random|randomBytes|randomUUID|getRandomValues/);
  }
});

test("syntheticDocument maps each declared type, and is a pure function of contract, seed and index", () => {
  const p = (segments, declared_types) => ({ segments, declared_types });
  const contract = {
    namespace: { db: null, collection: "seed_probe" },
    paths: [
      p(["__v"], ["int"]),
      p(["amount"], ["double", "int"]),
      p(["blob"], ["binData"]),
      p(["born"], ["date"]),
      p(["contact", "email"], ["string"]),
      p(["contact", "mobile_no"], ["null", "string"]),
      p(["flag"], ["bool"]),
      p(["gone"], ["null"]),
      p(["items"], ["array"]),
      p(["items", "*", "sku"], ["string"]),
      p(["meta"], ["mixed"]),
      p(["n"], ["int"]),
      p(["opts"], ["object"]),
      p(["owner_id"], ["null", "objectId"]),
      p(["tags"], ["array"]),
      p(["tags", "*"], ["string"]),
      p(["empty_list"], ["array"]),
    ],
  };
  const raw = syntheticDocument(contract, { seed: 5, index: 2 });
  assert.ok(raw instanceof Uint8Array);
  assert.deepEqual(
    Buffer.from(syntheticDocument(contract, { seed: 5, index: 2 })),
    Buffer.from(raw),
  );
  const typed = BSON.deserialize(raw, { promoteValues: false });
  const value = decode(raw);
  assert.deepEqual(Object.keys(value), [
    "_id",
    "__v",
    "amount",
    "blob",
    "born",
    "contact",
    "flag",
    "gone",
    "items",
    "meta",
    "n",
    "opts",
    "owner_id",
    "tags",
    "empty_list",
  ]);
  assert.ok(value._id instanceof BSON.ObjectId);
  assert.deepEqual([...value._id.id.subarray(0, 4)], [...SYNTHETIC_OID_PREFIX]);
  assert.ok(typed.__v instanceof BSON.Int32);
  assert.equal(value.__v, 0);
  assert.ok(typed.amount instanceof BSON.Double);
  assert.equal(value.amount, 2.5);
  assert.equal(value.blob.sub_type, 0);
  assert.equal(value.blob.length(), 0);
  assert.equal(value.born.getTime(), JAN_1_2026 + 2 * DAY);
  assert.deepEqual(value.contact, {
    email: "syn2k4@example.invalid",
    mobile_no: "+66800000002",
  });
  assert.equal(value.flag, false);
  assert.equal(value.gone, null);
  assert.deepEqual(value.items, [{ sku: "syn-seed_probe-2-9" }]);
  // A Mixed leaf is a one-field subdocument rather than {}: committed unique
  // indexes key Mixed paths (user_id and others), and an {} in every document
  // would stop them from building.
  assert.deepEqual(value.meta, { syn: "syn-seed_probe-2-10" });
  assert.ok(typed.n instanceof BSON.Int32);
  assert.deepEqual(value.opts, {});
  assert.deepEqual([...value.owner_id.id.subarray(0, 4)], [...SYNTHETIC_OID_PREFIX]);
  assert.deepEqual(value.tags, ["syn-seed_probe-2-15"]);
  assert.deepEqual(value.empty_list, []);

  const next = decode(syntheticDocument(contract, { seed: 5, index: 3 }));
  assert.notEqual(next.n, value.n);
  assert.notDeepEqual(next._id.id, value._id.id);
  const reseeded = decode(syntheticDocument(contract, { seed: 6, index: 2 }));
  assert.notDeepEqual(reseeded._id.id, value._id.id);
  assert.equal(reseeded.amount, value.amount);
});

test("the values of a path differ across the documents of a collection, so unique indexes build", async () => {
  const docs = 12;
  const { namespaces } = await readBack(built({ seed: 3, docsPerCollection: docs }).archive);
  for (const [ns, { docs: raws }] of namespaces) {
    const seen = new Map();
    for (const raw of raws) {
      for (const [path, value] of leaves(decode(raw))) {
        if (path === "__v") continue;
        let key;
        if (value instanceof BSON.ObjectId) key = value.toHexString();
        else if (value instanceof Date) key = String(value.getTime());
        else if (typeof value === "string" || typeof value === "number") key = String(value);
        else continue;
        if (!seen.has(path)) seen.set(path, new Set());
        seen.get(path).add(key);
      }
    }
    for (const [path, values] of seen) {
      assert.equal(values.size, docs, `${ns} ${path} repeats a value`);
    }
  }
});

/** The index keys of `value` at a dotted path, multikey through arrays. */
function indexKeys(value, segments) {
  if (segments.length === 0) return Array.isArray(value) ? value : [value];
  if (Array.isArray(value)) return value.flatMap((item) => indexKeys(item, segments));
  if (value === null || typeof value !== "object" || !(segments[0] in value)) return [null];
  return indexKeys(value[segments[0]], segments.slice(1));
}

test("every committed unique index would build: its key differs in every document", async () => {
  const docs = 12;
  const { namespaces } = await readBack(built({ seed: 3, docsPerCollection: docs }).archive);
  let checked = 0;
  for (const contract of contracts) {
    const ns = `test.${contract.namespace.collection}`;
    const decoded = namespaces.get(ns).docs.map(decode);
    // Partial filters and sparseness are ignored on purpose: requiring every
    // document to differ is the stricter condition.
    for (const index of contract.indexes.filter((i) => i.unique === true)) {
      const seen = new Set();
      for (const value of decoded) {
        const keys = index.key.map(([path]) => indexKeys(value, path.split(".")));
        assert.ok(keys.every((k) => k.length > 0), `${ns} ${index.name} has an empty key`);
        // One-element arrays keep the multikey product to a single tuple.
        seen.add(BSON.EJSON.stringify(keys.map((k) => k[0]), { relaxed: false }));
      }
      assert.equal(seen.size, docs, `${ns} ${index.name} repeats a key`);
      checked += 1;
    }
  }
  assert.ok(checked > 0, "the committed contracts declare unique indexes");
});

test("an index is left out and named when its partial filter or an option is one the server may refuse", async () => {
  // The operators MongoDB documents for partial indexes are equality,
  // $exists: true, $gt, $gte, $lt, $lte, $type and $in. mongorestore stops on
  // an index the server refuses, so anything else is left out, by name.
  const kept = [
    { name: "kept_equality", key: [["a", 1]], unique: false, sparse: false, partialFilterExpression: { a: "draft" } },
    { name: "kept_exists", key: [["a", 1], ["b", -1]], unique: true, sparse: false, partialFilterExpression: { b: { $exists: true } } },
    { name: "kept_type_gt", key: [["b", 1]], unique: true, sparse: true, partialFilterExpression: { b: { $type: "string", $gt: "" } } },
    { name: "kept_in", key: [["c", 1]], unique: false, sparse: false, partialFilterExpression: { c: { $in: ["queued", "running"] } } },
    { name: "kept_ttl", key: [["d", 1]], unique: false, sparse: false, expireAfterSeconds: 0 },
    { name: "kept_collation", key: [["e", 1]], unique: true, sparse: false, collation: { locale: "en", strength: 2 } },
  ];
  const leftOut = [
    { name: "out_ne", key: [["a", 1]], unique: true, sparse: false, partialFilterExpression: { a: { $ne: "consumed" } } },
    { name: "out_not_exists", key: [["a", 1]], unique: false, sparse: false, partialFilterExpression: { a: { $exists: false } } },
    { name: "out_nin", key: [["a", 1]], unique: false, sparse: false, partialFilterExpression: { a: { $nin: ["x"] } } },
    { name: "out_or", key: [["a", 1]], unique: false, sparse: false, partialFilterExpression: { $or: [{ a: "x" }] } },
    { name: "out_unknown_option", key: [["a", 1]], unique: false, sparse: false, weights: { a: 2 } },
  ];
  const contract = {
    namespace: { db: null, collection: "seed_probe" },
    paths: ["a", "b", "c", "d", "e"].map((name) => ({ segments: [name], declared_types: ["string"] })),
    indexes: [...leftOut.slice(0, 2), ...kept, ...leftOut.slice(2)].map((index) => ({
      ...index,
      source: "code",
      autoIndex_effective: false,
    })),
  };
  const { archive, summary } = buildSeedArchive([contract], { seed: 4 });
  assert.equal(summary.indexes, kept.length);
  assert.deepEqual(
    summary.indexes_left_out,
    leftOut.map((index) => `seed_probe.${index.name}`).sort(),
  );
  const { prelude } = await readBack(archive);
  const metadata = BSON.EJSON.parse(prelude.namespaces[0].metadata, { relaxed: true });
  assert.deepEqual(metadata.indexes, [
    { v: 2, key: { _id: 1 }, name: "_id_" },
    ...kept.map(expectedSpec),
  ]);
  // Without indexes, a contract still seeds its _id index alone.
  const bare = buildSeedArchive([{ ...contract, indexes: undefined }], { seed: 4 });
  assert.equal(bare.summary.indexes, 0);
  assert.deepEqual(bare.summary.indexes_left_out, []);
});

test("invalid options and contract shapes are refused with a SeedError code", () => {
  const code = (fn) => {
    try {
      fn();
    } catch (error) {
      assert.ok(error instanceof SeedError);
      return error.code;
    }
    assert.fail("expected a SeedError");
  };
  const one = contracts.slice(0, 1);
  assert.equal(code(() => buildSeedArchive(one, { seed: -1 })), "SEED_INVALID");
  assert.equal(code(() => buildSeedArchive(one, { seed: 2 ** 32 })), "SEED_INVALID");
  assert.equal(code(() => buildSeedArchive(one, { seed: 1.5 })), "SEED_INVALID");
  assert.equal(code(() => buildSeedArchive(one, { seed: 1, docsPerCollection: 0 })), "SEED_DOCS_INVALID");
  assert.equal(code(() => buildSeedArchive(one, { seed: 1, docsPerCollection: 51 })), "SEED_DOCS_INVALID");
  assert.equal(code(() => buildSeedArchive(one, { seed: 1, db: "admin" })), "SEED_DB_INVALID");
  assert.equal(code(() => buildSeedArchive(one, { seed: 1, db: "a.b" })), "SEED_DB_INVALID");
  assert.equal(code(() => buildSeedArchive([...one, ...one], { seed: 1 })), "SEED_CONTRACT_DUPLICATE");
  const shaped = (paths) => ({ namespace: { db: null, collection: "seed_probe" }, paths });
  assert.equal(
    code(() => syntheticDocument(shaped([{ segments: ["*"], declared_types: ["string"] }]), { seed: 1, index: 0 })),
    "SEED_CONTRACT_SHAPE",
  );
  assert.equal(
    code(() => syntheticDocument(shaped([{ segments: ["x"], declared_types: ["decimal"] }]), { seed: 1, index: 0 })),
    "SEED_TYPE_UNKNOWN",
  );
  assert.equal(
    code(() => syntheticDocument(shaped([{ segments: ["x"], declared_types: ["string"] }]), { seed: 1, index: -1 })),
    "SEED_INDEX_INVALID",
  );
  const indexed = (indexes) => ({
    ...shaped([{ segments: ["x"], declared_types: ["string"] }]),
    indexes,
  });
  for (const indexes of [
    "x_1",
    [null],
    [{ name: "_id_", key: [["_id", 1]] }],
    [{ name: "x_1", key: [] }],
    [{ name: "x_1", key: [["x", 2]] }],
    [{ name: "x 1", key: [["x", 1]] }],
    [{ name: "x_1", key: [["x", 1]] }, { name: "x_1", key: [["x", -1]] }],
  ]) {
    assert.equal(code(() => buildSeedArchive([indexed(indexes)], { seed: 1 })), "SEED_CONTRACT_SHAPE", JSON.stringify(indexes));
  }
});

test("(6) parseArgs accepts the documented flags and refuses everything else", () => {
  assert.deepEqual(parseArgs(["--seed", "7", "--out", "/tmp/x.gz"]), {
    seed: 7,
    docsPerCollection: 3,
    db: "test",
    out: "/tmp/x.gz",
  });
  assert.deepEqual(
    parseArgs(["--seed", "4294967295", "--docs-per-collection", "50", "--db", "preview", "--out", "o"]),
    { seed: 4294967295, docsPerCollection: 50, db: "preview", out: "o" },
  );
  for (const argv of [
    [],
    ["--out", "o"],
    ["--seed", "1"],
    ["--seed", "-1", "--out", "o"],
    ["--seed", "4294967296", "--out", "o"],
    ["--seed", "1.5", "--out", "o"],
    ["--seed", "0x10", "--out", "o"],
    ["--seed", "1", "--docs-per-collection", "0", "--out", "o"],
    ["--seed", "1", "--docs-per-collection", "51", "--out", "o"],
    ["--seed", "1", "--seed", "2", "--out", "o"],
    ["--seed", "1", "--out", "o", "--uri", "x"],
    ["--seed", "1", "--out"],
  ]) {
    assert.equal(parseArgs(argv), null, argv.join(" "));
  }
});

test("the D4-P preview seed omits purge-before-migrate paths so load can run", () => {
  const purged = purgeBeforeMigratePaths();
  assert.ok(purged.has("usermycashbacks.buyerToken"));
  assert.ok(purged.has("users.id_card"));
  const omitted = omitPurgeBeforeMigratePaths(loadCodeContracts(), purged);
  const byName = new Map(omitted.map((contract) => [contract.namespace.collection, contract]));
  for (const path of purged) {
    const [collection, ...segments] = path.split(".");
    const contract = byName.get(collection);
    if (contract === undefined) continue;
    assert.equal(
      contract.paths.some((entry) => entry.segments.join(".") === segments.join(".")),
      false,
      path,
    );
  }
});

/** The CLI in process, with its output captured instead of printed. */
async function runMain(argv, deps = {}) {
  const out = [];
  const err = [];
  const code = await main(argv, {}, {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    ...deps,
  });
  return { code, stdout: out.join(""), stderr: err.join("") };
}

test("(6) the CLI refuses an --out inside the repository, an existing file and a missing --seed", async () => {
  const inside = join(REPO_ROOT, `synthetic-seed-refusal-${process.pid}.archive.gz`);
  try {
    const refused = await runMain(["--seed", "1", "--out", inside]);
    assert.equal(refused.code, 2);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, /OUT_INSIDE_REPOSITORY/);
    assert.equal(existsSync(inside), false);
  } finally {
    // A regressed guard must not leave an archive in the repository.
    rmSync(inside, { force: true });
  }

  const dir = mkdtempSync(join(tmpdir(), "synthetic-seed-"));
  try {
    const existing = join(dir, "existing.archive.gz");
    writeFileSync(existing, "keep");
    const kept = await runMain(["--seed", "1", "--out", existing]);
    assert.equal(kept.code, 2);
    assert.match(kept.stderr, /OUT_EXISTS/);
    assert.equal(readFileSync(existing, "utf8"), "keep");

    const fresh = join(dir, "fresh.archive.gz");
    const usage = await runMain(["--out", fresh]);
    assert.equal(usage.code, 2);
    assert.match(usage.stderr, /usage:/);
    assert.equal(existsSync(fresh), false);

    const orphan = join(dir, "missing-parent", "fresh.archive.gz");
    const parent = await runMain(["--seed", "1", "--out", orphan]);
    assert.equal(parent.code, 2);
    assert.match(parent.stderr, /OUT_PARENT_MISSING/);
    assert.equal(existsSync(orphan), false);

    const reserved = await runMain(["--seed", "1", "--db", "admin", "--out", fresh]);
    assert.equal(reserved.code, 2);
    assert.match(reserved.stderr, /SEED_DB_INVALID/);
    assert.equal(existsSync(fresh), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("(6) a self-check finding exits 1, writes nothing and names only rules and counts", async () => {
  // A contract segment that is data rather than a schema name: the generator
  // emits it as a field name, and only the self-check stands in the way.
  const planted = "planted.person@example.com";
  const contract = {
    namespace: { db: null, collection: "seed_probe" },
    paths: [{ segments: [planted], declared_types: ["string"] }],
  };
  const dir = mkdtempSync(join(tmpdir(), "synthetic-seed-"));
  try {
    const out = join(dir, "refused.archive.gz");
    const run = await runMain(["--seed", "1", "--out", out], { contracts: [contract] });
    assert.equal(run.code, 1);
    assert.equal(existsSync(out), false);
    assert.equal(run.stdout, "");
    assert.match(run.stderr, /field-name/);
    assert.ok(!run.stderr.includes(planted));
    assert.ok(!run.stderr.includes("example.com"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("(6) the CLI writes a 0600 archive outside the repository and prints a value-free summary", () => {
  const dir = mkdtempSync(join(tmpdir(), "synthetic-seed-"));
  try {
    const out = join(dir, "preview-seed.archive.gz");
    const run = spawnSync(process.execPath, [CLI, "--seed", "7", "--out", out], {
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    const lines = run.stdout.trim().split("\n");
    assert.equal(lines.length, 1);
    const summary = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(summary), [
      "schema",
      "seed",
      "db",
      "namespaces",
      "documents",
      "indexes",
      "indexes_left_out",
      "archive_sha256",
    ]);
    assert.equal(summary.schema, SEED_SCHEMA);
    assert.equal(summary.seed, 7);
    assert.equal(summary.namespaces, contracts.length);
    assert.equal(summary.archive_sha256, sha256(readFileSync(out)));
    const omitted = omitPurgeBeforeMigratePaths(contracts);
    assert.deepEqual(summary, buildSeedArchive(omitted, { seed: 7 }).summary);
    assert.notEqual(summary.archive_sha256, buildSeedArchive(contracts, { seed: 7 }).summary.archive_sha256);
    assert.ok(!run.stdout.includes("syn-"));
    assert.ok(!run.stdout.includes("@example.invalid"));
    assert.ok(!run.stderr.includes("syn-"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// (7) The rs0 tier: what mongorestore would do with the archive, on a real
// server. Documents first, then the metadata's indexes in one createIndexes
// per collection; a collection whose batch fails is retried one index at a
// time, so the failure names its index.

const URI = process.env.WORKLOAD_MONGO_URI;

test(
  "on a throwaway rs0, every index in the archive builds over its documents, and the left-out one is refused",
  { skip: URI ? false : "WORKLOAD_MONGO_URI is not set", timeout: 140_000 },
  async () => {
    // Under the workload's throwaway prefix, so this test and the D4-P
    // workload test can share one throwaway mongod.
    const db = `d4p_workload_seed_${randomBytes(4).toString("hex")}`;
    const { archive, summary } = buildSeedArchive(contracts, { seed: 11, db });
    const { prelude, namespaces } = await readBack(archive);
    const client = new MongoClient(URI, { directConnection: true, serverSelectionTimeoutMS: 10_000 });
    let guarded = false;
    try {
      await assertWorkloadThrowaway(client);
      guarded = true;
      const database = client.db(db);
      const failures = [];
      let built = 0;
      for (const ns of prelude.namespaces) {
        // promoteValues: false keeps Int32, Int64 and Double as written.
        const docs = namespaces
          .get(`${db}.${ns.collection}`)
          .docs.map((raw) => BSON.deserialize(raw, { promoteValues: false }));
        await database.collection(ns.collection).insertMany(docs, { ordered: true });
        const specs = BSON.EJSON.parse(ns.metadata, { relaxed: true }).indexes.slice(1);
        if (specs.length === 0) continue;
        try {
          await database.command({ createIndexes: ns.collection, indexes: specs });
          built += specs.length;
          continue;
        } catch {
          // Named below, one index at a time.
        }
        for (const spec of specs) {
          try {
            await database.command({ createIndexes: ns.collection, indexes: [spec] });
            built += 1;
          } catch (error) {
            failures.push(`${ns.collection}.${spec.name}: ${error?.codeName ?? error?.name}`);
          }
        }
      }
      assert.deepEqual(failures, []);
      assert.equal(built, summary.indexes);

      // The parity check the checklist runs after a restore: _id_ in every
      // namespace plus the summary's indexes.
      let listed = 0;
      for (const ns of prelude.namespaces) {
        listed += (await database.collection(ns.collection).listIndexes().toArray()).length;
      }
      assert.equal(listed, summary.namespaces + summary.indexes);

      // Leaving the index out is right only while the server refuses it.
      assert.deepEqual(summary.indexes_left_out, LEFT_OUT);
      for (const qualified of summary.indexes_left_out) {
        const dot = qualified.indexOf(".");
        const collection = qualified.slice(0, dot);
        const index = contracts
          .find((contract) => contract.namespace.collection === collection)
          .indexes.find((candidate) => candidate.name === qualified.slice(dot + 1));
        await assert.rejects(
          database.command({ createIndexes: collection, indexes: [expectedSpec(index)] }),
          (error) => {
            assert.equal(error?.codeName, "CannotCreateIndex", qualified);
            return true;
          },
        );
      }
    } finally {
      if (guarded) await client.db(db).dropDatabase().catch(() => {});
      await client.close();
    }
  },
);
