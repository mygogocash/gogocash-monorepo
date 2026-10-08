// The synthetic preview re-seed generator (#3014 P2, preview-data provenance).
//
// The preview database is seeded from this archive and never from production
// data. Its only inputs are the committed code contracts
// (packages/db/contracts/code, via loadCodeContracts) and a 32-bit seed: it
// opens no connection, reads no environment and uses no clock or ambient
// randomness, so one seed always yields the same bytes.
//
// Shape. One namespace `<db>.<collection>` per contract, sorted, each with its
// indexes, its documents, and an EOF block right after its documents.
// mongorestore hands a namespace to one of its parallel workers (four by
// default) when the namespace's first block arrives and frees that worker only
// at its EOF, so an archive that opened every namespace before the first EOF
// would hang it on the fifth namespace.
//
// Indexes. `_id_` plus every index the contract commits, autoIndex or not.
// The API builds only the autoIndex ones when it boots; the rest (unique and
// idempotency indexes among them) come from migration scripts such as the
// API's `migrate:hot-query-indexes`. An archive without them would restore a
// preview that accepts duplicates production refuses. An index is left out,
// and named in the summary's indexes_left_out, when the server may refuse to
// build it, because mongorestore stops on that: a partial filter beyond the
// operators MongoDB documents for partial indexes (equality, $exists: true,
// $gt, $gte, $lt, $lte, $type, $in), which today is only
// mycashbackclaimotps.uniq_live_mycashback_claim_contact and its `$ne`, or an
// index option the generator does not know. Each spec carries v, the key in
// the contract's order, the name, and only the options that change the index.
//
// Documents. Each is the contract's declared paths laid out as a tree: `*` is
// a one-element array, an undeclared parent is a subdocument, and `_id` comes
// first (an ObjectId when the contract does not declare it). Leaves take the
// first non-null declared type:
//
//   string    syn-<collection>-<index>-<k>   (k = the path's position)
//             syn<index>k<k>@example.invalid on a path matching /email/i
//             +668000 and the index in 5 digits on a phone-like path
//   int, long the document index (`__v` is Int32 0)
//   double    index + 0.5
//   date      2026-01-01T00:00:00Z plus `index` days
//   objectId  SYNTHETIC_OID_PREFIX and 8 bytes from the seeded mulberry32
//   bool      false; null, object and array: null, {} and []
//   mixed     { syn: "syn-<collection>-<index>-<k>" }, not {}: committed
//             unique indexes key Mixed paths (user_id and others), and the
//             same {} in every document would stop them from building
//   binData   an empty subtype-0 binary
//
// Every value that can differ across the documents of a collection does, so
// the archive's unique indexes build over the seeded data. Documents in a
// collection with a TTL index can expire soon after a restore: their dates
// start at 2026-01-01.
//
// Container. Built on the census fixture writer's primitives: raw-bson-writer
// for every document and archive-writer's preludeBytes, blockBytes and gzip
// for the prelude, the body blocks and the compression. Two deliberate
// departures: archive-writer stamps CRC 0 into its EOF headers, and
// mongorestore compares that field with the CRC-64/ECMA of the namespace's
// documents (mongorestore 100.17.0 restores this archive into mongod 8.0.28,
// #3029), so the EOF blocks are written here with the real CRC; and the gzip
// header's operating-system byte is set to 255 ("unknown", RFC 1952), because
// zlib stamps 19 on macOS and 3 on Linux and the digest must not depend on
// where the archive is made.
// The deflate stream itself is zlib's; a different zlib build may compress
// differently, so archive_sha256 is a receipt for one file, not a promise
// across Node builds.
//
// The self-check. findNonSyntheticValues walks raw documents (the generator's
// own, read back, or anything else) and reports every value or field name
// that is not one of the shapes above, as { ns, path, rule } with names that
// are not schema-like replaced by `?`: it never echoes a value.

import { createHash } from "node:crypto";

