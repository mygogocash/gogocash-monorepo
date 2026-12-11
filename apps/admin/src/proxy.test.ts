import fs from "node:fs";
import path from "node:path";
import { encode } from "next-auth/jwt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { PUBLIC_BACKEND_PATHS } from "./lib/backendProxy";
import { config as proxyConfig, isPublicPath, proxy } from "./proxy";

describe("source-map hard 404", () => {
  it("returns a plain-text 404 (non-SPA) for missing *.map requests including /_next/static chunks", async () => {
    for (const url of [
      "https://admin.gogocash.co/_next/static/chunks/app-123.js.map",
      "https://admin.gogocash.co/index.js.map",
      "https://admin.gogocash.co/_next/static/chunks/APP.JS.MAP",
    ]) {
      const response = await proxy(new NextRequest(url));
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toBe(
        "text/plain; charset=utf-8",
      );
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await response.text();
      expect(body).toBe("Not Found\n");
      expect(body).not.toContain("/_next/static/chunks/");
      expect(body).not.toContain("__NEXT_DATA__");
    }
  });

  it("includes case-insensitive /_next/static *.map matcher so OpenNext missing map assets hit proxy", () => {
    expect(proxyConfig.matcher).toContain(
      "/_next/static/:path(.*\\.[mM][aA][pP])",
    );
  });
});

describe("isPublicPath", () => {
  it("allows unauthenticated password-reset and invite routes", () => {
    for (const path of [
      "/forgot-password",
      "/reset-password",
      "/accept-invite",
    ]) {
      expect(isPublicPath(path)).toBe(true);
    }
  });

  it("serves robots.txt unauthenticated so crawlers can read the disallow", () => {
    expect(isPublicPath("/robots.txt")).toBe(true);
    const robots = fs.readFileSync(
      path.resolve(__dirname, "../public/robots.txt"),
      "utf8",
    );
    expect(robots).toContain("User-agent: Googlebot\nDisallow: /");
    expect(robots).toContain("Disallow: /*");
    expect(robots).not.toContain("Allow: /");
    expect(robots).not.toContain("Sitemap:");
  });

  it("serves the build-time env manifest unauthenticated", () => {
    // #646: scripts/railway-acceptance.sh reads /env-manifest.json from CI to
    // detect a cross-environment image reuse. It has no admin session, so
    // behind auth the release guard only ever sees a 307 to /signin.
    expect(isPublicPath("/env-manifest.json")).toBe(true);
  });

  it("still protects authenticated admin routes", () => {
    expect(isPublicPath("/")).toBe(false);
    expect(isPublicPath("/users")).toBe(false);
  });
});

describe("canonical admin hostname", () => {
  it("redirects the legacy beta hostname with its path and query intact", async () => {
    const response = await proxy(
      new NextRequest(
        "https://admin-beta.gogocash.co/accept-invite?token=opaque&email=user%40example.com",
      ),
    );

    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      "https://admin.gogocash.co/accept-invite?token=opaque&email=user%40example.com",
    );
  });

  it("redirects the forwarded legacy hostname when the edge rewrites Host", async () => {
    const response = await proxy(
      new NextRequest(
        "https://admin.gogocash.co/signin?source=canonical-host-smoke",
        {
          headers: {
            "x-forwarded-host":
              "admin-beta.gogocash.co, gogocash-admin.railway.internal",
          },
        },
      ),
    );

    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(
      "https://admin.gogocash.co/signin?source=canonical-host-smoke",
    );
  });
});

describe("isPublicPath — BFF auth endpoints", () => {
  // Middleware runs before the route handler. If these are not public at the
  // edge, `lib/backendProxy`'s allowlist never executes and the request is
  // answered with `{"message":"Unauthorized"}` before it reaches the BFF.
  it("lets every PUBLIC_BACKEND_PATHS entry past the edge", () => {
    for (const path of PUBLIC_BACKEND_PATHS) {
      expect(isPublicPath(`/api/backend/${path}`)).toBe(true);
    }
  });

  it("still gates other backend routes", () => {
    expect(isPublicPath("/api/backend/admin/users")).toBe(false);
    expect(isPublicPath("/api/backend/withdraw/list")).toBe(false);
    expect(isPublicPath("/api/backend")).toBe(false);
  });

  it("does not open a near-miss sibling", () => {
    expect(isPublicPath("/api/backend/admin/forgot-password-x")).toBe(false);
  });
});

