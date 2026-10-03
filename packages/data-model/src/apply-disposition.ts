// applyDisposition: the sensitive-field disposition register (#3027, plan
// section 3.1, D0.5) applied to one raw BSON document.
//
// The register is docs/migration/disposition-register.md. Its lint,
// scripts/migration/disposition-register.mjs, writes a value-free export of
// it beside it (docs/migration/disposition-register.json, kept equal to the
// table by the same check): each row's path and decision, and the lint's
// sensitive-name patterns and exemptions. The caller reads and parses that
// file and hands the result to parseDispositionRegister; this module reads
// no files and never imports the script.
//
// The document stays bytes from start to finish, walked in stored order with
// ./bson-walk. Names are decoded only to match them against rows and
// patterns; values are never decoded. Kept elements are copied byte for
// byte, so duplicate names, invalid UTF-8 and every numeric type survive.
// Errors carry codes, the collection and paths, and a name that looks like a
// value prints as its position, never as itself.

import { createHmac } from "node:crypto";

import {
  BSON_TYPE,
  validateDocument,
  walkDocument,
  type BsonElement,
} from "./bson-walk.ts";

/** Plan section 3.1: what happens to a registered path before the transform. */
export type Decision =
  | "keep"
  | "keep-restricted"
  | "purge-before-migrate"
  | "exclude-from-transform"
  | "hmac";

const DECISIONS: readonly string[] = [
  "keep",
  "keep-restricted",
  "purge-before-migrate",
  "exclude-from-transform",
  "hmac",
];
const SOURCES: readonly string[] = ["code", "legacy"];
const STATUSES: readonly string[] = ["proposed", "signed"];

/** One register row, as the export carries it. */
export interface DispositionRow {
  /** `<collection>.<segment>[.<segment>...]`, `*` for an array element. */
  readonly path: string;
  readonly source: "code" | "legacy";
  readonly dataClass: string;
  readonly decision: Decision;
  readonly status: "proposed" | "signed";
}

/**
 * A sensitive-name pattern. A `segment` pattern is tested against each
 * normalised field segment of a path, a `path` pattern against
 * `<collection>.<normalised segments>`.
 */
export interface SensitivePattern {
  readonly id: string;
  readonly dataClass: string;
  readonly scope: "segment" | "path";
  readonly pattern: RegExp;
}

/**
 * Lifts the listed patterns for the normalised `segments`, anywhere, or for
 * the exact, unnormalised `paths`. A path entry also lifts them for its last
 * segment in every path below it, so the children of an exempted Mixed field
 * are not tagged through it; each child is still tested on its own name.
 */
export interface SensitiveExemption {
  readonly id: string;
  readonly patterns: readonly string[];
  readonly segments?: readonly string[];
  readonly paths?: readonly string[];
}

export interface DispositionRegister {
  readonly version: 1;
  readonly rows: readonly DispositionRow[];
  readonly patterns: readonly SensitivePattern[];
  readonly exemptions: readonly SensitiveExemption[];
}

export interface ApplyDispositionOptions {
  /** The collection the document belongs to: the first segment of a row path. */
  readonly collection: string;
  /**
   * The key for `hmac` rows, at least 32 bytes. Required when the collection
   * has an `hmac` row, whether or not this document holds the field.
   */
  readonly hmacKey?: Uint8Array;
}

export type DispositionRegisterErrorCode =
  /** Not an export object, or a key added or missing at the top level. */
  | "bad-shape"
  | "bad-version"
  /** A row that is not exactly path, source, data class, decision, status. */
  | "bad-row"
  | "bad-path"
  | "bad-decision"
  | "duplicate-row"
  /** A row below another row: a row already covers every path below it. */
  | "overlapping-rows"
  /** Dropping one array element would leave a gap in the array's indexes. */
  | "exclude-array-element"
  | "bad-pattern"
  /** A regex that does not compile, or a stateful (`g` or `y`) flag. */
  | "bad-regex"
  | "bad-exemption";

/** The message carries the code and a list index only, never input. */
export class DispositionRegisterError extends Error {
  // Plain fields, not parameter properties, so Node's type stripping can run
  // this file directly (the register lint's parity test imports it).
  readonly code: DispositionRegisterErrorCode;
  readonly index?: number;

  constructor(code: DispositionRegisterErrorCode, index?: number) {
    super(index === undefined ? code : `${code} at index ${index}`);
    this.name = "DispositionRegisterError";
    this.code = code;
    if (index !== undefined) this.index = index;
  }
}

