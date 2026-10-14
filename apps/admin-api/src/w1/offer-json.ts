// What Nest prints for one hydrated Offer: the JSON of
// offerModel.find({ _id: { $in } }).exec()'s document (not lean) as Express's
// res.json writes it, and resolveOfferCashbackLabel of it
// (apps/api/src/admin/admin-merchandising.service.ts:442-449,488-490). A pure
// function of the document the Mongo driver hands Mongoose, however the row
// was fetched (./offer-row.ts builds that document from a catalog.offers row).
//
// Mongoose 9.9.5, OfferSchema as ./offer-schema.json describes it (generated
// from the compiled schema by apps/api `npm run audit:offer-json-schema`; its
// golden spec fails when the schema or Mongoose changes), on the path
// Query.prototype._completeMany takes (node_modules/mongoose/lib/query.js:
// 2748-2763, queryHelpers.js:77-109):
// 1. new Offer(undefined, undefined, { skipId, isNew: false, willInit }) sets
//    each static default and each array's [] on an empty _doc, in schema path
//    order (document.js:93-200; helpers/document/applyDefaults.js).
// 2. $init visits the stored keys in Object.keys order (document.js:752-871).
//    A schema key replaces its default where it stands in the stored order
//    ("retain order when overwriting defaults"), cast without setters (so no
//    trim). A cast that throws leaves the key out, default included. null is
//    kept. An unknown key is kept; a plain object under one is copied key by
//    key. __proto__, constructor and prototype are skipped.
// 3. competitor_rates' [] default runs after $init: it lands last when the
//    key is absent or its cast failed.
// 4. toJSON is clone() with minimize (helpers/clone.js): undefined values and
//    empty objects drop out, except an object directly inside an array; an
//    empty single nested subdocument drops out (types/subdocument.js:411-423);
//    a document array element never does. No getters, virtuals or transforms;
//    __v stays. JSON.stringify prints an ObjectId as its hex, a Date as
//    toISOString() (null when invalid), a Decimal128 as {"$numberDecimal": t}.
//
// A value this cannot reproduce exactly throws OfferNotPortable(reason), and
// the route answers 503 instead of printing a guess. Mongoose-written offers
// hold none of them. A reason is a fixed code, never a value or a name.
// test/offer-json.spec.ts pins each rule to real Mongoose output; the
// landing-rails offers golden replays real Nest answers byte for byte.
import { BsonOpaque } from "../../../../packages/workers-kernel/src/bson/decode.ts";
import { resolveOfferCashbackLabel } from "./landing-rails-contract.ts";
import descriptorJson from "./offer-schema.json" with { type: "json" };

/** A value Nest prints that this port cannot reproduce exactly (503). `reason` is a fixed code. */
export class OfferNotPortable extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`offer_not_portable ${reason}`);
    this.name = "OfferNotPortable";
    this.reason = reason;
  }
}

function notPortable(reason: string): never {
  throw new OfferNotPortable(reason);
}

// ------------------------------------------------------------------ the schema

/** How $init casts a path (apps/api/src/offer/offer-json-schema.ts OfferJsonPathType). */
type PathType =
  | "String"
  | "Number"
  | "Boolean"
  | "Date"
  | "ObjectId"
  | "ObjectIdRef"
  | "Mixed"
  | "StringArray"
  | "MixedArray"
  | "Subdocument"
  | "DocumentArray";

type PathDefault = { readonly when: "before"; readonly value: null | boolean | number | string | readonly [] } | { readonly when: "after" | "skip" };

/** One path of ./offer-schema.json. */
export type OfferSchemaPath = {
  readonly path: string;
  readonly type: PathType;
  readonly default?: PathDefault;
  readonly paths?: readonly OfferSchemaPath[];
};

/** A schema level: its paths in order, keyed for init. */
type Level = { readonly paths: readonly OfferSchemaPath[]; readonly byName: ReadonlyMap<string, OfferSchemaPath> };

