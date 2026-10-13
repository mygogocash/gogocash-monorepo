// The W1 S2 op-1 fixtures, one source for the golden suites and the PGlite
// spec (test/home-layout.spec.ts): the documents the recorded scenario holds,
// the identities those requests sign as, the bodies the port answers, and the
// raw-BSON helpers the bytes-level data sets are written with. Every value is
// synthetic. This file imports only mongodb, so a suite can import it under
// the recorder's type stripping (packages/api-contract-golden/README.md).
import { BSON, BSONSymbol, Int32, ObjectId } from "mongodb";

/** The clock of every golden scenario and of the PGlite spec (ISO 8601, UTC). */
export const NOW = "2026-10-01T03:04:05.678Z";
export const NOW_MS = Date.parse(NOW);
/** The updated_at of the seeded documents that carry one. */
const AT = new Date(NOW);

/** A document as the bridge reads it: a plain object of BSON classes. */
export type Fixture = Record<string, unknown>;

/** ObjectId(n as 24 lowercase hex digits): ascending ids are insertion order, the tie-break the port relies on. */
const oid = (n: number): ObjectId => new ObjectId(n.toString(16).padStart(24, "0"));

/** The useradmins id of plan position n (01 … 26), in the 64f0c0ffee0000000000a0NN family. */
export const identityId = (n: number): string => `64f0c0ffee0000000000a0${String(n).padStart(2, "0")}`;

/** No useradmins row has this id. */
export const NO_ROW = "64f0c0ffee0000000000a0ff";

/** The permissions the route manifest names: the custom role's held set (op 1 has no permission path, so the set never changes its answer). */
const MANIFEST_PERMISSIONS: readonly string[] = [
  "banner:manage",
  "banner:view",
  "brands:manage",
  "catalog:manage",
  "conversion:manage",
  "coupon:manage",
  "fee:manage",
  "inbox:manage",
  "inbox:view",
  "legal:manage",
  "legal:publish",
  "notification:approve",
  "notification:manage",
  "notification:view",
  "orders:manage",
  "partner:credentials",
  "partner:manage",
  "sponsor:manage",
  "users:view",
  "withdraw:approve",
  "withdraw:manage",
];

/**
 * A useradmins row as Mongoose writes one: _id, a synthetic email and password,
 * a username, session_version as an Int32 (0 unless given), then `fields`. A
 * field left out of `fields` is missing from the row; `role: null` stores null.
 */
function identity(n: number, fields: Record<string, unknown> & { readonly session_version?: number } = {}): Fixture {
  const id = identityId(n);
  const { session_version: sessionVersion = 0, ...rest } = fields;
  return {
    _id: new ObjectId(id),
    email: `admin-${id}@example.test`,
    password: "synthetic-not-a-hash",
    username: `admin-${id}`,
    session_version: new Int32(sessionVersion),
    ...rest,
  };
}

/** The 26 useradmins rows, in plan order: the allowed roles 01–10, the refused roles 11–15, the custom roles 16–17, the scope rows 18–25 and the version row 26. */
export const IDENTITY_DOCUMENTS: readonly Fixture[] = [
  identity(1, { role: "viewer" }),
  identity(2, { role: "support" }),
  identity(3, { role: "approver" }),
  identity(4, { role: "superadmin" }),
  identity(5, { role: "super_admin" }),
  identity(6, { role: "admin" }),
  identity(7, { role: "editor" }),
  identity(8, { role: "accountant" }),
  identity(9, {}),
  identity(10, { role: null }),
  identity(11, { role: "" }),
  identity(12, { role: "ghost-role" }),
  identity(13, { role: "Superadmin" }),
  identity(14, { role: "constructor" }),
  identity(15, { role: "__proto__" }),
  identity(16, { role: "matrix_custom_role" }),
  identity(17, { role: "custom-held" }),
  identity(18, { role: "viewer", scope: { kind: "hq" } }),
  identity(19, { role: "viewer", scope: { kind: "country", countryCodes: ["TH"] } }),
  identity(20, { role: "viewer", scope: { kind: "country", countryCodes: ["SG"] } }),
  identity(21, { role: "viewer", scope: { kind: "country", countryCodes: [] } }),
  identity(22, { role: "viewer", scope: { kind: "region", regionIds: ["sea"] } }),
  identity(23, { role: "viewer", scope: { kind: "region", regionIds: ["nowhere"] } }),
  identity(24, { role: "viewer", scope: {} }),
  identity(25, { role: "viewer", scope: { kind: "galaxy" } }),
  identity(26, { role: "viewer", session_version: 1 }),
];

/** The admin_roles row identity 17 holds. Identity 16's role has no row. */
export const CUSTOM_ROLE_DOCUMENT: Fixture = {
  _id: new ObjectId("64f0c0ffee0000000000d017"),
  roleId: "custom-held",
  label: "Custom held",
  description: "",
  system: false,
  permissions: [...MANIFEST_PERMISSIONS],
};

