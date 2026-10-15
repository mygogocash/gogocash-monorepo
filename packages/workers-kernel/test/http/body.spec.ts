import { gzipSync, brotliCompressSync, deflateSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  BodyNotPortedError,
  BodyParserError,
  ICONV_UTF_ENCODINGS,
  NEST_BODY_LIMIT,
  iconvCanonical,
  readNestBody,
} from "../../src/http/body.ts";
import { BodyTypeError } from "../../src/http/content-type.ts";
import {
  canonical,
  nestIconv,
  nestIconvEncodings,
  startNestOracle,
  type NestOracle,
  type Outcome,
  type WireRequest,
} from "./nest-body-oracle.ts";

// readNestBody (W1 S3, design §3.4) against Nest's own body-parser answers.
// Every differential row sends the same bytes two ways: over a raw socket to
// Nest's parsers (the oracle), and as a Request to readNestBody. The outcome
// must match: the parsed value, or the status and type of the refusal. The
// port-only rows are the fail-closed set (D3), the framing rules (D4) and the
// read bound, which Nest answers differently or not at all.

const JSON_TYPE: [string, string] = ["content-type", "application/json"];
const FORM_TYPE: [string, string] = ["content-type", "application/x-www-form-urlencoded"];
const PATH = "/admin/home-layout";
const BOM = [0xef, 0xbb, 0xbf];

/** UTF-8 bytes as a body a Request accepts (an ArrayBuffer-backed view). */
const bytes = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(new TextEncoder().encode(text));
/** A JSON object whose bytes are exactly `length`: `{"a":"` + x + `"}`. */
const jsonOfLength = (length: number): Uint8Array<ArrayBuffer> => bytes(`{"a":"${"x".repeat(length - 8)}"}`);

/** A request the oracle sends: the method, the path, the headers, the body and its framing. */
const wire = (
  method: string,
  headers: Array<[string, string]>,
  body: Uint8Array | undefined,
  framing: WireRequest["framing"],
  path = PATH,
): WireRequest => ({ method, path, headers, ...(body === undefined ? {} : { body }), framing });

/**
 * The Request a Worker sees for a wire request. "framed": the framing header is
 * in the headers, a Transfer-Encoding header for a chunked body. "unframed": no
 * framing header at all, only a body stream (the rendering where a chunked
 * body reaches the Worker with no header, design §4 S3).
 */
function workerRequest(request: WireRequest, rendering: "framed" | "unframed" = "framed"): Request {
  const headers = new Headers();
  for (const [name, value] of request.headers ?? []) headers.append(name, value);
  const body = request.body === undefined ? undefined : new Uint8Array(request.body);
  if (request.framing === "length") headers.set("content-length", String(body?.length ?? 0));
  if (request.framing === "chunked" && rendering === "framed") headers.set("transfer-encoding", "chunked");
  const init: RequestInit = { method: request.method, headers };
  if (request.framing === "chunked") init.body = body ?? new Uint8Array(0);
  else if (body !== undefined) init.body = body;
  return new Request(`https://admin-api.invalid${request.path}`, init);
}

/** The port's outcome: the canonical value, or the status and type the refusal answers with. */
async function portOutcome(request: Request): Promise<Outcome> {
  try {
    return { kind: "value", value: canonical(await readNestBody(request)) };
  } catch (error) {
    if (error instanceof BodyParserError) return { kind: "error", status: error.status, type: error.type };
    if (error instanceof BodyTypeError || error instanceof BodyNotPortedError) return { kind: "error", status: 500 };
    throw error;
  }
}

/** Nest's answer for `request`, and the answer of every rendering the port must match. */
const framings = (request: WireRequest): Array<"framed" | "unframed"> =>
  request.framing === "chunked" ? ["framed", "unframed"] : ["framed"];

let oracle: NestOracle;

beforeAll(async () => {
  oracle = await startNestOracle();
});

afterAll(async () => {
  await oracle.close();
});

