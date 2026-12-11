import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import {
  LEGACY_PRODUCTION_ORIGINS,
  PRODUCTION_ORIGINS,
} from "@gogocash/contracts";
import { ADMIN_HEALTH_PATH, verifyAccessGate } from "@/lib/cloudflareAccess";
import { buildAccessSsoRedirectPath } from "@/lib/cloudflareAccessSso";
import { can, isRole, permissionForRoute } from "@/lib/rbac";
import { resolveNextAuthSecret } from "@/lib/nextAuthSecret";
import {
  DEFAULT_POST_LOGIN_PATH,
  safeAppPathFromCallback,
} from "@/lib/safeCallbackUrl";

const PUBLIC_PREFIXES = [
  "/signin",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/accept-invite",
  "/request-access",
  "/error-404",
  "/api/auth",
  // The BFF calls behind the three pages above. The page being public is not
  // enough — middleware runs before the route handler, so without these the
  // form renders and its POST is answered with a 401 by the edge, which is
  // indistinguishable from a broken backend. Kept in sync with
  // PUBLIC_BACKEND_PATHS (`lib/backendProxy`) by a test; that module applies
  // the exact-match check, this list only has to get the request past the edge.
  "/api/backend/admin/forgot-password",
  "/api/backend/admin/reset-password",
  "/api/backend/admin/accept-invite",
  "/_next",
  "/images",
] as const;

export function isPublicPath(pathname: string): boolean {
  if (
    pathname === "/favicon.ico" ||
    pathname === "/site.webmanifest" ||
    pathname === "/robots.txt" ||
    pathname === ADMIN_HEALTH_PATH ||
    // Cross-environment build-reuse manifest (#646). Written into public/ by
    // scripts/write-env-manifest.mjs and read by scripts/railway-acceptance.sh
    // from CI, which has no admin session — behind auth it 307s to /signin and
    // the release guard can never see it. Contents are non-secret: the API host
    // is already inlined in the public JS bundle.
    pathname === "/env-manifest.json"
  ) {
    return true;
  }
  for (const prefix of PUBLIC_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  // Top-level public/ files only (icons); everything else static is under
  // /images. Matching the extension anywhere let /withdraw/x.png skip the
  // edge sign-in and RBAC checks.
  if (
    /^\/[^/]+\.(ico|png|jpg|jpeg|gif|webp|svg|woff2?|ttf|eot)$/i.test(pathname)
  ) {
    return true;
  }
  return false;
}

function normaliseHostname(value: string | null): string | undefined {
  const candidate = value?.split(",")[0]?.trim();
  if (!candidate) {
    return undefined;
  }

  try {
    const parsed = new URL(`https://${candidate}`);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      return undefined;
    }
    return parsed.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return undefined;
  }
}

function requestHostnames(req: NextRequest): Set<string> {
  const hostnames = new Set<string>();
  for (const candidate of [
    req.headers.get("x-forwarded-host"),
    req.headers.get("host"),
    req.nextUrl.hostname,
  ]) {
    const hostname = normaliseHostname(candidate);
    if (hostname) {
      hostnames.add(hostname);
    }
  }
  return hostnames;
}

function doesTokenMatchAccessEmail(
  token: { email?: unknown } | null,
  accessEmail: string,
): boolean {
  const tokenEmail =
    typeof token?.email === "string" ? token.email.trim().toLowerCase() : null;
  return Boolean(tokenEmail && tokenEmail === accessEmail);
}