const TH_MODULES = [
  { id: "landing_rails", state: "hidden" },
  { id: "hero_banners", state: "live" },
  { id: "top_brands", state: "live" },
  { id: "categories", state: "hidden" },
  { id: "quest_promo", state: "live" },
];

/** The market_home_layout rows of the recorded scenario, 1 to 21, in insertion order. */
export const HL_MAIN_DOCUMENTS: readonly Fixture[] = [
  { _id: oid(1), market: "TH", modules: TH_MODULES, updated_at: AT, updated_by: "admin-1" },
  {
    _id: oid(2),
    market: "JP",
    modules: [
      { id: "categories", state: "hidden" },
      { id: "categories", state: "live" },
      { id: "top_brands", state: "LIVE" },
      { id: "made_up", state: "live" },
      { id: "quest_promo", state: "hidden", note: AT },
    ],
  },
  {
    _id: oid(3),
    market: "VN",
    modules: [{ id: "bogus", state: "live" }, "hero_banners", new Int32(5), { id: new Int32(7) }, [{ id: "categories", state: "hidden" }]],
  },
  { _id: oid(4), market: "SG" },
  { _id: oid(5), market: "MY", modules: null },
  { _id: oid(6), market: "ID", modules: [], updated_at: AT, updated_by: "a" },
  { _id: oid(7), market: "KH", modules: "hero_banners" },
  { _id: oid(8), market: "TL", modules: { id: "categories", state: "hidden" } },
  { _id: oid(9), market: "PH", modules: TH_MODULES, updated_at: null, updated_by: null },
  { _id: oid(10), market: "HK", modules: TH_MODULES, updated_at: "2026-10-01T03:04:05.678Z", updated_by: new Int32(42) },
  { _id: oid(11), market: "gb", modules: TH_MODULES, updated_at: AT, updated_by: "admin-1" },
  { _id: oid(12), market: ["LA", "MM"], modules: TH_MODULES, updated_at: AT, updated_by: "admin-1" },
  { _id: oid(13), market: [new Int32(5), "KR"], modules: TH_MODULES, updated_at: AT, updated_by: "admin-1" },
  { _id: oid(14), market: [["AU"]], modules: TH_MODULES, updated_at: AT, updated_by: "admin-1" },
  { _id: oid(15), market: new Int32(7), modules: TH_MODULES },
  {
    _id: oid(16),
    market: new BSONSymbol("BN"),
    modules: [{ id: new BSONSymbol("top_brands"), state: new BSONSymbol("hidden") }],
    updated_by: new BSONSymbol("adm"),
  },
  { _id: oid(17), market: [new BSONSymbol("NZ")], modules: [{ id: "categories", state: "hidden" }] },
  { _id: oid(18), market: "CN", updated_at: new Date(-200000000000000) },
  { _id: oid(19), market: "IN", updated_at: new Date(-8.6e15) },
  { _id: oid(20), market: "US", updated_at: new Date(8.64e15) },
  { _id: oid(21), market: "DE", modules: [{ id: "categories", state: "live" }, null] },
];

/** The duplicate-market rows of U07 (ids 30 and 31: the lowest id, 30, must win). */
export const HL_DUP_FIRST: Fixture = { _id: oid(30), market: "TH", modules: TH_MODULES, updated_at: AT, updated_by: "first" };
export const HL_DUP_SECOND: Fixture = {
  _id: oid(31),
  market: "TH",
  modules: [{ id: "categories", state: "hidden" }],
  updated_at: AT,
  updated_by: "second",
};

/** The array-versus-string duplicate of U07b (ids 32 and 33: the array row, 32, must win for both codes). */
export const HL_ARRAY_FIRST: Fixture = { _id: oid(32), market: ["VN", "FR"], modules: TH_MODULES, updated_by: "array-first" };
export const HL_STRING_SECOND: Fixture = { _id: oid(33), market: "VN", modules: TH_MODULES, updated_by: "string-second" };

/** The bodies the port answers, in the key order of HomeLayoutView (market, modules, source, updated_at, updated_by). */
const COMPILED =
  '[{"id":"hero_banners","state":"live"},{"id":"top_brands","state":"live"},{"id":"categories","state":"live"},' +
  '{"id":"landing_rails","state":"live"},{"id":"quest_promo","state":"live"}]';
export const TH_JSON =
  '[{"id":"landing_rails","state":"hidden"},{"id":"hero_banners","state":"live"},{"id":"top_brands","state":"live"},' +
  '{"id":"categories","state":"hidden"},{"id":"quest_promo","state":"live"}]';
const AUDIT = ',"updated_at":"2026-10-01T03:04:05.678Z","updated_by":"admin-1"';
export const recorded = (market: string, modules: string, audit = ""): string =>
  `{"market":"${market}","modules":${modules},"source":"recorded"${audit}}`;
