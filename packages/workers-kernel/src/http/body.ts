// Nest's req.body, read the way body-parser 2.3.0 reads it when Nest registers
// its json and urlencoded parsers with a 256 KiB limit and rawBody on
// (apps/api/src/common/register-api-body-parsers.ts, main.ts), for the two body
// types the API reads (design §3.4). Steps run in body-parser's order, so each
// refusal is the one Nest gives, and a case the port does not yet cover fails
// closed as a BodyNotPortedError (a 500 with a value-free reason), never as a
// guess. Nothing here logs or puts a body byte into an error.
import { BodyTypeError, mediaTypeMatches, parseContentType } from "./content-type.ts";
import { parseQsBody } from "./qs-parse.ts";

/** bytes.parse('256kb'): the limit both of Nest's parsers take. */
export const NEST_BODY_LIMIT = 262_144;

/** urlencoded's parameterLimit (body-parser's default). */
const PARAMETER_LIMIT = 1000;

export type BodyParserErrorType =
  | "entity.parse.failed"
  | "entity.too.large"
  | "request.size.invalid"
  | "request.aborted"
  | "charset.unsupported"
  | "encoding.unsupported"
  | "parameters.too.many"
  | "querystring.parse.rangeError";

/** body-parser's message per type: fixed text, never a byte of the body. */
const MESSAGES: Record<BodyParserErrorType, string> = {
  "entity.parse.failed": "malformed request body",
  "entity.too.large": "request entity too large",
  "request.size.invalid": "request size did not match content length",
  "request.aborted": "request aborted",
  "charset.unsupported": "unsupported charset",
  "encoding.unsupported": "unsupported content encoding",
  "parameters.too.many": "too many parameters",
  "querystring.parse.rangeError": "the input exceeded the depth",
};

/**
 * A refusal body-parser raises as an http-errors 4xx: its status, `expose`
 * and `type`. SanitisedExceptionFilter answers it with the fixed text for its
 * status (admin/envelope.ts), and the log line carries the type only.
 */
export class BodyParserError extends Error {
  readonly status: 400 | 413 | 415;
  readonly statusCode: 400 | 413 | 415;
  readonly expose = true as const;
  readonly type: BodyParserErrorType;

  constructor(status: 400 | 413 | 415, type: BodyParserErrorType) {
    super(MESSAGES[type]);
    this.name = "BodyParserError";
    this.status = status;
    this.statusCode = status;
    this.type = type;
  }
}

/**
 * A body-parser behaviour the port does not implement, answered as a 500 with
 * no body text. `reason` names the case and is also the log detail.
 */
export class BodyNotPortedError extends Error {
  readonly reason: string;
  readonly logDetail: string;

  constructor(reason: string) {
    super(`body parsing is not ported: ${reason}`);
    this.name = "BodyNotPortedError";
    this.reason = reason;
    this.logDetail = reason;
  }
}

/** The iconv-lite 0.7.3 encodings whose names start with utf, canonicalised (test/http/body.spec.ts pins them). */
export const ICONV_UTF_ENCODINGS: ReadonlySet<string> = new Set([
  "utf8",
  "utf16le",
  "utf16be",
  "utf16",
  "utf32le",
  "utf32be",
  "utf32",
  "utf7",
  "utf7imap",
]);

/** iconv-lite's _canonicalizeEncoding: lower case, a trailing year dropped, every other non-alphanumeric removed. */
export function iconvCanonical(name: string): string {
  return `${name}`.toLowerCase().replace(/:\d{4}$|[^0-9a-z]/g, "");
}

/** The content-encodings body-parser would decompress. The port refuses them after its 415 checks (D3). */
const DECOMPRESSED_ENCODINGS: ReadonlySet<string> = new Set(["deflate", "gzip", "br"]);

/** The first byte that is not JSON whitespace, as body-parser's strict check reads it (json.js firstchar). */
function firstNonWhitespace(text: string): string | undefined {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return text[index];
  }
  return undefined;
}

/** body-parser's strict json parse: an empty body is {}, a body must start with { or [, and JSON.parse decides the rest. */
function parseJsonText(text: string): unknown {
  if (text.length === 0) return {};
  const first = firstNonWhitespace(text);
  if (first !== "{" && first !== "[") throw new BodyParserError(400, "entity.parse.failed");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new BodyParserError(400, "entity.parse.failed");
  }
}

/** body-parser's parameterCount (urlencoded.js): one more than the number of '&', and a 413 past the parameter limit. */
function urlencodedParameterCount(text: string): number {
  let count = 0;
  let index = -1;
  do {
    count++;
    if (count > PARAMETER_LIMIT) throw new BodyParserError(413, "parameters.too.many");
    index = text.indexOf("&", index + 1);
  } while (index !== -1);
  return count;
}

