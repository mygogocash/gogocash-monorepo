import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CLOUDFLARE_CONTEXT_SYMBOL,
  SYNTHETIC_API_BINDING,
  SYNTHETIC_API_ORIGIN,
  inProcessMockPasswordAllowed,
  loginThroughWorkersUpstream,
  resolveWorkersUpstream,
} from "./adminWorkersUpstream";
import { proxyToBackend, resolveBackendTransport } from "./backendProxy";

/**
 * Preview D2: on Cloudflare Workers the admin's only upstream is the
 * ADMIN_SYNTHETIC_API service binding. A scope object stands in for
 * globalThis, so nothing here touches the real global.
 */
type Seen = { url: string; method: string; body: string; auth: string | null };

function bindingScope(extra: Record<string, unknown> = {}) {
  const seen: Seen[] = [];
  const binding = {
    fetch: vi.fn(async (request: Request) => {
      seen.push({
        url: request.url,
        method: request.method,
        body: await request.text(),
        auth: request.headers.get("authorization"),
      });
      return Response.json({ token: "synthetic-token", _id: "a1" });
    }),
  };
  const scope = {
    [CLOUDFLARE_CONTEXT_SYMBOL]: {
      env: { [SYNTHETIC_API_BINDING]: binding, ...extra },
    },
  };
  return { scope, binding, seen };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveWorkersUpstream", () => {
  it("given Node (no Cloudflare context, no Workers user agent) > then not on Workers", () => {
    expect(resolveWorkersUpstream({}, {})).toEqual({ onWorkers: false });
  });

  it("given Workers without the binding > then fails closed instead of using a URL", () => {
    const withContext = resolveWorkersUpstream(
      { [CLOUDFLARE_CONTEXT_SYMBOL]: { env: {} } },
      { NEXT_PUBLIC_API_URL: "https://api.gogocash.co" },
    );
    expect(withContext).toMatchObject({
      onWorkers: true,
      ok: false,
      code: "ADMIN_UPSTREAM_MISSING",
    });
    const userAgentOnly = resolveWorkersUpstream(
      { navigator: { userAgent: "Cloudflare-Workers" } },
      {},
    );
    expect(userAgentOnly).toMatchObject({
      onWorkers: true,
      ok: false,
      code: "ADMIN_UPSTREAM_MISSING",
    });
  });

  it("given the binding and API_URL > then ambiguous, fails closed", () => {
    const { scope } = bindingScope();
    expect(
      resolveWorkersUpstream(scope, { API_URL: "https://api.gogocash.co" }),
    ).toMatchObject({
      onWorkers: true,
      ok: false,
      code: "ADMIN_UPSTREAM_AMBIGUOUS",
    });
  });

  it("given the binding and a public NEXT_PUBLIC_API_URL > then the binding is the upstream and no network fetch happens", async () => {
    const network = vi.fn(async () => new Response("live", { status: 200 }));
    vi.stubGlobal("fetch", network);
    const { scope, seen } = bindingScope();
    const upstream = resolveWorkersUpstream(scope, {
      NEXT_PUBLIC_API_URL: "https://api.gogocash.co",
    });
    expect(upstream).toMatchObject({
      onWorkers: true,
      ok: true,
      origin: SYNTHETIC_API_ORIGIN,
    });
    if (!upstream.onWorkers || !upstream.ok) throw new Error("expected ok");
    await upstream.fetchImpl(`${SYNTHETIC_API_ORIGIN}/admin/me`, {
      method: "GET",
      cache: "no-store",
    });
    expect(seen.map((s) => s.url)).toEqual([
      `${SYNTHETIC_API_ORIGIN}/admin/me`,
    ]);
    expect(network).not.toHaveBeenCalled();
  });
});