import {
  validateDocument,
  walkDocument,
} from "../../../packages/data-model/src/bson-walk.ts";
import {
  TERMINATOR,
  blockBytes,
  gzip,
  preludeBytes,
} from "../../../packages/data-model/test/fixtures/archive-writer.ts";
import {
  arr,
  binary,
  bool,
  concat,
  date,
  doc,
  double,
  int32,
  int64,
  nul,
  objectId,
  str,
  sub,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { createRng } from "../../../packages/data-model/test/property/prng.ts";

export const SEED_SCHEMA = "synthetic-preview-seed/v1";
/** RFC 2606 reserves .invalid: no address under it can ever be delivered. */
export const SYNTHETIC_EMAIL_DOMAIN = "example.invalid";
/** Followed by the document index in 5 digits. */
export const SYNTHETIC_PHONE_PREFIX = "+668000";
export const SYNTHETIC_STRING_PREFIX = "syn-";
/** "SYN\0": no ObjectId minted by a server in this century starts this way. */
export const SYNTHETIC_OID_PREFIX = Object.freeze([0x53, 0x59, 0x4e, 0x00]);

/** A refused input. The message names a code, collections and path positions only. */
export class SeedError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.name = "SeedError";
    this.code = code;
  }
}

const UINT32_MAX = 0xffffffff;
const MAX_DOCS_PER_COLLECTION = 50;
const JAN_1_2026 = Date.UTC(2026, 0, 1);
const DAY_MS = 86_400_000;
const MAX_BSON_DOCUMENT = 16 * 1024 * 1024;
const SERVER_VERSION = "8.0.28";
const ID_INDEX_SPEC = '{"v":2,"key":{"_id":1},"name":"_id_"}';
const INDEX_NAME = /^[A-Za-z0-9_.$-]{1,127}$/;
const INDEX_DIRECTIONS = new Set([1, -1, "text", "2d", "2dsphere", "hashed"]);
/** Contract index fields: the identity, the options emitted, and two notes. */
const INDEX_FIELDS = new Set(["name", "key", "source", "autoIndex_effective"]);
const INDEX_OPTIONS = ["unique", "sparse", "partialFilterExpression", "expireAfterSeconds", "collation"];
/** Partial-filter operators MongoDB documents; `$exists` only as true. */
const PARTIAL_FILTER_OPERATORS = new Set(["$eq", "$gt", "$gte", "$lt", "$lte", "$type", "$in"]);
const GZIP_OS_BYTE = 9;
const GZIP_OS_UNKNOWN = 0xff;

const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;
const RESERVED_DATABASES = new Set(["admin", "config", "local"]);
const COLLECTION_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}$/;
const EMAIL_PATH = /email/i;
const PHONE_PATH = /phone|mobile|msisdn|tel/i;
const DECLARED_TYPES = new Set([
  "string",
  "int",
  "long",
  "double",
  "date",
  "objectId",
  "bool",
  "null",
  "mixed",
  "object",
  "array",
  "binData",
]);

const utf8 = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

// ---------------------------------------------------------------------------
// Generation

function assertSeed(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > UINT32_MAX) {
    throw new SeedError("SEED_INVALID", "the seed must be an integer in 0..4294967295");
  }
}

function assertIndex(index) {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_DOCS_PER_COLLECTION) {
    throw new SeedError("SEED_INDEX_INVALID", `the index must be an integer in 0..${MAX_DOCS_PER_COLLECTION - 1}`);
  }
}

function collectionOf(contract) {
  const collection = contract?.namespace?.collection;
  if (
    typeof collection !== "string" ||
    !COLLECTION_NAME.test(collection) ||
    collection.startsWith("system.")
  ) {
    throw new SeedError("SEED_CONTRACT_SHAPE", "a contract names no usable collection");
  }
  return collection;
}

const newNode = () => ({ children: new Map(), star: null, types: null, k: -1, path: "" });

