// The query string as a Nest handler receives it: Express 5's "simple" query
// parser (node:querystring), then the global ValidationPipe
// (apps/api/src/common/validation-pipe.options.ts: transform, whitelist,
// forbidNonWhitelisted). Ported rather than imported, so the Worker never
// depends on its runtime's node:querystring.
import { HttpError } from "./errors.ts";

/** Express 5's req.query: a null-prototype object; a repeated key is an array. */
export type ExpressQuery = Record<string, string | string[]>;

const HEX = /^[0-9A-Fa-f]$/;

/** node:querystring decodes what decodeURIComponent refuses byte by byte, and keeps a BOM. */
const UTF8_LENIENT = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * node:querystring.parse(qs) with Express 5's defaults ('&', '=', 1000 keys,
 * '+' as a space, decodeURIComponent with Node's byte-wise fallback), ported
 * statement for statement: Express hands Nest exactly this object.
 */
export function parseExpressQuery(qs: string): ExpressQuery {
  const obj: ExpressQuery = Object.create(null) as ExpressQuery;
  if (qs.length === 0) return obj;
  let pairs = 1000;
  let lastPos = 0;
  let sepIdx = 0;
  let eqIdx = 0;
  let key = "";
  let value = "";
  let keyEncoded = false;
  let valEncoded = false;
  let encodeCheck = 0;
  for (let i = 0; i < qs.length; ++i) {
    const code = qs.charCodeAt(i);
    if (code === 0x26 /* & */) {
      sepIdx = 1;
      const end = i;
      if (eqIdx < 1) {
        if (lastPos < end) {
          key += qs.slice(lastPos, end);
        } else if (key.length === 0) {
          if (--pairs === 0) return obj;
          lastPos = i + 1;
          sepIdx = eqIdx = 0;
          continue;
        }
      } else if (lastPos < end) {
        value += qs.slice(lastPos, end);
      }
      addKeyVal(obj, key, value, keyEncoded, valEncoded);
      if (--pairs === 0) return obj;
      keyEncoded = valEncoded = false;
      key = value = "";
      encodeCheck = 0;
      lastPos = i + 1;
      sepIdx = eqIdx = 0;
    } else {
      sepIdx = 0;
      if (eqIdx < 1) {
        if (code === 0x3d /* = */) {
          eqIdx = 1;
          const end = i;
          if (lastPos < end) key += qs.slice(lastPos, end);
          encodeCheck = 0;
          lastPos = i + 1;
          continue;
        } else {
          eqIdx = 0;
          if (!keyEncoded) {
            if (code === 0x25 /* % */) {
              encodeCheck = 1;
              continue;
            } else if (encodeCheck > 0) {
              if (HEX.test(qs[i]!)) {
                if (++encodeCheck === 3) keyEncoded = true;
                continue;
              } else {
                encodeCheck = 0;
              }
            }
          }
        }
        if (code === 0x2b /* + */) {
          if (lastPos < i) key += qs.slice(lastPos, i);
          key += " ";
          lastPos = i + 1;
          continue;
        }
      }
      if (code === 0x2b /* + */) {
        if (lastPos < i) value += qs.slice(lastPos, i);
        value += " ";
        lastPos = i + 1;
      } else if (!valEncoded) {
        if (code === 0x25 /* % */) {
          encodeCheck = 1;
        } else if (encodeCheck > 0) {
          if (HEX.test(qs[i]!)) {
            if (++encodeCheck === 3) valEncoded = true;
          } else {
            encodeCheck = 0;
          }
        }
      }
    }
  }
  if (lastPos < qs.length) {
    if (eqIdx < 1) key += qs.slice(lastPos);
    else if (sepIdx < 1) value += qs.slice(lastPos);
  } else if (eqIdx === 0 && key.length === 0) {
    return obj;
  }
  addKeyVal(obj, key, value, keyEncoded, valEncoded);
  return obj;
}

