// What Express writes for a Nest handler's return value, and what
// SanitisedExceptionFilter (apps/api/src/common/sanitised-exception.filter.ts)
// writes for anything thrown, byte for byte.
import { isFilterAnswered, sanitisedErrorBody } from "../admin/envelope.ts";
import { NestHttpException } from "../admin/nest-exception.ts";
import { HttpError } from "./errors.ts";
import { redactUrl, requestTarget, sanitiseLogUrl } from "./url.ts";

/** Express's res.json content type, byte for byte. */
const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

/** fresh@2's no-cache test on the request's Cache-Control. */
const NO_CACHE = /(?:^|,)\s*?no-cache\s*?(?:,|$)/;

/** Express's default `etag fn`: etag@1.8.1, weak, over the body's UTF-8 bytes. */
async function weakEtag(body: Uint8Array<ArrayBuffer>): Promise<string> {
  if (body.length === 0) return 'W/"0-2jmj7l5rSw0yVb/vlWAYkK/YBwk"';
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", body));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return `W/"${body.length.toString(16)}-${btoa(binary).slice(0, 27)}"`;
}

/** fresh@2's token list split. */
function parseTokenList(value: string): string[] {
  let end = 0;
  let start = 0;
  const list: string[] = [];
  for (let i = 0; i < value.length; i++) {
    switch (value.charCodeAt(i)) {
      case 0x20:
        if (start === end) start = end = i + 1;
        break;
      case 0x2c:
        list.push(value.substring(start, end));
        start = end = i + 1;
        break;
      default:
        end = i + 1;
    }
  }
  list.push(value.substring(start, end));
  return list;
}

/**
 * Express's req.fresh (express/lib/request.js): GET or HEAD, a 2xx status,
 * then fresh@2 with the response's ETag and no Last-Modified (res.json never
 * sets one, so If-Modified-Since alone is always stale).
 */
function isFresh(request: Request, etag: string, status: number): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (status < 200 || status >= 300) return false;
  const modifiedSince = request.headers.get("if-modified-since");
  const noneMatch = request.headers.get("if-none-match");
  if (!modifiedSince && !noneMatch) return false;
  const cacheControl = request.headers.get("cache-control");
  if (cacheControl && NO_CACHE.test(cacheControl)) return false;
  if (noneMatch) {
    if (noneMatch === "*") return true;
    return parseTokenList(noneMatch).some((match) => match === etag || match === `W/${etag}` || `W/${match}` === etag);
  }
  return false;
}

/**
 * res.status(status).json(body) on Express 5 with its default settings:
 * JSON.stringify, the content type, Content-Length, a weak ETag, and a 304
 * with neither type nor length when the request is fresh. `headers` are the
 * ones the route set before (Nest's @Header); they ride on every answer. A
 * HEAD answer is the same with the body dropped, which Hono does.
 */
export async function expressJson(
  request: Request,
  body: unknown,
  status = 200,
  headers?: Readonly<Record<string, string>>,
): Promise<Response> {
  const text = JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  const etag = await weakEtag(bytes);
  if (isFresh(request, etag, status)) {
    return new Response(null, { status: 304, headers: { ...headers, ETag: etag } });
  }
  return new Response(text, {
    status,
    headers: { ...headers, "Content-Type": JSON_CONTENT_TYPE, "Content-Length": String(bytes.length), ETag: etag },
  });
}

/**
 * What Nest sends for a null or undefined handler result: ExpressAdapter.reply
 * calls res.send() with no body (@nestjs/platform-express
 * adapters/express-adapter.js), so Express 5 sets no Content-Type and no ETag,
 * and Node writes Content-Length 0, none on a HEAD. With no ETag, fresh@2
 * finds only If-None-Match: * fresh: a 304 with no length.
 */
export function expressEmpty(request: Request, status = 200, headers?: Readonly<Record<string, string>>): Response {
  const conditional =
    (request.method === "GET" || request.method === "HEAD") &&
    status >= 200 &&
    status < 300 &&
    request.headers.get("if-none-match") === "*" &&
    !NO_CACHE.test(request.headers.get("cache-control") ?? "");
  if (conditional) return new Response(null, { status: 304, headers: { ...headers } });
  if (request.method === "HEAD") return new Response(null, { status, headers: { ...headers } });
  return new Response(null, { status, headers: { ...headers, "Content-Length": "0" } });
}

/**
 * SanitisedExceptionFilter for anything a route throws. An HttpError keeps
 * its status and message. A Nest HttpException (packages/workers-kernel
 * admin/nest-exception.ts) or a body-parser refusal gets the filter's whole
 * body (admin/envelope.ts), allowlisted code and extras included, and the
 * headers the throwing guard set. Anything else is a 500 whose own text never
 * reaches the client. One console.error line, with query values and
 * /bot<id>:<secret> path segments redacted: the
 * status, then the HttpError's logDetail, the exception's message, a
 * body-parser refusal's type only (its message can quote the body), or the
 * 500's error message.
 */
export function exceptionResponse(
  request: Request,
  error: unknown,
  timestamp: Date,
  headers?: Readonly<Record<string, string>>,
): Promise<Response> {
  const target = requestTarget(request.url);
  // The body keeps sanitiseLogUrl (Nest's bytes). The log line also redacts a
  // bot token in the path.
  const path = sanitiseLogUrl(target);
  const logged = redactUrl(target);
  if (isFilterAnswered(error)) {
    const body = sanitisedErrorBody(error, target, timestamp.toISOString());
    const status = body.statusCode as number;
    const nest = error instanceof NestHttpException ? error : null;
    const detail = nest ? nest.message : `type ${String((error as { type?: unknown }).type)}`;
    console.error(`${request.method} ${logged} → ${status}: ${detail}`);
    return expressJson(request, body, status, { ...headers, ...nest?.headers });
  }
  const status = error instanceof HttpError ? error.status : 500;
  const message = error instanceof HttpError ? error.message : "Internal server error";
  const detail = error instanceof HttpError ? error.logDetail : logSummary(error);
  console.error(`${request.method} ${logged} → ${status}${detail === undefined ? "" : `: ${detail}`}`);
  return expressJson(request, { statusCode: status, message, timestamp: timestamp.toISOString(), path }, status, headers);
}

/** A short code a driver or runtime sets (a SQLSTATE, ECONNREFUSED): safe to log. */
const LOG_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * What the 500 log line says about an error that is not an HttpError, never a
 * stored value or a connection detail. An error class this codebase writes
 * declares a value-free `logDetail` (a field name or a code); anything else,
 * such as a pg or network error whose message can carry a host or a user, logs
 * its class name and, when it has one, a short code. Stricter than Nest, whose
 * filter logs the message and stack; the response bytes are unchanged.
 */
function logSummary(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const own = (error as { logDetail?: unknown }).logDetail;
  if (typeof own === "string") return own;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && LOG_CODE.test(code) ? `${error.name} ${code}` : error.name;
}

/**
 * Nest's not-found handler (@nestjs/core router/routes-resolver.js
 * registerNotFoundHandler): NotFoundException(`Cannot ${method} ${originalUrl}`)
 * through the filter. The message keeps the query unredacted, as Nest's does.
 */
export function notFoundResponse(request: Request, timestamp: Date): Promise<Response> {
  const message = `Cannot ${request.method} ${requestTarget(request.url)}`;
  return exceptionResponse(request, new HttpError(404, message), timestamp);
}