describe("sign-in redirect preserves the deep link", () => {
  // #2263 — the offers ops-alert "Review now" button points at
  // `/brands?status=pending_review`. The recipient of an email is the case most
  // likely to arrive without a session, so if the edge drops the query on its
  // way to /signin they sign in and land on the whole catalogue — the exact
  // behaviour the issue was filed to remove.
  it("carries the query string into callbackUrl", async () => {
    const response = await proxy(
      new NextRequest("https://admin.gogocash.co/brands?status=pending_review"),
    );

    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("callbackUrl")).toBe(
      "/brands?status=pending_review",
    );
  });

  it("does not leak the protected route's own params onto /signin", async () => {
    const response = await proxy(
      new NextRequest("https://admin.gogocash.co/brands?status=pending_review"),
    );

    const location = new URL(response.headers.get("location") ?? "");
    expect([...location.searchParams.keys()]).toEqual(["callbackUrl"]);
  });

  it("still sends a bare protected route as a plain path", async () => {
    const response = await proxy(
      new NextRequest("https://admin.gogocash.co/brands"),
    );

    const location = new URL(response.headers.get("location") ?? "");
    expect(location.searchParams.get("callbackUrl")).toBe("/brands");
  });
});

describe("isPublicPath — static-asset extension rule", () => {
  // The extension rule exempted ANY path ending in an image/font extension,
  // so /withdraw/x.png rendered a protected page shell with no edge sign-in
  // or RBAC check. Public files are top-level icons or live under /images.
  it.each(["/withdraw/x.png", "/brands/x.svg", "/api/backend/admin/users.png"])(
    "keeps %s behind the edge auth check",
    (path) => {
      expect(isPublicPath(path)).toBe(false);
    },
  );

  it.each([
    "/apple-touch-icon.png",
    "/favicon-32x32.png",
    "/images/logo/gogocash.svg",
  ])("still serves %s without a session", (path) => {
    expect(isPublicPath(path)).toBe(true);
  });
});

describe("the no-session 401 on API paths (#3632)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // next.config sets no CSP on /api/backend/* (case-insensitively), so the
  // edge's own 401 there has to forbid framing itself. Other API paths get
  // theirs from next.config.
  it.each([
    ["/api/backend/x", "frame-ancestors 'none'"],
    ["/api/Backend/x", "frame-ancestors 'none'"],
    ["/API/backend/x", "frame-ancestors 'none'"],
    ["/api/mock/x", null],
  ])(
    "given %s without a session > then the 401's Content-Security-Policy is %s",
    async (pathname, csp) => {
      const response = await proxy(
        new NextRequest(`https://admin.gogocash.co${pathname}`),
      );

      expect(response.status).toBe(401);
      expect(response.headers.get("Content-Security-Policy")).toBe(csp);
    },
  );

  it("given a public backend path > then the pass-through sets no CSP, so a proxied file's sandbox is never replaced", async () => {
    const response = await proxy(
      new NextRequest(
        "https://admin.gogocash.co/api/backend/admin/forgot-password",
      ),
    );

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("Content-Security-Policy")).toBeNull();
  });

  it("given a signed-in request to a stored file on /api/backend/* > then NextResponse.next() sets no CSP, so the proxy's sandbox is preserved", async () => {
    const secret = "test-nextauth-secret-for-proxy-spec";
    vi.stubEnv("NEXTAUTH_SECRET", secret);
    const sessionToken = await encode({
      token: { sub: "admin-1", role: "super_admin" },
      secret,
    });

    const response = await proxy(
      new NextRequest(
        "https://admin.gogocash.co/api/backend/uploads/file.pdf",
        {
          headers: {
            cookie: `next-auth.session-token=${sessionToken}; __Secure-next-auth.session-token=${sessionToken}`,
          },
        },
      ),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("Content-Security-Policy")).toBeNull();
  });
});