/** Each row: the request the oracle sends, and the port must answer it the same way. */
const ROWS: ReadonlyArray<readonly [string, WireRequest]> = [
  // Framing: what a body is, by Content-Length, Transfer-Encoding or none.
  ["no framing gives undefined", wire("PUT", [JSON_TYPE], undefined, "none")],
  ["Content-Length 0 with no body gives {}", wire("PUT", [JSON_TYPE], undefined, "length")],
  ["Content-Length 0 with an empty body gives {}", wire("PUT", [JSON_TYPE], new Uint8Array(0), "length")],
  ["chunked and empty gives {}", wire("PUT", [JSON_TYPE], undefined, "chunked")],
  ["a POST with no framing and no type gives undefined", wire("POST", [], undefined, "none")],

  // Content-Type: the body is parsed only for its own type, and a bad type with a body is a 500.
  ["text/plain is not parsed", wire("PUT", [["content-type", "text/plain"]], bytes("{not json"), "length")],
  ["an absent Content-Type is not parsed", wire("PUT", [], bytes("{}"), "length")],
  ["application/json; with an empty parameter list parses", wire("PUT", [["content-type", "application/json;"]], bytes("{}"), "length")],
  ["APPLICATION/JSON parses", wire("PUT", [["content-type", "APPLICATION/JSON"]], bytes("{}"), "length")],
  ["application/jsonx is not parsed", wire("PUT", [["content-type", "application/jsonx"]], bytes("{"), "length")],
  ["application/vnd.api+json is not parsed", wire("PUT", [["content-type", "application/vnd.api+json"]], bytes("{"), "length")],
  ["a type of */* is not parsed", wire("PUT", [["content-type", "*/*"]], bytes("{"), "length")],
  ["a type list is not parsed", wire("PUT", [["content-type", "application/json, text/plain"]], bytes("{"), "length")],
  ["a Content-Type of only parameters is a 500 with a body", wire("PUT", [["content-type", "; charset=utf-8"]], bytes("{}"), "length")],
  ["a Content-Type of ';' is a 500 with a body", wire("PUT", [["content-type", ";"]], bytes("{}"), "length")],
  ["a Content-Type of only parameters with no body is not an error", wire("PUT", [["content-type", "; charset=utf-8"]], undefined, "none")],

  // Charset: json needs utf-, urlencoded needs utf-8 or iso-8859-1, and an unknown charset is a 415.
  ["charset utf-8 parses", wire("PUT", [["content-type", "application/json; charset=utf-8"]], bytes("{}"), "length")],
  ["charset UTF-8 parses", wire("PUT", [["content-type", "application/json; charset=UTF-8"]], bytes("{}"), "length")],
  ['a quoted charset "utf-8" parses', wire("PUT", [["content-type", 'application/json; charset="utf-8"']], bytes("{}"), "length")],
  ["an empty charset defaults to utf-8", wire("PUT", [["content-type", "application/json; charset="]], bytes("{}"), "length")],
  ["a repeated charset, the first wins", wire("PUT", [["content-type", "application/json; charset=utf-8; charset=latin1"]], bytes("{}"), "length")],
  ["charset utf-_8 canonicalises and parses", wire("PUT", [["content-type", "application/json; charset=utf-_8"]], bytes("{}"), "length")],
  ["charset utf-8:1987 canonicalises and parses", wire("PUT", [["content-type", "application/json; charset=utf-8:1987"]], bytes("{}"), "length")],
  ["charset utf8 is a 415", wire("PUT", [["content-type", "application/json; charset=utf8"]], bytes("{}"), "length")],
  ["charset utf-9 is a 415", wire("PUT", [["content-type", "application/json; charset=utf-9"]], bytes("{}"), "length")],
  ["charset latin1 is a 415", wire("PATCH", [["content-type", "application/json; charset=latin1"]], bytes("{}"), "length")],
  ["urlencoded charset utf-16 is a 415", wire("POST", [["content-type", "application/x-www-form-urlencoded; charset=utf-16"]], bytes("a=1"), "length")],
  ["urlencoded charset utf-8 with an empty body gives {}", wire("POST", [["content-type", "application/x-www-form-urlencoded; charset=utf-8"]], undefined, "length")],

  // Content-Encoding: identity is accepted; compress and a list are refused, and charset comes first.
  ["content-encoding identity parses", wire("PUT", [JSON_TYPE, ["content-encoding", "identity"]], bytes("{}"), "length")],
  ["content-encoding IDENTITY parses", wire("PUT", [JSON_TYPE, ["content-encoding", "IDENTITY"]], bytes("{}"), "length")],
  ["an empty content-encoding is identity", wire("PUT", [JSON_TYPE, ["content-encoding", ""]], bytes("{}"), "length")],
  ["content-encoding compress is a 415", wire("PUT", [JSON_TYPE, ["content-encoding", "compress"]], bytes("{}"), "length")],
  ["content-encoding 'gzip, identity' is a 415", wire("PUT", [JSON_TYPE, ["content-encoding", "gzip, identity"]], bytes("{}"), "length")],
  ["latin1 charset with gzip is a 415, charset first", wire("PUT", [["content-type", "application/json; charset=latin1"], ["content-encoding", "gzip"]], bytes("{}"), "length")],

  // Limits: 256 KiB, declared or streamed; a body at the limit parses.
  ["a Content-Length over the limit is a 413", wire("POST", [JSON_TYPE], jsonOfLength(NEST_BODY_LIMIT + 1), "length")],
  ["a chunked body over the limit is a 413", wire("PUT", [JSON_TYPE], jsonOfLength(NEST_BODY_LIMIT + 1), "chunked")],
  ["a chunked body at the limit parses", wire("PUT", [JSON_TYPE], jsonOfLength(NEST_BODY_LIMIT), "chunked")],
  ["a Content-Length body at the limit parses", wire("PUT", [JSON_TYPE], jsonOfLength(NEST_BODY_LIMIT), "length")],

  // JSON: what the strict parser refuses, and what it accepts.
  ["whitespace only is a 400", wire("PUT", [JSON_TYPE], bytes(" \t\n"), "length")],
  ["a bare true is a 400", wire("PUT", [JSON_TYPE], bytes("true"), "length")],
  ['a bare string is a 400', wire("PUT", [JSON_TYPE], bytes('"x"'), "length")],
  ["a bare number is a 400", wire("PUT", [JSON_TYPE], bytes("1"), "length")],
  ["a bare null is a 400", wire("PUT", [JSON_TYPE], bytes("null"), "length")],
  ["trailing text after the object is a 400", wire("PUT", [JSON_TYPE], bytes("{}x"), "length")],
  ["a body cut short is a 400", wire("PUT", [JSON_TYPE], bytes('{"a":'), "length")],
  ["a second byte order mark is a 400", wire("PUT", [JSON_TYPE], new Uint8Array([...BOM, ...BOM, 0x7b, 0x7d]), "length")],
  ["an empty body gives {}", wire("PUT", [JSON_TYPE], new Uint8Array(0), "length")],
  ["CRLF before the object parses", wire("PUT", [JSON_TYPE], bytes("\r\n{}"), "length")],
  ["an array parses", wire("PUT", [JSON_TYPE], bytes("[1]"), "length")],
  ["an own __proto__ key parses as data", wire("PUT", [JSON_TYPE], bytes('{"__proto__":{"x":1}}'), "length")],
  ["a repeated key keeps the last value", wire("PUT", [JSON_TYPE], bytes('{"a":1,"a":2}'), "length")],
  ["a byte order mark before the object parses", wire("PUT", [JSON_TYPE], new Uint8Array([...BOM, 0x7b, 0x7d]), "length")],
  ["a balanced nest of 1000 arrays parses", wire("PUT", [JSON_TYPE], bytes("[".repeat(1000) + "]".repeat(1000)), "length")],
  ["invalid UTF-8 inside a string gives U+FFFD", wire("PUT", [JSON_TYPE], new Uint8Array([...bytes('{"a":"'), 0xff, 0xfe, ...bytes('"}')]), "length")],
  ["U+2028 inside a string parses", wire("PUT", [JSON_TYPE], bytes('{"a":" "}'), "length")],

  // urlencoded in S3: the empty forms, and the limit on parameters.
  ["a form with a lone UTF-8 byte order mark gives {}", wire("PUT", [FORM_TYPE], new Uint8Array(BOM), "length")],
  ["a form with 1001 parameters is a 413", wire("PUT", [FORM_TYPE], bytes(`${"a=1&".repeat(1000)}a=1`), "length")],
];

