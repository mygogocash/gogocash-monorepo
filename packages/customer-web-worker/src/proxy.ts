// The proxied routes of the customer web Worker (#6448, Part 3).
//
// One table, `proxySpecs`, holds what each proxied `location` of
// apps/app/nginx.conf.template does to the request: the upstream host, the path
// rewrite, the request headers it removes, the body limit. proxy.test.ts parses
// the template and fails when a proxied location differs from the table, when
// one is missing, or when a directive the table does not know appears in one.
//
// Pure functions over a `Request` and an env of upstream hosts. No network: the
// caller sends the `Request` this returns through its own `fetch`, so tests
// record it. Nothing here reads a header or a path to choose the upstream.
//
// How nginx treats the request, and what is done here:
// - `proxy_pass` WITH a URI part (`/ingest/` -> `/`, `/q/` -> `/share/q/`):
//   nginx replaces the matched prefix of the NORMALISED path (decoded, dot
//   segments resolved) and escapes the rest again. Done by `upstreamTarget`.
// - `proxy_pass` WITHOUT a URI (`/__/auth/`): nginx sends the request target as
//   the client wrote it. Done: the target is used as it is.
// - `proxy_set_header Host <upstream>`: the host of the outgoing URL is the
//   upstream, and the incoming Host is dropped. A Worker's `fetch` sets Host
//   from the URL; it cannot send another one.
// - `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`: the incoming
//   value plus the client address, comma separated. nginx's `$remote_addr` is
//   the peer that connected; a Worker has no peer address of its own, and
//   Cloudflare gives the visitor's address in `CF-Connecting-IP`. That value is
//   used (only if it looks like an IP address). So, unlike nginx behind
//   Railway, the address appended is the visitor's, not the edge's.
// - `proxy_set_header X "";`: nginx sends no such header. Done by deleting it.
// - `client_max_body_size`: nginx answers 413 when the declared length is over
//   the limit (for every method, GET and HEAD included), and also while reading a body of unknown length. nginx buffers
//   the request body before it contacts the upstream (`proxy_request_buffering`
//   on), so a refused body never reaches it. The same is done here: the body is
//   read, counted and held, up to the limit (1 MiB), and refused beyond it.
//   `1m` is 1048576 bytes. The template sets the limit only on the two PostHog
//   routes; the other five get nginx's default of `1m`, so they have the same
//   limit (the parity test fails if a server-level value appears).
// - Hop-by-hop request headers (RFC 9110 section 7.6.1, and any header named
//   by `Connection`) are not forwarded. nginx drops Connection and sets its
//   own; it passes the other hop-by-hop headers on. Stricter here on purpose.
// - An upstream redirect is returned, not followed (`redirect: "manual"`):
//   nginx does not follow one either.
// - Response headers: exactly what the block's `add_header` lines give
//   (headers.ts), appended next to the upstream's own, as nginx does.

import { responseHeaders } from "./headers.ts";
import type { LocationRule } from "./routes.ts";

/** `client_max_body_size 1m`: nginx's `m` is 1024 * 1024. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Upstream hosts that come from `vars` (envsubst in the template). */
export interface ProxyEnv {
  FIREBASE_HELPER_HOST?: string;
  SHARE_API_HOST?: string;
}

export interface ProxySpec {
  /** The location as the template writes it, such as `^~ /ingest/`. */
  match: string;
  /** From `vars` (`${NAME}` in the template) or a literal host. */
  host: { env: keyof ProxyEnv } | { literal: string };
  /** The matched prefix. */
  prefix: string;
  /** The URI part of `proxy_pass`; undefined when it has none. */
  replacement?: string;
  /** `proxy_set_header <name> ""` lines, in template order. */
  removes: string[];
  maxBodyBytes: number;
  /** True when the location itself sets `client_max_body_size`. */
  maxBodyDeclared: boolean;
}

const spec = (
  s: Omit<ProxySpec, "maxBodyBytes" | "maxBodyDeclared">,
  declared = false,
): ProxySpec => ({
  ...s,
  maxBodyBytes: MAX_BODY_BYTES,
  maxBodyDeclared: declared,
});
const share = (prefix: string, replacement: string): ProxySpec =>
  spec({
    match: `^~ ${prefix}`,
    host: { env: "SHARE_API_HOST" },
    prefix,
    replacement,
    removes: ["Cookie", "CF-Connecting-IP"],
  });
const posthog = (
  prefix: string,
  host: string,
  replacement: string,
): ProxySpec =>
  spec(
    {
      match: `^~ ${prefix}`,
      host: { literal: host },
      prefix,
      replacement,
      removes: ["Cookie", "Referer"],
    },
    true,
  );

