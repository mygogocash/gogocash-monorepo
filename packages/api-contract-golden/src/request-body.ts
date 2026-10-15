// A golden request body (design D7): text, base64, or parts. A part is text,
// base64, or one string repeated `count` times, so a 262 KiB body is one short
// line in a fixture. Erasable TypeScript only, and package-local imports only:
// the recorder loads this module (test/record.spec.ts, the import closure).
import { GoldenFixtureError } from "./errors.ts";

/** The largest request body a fixture may hold, in bytes (design D7). */
export const GOLDEN_REQUEST_BODY_MAX_BYTES = 1_048_576;

/** One part of a body: its text, its base64, or `count` copies of `repeat`. */
export type GoldenBodyPart = { readonly text: string } | { readonly base64: string } | { readonly repeat: string; readonly count: number };

/** A request body as a fixture stores it: one form, or a list of parts. */
export type GoldenRequestBody = { readonly text: string } | { readonly base64: string } | { readonly parts: readonly GoldenBodyPart[] };

// A declared function, not an arrow const: a call to it narrows the types the guard checked.
function fail(message: string): never {
  throw new GoldenFixtureError(message);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const encoder = new TextEncoder();
/** Keeps a leading byte order mark, which the default decoder would strip. */
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
/** Groups of four, then an optional padded final group: the only shape Buffer's base64 writes back. */
const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The text's UTF-8 bytes. A lone surrogate is refused: TextEncoder would replace it, and the fixture would not hold the bytes it names. */
function utf8(text: string, where: string): Uint8Array {
  const bytes = encoder.encode(text);
  if (decoder.decode(bytes) !== text) fail(`${where}: text is not well-formed UTF-16`);
  return bytes;
}

/** The bytes of canonical base64. Anything Buffer would read leniently (a missing pad, dirty trailing bits) is refused. */
function fromBase64(value: string, where: string): Uint8Array {
  if (!CANONICAL_BASE64.test(value)) fail(`${where}: expected canonical base64`);
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) fail(`${where}: expected canonical base64`);
  return bytes;
}

function checkSize(bytes: number, where: string): void {
  if (bytes > GOLDEN_REQUEST_BODY_MAX_BYTES) fail(`${where}: the body is over ${GOLDEN_REQUEST_BODY_MAX_BYTES} bytes`);
}

/** One text, base64 or repeat part, in canonical key order, with its byte length. Any other key set is refused. */
function normalisePart(value: unknown, where: string): { readonly part: GoldenBodyPart; readonly bytes: number } {
  const keys = isRecord(value) ? Object.keys(value).sort().join(" ") : "";
  if (keys === "text" && isRecord(value) && typeof value.text === "string") {
    return { part: { text: value.text }, bytes: utf8(value.text, where).length };
  }
  if (keys === "base64" && isRecord(value) && typeof value.base64 === "string") {
    return { part: { base64: value.base64 }, bytes: fromBase64(value.base64, where).length };
  }
  if (keys === "count repeat" && isRecord(value)) {
    const { repeat, count } = value;
    if (typeof repeat !== "string" || repeat === "") fail(`${where}.repeat: expected a non-empty string`);
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > GOLDEN_REQUEST_BODY_MAX_BYTES) {
      fail(`${where}.count: expected an integer from 1 to ${GOLDEN_REQUEST_BODY_MAX_BYTES}`);
    }
    return { part: { repeat, count }, bytes: utf8(repeat, where).length * count };
  }
  return fail(`${where}: expected one of { text }, { base64 } or { repeat, count }`);
}

/**
 * A suite's or a fixture's body, in canonical key order, whatever order it was
 * written in. Throws GoldenFixtureError for any other form, for a malformed part
 * or base64, and for a body over GOLDEN_REQUEST_BODY_MAX_BYTES. The refusal never
 * names the body's bytes.
 */
export function normaliseGoldenRequestBody(value: unknown, where: string): GoldenRequestBody {
  const keys = isRecord(value) ? Object.keys(value).sort().join(" ") : "";
  if (keys === "parts" && isRecord(value)) {
    const parts: unknown = value.parts;
    if (!Array.isArray(parts) || parts.length === 0) fail(`${where}.parts: expected a non-empty array`);
    let total = 0;
    const normalised = (parts as unknown[]).map((part, index) => {
      const measured = normalisePart(part, `${where}.parts[${index}]`);
      total += measured.bytes;
      return measured.part;
    });
    checkSize(total, where);
    return { parts: normalised };
  }
  if (keys !== "text" && keys !== "base64") fail(`${where}: expected { text }, { base64 } or { parts }`);
  const single = normalisePart(value, where);
  checkSize(single.bytes, where);
  return single.part as GoldenRequestBody;
}

/** The exact bytes of a normalised body: text and repeated parts as UTF-8, base64 decoded, all concatenated. */
export function goldenRequestBodyBytes(body: GoldenRequestBody): Uint8Array<ArrayBuffer> {
  const parts: readonly GoldenBodyPart[] = "parts" in body ? body.parts : [body];
  const chunks = parts.map(partBytes);
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function partBytes(part: GoldenBodyPart): Uint8Array {
  if ("text" in part) return encoder.encode(part.text);
  if ("base64" in part) return Buffer.from(part.base64, "base64");
  const unit = encoder.encode(part.repeat);
  const out = new Uint8Array(unit.length * part.count);
  for (let at = 0; at < part.count; at++) out.set(unit, at * unit.length);
  return out;
}
