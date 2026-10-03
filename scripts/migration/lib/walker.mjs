// The census walker over raw BSON (#3029, plan §3 scan 2 and §14.1).
//
// It reuses the order-preserving element walker from @gogocash/data-model
// (bson-walk.ts, loaded by relative path through Node's type stripping), so
// duplicate names, key order, interior NUL and invalid UTF-8 survive exactly
// as stored. Nothing here decodes a document into JS objects. Names are
// decoded so they can be normalised; values are read by the small accessors
// at the bottom, in-process only, by the scans that need them.
//
// Path segments. A field name is reported as itself only when it reads like
// schema; anything value-like becomes a `<key:type>` token, and a level with
// more than 50 distinct keys becomes `<map>` (plan §3 scan 2). The literal
// test follows ADR-0001's schema-like heuristic and errs towards a token:
// an unreadable name costs a contract reviewer a look, a printed one could
// be personal data. Schema-like is not enough on its own: handles, short
// referral codes and domains used as keys read like schema too, so for a
// collection with a code contract the engine prints a name only when the
// contract declares it there and reports every other name as
// `<key:undeclared>` (engine.mjs); normalizeSegment is the rule for
// namespaces no contract describes.
//
// Stored names stay available in-process. Every element carries the decoded
// name of its own field and a `container` frame chain up to the document, so
// a scan that classifies by name (an `*_id` field, a date-like name, a
// partial filter's dotted field) reads the stored name, not the reported
// segment, which may be a token.

import {
  BSON_TYPE,
  walkDocument,
} from "../../../packages/data-model/src/bson-walk.ts";

/** A level with more distinct keys than this is a map, reported as `<map>`. */
export const MAP_THRESHOLD = 50;
export const ARRAY_SEGMENT = "*";
export const MAP_SEGMENT = "<map>";
/** A name a collection's code contract does not declare at its parent path. */
export const UNDECLARED_SEGMENT = "<key:undeclared>";

/** The `<key:type>` tokens a value-like name can become. */
const KEY_TYPES = Object.freeze([
  "objectId",
  "uuid",
  "email",
  "e164",
  "date",
  "digits",
  "opaque",
  "empty",
  "undeclared",
]);

/** Every BSON type name, as the Mongo `$type` aliases. */
export const BSON_TYPE_NAMES = Object.freeze(Object.keys(BSON_TYPE));

const TYPE_NAMES = new Map(
  Object.entries(BSON_TYPE).map(([name, byte]) => [byte, name]),
);

function typeNameOf(byte) {
  return TYPE_NAMES.get(byte) ?? "unknown";
}

const OBJECT_ID = /^[0-9A-Fa-f]{24}$/;
const UUID =
  /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const EMAIL = /^[^@\s]+@[^@\s]+$/;
const E164 = /^\+[1-9][0-9]{6,14}$/;
const DATE =
  /^[0-9]{4}-[0-9]{2}(?:-[0-9]{2}(?:[T ][0-9:.]+(?:Z|[+-][0-9]{2}:?[0-9]{2})?)?)?$/;
/** All digits. ADR-0001 treats four or more digits as a value. */
const DIGITS = /^[0-9]{4,}$/;
/**
 * The only shapes printed as themselves: an ASCII identifier of at most 63
 * bytes (PG's identifier limit) that may also hold `.` and `-`, or a short
 * integer. `~`, `/`, `*`, `<` and `|` never pass, so a literal segment needs
 * no JSON-Pointer escaping and cannot be mistaken for a token.
 */
const LITERAL = /^(?:[A-Za-z_$][A-Za-z0-9_$.-]{0,62}|0|[1-9][0-9]{0,2})$/;
const HEX_RUN = /[0-9A-Fa-f]{12,}/;

/**
 * A word of 8 or more characters looks random when it switches between lower
 * case, upper case and digits at 45% or more of its boundaries (35% for 20 or
 * more characters), or when under a fifth of its letters are vowels
 * (ADR-0001, the same thresholds as packages/data-model's equivalence.ts).
 */
function randomWord(word) {
  if (word.length < 8) return false;
  const charClass = (i) => {
    const code = word.charCodeAt(i);
    return code >= 0x61 ? 0 : code >= 0x41 ? 1 : 2;
  };
  let switches = 0;
  for (let i = 1; i < word.length; i += 1) {
    if (charClass(i) !== charClass(i - 1)) switches += 1;
  }
  const letters = word.replace(/[0-9]/g, "");
  const vowels = letters.replace(/[^aeiouyAEIOUY]/g, "").length;
  return (
    switches / (word.length - 1) >= (word.length >= 20 ? 0.35 : 0.45) ||
    vowels < letters.length / 5
  );
}