const PATH_TYPES: ReadonlySet<string> = new Set([
  "String",
  "Number",
  "Boolean",
  "Date",
  "ObjectId",
  "ObjectIdRef",
  "Mixed",
  "StringArray",
  "MixedArray",
  "Subdocument",
  "DocumentArray",
]);

/** The descriptor, checked once: anything this module does not know is a programming error, never a guess. */
function levelOf(paths: unknown, nested: boolean): Level {
  if (!Array.isArray(paths) || paths.length === 0) throw new Error("offer-schema.json: a level without paths");
  for (const entry of paths as OfferSchemaPath[]) {
    if (typeof entry?.path !== "string" || !PATH_TYPES.has(entry.type)) throw new Error("offer-schema.json: an unknown path type");
    const hasLevel = entry.type === "Subdocument" || entry.type === "DocumentArray";
    if (hasLevel !== Array.isArray(entry.paths)) throw new Error("offer-schema.json: a subdocument without paths");
    if (nested && entry.default !== undefined) throw new Error("offer-schema.json: a subdocument default");
    if (hasLevel) levelOf(entry.paths, true);
  }
  return { paths: paths as OfferSchemaPath[], byName: new Map((paths as OfferSchemaPath[]).map((entry) => [entry.path, entry])) };
}

const DESCRIPTOR = descriptorJson as { readonly schema: string; readonly mongoose: string; readonly paths: readonly OfferSchemaPath[] };
if (DESCRIPTOR.schema !== "gogocash.offer-json-schema.v1") throw new Error("offer-schema.json: unknown descriptor");
const ROOT = levelOf(DESCRIPTOR.paths, false);
const LEVELS = new WeakMap<readonly OfferSchemaPath[], Level>();
const level = (paths: readonly OfferSchemaPath[]): Level => {
  let found = LEVELS.get(paths);
  if (found === undefined) {
    found = levelOf(paths, true);
    LEVELS.set(paths, found);
  }
  return found;
};

/** The Mongoose version the descriptor describes. */
export const OFFER_SCHEMA_MONGOOSE = DESCRIPTOR.mongoose;

// ------------------------------------------------------------------ the document's values

/** Mongoose's specialProperties: init and clone skip these names at every level. */
const SPECIAL = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Names whose meaning Mongoose, bson or a cast reads off a plain object: an
 * own constructor (clone reads it), _bsontype (isBsonType), isMongooseBuffer
 * and isMongooseArray (isMongooseObject), an own toString or valueOf (casts
 * call them), and every $-name ($__ is a document). None is portable, at any
 * depth.
 */
const HAZARD_NAMES = new Set([...SPECIAL, "_bsontype", "toString", "valueOf", "isMongooseBuffer", "isMongooseArray", "isMongooseDocumentArray"]);

const isObjectId = (value: unknown): value is BsonOpaque & { readonly text: string } => value instanceof BsonOpaque && value.bsonType === "ObjectId";
const isTextDecimal = (value: unknown): value is BsonOpaque & { readonly text: string } =>
  value instanceof BsonOpaque && value.bsonType === "Decimal128" && value.text !== undefined;

/** Mongoose's utils.isPOJO, for what the driver deserializes a document to. */
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/**
 * Every value in the document is one this port reproduces: a string, a
 * number, a boolean, null, a Date, an ObjectId, a Decimal128 whose text is
 * known, or an array or plain object of these, with no hazardous name. A Long
 * past ±2^53, a Decimal128 read from bytes, a Binary, a UUID, a regex, a
 * Timestamp, Code, a DBRef, MinKey, MaxKey or undefined is not.
 */