function shapeError(collection, k, reason) {
  return new SeedError("SEED_CONTRACT_SHAPE", `${collection} path ${k}: ${reason}`);
}

/** The contract's declared paths as a tree; `*` is an array's element. */
function treeOf(contract) {
  const collection = collectionOf(contract);
  if (!Array.isArray(contract.paths)) throw shapeError(collection, -1, "no paths");
  const root = newNode();
  contract.paths.forEach((path, k) => {
    const segments = path?.segments;
    const types = path?.declared_types;
    if (!Array.isArray(segments) || segments.length === 0 || segments[0] === "*") {
      throw shapeError(collection, k, "a path starts with a named field");
    }
    for (const segment of segments) {
      if (typeof segment !== "string" || segment === "" || segment.includes("\0")) {
        throw shapeError(collection, k, "a segment is empty or holds a NUL");
      }
    }
    if (!Array.isArray(types) || types.length === 0) {
      throw shapeError(collection, k, "no declared type");
    }
    for (const type of types) {
      if (!DECLARED_TYPES.has(type)) {
        throw new SeedError("SEED_TYPE_UNKNOWN", `${collection} path ${k}: a declared type the generator does not know`);
      }
    }
    let node = root;
    for (const segment of segments) {
      if (segment === "*") {
        if (node.children.size > 0) throw shapeError(collection, k, "both an array and a subdocument");
        node.star ??= newNode();
        node = node.star;
      } else {
        if (node.star !== null) throw shapeError(collection, k, "both an array and a subdocument");
        if (!node.children.has(segment)) node.children.set(segment, newNode());
        node = node.children.get(segment);
      }
    }
    if (node.types !== null) throw shapeError(collection, k, "declared twice");
    node.types = types;
    node.k = k;
    node.path = segments.join(".");
  });
  // Raw-only contracts declare unique indexes on paths the scanner never
  // saw as fields. Graft those key paths so every document's unique key
  // differs and mongorestore can build the index (#3026).
  graftUniqueIndexPaths(root, contract);
  return { collection, root };
}

const DATE_LIKE = /(?:At|_at|expiresAt)$/;

/** Ensure each unique index key path has a typed leaf the renderer can fill. */
function graftUniqueIndexPaths(root, contract) {
  const indexes = contract.indexes;
  if (!Array.isArray(indexes)) return;
  let syntheticK = 10_000;
  for (const index of indexes) {
    if (index?.unique !== true || !Array.isArray(index.key)) continue;
    for (const part of index.key) {
      if (!Array.isArray(part) || typeof part[0] !== "string" || part[0] === "") continue;
      const segments = part[0].split(".");
      // Nested/array unique keys already come from declared paths; skip those.
      if (segments.some((segment) => segment === "" || segment === "*")) continue;
      let node = root;
      let skipped = false;
      for (const segment of segments) {
        if (node.star !== null) {
          skipped = true;
          break;
        }
        if (!node.children.has(segment)) node.children.set(segment, newNode());
        node = node.children.get(segment);
      }
      if (skipped) continue;
      if (node.types !== null || node.children.size > 0 || node.star !== null) continue;
      const leaf = segments[segments.length - 1] ?? "";
      node.types = DATE_LIKE.test(leaf) ? ["date"] : ["string"];
      node.k = syntheticK;
      syntheticK += 1;
      node.path = part[0];
    }
  }
}

const fieldName = (name) => utf8.encode(name);