export type DispositionErrorCode =
  "purged-path-present" | "hmac-key-missing" | "hmac-key-invalid";

/** The message carries the code, the collection and a rendered path only. */
export class DispositionError extends Error {
  readonly code: DispositionErrorCode;
  readonly collection: string;
  readonly path?: string;

  constructor(code: DispositionErrorCode, collection: string, path?: string) {
    super(
      path === undefined ? `${code} in ${collection}` : `${code} at ${path}`,
    );
    this.name = "DispositionError";
    this.code = code;
    this.collection = collection;
    if (path !== undefined) this.path = path;
  }
}

/**
 * Fields a sensitive pattern tags that no register row covers. Thrown once,
 * after the whole document is walked, with the shallowest such path of each
 * subtree: below a tagged field every key is tagged through it and may be a
 * value (a map keyed by member names), so nothing below it is reported. A
 * key above a tagged field is part of its path, and only the schemaLike
 * heuristic (ADR-0001) renders it as `<key:i>`; a value that reads like
 * schema, such as a lowercase username, can still print there.
 */
export class UnregisteredFieldError extends Error {
  readonly code: "unregistered-field";
  readonly collection: string;
  readonly paths: readonly string[];
  readonly patterns: readonly string[];

  constructor(
    collection: string,
    paths: readonly string[],
    patterns: readonly string[],
  ) {
    super(
      `unregistered-field: ${paths.length} path(s) in ${collection} tagged ${patterns.join(", ")} have no register row: ${paths.join(", ")}`,
    );
    this.name = "UnregisteredFieldError";
    this.code = "unregistered-field";
    this.collection = collection;
    this.paths = paths;
    this.patterns = patterns;
  }
}

// The lint's PATH_SYNTAX: `<collection>.<segment>[.<segment>...]`, `*` for an
// array element.
const PATH_SYNTAX = /^[A-Za-z0-9_-]+(?:\.(?:[A-Za-z0-9_$-]+|\*))+$/;
const COLLECTION = /^[A-Za-z0-9_-]+$/;
const ID = /^[a-z][a-z0-9-]*$/;
const DATA_CLASS = /^[a-z][a-z-]*$/;
// `g` and `y` make RegExp.prototype.test stateful, so they are refused.
const FLAGS = /^[dimsuv]*$/;
const ROW_KEYS = ["path", "source", "dataClass", "decision", "status"];
const PATTERN_KEYS = ["id", "dataClass", "scope", "regex", "flags"];
/** HMAC-SHA-256 keys shorter than the digest weaken it (RFC 2104 section 3). */
const MIN_HMAC_KEY_BYTES = 32;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Every required key present, and no key outside required and optional. */
function hasKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(value);
  return (
    required.every((key) => keys.includes(key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

function isStringList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === "string")
  );
}

/** True when `path` is `ancestor` or below it. */
function covers(ancestor: string, path: string): boolean {
  return path === ancestor || path.startsWith(`${ancestor}.`);
}

/** A field segment as the patterns see it: lowercase, without `_` or `-`. */
function normalizeSegment(segment: string): string {
  return segment.toLowerCase().replace(/[_-]/g, "");
}

function parseRow(value: unknown, index: number): DispositionRow {
  if (!isRecord(value) || !hasKeys(value, ROW_KEYS)) {
    throw new DispositionRegisterError("bad-row", index);
  }
  const { path, source, dataClass, decision, status } = value;
  if (
    typeof path !== "string" ||
    typeof source !== "string" ||
    typeof dataClass !== "string" ||
    typeof decision !== "string" ||
    typeof status !== "string"
  ) {
    throw new DispositionRegisterError("bad-row", index);
  }
  if (!PATH_SYNTAX.test(path)) {
    throw new DispositionRegisterError("bad-path", index);
  }
  if (
    !SOURCES.includes(source) ||
    !STATUSES.includes(status) ||
    !DATA_CLASS.test(dataClass)
  ) {
    throw new DispositionRegisterError("bad-row", index);
  }
  if (!DECISIONS.includes(decision)) {
    throw new DispositionRegisterError("bad-decision", index);
  }
  if (decision === "exclude-from-transform" && path.endsWith(".*")) {
    throw new DispositionRegisterError("exclude-array-element", index);
  }
  return {
    path,
    source: source as DispositionRow["source"],
    dataClass,
    decision: decision as Decision,
    status: status as DispositionRow["status"],
  };
}