export const compiled = (market: string, audit = ""): string => `{"market":"${market}","modules":${COMPILED},"source":"compiled"${audit}}`;
export const TH_BODY = recorded("TH", TH_JSON, AUDIT);

// Raw BSON, for the documents a JS object cannot express: duplicate names,
// BSON undefined, invalid UTF-8, dates outside the JS range, irregular names.
const utf8 = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function int32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, n, true);
  return out;
}

function int64(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, n, true);
  return out;
}

/** One element exactly as BSON.serialize writes `{ [name]: value }`. */
function el(name: string, value: unknown): Uint8Array {
  const bytes = BSON.serialize({ [name]: value });
  return bytes.subarray(4, bytes.length - 1);
}

/** An element from its parts: type byte, name (text or raw bytes), value bytes. */
function rawEl(type: number, name: string | number[], value: Uint8Array): Uint8Array {
  return concat(Uint8Array.of(type), typeof name === "string" ? utf8.encode(name) : Uint8Array.from(name), Uint8Array.of(0), value);
}

/** A document (or array) from whole elements, duplicates and all. */
function doc(...elements: Uint8Array[]): Uint8Array {
  const body = concat(...elements);
  return concat(int32(body.length + 5), body, Uint8Array.of(0));
}

/** A BSON string value from raw bytes, so NUL and invalid UTF-8 can be written. */
function str(bytes: number[]): Uint8Array {
  return concat(int32(bytes.length + 1), Uint8Array.from(bytes), Uint8Array.of(0));
}

const T = { string: 0x02, object: 0x03, array: 0x04, binary: 0x05, undefined: 0x06, date: 0x09, symbol: 0x0e } as const;
const INVALID_UTF8 = [0x61, 0xc3, 0x28]; // "a", then a lead byte with no continuation
const NUL_NOTE = rawEl(T.string, "note", str([0x61, 0x00, 0x62]));

// The bytes-level data sets (customer-api's home-layout spec, the same
// documents: test/home-layout.spec.ts at :428-449, :488-521, :593-616,
// :629-660). Each is loaded into a database of its own, with the admin row.
export const DUP_MODULES_LAST = doc(
  el("_id", oid(30)),
  el("market", "TH"),
  el("modules", []),
  el("modules", [{ id: "categories", state: "hidden" }]),
  el("updated_at", AT),
  el("updated_by", "admin-1"),
);
export const DUP_MODULES_FIRST = doc(
  el("_id", oid(31)),
  el("market", "SG"),
  el("modules", [{ id: "categories", state: "hidden" }]),
  el("modules", []),
  el("updated_at", AT),
  el("updated_by", "admin-1"),
);
export const NUL_SYMBOL_MARKET = doc(
  el("_id", oid(36)),
  el("market", new BSONSymbol("BN")),
  el("modules", [{ id: "categories", state: "hidden" }]),
  el("updated_at", new Date(-8.6e15)),
  el("updated_by", new BSONSymbol("adm")),
  NUL_NOTE,
);
export const NUL_ARRAY_MARKET = doc(el("_id", oid(37)), el("market", ["LA", "MM"]), el("modules", [{ id: "categories", state: "hidden" }]), NUL_NOTE);
export const IRREGULAR_MARKET = doc(
  el("_id", oid(38)),
  rawEl(T.array, "market", doc(rawEl(T.string, "1", str([0x58, 0x58])), rawEl(T.symbol, "0", str([0x4b, 0x52])), el("2", ["AU"]))),
  el("modules", [{ id: "categories", state: "hidden" }]),
);
export const DBREF_TH = doc(
  el("_id", oid(47)),
  el("market", "TH"),
  el("modules", TH_MODULES),
  el("updated_at", AT),
  el("updated_by", "admin-1"),
  el("$ref", "layouts"),
  el("$id", 1),
);
export const DBREF_SG = doc(
  el("_id", oid(48)),
  el("market", "SG"),
  el("modules", TH_MODULES),
  el("updated_at", AT),
  el("updated_by", "admin-1"),
  el("$ref", "layouts"),
  el("$id", 1),
  el("$note", 1),
);
export const INVALID_UTF8_TH = doc(
  el("_id", oid(52)),
  el("market", "TH"),
  el("modules", TH_MODULES),
  el("updated_at", AT),
  rawEl(T.string, "updated_by", str(INVALID_UTF8)),
);
export const OUT_OF_RANGE_TH = doc(
  el("_id", oid(50)),
  el("market", "TH"),
  el("modules", TH_MODULES),
  rawEl(T.date, "updated_at", int64(9_300_000_000_000_000n)),
  el("updated_by", "admin-1"),
);
export const OUT_OF_RANGE_SG = doc(
  el("_id", oid(51)),
  el("market", "SG"),
  el("modules", TH_MODULES),
  rawEl(T.date, "updated_at", int64(-8_700_000_000_000_000n)),
  el("updated_by", "admin-1"),
);
