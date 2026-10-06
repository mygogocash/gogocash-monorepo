// The synthetic mongodump archive behind every census test (#3029).
//
// Nothing here is real data. Every document is built byte by byte with
// @gogocash/data-model's raw-bson-writer, because most edge cases cannot come
// from a JS object: duplicate field names, invalid UTF-8 in names and values,
// interior NUL, -0 and NaN payloads, Decimal128 specials, out-of-range dates
// and out-of-order array keys. The archive container comes from the same
// package's archive-writer, so the census reads it through the #3046 reader
// exactly as it will read a real dump.
//
// Namespaces: the code-known collections users, withdraws, usermycashbacks
// and rate_limit_hits (shapes the later slices need too: mycashback_linked_ids
// repeats (a)/(b)/(c), orphan and string user_id references, money doubles,
// -0 and a non-canonical atomic amount string), census_edges with one
// document per BSON edge class plus an oversized and a malformed document, a
// view, one system database and one unexpected non-empty database.
//
// Data used as field names. users, withdraws and usermycashbacks also hold
// schema-looking names that are data (short handles), where only the
// collection's code contract keeps them out of the output: under a declared
// Mixed path (users.consent), under a declared subdocument (the metadata of
// a usermycashbacks balance), under an undeclared field (users.followers) and
// as 52 undeclared top-level names spread over the four withdraws, no more
// than 13 in one document.
//
// CANARIES lists values that are in the fixture and must never appear in any
// census output. fixture.test.mjs proves each of them is really present.
// CONTRACT_GUARDED_CANARIES is the subset that reads like schema: a namespace
// without a code contract would print such a name (plan §3 scan 2's literal
// rule), so only a run with the committed contracts can keep them out.
// Payload bytes are low-entropy on purpose: check:hidden-code and gitleaks
// scan this file.
//
// Indexes, for the index half of scan 8 (lib/index-reconcile.mjs). Beside the
// live-only indexes (users email_1 and phone_1, withdraws user_id_1 and
// tx_hash_1, the rate_limit_hits TTL), users holds an exact copy of its code
// unique uniq_user_referral_code, withdraws holds its code index
// status_1_createdAt_-1 under another name, and two indexes carry a
// partial-filter literal that is not in code: withdraws' code index
// withdraw_mode_1_status_1 with a different filter, and the live-only users
// index nickname_1. INDEX_CANARIES lists those two literals; they are in the
// namespace metadata, not in any document, and must never appear in any
// census output either.

import {
  archiveBytes,
  gzip as gzipBytes,
} from "../../../../packages/data-model/test/fixtures/archive-writer.ts";
import {
  arr,
  ascii,
  binary,
  bool,
  code,
  codeWithScope,
  date,
  dbPointer,
  decimal128,
  doc,
  double,
  doubleBits,
  element,
  int32,
  int64,
  maxKey,
  minKey,
  nul,
  objectId,
  patch,
  regex,
  str,
  sub,
  symbol,
  timestamp,
  undef,
} from "../../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

export const FIXTURE_DB = "gogocash";

/** Just above the census's 8 MiB alert line, well under the 16 MiB limit. */
export const OVERSIZED_DOCUMENT_BYTES = 8 * 1024 * 1024 + 1024;

const JAN_1_2026 = 1767225600000n;

/** A synthetic ObjectId: 0x65 0x10, eight zero bytes, then n as two bytes. */
function oid(n) {
  return Uint8Array.from([0x65, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, (n >> 8) & 0xff, n & 0xff]);
}

const oidHex = (n) => Buffer.from(oid(n)).toString("hex");
const CANARY_OID = Uint8Array.from([0xc0, 0xff, 0xee, 0xc0, 0xff, 0xee, 0xc0, 0xff, 0xee, 0xc0, 0xff, 0xee]);

/** Decimal128 bytes from the low and high 64-bit halves (little-endian). */
function decimalBytes(low, high) {
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, low, true);
  view.setBigUint64(8, high, true);
  return out;
}

const EXPONENT_BIAS = 6176n;
const DECIMAL_1_50 = decimalBytes(150n, (EXPONENT_BIAS - 2n) << 49n);
const DECIMAL_NAN = decimalBytes(0n, 0x7c00000000000000n);
const DECIMAL_INFINITY = decimalBytes(0n, 0x7800000000000000n);
const DECIMAL_NEGATIVE_ZERO = decimalBytes(0n, (1n << 63n) | (EXPONENT_BIAS << 49n));

