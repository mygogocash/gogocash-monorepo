#!/usr/bin/env node
/**
 * mongo-to-pg-copy: batched, idempotent MongoDB -> PostgreSQL copier (#6425).
 *
 * Reads MongoDB collections for the core money and catalog tables and upserts
 * rows into PostgreSQL using `ON CONFLICT (id) DO UPDATE`, expanding
 * `users.mycashback_linked_ids` into `user_mycashback_links` and
 * `usermycashbacks.balance` into `user_mycashback_balances`.
 *
 * Security & operational rules:
 * - URIs come ONLY from env (`COPY_MONGO_URI`/`COPY_MONGO_URI_FILE` and
 *   `COPY_PG_URI`/`COPY_PG_URI_FILE`). CLI URI arguments are refused.
 * - Never prints URIs, credentials, emails, phones, or payout details.
 * - Any non-`--dry-run` run requires `--confirm-target=<pg-host>` matching the
 *   PG URI authority host (fail closed on mismatch).
 * - `--dry-run` opens zero database connections.
 *
 * Usage:
 *   node scripts/migration/mongo-to-pg-copy.mjs --dry-run
 *   node scripts/migration/mongo-to-pg-copy.mjs --confirm-target=<pg-host> \
 *     [--tables=users,conversions,...] [--batch-size=500] \
 *     [--resume-from=<table:id|id>] [--schema=public] [--mongo-db=<db>]
 */
import { createRequire } from "node:module";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

export const DEFAULT_BATCH_SIZE = 500;
export const MAX_BATCH_SIZE = 10_000;
export const DEFAULT_SCHEMA = "public";
const MAX_BIND_PARAMS = 60_000;
const SCHEMA_NAME_RE = /^[a-z_][a-z0-9_]*$/;
const HEX24_RE = /^[0-9a-f]{24}$/;
const DECIMAL_RE =
  /^([+-]?)([0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE]([+-]?[0-9]+))?$/;
const URI_ARG_RE = /(?:mongodb(?:\+srv)?|postgres(?:ql)?):\/\//i;

const CATEGORY_ICON_KEYS = new Set([
  "shopping",
  "travel",
  "food",
  "finance",
  "entertainment",
  "electronics",
  "fashion",
  "beauty",
  "health",
  "home",
  "education",
  "gift",
  "sports",
  "pets",
  "baby",
  "auto",
  "services",
  "default",
]);
const CATEGORY_LIFECYCLE_STATES = new Set(["active", "retired", "purging"]);

export function loadDrivers() {
  const apiReq = createRequire(path.join(REPO_ROOT, "apps/api/package.json"));
  const mongodb = apiReq("mongodb");
  const pg = apiReq("pg");
  return { mongodb, pg };
}

export function coded(codeName, detail = codeName) {
  const error = new Error(detail);
  error.codeName = codeName;
  return error;
}

export function redactId(id) {
  const str = String(id ?? "");
  if (str.length === 0) return "<empty>";
  if (str.length > 8) return `${str.slice(0, 6)}...`;
  if (str.length > 3) return `${str.slice(0, 2)}...`;
  return "***";
}

export function classifyError(error) {
  if (
    error &&
    typeof error.codeName === "string" &&
    /^[A-Za-z][A-Za-z0-9_]*$/.test(error.codeName)
  ) {
    return error.codeName;
  }
  if (
    error &&
    typeof error.code === "string" &&
    /^[A-Za-z0-9]{2,10}$/.test(error.code)
  ) {
    return error.constraint ? `${error.code}:${error.constraint}` : error.code;
  }
  const name = typeof error?.name === "string" ? error.name : "Error";
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(name) ? name : "Error";
}

export function assertSchemaName(schema) {
  if (typeof schema !== "string" || !SCHEMA_NAME_RE.test(schema)) {
    throw coded("BadSchema", "BadSchema");
  }
  return schema;
}

function hasOwn(obj, key) {
  return (
    obj !== null &&
    obj !== undefined &&
    Object.prototype.hasOwnProperty.call(obj, key)
  );
}

function assertNoUriInArgv(argv) {
  for (const raw of argv) {
    const arg = String(raw);
    if (
      URI_ARG_RE.test(arg) ||
      /^--(?:mongo-uri|pg-uri|uri)(?:=|$)/i.test(arg)
    ) {
      throw coded("UriArgument", "UriArgument");
    }
  }
}

export function readEnvUri(
  env,
  valueVar,
  fileVar,
  schemeRe,
  { required = true } = {},
) {
  let uri = "";
  const direct = env[valueVar];
  const filePath = env[fileVar];
  if (typeof direct === "string" && direct.trim()) {
    uri = direct.trim();
  } else if (typeof filePath === "string" && filePath.trim()) {
    try {
      uri = readFileSync(filePath.trim(), "utf8").trim();
    } catch {
      throw coded("UriUnreadable", "UriUnreadable");
    }
  }
  if (!uri) {
    if (required) throw coded("UriMissing", "UriMissing");
    return "";
  }
  if (!schemeRe.test(uri)) {
    throw coded("UriInvalid", "UriInvalid");
  }
  return uri;
}

function splitRawUriHosts(uri, schemeRe) {
  const trimmed = String(uri ?? "").trim();
  const source =
    schemeRe instanceof RegExp ? schemeRe.source : String(schemeRe);
  const match = new RegExp(
    `^(?:${source})([^/?]+)(?:[^?]*)(?:\\?(.*))?$`,
    "i",
  ).exec(trimmed);
  if (!match) return null;
  const authority = match[1];
  const hostPart = authority.slice(authority.lastIndexOf("@") + 1);
  if (!hostPart) return null;
  const rawHosts = hostPart
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return rawHosts.length > 0 ? rawHosts : null;
}

function stripPort(hostToken) {
  if (hostToken.startsWith("[")) {
    const closeIdx = hostToken.indexOf("]");
    return closeIdx === -1 ? hostToken : hostToken.slice(0, closeIdx + 1);
  }
  const colonIdx = hostToken.lastIndexOf(":");
  if (colonIdx !== -1 && /^\d+$/.test(hostToken.slice(colonIdx + 1))) {
    return hostToken.slice(0, colonIdx);
  }
  return hostToken;
}

export function parseUriHosts(uri, schemeRe) {
  const rawHosts = splitRawUriHosts(uri, schemeRe);
  if (!rawHosts) return null;
  return rawHosts.map(stripPort);
}

export function confirmMatchesPgTarget(pgUri, confirm) {
  const value = String(confirm ?? "")
    .trim()
    .toLowerCase();
  if (!value) return false;
  if (value.includes("@") || value.includes("/") || value.includes("?"))
    return false;
  const rawHosts = splitRawUriHosts(pgUri, /^postgres(?:ql)?:\/\//);
  if (!rawHosts) return false;
  const rawTarget = rawHosts.length === 1 ? rawHosts[0] : rawHosts.join(",");
  if (rawTarget === value) return true;
  if (value.includes(":") && !value.startsWith("[")) return false;
  const hosts = rawHosts.map(stripPort);
  const hostTarget = hosts.length === 1 ? hosts[0] : hosts.join(",");
  return hostTarget === value;
}

export function extractMongoDbName(mongoUri) {
  const trimmed = String(mongoUri ?? "").trim();
  const match = /^mongodb(?:\+srv)?:\/\/[^/?]+(?:\/([^?]*))?/i.exec(trimmed);
  if (!match) return "";
  const raw = (match[1] ?? "").replace(/^\/+/, "").trim();
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

export function parseCommonArgs(argv, { allowResume = true } = {}) {
  assertNoUriInArgv(argv);
  let dry = false;
  let confirm;
  let sawConfirm = false;
  let tablesRaw;
  let batchSize = DEFAULT_BATCH_SIZE;
  let resumeFrom;
  let schema = DEFAULT_SCHEMA;
  let mongoDb;

  const takeValue = (arg, index, flag, errCode) => {
    if (arg === flag) {
      const next = argv[index + 1];
      if (next === undefined || String(next).startsWith("--"))
        throw coded(errCode, errCode);
      return { value: String(next), advance: 1 };
    }
    if (arg.startsWith(`${flag}=`)) {
      return { value: arg.slice(flag.length + 1), advance: 0 };
    }
    return null;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === "--dry-run") {
      dry = true;
      continue;
    }
    let parsed = takeValue(arg, i, "--confirm-target", "ConfirmTarget");
    if (parsed) {
      confirm = parsed.value;
      sawConfirm = true;
      i += parsed.advance;
      continue;
    }
    parsed = takeValue(arg, i, "--tables", "BadTables");
    if (parsed) {
      tablesRaw = parsed.value;
      i += parsed.advance;
      continue;
    }
    parsed = takeValue(arg, i, "--batch-size", "BadBatchSize");
    if (parsed) {
      if (!/^[1-9][0-9]*$/.test(parsed.value))
        throw coded("BadBatchSize", "BadBatchSize");
      const n = Number(parsed.value);
      if (!Number.isSafeInteger(n) || n < 1 || n > MAX_BATCH_SIZE) {
        throw coded("BadBatchSize", "BadBatchSize");
      }
      batchSize = n;
      i += parsed.advance;
      continue;
    }
    if (allowResume) {
      parsed = takeValue(arg, i, "--resume-from", "BadResumeFrom");
      if (parsed) {
        resumeFrom = parsed.value;
        i += parsed.advance;
        continue;
      }
    }
    parsed = takeValue(arg, i, "--schema", "BadSchema");
    if (parsed) {
      schema = assertSchemaName(parsed.value);
      i += parsed.advance;
      continue;
    }
    parsed = takeValue(arg, i, "--mongo-db", "MongoDbMissing");
    if (parsed) {
      mongoDb = parsed.value.trim();
      if (!mongoDb) throw coded("MongoDbMissing", "MongoDbMissing");
      i += parsed.advance;
      continue;
    }
    throw coded("UnknownArgument", "UnknownArgument");
  }

  return {
    dry,
    confirm: sawConfirm ? confirm : undefined,
    tablesRaw,
    batchSize,
    resumeFrom,
    schema,
    mongoDb,
  };
}

export function isObjectIdLike(val) {
  return (
    val !== null &&
    typeof val === "object" &&
    (val._bsontype === "ObjectId" || typeof val.toHexString === "function")
  );
}

export function toObjectIdHex(val, fieldPath = "id") {
  let hex;
  if (isObjectIdLike(val)) {
    hex = String(val.toHexString()).toLowerCase();
  } else if (typeof val === "string") {
    hex = val.trim().toLowerCase();
  } else {
    throw coded("InvalidObjectId", `InvalidObjectId:${fieldPath}`);
  }
  if (!HEX24_RE.test(hex)) {
    throw coded("InvalidObjectId", `InvalidObjectId:${fieldPath}`);
  }
  return hex;
}

/**
 * Normalizes a finite decimal string (supporting scientific notation) to plain
 * decimal notation using BigInt/string shifting (zero JS floats).
 * Preserves explicit trailing fractional digits when present (e.g. "10.50").
 */
export function expandDecimalString(raw, fieldPath = "decimal") {
  const s = String(raw).trim();
  if (/^(?:nan|[+-]?inf(?:inity)?)$/i.test(s)) {
    throw coded("NonFiniteDecimal", `NonFiniteDecimal:${fieldPath}`);
  }
  const m = DECIMAL_RE.exec(s);
  if (!m) {
    throw coded("InvalidDecimal", `InvalidDecimal:${fieldPath}`);
  }
  const sign = m[1] === "-" ? "-" : "";
  const mantissa = m[2];
  const exp = m[3] ? Number(m[3]) : 0;
  if (!Number.isSafeInteger(exp) || Math.abs(exp) > 100_000) {
    throw coded("InvalidDecimal", `InvalidDecimal:${fieldPath}`);
  }
  const dotIdx = mantissa.indexOf(".");
  const intPart = dotIdx === -1 ? mantissa : mantissa.slice(0, dotIdx);
  const fracPart = dotIdx === -1 ? "" : mantissa.slice(dotIdx + 1);
  const digits = intPart + fracPart;
  // Position of decimal point from start of `digits`
  const pointPos = intPart.length + exp;

  let outInt;
  let outFrac;
  if (pointPos <= 0) {
    outInt = "0";
    outFrac = "0".repeat(-pointPos) + digits;
  } else if (pointPos >= digits.length) {
    outInt = digits + "0".repeat(pointPos - digits.length);
    outFrac = "";
  } else {
    outInt = digits.slice(0, pointPos);
    outFrac = digits.slice(pointPos);
  }
  outInt = outInt.replace(/^0+(?=[0-9])/, "");
  const allZero =
    /^0+$/.test(outInt) && (outFrac === "" || /^0+$/.test(outFrac));
  const prefix = allZero ? "" : sign;
  return outFrac === ""
    ? `${prefix}${outInt}`
    : `${prefix}${outInt}.${outFrac}`;
}

/**
 * Lossless serialization for PostgreSQL `exact_decimal` (numeric).
 * Rejects NaN, +/-Infinity, booleans, and non-numeric values.
 */
export function serializeExactDecimal(val, fieldPath = "decimal") {
  if (typeof val === "bigint") return val.toString();
  if (val && typeof val === "object") {
    if (val._bsontype === "Decimal128") {
      return expandDecimalString(val.toString(), fieldPath);
    }
    if (val._bsontype === "Long") {
      return val.toString();
    }
    if (val._bsontype === "Int32") {
      return String(val.valueOf());
    }
    if (val._bsontype === "Double") {
      val = val.valueOf();
    } else {
      throw coded("InvalidDecimal", `InvalidDecimal:${fieldPath}`);
    }
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val)) {
      throw coded("NonFiniteDecimal", `NonFiniteDecimal:${fieldPath}`);
    }
    return expandDecimalString(
      Object.is(val, -0) ? "0" : String(val),
      fieldPath,
    );
  }
  if (typeof val === "string") {
    return expandDecimalString(val, fieldPath);
  }
  throw coded("InvalidDecimal", `InvalidDecimal:${fieldPath}`);
}

/**
 * Parses a decimal string into `{ coeff: bigint, scale: number }` with ZERO JS floats.
 */
export function parseExactDecimal(val, fieldPath = "decimal") {
  const plain = serializeExactDecimal(val, fieldPath);
  const neg = plain.startsWith("-");
  const unsigned = neg ? plain.slice(1) : plain;
  const dot = unsigned.indexOf(".");
  const intPart = dot === -1 ? unsigned : unsigned.slice(0, dot);
  const fracPart = dot === -1 ? "" : unsigned.slice(dot + 1);
  const scale = fracPart.length;
  const rawDigits = intPart + fracPart;
  const coeffUnsigned = rawDigits === "" ? 0n : BigInt(rawDigits);
  const coeff = neg && coeffUnsigned !== 0n ? -coeffUnsigned : coeffUnsigned;
  return { coeff, scale };
}

export function addExactDecimals(a, b) {
  if (a.scale === b.scale) {
    return { coeff: a.coeff + b.coeff, scale: a.scale };
  }
  if (a.scale < b.scale) {
    const factor = 10n ** BigInt(b.scale - a.scale);
    return { coeff: a.coeff * factor + b.coeff, scale: b.scale };
  }
  const factor = 10n ** BigInt(a.scale - b.scale);
  return { coeff: a.coeff + b.coeff * factor, scale: a.scale };
}

export function formatScaledDecimal(
  { coeff, scale },
  { trimTrailingZeros = true } = {},
) {
  if (coeff === 0n) return "0";
  const neg = coeff < 0n;
  const absStr = (neg ? -coeff : coeff).toString();
  let intPart;
  let fracPart;
  if (scale === 0) {
    intPart = absStr;
    fracPart = "";
  } else if (absStr.length <= scale) {
    intPart = "0";
    fracPart = "0".repeat(scale - absStr.length) + absStr;
  } else {
    intPart = absStr.slice(0, absStr.length - scale);
    fracPart = absStr.slice(absStr.length - scale);
  }
  if (trimTrailingZeros && fracPart !== "") {
    fracPart = fracPart.replace(/0+$/, "");
  }
  const sign = neg ? "-" : "";
  return fracPart === ""
    ? `${sign}${intPart}`
    : `${sign}${intPart}.${fracPart}`;
}

export function canonicalizeDecimalString(raw, fieldPath = "decimal") {
  return formatScaledDecimal(parseExactDecimal(raw, fieldPath), {
    trimTrailingZeros: true,
  });
}

function toBigIntString(val, fieldPath) {
  if (typeof val === "bigint") return val.toString();
  if (val && typeof val === "object") {
    if (val._bsontype === "Long") return val.toString();
    if (val._bsontype === "Int32") return String(val.valueOf());
    if (val._bsontype === "Double") val = val.valueOf();
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val) || !Number.isInteger(val)) {
      throw coded("InvalidBigint", `InvalidBigint:${fieldPath}`);
    }
    return Object.is(val, -0) ? "0" : String(val);
  }
  if (typeof val === "string" && /^-?(?:0|[1-9][0-9]*)$/.test(val.trim())) {
    const b = BigInt(val.trim());
    if (b < -9223372036854775808n || b > 9223372036854775807n) {
      throw coded("InvalidBigint", `InvalidBigint:${fieldPath}`);
    }
    return b.toString();
  }
  throw coded("InvalidBigint", `InvalidBigint:${fieldPath}`);
}

function toInt32(val, fieldPath) {
  if (val && typeof val === "object") {
    if (val._bsontype === "Int32") val = val.valueOf();
    else if (val._bsontype === "Long") {
      const n = Number(val.toString());
      val = n;
    } else if (val._bsontype === "Double") {
      val = val.valueOf();
    }
  }
  if (typeof val === "number") {
    if (
      !Number.isFinite(val) ||
      !Number.isInteger(val) ||
      val < -2147483648 ||
      val > 2147483647
    ) {
      throw coded("InvalidInteger", `InvalidInteger:${fieldPath}`);
    }
    return Object.is(val, -0) ? 0 : val;
  }
  throw coded("InvalidInteger", `InvalidInteger:${fieldPath}`);
}

function toDoubleValue(val, fieldPath, { allowInfinity = false } = {}) {
  if (val && typeof val === "object") {
    if (val._bsontype === "Double" || val._bsontype === "Int32")
      val = val.valueOf();
    else if (val._bsontype === "Long") val = Number(val.toString());
    else if (val._bsontype === "Decimal128") val = Number(val.toString());
  }
  if (typeof val === "number") {
    if (Number.isNaN(val))
      throw coded("NonFiniteDouble", `NonFiniteDouble:${fieldPath}`);
    if (!allowInfinity && !Number.isFinite(val)) {
      throw coded("NonFiniteDouble", `NonFiniteDouble:${fieldPath}`);
    }
    return Object.is(val, -0) ? 0 : val;
  }
  throw coded("InvalidDouble", `InvalidDouble:${fieldPath}`);
}

function formatUtcIsoForPg(date) {
  const year = date.getUTCFullYear();
  if (year <= 0) {
    const bcYear = String(1 - year).padStart(4, "0");
    const month = String(date.getUTCMonth() + 1).padStart(2, "0");
    const day = String(date.getUTCDate()).padStart(2, "0");
    const hours = String(date.getUTCHours()).padStart(2, "0");
    const minutes = String(date.getUTCMinutes()).padStart(2, "0");
    const seconds = String(date.getUTCSeconds()).padStart(2, "0");
    const millis = String(date.getUTCMilliseconds()).padStart(3, "0");
    return `${bcYear}-${month}-${day}T${hours}:${minutes}:${seconds}.${millis}Z BC`;
  }
  return date.toISOString();
}

export function toUtcIso(val, fieldPath = "timestamp") {
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) {
      throw coded("InvalidTimestamp", `InvalidTimestamp:${fieldPath}`);
    }
    return formatUtcIsoForPg(val);
  }
  if (typeof val === "string") {
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) {
      throw coded("InvalidTimestamp", `InvalidTimestamp:${fieldPath}`);
    }
    return formatUtcIsoForPg(d);
  }
  throw coded("InvalidTimestamp", `InvalidTimestamp:${fieldPath}`);
}

export function convertBsonToJsonValue(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === "boolean" || typeof val === "string") return val;
  if (typeof val === "number") {
    if (!Number.isFinite(val)) {
      throw coded("NonFiniteJsonNumber", "NonFiniteJsonNumber");
    }
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") return val.toString();
  if (val instanceof Date) return toUtcIso(val);
  if (isObjectIdLike(val)) return String(val.toHexString()).toLowerCase();
  if (val._bsontype === "Decimal128" || val._bsontype === "Long")
    return val.toString();
  if (val._bsontype === "Int32" || val._bsontype === "Double")
    return val.valueOf();
  if (val._bsontype === "Binary") {
    return val.buffer
      ? Buffer.from(val.buffer).toString("base64")
      : String(val);
  }
  if (Array.isArray(val)) {
    return val.map((item) => {
      const converted = convertBsonToJsonValue(item);
      return converted === undefined ? null : converted;
    });
  }
  if (typeof val === "object") {
    const out = {};
    for (const k of Object.keys(val)) {
      const converted = convertBsonToJsonValue(val[k]);
      if (converted !== undefined) out[k] = converted;
    }
    return out;
  }
  return String(val);
}

export function canonicalJson(val) {
  if (val === null) return "null";
  if (typeof val === "boolean") return val ? "true" : "false";
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return JSON.stringify(String(val));
    return Object.is(val, -0) ? "0" : JSON.stringify(val);
  }
  if (typeof val === "string") return JSON.stringify(val);
  if (Array.isArray(val)) {
    return `[${val.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  }
  if (typeof val === "object") {
    const keys = Object.keys(val).sort();
    const parts = [];
    for (const k of keys) {
      if (val[k] === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${canonicalJson(val[k])}`);
    }
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(String(val));
}

function toText(val, fieldPath) {
  if (typeof val === "string") return val;
  throw coded("InvalidText", `InvalidText:${fieldPath}`);
}

function toBool(val, fieldPath) {
  if (typeof val === "boolean") return val;
  throw coded("InvalidBoolean", `InvalidBoolean:${fieldPath}`);
}

function toTextArray(val, fieldPath) {
  if (!Array.isArray(val))
    throw coded("InvalidArray", `InvalidArray:${fieldPath}`);
  return val.map((item, idx) => toText(item, `${fieldPath}[${idx}]`));
}

function toObjectIdArray(val, fieldPath) {
  if (!Array.isArray(val))
    throw coded("InvalidArray", `InvalidArray:${fieldPath}`);
  return val.map((item, idx) => toObjectIdHex(item, `${fieldPath}[${idx}]`));
}

function toMixedIdText(val, fieldPath) {
  if (isObjectIdLike(val)) return toObjectIdHex(val, fieldPath);
  return toText(val, fieldPath);
}

function toMixedIdArray(val, fieldPath) {
  if (!Array.isArray(val))
    throw coded("InvalidArray", `InvalidArray:${fieldPath}`);
  return val.map((item, idx) => toMixedIdText(item, `${fieldPath}[${idx}]`));
}

function toBigintArray(val, fieldPath) {
  if (!Array.isArray(val))
    throw coded("InvalidArray", `InvalidArray:${fieldPath}`);
  return val.map((item, idx) => toBigIntString(item, `${fieldPath}[${idx}]`));
}

function toTimestamptzArray(val, fieldPath) {
  if (!Array.isArray(val))
    throw coded("InvalidArray", `InvalidArray:${fieldPath}`);
  return val.map((item, idx) => toUtcIso(item, `${fieldPath}[${idx}]`));
}

function toByteaBuffer(val, fieldPath) {
  if (Buffer.isBuffer(val)) return val;
  if (val instanceof Uint8Array) return Buffer.from(val);
  if (val && typeof val === "object" && val._bsontype === "Binary") {
    if (Buffer.isBuffer(val.buffer)) return val.buffer;
    if (val.buffer instanceof Uint8Array) return Buffer.from(val.buffer);
  }
  throw coded("InvalidBytea", `InvalidBytea:${fieldPath}`);
}

function requireVal(val, fieldPath) {
  if (val === undefined || val === null) {
    throw coded("MissingRequiredField", `MissingRequiredField:${fieldPath}`);
  }
  return val;
}

function opt(val, mapper, fieldPath) {
  if (val === undefined || val === null) return null;
  return mapper(val, fieldPath);
}

export const JSONB_NULL = Symbol("jsonb_null");

/**
 * Column spec helper: `(name, kind, mongoField?, opts?)`
 * Kinds: text, boolean, integer, bigint, exact_decimal, double, timestamptz,
 *        text[], bigint[], timestamptz[], jsonb, json, objectid, objectid[]
 */
function col(name, kind, mongoField = name, opts = {}) {
  return { name, kind, mongoField, ...opts };
}

function readFirstDefined(...vals) {
  for (const val of vals) {
    if (val !== undefined) return val;
  }
  return undefined;
}

function readDocField(doc, spec) {
  if (hasOwn(doc, spec.mongoField) && doc[spec.mongoField] !== undefined) {
    return doc[spec.mongoField];
  }
  if (
    spec.altMongoField &&
    hasOwn(doc, spec.altMongoField) &&
    doc[spec.altMongoField] !== undefined
  ) {
    return doc[spec.altMongoField];
  }
  return undefined;
}

function mapColumnValue(raw, spec, tableName) {
  const fp = `${tableName}.${spec.mongoField}`;
  if (raw === undefined || raw === null) {
    if (hasOwn(spec, "defaultValue")) return spec.defaultValue;
    if (spec.notNull) {
      requireVal(raw, fp);
    }
    return null;
  }
  switch (spec.kind) {
    case "objectid":
      return toObjectIdHex(raw, fp);
    case "objectid[]":
      return toObjectIdArray(raw, fp);
    case "objectid_or_text":
      return toMixedIdText(raw, fp);
    case "objectid_or_text[]":
      return toMixedIdArray(raw, fp);
    case "text":
      return toText(raw, fp);
    case "boolean":
      return toBool(raw, fp);
    case "integer":
      return toInt32(raw, fp);
    case "bigint":
      return toBigIntString(raw, fp);
    case "exact_decimal":
      return serializeExactDecimal(raw, fp);
    case "double":
      return toDoubleValue(raw, fp, {
        allowInfinity: spec.allowInfinity === true,
      });
    case "timestamptz":
      return toUtcIso(raw, fp);
    case "text[]":
      return toTextArray(raw, fp);
    case "bigint[]":
      return toBigintArray(raw, fp);
    case "timestamptz[]":
      return toTimestamptzArray(raw, fp);
    case "jsonb":
    case "json":
      return convertBsonToJsonValue(raw);
    case "bytea":
      return toByteaBuffer(raw, fp);
    default:
      throw coded("InternalColumnKind", `InternalColumnKind:${spec.kind}`);
  }
}

function standardMapper(tableName, cols) {
  return (doc) => {
    const row = {};
    for (const c of cols) {
      if (c.identity) continue;
      row[c.name] = mapColumnValue(readDocField(doc, c), c, tableName);
    }
    return row;
  };
}

function collectExtra(doc, declaredMongoKeys, emptyAsNull = true) {
  const extra = {};
  let count = 0;
  for (const key of Object.keys(doc)) {
    if (declaredMongoKeys.has(key)) continue;
    const val = convertBsonToJsonValue(doc[key]);
    if (val !== undefined) {
      extra[key] = val;
      count += 1;
    }
  }
  if (count === 0) return emptyAsNull ? null : {};
  return extra;
}

function mapIsNullField(doc, mongoField, pgCol, markerCol, mapper, tableName) {
  if (!hasOwn(doc, mongoField) || doc[mongoField] === undefined) {
    return { [pgCol]: null, [markerCol]: null };
  }
  if (doc[mongoField] === null) {
    return { [pgCol]: null, [markerCol]: true };
  }
  return {
    [pgCol]: mapper(doc[mongoField], `${tableName}.${mongoField}`),
    [markerCol]: null,
  };
}

function mapPresenceField(
  doc,
  mongoField,
  pgCol,
  presentCol,
  mapper,
  tableName,
) {
  const present = hasOwn(doc, mongoField) && doc[mongoField] !== undefined;
  if (!present) {
    return { [pgCol]: null, [presentCol]: false };
  }
  if (doc[mongoField] === null) {
    return { [pgCol]: null, [presentCol]: true };
  }
  return {
    [pgCol]: mapper(doc[mongoField], `${tableName}.${mongoField}`),
    [presentCol]: true,
  };
}

function mapNullFieldsArray(doc, candidates) {
  const out = [];
  for (const field of candidates) {
    if (hasOwn(doc, field) && doc[field] === null) {
      out.push(field);
    }
  }
  return out.length > 0 ? out : null;
}

function mapNullableMarketKind(doc) {
  if (!hasOwn(doc, "market") || doc.market === undefined) {
    return { market: null, market_kind: null };
  }
  if (doc.market === null) {
    return { market: null, market_kind: "null" };
  }
  return { market: toText(doc.market, "market"), market_kind: "string" };
}

function mapValuePresenceKindRaw(doc, mongoField, pgCol, mapper, tableName) {
  const kindCol = `${pgCol}_kind`;
  const rawCol = `${pgCol}_raw`;
  if (!hasOwn(doc, mongoField) || doc[mongoField] === undefined) {
    return { [pgCol]: null, [kindCol]: null, [rawCol]: null };
  }
  if (doc[mongoField] === null) {
    return { [pgCol]: null, [kindCol]: "null", [rawCol]: JSONB_NULL };
  }
  return {
    [pgCol]: mapper(doc[mongoField], `${tableName}.${mongoField}`),
    [kindCol]: "value",
    [rawCol]: null,
  };
}

function mapNullableJsonbField(doc, mongoField) {
  if (!hasOwn(doc, mongoField) || doc[mongoField] === undefined) return null;
  if (doc[mongoField] === null) return JSONB_NULL;
  return convertBsonToJsonValue(doc[mongoField]);
}

function mapMixedUserId(val, fp, { allowJson = false } = {}) {
  if (val === undefined) return { value: null, kind: null, raw: null };
  if (val === null) return { value: null, kind: "null", raw: null };
  if (isObjectIdLike(val))
    return { value: toObjectIdHex(val, fp), kind: "objectid", raw: null };
  if (typeof val === "string") return { value: val, kind: "string", raw: null };
  if (allowJson && typeof val === "object") {
    return { value: null, kind: "json", raw: convertBsonToJsonValue(val) };
  }
  throw coded("InvalidMixedId", `InvalidMixedId:${fp}`);
}

// ---------- Column definitions per table (aligned with migrations 0001..0042) ----------

const USERS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("withdraw_lock_seq", "bigint"),
  col("quest_task_award_lock_seq", "bigint"),
  col("session_version", "bigint"),
  col("sessions_revoked_at", "timestamptz"),
  col("address", "text"),
  col("id_crossmint", "text"),
  col("id_firebase", "text"),
  col("email", "text"),
  col("username", "text"),
  col("id_twitter", "text"),
  col("country", "text"),
  col("market", "text"),
  col("locale", "text"),
  col("privilege", "text"),
  col("mobile", "text"),
  col("phone", "text"),
  col("wallet_address", "text"),
  col("verified_phone_e164", "text"),
  col("birthdate", "text"),
  col("gender", "text"),
  col("provider", "text"),
  col("disabled", "boolean"),
  col("id_telegram", "text"),
  col("wallet_frozen", "boolean"),
  col("wallet_frozen_at", "timestamptz"),
  col("wallet_frozen_by", "text"),
  col("referred_by", "text"),
  col("referral_window_days", "integer"),
  col("referral_bonus_eligible", "boolean"),
  col("referral_code", "text"),
  col("credit_score", "exact_decimal"),
  col("credit_tier", "text"),
  col("revenuecat_app_user_id", "text"),
  col("membership_tier", "text"),
  col("id_line", "text"),
  col("id_google", "text"),
  col("id_facebook", "text"),
  col("id_password", "text"),
  col("retired_password_uids", "text[]"),
  col("firebase_phone_uids", "text[]"),
  col("email_verified", "boolean"),
  col("email_linked_at", "timestamptz"),
  col("email_undeliverable_at", "timestamptz"),
  col("email_undeliverable_reason", "text"),
  col("email_undeliverable_fingerprint", "text"),
  col("email_undeliverable_cleared_at", "timestamptz"),
  col("legal_address", "text"),
  col("state", "text"),
  col("city", "text"),
  col("zip", "text"),
  col("email_mcb", "text"),
  col("mycashback_linked_at", "timestamptz"),
  col("mycashback_linked_by", "text"),
  col("mycashback_link_released_at", "timestamptz"),
  col("avatar_url", "text"),
  col("consent", "jsonb"),
  col("age_attested_at", "timestamptz"),
  col("terms_version_accepted", "text"),
  col("terms_content_sha256_accepted", "text"),
  col("terms_accepted_at", "timestamptz"),
  col("deletion_requested_at", "timestamptz"),
  col("deletion_scheduled_for", "timestamptz"),
  col("anonymized_at", "timestamptz"),
  col("merged_into_user_id", "objectid"),
  col("merged_account_ids", "objectid[]"),
  col("deletion_follows_user_id", "objectid"),
  col("firebase_uid_pending_delete", "text"),
  col("firebase_uids_pending_delete", "text[]"),
  col("firebase_phones_pending_lookup", "text[]"),
  col("extra", "jsonb"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("seq", "bigint", "seq", { identity: true }),
  col("version", "integer", "__v"),
  col("stored_null_keys", "text[]"),
  col("disabled_text", "text"),
  col("session_version_text", "text"),
  col("merged_into_user_id_raw", "jsonb"),
  col("email_verified_raw", "jsonb"),
  col("anonymized_at_raw", "jsonb"),
  col("verified_phone_e164_kind", "text"),
  col("verified_phone_e164_raw", "jsonb"),
  col("firebase_uid_pending_delete_kind", "text"),
  col("firebase_uid_pending_delete_raw", "jsonb"),
  col("firebase_uids_pending_delete_kind", "text"),
  col("firebase_uids_pending_delete_raw", "jsonb"),
  col("country_kind", "text"),
  col("country_raw", "jsonb"),
  col("locale_kind", "text"),
  col("locale_raw", "jsonb"),
  col("merged_account_ids_raw", "jsonb"),
  col("referred_by_kind", "text"),
  col("referred_by_raw", "jsonb"),
  col("created_at_kind", "text"),
  col("created_at_raw", "jsonb"),
  col("deletion_scheduled_for_raw", "jsonb"),
  col("mycashback_linked_ids_kind", "text"),
  col("mycashback_linked_ids_raw", "jsonb"),
  col("deletion_scheduled_for_kind", "text"),
  col("deletion_scheduled_for_text", "text"),
  col("disabled_kind", "text"),
  col("username_kind", "text"),
  col("username_raw", "jsonb"),
];

const USERS_EXTRA_EXCLUDED = new Set([
  "seq",
  "version",
  "extra",
  "stored_null_keys",
  "disabled_text",
  "session_version_text",
  "merged_into_user_id_raw",
  "email_verified_raw",
  "anonymized_at_raw",
  "verified_phone_e164_kind",
  "verified_phone_e164_raw",
  "firebase_uid_pending_delete_kind",
  "firebase_uid_pending_delete_raw",
  "firebase_uids_pending_delete_kind",
  "firebase_uids_pending_delete_raw",
  "country_kind",
  "country_raw",
  "locale_kind",
  "locale_raw",
  "merged_account_ids_raw",
  "referred_by_kind",
  "referred_by_raw",
  "created_at_kind",
  "created_at_raw",
  "deletion_scheduled_for_raw",
  "mycashback_linked_ids_kind",
  "mycashback_linked_ids_raw",
  "deletion_scheduled_for_kind",
  "deletion_scheduled_for_text",
  "disabled_kind",
  "username_kind",
  "username_raw",
]);

const USERS_DECLARED = new Set([
  "_id",
  "__v",
  "mycashback_linked_ids",
  ...USERS_COLS.filter((c) => !USERS_EXTRA_EXCLUDED.has(c.name)).map(
    (c) => c.mongoField,
  ),
]);

const USER_MYCASHBACK_LINKS_COLS = [
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("array_index", "integer", "array_index", { notNull: true }),
  col("mycashback_id", "objectid", "mycashback_id", { notNull: true }),
];

const POINTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "text", "user_id", { notNull: true }),
  col("user_id_kind", "text", "user_id_kind", { notNull: true }),
  col("referral_id", "text", "referral_id"),
  col("referral_id_kind", "text", "referral_id_kind"),
  col("point", "double", "point", { notNull: true, allowInfinity: true }),
  col("conversion_id", "double", "conversion_id", { allowInfinity: true }),
  col("type", "text", "type", { notNull: true }),
  col("action", "text", "action", { notNull: true }),
  col("idempotency_key", "text"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("point_kind", "text"),
  col("point_raw", "jsonb"),
  col("type_raw", "jsonb"),
  col("created_at_kind", "text"),
  col("created_at_raw", "jsonb"),
  col("stored_null_keys", "text[]"),
  col("stored_absent_keys", "text[]"),
  col("extra", "jsonb"),
];

const DAILY_CHECKINS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("day_key", "text", "day_key", { notNull: true }),
  col("cycle_id", "text", "cycle_id", { notNull: true }),
  col("cycle_day", "integer", "cycle_day", { notNull: true }),
  col("streak_length", "integer", "streak_length", { notNull: true }),
  col("points", "integer", "points", { notNull: true }),
  col("schedule_version", "text", "schedule_version", { notNull: true }),
  col("point_idempotency_key", "text", "point_idempotency_key", {
    notNull: true,
  }),
  col("next_day_key", "text"),
  col("created_at", "timestamptz", "createdAt"),
];

const CONVERSIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("conversion_id", "bigint", "conversion_id", { notNull: true }),
  col("provider_conversion_id", "text"),
  col("provider_account", "text"),
  col("offer_id", "bigint", "offer_id", { notNull: true }),
  col("catalog_offer_id", "bigint"),
  col("catalog_offer_source", "text"),
  col("catalog_max_cap", "exact_decimal"),
  col("catalog_currency", "text"),
  col("catalog_policy_version", "integer"),
  col("offer_name", "text", "offer_name", { notNull: true }),
  col("market", "text"),
  col("merchant_id", "bigint", "merchant_id", { notNull: true }),
  col("source", "text"),
  col("network_account", "text"),
  col("aff_sub1", "text"),
  col("aff_sub2", "text"),
  col("aff_sub3", "text"),
  col("aff_sub4", "text"),
  col("aff_sub5", "text"),
  col("tap_id", "objectid"),
  col("tap_occurred_at", "timestamptz"),
  col("tap_partner", "text"),
  col("tap_flow", "text"),
  col("tap_client_platform", "text"),
  col("tap_client_version", "text"),
  col("user_id", "objectid"),
  col("merged_from_user_id", "objectid"),
  col("attribution_source", "text"),
  col("activation_event_id", "objectid"),
  col("adv_sub1", "text"),
  col("adv_sub2", "text"),
  col("adv_sub3", "text"),
  col("adv_sub4", "text"),
  col("adv_sub5", "text"),
  col("order_number_keys", "text[]"),
  col("provider_shop_id", "text"),
  col("provider_shop_type", "text"),
  col("provider_same_shop", "boolean"),
  col("conversion_status", "text", "conversion_status", { notNull: true }),
  col("partner_status", "text"),
  col("partner_paid_at", "timestamptz"),
  col("partner_approved_at", "timestamptz"),
  col("partner_reversal_open_at", "timestamptz"),
  col("partner_reversal_count", "integer"),
  col("datetime_conversion", "timestamptz", "datetime_conversion", {
    notNull: true,
  }),
  col("upsize_window_matched", "boolean"),
  col("upsize_max_cap_snapshot", "exact_decimal"),
  col("upsize_snapshot_at", "timestamptz"),
  col("terms_fee_percent", "exact_decimal"),
  col("terms_max_cap", "exact_decimal"),
  col("terms_member_rate", "exact_decimal"),
  col("terms_snapshot_at", "timestamptz"),
  col("locked_cashback", "exact_decimal"),
  col("locked_payout", "exact_decimal"),
  col("locked_at", "timestamptz"),
  col("affiliate_remarks", "text"),
  col("rejection_reason_type", "text"),
  col("currency", "text", "currency", { notNull: true }),
  col("sale_amount", "exact_decimal", "sale_amount", { notNull: true }),
  col("payout", "exact_decimal", "payout", { notNull: true }),
  col("base_payout", "exact_decimal"),
  col("bonus_payout", "exact_decimal"),
  col("original_currency", "text"),
  col("original_sale_amount", "exact_decimal"),
  col("original_payout", "exact_decimal"),
  col("original_base_payout", "exact_decimal"),
  col("original_bonus_payout", "exact_decimal"),
  col("ingest_fx_rate", "exact_decimal"),
  col("ingest_fx_at", "timestamptz"),
  col("ingest_fx_pending", "boolean"),
  col("ingest_fx_source", "text"),
  col("ingest_fx_bot_day", "text"),
  col("ingest_fx_last_good", "boolean"),
  col("raw", "jsonb"),
  col("add_point", "boolean"),
  col("flagged", "boolean"),
  col("flag_reason", "text"),
  col("admin_flag_reason", "text"),
  col("flag_source", "text"),
  col("admin_flag_reason_flagged", "boolean"),
  col("hold_release", "jsonb"),
  col("hold_keep", "jsonb"),
  col("programme_cashback_held_at", "timestamptz"),
  col("cap_currency_held_at", "timestamptz"),
  col("lifecycle_transition_version", "bigint"),
  col("lifecycle_transition_id", "text"),
  col("lifecycle_occurred_at", "timestamptz"),
  col("lifecycle_ordering_key", "text"),
  col("lifecycle_payload_hash", "text"),
  col("quest_synthetic_reward", "boolean"),
  col("reward_idempotency_key", "text"),
  col("reward_idempotency_effect_hash", "text"),
  col("reward_idempotency_actor_id", "text"),
  col("admin_manual_effect_hash", "text"),
  col("quest_payout_key", "text"),
  col("referral_bonus_payout_key", "text"),
  col("referral_bonus_source_conversion_id", "bigint"),
  col("referral_bonus_settled_at", "timestamptz"),
  col("referral_bonus_void_reason", "text"),
  col("referral_bonus_slot_freed_at", "timestamptz"),
  col("referral_bonus_reversal_open_at", "timestamptz"),
  col("referral_bonus_reversal_count", "integer"),
  col("referral_bonus_reversal_final_at", "timestamptz"),
  col("referral_bonus_dispatch_status", "text"),
  col("referral_bonus_dispatch_outcome", "text"),
  col("referral_bonus_dispatch_settled_at", "timestamptz"),
  col("referral_bonus_dispatch_attempts", "integer"),
  col("referral_bonus_dispatch_last_error", "text"),
  col("referral_bonus_dispatch_next_attempt_at", "timestamptz"),
  col("referral_bonus_dispatch_percent", "exact_decimal"),
  col("legacy_point_reconciliation_status", "text"),
  col("legacy_point_reconciliation_version", "integer"),
  col("legacy_point_payout_key", "text"),
  col("legacy_point_amount", "exact_decimal"),
  col("legacy_point_reconciled_at", "timestamptz"),
  col("legacy_point_completed_at", "timestamptz"),
  col("legacy_point_reversal_key", "text"),
  col("legacy_point_reversed_at", "timestamptz"),
  col("legacy_point_balance_only", "boolean"),
  col("purchase_points_held_at", "timestamptz"),
  col("purchase_points_hold_reason", "text"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("seq", "bigint", "seq", { identity: true }),
  col("version", "integer", "__v"),
  col("stored_null_keys", "text[]"),
  col("user_id_kind", "text"),
  col("user_id_raw", "jsonb"),
  col("tap_id_raw", "jsonb"),
  col("offer_id_raw", "jsonb"),
  col("conversion_id_kind", "text"),
  col("conversion_id_raw", "jsonb"),
  col("datetime_conversion_kind", "text"),
  col("datetime_conversion_raw", "jsonb"),
  col("payout_kind", "text"),
  col("payout_raw", "jsonb"),
  col("locked_cashback_kind", "text"),
  col("locked_cashback_raw", "jsonb"),
  col("merchant_id_raw", "jsonb"),
  col("add_point_raw", "jsonb"),
  col("sale_amount_kind", "text"),
  col("sale_amount_raw", "jsonb"),
  col("conversion_status_raw", "jsonb"),
  col("created_at_kind", "text"),
  col("created_at_raw", "jsonb"),
  col("stored_absent_keys", "text[]"),
  col("legacy_point_amount_is_null", "boolean"),
  col("raw_key_order", "jsonb"),
  col("extra", "jsonb"),
  col("activation_event_id_kind", "text"),
  col("activation_event_id_raw", "jsonb"),
  col("id_kind", "text"),
  col("source_kind", "text"),
  col("upsize_window_matched_is_null", "boolean"),
  col("terms_fee_percent_is_null", "boolean"),
  col("flagged_kind", "text"),
  col("flagged_raw", "jsonb"),
  col("flag_source_kind", "text"),
  col("flag_source_raw", "jsonb"),
  col("flag_reason_kind", "text"),
  col("flag_reason_raw", "jsonb"),
  col("referral_bonus_payout_key_kind", "text"),
  col("referral_bonus_payout_key_raw", "jsonb"),
  col("referral_bonus_source_conversion_id_kind", "text"),
  col("referral_bonus_source_conversion_id_raw", "jsonb"),
  col("updated_at_kind", "text"),
  col("updated_at_raw", "jsonb"),
  col("referral_bonus_dispatch_status_kind", "text"),
  col("referral_bonus_dispatch_status_raw", "jsonb"),
];

const WITHDRAWS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("address", "text"),
  col("account_number", "text"),
  col("account_name", "text"),
  col("bank_name", "text"),
  col("amount_total", "exact_decimal", "amount_total", { notNull: true }),
  col("amount_net", "exact_decimal", "amount_net", { notNull: true }),
  col("percent_fee", "exact_decimal", "percent_fee", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("method", "text", "method", { notNull: true }),
  col("tx_hash", "text"),
  col("tx_hash_record", "text"),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("conversion_id", "bigint[]", "conversion_id", { notNull: true }),
  col("currency", "text", "currency", { notNull: true }),
  col("slip_file", "text"),
  col("market", "text"),
  col("mycashback_id", "objectid[]"),
  col("mycashback_voided_at", "timestamptz"),
  col("mycashback_void_reason", "text"),
  col("parent_withdraw_id", "objectid"),
  col("mycashback_companion_amount", "exact_decimal"),
  col("rate", "exact_decimal"),
  col("idempotency_key", "text"),
  col("idempotency_effect_hash", "text"),
  col("chain_record_state", "text"),
  col("chain_record_chain_id", "bigint"),
  col("chain_record_lease_until", "timestamptz"),
  col("chain_record_lease_owner", "text"),
  col("chain_record_confirmed_at", "timestamptz"),
  col("chain_record_broadcast_hash", "text"),
  col("chain_record_broadcast_at", "timestamptz"),
  col("chain_record_attempts", "integer"),
  col("flagged", "boolean"),
  col("flag_reason", "text"),
  col("admin_flag_reason", "text"),
  col("flag_source", "text"),
  col("admin_flag_reason_flagged", "boolean"),
  col("rejection_reason", "text"),
  col("payout_correction_fields", "text[]"),
  col("payout_correction_note", "text"),
  col("payout_correction_requested_at", "timestamptz"),
  col("payout_correction_requested_by", "text"),
  col("payout_correction_expires_at", "timestamptz"),
  col("payout_correction_noticed_at", "timestamptz"),
  col("payout_correction_reminded_at", "timestamptz"),
  col("rejection_code", "text"),
  col("payout_correction_corrected_at", "timestamptz"),
  col("payout_correction_previous_account_number", "text"),
  col("payout_correction_previous_account_name", "text"),
  col("payout_correction_previous_bank_name", "text"),
  col("withdraw_mode", "text"),
  col("chain", "text"),
  col("authorization_expires_at", "timestamptz"),
  col("authorization_state", "text"),
  col("authorization_request_hash", "text"),
  col("authorization_signature", "text"),
  col("authorization_amount_atomic", "text"),
  col("authorization_conversion_hash", "text"),
  col("authorization_chain_id", "bigint"),
  col("authorization_contract", "text"),
  col("authorization_slot_active", "boolean"),
  col("paid_by", "text"),
  col("paid_at", "timestamptz"),
  col("approved_by", "text"),
  col("approved_at", "timestamptz"),
  col("withdraw_fee_base", "exact_decimal"),
  col("withdraw_fee_discount", "exact_decimal"),
  col("withdraw_fee_final", "exact_decimal"),
  col("gogopass_fee_waiver", "exact_decimal"),
  col("gogopass_benefit_period_start", "timestamptz"),
  col("gogopass_benefit_period_end", "timestamptz"),
  col("gogopass_benefit_slot", "integer"),
  col("coupon_id", "objectid"),
  col("coupon_code", "text"),
  col("account_closure_payout", "boolean"),
  col("returned_at", "timestamptz"),
  col("returned_by", "text"),
  col("return_reason", "text"),
  col("return_evidence_file", "text"),
  col("return_fixed_at", "timestamptz"),
  col("sla_paused_at", "timestamptz"),
  col("sla_paused_bank_days", "integer"),
  col("payout_address_differs_from_signin_wallet", "boolean"),
  col("payout_wallet_step_up_method", "text"),
  col("payout_wallet_cooldown_ends_at", "timestamptz"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("user_id_kind", "text"),
  col("user_id_raw", "jsonb"),
  col("parent_withdraw_id_kind", "text"),
  col("parent_withdraw_id_raw", "jsonb"),
  col("status_kind", "text"),
  col("status_raw", "jsonb"),
  col("currency_kind", "text"),
  col("currency_raw", "jsonb"),
  col("amount_total_raw", "jsonb"),
  col("amount_net_kind", "text"),
  col("amount_net_raw", "jsonb"),
  col("percent_fee_raw", "jsonb"),
  col("created_at_kind", "text"),
  col("created_at_raw", "jsonb"),
  col("stored_absent_keys", "text[]"),
  col("stored_null_keys", "text[]"),
  col("extra", "jsonb"),
  col("seq", "bigint", "seq", { identity: true }),
  col("version", "integer", "__v"),
  col("id_kind", "text"),
  col("id_raw", "jsonb"),
  col("market_is_null", "boolean"),
  col("updated_at_kind", "text"),
  col("updated_at_raw", "jsonb"),
  col("flagged_kind", "text"),
  col("flagged_raw", "jsonb"),
  col("flag_source_kind", "text"),
  col("flag_source_raw", "jsonb"),
  col("flag_reason_kind", "text"),
  col("flag_reason_raw", "jsonb"),
];

const WALLET_ADJUSTMENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("type", "text", "type", { notNull: true }),
  col("amount", "exact_decimal", "amount", { notNull: true }),
  col("currency", "text"),
  col("reason", "text", "reason", { notNull: true }),
  col("reward_kind", "text"),
  col("reference", "text"),
  col("compensation_order_partner", "text"),
  col("compensation_order_shop_offer_id", "bigint"),
  col("compensation_order_shop_merchant_id", "bigint"),
  col("compensation_order_shop_name", "text"),
  col("compensation_order_order_number", "text"),
  col("compensation_order_order_number_key", "text"),
  col("not_for_order", "boolean"),
  col("partner_reversal_kind", "text"),
  col("partner_reversal_conversion_object_id", "objectid"),
  col("partner_reversal_conversion_id", "text"),
  col("partner_reversal_source", "text"),
  col("partner_reversal_episode", "integer"),
  col("partner_reversal_partner_status", "text"),
  col("partner_reversal_reason_type", "text"),
  col("partner_reversal_brand", "text"),
  col("partner_reversal_subject", "text"),
  col("partner_reversal_bonus_conversion_object_id", "objectid"),
  col("partner_reversal_final", "boolean"),
  col("admin_id", "text", "admin_id", { notNull: true }),
  col("admin_name", "text", "admin_name", { notNull: true }),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("idempotency_effect_hash", "text", "idempotency_effect_hash", {
    notNull: true,
  }),
  col("scheduled_id", "objectid"),
  col("pay_at", "timestamptz"),
  col("late", "boolean"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("created_at_kind", "text"),
  col("created_at_raw", "jsonb"),
  col("compensation_order_raw", "jsonb"),
  col("extra", "jsonb"),
  col("stored_absent_keys", "text[]"),
  col("stored_null_keys", "text[]"),
  col("partner_reversal_raw", "jsonb"),
];

const PAYOUT_RECORDS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("record_type", "text", "record_type", { notNull: true }),
  col("kind", "text", "kind", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("amount", "exact_decimal", "amount", { notNull: true }),
  col("currency", "text", "currency", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("occurred_at", "timestamptz", "occurred_at", { notNull: true }),
  col("origin_collection", "text", "origin_collection", { notNull: true }),
  col("origin_id", "objectid", "origin_id", { notNull: true }),
  col("origin_key", "text"),
  col("source_conversion_id", "bigint"),
  col("first_synced_at", "timestamptz", "first_synced_at", { notNull: true }),
  col("last_synced_at", "timestamptz", "last_synced_at", { notNull: true }),
];

const WITHDRAW_METHODS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("account_no", "text", "account_no", { notNull: true }),
  col("account_name", "text", "account_name", { notNull: true }),
  col("bank_name", "text", "bank_name", { notNull: true }),
  col("bank_code", "text", "bank_code", { notNull: true }),
  col("is_default", "boolean"),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("needs_update_at", "timestamptz"),
  col("needs_update_reason", "text"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("user_id_kind", "text"),
  col("user_id_raw", "jsonb"),
  col("stored_null_keys", "text[]"),
  col("stored_absent_keys", "text[]"),
  col("extra", "jsonb"),
];

const SCHEDULED_REWARDS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("idempotency_effect_hash", "text", "idempotency_effect_hash", {
    notNull: true,
  }),
  col("reward_kind", "text", "reward_kind", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("reference", "text"),
  col("amount_minor", "exact_decimal", "amount_minor", { notNull: true }),
  col("currency", "text", "currency", { notNull: true }),
  col("pay_at", "timestamptz", "pay_at", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("admin_id", "text", "admin_id", { notNull: true }),
  col("admin_name", "text", "admin_name", { notNull: true }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("lease_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("record_id", "objectid"),
  col("late", "boolean"),
  col("not_given_code", "text"),
  col("settled_at", "timestamptz"),
  col("cancelled_at", "timestamptz"),
  col("cancelled_by", "text"),
  col("cancelled_by_id", "text"),
  col("cancel_reason", "text"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const REWARD_KEY_REFUSALS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("actor_id", "text", "actor_id", { notNull: true }),
  col("actor_label", "text", "actor_label", { notNull: true }),
  col("code", "text", "code", { notNull: true }),
  col("source", "text", "source", { notNull: true }),
  col("created_at", "timestamptz", "createdAt", { notNull: true }),
];

const REWARD_KEY_RELEASES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("refusal_code", "text", "refusal_code", { notNull: true }),
  col("asked_by_id", "text", "asked_by_id", { notNull: true }),
  col("asked_by", "text", "asked_by", { notNull: true }),
  col("released_by_id", "text", "released_by_id", { notNull: true }),
  col("released_by", "text", "released_by", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("released_at", "timestamptz", "released_at", { notNull: true }),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const WITHDRAW_FEE_COUPONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("code", "text", "code", { notNull: true }),
  col("name", "text", "name", { notNull: true }),
  col("description", "text"),
  col("discount_mode", "text", "discount_mode", { notNull: true }),
  col("discount_value", "exact_decimal", "discount_value", { notNull: true }),
  col("currency", "text", "currency", { notNull: true }),
  col("start_at", "timestamptz", "start_at", { notNull: true }),
  col("end_at", "timestamptz", "end_at", { notNull: true }),
  col("disabled", "boolean"),
  col("quantity", "integer"),
  col("quantity_used", "integer", "quantity_used", { notNull: true }),
  col("unlimited_quantity", "boolean"),
  col("usage_per_user", "integer", "usage_per_user", { notNull: true }),
  col("applies_to", "text[]"),
  col("min_withdraw_amount", "exact_decimal"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("seq", "bigint", "seq", { identity: true }),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const WITHDRAW_FEE_COUPON_REDEMPTIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("coupon_id", "objectid", "coupon_id", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("withdraw_id", "objectid", "withdraw_id", { notNull: true }),
  col("code_snapshot", "text", "code_snapshot", { notNull: true }),
  col("base_fee", "exact_decimal", "base_fee", { notNull: true }),
  col("discount_amount", "exact_decimal", "discount_amount", { notNull: true }),
  col("final_fee", "exact_decimal", "final_fee", { notNull: true }),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("seq", "bigint", "seq", { identity: true }),
  col("version", "integer", "__v"),
  col("user_id_kind", "text"),
  col("user_id_raw", "jsonb"),
  col("discount_amount_kind", "text"),
  col("discount_amount_raw", "jsonb"),
  col("stored_absent_keys", "text[]"),
  col("stored_null_keys", "text[]"),
  col("extra", "jsonb"),
];

const GOGOPASS_BENEFIT_REDEMPTIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("membership_id", "objectid", "membership_id", { notNull: true }),
  col("withdraw_id", "objectid", "withdraw_id", { notNull: true }),
  col("benefit_key", "text", "benefit_key", { notNull: true }),
  col("period_start", "timestamptz", "period_start", { notNull: true }),
  col("period_end", "timestamptz", "period_end", { notNull: true }),
  col("slot", "integer", "slot", { notNull: true }),
  col("base_fee", "exact_decimal", "base_fee", { notNull: true }),
  col("discount_amount", "exact_decimal", "discount_amount", { notNull: true }),
  col("final_fee", "exact_decimal", "final_fee", { notNull: true }),
  col("policy_version", "text", "policy_version", { notNull: true }),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const BRANDS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("brand_name", "text"),
  col("brand_slug", "text"),
  col("former_slugs", "text[]"),
  col("default_country", "text"),
  col("is_global", "boolean"),
  col("countries", "text[]"),
  col("logo", "text"),
  col("logo_asset", "jsonb"),
  col("logo_circle", "text"),
  col("logo_circle_asset", "jsonb"),
  col("banner", "text"),
  col("banner_asset", "jsonb"),
  col("description", "text"),
  col("categories", "text[]"),
  col("shop_slug", "text"),
  col("shop_status", "text"),
  col("shop_visible", "boolean"),
  col("fulfillment_owner", "text"),
  col("support_email", "text"),
  col("support_url", "text"),
  col("return_policy", "text"),
  col("shipping_policy", "text"),
  col("disabled", "boolean"),
  col("route_mode", "text"),
  col("main_links", "jsonb"),
  col("program_orders", "jsonb"),
  col("switched_off", "jsonb"),
  col("extra", "jsonb"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("seq", "bigint", "seq", { identity: true }),
  col("logo_raw", "jsonb"),
  col("stored_null_keys", "text[]"),
  col("version", "integer", "__v"),
  col("countries_kind", "text"),
  col("countries_raw", "jsonb"),
  col("logo_asset_raw", "jsonb"),
  col("logo_circle_asset_raw", "jsonb"),
  col("banner_asset_raw", "jsonb"),
  col("brand_name_key", "text"),
];

const BRANDS_EXTRA_EXCLUDED = new Set([
  "seq",
  "extra",
  "version",
  "logo_raw",
  "stored_null_keys",
  "countries_kind",
  "countries_raw",
  "logo_asset_raw",
  "logo_circle_asset_raw",
  "banner_asset_raw",
  "brand_name_key",
]);

const BRANDS_DECLARED = new Set([
  "_id",
  "__v",
  ...BRANDS_COLS.filter((c) => !BRANDS_EXTRA_EXCLUDED.has(c.name)).map(
    (c) => c.mongoField,
  ),
]);

const BRAND_ROUTES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("brand_id", "objectid", "brand_id", { notNull: true }),
  col("integration_id", "objectid", "integration_id", { notNull: true }),
  col("country", "text", "country", { notNull: true }),
  col("priority", "double"),
  col("enabled", "boolean"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const OFFERS_COLS = [
  col("seq", "bigint", "seq", { identity: true }),
  col("id", "objectid", "_id", { notNull: true }),
  col("offer_id", "bigint"),
  col("merchant_id", "bigint"),
  col("offer_name", "text"),
  col("description", "text"),
  col("preview_url", "text"),
  col("merchant_domains", "text[]"),
  col("shop_now_url", "text"),
  col("allows_deep_linking", "boolean"),
  col("is_require_approval", "integer"),
  col("currency", "text"),
  col("cap_currency", "text"),
  col("logo", "text"),
  col("logo_asset", "jsonb"),
  col("lookup_value", "text"),
  col("validation_terms", "exact_decimal"),
  col("payment_terms", "exact_decimal"),
  col("tracking_period_mode", "text"),
  col("tracking_mode", "text"),
  col("confirm_mode", "text"),
  col("tracking_days", "exact_decimal"),
  col("confirm_days", "exact_decimal"),
  col("flow_type", "text"),
  col("tracking_subtitle", "text"),
  col("confirm_subtitle", "text"),
  col("datetime_updated", "timestamptz"),
  col("datetime_created", "timestamptz"),
  col("marketplace_store_offer", "boolean"),
  col("categories", "text"),
  col("categories_normalized", "text"),
  col("countries", "text"),
  col("countries_iso", "jsonb"),
  col("commissions", "jsonb"),
  col("special_commissions", "jsonb"),
  col("tracking_link", "text"),
  col("provider_offer_id", "bigint"),
  col("provider_merchant_id", "bigint"),
  col("manual_policy_reserved_by_offer_id", "bigint"),
  col("commission_tracking", "text"),
  col("tracking_type", "text"),
  col("directory_page", "text"),
  col("logo_desktop", "text"),
  col("logo_mobile", "text"),
  col("offer_name_display", "text"),
  col("brand_color", "text"),
  col("banner", "text"),
  col("banner_asset", "jsonb"),
  col("logo_circle", "text"),
  col("disabled", "boolean"),
  col("disabled_text", "text"),
  col("commission_store", "exact_decimal"),
  col("fee_mode", "text"),
  col("competitor_rates", "jsonb"),
  col("max_cap", "exact_decimal"),
  col("banner_mobile", "text"),
  col("type", "text"),
  col("extra_store", "boolean"),
  col("extra_store_sort", "integer"),
  col("extra_point", "exact_decimal"),
  col("product_type", "jsonb"),
  col("all_product_types", "boolean"),
  col("upsize_start_date", "text"),
  col("upsize_end_date", "text"),
  col("upsize_start_time", "text"),
  col("upsize_end_time", "text"),
  col("upsize_special_commission", "exact_decimal"),
  col("upsize_max_cap", "exact_decimal"),
  col("partner_currency_held", "jsonb"),
  col("upsize_all_product_types", "boolean"),
  col("upsize_product_types", "jsonb"),
  col("source", "text"),
  col("sync_mode", "text"),
  col("provider_external_id", "text"),
  col("partner_display_name", "text"),
  col("partner_description", "text"),
  col("partner_availability", "text"),
  col("partner_last_synced_at", "timestamptz"),
  col("partner_last_sync_state", "text"),
  col("partner_last_sync_error", "text"),
  col("partner_hidden_reason", "text"),
  col("partner_hidden_at", "timestamptz"),
  col("partner_hidden_by_type", "text"),
  col("partner_hidden_by_id", "text"),
  col("partner_hidden_by_label", "text"),
  col("partner_hidden_was_live", "boolean"),
  col("tracking_hop_class", "text"),
  col("tracking_hop_probed_at", "timestamptz"),
  col("tracking_hop_status", "integer"),
  col("tracking_hop_host", "text"),
  col("tracking_hop_error", "text"),
  col("tracking_hop_remap_previous_offer_id", "bigint"),
  col("tracking_hop_remap_next_offer_id", "bigint"),
  col("tracking_relinked_at", "timestamptz"),
  col("tracking_relink_from_offer_id", "bigint"),
  col("tracking_relink_to_offer_id", "bigint"),
  col("tracking_liveness_applied_by_type", "text"),
  col("tracking_liveness_applied_by_id", "text"),
  col("tracking_liveness_applied_by_label", "text"),
  col("tracking_liveness_applied_at", "timestamptz"),
  col("tracking_liveness_unhide_override_reason", "text"),
  col("tracking_liveness_skip_auto_hide", "boolean"),
  col("cashback_allowed", "boolean"),
  col("consecutive_mint_failures", "integer"),
  col("mint_circuit_last_failure_at", "timestamptz"),
  col("mint_circuit_updated_at", "timestamptz"),
  col("affiliate_network_id", "text"),
  col("deeplink_store_id", "text"),
  col("status", "text"),
  col("reviewed_by", "text"),
  col("reviewed_at", "timestamptz"),
  col("rejection_reason", "text"),
  col("ops_alerted_at", "timestamptz"),
  col("brand_id", "objectid"),
  col("is_global", "boolean"),
  col("is_platform", "boolean"),
  col("default_country", "text"),
  col("policy_category_id", "text"),
  col("custom_terms", "text"),
  col("note_to_user", "text"),
  col("app_deeplink", "text"),
  col("offer_display_tags", "jsonb"),
  col("terms", "jsonb"),
  col("extra", "jsonb"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("version", "integer", "__v"),
  col("stored_null_keys", "text[]"),
  col("countries_raw", "jsonb"),
  col("offer_id_raw", "jsonb"),
  col("provider_offer_id_kind", "text"),
  col("provider_offer_id_raw", "jsonb"),
  col("provider_merchant_id_kind", "text"),
  col("provider_merchant_id_raw", "jsonb"),
  col("countries_kind", "text"),
  col("offer_id_kind", "text"),
  col("max_cap_kind", "text"),
  col("max_cap_raw", "jsonb"),
  col("commission_store_kind", "text"),
  col("commission_store_raw", "jsonb"),
  col("upsize_max_cap_kind", "text"),
  col("upsize_max_cap_raw", "jsonb"),
  col("source_kind", "text"),
  col("brand_id_kind", "text"),
  col("brand_id_raw", "jsonb"),
  col("validation_terms_kind", "text"),
  col("validation_terms_raw", "jsonb"),
  col("payment_terms_kind", "text"),
  col("payment_terms_raw", "jsonb"),
  col("upsize_special_commission_kind", "text"),
  col("upsize_special_commission_raw", "jsonb"),
  col("upsize_max_cap_is_null", "boolean"),
];

const OFFERS_EXTRA_EXCLUDED = new Set([
  "seq",
  "extra",
  "disabled_text",
  "version",
  "stored_null_keys",
  "countries_raw",
  "offer_id_raw",
  "provider_offer_id_kind",
  "provider_offer_id_raw",
  "provider_merchant_id_kind",
  "provider_merchant_id_raw",
  "countries_kind",
  "offer_id_kind",
  "max_cap_kind",
  "max_cap_raw",
  "commission_store_kind",
  "commission_store_raw",
  "upsize_max_cap_kind",
  "upsize_max_cap_raw",
  "source_kind",
  "brand_id_kind",
  "brand_id_raw",
  "validation_terms_kind",
  "validation_terms_raw",
  "payment_terms_kind",
  "payment_terms_raw",
  "upsize_special_commission_kind",
  "upsize_special_commission_raw",
  "upsize_max_cap_is_null",
]);

const OFFERS_DECLARED = new Set([
  "_id",
  "__v",
  ...OFFERS_COLS.filter((c) => !OFFERS_EXTRA_EXCLUDED.has(c.name)).map(
    (c) => c.mongoField,
  ),
]);

const CATEGORIES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("name", "text"),
  col("name_normalized", "text"),
  col("name_normalized_kind", "text"),
  col("icon_key", "text"),
  col("icon_key_kind", "text"),
  col("lifecycle_status", "text"),
  col("lifecycle_status_kind", "text"),
  col("revision", "double"),
  col("revision_text", "text"),
  col("revision_kind", "text"),
  col("retired_at", "timestamptz"),
  col("retired_at_kind", "text"),
  col("purge_after", "timestamptz"),
  col("purge_after_text", "text"),
  col("purge_after_kind", "text"),
  col("image", "jsonb"),
  col("banner", "jsonb"),
  col("image_asset", "jsonb"),
  col("banner_asset", "jsonb"),
  col("sort_order", "double"),
  col("sort_order_kind", "text"),
  col("extra", "jsonb"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const CATEGORIES_DECLARED = new Set([
  "_id",
  "__v",
  "name",
  "name_normalized",
  "icon_key",
  "lifecycle_status",
  "revision",
  "retired_at",
  "purge_after",
  "image",
  "banner",
  "image_asset",
  "banner_asset",
  "sort_order",
  "createdAt",
  "updatedAt",
]);

const COUPONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("name", "text"),
  col("description", "text"),
  col("code", "text"),
  col("code_enabled", "boolean"),
  col("offer_id", "objectid"),
  col("offer_id_present", "boolean", "offer_id_present", { notNull: true }),
  col("start_date", "text"),
  col("end_date", "text"),
  col("start_time", "text"),
  col("end_time", "text"),
  col("eligibility", "text"),
  col("min_spend", "text"),
  col("min_spend_currency", "text"),
  col("max_cap", "exact_decimal"),
  col("max_cap_enabled", "boolean"),
  col("max_cap_currency", "text"),
  col("discount", "exact_decimal"),
  col("discount_type", "text"),
  col("discount_currency", "text"),
  col("quantity", "exact_decimal"),
  col("unlimited_amount_enabled", "boolean"),
  col("one_time_use_enabled", "boolean"),
  col("usage_per_user", "exact_decimal"),
  col("quantity_used", "integer"),
  col("disabled", "boolean"),
  col("archived_at", "timestamptz"),
  col("archived_at_present", "boolean", "archived_at_present", {
    notNull: true,
  }),
  col("archived_by_admin_id", "text"),
  col("archived_by_admin_email", "text"),
  col("link", "text"),
  col("terms_and_conditions", "text"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("offer_id_kind", "text"),
  col("offer_id_raw", "jsonb"),
  col("extra", "jsonb"),
  col("version", "integer", "__v"),
  col("seq", "bigint", "seq", { identity: true }),
];

const QUESTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("revision_of", "objectid"),
  col("revision_number", "integer"),
  col("revision_source_campaign_revision", "integer"),
  col("revision_source_config_revision", "integer"),
  col("revision_reason", "text"),
  col("revision_created_by", "text"),
  col("revision_request_key", "text"),
  col("revision_payload_hash", "text"),
  col("publication_status", "text"),
  col("published_at", "timestamptz"),
  col("published_by", "text"),
  col("publish_request_key", "text"),
  col("publish_payload_hash", "text"),
  col("blocked_decisions", "text[]"),
  col("campaign_revision", "integer"),
  col("config_revision", "integer"),
  col("reward_model", "text"),
  col("quest_type", "text"),
  col("description_en", "text"),
  col("description_th", "text"),
  col("hidden_backup_offer_ids", "text[]"),
  col("timezone", "text"),
  col("audience_kind", "text"),
  col("audience_tier_ids", "text[]"),
  col("reward_caps_max_awards_per_user", "integer"),
  col("reward_caps_max_referrals_per_user", "integer"),
  col("task_v2_state_frozen_at", "timestamptz"),
  col("task_v2_state_frozen_revision", "integer"),
  col("task_v2_state_frozen_reason", "text"),
  col("legacy_payout_reconciliation_status", "text"),
  col("legacy_payout_reconciliation_version", "integer"),
  col("legacy_payout_reconciled_at", "timestamptz"),
  col("legacy_payout_config_checksum", "text"),
  col("legacy_payout_resolution_command_key", "text"),
  col("legacy_payout_resolution_plan_checksum", "text"),
  col("legacy_payout_resolution_started_at", "timestamptz"),
  col("legacy_special_point_completed_at", "timestamptz"),
  col("legacy_special_point_completed_at_is_null", "boolean"),
  col("legacy_rank_payout_completed_at", "timestamptz"),
  col("media_command_key", "text"),
  col("media_attempt_token", "text"),
  col("qa_marker", "text"),
  col("name", "text"),
  col("start_date", "timestamptz"),
  col("end_date", "timestamptz"),
  col("status", "text"),
  col("reward_status", "boolean"),
  col("reward_distribution_mode", "text"),
  col("reward_distribution_delay_days", "integer"),
  col("reward_distribution_scheduled_at", "timestamptz"),
  col("facebook_post", "text"),
  col("facebook_page", "text"),
  col("line", "text"),
  col("banner_en", "text"),
  col("banner_th", "text"),
  col("sub_banner_en", "text"),
  col("sub_banner_th", "text"),
  col("sub_banner_right_en", "text"),
  col("sub_banner_right_th", "text"),
  col("card_banner_en", "text"),
  col("card_banner_th", "text"),
  col("banner_assets", "jsonb"),
  col("tasks", "jsonb"),
  col("rewards", "jsonb"),
  col("provisional_scoring_policy", "text"),
  col("provisional_scoring_state", "text"),
  col("provisional_scoring_projection_version", "integer"),
  col("provisional_scoring_window_start_at", "timestamptz"),
  col("provisional_scoring_window_end_exclusive_at", "timestamptz"),
  col("provisional_scoring_window_end_exclusive_at_is_null", "boolean"),
  col("provisional_scoring_arrival_grace_end_at", "timestamptz"),
  col("provisional_scoring_frozen_at", "timestamptz"),
  col("provisional_scoring_frozen_at_is_null", "boolean"),
  col("provisional_scoring_economics_epoch", "integer"),
  col("title", "text"),
  col("extra", "jsonb"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("start_date_kind", "text"),
  col("start_date_raw", "jsonb"),
  col("end_date_kind", "text"),
  col("end_date_raw", "jsonb"),
  col("reward_caps_max_referrals_per_user_kind", "text"),
  col("reward_caps_max_referrals_per_user_raw", "jsonb"),
];

const QUESTS_EXTRA_EXCLUDED = new Set([
  "extra",
  "start_date_kind",
  "start_date_raw",
  "end_date_kind",
  "end_date_raw",
  "reward_caps_max_referrals_per_user_kind",
  "reward_caps_max_referrals_per_user_raw",
]);

const QUESTS_DECLARED = new Set([
  "_id",
  "__v",
  "title",
  "audience",
  "reward_caps",
  "provisional_scoring",
  ...QUESTS_COLS.filter((c) => !QUESTS_EXTRA_EXCLUDED.has(c.name))
    .map((c) => c.mongoField)
    .filter(
      (k) =>
        !k.startsWith("audience_") &&
        !k.startsWith("reward_caps_") &&
        !k.startsWith("provisional_scoring_") &&
        k !== "legacy_special_point_completed_at_is_null",
    ),
]);

const MEMBERSHIPS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid"),
  col("tier_id", "objectid"),
  col("tier_assignment_started_at", "timestamptz"),
  col("status", "text"),
  col("start_date", "timestamptz"),
  col("end_date", "timestamptz"),
  col("end_date_text", "text"),
  col("cancelled_at", "timestamptz"),
  col("cancelled_at_text", "text"),
  col("cancellation_reason", "text"),
  col("source", "text"),
  col("provider_app_user_id", "text"),
  col("provider_entitlement_id", "text"),
  col("provider_product_id", "text"),
  col("provider_store", "text"),
  col("provider_management_url", "text"),
  col("provider_environment", "text"),
  col("provider_status", "text"),
  col("will_renew", "boolean"),
  col("original_purchase_at", "timestamptz"),
  col("last_verified_at", "timestamptz"),
  col("provider_observed_at", "timestamptz"),
  col("benefits_terminated_at", "timestamptz"),
  col("provider_entitlement_periods", "jsonb"),
  col("provider_snapshot_sha256", "text"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("stored_null_keys", "text[]"),
  col("extra", "jsonb"),
];

const MEMBERSHIP_STORED_NULL_CANDIDATES = [
  "end_date",
  "original_purchase_at",
  "provider_store",
  "will_renew",
];

const MEMBERSHIPS_DECLARED = new Set([
  "_id",
  "__v",
  ...MEMBERSHIPS_COLS.map((c) => c.mongoField).filter(
    (k) =>
      k !== "stored_null_keys" &&
      k !== "extra" &&
      k !== "end_date_text" &&
      k !== "cancelled_at_text",
  ),
]);

const MEMBERSHIP_TIERS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("name", "text"),
  col("price", "exact_decimal"),
  col("currency", "text"),
  col("benefits", "text[]"),
  col("cashback_bonus_percent", "exact_decimal"),
  col("is_active", "boolean"),
  col("sort_order", "double"),
  col("assignment_fence", "integer"),
  col("extra", "jsonb"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const MEMBERSHIP_TIERS_DECLARED = new Set([
  "_id",
  "__v",
  ...MEMBERSHIP_TIERS_COLS.map((c) => c.mongoField).filter(
    (k) => k !== "extra",
  ),
]);

const USER_MYCASHBACKS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("buyer_id", "text", "buyerId"),
  col("buyer_token", "text", "buyerToken"),
  col("phone_number", "text", "phoneNumber"),
  col("email", "text", "email"),
  col("publisher_id", "objectid", "publisherId"),
  col("balance_stored", "boolean", "balance_stored", { notNull: true }),
  col("binded", "boolean", "binded"),
  col("first_name", "text", "firstName"),
  col("last_name", "text", "lastName"),
  col("facebook_identity", "text", "facebookIdentity"),
  col("instagram_identity", "text", "instagramIdentity"),
  col("twitter_identity", "text", "twitterIdentity"),
  col("line_identity", "text", "lineIdentity"),
  col("metadata_current_language", "text"),
  col("metadata_first_time_bonus_amount", "exact_decimal"),
  col("metadata_got_first_time_bonus", "boolean"),
  col("metadata_joined_stair_sequence_bonus", "boolean"),
  col("metadata_joined_stair_sequence_bonus_at", "timestamptz"),
  col("metadata_joined_vip_bonus", "boolean"),
  col("metadata_joined_vip_bonus_at", "timestamptz"),
  col("rating", "exact_decimal", "rating"),
  col("address", "text", "address"),
  col("city", "text", "city"),
  col("zip_code", "text", "zipCode"),
  col("banned", "boolean", "banned"),
  col("banned_stored", "boolean", "banned_stored", { notNull: true }),
  col("banned_note", "text", "bannedNote"),
  col("note", "text", "note"),
  col("gender", "text", "gender"),
  col("credit_score_type", "exact_decimal", "creditScoreType"),
  col("is_re_seller", "boolean", "isReSeller"),
  col("date_of_birth", "timestamptz", "dateOfBirth"),
  col("email_verified", "boolean", "emailVerified"),
  col("phone_number_verified", "boolean", "phoneNumberVerified"),
  col("flags_has_request_tngd_token", "boolean"),
  col("flags_is_redirected_from_browser", "boolean"),
  col("picture_profile", "text", "pictureProfile"),
  col("withdrawal_password", "text", "withdrawalPassword"),
  col("extra", "jsonb"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("created_at_kind", "text"),
  col("created_at_raw", "jsonb"),
  col("stored_absent_keys", "text[]"),
];

const USER_MYCASHBACKS_DECLARED = new Set([
  "_id",
  "__v",
  "balance",
  "metadata",
  "flags",
  ...USER_MYCASHBACKS_COLS.filter(
    (c) =>
      c.name !== "created_at_kind" &&
      c.name !== "created_at_raw" &&
      c.name !== "stored_absent_keys",
  )
    .map((c) => c.mongoField)
    .filter(
      (k) =>
        k !== "extra" &&
        k !== "balance_stored" &&
        k !== "banned_stored" &&
        !k.startsWith("metadata_") &&
        !k.startsWith("flags_"),
    ),
]);

const USER_MYCASHBACK_BALANCES_COLS = [
  col("user_mycashback_id", "objectid", "user_mycashback_id", {
    notNull: true,
  }),
  col("balance_stored", "boolean", "balance_stored", { notNull: true }),
  col("array_index", "integer", "array_index", { notNull: true }),
  col("entry_id", "objectid", "_id"),
  col("amount", "exact_decimal", "amount"),
  col("currency", "text", "currency"),
  col("last_updated", "timestamptz", "lastUpdated"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const GOGOPASS_BILLING_EVENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("provider", "text"),
  col("verification", "text"),
  col("event_id", "text", "event_id", { notNull: true }),
  col("provider_event_type", "text"),
  col("event_type", "text"),
  col("store", "text"),
  col("store_transaction_id", "text"),
  col("original_transaction_id", "text"),
  col("product_id", "text"),
  col("new_product_id", "text"),
  col("period_type", "text"),
  col("environment", "text"),
  col("price_minor", "exact_decimal"),
  col("currency", "text"),
  col("reason", "text"),
  col("is_family_share", "boolean"),
  col("purchased_at", "timestamptz"),
  col("expires_at", "timestamptz"),
  col("observed_at", "timestamptz"),
  col("received_at", "timestamptz"),
  col("app_user_id", "text"),
  col("user_id", "objectid"),
  col("created_at", "timestamptz", "createdAt"),
  col("version", "integer", "__v"),
  col("user_id_is_null", "boolean"),
  col("price_minor_is_null", "boolean"),
  col("environment_is_null", "boolean"),
  col("purchased_at_is_null", "boolean"),
];

const GOGOPASS_ENROLLMENT_PERMITS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("slot", "exact_decimal"),
  col("status", "text"),
  col("user_id", "text"),
  col("user_id_kind", "text"),
  col("app_user_id", "text"),
  col("app_user_id_number", "exact_decimal"),
  col("reserved_until", "timestamptz"),
  col("reservation_attempt_id", "text"),
  col("activated_at", "timestamptz"),
  col("purchase_started_at", "timestamptz"),
  col("provider_inactive_observations", "exact_decimal"),
  col("last_provider_inactive_at", "timestamptz"),
  col("last_provider_inactive_at_is_null", "boolean"),
  col("last_provider_status", "text"),
  col("reconciliation_history", "jsonb"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("version", "integer", "__v"),
  col("extra_fields", "jsonb"),
];

const PERMITS_DECLARED = new Set([
  "_id",
  "__v",
  "slot",
  "status",
  "user_id",
  "app_user_id",
  "reserved_until",
  "reservation_attempt_id",
  "activated_at",
  "purchase_started_at",
  "provider_inactive_observations",
  "last_provider_inactive_at",
  "last_provider_status",
  "reconciliation_history",
  "createdAt",
  "updatedAt",
]);

const FEE_RATES_COLS = [
  col("row_id", "bigint", "row_id", { identity: true }),
  col("id", "objectid", "_id", { notNull: true }),
  col("system", "exact_decimal"),
  col("system_stored", "boolean"),
  col("system_kind", "text"),
  col("system_raw", "text"),
  col("store", "exact_decimal"),
  col("store_kind", "text"),
  col("store_raw", "text"),
  col("minimum_withdraw", "exact_decimal"),
  col("minimum_withdraw_kind", "text"),
  col("minimum_withdraw_raw", "text"),
  col("minimum_withdraw_thb", "exact_decimal"),
  col("minimum_withdraw_thb_kind", "text"),
  col("minimum_withdraw_thb_raw", "text"),
  col("minimum_withdraw_usd", "exact_decimal"),
  col("minimum_withdraw_usd_kind", "text"),
  col("minimum_withdraw_usd_raw", "text"),
  col("fee_withdraw_thb", "exact_decimal"),
  col("fee_withdraw_thb_kind", "text"),
  col("fee_withdraw_thb_raw", "text"),
  col("fee_withdraw_usd", "exact_decimal"),
  col("fee_withdraw_usd_kind", "text"),
  col("fee_withdraw_usd_raw", "text"),
  col("max_cap", "exact_decimal"),
  col("max_cap_stored", "boolean"),
  col("max_cap_kind", "text"),
  col("max_cap_raw", "text"),
  col("withdraw_regions", "jsonb"),
  col("global_max_cap_mode", "text"),
  col("global_max_cap_percent", "exact_decimal"),
  col("global_max_cap_percent_kind", "text"),
  col("global_max_cap_percent_raw", "text"),
  col("global_max_cap_amount", "exact_decimal"),
  col("global_max_cap_amount_kind", "text"),
  col("global_max_cap_amount_raw", "text"),
  col("global_max_cap_currency", "text"),
  col("global_withdraw_fee", "exact_decimal"),
  col("global_withdraw_fee_kind", "text"),
  col("global_withdraw_fee_raw", "text"),
  col("global_minimum_withdraw", "exact_decimal"),
  col("global_minimum_withdraw_kind", "text"),
  col("global_minimum_withdraw_raw", "text"),
  col("global_withdraw_currency", "text"),
  col("withdraw_processing_days_min", "integer"),
  col("withdraw_processing_days_max", "integer"),
  col("referral_bonus_percent", "exact_decimal"),
  col("referral_bonus_percent_stored", "boolean"),
  col("referral_bonus_percent_kind", "text"),
  col("referral_bonus_percent_raw", "text"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("extra", "jsonb", "extra", { notNull: true }),
];

const FEE_RATE_AMOUNT_FIELDS = [
  { name: "system", hasStored: true },
  { name: "store", hasStored: false },
  { name: "minimum_withdraw", hasStored: false },
  { name: "minimum_withdraw_thb", hasStored: false },
  { name: "minimum_withdraw_usd", hasStored: false },
  { name: "fee_withdraw_thb", hasStored: false },
  { name: "fee_withdraw_usd", hasStored: false },
  { name: "max_cap", hasStored: true },
  { name: "global_max_cap_percent", hasStored: false },
  { name: "global_max_cap_amount", hasStored: false },
  { name: "global_withdraw_fee", hasStored: false },
  { name: "global_minimum_withdraw", hasStored: false },
  { name: "referral_bonus_percent", hasStored: true },
];

const FEE_RATES_DECLARED = new Set([
  "_id",
  "__v",
  ...FEE_RATE_AMOUNT_FIELDS.map((f) => f.name),
  "withdraw_regions",
  "global_max_cap_mode",
  "global_max_cap_currency",
  "global_withdraw_currency",
  "withdraw_processing_days_min",
  "withdraw_processing_days_max",
  "createdAt",
  "updatedAt",
]);

const BRAND_TERMS_VERSIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("scope", "text"),
  col("effective_from", "timestamptz"),
  col("effective_from_kind", "text"),
  col("effective_from_raw", "jsonb"),
  col("before", "jsonb"),
  col("after", "jsonb"),
  col("actor_id", "text"),
  col("actor_id_is_null", "boolean"),
  col("actor_label", "jsonb"),
  col("actor_role", "jsonb"),
  col("fee_rate_id", "objectid"),
  col("offer_ref", "objectid"),
  col("offer_source", "text"),
  col("offer_id", "exact_decimal"),
  col("offer_id_kind", "text"),
  col("offer_id_text", "text"),
  col("recorded_at", "timestamptz"),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const BRAND_TERMS_DECLARED = new Set([
  "_id",
  "__v",
  "scope",
  "effective_from",
  "before",
  "after",
  "actor_id",
  "actor_label",
  "actor_role",
  "fee_rate_id",
  "offer_ref",
  "offer_source",
  "offer_id",
  "recorded_at",
]);

const FLASH_SALE_CAMPAIGNS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("seq", "bigint", "seq", { identity: true }),
  col("market", "text"),
  col("title", "text", "title", { notNull: true }),
  col("subtitle", "text"),
  col("starts_at", "timestamptz"),
  col("ends_at", "timestamptz", "ends_at", { notNull: true }),
  col("enabled", "boolean", "enabled", { notNull: true }),
  col("items", "jsonb"),
  col("appearance", "jsonb"),
  col("created_by", "text", "created_by", { notNull: true }),
  col("updated_by", "text", "updated_by", { notNull: true }),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("version", "integer", "__v"),
];

const INVOLVE_SHOPS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("source", "text"),
  col("shop_id", "text"),
  col("shop_id_kind", "text"),
  col("marketplace", "text"),
  col("shop_name", "text"),
  col("shop_type", "text"),
  col("shop_link", "text"),
  col("shop_image", "text"),
  col("shop_banner", "text[]"),
  col("parent_offer_name", "text"),
  col("offer_id", "objectid"),
  col("offer_id_kind", "text"),
  col("country", "text"),
  col("cashback_rate", "exact_decimal"),
  col("cashback_rate_text", "text"),
  col("cashback_rate_kind", "text"),
  col("commission_rate_raw", "text"),
  col("period_start", "timestamptz"),
  col("period_end", "timestamptz"),
  col("period_end_kind", "text"),
  col("tracking_link", "text"),
  col("category_key", "text"),
  col("category_key_kind", "text"),
  col("source_hash", "text"),
  col("synced_at", "timestamptz"),
  col("synced_at_kind", "text"),
  col("active", "boolean"),
  col("active_text", "text"),
  col("active_kind", "text"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const INVOLVE_CAMPAIGNS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("source", "text"),
  col("campaign_banner_id", "bigint"),
  col("offer_id_numeric", "bigint"),
  col("merchant_id", "bigint"),
  col("offer_name", "text"),
  col("campaign_name", "text"),
  col("description", "text"),
  col("voucher_code", "text"),
  col("date_start", "timestamptz"),
  col("date_start_kind", "text"),
  col("date_end", "timestamptz"),
  col("date_end_kind", "text"),
  col("banner_image_url", "text"),
  col("tracking_link", "text"),
  col("category_key", "text"),
  col("category_key_kind", "text"),
  col("with_banner", "boolean"),
  col("offer_id", "objectid"),
  col("offer_id_kind", "text"),
  col("country", "text"),
  col("source_hash", "text"),
  col("synced_at", "timestamptz"),
  col("active", "boolean"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const DEEPLINKS_COLS = [
  col("seq", "bigint", "seq", { identity: true }),
  col("id", "objectid", "_id", { notNull: true }),
  col("offer_id", "bigint"),
  col("offer_id_text", "text"),
  col("offer_id_kind", "text"),
  col("merchant_id", "bigint"),
  col("user_id", "objectid"),
  col("user_id_kind", "text"),
  col("deeplink", "text"),
  col("click_date", "timestamptz[]"),
  col("click_date_kind", "text"),
  col("click_date_scalar", "text"),
  col("source", "text"),
  col("source_kind", "text"),
  col("source_number", "double", "source_number", { allowInfinity: true }),
  col("destination_url", "text"),
  col("destination_url_kind", "text"),
  col("destination_hash", "text"),
  col("destination_hash_kind", "text"),
  col("destination_hash_number", "double", "destination_hash_number", {
    allowInfinity: true,
  }),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("share", "jsonb"),
  col("extra", "jsonb"),
  col("version", "integer", "__v"),
];

const MISSION_ORDERS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "text"),
  col("user_id_kind", "text"),
  col("user_id_raw", "jsonb"),
  col("offer_id", "text"),
  col("offer_id_kind", "text"),
  col("offer_id_raw", "jsonb"),
  col("customer_snapshot", "jsonb"),
  col("offer_snapshot", "jsonb"),
  col("order_id", "text"),
  col("purchase_date", "timestamptz"),
  col("purchase_date_kind", "text"),
  col("purchase_date_raw", "jsonb"),
  col("order_amount", "text"),
  col("currency", "text"),
  col("remarks", "text"),
  col("evidence_refs", "text[]"),
  col("evidence_refs_kind", "text"),
  col("evidence_refs_raw", "jsonb"),
  col("notes", "jsonb"),
  col("assigned_to", "text"),
  col("resolution_note", "text"),
  col("rejection_reason", "text"),
  col("rejection_reason_type", "text"),
  col("resolved_at", "timestamptz"),
  col("schema_version", "integer"),
  col("legacy_collection", "text"),
  col("legacy_id", "text"),
  col("dedupe_key", "text"),
  col("migration_checksum", "text"),
  col("source_updated_at", "timestamptz"),
  col("migrated_at", "timestamptz"),
  col("seed_marker", "text"),
  col("seed_record_key", "text"),
  col("attachments", "text[]"),
  col("order_id_legacy", "text"),
  col("purchase_date_legacy", "text"),
  col("note", "text"),
  col("tap_id", "text"),
  col("tap_id_kind", "text"),
  col("tap_id_raw", "jsonb"),
  col("tap_occurred_at", "timestamptz"),
  col("tap_partner", "text"),
  col("tap_flow", "text"),
  col("tap_client_platform", "text"),
  col("tap_client_version", "text"),
  col("status", "text"),
  col("amount", "text"),
  col("partner_submitted_at", "timestamptz"),
  col("partner_submitted_at_kind", "text"),
  col("partner_submitted_at_raw", "jsonb"),
  col("partner_submitted_by", "text"),
  col("partner_submitted_by_name", "text"),
  col("partner_submitted_to", "text"),
  col("partner_record_conversion_ids", "text[]"),
  col("partner_record_conversion_ids_kind", "text"),
  col("partner_record_conversion_ids_raw", "jsonb"),
  col("partner_record_status", "text"),
  col("partner_record_linked_at", "timestamptz"),
  col("resolved_by", "text"),
  col("created_at", "timestamptz", "createdAt"),
  col("created_at_kind", "text"),
  col("created_at_raw", "jsonb"),
  col("updated_at", "timestamptz", "updatedAt"),
  col("offer_name", "text"),
  col("extra", "jsonb"),
];

const SPONSOR_ACCOUNTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("legal_name", "text"),
  col("legal_name_th", "text"),
  col("tax_id", "text"),
  col("billing_email", "text"),
  col("billing_phone", "text"),
  col("partner_type", "text"),
  col("status", "text"),
  col("merchant_catalog_id", "text"),
  col("saas_app_id", "text"),
  col("dpa_accepted_at", "timestamptz"),
  col("version", "integer", "__v"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const SPONSOR_CAMPAIGNS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("account_id", "objectid"),
  col("quest_id", "text"),
  col("month", "text"),
  col("sku", "text"),
  col("slot_fee_satang", "exact_decimal"),
  col("cpa_type", "text"),
  col("cpa_value_satang", "exact_decimal"),
  col("cpa_percent_bps", "exact_decimal"),
  col("paid_converted_kicker_satang", "exact_decimal"),
  col("attr_window_days", "exact_decimal"),
  col("multiplier_cap", "exact_decimal"),
  col("activated_definition", "text"),
  col("margin_worksheet_url", "text"),
  col("status", "text"),
  col("slot_exception_unpaid_live", "boolean"),
  col("source", "text"),
  col("offer_id", "exact_decimal"),
  col("merchant_id", "exact_decimal"),
  col("deeplink", "text"),
  col("version", "integer", "__v"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const SPONSOR_INVOICES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("campaign_id", "objectid"),
  col("kind", "text"),
  col("amount_satang", "exact_decimal"),
  col("vat_satang", "exact_decimal"),
  col("currency", "text"),
  col("status", "text"),
  col("promptpay_ref", "text"),
  col("prepared_by", "text"),
  col("signed_off_by", "text"),
  col("signed_off_at", "timestamptz"),
  col("entity_legal_name", "text"),
  col("entity_reg", "text"),
  col("csv_brand_path", "text"),
  col("csv_internal_path", "text"),
  col("due_at", "timestamptz"),
  col("version", "integer", "__v"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const SPONSOR_LINKS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("mission_id", "objectid"),
  col("code", "text"),
  col("destination_kind", "text"),
  col("affiliate_network", "text"),
  col("subid_map_json", "jsonb"),
  col("is_active", "boolean"),
  col("row_id", "bigint", "row_id", { identity: true }),
  col("version", "integer", "__v"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const SPONSORED_MISSIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("campaign_id", "objectid"),
  col("merchant_id", "text"),
  col("saas_app_id", "text"),
  col("title_th", "text"),
  col("title_en", "text"),
  col("description_th", "text"),
  col("cta_label_th", "text"),
  col("creative_url", "text"),
  col("destination_url", "text"),
  col("multiplier", "exact_decimal"),
  col("sponsored_badge_required", "boolean"),
  col("placement", "text"),
  col("status", "text"),
  col("version", "integer", "__v"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const ATTRIBUTION_EVENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("link_id", "objectid"),
  col("type", "text"),
  col("quest_id", "text"),
  col("mission_id", "objectid"),
  col("sponsor_campaign_id", "objectid"),
  col("click_id", "text"),
  col("conversion_id", "text"),
  col("gmv_satang", "exact_decimal"),
  col("gmv_satang_text", "text"),
  col("gmv_satang_kind", "text"),
  col("idempotency_key", "text"),
  col("user_id_internal", "text"),
  col("user_ref", "text"),
  col("signature_valid", "boolean"),
  col("billable", "boolean"),
  col("billable_reason", "text"),
  col("occurred_at", "timestamptz"),
  col("received_at", "timestamptz"),
  col("meta_json", "jsonb"),
  col("sandbox", "boolean"),
  col("row_id", "bigint", "row_id", { identity: true }),
  col("version", "integer", "__v"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

// ---------- Custom document mappers for tables with flattening/markers ----------

function mapUsersDoc(doc) {
  const row = standardMapper("users", USERS_COLS)(doc);
  row.extra = collectExtra(doc, USERS_DECLARED, true);
  const childRows = [];
  if (
    hasOwn(doc, "mycashback_linked_ids") &&
    doc.mycashback_linked_ids !== undefined &&
    doc.mycashback_linked_ids !== null
  ) {
    const ids = toObjectIdArray(
      doc.mycashback_linked_ids,
      "users.mycashback_linked_ids",
    );
    for (let i = 0; i < ids.length; i += 1) {
      childRows.push({
        user_id: row.id,
        array_index: i,
        mycashback_id: ids[i],
      });
    }
  }
  return { row, childRows };
}

function mapBrandsDoc(doc) {
  const row = standardMapper("brands", BRANDS_COLS)(doc);
  row.extra = collectExtra(doc, BRANDS_DECLARED, true);
  return row;
}

function mapOffersDoc(doc) {
  const row = standardMapper(
    "offers",
    OFFERS_COLS.filter(
      (c) =>
        c.name !== "disabled" &&
        c.name !== "disabled_text" &&
        c.name !== "extra",
    ),
  )(doc);
  if (
    !hasOwn(doc, "disabled") ||
    doc.disabled === undefined ||
    doc.disabled === null
  ) {
    row.disabled = null;
    row.disabled_text = null;
  } else if (typeof doc.disabled === "string") {
    row.disabled = null;
    row.disabled_text = doc.disabled;
  } else {
    row.disabled = toBool(doc.disabled, "offers.disabled");
    row.disabled_text = null;
  }
  row.extra = collectExtra(doc, OFFERS_DECLARED, true);
  return row;
}

function mapFlashSaleCampaignsDoc(doc) {
  const row = standardMapper(
    "flash_sale_campaigns",
    FLASH_SALE_CAMPAIGNS_COLS.filter((c) => c.name !== "appearance"),
  )(doc);
  row.appearance = mapNullableJsonbField(doc, "appearance");
  return row;
}

function mapPointsDoc(doc) {
  const uid = mapMixedUserId(
    requireVal(doc.user_id, "points.user_id"),
    "points.user_id",
  );
  if (uid.kind !== "objectid" && uid.kind !== "string") {
    throw coded("InvalidMixedId", "InvalidMixedId:points.user_id");
  }
  let rid = { value: null, kind: null };
  if (
    hasOwn(doc, "referral_id") &&
    doc.referral_id !== undefined &&
    doc.referral_id !== null
  ) {
    rid = mapMixedUserId(doc.referral_id, "points.referral_id");
  }
  return {
    id: toObjectIdHex(requireVal(doc._id, "points._id"), "points._id"),
    user_id: uid.value,
    user_id_kind: uid.kind,
    referral_id: rid.value,
    referral_id_kind: rid.kind,
    point: toDoubleValue(
      requireVal(doc.point, "points.point"),
      "points.point",
      { allowInfinity: true },
    ),
    conversion_id: opt(
      doc.conversion_id,
      (v, fp) => toDoubleValue(v, fp, { allowInfinity: true }),
      "points.conversion_id",
    ),
    type: toText(requireVal(doc.type, "points.type"), "points.type"),
    action: toText(requireVal(doc.action, "points.action"), "points.action"),
    idempotency_key: opt(doc.idempotency_key, toText, "points.idempotency_key"),
    created_at: opt(doc.createdAt, toUtcIso, "points.createdAt"),
    updated_at: opt(doc.updatedAt, toUtcIso, "points.updatedAt"),
    point_kind: null,
    point_raw: null,
    type_raw: null,
    created_at_kind: null,
    created_at_raw: null,
    stored_null_keys: null,
    stored_absent_keys: null,
    extra: null,
  };
}

function mapWalletAdjustmentsDoc(doc) {
  const row = standardMapper(
    "wallet_adjustments",
    WALLET_ADJUSTMENTS_COLS,
  )(doc);
  const comp = doc.compensation_order;
  if (comp && typeof comp === "object") {
    row.compensation_order_partner = opt(
      comp.partner,
      toText,
      "wallet_adjustments.compensation_order.partner",
    );
    row.compensation_order_shop_offer_id = opt(
      comp.shop_offer_id,
      toBigIntString,
      "wallet_adjustments.compensation_order.shop_offer_id",
    );
    row.compensation_order_shop_merchant_id = opt(
      comp.shop_merchant_id,
      toBigIntString,
      "wallet_adjustments.compensation_order.shop_merchant_id",
    );
    row.compensation_order_shop_name = opt(
      comp.shop_name,
      toText,
      "wallet_adjustments.compensation_order.shop_name",
    );
    row.compensation_order_order_number = opt(
      comp.order_number,
      toText,
      "wallet_adjustments.compensation_order.order_number",
    );
    row.compensation_order_order_number_key = opt(
      comp.order_number_key,
      toText,
      "wallet_adjustments.compensation_order.order_number_key",
    );
  }
  const rev = doc.partner_reversal;
  if (rev && typeof rev === "object") {
    row.partner_reversal_kind = opt(
      rev.kind,
      toText,
      "wallet_adjustments.partner_reversal.kind",
    );
    row.partner_reversal_conversion_object_id = opt(
      rev.conversion_object_id,
      toObjectIdHex,
      "wallet_adjustments.partner_reversal.conversion_object_id",
    );
    row.partner_reversal_conversion_id = opt(
      rev.conversion_id,
      toText,
      "wallet_adjustments.partner_reversal.conversion_id",
    );
    row.partner_reversal_source = opt(
      rev.source,
      toText,
      "wallet_adjustments.partner_reversal.source",
    );
    row.partner_reversal_episode = opt(
      rev.episode,
      toInt32,
      "wallet_adjustments.partner_reversal.episode",
    );
    row.partner_reversal_partner_status = opt(
      rev.partner_status,
      toText,
      "wallet_adjustments.partner_reversal.partner_status",
    );
    row.partner_reversal_reason_type = opt(
      rev.reason_type,
      toText,
      "wallet_adjustments.partner_reversal.reason_type",
    );
    row.partner_reversal_brand = opt(
      rev.brand,
      toText,
      "wallet_adjustments.partner_reversal.brand",
    );
    row.partner_reversal_subject = opt(
      rev.subject,
      toText,
      "wallet_adjustments.partner_reversal.subject",
    );
    row.partner_reversal_bonus_conversion_object_id = opt(
      rev.bonus_conversion_object_id,
      toObjectIdHex,
      "wallet_adjustments.partner_reversal.bonus_conversion_object_id",
    );
    row.partner_reversal_final = opt(
      rev.final,
      toBool,
      "wallet_adjustments.partner_reversal.final",
    );
  }
  return row;
}

function mapCategoriesDoc(doc) {
  const row = {
    id: toObjectIdHex(requireVal(doc._id, "categories._id"), "categories._id"),
    name: opt(doc.name, toText, "categories.name"),
    image_asset: opt(
      doc.image_asset,
      convertBsonToJsonValue,
      "categories.image_asset",
    ),
    banner_asset: opt(
      doc.banner_asset,
      convertBsonToJsonValue,
      "categories.banner_asset",
    ),
    created_at: opt(doc.createdAt, toUtcIso, "categories.createdAt"),
    updated_at: opt(doc.updatedAt, toUtcIso, "categories.updatedAt"),
    extra: collectExtra(doc, CATEGORIES_DECLARED, true),
  };

  if (!hasOwn(doc, "name_normalized") || doc.name_normalized === undefined) {
    row.name_normalized = null;
    row.name_normalized_kind = null;
  } else if (doc.name_normalized === null) {
    row.name_normalized = null;
    row.name_normalized_kind = "null";
  } else {
    row.name_normalized = toText(
      doc.name_normalized,
      "categories.name_normalized",
    );
    row.name_normalized_kind = "string";
  }

  if (
    !hasOwn(doc, "icon_key") ||
    doc.icon_key === undefined ||
    doc.icon_key === null
  ) {
    row.icon_key = null;
    row.icon_key_kind = null;
  } else {
    const val = toText(doc.icon_key, "categories.icon_key");
    row.icon_key = val;
    row.icon_key_kind = CATEGORY_ICON_KEYS.has(val) ? "enum" : "raw";
  }

  if (!hasOwn(doc, "lifecycle_status") || doc.lifecycle_status === undefined) {
    row.lifecycle_status = null;
    row.lifecycle_status_kind = null;
  } else if (doc.lifecycle_status === null) {
    row.lifecycle_status = null;
    row.lifecycle_status_kind = "null";
  } else {
    const val = toText(doc.lifecycle_status, "categories.lifecycle_status");
    row.lifecycle_status = val;
    row.lifecycle_status_kind = CATEGORY_LIFECYCLE_STATES.has(val)
      ? "enum"
      : "raw";
  }

  if (
    !hasOwn(doc, "revision") ||
    doc.revision === undefined ||
    doc.revision === null
  ) {
    row.revision = null;
    row.revision_text = null;
    row.revision_kind = null;
  } else if (typeof doc.revision === "string") {
    row.revision = null;
    row.revision_text = doc.revision;
    row.revision_kind = "string";
  } else {
    const val = toDoubleValue(doc.revision, "categories.revision");
    row.revision = val;
    row.revision_text = null;
    row.revision_kind = val >= 1 ? "number" : "raw";
  }

  if (!hasOwn(doc, "retired_at") || doc.retired_at === undefined) {
    row.retired_at = null;
    row.retired_at_kind = null;
  } else if (doc.retired_at === null) {
    row.retired_at = null;
    row.retired_at_kind = "null";
  } else {
    row.retired_at = toUtcIso(doc.retired_at, "categories.retired_at");
    row.retired_at_kind = "date";
  }

  if (!hasOwn(doc, "purge_after") || doc.purge_after === undefined) {
    row.purge_after = null;
    row.purge_after_text = null;
    row.purge_after_kind = null;
  } else if (doc.purge_after === null) {
    row.purge_after = null;
    row.purge_after_text = null;
    row.purge_after_kind = "null";
  } else if (doc.purge_after instanceof Date) {
    row.purge_after = toUtcIso(doc.purge_after, "categories.purge_after");
    row.purge_after_text = null;
    row.purge_after_kind = "date";
  } else {
    row.purge_after = null;
    row.purge_after_text = toText(doc.purge_after, "categories.purge_after");
    row.purge_after_kind = "text";
  }

  if (!hasOwn(doc, "sort_order") || doc.sort_order === undefined) {
    row.sort_order = null;
    row.sort_order_kind = null;
  } else if (doc.sort_order === null) {
    row.sort_order = null;
    row.sort_order_kind = "null";
  } else {
    row.sort_order = toDoubleValue(doc.sort_order, "categories.sort_order");
    row.sort_order_kind = "number";
  }

  row.image =
    !hasOwn(doc, "image") || doc.image === undefined
      ? null
      : convertBsonToJsonValue(doc.image);
  row.banner =
    !hasOwn(doc, "banner") || doc.banner === undefined
      ? null
      : convertBsonToJsonValue(doc.banner);
  return row;
}

function mapCouponsDoc(doc) {
  const row = standardMapper(
    "coupons",
    COUPONS_COLS.filter(
      (c) => c.name !== "offer_id_present" && c.name !== "archived_at_present",
    ),
  )(doc);
  row.offer_id_present = hasOwn(doc, "offer_id") && doc.offer_id !== undefined;
  row.archived_at_present =
    hasOwn(doc, "archived_at") && doc.archived_at !== undefined;
  return row;
}

function mapQuestsDoc(doc) {
  const row = standardMapper("quests", QUESTS_COLS)(doc);
  const audience =
    doc.audience && typeof doc.audience === "object" ? doc.audience : null;
  row.audience_kind = audience
    ? opt(audience.kind, toText, "quests.audience.kind")
    : null;
  row.audience_tier_ids = audience
    ? opt(audience.tier_ids, toTextArray, "quests.audience.tier_ids")
    : null;
  const caps =
    doc.reward_caps && typeof doc.reward_caps === "object"
      ? doc.reward_caps
      : null;
  row.reward_caps_max_awards_per_user = caps
    ? opt(
        caps.max_awards_per_user,
        toInt32,
        "quests.reward_caps.max_awards_per_user",
      )
    : null;
  row.reward_caps_max_referrals_per_user = caps
    ? opt(
        caps.max_referrals_per_user,
        toInt32,
        "quests.reward_caps.max_referrals_per_user",
      )
    : null;

  Object.assign(
    row,
    mapIsNullField(
      doc,
      "legacy_special_point_completed_at",
      "legacy_special_point_completed_at",
      "legacy_special_point_completed_at_is_null",
      toUtcIso,
      "quests",
    ),
  );

  const ps =
    doc.provisional_scoring && typeof doc.provisional_scoring === "object"
      ? doc.provisional_scoring
      : null;
  if (ps) {
    row.provisional_scoring_policy = opt(
      ps.policy,
      toText,
      "quests.provisional_scoring.policy",
    );
    row.provisional_scoring_state = opt(
      ps.state,
      toText,
      "quests.provisional_scoring.state",
    );
    row.provisional_scoring_projection_version = opt(
      ps.projection_version,
      toInt32,
      "quests.provisional_scoring.projection_version",
    );
    row.provisional_scoring_window_start_at = opt(
      ps.window_start_at,
      toUtcIso,
      "quests.provisional_scoring.window_start_at",
    );
    Object.assign(
      row,
      mapIsNullField(
        ps,
        "window_end_exclusive_at",
        "provisional_scoring_window_end_exclusive_at",
        "provisional_scoring_window_end_exclusive_at_is_null",
        toUtcIso,
        "quests.provisional_scoring",
      ),
    );
    row.provisional_scoring_arrival_grace_end_at = opt(
      ps.arrival_grace_end_at,
      toUtcIso,
      "quests.provisional_scoring.arrival_grace_end_at",
    );
    Object.assign(
      row,
      mapIsNullField(
        ps,
        "frozen_at",
        "provisional_scoring_frozen_at",
        "provisional_scoring_frozen_at_is_null",
        toUtcIso,
        "quests.provisional_scoring",
      ),
    );
    row.provisional_scoring_economics_epoch = opt(
      ps.economics_epoch,
      toInt32,
      "quests.provisional_scoring.economics_epoch",
    );
  } else {
    row.provisional_scoring_window_end_exclusive_at = null;
    row.provisional_scoring_window_end_exclusive_at_is_null = null;
    row.provisional_scoring_frozen_at = null;
    row.provisional_scoring_frozen_at_is_null = null;
  }
  row.extra = collectExtra(doc, QUESTS_DECLARED, true);
  return row;
}

function mapMembershipsDoc(doc) {
  const row = standardMapper(
    "memberships",
    MEMBERSHIPS_COLS.filter(
      (c) =>
        c.name !== "end_date" &&
        c.name !== "end_date_text" &&
        c.name !== "cancelled_at" &&
        c.name !== "cancelled_at_text",
    ),
  )(doc);
  if (typeof doc.end_date === "string") {
    row.end_date = null;
    row.end_date_text = doc.end_date;
  } else {
    row.end_date = opt(doc.end_date, toUtcIso, "memberships.end_date");
    row.end_date_text = null;
  }
  if (typeof doc.cancelled_at === "string") {
    row.cancelled_at = null;
    row.cancelled_at_text = doc.cancelled_at;
  } else {
    row.cancelled_at = opt(
      doc.cancelled_at,
      toUtcIso,
      "memberships.cancelled_at",
    );
    row.cancelled_at_text = null;
  }
  const storedNull = [];
  for (const key of MEMBERSHIP_STORED_NULL_CANDIDATES) {
    if (hasOwn(doc, key) && doc[key] === null) storedNull.push(key);
  }
  row.stored_null_keys = storedNull.length > 0 ? storedNull : null;
  row.extra = collectExtra(doc, MEMBERSHIPS_DECLARED, true);
  return row;
}

function mapMembershipTiersDoc(doc) {
  const row = standardMapper("membership_tiers", MEMBERSHIP_TIERS_COLS)(doc);
  row.extra = collectExtra(doc, MEMBERSHIP_TIERS_DECLARED, true);
  return row;
}

function mapUserMyCashbacksDoc(doc) {
  const hasBalance = Array.isArray(doc.balance);
  const hasBanned = hasOwn(doc, "banned") && doc.banned !== undefined;
  const meta =
    doc.metadata && typeof doc.metadata === "object" ? doc.metadata : {};
  const flags = doc.flags && typeof doc.flags === "object" ? doc.flags : {};
  const row = standardMapper(
    "user_mycashbacks",
    USER_MYCASHBACKS_COLS,
  )({
    ...doc,
    balance_stored: hasBalance,
    banned_stored: hasBanned,
    metadata_current_language: meta.currentLanguage,
    metadata_first_time_bonus_amount: meta.firstTimeBonusAmount,
    metadata_got_first_time_bonus: meta.gotFirstTimeBonus,
    metadata_joined_stair_sequence_bonus: meta.joinedStairSequenceBonus,
    metadata_joined_stair_sequence_bonus_at:
      meta.joinedStairSequenceBonusAt === false
        ? null
        : meta.joinedStairSequenceBonusAt,
    metadata_joined_vip_bonus: meta.joinedVipBonus,
    metadata_joined_vip_bonus_at:
      meta.joinedVipBonusAt === false ? null : meta.joinedVipBonusAt,
    flags_has_request_tngd_token: flags.hasRequestTNGDToken,
    flags_is_redirected_from_browser: flags.isRedirectedFromBrowser,
  });
  row.extra = collectExtra(doc, USER_MYCASHBACKS_DECLARED, true);
  const childRows = [];
  if (hasBalance) {
    for (let i = 0; i < doc.balance.length; i += 1) {
      const entry = doc.balance[i] ?? {};
      childRows.push({
        user_mycashback_id: row.id,
        balance_stored: true,
        array_index: i,
        entry_id: opt(
          entry._id,
          toObjectIdHex,
          `usermycashbacks.balance[${i}]._id`,
        ),
        amount: opt(
          entry.amount,
          serializeExactDecimal,
          `usermycashbacks.balance[${i}].amount`,
        ),
        currency: opt(
          entry.currency,
          toText,
          `usermycashbacks.balance[${i}].currency`,
        ),
        last_updated: opt(
          entry.lastUpdated,
          toUtcIso,
          `usermycashbacks.balance[${i}].lastUpdated`,
        ),
        created_at: opt(
          entry.createdAt,
          toUtcIso,
          `usermycashbacks.balance[${i}].createdAt`,
        ),
        updated_at: opt(
          entry.updatedAt,
          toUtcIso,
          `usermycashbacks.balance[${i}].updatedAt`,
        ),
      });
    }
  }
  return { row, childRows };
}

const GOGOPASS_BILLING_CUSTOM = new Set([
  "user_id",
  "price_minor",
  "environment",
  "purchased_at",
]);

function mapGoGoPassBillingEventsDoc(doc) {
  const row = standardMapper(
    "gogopass_billing_events",
    GOGOPASS_BILLING_EVENTS_COLS.filter(
      (c) => !GOGOPASS_BILLING_CUSTOM.has(c.name),
    ),
  )(doc);
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "user_id",
      "user_id",
      "user_id_is_null",
      toObjectIdHex,
      "gogopass_billing_events",
    ),
  );
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "price_minor",
      "price_minor",
      "price_minor_is_null",
      serializeExactDecimal,
      "gogopass_billing_events",
    ),
  );
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "environment",
      "environment",
      "environment_is_null",
      toText,
      "gogopass_billing_events",
    ),
  );
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "purchased_at",
      "purchased_at",
      "purchased_at_is_null",
      toUtcIso,
      "gogopass_billing_events",
    ),
  );
  return row;
}

function mapGoGoPassEnrollmentPermitsDoc(doc) {
  const row = {
    id: toObjectIdHex(
      requireVal(doc._id, "gogopass_enrollment_permits._id"),
      "gogopass_enrollment_permits._id",
    ),
    slot: opt(
      doc.slot,
      serializeExactDecimal,
      "gogopass_enrollment_permits.slot",
    ),
    status: opt(doc.status, toText, "gogopass_enrollment_permits.status"),
    reserved_until: opt(
      doc.reserved_until,
      toUtcIso,
      "gogopass_enrollment_permits.reserved_until",
    ),
    reservation_attempt_id: opt(
      doc.reservation_attempt_id,
      toText,
      "gogopass_enrollment_permits.reservation_attempt_id",
    ),
    activated_at: opt(
      doc.activated_at,
      toUtcIso,
      "gogopass_enrollment_permits.activated_at",
    ),
    purchase_started_at: opt(
      doc.purchase_started_at,
      toUtcIso,
      "gogopass_enrollment_permits.purchase_started_at",
    ),
    provider_inactive_observations: opt(
      doc.provider_inactive_observations,
      serializeExactDecimal,
      "gogopass_enrollment_permits.provider_inactive_observations",
    ),
    last_provider_status: opt(
      doc.last_provider_status,
      toText,
      "gogopass_enrollment_permits.last_provider_status",
    ),
    reconciliation_history:
      !hasOwn(doc, "reconciliation_history") ||
      doc.reconciliation_history === undefined
        ? null
        : convertBsonToJsonValue(doc.reconciliation_history),
    created_at: opt(
      doc.createdAt,
      toUtcIso,
      "gogopass_enrollment_permits.createdAt",
    ),
    updated_at: opt(
      doc.updatedAt,
      toUtcIso,
      "gogopass_enrollment_permits.updatedAt",
    ),
    version: opt(doc.__v, toInt32, "gogopass_enrollment_permits.__v"),
    extra_fields: collectExtra(doc, PERMITS_DECLARED, true),
  };

  const uid = mapMixedUserId(
    doc.user_id,
    "gogopass_enrollment_permits.user_id",
  );
  row.user_id = uid.value;
  row.user_id_kind = uid.kind;

  if (doc.app_user_id === undefined || doc.app_user_id === null) {
    row.app_user_id = null;
    row.app_user_id_number = null;
  } else if (
    typeof doc.app_user_id === "number" ||
    doc.app_user_id?._bsontype === "Decimal128"
  ) {
    row.app_user_id = null;
    row.app_user_id_number = serializeExactDecimal(
      doc.app_user_id,
      "gogopass_enrollment_permits.app_user_id",
    );
  } else {
    row.app_user_id = toText(
      doc.app_user_id,
      "gogopass_enrollment_permits.app_user_id",
    );
    row.app_user_id_number = null;
  }

  Object.assign(
    row,
    mapIsNullField(
      doc,
      "last_provider_inactive_at",
      "last_provider_inactive_at",
      "last_provider_inactive_at_is_null",
      toUtcIso,
      "gogopass_enrollment_permits",
    ),
  );
  return row;
}

function mapFeeRatesDoc(doc) {
  const row = {
    id: toObjectIdHex(requireVal(doc._id, "fee_rates._id"), "fee_rates._id"),
    withdraw_regions: opt(
      doc.withdraw_regions,
      convertBsonToJsonValue,
      "fee_rates.withdraw_regions",
    ),
    global_max_cap_mode: opt(
      doc.global_max_cap_mode,
      toText,
      "fee_rates.global_max_cap_mode",
    ),
    global_max_cap_currency: opt(
      doc.global_max_cap_currency,
      toText,
      "fee_rates.global_max_cap_currency",
    ),
    global_withdraw_currency: opt(
      doc.global_withdraw_currency,
      toText,
      "fee_rates.global_withdraw_currency",
    ),
    withdraw_processing_days_min: opt(
      doc.withdraw_processing_days_min,
      toInt32,
      "fee_rates.withdraw_processing_days_min",
    ),
    withdraw_processing_days_max: opt(
      doc.withdraw_processing_days_max,
      toInt32,
      "fee_rates.withdraw_processing_days_max",
    ),
    created_at: opt(doc.createdAt, toUtcIso, "fee_rates.createdAt"),
    updated_at: opt(doc.updatedAt, toUtcIso, "fee_rates.updatedAt"),
    extra: collectExtra(doc, FEE_RATES_DECLARED, false),
  };

  for (const field of FEE_RATE_AMOUNT_FIELDS) {
    const present = hasOwn(doc, field.name) && doc[field.name] !== undefined;
    if (field.hasStored) {
      row[`${field.name}_stored`] = present ? true : null;
    }
    if (!present) {
      row[field.name] = null;
      row[`${field.name}_kind`] = null;
      row[`${field.name}_raw`] = null;
    } else if (doc[field.name] === null) {
      row[field.name] = null;
      row[`${field.name}_kind`] = "null";
      row[`${field.name}_raw`] = null;
    } else if (typeof doc[field.name] === "string") {
      row[field.name] = null;
      row[`${field.name}_kind`] = "text";
      row[`${field.name}_raw`] = doc[field.name];
    } else {
      row[field.name] = serializeExactDecimal(
        doc[field.name],
        `fee_rates.${field.name}`,
      );
      row[`${field.name}_kind`] = "number";
      row[`${field.name}_raw`] = null;
    }
  }
  return row;
}

function mapBrandTermsVersionsDoc(doc) {
  const row = {
    id: toObjectIdHex(
      requireVal(doc._id, "brand_terms_versions._id"),
      "brand_terms_versions._id",
    ),
    scope: opt(doc.scope, toText, "brand_terms_versions.scope"),
    before:
      !hasOwn(doc, "before") || doc.before === undefined
        ? null
        : convertBsonToJsonValue(doc.before),
    after:
      !hasOwn(doc, "after") || doc.after === undefined
        ? null
        : convertBsonToJsonValue(doc.after),
    actor_label:
      !hasOwn(doc, "actor_label") || doc.actor_label === undefined
        ? null
        : convertBsonToJsonValue(doc.actor_label),
    actor_role:
      !hasOwn(doc, "actor_role") || doc.actor_role === undefined
        ? null
        : convertBsonToJsonValue(doc.actor_role),
    fee_rate_id: opt(
      doc.fee_rate_id,
      toObjectIdHex,
      "brand_terms_versions.fee_rate_id",
    ),
    offer_ref: opt(
      doc.offer_ref,
      toObjectIdHex,
      "brand_terms_versions.offer_ref",
    ),
    offer_source: opt(
      doc.offer_source,
      toText,
      "brand_terms_versions.offer_source",
    ),
    recorded_at: opt(
      doc.recorded_at,
      toUtcIso,
      "brand_terms_versions.recorded_at",
    ),
    version: opt(doc.__v, toInt32, "brand_terms_versions.__v"),
    extra: collectExtra(doc, BRAND_TERMS_DECLARED, true),
  };

  Object.assign(
    row,
    mapIsNullField(
      doc,
      "actor_id",
      "actor_id",
      "actor_id_is_null",
      toText,
      "brand_terms_versions",
    ),
  );

  if (!hasOwn(doc, "effective_from") || doc.effective_from === undefined) {
    row.effective_from = null;
    row.effective_from_kind = null;
    row.effective_from_raw = null;
  } else if (doc.effective_from === null) {
    row.effective_from = null;
    row.effective_from_kind = "null";
    row.effective_from_raw = null;
  } else if (doc.effective_from instanceof Date) {
    row.effective_from = toUtcIso(
      doc.effective_from,
      "brand_terms_versions.effective_from",
    );
    row.effective_from_kind = "date";
    row.effective_from_raw = null;
  } else if (typeof doc.effective_from === "string") {
    row.effective_from = null;
    row.effective_from_kind = "string";
    row.effective_from_raw = doc.effective_from;
  } else {
    row.effective_from = null;
    row.effective_from_kind = "number";
    row.effective_from_raw = toDoubleValue(
      doc.effective_from,
      "brand_terms_versions.effective_from",
    );
  }

  if (!hasOwn(doc, "offer_id") || doc.offer_id === undefined) {
    row.offer_id = null;
    row.offer_id_kind = null;
    row.offer_id_text = null;
  } else if (doc.offer_id === null) {
    row.offer_id = null;
    row.offer_id_kind = "null";
    row.offer_id_text = null;
  } else if (typeof doc.offer_id === "string") {
    row.offer_id = null;
    row.offer_id_kind = "string";
    row.offer_id_text = doc.offer_id;
  } else {
    row.offer_id = serializeExactDecimal(
      doc.offer_id,
      "brand_terms_versions.offer_id",
    );
    row.offer_id_kind = "number";
    row.offer_id_text = null;
  }
  return row;
}

function mapInvolveShopsDoc(doc) {
  const row = {
    id: toObjectIdHex(
      requireVal(doc._id, "involve_shops._id"),
      "involve_shops._id",
    ),
    source: opt(doc.source, toText, "involve_shops.source"),
    marketplace: opt(doc.marketplace, toText, "involve_shops.marketplace"),
    shop_name: opt(doc.shopName, toText, "involve_shops.shopName"),
    shop_type: opt(doc.shopType, toText, "involve_shops.shopType"),
    shop_link: opt(doc.shopLink, toText, "involve_shops.shopLink"),
    shop_image: opt(doc.shopImage, toText, "involve_shops.shopImage"),
    shop_banner: opt(doc.shopBanner, toTextArray, "involve_shops.shopBanner"),
    parent_offer_name: opt(
      doc.parentOfferName,
      toText,
      "involve_shops.parentOfferName",
    ),
    country: opt(doc.country, toText, "involve_shops.country"),
    commission_rate_raw: opt(
      doc.commissionRateRaw,
      toText,
      "involve_shops.commissionRateRaw",
    ),
    period_start: opt(doc.periodStart, toUtcIso, "involve_shops.periodStart"),
    tracking_link: opt(doc.trackingLink, toText, "involve_shops.trackingLink"),
    source_hash: opt(doc.sourceHash, toText, "involve_shops.sourceHash"),
    created_at: opt(doc.createdAt, toUtcIso, "involve_shops.createdAt"),
    updated_at: opt(doc.updatedAt, toUtcIso, "involve_shops.updatedAt"),
  };

  if (
    !hasOwn(doc, "shopId") ||
    doc.shopId === undefined ||
    doc.shopId === null
  ) {
    row.shop_id = null;
    row.shop_id_kind = null;
  } else if (typeof doc.shopId === "string") {
    row.shop_id = doc.shopId;
    row.shop_id_kind = "string";
  } else {
    row.shop_id = toBigIntString(doc.shopId, "involve_shops.shopId");
    row.shop_id_kind = "number";
  }

  if (!hasOwn(doc, "offerId") || doc.offerId === undefined) {
    row.offer_id = null;
    row.offer_id_kind = null;
  } else if (doc.offerId === null) {
    row.offer_id = null;
    row.offer_id_kind = "null";
  } else {
    row.offer_id = toObjectIdHex(doc.offerId, "involve_shops.offerId");
    row.offer_id_kind = "objectid";
  }

  if (!hasOwn(doc, "categoryKey") || doc.categoryKey === undefined) {
    row.category_key = null;
    row.category_key_kind = null;
  } else if (doc.categoryKey === null) {
    row.category_key = null;
    row.category_key_kind = "null";
  } else {
    row.category_key = toText(doc.categoryKey, "involve_shops.categoryKey");
    row.category_key_kind = "string";
  }

  if (
    !hasOwn(doc, "cashbackRate") ||
    doc.cashbackRate === undefined ||
    doc.cashbackRate === null
  ) {
    row.cashback_rate = null;
    row.cashback_rate_text = null;
    row.cashback_rate_kind = null;
  } else if (typeof doc.cashbackRate === "string") {
    row.cashback_rate = null;
    row.cashback_rate_text = doc.cashbackRate;
    row.cashback_rate_kind = "string";
  } else {
    row.cashback_rate = serializeExactDecimal(
      doc.cashbackRate,
      "involve_shops.cashbackRate",
    );
    row.cashback_rate_text = null;
    row.cashback_rate_kind = "number";
  }

  for (const [mongoK, pgK] of [
    ["periodEnd", "period_end"],
    ["syncedAt", "synced_at"],
  ]) {
    if (!hasOwn(doc, mongoK) || doc[mongoK] === undefined) {
      row[pgK] = null;
      row[`${pgK}_kind`] = null;
    } else if (doc[mongoK] === null) {
      row[pgK] = null;
      row[`${pgK}_kind`] = "null";
    } else {
      row[pgK] = toUtcIso(doc[mongoK], `involve_shops.${mongoK}`);
      row[`${pgK}_kind`] = "instant";
    }
  }

  if (
    !hasOwn(doc, "active") ||
    doc.active === undefined ||
    doc.active === null
  ) {
    row.active = null;
    row.active_text = null;
    row.active_kind = null;
  } else if (typeof doc.active === "string") {
    row.active = null;
    row.active_text = doc.active;
    row.active_kind = "string";
  } else {
    row.active = toBool(doc.active, "involve_shops.active");
    row.active_text = null;
    row.active_kind = "bool";
  }
  return row;
}

function mapInvolveCampaignsDoc(doc) {
  const row = {
    id: toObjectIdHex(
      requireVal(doc._id, "involve_campaigns._id"),
      "involve_campaigns._id",
    ),
    source: opt(doc.source, toText, "involve_campaigns.source"),
    campaign_banner_id: opt(
      doc.campaignBannerId,
      toBigIntString,
      "involve_campaigns.campaignBannerId",
    ),
    offer_id_numeric: opt(
      doc.offerIdNumeric,
      toBigIntString,
      "involve_campaigns.offerIdNumeric",
    ),
    merchant_id: opt(
      doc.merchantId,
      toBigIntString,
      "involve_campaigns.merchantId",
    ),
    offer_name: opt(doc.offerName, toText, "involve_campaigns.offerName"),
    campaign_name: opt(
      doc.campaignName,
      toText,
      "involve_campaigns.campaignName",
    ),
    description: opt(doc.description, toText, "involve_campaigns.description"),
    voucher_code: opt(doc.voucherCode, toText, "involve_campaigns.voucherCode"),
    banner_image_url: opt(
      doc.bannerImageUrl,
      toText,
      "involve_campaigns.bannerImageUrl",
    ),
    tracking_link: opt(
      doc.trackingLink,
      toText,
      "involve_campaigns.trackingLink",
    ),
    with_banner: opt(doc.withBanner, toBool, "involve_campaigns.withBanner"),
    country: opt(doc.country, toText, "involve_campaigns.country"),
    source_hash: opt(doc.sourceHash, toText, "involve_campaigns.sourceHash"),
    synced_at: opt(doc.syncedAt, toUtcIso, "involve_campaigns.syncedAt"),
    active: opt(doc.active, toBool, "involve_campaigns.active"),
    created_at: opt(doc.createdAt, toUtcIso, "involve_campaigns.createdAt"),
    updated_at: opt(doc.updatedAt, toUtcIso, "involve_campaigns.updatedAt"),
  };

  for (const [mongoK, pgK] of [
    ["dateStart", "date_start"],
    ["dateEnd", "date_end"],
  ]) {
    if (!hasOwn(doc, mongoK) || doc[mongoK] === undefined) {
      row[pgK] = null;
      row[`${pgK}_kind`] = null;
    } else if (doc[mongoK] === null) {
      row[pgK] = null;
      row[`${pgK}_kind`] = "null";
    } else {
      row[pgK] = toUtcIso(doc[mongoK], `involve_campaigns.${mongoK}`);
      row[`${pgK}_kind`] = "instant";
    }
  }

  if (!hasOwn(doc, "categoryKey") || doc.categoryKey === undefined) {
    row.category_key = null;
    row.category_key_kind = null;
  } else if (doc.categoryKey === null) {
    row.category_key = null;
    row.category_key_kind = "null";
  } else {
    row.category_key = toText(doc.categoryKey, "involve_campaigns.categoryKey");
    row.category_key_kind = "string";
  }

  if (!hasOwn(doc, "offerId") || doc.offerId === undefined) {
    row.offer_id = null;
    row.offer_id_kind = null;
  } else if (doc.offerId === null) {
    row.offer_id = null;
    row.offer_id_kind = "null";
  } else {
    row.offer_id = toObjectIdHex(doc.offerId, "involve_campaigns.offerId");
    row.offer_id_kind = "objectid";
  }
  return row;
}

function mapDeeplinksDoc(doc) {
  const row = {
    id: toObjectIdHex(requireVal(doc._id, "deeplinks._id"), "deeplinks._id"),
    merchant_id: opt(doc.merchant_id, toBigIntString, "deeplinks.merchant_id"),
    deeplink: opt(doc.deeplink, toText, "deeplinks.deeplink"),
    created_at: opt(doc.createdAt, toUtcIso, "deeplinks.createdAt"),
    updated_at: opt(doc.updatedAt, toUtcIso, "deeplinks.updatedAt"),
  };

  if (!hasOwn(doc, "offer_id") || doc.offer_id === undefined) {
    row.offer_id = null;
    row.offer_id_text = null;
    row.offer_id_kind = null;
  } else if (doc.offer_id === null) {
    row.offer_id = null;
    row.offer_id_text = null;
    row.offer_id_kind = "null";
  } else if (typeof doc.offer_id === "string") {
    row.offer_id = null;
    row.offer_id_text = doc.offer_id;
    row.offer_id_kind = "string";
  } else {
    row.offer_id = toBigIntString(doc.offer_id, "deeplinks.offer_id");
    row.offer_id_text = null;
    row.offer_id_kind = "number";
  }

  const uid = mapMixedUserId(doc.user_id, "deeplinks.user_id");
  row.user_id =
    uid.value === null ? null : toObjectIdHex(uid.value, "deeplinks.user_id");
  row.user_id_kind = uid.kind;

  if (!hasOwn(doc, "click_date") || doc.click_date === undefined) {
    row.click_date = null;
    row.click_date_kind = null;
    row.click_date_scalar = null;
  } else if (doc.click_date === null) {
    row.click_date = null;
    row.click_date_kind = "null";
    row.click_date_scalar = null;
  } else if (Array.isArray(doc.click_date)) {
    row.click_date = toTimestamptzArray(doc.click_date, "deeplinks.click_date");
    row.click_date_kind = "array";
    row.click_date_scalar = null;
  } else if (doc.click_date instanceof Date) {
    row.click_date = null;
    row.click_date_kind = "date";
    row.click_date_scalar = toUtcIso(doc.click_date, "deeplinks.click_date");
  } else {
    row.click_date = null;
    row.click_date_kind = "text";
    row.click_date_scalar = toText(doc.click_date, "deeplinks.click_date");
  }

  for (const field of ["source", "destination_hash"]) {
    if (!hasOwn(doc, field) || doc[field] === undefined) {
      row[field] = null;
      row[`${field}_kind`] = null;
      row[`${field}_number`] = null;
    } else if (doc[field] === null) {
      row[field] = null;
      row[`${field}_kind`] = "null";
      row[`${field}_number`] = null;
    } else if (typeof doc[field] === "string") {
      row[field] = doc[field];
      row[`${field}_kind`] = "string";
      row[`${field}_number`] = null;
    } else {
      row[field] = null;
      row[`${field}_kind`] = "number";
      row[`${field}_number`] = toDoubleValue(doc[field], `deeplinks.${field}`, {
        allowInfinity: true,
      });
    }
  }

  if (!hasOwn(doc, "destination_url") || doc.destination_url === undefined) {
    row.destination_url = null;
    row.destination_url_kind = null;
  } else if (doc.destination_url === null) {
    row.destination_url = null;
    row.destination_url_kind = "null";
  } else {
    row.destination_url = toText(
      doc.destination_url,
      "deeplinks.destination_url",
    );
    row.destination_url_kind = "string";
  }
  row.share =
    hasOwn(doc, "share") && doc.share !== undefined
      ? convertBsonToJsonValue(doc.share)
      : null;
  row.version = opt(doc.__v, toInt32, "deeplinks.__v");
  row.extra = null;
  return row;
}

const MISSION_ORDERS_CUSTOM = new Set([
  "user_id",
  "offer_id",
  "tap_id",
  "purchase_date",
  "partner_submitted_at",
  "created_at",
  "evidence_refs",
  "partner_record_conversion_ids",
  "order_amount",
]);

function mapMissionOrdersDoc(doc) {
  const row = standardMapper(
    "mission_orders",
    MISSION_ORDERS_COLS.filter((c) => !MISSION_ORDERS_CUSTOM.has(c.name)),
  )(doc);
  for (const idField of ["user_id", "offer_id", "tap_id"]) {
    const mapped = mapMixedUserId(doc[idField], `mission_orders.${idField}`, {
      allowJson: true,
    });
    row[idField] = mapped.value;
    row[`${idField}_kind`] = mapped.kind;
    row[`${idField}_raw`] = mapped.raw;
  }
  for (const [mongoK, pgK] of [
    ["purchase_date", "purchase_date"],
    ["partner_submitted_at", "partner_submitted_at"],
    ["createdAt", "created_at"],
  ]) {
    const val = doc[mongoK];
    if (!hasOwn(doc, mongoK) || val === undefined) {
      row[pgK] = null;
      row[`${pgK}_kind`] = null;
      row[`${pgK}_raw`] = null;
    } else if (val === null) {
      row[pgK] = null;
      row[`${pgK}_kind`] = "null";
      row[`${pgK}_raw`] = null;
    } else if (val instanceof Date) {
      row[pgK] = toUtcIso(val, `mission_orders.${mongoK}`);
      row[`${pgK}_kind`] = "date";
      row[`${pgK}_raw`] = null;
    } else if (typeof val === "string") {
      row[pgK] = null;
      row[`${pgK}_kind`] = "text";
      row[`${pgK}_raw`] = val;
    } else {
      row[pgK] = null;
      row[`${pgK}_kind`] = "number";
      row[`${pgK}_raw`] = toDoubleValue(val, `mission_orders.${mongoK}`);
    }
  }
  for (const arrField of ["evidence_refs", "partner_record_conversion_ids"]) {
    const val = doc[arrField];
    if (!hasOwn(doc, arrField) || val === undefined) {
      row[arrField] = null;
      row[`${arrField}_kind`] = null;
      row[`${arrField}_raw`] = null;
    } else if (val === null) {
      row[arrField] = null;
      row[`${arrField}_kind`] = "null";
      row[`${arrField}_raw`] = null;
    } else if (Array.isArray(val) && val.every((x) => typeof x === "string")) {
      row[arrField] = val;
      row[`${arrField}_kind`] = "array";
      row[`${arrField}_raw`] = null;
    } else {
      row[arrField] = null;
      row[`${arrField}_kind`] = "json";
      row[`${arrField}_raw`] = convertBsonToJsonValue(val);
    }
  }
  if (
    hasOwn(doc, "order_amount") &&
    doc.order_amount !== undefined &&
    doc.order_amount !== null
  ) {
    row.order_amount = serializeExactDecimal(
      doc.order_amount,
      "mission_orders.order_amount",
    );
  }
  return row;
}

const ATTRIBUTION_CUSTOM = new Set([
  "gmv_satang",
  "gmv_satang_text",
  "gmv_satang_kind",
]);

function mapAttributionEventsDoc(doc) {
  const row = standardMapper(
    "attribution_events",
    ATTRIBUTION_EVENTS_COLS.filter((c) => !ATTRIBUTION_CUSTOM.has(c.name)),
  )(doc);
  if (
    !hasOwn(doc, "gmv_satang") ||
    doc.gmv_satang === undefined ||
    doc.gmv_satang === null
  ) {
    row.gmv_satang = null;
    row.gmv_satang_text = null;
    row.gmv_satang_kind = null;
  } else if (typeof doc.gmv_satang === "string") {
    row.gmv_satang = null;
    row.gmv_satang_text = doc.gmv_satang;
    row.gmv_satang_kind = "text";
  } else {
    row.gmv_satang = serializeExactDecimal(
      doc.gmv_satang,
      "attribution_events.gmv_satang",
    );
    row.gmv_satang_text = null;
    row.gmv_satang_kind = "number";
  }
  return row;
}

// ---------- Additional core (0001..0042) + DDL Batch 1 (0043..0046) + DDL Batch 2 (0047..0052) ----------

function tsCols(createdOpts = {}, updatedOpts = {}) {
  return [
    col("created_at", "timestamptz", "createdAt", {
      altMongoField: "created_at",
      ...createdOpts,
    }),
    col("updated_at", "timestamptz", "updatedAt", {
      altMongoField: "updated_at",
      ...updatedOpts,
    }),
  ];
}

function mapTimestampedDocField(
  doc,
  mongoField,
  pgCol,
  textCol,
  isNullCol,
  tableName,
) {
  if (!hasOwn(doc, mongoField) || doc[mongoField] === undefined) {
    return {
      [pgCol]: null,
      [textCol]: null,
      ...(isNullCol ? { [isNullCol]: null } : {}),
    };
  }
  if (doc[mongoField] === null) {
    return {
      [pgCol]: null,
      [textCol]: null,
      ...(isNullCol ? { [isNullCol]: true } : {}),
    };
  }
  if (typeof doc[mongoField] === "string") {
    return {
      [pgCol]: null,
      [textCol]: doc[mongoField],
      ...(isNullCol ? { [isNullCol]: null } : {}),
    };
  }
  return {
    [pgCol]: toUtcIso(doc[mongoField], `${tableName}.${mongoField}`),
    [textCol]: null,
    ...(isNullCol ? { [isNullCol]: null } : {}),
  };
}

// 1) Remaining 0001..0042 tables

const MARKET_APP_CHROME_COLS = [
  col("id", "bigint", "_id", { notNull: true, identity: true }),
  col("market", "text", "market", { notNull: true }),
  col("slot", "text", "slot", { notNull: true }),
  col("destination", "text", "destination", { notNull: true }),
  col("badge", "text"),
  col("updated_at", "timestamptz", "updated_at", {
    altMongoField: "updatedAt",
    notNull: true,
  }),
  col("updated_by", "text", "updated_by", { notNull: true }),
];

const DAILY_CHECKIN_FIRST_CLAIM_FENCES_COLS = [
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("claims", "integer", "claims", { notNull: true, defaultValue: 0 }),
];

const MARKET_HOME_LAYOUT_COLS = [
  col("id", "bigint", "_id", { notNull: true, identity: true }),
  col("market", "text", "market", { notNull: true }),
  col("modules", "jsonb", "modules", { notNull: true }),
  col("updated_at", "timestamptz", "updated_at", {
    altMongoField: "updatedAt",
    notNull: true,
  }),
  col("updated_by", "text", "updated_by", { notNull: true }),
];

const APP_OPEN_POPUP_SETS_COLS = [
  col("id", "bigint", "_id", { notNull: true, identity: true }),
  col("key", "text", "key", { notNull: true }),
  col("market", "text"),
  col("popups", "jsonb", "popups", { notNull: true }),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
    notNull: true,
  }),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
    notNull: true,
  }),
];

const TRACKING_TEST_ORDERS_COLS = [
  col("id", "objectid_or_text", "_id", { notNull: true }),
  col("tested_at", "timestamptz", "tested_at", { notNull: true }),
  col("platform", "text", "platform", { notNull: true }),
  col("app_version", "text", "app_version", { notNull: true }),
  col("device", "text"),
  col("shop_name", "text", "shop_name", { notNull: true }),
  col("offer_id", "double"),
  col("order_number", "text"),
  col("result", "text", "result", { notNull: true }),
  col("conversion_id", "objectid_or_text"),
  col("note", "text"),
  col("recorded_by_id", "objectid_or_text", "recorded_by_id", {
    notNull: true,
  }),
  col("recorded_by_label", "text", "recorded_by_label", { notNull: true }),
  col("result_updated_at", "timestamptz"),
  col("result_updated_by_id", "objectid_or_text"),
  col("result_updated_by_label", "text"),
  ...tsCols(),
];

const OPS_ALERT_DELIVERIES_COLS = [
  col("id", "bigint", "_id", { notNull: true, identity: true }),
  col("event_key", "text", "event_key", { notNull: true }),
  col("recipient", "text", "recipient"),
  col("channel", "text", "channel", { notNull: true }),
  col("idempotency_key", "text"),
  col("status", "text", "status"),
  col("provider_message_id", "text"),
  col("sent_at", "timestamptz"),
  col("provider_error_kind", "text"),
  col("batch_size", "integer"),
  col("provider_outcome", "jsonb"),
  col("provider_outcome_is_null", "boolean"),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
    notNull: true,
  }),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
    notNull: true,
  }),
  col("object_id_hex", "text"),
  col("stored_absent_keys", "text[]"),
  col("stored_null_keys", "text[]"),
  col("extra", "jsonb"),
];

function mapOpsAlertDeliveriesDoc(doc) {
  const row = standardMapper(
    "ops_alert_deliveries",
    OPS_ALERT_DELIVERIES_COLS.filter(
      (c) =>
        c.name !== "provider_outcome" && c.name !== "provider_outcome_is_null",
    ),
  )(doc);
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "provider_outcome",
      "provider_outcome",
      "provider_outcome_is_null",
      convertBsonToJsonValue,
      "ops_alert_deliveries",
    ),
  );
  return row;
}

const PARTNER_ORDER_NOTICES_COLS = [
  col("id", "bigint", "_id", { notNull: true, identity: true }),
  col("received_at", "timestamptz", "received_at", { notNull: true }),
  col("partner", "text", "partner", { notNull: true }),
  col("outcome", "text", "outcome", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("conversion_id", "objectid_or_text"),
  col("offer_id", "bigint"),
  col("conversion_status", "text"),
];

const SCHEDULED_FLOW_HEALTH_COLS = [
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("flow", "text", "_id", { notNull: true }),
  col("last_run_at", "timestamptz", "last_run_at", { notNull: true }),
  col("last_outcome", "text", "last_outcome", { notNull: true }),
  col("last_ok_at", "timestamptz"),
  col("last_error", "text"),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
    notNull: true,
  }),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
    notNull: true,
  }),
];

const SCHEDULER_HEARTBEATS_COLS = [
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("id", "text", "_id", { notNull: true }),
  col("owner_token", "text", "owner_token", { notNull: true }),
  col("beat_at", "timestamptz", "beat_at", { notNull: true }),
  col("boot_at", "timestamptz", "boot_at", { notNull: true }),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
    notNull: true,
  }),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
    notNull: true,
  }),
];

const SHOP_ORDERS_WATCH_RUNS_COLS = [
  col("id", "bigint", "_id", { notNull: true, identity: true }),
  col("day", "text", "_id", { notNull: true }),
  col("ran_at", "timestamptz", "ran_at", { notNull: true }),
  col("mode", "text"),
  col("status", "text"),
  col("tap_read_reason", "text"),
  col("baseline_start", "timestamptz"),
  col("recent_start", "timestamptz"),
  col("recent_end", "timestamptz"),
  col("programmes", "integer"),
  col("judged", "integer"),
  col("flagged", "integer"),
  col("near_misses", "integer"),
  col("shops", "jsonb"),
  col("shops_left_out", "integer"),
  col("extra", "jsonb"),
];
const SHOP_ORDERS_WATCH_RUNS_DECLARED = new Set([
  "_id",
  "__v",
  ...SHOP_ORDERS_WATCH_RUNS_COLS.map((c) => c.mongoField).filter(
    (k) => k !== "extra",
  ),
]);
function mapShopOrdersWatchRunsDoc(doc) {
  const row = standardMapper(
    "shop_orders_watch_runs",
    SHOP_ORDERS_WATCH_RUNS_COLS.filter((c) => c.name !== "extra"),
  )(doc);
  row.extra = collectExtra(doc, SHOP_ORDERS_WATCH_RUNS_DECLARED, true);
  return row;
}

const UNTAGGED_ORDER_ALERT_SETTINGS_COLS = [
  col("row_id", "bigint", "_id", { notNull: true, identity: true }),
  col("id", "text", "_id", { notNull: true }),
  col("weekly_threshold", "double", "weekly_threshold", { notNull: true }),
  col("alert_enabled", "boolean", "alert_enabled", { notNull: true }),
  col("updated_by", "text"),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
    notNull: true,
  }),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
    notNull: true,
  }),
  col("extra", "jsonb", "extra", { notNull: true }),
];
const UNTAGGED_ORDER_ALERT_SETTINGS_DECLARED = new Set([
  "_id",
  "__v",
  "weekly_threshold",
  "alert_enabled",
  "updated_by",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
]);
function mapUntaggedOrderAlertSettingsDoc(doc) {
  const row = standardMapper(
    "untagged_order_alert_settings",
    UNTAGGED_ORDER_ALERT_SETTINGS_COLS.filter((c) => c.name !== "extra"),
  )(doc);
  row.extra = collectExtra(doc, UNTAGGED_ORDER_ALERT_SETTINGS_DECLARED, false);
  return row;
}

const DISCOVER_SECTIONS_COLS = [
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("id", "objectid", "_id", { notNull: true }),
  col("type", "text", "type", { notNull: true }),
  col("title", "text", "title", { notNull: true }),
  col("sort_order", "integer", "sort_order", {
    notNull: true,
    defaultValue: 0,
  }),
  col("is_active", "boolean", "is_active", {
    notNull: true,
    defaultValue: true,
  }),
  col("items", "json", "items", { notNull: true, defaultValue: [] }),
  col("version", "integer", "__v"),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
    notNull: true,
  }),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
    notNull: true,
  }),
];

const FEATURED_SEARCH_TERMS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("term", "text"),
  col("sort_order", "double"),
  ...tsCols(),
  col("doc", "json", "_doc", { notNull: true }),
];
function mapFeaturedSearchTermsDoc(doc) {
  const row = standardMapper(
    "featured_search_terms",
    FEATURED_SEARCH_TERMS_COLS.filter((c) => c.name !== "doc"),
  )(doc);
  row.doc = convertBsonToJsonValue(doc);
  return row;
}

const SEARCH_BLACKLISTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("term", "text"),
  ...tsCols(),
  col("doc", "json", "_doc", { notNull: true }),
];
function mapSearchBlacklistsDoc(doc) {
  const row = standardMapper(
    "search_blacklists",
    SEARCH_BLACKLISTS_COLS.filter((c) => c.name !== "doc"),
  )(doc);
  row.doc = convertBsonToJsonValue(doc);
  return row;
}

const QUEST_CONVERSION_SCORE_EVENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("event_key", "text", "event_key", { notNull: true }),
  col("quest_id", "objectid_or_text", "quest_id", { notNull: true }),
  col("conversion_id", "objectid_or_text", "conversion_id", { notNull: true }),
  col("canonical_provider_identity", "text", "canonical_provider_identity", {
    notNull: true,
  }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("classification", "text", "classification", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("frozen_score", "exact_decimal", "frozen_score", { notNull: true }),
  col("delta", "exact_decimal", "delta", { notNull: true }),
  col("epoch", "integer", "epoch", { notNull: true }),
  col("fx_currency", "text", "fx_currency", { notNull: true }),
  col("fx_rate_to_thb", "exact_decimal", "fx_rate_to_thb", { notNull: true }),
  col("fx_source", "text", "fx_source", { notNull: true }),
  col("fx_as_of", "timestamptz", "fx_as_of", { notNull: true }),
  col("source_payload_hash", "text", "source_payload_hash", { notNull: true }),
  col("score_input_hash", "text", "score_input_hash", { notNull: true }),
  col("score_conversion_at", "timestamptz", "score_conversion_at", {
    notNull: true,
  }),
  col("observed_at", "timestamptz", "observed_at", { notNull: true }),
  col("projection_version", "integer", "projection_version", { notNull: true }),
  col("event_kind", "text"),
  col("replay_generation", "integer"),
  ...tsCols(),
  col("version", "integer", "__v"),
];

const QUEST_CONVERSION_SCORE_STATES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("quest_id", "objectid_or_text"),
  col("conversion_id", "objectid_or_text"),
  col("canonical_provider_identity", "text"),
  col("user_id", "objectid_or_text"),
  col("projection_version", "integer"),
  col("status", "text", "status", { notNull: true }),
  col("classification", "text"),
  col("reason", "text"),
  col("score_active", "boolean"),
  col("frozen_score", "exact_decimal"),
  col("fx_currency", "text"),
  col("fx_rate_to_thb", "exact_decimal"),
  col("fx_source", "text"),
  col("fx_as_of", "timestamptz"),
  col("epoch", "integer"),
  col("merchant_id", "bigint"),
  col("source_payload_hash", "text"),
  col("score_input_hash", "text"),
  col("score_conversion_at", "timestamptz"),
  col("last_observed_at", "timestamptz"),
  col("source_transition_version", "integer"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("score_active_kind", "text"),
  col("score_active_raw", "jsonb"),
  col("source_payload_hash_kind", "text"),
  col("source_payload_hash_raw", "jsonb"),
  col("stored_absent_keys", "text[]"),
  col("stored_null_keys", "text[]"),
  col("extra", "jsonb"),
];

const QUEST_PROVISIONAL_SCORE_JOBS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("job_key", "text", "job_key", { notNull: true }),
  col("quest_id", "objectid_or_text"),
  col("conversion_id", "objectid_or_text"),
  col("source_payload_hash", "text"),
  col("observed_at", "timestamptz"),
  col("source_authoritative", "boolean"),
  col("source_transition_version", "integer"),
  col("status", "text"),
  col("attempts", "integer"),
  col("lease_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("lease_expires_at_stored", "boolean", "lease_expires_at", {
    notNull: true,
  }),
  col("available_at", "timestamptz"),
  col("available_at_stored", "boolean", "available_at", { notNull: true }),
  col("completed_at", "timestamptz"),
  col("last_error_code", "text"),
  ...tsCols(),
  col("version", "integer", "__v"),
];
function mapQuestProvisionalScoreJobsDoc(doc) {
  const row = standardMapper(
    "quest_provisional_score_jobs",
    QUEST_PROVISIONAL_SCORE_JOBS_COLS.filter(
      (c) =>
        c.name !== "lease_expires_at_stored" &&
        c.name !== "available_at_stored",
    ),
  )(doc);
  row.lease_expires_at_stored =
    hasOwn(doc, "lease_expires_at") && doc.lease_expires_at !== undefined;
  row.available_at_stored =
    hasOwn(doc, "available_at") && doc.available_at !== undefined;
  return row;
}

const QUEST_PROVISIONAL_SCORE_LEASES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("lease_key", "text"),
  col("owner_token", "text"),
  col("expires_at", "timestamptz"),
  col("expires_at_stored", "boolean", "expires_at", { notNull: true }),
  col("last_completed_at", "timestamptz"),
  col("last_completed_at_stored", "boolean", "last_completed_at", {
    notNull: true,
  }),
  col("point_scan_completed_at", "timestamptz"),
  col("last_completed_id", "objectid_or_text"),
  col("reconciliation_cursor_id", "objectid_or_text"),
  col("reconciliation_high_water_id", "objectid_or_text"),
  col("last_reconciliation_at", "timestamptz"),
  col("backoff_until", "timestamptz"),
  col("backoff_attempts", "integer"),
  col("last_error_code", "text"),
  col("fenced_writes", "integer"),
  col("version", "integer", "__v"),
  ...tsCols(),
];
function mapQuestProvisionalScoreLeasesDoc(doc) {
  const row = standardMapper(
    "quest_provisional_score_leases",
    QUEST_PROVISIONAL_SCORE_LEASES_COLS.filter(
      (c) =>
        c.name !== "expires_at_stored" && c.name !== "last_completed_at_stored",
    ),
  )(doc);
  row.expires_at_stored =
    hasOwn(doc, "expires_at") && doc.expires_at !== undefined;
  row.last_completed_at_stored =
    hasOwn(doc, "last_completed_at") && doc.last_completed_at !== undefined;
  return row;
}

const QUEST_USER_SCORE_PROJECTIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("quest_id", "objectid_or_text"),
  col("user_id", "objectid_or_text"),
  col("projection_version", "integer"),
  col("conversion_points", "exact_decimal", "conversion_points", {
    notNull: true,
  }),
  col("merchant_bonus_points", "exact_decimal"),
  col("threshold_bonus_points", "exact_decimal", "threshold_bonus_points", {
    notNull: true,
  }),
  col("referral_points", "exact_decimal", "referral_points", { notNull: true }),
  col("social_points", "exact_decimal", "social_points", { notNull: true }),
  col("score", "exact_decimal"),
  col("active_merchant_ids", "bigint[]", "active_merchant_ids", {
    notNull: true,
    defaultValue: [],
  }),
  col("source_high_water", "text", "source_high_water", { notNull: true }),
  col("point_source_high_water", "text", "point_source_high_water", {
    notNull: true,
  }),
  col("projected_at", "timestamptz"),
  col("version", "integer", "__v"),
  ...tsCols(),
];

const USER_ADMINS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("username", "text"),
  col("password", "text"),
  col("email", "text"),
  col("session_version", "bigint"),
  col("session_version_stored_null", "boolean"),
  col("role", "text"),
  col("role_stored_null", "boolean"),
  col("scope_kind", "text"),
  col("scope_region_ids", "text[]"),
  col("scope_country_codes", "text[]"),
  ...tsCols(),
  col("seq", "bigint", "_id", { identity: true }),
  col("session_version_text", "text"),
  col("extra", "jsonb"),
];
const USER_ADMINS_CUSTOM = new Set([
  "session_version",
  "session_version_stored_null",
  "session_version_text",
  "role",
  "role_stored_null",
  "scope_kind",
  "scope_region_ids",
  "scope_country_codes",
  "extra",
]);
const USER_ADMINS_DECLARED = new Set([
  "_id",
  "__v",
  "username",
  "password",
  "email",
  "session_version",
  "role",
  "scope",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
]);
function mapUserAdminsDoc(doc) {
  const row = standardMapper(
    "user_admins",
    USER_ADMINS_COLS.filter((c) => !USER_ADMINS_CUSTOM.has(c.name)),
  )(doc);
  if (!hasOwn(doc, "session_version") || doc.session_version === undefined) {
    row.session_version = null;
    row.session_version_stored_null = null;
    row.session_version_text = null;
  } else if (doc.session_version === null) {
    row.session_version = null;
    row.session_version_stored_null = true;
    row.session_version_text = null;
  } else if (
    typeof doc.session_version === "bigint" ||
    (typeof doc.session_version === "number" &&
      Number.isFinite(doc.session_version) &&
      Number.isInteger(doc.session_version))
  ) {
    row.session_version = toBigIntString(
      doc.session_version,
      "user_admins.session_version",
    );
    row.session_version_stored_null = null;
    row.session_version_text = null;
  } else {
    row.session_version = null;
    row.session_version_stored_null = null;
    row.session_version_text = String(doc.session_version);
  }

  if (!hasOwn(doc, "role") || doc.role === undefined) {
    row.role = null;
    row.role_stored_null = null;
  } else if (doc.role === null) {
    row.role = null;
    row.role_stored_null = true;
  } else {
    row.role = toText(doc.role, "user_admins.role");
    row.role_stored_null = null;
  }

  const extra = collectExtra(doc, USER_ADMINS_DECLARED, false);
  if (hasOwn(doc, "scope") && doc.scope !== undefined) {
    if (doc.scope === null) {
      row.scope_kind = null;
      row.scope_region_ids = null;
      row.scope_country_codes = null;
      extra.scope_stored_null = true;
    } else if (typeof doc.scope === "object") {
      const s = doc.scope;
      row.scope_kind =
        hasOwn(s, "kind") && s.kind !== undefined && s.kind !== null
          ? toText(s.kind, "user_admins.scope.kind")
          : null;
      const rIds = s.region_ids ?? s.regionIds;
      row.scope_region_ids =
        rIds !== undefined && rIds !== null
          ? toMixedIdArray(rIds, "user_admins.scope.region_ids")
          : null;
      const cCodes = s.country_codes ?? s.countryCodes;
      row.scope_country_codes =
        cCodes !== undefined && cCodes !== null
          ? toTextArray(cCodes, "user_admins.scope.country_codes")
          : null;
      const scopeDeclared = new Set([
        "kind",
        "region_ids",
        "regionIds",
        "country_codes",
        "countryCodes",
      ]);
      const scopeExtra = collectExtra(s, scopeDeclared, true);
      if (scopeExtra !== null) extra.scope = scopeExtra;
    } else {
      throw coded("InvalidScope", "InvalidScope:user_admins.scope");
    }
  } else {
    row.scope_kind = null;
    row.scope_region_ids = null;
    row.scope_country_codes = null;
  }
  row.extra = Object.keys(extra).length > 0 ? extra : null;
  return row;
}

function makeBannerCols(includeTarget) {
  const cols = [col("id", "objectid", "_id", { notNull: true })];
  if (includeTarget)
    cols.push(col("target", "text", "target", { notNull: true }));
  cols.push(col("start_date", "text"), col("end_date", "text"));
  for (let i = 1; i <= 5; i += 1) cols.push(col(`link_${i}`, "text"));
  for (let i = 1; i <= 5; i += 1) cols.push(col(`link_kind_${i}`, "text"));
  for (let i = 1; i <= 5; i += 1) cols.push(col(`image_${i}`, "text"));
  for (let i = 1; i <= 5; i += 1) cols.push(col(`enabled_${i}`, "boolean"));
  for (let i = 1; i <= 5; i += 1) cols.push(col(`start_date_${i}`, "text"));
  for (let i = 1; i <= 5; i += 1) cols.push(col(`end_date_${i}`, "text"));
  cols.push(
    col("market", "text"),
    col("market_kind", "text"),
    col("null_fields", "text[]"),
    col("extra", "jsonb"),
    col("version", "integer", "__v"),
    ...tsCols(),
    col("seq", "bigint", "_id", { identity: true }),
  );
  return cols;
}
function makeBannerMapper(tableName, cols, includeTarget) {
  const baseCols = cols.filter(
    (c) => !["market", "market_kind", "null_fields", "extra"].includes(c.name),
  );
  const nullCandidates = [
    "start_date",
    "end_date",
    "link_1",
    "link_2",
    "link_3",
    "link_4",
    "link_5",
    "link_kind_1",
    "link_kind_2",
    "link_kind_3",
    "link_kind_4",
    "link_kind_5",
    "image_1",
    "image_2",
    "image_3",
    "image_4",
    "image_5",
    "enabled_1",
    "enabled_2",
    "enabled_3",
    "enabled_4",
    "enabled_5",
    "start_date_1",
    "start_date_2",
    "start_date_3",
    "start_date_4",
    "start_date_5",
    "end_date_1",
    "end_date_2",
    "end_date_3",
    "end_date_4",
    "end_date_5",
  ];
  const declared = new Set([
    "_id",
    "__v",
    "market",
    ...(includeTarget ? ["target"] : []),
    "createdAt",
    "created_at",
    "updatedAt",
    "updated_at",
    ...nullCandidates,
  ]);
  const std = standardMapper(tableName, baseCols);
  return (doc) => {
    const row = std(doc);
    Object.assign(row, mapNullableMarketKind(doc));
    row.null_fields = mapNullFieldsArray(doc, nullCandidates);
    row.extra = collectExtra(doc, declared, true);
    return row;
  };
}
const ALL_BRAND_BANNERS_COLS = makeBannerCols(false);
const BANNERS_COLS = makeBannerCols(false);
const SPECIFIC_PAGE_BANNERS_COLS = makeBannerCols(true);

const LANDING_RAIL_CONFIGS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("rail_id", "text", "railId", { altMongoField: "rail_id", notNull: true }),
  col("market", "text"),
  col("market_kind", "text"),
  col("title", "text"),
  col("emoji", "text"),
  col("link", "text"),
  col("card_variant", "text", "cardVariant", { altMongoField: "card_variant" }),
  col("position", "double"),
  col("position_text", "text"),
  col("position_kind", "text"),
  col("enabled", "boolean"),
  col("enabled_text", "text"),
  col("enabled_kind", "text"),
  col("brands", "jsonb"),
  col("brands_desktop", "jsonb", "brandsDesktop", {
    altMongoField: "brands_desktop",
  }),
  col("brands_mobile", "jsonb", "brandsMobile", {
    altMongoField: "brands_mobile",
  }),
  col("null_fields", "text[]"),
  col("extra", "jsonb"),
  col("version", "integer", "__v"),
  ...tsCols(),
  col("seq", "bigint", "_id", { identity: true }),
];
const LANDING_RAIL_DECLARED = new Set([
  "_id",
  "__v",
  "railId",
  "rail_id",
  "market",
  "title",
  "emoji",
  "link",
  "cardVariant",
  "card_variant",
  "position",
  "enabled",
  "brands",
  "brandsDesktop",
  "brands_desktop",
  "brandsMobile",
  "brands_mobile",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
]);
function mapLandingRailConfigsDoc(doc) {
  const row = standardMapper(
    "landing_rail_configs",
    LANDING_RAIL_CONFIGS_COLS.filter(
      (c) =>
        ![
          "market",
          "market_kind",
          "position",
          "position_text",
          "position_kind",
          "enabled",
          "enabled_text",
          "enabled_kind",
          "null_fields",
          "extra",
        ].includes(c.name),
    ),
  )(doc);
  Object.assign(row, mapNullableMarketKind(doc));
  if (!hasOwn(doc, "position") || doc.position === undefined) {
    row.position = null;
    row.position_text = null;
    row.position_kind = null;
  } else if (doc.position === null) {
    row.position = null;
    row.position_text = null;
    row.position_kind = "null";
  } else if (typeof doc.position === "number") {
    row.position = toDoubleValue(doc.position, "landing_rail_configs.position");
    row.position_text = null;
    row.position_kind = "number";
  } else {
    row.position = null;
    row.position_text =
      typeof doc.position === "string"
        ? doc.position
        : JSON.stringify(convertBsonToJsonValue(doc.position));
    row.position_kind = "string";
  }

  if (!hasOwn(doc, "enabled") || doc.enabled === undefined) {
    row.enabled = null;
    row.enabled_text = null;
    row.enabled_kind = null;
  } else if (doc.enabled === null) {
    row.enabled = null;
    row.enabled_text = null;
    row.enabled_kind = "null";
  } else if (typeof doc.enabled === "boolean") {
    row.enabled = doc.enabled;
    row.enabled_text = null;
    row.enabled_kind = "boolean";
  } else {
    row.enabled = null;
    row.enabled_text =
      typeof doc.enabled === "string"
        ? doc.enabled
        : JSON.stringify(convertBsonToJsonValue(doc.enabled));
    row.enabled_kind = "string";
  }

  const lrNulls = [];
  for (const [mongoK, pgK] of [
    ["title", "title"],
    ["emoji", "emoji"],
    ["link", "link"],
    ["cardVariant", "card_variant"],
    ["card_variant", "card_variant"],
    ["brands", "brands"],
    ["brandsDesktop", "brands_desktop"],
    ["brands_desktop", "brands_desktop"],
    ["brandsMobile", "brands_mobile"],
    ["brands_mobile", "brands_mobile"],
  ]) {
    if (hasOwn(doc, mongoK) && doc[mongoK] === null && !lrNulls.includes(pgK)) {
      lrNulls.push(pgK);
    }
  }
  row.null_fields = lrNulls.length > 0 ? lrNulls : null;
  row.extra = collectExtra(doc, LANDING_RAIL_DECLARED, true);
  return row;
}

const TRACKING_TAPS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("occurred_at", "timestamptz"),
  col("flow", "text"),
  col("partner", "text"),
  col("user_id", "objectid_or_text"),
  col("offer_id", "double"),
  col("merchant_id", "double"),
  col("shop_id", "objectid_or_text"),
  col("countries", "text[]"),
  col("result", "text"),
  col("failure_code", "text"),
  col("http_status", "double"),
  col("upstream_status", "double"),
  col("latency_ms", "double"),
  col("client_platform", "text"),
  col("client_version", "text"),
  col("expires_at", "timestamptz"),
  col("retention_orders", "jsonb"),
  col("retention_hold", "boolean"),
  col("retention_version", "double"),
  col("client_platform_kind", "text"),
  col("client_platform_raw", "jsonb"),
  col("client_version_kind", "text"),
  col("client_version_raw", "jsonb"),
  col("extra", "jsonb"),
];

const SUPPORT_MESSAGES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("thread_id", "objectid_or_text"),
  col("channel", "text"),
  col("provider_message_id", "text"),
  col("provider_retry_key", "text"),
  col("direction", "text"),
  col("body", "text"),
  col("sent_by_admin_id", "text"),
  col("sent_by_admin_id_is_null", "boolean"),
  col("kind", "text"),
  col("kind_is_null", "boolean"),
  col("system_code", "text"),
  col("system_code_is_null", "boolean"),
  col("system_vars", "jsonb"),
  col("topic", "text"),
  col("topic_is_null", "boolean"),
  col("context_type", "text"),
  col("context_ref_id", "objectid_or_text"),
  col("context_is_null", "boolean"),
  col("snapshot_shop_name", "text"),
  col("snapshot_shop_name_is_null", "boolean"),
  col("snapshot_source_status", "text"),
  col("snapshot_source_status_is_null", "boolean"),
  col("snapshot_amount_minor", "bigint"),
  col("snapshot_amount_minor_is_null", "boolean"),
  col("snapshot_currency", "text"),
  col("snapshot_currency_is_null", "boolean"),
  col("snapshot_occurred_at", "timestamptz"),
  col("snapshot_occurred_at_is_null", "boolean"),
  col("snapshot_is_null", "boolean"),
  col("outcome", "text"),
  col("outcome_is_null", "boolean"),
  col("attachment_ids", "text[]"),
  col("attachment_ids_is_null", "boolean"),
  col("sender_display_name", "text"),
  col("sender_display_name_is_null", "boolean"),
  col("delivery_kind", "text"),
  col("delivery_kind_is_null", "boolean"),
  col("delivery_state", "text"),
  col("delivery_state_is_null", "boolean"),
  col("created_at", "timestamptz"),
  col("created_at_is_null", "boolean"),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
  }),
];
function mapSupportMessagesDoc(doc) {
  const row = {
    id: toObjectIdHex(doc._id, "support_messages._id"),
    thread_id: opt(doc.thread_id, toMixedIdText, "support_messages.thread_id"),
    channel: opt(doc.channel, toText, "support_messages.channel"),
    provider_message_id: opt(
      doc.provider_message_id,
      toText,
      "support_messages.provider_message_id",
    ),
    provider_retry_key: opt(
      doc.provider_retry_key,
      toText,
      "support_messages.provider_retry_key",
    ),
    direction: opt(doc.direction, toText, "support_messages.direction"),
    body: opt(doc.body, toText, "support_messages.body"),
    ...mapIsNullField(
      doc,
      "sent_by_admin_id",
      "sent_by_admin_id",
      "sent_by_admin_id_is_null",
      toText,
      "support_messages",
    ),
    ...mapIsNullField(
      doc,
      "kind",
      "kind",
      "kind_is_null",
      toText,
      "support_messages",
    ),
    ...mapIsNullField(
      doc,
      "system_code",
      "system_code",
      "system_code_is_null",
      toText,
      "support_messages",
    ),
    system_vars: mapNullableJsonbField(doc, "system_vars"),
    ...mapIsNullField(
      doc,
      "topic",
      "topic",
      "topic_is_null",
      toText,
      "support_messages",
    ),
    ...mapIsNullField(
      doc,
      "outcome",
      "outcome",
      "outcome_is_null",
      toText,
      "support_messages",
    ),
    ...mapIsNullField(
      doc,
      "attachment_ids",
      "attachment_ids",
      "attachment_ids_is_null",
      toTextArray,
      "support_messages",
    ),
    ...mapIsNullField(
      doc,
      "sender_display_name",
      "sender_display_name",
      "sender_display_name_is_null",
      toText,
      "support_messages",
    ),
    updated_at: opt(
      readFirstDefined(doc.updatedAt, doc.updated_at),
      toUtcIso,
      "support_messages.updatedAt",
    ),
  };

  const dkSrc = hasOwn(doc, "delivery_kind")
    ? doc
    : doc.delivery && typeof doc.delivery === "object"
      ? doc.delivery
      : {};
  const dkField = hasOwn(doc, "delivery_kind") ? "delivery_kind" : "kind";
  const dkRes = mapIsNullField(
    dkSrc,
    dkField,
    "delivery_kind",
    "delivery_kind_is_null",
    toText,
    "support_messages",
  );
  Object.assign(row, dkRes);

  const dsSrc = hasOwn(doc, "delivery_state")
    ? doc
    : doc.delivery && typeof doc.delivery === "object"
      ? doc.delivery
      : {};
  const dsField = hasOwn(doc, "delivery_state") ? "delivery_state" : "state";
  const dsRes = mapIsNullField(
    dsSrc,
    dsField,
    "delivery_state",
    "delivery_state_is_null",
    toText,
    "support_messages",
  );
  Object.assign(row, dsRes);

  const caField = hasOwn(doc, "createdAt") ? "createdAt" : "created_at";
  Object.assign(
    row,
    mapIsNullField(
      doc,
      caField,
      "created_at",
      "created_at_is_null",
      toUtcIso,
      "support_messages",
    ),
  );

  row.context_type = null;
  row.context_ref_id = null;
  row.context_is_null = null;
  row.snapshot_shop_name = null;
  row.snapshot_shop_name_is_null = null;
  row.snapshot_source_status = null;
  row.snapshot_source_status_is_null = null;
  row.snapshot_amount_minor = null;
  row.snapshot_amount_minor_is_null = null;
  row.snapshot_currency = null;
  row.snapshot_currency_is_null = null;
  row.snapshot_occurred_at = null;
  row.snapshot_occurred_at_is_null = null;
  row.snapshot_is_null = null;

  if (hasOwn(doc, "context") && doc.context !== undefined) {
    if (doc.context === null) {
      row.context_is_null = true;
    } else if (typeof doc.context === "object") {
      const ctx = doc.context;
      row.context_type = opt(ctx.type, toText, "support_messages.context.type");
      row.context_ref_id = opt(
        ctx.ref_id,
        toMixedIdText,
        "support_messages.context.ref_id",
      );
      if (hasOwn(ctx, "snapshot") && ctx.snapshot !== undefined) {
        if (ctx.snapshot === null) {
          row.snapshot_is_null = true;
        } else if (typeof ctx.snapshot === "object") {
          const sn = ctx.snapshot;
          Object.assign(
            row,
            mapIsNullField(
              sn,
              "shop_name",
              "snapshot_shop_name",
              "snapshot_shop_name_is_null",
              toText,
              "support_messages.context.snapshot",
            ),
          );
          Object.assign(
            row,
            mapIsNullField(
              sn,
              "source_status",
              "snapshot_source_status",
              "snapshot_source_status_is_null",
              toText,
              "support_messages.context.snapshot",
            ),
          );
          Object.assign(
            row,
            mapIsNullField(
              sn,
              "amount_minor",
              "snapshot_amount_minor",
              "snapshot_amount_minor_is_null",
              toBigIntString,
              "support_messages.context.snapshot",
            ),
          );
          Object.assign(
            row,
            mapIsNullField(
              sn,
              "currency",
              "snapshot_currency",
              "snapshot_currency_is_null",
              toText,
              "support_messages.context.snapshot",
            ),
          );
          Object.assign(
            row,
            mapIsNullField(
              sn,
              "occurred_at",
              "snapshot_occurred_at",
              "snapshot_occurred_at_is_null",
              toUtcIso,
              "support_messages.context.snapshot",
            ),
          );
        }
      }
    }
  }
  return row;
}

const SUPPORT_THREADS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("channel", "text"),
  col("channel_user_id", "text"),
  col("gogocash_user_id", "objectid_or_text"),
  col("gogocash_user_id_kind", "text"),
  col("gogocash_user_id_is_null", "boolean"),
  col("linked_how", "text"),
  col("linked_how_is_null", "boolean"),
  col("status", "text"),
  col("last_inbound_at", "timestamptz"),
  col("last_inbound_at_text", "text"),
  col("messaging_window_ends_at", "timestamptz"),
  col("last_message_at", "timestamptz"),
  col("last_message_at_is_null", "boolean"),
  col("member_last_read_at", "timestamptz"),
  col("member_last_read_at_is_null", "boolean"),
  col("member_last_read_id", "objectid_or_text"),
  col("member_last_read_id_is_null", "boolean"),
  col("staff_last_read_at", "timestamptz"),
  col("staff_last_read_at_is_null", "boolean"),
  col("last_member_push_at", "timestamptz"),
  col("last_member_push_at_is_null", "boolean"),
  col("last_auto_ack_at", "timestamptz"),
  col("last_auto_ack_at_text", "text"),
  col("last_auto_ack_at_is_null", "boolean"),
  col("closed_at", "timestamptz"),
  col("closed_at_is_null", "boolean"),
  col("closed_by_admin_id", "text"),
  col("closed_by_admin_id_is_null", "boolean"),
  col("resolved_via", "text"),
  col("resolved_via_is_null", "boolean"),
  col("csat_score", "text"),
  col("csat_reason", "text"),
  col("csat_at", "timestamptz"),
  col("csat_is_null", "boolean"),
  col("support_blocked_until", "timestamptz"),
  col("support_blocked_until_is_null", "boolean"),
  col("support_block_reason", "text"),
  col("support_block_at", "timestamptz"),
  col("support_block_by_admin_id", "text"),
  col("support_block_by_label", "text"),
  col("support_block_present", "boolean"),
  col("support_block_is_null", "boolean"),
  col("staff_marked_unread", "boolean"),
  col("staff_marked_unread_is_null", "boolean"),
  col("staff_following", "boolean"),
  col("staff_following_is_null", "boolean"),
  col("staff_alerts_muted", "boolean"),
  col("staff_alerts_muted_is_null", "boolean"),
  col("retain_until", "timestamptz"),
  col("assigned_admin_id", "text"),
  col("assigned_admin_id_is_null", "boolean"),
  ...tsCols(),
];
function mapSupportThreadsDoc(doc) {
  const row = {
    id: toObjectIdHex(doc._id, "support_threads._id"),
    channel: opt(doc.channel, toText, "support_threads.channel"),
    channel_user_id: opt(
      doc.channel_user_id,
      toText,
      "support_threads.channel_user_id",
    ),
    status: opt(doc.status, toText, "support_threads.status"),
    messaging_window_ends_at: opt(
      doc.messaging_window_ends_at,
      toUtcIso,
      "support_threads.messaging_window_ends_at",
    ),
    retain_until: opt(
      doc.retain_until,
      toUtcIso,
      "support_threads.retain_until",
    ),
    created_at: opt(
      readFirstDefined(doc.createdAt, doc.created_at),
      toUtcIso,
      "support_threads.createdAt",
    ),
    updated_at: opt(
      readFirstDefined(doc.updatedAt, doc.updated_at),
      toUtcIso,
      "support_threads.updatedAt",
    ),
    ...mapIsNullField(
      doc,
      "linked_how",
      "linked_how",
      "linked_how_is_null",
      toText,
      "support_threads",
    ),
    ...mapTimestampedDocField(
      doc,
      "last_inbound_at",
      "last_inbound_at",
      "last_inbound_at_text",
      null,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "last_message_at",
      "last_message_at",
      "last_message_at_is_null",
      toUtcIso,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "member_last_read_at",
      "member_last_read_at",
      "member_last_read_at_is_null",
      toUtcIso,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "member_last_read_id",
      "member_last_read_id",
      "member_last_read_id_is_null",
      toMixedIdText,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "staff_last_read_at",
      "staff_last_read_at",
      "staff_last_read_at_is_null",
      toUtcIso,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "last_member_push_at",
      "last_member_push_at",
      "last_member_push_at_is_null",
      toUtcIso,
      "support_threads",
    ),
    ...mapTimestampedDocField(
      doc,
      "last_auto_ack_at",
      "last_auto_ack_at",
      "last_auto_ack_at_text",
      "last_auto_ack_at_is_null",
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "closed_at",
      "closed_at",
      "closed_at_is_null",
      toUtcIso,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "closed_by_admin_id",
      "closed_by_admin_id",
      "closed_by_admin_id_is_null",
      toText,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "resolved_via",
      "resolved_via",
      "resolved_via_is_null",
      toText,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "support_blocked_until",
      "support_blocked_until",
      "support_blocked_until_is_null",
      toUtcIso,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "staff_marked_unread",
      "staff_marked_unread",
      "staff_marked_unread_is_null",
      toBool,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "staff_following",
      "staff_following",
      "staff_following_is_null",
      toBool,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "staff_alerts_muted",
      "staff_alerts_muted",
      "staff_alerts_muted_is_null",
      toBool,
      "support_threads",
    ),
    ...mapIsNullField(
      doc,
      "assigned_admin_id",
      "assigned_admin_id",
      "assigned_admin_id_is_null",
      toText,
      "support_threads",
    ),
  };
  if (!hasOwn(doc, "gogocash_user_id") || doc.gogocash_user_id === undefined) {
    row.gogocash_user_id = null;
    row.gogocash_user_id_kind = null;
    row.gogocash_user_id_is_null = null;
  } else if (doc.gogocash_user_id === null) {
    row.gogocash_user_id = null;
    row.gogocash_user_id_kind = null;
    row.gogocash_user_id_is_null = true;
  } else {
    const mu = mapMixedUserId(
      doc.gogocash_user_id,
      "support_threads.gogocash_user_id",
    );
    row.gogocash_user_id = mu.value;
    row.gogocash_user_id_kind = mu.kind;
    row.gogocash_user_id_is_null = null;
  }

  row.csat_score = null;
  row.csat_reason = null;
  row.csat_at = null;
  row.csat_is_null = null;
  if (hasOwn(doc, "csat") && doc.csat !== undefined) {
    if (doc.csat === null) {
      row.csat_is_null = true;
    } else if (typeof doc.csat === "object") {
      row.csat_score = opt(
        doc.csat.score,
        toText,
        "support_threads.csat.score",
      );
      row.csat_reason = opt(
        doc.csat.reason,
        toText,
        "support_threads.csat.reason",
      );
      row.csat_at = opt(doc.csat.at, toUtcIso, "support_threads.csat.at");
    }
  }

  row.support_block_reason = null;
  row.support_block_at = null;
  row.support_block_by_admin_id = null;
  row.support_block_by_label = null;
  row.support_block_present = null;
  row.support_block_is_null = null;
  if (hasOwn(doc, "support_block") && doc.support_block !== undefined) {
    row.support_block_present = true;
    if (doc.support_block === null) {
      row.support_block_is_null = true;
    } else if (typeof doc.support_block === "object") {
      row.support_block_reason = opt(
        doc.support_block.reason,
        toText,
        "support_threads.support_block.reason",
      );
      row.support_block_at = opt(
        doc.support_block.at,
        toUtcIso,
        "support_threads.support_block.at",
      );
      row.support_block_by_admin_id = opt(
        doc.support_block.by_admin_id,
        toText,
        "support_threads.support_block.by_admin_id",
      );
      row.support_block_by_label = opt(
        doc.support_block.by_label,
        toText,
        "support_threads.support_block.by_label",
      );
    }
  }
  return row;
}

const AFFILIATE_MINT_RESERVATIONS_COLS = [
  col("id", "objectid_or_text", "_id", { notNull: true }),
  col("source", "text"),
  col("source_kind", "text"),
  col("source_raw", "jsonb"),
  col("user_id", "objectid_or_text"),
  col("user_id_kind", "text"),
  col("user_id_raw", "jsonb"),
  col("offer_id", "exact_decimal"),
  col("offer_id_kind", "text"),
  col("offer_id_raw", "jsonb"),
  col("merchant_id", "exact_decimal"),
  col("merchant_id_kind", "text"),
  col("merchant_id_raw", "jsonb"),
  col("destination_hash", "text"),
  col("destination_hash_kind", "text"),
  col("destination_hash_raw", "jsonb"),
  col("destination_url", "text"),
  col("destination_url_kind", "text"),
  col("destination_url_raw", "jsonb"),
  col("status", "text"),
  col("owner_token", "text"),
  col("attempt_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("lease_expires_at_kind", "text"),
  col("lease_expires_at_raw", "jsonb"),
  col("provider_started_at", "timestamptz"),
  col("provider_started_at_kind", "text"),
  col("provider_started_at_raw", "jsonb"),
  col("provider_succeeded_at", "timestamptz"),
  col("provider_rejected_at", "timestamptz"),
  col("provider_status_code", "integer"),
  col("provider_status_code_kind", "text"),
  col("provider_status_code_raw", "jsonb"),
  col("committed_at", "timestamptz"),
  col("pre_mint_failed_at", "timestamptz"),
  col("failure_code", "text"),
  col("tracked_deeplink", "text"),
  col("tracked_deeplink_kind", "text"),
  col("tracked_deeplink_raw", "jsonb"),
  col("expires_at", "timestamptz"),
  ...tsCols(),
  col("ops_alerted_at", "timestamptz"),
  col("extra", "jsonb"),
];
const AMR_VPKR_FIELDS = [
  ["source", toText],
  ["user_id", toMixedIdText],
  ["offer_id", serializeExactDecimal],
  ["merchant_id", serializeExactDecimal],
  ["destination_hash", toText],
  ["destination_url", toText],
  ["lease_expires_at", toUtcIso],
  ["provider_started_at", toUtcIso],
  ["provider_status_code", toInt32],
  ["tracked_deeplink", toText],
];
const AMR_VPKR_COLS = new Set(
  AMR_VPKR_FIELDS.flatMap(([f]) => [f, `${f}_kind`, `${f}_raw`]),
);
function mapAffiliateMintReservationsDoc(doc) {
  const row = standardMapper(
    "affiliate_mint_reservations",
    AFFILIATE_MINT_RESERVATIONS_COLS.filter((c) => !AMR_VPKR_COLS.has(c.name)),
  )(doc);
  for (const [field, mapper] of AMR_VPKR_FIELDS) {
    Object.assign(
      row,
      mapValuePresenceKindRaw(
        doc,
        field,
        field,
        mapper,
        "affiliate_mint_reservations",
      ),
    );
  }
  return row;
}

const PARTNER_FEED_BASELINES_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("last_good_count", "double"),
  col("last_good_at", "timestamptz"),
  col("last_refused_count", "double"),
  col("last_refused_at", "timestamptz"),
  col("last_refused_why", "text"),
  col("accepted_count", "double"),
  col("accepted_previous_count", "double"),
  col("accepted_refused_at", "timestamptz"),
  col("accepted_at", "timestamptz"),
  col("accepted_by_id", "text"),
  col("accepted_by_label", "text"),
  col("accepted_reason", "text"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("raw_fields", "jsonb"),
];
const PFB_DECLARED = new Set([
  "_id",
  "__v",
  ...PARTNER_FEED_BASELINES_COLS.map((c) => c.mongoField).filter(
    (k) => k !== "raw_fields",
  ),
  "created_at",
  "updated_at",
]);
function mapPartnerFeedBaselinesDoc(doc) {
  const row = {
    id: toText(doc._id, "partner_feed_baselines._id"),
    version: opt(doc.__v, toInt32, "partner_feed_baselines.__v"),
  };
  const rawFields = collectExtra(doc, PFB_DECLARED, false);
  const dateFields = [
    ["last_good_at", ["last_good_at"]],
    ["last_refused_at", ["last_refused_at"]],
    ["accepted_refused_at", ["accepted_refused_at"]],
    ["accepted_at", ["accepted_at"]],
    ["created_at", ["createdAt", "created_at"]],
    ["updated_at", ["updatedAt", "updated_at"]],
  ];
  for (const [pgCol, candidates] of dateFields) {
    const key = candidates.find((k) => hasOwn(doc, k) && doc[k] !== undefined);
    if (!key) {
      row[pgCol] = null;
    } else if (doc[key] === null) {
      row[pgCol] = null;
      rawFields[key] = null;
    } else if (doc[key] instanceof Date) {
      row[pgCol] = toUtcIso(doc[key], `partner_feed_baselines.${key}`);
    } else {
      row[pgCol] = null;
      rawFields[key] = convertBsonToJsonValue(doc[key]);
    }
  }
  const simpleCols = [
    ["last_good_count", toDoubleValue],
    ["last_refused_count", toDoubleValue],
    ["last_refused_why", toText],
    ["accepted_count", toDoubleValue],
    ["accepted_previous_count", toDoubleValue],
    ["accepted_by_id", toText],
    ["accepted_by_label", toText],
    ["accepted_reason", toText],
  ];
  for (const [k, mapper] of simpleCols) {
    if (!hasOwn(doc, k) || doc[k] === undefined) {
      row[k] = null;
    } else if (doc[k] === null) {
      row[k] = null;
      rawFields[k] = null;
    } else {
      row[k] = mapper(doc[k], `partner_feed_baselines.${k}`);
    }
  }
  row.raw_fields = Object.keys(rawFields).length > 0 ? rawFields : null;
  return row;
}

const NOTIFICATION_CAMPAIGNS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("name", "text"),
  col("market", "text"),
  col("status", "text"),
  col("copy", "jsonb"),
  col("audience", "jsonb"),
  col("channels", "text[]"),
  col("path", "text"),
  col("scheduled_at", "timestamptz"),
  col("scheduled_at_is_null", "boolean"),
  col("scheduled_recipient_count", "exact_decimal"),
  col("schedule_actual_recipient_count", "bigint"),
  col("schedule_review_reason", "text"),
  col("schedule_lease_token", "text"),
  col("schedule_lease_expires_at", "timestamptz"),
  col("schedule_lease_expires_at_is_null", "boolean"),
  col("schedule_attempts", "bigint"),
  col("send_token", "text"),
  col("send_started_at", "timestamptz"),
  col("send_started_at_is_null", "boolean"),
  col("sent_at", "timestamptz"),
  col("sent_at_is_null", "boolean"),
  col("cancelled_at", "timestamptz"),
  col("cancelled_at_is_null", "boolean"),
  col("recipient_count", "bigint"),
  col("dispatched_count", "bigint"),
  col("sent_by", "text"),
  col("category", "text"),
  col("expires_at", "timestamptz"),
  col("retracted_at", "timestamptz"),
  col("retracted_at_is_null", "boolean"),
  col("retracted_by", "text"),
  col("retract_reason", "text"),
  col("created_by", "text"),
  col("updated_by", "text"),
  col("approved_by", "text"),
  col("approved_at", "timestamptz"),
  col("approved_content_hash", "text"),
  col("send_back_note", "text"),
  col("send_back_by", "text"),
  col("send_back_at", "timestamptz"),
  col("approval_required", "boolean"),
  col("audience_audit", "jsonb"),
  ...tsCols(),
  col("version", "integer", "__v"),
];
const NC_IS_NULL_FIELDS = [
  "scheduled_at",
  "schedule_lease_expires_at",
  "send_started_at",
  "sent_at",
  "cancelled_at",
  "retracted_at",
];
const NC_CUSTOM = new Set([
  ...NC_IS_NULL_FIELDS.flatMap((f) => [f, `${f}_is_null`]),
  "send_back_note",
  "send_back_by",
  "send_back_at",
]);
function mapNotificationCampaignsDoc(doc) {
  const row = standardMapper(
    "notification_campaigns",
    NOTIFICATION_CAMPAIGNS_COLS.filter((c) => !NC_CUSTOM.has(c.name)),
  )(doc);
  for (const field of NC_IS_NULL_FIELDS) {
    Object.assign(
      row,
      mapIsNullField(
        doc,
        field,
        field,
        `${field}_is_null`,
        toUtcIso,
        "notification_campaigns",
      ),
    );
  }
  row.send_back_note = opt(
    readFirstDefined(doc.send_back?.note, doc.send_back_note),
    toText,
    "notification_campaigns.send_back.note",
  );
  row.send_back_by = opt(
    readFirstDefined(doc.send_back?.by, doc.send_back_by),
    toText,
    "notification_campaigns.send_back.by",
  );
  row.send_back_at = opt(
    readFirstDefined(doc.send_back?.at, doc.send_back_at),
    toUtcIso,
    "notification_campaigns.send_back.at",
  );
  return row;
}

const GOGOSENSE_ACTIVATION_EVENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text"),
  col("user_id_kind", "text"),
  col("detection_event_id", "objectid_or_text"),
  col("merchant_id", "text"),
  col("offer_id", "double"),
  col("network_merchant_id", "double"),
  col("provider_offer_id", "double"),
  col("provider_offer_id_text", "text"),
  col("provider_merchant_id", "double"),
  col("catalog_offer_id", "bigint"),
  col("catalog_offer_source", "text"),
  col("catalog_max_cap", "exact_decimal"),
  col("catalog_currency", "text"),
  col("catalog_policy_version", "bigint"),
  col("tracking_days", "integer"),
  col("confirm_days", "integer"),
  col("retention_days", "integer"),
  col("source", "text"),
  col("deeplink", "text"),
  col("expires_at", "timestamptz"),
  col("expires_at_kind", "text"),
  col("expires_at_text", "text"),
  col("null_fields", "text[]"),
  col("extra", "jsonb"),
  col("version", "integer", "__v"),
  ...tsCols(),
];
const GAE_NULL_CANDIDATES = [
  "detection_event_id",
  "offer_id",
  "provider_offer_id",
  "source",
];
const GAE_DECLARED = new Set([
  "_id",
  "__v",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
  "user_id",
  "detection_event_id",
  "merchant_id",
  "offer_id",
  "network_merchant_id",
  "provider_offer_id",
  "provider_merchant_id",
  "catalog_offer_id",
  "catalog_offer_source",
  "catalog_max_cap",
  "catalog_currency",
  "catalog_policy_version",
  "tracking_days",
  "confirm_days",
  "retention_days",
  "source",
  "deeplink",
  "expires_at",
]);
const GAE_CUSTOM = new Set([
  "user_id",
  "user_id_kind",
  "provider_offer_id",
  "provider_offer_id_text",
  "expires_at",
  "expires_at_kind",
  "expires_at_text",
  "null_fields",
  "extra",
]);
function mapGogosenseActivationEventsDoc(doc) {
  const row = standardMapper(
    "gogosense_activation_events",
    GOGOSENSE_ACTIVATION_EVENTS_COLS.filter((c) => !GAE_CUSTOM.has(c.name)),
  )(doc);
  const mu = mapMixedUserId(doc.user_id, "gogosense_activation_events.user_id");
  row.user_id = mu.value;
  row.user_id_kind = mu.kind;

  if (
    !hasOwn(doc, "provider_offer_id") ||
    doc.provider_offer_id === undefined ||
    doc.provider_offer_id === null
  ) {
    row.provider_offer_id = null;
    row.provider_offer_id_text = null;
  } else if (typeof doc.provider_offer_id === "string") {
    row.provider_offer_id = null;
    row.provider_offer_id_text = doc.provider_offer_id;
  } else {
    row.provider_offer_id = toDoubleValue(
      doc.provider_offer_id,
      "gogosense_activation_events.provider_offer_id",
    );
    row.provider_offer_id_text = null;
  }

  if (!hasOwn(doc, "expires_at") || doc.expires_at === undefined) {
    row.expires_at = null;
    row.expires_at_kind = null;
    row.expires_at_text = null;
  } else if (doc.expires_at === null) {
    row.expires_at = null;
    row.expires_at_kind = "null";
    row.expires_at_text = null;
  } else if (typeof doc.expires_at === "string") {
    row.expires_at = null;
    row.expires_at_kind = "text";
    row.expires_at_text = doc.expires_at;
  } else {
    row.expires_at = toUtcIso(
      doc.expires_at,
      "gogosense_activation_events.expires_at",
    );
    row.expires_at_kind = "date";
    row.expires_at_text = null;
  }

  row.null_fields = mapNullFieldsArray(doc, GAE_NULL_CANDIDATES);
  row.extra = collectExtra(doc, GAE_DECLARED, true);
  return row;
}

const GOGOSENSE_DETECTION_EVENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("detection_method", "text", "detection_method", { notNull: true }),
  col("merchant_id", "text"),
  col("merchant_name", "text"),
  col("brand_slug", "text"),
  col("offer_id", "double"),
  col("network_merchant_id", "double"),
  col("cashback_rate", "text"),
  col("confidence_score", "exact_decimal"),
  col("matched", "boolean"),
  col("package_name", "text"),
  col("url", "text"),
  col("notification_text", "text"),
  col("screenshot_job_id", "objectid_or_text"),
  col("observed_at", "timestamptz"),
  col("platform", "text"),
  col("app_version", "text"),
  col("recommended_action", "text", "recommended_action", { notNull: true }),
  col("expires_at", "timestamptz"),
  col("null_fields", "text[]"),
  col("version", "integer", "__v"),
  ...tsCols(),
];
const GDE_NULL_CANDIDATES = [
  "observed_at",
  "expires_at",
  "package_name",
  "url",
  "notification_text",
  "screenshot_job_id",
  "app_version",
];
function mapGogosenseDetectionEventsDoc(doc) {
  const row = standardMapper(
    "gogosense_detection_events",
    GOGOSENSE_DETECTION_EVENTS_COLS.filter((c) => c.name !== "null_fields"),
  )(doc);
  row.null_fields = mapNullFieldsArray(doc, GDE_NULL_CANDIDATES);
  return row;
}

const GOGOSENSE_MERCHANTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("merchant_id", "text", "merchant_id", { notNull: true }),
  col("brand_id", "objectid_or_text", "brand_id", { notNull: true }),
  col("brand_slug", "text", "brand_slug", { notNull: true }),
  col("merchant_name", "text", "merchant_name", { notNull: true }),
  col("android_packages", "text[]"),
  col("domains", "text[]"),
  col("offer_id", "double"),
  col("network_merchant_id", "double"),
  col("cashback_rate", "text"),
  col("affiliate_network", "text"),
  col("supported_platforms", "text[]"),
  col("enabled", "boolean"),
  col("confidence_threshold", "exact_decimal"),
  col("supply_status", "text"),
  col("supply_blocker", "text"),
  col("version", "integer", "__v"),
  ...tsCols(),
];

const GOGOSENSE_SCREENSHOT_JOBS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("status", "text"),
  col("upload_url", "text"),
  col("extracted_text", "text"),
  col("merchant_id", "text"),
  col("confidence_score", "exact_decimal"),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  col("version", "integer", "__v"),
  ...tsCols(),
];

const GOGOSENSE_USER_SETTINGS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("user_id_kind", "text", "user_id", { notNull: true }),
  col("enabled", "boolean"),
  col("enabled_present", "boolean", "enabled", { notNull: true }),
  col("usage_stats_enabled", "boolean"),
  col("usage_stats_enabled_present", "boolean", "usage_stats_enabled", {
    notNull: true,
  }),
  col("notification_listener_enabled", "boolean"),
  col(
    "notification_listener_enabled_present",
    "boolean",
    "notification_listener_enabled",
    { notNull: true },
  ),
  col("screenshot_recovery_enabled", "boolean"),
  col(
    "screenshot_recovery_enabled_present",
    "boolean",
    "screenshot_recovery_enabled",
    { notNull: true },
  ),
  col("background_prompts_enabled", "boolean"),
  col(
    "background_prompts_enabled_present",
    "boolean",
    "background_prompts_enabled",
    { notNull: true },
  ),
  col("extra", "jsonb"),
  col("version", "integer", "__v"),
  ...tsCols(),
  col("stored_absent_keys", "text[]"),
];
const GUS_PRESENCE_FIELDS = [
  "enabled",
  "usage_stats_enabled",
  "notification_listener_enabled",
  "screenshot_recovery_enabled",
  "background_prompts_enabled",
];
const GUS_DECLARED = new Set([
  "_id",
  "__v",
  "user_id",
  ...GUS_PRESENCE_FIELDS,
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
]);
function mapGogosenseUserSettingsDoc(doc) {
  const mu = mapMixedUserId(
    requireVal(doc.user_id, "gogosense_user_settings.user_id"),
    "gogosense_user_settings.user_id",
  );
  const row = {
    id: toObjectIdHex(doc._id, "gogosense_user_settings._id"),
    user_id: mu.value,
    user_id_kind: mu.kind,
    version: opt(doc.__v, toInt32, "gogosense_user_settings.__v"),
    created_at: opt(
      readFirstDefined(doc.createdAt, doc.created_at),
      toUtcIso,
      "gogosense_user_settings.createdAt",
    ),
    updated_at: opt(
      readFirstDefined(doc.updatedAt, doc.updated_at),
      toUtcIso,
      "gogosense_user_settings.updatedAt",
    ),
  };
  for (const field of GUS_PRESENCE_FIELDS) {
    Object.assign(
      row,
      mapPresenceField(
        doc,
        field,
        field,
        `${field}_present`,
        toBool,
        "gogosense_user_settings",
      ),
    );
  }
  row.extra = collectExtra(doc, GUS_DECLARED, true);
  row.stored_absent_keys = opt(
    doc.stored_absent_keys,
    toTextArray,
    "gogosense_user_settings.stored_absent_keys",
  );
  return row;
}

const LEGAL_DOCUMENT_REVISIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("slug", "text", "slug", { notNull: true }),
  col("type", "text", "type", { notNull: true }),
  col("title", "text"),
  col("title_kind", "text", "title", { notNull: true }),
  col("title_number", "jsonb"),
  col("version", "text", "version", { notNull: true }),
  col("effective_at", "timestamptz"),
  col("effective_at_kind", "text", "effective_at", { notNull: true }),
  col("effective_at_text", "text"),
  col("markdown", "text", "markdown", { notNull: true }),
  col("content_sha256", "text", "content_sha256", { notNull: true }),
  col("publication_status", "text", "publication_status", { notNull: true }),
  col("revision", "integer", "revision", { notNull: true, defaultValue: 0 }),
  col("navigation", "jsonb", "navigation", { notNull: true }),
  col("created_by", "text"),
  col("updated_by", "text"),
  col("published_at", "timestamptz"),
  col("published_by", "text"),
  col("publish_request_key", "text"),
  col("publish_payload_hash", "text"),
  col("cancelled_at", "timestamptz"),
  col("cancelled_by", "text"),
  col("cancellation_reason", "text"),
  col("mongo_version", "integer", "__v"),
  ...tsCols(),
  col("write_order", "bigint", "_id", { notNull: true, identity: true }),
];
const LDR_CUSTOM = new Set([
  "title",
  "title_kind",
  "title_number",
  "effective_at",
  "effective_at_kind",
  "effective_at_text",
]);
function mapLegalDocumentRevisionsDoc(doc) {
  const row = standardMapper(
    "legal_document_revisions",
    LEGAL_DOCUMENT_REVISIONS_COLS.filter((c) => !LDR_CUSTOM.has(c.name)),
  )(doc);
  if (typeof doc.title === "number") {
    row.title = null;
    row.title_kind = "number";
    row.title_number = doc.title;
  } else {
    row.title = opt(doc.title, toText, "legal_document_revisions.title");
    row.title_kind = "string";
    row.title_number = null;
  }
  if (typeof doc.effective_at === "string") {
    row.effective_at = null;
    row.effective_at_kind = "string";
    row.effective_at_text = doc.effective_at;
  } else {
    row.effective_at = opt(
      doc.effective_at,
      toUtcIso,
      "legal_document_revisions.effective_at",
    );
    row.effective_at_kind = "date";
    row.effective_at_text = null;
  }
  return row;
}

const LEGAL_DOCUMENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("slug", "text", "slug", { notNull: true }),
  col("type", "text", "type", { notNull: true }),
  col("singleton_key", "text"),
  col("market", "text"),
  col("revision", "integer", "revision", { notNull: true, defaultValue: 0 }),
  col("archived_at", "timestamptz"),
  col("archived_at_is_null", "boolean"),
  col("archived_by", "text"),
  col("mongo_version", "integer", "__v"),
  ...tsCols(),
];
function mapLegalDocumentsDoc(doc) {
  const row = standardMapper(
    "legal_documents",
    LEGAL_DOCUMENTS_COLS.filter(
      (c) => c.name !== "archived_at" && c.name !== "archived_at_is_null",
    ),
  )(doc);
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "archived_at",
      "archived_at",
      "archived_at_is_null",
      toUtcIso,
      "legal_documents",
    ),
  );
  return row;
}

const FLASH_SALE_MARKET_LOCKS_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("rev", "double", "rev", { notNull: true }),
];

// 2) DDL Batch 1 (0043..0046)

const ADMIN_LOGIN_FAILURES_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("account", "text"),
  col("failures", "integer", "failures", { notNull: true }),
  col("locked_until", "timestamptz"),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  col("extra", "jsonb"),
];
const ALF_DECLARED = new Set([
  "_id",
  "__v",
  "account",
  "failures",
  "locked_until",
  "expires_at",
]);
function mapAdminLoginFailuresDoc(doc) {
  const row = standardMapper(
    "admin_login_failures",
    ADMIN_LOGIN_FAILURES_COLS.filter((c) => c.name !== "extra"),
  )(doc);
  row.extra = collectExtra(doc, ALF_DECLARED, true);
  return row;
}

const ADMIN_SECURITY_LOCKS_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("sequence", "bigint", "sequence", { notNull: true }),
];

const TOP_BRAND_CONFIGS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("market", "text"),
  col("market_is_null", "boolean"),
  col("brands", "jsonb"),
  col("brands_desktop", "jsonb", "brandsDesktop", {
    altMongoField: "brands_desktop",
  }),
  col("brands_mobile", "jsonb", "brandsMobile", {
    altMongoField: "brands_mobile",
  }),
  col("extra", "jsonb"),
  col("version", "integer", "__v"),
  ...tsCols(),
];
const TBC_DECLARED = new Set([
  "_id",
  "__v",
  "market",
  "brands",
  "brandsDesktop",
  "brands_desktop",
  "brandsMobile",
  "brands_mobile",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
]);
function mapTopBrandConfigsDoc(doc) {
  const row = standardMapper(
    "top_brand_configs",
    TOP_BRAND_CONFIGS_COLS.filter(
      (c) => !["market", "market_is_null", "extra"].includes(c.name),
    ),
  )(doc);
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "market",
      "market",
      "market_is_null",
      toText,
      "top_brand_configs",
    ),
  );
  row.extra = collectExtra(doc, TBC_DECLARED, true);
  return row;
}

const ADMIN_REGIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("slug", "text", "slug", { notNull: true }),
  col("label", "text", "label", { notNull: true }),
  col("country_codes", "text[]", "countryCodes", {
    altMongoField: "country_codes",
    notNull: true,
  }),
  ...tsCols(),
];

const COUNTRIES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("iso2", "text", "iso2", { notNull: true }),
  col("name", "text", "name", { notNull: true }),
  col("timezone", "text", "timezone", { notNull: true }),
  col("locale_ids", "text[]", "locale_ids", { notNull: true }),
  col("payout_rails", "text[]", "payout_rails", { notNull: true }),
  col("fee_lane", "text", "fee_lane", { notNull: true }),
  col("updated_at", "timestamptz", "updated_at", {
    altMongoField: "updatedAt",
    notNull: true,
  }),
  col("updated_by", "text", "updated_by", { notNull: true }),
];

const FLOATING_WIDGET_SETS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("key", "text", "key", { notNull: true }),
  col("market", "text"),
  col("widgets", "jsonb", "widgets", { notNull: true }),
  ...tsCols(),
];

const PRODUCT_ACCESS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("product", "text", "product", { notNull: true }),
  col("mode", "text", "mode", { notNull: true }),
  col("updated_by", "text", "updated_by", { notNull: true }),
  ...tsCols(),
];

const PRODUCT_ACCESS_GRANTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("product", "text", "product", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("granted_by", "text", "granted_by", { notNull: true }),
  ...tsCols(),
];

const PROGRAMME_RULES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("source", "text", "source", { notNull: true }),
  col("programme_id", "text", "programme_id", { notNull: true }),
  col("kind", "text", "kind", { notNull: true }),
  col("sequence", "integer", "sequence", { notNull: true }),
  col("allowed_methods", "text[]", "allowed_methods", { notNull: true }),
  col("prohibited_methods", "text[]", "prohibited_methods", { notNull: true }),
  col("status", "text", "cashback", { altMongoField: "status", notNull: true }),
  col("recorded_at", "timestamptz", "recorded_at", { notNull: true }),
  col("programme_name", "text"),
  col("terms_hash", "text"),
  col("terms_text", "text"),
  col("parse_status", "text"),
  col("offer_ref", "objectid_or_text"),
  col("source_url", "text"),
  col("checked_on", "timestamptz"),
  col("note", "text"),
  col("recorded_by_id", "objectid_or_text"),
  col("recorded_by_label", "text"),
  col("against_terms_hash", "text"),
  col("contradicts_partner_terms", "boolean"),
];

const TERMS_ACCEPTANCES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("version", "text", "version"),
  col("content_sha256", "text", "content_sha256"),
  col("accepted_at", "timestamptz", "accepted_at"),
  col("source", "text"),
  col("user_id_kind", "text"),
  col("stored_absent_keys", "text[]"),
  col("stored_null_keys", "text[]"),
  col("extra", "jsonb"),
];

const TERMS_DECISIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("version", "text", "version"),
  col("content_sha256", "text", "content_sha256"),
  col("decision", "text", "decision"),
  col("decided_at", "timestamptz", "decided_at"),
  col("source", "text", "source"),
  col("user_id_kind", "text"),
  col("stored_absent_keys", "text[]"),
  col("stored_null_keys", "text[]"),
  col("extra", "jsonb"),
];

const DATA_EXPORT_CLAIMS_COLS = [
  col("id", "objectid_or_text", "_id", { notNull: true }),
  col("claimed_at", "timestamptz", "claimedAt", {
    altMongoField: "claimed_at",
    notNull: true,
  }),
  col("token", "text", "token", { notNull: true }),
];

const MYCASHBACK_CLAIM_OTPS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "userId", {
    altMongoField: "user_id",
    notNull: true,
  }),
  col("channel", "text", "channel", { notNull: true }),
  col("target", "text", "target", { notNull: true }),
  col("delivery_email", "text", "deliveryEmail", {
    altMongoField: "delivery_email",
  }),
  col("otp_hash", "text", "otpHash", {
    altMongoField: "otp_hash",
    notNull: true,
  }),
  col("expires_at", "timestamptz", "expiresAt", {
    altMongoField: "expires_at",
    notNull: true,
  }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("verified", "boolean", "verified", { notNull: true }),
  col("linked_mycashback_ids", "objectid_or_text[]", "linkedMyCashbackIds", {
    altMongoField: "linked_mycashback_ids",
    notNull: true,
    defaultValue: [],
  }),
  col(
    "conflicted_mycashback_ids",
    "objectid_or_text[]",
    "conflictedMyCashbackIds",
    {
      altMongoField: "conflicted_mycashback_ids",
      notNull: true,
      defaultValue: [],
    },
  ),
  col("verified_at", "timestamptz", "verifiedAt", {
    altMongoField: "verified_at",
  }),
  ...tsCols(),
];

const NOTIFICATION_DELIVERIES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id"),
  col("event_key", "text", "event_key"),
  col("channel", "text", "channel", { notNull: true }),
  col("idempotency_key", "text", "idempotency_key"),
  col("status", "text", "status"),
  col("skip_reason", "text"),
  col("undeliverable_reason", "text"),
  col("provider_message_id", "text"),
  col("sent_at", "timestamptz"),
  col("provider_error_kind", "text"),
  col("vars", "jsonb"),
  col("provider_outcome", "jsonb"),
  col("provider_outcome_is_null", "boolean"),
  ...tsCols(),
  col("stored_absent_keys", "text[]"),
  col("stored_null_keys", "text[]"),
  col("extra", "jsonb"),
];

function mapNotificationDeliveriesDoc(doc) {
  const row = standardMapper(
    "notification_deliveries",
    NOTIFICATION_DELIVERIES_COLS.filter(
      (c) =>
        c.name !== "provider_outcome" && c.name !== "provider_outcome_is_null",
    ),
  )(doc);
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "provider_outcome",
      "provider_outcome",
      "provider_outcome_is_null",
      convertBsonToJsonValue,
      "notification_deliveries",
    ),
  );
  return row;
}

const NOTIFICATION_PREFERENCES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("email_enabled", "boolean", "email_enabled", { notNull: true }),
  col("line_enabled", "boolean", "line_enabled", { notNull: true }),
  col("push_enabled", "boolean", "push_enabled", { notNull: true }),
  col("marketing_in_app_enabled", "boolean"),
  ...tsCols(),
];

const PUSH_DEVICES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("transport", "text", "transport", { notNull: true }),
  col("token", "text", "token", { notNull: true }),
  col("subscription", "jsonb"),
  col("platform", "text", "platform", { notNull: true }),
  col("locale", "text", "locale", { notNull: true }),
  col("last_seen_at", "timestamptz", "last_seen_at", { notNull: true }),
  col("endpoint_refused_at", "timestamptz"),
  ...tsCols(),
];

const PUSH_OUTBOX_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("device_id", "objectid_or_text", "device_id", { notNull: true }),
  col("transport", "text", "transport", { notNull: true }),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("payload", "jsonb", "payload", { notNull: true }),
  col("locale", "text", "locale", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("lease_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("available_at", "timestamptz", "available_at", { notNull: true }),
  col("completed_at", "timestamptz"),
  col("error_class", "text"),
  ...tsCols(),
];

const QUEST_TASK_ACTIVITIES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("quest_id", "objectid_or_text", "quest_id", { notNull: true }),
  col("task_key", "text", "task_key", { notNull: true }),
  col("event_type", "text", "event_type", { notNull: true }),
  col("actor_key", "text", "actor_key", { notNull: true }),
  col("actor_kind", "text", "actor_kind", { notNull: true }),
  col("day_bucket", "text", "day_bucket", { notNull: true }),
  col("dedupe_key", "text", "dedupe_key", { notNull: true }),
  col("occurrences", "integer", "occurrences", { notNull: true }),
  col("last_occurred_at", "timestamptz", "last_occurred_at", { notNull: true }),
  col("task_type", "text"),
  col("surface", "text"),
  col("config_revision", "integer"),
  col("occurred_at", "timestamptz", "occurred_at", { notNull: true }),
  ...tsCols(),
];

const USER_IDENTITIES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("provider", "text", "provider", { notNull: true }),
  col("external_user_id", "text", "external_user_id", { notNull: true }),
  col("released", "boolean", "released", { notNull: true }),
  col("verified_by", "text"),
  col("metadata", "jsonb"),
  col("linked_at", "timestamptz"),
  col("released_at", "timestamptz"),
  ...tsCols(),
];

const POLICIES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("category_id", "objectid_or_text", "category_id", { notNull: true }),
  col("banner", "jsonb"),
  col("terms", "jsonb"),
  ...tsCols(),
];

const POLICY_CATEGORY_SOURCES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("category_id", "objectid_or_text", "category_id", { notNull: true }),
  col("source", "text", "source", { notNull: true }),
  col("source_key", "text", "source_key", { notNull: true }),
  col("request_key", "text", "request_key", { notNull: true }),
  col("active", "boolean", "active", { notNull: true }),
  col("tombstoned", "boolean", "tombstoned", { notNull: true }),
  col("revision", "integer", "revision", { notNull: true }),
  col("retired_at", "timestamptz"),
  col("purged_at", "timestamptz"),
  ...tsCols(),
];

const POLICY_INTEGRITY_STATES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("key", "text", "key", { notNull: true }),
  col("migration_version", "integer", "migration_version", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("applied_at", "timestamptz"),
  col("migration_attempt_token", "text"),
  col("migration_lease_expires_at", "timestamptz"),
  col("counts", "jsonb"),
  col("quarantine", "jsonb"),
  col("last_error", "text"),
  col("write_epoch", "integer", "write_epoch", { notNull: true }),
  ...tsCols(),
];

const POLICY_LIFECYCLE_COMMANDS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("request_key", "text", "request_key", { notNull: true }),
  col("payload_hash", "text", "payload_hash", { notNull: true }),
  col("category_id", "objectid_or_text", "category_id", { notNull: true }),
  col("operation", "text"),
  col("status", "text", "status", { notNull: true }),
  col("attempt_token", "text", "attempt_token", { notNull: true }),
  col("compensation_token", "text"),
  col("compensation_claimed_at", "timestamptz"),
  col("lease_expires_at", "timestamptz"),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("upload_state", "text"),
  col("planned_asset", "jsonb"),
  col("response", "jsonb"),
  col("last_error", "text"),
  ...tsCols(),
];

const POLICY_MEDIA_ASSET_REGISTRY_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("url_hash", "text", "url_hash", { notNull: true }),
  col("url", "text", "url", { notNull: true }),
  col("state", "text", "state", { notNull: true }),
  col("revision", "integer", "revision", { notNull: true }),
  col("provider", "text", "provider", { notNull: true }),
  col("ownership", "text", "ownership", { notNull: true }),
  col("owner_key", "text", "owner_key", { notNull: true }),
  col("owner_attempt_token", "text", "owner_attempt_token", { notNull: true }),
  col("bucket", "text", "bucket", { notNull: true }),
  col("object_key", "text", "object_key", { notNull: true }),
  col("content_sha256", "text", "content_sha256", { notNull: true }),
  col("original_name", "text", "original_name", { notNull: true }),
  col("content_type", "text"),
  col("delete_token", "text"),
  col("delete_lease_expires_at", "timestamptz"),
  col("deleting_at", "timestamptz"),
  col("deleted_at", "timestamptz"),
  col("last_failure_at", "timestamptz"),
  col("last_error", "text"),
  ...tsCols(),
];

const POLICY_MEDIA_CLEANUP_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("category_id", "objectid_or_text"),
  col("owner_type", "text"),
  col("owner_id", "objectid_or_text"),
  col("request_key", "text", "request_key", { notNull: true }),
  col("payload_hash", "text", "payload_hash", { notNull: true }),
  col("attempt_token", "text", "attempt_token", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("asset", "jsonb", "asset", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("reconciliation_required", "boolean", "reconciliation_required", {
    notNull: true,
  }),
  col("worker_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("last_error", "text"),
  col("deleted_at", "timestamptz"),
  ...tsCols(),
];

const POLICY_MEDIA_WRITE_COMMANDS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("request_key", "text", "request_key", { notNull: true }),
  col("payload_hash", "text", "payload_hash", { notNull: true }),
  col("owner_type", "text", "owner_type", { notNull: true }),
  col("owner_id", "objectid_or_text", "owner_id", { notNull: true }),
  col("operation", "text", "operation", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("attempt_token", "text", "attempt_token", { notNull: true }),
  col("compensation_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("planned_assets", "jsonb", "planned_assets", { notNull: true }),
  col("response", "jsonb"),
  col("last_error", "text"),
  ...tsCols(),
];

// 3) DDL Batch 2 (0047..0052)

const CAMPAIGN_INBOX_CURSORS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("read_through_at", "timestamptz", "read_through_at", { notNull: true }),
  ...tsCols(),
];

const CAMPAIGN_INBOX_ITEMS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("campaign_id", "objectid_or_text", "campaign_id", { notNull: true }),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
    notNull: true,
  }),
];

const CAMPAIGN_OUTBOX_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("campaign_id", "objectid_or_text", "campaign_id", { notNull: true }),
  col("send_token", "text", "send_token", { notNull: true }),
  col("batch_number", "integer", "batch_number", { notNull: true }),
  col("cursor_after", "objectid_or_text"),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("lease_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("available_at", "timestamptz", "available_at", { notNull: true }),
  col("completed_at", "timestamptz"),
  col("dispatched", "integer"),
  col("error_class", "text"),
  ...tsCols(),
];

const CAMPAIGN_RECIPIENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("campaign_id", "objectid_or_text", "campaign_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("send_token", "text", "send_token", { notNull: true }),
  col("claimed_at", "timestamptz", "claimed_at", { notNull: true }),
  col("dispatch_status", "text"),
  col("push_status", "text"),
  col("email_error_kind", "text"),
];

const EXPO_PUSH_RECEIPTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("receipt_id", "text", "receipt_id", { notNull: true }),
  col("device_id", "objectid_or_text", "device_id", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("available_at", "timestamptz", "available_at", { notNull: true }),
  col("lease_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("completed_at", "timestamptz"),
  col("error_class", "text"),
  ...tsCols(),
];

const NOTIFICATION_SKIP_COUNTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("day", "text", "day", { notNull: true }),
  col("event_key", "text", "event_key", { notNull: true }),
  col("channel", "text", "channel", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("count", "bigint", "count", { notNull: true }),
];

const QUEST_ACCOUNT_TRANSITIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("transition_id", "text", "transition_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("version", "integer", "version", { notNull: true }),
  col("registration_source", "text", "registration_source", { notNull: true }),
  col("referrer_id", "objectid_or_text"),
  col("occurred_at", "timestamptz", "occurred_at", { notNull: true }),
  col("payload_hash", "text", "payload_hash", { notNull: true }),
  ...tsCols(),
];

const QUEST_CONVERSION_QUARANTINE_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("ambiguity_key", "text", "ambiguity_key", { notNull: true }),
  col("source", "text", "source", { notNull: true }),
  col("provider_account", "text", "provider_account", { notNull: true }),
  col("provider_conversion_id", "text", "provider_conversion_id", {
    notNull: true,
  }),
  col("reason", "text", "reason", { notNull: true }),
  col("observed_high_water_version", "integer", "observed_high_water_version", {
    notNull: true,
  }),
  col("payload", "jsonb", "payload", { notNull: true }),
  col("authoritative_payload", "jsonb"),
  col("authoritative_verified_at", "timestamptz"),
  col("authoritative_source", "text"),
  col("status", "text", "status", { notNull: true }),
  col("resolved_at", "timestamptz"),
  col("resolution_transition_id", "text"),
  ...tsCols(),
];

const QUEST_CONVERSION_TRANSITIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("transition_id", "text", "transition_id", { notNull: true }),
  col("source", "text", "source", { notNull: true }),
  col("provider_account", "text", "provider_account", { notNull: true }),
  col("provider_conversion_id", "text", "provider_conversion_id", {
    notNull: true,
  }),
  col("conversion_id", "objectid_or_text"),
  col("transition_version", "integer", "transition_version", { notNull: true }),
  col("from_status", "text"),
  col("to_status", "text", "to_status", { notNull: true }),
  col("event_type", "text", "event_type", { notNull: true }),
  col("occurred_at", "timestamptz", "occurred_at", { notNull: true }),
  col("ordering_key", "text", "ordering_key", { notNull: true }),
  col("payload_hash", "text", "payload_hash", { notNull: true }),
  col("previous", "jsonb"),
  col("current", "jsonb", "current", { notNull: true }),
  col("quarantined", "boolean", "quarantined", { notNull: true }),
  col("quarantine_reason", "text"),
  ...tsCols(),
];

const QUEST_EVENT_INGESTIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("source_type", "text", "source_type", { notNull: true }),
  col("source_event_id", "text", "source_event_id", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("outcome", "jsonb"),
  col("error_code", "text"),
  col("completed_at", "timestamptz"),
  ...tsCols(),
];

const QUEST_OUTBOX_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("source_type", "text", "source_type", { notNull: true }),
  col("source_event_id", "text", "source_event_id", { notNull: true }),
  col("aggregate_id", "objectid_or_text", "aggregate_id", { notNull: true }),
  col("event_type", "text", "event_type", { notNull: true }),
  col("transition_version", "integer", "transition_version", { notNull: true }),
  col("occurred_at", "timestamptz", "occurred_at", { notNull: true }),
  col("payload", "jsonb", "payload", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("lease_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("available_at", "timestamptz"),
  col("completed_at", "timestamptz"),
  col("last_error", "text"),
  ...tsCols(),
];

const QUEST_SOURCE_CONFIG_FENCE_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("fence_key", "text", "fence_key", { notNull: true }),
  col("revision", "integer", "revision", { notNull: true }),
  ...tsCols(),
];

const QUEST_TASK_CONTRIBUTIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("quest_id", "objectid_or_text", "quest_id", { notNull: true }),
  col("task_key", "text", "task_key", { notNull: true }),
  col("progress_scope_key", "text", "progress_scope_key", { notNull: true }),
  col("source_type", "text", "source_type", { notNull: true }),
  col("source_aggregate_id", "objectid_or_text", "source_aggregate_id", {
    notNull: true,
  }),
  col("source_transition_version", "integer", "source_transition_version", {
    notNull: true,
  }),
  col("source_event_id", "text", "source_event_id", { notNull: true }),
  col("delta_value", "exact_decimal", "delta_value", { notNull: true }),
  col("original_amount_minor", "exact_decimal"),
  col("original_currency", "text"),
  col("fx_rate_to_thb", "exact_decimal"),
  col("fx_as_of", "timestamptz"),
  col("fx_source", "text"),
  col("normalized_thb_minor", "exact_decimal"),
  col("snapshot", "jsonb", "snapshot", { notNull: true }),
  ...tsCols(),
];

const QUEST_TASK_CONVERSION_STATE_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("quest_id", "objectid_or_text", "quest_id", { notNull: true }),
  col("task_key", "text", "task_key", { notNull: true }),
  col("progress_scope_key", "text", "progress_scope_key", { notNull: true }),
  col("conversion_identity", "text", "conversion_identity", { notNull: true }),
  col("high_water_version", "integer", "high_water_version", { notNull: true }),
  col("high_water_event_id", "text", "high_water_event_id", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("active_value", "exact_decimal", "active_value", { notNull: true }),
  col("active_thb_minor", "exact_decimal"),
  col("ever_audience_qualified", "boolean", "ever_audience_qualified", {
    notNull: true,
  }),
  ...tsCols(),
];

const QUEST_TASK_PROGRESS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("quest_id", "objectid_or_text", "quest_id", { notNull: true }),
  col("task_key", "text", "task_key", { notNull: true }),
  col("progress_scope_key", "text", "progress_scope_key", { notNull: true }),
  col("beneficiary_user_id", "objectid_or_text", "beneficiary_user_id", {
    notNull: true,
  }),
  col("referee_user_id", "objectid_or_text"),
  col("task_type", "text", "task_type", { notNull: true }),
  col("current_value", "exact_decimal", "current_value", { notNull: true }),
  col("target_value", "exact_decimal", "target_value", { notNull: true }),
  col("completed", "boolean", "completed", { notNull: true }),
  col("active_award", "boolean", "active_award", { notNull: true }),
  col("award_epoch", "integer", "award_epoch", { notNull: true }),
  col("active_awarded_points", "exact_decimal", "active_awarded_points", {
    notNull: true,
  }),
  col(
    "active_gogopass_bonus_points",
    "exact_decimal",
    "active_gogopass_bonus_points",
    { notNull: true },
  ),
  col("cap_reached", "boolean", "cap_reached", { notNull: true }),
  col("cap_reason", "text"),
  col("config_revision", "integer", "config_revision", { notNull: true }),
  col("completed_at", "timestamptz"),
  col("compensated_at", "timestamptz"),
  ...tsCols(),
  col("stored_absent_keys", "text[]"),
  col("stored_null_keys", "text[]"),
  col("completed_kind", "text"),
  col("completed_raw", "jsonb"),
  col("active_award_kind", "text"),
  col("active_award_raw", "jsonb"),
  col("current_value_kind", "text"),
  col("current_value_raw", "jsonb"),
  col("target_value_kind", "text"),
  col("target_value_raw", "jsonb"),
  col("award_epoch_kind", "text"),
  col("award_epoch_raw", "jsonb"),
  col("active_awarded_points_kind", "text"),
  col("active_awarded_points_raw", "jsonb"),
  col("extra", "jsonb"),
];

const DATA_EXPORT_REQUESTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "userId", {
    altMongoField: "user_id",
    notNull: true,
  }),
  col("requested_at", "timestamptz", "requestedAt", {
    altMongoField: "requested_at",
    notNull: true,
  }),
  col("delivery", "text"),
  col("status", "text", "status", { notNull: true }),
  col("size_bytes", "bigint", "sizeBytes", { altMongoField: "size_bytes" }),
  col("may_have_been_delivered", "boolean", "mayHaveBeenDelivered", {
    altMongoField: "may_have_been_delivered",
  }),
  ...tsCols(),
];

const EMAIL_OTP_VERIFICATIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("email", "text", "email", { notNull: true }),
  col("otp_hash", "text", "otpHash", {
    altMongoField: "otp_hash",
    notNull: true,
  }),
  col("expires_at", "timestamptz", "expiresAt", {
    altMongoField: "expires_at",
    notNull: true,
  }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("failed_total", "integer", "failedTotal", {
    altMongoField: "failed_total",
    notNull: true,
    defaultValue: 0,
  }),
  col("locked_until", "timestamptz", "lockedUntil", {
    altMongoField: "locked_until",
  }),
  col("verified", "boolean", "verified", { notNull: true }),
  ...tsCols(),
];

const MOBILE_AUTH_HANDOFFS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("code_hash", "text", "code_hash", { notNull: true }),
  col("state_hash", "text", "state_hash", { notNull: true }),
  col("code_challenge", "text", "code_challenge", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("session", "jsonb", "session", { notNull: true }),
  ...tsCols(),
];

const PARTNER_APPS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("partner_key", "text", "partner_key", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("display_name", "text", "display_name", { notNull: true }),
  col("identity", "jsonb", "identity", { notNull: true }),
  col("auth_mode", "text", "auth_mode", { notNull: true }),
  col("actions", "jsonb", "actions", { notNull: true }),
  col("chain_config", "jsonb"),
  col("ingest_limits", "jsonb", "ingest_limits", { notNull: true }),
  col("deeplink_key", "text", "deeplink_key", { notNull: true }),
  col("daily_point_cap", "exact_decimal"),
  col("config_revision", "integer", "config_revision", { notNull: true }),
  ...tsCols(),
];

const PARTNER_CHAIN_CLAIMS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("partner_key", "text", "partner_key", { notNull: true }),
  col("chain_id", "integer", "chain_id", { notNull: true }),
  col("tx_hash", "text", "tx_hash", { notNull: true }),
  col("log_index", "integer", "log_index", { notNull: true }),
  col("event_id", "text", "event_id", { notNull: true }),
  col("token_address", "text", "token_address", { notNull: true }),
  col("recipient", "text", "recipient", { notNull: true }),
  col("amount_minor", "text", "amount_minor", { notNull: true }),
  col("confirmations", "integer", "confirmations", { notNull: true }),
  ...tsCols(),
];

const PARTNER_CIRCUIT_BREAKER_EVENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("partner_key", "text", "partner_key", { notNull: true }),
  col("action_key", "text"),
  col("reason", "text", "reason", { notNull: true }),
  col("day_utc", "text"),
  col("attempted_points", "exact_decimal", "attempted_points", {
    notNull: true,
  }),
  col("cap_points", "exact_decimal"),
  col("detail", "text"),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
  }),
];

const PARTNER_CREDENTIALS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("partner_key", "text", "partner_key", { notNull: true }),
  col("credential_id", "text", "credential_id", { notNull: true }),
  col("env", "text", "env", { notNull: true }),
  col("secret_hash", "text", "secret_hash", { notNull: true }),
  col("secret_salt", "text", "secret_salt", { notNull: true }),
  col("hmac_secret_encrypted", "text"),
  col("status", "text", "status", { notNull: true }),
  col("last_used_at", "timestamptz"),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
  }),
];

const PARTNER_EVENT_RECEIPTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("partner_key", "text", "partner_key", { notNull: true }),
  col("credential_env", "text", "credential_env", { notNull: true }),
  col("event_id", "text", "event_id", { notNull: true }),
  col("action_key", "text", "action_key", { notNull: true }),
  col("outcome", "text", "outcome", { notNull: true }),
  col("quarantine_reason", "text"),
  col("rejection_code", "text"),
  col("rejection_message", "text"),
  col("user_id", "objectid_or_text"),
  col("identity_provider", "text"),
  col("external_user_id", "text"),
  col("occurred_at", "timestamptz"),
  col("amount_minor", "exact_decimal"),
  col("tx_hash", "text"),
  col("log_index", "integer"),
  col("chain_id", "integer"),
  col("config_revision", "integer", "config_revision", { notNull: true }),
  ...tsCols(),
];

const PDPA_CONSENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("consent_id", "text", "consentId", {
    altMongoField: "consent_id",
    notNull: true,
  }),
  col("user_id", "objectid_or_text", "userId", { altMongoField: "user_id" }),
  col("method", "text", "method"),
  col("purposes", "jsonb", "purposes", { notNull: true }),
  col("locale", "text"),
  col("policy_version", "integer", "policyVersion", {
    altMongoField: "policy_version",
  }),
  col("extra", "jsonb"),
  ...tsCols(),
];

const REAUTH_PROOFS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("proof_hash", "text", "proof_hash", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("purpose", "text", "purpose", { notNull: true }),
  col("method", "text", "method", { notNull: true }),
  col("subject_hash", "text", "subject_hash", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("issued_at", "timestamptz", "issued_at", { notNull: true }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  col("consumed_at", "timestamptz"),
  ...tsCols(),
];

const SIWE_NONCES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("nonce", "text", "nonce", { notNull: true }),
  col("address", "text", "address", { notNull: true }),
  col("user_id", "objectid_or_text"),
  col("purpose", "text"),
  ...tsCols(),
];

const TELEGRAM_AUTH_REPLAYS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("signature_digest", "text", "signature_digest", { notNull: true }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  ...tsCols(),
];

const COUPON_ACTIVITIES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("coupon_id", "objectid_or_text", "coupon_id", { notNull: true }),
  col("event_type", "text", "event_type", { notNull: true }),
  col("dedupe_key", "text", "dedupe_key", { notNull: true }),
  col("reference_id", "text"),
  col("user_id", "objectid_or_text"),
  col("user_email", "text"),
  col("recorded_by_admin_id", "text"),
  col("recorded_by_admin_email", "text"),
  col("occurred_at", "timestamptz", "occurred_at", { notNull: true }),
  ...tsCols(),
];

const FAVORITE_OFFERS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("offer_id", "objectid_or_text"),
  col("user_id", "objectid_or_text"),
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("offer_id_present", "boolean"),
  col("offer_id_kind", "text"),
  col("offer_id_raw", "jsonb"),
  col("user_id_kind", "text"),
  col("user_id_raw", "jsonb"),
  col("created_at_kind", "text"),
  col("created_at_raw", "jsonb"),
  col("stored_null_keys", "text[]"),
  col("extra", "jsonb"),
  ...tsCols(),
];

function mapFavoriteOffersDoc(doc) {
  const row = standardMapper(
    "favorite_offers",
    FAVORITE_OFFERS_COLS.filter((c) => c.name !== "offer_id_present"),
  )(doc);
  row.offer_id_present = hasOwn(doc, "offer_id") && doc.offer_id !== undefined;
  return row;
}

const INVOLVE_TRACKING_LIVENESS_RUNS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("kind", "text", "kind", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("total", "integer", "total", { notNull: true }),
  col("completed", "integer", "completed", { notNull: true }),
  col("counts", "jsonb", "counts", { notNull: true }),
  col("error_code", "text"),
  col("started_at", "timestamptz"),
  col("finished_at", "timestamptz"),
  col("actor_type", "text", "actor_type", { notNull: true }),
  col("actor_id", "text", "actor_id", { notNull: true }),
  col("actor_label", "text", "actor_label", { notNull: true }),
  col("country_set", "jsonb", "country_set", { notNull: true }),
  col("progressed_at", "timestamptz"),
  ...tsCols(),
];

const REJECTION_REASON_NOTE_MAPS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("note_key", "text", "note_key", { notNull: true }),
  col("type", "text", "type", { notNull: true }),
  col("mapped_by", "text", "mapped_by", { notNull: true }),
  col("mapped_at", "timestamptz", "mapped_at", { notNull: true }),
  ...tsCols(),
];

const REVENUECAT_WEBHOOK_INBOX_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("event_id", "text", "event_id", { notNull: true }),
  col("event_type", "text", "event_type", { notNull: true }),
  col("body_sha256", "text", "body_sha256", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("processing_started_at", "timestamptz"),
  col("processing_expires_at", "timestamptz"),
  col("processing_lease_id", "text"),
  col("processed_at", "timestamptz"),
  col("failure_code", "text"),
  ...tsCols(),
];

const SEARCH_BOOST_RULES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("offer_id", "objectid_or_text", "offer_id", { notNull: true }),
  col("treatment", "text", "treatment"),
  col("keywords", "text[]", "keywords"),
  col("weight", "exact_decimal"),
  col("boost_weight", "exact_decimal", "boost_weight"),
  col("reason", "text"),
  col("is_active", "boolean", "is_active"),
  col("treatment_text", "text"),
  col("keywords_raw", "jsonb"),
  col("is_active_raw", "jsonb"),
  col("stored_null_keys", "text[]"),
  col("extra", "jsonb"),
  ...tsCols(),
  col("weight_kind", "text"),
  col("weight_raw", "jsonb"),
  col("offer_id_kind", "text"),
  col("offer_id_raw", "jsonb"),
];

const SUPPORT_MEMBER_NOTES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("text", "text", "text", { notNull: true }),
  col("author_id", "text", "author_id", { notNull: true }),
  col("author_label", "text", "author_label", { notNull: true }),
  ...tsCols(),
];

const SUPPORT_SAVED_REPLIES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("title", "text", "title", { notNull: true }),
  col("body", "text", "body", { notNull: true }),
  col("updated_by_admin_id", "text", "updated_by_admin_id", { notNull: true }),
  col("updated_by_label", "text", "updated_by_label", { notNull: true }),
  ...tsCols(),
];

const UNMAPPED_REJECTION_NOTES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("note_key", "text", "note_key", { notNull: true }),
  col("sample_note", "text", "sample_note", { notNull: true }),
  col("source", "text", "source", { notNull: true }),
  col("sightings", "integer", "sightings", { notNull: true }),
  col("first_seen_at", "timestamptz", "first_seen_at", { notNull: true }),
  col("last_seen_at", "timestamptz", "last_seen_at", { notNull: true }),
  col("open", "boolean", "open", { notNull: true }),
  col("mapped_type", "text"),
  col("mapped_by", "text"),
  col("mapped_at", "timestamptz"),
  col("example_conversion_ids", "bigint[]"),
  ...tsCols(),
];

const ANALYTICS_OUTBOX_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("source_type", "text", "source_type", { notNull: true }),
  col("source_event_id", "text", "source_event_id", { notNull: true }),
  col("event_name", "text", "event_name", { notNull: true }),
  col("distinct_id", "text", "distinct_id", { notNull: true }),
  col("payload", "jsonb", "payload", { notNull: true }),
  col("occurred_at", "timestamptz", "occurred_at", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("lease_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("available_at", "timestamptz", "available_at", { notNull: true }),
  col("completed_at", "timestamptz"),
  col("last_error", "text"),
  col("delivered_at", "timestamptz"),
  col("error_class", "text"),
  ...tsCols(),
];

const AUTH_PROVIDER_AVAILABILITY_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("platform", "text", "platform", { notNull: true }),
  col("provider", "text", "provider", { notNull: true }),
  col("market", "text"),
  col("enabled", "boolean", "enabled", { notNull: true }),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
    notNull: true,
  }),
  col("updated_by", "text", "updated_by", { notNull: true }),
];

const FX_RATE_SNAPSHOTS_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("rates", "jsonb", "rates", { notNull: true }),
  col("fetched_at", "timestamptz", "fetched_at", { notNull: true }),
  col("source", "text", "source", { notNull: true }),
  col("bot_day", "text"),
  col("bot_day_is_null", "boolean"),
];
function mapFxRateSnapshotsDoc(doc) {
  const row = standardMapper(
    "fx_rate_snapshots",
    FX_RATE_SNAPSHOTS_COLS.filter(
      (c) => c.name !== "bot_day" && c.name !== "bot_day_is_null",
    ),
  )(doc);
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "bot_day",
      "bot_day",
      "bot_day_is_null",
      toText,
      "fx_rate_snapshots",
    ),
  );
  return row;
}

const FX_SOURCE_HEALTH_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("failing_since", "timestamptz", "failing_since", { notNull: true }),
  col("last_failed_at", "timestamptz", "last_failed_at", { notNull: true }),
  col("refused_pairs", "text[]"),
  ...tsCols(),
];

const LEGACY_REWARD_MANIFESTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("manifest_key", "text", "manifest_key", { notNull: true }),
  col("quest_id", "objectid_or_text", "quest_id", { notNull: true }),
  col("reward_type", "text", "reward_type", { notNull: true }),
  col("reconciliation_version", "integer", "reconciliation_version", {
    notNull: true,
  }),
  col("status", "text", "status", { notNull: true }),
  col("recipients", "jsonb", "recipients", { notNull: true }),
  col("manifest_hash", "text", "manifest_hash", { notNull: true }),
  col("quest_config_checksum", "text", "quest_config_checksum", {
    notNull: true,
  }),
  col("completed_at", "timestamptz"),
  col("reviewed_by", "text"),
  col("review_reference", "text"),
  col("resolution_evidence_checksum", "text"),
  col("no_recipient_reason", "text"),
  ...tsCols(),
];

const LEGACY_REWARD_RESOLUTION_COMMANDS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("command_key", "text", "command_key", { notNull: true }),
  col("quest_id", "objectid_or_text", "quest_id", { notNull: true }),
  col("reconciliation_version", "integer", "reconciliation_version", {
    notNull: true,
  }),
  col("status", "text", "status", { notNull: true }),
  col("plan_checksum", "text", "plan_checksum", { notNull: true }),
  col("quest_snapshot_checksum", "text", "quest_snapshot_checksum", {
    notNull: true,
  }),
  col("quest_config_checksum", "text", "quest_config_checksum", {
    notNull: true,
  }),
  col("evidence_checksum", "text", "evidence_checksum", { notNull: true }),
  col("expected_manifest_hashes", "text[]", "expected_manifest_hashes", {
    notNull: true,
  }),
  col("completed_at", "timestamptz"),
  ...tsCols(),
];

const MARKET_AVAILABILITY_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("market", "text", "market", { notNull: true }),
  col("launched", "boolean"),
  col("withdrawals_enabled", "boolean"),
  col("hold_reason", "text"),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
    notNull: true,
  }),
  col("updated_by", "text", "updated_by", { notNull: true }),
];

const MEDIA_ORIGINAL_ARCHIVE_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("object_key", "text", "object_key", { notNull: true }),
  col("served_url", "text", "served_url", { notNull: true }),
  col("folder", "text", "folder", { notNull: true }),
  col("drive_file_id", "text", "drive_file_id", { notNull: true }),
  col("drive_url", "text", "drive_url", { notNull: true }),
  col("content_type", "text"),
  col("sha256", "text"),
  ...tsCols(),
];

const MEMBER_SIGN_IN_EVENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("at", "timestamptz", "at", { notNull: true }),
  col("action", "text", "action", { notNull: true }),
  col("auth_method", "text", "auth_method", { notNull: true }),
  col("ip", "text", "ip", { notNull: true }),
  col("ip_trusted", "boolean", "ip_trusted", { notNull: true }),
  col("platform", "text"),
  col("app_version", "text"),
  col("user_agent", "text"),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
];

const PLAY_INTEGRITY_CHALLENGES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("nonce_hash", "text", "nonce_hash", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("action", "text", "action", { notNull: true }),
  col("idempotency_key", "text"),
  col("status", "text", "status", { notNull: true }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  col("consumed_at", "timestamptz"),
  ...tsCols(),
];

const PLAY_INTEGRITY_VERDICTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("action", "text", "action", { notNull: true }),
  col("idempotency_key", "text"),
  col("mode", "text", "mode", { notNull: true }),
  col("outcome", "text", "outcome", { notNull: true }),
  col("blocked", "boolean", "blocked", { notNull: true }),
  col("reasons", "text[]", "reasons", { notNull: true }),
  col("risk_signals", "text[]", "risk_signals", { notNull: true }),
  col("remediation", "text"),
  col("client_error_code", "integer"),
  col("decode_ms", "integer"),
  col("signals", "jsonb", "signals", { notNull: true }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  ...tsCols(),
];

const POSTHOG_PERSON_DELETIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("distinct_id", "text", "distinct_id", { notNull: true }),
  col("user_id_hash", "text"),
  col("status", "text", "status", { notNull: true }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("available_at", "timestamptz", "available_at", { notNull: true }),
  col("lease_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("completed_at", "timestamptz"),
  col("last_error", "text"),
  col("vendor_job_id", "text"),
  col("vendor_person_uuids", "text[]"),
  col("vendor_person_requested_at", "timestamptz"),
  col("vendor_requests_sent", "integer"),
  col("vendor_answers_read", "integer"),
  col("vendor_receipt", "jsonb"),
  col("error_count", "integer", "error_count", {
    notNull: true,
    defaultValue: 0,
  }),
  col("verified_at", "timestamptz"),
  col("verification", "text"),
  col("requested_at", "timestamptz", "requested_at", { notNull: true }),
  ...tsCols(),
];

const PROBLEM_REPORT_RECORDS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("admin_id", "objectid_or_text", "admin_id", { notNull: true }),
  col("route", "text", "route", { notNull: true }),
  col("error_code", "text"),
  col("request_id", "text"),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
  }),
];

const PROBLEM_REPORT_SETTINGS_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("email", "text"),
  col("updated_by", "text"),
  ...tsCols(),
];

const RESEND_WEBHOOK_EVENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("webhook_id", "text", "webhook_id", { notNull: true }),
  col("event_type", "text", "event_type", { notNull: true }),
  col("provider_message_id", "text"),
  col("occurred_at", "timestamptz", "occurred_at", { notNull: true }),
  col("outcome", "text", "outcome", { notNull: true }),
  col("tag_event", "text"),
  col("tag_category", "text"),
  ...tsCols(),
];

const REWARDED_AD_PERMITS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("permit_id", "text", "permit_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("placement_id", "text", "placement_id", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("day_key", "text", "day_key", { notNull: true }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  col("ssv_transaction_id", "text"),
  col("point_idempotency_key", "text"),
  col("grant_source", "text"),
  col("grant_key", "text"),
  col("reward_points", "exact_decimal"),
  col("points_settled_at", "timestamptz"),
  col("points_settled_reason", "text"),
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  ...tsCols(),
];

const SAVED_ITEMS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text", "user_id", { notNull: true }),
  col("kind", "text", "kind", { notNull: true }),
  col("ref", "objectid_or_text", "ref", { notNull: true }),
  ...tsCols(),
];

const SCHEDULER_LOCKS_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("owner_token", "text", "owner_token", { notNull: true }),
  col("counter", "integer", "counter", { notNull: true }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  col("incarnation", "text"),
  col("fenced_writes", "integer"),
];

const TRACKING_TAP_DROP_COUNTS_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("count", "bigint", "count", { notNull: true }),
  col("updated_at", "timestamptz", "updated_at", {
    altMongoField: "updatedAt",
    notNull: true,
  }),
];

const ADMIN_ACTIVITY_EVENTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("occurred_at", "timestamptz", "occurred_at", { notNull: true }),
  col("actor_type", "text", "actor_type", { notNull: true }),
  col("actor_id", "text"),
  col("actor_label", "text"),
  col("action", "text", "action", { notNull: true }),
  col("entity_type", "text", "entity_type", { notNull: true }),
  col("entity_id", "objectid_or_text"),
  col("summary", "text", "summary", { notNull: true }),
  col("metadata", "jsonb"),
  col("access_kind", "text"),
  col("via", "text"),
  col("expire_at", "timestamptz"),
];

const ADMIN_NOTIFICATION_READS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("item_key", "text", "item_key", { notNull: true }),
  col("read_by_admin_id", "objectid_or_text", "read_by_admin_id", {
    notNull: true,
  }),
  col("read_at", "timestamptz", "read_at", { notNull: true }),
  ...tsCols(),
];

const ADMIN_ROLES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("role_id", "text", "roleId", { altMongoField: "role_id", notNull: true }),
  col("label", "text", "label", { notNull: true }),
  col("description", "text", "description", { notNull: true }),
  col("system", "boolean", "system", { notNull: true }),
  col("permissions", "text[]", "permissions", { notNull: true }),
  ...tsCols(),
];

const BRAND_GROUPINGS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("request_id", "text", "request_id", { notNull: true }),
  col("payload_hash", "text", "payload_hash", { notNull: true }),
  col("country", "text", "country", { notNull: true }),
  col("brand_id", "objectid_or_text", "brand_id", { notNull: true }),
  col("brand_created", "boolean", "brand_created", { notNull: true }),
  col("links", "jsonb", "links", { notNull: true }),
  col("brand_before", "jsonb"),
  col("brand_after", "jsonb", "brand_after", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("applied_by", "jsonb", "applied_by", { notNull: true }),
  col("applied_at", "timestamptz", "applied_at", { notNull: true }),
  col("undone_by", "jsonb"),
  col("undone_at", "timestamptz"),
  col("undo_result", "jsonb"),
  ...tsCols(),
];

const BRAND_JOINS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("request_id", "text", "request_id", { notNull: true }),
  col("payload_hash", "text", "payload_hash", { notNull: true }),
  col("partner", "text", "partner", { notNull: true }),
  col("campaign_id", "text", "campaign_id", { notNull: true }),
  col("program_id", "text", "program_id", { notNull: true }),
  col("brand_id", "objectid_or_text", "brand_id", { notNull: true }),
  col("brand_name", "text", "brand_name", { notNull: true }),
  col("countries", "text[]", "countries", { notNull: true }),
  col("program_before", "jsonb", "program_before", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("joined_by", "jsonb", "joined_by", { notNull: true }),
  col("joined_at", "timestamptz", "joined_at", { notNull: true }),
  col("undone_by", "jsonb"),
  col("undone_at", "timestamptz"),
  ...tsCols(),
];

function mapObjectIdOrStringKind(val, fp, { allowJson = false } = {}) {
  if (val === undefined) return { value: null, kind: null, raw: null };
  if (val === null) return { value: null, kind: null, raw: JSONB_NULL };
  if (isObjectIdLike(val)) {
    return { value: toObjectIdHex(val, fp), kind: "objectid", raw: null };
  }
  if (typeof val === "string") {
    return { value: val, kind: "string", raw: null };
  }
  if (allowJson) {
    return { value: null, kind: null, raw: convertBsonToJsonValue(val) };
  }
  throw coded("InvalidMixedId", `InvalidMixedId:${fp}`);
}

function extraDeclaredSet(cols, extraExcluded = []) {
  const excluded = new Set(["extra", ...extraExcluded]);
  const declared = new Set(["_id", "__v"]);
  for (const c of cols) {
    if (c.identity || excluded.has(c.name)) continue;
    declared.add(c.mongoField);
    if (c.altMongoField) declared.add(c.altMongoField);
  }
  return declared;
}

function makeExtraMapper(tableName, cols, extraExcluded = []) {
  const declared = extraDeclaredSet(cols, extraExcluded);
  const base = standardMapper(tableName, cols);
  return (doc) => {
    const row = base(doc);
    row.extra = collectExtra(doc, declared, true);
    return row;
  };
}

// DDL Batch 3 (0053..0054)

const ADMIN_REFRESH_CHAINS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("admin_id", "objectid", "admin_id", { notNull: true }),
  col("chain_id", "text", "chain_id", { notNull: true }),
  col("session_channel", "text", "session_channel", { notNull: true }),
  col("current_jti", "text", "current_jti", { notNull: true }),
  col("revoked_at", "timestamptz"),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  ...tsCols(),
];

const ADMIN_TOKENS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("email", "text", "email", { notNull: true }),
  col("token_hash", "text", "token_hash", { notNull: true }),
  col("purpose", "text", "purpose", { notNull: true }),
  col("admin_id", "objectid"),
  col("session_version", "integer"),
  col("role", "text"),
  col("scope", "jsonb"),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  col("used_at", "timestamptz"),
  ...tsCols(),
];

const ADMIN_INVITE_STATES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("email", "text", "email", { notNull: true }),
  col("active_token_hash", "text"),
  col("lease_owner", "text"),
  col("lease_expires_at", "timestamptz"),
  ...tsCols(),
];

const CREDIT_SCORE_CONFIGS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("tiers", "jsonb"),
  col("weights", "jsonb"),
  col("max_score", "exact_decimal"),
  ...tsCols(),
];

const CREDIT_SCORE_AUDITS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("previous_score", "exact_decimal", "previous_score", { notNull: true }),
  col("new_score", "exact_decimal", "new_score", { notNull: true }),
  col("previous_tier", "text", "previous_tier", { notNull: true }),
  col("new_tier", "text", "new_tier", { notNull: true }),
  col("change_type", "text", "change_type", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("admin_id", "text"),
  col("admin_label", "text"),
  col("admin_role", "text"),
  col("score_breakdown", "jsonb"),
  ...tsCols(),
];

const MEMBER_MERGES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("merge_id", "text", "merge_id", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("kept_user_id", "objectid", "kept_user_id", { notNull: true }),
  col("closed_user_id", "objectid", "closed_user_id", { notNull: true }),
  col("merged_by_id", "text", "merged_by_id", { notNull: true }),
  col("merged_by_label", "text", "merged_by_label", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("pictures", "jsonb"),
  col("started_at", "timestamptz", "started_at", { notNull: true }),
  col("merged_at", "timestamptz"),
  col("moved", "jsonb", "moved", { notNull: true }),
  col("result", "jsonb"),
  col("audit", "jsonb"),
  col("moved_ids", "jsonb"),
  col("removed_ids", "jsonb"),
  col("moved_ids_truncated", "text[]"),
  col("late_sweep_due", "boolean"),
  col("late_sweep_lease_until", "timestamptz"),
  col("late_sweep_lease_token", "text"),
  col("late_sweep_attempts", "integer"),
  col("late_sweep_moved", "integer"),
  col("late_sweep_last_error", "text"),
  col("late_sweep_cleared_at", "timestamptz"),
  ...tsCols(),
];

const SUBSCRIPTION_PLANS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("name", "text"),
  col("description", "text"),
  col("price", "exact_decimal"),
  col("currency", "text"),
  col("billing_cycle", "text"),
  col("features", "text[]"),
  col("trial_days", "integer"),
  col("is_active", "boolean"),
  col("extra", "jsonb"),
  ...tsCols(),
];
const SUBSCRIPTION_PLANS_DECLARED = extraDeclaredSet(SUBSCRIPTION_PLANS_COLS);
function mapSubscriptionPlansDoc(doc) {
  const row = standardMapper(
    "subscription_plans",
    SUBSCRIPTION_PLANS_COLS,
  )(doc);
  row.extra = collectExtra(doc, SUBSCRIPTION_PLANS_DECLARED, true);
  return row;
}

const SUBSCRIPTIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("user_id", "objectid_or_text"),
  col("user_id_kind", "text"),
  col("user_id_raw", "jsonb"),
  col("plan_id", "objectid_or_text"),
  col("plan_id_kind", "text"),
  col("plan_id_raw", "jsonb"),
  col("status", "text"),
  col("current_period_start", "timestamptz"),
  col("current_period_end", "timestamptz"),
  col("paused_at", "timestamptz"),
  col("paused_at_is_null", "boolean"),
  col("cancelled_at", "timestamptz"),
  col("cancelled_at_is_null", "boolean"),
  col("extra", "jsonb"),
  ...tsCols(),
];
const SUBSCRIPTIONS_CUSTOM = new Set([
  "user_id",
  "user_id_kind",
  "user_id_raw",
  "plan_id",
  "plan_id_kind",
  "plan_id_raw",
  "paused_at",
  "paused_at_is_null",
  "cancelled_at",
  "cancelled_at_is_null",
  "extra",
]);
const SUBSCRIPTIONS_DECLARED = extraDeclaredSet(SUBSCRIPTIONS_COLS, [
  ...SUBSCRIPTIONS_CUSTOM,
]);
function mapSubscriptionsDoc(doc) {
  const row = standardMapper(
    "subscriptions",
    SUBSCRIPTIONS_COLS.filter((c) => !SUBSCRIPTIONS_CUSTOM.has(c.name)),
  )(doc);
  const uid = mapObjectIdOrStringKind(doc.user_id, "subscriptions.user_id", {
    allowJson: true,
  });
  row.user_id = uid.value;
  row.user_id_kind = uid.kind;
  row.user_id_raw = uid.raw;
  const pid = mapObjectIdOrStringKind(doc.plan_id, "subscriptions.plan_id", {
    allowJson: true,
  });
  row.plan_id = pid.value;
  row.plan_id_kind = pid.kind;
  row.plan_id_raw = pid.raw;
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "paused_at",
      "paused_at",
      "paused_at_is_null",
      toUtcIso,
      "subscriptions",
    ),
  );
  Object.assign(
    row,
    mapIsNullField(
      doc,
      "cancelled_at",
      "cancelled_at",
      "cancelled_at_is_null",
      toUtcIso,
      "subscriptions",
    ),
  );
  row.extra = collectExtra(doc, SUBSCRIPTIONS_DECLARED, true);
  return row;
}

const SHOP_LINKS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("seq", "bigint", "_id", { notNull: true, identity: true }),
  col("shop_name", "text"),
  col("marketplace", "text"),
  col("country", "text"),
  col("shop_url", "text"),
  col("shop_key", "text"),
  col("offer_id", "objectid_or_text"),
  col("offer_id_kind", "text"),
  col("cashback_rate", "exact_decimal"),
  col("logo_url", "text"),
  col("source", "text"),
  col("involve_shop_id", "bigint"),
  col("xtra_valid_from", "timestamptz"),
  col("xtra_valid_until", "timestamptz"),
  col("enabled", "boolean"),
  col("admin_edited_at", "timestamptz"),
  col("imported_at", "timestamptz"),
  col("created_by", "text"),
  col("updated_by", "text"),
  col("extra", "jsonb"),
  ...tsCols(),
];
const SHOP_LINKS_DECLARED = extraDeclaredSet(SHOP_LINKS_COLS, [
  "offer_id_kind",
]);
function mapShopLinksDoc(doc) {
  const row = standardMapper(
    "shop_links",
    SHOP_LINKS_COLS.filter(
      (c) => c.name !== "offer_id" && c.name !== "offer_id_kind",
    ),
  )(doc);
  const oid = mapObjectIdOrStringKind(doc.offer_id, "shop_links.offer_id");
  row.offer_id = oid.value;
  row.offer_id_kind = oid.kind;
  row.extra = collectExtra(doc, SHOP_LINKS_DECLARED, true);
  return row;
}

const AFFILIATE_PRODUCT_IMPORTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("brand_id", "objectid", "brand_id", { notNull: true }),
  col("integration_id", "objectid", "integration_id", { notNull: true }),
  col("external_product_id", "text", "external_product_id", { notNull: true }),
  col("partner_title", "text", "partner_title", { notNull: true }),
  col("partner_description", "text"),
  col("destination_url", "text"),
  col("partner_currency", "text"),
  col("partner_price_amount", "exact_decimal"),
  col("partner_availability", "text", "partner_availability", {
    notNull: true,
  }),
  col("status", "text", "status", { notNull: true }),
  col("approved_catalog_product_id", "objectid"),
  col("reviewed_by", "text"),
  col("reviewed_at", "timestamptz"),
  col("rejection_reason", "text"),
  col("partner_last_synced_at", "timestamptz", "partner_last_synced_at", {
    notNull: true,
  }),
  col("partner_last_sync_state", "text", "partner_last_sync_state", {
    notNull: true,
  }),
  col("partner_payload_hash", "text"),
  ...tsCols(),
];

const QUEST_RECONCILIATION_CURSORS_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("owner_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("account_high_water_id", "objectid"),
  col("conversion_high_water_id", "objectid"),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
  }),
  col("extra", "jsonb"),
];
const QUEST_RECONCILIATION_CURSORS_DECLARED = new Set([
  "_id",
  "__v",
  "owner_token",
  "lease_expires_at",
  "account_high_water_id",
  "conversion_high_water_id",
  "updatedAt",
  "updated_at",
]);
function mapQuestReconciliationCursorsDoc(doc) {
  const row = standardMapper(
    "quest_reconciliation_cursors",
    QUEST_RECONCILIATION_CURSORS_COLS,
  )(doc);
  row.extra = collectExtra(doc, QUEST_RECONCILIATION_CURSORS_DECLARED, true);
  return row;
}

const CONVERSION_MERCHANT_ORDER_CLAIMS_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("canonical_identity", "text", "canonical_identity", { notNull: true }),
  col("merchant_id", "bigint", "merchant_id", { notNull: true }),
  col("source", "text", "source", { notNull: true }),
  col("provider_account", "text", "provider_account", { notNull: true }),
  col("provider_conversion_id", "text", "provider_conversion_id", {
    notNull: true,
  }),
  col("normalized_order_id", "text"),
  col("line_item_key", "text"),
  col("strategy", "text"),
  col("created_at", "timestamptz", "created_at", {
    altMongoField: "createdAt",
    notNull: true,
  }),
  col("extra", "jsonb"),
];
const CONVERSION_MERCHANT_ORDER_CLAIMS_DECLARED = new Set([
  "_id",
  "__v",
  "canonical_identity",
  "merchant_id",
  "source",
  "provider_account",
  "provider_conversion_id",
  "normalized_order_id",
  "line_item_key",
  "strategy",
  "created_at",
  "createdAt",
]);
function mapConversionMerchantOrderClaimsDoc(doc) {
  const row = standardMapper(
    "conversion_merchant_order_claims",
    CONVERSION_MERCHANT_ORDER_CLAIMS_COLS,
  )(doc);
  row.extra = collectExtra(
    doc,
    CONVERSION_MERCHANT_ORDER_CLAIMS_DECLARED,
    true,
  );
  return row;
}

const SPEND_WALLETS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text"),
  col("user_id_kind", "text"),
  col("name", "text"),
  col("kind", "text"),
  col("currency", "text"),
  col("source", "text"),
  col("import_id", "objectid"),
  col("extra", "jsonb"),
  ...tsCols(),
];
const SPEND_WALLETS_DECLARED = extraDeclaredSet(SPEND_WALLETS_COLS, [
  "user_id_kind",
]);
function mapSpendWalletsDoc(doc) {
  const row = standardMapper(
    "spend_wallets",
    SPEND_WALLETS_COLS.filter(
      (c) => c.name !== "user_id" && c.name !== "user_id_kind",
    ),
  )(doc);
  const uid = mapObjectIdOrStringKind(doc.user_id, "spend_wallets.user_id");
  row.user_id = uid.value;
  row.user_id_kind = uid.kind;
  row.extra = collectExtra(doc, SPEND_WALLETS_DECLARED, true);
  return row;
}

const SPEND_CATEGORIES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text"),
  col("user_id_kind", "text"),
  col("name", "text"),
  col("type", "text"),
  col("source", "text"),
  col("emoji", "text"),
  col("hue", "text"),
  col("extra", "jsonb"),
  ...tsCols(),
];
const SPEND_CATEGORIES_DECLARED = extraDeclaredSet(SPEND_CATEGORIES_COLS, [
  "user_id_kind",
]);
function mapSpendCategoriesDoc(doc) {
  const row = standardMapper(
    "spend_categories",
    SPEND_CATEGORIES_COLS.filter(
      (c) => c.name !== "user_id" && c.name !== "user_id_kind",
    ),
  )(doc);
  const uid = mapObjectIdOrStringKind(doc.user_id, "spend_categories.user_id");
  row.user_id = uid.value;
  row.user_id_kind = uid.kind;
  row.extra = collectExtra(doc, SPEND_CATEGORIES_DECLARED, true);
  return row;
}

const SPEND_TXS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text"),
  col("user_id_kind", "text"),
  col("wallet_id", "objectid"),
  col("category_id", "objectid"),
  col("type", "text"),
  col("amount_minor", "exact_decimal"),
  col("occurred_on", "text"),
  col("note", "text"),
  col("merchant", "text"),
  col("external_ref", "text"),
  col("tags", "text[]"),
  col("source", "text"),
  col("import_id", "objectid"),
  col("fingerprint", "text"),
  col("extra", "jsonb"),
  ...tsCols(),
];
const SPEND_TXS_DECLARED = extraDeclaredSet(SPEND_TXS_COLS, ["user_id_kind"]);
function mapSpendTxsDoc(doc) {
  const row = standardMapper(
    "spend_txs",
    SPEND_TXS_COLS.filter(
      (c) => c.name !== "user_id" && c.name !== "user_id_kind",
    ),
  )(doc);
  const uid = mapObjectIdOrStringKind(doc.user_id, "spend_txs.user_id");
  row.user_id = uid.value;
  row.user_id_kind = uid.kind;
  row.extra = collectExtra(doc, SPEND_TXS_DECLARED, true);
  return row;
}

const COMMERCE_ORDERS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("order_number", "text"),
  col("user_id", "text"),
  col("items", "jsonb"),
  col("currency", "text"),
  col("subtotal_amount", "exact_decimal"),
  col("total_amount", "exact_decimal"),
  col("status", "text"),
  col("payment_status", "text"),
  col("payment_provider", "text"),
  col("checkout_session_id", "text"),
  col("shipping_address", "jsonb"),
  col("admin_note", "text"),
  col("paid_at", "timestamptz"),
  col("fulfilled_at", "timestamptz"),
  col("history", "jsonb"),
  col("extra", "jsonb"),
  ...tsCols(),
];
const COMMERCE_ORDERS_DECLARED = extraDeclaredSet(COMMERCE_ORDERS_COLS);
function mapCommerceOrdersDoc(doc) {
  const row = standardMapper("commerce_orders", COMMERCE_ORDERS_COLS)(doc);
  row.extra = collectExtra(doc, COMMERCE_ORDERS_DECLARED, true);
  return row;
}

const SOCIAL_REWARDS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid_or_text"),
  col("user_id_kind", "text"),
  col("quest_id", "objectid"),
  col("reward_status", "boolean"),
  col("type", "text"),
  col("action", "text"),
  col("legacy_payout_key", "text"),
  col("extra", "jsonb"),
  ...tsCols(),
];
const SOCIAL_REWARDS_DECLARED = extraDeclaredSet(SOCIAL_REWARDS_COLS, [
  "user_id_kind",
]);
function mapSocialRewardsDoc(doc) {
  const row = standardMapper(
    "social_rewards",
    SOCIAL_REWARDS_COLS.filter(
      (c) => c.name !== "user_id" && c.name !== "user_id_kind",
    ),
  )(doc);
  const uid = mapObjectIdOrStringKind(doc.user_id, "social_rewards.user_id");
  row.user_id = uid.value;
  row.user_id_kind = uid.kind;
  row.extra = collectExtra(doc, SOCIAL_REWARDS_DECLARED, true);
  return row;
}

// DDL Batch 4 (0057..0058) + Batch 5 (0060)

const ADMIN_MONEY_OPERATION_PREVIEWS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("token", "text", "token", { notNull: true }),
  col("kind", "text", "kind", { notNull: true }),
  col("actor_id", "text", "actor_id", { notNull: true }),
  col("params_key", "text", "params_key", { notNull: true }),
  col("state_hash", "text", "state_hash", { notNull: true }),
  col("summary", "jsonb", "summary", { notNull: true }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const ADMIN_MONEY_OPERATIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("operation", "text", "operation", { notNull: true }),
  col("lock_key", "text", "lock_key", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("actor_id", "text", "actor_id", { notNull: true }),
  col("actor_label", "text", "actor_label", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("params_key", "text", "params_key", { notNull: true }),
  col("preview_token", "text", "preview_token", { notNull: true }),
  col("before", "jsonb"),
  col("after", "jsonb"),
  col("result", "jsonb"),
  col("progress", "jsonb"),
  col("error", "text"),
  col("late_outcome", "jsonb"),
  col("started_at", "timestamptz", "started_at", { notNull: true }),
  col("finished_at", "timestamptz"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const MISSINGORDERS_COLS = [
  col("id", "objectid_or_text", "_id", { notNull: true }),
  col("id_kind", "text"),
  col("id_raw", "jsonb"),
  col("user_id", "objectid_or_text"),
  col("user_id_kind", "text"),
  col("user_id_raw", "jsonb"),
  col("offer_id", "text"),
  col("offer_id_kind", "text"),
  col("offer_id_raw", "jsonb"),
  col("offer_name", "text"),
  col("order_id", "text"),
  col("status", "text"),
  col("amount", "exact_decimal"),
  col("amount_raw", "jsonb"),
  col("currency", "text"),
  col("rejection_reason", "text"),
  col("rejection_reason_type", "text"),
  col("conversion_ids", "text[]"),
  col("remarks", "text"),
  col("purchase_date", "timestamptz"),
  col("purchase_date_kind", "text"),
  col("purchase_date_raw", "jsonb"),
  col("resolved_at", "timestamptz"),
  col("created_at", "timestamptz", "createdAt", {
    altMongoField: "created_at",
  }),
  col("created_at_kind", "text"),
  col("created_at_raw", "jsonb"),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
  }),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
  col("stored_absent_keys", "text[]"),
  col("stored_null_keys", "text[]"),
];
const MISSINGORDERS_EXCLUDED = [
  "id_kind",
  "id_raw",
  "user_id_kind",
  "user_id_raw",
  "offer_id_kind",
  "offer_id_raw",
  "amount_raw",
  "purchase_date_kind",
  "purchase_date_raw",
  "created_at_kind",
  "created_at_raw",
  "stored_absent_keys",
  "stored_null_keys",
];

const REFERRALPAYOUTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("referrer_id", "objectid", "referrer_id", { notNull: true }),
  col("referee_id", "objectid", "referee_id", { notNull: true }),
  col("source_conversion_id", "bigint", "source_conversion_id", {
    notNull: true,
  }),
  col("source_payout_key", "text", "source_payout_key", { notNull: true }),
  col("source_amount", "exact_decimal", "source_amount", { notNull: true }),
  col("source_net_cashback", "exact_decimal"),
  col("percent", "exact_decimal", "percent", { notNull: true }),
  col("bonus_amount", "exact_decimal", "bonus_amount", { notNull: true }),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("voided_at", "timestamptz"),
  col("paid_at", "timestamptz"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const QUEST_MEDIA_CLEANUP_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("quest_id", "objectid", "quest_id", { notNull: true }),
  col("cleanup_key", "text", "cleanup_key", { notNull: true }),
  col("payload_hash", "text", "payload_hash", { notNull: true }),
  col("replacement_revision", "integer", "replacement_revision", {
    notNull: true,
  }),
  col("reason", "text", "reason", { notNull: true }),
  col("asset", "jsonb", "asset", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("worker_token", "text"),
  col("lease_expires_at", "timestamptz"),
  col("last_error", "text"),
  col("deleted_at", "timestamptz"),
  col("delete_confirm_after", "timestamptz"),
  col("initial_delete_completed_at", "timestamptz"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const QUEST_MEDIA_WRITE_COMMANDS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("request_key", "text", "request_key", { notNull: true }),
  col("payload_hash", "text", "payload_hash", { notNull: true }),
  col("quest_id", "objectid", "quest_id", { notNull: true }),
  col("expected_revision", "integer", "expected_revision", { notNull: true }),
  col("expected_config_revision", "integer"),
  col("economic_change", "boolean"),
  col("task_v2_economic_change", "boolean"),
  col("status", "text", "status", { notNull: true }),
  col("attempt_token", "text", "attempt_token", { notNull: true }),
  col("lease_expires_at", "timestamptz"),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("planned_assets", "jsonb", "planned_assets", { notNull: true }),
  col("superseded_assets", "jsonb", "superseded_assets", { notNull: true }),
  col("committed_revision", "integer"),
  col("replacement_cleanup_completed_at", "timestamptz"),
  col("qa_marker", "text"),
  col("qa_cleanup_nonce_hash", "text"),
  col("qa_cleanup_objects_deleted_at", "timestamptz"),
  col("last_error", "text"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const ADMIN_POINT_GRANTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("when", "text", "when", { notNull: true }),
  col("give_at", "timestamptz"),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("point_name", "text", "point_name", { notNull: true }),
  col("points", "integer", "points", { notNull: true }),
  col("action", "text", "action", { notNull: true }),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("asked_by", "text", "asked_by", { notNull: true }),
  col("asked_by_name", "text", "asked_by_name", { notNull: true }),
  col("approved_by", "text"),
  col("approved_by_name", "text"),
  col("approved_at", "timestamptz"),
  col("cancelled_by", "text"),
  col("cancelled_by_name", "text"),
  col("cancelled_at", "timestamptz"),
  col("cancel_reason", "text"),
  col("failure_reason", "text"),
  col("ledger_point_id", "objectid"),
  col("lease_token", "text"),
  col("lease_expires_at", "timestamptz"),
  ...tsCols(),
  col("extra", "jsonb"),
];

const WITHDRAW_PAYOUT_IDENTIFIER_REJECTIONS_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("day", "text", "day", { notNull: true }),
  col("dto", "text", "dto", { notNull: true }),
  col("field", "text", "field", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("count", "integer", "count", { notNull: true }),
  col("updated_at", "timestamptz", "updatedAt", {
    altMongoField: "updated_at",
    notNull: true,
  }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  col("extra", "jsonb"),
];

const PARTNER_REREAD_HEALTH_COLS = [
  col("id", "text", "_id", { notNull: true }),
  col("consecutive_failures", "integer", "consecutive_failures", {
    notNull: true,
  }),
  col("consecutive_zero_row_runs", "integer", "consecutive_zero_row_runs", {
    notNull: true,
  }),
  col("first_zero_row_at", "timestamptz"),
  col("last_outcome", "text"),
  col("last_reason", "text"),
  col("dropped_no_currency", "integer", "dropped_no_currency", {
    notNull: true,
  }),
  col("failed_orders", "jsonb"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const USER_CONTACT_OTPS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid", "userId", {
    altMongoField: "user_id",
    notNull: true,
  }),
  col("channel", "text", "channel", { notNull: true }),
  col("target", "text", "target", { notNull: true }),
  col("otp_hash", "text", "otpHash", {
    altMongoField: "otp_hash",
    notNull: true,
  }),
  col("expires_at", "timestamptz", "expiresAt", {
    altMongoField: "expires_at",
    notNull: true,
  }),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("verified", "boolean", "verified", { notNull: true }),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const SPEND_BANK_CONNECTIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("saltedge_customer_id", "text", "saltedge_customer_id", {
    notNull: true,
  }),
  col("connection_id", "text"),
  col("provider_code", "text"),
  col("status", "text", "status", { notNull: true }),
  ...tsCols(),
  col("extra", "jsonb"),
];

const SPEND_IMPORT_JOBS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("mapper", "text"),
  col("import_hash", "text", "import_hash", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("error_code", "text"),
  col("parsed_sum_minor", "exact_decimal", "parsed_sum_minor", {
    notNull: true,
  }),
  col("file_sum_minor", "exact_decimal", "file_sum_minor", { notNull: true }),
  col("row_ok", "integer", "row_ok", { notNull: true }),
  col("row_reject", "integer", "row_reject", { notNull: true }),
  col("started_at", "timestamptz"),
  col("attempts", "integer", "attempts", { notNull: true }),
  col("finished_at", "timestamptz"),
  col("payload", "bytea"),
  col("filename", "text", "filename", { notNull: true }),
  ...tsCols(),
  col("extra", "jsonb"),
];

const CATALOG_BANNERS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("title", "text", "title", { notNull: true }),
  col("subtitle", "text"),
  col("image_url", "text", "image_url", { notNull: true }),
  col("image_alt", "text"),
  col("placement", "text", "placement", { notNull: true }),
  col("locale", "text", "locale", { notNull: true }),
  col("device", "text", "device", { notNull: true }),
  col("cta_type", "text", "cta_type", { notNull: true }),
  col("cta_value", "text"),
  col("priority", "integer", "priority", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("starts_at", "timestamptz"),
  col("ends_at", "timestamptz"),
  col("created_by", "text"),
  col("updated_by", "text"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const CATALOG_PRODUCTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("title", "text", "title", { notNull: true }),
  col("slug", "text", "slug", { notNull: true }),
  col("description", "text"),
  col("brand_id", "objectid", "brand_id", { notNull: true }),
  col("offer_id", "objectid"),
  col("shop_slug", "text"),
  col("default_sku", "text", "default_sku", { notNull: true }),
  col("price_amount", "exact_decimal", "price_amount", { notNull: true }),
  col("currency", "text", "currency", { notNull: true }),
  col("inventory_quantity", "integer", "inventory_quantity", { notNull: true }),
  col("reserved_quantity", "integer", "reserved_quantity", { notNull: true }),
  col("images", "text[]", "images", { notNull: true }),
  col("variants", "jsonb", "variants", { notNull: true }),
  col("tags", "text[]", "tags", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("published_at", "timestamptz"),
  col("scheduled_start_at", "timestamptz"),
  col("scheduled_end_at", "timestamptz"),
  col("seo_title", "text"),
  col("seo_description", "text"),
  col("created_by", "text"),
  col("updated_by", "text"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const COMMERCE_CARTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "text", "user_id", { notNull: true }),
  col("items", "jsonb", "items", { notNull: true }),
  col("currency", "text", "currency", { notNull: true }),
  col("subtotal_amount", "exact_decimal", "subtotal_amount", {
    notNull: true,
  }),
  col("status", "text", "status", { notNull: true }),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const COMMERCE_PAYMENT_ATTEMPTS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("order_id", "objectid", "order_id", { notNull: true }),
  col("user_id", "text", "user_id", { notNull: true }),
  col("provider", "text", "provider", { notNull: true }),
  col("provider_session_id", "text"),
  col("checkout_url", "text"),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("amount", "exact_decimal", "amount", { notNull: true }),
  col("currency", "text", "currency", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("provider_event_ids", "text[]", "provider_event_ids", { notNull: true }),
  ...tsCols(),
  col("extra", "jsonb"),
];

const COMMERCE_INVENTORY_RESERVATIONS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("product_id", "objectid", "product_id", { notNull: true }),
  col("order_id", "objectid", "order_id", { notNull: true }),
  col("user_id", "text", "user_id", { notNull: true }),
  col("variant_sku", "text", "variant_sku", { notNull: true }),
  col("quantity", "integer", "quantity", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  ...tsCols(),
  col("extra", "jsonb"),
];

const REFERRALVISITS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("view_id", "text", "view_id", { notNull: true }),
  col("referral_code", "text", "referral_code", { notNull: true }),
  col("link_shape", "text"),
  col("device", "text", "device", { notNull: true }),
  col("consent_granted", "boolean", "consent_granted", { notNull: true }),
  col("steps_reached", "text[]", "steps_reached", { notNull: true }),
  col("trail", "jsonb", "trail", { notNull: true }),
  col("first_seen_at", "timestamptz", "first_seen_at", { notNull: true }),
  col("last_seen_at", "timestamptz", "last_seen_at", { notNull: true }),
  col("converted_user_id", "objectid"),
  col("converted_at", "timestamptz"),
  col("expires_at", "timestamptz"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const REFERRALPROGRAMMES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("cash_tag_en", "text"),
  col("cash_tag_th", "text"),
  col("cash_lead_en", "text"),
  col("cash_lead_th", "text"),
  col("cash_body_en", "text"),
  col("cash_body_th", "text"),
  col("cash_fine_en", "text"),
  col("cash_fine_th", "text"),
  col("inviter_reward_percent", "exact_decimal"),
  col("inviter_max_cap", "exact_decimal"),
  col("inviter_max_conversions", "integer"),
  col("friend_purchase_window_days", "integer"),
  col("referral_bonus_enabled", "boolean"),
  col("referral_bonus_paused", "boolean"),
  col("inviter_bonus_started_at", "timestamptz"),
  col("referral_v2_started_at", "timestamptz"),
  col("bonus_period_starts_at", "timestamptz"),
  col("bonus_period_ends_at", "timestamptz"),
  col("bonus_period_max_conversions", "integer"),
  col("bonus_period_max_cap", "exact_decimal"),
  col("singleton_key", "text"),
  col("updated_by", "text"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const REFERRALFUNNELDAYS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("day", "text", "day", { notNull: true }),
  col("device", "text", "device", { notNull: true }),
  col("step", "text", "step", { notNull: true }),
  col("consent_granted", "boolean", "consent_granted", { notNull: true }),
  col("count", "integer", "count", { notNull: true }),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const REFERRALLINKOPENS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("referral_code", "text", "referral_code", { notNull: true }),
  col("link_shape", "text", "link_shape", { notNull: true }),
  col("resolved", "boolean", "resolved", { notNull: true }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const REFERRALCODEENTRIES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("typed", "text", "typed", { notNull: true }),
  col("resolved_inviter_id", "objectid"),
  col("source", "text", "source", { notNull: true }),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const REFERRALCLAIMS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("claimant_id", "objectid"),
  col("named_by", "text"),
  col("evidence", "text"),
  col("masked", "text"),
  col("referral_code", "text"),
  col("inviter_id", "objectid", "inviter_id", { notNull: true }),
  col("status", "text", "status", { notNull: true }),
  col("decided_by", "text"),
  col("decided_at", "timestamptz"),
  col("decided_reason", "text"),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const REFERRALSHARES_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("referrer_id", "objectid", "referrer_id", { notNull: true }),
  col("referral_code", "text", "referral_code", { notNull: true }),
  col("channel", "text", "channel", { notNull: true }),
  col("shared_at", "timestamptz", "shared_at", { notNull: true }),
  col("expires_at", "timestamptz", "expires_at", { notNull: true }),
  ...tsCols(),
  col("version", "integer", "__v"),
  col("extra", "jsonb"),
];

const REFERRAL_ATTRIBUTION_REPAIRS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("seq", "integer", "seq", { notNull: true }),
  col("action", "text", "action", { notNull: true }),
  col("friend_id", "text", "friend_id", { notNull: true }),
  col("from_inviter", "text"),
  col("to_inviter", "text"),
  col("actor_id", "text", "actor_id", { notNull: true }),
  col("actor_label", "text", "actor_label", { notNull: true }),
  col("reason", "text", "reason", { notNull: true }),
  col("occurred_at", "timestamptz", "occurred_at", { notNull: true }),
  col("reverts", "text"),
  col("prev_hash", "text"),
  col("hash", "text", "hash", { notNull: true }),
  col("extra", "jsonb"),
];

export const TABLE_SPECS = {
  users: {
    table: "users",
    collection: "users",
    columns: USERS_COLS,
    childTable: "user_mycashback_links",
    childParentKey: "user_id",
    mapDoc: mapUsersDoc,
  },
  user_mycashback_links: {
    table: "user_mycashback_links",
    collection: "users",
    derivedFromParent: "users",
    columns: USER_MYCASHBACK_LINKS_COLS,
    orderByCols: ["user_id", "array_index"],
  },
  points: {
    table: "points",
    collection: "points",
    columns: POINTS_COLS,
    mapDoc: mapPointsDoc,
  },
  daily_checkins: {
    table: "daily_checkins",
    collection: "daily_checkins",
    columns: DAILY_CHECKINS_COLS,
    mapDoc: standardMapper("daily_checkins", DAILY_CHECKINS_COLS),
  },
  conversions: {
    table: "conversions",
    collection: "conversions",
    columns: CONVERSIONS_COLS,
    mapDoc: standardMapper("conversions", CONVERSIONS_COLS),
  },
  withdraws: {
    table: "withdraws",
    collection: "withdraws",
    columns: WITHDRAWS_COLS,
    mapDoc: standardMapper("withdraws", WITHDRAWS_COLS),
  },
  wallet_adjustments: {
    table: "wallet_adjustments",
    collection: "walletadjustments",
    columns: WALLET_ADJUSTMENTS_COLS,
    mapDoc: mapWalletAdjustmentsDoc,
  },
  payout_records: {
    table: "payout_records",
    collection: "payout_records",
    columns: PAYOUT_RECORDS_COLS,
    mapDoc: standardMapper("payout_records", PAYOUT_RECORDS_COLS),
  },
  withdraw_methods: {
    table: "withdraw_methods",
    collection: "withdrawmethods",
    columns: WITHDRAW_METHODS_COLS,
    mapDoc: standardMapper("withdraw_methods", WITHDRAW_METHODS_COLS),
  },
  scheduled_rewards: {
    table: "scheduled_rewards",
    collection: "scheduled_rewards",
    columns: SCHEDULED_REWARDS_COLS,
    mapDoc: standardMapper("scheduled_rewards", SCHEDULED_REWARDS_COLS),
  },
  reward_key_refusals: {
    table: "reward_key_refusals",
    collection: "reward_key_refusals",
    columns: REWARD_KEY_REFUSALS_COLS,
    mapDoc: standardMapper("reward_key_refusals", REWARD_KEY_REFUSALS_COLS),
  },
  reward_key_releases: {
    table: "reward_key_releases",
    collection: "reward_key_releases",
    columns: REWARD_KEY_RELEASES_COLS,
    mapDoc: standardMapper("reward_key_releases", REWARD_KEY_RELEASES_COLS),
  },
  withdraw_fee_coupons: {
    table: "withdraw_fee_coupons",
    collection: "withdraw_fee_coupons",
    columns: WITHDRAW_FEE_COUPONS_COLS,
    mapDoc: standardMapper("withdraw_fee_coupons", WITHDRAW_FEE_COUPONS_COLS),
  },
  withdraw_fee_coupon_redemptions: {
    table: "withdraw_fee_coupon_redemptions",
    collection: "withdraw_fee_coupon_redemptions",
    columns: WITHDRAW_FEE_COUPON_REDEMPTIONS_COLS,
    mapDoc: standardMapper(
      "withdraw_fee_coupon_redemptions",
      WITHDRAW_FEE_COUPON_REDEMPTIONS_COLS,
    ),
  },
  gogopass_benefit_redemptions: {
    table: "gogopass_benefit_redemptions",
    collection: "gogopass_benefit_redemptions",
    columns: GOGOPASS_BENEFIT_REDEMPTIONS_COLS,
    mapDoc: standardMapper(
      "gogopass_benefit_redemptions",
      GOGOPASS_BENEFIT_REDEMPTIONS_COLS,
    ),
  },
  fee_rates: {
    table: "fee_rates",
    collection: "feerates",
    columns: FEE_RATES_COLS,
    mapDoc: mapFeeRatesDoc,
  },
  memberships: {
    table: "memberships",
    collection: "memberships",
    columns: MEMBERSHIPS_COLS,
    mapDoc: mapMembershipsDoc,
  },
  membership_tiers: {
    table: "membership_tiers",
    collection: "membershiptiers",
    columns: MEMBERSHIP_TIERS_COLS,
    mapDoc: mapMembershipTiersDoc,
  },
  user_mycashbacks: {
    table: "user_mycashbacks",
    collection: "usermycashbacks",
    columns: USER_MYCASHBACKS_COLS,
    childTable: "user_mycashback_balances",
    childParentKey: "user_mycashback_id",
    mapDoc: mapUserMyCashbacksDoc,
  },
  user_mycashback_balances: {
    table: "user_mycashback_balances",
    collection: "usermycashbacks",
    derivedFromParent: "user_mycashbacks",
    columns: USER_MYCASHBACK_BALANCES_COLS,
    orderByCols: ["user_mycashback_id", "array_index"],
  },
  gogopass_billing_events: {
    table: "gogopass_billing_events",
    collection: "gogopass_billing_events",
    columns: GOGOPASS_BILLING_EVENTS_COLS,
    mapDoc: mapGoGoPassBillingEventsDoc,
  },
  gogopass_enrollment_permits: {
    table: "gogopass_enrollment_permits",
    collection: "gogopass_enrollment_permits",
    columns: GOGOPASS_ENROLLMENT_PERMITS_COLS,
    mapDoc: mapGoGoPassEnrollmentPermitsDoc,
  },
  categories: {
    table: "categories",
    collection: "categories",
    columns: CATEGORIES_COLS,
    mapDoc: mapCategoriesDoc,
  },
  brands: {
    table: "brands",
    collection: "brands",
    columns: BRANDS_COLS,
    mapDoc: mapBrandsDoc,
  },
  brand_routes: {
    table: "brand_routes",
    collection: "brand_routes",
    columns: BRAND_ROUTES_COLS,
    mapDoc: standardMapper("brand_routes", BRAND_ROUTES_COLS),
  },
  offers: {
    table: "offers",
    collection: "offers",
    columns: OFFERS_COLS,
    mapDoc: mapOffersDoc,
  },
  coupons: {
    table: "coupons",
    collection: "coupons",
    columns: COUPONS_COLS,
    mapDoc: mapCouponsDoc,
  },
  involve_shops: {
    table: "involve_shops",
    collection: "involve_shops",
    columns: INVOLVE_SHOPS_COLS,
    mapDoc: mapInvolveShopsDoc,
  },
  involve_campaigns: {
    table: "involve_campaigns",
    collection: "involve_campaigns",
    columns: INVOLVE_CAMPAIGNS_COLS,
    mapDoc: mapInvolveCampaignsDoc,
  },
  deeplinks: {
    table: "deeplinks",
    collection: "deeplinks",
    columns: DEEPLINKS_COLS,
    mapDoc: mapDeeplinksDoc,
  },
  quests: {
    table: "quests",
    collection: "quests",
    columns: QUESTS_COLS,
    mapDoc: mapQuestsDoc,
  },
  mission_orders: {
    table: "mission_orders",
    collection: "missionorders",
    columns: MISSION_ORDERS_COLS,
    mapDoc: mapMissionOrdersDoc,
  },
  brand_terms_versions: {
    table: "brand_terms_versions",
    collection: "brand_terms_versions",
    columns: BRAND_TERMS_VERSIONS_COLS,
    mapDoc: mapBrandTermsVersionsDoc,
  },
  flash_sale_campaigns: {
    table: "flash_sale_campaigns",
    collection: "flash_sale_campaigns",
    columns: FLASH_SALE_CAMPAIGNS_COLS,
    mapDoc: mapFlashSaleCampaignsDoc,
  },
  sponsor_accounts: {
    table: "sponsor_accounts",
    collection: "sponsor_accounts",
    columns: SPONSOR_ACCOUNTS_COLS,
    mapDoc: standardMapper("sponsor_accounts", SPONSOR_ACCOUNTS_COLS),
  },
  sponsor_campaigns: {
    table: "sponsor_campaigns",
    collection: "sponsor_campaigns",
    columns: SPONSOR_CAMPAIGNS_COLS,
    mapDoc: standardMapper("sponsor_campaigns", SPONSOR_CAMPAIGNS_COLS),
  },
  sponsor_invoices: {
    table: "sponsor_invoices",
    collection: "sponsor_invoices",
    columns: SPONSOR_INVOICES_COLS,
    mapDoc: standardMapper("sponsor_invoices", SPONSOR_INVOICES_COLS),
  },
  sponsor_links: {
    table: "sponsor_links",
    collection: "sponsor_links",
    columns: SPONSOR_LINKS_COLS,
    mapDoc: standardMapper("sponsor_links", SPONSOR_LINKS_COLS),
  },
  sponsored_missions: {
    table: "sponsored_missions",
    collection: "sponsored_missions",
    columns: SPONSORED_MISSIONS_COLS,
    mapDoc: standardMapper("sponsored_missions", SPONSORED_MISSIONS_COLS),
  },
  attribution_events: {
    table: "attribution_events",
    collection: "attribution_events",
    columns: ATTRIBUTION_EVENTS_COLS,
    mapDoc: mapAttributionEventsDoc,
  },
  // Remaining 0001..0042 tables
  market_app_chrome: {
    table: "market_app_chrome",
    collection: "market_app_chrome",
    columns: MARKET_APP_CHROME_COLS,
    mapDoc: standardMapper("market_app_chrome", MARKET_APP_CHROME_COLS),
    idKind: "identity_key",
    mongoIdKind: "objectid",
    conflictCols: ["market", "slot"],
    orderByCols: ["market", "slot"],
    mongoSort: { market: 1, slot: 1 },
  },
  daily_checkin_first_claim_fences: {
    table: "daily_checkin_first_claim_fences",
    collection: "daily_checkin_first_claim_fences",
    columns: DAILY_CHECKIN_FIRST_CLAIM_FENCES_COLS,
    mapDoc: standardMapper(
      "daily_checkin_first_claim_fences",
      DAILY_CHECKIN_FIRST_CLAIM_FENCES_COLS,
    ),
    idKind: "identity_key",
    mongoIdKind: "objectid",
    conflictCols: ["user_id"],
    orderByCols: ["user_id"],
    mongoSort: { user_id: 1 },
  },
  market_home_layout: {
    table: "market_home_layout",
    collection: "market_home_layout",
    columns: MARKET_HOME_LAYOUT_COLS,
    mapDoc: standardMapper("market_home_layout", MARKET_HOME_LAYOUT_COLS),
    idKind: "identity_key",
    mongoIdKind: "objectid",
    conflictCols: ["market"],
    orderByCols: ["market"],
    mongoSort: { market: 1 },
  },
  app_open_popup_sets: {
    table: "app_open_popup_sets",
    collection: "app_open_popup_sets",
    columns: APP_OPEN_POPUP_SETS_COLS,
    mapDoc: standardMapper("app_open_popup_sets", APP_OPEN_POPUP_SETS_COLS),
    idKind: "identity_key",
    mongoIdKind: "objectid",
    conflictCols: ["key"],
    orderByCols: ["key"],
    mongoSort: { key: 1 },
  },
  tracking_test_orders: {
    table: "tracking_test_orders",
    collection: "tracking_test_orders",
    columns: TRACKING_TEST_ORDERS_COLS,
    mapDoc: standardMapper("tracking_test_orders", TRACKING_TEST_ORDERS_COLS),
    idKind: "mixed",
  },
  ops_alert_deliveries: {
    table: "ops_alert_deliveries",
    collection: "opsalertdeliveries",
    columns: OPS_ALERT_DELIVERIES_COLS,
    mapDoc: mapOpsAlertDeliveriesDoc,
    idKind: "keyless_identity",
    mongoIdKind: "objectid",
    conflictCols: null,
  },
  partner_order_notices: {
    table: "partner_order_notices",
    collection: "partner_order_notices",
    columns: PARTNER_ORDER_NOTICES_COLS,
    mapDoc: standardMapper("partner_order_notices", PARTNER_ORDER_NOTICES_COLS),
    idKind: "keyless_identity",
    mongoIdKind: "objectid",
    conflictCols: null,
  },
  scheduled_flow_health: {
    table: "scheduled_flow_health",
    collection: "scheduled_flow_health",
    columns: SCHEDULED_FLOW_HEALTH_COLS,
    mapDoc: standardMapper("scheduled_flow_health", SCHEDULED_FLOW_HEALTH_COLS),
    idKind: "identity_key",
    mongoIdKind: "text",
    conflictCols: ["flow"],
    orderByCols: ["flow"],
    mongoSort: { _id: 1 },
  },
  scheduler_heartbeats: {
    table: "scheduler_heartbeats",
    collection: "scheduler_heartbeats",
    columns: SCHEDULER_HEARTBEATS_COLS,
    mapDoc: standardMapper("scheduler_heartbeats", SCHEDULER_HEARTBEATS_COLS),
    idKind: "identity_key",
    mongoIdKind: "text",
    conflictCols: ["id"],
    orderByCols: ["id"],
    mongoSort: { _id: 1 },
  },
  shop_orders_watch_runs: {
    table: "shop_orders_watch_runs",
    collection: "shop_orders_watch_runs",
    columns: SHOP_ORDERS_WATCH_RUNS_COLS,
    mapDoc: mapShopOrdersWatchRunsDoc,
    idKind: "identity_key",
    mongoIdKind: "text",
    conflictCols: ["day"],
    orderByCols: ["day"],
    mongoSort: { _id: 1 },
  },
  untagged_order_alert_settings: {
    table: "untagged_order_alert_settings",
    collection: "untagged_order_alert_settings",
    columns: UNTAGGED_ORDER_ALERT_SETTINGS_COLS,
    mapDoc: mapUntaggedOrderAlertSettingsDoc,
    idKind: "identity_key",
    mongoIdKind: "text",
    conflictCols: ["id"],
    orderByCols: ["id"],
    mongoSort: { _id: 1 },
  },
  discover_sections: {
    table: "discover_sections",
    collection: "discoversections",
    columns: DISCOVER_SECTIONS_COLS,
    mapDoc: standardMapper("discover_sections", DISCOVER_SECTIONS_COLS),
  },
  featured_search_terms: {
    table: "featured_search_terms",
    collection: "featuredsearchterms",
    columns: FEATURED_SEARCH_TERMS_COLS,
    mapDoc: mapFeaturedSearchTermsDoc,
  },
  search_blacklists: {
    table: "search_blacklists",
    collection: "searchblacklists",
    columns: SEARCH_BLACKLISTS_COLS,
    mapDoc: mapSearchBlacklistsDoc,
  },
  quest_conversion_score_events: {
    table: "quest_conversion_score_events",
    collection: "quest_conversion_score_events",
    columns: QUEST_CONVERSION_SCORE_EVENTS_COLS,
    mapDoc: standardMapper(
      "quest_conversion_score_events",
      QUEST_CONVERSION_SCORE_EVENTS_COLS,
    ),
  },
  quest_conversion_score_states: {
    table: "quest_conversion_score_states",
    collection: "quest_conversion_score_states",
    columns: QUEST_CONVERSION_SCORE_STATES_COLS,
    mapDoc: standardMapper(
      "quest_conversion_score_states",
      QUEST_CONVERSION_SCORE_STATES_COLS,
    ),
  },
  quest_provisional_score_jobs: {
    table: "quest_provisional_score_jobs",
    collection: "quest_provisional_score_jobs",
    columns: QUEST_PROVISIONAL_SCORE_JOBS_COLS,
    mapDoc: mapQuestProvisionalScoreJobsDoc,
  },
  quest_provisional_score_leases: {
    table: "quest_provisional_score_leases",
    collection: "quest_provisional_score_leases",
    columns: QUEST_PROVISIONAL_SCORE_LEASES_COLS,
    mapDoc: mapQuestProvisionalScoreLeasesDoc,
  },
  quest_user_score_projections: {
    table: "quest_user_score_projections",
    collection: "quest_user_score_projections",
    columns: QUEST_USER_SCORE_PROJECTIONS_COLS,
    mapDoc: standardMapper(
      "quest_user_score_projections",
      QUEST_USER_SCORE_PROJECTIONS_COLS,
    ),
  },
  user_admins: {
    table: "user_admins",
    collection: "useradmins",
    columns: USER_ADMINS_COLS,
    mapDoc: mapUserAdminsDoc,
  },
  all_brand_banners: {
    table: "all_brand_banners",
    collection: "all_brand_banners",
    columns: ALL_BRAND_BANNERS_COLS,
    mapDoc: makeBannerMapper(
      "all_brand_banners",
      ALL_BRAND_BANNERS_COLS,
      false,
    ),
  },
  banners: {
    table: "banners",
    collection: "banners",
    columns: BANNERS_COLS,
    mapDoc: makeBannerMapper("banners", BANNERS_COLS, false),
  },
  landing_rail_configs: {
    table: "landing_rail_configs",
    collection: "landingrailconfigs",
    columns: LANDING_RAIL_CONFIGS_COLS,
    mapDoc: mapLandingRailConfigsDoc,
  },
  specific_page_banners: {
    table: "specific_page_banners",
    collection: "specific_page_banners",
    columns: SPECIFIC_PAGE_BANNERS_COLS,
    mapDoc: makeBannerMapper(
      "specific_page_banners",
      SPECIFIC_PAGE_BANNERS_COLS,
      true,
    ),
  },
  tracking_taps: {
    table: "tracking_taps",
    collection: "tracking_taps",
    columns: TRACKING_TAPS_COLS,
    mapDoc: standardMapper("tracking_taps", TRACKING_TAPS_COLS),
  },
  support_messages: {
    table: "support_messages",
    collection: "support_messages",
    columns: SUPPORT_MESSAGES_COLS,
    mapDoc: mapSupportMessagesDoc,
  },
  support_threads: {
    table: "support_threads",
    collection: "support_threads",
    columns: SUPPORT_THREADS_COLS,
    mapDoc: mapSupportThreadsDoc,
  },
  affiliate_mint_reservations: {
    table: "affiliate_mint_reservations",
    collection: "affiliate_mint_reservations",
    columns: AFFILIATE_MINT_RESERVATIONS_COLS,
    mapDoc: mapAffiliateMintReservationsDoc,
    idKind: "mixed",
  },
  partner_feed_baselines: {
    table: "partner_feed_baselines",
    collection: "partner_feed_baselines",
    columns: PARTNER_FEED_BASELINES_COLS,
    mapDoc: mapPartnerFeedBaselinesDoc,
    idKind: "text",
  },
  notification_campaigns: {
    table: "notification_campaigns",
    collection: "notification_campaigns",
    columns: NOTIFICATION_CAMPAIGNS_COLS,
    mapDoc: mapNotificationCampaignsDoc,
  },
  gogosense_activation_events: {
    table: "gogosense_activation_events",
    collection: "gogosense_activation_events",
    columns: GOGOSENSE_ACTIVATION_EVENTS_COLS,
    mapDoc: mapGogosenseActivationEventsDoc,
  },
  gogosense_detection_events: {
    table: "gogosense_detection_events",
    collection: "gogosense_detection_events",
    columns: GOGOSENSE_DETECTION_EVENTS_COLS,
    mapDoc: mapGogosenseDetectionEventsDoc,
  },
  gogosense_merchants: {
    table: "gogosense_merchants",
    collection: "gogosense_merchants",
    columns: GOGOSENSE_MERCHANTS_COLS,
    mapDoc: standardMapper("gogosense_merchants", GOGOSENSE_MERCHANTS_COLS),
  },
  gogosense_screenshot_jobs: {
    table: "gogosense_screenshot_jobs",
    collection: "gogosense_screenshot_jobs",
    columns: GOGOSENSE_SCREENSHOT_JOBS_COLS,
    mapDoc: standardMapper(
      "gogosense_screenshot_jobs",
      GOGOSENSE_SCREENSHOT_JOBS_COLS,
    ),
  },
  gogosense_user_settings: {
    table: "gogosense_user_settings",
    collection: "gogosense_user_settings",
    columns: GOGOSENSE_USER_SETTINGS_COLS,
    mapDoc: mapGogosenseUserSettingsDoc,
  },
  legal_document_revisions: {
    table: "legal_document_revisions",
    collection: "legal_document_revisions",
    columns: LEGAL_DOCUMENT_REVISIONS_COLS,
    mapDoc: mapLegalDocumentRevisionsDoc,
  },
  legal_documents: {
    table: "legal_documents",
    collection: "legal_documents",
    columns: LEGAL_DOCUMENTS_COLS,
    mapDoc: mapLegalDocumentsDoc,
  },
  flash_sale_market_locks: {
    table: "flash_sale_market_locks",
    collection: "flash_sale_market_locks",
    columns: FLASH_SALE_MARKET_LOCKS_COLS,
    mapDoc: standardMapper(
      "flash_sale_market_locks",
      FLASH_SALE_MARKET_LOCKS_COLS,
    ),
    idKind: "text",
  },
  // DDL Batch 1 (0043..0046)
  admin_login_failures: {
    table: "admin_login_failures",
    collection: "admin_login_failures",
    columns: ADMIN_LOGIN_FAILURES_COLS,
    mapDoc: mapAdminLoginFailuresDoc,
    idKind: "text",
  },
  admin_security_locks: {
    table: "admin_security_locks",
    collection: "admin_security_locks",
    columns: ADMIN_SECURITY_LOCKS_COLS,
    mapDoc: standardMapper("admin_security_locks", ADMIN_SECURITY_LOCKS_COLS),
    idKind: "text",
  },
  top_brand_configs: {
    table: "top_brand_configs",
    collection: "topbrandconfigs",
    columns: TOP_BRAND_CONFIGS_COLS,
    mapDoc: mapTopBrandConfigsDoc,
  },
  admin_regions: {
    table: "admin_regions",
    collection: "admin_regions",
    columns: ADMIN_REGIONS_COLS,
    mapDoc: standardMapper("admin_regions", ADMIN_REGIONS_COLS),
  },
  countries: {
    table: "countries",
    collection: "countries",
    columns: COUNTRIES_COLS,
    mapDoc: standardMapper("countries", COUNTRIES_COLS),
  },
  floating_widget_sets: {
    table: "floating_widget_sets",
    collection: "floating_widget_sets",
    columns: FLOATING_WIDGET_SETS_COLS,
    mapDoc: standardMapper("floating_widget_sets", FLOATING_WIDGET_SETS_COLS),
  },
  product_access: {
    table: "product_access",
    collection: "product_access",
    columns: PRODUCT_ACCESS_COLS,
    mapDoc: standardMapper("product_access", PRODUCT_ACCESS_COLS),
  },
  product_access_grants: {
    table: "product_access_grants",
    collection: "product_access_grants",
    columns: PRODUCT_ACCESS_GRANTS_COLS,
    mapDoc: standardMapper("product_access_grants", PRODUCT_ACCESS_GRANTS_COLS),
  },
  programme_rules: {
    table: "programme_rules",
    collection: "programme_rules",
    columns: PROGRAMME_RULES_COLS,
    mapDoc: standardMapper("programme_rules", PROGRAMME_RULES_COLS),
  },
  terms_acceptances: {
    table: "terms_acceptances",
    collection: "terms_acceptances",
    columns: TERMS_ACCEPTANCES_COLS,
    mapDoc: standardMapper("terms_acceptances", TERMS_ACCEPTANCES_COLS),
  },
  terms_decisions: {
    table: "terms_decisions",
    collection: "terms_decisions",
    columns: TERMS_DECISIONS_COLS,
    mapDoc: standardMapper("terms_decisions", TERMS_DECISIONS_COLS),
  },
  data_export_claims: {
    table: "data_export_claims",
    collection: "data-export-claim",
    columns: DATA_EXPORT_CLAIMS_COLS,
    mapDoc: standardMapper("data_export_claims", DATA_EXPORT_CLAIMS_COLS),
    idKind: "mixed",
  },
  mycashback_claim_otps: {
    table: "mycashback_claim_otps",
    collection: "mycashbackclaimotps",
    columns: MYCASHBACK_CLAIM_OTPS_COLS,
    mapDoc: standardMapper("mycashback_claim_otps", MYCASHBACK_CLAIM_OTPS_COLS),
  },
  notification_deliveries: {
    table: "notification_deliveries",
    collection: "notificationdeliveries",
    columns: NOTIFICATION_DELIVERIES_COLS,
    mapDoc: mapNotificationDeliveriesDoc,
  },
  notification_preferences: {
    table: "notification_preferences",
    collection: "notificationpreferences",
    columns: NOTIFICATION_PREFERENCES_COLS,
    mapDoc: standardMapper(
      "notification_preferences",
      NOTIFICATION_PREFERENCES_COLS,
    ),
  },
  push_devices: {
    table: "push_devices",
    collection: "pushdevices",
    columns: PUSH_DEVICES_COLS,
    mapDoc: standardMapper("push_devices", PUSH_DEVICES_COLS),
  },
  push_outbox: {
    table: "push_outbox",
    collection: "push_outbox",
    columns: PUSH_OUTBOX_COLS,
    mapDoc: standardMapper("push_outbox", PUSH_OUTBOX_COLS),
  },
  quest_task_activities: {
    table: "quest_task_activities",
    collection: "quest_task_activities",
    columns: QUEST_TASK_ACTIVITIES_COLS,
    mapDoc: standardMapper("quest_task_activities", QUEST_TASK_ACTIVITIES_COLS),
  },
  user_identities: {
    table: "user_identities",
    collection: "user_identities",
    columns: USER_IDENTITIES_COLS,
    mapDoc: standardMapper("user_identities", USER_IDENTITIES_COLS),
  },
  policies: {
    table: "policies",
    collection: "policies",
    columns: POLICIES_COLS,
    mapDoc: standardMapper("policies", POLICIES_COLS),
  },
  policy_category_sources: {
    table: "policy_category_sources",
    collection: "policy_category_sources",
    columns: POLICY_CATEGORY_SOURCES_COLS,
    mapDoc: standardMapper(
      "policy_category_sources",
      POLICY_CATEGORY_SOURCES_COLS,
    ),
  },
  policy_integrity_states: {
    table: "policy_integrity_states",
    collection: "policy_integrity_states",
    columns: POLICY_INTEGRITY_STATES_COLS,
    mapDoc: standardMapper(
      "policy_integrity_states",
      POLICY_INTEGRITY_STATES_COLS,
    ),
  },
  policy_lifecycle_commands: {
    table: "policy_lifecycle_commands",
    collection: "policy_lifecycle_commands",
    columns: POLICY_LIFECYCLE_COMMANDS_COLS,
    mapDoc: standardMapper(
      "policy_lifecycle_commands",
      POLICY_LIFECYCLE_COMMANDS_COLS,
    ),
  },
  policy_media_asset_registry: {
    table: "policy_media_asset_registry",
    collection: "policy_media_asset_registry",
    columns: POLICY_MEDIA_ASSET_REGISTRY_COLS,
    mapDoc: standardMapper(
      "policy_media_asset_registry",
      POLICY_MEDIA_ASSET_REGISTRY_COLS,
    ),
  },
  policy_media_cleanup: {
    table: "policy_media_cleanup",
    collection: "policy_media_cleanup",
    columns: POLICY_MEDIA_CLEANUP_COLS,
    mapDoc: standardMapper("policy_media_cleanup", POLICY_MEDIA_CLEANUP_COLS),
  },
  policy_media_write_commands: {
    table: "policy_media_write_commands",
    collection: "policy_media_write_commands",
    columns: POLICY_MEDIA_WRITE_COMMANDS_COLS,
    mapDoc: standardMapper(
      "policy_media_write_commands",
      POLICY_MEDIA_WRITE_COMMANDS_COLS,
    ),
  },
  // DDL Batch 2 (0047..0052)
  campaign_inbox_cursors: {
    table: "campaign_inbox_cursors",
    collection: "campaign_inbox_cursors",
    columns: CAMPAIGN_INBOX_CURSORS_COLS,
    mapDoc: standardMapper(
      "campaign_inbox_cursors",
      CAMPAIGN_INBOX_CURSORS_COLS,
    ),
  },
  campaign_inbox_items: {
    table: "campaign_inbox_items",
    collection: "campaign_inbox_items",
    columns: CAMPAIGN_INBOX_ITEMS_COLS,
    mapDoc: standardMapper("campaign_inbox_items", CAMPAIGN_INBOX_ITEMS_COLS),
  },
  campaign_outbox: {
    table: "campaign_outbox",
    collection: "campaign_outbox",
    columns: CAMPAIGN_OUTBOX_COLS,
    mapDoc: standardMapper("campaign_outbox", CAMPAIGN_OUTBOX_COLS),
  },
  campaign_recipients: {
    table: "campaign_recipients",
    collection: "campaign_recipients",
    columns: CAMPAIGN_RECIPIENTS_COLS,
    mapDoc: standardMapper("campaign_recipients", CAMPAIGN_RECIPIENTS_COLS),
  },
  expo_push_receipts: {
    table: "expo_push_receipts",
    collection: "expo_push_receipts",
    columns: EXPO_PUSH_RECEIPTS_COLS,
    mapDoc: standardMapper("expo_push_receipts", EXPO_PUSH_RECEIPTS_COLS),
  },
  notification_skip_counts: {
    table: "notification_skip_counts",
    collection: "notification_skip_counts",
    columns: NOTIFICATION_SKIP_COUNTS_COLS,
    mapDoc: standardMapper(
      "notification_skip_counts",
      NOTIFICATION_SKIP_COUNTS_COLS,
    ),
  },
  quest_account_transitions: {
    table: "quest_account_transitions",
    collection: "quest_account_transitions",
    columns: QUEST_ACCOUNT_TRANSITIONS_COLS,
    mapDoc: standardMapper(
      "quest_account_transitions",
      QUEST_ACCOUNT_TRANSITIONS_COLS,
    ),
  },
  quest_conversion_quarantine: {
    table: "quest_conversion_quarantine",
    collection: "quest_conversion_quarantine",
    columns: QUEST_CONVERSION_QUARANTINE_COLS,
    mapDoc: standardMapper(
      "quest_conversion_quarantine",
      QUEST_CONVERSION_QUARANTINE_COLS,
    ),
  },
  quest_conversion_transitions: {
    table: "quest_conversion_transitions",
    collection: "quest_conversion_transitions",
    columns: QUEST_CONVERSION_TRANSITIONS_COLS,
    mapDoc: standardMapper(
      "quest_conversion_transitions",
      QUEST_CONVERSION_TRANSITIONS_COLS,
    ),
  },
  quest_event_ingestions: {
    table: "quest_event_ingestions",
    collection: "quest_event_ingestions",
    columns: QUEST_EVENT_INGESTIONS_COLS,
    mapDoc: standardMapper(
      "quest_event_ingestions",
      QUEST_EVENT_INGESTIONS_COLS,
    ),
  },
  quest_outbox: {
    table: "quest_outbox",
    collection: "quest_outbox",
    columns: QUEST_OUTBOX_COLS,
    mapDoc: standardMapper("quest_outbox", QUEST_OUTBOX_COLS),
  },
  quest_source_config_fence: {
    table: "quest_source_config_fence",
    collection: "quest_source_config_fence",
    columns: QUEST_SOURCE_CONFIG_FENCE_COLS,
    mapDoc: standardMapper(
      "quest_source_config_fence",
      QUEST_SOURCE_CONFIG_FENCE_COLS,
    ),
    idKind: "text",
  },
  quest_task_contributions: {
    table: "quest_task_contributions",
    collection: "quest_task_contributions",
    columns: QUEST_TASK_CONTRIBUTIONS_COLS,
    mapDoc: standardMapper(
      "quest_task_contributions",
      QUEST_TASK_CONTRIBUTIONS_COLS,
    ),
  },
  quest_task_conversion_state: {
    table: "quest_task_conversion_state",
    collection: "quest_task_conversion_state",
    columns: QUEST_TASK_CONVERSION_STATE_COLS,
    mapDoc: standardMapper(
      "quest_task_conversion_state",
      QUEST_TASK_CONVERSION_STATE_COLS,
    ),
  },
  quest_task_progress: {
    table: "quest_task_progress",
    collection: "quest_task_progress",
    columns: QUEST_TASK_PROGRESS_COLS,
    mapDoc: standardMapper("quest_task_progress", QUEST_TASK_PROGRESS_COLS),
  },
  data_export_requests: {
    table: "data_export_requests",
    collection: "data-export-request",
    columns: DATA_EXPORT_REQUESTS_COLS,
    mapDoc: standardMapper("data_export_requests", DATA_EXPORT_REQUESTS_COLS),
  },
  email_otp_verifications: {
    table: "email_otp_verifications",
    collection: "emailotpverifications",
    columns: EMAIL_OTP_VERIFICATIONS_COLS,
    mapDoc: standardMapper(
      "email_otp_verifications",
      EMAIL_OTP_VERIFICATIONS_COLS,
    ),
  },
  mobile_auth_handoffs: {
    table: "mobile_auth_handoffs",
    collection: "mobileauthhandoffs",
    columns: MOBILE_AUTH_HANDOFFS_COLS,
    mapDoc: standardMapper("mobile_auth_handoffs", MOBILE_AUTH_HANDOFFS_COLS),
  },
  partner_apps: {
    table: "partner_apps",
    collection: "partner_apps",
    columns: PARTNER_APPS_COLS,
    mapDoc: standardMapper("partner_apps", PARTNER_APPS_COLS),
  },
  partner_chain_claims: {
    table: "partner_chain_claims",
    collection: "partner_chain_claims",
    columns: PARTNER_CHAIN_CLAIMS_COLS,
    mapDoc: standardMapper("partner_chain_claims", PARTNER_CHAIN_CLAIMS_COLS),
  },
  partner_circuit_breaker_events: {
    table: "partner_circuit_breaker_events",
    collection: "partner_circuit_breaker_events",
    columns: PARTNER_CIRCUIT_BREAKER_EVENTS_COLS,
    mapDoc: standardMapper(
      "partner_circuit_breaker_events",
      PARTNER_CIRCUIT_BREAKER_EVENTS_COLS,
    ),
  },
  partner_credentials: {
    table: "partner_credentials",
    collection: "partner_credentials",
    columns: PARTNER_CREDENTIALS_COLS,
    mapDoc: standardMapper("partner_credentials", PARTNER_CREDENTIALS_COLS),
  },
  partner_event_receipts: {
    table: "partner_event_receipts",
    collection: "partner_event_receipts",
    columns: PARTNER_EVENT_RECEIPTS_COLS,
    mapDoc: standardMapper(
      "partner_event_receipts",
      PARTNER_EVENT_RECEIPTS_COLS,
    ),
  },
  pdpa_consents: {
    table: "pdpa_consents",
    collection: "pdpa-consent",
    columns: PDPA_CONSENTS_COLS,
    mapDoc: standardMapper("pdpa_consents", PDPA_CONSENTS_COLS),
  },
  reauth_proofs: {
    table: "reauth_proofs",
    collection: "reauth_proofs",
    columns: REAUTH_PROOFS_COLS,
    mapDoc: standardMapper("reauth_proofs", REAUTH_PROOFS_COLS),
  },
  siwe_nonces: {
    table: "siwe_nonces",
    collection: "siwenonces",
    columns: SIWE_NONCES_COLS,
    mapDoc: standardMapper("siwe_nonces", SIWE_NONCES_COLS),
  },
  telegram_auth_replays: {
    table: "telegram_auth_replays",
    collection: "telegramauthreplays",
    columns: TELEGRAM_AUTH_REPLAYS_COLS,
    mapDoc: standardMapper("telegram_auth_replays", TELEGRAM_AUTH_REPLAYS_COLS),
  },
  coupon_activities: {
    table: "coupon_activities",
    collection: "coupon_activities",
    columns: COUPON_ACTIVITIES_COLS,
    mapDoc: standardMapper("coupon_activities", COUPON_ACTIVITIES_COLS),
  },
  favorite_offers: {
    table: "favorite_offers",
    collection: "favoriteoffers",
    columns: FAVORITE_OFFERS_COLS,
    mapDoc: mapFavoriteOffersDoc,
  },
  involve_tracking_liveness_runs: {
    table: "involve_tracking_liveness_runs",
    collection: "involve_tracking_liveness_runs",
    columns: INVOLVE_TRACKING_LIVENESS_RUNS_COLS,
    mapDoc: standardMapper(
      "involve_tracking_liveness_runs",
      INVOLVE_TRACKING_LIVENESS_RUNS_COLS,
    ),
  },
  rejection_reason_note_maps: {
    table: "rejection_reason_note_maps",
    collection: "rejection_reason_note_maps",
    columns: REJECTION_REASON_NOTE_MAPS_COLS,
    mapDoc: standardMapper(
      "rejection_reason_note_maps",
      REJECTION_REASON_NOTE_MAPS_COLS,
    ),
  },
  revenuecat_webhook_inbox: {
    table: "revenuecat_webhook_inbox",
    collection: "revenuecat_webhook_inbox",
    columns: REVENUECAT_WEBHOOK_INBOX_COLS,
    mapDoc: standardMapper(
      "revenuecat_webhook_inbox",
      REVENUECAT_WEBHOOK_INBOX_COLS,
    ),
  },
  search_boost_rules: {
    table: "search_boost_rules",
    collection: "searchboostrules",
    columns: SEARCH_BOOST_RULES_COLS,
    mapDoc: standardMapper("search_boost_rules", SEARCH_BOOST_RULES_COLS),
  },
  support_member_notes: {
    table: "support_member_notes",
    collection: "support_member_notes",
    columns: SUPPORT_MEMBER_NOTES_COLS,
    mapDoc: standardMapper("support_member_notes", SUPPORT_MEMBER_NOTES_COLS),
  },
  support_saved_replies: {
    table: "support_saved_replies",
    collection: "support_saved_replies",
    columns: SUPPORT_SAVED_REPLIES_COLS,
    mapDoc: standardMapper("support_saved_replies", SUPPORT_SAVED_REPLIES_COLS),
  },
  unmapped_rejection_notes: {
    table: "unmapped_rejection_notes",
    collection: "unmapped_rejection_notes",
    columns: UNMAPPED_REJECTION_NOTES_COLS,
    mapDoc: standardMapper(
      "unmapped_rejection_notes",
      UNMAPPED_REJECTION_NOTES_COLS,
    ),
  },
  analytics_outbox: {
    table: "analytics_outbox",
    collection: "analytics_outbox",
    columns: ANALYTICS_OUTBOX_COLS,
    mapDoc: standardMapper("analytics_outbox", ANALYTICS_OUTBOX_COLS),
  },
  auth_provider_availability: {
    table: "auth_provider_availability",
    collection: "auth_provider_availability",
    columns: AUTH_PROVIDER_AVAILABILITY_COLS,
    mapDoc: standardMapper(
      "auth_provider_availability",
      AUTH_PROVIDER_AVAILABILITY_COLS,
    ),
  },
  fx_rate_snapshots: {
    table: "fx_rate_snapshots",
    collection: "fx_rate_snapshots",
    columns: FX_RATE_SNAPSHOTS_COLS,
    mapDoc: mapFxRateSnapshotsDoc,
    idKind: "text",
  },
  fx_source_health: {
    table: "fx_source_health",
    collection: "fx_source_health",
    columns: FX_SOURCE_HEALTH_COLS,
    mapDoc: standardMapper("fx_source_health", FX_SOURCE_HEALTH_COLS),
    idKind: "text",
  },
  legacy_reward_manifests: {
    table: "legacy_reward_manifests",
    collection: "legacyrewardmanifests",
    columns: LEGACY_REWARD_MANIFESTS_COLS,
    mapDoc: standardMapper(
      "legacy_reward_manifests",
      LEGACY_REWARD_MANIFESTS_COLS,
    ),
  },
  legacy_reward_resolution_commands: {
    table: "legacy_reward_resolution_commands",
    collection: "legacyrewardresolutioncommands",
    columns: LEGACY_REWARD_RESOLUTION_COMMANDS_COLS,
    mapDoc: standardMapper(
      "legacy_reward_resolution_commands",
      LEGACY_REWARD_RESOLUTION_COMMANDS_COLS,
    ),
  },
  market_availability: {
    table: "market_availability",
    collection: "market_availability",
    columns: MARKET_AVAILABILITY_COLS,
    mapDoc: standardMapper("market_availability", MARKET_AVAILABILITY_COLS),
  },
  media_original_archive: {
    table: "media_original_archive",
    collection: "media_original_archive",
    columns: MEDIA_ORIGINAL_ARCHIVE_COLS,
    mapDoc: standardMapper(
      "media_original_archive",
      MEDIA_ORIGINAL_ARCHIVE_COLS,
    ),
  },
  member_sign_in_events: {
    table: "member_sign_in_events",
    collection: "member_sign_in_events",
    columns: MEMBER_SIGN_IN_EVENTS_COLS,
    mapDoc: standardMapper("member_sign_in_events", MEMBER_SIGN_IN_EVENTS_COLS),
  },
  play_integrity_challenges: {
    table: "play_integrity_challenges",
    collection: "play_integrity_challenges",
    columns: PLAY_INTEGRITY_CHALLENGES_COLS,
    mapDoc: standardMapper(
      "play_integrity_challenges",
      PLAY_INTEGRITY_CHALLENGES_COLS,
    ),
  },
  play_integrity_verdicts: {
    table: "play_integrity_verdicts",
    collection: "play_integrity_verdicts",
    columns: PLAY_INTEGRITY_VERDICTS_COLS,
    mapDoc: standardMapper(
      "play_integrity_verdicts",
      PLAY_INTEGRITY_VERDICTS_COLS,
    ),
  },
  posthog_person_deletions: {
    table: "posthog_person_deletions",
    collection: "posthog_person_deletions",
    columns: POSTHOG_PERSON_DELETIONS_COLS,
    mapDoc: standardMapper(
      "posthog_person_deletions",
      POSTHOG_PERSON_DELETIONS_COLS,
    ),
  },
  problem_report_records: {
    table: "problem_report_records",
    collection: "problem_report_records",
    columns: PROBLEM_REPORT_RECORDS_COLS,
    mapDoc: standardMapper(
      "problem_report_records",
      PROBLEM_REPORT_RECORDS_COLS,
    ),
  },
  problem_report_settings: {
    table: "problem_report_settings",
    collection: "problem_report_settings",
    columns: PROBLEM_REPORT_SETTINGS_COLS,
    mapDoc: standardMapper(
      "problem_report_settings",
      PROBLEM_REPORT_SETTINGS_COLS,
    ),
    idKind: "text",
  },
  resend_webhook_events: {
    table: "resend_webhook_events",
    collection: "resend_webhook_events",
    columns: RESEND_WEBHOOK_EVENTS_COLS,
    mapDoc: standardMapper("resend_webhook_events", RESEND_WEBHOOK_EVENTS_COLS),
  },
  rewarded_ad_permits: {
    table: "rewarded_ad_permits",
    collection: "rewarded_ad_permits",
    columns: REWARDED_AD_PERMITS_COLS,
    mapDoc: standardMapper("rewarded_ad_permits", REWARDED_AD_PERMITS_COLS),
  },
  saved_items: {
    table: "saved_items",
    collection: "saved_items",
    columns: SAVED_ITEMS_COLS,
    mapDoc: standardMapper("saved_items", SAVED_ITEMS_COLS),
  },
  scheduler_locks: {
    table: "scheduler_locks",
    collection: "scheduler_locks",
    columns: SCHEDULER_LOCKS_COLS,
    mapDoc: standardMapper("scheduler_locks", SCHEDULER_LOCKS_COLS),
    idKind: "text",
  },
  tracking_tap_drop_counts: {
    table: "tracking_tap_drop_counts",
    collection: "tracking_tap_drop_counts",
    columns: TRACKING_TAP_DROP_COUNTS_COLS,
    mapDoc: standardMapper(
      "tracking_tap_drop_counts",
      TRACKING_TAP_DROP_COUNTS_COLS,
    ),
    idKind: "text",
  },
  admin_activity_events: {
    table: "admin_activity_events",
    collection: "admin_activity_events",
    columns: ADMIN_ACTIVITY_EVENTS_COLS,
    mapDoc: standardMapper("admin_activity_events", ADMIN_ACTIVITY_EVENTS_COLS),
  },
  admin_notification_reads: {
    table: "admin_notification_reads",
    collection: "admin_notification_reads",
    columns: ADMIN_NOTIFICATION_READS_COLS,
    mapDoc: standardMapper(
      "admin_notification_reads",
      ADMIN_NOTIFICATION_READS_COLS,
    ),
  },
  admin_roles: {
    table: "admin_roles",
    collection: "admin_roles",
    columns: ADMIN_ROLES_COLS,
    mapDoc: standardMapper("admin_roles", ADMIN_ROLES_COLS),
  },
  brand_groupings: {
    table: "brand_groupings",
    collection: "brand_groupings",
    columns: BRAND_GROUPINGS_COLS,
    mapDoc: standardMapper("brand_groupings", BRAND_GROUPINGS_COLS),
  },
  brand_joins: {
    table: "brand_joins",
    collection: "brand_joins",
    columns: BRAND_JOINS_COLS,
    mapDoc: standardMapper("brand_joins", BRAND_JOINS_COLS),
  },
  // DDL Batch 3 (0053..0054)
  admin_refresh_chains: {
    table: "admin_refresh_chains",
    collection: "admin_refresh_chains",
    columns: ADMIN_REFRESH_CHAINS_COLS,
    mapDoc: standardMapper("admin_refresh_chains", ADMIN_REFRESH_CHAINS_COLS),
  },
  admin_tokens: {
    table: "admin_tokens",
    collection: "admintokens",
    columns: ADMIN_TOKENS_COLS,
    mapDoc: standardMapper("admin_tokens", ADMIN_TOKENS_COLS),
  },
  admin_invite_states: {
    table: "admin_invite_states",
    collection: "admin_invite_states",
    columns: ADMIN_INVITE_STATES_COLS,
    mapDoc: standardMapper("admin_invite_states", ADMIN_INVITE_STATES_COLS),
  },
  credit_score_configs: {
    table: "credit_score_configs",
    collection: "creditscoreconfigs",
    columns: CREDIT_SCORE_CONFIGS_COLS,
    mapDoc: standardMapper("credit_score_configs", CREDIT_SCORE_CONFIGS_COLS),
  },
  credit_score_audits: {
    table: "credit_score_audits",
    collection: "creditscoreaudits",
    columns: CREDIT_SCORE_AUDITS_COLS,
    mapDoc: standardMapper("credit_score_audits", CREDIT_SCORE_AUDITS_COLS),
  },
  member_merges: {
    table: "member_merges",
    collection: "member_merges",
    columns: MEMBER_MERGES_COLS,
    mapDoc: standardMapper("member_merges", MEMBER_MERGES_COLS),
  },
  subscription_plans: {
    table: "subscription_plans",
    collection: "subscriptionplans",
    columns: SUBSCRIPTION_PLANS_COLS,
    mapDoc: mapSubscriptionPlansDoc,
  },
  subscriptions: {
    table: "subscriptions",
    collection: "subscriptions",
    columns: SUBSCRIPTIONS_COLS,
    mapDoc: mapSubscriptionsDoc,
  },
  shop_links: {
    table: "shop_links",
    collection: "shop_links",
    columns: SHOP_LINKS_COLS,
    mapDoc: mapShopLinksDoc,
  },
  affiliate_product_imports: {
    table: "affiliate_product_imports",
    collection: "affiliate_product_imports",
    columns: AFFILIATE_PRODUCT_IMPORTS_COLS,
    mapDoc: standardMapper(
      "affiliate_product_imports",
      AFFILIATE_PRODUCT_IMPORTS_COLS,
    ),
  },
  quest_reconciliation_cursors: {
    table: "quest_reconciliation_cursors",
    collection: "quest_reconciliation_cursors",
    columns: QUEST_RECONCILIATION_CURSORS_COLS,
    mapDoc: mapQuestReconciliationCursorsDoc,
    idKind: "text",
  },
  conversion_merchant_order_claims: {
    table: "conversion_merchant_order_claims",
    collection: "conversion_merchant_order_claims",
    columns: CONVERSION_MERCHANT_ORDER_CLAIMS_COLS,
    mapDoc: mapConversionMerchantOrderClaimsDoc,
    idKind: "text",
  },
  spend_wallets: {
    table: "spend_wallets",
    collection: "spend_wallets",
    columns: SPEND_WALLETS_COLS,
    mapDoc: mapSpendWalletsDoc,
  },
  spend_categories: {
    table: "spend_categories",
    collection: "spend_categories",
    columns: SPEND_CATEGORIES_COLS,
    mapDoc: mapSpendCategoriesDoc,
  },
  spend_txs: {
    table: "spend_txs",
    collection: "spend_txs",
    columns: SPEND_TXS_COLS,
    mapDoc: mapSpendTxsDoc,
  },
  commerce_orders: {
    table: "commerce_orders",
    collection: "commerce_orders",
    columns: COMMERCE_ORDERS_COLS,
    mapDoc: mapCommerceOrdersDoc,
  },
  social_rewards: {
    table: "social_rewards",
    collection: "socialrewards",
    columns: SOCIAL_REWARDS_COLS,
    mapDoc: mapSocialRewardsDoc,
  },
  // DDL Batch 4 (0057..0058)
  admin_money_operation_previews: {
    table: "admin_money_operation_previews",
    collection: "admin_money_operation_previews",
    columns: ADMIN_MONEY_OPERATION_PREVIEWS_COLS,
    mapDoc: makeExtraMapper(
      "admin_money_operation_previews",
      ADMIN_MONEY_OPERATION_PREVIEWS_COLS,
    ),
  },
  admin_money_operations: {
    table: "admin_money_operations",
    collection: "admin_money_operations",
    columns: ADMIN_MONEY_OPERATIONS_COLS,
    mapDoc: makeExtraMapper(
      "admin_money_operations",
      ADMIN_MONEY_OPERATIONS_COLS,
    ),
  },
  missingorders: {
    table: "missingorders",
    collection: "missingorders",
    columns: MISSINGORDERS_COLS,
    mapDoc: makeExtraMapper(
      "missingorders",
      MISSINGORDERS_COLS,
      MISSINGORDERS_EXCLUDED,
    ),
    idKind: "mixed",
    mongoIdKind: "mixed",
  },
  referralpayouts: {
    table: "referralpayouts",
    collection: "referralpayouts",
    columns: REFERRALPAYOUTS_COLS,
    mapDoc: makeExtraMapper("referralpayouts", REFERRALPAYOUTS_COLS),
  },
  quest_media_cleanup: {
    table: "quest_media_cleanup",
    collection: "quest_media_cleanup",
    columns: QUEST_MEDIA_CLEANUP_COLS,
    mapDoc: makeExtraMapper("quest_media_cleanup", QUEST_MEDIA_CLEANUP_COLS),
  },
  quest_media_write_commands: {
    table: "quest_media_write_commands",
    collection: "quest_media_write_commands",
    columns: QUEST_MEDIA_WRITE_COMMANDS_COLS,
    mapDoc: makeExtraMapper(
      "quest_media_write_commands",
      QUEST_MEDIA_WRITE_COMMANDS_COLS,
    ),
  },
  admin_point_grants: {
    table: "admin_point_grants",
    collection: "admin_point_grants",
    columns: ADMIN_POINT_GRANTS_COLS,
    mapDoc: makeExtraMapper("admin_point_grants", ADMIN_POINT_GRANTS_COLS),
  },
  withdraw_payout_identifier_rejections: {
    table: "withdraw_payout_identifier_rejections",
    collection: "withdraw_payout_identifier_rejections",
    columns: WITHDRAW_PAYOUT_IDENTIFIER_REJECTIONS_COLS,
    mapDoc: makeExtraMapper(
      "withdraw_payout_identifier_rejections",
      WITHDRAW_PAYOUT_IDENTIFIER_REJECTIONS_COLS,
    ),
    idKind: "text",
  },
  partner_reread_health: {
    table: "partner_reread_health",
    collection: "partner_reread_health",
    columns: PARTNER_REREAD_HEALTH_COLS,
    mapDoc: makeExtraMapper(
      "partner_reread_health",
      PARTNER_REREAD_HEALTH_COLS,
    ),
    idKind: "text",
  },
  user_contact_otps: {
    table: "user_contact_otps",
    collection: "user_contact_otps",
    columns: USER_CONTACT_OTPS_COLS,
    mapDoc: makeExtraMapper("user_contact_otps", USER_CONTACT_OTPS_COLS),
  },
  spend_bank_connections: {
    table: "spend_bank_connections",
    collection: "spend_bank_connections",
    columns: SPEND_BANK_CONNECTIONS_COLS,
    mapDoc: makeExtraMapper(
      "spend_bank_connections",
      SPEND_BANK_CONNECTIONS_COLS,
    ),
  },
  spend_import_jobs: {
    table: "spend_import_jobs",
    collection: "spend_import_jobs",
    columns: SPEND_IMPORT_JOBS_COLS,
    mapDoc: makeExtraMapper("spend_import_jobs", SPEND_IMPORT_JOBS_COLS),
  },
  catalog_banners: {
    table: "catalog_banners",
    collection: "catalog_banners",
    columns: CATALOG_BANNERS_COLS,
    mapDoc: makeExtraMapper("catalog_banners", CATALOG_BANNERS_COLS),
  },
  catalog_products: {
    table: "catalog_products",
    collection: "catalog_products",
    columns: CATALOG_PRODUCTS_COLS,
    mapDoc: makeExtraMapper("catalog_products", CATALOG_PRODUCTS_COLS),
  },
  commerce_carts: {
    table: "commerce_carts",
    collection: "commerce_carts",
    columns: COMMERCE_CARTS_COLS,
    mapDoc: makeExtraMapper("commerce_carts", COMMERCE_CARTS_COLS),
  },
  commerce_payment_attempts: {
    table: "commerce_payment_attempts",
    collection: "commerce_payment_attempts",
    columns: COMMERCE_PAYMENT_ATTEMPTS_COLS,
    mapDoc: makeExtraMapper(
      "commerce_payment_attempts",
      COMMERCE_PAYMENT_ATTEMPTS_COLS,
    ),
  },
  commerce_inventory_reservations: {
    table: "commerce_inventory_reservations",
    collection: "commerce_inventory_reservations",
    columns: COMMERCE_INVENTORY_RESERVATIONS_COLS,
    mapDoc: makeExtraMapper(
      "commerce_inventory_reservations",
      COMMERCE_INVENTORY_RESERVATIONS_COLS,
    ),
  },
  referralvisits: {
    table: "referralvisits",
    collection: "referralvisits",
    columns: REFERRALVISITS_COLS,
    mapDoc: makeExtraMapper("referralvisits", REFERRALVISITS_COLS),
  },
  referralprogrammes: {
    table: "referralprogrammes",
    collection: "referralprogrammes",
    columns: REFERRALPROGRAMMES_COLS,
    mapDoc: makeExtraMapper("referralprogrammes", REFERRALPROGRAMMES_COLS),
  },
  referralfunneldays: {
    table: "referralfunneldays",
    collection: "referralfunneldays",
    columns: REFERRALFUNNELDAYS_COLS,
    mapDoc: makeExtraMapper("referralfunneldays", REFERRALFUNNELDAYS_COLS),
  },
  referrallinkopens: {
    table: "referrallinkopens",
    collection: "referrallinkopens",
    columns: REFERRALLINKOPENS_COLS,
    mapDoc: makeExtraMapper("referrallinkopens", REFERRALLINKOPENS_COLS),
  },
  referralcodeentries: {
    table: "referralcodeentries",
    collection: "referralcodeentries",
    columns: REFERRALCODEENTRIES_COLS,
    mapDoc: makeExtraMapper("referralcodeentries", REFERRALCODEENTRIES_COLS),
  },
  referralclaims: {
    table: "referralclaims",
    collection: "referralclaims",
    columns: REFERRALCLAIMS_COLS,
    mapDoc: makeExtraMapper("referralclaims", REFERRALCLAIMS_COLS),
  },
  referralshares: {
    table: "referralshares",
    collection: "referralshares",
    columns: REFERRALSHARES_COLS,
    mapDoc: makeExtraMapper("referralshares", REFERRALSHARES_COLS),
  },
  referral_attribution_repairs: {
    table: "referral_attribution_repairs",
    collection: "referral_attribution_repairs",
    columns: REFERRAL_ATTRIBUTION_REPAIRS_COLS,
    mapDoc: makeExtraMapper(
      "referral_attribution_repairs",
      REFERRAL_ATTRIBUTION_REPAIRS_COLS,
    ),
  },
};

export const CORE_TABLE_ORDER = [
  "users",
  "points",
  "daily_checkins",
  "daily_checkin_first_claim_fences",
  "conversions",
  "withdraws",
  "wallet_adjustments",
  "payout_records",
  "withdraw_methods",
  "scheduled_rewards",
  "reward_key_refusals",
  "reward_key_releases",
  "withdraw_fee_coupons",
  "withdraw_fee_coupon_redemptions",
  "gogopass_benefit_redemptions",
  "fee_rates",
  "memberships",
  "membership_tiers",
  "user_mycashbacks",
  "gogopass_billing_events",
  "gogopass_enrollment_permits",
  "revenuecat_webhook_inbox",
  "categories",
  "brands",
  "brand_routes",
  "offers",
  "coupons",
  "coupon_activities",
  "favorite_offers",
  "involve_shops",
  "involve_campaigns",
  "involve_tracking_liveness_runs",
  "deeplinks",
  "affiliate_mint_reservations",
  "tracking_taps",
  "tracking_tap_drop_counts",
  "tracking_test_orders",
  "quests",
  "quest_task_activities",
  "quest_account_transitions",
  "quest_conversion_quarantine",
  "quest_conversion_transitions",
  "quest_event_ingestions",
  "quest_outbox",
  "quest_source_config_fence",
  "quest_task_contributions",
  "quest_task_conversion_state",
  "quest_task_progress",
  "quest_conversion_score_events",
  "quest_conversion_score_states",
  "quest_provisional_score_jobs",
  "quest_provisional_score_leases",
  "quest_user_score_projections",
  "legacy_reward_manifests",
  "legacy_reward_resolution_commands",
  "mission_orders",
  "brand_terms_versions",
  "flash_sale_campaigns",
  "flash_sale_market_locks",
  "sponsor_accounts",
  "sponsor_campaigns",
  "sponsor_invoices",
  "sponsor_links",
  "sponsored_missions",
  "attribution_events",
  "market_app_chrome",
  "market_home_layout",
  "app_open_popup_sets",
  "floating_widget_sets",
  "all_brand_banners",
  "banners",
  "specific_page_banners",
  "landing_rail_configs",
  "top_brand_configs",
  "discover_sections",
  "featured_search_terms",
  "search_blacklists",
  "search_boost_rules",
  "saved_items",
  "gogosense_merchants",
  "gogosense_user_settings",
  "gogosense_detection_events",
  "gogosense_screenshot_jobs",
  "gogosense_activation_events",
  "support_threads",
  "support_messages",
  "support_member_notes",
  "support_saved_replies",
  "notification_campaigns",
  "campaign_inbox_cursors",
  "campaign_inbox_items",
  "campaign_outbox",
  "campaign_recipients",
  "notification_deliveries",
  "notification_preferences",
  "notification_skip_counts",
  "push_devices",
  "push_outbox",
  "expo_push_receipts",
  "resend_webhook_events",
  "legal_documents",
  "legal_document_revisions",
  "terms_acceptances",
  "terms_decisions",
  "policies",
  "policy_category_sources",
  "policy_integrity_states",
  "policy_lifecycle_commands",
  "policy_media_asset_registry",
  "policy_media_cleanup",
  "policy_media_write_commands",
  "countries",
  "market_availability",
  "auth_provider_availability",
  "product_access",
  "product_access_grants",
  "programme_rules",
  "rejection_reason_note_maps",
  "unmapped_rejection_notes",
  "partner_apps",
  "partner_credentials",
  "partner_circuit_breaker_events",
  "partner_event_receipts",
  "partner_chain_claims",
  "partner_feed_baselines",
  "partner_order_notices",
  "ops_alert_deliveries",
  "scheduled_flow_health",
  "scheduler_heartbeats",
  "scheduler_locks",
  "shop_orders_watch_runs",
  "untagged_order_alert_settings",
  "fx_rate_snapshots",
  "fx_source_health",
  "data_export_claims",
  "data_export_requests",
  "pdpa_consents",
  "user_identities",
  "mycashback_claim_otps",
  "email_otp_verifications",
  "mobile_auth_handoffs",
  "reauth_proofs",
  "siwe_nonces",
  "telegram_auth_replays",
  "member_sign_in_events",
  "play_integrity_challenges",
  "play_integrity_verdicts",
  "rewarded_ad_permits",
  "analytics_outbox",
  "posthog_person_deletions",
  "media_original_archive",
  "problem_report_records",
  "problem_report_settings",
  "user_admins",
  "admin_roles",
  "admin_regions",
  "admin_login_failures",
  "admin_security_locks",
  "admin_activity_events",
  "admin_notification_reads",
  "brand_groupings",
  "brand_joins",
  "admin_refresh_chains",
  "admin_tokens",
  "admin_invite_states",
  "credit_score_configs",
  "credit_score_audits",
  "member_merges",
  "subscription_plans",
  "subscriptions",
  "shop_links",
  "affiliate_product_imports",
  "quest_reconciliation_cursors",
  "conversion_merchant_order_claims",
  "spend_wallets",
  "spend_categories",
  "spend_txs",
  "commerce_orders",
  "social_rewards",
  "admin_money_operation_previews",
  "admin_money_operations",
  "missingorders",
  "referralpayouts",
  "quest_media_cleanup",
  "quest_media_write_commands",
  "admin_point_grants",
  "withdraw_payout_identifier_rejections",
  "partner_reread_health",
  "user_contact_otps",
  "spend_bank_connections",
  "spend_import_jobs",
  "catalog_banners",
  "catalog_products",
  "commerce_carts",
  "commerce_payment_attempts",
  "commerce_inventory_reservations",
  "referralvisits",
  "referralprogrammes",
  "referralfunneldays",
  "referrallinkopens",
  "referralcodeentries",
  "referralclaims",
  "referralshares",
  "referral_attribution_repairs",
];

export function resolveTableList(
  tablesRaw,
  { includeDerivedChildren = false } = {},
) {
  if (tablesRaw === undefined) {
    if (!includeDerivedChildren) return [...CORE_TABLE_ORDER];
    const all = [];
    for (const t of CORE_TABLE_ORDER) {
      all.push(t);
      if (TABLE_SPECS[t].childTable) all.push(TABLE_SPECS[t].childTable);
    }
    return all;
  }
  const parts = String(tablesRaw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) throw coded("BadTables", "BadTables");
  const seen = new Set();
  const resolved = [];
  for (const name of parts) {
    const spec = TABLE_SPECS[name];
    if (!spec) throw coded("UnknownTable", `UnknownTable:${name}`);
    if (spec.derivedFromParent && !includeDerivedChildren) {
      const parent = spec.derivedFromParent;
      if (!seen.has(parent)) {
        seen.add(parent);
        resolved.push(parent);
      }
      continue;
    }
    if (!seen.has(name)) {
      seen.add(name);
      resolved.push(name);
    }
  }
  return resolved;
}

function parseResumeIdForSpec(idPart, spec) {
  const mongoIdKind = spec?.mongoIdKind ?? spec?.idKind ?? "objectid";
  if (mongoIdKind === "text") {
    const str = String(idPart ?? "").trim();
    if (!str) throw coded("BadResumeFrom", "BadResumeFrom");
    return str;
  }
  if (mongoIdKind === "mixed") {
    const str = String(idPart ?? "").trim();
    if (!str) throw coded("BadResumeFrom", "BadResumeFrom");
    return HEX24_RE.test(str.toLowerCase()) ? str.toLowerCase() : str;
  }
  return toObjectIdHex(idPart, "resume-from");
}

export function parseResumeFrom(resumeFrom, tables) {
  if (resumeFrom === undefined) return { table: null, id: null };
  const raw = String(resumeFrom).trim();
  if (!raw) throw coded("BadResumeFrom", "BadResumeFrom");
  const colonIdx = raw.indexOf(":");
  if (colonIdx === -1) {
    const firstTable = tables[0] ?? null;
    const spec = firstTable ? TABLE_SPECS[firstTable] : null;
    const id = parseResumeIdForSpec(raw, spec);
    return { table: firstTable, id };
  }
  const table = raw.slice(0, colonIdx).trim();
  const idPart = raw.slice(colonIdx + 1).trim();
  const spec = TABLE_SPECS[table];
  if (!spec || spec.derivedFromParent) {
    throw coded("UnknownTable", `UnknownTable:${table}`);
  }
  if (!tables.includes(table)) {
    throw coded("BadResumeFrom", `BadResumeFrom:${table}`);
  }
  const id = parseResumeIdForSpec(idPart, spec);
  return { table, id };
}

function sqlCastSuffix(kind) {
  switch (kind) {
    case "bigint":
      return "::bigint";
    case "integer":
      return "::integer";
    case "exact_decimal":
      return "::numeric";
    case "double":
      return "::double precision";
    case "boolean":
      return "::boolean";
    case "timestamptz":
      return "::timestamptz";
    case "text[]":
    case "objectid[]":
    case "objectid_or_text[]":
      return "::text[]";
    case "bigint[]":
      return "::bigint[]";
    case "timestamptz[]":
      return "::timestamptz[]";
    case "jsonb":
      return "::jsonb";
    case "json":
      return "::json";
    case "bytea":
      return "::bytea";
    default:
      return "";
  }
}

function encodeBindValue(kind, val) {
  if (val === JSONB_NULL) {
    return kind === "jsonb" || kind === "json" ? "null" : null;
  }
  if (val === undefined || val === null) return null;
  if (kind === "jsonb" || kind === "json") return JSON.stringify(val);
  if (kind === "double" && typeof val === "number") {
    return Object.is(val, -0) ? "0" : String(val);
  }
  return val;
}

export function buildUpsertSql(
  schema,
  table,
  columns,
  rowCount,
  conflictCols = ["id"],
) {
  assertSchemaName(schema);
  const activeCols = columns.filter((c) => !c.identity);
  const colNames = activeCols.map((c) => `"${c.name}"`).join(", ");
  const stride = activeCols.length;
  const tuples = [];
  for (let r = 0; r < rowCount; r += 1) {
    const base = r * stride;
    const placeholders = activeCols
      .map((c, cIdx) => `$${base + cIdx + 1}${sqlCastSuffix(c.kind)}`)
      .join(", ");
    tuples.push(`(${placeholders})`);
  }
  if (conflictCols === null) {
    return `INSERT INTO "${schema}"."${table}" (${colNames}) VALUES ${tuples.join(", ")}`;
  }
  const conflictSet = new Set(conflictCols);
  const updateCols = activeCols.filter((c) => !conflictSet.has(c.name));
  const conflictTarget = conflictCols.map((c) => `"${c}"`).join(", ");
  const onConflict =
    updateCols.length > 0
      ? `ON CONFLICT (${conflictTarget}) DO UPDATE SET ${updateCols
          .map((c) => `"${c.name}" = EXCLUDED."${c.name}"`)
          .join(", ")}`
      : `ON CONFLICT (${conflictTarget}) DO NOTHING`;
  return `INSERT INTO "${schema}"."${table}" (${colNames}) VALUES ${tuples.join(", ")} ${onConflict}`;
}

async function upsertBatchRows(
  client,
  schema,
  table,
  columns,
  rows,
  conflictCols = ["id"],
) {
  if (rows.length === 0) return;
  const activeCols = columns.filter((c) => !c.identity);
  const maxRowsPerStmt = Math.max(
    1,
    Math.floor(MAX_BIND_PARAMS / activeCols.length),
  );
  for (let offset = 0; offset < rows.length; offset += maxRowsPerStmt) {
    const slice = rows.slice(offset, offset + maxRowsPerStmt);
    const sql = buildUpsertSql(
      schema,
      table,
      activeCols,
      slice.length,
      conflictCols,
    );
    const params = [];
    for (const row of slice) {
      for (const c of activeCols) {
        params.push(encodeBindValue(c.kind, row[c.name]));
      }
    }
    await client.query(sql, params);
  }
}

export async function copyTable({
  mongoDb,
  pgPool,
  schema,
  tableName,
  batchSize,
  resumeId,
  ObjectIdCtor,
  io,
}) {
  const spec = TABLE_SPECS[tableName];
  if (!spec || spec.derivedFromParent) {
    throw coded("UnknownTable", `UnknownTable:${tableName}`);
  }
  const mongoIdKind = spec.mongoIdKind ?? spec.idKind ?? "objectid";
  const conflictCols =
    spec.conflictCols === undefined ? ["id"] : spec.conflictCols;
  const collection = mongoDb.collection(spec.collection);

  let lastCursor = null;
  if (resumeId !== null && resumeId !== undefined) {
    if (mongoIdKind === "objectid") {
      lastCursor = new ObjectIdCtor(resumeId);
    } else if (
      mongoIdKind === "mixed" &&
      HEX24_RE.test(String(resumeId).toLowerCase())
    ) {
      lastCursor = new ObjectIdCtor(String(resumeId).toLowerCase());
    } else {
      lastCursor = String(resumeId);
    }
  }
  let inclusive = Boolean(resumeId);
  let totalRows = 0;
  let totalChildRows = 0;
  let batchNo = 0;

  if (conflictCols === null && !resumeId) {
    const delClient = await pgPool.connect();
    try {
      await delClient.query("BEGIN");
      await delClient.query("SELECT set_config('search_path', $1, true)", [
        schema,
      ]);
      await delClient.query(`DELETE FROM "${schema}"."${spec.table}"`);
      await delClient.query("COMMIT");
    } catch (error) {
      await delClient.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      delClient.release();
    }
  }

  for (;;) {
    const filter =
      lastCursor !== null
        ? { _id: { [inclusive ? "$gte" : "$gt"]: lastCursor } }
        : {};
    inclusive = false;
    const docs = await collection
      .find(filter)
      .sort({ _id: 1 })
      .limit(batchSize)
      .toArray();
    if (docs.length === 0) break;

    batchNo += 1;
    const rows = [];
    const childRows = [];
    for (const doc of docs) {
      const mapped = spec.mapDoc(doc);
      if (spec.childTable) {
        rows.push(mapped.row);
        childRows.push(...mapped.childRows);
      } else {
        rows.push(mapped);
      }
    }

    const client = await pgPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('search_path', $1, true)", [
        schema,
      ]);
      await upsertBatchRows(
        client,
        schema,
        spec.table,
        spec.columns,
        rows,
        conflictCols,
      );
      if (spec.childTable) {
        const childSpec = TABLE_SPECS[spec.childTable];
        const parentIds = rows.map((r) => r.id);
        await client.query(
          `DELETE FROM "${schema}"."${spec.childTable}" WHERE "${spec.childParentKey}" = ANY($1::text[])`,
          [parentIds],
        );
        if (childRows.length > 0) {
          await upsertBatchRows(
            client,
            schema,
            spec.childTable,
            childSpec.columns,
            childRows,
            [spec.childParentKey, "array_index"],
          );
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    const lastDoc = docs[docs.length - 1];
    let lastIdDisplay;
    if (mongoIdKind === "objectid") {
      lastIdDisplay = toObjectIdHex(lastDoc._id, `${tableName}._id`);
      lastCursor = new ObjectIdCtor(lastIdDisplay);
    } else if (mongoIdKind === "mixed") {
      if (isObjectIdLike(lastDoc._id)) {
        lastIdDisplay = toObjectIdHex(lastDoc._id, `${tableName}._id`);
        lastCursor = new ObjectIdCtor(lastIdDisplay);
      } else {
        lastIdDisplay = toText(lastDoc._id, `${tableName}._id`);
        lastCursor = lastIdDisplay;
      }
    } else {
      lastIdDisplay = toText(lastDoc._id, `${tableName}._id`);
      lastCursor = lastIdDisplay;
    }
    totalRows += rows.length;
    totalChildRows += childRows.length;
    io?.stdout?.write(
      `step: copy table=${tableName} batch=${batchNo} rows=${rows.length} total=${totalRows} last_id_prefix=${redactId(lastIdDisplay)}\n`,
    );
    if (docs.length < batchSize) break;
  }

  return { rows: totalRows, childRows: totalChildRows };
}

export async function runCopy(
  {
    mongoClient,
    pgPool,
    mongoDbName,
    schema,
    tables,
    batchSize,
    resumeFrom,
    ObjectIdCtor,
  },
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  const resume = parseResumeFrom(resumeFrom, tables);
  const mongoDb = mongoClient.db(mongoDbName);
  const results = {};
  let skipping = resume.table !== null;

  for (const tableName of tables) {
    let resumeId = null;
    if (skipping) {
      if (tableName === resume.table) {
        skipping = false;
        resumeId = resume.id;
      } else {
        io?.stdout?.write(
          `step: skip table=${tableName} (before resume-from)\n`,
        );
        continue;
      }
    }
    const counts = await copyTable({
      mongoDb,
      pgPool,
      schema,
      tableName,
      batchSize,
      resumeId,
      ObjectIdCtor,
      io,
    });
    results[tableName] = counts;
    io?.stdout?.write(
      `step: copied table=${tableName} rows=${counts.rows}${TABLE_SPECS[tableName].childTable ? ` child_rows=${counts.childRows}` : ""}\n`,
    );
  }
  return results;
}

export async function main(
  argv,
  env = process.env,
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  const args = parseCommonArgs(argv, { allowResume: true });
  const tables = resolveTableList(args.tablesRaw, {
    includeDerivedChildren: false,
  });
  const resume = parseResumeFrom(args.resumeFrom, tables);

  const mongoUri = readEnvUri(
    env,
    "COPY_MONGO_URI",
    "COPY_MONGO_URI_FILE",
    /^mongodb(?:\+srv)?:\/\//,
    {
      required: !args.dry,
    },
  );
  const pgUri = readEnvUri(
    env,
    "COPY_PG_URI",
    "COPY_PG_URI_FILE",
    /^postgres(?:ql)?:\/\//,
    {
      required: !args.dry,
    },
  );

  if (args.dry) {
    io.stdout.write(
      `dry-run: schema=${args.schema} batch_size=${args.batchSize}\n`,
    );
    io.stdout.write(`dry-run: tables=${tables.join(",")}\n`);
    if (resume.table) {
      io.stdout.write(
        `dry-run: resume_from=${resume.table}:${redactId(resume.id)}\n`,
      );
    }
    io.stdout.write(
      `dry-run: uris=${mongoUri && pgUri ? "validated" : "not-all-set"}\n`,
    );
    io.stdout.write("dry-run: no change\n");
    return 0;
  }

  if (!confirmMatchesPgTarget(pgUri, args.confirm)) {
    throw coded("ConfirmTarget", "ConfirmTarget");
  }

  const mongoDbName = args.mongoDb || extractMongoDbName(mongoUri);
  if (!mongoDbName) {
    throw coded("MongoDbMissing", "MongoDbMissing");
  }

  const { mongodb, pg } = loadDrivers();
  const { MongoClient, ObjectId } = mongodb;
  const mongoClient = new MongoClient(mongoUri, {
    readPreference: "secondaryPreferred",
    serverSelectionTimeoutMS: 10_000,
    socketTimeoutMS: 60_000,
  });
  const pgPool = new pg.Pool({
    connectionString: pgUri,
    max: 4,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 60_000,
  });

  try {
    await mongoClient.connect();
    await pgPool.query("SELECT 1");
    await runCopy(
      {
        mongoClient,
        pgPool,
        mongoDbName,
        schema: args.schema,
        tables,
        batchSize: args.batchSize,
        resumeFrom: args.resumeFrom,
        ObjectIdCtor: ObjectId,
      },
      io,
    );
    io.stdout.write("step: copy complete\n");
    return 0;
  } finally {
    await Promise.all([
      mongoClient.close().catch(() => undefined),
      pgPool.end().catch(() => undefined),
    ]);
  }
}

function sameInvokedFile(invoked, modulePath) {
  try {
    return realpathSync(invoked) === realpathSync(modulePath);
  } catch {
    return false;
  }
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && sameInvokedFile(process.argv[1], here)) {
  main(process.argv.slice(2), process.env, {
    stdout: process.stdout,
    stderr: process.stderr,
  })
    .then((code) => {
      process.exit(code);
    })
    .catch((error) => {
      const codeName = classifyError(error);
      if (codeName === "ConfirmTarget") {
        process.stderr.write(
          "mongo-to-pg-copy: --confirm-target must match the PG URI host\n",
        );
      }
      process.stderr.write(`mongo-to-pg-copy: failed: ${codeName}\n`);
      process.exit(1);
    });
}