export async function proxy(req: NextRequest) {
  // Before anything else: the Railway origin is reachable without Cloudflare
  // Access, so every response but the deploy health check requires a verified
  // Access token. See `lib/cloudflareAccess`.
  const gate =
    req.nextUrl.pathname === ADMIN_HEALTH_PATH
      ? ({ denial: null, mode: "off" } as const)
      : await verifyAccessGate(req);
  if (gate.denial) return gate.denial;
  const isHumanAccess = gate.mode === "enforce" && gate.isHuman;
  const accessEmail = isHumanAccess ? gate.email : null;

  const legacyAdminHostname = new URL(LEGACY_PRODUCTION_ORIGINS.admin).hostname;
  if (requestHostnames(req).has(legacyAdminHostname)) {
    const canonicalUrl = req.nextUrl.clone();
    const canonicalOrigin = new URL(PRODUCTION_ORIGINS.admin);
    canonicalUrl.protocol = canonicalOrigin.protocol;
    canonicalUrl.hostname = canonicalOrigin.hostname;
    canonicalUrl.port = "";
    return NextResponse.redirect(canonicalUrl, 308);
  }

  const { pathname } = req.nextUrl;

  // Source maps are never published on admin hosts. On Cloudflare Workers
  // (OpenNext), missing /_next/static/chunks/*.js.map assets fall through the
  // static ASSETS binding to Next.js and would otherwise render an HTML 404
  // page containing /_next/static/chunks/ markers, which
  // scripts/probe-public-sourcemaps.mjs flags as an SPA shell fallback.
  if (pathname.toLowerCase().endsWith(".map")) {
    return new NextResponse("Not Found\n", {
      status: 404,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  // An unset secret used to force `token` to null, so every protected route
  // redirected to /signin even though the session cookie was valid.
  const secret = resolveNextAuthSecret();

  // Operators entering through human Cloudflare Access (Google Workspace or
  // Passkey) skip the email/password /signin screen automatically unless an SSO
  // error or explicit break-glass `?password=1` flag is present. Always route
  // through `/api/auth/access-sso` even if a NextAuth cookie is still present,
  // because a revoked Nest bearer redirects to `/signin?callbackUrl=...`
  // without clearing that cookie and must re-exchange instead of looping.
  if (
    isHumanAccess &&
    pathname === "/signin" &&
    !req.nextUrl.searchParams.has("sso_error") &&
    req.nextUrl.searchParams.get("password") !== "1"
  ) {
    const requestedCallback =
      safeAppPathFromCallback(req.nextUrl.searchParams.get("callbackUrl")) ??
      DEFAULT_POST_LOGIN_PATH;
    const url = new URL(buildAccessSsoRedirectPath(requestedCallback), req.url);
    const response = NextResponse.redirect(url, 307);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  // Never let NextAuth's client session endpoint report or renew a prior user's
  // identity when a different verified human operator is signed into Cloudflare Access.
  if (
    accessEmail &&
    (req.method === "GET" || req.method === "POST") &&
    pathname.toLowerCase() === "/api/auth/session"
  ) {
    const sessionToken = secret ? await getToken({ req, secret }) : null;
    if (sessionToken && !doesTokenMatchAccessEmail(sessionToken, accessEmail)) {
      return NextResponse.json(
        {},
        { status: 200, headers: { "Cache-Control": "private, no-store" } },
      );
    }
  }

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  const token = secret ? await getToken({ req, secret }) : null;
  const accessIdentityMismatch = Boolean(
    accessEmail && !doesTokenMatchAccessEmail(token, accessEmail),
  );
  if (!token || accessIdentityMismatch) {
    // API requests should get a 401, not an HTML redirect to the sign-in page.
    const lowerPathname = pathname.toLowerCase();
    if (lowerPathname.startsWith("/api/")) {
      const unauthorized = NextResponse.json(
        { message: "Unauthorized" },
        { status: 401, headers: { "Cache-Control": "private, no-store" } },
      );
      // next.config sets no CSP on /api/backend/* (case-insensitively), so
      // this answer forbids framing itself (#3632). Never set it on
      // NextResponse.next(): that would replace the sandbox CSP of a proxied
      // file.
      if (lowerPathname.startsWith("/api/backend/")) {
        unauthorized.headers.set(
          "Content-Security-Policy",
          "frame-ancestors 'none'",
        );
      }
      return unauthorized;
    }
    // #2263 — the callback carries the query string, not just the path. The
    // offers ops-alert links to `/brands?status=pending_review`, and an email
    // recipient is the case most likely to arrive without a session; dropping
    // the query here signs them in and lands them on the whole catalogue,
    // which is the behaviour that alert's deep link exists to remove.
    // `safeAppPathFromCallback` already accepts a query-bearing relative path.
    const callbackUrl = `${pathname}${req.nextUrl.search}`;
    if (isHumanAccess) {
      const response = NextResponse.redirect(
        new URL(buildAccessSsoRedirectPath(callbackUrl), req.url),
        307,
      );
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    const url = req.nextUrl.clone();
    url.pathname = "/signin";
    // The clone still carries the protected route's own params. Left in place
    // they ride along on /signin as if they were sign-in params.
    url.search = "";
    url.searchParams.set("callbackUrl", callbackUrl);
    return NextResponse.redirect(url);
  }

  // RBAC: redirect to /403 when the role lacks the route's view permission.
  // Built-in tiers are enforced here (edge); custom roles can't be resolved from
  // the edge (no access to the runtime role store) so they're gated client-side
  // by RoutePermissionGuard + the API. This never wrongly blocks a custom role.
  const roleId = (token as { role?: string }).role;
  const permission = permissionForRoute(pathname);
  if (permission && isRole(roleId) && !can(roleId, permission)) {
    const url = req.nextUrl.clone();
    url.pathname = "/403";
    url.search = "";
    // Access denied names the page it was sent from (page 82, #4334).
    url.searchParams.set("from", pathname);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico).*)",
    "/_next/static/:path(.*\\.[mM][aA][pP])",
  ],
};
