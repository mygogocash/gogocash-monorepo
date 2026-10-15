// The Nest side of the body-parser differential (W1 S3, design D6 and §3.4).
// Nest's own registerApiBodyParsers runs here on the Express 5.2.1 and
// body-parser 2.3.0 copies that apps/api resolves, behind the verify callback
// Nest's adapter installs for rawBody: true. Requests go over a raw socket, so
// the framing a row names is the framing Nest reads. Nothing here is shipped;
// it is test tooling, and it reads Nest's files as text where a pin needs it.
import { existsSync, readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import { importNest } from "../admin/nest-source.ts";

const apiRequire = createRequire(new URL("../../../../apps/api/package.json", import.meta.url));
const bodyParserRequire = createRequire(apiRequire.resolve("body-parser"));
const typeIsRequire = createRequire(bodyParserRequire.resolve("type-is"));

/** The package's root directory, found by walking up from its entry file to the package.json named `name`. */
function packageDir(from: NodeRequire, name: string): string {
  let dir = dirname(from.resolve(name));
  for (;;) {
    const file = join(dir, "package.json");
    if (existsSync(file) && (JSON.parse(readFileSync(file, "utf8")) as { name?: string }).name === name) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error(`no package.json for ${name}`);
    dir = up;
  }
}

/** A package's version, read the same way (content-type's exports hide its package.json, so it is walked to). */
export function packageVersion(from: NodeRequire, name: string): string {
  return (JSON.parse(readFileSync(join(packageDir(from, name), "package.json"), "utf8")) as { version: string }).version;
}

/** The versions the port is pinned to (design §1.1). A bump fails loudly in the oracle's pin test. */
export const NEST_VERSIONS = {
  express: "5.2.1",
  "body-parser": "2.3.0",
  "content-type": "2.0.0",
  "type-is": "2.1.0",
  "media-typer": "1.1.0",
  qs: "6.16.0",
  "iconv-lite": "0.7.3",
  "raw-body": "3.0.2",
  "http-errors": "2.0.1",
} as const;

/** The versions the oracle runs on, as the copies apps/api resolves. */
export function nestVersions(): Record<string, string> {
  return {
    express: packageVersion(apiRequire, "express"),
    "body-parser": packageVersion(apiRequire, "body-parser"),
    "content-type": packageVersion(bodyParserRequire, "content-type"),
    "type-is": packageVersion(bodyParserRequire, "type-is"),
    "media-typer": packageVersion(typeIsRequire, "media-typer"),
    qs: packageVersion(bodyParserRequire, "qs"),
    "iconv-lite": packageVersion(bodyParserRequire, "iconv-lite"),
    "raw-body": packageVersion(bodyParserRequire, "raw-body"),
    "http-errors": packageVersion(bodyParserRequire, "http-errors"),
  };
}

/** The text pins a port relies on, read from the Nest sources: what each assertion proves is named beside it. */
export function nestSourcePins(): { rawBodyVerify: boolean; mainRawBody: boolean; helmetBeforeParsers: boolean; parsersBeforeCors: boolean } {
  const adapterUtil = readFileSync(join(packageDir(apiRequire, "@nestjs/platform-express"), "adapters/utils/get-body-parser-options.util.js"), "utf8");
  const main = readFileSync(new URL("../../../../apps/api/src/main.ts", import.meta.url), "utf8");
  return {
    // Nest's rawBody option supplies the verify callback to every parser.
    rawBodyVerify: /verify: rawBodyParser\b/.test(adapterUtil),
    mainRawBody: /rawBody: true\b/.test(main),
    // main.ts orders helmet, then the body parsers, then cors (design §1.2).
    helmetBeforeParsers: main.indexOf("helmet({") !== -1 && main.indexOf("helmet({") < main.indexOf("registerApiBodyParsers(app)"),
    parsersBeforeCors: main.indexOf("registerApiBodyParsers(app)") !== -1 && main.indexOf("registerApiBodyParsers(app)") < main.indexOf("app.enableCors("),
  };
}

/** body-parser's own content-type 2.0.0 (the copy it resolves). */
export const nestContentType = bodyParserRequire("content-type") as {
  parse(header: string, options?: { parameters?: boolean }): { type: string; parameters: Record<string, string> };
};

/** type-is 2.1.0: `is(value, types)` returns the matched type or false, and throws where media-typer does. */
export const nestTypeIs = typeIsRequire("type-is") as {
  is(value: string | null | undefined, types: readonly string[]): string | false;
  hasBody(request: { headers: Record<string, string | undefined> }): boolean;
};

/** iconv-lite 0.7.3 (the copy body-parser resolves): its canonicaliser and the encodings it knows. */
export const nestIconv = bodyParserRequire("iconv-lite") as {
  encodingExists(name: string): boolean;
  _canonicalizeEncoding(name: string): string;
};

/** The encoding table: keys are iconv's own names, aliases included. */
export const nestIconvEncodings = bodyParserRequire("iconv-lite/encodings") as Record<string, unknown>;

/** qs 6.16.0 (the copy body-parser resolves), called by urlencoded.js with body-parser's own options. */
export const nestQs = bodyParserRequire("qs") as {
  parse(str: string, options: Record<string, unknown>): unknown;
};

/** body-parser 2.3.0's urlencoded call to qs.parse (urlencoded.js:99-108), for one body and its charset and arrayLimit. */
export function nestQsParse(body: string, charset: "utf-8" | "iso-8859-1", arrayLimit: number): unknown {
  return nestQs.parse(body, {
    allowPrototypes: true,
    arrayLimit,
    depth: 32,
    charsetSentinel: undefined,
    interpretNumericEntities: undefined,
    charset,
    parameterLimit: 1000,
    strictDepth: true,
  });
}

/** A JSON-serialisable record of a parsed value: type tag, prototype, own keys in order, and array holes. */
export type Canon =
  | { readonly t: "undefined" }
  | { readonly t: "null" }
  | { readonly t: "boolean"; readonly v: boolean }
  | { readonly t: "number"; readonly v: string }
  | { readonly t: "string"; readonly v: string }
  | { readonly t: "array"; readonly p: string; readonly items: ReadonlyArray<Canon | { readonly t: "hole" }> }
  | { readonly t: "object"; readonly p: string; readonly keys: ReadonlyArray<readonly [string, Canon]> }
  | { readonly t: "other"; readonly v: string };

function protoTag(value: object): string {
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto === null) return "null";
  if (proto === Object.prototype) return "Object";
  if (proto === Array.prototype) return "Array";
  return "other";
}