function parsePattern(value: unknown, index: number): SensitivePattern {
  if (!isRecord(value) || !hasKeys(value, PATTERN_KEYS)) {
    throw new DispositionRegisterError("bad-pattern", index);
  }
  const { id, dataClass, scope, regex, flags } = value;
  if (
    typeof id !== "string" ||
    !ID.test(id) ||
    typeof dataClass !== "string" ||
    !DATA_CLASS.test(dataClass) ||
    (scope !== "segment" && scope !== "path") ||
    typeof regex !== "string" ||
    typeof flags !== "string"
  ) {
    throw new DispositionRegisterError("bad-pattern", index);
  }
  if (!FLAGS.test(flags)) {
    throw new DispositionRegisterError("bad-regex", index);
  }
  let pattern: RegExp;
  try {
    pattern = new RegExp(regex, flags);
  } catch {
    // The SyntaxError quotes the source, so only the code leaves here.
    throw new DispositionRegisterError("bad-regex", index);
  }
  return { id, dataClass, scope, pattern };
}

function parseExemption(
  value: unknown,
  index: number,
  patternIds: ReadonlySet<string>,
): SensitiveExemption {
  const bad = () => new DispositionRegisterError("bad-exemption", index);
  if (
    !isRecord(value) ||
    !hasKeys(value, ["id", "patterns"], ["segments", "paths"])
  ) {
    throw bad();
  }
  const { id, patterns, segments, paths } = value;
  if (
    typeof id !== "string" ||
    !ID.test(id) ||
    !isStringList(patterns) ||
    !patterns.every((patternId) => patternIds.has(patternId))
  ) {
    throw bad();
  }
  // One kind of name per entry, as the lint requires.
  if ((segments === undefined) === (paths === undefined)) throw bad();
  if (segments !== undefined) {
    // Segments are compared after normalisation, so they must be normalised.
    if (
      !isStringList(segments) ||
      !segments.every(
        (segment) => segment !== "" && normalizeSegment(segment) === segment,
      )
    ) {
      throw bad();
    }
    return { id, patterns: [...patterns], segments: [...segments] };
  }
  if (!isStringList(paths) || !paths.every((path) => PATH_SYNTAX.test(path))) {
    throw bad();
  }
  return { id, patterns: [...patterns], paths: [...paths] };
}

/**
 * Validates the register export (version 1) and compiles its patterns.
 * Throws a DispositionRegisterError, carrying a code and a list index only,
 * on any other shape: a bad path, source, status or decision, a duplicate or
 * overlapping row, an exclude row ending in `*`, a pattern that does not
 * compile, or an exemption naming an unknown pattern. The result shares no
 * object with `data`.
 */
export function parseDispositionRegister(data: unknown): DispositionRegister {
  if (
    !isRecord(data) ||
    !hasKeys(data, ["version", "register", "rows", "sensitive"])
  ) {
    throw new DispositionRegisterError("bad-shape");
  }
  if (data.version !== 1) throw new DispositionRegisterError("bad-version");
  const { register, rows, sensitive } = data;
  if (
    typeof register !== "string" ||
    !Array.isArray(rows) ||
    !isRecord(sensitive) ||
    !hasKeys(sensitive, ["patterns", "exemptions"]) ||
    !Array.isArray(sensitive.patterns) ||
    !Array.isArray(sensitive.exemptions)
  ) {
    throw new DispositionRegisterError("bad-shape");
  }

  const parsedRows = rows.map(parseRow);
  parsedRows.forEach((row, index) => {
    for (const other of parsedRows.slice(0, index)) {
      if (other.path === row.path) {
        throw new DispositionRegisterError("duplicate-row", index);
      }
      if (covers(other.path, row.path) || covers(row.path, other.path)) {
        throw new DispositionRegisterError("overlapping-rows", index);
      }
    }
  });

  const patterns = (sensitive.patterns as unknown[]).map(parsePattern);
  const patternIds = new Set<string>();
  patterns.forEach(({ id }, index) => {
    if (patternIds.has(id)) {
      throw new DispositionRegisterError("bad-pattern", index);
    }
    patternIds.add(id);
  });

  const exemptions = (sensitive.exemptions as unknown[]).map((value, index) =>
    parseExemption(value, index, patternIds),
  );
  const exemptionIds = new Set<string>();
  exemptions.forEach(({ id }, index) => {
    if (exemptionIds.has(id)) {
      throw new DispositionRegisterError("bad-exemption", index);
    }
    exemptionIds.add(id);
  });

  return { version: 1, rows: parsedRows, patterns, exemptions };
}