const keyed = (prefix, from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${String(from + i).padStart(2, "0")}`);

// Value-like keys of users[0].settings, each of which must become a token.
const SETTINGS_KEYS = [
  "cafe0000cafe0000cafe0000",
  "a1b2c3d4-0000-4000-8000-000000000001",
  "canary.settings@example.invalid",
  "+66812345678",
  "2026-10-02",
  "123456789",
  "kX9qZ2mN7pL4",
];

/** Handles stored as field names; each would pass the schema-like test. */
const HANDLE_KEYS = Object.freeze(["canary_somchai", "canary.ploy", "nok_canary", "canary_mint"]);
/** 52 handle-like top-level names, 13 per withdraw: a map only across documents. */
const WITHDRAW_HANDLE_KEYS = Object.freeze(keyed("canary_handle_", 1, 52));

export const CONTRACT_GUARDED_CANARIES = Object.freeze([...HANDLE_KEYS, ...WITHDRAW_HANDLE_KEYS]);

/** Partial-filter literals in the namespace metadata that differ from code. */
export const INDEX_CANARIES = Object.freeze(["canary-index-mismatch", "canary-index-live-only"]);

export const CANARIES = Object.freeze([
  "canary.person@example.invalid",
  "canary.two@example.invalid",
  "canary.three@example.invalid",
  "+66800000001",
  "+66800000002",
  "Canary Name One",
  "canary-nick",
  "canary-tag",
  "canary-city",
  "canary-ref-code",
  "canary-not-a-date",
  "canarykey01",
  "canarykey55",
  "canarycode01",
  "canarycode60",
  ...SETTINGS_KEYS,
  "2026-01-01T00:00:00.000Z",
  "2026-01-03T10:00:00+07:00",
  "1767225600000",
  "canary-user-ref",
  "0xc0ffee01",
  "canary-string-id",
  "canary-rate-key-1",
  "canary-wrapped",
  "canarynul",
  "canary-symbol",
  "canary()",
  "canary.ns",
  "canary-scratch",
  "2026-02-03",
  "canary-tx-ref",
  ...CONTRACT_GUARDED_CANARIES,
]);

function users() {
  return [
    doc(
      objectId("_id", oid(1)),
      str("email", "canary.person@example.invalid"),
      str("phone", "+66800000001"),
      str("name", "Canary Name One"),
      arr("tags", (i) => str(i, "canary-tag")),
      sub("profile", str("city", "canary-city")),
      date("createdAt", JAN_1_2026),
      str("created_at", "2026-01-01T00:00:00.000Z"),
      // (a) a same-type repeat within one user.
      arr("mycashback_linked_ids", (i) => objectId(i, oid(101)), (i) => objectId(i, oid(101))),
      sub("refs", ...keyed("canarykey", 1, 30).map((k) => int32(k, 1))),
      sub("settings", ...SETTINGS_KEYS.map((k) => int32(k, 1)), int32("theme", 1)),
      // consent is Mixed in the code contract; followers is undeclared.
      sub("consent", int32(HANDLE_KEYS[0], 1), int32(HANDLE_KEYS[1], 1)),
      sub("followers", int32(HANDLE_KEYS[3], 1)),
    ),
    doc(
      objectId("_id", oid(2)),
      str("email", "canary.two@example.invalid"),
      str("phone", "+66800000002"),
      nul("nickname"),
      arr("tags"),
      sub("profile"),
      date("createdAt", JAN_1_2026 + 86_400_000n),
      str("created_at", "2026-01-02T03:04:05Z"),
      objectId("referred_by", oid(1)),
      // (b) a cross-type ObjectId / 24-hex string repeat within one user.
      arr("mycashback_linked_ids", (i) => objectId(i, oid(102)), (i) => str(i, oidHex(102))),
      sub("refs", ...keyed("canarykey", 31, 55).map((k) => int32(k, 1))),
    ),
    doc(
      objectId("_id", oid(3)),
      str("email", "canary.three@example.invalid"),
      str("nickname", ""),
      date("createdAt", JAN_1_2026 + 2n * 86_400_000n),
      str("created_at", "2026-01-03T10:00:00+07:00"),
      // An orphan reference: no user has this id.
      objectId("referred_by", oid(99)),
      // (c) a cross-user collision with the next user's string spelling.
      arr("mycashback_linked_ids", (i) => objectId(i, oid(103))),
    ),
    doc(
      objectId("_id", oid(4)),
      str("nickname", "canary-nick"),
      str("created_at", "canary-not-a-date"),
      str("referred_by", "canary-ref-code"),
      arr("mycashback_linked_ids", (i) => str(i, oidHex(103))),
    ),
    doc(
      objectId("_id", CANARY_OID),
      int64("phone", 66800000005n),
      sub("byCode", ...keyed("canarycode", 1, 60).map((k) => int32(k, 1))),
      str("created_at", "1767225600000"),
    ),
  ];
}

const NON_ASCII_TX = [...ascii("0xc0ffee"), 0xef, 0xbc, 0x90];

/** The n-th withdraw's 13 handle-named fields (n from 0). */
const withdrawHandles = (n) =>
  WITHDRAW_HANDLE_KEYS.slice(13 * n, 13 * (n + 1)).map((k) => bool(k, 1));

function withdraws() {
  return [
    doc(
      objectId("_id", oid(201)),
      objectId("user_id", oid(1)),
      int32("amount", 100),
      str("currency", "THB"),
      str("tx_hash", "0xc0ffee01"),
      str("authorization_amount_atomic", "1500000"),
      date("createdAt", JAN_1_2026),
      ...withdrawHandles(0),
    ),
    doc(
      objectId("_id", oid(202)),
      str("user_id", oidHex(2)),
      int64("amount", 250n),
      str("currency", "THB"),
      str("tx_hash", NON_ASCII_TX),
      // A non-canonical atomic amount string, for the money slice.
      str("authorization_amount_atomic", "1.50"),
      date("createdAt", JAN_1_2026),
      ...withdrawHandles(1),
    ),
    doc(
      objectId("_id", oid(203)),
      objectId("user_id", oid(99)),
      double("amount", 12.5),
      str("currency", "USDT"),
      str("tx_hash", ""),
      date("createdAt", JAN_1_2026),
      ...withdrawHandles(2),
    ),
    doc(
      objectId("_id", oid(204)),
      str("user_id", "canary-user-ref"),
      double("amount", -0),
      str("currency", "THB"),
      date("createdAt", JAN_1_2026),
      ...withdrawHandles(3),
    ),
  ];
}

function usermycashbacks() {
  return [
    doc(
      objectId("_id", oid(301)),
      objectId("user_id", oid(1)),
      arr(
        "balance",
        (i) => sub(i, objectId("_id", oid(311)), double("amount", 0.1 + 0.2), str("currency", "THB")),
        (i) => sub(i, objectId("_id", oid(312)), double("amount", -0), str("currency", "USD")),
      ),
      // metadata is a declared subdocument; the handle is not one of its fields.
      sub("metadata", double("firstTimeBonusAmount", 10), int32(HANDLE_KEYS[2], 1)),
      str("label", "2026-02-03"),
    ),
    doc(
      objectId("_id", oid(302)),
      str("user_id", oidHex(2)),
      arr("balance", (i) => sub(i, objectId("_id", oid(313)), int32("amount", 5))),
    ),
    doc(str("_id", "canary-string-id"), arr("balance")),
  ];
}

function rateLimitHits() {
  return [1, 2].map((n) =>
    doc(
      objectId("_id", oid(400 + n)),
      str("key", `canary-rate-key-${n}`),
      int32("count", n),
      date("expiresAt", JAN_1_2026),
    ),
  );
}

/** A document of exactly `total` bytes: an `_id` and a binary pad. */
function oversized(total) {
  // int32 length + terminator, the _id element (1 + 4 + 12) and the pad
  // element header (type, "p\0", int32 length, subtype).
  const payload = total - 5 - 17 - 8;
  return doc(objectId("_id", oid(511)), binary("p", 0, new Uint8Array(payload).fill(0x41)));
}

function censusEdges() {
  const malformedSource = doc(objectId("_id", oid(512)), bool("flag", 1));
  return [
    // Key shapes, duplicates and collisions.
    doc(
      objectId("_id", oid(501)),
      int32("a.b", 1),
      int32("$weird", 1),
      sub("wrap", str("$oid", "canary-wrapped")),
      int32("123", 1),
      int32("", 1),
      int32([0xe0, 0xb8, 0x8a], 1),
      int32([0xc3, 0x28], 1),
      int32("k".repeat(70), 1),
      int32("Email", 1),
      int32("email", 1),
      int32("id", 1),
      int32("amount", 1),
      int32("amount__t", 1),
      int32("dup", 1),
      int32("dup", 2),
    ),
    // String values: interior NUL and three kinds of invalid UTF-8; an ASCII
    // tx hash that is not hex. Then names that collide only with names of
    // other documents: DUP with dup (case), big__t with big (a generated
    // suffix) and 64 k's with 70 k's (equal after truncation to 63 bytes).
    doc(
      objectId("_id", oid(502)),
      str("nul", [...ascii("canarynul"), 0x00, ...ascii("nul")]),
      str("bad", [...ascii("canary"), 0xff, 0xfe]),
      str("overlong", [0xc0, 0xaf]),
      str("surrogate", [0xed, 0xa0, 0x80]),
      str("thai", [0xe0, 0xb8, 0x8a]),
      str("txHash", "canary-tx-ref"),
      int32("DUP", 1),
      int32("big__t", 1),
      int32("k".repeat(64), 1),
    ),
    // Doubles, Decimal128 and a large Int64.
    doc(
      objectId("_id", oid(503)),
      double("dz", -0),
      doubleBits("dnan", 0x7ff8000000000001n),
      double("dpinf", Infinity),
      double("dninf", -Infinity),
      decimal128("dec", DECIMAL_1_50),
      decimal128("decnan", DECIMAL_NAN),
      decimal128("decinf", DECIMAL_INFINITY),
      decimal128("decnz", DECIMAL_NEGATIVE_ZERO),
      int64("big", 2n ** 60n),
    ),
    // The Int32 / Int64 / Double split at one path.
    doc(objectId("_id", oid(504)), int32("n", 1)),
    doc(objectId("_id", oid(505)), int64("n", 2n)),
    doc(objectId("_id", oid(506)), double("n", 3.5)),
    // Dates outside the JS range (|ms| > 8.64e15) and the PG timestamptz range.
    doc(
      objectId("_id", oid(507)),
      date("d_js", 8_640_000_000_000_001n),
      date("d_pg", -210_866_803_200_001n),
      date("d_both", 1n << 62n),
      date("d_ok", JAN_1_2026),
    ),
    // Binary subtypes and regex flags.
    doc(
      objectId("_id", oid(508)),
      binary("uuid", 4, new Uint8Array(16).fill(0x11)),
      binary("uuid_bad", 4, [1, 2, 3]),
      binary("bin", 0, [1, 2, 3, 4]),
      binary("udef", 0x80, [1, 2]),
      binary("old", 2, [4, 0, 0, 0, 1, 2, 3, 4]),
      regex("re", "canary", "sx"),
      regex("re2", "canary", "xs"),
      regex("re3", "canary", "iz"),
    ),
    // Uncommon and deprecated types.
    doc(
      objectId("_id", oid(509)),
      undef("u"),
      symbol("sym", "canary-symbol"),
      code("js", "canary()"),
      codeWithScope("jsws", "canary()", doc()),
      dbPointer("dbp", "canary.ns", oid(1)),
      timestamp("ts", 1n),
      minKey("mn"),
      maxKey("mx"),
    ),
    // An array whose second stored key is "2", not "1".
    doc(objectId("_id", oid(510)), element(0x04, "arrbad", doc(int32("0", 1), int32("2", 2)))),
    oversized(OVERSIZED_DOCUMENT_BYTES),
    // A boolean byte of 2: well framed, but not valid BSON.
    patch(malformedSource, malformedSource.length - 2, [0x02]),
  ];
}

/** Canonical EJSON text: integers as $numberInt, everything else as is. */
function ejson(value) {
  return JSON.stringify(value, (_key, v) =>
    typeof v === "number" && Number.isInteger(v) ? { $numberInt: String(v) } : v,
  );
}

const ID_INDEX = { v: 2, key: { _id: 1 }, name: "_id_" };

const NAMESPACES = [
  {
    collection: "users",
    metadata: {
      options: {},
      indexes: [
        ID_INDEX,
        { v: 2, key: { email: 1 }, name: "email_1", unique: true, sparse: true },
        {
          v: 2,
          key: { phone: 1 },
          name: "phone_1",
          unique: true,
          partialFilterExpression: { phone: { $type: "string" } },
        },
        // Exactly the code unique: the live contract marks it live.
        {
          v: 2,
          key: { referral_code: 1 },
          name: "uniq_user_referral_code",
          unique: true,
          partialFilterExpression: { referral_code: { $type: "string", $gt: "" } },
        },
        // Live-only, with a filter literal the contract must never echo.
        {
          v: 2,
          key: { nickname: 1 },
          name: "nickname_1",
          partialFilterExpression: { nickname: { $gt: INDEX_CANARIES[1] } },
        },
      ],
    },
    docs: users,
  },
  {
    collection: "withdraws",
    metadata: {
      options: {},
      indexes: [
        ID_INDEX,
        {
          v: 2,
          key: { user_id: 1 },
          name: "user_id_1",
          partialFilterExpression: { user_id: { $type: "objectId" } },
        },
        {
          v: 2,
          key: { tx_hash: 1 },
          name: "tx_hash_1",
          unique: true,
          collation: { locale: "en", strength: 2 },
          partialFilterExpression: { tx_hash: { $type: "string", $gt: "" } },
        },
        // The code index status_1_createdAt_-1 under another name.
        { v: 2, key: { status: 1, createdAt: -1 }, name: "status_created_desc" },
        // The code index's name with a filter that is not in code.
        {
          v: 2,
          key: { withdraw_mode: 1, status: 1 },
          name: "withdraw_mode_1_status_1",
          partialFilterExpression: { withdraw_mode: INDEX_CANARIES[0] },
        },
      ],
    },
    docs: withdraws,
  },
  { collection: "usermycashbacks", metadata: { options: {}, indexes: [ID_INDEX] }, docs: usermycashbacks },
  {
    collection: "rate_limit_hits",
    metadata: {
      options: {},
      indexes: [ID_INDEX, { v: 2, key: { expiresAt: 1 }, name: "expiresAt_1", expireAfterSeconds: 0 }],
    },
    docs: rateLimitHits,
  },
  {
    collection: "census_edges",
    metadata: { options: { capped: true, size: 16777216 }, indexes: [ID_INDEX] },
    docs: censusEdges,
  },
  {
    collection: "users_view",
    type: "view",
    metadata: { options: { viewOn: "users", pipeline: [] }, indexes: [] },
    docs: () => [],
  },
];

const OTHER_NAMESPACES = [
  {
    db: "admin",
    collection: "system.version",
    metadata: { options: {}, indexes: [ID_INDEX] },
    docs: () => [doc(str("_id", "featureCompatibilityVersion"), str("version", "8.0"))],
  },
  {
    db: "scratch",
    collection: "tmp",
    metadata: { options: {}, indexes: [ID_INDEX] },
    docs: () => [doc(objectId("_id", oid(601)), str("note", "canary-scratch"))],
  },
];

function allNamespaces() {
  return [...NAMESPACES.map((ns) => ({ db: FIXTURE_DB, ...ns })), ...OTHER_NAMESPACES];
}

/** The archive prelude's namespace list, metadata as canonical EJSON text. */
export function fixtureNamespaces() {
  return allNamespaces().map((ns) => ({
    db: ns.db,
    collection: ns.collection,
    type: ns.type ?? "collection",
    metadata: ejson(ns.metadata),
  }));
}

/** Every document, in archive order, as `{ ns, raw }`. */
export function fixtureDocuments() {
  return allNamespaces().flatMap((ns) =>
    ns.docs().map((raw) => ({ ns: `${ns.db}.${ns.collection}`, raw })),
  );
}

let cached = null;

/**
 * The whole fixture as mongodump --archive bytes (gzipped on request): the
 * prelude, one body block per namespace with documents, and an EOF block for
 * every namespace that is not a view.
 */
export function fixtureArchive({ gzip = false } = {}) {
  if (cached === null) {
    const namespaces = allNamespaces();
    const blocks = [];
    for (const ns of namespaces) {
      const docs = ns.docs();
      if (docs.length > 0) blocks.push({ db: ns.db, collection: ns.collection, docs });
    }
    for (const ns of namespaces) {
      if (ns.type !== "view") blocks.push({ db: ns.db, collection: ns.collection, eof: true });
    }
    cached = archiveBytes({ serverVersion: "8.0.28", namespaces: fixtureNamespaces(), blocks });
  }
  return gzip ? gzipBytes(cached) : cached;
}