/** Canonical form of a parsed body. Own properties are read by descriptor, so a `__proto__` key is a key, not an accessor. */
export function canonical(value: unknown): Canon {
  if (value === undefined) return { t: "undefined" };
  if (value === null) return { t: "null" };
  if (typeof value === "boolean") return { t: "boolean", v: value };
  if (typeof value === "number") return { t: "number", v: Object.is(value, -0) ? "-0" : String(value) };
  if (typeof value === "string") return { t: "string", v: value };
  if (typeof value !== "object") return { t: "other", v: typeof value };
  if (Array.isArray(value)) {
    const items: Array<Canon | { readonly t: "hole" }> = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, index);
      items.push(descriptor === undefined ? { t: "hole" } : canonical(descriptor.value));
    }
    return { t: "array", p: protoTag(value), items };
  }
  const keys: Array<readonly [string, Canon]> = [];
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    keys.push([key, canonical(descriptor?.value)] as const);
  }
  return { t: "object", p: protoTag(value), keys };
}

/** How a request ends: the parsed value, or the status and type of the refusal (a 500 has no type). */
export type Outcome = { readonly kind: "value"; readonly value: Canon } | { readonly kind: "error"; readonly status: number; readonly type?: string };

/** One request as sent on the wire. `framing` is exactly what the request carries: nothing, Content-Length, or chunked. */
export type WireRequest = {
  readonly method: string;
  readonly path: string;
  readonly headers?: ReadonlyArray<readonly [string, string]>;
  readonly body?: Uint8Array;
  readonly framing: "none" | "length" | "chunked";
};

/** Chunked bodies go out in pieces this size (design S2b). */
const CHUNK_BYTES = 64 * 1024;

/** The request head and, for framing "length", the body. */
function headBytes(request: WireRequest): string {
  const lines = [`${request.method} ${request.path} HTTP/1.1`, "Host: 127.0.0.1", "Connection: close"];
  for (const [name, value] of request.headers ?? []) lines.push(`${name}: ${value}`);
  if (request.framing === "length") lines.push(`Content-Length: ${request.body?.length ?? 0}`);
  if (request.framing === "chunked") lines.push("Transfer-Encoding: chunked");
  return `${lines.join("\r\n")}\r\n\r\n`;
}