/**
 * The ids of the sensitive patterns that tag `collection.segments`, after the
 * register's exemptions, in register order. A port of the lint's
 * sensitivePatternsFor; the lint's test checks the two agree on every
 * contract, register and exemption path.
 */
function patternIdsFor(
  register: DispositionRegister,
  collection: string,
  segments: readonly string[],
): string[] {
  const path = [collection, ...segments].join(".");
  const normalized = segments.map(normalizeSegment);
  const normalizedPath = [collection, ...normalized].join(".");
  const lifts = (entry: SensitiveExemption, id: string): boolean =>
    entry.patterns.includes(id);
  return register.patterns
    .filter(({ id, scope, pattern }) => {
      if (
        register.exemptions.some(
          (entry) => lifts(entry, id) && entry.paths?.includes(path) === true,
        )
      ) {
        return false;
      }
      if (scope === "path") return pattern.test(normalizedPath);
      // A segment is lifted by a segment entry naming it, or by a path entry
      // naming the path that ends at it (the exempted field or an ancestor).
      return normalized.some(
        (segment, index) =>
          pattern.test(segment) &&
          !register.exemptions.some(
            (entry) =>
              lifts(entry, id) &&
              (entry.segments?.includes(segment) === true ||
                entry.paths?.includes(
                  [collection, ...segments.slice(0, index + 1)].join("."),
                ) === true),
          ),
      );
    })
    .map(({ id }) => id);
}

/**
 * The ids of the sensitive patterns that tag a register-style path
 * (`<collection>.<segment>...`, `*` for an array element), in register order.
 */
export function sensitivePatternIds(
  path: string,
  register: DispositionRegister,
): string[] {
  const [collection = "", ...segments] = path.split(".");
  return patternIdsFor(register, collection, segments);
}

// A name reported as itself looks like schema (see schemaLike). Anything else
// may be a value and renders as <key:i>. Copied from ./equivalence, which is a
// relation file and keeps its own copy private.
const SCHEMA_NAME = /^[A-Za-z_$][A-Za-z0-9_$-]{0,63}$/;
const HEX_RUN = /[0-9A-Fa-f]{12,}/;

/**
 * Whether a name reads like schema rather than a value (ADR-0001): an ASCII
 * identifier of at most 64 characters with fewer than four digits (phone
 * numbers, dates), no run of 12 or more hex characters once '-' and '_' are
 * dropped (ObjectIds, UUIDs, LINE user ids, with or without a prefix) and no
 * word that looks random (Firebase uids, nanoids, API ids). A heuristic: it
 * errs towards <key:i>, never towards printing.
 */
function schemaLike(name: string): boolean {
  return (
    SCHEMA_NAME.test(name) &&
    (name.match(/[0-9]/g)?.length ?? 0) < 4 &&
    !HEX_RUN.test(name.replace(/[-_]/g, "")) &&
    !name.split(/[-_$]+/).some(randomWord)
  );
}

/**
 * A word of 8 or more characters looks random when it switches between lower
 * case, upper case and digits often (camelCase switches about twice a word;
 * a random token about every other character), or when under a fifth of its
 * letters are vowels. The word holds only [A-Za-z0-9] (see schemaLike).
 */
