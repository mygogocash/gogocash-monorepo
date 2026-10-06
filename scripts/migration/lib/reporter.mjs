// The value-free reporter (#3029, plan §14.1).
//
// assertValueFree is the gate between the census and every sink. A record
// passes only when each leaf is one of:
//   - a namespace, under the keys `ns`, `db` and `collection`;
//   - a path segment the walker could have produced, inside an array under
//     `path`, `segments` or a key ending in `_path`;
//   - a BSON type name;
//   - an HMAC id, `hmac:<64 lowercase hex>`;
//   - a label from the vocabulary (the base list below plus each scan's
//     static, declared list);
//   - a non-negative safe integer (a count, a size, a length or a depth).
// Every object key must be a vocabulary label or a BSON type name. Booleans,
// null, other numbers and any non-plain object throw. The error carries a
// code and a location built from keys that already passed, never the value.
//
// renderReport runs the same check and renders JSON plus a markdown summary
// built only from the checked record, so neither can hold anything else.

import { ARCHIVE_KEY_SHAPE } from "./archive-age.mjs";
import { CONTENT_SHA256, SERVER_VERSION } from "./archive-identity.mjs";
import { isHmacId } from "./hmac-ids.mjs";
import { CENSUS_SCHEMA } from "./types.mjs";
import {
  BSON_TYPE_NAMES,
  isReportableSegment,
  pointerOf,
} from "./walker.mjs";

/** The vocabulary a census result was checked against (non-enumerable). */
export const VOCABULARY = Symbol.for("gogocash.census.vocabulary");

/** bson-walk's error codes, which the engine counts per namespace. */
const WALK_ERROR_CODES = [
  "truncated",
  "bad-length",
  "missing-terminator",
  "early-terminator",
  "unknown-type",
  "name-not-terminated",
  "bad-string-length",
  "string-not-terminated",
  "bad-boolean",
  "value-overflow",
  "trailing-bytes",
  "depth-exceeded",
];

export const BASE_VOCABULARY = Object.freeze([
  CENSUS_SCHEMA,
  "schema",
  "totals",
  "namespaces",
  "ns",
  "db",
  "collection",
  "documents",
  "bytes",
  "max_document_bytes",
  "walked_documents",
  "skipped_documents",
  "malformed_documents",
  "malformed",
  "blockers",
  "sections",
  "archive",
  "key_shape",
  ARCHIVE_KEY_SHAPE,
  "stamp",
  "year",
  "month",
  "day",
  "hour",
  "minute",
  "second",
  "content_sha256",
  "server_version",
  "oplog",
  "first",
  "last",
  "seconds",
  "increment",
  "paths",
  "path",
  "segments",
  "types",
  "presence",
  "missing",
  "empty_string",
  "empty_array",
  "empty_object",
  "value",
  "ids",
  "counters",
  ...WALK_ERROR_CODES,
]);

const BASE_SET = new Set(BASE_VOCABULARY);
const TYPE_SET = new Set(BSON_TYPE_NAMES);

const DB_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const COLLECTION_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/;

export function isReportableDatabase(name) {
  return typeof name === "string" && DB_NAME.test(name);
}

export function isReportableCollection(name) {
  return typeof name === "string" && COLLECTION_NAME.test(name);
}

/** `<db>.<collection>`, each part a plain name. */
export function isReportableNamespace(ns) {
  if (typeof ns !== "string") return false;
  const dot = ns.indexOf(".");
  return (
    dot > 0 &&
    isReportableDatabase(ns.slice(0, dot)) &&
    isReportableCollection(ns.slice(dot + 1))
  );
}

export class ValueFreeError extends Error {
  constructor(code, at) {
    super(`VALUE_FREE_VIOLATION ${code} at ${at}`);
    this.name = "ValueFreeError";
    this.code = code;
    this.at = at;
  }
}

const isPathKey = (key) =>
  key === "path" || key === "segments" || (key !== null && key.endsWith("_path"));

function checkString(value, at, key, allowed) {
  if (key !== null && isPathKey(key)) {
    if (!isReportableSegment(value)) throw new ValueFreeError("segment", at);
    return;
  }
  if (key === "ns") {
    if (!isReportableNamespace(value)) throw new ValueFreeError("namespace", at);
    return;
  }
  if (key === "db") {
    if (!isReportableDatabase(value)) throw new ValueFreeError("namespace", at);
    return;
  }
  if (key === "collection") {
    if (!isReportableCollection(value)) throw new ValueFreeError("namespace", at);
    return;
  }
  if (key === "content_sha256") {
    if (!CONTENT_SHA256.test(value)) throw new ValueFreeError("string", at);
    return;
  }
  if (key === "server_version") {
    if (!SERVER_VERSION.test(value)) throw new ValueFreeError("string", at);
    return;
  }
  if (TYPE_SET.has(value) || isHmacId(value) || allowed.has(value)) return;
  throw new ValueFreeError("string", at);
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function check(node, at, key, allowed) {
  if (typeof node === "number") {
    if (!Number.isSafeInteger(node) || node < 0) throw new ValueFreeError("number", at);
    return;
  }
  if (typeof node === "string") {
    checkString(node, at, key, allowed);
    return;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) check(node[i], `${at}[${i}]`, key, allowed);
    return;
  }
  if (isPlainObject(node)) {
    for (const name of Object.keys(node)) {
      if (!allowed.has(name) && !TYPE_SET.has(name)) throw new ValueFreeError("key", at);
      check(node[name], `${at}.${name}`, name, allowed);
    }
    return;
  }
  throw new ValueFreeError("leaf", at);
}