describe("readNestBody: Nest's body parsers, row by row", () => {
  for (const [name, request] of ROWS) {
    it(name, async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const nest = await oracle.send(request);
      for (const rendering of framings(request)) {
        expect(await portOutcome(workerRequest(request, rendering)), `${rendering} rendering`).toEqual(nest);
      }
    });
  }
});

describe("readNestBody: the explicit answers the corpus rests on", () => {
  // Not in the differential rows: Nest pipes a gzip-declared body into a gunzip stream before its
  // iconv charset check (body-parser read.js:75-92), and nothing listens for that stream's error, so
  // a plain body after a utf-9 charset raises an uncaught zlib error in the Nest process. The port
  // answers the 415 without touching the stream.
  it("answers an unknown charset with gzip with 415 charset.unsupported, before the encoding is considered", async () => {
    expect(
      await portOutcome(
        workerRequest(wire("PUT", [["content-type", "application/json; charset=utf-9"], ["content-encoding", "gzip"]], bytes("{}"), "length")),
      ),
    ).toEqual({ kind: "error", status: 415, type: "charset.unsupported" });
  });

  it("answers an unknown charset with 415 charset.unsupported", async () => {
    expect(await portOutcome(workerRequest(wire("PUT", [["content-type", "application/json; charset=utf-9"]], bytes("{}"), "length")))).toEqual({
      kind: "error",
      status: 415,
      type: "charset.unsupported",
    });
  });

  it("answers a refused encoding with 415 encoding.unsupported", async () => {
    expect(await portOutcome(workerRequest(wire("PUT", [JSON_TYPE, ["content-encoding", "compress"]], bytes("{}"), "length")))).toEqual({
      kind: "error",
      status: 415,
      type: "encoding.unsupported",
    });
  });

  it("answers a declared length over the limit with 413 entity.too.large, before reading", async () => {
    const outcome = await portOutcome(workerRequest(wire("POST", [JSON_TYPE], jsonOfLength(NEST_BODY_LIMIT + 1), "length")));
    expect(outcome).toEqual({ kind: "error", status: 413, type: "entity.too.large" });
  });
});