function randomWord(word: string): boolean {
  if (word.length < 8) return false;
  const charClass = (i: number): number => {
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

/** The rows of one collection as a tree of path segments. */
interface RowNode {
  decision?: Decision;
  readonly children: Map<string, RowNode>;
}

interface Context {
  readonly bytes: Uint8Array;
  readonly register: DispositionRegister;
  readonly collection: string;
  readonly hmacKey: Uint8Array | undefined;
  /** The current path's names, `*` for an array element. */
  readonly names: string[];
  /** The same path as errors print it. */
  readonly rendered: string[];
  /**
   * Unregistered sensitive paths, rendered, in walk order: the shallowest of
   * each subtree only.
   */
  readonly unregistered: Set<string>;
  /** The ids of the patterns that tagged them. */
  readonly hits: Set<string>;
}

/** A rewritten embedded document: its bytes as consecutive parts. */
interface Rewritten {
  readonly parts: readonly Uint8Array[];
  readonly length: number;
}

const TERMINATOR = Uint8Array.of(0x00);
const NAME_DECODER = new TextDecoder("utf-8", { ignoreBOM: true });

function rowTree(
  register: DispositionRegister,
  collection: string,
): { root: RowNode; hasHmac: boolean } {
  const root: RowNode = { children: new Map() };
  let hasHmac = false;
  for (const row of register.rows) {
    const [rowCollection, ...segments] = row.path.split(".");
    if (rowCollection !== collection) continue;
    let node = root;
    for (const segment of segments) {
      let next = node.children.get(segment);
      if (next === undefined) {
        next = { children: new Map() };
        node.children.set(segment, next);
      }
      node = next;
    }
    node.decision = row.decision;
    if (row.decision === "hmac") hasHmac = true;
  }
  return { root, hasHmac };
}

/**
 * An element name for matching. ASCII names, every name a row or an exemption
 * can spell, are read byte by byte; any other name is decoded as UTF-8 with
 * replacement, so a pattern still sees its ASCII part.
 */
function nameOf(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i += 1) {
    const byte = bytes[i]!;
    if (byte >= 0x80) return NAME_DECODER.decode(bytes.subarray(start, end));
    out += String.fromCharCode(byte);
  }
  return out;
}

function int32Bytes(value: number): Uint8Array {
  return Uint8Array.of(
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  );
}

function renderedPath(context: Context): string {
  return [context.collection, ...context.rendered].join(".");
}

/**
 * The element as a string holding the lowercase hex of HMAC-SHA-256(key,
 * type byte || content), where the content of a string, symbol or code is its
 * UTF-8 bytes without the length prefix and NUL, and of any other type its raw
 * value bytes. A string, not Binary, because every hmac path is declared
 * null|string and lands in a text column, so the D2 transform keeps it typed.
 * Null and undefined are returned unchanged.
 */
function hmacElement(
  context: Context,
  el: BsonElement,
  whole: Uint8Array,
): Uint8Array {
  if (el.type === BSON_TYPE.null || el.type === BSON_TYPE.undefined) {
    return whole;
  }
  const { bytes } = context;
  const textual =
    el.type === BSON_TYPE.string ||
    el.type === BSON_TYPE.symbol ||
    el.type === BSON_TYPE.javascript;
  const content = textual
    ? bytes.subarray(el.valueStart + 4, el.valueEnd - 1)
    : bytes.subarray(el.valueStart, el.valueEnd);
  // applyDisposition checked the key before the walk.
  const digest = createHmac("sha256", context.hmacKey!)
    .update(Uint8Array.of(el.type))
    .update(content)
    .digest();
  // Type byte, name and its NUL, int32 length (with the NUL), hex, NUL. The
  // hex digits are ASCII, so one byte each.
  const hex = new TextEncoder().encode(digest.toString("hex"));
  const header = bytes.subarray(el.nameStart, el.nameEnd + 1);
  const out = new Uint8Array(1 + header.length + 4 + hex.length + 1);
  out[0] = BSON_TYPE.string;
  out.set(header, 1);
  out.set(int32Bytes(hex.length + 1), 1 + header.length);
  out.set(hex, 1 + header.length + 4);
  out[out.length - 1] = 0x00;
  return out;
}

/** The element after its row's decision, or null when it is dropped. */
function applyDecision(
  context: Context,
  el: BsonElement,
  whole: Uint8Array,
  decision: Decision,
): Uint8Array | null {
  switch (decision) {
    case "keep":
    case "keep-restricted":
      return whole;
    case "exclude-from-transform":
      return null;
    case "purge-before-migrate":
      // Present in any form, null included, means the purge has not run.
      throw new DispositionError(
        "purged-path-present",
        context.collection,
        renderedPath(context),
      );
    case "hmac":
      return hmacElement(context, el, whole);
  }
}

/**
 * The document at `start` with every row applied below `node`, or null when
 * nothing in it changed. An element a row names exactly gets that row's
 * decision for its whole subtree; any other element is kept, checked against
 * the sensitive patterns unless an ancestor was already reported
 * (`belowTagged`), and walked into when it is a document or an array, so a
 * row below a reported field still applies. Code-with-scope scopes are not
 * walked.
 */
function rewriteDocument(
  context: Context,
  start: number,
  depth: number,
  node: RowNode | undefined,
  inArray: boolean,
  belowTagged: boolean,
): Rewritten | null {
  const { bytes } = context;
  const parts: Uint8Array[] = [];
  let bodyLength = 0;
  let changed = false;
  const push = (part: Uint8Array): void => {
    parts.push(part);
    bodyLength += part.length;
  };
  const elements = walkDocument(bytes, start, depth);
  for (let ordinal = 0; ordinal < elements.length; ordinal += 1) {
    const el = elements[ordinal]!;
    const name = inArray ? "*" : nameOf(bytes, el.nameStart, el.nameEnd);
    context.names.push(name);
    context.rendered.push(
      inArray || schemaLike(name) ? name : `<key:${ordinal}>`,
    );
    // From the type byte to the end of the value.
    const whole = bytes.subarray(el.nameStart - 1, el.valueEnd);
    const child = node?.children.get(name);
    if (child?.decision !== undefined) {
      const out = applyDecision(context, el, whole, child.decision);
      if (out !== whole) changed = true;
      if (out !== null) push(out);
    } else {
      const ids = belowTagged
        ? []
        : patternIdsFor(context.register, context.collection, context.names);
      if (ids.length > 0) {
        context.unregistered.add(renderedPath(context));
        for (const id of ids) context.hits.add(id);
      }
      const inner =
        el.type === BSON_TYPE.object || el.type === BSON_TYPE.array
          ? rewriteDocument(
              context,
              el.valueStart,
              depth + 1,
              child,
              el.type === BSON_TYPE.array,
              belowTagged || ids.length > 0,
            )
          : null;
      if (inner === null) {
        push(whole);
      } else {
        changed = true;
        push(bytes.subarray(el.nameStart - 1, el.valueStart));
        for (const part of inner.parts) push(part);
      }
    }
    context.names.pop();
    context.rendered.pop();
  }
  if (!changed) return null;
  const length = 4 + bodyLength + 1;
  return { parts: [int32Bytes(length), ...parts, TERMINATOR], length };
}

/**
 * Applies the register to one raw BSON document of `options.collection` and
 * returns new bytes: exclude-from-transform paths removed, hmac paths
 * replaced by their digest, keep and keep-restricted paths copied byte for
 * byte, every enclosing length rewritten, order and duplicate names kept.
 *
 * Throws a BsonWalkError for malformed input, a TypeError for anything but
 * raw bytes or a plain collection name, a DispositionError when a
 * purge-before-migrate path is present or the hmac key is missing or short,
 * and an UnregisteredFieldError when a sensitive pattern tags a field no row
 * covers.
 */
export function applyDisposition(
  rawDoc: Uint8Array,
  register: DispositionRegister,
  options: ApplyDispositionOptions,
): Uint8Array {
  if (!(rawDoc instanceof Uint8Array)) {
    throw new TypeError("applyDisposition: the document must be raw bytes");
  }
  validateDocument(rawDoc);
  const collection: unknown = options?.collection;
  const hmacKey: unknown = options?.hmacKey;
  if (typeof collection !== "string" || !COLLECTION.test(collection)) {
    throw new TypeError(
      "applyDisposition: options.collection is not a collection name",
    );
  }
  if (
    hmacKey !== undefined &&
    (!(hmacKey instanceof Uint8Array) || hmacKey.length < MIN_HMAC_KEY_BYTES)
  ) {
    throw new DispositionError("hmac-key-invalid", collection);
  }
  const { root, hasHmac } = rowTree(register, collection);
  if (hasHmac && hmacKey === undefined) {
    throw new DispositionError("hmac-key-missing", collection);
  }
  const context: Context = {
    bytes: rawDoc,
    register,
    collection,
    hmacKey: hmacKey as Uint8Array | undefined,
    names: [],
    rendered: [],
    unregistered: new Set(),
    hits: new Set(),
  };
  const rewritten = rewriteDocument(context, 0, 0, root, false, false);
  if (context.unregistered.size > 0) {
    throw new UnregisteredFieldError(
      collection,
      [...context.unregistered],
      register.patterns
        .map(({ id }) => id)
        .filter((id) => context.hits.has(id)),
    );
  }
  // A plain copy either way: Buffer's slice would share the input's memory.
  if (rewritten === null) {
    const copy = new Uint8Array(rawDoc.length);
    copy.set(rawDoc);
    return copy;
  }
  const out = new Uint8Array(rewritten.length);
  let offset = 0;
  for (const part of rewritten.parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