function schemaLike(name) {
  return (
    LITERAL.test(name) &&
    (name.match(/[0-9]/g)?.length ?? 0) < 4 &&
    !HEX_RUN.test(name.replace(/[-_.]/g, "")) &&
    !name.split(/[-_$.]+/).some(randomWord)
  );
}

/**
 * The reported segment for a field name: `<map>` when its level holds more
 * than MAP_THRESHOLD elements, a `<key:type>` token when it is value-like,
 * otherwise the name itself. `name` is null when it is not valid UTF-8.
 * Stateless: the cross-document `<map>` collapse is the engine's.
 */
export function normalizeSegment(name, siblings) {
  if (siblings > MAP_THRESHOLD) return MAP_SEGMENT;
  if (name === null) return "<key:opaque>";
  if (name === "") return "<key:empty>";
  if (OBJECT_ID.test(name)) return "<key:objectId>";
  if (UUID.test(name)) return "<key:uuid>";
  if (EMAIL.test(name)) return "<key:email>";
  if (E164.test(name)) return "<key:e164>";
  if (DATE.test(name)) return "<key:date>";
  if (DIGITS.test(name)) return "<key:digits>";
  return schemaLike(name) ? name : "<key:opaque>";
}

const TOKEN = /^<key:([A-Za-z0-9]+)>$/;

/** True when `segment` is something the walker itself could have produced. */
export function isReportableSegment(segment) {
  if (typeof segment !== "string") return false;
  if (segment === ARRAY_SEGMENT || segment === MAP_SEGMENT) return true;
  const token = TOKEN.exec(segment);
  if (token !== null) return KEY_TYPES.includes(token[1]);
  return normalizeSegment(segment, 0) === segment;
}

