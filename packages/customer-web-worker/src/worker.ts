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
  proxyRequest,
  proxyResponse,
  type ProxyEnv,
} from "./proxy.ts";
import { responseHeaders } from "./headers.ts";
import {
  redirectFor,
  resolveNormalizedLocation,
  resolveRequest,
  type LocationRule,
  type Resolved,
} from "./routes.ts";

/** Bindings the Worker reads: two host names (`vars`) and the assets binding. No secret. */
export interface Env extends ProxyEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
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
export function rawTargetOf(url: string): string | undefined {
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^#]*)/i.exec(url);
  if (!m || /[^\x00-\x7f]/.test(m[1]!)) return undefined;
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
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

export async function handle(
  request: Request,
  env: Env,
  send: Fetch = (r) => fetch(r),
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
  let host: string;
  try {
    host = new URL(request.url).host;
  } catch {
    return badRequest();
  }
  const redirect = redirectFor(host, rawTarget);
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
  try {
    return withRuleHeaders(await env.ASSETS.fetch(request), rule, path);
  } catch {
    return errorResponse(rule, 502, "Bad Gateway");
  }
}

export default {
  fetch: (request: Request, env: Env): Promise<Response> =>
    handle(request, env),
};