export const proxySpecs: ProxySpec[] = [
  spec({
    match: "^~ /__/auth/",
    host: { env: "FIREBASE_HELPER_HOST" },
    prefix: "/__/auth/",
    removes: [],
  }),
  posthog("/ingest/static/", "us-assets.i.posthog.com", "/static/"),
  posthog("/ingest/", "us.i.posthog.com", "/"),
  share("/q/", "/share/q/"),
  share("/s/", "/share/s/"),
  share("/i/", "/share/i/"),
  share("/share/og/", "/share/og/"),
];

const PROXY_SPEC_BY_MATCH = new Map<string, ProxySpec>(
  proxySpecs.map((p) => [p.match, p]),
);

const pins = (host: string, limit?: string): string[] => [
  ...(limit ? [`limit_req ${limit}`] : []),
  "proxy_ssl_server_name on",
  `proxy_ssl_name ${host}`,
];
const LIMIT = "zone=posthog_ingest burst=40 nodelay";

/**
 * What the Worker does not reproduce, with the exact template text that is
 * pinned: a change fails proxy.test.ts until someone reads this again.
 */
export const notModelled: Array<{
  what: string;
  pinned: string[];
  why: string;
}> = [
  {
    what: "location ^~ /__/auth/",
    pinned: pins("${FIREBASE_HELPER_HOST}"),
    why: "SNI and the certificate name are what a Worker's fetch does for the URL's host; they cannot be set apart from it.",
  },
  {
    what: "location ^~ /ingest/static/",
    pinned: pins("us-assets.i.posthog.com", LIMIT),
    why: "The rate limit (10 a second per address, burst 40) has no Worker equivalent in this package; it is a Cloudflare product choice for W.2.",
  },
  {
    what: "location ^~ /ingest/",
    pinned: pins("us.i.posthog.com", LIMIT),
    why: "The rate limit (10 a second per address, burst 40) has no Worker equivalent in this package; it is a Cloudflare product choice for W.2.",
  },
  ...(["/q/", "/s/", "/i/", "/share/og/"] as const).map((p) => ({
    what: `location ^~ ${p}`,
    pinned: pins("${SHARE_API_HOST}"),
    why: "SNI and the certificate name are what a Worker's fetch does for the URL's host; they cannot be set apart from it.",
  })),
  {
    what: "proxy_redirect default",
    pinned: [],
    why: "nginx rewrites an upstream Location that starts with the proxy_pass URL into the location's own prefix. A Worker passes Location through unchanged.",
  },
];

/**
 * nginx defaults the Worker's behaviour is compared with, from nginx's
 * documentation and not run. The template sets none of them; the parity test
 * fails if one appears. (`client_max_body_size 1m` is the default too, but two
 * locations set it, so the test checks the levels above them instead.) Where the Worker differs it is said in the doc.
 */
export const relyOnNginxDefaults: string[] = [
  "proxy_connect_timeout 60s",
  "proxy_send_timeout 60s",
  "proxy_read_timeout 60s",
  "proxy_buffering on",
  "proxy_request_buffering on",
  "proxy_http_version 1.0",
  "proxy_redirect default",
  "proxy_hide_header (Date, Server, X-Pad, X-Accel-*)",
  "proxy_pass_header",
  "proxy_next_upstream error timeout",
  "limit_req_status 503",
];

const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

function dropHopByHop(headers: Headers): void {
  const named = (headers.get("connection") ?? "")
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  for (const h of [...HOP_BY_HOP, ...named]) headers.delete(h);
}