/**
 * Throws a ValueFreeError unless every leaf of `record` is value-free (see
 * the header). `vocabulary` replaces the base vocabulary; pass the engine's
 * vocabularyOf(scans) to admit the scans' declared labels.
 */
export function assertValueFree(record, { vocabulary } = {}) {
  check(record, "$", null, vocabulary ?? BASE_SET);
}

// Markdown. Every string here passed assertValueFree, and none of the allowed
// shapes can hold `|` or a backtick, so table cells need no escaping.

const code = (text) => `\`${text}\``;

function isScalar(value) {
  return typeof value === "number" || typeof value === "string";
}

function cell(key, value) {
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return code(value);
  if (Array.isArray(value)) {
    if (isPathKey(key)) return code(pointerOf(value));
    return value.map((item) => cell(null, item)).join(", ");
  }
  if (isPlainObject(value)) {
    return Object.entries(value)
      .map(([name, inner]) => `${name} ${cell(name, inner)}`)
      .join(", ");
  }
  return "";
}

/** True for a value that fits one table cell. */
function isCellValue(key, value) {
  if (isScalar(value)) return true;
  if (Array.isArray(value)) {
    return isPathKey(key ?? "") || value.every((item) => isScalar(item));
  }
  return (
    isPlainObject(value) &&
    Object.entries(value).every(([name, inner]) => isCellValue(name, inner))
  );
}

function table(rows) {
  const columns = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) if (!columns.includes(key)) columns.push(key);
  }
  const lines = [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
  ];
  for (const row of rows) {
    lines.push(`| ${columns.map((key) => (key in row ? cell(key, row[key]) : "")).join(" | ")} |`);
  }
  return lines;
}

function renderNode(node, title, level, lines) {
  const heading = "#".repeat(Math.min(level, 6));
  if (Array.isArray(node)) {
    if (node.length === 0) return;
    if (node.every(isPlainObject)) {
      const flat = node.every((row) =>
        Object.entries(row).every(([key, value]) => isCellValue(key, value)),
      );
      if (flat) {
        lines.push(`${heading} ${title}`, "", ...table(node), "");
        return;
      }
      if (node.every((row) => typeof row.ns === "string" && !("path" in row))) {
        lines.push(`${heading} ${title}`, "");
        for (const row of node) renderNode(row, row.ns, level + 1, lines);
        return;
      }
      node.forEach((row, i) => renderNode(row, `${title} ${i}`, level, lines));
      return;
    }
    lines.push(`${heading} ${title}`, "", node.map((item) => cell(null, item)).join(", "), "");
    return;
  }
  if (!isPlainObject(node)) return;
  const scalars = Object.entries(node).filter(([key, value]) => isCellValue(key, value));
  const nested = Object.entries(node).filter(([key, value]) => !isCellValue(key, value));
  lines.push(`${heading} ${title}`, "");
  if (scalars.length > 0) {
    lines.push("| field | value |", "| --- | --- |");
    for (const [key, value] of scalars) lines.push(`| ${key} | ${cell(key, value)} |`);
    lines.push("");
  }
  for (const [key, value] of nested) renderNode(value, key, level + 1, lines);
}

function renderMarkdown(record) {
  const lines = [
    "# Migration census",
    "",
    "Namespaces, normalised paths, BSON types, counts and per-run HMAC ids only (plan §14.1).",
    "",
  ];
  if (isPlainObject(record)) {
    for (const [key, value] of Object.entries(record)) {
      if (key === "schema") continue;
      renderNode(value, key, 2, lines);
    }
  } else {
    renderNode(record, "record", 2, lines);
  }
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

/**
 * Checks `record` and renders it. The vocabulary defaults to the one the
 * engine attached to its result, then to the base vocabulary.
 */
export function renderReport(record, { vocabulary } = {}) {
  const allowed = vocabulary ?? record?.[VOCABULARY] ?? BASE_SET;
  assertValueFree(record, { vocabulary: allowed });
  return {
    json: `${JSON.stringify(record, null, 2)}\n`,
    markdown: renderMarkdown(record),
  };
}