/** The response's status and JSON body, once the whole response has arrived; null while it has not. */
function parseResponse(received: Buffer): { status: number; body: string } | null {
  const end = received.indexOf("\r\n\r\n");
  if (end === -1) return null;
  const head = received.subarray(0, end).toString("latin1");
  const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1]);
  const length = Number(/^content-length: *(\d+)$/im.exec(head)?.[1]);
  if (!Number.isFinite(length)) return null;
  const body = received.subarray(end + 4);
  if (body.length < length) return null;
  return { status, body: body.subarray(0, length).toString("utf8") };
}

/** Sends one request over a raw socket and resolves with the response once it has all arrived. */
function sendWire(port: number, request: WireRequest): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    const received: Buffer[] = [];
    let settled = false;
    const settle = (): void => {
      if (settled) return;
      const response = parseResponse(Buffer.concat(received));
      if (response !== null) {
        settled = true;
        socket.destroy();
        resolve(response);
      } else if (socket.destroyed) {
        settled = true;
        reject(new Error(`${request.method} ${request.path}: no response from the Nest parsers`));
      }
    };
    socket.on("data", (chunk: Buffer) => {
      received.push(chunk);
      settle();
    });
    socket.on("end", settle);
    socket.on("close", settle);
    // A socket error after the answer has arrived is the server closing an unread tail, not a failed answer.
    socket.on("error", settle);
    socket.on("connect", () => {
      socket.write(headBytes(request));
      const body = request.body;
      if (body !== undefined && request.framing === "length") socket.write(body);
      if (body !== undefined && request.framing === "chunked") {
        for (let offset = 0; offset < body.length; offset += CHUNK_BYTES) {
          const piece = body.subarray(offset, offset + CHUNK_BYTES);
          socket.write(`${piece.length.toString(16)}\r\n`);
          socket.write(piece);
          socket.write("\r\n");
        }
        socket.write("0\r\n\r\n");
      } else if (request.framing === "chunked") {
        socket.write("0\r\n\r\n");
      }
    });
  });
}

/** The Nest-side oracle: Nest's parsers, then a terminal that answers the parsed value or the refusal. */
export type NestOracle = {
  send(request: WireRequest): Promise<Outcome>;
  close(): Promise<void>;
};

type Req = { body?: unknown };
type Res = { status(code: number): Res; json(body: unknown): void };
type Next = (error?: unknown) => void;
type Middleware = (req: Req, res: Res, next: Next) => unknown;
type ErrorMiddleware = (error: unknown, req: Req, res: Res, next: Next) => unknown;
type ExpressApp = { use(...handlers: Array<Middleware | ErrorMiddleware>): void };
type ExpressFactory = (() => ExpressApp) & { json(options?: object): Middleware; urlencoded(options?: object): Middleware };

/** Starts Nest's parser registration on Express, on a loopback port. */
export async function startNestOracle(): Promise<NestOracle> {
  const express = apiRequire("express") as ExpressFactory;
  const { registerApiBodyParsers } = await importNest<{
    registerApiBodyParsers(app: { useBodyParser(type: string, options: object): void; use(...handlers: unknown[]): void }): void;
  }>("common/register-api-body-parsers.ts");
  const app = express();
  // Nest core's useBodyParser passes rawBody as the second argument; with rawBody on, the parser's verify stores the buffer.
  registerApiBodyParsers({
    useBodyParser(type, options) {
      const verify = (req: Req & { rawBody?: unknown }, _res: unknown, buffer: unknown): boolean => {
        if (Buffer.isBuffer(buffer)) req.rawBody = buffer;
        return true;
      };
      app.use((express as unknown as Record<string, (options: object) => Middleware>)[type]!({ ...options, verify }));
    },
    use(...handlers) {
      app.use(...(handlers as Array<Middleware | ErrorMiddleware>));
    },
  });
  // The terminal answers the parsed value, or the refusal's type; the HTTP status is read from the wire.
  app.use((req: Req, res: Res) => {
    res.json({ kind: "value", value: canonical(req.body) });
  });
  // Express calls an error handler only when it takes four parameters, so the next one is kept.
  app.use((error, _req, res, _next) => {
    const status = (error as { status?: number }).status ?? 500;
    const type = (error as { type?: string }).type;
    res.status(status).json({ kind: "error", type: type ?? null });
  });
  const handler = app as unknown as (req: IncomingMessage, res: ServerResponse) => void;
  const server: HttpServer = createHttpServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  return {
    async send(request) {
      const response = await sendWire(port, request);
      const body = JSON.parse(response.body) as { kind: "value"; value: Canon } | { kind: "error"; type: string | null };
      if (body.kind === "value") return body;
      return { kind: "error", status: response.status, ...(body.type === null ? {} : { type: body.type }) };
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