function scan(value: unknown): void {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return;
  if (value === undefined) notPortable("bson:undefined");
  if (value instanceof Date || isObjectId(value) || isTextDecimal(value)) return;
  if (value instanceof BsonOpaque) notPortable(`bson:${value.bsonType}`);
  if (Array.isArray(value)) {
    for (const item of value) scan(item);
    return;
  }
  if (!isPlainObject(value)) notPortable("bson:RegExp");
  for (const name of Object.keys(value)) {
    if (name.startsWith("$") || HAZARD_NAMES.has(name)) notPortable("field-name");
    scan(value[name]);
  }
}

// ------------------------------------------------------------------ casts (node_modules/mongoose/lib/cast/*.js)

/** A cast that throws on init: Mongoose invalidates the path and leaves it out of _doc. */
const FAILED: unique symbol = Symbol("cast failed");

/** A single nested subdocument's _doc (its toJSON drops out when empty). */
class Subdocument {
  constructor(readonly doc: Record<string, unknown>) {}
}

/** A document array element's _doc (its toJSON never drops out). */
class ArrayElement {
  constructor(readonly doc: Record<string, unknown>) {}
}

/** cast/string.js. A Date would print through Date.prototype.toString, which reads the process's TZ and ICU. */
function castString(value: unknown): unknown {
  if (value instanceof Date) notPortable("date-in-string-path");
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  // An ObjectId prints its hex, a Decimal128 its text (their own toString).
  if (isObjectId(value) || isTextDecimal(value)) return value.text;
  // `typeof value._id === 'string'`, else a toString other than Object.prototype's on a non-array.
  if (isPlainObject(value) && typeof value._id === "string") return value._id;
  return FAILED;
}

/** schema/number.js cast (an object's _id stands for it), then cast/number.js. */
function castNumber(input: unknown): unknown {
  // Mongoose gives ObjectId.prototype an _id getter that returns the ObjectId itself.
  const value = isPlainObject(input) && input._id !== undefined ? input._id : input;
  if (isObjectId(value)) notPortable("objectid-in-number-path");
  if (value === null || value === "") return null;
  if (typeof value === "string" || typeof value === "boolean") {
    const number = Number(value);
    return Number.isNaN(number) ? FAILED : number;
  }
  if (typeof value === "number") return Number.isNaN(value) ? FAILED : value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? FAILED : ms;
  }
  if (isTextDecimal(value)) {
    // Number() of the driver's Decimal128 reads its toString().
    const number = Number(value.text);
    return Number.isNaN(number) ? FAILED : number;
  }
  // A plain object reads NaN; an array never passes castNumber's last checks.
  return FAILED;
}

const TRUE_VALUES: ReadonlySet<unknown> = new Set([true, "true", 1, "1", "yes"]);
const FALSE_VALUES: ReadonlySet<unknown> = new Set([false, "false", 0, "0", "no"]);

/** cast/boolean.js (Set membership is SameValueZero: -0 is 0). */
function castBoolean(value: unknown): unknown {
  if (TRUE_VALUES.has(value)) return true;
  if (FALSE_VALUES.has(value)) return false;
  return FAILED;
}

/** Strings every V8 parses the same in any time zone: a date, or a date-time with Z or an offset. */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

const validDate = (date: Date): unknown => (Number.isNaN(date.getTime()) ? FAILED : date);

/** cast/date.js. */
function castDate(value: unknown): unknown {
  if (value === "") return null;
  if (value instanceof Date) return validDate(value);
  if (typeof value === "boolean") return FAILED;
  if (typeof value === "number") return validDate(new Date(value));
  if (typeof value === "string") {
    const number = Number(value);
    // Milliseconds as text (cast/date.js's numeric branch).
    if (!Number.isNaN(number) && (number >= 275761 || number < -271820)) return validDate(new Date(number));
    if (DATE_ONLY.test(value) || DATE_TIME.test(value)) return validDate(new Date(value));
    return notPortable("string-in-date-path");
  }
  // new Date(object) reads "[object Object]": an Invalid Date.
  if (isPlainObject(value)) return FAILED;
  if (isObjectId(value)) return notPortable("objectid-in-date-path");
  if (Array.isArray(value)) return notPortable("array-in-date-path");
  return notPortable("decimal-in-date-path");
}

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