describe("resolveBackendTransport", () => {
  it("given Node > then the existing #407 resolution applies unchanged", () => {
    expect(
      resolveBackendTransport(
        {},
        { API_URL: "http://gogocash-api.railway.internal:8080" },
      ),
    ).toEqual({ ok: true, url: "http://gogocash-api.railway.internal:8080" });
    expect(
      resolveBackendTransport({}, { API_URL: "https://api.gogocash.co" }),
    ).toMatchObject({
      ok: false,
      code: "ADMIN_UPSTREAM_UNSAFE_PUBLIC",
    });
  });

  it("given Workers with the binding > then the BFF reaches it with the server bearer, the body and no browser cookie", async () => {
    const { scope, seen } = bindingScope();
    const transport = resolveBackendTransport(scope, {});
    if (!transport.ok) throw new Error(transport.reason);
    const response = await proxyToBackend({
      method: "POST",
      pathSegments: ["admin", "policy"],
      search: "?market=TH",
      requestHeaders: new Headers({
        cookie: "next-auth.session-token=browser",
        authorization: "Bearer browser-supplied",
        "content-type": "application/json",
      }),
      body: new TextEncoder().encode('{"a":1}').buffer as ArrayBuffer,
      accessToken: "server-bearer",
      upstreamBase: transport.url,
      fetchImpl: transport.fetchImpl,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(seen).toEqual([
      {
        url: `${SYNTHETIC_API_ORIGIN}/admin/policy?market=TH`,
        method: "POST",
        body: '{"a":1}',
        auth: "Bearer server-bearer",
      },
    ]);
  });
});

describe("loginThroughWorkersUpstream", () => {
  it("given the binding > then posts the credentials as JSON to /admin/login and returns the body", async () => {
    const { scope, seen } = bindingScope();
    const upstream = resolveWorkersUpstream(scope, {});
    if (!upstream.onWorkers) throw new Error("expected Workers");
    const user = await loginThroughWorkersUpstream(upstream, {
      email: "ops@example.test",
      password: "synthetic-password",
      rememberMe: true,
    });
    expect(user).toMatchObject({ token: "synthetic-token" });
    expect(seen[0]).toMatchObject({
      url: `${SYNTHETIC_API_ORIGIN}/admin/login`,
      method: "POST",
    });
    expect(JSON.parse(seen[0].body)).toEqual({
      email: "ops@example.test",
      password: "synthetic-password",
      rememberMe: true,
    });
  });

  it("given a refusal or a missing binding > then it throws and never returns a user", async () => {
    const refusing = {
      [CLOUDFLARE_CONTEXT_SYMBOL]: {
        env: {
          [SYNTHETIC_API_BINDING]: {
            fetch: async () =>
              Response.json({ message: "no" }, { status: 401 }),
          },
        },
      },
    };
    const upstream = resolveWorkersUpstream(refusing, {});
    if (!upstream.onWorkers) throw new Error("expected Workers");
    await expect(
      loginThroughWorkersUpstream(upstream, {
        email: "a@example.test",
        password: "x",
      }),
    ).rejects.toThrow("HTTP 401");

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const missing = resolveWorkersUpstream(
      { [CLOUDFLARE_CONTEXT_SYMBOL]: { env: {} } },
      {},
    );
    if (!missing.onWorkers) throw new Error("expected Workers");
    await expect(
      loginThroughWorkersUpstream(missing, {
        email: "a@example.test",
        password: "x",
      }),
    ).rejects.toThrow(SYNTHETIC_API_BINDING);
    // The route only says "invalid credentials", so the cause is logged here.
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("ADMIN_UPSTREAM_MISSING"),
    );
    logged.mockRestore();
  });
});

describe("inProcessMockPasswordAllowed", () => {
  it("given Workers > then never, even when the mock policy allows it", () => {
    const { scope } = bindingScope();
    const onWorkers = resolveWorkersUpstream(scope, {});
    expect(inProcessMockPasswordAllowed(onWorkers, () => true)).toBe(false);
    const misconfigured = resolveWorkersUpstream(
      { navigator: { userAgent: "Cloudflare-Workers" } },
      {},
    );
    expect(inProcessMockPasswordAllowed(misconfigured, () => true)).toBe(false);
  });

  it("given Node > then the existing mock policy decides", () => {
    const node = resolveWorkersUpstream({}, {});
    expect(inProcessMockPasswordAllowed(node, () => true)).toBe(true);
    expect(inProcessMockPasswordAllowed(node, () => false)).toBe(false);
  });
});

describe("Workers detection against the real global", () => {
  it("given this Node test process > then not on Workers, so Railway behaviour is unchanged", () => {
    expect(resolveWorkersUpstream(globalThis, {})).toEqual({
      onWorkers: false,
    });
  });
});

describe("URL paths stay closed on Workers", () => {
  const symbolSlot = globalThis as unknown as Record<symbol, unknown>;
  afterEach(() => {
    delete symbolSlot[CLOUDFLARE_CONTEXT_SYMBOL];
  });

  it("given the in-process /api/mock route on Workers > then 404 for every method", async () => {
    symbolSlot[CLOUDFLARE_CONTEXT_SYMBOL] = { env: {} };
    const route = await import("@/app/api/mock/[...path]/route");
    const params = {
      params: Promise.resolve({ path: ["dashboard", "stats"] }),
    };
    for (const handler of [
      route.GET,
      route.POST,
      route.PUT,
      route.PATCH,
      route.DELETE,
    ]) {
      const res = await handler(
        new NextRequest("http://127.0.0.1/api/mock/dashboard/stats", {
          method: "POST",
          body: "{}",
        }),
        params,
      );
      expect(res.status).toBe(404);
    }
  });

  it("given the API client on the server on Workers > then it refuses to build a URL", async () => {
    symbolSlot[CLOUDFLARE_CONTEXT_SYMBOL] = { env: {} };
    const { apiClient } = await import("@/lib/api");
    await expect(
      apiClient.login({ email: "a@example.test", password: "x" }),
    ).rejects.toThrow(SYNTHETIC_API_BINDING);
  });
});

describe("OpenNext context pin", () => {
  it("given the pinned @opennextjs/cloudflare > then it still exposes the request context under our symbol", () => {
    const require = createRequire(import.meta.url);
    const apiDir = dirname(require.resolve("@opennextjs/cloudflare"));
    const sources = [
      readFileSync(join(apiDir, "cloudflare-context.js"), "utf8"),
      readFileSync(join(apiDir, "..", "cli", "templates", "init.js"), "utf8"),
    ];
    for (const source of sources) {
      expect(source).toContain('Symbol.for("__cloudflare-context__")');
    }
    expect(CLOUDFLARE_CONTEXT_SYMBOL).toBe(
      Symbol.for("__cloudflare-context__"),
    );
  });
});
