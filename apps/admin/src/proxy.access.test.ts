import {
  SignJWT,
  exportJWK,
  generateKeyPair,
  type JWK,
  type KeyLike,
} from "jose";
import { encode } from "next-auth/jwt";
import { NextRequest } from "next/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// Origin bypass, 2026-10-17: the Railway origin answered /api/auth/csrf and
// /signin with 200 for anyone who skipped Cloudflare Access, either through the
// *.up.railway.app service domain or by pinning admin.gogocash.co to Railway's
// edge IP. These tests drive the real proxy with only the JWKS fetch replaced.
const jwks = vi.hoisted(() => ({ keys: [] as JWK[] }));

vi.mock("jose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jose")>();
  return {
    ...actual,
    createRemoteJWKSet: vi.fn(() =>
      actual.createLocalJWKSet({ keys: jwks.keys }),
    ),
  };
});

import { ACCESS_JWT_HEADER } from "./lib/cloudflareAccess";
import { isPublicPath, proxy } from "./proxy";

const TEAM = "https://gogocash.cloudflareaccess.com";
const AUD = "c".repeat(64);

let signingKey: KeyLike;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
  jwks.keys = [
    { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" },
  ];
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function onRailway(access: boolean) {
  vi.stubEnv("RAILWAY_ENVIRONMENT", "production");
  vi.stubEnv("CF_ACCESS_TEAM_DOMAIN", access ? TEAM : "");
  vi.stubEnv("CF_ACCESS_AUD", access ? AUD : "");
}

async function viaAccess(
  path: string,
  claims: Record<string, unknown> = { type: "app" },
): Promise<NextRequest> {
  const token = await new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(TEAM)
    .setAudience(AUD)
    .setExpirationTime("5m")
    .sign(signingKey);
  return new NextRequest(`https://admin.gogocash.co${path}`, {
    headers: { [ACCESS_JWT_HEADER]: token },
  });
}

function direct(path: string, host = "admin.gogocash.co"): NextRequest {
  return new NextRequest(`https://${host}${path}`);
}

describe("Cloudflare Access gate in the proxy", () => {
  it("refuses NextAuth and sign-in requests that skipped Access", async () => {
    onRailway(true);
    for (const request of [
      direct("/api/auth/csrf"),
      direct("/api/auth/callback/credentials"),
      direct("/signin"),
      direct("/api/backend/admin/forgot-password"),
      direct("/env-manifest.json"),
      direct("/api/auth/csrf", "gogocash-admin-production.up.railway.app"),
    ]) {
      expect((await proxy(request)).status).toBe(403);
    }
  });

  it("refuses a protected page before the session check runs", async () => {
    onRailway(true);
    expect((await proxy(direct("/users"))).status).toBe(403);
  });

  it("lets a request that came through Access reach the normal rules", async () => {
    onRailway(true);
    const signin = await proxy(await viaAccess("/signin"));
    expect(signin.status).toBe(200);
    expect(signin.headers.get("x-middleware-next")).toBe("1");

    const users = await proxy(await viaAccess("/users"));
    expect(users.status).toBe(307);
    expect(new URL(users.headers.get("location") ?? "").pathname).toBe(
      "/signin",
    );
  });

  it("keeps the Railway health check reachable without Access", async () => {
    onRailway(true);
    expect(isPublicPath("/api/health")).toBe(true);
    const response = await proxy(direct("/api/health"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("serves nothing but the health check when Railway lacks the Access settings", async () => {
    onRailway(false);
    expect((await proxy(direct("/signin"))).status).toBe(503);
    expect((await proxy(await viaAccess("/signin"))).status).toBe(503);
    expect(
      (await proxy(direct("/api/health"))).headers.get("x-middleware-next"),
    ).toBe("1");
  });

  it("stays out of the way for a local run with no Access settings", async () => {
    const response = await proxy(direct("/signin"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("auto-redirects human Access users to /api/auth/access-sso from protected pages and /signin (even with stale cookie)", async () => {
    onRailway(true);
    vi.stubEnv("NEXTAUTH_SECRET", "test-secret-for-proxy-access-spec-32chars");
    const users = await proxy(
      await viaAccess("/users?tab=active", {
        email: "fronk.kunanon@gogocash.co",
      }),
    );
    expect(users.status).toBe(307);
    expect(users.headers.get("location")).toBe(
      "https://admin.gogocash.co/api/auth/access-sso?callbackUrl=%2Fusers%3Ftab%3Dactive",
    );

    const signin = await proxy(
      await viaAccess("/signin", { email: "fronk.kunanon@gogocash.co" }),
    );
    expect(signin.status).toBe(307);
    expect(signin.headers.get("location")).toBe(
      "https://admin.gogocash.co/api/auth/access-sso?callbackUrl=%2Fdashboard",
    );

    // Simulate a NextAuth cookie whose Nest bearer was revoked (apiClient
    // bounced to /signin?callbackUrl=%2Fusers without clearing the cookie).
    const staleCookie = await encode({
      token: {
        sub: "a1",
        email: "fronk.kunanon@gogocash.co",
        role: "super_admin",
      },
      secret: "test-secret-for-proxy-access-spec-32chars",
    });
    const accessToken = await new SignJWT({
      email: "fronk.kunanon@gogocash.co",
    })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(TEAM)
      .setAudience(AUD)
      .setExpirationTime("5m")
      .sign(signingKey);
    const reauthReq = new NextRequest(
      "https://admin.gogocash.co/signin?callbackUrl=%2Fusers",
      {
        headers: {
          [ACCESS_JWT_HEADER]: accessToken,
          cookie: `__Secure-next-auth.session-token=${staleCookie}`,
        },
      },
    );
    const reauthRes = await proxy(reauthReq);
    expect(reauthRes.status).toBe(307);
    expect(reauthRes.headers.get("location")).toBe(
      "https://admin.gogocash.co/api/auth/access-sso?callbackUrl=%2Fusers",
    );
  });

  it("keeps /signin reachable on sso_error, password=1 break-glass, or service tokens", async () => {
    onRailway(true);
    const errRes = await proxy(
      await viaAccess("/signin?sso_error=not_whitelisted", {
        email: "fronk.kunanon@gogocash.co",
      }),
    );
    expect(errRes.status).toBe(200);
    expect(errRes.headers.get("x-middleware-next")).toBe("1");

    const breakGlass = await proxy(
      await viaAccess("/signin?password=1", {
        email: "fronk.kunanon@gogocash.co",
      }),
    );
    expect(breakGlass.status).toBe(200);
    expect(breakGlass.headers.get("x-middleware-next")).toBe("1");

    const serviceToken = await proxy(
      await viaAccess("/users", {
        common_name: "ci-token.access",
        email: "fronk.kunanon@gogocash.co",
      }),
    );
    expect(serviceToken.status).toBe(307);
    expect(new URL(serviceToken.headers.get("location") ?? "").pathname).toBe(
      "/signin",
    );
  });
});