/** FNV-1a, so each collection draws its own ObjectId tails. */
function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (const byte of utf8.encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * The PRNG seed of one document. Both multiplications are by odd constants,
 * so for one collection distinct seeds, and for one seed distinct indexes,
 * give distinct document seeds.
 */
function documentSeed(seed, collection, index) {
  const base = (fnv1a(collection) ^ Math.imul(seed, 0x85ebca6b)) >>> 0;
  return (base ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
}

const syntheticText = (collection, index, k) =>
  `${SYNTHETIC_STRING_PREFIX}${collection}-${index}-${k}`;

function stringValue(node, ctx) {
  if (EMAIL_PATH.test(node.path)) return `syn${ctx.index}k${node.k}@${SYNTHETIC_EMAIL_DOMAIN}`;
  if (PHONE_PATH.test(node.path)) {
    return `${SYNTHETIC_PHONE_PREFIX}${String(ctx.index).padStart(5, "0")}`;
  }
  return syntheticText(ctx.collection, ctx.index, node.k);
}

const objectIdBytes = (rng) => Uint8Array.of(...SYNTHETIC_OID_PREFIX, ...rng.bytes(8));

function leaf(name, node, ctx) {
  if (node.path === "__v") return int32(name, 0);
  const type = node.types.find((t) => t !== "null") ?? "null";
  switch (type) {
    case "string":
      return str(name, stringValue(node, ctx));
    case "int":
      return int32(name, ctx.index);
    case "long":
      return int64(name, BigInt(ctx.index));
    case "double":
      return double(name, ctx.index + 0.5);
    case "date":
      return date(name, BigInt(JAN_1_2026 + ctx.index * DAY_MS));
    case "objectId":
      return objectId(name, objectIdBytes(ctx.rng));
    case "bool":
      return bool(name, 0);
    case "mixed":
      return sub(name, str("syn", syntheticText(ctx.collection, ctx.index, node.k)));
    case "object":
      return sub(name);
    case "array":
      return arr(name);
    case "binData":
      return binary(name, 0, []);
    default:
      return nul(name);
  }
}

function element(name, node, ctx) {
  if (node.star !== null) return arr(name, (key) => element(key, node.star, ctx));
  if (node.children.size > 0) {
    return sub(
      name,
      ...[...node.children].map(([child, value]) => element(fieldName(child), value, ctx)),
    );
  }
  return leaf(name, node, ctx);
}

function render({ collection, root }, seed, index) {
  const ctx = { collection, index, rng: createRng(documentSeed(seed, collection, index)) };
  const id = root.children.get("_id");
  const elements = [
    id === undefined ? objectId("_id", objectIdBytes(ctx.rng)) : element("_id", id, ctx),
  ];
  for (const [name, node] of root.children) {
    if (name !== "_id") elements.push(element(fieldName(name), node, ctx));
  }
  return doc(...elements);
}

// ---------------------------------------------------------------------------
// Indexes

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** One field's condition in a partial filter: equality or documented operators. */
function buildableCondition(condition) {
  if (!isPlainObject(condition)) return true;
  const operators = Object.keys(condition);
  if (!operators.some((operator) => operator.startsWith("$"))) return true;
  return operators.every((operator) => {
    if (operator === "$exists") return condition[operator] === true;
    if (operator === "$in") return Array.isArray(condition[operator]);
    return PARTIAL_FILTER_OPERATORS.has(operator);
  });
}

/** Whether a partial filter uses only what MongoDB documents for partial indexes. */
function buildableFilter(filter) {
  return (
    isPlainObject(filter) &&
    Object.entries(filter).every(
      ([field, condition]) => !field.startsWith("$") && buildableCondition(condition),
    )
  );
}

/** Whether every field of a contract index is one the generator knows how to emit. */
function buildableIndex(index) {
  for (const field of Object.keys(index)) {
    if (!INDEX_FIELDS.has(field) && !INDEX_OPTIONS.includes(field)) return false;
  }
  if (index.partialFilterExpression !== undefined && !buildableFilter(index.partialFilterExpression)) {
    return false;
  }
  if (
    index.expireAfterSeconds !== undefined &&
    !(Number.isInteger(index.expireAfterSeconds) && index.expireAfterSeconds >= 0)
  ) {
    return false;
  }
  if (index.collation !== undefined && !(isPlainObject(index.collation) && typeof index.collation.locale === "string")) {
    return false;
  }
  return true;
}

/** The contract's committed indexes, checked for the shape every contract index has. */
function indexesOf(contract, collection) {
  const indexes = contract.indexes ?? [];
  if (!Array.isArray(indexes)) throw shapeError(collection, -1, "indexes is not a list");
  const names = new Set();
  indexes.forEach((index, position) => {
    const where = `${collection} index ${position}`;
    if (!isPlainObject(index) || typeof index.name !== "string" || !INDEX_NAME.test(index.name)) {
      throw new SeedError("SEED_CONTRACT_SHAPE", `${where}: no usable name`);
    }
    if (index.name === "_id_" || names.has(index.name)) {
      throw new SeedError("SEED_CONTRACT_SHAPE", `${where}: a name used twice`);
    }
    names.add(index.name);
    const key = index.key;
    if (
      !Array.isArray(key) ||
      key.length === 0 ||
      !key.every(
        (part) =>
          Array.isArray(part) &&
          part.length === 2 &&
          typeof part[0] === "string" &&
          part[0] !== "" &&
          INDEX_DIRECTIONS.has(part[1]),
      )
    ) {
      throw new SeedError("SEED_CONTRACT_SHAPE", `${where}: an unusable key`);
    }
  });
  return indexes;
}

/**
 * One createIndexes spec as mongodump writes it to the metadata: v, key in
 * the contract's order, name, then only the options that change the index.
 * The key is spelled out pair by pair so no field name is ever reordered.
 */
function indexSpec(index) {
  const key = index.key
    .map(([path, direction]) => `${JSON.stringify(path)}:${JSON.stringify(direction)}`)
    .join(",");
  const parts = [`"v":2`, `"key":{${key}}`, `"name":${JSON.stringify(index.name)}`];
  if (index.unique === true) parts.push(`"unique":true`);
  if (index.sparse === true) parts.push(`"sparse":true`);
  for (const option of ["partialFilterExpression", "expireAfterSeconds", "collation"]) {
    if (index[option] !== undefined) parts.push(`${JSON.stringify(option)}:${JSON.stringify(index[option])}`);
  }
  return `{${parts.join(",")}}`;
}

/** The namespace metadata, and the names of the indexes it leaves out. */
function metadataOf(contract, collection) {
  const specs = [ID_INDEX_SPEC];
  const leftOut = [];
  for (const index of indexesOf(contract, collection)) {
    if (buildableIndex(index)) specs.push(indexSpec(index));
    else leftOut.push(`${collection}.${index.name}`);
  }
  return {
    metadata: `{"options":{},"indexes":[${specs.join(",")}]}`,
    indexes: specs.length - 1,
    leftOut,
  };
}

// ---------------------------------------------------------------------------
// Documents

/** Document `index` of the contract's collection under `seed`, as raw BSON. */
export function syntheticDocument(contract, { seed, index }) {
  assertSeed(seed);
  assertIndex(index);
  return render(treeOf(contract), seed, index);
}

// CRC-64/ECMA as Go's hash/crc64 computes it (reflected, all-ones in and
// out), on two 32-bit halves so the per-byte step needs no BigInt.
const CRC64_TABLE = (() => {
  const poly = 0xc96c5795d7870f42n;
  const high = new Uint32Array(256);
  const low = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let crc = BigInt(n);
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1n ? (crc >> 1n) ^ poly : crc >> 1n;
    high[n] = Number(crc >> 32n);
    low[n] = Number(crc & 0xffffffffn);
  }
  return { high, low };
})();

/** The signed 64-bit CRC of the documents, as an EOF header's CRC field holds it. */
function crc64(documents) {
  let high = 0xffffffff;
  let low = 0xffffffff;
  for (const bytes of documents) {
    for (const byte of bytes) {
      const at = (low ^ byte) & 0xff;
      low = (((low >>> 8) | (high << 24)) ^ CRC64_TABLE.low[at]) >>> 0;
      high = ((high >>> 8) ^ CRC64_TABLE.high[at]) >>> 0;
    }
  }
  const crc = (BigInt(~high >>> 0) << 32n) | BigInt(~low >>> 0);
  return BigInt.asIntN(64, crc);
}

function eofBlock(db, collection, documents) {
  const header = doc(
    str("db", db),
    str("collection", collection),
    bool("EOF", 1),
    int64("CRC", crc64(documents)),
  );
  return concat(header, TERMINATOR);
}

/**
 * The gzipped mongodump archive of `docsPerCollection` documents for each
 * contract in database `db`, and its value-free summary.
 *
 * @param {readonly unknown[]} contracts
 * @param {{ seed: number, docsPerCollection?: number, db?: string }} [options]
 */
export function buildSeedArchive(contracts, { seed, docsPerCollection = 3, db = "test" } = {}) {
  assertSeed(seed);
  if (
    !Number.isInteger(docsPerCollection) ||
    docsPerCollection < 1 ||
    docsPerCollection > MAX_DOCS_PER_COLLECTION
  ) {
    throw new SeedError("SEED_DOCS_INVALID", `documents per collection must be 1..${MAX_DOCS_PER_COLLECTION}`);
  }
  if (typeof db !== "string" || !DATABASE_NAME.test(db) || RESERVED_DATABASES.has(db)) {
    throw new SeedError("SEED_DB_INVALID", "the database must be a plain name other than admin, config or local");
  }
  if (!Array.isArray(contracts)) throw new SeedError("SEED_CONTRACT_SHAPE", "contracts must be a list");

  const trees = contracts
    .map((contract) => {
      const tree = treeOf(contract);
      return { ...tree, ...metadataOf(contract, tree.collection) };
    })
    .sort((a, b) => (a.collection < b.collection ? -1 : 1));
  for (let i = 1; i < trees.length; i += 1) {
    if (trees[i].collection === trees[i - 1].collection) {
      throw new SeedError("SEED_CONTRACT_DUPLICATE", `${trees[i].collection} has two contracts`);
    }
  }

  const namespaces = [];
  const body = [];
  for (const tree of trees) {
    const docs = Array.from({ length: docsPerCollection }, (_, index) => render(tree, seed, index));
    namespaces.push({ db, collection: tree.collection, type: "collection", metadata: tree.metadata });
    body.push(blockBytes({ db, collection: tree.collection, docs }), eofBlock(db, tree.collection, docs));
  }

  const archive = gzip(concat(preludeBytes({ serverVersion: SERVER_VERSION, namespaces }), ...body));
  archive[GZIP_OS_BYTE] = GZIP_OS_UNKNOWN;
  return {
    archive,
    summary: {
      schema: SEED_SCHEMA,
      seed,
      db,
      namespaces: namespaces.length,
      documents: namespaces.length * docsPerCollection,
      indexes: trees.reduce((sum, tree) => sum + tree.indexes, 0),
      indexes_left_out: trees.flatMap((tree) => tree.leftOut).sort(),
      archive_sha256: createHash("sha256").update(archive).digest("hex"),
    },
  };
}

// ---------------------------------------------------------------------------
// The self-check

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SYNTHETIC_STRING = new RegExp(`^${escapeRegExp(SYNTHETIC_STRING_PREFIX)}[A-Za-z0-9_.-]+-\\d{1,2}-\\d{1,5}$`);
const SYNTHETIC_EMAIL = new RegExp(`^syn\\d{1,2}k\\d{1,5}@${escapeRegExp(SYNTHETIC_EMAIL_DOMAIN)}$`);
const SYNTHETIC_PHONE = new RegExp(`^${escapeRegExp(SYNTHETIC_PHONE_PREFIX)}\\d{5}$`);
const PHONE_LIKE = /^\+?[0-9][0-9 ().-]{6,}$/;
/** Field names a schema declares; anything else may be data used as a name. */
const SCHEMA_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

const TYPE = Object.freeze({
  double: 0x01,
  string: 0x02,
  object: 0x03,
  array: 0x04,
  binData: 0x05,
  objectId: 0x07,
  bool: 0x08,
  date: 0x09,
  null: 0x0a,
  int: 0x10,
  long: 0x12,
});

const indexLike = (value) => value >= 0 && value < MAX_DOCS_PER_COLLECTION;

function stringRule(text, path) {
  if (text === null) return "string-shape";
  if (SYNTHETIC_STRING.test(text) || SYNTHETIC_EMAIL.test(text) || SYNTHETIC_PHONE.test(text)) return null;
  if (text.includes("@") || EMAIL_PATH.test(path)) return "email-domain";
  if (PHONE_LIKE.test(text) || PHONE_PATH.test(path)) return "phone-range";
  return "string-shape";
}

function decodeOrNull(bytes) {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return null;
  }
}