/** ISO-8859-1 bytes as their code points, in bounded slices. */
function latin1(bytes: Uint8Array): string {
  let text = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return text;
}

/**
 * The request's bytes, read up to the limit. A declared length over the limit is
 * refused before any read. Going past the limit cancels the reader. A read error
 * is a 400, and a count that differs from the declared length is a 400.
 */
async function readBytes(request: Request, declared: number | null): Promise<Uint8Array> {
  const stream = request.body;
  if (stream === null) {
    if (declared !== null && declared !== 0) throw new BodyParserError(400, "request.size.invalid");
    return new Uint8Array(0);
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > NEST_BODY_LIMIT) {
        await reader.cancel().catch(() => undefined);
        throw new BodyParserError(413, "entity.too.large");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof BodyParserError) throw error;
    throw new BodyParserError(400, "request.aborted");
  }
  if (declared !== null && received !== declared) throw new BodyParserError(400, "request.size.invalid");
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Nest's req.body for `request` after body-parser's json parser, then its
 * urlencoded parser. Resolves undefined when Nest would leave req.body unset
 * (GET and HEAD, no framing, or a type neither parser reads), and rejects with
 * the refusal it would answer: a BodyParserError, a BodyTypeError, or a
 * BodyNotPortedError. The steps follow body-parser's read() order (design §1.1).
 */
export async function readNestBody(request: Request): Promise<unknown> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const headers = request.headers;
  const contentLength = headers.get("content-length");
  const transferEncoding = headers.get("transfer-encoding");
  // Node's HTTP parser refuses these before Express, so Nest never sees them; the Worker cannot tell what Nest would do.
  if (contentLength !== null && !/^[0-9]+$/.test(contentLength)) throw new BodyNotPortedError("framing");
  if (contentLength !== null && transferEncoding !== null) throw new BodyNotPortedError("framing");
  // D4: a body is framed by Content-Length or Transfer-Encoding, or it is a non-null stream.
  const hasBody = contentLength !== null || transferEncoding !== null || request.body !== null;
  if (!hasBody) return undefined;

  const contentType = headers.get("content-type");
  const isJson = mediaTypeMatches(contentType, "application/json");
  const isForm = !isJson && mediaTypeMatches(contentType, "application/x-www-form-urlencoded");
  if (!isJson && !isForm) return undefined;

  // getCharset: the charset parameter, lower-cased; the default is utf-8.
  const charset = (contentType ? parseContentType(contentType).parameters.charset?.toLowerCase() : undefined) || "utf-8";
  // body-parser's isValidCharset, then its content-encoding check (read.js, types/json.js, types/urlencoded.js).
  const charsetOk = isJson ? charset.slice(0, 4) === "utf-" : charset === "utf-8" || charset === "iso-8859-1";
  if (!charsetOk) throw new BodyParserError(415, "charset.unsupported");
  const encoding = (headers.get("content-encoding") || "identity").toLowerCase();
  if (encoding !== "identity" && !DECOMPRESSED_ENCODINGS.has(encoding)) throw new BodyParserError(415, "encoding.unsupported");
  // With Nest's verify, body-parser asserts the charset is known to iconv before it reads (read.js:87).
  if (isJson && !ICONV_UTF_ENCODINGS.has(iconvCanonical(charset))) throw new BodyParserError(415, "charset.unsupported");
  if (DECOMPRESSED_ENCODINGS.has(encoding)) throw new BodyNotPortedError("content-encoding");

  // Identity bodies are checked against their declared length before any read (raw-body).
  const identity = encoding === "identity";
  const declared = identity && contentLength !== null ? Number(contentLength) : null;
  if (declared !== null && declared > NEST_BODY_LIMIT) throw new BodyParserError(413, "entity.too.large");
  const bytes = await readBytes(request, declared);

  if (isJson) {
    // The charset is iconv's; only utf-8 is ported, and it is checked after the read, as Nest decodes after it.
    if (iconvCanonical(charset) !== "utf8") throw new BodyNotPortedError("json-charset");
    return parseJsonText(new TextDecoder("utf-8").decode(bytes));
  }
  // urlencoded.js: an empty body is {} before the parameters are counted.
  const text = charset === "iso-8859-1" ? latin1(bytes) : new TextDecoder("utf-8").decode(bytes);
  if (text.length === 0) return {};
  const parameters = urlencodedParameterCount(text);
  // urlencoded.js:99-108: qs with arrayLimit max(100, the parameter count) and the body's charset.
  try {
    return parseQsBody(text, { charset: charset === "iso-8859-1" ? "iso-8859-1" : "utf-8", arrayLimit: Math.max(100, parameters) });
  } catch (error) {
    if (error instanceof RangeError) throw new BodyParserError(400, "querystring.parse.rangeError");
    throw error;
  }
}
