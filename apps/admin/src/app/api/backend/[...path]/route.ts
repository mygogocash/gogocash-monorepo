import { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";
import {
  assertProxyBodyWithinLimit,
  isPublicBackendPath,
  proxyToBackend,
  rejectCrossSiteMutation,
  resolveUpstreamBaseUrlDetailed,
  sessionExpiredResponse,
  upstreamMisconfiguredResponse,
} from "@/lib/backendProxy";
import { resolveNextAuthSecret } from "@/lib/nextAuthSecret";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ path: string[] }> };

async function handle(
  request: NextRequest,
  context: RouteContext,
): Promise<Response> {
  const upstream = resolveUpstreamBaseUrlDetailed();
  if (!upstream.ok) {
    return upstreamMisconfiguredResponse(upstream);
  }
  const upstreamBase = upstream.url;

  // Before the session lookup and the body read: a cross-site mutation is
  // refused whatever cookie it carries.
  const crossSite = rejectCrossSiteMutation(request.method, request.headers);
  if (crossSite) return crossSite;

  const tooLargeBeforeRead = assertProxyBodyWithinLimit(request.headers, null);
  if (tooLargeBeforeRead) return tooLargeBeforeRead;

  const { path } = await context.params;
  const pathSegments = Array.isArray(path) ? path : [];
  const search = request.nextUrl.search || "";

  const token = await getToken({
    req: request,
    secret: resolveNextAuthSecret(),
  });
  const accessToken =
    token &&
    typeof (token as { accessToken?: unknown }).accessToken === "string"
      ? (token as { accessToken: string }).accessToken
      : null;
  // forgot-password / reset-password / accept-invite are `@Public()` upstream
  // and are reached precisely because the operator cannot sign in. Gating them
  // on a session deadlocks admin recovery and onboarding.
  const isPublic = isPublicBackendPath(pathSegments);
  // No session (or a session without a Nest JWT): answer here — never read the
  // body or touch the upstream on behalf of an unauthenticated browser.
  if ((!accessToken || !accessToken.trim()) && !isPublic) {
    return sessionExpiredResponse();
  }

  const method = request.method.toUpperCase();
  const body =
    method === "GET" || method === "HEAD" ? null : await request.arrayBuffer();

  const tooLargeAfterRead = assertProxyBodyWithinLimit(request.headers, body);
  if (tooLargeAfterRead) return tooLargeAfterRead;

  return proxyToBackend({
    method,
    pathSegments,
    search,
    requestHeaders: request.headers,
    body,
    accessToken,
    upstreamBase,
    allowUnauthenticated: isPublic,
    signal: request.signal,
  });
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