function addKeyVal(obj: ExpressQuery, rawKey: string, rawValue: string, keyEncoded: boolean, valEncoded: boolean): void {
  const key = rawKey.length > 0 && keyEncoded ? qsUnescape(rawKey) : rawKey;
  const value = rawValue.length > 0 && valEncoded ? qsUnescape(rawValue) : rawValue;
  const current = obj[key];
  if (current === undefined) obj[key] = value;
  else if (Array.isArray(current)) current.push(value);
  else obj[key] = [current, value];
}

function qsUnescape(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return UTF8_LENIENT.decode(unescapeBuffer(s));
  }
}

/** node:querystring.unescapeBuffer: %XX to a byte, every other char to its low byte. */
function unescapeBuffer(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  let index = 0;
  let outIndex = 0;
  const maxLength = s.length - 2;
  while (index < s.length) {
    // qsUnescape calls this without decodeSpaces, and the parser has already
    // turned every '+' into a space, so '+' needs no case here.
    let current = s.charCodeAt(index);
    if (current === 0x25 /* % */ && index < maxLength) {
      const high = s[++index]!;
      if (!HEX.test(high)) {
        out[outIndex++] = 0x25;
        continue;
      }
      const low = s[++index]!;
      if (!HEX.test(low)) {
        out[outIndex++] = 0x25;
        index--;
        current = high.charCodeAt(0);
      } else {
        current = Number.parseInt(high + low, 16);
      }
    }
    out[outIndex++] = current & 0xff;
    index++;
  }
  return out.subarray(0, outIndex);
}

/**
 * `@Query(name) value: string` with no DTO: the ValidationPipe only runs
 * transformPrimitive, String() of any defined value, so a repeated key reads
 * as its items joined with commas. Nothing is refused.
 */
export function queryString(query: ExpressQuery, name: string): string | undefined {
  const value = query[name];
  return value === undefined ? undefined : String(value);
}

/**
 * A query key the pipe never validates: stripProtoKeys deletes __proto__,
 * prototype and constructor before plainToInstance, and class-transformer
 * 0.5.1 skips any key whose value on the new DTO instance is an inherited
 * function (toString, valueOf, hasOwnProperty, ...), so whitelist never sees it.
 */
function droppedByPipe(key: string): boolean {
  return (
    key === "__proto__" ||
    key === "prototype" ||
    key === "constructor" ||
    typeof Reflect.get(Object.prototype, key) === "function"
  );
}

/** validator.js isLength, as class-validator's MaxLength calls it. */
function validatorLength(text: string): number {
  const presentationSequences = text.match(/[^\uFE0F\uFE0E][\uFE0F\uFE0E]/g) ?? [];
  const surrogatePairs = text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g) ?? [];
  return text.length - presentationSequences.length - surrogatePairs.length;
}

/**
 * The ValidationPipe over a query DTO whose every property is
 * `@IsOptional() @IsString() @MaxLength(n)`; pass the properties in the DTO's
 * declaration order. Answers the values the controller receives, or throws
 * the pipe's 400 with class-validator's messages in its order: every unknown
 * key first (Object.keys order), then each property's MaxLength before its
 * IsString (decorators register bottom-up).
 */
export function validateQueryDto(
  query: ExpressQuery,
  maxLengths: Readonly<Record<string, number>>,
): Record<string, string | undefined> {
  const messages: string[] = [];
  for (const key of Object.keys(query)) {
    if (!Object.hasOwn(maxLengths, key) && !droppedByPipe(key)) messages.push(`property ${key} should not exist`);
  }
  const values: Record<string, string | undefined> = {};
  for (const [name, max] of Object.entries(maxLengths)) {
    const value = query[name];
    if (value !== undefined) {
      if (!(typeof value === "string" && validatorLength(value) <= max)) {
        messages.push(`${name} must be shorter than or equal to ${max} characters`);
      }
      if (typeof value !== "string") messages.push(`${name} must be a string`);
    }
    values[name] = typeof value === "string" ? value : undefined;
  }
  if (messages.length > 0) throw new HttpError(400, messages.join(", "));
  return values;
}
