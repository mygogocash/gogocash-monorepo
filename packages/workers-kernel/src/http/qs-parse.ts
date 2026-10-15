// qs 6.16.0's parse, for exactly the options body-parser 2.3.0 passes to it for a
// urlencoded body (urlencoded.js:99-108, design §3.5). Every other option is at
// qs's default: strictMerge, a repeated key combined, parseArrays, no dots, no
// comma, no charset sentinel, no numeric entities, no sparse arrays, and no
// throw on a limit. The code is a literal port of qs's parse.js and utils.js for
// those options, so each branch is the one qs takes. test/http/qs-parse.spec.ts
// compares it with the real qs over the design's corpus and seeded strings.
//
// Three deliberate differences from the library, none visible in a result: the
// overflow mark qs keeps in a module-level side channel is a WeakMap per call,
// a `__proto__` key is only ever written with defineProperty, never [[Set]], and
// intermediate arrays store only populated indices. Allocating their holes
// before compacting lets a sub-256 KiB form occupy hundreds of MiB. The final
// compaction returns ordinary dense arrays, in qs's numeric-index order.

/** Depth of the bracket groups in one key (body-parser's depth option). */
const DEPTH = 32;
/** body-parser's parameterLimit: qs splits the body on '&' at most this many times. */
const PARAMETER_LIMIT = 1000;

type Charset = "utf-8" | "iso-8859-1";

/** One parse's options and its overflow marks: an object holding an array's items past arrayLimit, with the largest index. */
type Options = {
  readonly arrayLimit: number;
  readonly charset: Charset;
  readonly overflow: WeakMap<object, number>;
};

const hasOwn = (target: object, key: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(target, key);

const isObjectLike = (value: unknown): value is object => typeof value === "object" && value !== null;

/** A qs array before compact(): its logical length and populated indices, without allocating holes. */
class SparseArray {
  readonly values = new Map<number, unknown>();
  length = 0;

  set(index: number, value: unknown): void {
    this.values.set(index, value);
    this.length = Math.max(this.length, index + 1);
  }

  /** Array iteration and Object.keys visit numeric indices in ascending order, regardless of insertion order. */
  entries(): Array<[number, unknown]> {
    return [...this.values].sort((a, b) => a[0] - b[0]);
  }
}

/** Array.concat's one-level spread, including logical holes and trailing length. */
function concat(a: unknown, b: unknown): SparseArray {
  const result = new SparseArray();
  for (const value of [a, b]) {
    if (value instanceof SparseArray) {
      const offset = result.length;
      for (const [index, item] of value.values) result.set(offset + index, item);
      result.length = offset + value.length;
    } else {
      result.set(result.length, value);
    }
  }
  return result;
}

function markOverflow<T extends object>(obj: T, maxIndex: number, options: Options): T {
  options.overflow.set(obj, maxIndex);
  return obj;
}

function isOverflow(value: unknown, options: Options): boolean {
  return isObjectLike(value) && options.overflow.has(value);
}

function getMaxIndex(obj: unknown, options: Options): number {
  return (obj !== null && typeof obj === "object" ? options.overflow.get(obj) : undefined) as number;
}

function setMaxIndex(obj: unknown, maxIndex: number, options: Options): void {
  if (isObjectLike(obj)) options.overflow.set(obj, maxIndex);
}

/** qs's setProperty: a `__proto__` key is defined as an own property, never assigned. */
function setProperty(obj: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(obj, key, { configurable: true, enumerable: true, value, writable: true });
  } else {
    obj[key] = value;
  }
}

/** utils.decode: '+' is a space. Then ISO-8859-1 takes each %xx as one code point; UTF-8 decodes, or keeps the text when it is malformed. */
function decode(text: string, charset: Charset): string {
  const withoutPlus = text.replace(/\+/g, " ");
  if (charset === "iso-8859-1") {
    return withoutPlus.replace(/%[0-9a-f]{2}/gi, (escape) => String.fromCharCode(Number.parseInt(escape.slice(1), 16)));
  }
  try {
    return decodeURIComponent(withoutPlus);
  } catch {
    return withoutPlus;
  }
}

/** utils.arrayToObject: the defined items by index, in a plain object. */
function arrayToObject(source: SparseArray): Record<string, unknown> {
  const obj: Record<string, unknown> = {};
  for (const [index, value] of source.entries()) {
    if (value !== undefined) obj[index] = value;
  }
  return obj;
}

