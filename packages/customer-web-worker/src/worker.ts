// The request handler of the customer web Worker (#6448, Part 3).
//
// The order of decisions follows nginx, which parses the request line before it
// picks a server or a location:
//   1. read the request target; refuse it (400) when nginx would, or when it
//      could not be written into a header safely;
//   2. the beta host redirect (a server-level `return`), then the location
//      redirects (the three legacy URLs, the missing slash of a proxy prefix);
//   3. the location: proxy, 404 status, or static file through `env.ASSETS`.
// Every request goes through resolveRequest before redirectFor, because only
// resolveRequest says "400"; redirectFor answers "no redirect" for a target it
// refuses and would let the request fall through to content.
//
// What a Worker can see of the request line is what the URL parser leaves:
// `request.url` is already a parsed and serialised URL (WHATWG). Distinguishable
// from nginx's view, and handled: a bad `%` escape, `%00`, a doubled slash,
// `%2F`, `%2e` dot segments (nginx resolves those too), the query as sent.
// NOT distinguishable, so the Worker differs from nginx and the tests pin it:
//   - a backslash arrives as `/` (nginx keeps it as a byte of the path);
//   - a `..` above the root is clamped (nginx answers 400);
//   - a space becomes `%20`, a tab, CR or LF is dropped (nginx answers 400 or
//     reads another request line);
//   - non-ASCII bytes arrive percent-encoded (nginx passes them raw);
//   - the host's case and a default port are normalised away (a fragment is
//     dropped by rawTargetOf).
// Whether workerd's URL class matches the WHATWG rules in each of these was not
// run here; the tests run on Node's.

import {
  errorResponse,
  escapePath,
  proxyRequest,
  proxyResponse,
  type ProxyEnv,
} from "./proxy.ts";
import {
  cacheKeyForRequest,
  defaultEdgeCache,
  isCacheableEdgeResponse,
  isEligibleCacheRequest,
  type CacheLike,
  type ExecutionContextLike,
} from "./cache.ts";
import { conditionalResponse } from "./conditional.ts";
import {
  contentTypeForRule,
  isSafeStatus,
  responseHeaders,
} from "./headers.ts";
import {
  MD_INTERNAL_RULE,
  markdownVariantPath,
  redirectFor,
  resolveNormalizedLocation,
  resolveRequest,
  type LocationRule,
  type Resolved,
} from "./routes.ts";

/** Bindings the Worker reads: two host names (`vars`), optional deploy commit tag, and the assets binding. No secret. */
export interface Env extends ProxyEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  WORKER_COMMIT?: string;
}

const WORKER_COMMIT_HEADER = "x-gogocash-worker-commit";
const WORKER_COMMIT_RE = /^[0-9a-fA-F._-]{7,64}$/;

