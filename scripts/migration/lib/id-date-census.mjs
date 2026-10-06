// Scans 4 and 5 (#3029, plan §3): ids and dates.
//
// Scan 4, ids. Per namespace: the `_id` type distribution, with string ids
// split into 24-hex (ObjectId-shaped) and other, and documents without one.
// Per `*_id` path (snake `_id`, camel `Id`, and the items of `_ids` / `Ids`
// arrays): the same split. Then every `$type` condition in a partial index
// filter of the archive metadata, at the top level or under `$and` and `$or`
// at any depth, is checked against the types observed at its field: how many
// values the index covers, how many it leaves out, and how many are arrays
// (Mongo matches an array when any item matches, so they are counted apart
// rather than guessed). A `$type` anywhere else (under `$nor`, `$not`,
// `$elemMatch` or `$expr`, or with an alias the scan does not know) is not
// cross-checked: it is counted as type_index_checks_not_evaluated, a blocker,
// so "every value is in the index type" is never claimed for it.
//
// Both scans classify a field by its stored name (walker.mjs storedNameOf and
// storedDottedPathOf), never by the reported segment: a field a code contract
// does not declare is reported as `<key:undeclared>`, but its stored name
// still makes it an id path, a date path or a `$type` check's field.
//
// Scan 5, dates. Per path: BSON dates, numbers under a date-like name
// (epoch values), and strings by format with their parse rate. A path is a
// date path when its name looks like one (createdAt, created_at, paidOn,
// expiresAt, timestamp, ...), when it holds a BSON date, or when one of its
// strings is an ISO 8601 or SQL date. A string counts as parsed only when it
// has a recognised format and that format parses; an unrecognised string is
// unparsed even if a lenient engine would read a date into it.

import { BSON_TYPE } from "../../../packages/data-model/src/bson-walk.ts";

import {
  BSON_TYPE_NAMES,
  decodeUtf8,
  isAsciiRange,
  normalizeSegment,
  pointerOf,
  storedDottedPathOf,
  storedNameOf,
  stringContentOf,
} from "./walker.mjs";

const sortedCounts = (map) => Object.fromEntries([...map.entries()].sort());