/** utils.combine: a's items with b's added; past arrayLimit, an overflow object that holds them by index. */
function combine(a: unknown, b: unknown, options: Options): unknown {
  if (isOverflow(a, options)) {
    const target = a as Record<number, unknown>;
    let newIndex = getMaxIndex(a, options);
    // Array's value iterator includes holes as undefined, unlike forEach and concat.
    const length = b instanceof SparseArray ? b.length : 1;
    for (let index = 0; index < length; index++) {
      newIndex += 1;
      target[newIndex] = b instanceof SparseArray ? b.values.get(index) : b;
    }
    setMaxIndex(a, newIndex, options);
    return a;
  }
  const result = concat(a, b);
  if (result.length > options.arrayLimit) {
    return markOverflow(arrayToObject(result), result.length - 1, options);
  }
  return result;
}

/** utils.merge with strictMerge (qs's default): a scalar never joins an object, and a scalar joins an array or an overflow object. */
function merge(target: unknown, source: unknown, options: Options): unknown {
  if (!source) return target;
  if (typeof source !== "object" && typeof source !== "function") {
    if (target instanceof SparseArray) {
      const nextIndex = target.length;
      if (nextIndex >= options.arrayLimit) {
        return markOverflow(arrayToObject(concat(target, source)), nextIndex, options);
      }
      target.set(nextIndex, source);
    } else if (target && typeof target === "object") {
      if (isOverflow(target, options)) {
        const newIndex = getMaxIndex(target, options) + 1;
        (target as Record<number, unknown>)[newIndex] = source;
        setMaxIndex(target, newIndex, options);
      } else {
        return concat(target, source);
      }
    } else {
      return concat(target, source);
    }
    return target;
  }

  if (!target || typeof target !== "object") {
    if (isOverflow(source, options)) {
      const sourceRecord = source as Record<string, unknown>;
      const result: Record<string, unknown> = { 0: target };
      for (const key of Object.keys(sourceRecord)) {
        result[Number.parseInt(key, 10) + 1] = sourceRecord[key];
      }
      return markOverflow(result, getMaxIndex(source, options) + 1, options);
    }
    const combined = concat(target, source);
    if (combined.length > options.arrayLimit) {
      return markOverflow(arrayToObject(combined), combined.length - 1, options);
    }
    return combined;
  }

  let mergeTarget: unknown = target;
  if (target instanceof SparseArray && !(source instanceof SparseArray)) mergeTarget = arrayToObject(target);
  if (target instanceof SparseArray && source instanceof SparseArray) {
    for (const [index, item] of source.entries()) {
      if (target.values.has(index)) {
        const targetItem = target.values.get(index);
        if (targetItem && typeof targetItem === "object" && item && typeof item === "object") {
          target.set(index, merge(targetItem, item, options));
        } else {
          target.set(target.length, item);
        }
      } else {
        target.set(index, item);
      }
    }
    if (target.length > options.arrayLimit) {
      return markOverflow(arrayToObject(target), target.length - 1, options);
    }
    return target;
  }

  const sourceEntries: Array<[string, unknown]> = source instanceof SparseArray
    ? source.entries().map(([index, value]) => [String(index), value])
    : Object.entries(source);
  return sourceEntries.reduce<unknown>((acc, [key, value]) => {
    const accRecord = acc as Record<string, unknown>;
    if (hasOwn(accRecord, key)) {
      setProperty(accRecord, key, merge(accRecord[key], value, options));
    } else {
      setProperty(accRecord, key, value);
    }
    if (isOverflow(source, options) && !isOverflow(accRecord, options)) {
      markOverflow(accRecord, getMaxIndex(source, options), options);
    }
    if (isOverflow(accRecord, options)) {
      const keyNumber = Number.parseInt(key, 10);
      if (String(keyNumber) === key && keyNumber >= 0 && keyNumber > getMaxIndex(accRecord, options)) {
        setMaxIndex(accRecord, keyNumber, options);
      }
    }
    return accRecord;
  }, mergeTarget);
}

/** utils.compact: every array with its undefined items removed, at any depth. Objects are kept, and their values compacted in place. */
function compact(value: unknown): unknown {
  if (value instanceof SparseArray) {
    const compacted: unknown[] = [];
    for (const [, item] of value.entries()) {
      if (item !== undefined) compacted[compacted.length] = compact(item);
    }
    return compacted;
  }
  if (isObjectLike(value)) {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const child = record[key];
      if (isObjectLike(child)) {
        const next = compact(child);
        if (next !== child) setProperty(record, key, next);
      }
    }
  }
  return value;
}

