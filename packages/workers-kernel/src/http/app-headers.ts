// The headers apps/api/src/main.ts adds to every response, whatever the
// route: helmet 8 with the API's CSP (main.ts helmet call,
// common/api-csp.ts), then enableCors (main.ts enableCors call,
// common/cors-origins.ts, cors 2.8.6). Express's X-Powered-By is removed by
// helmet, so it never appears. There is no X-GoGoCash-Deployment-Revision:
// main.ts sets it only on a Railway deploy (offer/deployment-proof.ts), never
// in production, and this Worker is not that deploy.
//
// test/http.spec.ts runs helmet and cors themselves as the oracle, and checks
// the origin list and the CSP paths against the API source.

/** api-csp.ts: the only paths whose script-src allows inline scripts. */
const API_DOCS_PATH_PREFIX = "/doc_68bf99fed9667685c1637607";
const TELEGRAM_AUTH_HTML_PREFIX = "/telegram-auth/";

/** apiCspAllowsInlineScripts, against Express's req.path (the raw path). */
function cspAllowsInlineScripts(path: string): boolean {
  return (
    path === API_DOCS_PATH_PREFIX ||
    path.startsWith(`${API_DOCS_PATH_PREFIX}-`) ||
    path.startsWith(`${API_DOCS_PATH_PREFIX}/`) ||
    path.startsWith(TELEGRAM_AUTH_HTML_PREFIX)
  );
}

/** helmet's Content-Security-Policy for apiHelmetCspDirectives(path), with helmet's defaults merged in. */
function contentSecurityPolicy(path: string): string {
  const scriptSrc = cspAllowsInlineScripts(path) ? "'self' 'unsafe-inline'" : "'self'";
  return (
    "default-src 'self';base-uri 'self';font-src 'self' https: data:;form-action 'self';" +
    "frame-ancestors 'self';img-src 'self' data: https:;object-src 'none';" +
    `script-src ${scriptSrc};script-src-attr 'none';style-src 'self' 'unsafe-inline' https:;` +
    "upgrade-insecure-requests;connect-src 'self'"
  );
}

/** helmet 8's other default headers, in the order it sets them. */
const HELMET_HEADERS: readonly (readonly [string, string])[] = [
  ["Cross-Origin-Opener-Policy", "same-origin"],
  ["Cross-Origin-Resource-Policy", "same-origin"],
  ["Origin-Agent-Cluster", "?1"],
  ["Referrer-Policy", "no-referrer"],
  ["Strict-Transport-Security", "max-age=31536000; includeSubDomains"],
  ["X-Content-Type-Options", "nosniff"],
  ["X-DNS-Prefetch-Control", "off"],
  ["X-Download-Options", "noopen"],
  ["X-Frame-Options", "SAMEORIGIN"],
  ["X-Permitted-Cross-Domain-Policies", "none"],
  ["X-XSS-Protection", "0"],
];

/** main.ts CORS_ALLOWLIST, API_PREVIEW_CORS_ORIGINS included, in its order. */
const CORS_ALLOWLIST: readonly string[] = [
  "https://app.staging.gogocash.co",
  "https://admin.staging.gogocash.co",
  "https://app-staging.gogocash.co",
  "https://admin-staging.gogocash.co",
  "https://staging.gogocash.co",
  "https://gogocash-staging-637d5.web.app",
  "https://gogocash-web--gogocash-app-staging.us-central1.hosted.app",
  "https://app-ai-test.gogocash.co",
  "https://admin-ai-test.gogocash.co",
  "https://gogocash-admin-ai-test.web.app",
  "https://gogocash-web-ai-test--gogocash-app-staging.us-central1.hosted.app",
  "https://preview.gogocash.co",
  "https://admin-preview.gogocash.co",
  "http://localhost:3000",
  "http://localhost:3001",
  "http://localhost:3002",
  "http://localhost:8081",
  "http://localhost:19006",
  "https://app.gogocash.co",
  "https://admin.gogocash.co",
  "https://gogocash.co",
  "https://www.gogocash.co",
];

/** cors-origins.ts API_CORS_ALLOWED_HEADERS, joined as cors joins them. */
const CORS_ALLOWED_HEADERS =
  "Authorization,Content-Type,Idempotency-Key,X-PostHog-Distinct-Id,X-PostHog-Anonymous-Id,X-App-Locale,X-PDPA-Consent-ID,X-GoGoCash-Client";

/** main.ts enableCors methods. */
const CORS_METHODS = "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS";

/**
 * buildCorsAllowSet(CORS_ALLOWLIST, CORS_EXTRA_ORIGINS): the exact-match
 * allow-set, plus the comma-separated extra origins Nest reads from its env.
 */
export function corsAllowSet(extraOrigins: string | undefined): ReadonlySet<string> {
  const extra = (extraOrigins ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  return new Set([...CORS_ALLOWLIST, ...extra]);
}

/**
 * The CORS headers cors writes for this request, or null when it writes
 * none: isCorsOriginAllowed lets a missing (or empty) Origin through and
 * wants any other to match exactly; a refused origin gets nothing at all,
 * not even Vary.
 */
function corsHeaders(request: Request, allow: ReadonlySet<string>): [string, string][] | null {
  const origin = request.headers.get("origin");
  if (origin && !allow.has(origin)) return null;
  const headers: [string, string][] = [];
  if (origin) headers.push(["Access-Control-Allow-Origin", origin]);
  headers.push(["Vary", "Origin"], ["Access-Control-Allow-Credentials", "true"]);
  return headers;
}

function helmetHeaders(pathname: string): Headers {
  const headers = new Headers({ "Content-Security-Policy": contentSecurityPolicy(pathname) });
  for (const [name, value] of HELMET_HEADERS) headers.set(name, value);
  return headers;
}

/**
 * cors's preflight: every OPTIONS request whose origin passes is answered
 * here with 204, Content-Length 0 and no body, before any route. A refused
 * origin answers null, and Express routes the OPTIONS request on (no route
 * takes OPTIONS, so Nest's 404).
 */
export function preflightResponse(request: Request, pathname: string, allow: ReadonlySet<string>): Response | null {
  const cors = corsHeaders(request, allow);
  if (cors === null) return null;
  const headers = helmetHeaders(pathname);
  for (const [name, value] of cors) headers.set(name, value);
  headers.set("Access-Control-Allow-Methods", CORS_METHODS);
  headers.set("Access-Control-Allow-Headers", CORS_ALLOWED_HEADERS);
  headers.set("Content-Length", "0");
  return new Response(null, { status: 204, headers });
}

/**
 * The response with helmet's and cors's headers set first, as the middleware
 * sets them before any route. `cors` false leaves cors's out: a refusal raised
 * before Nest's cors middleware ran (body-parser's) never got them.
 */
export function withAppHeaders(
  response: Response,
  request: Request,
  pathname: string,
  allow: ReadonlySet<string>,
  cors = true,
): Response {
  const headers = helmetHeaders(pathname);
  if (cors) for (const [name, value] of corsHeaders(request, allow) ?? []) headers.set(name, value);
  for (const [name, value] of response.headers) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