describe("readNestBody: framing the port answers without Nest's parser to compare with", () => {
  it("resolves undefined for GET and HEAD without reading a body (D2)", async () => {
    expect(await readNestBody(new Request(`https://admin-api.invalid${PATH}`, { method: "GET", headers: [JSON_TYPE, ["content-length", "2"]] }))).toBeUndefined();
    expect(await readNestBody(new Request(`https://admin-api.invalid${PATH}`, { method: "HEAD", headers: [JSON_TYPE] }))).toBeUndefined();
  });

  it("resolves undefined for a POST or PUT with a null body and no framing header (D4; F2)", async () => {
    expect(await readNestBody(new Request(`https://admin-api.invalid${PATH}`, { method: "POST", headers: [JSON_TYPE] }))).toBeUndefined();
    expect(await readNestBody(new Request(`https://admin-api.invalid${PATH}`, { method: "PUT", headers: [JSON_TYPE] }))).toBeUndefined();
  });

  it("refuses a Content-Length that is not digits, as a framing failure (500)", async () => {
    for (const length of ["abc", "1e3", "-1", "+1"]) {
      await expect(readNestBody(new Request(`https://admin-api.invalid${PATH}`, { method: "PUT", headers: [JSON_TYPE, ["content-length", length]], body: bytes("{}") }))).rejects.toBeInstanceOf(BodyNotPortedError);
    }
  });

  it("refuses a Transfer-Encoding together with a Content-Length, as a framing failure (500)", async () => {
    const request = new Request(`https://admin-api.invalid${PATH}`, {
      method: "PUT",
      headers: [JSON_TYPE, ["content-length", "2"], ["transfer-encoding", "chunked"]],
      body: bytes("{}"),
    });
    await expect(readNestBody(request)).rejects.toBeInstanceOf(BodyNotPortedError);
  });
});