// A DNS name only: no scheme, port, path, userinfo, space or control byte.
const HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
const IP_TEXT = /^[0-9a-f:.]{2,45}$/i;
// What nginx leaves as it is when it escapes a decoded path again (nginx's
// NGX_ESCAPE_URI set, taken from memory of its source and not run): the rest is
// written as %XX in upper case. Escaping more than nginx never changes what a
// server decodes; it only keeps a decoded `?`, `#` or `%` from changing meaning.
const SAFE = /[A-Za-z0-9\-._~!$&'()*+,;=:@/]/;
const TEXT_ENCODER = new TextEncoder();

export function escapePath(decoded: string): string {
  const hex = (b: number) =>
    `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  let out = "";
  for (const c of decoded) {
    const code = c.codePointAt(0)!;
    if (SAFE.test(c)) out += c;
    else if (code <= 0xff) out += hex(code);
    else for (const b of TEXT_ENCODER.encode(c)) out += hex(b);
  }
  return out;
}

/** A plain answer from the Worker, with the headers nginx adds to this location's error pages (`always` ones only). */
export function errorResponse(
  rule: LocationRule,
  status: number,
  text: string,
): Response {
  const headers = new Headers({ "content-type": "text/plain; charset=utf-8" });
  for (const [n, v] of responseHeaders(rule, status)) headers.append(n, v);
  return new Response(`${text}\n`, { status, headers });
}

/** The body held in memory, a refusal, or undefined for no body. Stops reading at the first chunk that passes the limit. */
async function boundedBody(
  request: Request,
  limit: number,
  rule: LocationRule,
): Promise<Uint8Array<ArrayBuffer> | Response | undefined> {
  // nginx checks the declared length of every method, a GET included.
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    if (!/^\d+$/.test(declared)) return errorResponse(rule, 400, "Bad Request");
    if (Number(declared) > limit)
      return errorResponse(rule, 413, "Request Entity Too Large");
  }
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return errorResponse(rule, 413, "Request Entity Too Large");
    }
    chunks.push(value);
  }
  if (total === 0) return undefined;
  const body = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.byteLength;
  }
  return body;
}

/**
 * The outgoing request for a proxied location, or the refusal to send instead.
 * `rule` is the matched location (a `proxy` rule from routes.ts), `path` the
 * normalised path and `rawTarget` the request target as the Worker saw it,
 * path and query. 400 for a bad Content-Length, 413 over the body limit, 502
 * when the env holds no usable upstream host.
 */
export async function proxyRequest(
  request: Request,
  rule: LocationRule,
  target: { path: string; rawTarget: string },
  env: ProxyEnv,
): Promise<Request | Response> {
  const s = PROXY_SPEC_BY_MATCH.get(rule.match);
  if (!s) return errorResponse(rule, 502, "Bad Gateway");
  const host =
    "literal" in s.host
      ? s.host.literal
      : Object.hasOwn(env, s.host.env)
        ? env[s.host.env]
        : undefined;
  if (typeof host !== "string" || !HOSTNAME.test(host))
    return errorResponse(rule, 502, "Bad Gateway");

  // nginx drops an empty query (`/q/x?`) when it rewrites the path.
  const rawQuery = target.rawTarget.includes("?")
    ? target.rawTarget.slice(target.rawTarget.indexOf("?"))
    : "";
  const query = rawQuery === "?" ? "" : rawQuery;
  let pathAndQuery: string;
  if (s.replacement === undefined) {
    pathAndQuery = target.rawTarget;
  } else {
    if (!target.path.startsWith(s.prefix))
      return errorResponse(rule, 400, "Bad Request");
    pathAndQuery = `${s.replacement}${escapePath(target.path.slice(s.prefix.length))}${query}`;
  }
  if (!pathAndQuery.startsWith("/"))
    return errorResponse(rule, 400, "Bad Request");
  let url: URL;
  try {
    url = new URL(`https://${host}${pathAndQuery}`);
  } catch {
    return errorResponse(rule, 400, "Bad Request");
  }
  // No path or query may move the request to another host.
  if (
    url.protocol !== "https:" ||
    url.host !== host.toLowerCase() ||
    url.username ||
    url.password
  )
    return errorResponse(rule, 400, "Bad Request");

  const body = await boundedBody(request, s.maxBodyBytes, rule);
  if (body instanceof Response) return body;

  const headers = new Headers(request.headers);
  const client = headers.get("cf-connecting-ip");
  dropHopByHop(headers);
  headers.delete("host");
  headers.delete("content-length");
  headers.delete("expect");
  for (const name of s.removes) headers.delete(name);
  if (client !== null && IP_TEXT.test(client)) {
    const before = headers.get("x-forwarded-for");
    headers.set("x-forwarded-for", before ? `${before}, ${client}` : client);
  }
  return new Request(url, {
    method: request.method,
    headers,
    body,
    redirect: "manual",
  });
}

const NO_BODY = new Set([101, 204, 205, 304]);

/** The upstream response with the block's own response headers added. Not followed, not rewritten. */
export function proxyResponse(
  upstream: Response,
  rule: LocationRule,
): Response {
  const headers = new Headers();
  for (const [n, v] of upstream.headers) headers.append(n, v);
  dropHopByHop(headers);
  const added = responseHeaders(rule, upstream.status);
  if (
    added.some(
      ([n, v]) =>
        n.toLowerCase() === "cache-control" &&
        v.toLowerCase().includes("no-store"),
    )
  ) {
    headers.delete("cache-control");
  }
  for (const [n, v] of added) headers.append(n, v);
  return new Response(NO_BODY.has(upstream.status) ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}
