import { encode, type JWT } from "next-auth/jwt";
import { NextRequest, NextResponse } from "next/server";

import { resolveAdminAuthRoleClaims } from "@/lib/adminAuthRoleClaims";
import { resolveAdminAuthScopeClaims } from "@/lib/adminAuthScopeClaims";
import { adminForwarderHeaders } from "@/lib/adminForwarder";
import { resolveUpstreamBaseUrlDetailed } from "@/lib/backendProxy";
import { ACCESS_JWT_HEADER } from "@/lib/cloudflareAccess";
import {
  isSecureNextAuthCookie,
  nextAuthSessionCookieName,
} from "@/lib/cloudflareAccessSso";
import { resolveNextAuthSecret } from "@/lib/nextAuthSecret";
import {
  DEFAULT_POST_LOGIN_PATH,
  safeAppPathFromCallback,
} from "@/lib/safeCallbackUrl";
import type { LoginResponse } from "@/types/api";

export const dynamic = "force-dynamic";

const WEB_SSO_SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const NEXTAUTH_SESSION_COOKIE_RE =
  /^(__Secure-)?next-auth\.session-token(\.\d+)?$/;

function expireSessionCookie(response: NextResponse, name: string): void {
  response.cookies.set(name, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: name.startsWith("__Secure-") || isSecureNextAuthCookie(),
    maxAge: 0,
  });
}

function clearStaleSessionCookies(
  req: NextRequest,
  response: NextResponse,
  preserveName?: string,
): void {
  for (const cookie of req.cookies.getAll()) {
    if (
      NEXTAUTH_SESSION_COOKIE_RE.test(cookie.name) &&
      cookie.name !== preserveName
    ) {
      expireSessionCookie(response, cookie.name);
    }
  }
}

function redirectNoStore(
  req: NextRequest,
  pathnameWithSearch: string,
): NextResponse {
  const response = NextResponse.redirect(
    new URL(pathnameWithSearch, req.url),
    307,
  );
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function redirectClearingSession(
  req: NextRequest,
  pathnameWithSearch: string,
): NextResponse {
  const response = redirectNoStore(req, pathnameWithSearch);
  clearStaleSessionCookies(req, response);
  return response;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const callbackPath =
    safeAppPathFromCallback(req.nextUrl.searchParams.get("callbackUrl")) ??
    DEFAULT_POST_LOGIN_PATH;

  const accessToken = req.headers.get(ACCESS_JWT_HEADER)?.trim();
  if (!accessToken) {
    return redirectClearingSession(req, "/signin?sso_error=access_failed");
  }

  const upstream = resolveUpstreamBaseUrlDetailed();
  const secret = resolveNextAuthSecret();
  if (!upstream.ok || !secret) {
    return redirectClearingSession(req, "/signin?sso_error=access_failed");
  }

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(
      `${upstream.url}/admin/session/access/exchange`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...adminForwarderHeaders(req.headers),
        },
        body: JSON.stringify({ accessToken }),
        cache: "no-store",
        signal: req.signal,
      },
    );
  } catch {
    return redirectClearingSession(req, "/signin?sso_error=access_failed");
  }

  if (upstreamResponse.status === 403) {
    let errorCode: unknown;
    let canRequestAccess = false;
    try {
      const parsed = (await upstreamResponse.json()) as {
        code?: unknown;
        canRequestAccess?: unknown;
      };
      errorCode = parsed?.code;
      canRequestAccess = parsed?.canRequestAccess === true;
    } catch {
      errorCode = undefined;
    }
    if (errorCode === "ADMIN_ACCESS_NOT_WHITELISTED") {
      return redirectClearingSession(
        req,
        canRequestAccess
          ? "/request-access"
          : "/signin?sso_error=not_whitelisted",
      );
    }
    return redirectClearingSession(req, "/signin?sso_error=access_failed");
  }

  if (!upstreamResponse.ok) {
    return redirectClearingSession(req, "/signin?sso_error=access_failed");
  }

  let userData: LoginResponse;
  try {
    userData = (await upstreamResponse.json()) as LoginResponse;
  } catch {
    return redirectClearingSession(req, "/signin?sso_error=access_failed");
  }

  if (
    !userData?._id ||
    !userData?.token ||
    typeof userData?.email !== "string" ||
    !userData.email.trim()
  ) {
    return redirectClearingSession(req, "/signin?sso_error=access_failed");
  }

  const roleClaims = resolveAdminAuthRoleClaims(
    (userData as { role?: unknown }).role,
    (userData as { permissions?: unknown }).permissions,
  );
  const scopeClaims = resolveAdminAuthScopeClaims(userData);
  const jwtPayload: JWT = {
    sub: String(userData._id),
    id: String(userData._id),
    name: userData.username ?? userData.email,
    email: userData.email,
    accessToken: userData.token,
    rememberMe: false,
    ...roleClaims,
    ...scopeClaims,
  };

  const encoded = await encode({
    token: jwtPayload,
    secret,
    maxAge: WEB_SSO_SESSION_MAX_AGE_SECONDS,
  });

  const cookieName = nextAuthSessionCookieName();
  const response = redirectNoStore(req, callbackPath);
  clearStaleSessionCookies(req, response, cookieName);
  response.cookies.set(cookieName, encoded, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: isSecureNextAuthCookie(),
    maxAge: WEB_SSO_SESSION_MAX_AGE_SECONDS,
  });
  return response;
}