/** The rule a scalar element breaks, or null. */
function valueRule(bytes, view, el, path) {
  const at = el.valueStart;
  switch (el.type) {
    case TYPE.string:
      return stringRule(decodeOrNull(bytes.subarray(at + 4, el.valueEnd - 1)), path);
    case TYPE.objectId:
      return SYNTHETIC_OID_PREFIX.every((byte, i) => bytes[at + i] === byte) ? null : "object-id-prefix";
    case TYPE.int:
      return indexLike(view.getInt32(at, true)) ? null : "number-range";
    case TYPE.long:
      return indexLike(Number(view.getBigInt64(at, true))) ? null : "number-range";
    case TYPE.double: {
      const value = view.getFloat64(at, true) - 0.5;
      return Number.isInteger(value) && indexLike(value) ? null : "number-range";
    }
    case TYPE.date: {
      const offset = Number(view.getBigInt64(at, true)) - JAN_1_2026;
      return offset >= 0 && offset < MAX_DOCS_PER_COLLECTION * DAY_MS ? null : "date-range";
    }
    case TYPE.binData:
      return view.getInt32(at, true) === 0 && bytes[at + 4] === 0 ? null : "binary-payload";
    case TYPE.bool:
    case TYPE.null:
      return null;
    default:
      return "unexpected-type";
  }
}