/** The JSON Pointer of a path; the root document is "". */
export function pointerOf(path) {
  return path.length === 0 ? "" : `/${path.join("/")}`;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** True when no byte in [start, end) is above 0x7f. */
export function isAsciiRange(bytes, start, end) {
  for (let i = start; i < end; i += 1) if (bytes[i] > 0x7f) return false;
  return true;
}

/** True when [start, end) holds a 0x00 byte. */
export function hasNulByte(bytes, start, end) {
  for (let i = start; i < end; i += 1) if (bytes[i] === 0x00) return true;
  return false;
}

/**
 * The text of [start, end), or null when it is not valid UTF-8 (overlong
 * forms and encoded surrogates included). In-process only.
 */
export function decodeUtf8(bytes, start, end) {
  if (end - start <= 64 && isAsciiRange(bytes, start, end)) {
    return String.fromCharCode(...bytes.subarray(start, end));
  }
  try {
    return UTF8.decode(bytes.subarray(start, end));
  } catch {
    return null;
  }
}

export function isValidUtf8(bytes, start, end) {
  return isAsciiRange(bytes, start, end) || decodeUtf8(bytes, start, end) !== null;
}

/**
 * Names that collide with a generated column of a sibling (plan §4): `x__t`,
 * `x_state`, `x_text`, `x_neg_zero`, `x__subtype`, `x_ejson` and `x_bson`
 * next to a field `x`.
 */
const GENERATED_SUFFIXES = Object.freeze([
  "__t",
  "_state",
  "_text",
  "_neg_zero",
  "__subtype",
  "_ejson",
  "_bson",
]);

/** True when `names` (a Set) holds `x` and `name` is one of x's generated columns. */
export function hasGeneratedSibling(name, names) {
  for (const suffix of GENERATED_SUFFIXES) {
    if (
      name.length > suffix.length &&
      name.endsWith(suffix) &&
      names.has(name.slice(0, -suffix.length))
    ) {
      return true;
    }
  }
  return false;
}

/** PG's identifier limit in bytes (NAMEDATALEN - 1); longer names are truncated. */
export const MAX_IDENTIFIER_BYTES = 63;

const UTF8_ENCODER = new TextEncoder();

/**
 * The identifier PG keeps for `name`: its first MAX_IDENTIFIER_BYTES bytes of
 * UTF-8, cut back to a character boundary as pg_mbcliplen does. In-process
 * only.
 */
export function truncatedIdentifier(name) {
  const bytes = UTF8_ENCODER.encode(name);
  if (bytes.length <= MAX_IDENTIFIER_BYTES) return name;
  let end = MAX_IDENTIFIER_BYTES;
  // Step back over continuation bytes (10xxxxxx) to the start of a character.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return Buffer.from(bytes.buffer, bytes.byteOffset, end).toString("utf8");
}

/** The tokens a value-like name becomes: data spelled as a key, never a column. */
const VALUE_LIKE_TOKENS = new Set([
  "<key:objectId>",
  "<key:uuid>",
  "<key:email>",
  "<key:e164>",
  "<key:date>",
  "<key:digits>",
  "<key:empty>",
]);

/**
 * True when a (valid UTF-8) name reads as a value: 24-hex, a UUID, an email,
 * an E.164 number, a date, a run of digits, or empty. Such a name is a key of
 * a map, never a column, so the per-level collision checks leave it out.
 */
export function isValueLikeName(name) {
  return VALUE_LIKE_TOKENS.has(normalizeSegment(name, 0));
}

/** An in-process key for a name, distinct for every distinct byte string. */
function rawNameKey(bytes, el, name) {
  if (name !== null) return name;
  // A valid name can never contain NUL, so this cannot equal one.
  return `\u0000${hexOf(bytes, el.nameStart, el.nameEnd)}`;
}

/**
 * The frame of a document or array: the decoded name of the field that holds
 * it (null for the document itself or a name that is not valid UTF-8),
 * whether that field is itself an array item, and the frame above.
 * In-process only.
 */
const ROOT_FRAME = Object.freeze({ name: null, inArray: false, container: null });

/** The stored name an element is classified by: an array item's is its array's. */
export function storedNameOf(el) {
  return el.inArray ? el.container.name : el.name;
}

/**
 * The stored dotted path of an element as an index or filter spells it
 * (array positions left out), or null when a name on the way is not valid
 * UTF-8. In-process only.
 */
export function storedDottedPathOf(el) {
  const names = [];
  if (!el.inArray) {
    if (el.name === null) return null;
    names.push(el.name);
  }
  for (let frame = el.container; frame.container !== null; frame = frame.container) {
    if (frame.inArray) continue;
    if (frame.name === null) return null;
    names.push(frame.name);
  }
  return names.reverse().join(".");
}

function walkContainer(bytes, start, depth, node, isArray, frame, hooks, state) {
  const isArrayItem = frame.inArray;
  const elements = walkDocument(bytes, start, depth);
  const siblings = elements.length;
  const names = elements.map((el) => decodeUtf8(bytes, el.nameStart, el.nameEnd));
  const nameSet = isArray ? null : new Set(names.filter((n) => n !== null));
  const seenRaw = new Set();
  const seenLower = new Map();
  const seenSegments = new Set();
  let deepest = 0;

  for (let index = 0; index < siblings; index += 1) {
    const el = elements[index];
    const name = names[index];
    const rawKey = rawNameKey(bytes, el, name);
    const duplicate = seenRaw.has(rawKey);
    seenRaw.add(rawKey);
    // Case and generated-suffix collisions within this object only. The
    // same collisions between names of different documents, and those after
    // truncation to 63 bytes, are counted per level by the edge census at
    // finish (edge-census.mjs), over the union of every document's names.
    let caseCollision = false;
    if (!isArray && name !== null && !duplicate) {
      const lower = name.toLowerCase();
      const prior = seenLower.get(lower);
      if (prior === undefined) seenLower.set(lower, name);
      else if (prior !== name) caseCollision = true;
    }
    const child = hooks.child(node, isArray ? null : name, siblings, isArray);
    const firstInParent = !seenSegments.has(child.segment);
    seenSegments.add(child.segment);

    let children = 0;
    let subtreeDepth = 0;
    if (el.type === BSON_TYPE.object || el.type === BSON_TYPE.array) {
      const sub = walkContainer(
        bytes,
        el.valueStart,
        depth + 1,
        child,
        el.type === BSON_TYPE.array,
        { name, inArray: isArray, container: frame },
        hooks,
        state,
      );
      children = sub.count;
      subtreeDepth = sub.depth;
    }
    if (subtreeDepth > deepest) deepest = subtreeDepth;

    const element = {
      bytes,
      type: el.type,
      typeName: typeNameOf(el.type),
      nameStart: el.nameStart,
      nameEnd: el.nameEnd,
      valueStart: el.valueStart,
      valueEnd: el.valueEnd,
      name,
      depth: depth + 1,
      inArray: isArray,
      index,
      siblings,
      parentIsArrayItem: isArrayItem,
      duplicate,
      caseCollision,
      suffixCollision:
        !isArray && name !== null && hasGeneratedSibling(name, nameSet),
      indexMismatch: isArray && name !== String(index),
      firstInParent,
      children,
      subtreeDepth,
      container: frame,
      path: child.path,
      pointer: child.pointer,
    };
    if (depth === 0 && name === "_id" && state.id === null) state.id = element;
    hooks.visit(element);
  }
  return { count: siblings, depth: 1 + deepest };
}

/**
 * Walks one document that already passed validateDocument, in post-order.
 * `hooks.child(parentNode, name, siblings, isArrayItem)` returns the child's
 * `{ segment, path, pointer }` node (the engine's path registry), and
 * `hooks.visit(element)` receives every CensusElement. Returns the document's
 * own depth and its first top-level `_id` element.
 */
export function walkCensusDocument(bytes, hooks) {
  const state = { id: null };
  const { depth } = walkContainer(bytes, 0, 0, hooks.root, false, ROOT_FRAME, hooks, state);
  return { depth, id: state.id };
}

// Value accessors. Every one reads raw bytes of an element that the walker
// has already bounds-checked. In-process only: nothing they return may be
// reported, only classified and counted.

function readInt32(bytes, offset) {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  );
}