/** An ObjectId with a ref (brand_id: schema/objectId.js cast, then cast/objectid.js on a primitive). */
function castObjectIdRef(value: unknown): unknown {
  if (isObjectId(value)) return value;
  // A plain object or an array would be hydrated as a populated document.
  if (isPlainObject(value) || Array.isArray(value)) return notPortable("ref-path");
  if (isTextDecimal(value)) return notPortable("decimal-in-ref-path");
  // new ObjectId(String(value)): 24 hex digits in any case; a number, a boolean or a Date never is.
  if (typeof value === "string" && OBJECT_ID_HEX.test(value)) return new BsonOpaque("ObjectId", value.toLowerCase());
  return FAILED;
}

/** An array of String (schema/array.js cast on init): a non-array is wrapped; one element failing fails the path. */
function castStringArray(value: unknown): unknown {
  const out: unknown[] = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    const cast = item === null ? null : castString(item);
    if (cast === FAILED) return FAILED;
    out.push(cast);
  }
  return out;
}

/** A single nested subdocument (schema/subdocument.js cast on init). */
function castSubdocument(value: unknown, paths: readonly OfferSchemaPath[]): unknown {
  if (isObjectId(value) || isTextDecimal(value)) return notPortable("opaque-in-subdocument-path");
  // init() throws ObjectExpectedError on a primitive or an array.
  if (typeof value !== "object" || value === null || Array.isArray(value)) return FAILED;
  const doc: Record<string, unknown> = {};
  // A Date has no own keys: an empty subdocument.
  if (isPlainObject(value)) initInto(doc, value, level(paths));
  return new Subdocument(doc);
}

/** A document array (schema/documentArray.js cast on init). */
function castDocumentArray(value: unknown, paths: readonly OfferSchemaPath[]): unknown {
  const out: unknown[] = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    // A falsy element is kept as it is.
    if (!item) {
      out.push(item);
      continue;
    }
    if (isObjectId(item) || isTextDecimal(item)) return notPortable("opaque-in-subdocument-path");
    // init() throws on a primitive or an array, which fails the whole path.
    if (typeof item !== "object" || Array.isArray(item)) return FAILED;
    const doc: Record<string, unknown> = {};
    if (isPlainObject(item)) initInto(doc, item, level(paths));
    out.push(new ArrayElement(doc));
  }
  return out;
}

function castPath(spec: OfferSchemaPath, value: unknown): unknown {
  switch (spec.type) {
    case "String":
      return castString(value);
    case "Number":
      return castNumber(value);
    case "Boolean":
      return castBoolean(value);
    case "Date":
      return castDate(value);
    case "ObjectId":
      // Only _id is one: the row key, always an ObjectId (./offer-row.ts).
      return isObjectId(value) ? value : notPortable("objectid-path");
    case "ObjectIdRef":
      return castObjectIdRef(value);
    case "Mixed":
      return value;
    case "StringArray":
      return castStringArray(value);
    case "MixedArray":
      return Array.isArray(value) ? [...value] : [value];
    case "Subdocument":
      return castSubdocument(value, spec.paths!);
    case "DocumentArray":
      return castDocumentArray(value, spec.paths!);
  }
}

/**
 * document.js init() on one level. A plain object under an unknown key is
 * copied key by key (init with a prefix, which no schema path matches).
 */
function initInto(target: Record<string, unknown>, source: Record<string, unknown>, schema: Level | null): void {
  for (const key of Object.keys(source)) {
    if (SPECIAL.has(key)) continue;
    const value = source[key];
    const spec = schema?.byName.get(key);
    if (spec === undefined) {
      if (isPlainObject(value)) {
        const nested: Record<string, unknown> = {};
        initInto(nested, value, null);
        target[key] = nested;
      } else {
        target[key] = value;
      }
      continue;
    }
    // Retain order when overwriting defaults.
    if (Object.hasOwn(target, key)) delete target[key];
    if (value === null) {
      target[key] = null;
      continue;
    }
    const cast = castPath(spec, value);
    if (cast !== FAILED) target[key] = cast;
  }
}