function withWorkerCommitHeader(
  response: Response,
  workerCommit: string | undefined,
): Response {
  if (
    typeof workerCommit !== "string" ||
    !WORKER_COMMIT_RE.test(workerCommit)
  ) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set(WORKER_COMMIT_HEADER, workerCommit);
  const nullBodyStatus =
    response.status === 204 ||
    response.status === 205 ||
    response.status === 304;
  return new Response(nullBodyStatus ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** The `fetch` the upstream calls go through. Injected, so tests record the request. */
export type Fetch = (request: Request) => Promise<Response>;

/**
 * The request target (path and query, no fragment) of a serialised URL, or
 * undefined when it is not one or holds a character above U+007F. A real
 * `request.url` is percent-encoded and holds none; a character above U+00FF
 * would make a `Location` header write throw, and one in U+0080 to U+00FF would
 * put a non-ASCII byte in a header, so both are refused before anything is built.
 */
const RAW_TARGET_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^#]*)/i;
// eslint-disable-next-line no-control-regex -- the range is all of ASCII: this refuses any non-ASCII character
const NON_ASCII_RE = /[^\x00-\x7f]/;
const HTML_CONTENT_TYPE_RE = /^\s*(text\/html|application\/xhtml\+xml)\b/;

export function rawTargetOf(url: string): string | undefined {
  const m = RAW_TARGET_RE.exec(url);
  if (!m || NON_ASCII_RE.test(m[1]!)) return undefined;
  const rest = m[1]!;
  return rest === "" ? "/" : rest.startsWith("?") ? `/${rest}` : rest;
}

const badRequest = (): Response =>
  new Response("Bad Request\n", {
    status: 400,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

/** The location whose headers a redirect carries: the one that produced it, none for the host alias. */
function redirectRule(
  resolved: Resolved,
  location: string,
): LocationRule | undefined {
  if (resolved.outcome === "redirect" && resolved.location === location)
    return resolveNormalizedLocation(location.split("?")[0]!);
  if (
    resolved.outcome === "rule" &&
    resolved.rule.kind === "redirect" &&
    resolved.rule.returns?.target === location
  )
    return resolved.rule;
  return undefined;
}

function withRuleHeaders(
  res: Response,
  rule: LocationRule,
  uri: string,
): Response {
  const headers = new Headers(res.headers);
  const added = responseHeaders(rule, res.status, { uri });
  // A static file's own value is replaced: nginx has no upstream header there.
  for (const [n] of added) headers.delete(n);
  for (const [n, v] of added) headers.append(n, v);
  if (
    isSafeStatus(res.status) &&
    res.status !== 204 &&
    res.status !== 304 &&
    (res.status < 300 || res.status >= 400)
  ) {
    const contentType = contentTypeForRule(
      rule,
      uri,
      headers.get("content-type"),
    );
    if (contentType !== undefined) headers.set("content-type", contentType);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

/**
 * True when the assets binding did not find the file. Under
 * `not_found_handling: "single-page-application"` the binding answers a missing
 * path with the app shell and status 200, so a 404 status alone is not enough.
 * No `=404` location of the template serves an HTML file (none holds a page; the
 * markdown, JSON, JS, CSS, font and image files are not HTML), so `text/html`
 * from one of them is the fallback shell and counts as missing.
 * ASSUMPTION, not verified on a real Worker: that the binding's fallback is
 * `text/html` (it is the shell, `index.html`), and that it sends a content type
 * on a real file. W.2 must check both before any traffic (doc, "Not verified").
 */
function assetMissing(res: Response): boolean {
  if (res.status === 404) return true;
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  return HTML_CONTENT_TYPE_RE.test(type);
}

const notFoundBody = (rule: LocationRule): Response =>
  errorResponse(rule, 404, "Not Found");

/** The request the assets binding gets: the normalised path and the raw query, same method and headers. */
function assetRequest(
  request: Request,
  path: string,
  rawTarget: string,
  origin: string,
): Request {
  const q = rawTarget.indexOf("?");
  const query = q < 0 || q === rawTarget.length - 1 ? "" : rawTarget.slice(q);
  return new Request(`${origin}${escapePath(path)}${query}`, {
    method: request.method,
    headers: request.headers,
  });
}

export interface HandleOptions {
  cache?: CacheLike | null;
  ctx?: ExecutionContextLike;
}

export async function handle(
  request: Request,
  env: Env,
  send: Fetch = (r) => fetch(r),
  options: HandleOptions = {},
): Promise<Response> {
  const known: { rule?: LocationRule } = {};
  let response: Response;
  try {
    response = await handleRequest(request, env, send, known, options);
  } catch {
    // No stack, no upstream name, no cause: the log of the platform has them.
    try {
      if (known.rule) {
        response = errorResponse(known.rule, 500, "Internal Server Error");
        return withWorkerCommitHeader(response, env.WORKER_COMMIT);
      }
    } catch {
      // fall through to the bare answer
    }
    response = new Response("Internal Server Error\n", {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return withWorkerCommitHeader(response, env.WORKER_COMMIT);
}

async function handleRequest(
  request: Request,
  env: Env,
  send: Fetch,
  known: { rule?: LocationRule },
  options: HandleOptions,
): Promise<Response> {
  const rawTarget = rawTargetOf(request.url);
  if (rawTarget === undefined) return badRequest();
  const q = rawTarget.indexOf("?");
  const rawPath = q < 0 ? rawTarget : rawTarget.slice(0, q);
  const rawQuery = q < 0 ? "" : rawTarget.slice(q + 1);

  // 1. nginx's 400, for every host.
  const resolved = resolveRequest(rawPath, rawQuery);
  if (resolved.outcome === "bad-request") return badRequest();

  // 2. Redirects: the beta host first, then the location's own.
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return badRequest();
  }
  const redirect = redirectFor(parsedUrl.host, rawTarget);
  if (redirect) {
    const res = new Response(null, {
      status: redirect.status,
      headers: { location: redirect.location },
    });
    const rule = redirectRule(resolved, redirect.location);
    return rule ? withRuleHeaders(res, rule, rawPath) : res;
  }
  if (resolved.outcome !== "rule") return badRequest();
  const { rule, path } = resolved;
  known.rule = rule;

  // 3. The location.
  if (rule.kind === "proxy") {
    const out = await proxyRequest(request, rule, { path, rawTarget }, env);
    if (out instanceof Response) return out;
    let upstream: Response;
    try {
      upstream = await send(out);
    } catch {
      return errorResponse(rule, 502, "Bad Gateway");
    }
    return proxyResponse(upstream, rule);
  }
  if (rule.kind === "status" && rule.returns)
    return errorResponse(rule, rule.returns.status, "Not Found");
  if (rule.kind === "page") {
    const mdPath = markdownVariantPath(request.headers.get("accept"), path);
    if (mdPath !== undefined) {
      let mdAsset: Response;
      try {
        mdAsset = await env.ASSETS.fetch(
          assetRequest(request, mdPath, mdPath, parsedUrl.origin),
        );
      } catch {
        return errorResponse(rule, 502, "Bad Gateway");
      }
      if (!assetMissing(mdAsset)) {
        const decoratedMd = withRuleHeaders(mdAsset, MD_INTERNAL_RULE, mdPath);
        return conditionalResponse(request, decoratedMd);
      }
    }
  }
  const cache =
    options.cache !== undefined ? options.cache : defaultEdgeCache();
  const canCache = cache !== null && isEligibleCacheRequest(request, rule);
  const cacheKey = canCache
    ? cacheKeyForRequest(request, path, rawTarget, parsedUrl.origin)
    : undefined;
  if (cache && cacheKey) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return conditionalResponse(request, hit);
    } catch {
      // Cache lookup errors fail open to ASSETS.
    }
  }
  let asset: Response;
  try {
    asset = await env.ASSETS.fetch(
      assetRequest(request, path, rawTarget, parsedUrl.origin),
    );
  } catch {
    return errorResponse(rule, 502, "Bad Gateway");
  }
  // `try_files ... =404`: a missing file is a 404 with only the `always` headers,
  // never the shell. Only the page rule falls back to `/index.html`.
  if (
    rule.kind !== "page" &&
    rule.tryFiles?.endsWith("=404") &&
    assetMissing(asset)
  )
    return notFoundBody(rule);
  const decorated = withRuleHeaders(asset, rule, path);
  if (cache && cacheKey && isCacheableEdgeResponse(request, rule, decorated)) {
    const putPromise = cache.put(cacheKey, decorated.clone()).catch(() => {});
    if (options.ctx) {
      options.ctx.waitUntil(putPromise);
    } else {
      void putPromise;
    }
  }
  return conditionalResponse(request, decorated);
}

export default {
  fetch: (
    request: Request,
    env: Env,
    ctx?: ExecutionContextLike,
  ): Promise<Response> => handle(request, env, undefined, { ctx }),
};
