// The Content-Type reading that body-parser 2.3.0 does for Nest (design §3.3),
// ported from the copies Nest resolves: content-type 2.0.0's parse (both
// modes), media-typer 1.1.0's test, and type-is 2.1.0's typeis for one body
// type. Lenient, as those libraries are: a header is never refused here, except
// for an empty media type, which media-typer throws on and which answers 500
// (BodyTypeError). test/http/content-type.spec.ts pins each step to the copies.

const SP = 0x20;
const HTAB = 0x09;
const SEMI = 0x3b;
const EQ = 0x3d;
const DQUOTE = 0x22;
const BSLASH = 0x5c;

/** media-typer 1.1.0's TYPE_REGEXP. */
const TYPE_REGEXP = /^ *([A-Za-z0-9][A-Za-z0-9!#$&^_-]{0,126})\/([A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}) *$/;

/**
 * A Content-Type body-parser cannot read: media-typer throws on an empty media
 * type (a header of parameters only, such as `; charset=utf-8`). Nest answers it
 * with a 500 and no cors headers. The message is fixed; the header is never logged.
 */
export class BodyTypeError extends Error {
  readonly logDetail = "content-type has an empty media type";

  constructor() {
    super("content-type has an empty media type");
    this.name = "BodyTypeError";
  }
}

function skipOWS(header: string, index: number, len: number): number {
  let at = index;
  while (at < len) {
    const code = header.charCodeAt(at);
    if (code !== SP && code !== HTAB) break;
    at++;
  }
  return at;
}

function skipValue(header: string, index: number, len: number): number {
  let at = index;
  while (at < len && header.charCodeAt(at) !== SEMI) at++;
  return at;
}

function trailingOWS(header: string, start: number, end: number): number {
  let at = end;
  while (at > start) {
    const code = header.charCodeAt(at - 1);
    if (code !== SP && code !== HTAB) break;
    at--;
  }
  return at;
}

/**
 * The parameters of a Content-Type after its type: names lower-cased, quoted
 * values unquoted (a backslash escapes the next byte), the first value of a
 * repeated name kept, and an unterminated quoted value dropped. A null-prototype
 * object, so a name such as `__proto__` is an ordinary key.
 */
function parseParameters(header: string, start: number, len: number): Record<string, string> {
  const parameters: Record<string, string> = Object.create(null) as Record<string, string>;
  let index = start;
  parameter: while (index < len) {
    index = skipOWS(header, index + 1, len);
    const keyStart = index;
    while (index < len) {
      const code = header.charCodeAt(index);
      if (code === SEMI) continue parameter;
      if (code === EQ) {
        const keyEnd = trailingOWS(header, keyStart, index);
        const key = header.slice(keyStart, keyEnd).toLowerCase();
        index = skipOWS(header, index + 1, len);
        if (index < len && header.charCodeAt(index) === DQUOTE) {
          index++;
          let value = "";
          while (index < len) {
            const next = header.charCodeAt(index++);
            if (next === DQUOTE) {
              index = skipValue(header, index, len);
              if (parameters[key] === undefined) parameters[key] = value;
              break;
            }
            if (next === BSLASH && index < len) {
              value += header[index++];
              continue;
            }
            value += String.fromCharCode(next);
          }
          continue parameter;
        }
        const valueStart = index;
        index = skipValue(header, index, len);
        if (parameters[key] === undefined) {
          const valueEnd = trailingOWS(header, valueStart, index);
          parameters[key] = header.slice(valueStart, valueEnd);
        }
        continue parameter;
      }
      index++;
    }
  }
  return parameters;
}

/**
 * content-type 2.0.0's parse: the type (trimmed, lower-cased) and its parameters.
 * With `parameters: false` the parameters are not read, and the object is empty.
 */
export function parseContentType(header: string, options?: { parameters?: boolean }): { type: string; parameters: Record<string, string> } {
  const len = header.length;
  const valueStart = skipOWS(header, 0, len);
  const index = skipValue(header, valueStart, len);
  const valueEnd = trailingOWS(header, valueStart, index);
  const type = header.slice(valueStart, valueEnd).toLowerCase();
  const parameters = options?.parameters === false ? (Object.create(null) as Record<string, string>) : parseParameters(header, index, len);
  return { type, parameters };
}

/**
 * type-is's typeis for one body type, as body-parser's shouldParse asks it:
 * no header (or an empty one) is not that type; a type media-typer does not
 * accept is not that type; an empty media type throws BodyTypeError.
 */
export function mediaTypeMatches(header: string | null, type: "application/json" | "application/x-www-form-urlencoded"): boolean {
  if (!header) return false;
  const media = parseContentType(header, { parameters: false }).type;
  if (media === "") throw new BodyTypeError();
  if (!TYPE_REGEXP.test(media)) return false;
  return media === type;
}
