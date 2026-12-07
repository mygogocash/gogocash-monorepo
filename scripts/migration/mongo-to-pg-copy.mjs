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
const DECIMAL_RE = /^([+-]?)([0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE]([+-]?[0-9]+))?$/;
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
  if (error && typeof error.codeName === "string" && /^[A-Za-z][A-Za-z0-9_]*$/.test(error.codeName)) {
    return error.codeName;
  }
  if (error && typeof error.code === "string" && /^[A-Za-z0-9]{2,10}$/.test(error.code)) {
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
  return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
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

export function readEnvUri(env, valueVar, fileVar, schemeRe, { required = true } = {}) {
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
  const source = schemeRe instanceof RegExp ? schemeRe.source : String(schemeRe);
  const match = new RegExp(`^(?:${source})([^/?]+)(?:[^?]*)(?:\\?(.*))?$`, "i").exec(trimmed);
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
  const value = String(confirm ?? "").trim().toLowerCase();
  if (!value) return false;
  if (value.includes("@") || value.includes("/") || value.includes("?")) return false;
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
      if (next === undefined || String(next).startsWith("--")) throw coded(errCode, errCode);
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
      if (!/^[1-9][0-9]*$/.test(parsed.value)) throw coded("BadBatchSize", "BadBatchSize");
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
  const allZero = /^0+$/.test(outInt) && (outFrac === "" || /^0+$/.test(outFrac));
  const prefix = allZero ? "" : sign;
  return outFrac === "" ? `${prefix}${outInt}` : `${prefix}${outInt}.${outFrac}`;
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
    return expandDecimalString(Object.is(val, -0) ? "0" : String(val), fieldPath);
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

export function formatScaledDecimal({ coeff, scale }, { trimTrailingZeros = true } = {}) {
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
  return fracPart === "" ? `${sign}${intPart}` : `${sign}${intPart}.${fracPart}`;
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
    if (!Number.isFinite(val) || !Number.isInteger(val) || val < -2147483648 || val > 2147483647) {
      throw coded("InvalidInteger", `InvalidInteger:${fieldPath}`);
    }
    return Object.is(val, -0) ? 0 : val;
  }
  throw coded("InvalidInteger", `InvalidInteger:${fieldPath}`);
}

function toDoubleValue(val, fieldPath, { allowInfinity = false } = {}) {
  if (val && typeof val === "object") {
    if (val._bsontype === "Double" || val._bsontype === "Int32") val = val.valueOf();
    else if (val._bsontype === "Long") val = Number(val.toString());
    else if (val._bsontype === "Decimal128") val = Number(val.toString());
  }
  if (typeof val === "number") {
    if (Number.isNaN(val)) throw coded("NonFiniteDouble", `NonFiniteDouble:${fieldPath}`);
    if (!allowInfinity && !Number.isFinite(val)) {
      throw coded("NonFiniteDouble", `NonFiniteDouble:${fieldPath}`);
    }
    return Object.is(val, -0) ? 0 : val;
  }
  throw coded("InvalidDouble", `InvalidDouble:${fieldPath}`);
}

export function toUtcIso(val, fieldPath = "timestamp") {
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) {
      throw coded("InvalidTimestamp", `InvalidTimestamp:${fieldPath}`);
    }
    return val.toISOString();
  }
  if (typeof val === "string") {
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) {
      throw coded("InvalidTimestamp", `InvalidTimestamp:${fieldPath}`);
    }
    return d.toISOString();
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
  if (val._bsontype === "Decimal128" || val._bsontype === "Long") return val.toString();
  if (val._bsontype === "Int32" || val._bsontype === "Double") return val.valueOf();
  if (val._bsontype === "Binary") {
    return val.buffer ? Buffer.from(val.buffer).toString("base64") : String(val);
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
  if (!Array.isArray(val)) throw coded("InvalidArray", `InvalidArray:${fieldPath}`);
  return val.map((item, idx) => toText(item, `${fieldPath}[${idx}]`));
}

function toObjectIdArray(val, fieldPath) {
  if (!Array.isArray(val)) throw coded("InvalidArray", `InvalidArray:${fieldPath}`);
  return val.map((item, idx) => toObjectIdHex(item, `${fieldPath}[${idx}]`));
}

function toBigintArray(val, fieldPath) {
  if (!Array.isArray(val)) throw coded("InvalidArray", `InvalidArray:${fieldPath}`);
  return val.map((item, idx) => toBigIntString(item, `${fieldPath}[${idx}]`));
}