function bump(map, key, n = 1) {
  map.set(key, (map.get(key) ?? 0) + n);
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const ID_SINGULAR = /(?:_id|Id)$/;
const ID_PLURAL = /(?:_ids|Ids)$/;

/**
 * True for a `*_id` field, or an item of a `*_id` / `*_ids` array, by the
 * stored name; the top-level `_id` is the namespace's id_types instead.
 */
function isIdElement(el) {
  const name = storedNameOf(el);
  if (name === null) return false;
  if (el.inArray) return ID_SINGULAR.test(name) || ID_PLURAL.test(name);
  if (el.depth === 1 && name === "_id") return false;
  return ID_SINGULAR.test(name);
}

const HEX_24 = /^[0-9A-Fa-f]{24}$/;

function isHex24String(el) {
  const { start, end } = stringContentOf(el);
  if (end - start !== 24) return false;
  return HEX_24.test(decodeUtf8(el.bytes, start, end) ?? "");
}

const TYPE_CODES = new Map(
  Object.entries(BSON_TYPE).map(([name, byte]) => [byte, name]),
);
const NUMBER_ALIAS = ["double", "int", "long", "decimal"];

/** The BSON type names a `$type` operand selects. */
function typeNames(operand, out = new Set()) {
  if (Array.isArray(operand)) {
    for (const item of operand) typeNames(item, out);
    return out;
  }
  if (operand === "number") {
    for (const name of NUMBER_ALIAS) out.add(name);
  } else if (typeof operand === "string" && BSON_TYPE_NAMES.includes(operand)) {
    out.add(operand);
  } else {
    let code = Number.NaN;
    if (typeof operand === "number") code = operand;
    else if (isObject(operand) && typeof operand.value === "number") code = operand.value;
    if (code === -1) out.add("minKey");
    const name = TYPE_CODES.get(code);
    if (name !== undefined) out.add(name);
  }
  return out;
}

/** A plain object or array of the parsed metadata (not a BSON value class). */
const isWalkable = (v) =>
  Array.isArray(v) || (isObject(v) && v._bsontype === undefined && !(v instanceof Date));

/** How many `$type` keys `value` holds at any depth. */
function typeKeysIn(value) {
  if (!isWalkable(value)) return 0;
  let n = 0;
  for (const [key, inner] of Object.entries(value)) {
    if (key === "$type") n += 1;
    n += typeKeysIn(inner);
  }
  return n;
}

/**
 * `{ conditions, notEvaluated }`: a `{ field, types }` condition for every
 * `$type` on a field at the top level or under `$and` / `$or` at any depth,
 * and the number of `$type` keys anywhere else or with no known type.
 */
function typeConditions(filter, out = { conditions: [], notEvaluated: 0 }) {
  for (const [key, condition] of Object.entries(filter)) {
    if ((key === "$and" || key === "$or") && Array.isArray(condition)) {
      for (const part of condition) {
        if (isObject(part)) typeConditions(part, out);
        else out.notEvaluated += typeKeysIn(part);
      }
    } else if (key.startsWith("$")) {
      out.notEvaluated += typeKeysIn(condition);
    } else if (isObject(condition)) {
      for (const [op, operand] of Object.entries(condition)) {
        if (op === "$type") {
          const types = typeNames(operand);
          if (types.size > 0) out.conditions.push({ field: key, types });
          else out.notEvaluated += 1;
          out.notEvaluated += typeKeysIn(operand);
        } else {
          out.notEvaluated += typeKeysIn(operand);
        }
      }
    } else {
      out.notEvaluated += typeKeysIn(condition);
    }
  }
  return out;
}

/** The last component of a dotted field: what an element's own name must be. */
const lastComponent = (field) => field.slice(field.lastIndexOf(".") + 1);

export const idCensusScan = Object.freeze({
  id: "ids",
  vocabulary: Object.freeze([
    "id_types",
    "id_string_hex24",
    "id_missing",
    "string_hex24",
    "string_other",
    "type_index_checks",
    "index_types",
    "in_index_type",
    "outside_index_type",
    "array_values",
    "type_index_checks_not_evaluated",
  ]),

  create(ctx) {
    const spaces = new Map();
    const space = (ns) => {
      let s = spaces.get(ns);
      if (s === undefined) {
        s = {
          idTypes: new Map(),
          idHex24: 0,
          idMissing: 0,
          paths: new Map(),
          checks: [],
          checksByField: new Map(),
          checkNames: new Set(),
          notEvaluated: 0,
          walked: false,
        };
        spaces.set(ns, s);
      }
      return s;
    };

    return {
      namespace(ns, metadata) {
        const s = space(ns);
        for (const index of metadata.indexes) {
          if (!isObject(index.partialFilterExpression)) continue;
          const { conditions, notEvaluated } = typeConditions(index.partialFilterExpression);
          s.notEvaluated += notEvaluated;
          for (const { field, types } of conditions) {
            const check = {
              path: field.split(".").map((segment) => normalizeSegment(segment, 0)),
              types,
              in: 0,
              out: 0,
              arrays: 0,
            };
            s.checks.push(check);
            const list = s.checksByField.get(field) ?? [];
            list.push(check);
            s.checksByField.set(field, list);
            s.checkNames.add(lastComponent(field));
          }
        }
      },

      visit(ns, el, path) {
        const s = space(ns);
        if (isIdElement(el)) {
          let acc = s.paths.get(el.pointer);
          if (acc === undefined) {
            acc = { path, types: new Map(), hex24: 0, other: 0 };
            s.paths.set(el.pointer, acc);
          }
          bump(acc.types, el.typeName);
          if (el.type === BSON_TYPE.string) {
            if (isHex24String(el)) acc.hex24 += 1;
            else acc.other += 1;
          }
        }
        // Matched by the stored dotted path the index spells (array
        // positions left out), never by the reported path, which may hold
        // tokens; the own-name test keeps the frame walk off most elements.
        if (s.checksByField.size > 0 && !el.inArray && s.checkNames.has(el.name)) {
          const dotted = storedDottedPathOf(el);
          for (const check of s.checksByField.get(dotted) ?? []) {
            if (el.type === BSON_TYPE.array) check.arrays += 1;
            else if (check.types.has(el.typeName)) check.in += 1;
            else check.out += 1;
          }
        }
      },

      document(ns, _raw, info) {
        const s = space(ns);
        s.walked = true;
        if (info.id === null) {
          s.idMissing += 1;
          return;
        }
        bump(s.idTypes, info.id.typeName);
        if (info.id.type === BSON_TYPE.string && isHex24String(info.id)) s.idHex24 += 1;
      },

      finish() {
        const namespaces = [];
        let notEvaluated = 0;
        for (const ns of [...spaces.keys()].sort()) {
          const s = spaces.get(ns);
          if (!s.walked) continue;
          notEvaluated += s.notEvaluated;
          const merged = new Map();
          for (const acc of s.paths.values()) {
            const path = ctx.finalPath(ns, acc.path);
            const pointer = pointerOf(path);
            let into = merged.get(pointer);
            if (into === undefined) {
              into = { path, types: new Map(), hex24: 0, other: 0 };
              merged.set(pointer, into);
            }
            for (const [type, n] of acc.types) bump(into.types, type, n);
            into.hex24 += acc.hex24;
            into.other += acc.other;
          }
          namespaces.push({
            ns,
            id_types: sortedCounts(s.idTypes),
            id_string_hex24: s.idHex24,
            id_missing: s.idMissing,
            paths: [...merged.keys()].sort().map((pointer) => {
              const m = merged.get(pointer);
              return {
                path: [...m.path],
                types: sortedCounts(m.types),
                string_hex24: m.hex24,
                string_other: m.other,
              };
            }),
            type_index_checks: s.checks
              .map((check) => ({
                path: [...check.path],
                index_types: [...check.types].sort(),
                in_index_type: check.in,
                outside_index_type: check.out,
                array_values: check.arrays,
              }))
              .sort((a, b) => (pointerOf(a.path) < pointerOf(b.path) ? -1 : 1)),
            type_index_checks_not_evaluated: s.notEvaluated,
          });
        }
        return {
          namespaces,
          blockers: { type_index_checks_not_evaluated: notEvaluated },
        };
      },
    };
  },
});

const DATE_NAME =
  /(?:At|_at|Date|_date|Time|_time|On|_on)$|^(?:date|time|timestamp|ts|expires|expiry|dob|birthday|birthdate)$/;

const FORMATS = [
  ["iso8601_ms_z", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/],
  ["iso8601_z", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/],
  ["iso8601_offset", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?[+-]\d{2}:?\d{2}$/],
  ["iso8601_local", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/],
  ["sql_datetime", /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/],
  ["date_only", /^\d{4}-\d{2}-\d{2}$/],
  ["epoch_ms_digits", /^\d{13}$/],
  ["epoch_s_digits", /^\d{10}$/],
  ["rfc2822", /^(?:[A-Z][a-z]{2}, )?\d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}(?::\d{2})? (?:GMT|UTC|[+-]\d{4})$/],
  ["js_date_string", /^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{2} \d{4} \d{2}:\d{2}:\d{2} GMT[+-]\d{4}/],
];
const ISO_FORMATS = new Set([
  "iso8601_ms_z",
  "iso8601_z",
  "iso8601_offset",
  "iso8601_local",
  "sql_datetime",
  "date_only",
]);
const LONGEST_FORMAT = 64;
const JS_DATE_LIMIT = 8.64e15;

