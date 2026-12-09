import { NextRequest, NextResponse } from "next/server";

import { adminForwarderHeaders } from "@/lib/adminForwarder";
import {
  rejectCrossSiteMutation,
  resolveUpstreamBaseUrlDetailed,
} from "@/lib/backendProxy";
import { ACCESS_JWT_HEADER } from "@/lib/cloudflareAccess";

export const dynamic = "force-dynamic";

function jsonNoStore(payload: unknown, status: number): NextResponse {
  return NextResponse.json(payload, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function forwardAccessRequest(
  req: NextRequest,
  endpointPath: "/admin/access-requests/mine" | "/admin/access-requests/submit",
  extraBody: Record<string, unknown> = {},
): Promise<NextResponse> {
  const accessToken = req.headers.get(ACCESS_JWT_HEADER)?.trim();
  if (!accessToken) {
    return jsonNoStore(
      {
        code: "ACCESS_JWT_REQUIRED",
        message:
          "Sign in with Google Workspace or Passkey through Access first.",
      },
      401,
    );
  }

  const upstream = resolveUpstreamBaseUrlDetailed();
  if (!upstream.ok) {
    return jsonNoStore(
      {
        code: upstream.code,
        message: "Admin API upstream is temporarily unavailable.",
      },
      503,
    );
  }

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${upstream.url}${endpointPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...adminForwarderHeaders(req.headers),
      },
      body: JSON.stringify({ ...extraBody, accessToken }),
      cache: "no-store",
      signal: req.signal,
    });
  } catch {
    return jsonNoStore(
      { message: "Could not reach the admin service. Try again shortly." },
      502,
    );
  }

  let body: unknown = null;
  try {
    body = await upstreamRes.json();
  } catch {
    body = { message: "Unexpected response from the admin service." };
  }
  return jsonNoStore(body, upstreamRes.status);
}

export async function GET(req: NextRequest): Promise<Response> {
  return forwardAccessRequest(req, "/admin/access-requests/mine");
}

export async function POST(req: NextRequest): Promise<Response> {
  const crossSite = rejectCrossSiteMutation(req.method, req.headers);
  if (crossSite) return crossSite;

  let payload: Record<string, unknown>;
  try {
    const parsed = (await req.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonNoStore(
        { message: "Request body must be a JSON object." },
        400,
      );
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return jsonNoStore({ message: "Invalid JSON body." }, 400);
  }

  return forwardAccessRequest(req, "/admin/access-requests/submit", {
    purpose: payload.purpose,
    displayName: payload.displayName,
    requestedRole: payload.requestedRole,
    requestedMarkets: payload.requestedMarkets,
  });
}