function readUint64(bytes, offset) {
  const low = BigInt(readInt32(bytes, offset) >>> 0);
  const high = BigInt(readInt32(bytes, offset + 4) >>> 0);
  return (high << 32n) | low;
}

export function hexOf(bytes, start, end) {
  return Buffer.from(bytes.buffer, bytes.byteOffset + start, end - start).toString("hex");
}

/** [start, end) of a string, symbol or code value's bytes, without length or NUL. */
export function stringContentOf(el) {
  return { start: el.valueStart + 4, end: el.valueEnd - 1 };
}

export function int64Of(el) {
  return BigInt.asIntN(64, readUint64(el.bytes, el.valueStart));
}

/** The raw IEEE-754 bits of a double: the only form that keeps a NaN payload. */
export function doubleBitsOf(el) {
  return readUint64(el.bytes, el.valueStart);
}

/** Milliseconds since the epoch, as a bigint: BSON dates are int64. */
export function dateMillisOf(el) {
  return int64Of(el);
}

export function binaryOf(el) {
  return {
    length: readInt32(el.bytes, el.valueStart),
    subtype: el.bytes[el.valueStart + 4],
  };
}

/** A regex as [start, end) of its pattern and of its flags. */
export function regexOf(el) {
  let nul = el.valueStart;
  while (el.bytes[nul] !== 0x00) nul += 1;
  return {
    pattern: { start: el.valueStart, end: nul },
    flags: { start: nul + 1, end: el.valueEnd - 1 },
  };
}

/** The namespace string of a DBPointer. */
export function dbPointerNamespaceOf(el) {
  const length = readInt32(el.bytes, el.valueStart);
  return { start: el.valueStart + 4, end: el.valueStart + 4 + length - 1 };
}

/** The code string of a code-with-scope value. */
export function codeWithScopeCodeOf(el) {
  const length = readInt32(el.bytes, el.valueStart + 4);
  return { start: el.valueStart + 8, end: el.valueStart + 8 + length - 1 };
}

const DECIMAL_MAX_COEFFICIENT = 10n ** 34n - 1n;

/**
 * The class of an IEEE 754-2008 Decimal128 (BID encoding, as BSON stores it):
 * kind "nan", "infinity" or "finite", its sign, and whether a finite value is
 * zero. A coefficient above 10^34 - 1 is non-canonical and reads as zero.
 */
export function decimal128Of(el) {
  const low = readUint64(el.bytes, el.valueStart);
  const high = readUint64(el.bytes, el.valueStart + 8);
  const negative = high >> 63n === 1n;
  const combination = (high >> 58n) & 0x1fn;
  if (combination === 0x1fn) return { kind: "nan", negative, zero: false };
  if (combination === 0x1en) return { kind: "infinity", negative, zero: false };
  if (((high >> 61n) & 0x3n) === 0x3n) {
    // The "11" form implies a coefficient of at least 2^113: non-canonical.
    return { kind: "finite", negative, zero: true };
  }
  const coefficient = ((high & 0x1ffffffffffffn) << 64n) | low;
  return {
    kind: "finite",
    negative,
    zero: coefficient === 0n || coefficient > DECIMAL_MAX_COEFFICIENT,
  };
}
