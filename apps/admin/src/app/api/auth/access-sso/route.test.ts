import { getToken } from "next-auth/jwt";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ACCESS_JWT_HEADER } from "@/lib/cloudflareAccess";
import { GET } from "./route";

describe("GET /api/auth/access-sso", () => {
  const SECRET = "test-nextauth-secret-32-chars-minimum";

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function setupEnv() {
    vi.stubEnv("API_URL", "https://api-preview.gogocash.co");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api-preview.gogocash.co");
    vi.stubEnv("NEXTAUTH_SECRET", SECRET);
    vi.stubEnv("NEXTAUTH_URL", "https://admin-preview.gogocash.co");
    vi.stubEnv("ADMIN_FORWARDER_SECRET", "forwarder-secret-123");
  }

  it("mints a readable NextAuth session cookie and redirects to safe callbackUrl", async () => {
    setupEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          _id: "507f1f77bcf86cd799439011",
          email: "fronk.kunanon@gogocash.co",
          username: "fronk.kunanon",
          role: "superadmin",
          permissions: ["*"],
          scope: { kind: "hq", regionIds: [], countryCodes: [] },
          countrySet: "all",
          token: "nest-jwt-token",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const req = new NextRequest(
      "https://admin-preview.gogocash.co/api/auth/access-sso?callbackUrl=%2Fusers%3Ftab%3Droles",
      { headers: { [ACCESS_JWT_HEADER]: "cf-access-jwt" } },
    );
    const res = await GET(req);

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://admin-preview.gogocash.co/users?tab=roles",
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");

    const cookie = res.cookies.get("__Secure-next-auth.session-token");
    expect(cookie?.value).toBeTruthy();

    const verifiedReq = new NextRequest(
      "https://admin-preview.gogocash.co/users",
      {
        headers: {
          cookie: `__Secure-next-auth.session-token=${cookie!.value}`,
        },
      },
    );
    const decoded = await getToken({ req: verifiedReq, secret: SECRET });
    expect(decoded).toMatchObject({
      email: "fronk.kunanon@gogocash.co",
      accessToken: "nest-jwt-token",
      role: "super_admin",
      apiRole: "superadmin",
      countrySet: "all",
    });
  });

  it("sanitizes open-redirect callbackUrl values", async () => {
    setupEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          _id: "507f1f77bcf86cd799439011",
          email: "fronk.kunanon@gogocash.co",
          username: "fronk",
          role: "superadmin",
          token: "nest-jwt-token",
        }),
        { status: 200 },
      ),
    );

    const req = new NextRequest(
      "https://admin-preview.gogocash.co/api/auth/access-sso?callbackUrl=https://evil.example/phish",
      { headers: { [ACCESS_JWT_HEADER]: "cf-access-jwt" } },
    );
    const res = await GET(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://admin-preview.gogocash.co/dashboard",
    );
  });

  it("redirects non-whitelisted accounts to /request-access when canRequestAccess is true and /signin?sso_error=not_whitelisted otherwise", async () => {
    setupEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: "ADMIN_ACCESS_NOT_WHITELISTED",
          canRequestAccess: true,
          message: "Not whitelisted",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    );

    const req = new NextRequest(
      "https://admin-preview.gogocash.co/api/auth/access-sso?callbackUrl=%2Fdashboard",
      { headers: { [ACCESS_JWT_HEADER]: "cf-access-jwt" } },
    );
    const res = await GET(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://admin-preview.gogocash.co/request-access",
    );
    expect(res.cookies.get("__Secure-next-auth.session-token")).toBeUndefined();

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: "ADMIN_ACCESS_NOT_WHITELISTED",
          canRequestAccess: false,
          message: "Not whitelisted",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    );
    const mongoRes = await GET(req);
    expect(mongoRes.status).toBe(307);
    expect(mongoRes.headers.get("location")).toBe(
      "https://admin-preview.gogocash.co/signin?sso_error=not_whitelisted",
    );
  });

  it("redirects missing Access header or upstream failures to /signin?sso_error=access_failed", async () => {
    setupEnv();
    const missingHeaderRes = await GET(
      new NextRequest("https://admin-preview.gogocash.co/api/auth/access-sso"),
    );
    expect(missingHeaderRes.status).toBe(307);
    expect(missingHeaderRes.headers.get("location")).toBe(
      "https://admin-preview.gogocash.co/signin?sso_error=access_failed",
    );

    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    const networkErrRes = await GET(
      new NextRequest("https://admin-preview.gogocash.co/api/auth/access-sso", {
        headers: { [ACCESS_JWT_HEADER]: "cf-access-jwt" },
      }),
    );
    expect(networkErrRes.status).toBe(307);
    expect(networkErrRes.headers.get("location")).toBe(
      "https://admin-preview.gogocash.co/signin?sso_error=access_failed",
    );
  });

  it("clears stale NextAuth session cookies on 403/error redirects and clears leftover chunked cookies on success", async () => {
    setupEnv();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: "ADMIN_ACCESS_NOT_WHITELISTED",
          canRequestAccess: true,
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      ),
    );
    const rejectedRes = await GET(
      new NextRequest("https://admin-preview.gogocash.co/api/auth/access-sso", {
        headers: {
          [ACCESS_JWT_HEADER]: "cf-access-jwt",
          cookie:
            "__Secure-next-auth.session-token=old; __Secure-next-auth.session-token.0=chunk0",
        },
      }),
    );
    expect(rejectedRes.status).toBe(307);
    expect(rejectedRes.headers.get("location")).toBe(
      "https://admin-preview.gogocash.co/request-access",
    );
    expect(
      rejectedRes.cookies.get("__Secure-next-auth.session-token"),
    ).toMatchObject({
      value: "",
      maxAge: 0,
    });
    expect(
      rejectedRes.cookies.get("__Secure-next-auth.session-token.0"),
    ).toMatchObject({
      value: "",
      maxAge: 0,
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("upstream error", { status: 500 }),
    );
    const upstreamErrRes = await GET(
      new NextRequest("https://admin-preview.gogocash.co/api/auth/access-sso", {
        headers: {
          [ACCESS_JWT_HEADER]: "cf-access-jwt",
          cookie: "__Secure-next-auth.session-token=old",
        },
      }),
    );
    expect(upstreamErrRes.status).toBe(307);
    expect(
      upstreamErrRes.cookies.get("__Secure-next-auth.session-token"),
    ).toMatchObject({
      value: "",
      maxAge: 0,
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          _id: "507f1f77bcf86cd799439011",
          email: "fronk.kunanon@gogocash.co",
          username: "fronk.kunanon",
          role: "superadmin",
          permissions: ["*"],
          token: "nest-jwt-token",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const successRes = await GET(
      new NextRequest(
        "https://admin-preview.gogocash.co/api/auth/access-sso?callbackUrl=%2Fdashboard",
        {
          headers: {
            [ACCESS_JWT_HEADER]: "cf-access-jwt",
            cookie:
              "__Secure-next-auth.session-token=old; __Secure-next-auth.session-token.0=chunk0",
          },
        },
      ),
    );
    expect(successRes.status).toBe(307);
    expect(
      successRes.cookies.get("__Secure-next-auth.session-token.0"),
    ).toMatchObject({
      value: "",
      maxAge: 0,
    });
    const minted = successRes.cookies.get("__Secure-next-auth.session-token");
    expect(minted?.value).toBeTruthy();
    const decoded = await getToken({
      req: new NextRequest("https://admin-preview.gogocash.co/dashboard", {
        headers: {
          cookie: `__Secure-next-auth.session-token=${minted!.value}`,
        },
      }),
      secret: SECRET,
    });
    expect(decoded?.email).toBe("fronk.kunanon@gogocash.co");
  });
});
