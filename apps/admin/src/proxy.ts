import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import {
  LEGACY_PRODUCTION_ORIGINS,
  PRODUCTION_ORIGINS,
} from "@gogocash/contracts";
import { can, isRole, permissionForRoute } from "@/lib/rbac";
import { resolveNextAuthSecret } from "@/lib/nextAuthSecret";

const PUBLIC_PREFIXES = [
  "/signin",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/accept-invite",
  "/error-404",
  "/api/auth",
  "/_next",
  "/images",
] as const;

export function isPublicPath(pathname: string): boolean {
  if (
    pathname === "/favicon.ico" ||
    pathname === "/site.webmanifest" ||
    pathname === "/robots.txt" ||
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
  if (/\.(ico|png|jpg|jpeg|gif|webp|svg|woff2?|ttf|eot)$/i.test(pathname)) {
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

export async function proxy(req: NextRequest) {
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

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  // An unset secret used to force `token` to null, so every protected route
  // redirected to /signin even though the session cookie was valid.
  const secret = resolveNextAuthSecret();
  const token = secret ? await getToken({ req, secret }) : null;
  if (!token) {
    // API requests should get a 401, not an HTML redirect to the sign-in page.
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const url = req.nextUrl.clone();
    url.pathname = "/signin";
    url.searchParams.set("callbackUrl", pathname);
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
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