/** The format of a string value and whether it parses; in-process only. */
function classifyString(el) {
  const { start, end } = stringContentOf(el);
  if (end === start) return { format: "empty", parsed: null };
  if (end - start > LONGEST_FORMAT || !isAsciiRange(el.bytes, start, end)) {
    return { format: "other", parsed: false };
  }
  const text = decodeUtf8(el.bytes, start, end);
  for (const [format, pattern] of FORMATS) {
    if (!pattern.test(text)) continue;
    let millis;
    if (format === "epoch_ms_digits") millis = Number(text);
    else if (format === "epoch_s_digits") millis = Number(text) * 1000;
    else millis = Date.parse(text);
    return { format, parsed: Number.isFinite(millis) && Math.abs(millis) <= JS_DATE_LIMIT };
  }
  return { format: "other", parsed: false };
}

export const dateCensusScan = Object.freeze({
  id: "dates",
  vocabulary: Object.freeze([
    "numeric",
    "string_formats",
    "string_parsed",
    "string_unparsed",
    "empty",
    "other",
    ...FORMATS.map(([format]) => format),
  ]),

  create(ctx) {
    const spaces = new Map();
    const space = (ns) => {
      let s = spaces.get(ns);
      if (s === undefined) {
        s = { paths: new Map() };
        spaces.set(ns, s);
      }
      return s;
    };
    const accFor = (s, el, path) => {
      let acc = s.paths.get(el.pointer);
      if (acc === undefined) {
        acc = { path, date: 0, numeric: 0, formats: new Map(), parsed: 0, unparsed: 0 };
        s.paths.set(el.pointer, acc);
      }
      return acc;
    };

    return {
      visit(ns, el, path) {
        const s = space(ns);
        // By the stored name (an array item's is its array's), not the
        // reported segment, which may be a token.
        const name = storedNameOf(el);
        const dateLike = name !== null && DATE_NAME.test(name);
        switch (el.type) {
          case BSON_TYPE.date:
            accFor(s, el, path).date += 1;
            break;
          case BSON_TYPE.string: {
            const { format, parsed } = classifyString(el);
            if (!dateLike && !ISO_FORMATS.has(format)) break;
            const acc = accFor(s, el, path);
            bump(acc.formats, format);
            if (parsed === true) acc.parsed += 1;
            else if (parsed === false) acc.unparsed += 1;
            break;
          }
          case BSON_TYPE.int:
          case BSON_TYPE.long:
          case BSON_TYPE.double:
          case BSON_TYPE.decimal:
            if (dateLike) accFor(s, el, path).numeric += 1;
            break;
          default:
            break;
        }
      },

      document(ns) {
        space(ns);
      },

      finish() {
        const namespaces = [];
        for (const ns of [...spaces.keys()].sort()) {
          const s = spaces.get(ns);
          const merged = new Map();
          for (const acc of s.paths.values()) {
            const path = ctx.finalPath(ns, acc.path);
            const pointer = pointerOf(path);
            let into = merged.get(pointer);
            if (into === undefined) {
              into = { path, date: 0, numeric: 0, formats: new Map(), parsed: 0, unparsed: 0 };
              merged.set(pointer, into);
            }
            into.date += acc.date;
            into.numeric += acc.numeric;
            into.parsed += acc.parsed;
            into.unparsed += acc.unparsed;
            for (const [format, n] of acc.formats) bump(into.formats, format, n);
          }
          namespaces.push({
            ns,
            paths: [...merged.keys()].sort().map((pointer) => {
              const m = merged.get(pointer);
              return {
                path: [...m.path],
                date: m.date,
                numeric: m.numeric,
                string_formats: sortedCounts(m.formats),
                string_parsed: m.parsed,
                string_unparsed: m.unparsed,
              };
            }),
          });
        }
        return { namespaces };
      },
    };
  },
});