/** parse.js parseValues: the pairs of the body, keys and values decoded, a repeated key combined. Keys are kept with no prototype. */
function parseValues(text: string, options: Options): Record<string, unknown> {
  const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const cleanStr = text.replace(/%5B/gi, "[").replace(/%5D/gi, "]");
  const parts = cleanStr.split("&", PARAMETER_LIMIT);
  for (const part of parts) {
    const bracketEqualsPos = part.indexOf("]=");
    const pos = bracketEqualsPos === -1 ? part.indexOf("=") : bracketEqualsPos + 1;
    let key: string;
    let val: unknown;
    if (pos === -1) {
      key = decode(part, options.charset);
      val = "";
    } else {
      // The key and the value are cut at the first '=' after a ']=', as qs cuts them: indexOf and slice.
      key = decode(part.slice(0, pos), options.charset);
      val = decode(part.slice(pos + 1), options.charset);
    }
    if (hasOwn(obj, key)) {
      obj[key] = combine(obj[key], val, options);
    } else {
      obj[key] = val;
    }
  }
  return obj;
}

/** parse.js splitKeyIntoSegments (allowDots off, allowPrototypes on, depth 32, strictDepth on): the parent name, then each bracket group. */
function splitKeyIntoSegments(key: string): string[] {
  const segments: string[] = [];
  const first = key.indexOf("[");
  const parent = first >= 0 ? key.slice(0, first) : key;
  if (parent) segments[segments.length] = parent;
  const n = key.length;
  let open = first;
  let collected = 0;
  while (open >= 0 && collected < DEPTH) {
    let level = 1;
    let i = open + 1;
    let close = -1;
    while (i < n && close < 0) {
      const code = key.charCodeAt(i);
      if (code === 0x5b) {
        level += 1;
      } else if (code === 0x5d) {
        level -= 1;
        if (level === 0) close = i;
      }
      i += 1;
    }
    if (close < 0) {
      segments[segments.length] = `[${key.slice(open)}]`;
      return segments;
    }
    segments[segments.length] = key.slice(open, close + 1);
    collected += 1;
    open = key.indexOf("[", close + 1);
  }
  if (open >= 0) {
    throw new RangeError(`Input depth exceeded depth option of ${DEPTH} and strictDepth is true`);
  }
  return segments;
}

/** parse.js parseObject, with the decoded value as the leaf: each segment, from the last, wraps it in an array or an object. */
function parseObject(chain: readonly string[], value: unknown, options: Options): unknown {
  let leaf: unknown = value;
  for (let i = chain.length - 1; i >= 0; --i) {
    const root = chain[i] ?? "";
    let obj: unknown;
    if (root === "[]") {
      obj = isOverflow(leaf, options) ? leaf : combine(new SparseArray(), leaf, options);
    } else {
      obj = {};
      const cleanRoot = root.charAt(0) === "[" && root.charAt(root.length - 1) === "]" ? root.slice(1, -1) : root;
      const index = Number.parseInt(cleanRoot, 10);
      const isValidArrayIndex = !Number.isNaN(index) && root !== cleanRoot && String(index) === cleanRoot && index >= 0;
      if (isValidArrayIndex && index < options.arrayLimit) {
        const array = new SparseArray();
        array.set(index, leaf);
        obj = array;
      } else if (isValidArrayIndex) {
        const overflowObj: Record<string, unknown> = {};
        overflowObj[index] = leaf;
        obj = markOverflow(overflowObj, index, options);
      } else if (cleanRoot !== "__proto__") {
        (obj as Record<string, unknown>)[cleanRoot] = leaf;
      }
    }
    leaf = obj;
  }
  return leaf;
}

/** parse.js parseKeys: a key's object, or nothing for an empty key. */
function parseKey(key: string, value: unknown, options: Options): unknown {
  if (!key) return undefined;
  return parseObject(splitKeyIntoSegments(key), value, options);
}

/**
 * qs 6.16.0's parse for body-parser's options: the result of a urlencoded body,
 * with plain objects and arrays, as Nest's req.body holds them. Throws a RangeError
 * where qs does: a key with more than 32 bracket groups.
 */
export function parseQsBody(str: string, options: { charset: Charset; arrayLimit: number }): Record<string, unknown> {
  const parseOptions: Options = { arrayLimit: options.arrayLimit, charset: options.charset, overflow: new WeakMap() };
  if (str === "") return {};
  const tempObj = parseValues(str, parseOptions);
  let obj: unknown = {};
  for (const key of Object.keys(tempObj)) {
    obj = merge(obj, parseKey(key, tempObj[key], parseOptions), parseOptions);
  }
  return compact(obj) as Record<string, unknown>;
}
