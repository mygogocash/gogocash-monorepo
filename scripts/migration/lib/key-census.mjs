// Scan 2: the key census (#3029, plan §3).
//
// Per path: the BSON type distribution; separate counts of missing, null,
// '', [] and {} (and of every other value), the longest array and the deepest
// nesting beneath the path. Per namespace: documents walked and the deepest
// document.
//
// Counting rules, so the numbers mean one thing:
//   - types and the null / '' / [] / {} / value counts are per element, so a
//     duplicated field name counts twice and every array item counts once;
//   - missing is per enclosing object: the number of times the parent path
//     held an object (the document itself for top-level fields) without this
//     key. It is 0 for array items (`*`) and for `<map>` levels, where a
//     missing key has no meaning;
//   - max_depth is 0 for a scalar and 1 plus the deepest child for an object
//     or array, so an empty container is 1.

import { BSON_TYPE } from "../../../packages/data-model/src/bson-walk.ts";

import { ARRAY_SEGMENT, MAP_SEGMENT, pointerOf } from "./walker.mjs";

/** Bytes of an empty BSON string value: int32 length 1 and the NUL. */
const EMPTY_STRING_BYTES = 5;

function blank(path) {
  return {
    path,
    types: new Map(),
    null: 0,
    emptyString: 0,
    emptyArray: 0,
    emptyObject: 0,
    value: 0,
    present: 0,
    objects: 0,
    maxArrayLength: 0,
    maxDepth: 0,
  };
}

function merge(into, from) {
  for (const [type, n] of from.types) into.types.set(type, (into.types.get(type) ?? 0) + n);
  into.null += from.null;
  into.emptyString += from.emptyString;
  into.emptyArray += from.emptyArray;
  into.emptyObject += from.emptyObject;
  into.value += from.value;
  into.present += from.present;
  into.objects += from.objects;
  into.maxArrayLength = Math.max(into.maxArrayLength, from.maxArrayLength);
  into.maxDepth = Math.max(into.maxDepth, from.maxDepth);
}

const sortedCounts = (map) => Object.fromEntries([...map.entries()].sort());

export const keyCensusScan = Object.freeze({
  id: "keys",
  vocabulary: Object.freeze(["max_array_length", "max_depth"]),

  create(ctx) {
    const spaces = new Map();
    const space = (ns) => {
      let s = spaces.get(ns);
      if (s === undefined) {
        s = { documents: 0, maxDepth: 0, paths: new Map() };
        spaces.set(ns, s);
      }
      return s;
    };

    return {
      visit(ns, el, path) {
        const s = space(ns);
        let acc = s.paths.get(el.pointer);
        if (acc === undefined) {
          acc = blank(path);
          s.paths.set(el.pointer, acc);
        }
        acc.types.set(el.typeName, (acc.types.get(el.typeName) ?? 0) + 1);
        switch (el.type) {
          case BSON_TYPE.null:
            acc.null += 1;
            break;
          case BSON_TYPE.string:
            if (el.valueEnd - el.valueStart === EMPTY_STRING_BYTES) acc.emptyString += 1;
            else acc.value += 1;
            break;
          case BSON_TYPE.array:
            if (el.children === 0) acc.emptyArray += 1;
            else acc.value += 1;
            if (el.children > acc.maxArrayLength) acc.maxArrayLength = el.children;
            break;
          case BSON_TYPE.object:
            acc.objects += 1;
            if (el.children === 0) acc.emptyObject += 1;
            else acc.value += 1;
            break;
          default:
            acc.value += 1;
        }
        if (el.firstInParent) acc.present += 1;
        if (el.subtreeDepth > acc.maxDepth) acc.maxDepth = el.subtreeDepth;
      },

      document(ns, _raw, info) {
        const s = space(ns);
        s.documents += 1;
        if (info.depth > s.maxDepth) s.maxDepth = info.depth;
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
              into = blank(path);
              merged.set(pointer, into);
            }
            merge(into, acc);
          }
          const objectsAt = (pointer) =>
            pointer === "" ? s.documents : (merged.get(pointer)?.objects ?? 0);
          const paths = [...merged.keys()].sort().map((pointer) => {
            const m = merged.get(pointer);
            const last = m.path[m.path.length - 1];
            const missing =
              last === ARRAY_SEGMENT || last === MAP_SEGMENT
                ? 0
                : objectsAt(pointerOf(m.path.slice(0, -1))) - m.present;
            return {
              path: [...m.path],
              types: sortedCounts(m.types),
              presence: {
                missing,
                null: m.null,
                empty_string: m.emptyString,
                empty_array: m.emptyArray,
                empty_object: m.emptyObject,
                value: m.value,
              },
              max_array_length: m.maxArrayLength,
              max_depth: m.maxDepth,
            };
          });
          namespaces.push({ ns, documents: s.documents, max_depth: s.maxDepth, paths });
        }
        return { namespaces };
      },
    };
  },
});