function scan(bytes, view, start, depth, prefix, isArray, report) {
  walkDocument(bytes, start, depth).forEach((el, position) => {
    const name = decodeOrNull(bytes.subarray(el.nameStart, el.nameEnd));
    let segment;
    if (isArray) {
      segment = "*";
      if (name !== String(position)) report(prefix === "" ? segment : `${prefix}.${segment}`, "field-name");
    } else {
      segment = name !== null && SCHEMA_NAME.test(name) ? name : "?";
    }
    const path = prefix === "" ? segment : `${prefix}.${segment}`;
    if (segment === "?") report(path, "field-name");
    if (el.type === TYPE.object || el.type === TYPE.array) {
      scan(bytes, view, el.valueStart, depth + 1, path, el.type === TYPE.array, report);
      return;
    }
    const rule = valueRule(bytes, view, el, path);
    if (rule !== null) report(path, rule);
  });
}

/**
 * Every value or field name in `entries` that the generator would not have
 * written, in document order. Findings carry the namespace, a path of
 * schema-like names (`*` for an array element, `?` for any other name) and
 * the rule, never a value.
 */
export function findNonSyntheticValues(entries) {
  const findings = [];
  for (const { ns, raw } of entries) {
    const report = (path, rule) => findings.push({ ns, path, rule });
    try {
      validateDocument(raw);
    } catch {
      report("", "malformed-document");
      continue;
    }
    if (raw.length > MAX_BSON_DOCUMENT) report("", "document-size");
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    scan(raw, view, 0, 0, "", false, report);
  }
  return findings;
}