describe("readNestBody: the fail-closed set (D3), which Nest parses", () => {
  const cases: ReadonlyArray<readonly [string, Uint8Array, Array<[string, string]>]> = [
    ["a gzip body", gzipSync(bytes("{}")), [JSON_TYPE, ["content-encoding", "gzip"]]],
    ["a deflate body", deflateSync(bytes("{}")), [JSON_TYPE, ["content-encoding", "deflate"]]],
    ["a brotli body", brotliCompressSync(bytes("{}")), [JSON_TYPE, ["content-encoding", "br"]]],
    ["JSON in utf-16le", new Uint8Array([0x7b, 0x00, 0x7d, 0x00]), [["content-type", "application/json; charset=utf-16le"]]],
    ["JSON in utf-16 with a byte order mark", new Uint8Array([0xff, 0xfe, 0x7b, 0x00, 0x7d, 0x00]), [["content-type", "application/json; charset=utf-16"]]],
    ["JSON in utf-32le", new Uint8Array([0x7b, 0, 0, 0, 0x7d, 0, 0, 0]), [["content-type", "application/json; charset=utf-32le"]]],
    ["JSON in utf-7", bytes("{}"), [["content-type", "application/json; charset=utf-7"]]],
  ];

  for (const [name, body, headers] of cases) {
    it(`refuses ${name} with a 500, where Nest parses it`, async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const request = wire("PUT", headers, body, "length");
      expect(await oracle.send(request)).toEqual({ kind: "value", value: canonical({}) });
      const error = await readNestBody(workerRequest(request)).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(BodyNotPortedError);
    });
  }
});

describe("readNestBody: urlencoded in S3 (S4 ports the parser)", () => {
  it("refuses a form with one parameter with BodyNotPortedError, where Nest parses it", async () => {
    const request = wire("PUT", [FORM_TYPE], bytes("a=1"), "length");
    expect(await oracle.send(request)).toEqual({ kind: "value", value: canonical({ a: "1" }) });
    await expect(readNestBody(workerRequest(request))).rejects.toBeInstanceOf(BodyNotPortedError);
  });

  it("admits exactly 1000 parameters to the parser and refuses 1001 before it", async () => {
    const thousand = wire("PUT", [FORM_TYPE], bytes(`${"a=1&".repeat(999)}a=1`), "length");
    await expect(readNestBody(workerRequest(thousand))).rejects.toBeInstanceOf(BodyNotPortedError);
    expect((await oracle.send(thousand)).kind).toBe("value");
  });
});

describe("readNestBody: the bounded read", () => {
  it("refuses a 10 MB stream with a 413 after at most the limit plus one chunk, and cancels the reader", async () => {
    const chunk = new Uint8Array(64 * 1024).fill(0x78);
    let pulled = 0;
    let cancelled = false;
    // highWaterMark 0: the stream pulls only when the reader asks, so the count is what the port read.
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulled >= 10 * 1024 * 1024) return controller.close();
          pulled += chunk.length;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request(`https://admin-api.invalid${PATH}`, {
      method: "PUT",
      headers: [JSON_TYPE],
      body: stream,
      duplex: "half",
    } as RequestInit);
    await expect(readNestBody(request)).rejects.toMatchObject({ status: 413, type: "entity.too.large" });
    expect(pulled).toBeLessThanOrEqual(NEST_BODY_LIMIT + 64 * 1024);
    expect(cancelled).toBe(true);
  });
});

