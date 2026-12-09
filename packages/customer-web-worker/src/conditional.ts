// Conditional requests for static files (#6451, W.4).
//
// The assets binding already answers `If-None-Match` with a 304 when it is the
// one that sees the request. This module is the second line: when the binding
// returns the whole file (status 200) for a request that carried a validator
// the file still satisfies, the Worker turns the answer into a 304 with no body.
// It saves the transfer, never the lookup, and it never changes a 200 whose
// validator does not match.
//
// Rules (RFC 9110 section 13):
// - only GET and HEAD, only on a 200 answer;
// - `If-None-Match` is compared with the weak comparison (`W/"x"` equals `"x"`),
//   `*` matches any file that has a validator, and when it is present
//   `If-Modified-Since` is ignored;
// - `If-Modified-Since` counts only with a `Last-Modified` on the response and
//   a date that parses; a 304 follows when the file is not newer;
// - a 304 keeps `ETag`, `Last-Modified`, `Cache-Control`, `Expires`, `Vary`,
//   `Content-Location` and `Date`, and every header of the security set the
//   rule adds; it drops the representation headers that describe a body it does
//   not carry (`Content-Length`, `Content-Type`, `Content-Encoding`,
//   `Content-Range`, `Accept-Ranges`).
// Pure functions: no network, no Workers API beyond `Request` and `Response`.

const BODY_HEADERS = [
  "content-length",
  "content-type",
  "content-encoding",
  "content-range",
  "accept-ranges",
  "transfer-encoding",
];

/** Entity tags of an `If-None-Match` value, in order. `*` is returned as `*`. Linear: one pass, no backtracking. */
export function parseEntityTags(value: string): string[] {
  const tags: string[] = [];
  let i = 0;
  const n = value.length;
  while (i < n) {
    const ch = value[i]!;
    if (ch === "," || ch === " " || ch === "\t") {
      i++;
      continue;
    }
    if (ch === "*") {
      tags.push("*");
      i++;
      continue;
    }
    const start = i;
    if (value.startsWith("W/", i)) i += 2;
    if (value[i] !== '"') {
      // Not an entity tag: skip to the next comma and ignore it.
      const comma = value.indexOf(",", i);
      if (comma < 0) break;
      i = comma + 1;
      continue;
    }
    const end = value.indexOf('"', i + 1);
    if (end < 0) break;
    tags.push(value.slice(start, end + 1));
    i = end + 1;
  }
  return tags;
}

const opaqueOf = (tag: string): string =>
  tag.startsWith("W/") ? tag.slice(2) : tag;

/** Weak comparison of two entity tags: equal when their opaque parts are equal. */
export const weakMatch = (a: string, b: string): boolean =>
  opaqueOf(a) === opaqueOf(b);

/** True when the request's validators say the client already holds this response. */
export function notModified(request: Request, response: Response): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (response.status !== 200) return false;
  const etag = response.headers.get("etag");
  const inm = request.headers.get("if-none-match");
  if (inm !== null) {
    if (etag === null) return false;
    return parseEntityTags(inm).some((t) => t === "*" || weakMatch(t, etag));
  }
  const ims = request.headers.get("if-modified-since");
  const lastModified = response.headers.get("last-modified");
  if (ims === null || lastModified === null) return false;
  const since = Date.parse(ims);
  const modified = Date.parse(lastModified);
  if (Number.isNaN(since) || Number.isNaN(modified)) return false;
  return modified <= since;
}

/** The 304 for a response the client already holds, or the response itself. */
export function conditionalResponse(
  request: Request,
  response: Response,
): Response {
  if (!notModified(request, response)) return response;
  const headers = new Headers(response.headers);
  for (const name of BODY_HEADERS) headers.delete(name);
  return new Response(null, { status: 304, headers });
}