function toTimestamptzArray(val, fieldPath) {
  if (!Array.isArray(val)) throw coded("InvalidArray", `InvalidArray:${fieldPath}`);
  return val.map((item, idx) => toUtcIso(item, `${fieldPath}[${idx}]`));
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

/**
 * Column spec helper: `[name, kind, mongoField?, opts?]`
 * Kinds: text, boolean, integer, bigint, exact_decimal, double, timestamptz,
 *        text[], bigint[], timestamptz[], jsonb, objectid, objectid[]
 */
function col(name, kind, mongoField = name, opts = {}) {
  return { name, kind, mongoField, ...opts };
}

function mapColumnValue(raw, spec, tableName) {
  const fp = `${tableName}.${spec.mongoField}`;
  if (spec.notNull) {
    requireVal(raw, fp);
  } else if (raw === undefined || raw === null) {
    return null;
  }
  switch (spec.kind) {
    case "objectid":
      return toObjectIdHex(raw, fp);
    case "objectid[]":
      return toObjectIdArray(raw, fp);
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
      return toDoubleValue(raw, fp, { allowInfinity: spec.allowInfinity === true });
    case "timestamptz":
      return toUtcIso(raw, fp);
    case "text[]":
      return toTextArray(raw, fp);
    case "bigint[]":
      return toBigintArray(raw, fp);
    case "timestamptz[]":
      return toTimestamptzArray(raw, fp);
    case "jsonb":
      return convertBsonToJsonValue(raw);
    default:
      throw coded("InternalColumnKind", `InternalColumnKind:${spec.kind}`);
  }
}

function standardMapper(tableName, cols) {
  return (doc) => {
    const row = {};
    for (const c of cols) {
      if (c.identity) continue;
      row[c.name] = mapColumnValue(doc[c.mongoField], c, tableName);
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
  return { [pgCol]: mapper(doc[mongoField], `${tableName}.${mongoField}`), [markerCol]: null };
}

function mapMixedUserId(val, fp, { allowJson = false } = {}) {
  if (val === undefined) return { value: null, kind: null, raw: null };
  if (val === null) return { value: null, kind: "null", raw: null };
  if (isObjectIdLike(val)) return { value: toObjectIdHex(val, fp), kind: "objectid", raw: null };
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
  col("id_firebase", "text", "id_firebase", { notNull: true }),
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
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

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
  col("point_idempotency_key", "text", "point_idempotency_key", { notNull: true }),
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
  col("datetime_conversion", "timestamptz", "datetime_conversion", { notNull: true }),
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
  col("idempotency_effect_hash", "text", "idempotency_effect_hash", { notNull: true }),
  col("scheduled_id", "objectid"),
  col("pay_at", "timestamptz"),
  col("late", "boolean"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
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
];

const SCHEDULED_REWARDS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid", "user_id", { notNull: true }),
  col("idempotency_key", "text", "idempotency_key", { notNull: true }),
  col("idempotency_effect_hash", "text", "idempotency_effect_hash", { notNull: true }),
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
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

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
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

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
  col("archived_at_present", "boolean", "archived_at_present", { notNull: true }),
  col("archived_by_admin_id", "text"),
  col("archived_by_admin_email", "text"),
  col("link", "text"),
  col("terms_and_conditions", "text"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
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
  col("provisional_scoring_economics_epoch", "integer"),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const MEMBERSHIPS_COLS = [
  col("id", "objectid", "_id", { notNull: true }),
  col("user_id", "objectid"),
  col("tier_id", "objectid"),
  col("tier_assignment_started_at", "timestamptz"),
  col("status", "text"),
  col("start_date", "timestamptz"),
  col("end_date", "timestamptz"),
  col("cancelled_at", "timestamptz"),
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
    (k) => k !== "stored_null_keys" && k !== "extra",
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
  ...MEMBERSHIP_TIERS_COLS.map((c) => c.mongoField).filter((k) => k !== "extra"),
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
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
];

const USER_MYCASHBACK_BALANCES_COLS = [
  col("user_mycashback_id", "objectid", "user_mycashback_id", { notNull: true }),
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
  col("destination_hash_number", "double", "destination_hash_number", { allowInfinity: true }),
  col("created_at", "timestamptz", "createdAt"),
  col("updated_at", "timestamptz", "updatedAt"),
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
  const childRows = [];
  if (hasOwn(doc, "mycashback_linked_ids") && doc.mycashback_linked_ids !== undefined && doc.mycashback_linked_ids !== null) {
    const ids = toObjectIdArray(doc.mycashback_linked_ids, "users.mycashback_linked_ids");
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

function mapPointsDoc(doc) {
  const uid = mapMixedUserId(requireVal(doc.user_id, "points.user_id"), "points.user_id");
  if (uid.kind !== "objectid" && uid.kind !== "string") {
    throw coded("InvalidMixedId", "InvalidMixedId:points.user_id");
  }
  let rid = { value: null, kind: null };
  if (hasOwn(doc, "referral_id") && doc.referral_id !== undefined && doc.referral_id !== null) {
    rid = mapMixedUserId(doc.referral_id, "points.referral_id");
  }
  return {
    id: toObjectIdHex(requireVal(doc._id, "points._id"), "points._id"),
    user_id: uid.value,
    user_id_kind: uid.kind,
    referral_id: rid.value,
    referral_id_kind: rid.kind,
    point: toDoubleValue(requireVal(doc.point, "points.point"), "points.point", { allowInfinity: true }),
    conversion_id: opt(doc.conversion_id, (v, fp) => toDoubleValue(v, fp, { allowInfinity: true }), "points.conversion_id"),
    type: toText(requireVal(doc.type, "points.type"), "points.type"),
    action: toText(requireVal(doc.action, "points.action"), "points.action"),
    idempotency_key: opt(doc.idempotency_key, toText, "points.idempotency_key"),
    created_at: opt(doc.createdAt, toUtcIso, "points.createdAt"),
    updated_at: opt(doc.updatedAt, toUtcIso, "points.updatedAt"),
  };
}

function mapWalletAdjustmentsDoc(doc) {
  const row = standardMapper("wallet_adjustments", WALLET_ADJUSTMENTS_COLS)(doc);
  const comp = doc.compensation_order;
  if (comp && typeof comp === "object") {
    row.compensation_order_partner = opt(comp.partner, toText, "wallet_adjustments.compensation_order.partner");
    row.compensation_order_shop_offer_id = opt(comp.shop_offer_id, toBigIntString, "wallet_adjustments.compensation_order.shop_offer_id");
    row.compensation_order_shop_merchant_id = opt(comp.shop_merchant_id, toBigIntString, "wallet_adjustments.compensation_order.shop_merchant_id");
    row.compensation_order_shop_name = opt(comp.shop_name, toText, "wallet_adjustments.compensation_order.shop_name");
    row.compensation_order_order_number = opt(comp.order_number, toText, "wallet_adjustments.compensation_order.order_number");
    row.compensation_order_order_number_key = opt(comp.order_number_key, toText, "wallet_adjustments.compensation_order.order_number_key");
  }
  const rev = doc.partner_reversal;
  if (rev && typeof rev === "object") {
    row.partner_reversal_kind = opt(rev.kind, toText, "wallet_adjustments.partner_reversal.kind");
    row.partner_reversal_conversion_object_id = opt(rev.conversion_object_id, toObjectIdHex, "wallet_adjustments.partner_reversal.conversion_object_id");
    row.partner_reversal_conversion_id = opt(rev.conversion_id, toText, "wallet_adjustments.partner_reversal.conversion_id");
    row.partner_reversal_source = opt(rev.source, toText, "wallet_adjustments.partner_reversal.source");
    row.partner_reversal_episode = opt(rev.episode, toInt32, "wallet_adjustments.partner_reversal.episode");
    row.partner_reversal_partner_status = opt(rev.partner_status, toText, "wallet_adjustments.partner_reversal.partner_status");
    row.partner_reversal_reason_type = opt(rev.reason_type, toText, "wallet_adjustments.partner_reversal.reason_type");
    row.partner_reversal_brand = opt(rev.brand, toText, "wallet_adjustments.partner_reversal.brand");
    row.partner_reversal_subject = opt(rev.subject, toText, "wallet_adjustments.partner_reversal.subject");
    row.partner_reversal_bonus_conversion_object_id = opt(rev.bonus_conversion_object_id, toObjectIdHex, "wallet_adjustments.partner_reversal.bonus_conversion_object_id");
    row.partner_reversal_final = opt(rev.final, toBool, "wallet_adjustments.partner_reversal.final");
  }
  return row;
}

function mapCategoriesDoc(doc) {
  const row = {
    id: toObjectIdHex(requireVal(doc._id, "categories._id"), "categories._id"),
    name: opt(doc.name, toText, "categories.name"),
    image_asset: opt(doc.image_asset, convertBsonToJsonValue, "categories.image_asset"),
    banner_asset: opt(doc.banner_asset, convertBsonToJsonValue, "categories.banner_asset"),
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
    row.name_normalized = toText(doc.name_normalized, "categories.name_normalized");
    row.name_normalized_kind = "string";
  }

  if (!hasOwn(doc, "icon_key") || doc.icon_key === undefined || doc.icon_key === null) {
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
    row.lifecycle_status_kind = CATEGORY_LIFECYCLE_STATES.has(val) ? "enum" : "raw";
  }

  if (!hasOwn(doc, "revision") || doc.revision === undefined || doc.revision === null) {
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

  row.image = !hasOwn(doc, "image") || doc.image === undefined ? null : convertBsonToJsonValue(doc.image);
  row.banner = !hasOwn(doc, "banner") || doc.banner === undefined ? null : convertBsonToJsonValue(doc.banner);
  return row;
}

function mapCouponsDoc(doc) {
  const row = standardMapper("coupons", COUPONS_COLS.filter((c) => c.name !== "offer_id_present" && c.name !== "archived_at_present"))(doc);
  row.offer_id_present = hasOwn(doc, "offer_id") && doc.offer_id !== undefined;
  row.archived_at_present = hasOwn(doc, "archived_at") && doc.archived_at !== undefined;
  return row;
}

function mapQuestsDoc(doc) {
  const row = standardMapper("quests", QUESTS_COLS)(doc);
  const audience = doc.audience && typeof doc.audience === "object" ? doc.audience : null;
  row.audience_kind = audience ? opt(audience.kind, toText, "quests.audience.kind") : null;
  row.audience_tier_ids = audience ? opt(audience.tier_ids, toTextArray, "quests.audience.tier_ids") : null;
  const caps = doc.reward_caps && typeof doc.reward_caps === "object" ? doc.reward_caps : null;
  row.reward_caps_max_awards_per_user = caps ? opt(caps.max_awards_per_user, toInt32, "quests.reward_caps.max_awards_per_user") : null;
  row.reward_caps_max_referrals_per_user = caps ? opt(caps.max_referrals_per_user, toInt32, "quests.reward_caps.max_referrals_per_user") : null;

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

  const ps = doc.provisional_scoring && typeof doc.provisional_scoring === "object" ? doc.provisional_scoring : null;
  if (ps) {
    row.provisional_scoring_policy = opt(ps.policy, toText, "quests.provisional_scoring.policy");
    row.provisional_scoring_state = opt(ps.state, toText, "quests.provisional_scoring.state");
    row.provisional_scoring_projection_version = opt(ps.projection_version, toInt32, "quests.provisional_scoring.projection_version");
    row.provisional_scoring_window_start_at = opt(ps.window_start_at, toUtcIso, "quests.provisional_scoring.window_start_at");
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
    row.provisional_scoring_arrival_grace_end_at = opt(ps.arrival_grace_end_at, toUtcIso, "quests.provisional_scoring.arrival_grace_end_at");
    row.provisional_scoring_frozen_at = opt(ps.frozen_at, toUtcIso, "quests.provisional_scoring.frozen_at");
    row.provisional_scoring_economics_epoch = opt(ps.economics_epoch, toInt32, "quests.provisional_scoring.economics_epoch");
  } else {
    row.provisional_scoring_window_end_exclusive_at = null;
    row.provisional_scoring_window_end_exclusive_at_is_null = null;
  }
  return row;
}

function mapMembershipsDoc(doc) {
  const row = standardMapper("memberships", MEMBERSHIPS_COLS)(doc);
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
  const meta = doc.metadata && typeof doc.metadata === "object" ? doc.metadata : {};
  const flags = doc.flags && typeof doc.flags === "object" ? doc.flags : {};
  const row = standardMapper("user_mycashbacks", USER_MYCASHBACKS_COLS)({
    ...doc,
    balance_stored: hasBalance,
    banned_stored: hasBanned,
    metadata_current_language: meta.currentLanguage,
    metadata_first_time_bonus_amount: meta.firstTimeBonusAmount,
    metadata_got_first_time_bonus: meta.gotFirstTimeBonus,
    metadata_joined_stair_sequence_bonus: meta.joinedStairSequenceBonus,
    metadata_joined_stair_sequence_bonus_at: meta.joinedStairSequenceBonusAt,
    metadata_joined_vip_bonus: meta.joinedVipBonus,
    metadata_joined_vip_bonus_at: meta.joinedVipBonusAt,
    flags_has_request_tngd_token: flags.hasRequestTNGDToken,
    flags_is_redirected_from_browser: flags.isRedirectedFromBrowser,
  });
  const childRows = [];
  if (hasBalance) {
    for (let i = 0; i < doc.balance.length; i += 1) {
      const entry = doc.balance[i] ?? {};
      childRows.push({
        user_mycashback_id: row.id,
        balance_stored: true,
        array_index: i,
        entry_id: opt(entry._id, toObjectIdHex, `usermycashbacks.balance[${i}]._id`),
        amount: opt(entry.amount, serializeExactDecimal, `usermycashbacks.balance[${i}].amount`),
        currency: opt(entry.currency, toText, `usermycashbacks.balance[${i}].currency`),
        last_updated: opt(entry.lastUpdated, toUtcIso, `usermycashbacks.balance[${i}].lastUpdated`),
        created_at: opt(entry.createdAt, toUtcIso, `usermycashbacks.balance[${i}].createdAt`),
        updated_at: opt(entry.updatedAt, toUtcIso, `usermycashbacks.balance[${i}].updatedAt`),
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
    GOGOPASS_BILLING_EVENTS_COLS.filter((c) => !GOGOPASS_BILLING_CUSTOM.has(c.name)),
  )(doc);
  Object.assign(row, mapIsNullField(doc, "user_id", "user_id", "user_id_is_null", toObjectIdHex, "gogopass_billing_events"));
  Object.assign(row, mapIsNullField(doc, "price_minor", "price_minor", "price_minor_is_null", serializeExactDecimal, "gogopass_billing_events"));
  Object.assign(row, mapIsNullField(doc, "environment", "environment", "environment_is_null", toText, "gogopass_billing_events"));
  Object.assign(row, mapIsNullField(doc, "purchased_at", "purchased_at", "purchased_at_is_null", toUtcIso, "gogopass_billing_events"));
  return row;
}

function mapGoGoPassEnrollmentPermitsDoc(doc) {
  const row = {
    id: toObjectIdHex(requireVal(doc._id, "gogopass_enrollment_permits._id"), "gogopass_enrollment_permits._id"),
    slot: opt(doc.slot, serializeExactDecimal, "gogopass_enrollment_permits.slot"),
    status: opt(doc.status, toText, "gogopass_enrollment_permits.status"),
    reserved_until: opt(doc.reserved_until, toUtcIso, "gogopass_enrollment_permits.reserved_until"),
    reservation_attempt_id: opt(doc.reservation_attempt_id, toText, "gogopass_enrollment_permits.reservation_attempt_id"),
    activated_at: opt(doc.activated_at, toUtcIso, "gogopass_enrollment_permits.activated_at"),
    purchase_started_at: opt(doc.purchase_started_at, toUtcIso, "gogopass_enrollment_permits.purchase_started_at"),
    provider_inactive_observations: opt(doc.provider_inactive_observations, serializeExactDecimal, "gogopass_enrollment_permits.provider_inactive_observations"),
    last_provider_status: opt(doc.last_provider_status, toText, "gogopass_enrollment_permits.last_provider_status"),
    reconciliation_history: !hasOwn(doc, "reconciliation_history") || doc.reconciliation_history === undefined
      ? null
      : convertBsonToJsonValue(doc.reconciliation_history),
    created_at: opt(doc.createdAt, toUtcIso, "gogopass_enrollment_permits.createdAt"),
    updated_at: opt(doc.updatedAt, toUtcIso, "gogopass_enrollment_permits.updatedAt"),
    version: opt(doc.__v, toInt32, "gogopass_enrollment_permits.__v"),
    extra_fields: collectExtra(doc, PERMITS_DECLARED, true),
  };

  const uid = mapMixedUserId(doc.user_id, "gogopass_enrollment_permits.user_id");
  row.user_id = uid.value;
  row.user_id_kind = uid.kind;

  if (doc.app_user_id === undefined || doc.app_user_id === null) {
    row.app_user_id = null;
    row.app_user_id_number = null;
  } else if (typeof doc.app_user_id === "number" || doc.app_user_id?._bsontype === "Decimal128") {
    row.app_user_id = null;
    row.app_user_id_number = serializeExactDecimal(doc.app_user_id, "gogopass_enrollment_permits.app_user_id");
  } else {
    row.app_user_id = toText(doc.app_user_id, "gogopass_enrollment_permits.app_user_id");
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
    withdraw_regions: opt(doc.withdraw_regions, convertBsonToJsonValue, "fee_rates.withdraw_regions"),
    global_max_cap_mode: opt(doc.global_max_cap_mode, toText, "fee_rates.global_max_cap_mode"),
    global_max_cap_currency: opt(doc.global_max_cap_currency, toText, "fee_rates.global_max_cap_currency"),
    global_withdraw_currency: opt(doc.global_withdraw_currency, toText, "fee_rates.global_withdraw_currency"),
    withdraw_processing_days_min: opt(doc.withdraw_processing_days_min, toInt32, "fee_rates.withdraw_processing_days_min"),
    withdraw_processing_days_max: opt(doc.withdraw_processing_days_max, toInt32, "fee_rates.withdraw_processing_days_max"),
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
      row[field.name] = serializeExactDecimal(doc[field.name], `fee_rates.${field.name}`);
      row[`${field.name}_kind`] = "number";
      row[`${field.name}_raw`] = null;
    }
  }
  return row;
}

function mapBrandTermsVersionsDoc(doc) {
  const row = {
    id: toObjectIdHex(requireVal(doc._id, "brand_terms_versions._id"), "brand_terms_versions._id"),
    scope: opt(doc.scope, toText, "brand_terms_versions.scope"),
    before: !hasOwn(doc, "before") || doc.before === undefined ? null : convertBsonToJsonValue(doc.before),
    after: !hasOwn(doc, "after") || doc.after === undefined ? null : convertBsonToJsonValue(doc.after),
    actor_label: !hasOwn(doc, "actor_label") || doc.actor_label === undefined ? null : convertBsonToJsonValue(doc.actor_label),
    actor_role: !hasOwn(doc, "actor_role") || doc.actor_role === undefined ? null : convertBsonToJsonValue(doc.actor_role),
    fee_rate_id: opt(doc.fee_rate_id, toObjectIdHex, "brand_terms_versions.fee_rate_id"),
    offer_ref: opt(doc.offer_ref, toObjectIdHex, "brand_terms_versions.offer_ref"),
    offer_source: opt(doc.offer_source, toText, "brand_terms_versions.offer_source"),
    recorded_at: opt(doc.recorded_at, toUtcIso, "brand_terms_versions.recorded_at"),
    version: opt(doc.__v, toInt32, "brand_terms_versions.__v"),
    extra: collectExtra(doc, BRAND_TERMS_DECLARED, true),
  };

  Object.assign(row, mapIsNullField(doc, "actor_id", "actor_id", "actor_id_is_null", toText, "brand_terms_versions"));

  if (!hasOwn(doc, "effective_from") || doc.effective_from === undefined) {
    row.effective_from = null;
    row.effective_from_kind = null;
    row.effective_from_raw = null;
  } else if (doc.effective_from === null) {
    row.effective_from = null;
    row.effective_from_kind = "null";
    row.effective_from_raw = null;
  } else if (doc.effective_from instanceof Date) {
    row.effective_from = toUtcIso(doc.effective_from, "brand_terms_versions.effective_from");
    row.effective_from_kind = "date";
    row.effective_from_raw = null;
  } else if (typeof doc.effective_from === "string") {
    row.effective_from = null;
    row.effective_from_kind = "string";
    row.effective_from_raw = doc.effective_from;
  } else {
    row.effective_from = null;
    row.effective_from_kind = "number";
    row.effective_from_raw = toDoubleValue(doc.effective_from, "brand_terms_versions.effective_from");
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
    row.offer_id = serializeExactDecimal(doc.offer_id, "brand_terms_versions.offer_id");
    row.offer_id_kind = "number";
    row.offer_id_text = null;
  }
  return row;
}

function mapInvolveShopsDoc(doc) {
  const row = {
    id: toObjectIdHex(requireVal(doc._id, "involve_shops._id"), "involve_shops._id"),
    source: opt(doc.source, toText, "involve_shops.source"),
    marketplace: opt(doc.marketplace, toText, "involve_shops.marketplace"),
    shop_name: opt(doc.shopName, toText, "involve_shops.shopName"),
    shop_type: opt(doc.shopType, toText, "involve_shops.shopType"),
    shop_link: opt(doc.shopLink, toText, "involve_shops.shopLink"),
    shop_image: opt(doc.shopImage, toText, "involve_shops.shopImage"),
    shop_banner: opt(doc.shopBanner, toTextArray, "involve_shops.shopBanner"),
    parent_offer_name: opt(doc.parentOfferName, toText, "involve_shops.parentOfferName"),
    country: opt(doc.country, toText, "involve_shops.country"),
    commission_rate_raw: opt(doc.commissionRateRaw, toText, "involve_shops.commissionRateRaw"),
    period_start: opt(doc.periodStart, toUtcIso, "involve_shops.periodStart"),
    tracking_link: opt(doc.trackingLink, toText, "involve_shops.trackingLink"),
    source_hash: opt(doc.sourceHash, toText, "involve_shops.sourceHash"),
    created_at: opt(doc.createdAt, toUtcIso, "involve_shops.createdAt"),
    updated_at: opt(doc.updatedAt, toUtcIso, "involve_shops.updatedAt"),
  };

  if (!hasOwn(doc, "shopId") || doc.shopId === undefined || doc.shopId === null) {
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

  if (!hasOwn(doc, "cashbackRate") || doc.cashbackRate === undefined || doc.cashbackRate === null) {
    row.cashback_rate = null;
    row.cashback_rate_text = null;
    row.cashback_rate_kind = null;
  } else if (typeof doc.cashbackRate === "string") {
    row.cashback_rate = null;
    row.cashback_rate_text = doc.cashbackRate;
    row.cashback_rate_kind = "string";
  } else {
    row.cashback_rate = serializeExactDecimal(doc.cashbackRate, "involve_shops.cashbackRate");
    row.cashback_rate_text = null;
    row.cashback_rate_kind = "number";
  }

  for (const [mongoK, pgK] of [["periodEnd", "period_end"], ["syncedAt", "synced_at"]]) {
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

  if (!hasOwn(doc, "active") || doc.active === undefined || doc.active === null) {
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
    id: toObjectIdHex(requireVal(doc._id, "involve_campaigns._id"), "involve_campaigns._id"),
    source: opt(doc.source, toText, "involve_campaigns.source"),
    campaign_banner_id: opt(doc.campaignBannerId, toBigIntString, "involve_campaigns.campaignBannerId"),
    offer_id_numeric: opt(doc.offerIdNumeric, toBigIntString, "involve_campaigns.offerIdNumeric"),
    merchant_id: opt(doc.merchantId, toBigIntString, "involve_campaigns.merchantId"),
    offer_name: opt(doc.offerName, toText, "involve_campaigns.offerName"),
    campaign_name: opt(doc.campaignName, toText, "involve_campaigns.campaignName"),
    description: opt(doc.description, toText, "involve_campaigns.description"),
    voucher_code: opt(doc.voucherCode, toText, "involve_campaigns.voucherCode"),
    banner_image_url: opt(doc.bannerImageUrl, toText, "involve_campaigns.bannerImageUrl"),
    tracking_link: opt(doc.trackingLink, toText, "involve_campaigns.trackingLink"),
    with_banner: opt(doc.withBanner, toBool, "involve_campaigns.withBanner"),
    country: opt(doc.country, toText, "involve_campaigns.country"),
    source_hash: opt(doc.sourceHash, toText, "involve_campaigns.sourceHash"),
    synced_at: opt(doc.syncedAt, toUtcIso, "involve_campaigns.syncedAt"),
    active: opt(doc.active, toBool, "involve_campaigns.active"),
    created_at: opt(doc.createdAt, toUtcIso, "involve_campaigns.createdAt"),
    updated_at: opt(doc.updatedAt, toUtcIso, "involve_campaigns.updatedAt"),
  };

  for (const [mongoK, pgK] of [["dateStart", "date_start"], ["dateEnd", "date_end"]]) {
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
  row.user_id = uid.value === null ? null : toObjectIdHex(uid.value, "deeplinks.user_id");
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
      row[`${field}_number`] = toDoubleValue(doc[field], `deeplinks.${field}`, { allowInfinity: true });
    }
  }

  if (!hasOwn(doc, "destination_url") || doc.destination_url === undefined) {
    row.destination_url = null;
    row.destination_url_kind = null;
  } else if (doc.destination_url === null) {
    row.destination_url = null;
    row.destination_url_kind = "null";
  } else {
    row.destination_url = toText(doc.destination_url, "deeplinks.destination_url");
    row.destination_url_kind = "string";
  }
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
    const mapped = mapMixedUserId(doc[idField], `mission_orders.${idField}`, { allowJson: true });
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
  if (hasOwn(doc, "order_amount") && doc.order_amount !== undefined && doc.order_amount !== null) {
    row.order_amount = serializeExactDecimal(doc.order_amount, "mission_orders.order_amount");
  }
  return row;
}

const ATTRIBUTION_CUSTOM = new Set(["gmv_satang", "gmv_satang_text", "gmv_satang_kind"]);

function mapAttributionEventsDoc(doc) {
  const row = standardMapper(
    "attribution_events",
    ATTRIBUTION_EVENTS_COLS.filter((c) => !ATTRIBUTION_CUSTOM.has(c.name)),
  )(doc);
  if (!hasOwn(doc, "gmv_satang") || doc.gmv_satang === undefined || doc.gmv_satang === null) {
    row.gmv_satang = null;
    row.gmv_satang_text = null;
    row.gmv_satang_kind = null;
  } else if (typeof doc.gmv_satang === "string") {
    row.gmv_satang = null;
    row.gmv_satang_text = doc.gmv_satang;
    row.gmv_satang_kind = "text";
  } else {
    row.gmv_satang = serializeExactDecimal(doc.gmv_satang, "attribution_events.gmv_satang");
    row.gmv_satang_text = null;
    row.gmv_satang_kind = "number";
  }
  return row;
}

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
    mapDoc: standardMapper("withdraw_fee_coupon_redemptions", WITHDRAW_FEE_COUPON_REDEMPTIONS_COLS),
  },
  gogopass_benefit_redemptions: {
    table: "gogopass_benefit_redemptions",
    collection: "gogopass_benefit_redemptions",
    columns: GOGOPASS_BENEFIT_REDEMPTIONS_COLS,
    mapDoc: standardMapper("gogopass_benefit_redemptions", GOGOPASS_BENEFIT_REDEMPTIONS_COLS),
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
    collection: "membership_tiers",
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
    mapDoc: standardMapper("brands", BRANDS_COLS),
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
    mapDoc: standardMapper("offers", OFFERS_COLS),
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
    mapDoc: standardMapper("flash_sale_campaigns", FLASH_SALE_CAMPAIGNS_COLS),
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
};

export const CORE_TABLE_ORDER = [
  "users",
  "points",
  "daily_checkins",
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
  "categories",
  "brands",
  "brand_routes",
  "offers",
  "coupons",
  "involve_shops",
  "involve_campaigns",
  "deeplinks",
  "quests",
  "mission_orders",
  "brand_terms_versions",
  "flash_sale_campaigns",
  "sponsor_accounts",
  "sponsor_campaigns",
  "sponsor_invoices",
  "sponsor_links",
  "sponsored_missions",
  "attribution_events",
];

export function resolveTableList(tablesRaw, { includeDerivedChildren = false } = {}) {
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

export function parseResumeFrom(resumeFrom, tables) {
  if (resumeFrom === undefined) return { table: null, id: null };
  const raw = String(resumeFrom).trim();
  if (!raw) throw coded("BadResumeFrom", "BadResumeFrom");
  const colonIdx = raw.indexOf(":");
  if (colonIdx === -1) {
    const id = toObjectIdHex(raw, "resume-from");
    return { table: tables[0] ?? null, id };
  }
  const table = raw.slice(0, colonIdx).trim();
  const idPart = raw.slice(colonIdx + 1).trim();
  if (!TABLE_SPECS[table] || TABLE_SPECS[table].derivedFromParent) {
    throw coded("UnknownTable", `UnknownTable:${table}`);
  }
  if (!tables.includes(table)) {
    throw coded("BadResumeFrom", `BadResumeFrom:${table}`);
  }
  const id = toObjectIdHex(idPart, "resume-from");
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
      return "::text[]";
    case "bigint[]":
      return "::bigint[]";
    case "timestamptz[]":
      return "::timestamptz[]";
    case "jsonb":
      return "::jsonb";
    default:
      return "";
  }
}

function encodeBindValue(kind, val) {
  if (val === undefined || val === null) return null;
  if (kind === "jsonb") return JSON.stringify(val);
  if (kind === "double" && typeof val === "number") {
    return Object.is(val, -0) ? "0" : String(val);
  }
  return val;
}

export function buildUpsertSql(schema, table, columns, rowCount, conflictCols = ["id"]) {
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

async function upsertBatchRows(client, schema, table, columns, rows, conflictCols = ["id"]) {
  if (rows.length === 0) return;
  const activeCols = columns.filter((c) => !c.identity);
  const maxRowsPerStmt = Math.max(1, Math.floor(MAX_BIND_PARAMS / activeCols.length));
  for (let offset = 0; offset < rows.length; offset += maxRowsPerStmt) {
    const slice = rows.slice(offset, offset + maxRowsPerStmt);
    const sql = buildUpsertSql(schema, table, activeCols, slice.length, conflictCols);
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
  const collection = mongoDb.collection(spec.collection);
  let lastOid = resumeId ? new ObjectIdCtor(resumeId) : null;
  let inclusive = Boolean(resumeId);
  let totalRows = 0;
  let totalChildRows = 0;
  let batchNo = 0;

  for (;;) {
    const filter = lastOid
      ? { _id: { [inclusive ? "$gte" : "$gt"]: lastOid } }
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
      await client.query("SELECT set_config('search_path', $1, true)", [schema]);
      await upsertBatchRows(client, schema, spec.table, spec.columns, rows, ["id"]);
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
    const lastIdHex = toObjectIdHex(lastDoc._id, `${tableName}._id`);
    lastOid = new ObjectIdCtor(lastIdHex);
    totalRows += rows.length;
    totalChildRows += childRows.length;
    io?.stdout?.write(
      `step: copy table=${tableName} batch=${batchNo} rows=${rows.length} total=${totalRows} last_id_prefix=${redactId(lastIdHex)}\n`,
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
        io?.stdout?.write(`step: skip table=${tableName} (before resume-from)\n`);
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
  const tables = resolveTableList(args.tablesRaw, { includeDerivedChildren: false });
  const resume = parseResumeFrom(args.resumeFrom, tables);

  const mongoUri = readEnvUri(env, "COPY_MONGO_URI", "COPY_MONGO_URI_FILE", /^mongodb(?:\+srv)?:\/\//, {
    required: !args.dry,
  });
  const pgUri = readEnvUri(env, "COPY_PG_URI", "COPY_PG_URI_FILE", /^postgres(?:ql)?:\/\//, {
    required: !args.dry,
  });

  if (args.dry) {
    io.stdout.write(`dry-run: schema=${args.schema} batch_size=${args.batchSize}\n`);
    io.stdout.write(`dry-run: tables=${tables.join(",")}\n`);
    if (resume.table) {
      io.stdout.write(`dry-run: resume_from=${resume.table}:${redactId(resume.id)}\n`);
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