/** The hydrated Offer's _doc. */
function hydrate(lean: Record<string, unknown>): Record<string, unknown> {
  const doc: Record<string, unknown> = {};
  for (const spec of ROOT.paths) {
    if (spec.default?.when === "before") doc[spec.path] = Array.isArray(spec.default.value) ? [] : spec.default.value;
  }
  initInto(doc, lean, ROOT);
  for (const spec of ROOT.paths) {
    if (spec.default?.when === "after" && doc[spec.path] === undefined) doc[spec.path] = [];
  }
  return doc;
}

// ------------------------------------------------------------------ toJSON (helpers/clone.js, minimize)

/** A JSON value: JSON.stringify of it is Nest's JSON.stringify of the hydrated document. */
export type OfferJsonValue = null | boolean | number | string | readonly OfferJsonValue[] | { readonly [key: string]: OfferJsonValue };

function objectJson(source: Record<string, unknown>, arrayChild: boolean): Record<string, OfferJsonValue> | undefined {
  const out: Record<string, OfferJsonValue> = {};
  let hasKeys = false;
  for (const key of Object.keys(source)) {
    if (SPECIAL.has(key)) continue;
    const value = toJson(source[key], false);
    if (value === undefined) continue;
    out[key] = value;
    hasKeys = true;
  }
  return arrayChild || hasKeys ? out : undefined;
}

function toJson(value: unknown, arrayChild: boolean): OfferJsonValue | undefined {
  if (value === null) return null;
  if (value === undefined) return undefined;
  // JSON.stringify prints NaN and ±Infinity as null and -0 as 0, on both sides.
  if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") return value;
  if (Array.isArray(value)) return value.map((item) => toJson(item, true) ?? null);
  if (value instanceof Subdocument) return objectJson(value.doc, false);
  if (value instanceof ArrayElement) return objectJson(value.doc, true);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (isObjectId(value)) return value.text;
  if (isTextDecimal(value)) return { $numberDecimal: value.text };
  if (isPlainObject(value)) return objectJson(value, arrayChild);
  return notPortable("unprintable");
}

// ------------------------------------------------------------------ the label

/**
 * resolveOfferCashbackLabel's input. bestPartnerPercent reads Object.values
 * of each commissions element: the driver's ObjectId or Decimal128 keeps its
 * bytes in an own Buffer, whose UTF-8 text a percent could match.
 */
function labelSource(doc: Record<string, unknown>): { readonly commission_store?: unknown; readonly commissions?: unknown } {
  const commissions = doc.commissions;
  if (Array.isArray(commissions) && commissions.some((row) => row instanceof BsonOpaque)) notPortable("opaque-commission-row");
  return { commission_store: doc.commission_store, commissions };
}

// ------------------------------------------------------------------ the serializer

/** One found Offer as getLandingRails uses it. */
export type SerializedOffer = { readonly item: OfferJsonValue; readonly cashback: string };

/**
 * The hydrated Offer's JSON (JSON.stringify(item) is Nest's bytes for it) and
 * its cashback label, from the document the driver deserializes. Throws
 * OfferNotPortable for a value outside the supported domain.
 */
export function serializeHydratedOffer(lean: Record<string, unknown>): SerializedOffer {
  for (const name of Object.keys(lean)) {
    // Schema.path() resolves a dotted root name through subdocument paths.
    if (name.includes(".")) notPortable("field-name");
  }
  scan(lean);
  const doc = hydrate(lean);
  const cashback = resolveOfferCashbackLabel(labelSource(doc));
  return { item: objectJson(doc, false) ?? {}, cashback };
}