describe("readNestBody: depth and the parser's own answers", () => {
  it("parses a deep nest of 10,000 arrays without recursion in the port", async () => {
    const value = await readNestBody(workerRequest(wire("PUT", [JSON_TYPE], bytes("[".repeat(10000) + "]".repeat(10000)), "length")));
    expect(Array.isArray(value)).toBe(true);
  });
});

describe("readNestBody: no body bytes in a refusal", () => {
  it("keeps the body's bytes out of every refusal's message and logDetail", async () => {
    const marker = "SECRET-MARKER-7f3a";
    const bodies: ReadonlyArray<readonly [Array<[string, string]>, Uint8Array]> = [
      [[JSON_TYPE], bytes(`{"a":"${marker}`)],
      [[JSON_TYPE], bytes(`${marker}`)],
      [[["content-type", "application/json; charset=utf-9"]], bytes(marker)],
      [[FORM_TYPE], bytes(`${marker}=1&a=2`)],
      [[["content-type", "application/json; charset=utf-16le"]], bytes(marker)],
    ];
    for (const [headers, body] of bodies) {
      const error = await readNestBody(workerRequest(wire("PUT", headers, body, "length"))).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).not.toBeNull();
      expect(String((error as Error).message)).not.toContain(marker);
      expect(String((error as { logDetail?: unknown }).logDetail ?? "")).not.toContain(marker);
    }
  });
});

describe("iconv pins: the charsets the port accepts", () => {
  it("names exactly the nine iconv encodings whose names start with utf", () => {
    const names = Object.keys(nestIconvEncodings).filter((name) => name.startsWith("utf")).sort();
    expect([...ICONV_UTF_ENCODINGS].sort()).toEqual(names);
  });

  it("canonicalises every charset the same way iconv does, over the corpus and 200 seeded names", () => {
    const charsets = ["utf-8", "UTF-8", "utf_8", "utf-_8", "utf-8:1987", "utf-16le", "utf-16", "latin1", "iso-8859-1", "utf-9", ""];
    let state = 0x2b;
    const random = (): number => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x80000000;
    };
    const alphabet = "utfUTF-_:0123456789 abcxyz\"=;";
    for (let i = 0; i < 200; i++) {
      let name = "";
      const length = Math.floor(random() * 12);
      for (let j = 0; j < length; j++) name += alphabet[Math.floor(random() * alphabet.length)];
      charsets.push(name);
    }
    for (const charset of charsets) {
      expect(iconvCanonical(charset), JSON.stringify(charset)).toBe(nestIconv._canonicalizeEncoding(charset));
    }
  });
});

describe("the differential fuzz, over HTTP", () => {
  it("answers 300 seeded, corrupted JSON-ish bodies the same way Nest does", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let state = 0x5eed;
    const random = (): number => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x80000000;
    };
    const bases = ['{"a":1}', "[1,\"x\",null]", '{"a":{"b":[true,false]}}', '{"k":"vé"}', "", " ", '"str"', "{}"];
    const junk = [0x7b, 0x7d, 0x5b, 0x5d, 0x22, 0x2c, 0x3a, 0x20, 0x00, 0x7f, 0x80, 0xc3, 0xff, 0xef, 0xbb, 0xbf];
    for (let i = 0; i < 300; i++) {
      const data = [...bytes(bases[Math.floor(random() * bases.length)] ?? "")];
      const edits = Math.floor(random() * 4);
      for (let e = 0; e < edits; e++) {
        const at = Math.floor(random() * (data.length + 1));
        const op = random();
        const value = junk[Math.floor(random() * junk.length)] ?? 0x20;
        if (op < 0.4) data.splice(at, 0, value);
        else if (op < 0.7 && data.length > 0) data.splice(Math.min(at, data.length - 1), 1);
        else if (data.length > 0) data[Math.min(at, data.length - 1)] = value;
      }
      const request = wire("PUT", [JSON_TYPE], new Uint8Array(data), "length");
      expect(await portOutcome(workerRequest(request)), `fuzz ${i}: ${JSON.stringify(data)}`).toEqual(await oracle.send(request));
    }
  });
});
