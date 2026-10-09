import { afterEach, describe, expect, it, vi } from "vitest";

import { APP_CSP, AUTH_HELPER_CSP, HSTS, IMMUTABLE } from "../../edge/contract.mjs";
import { documentCandidates, handleRequest, normalizePath } from "../../edge/worker.mjs";

/**
 * The customer web Worker against a fake static-assets binding: each nginx
 * behaviour the edge contract describes, served the same way.
 */
type Files = Record<string, { body: string; type: string }>;

function assets(files: Files) {
  const seen: string[] = [];
  return {
    seen,
    binding: {
      fetch: vi.fn(async (request: Request) => {
        const { pathname } = new URL(request.url);
        seen.push(pathname);
        const file = files[pathname];
        if (!file) return new Response("asset missing", { status: 404 });
        return new Response(request.method === "HEAD" ? null : file.body, {
          status: 200,
          headers: { "Content-Type": file.type, ETag: '"asset"' },
        });
      }),
    },
  };
}

const SITE: Files = {
  "/index.html": { body: "<html>shell</html>", type: "text/html" },
  "/home/index.html": { body: "<html>home</html>", type: "text/html" },
  "/about.html": { body: "<html>about</html>", type: "text/html" },
  "/favicon-32x32.png": { body: "png", type: "image/png" },
  "/sw.js": { body: "self.addEventListener('push', () => {})", type: "text/javascript" },
  "/robots.txt": { body: "User-agent: *", type: "text/plain" },
  "/favicon.ico": { body: "ico", type: "image/vnd.microsoft.icon" },
  "/.well-known/apple-app-site-association": { body: "{}", type: "application/octet-stream" },
  "/.well-known/security.txt": { body: "Contact: x", type: "text/plain" },
  "/.well-known/other": { body: "{}", type: "application/octet-stream" },
  "/_expo/static/js/web/entry-abc.js": { body: "js", type: "text/javascript" },
  "/assets/logo.png": { body: "png", type: "image/png" },
};

const env = (files: Files = SITE, extra: Record<string, unknown> = {}) => {
  const fake = assets(files);
  return { fake, env: { ASSETS: fake.binding, FIREBASE_HELPER_HOST: "gogocash-7518f.firebaseapp.com", ...extra } };
};
const get = (path: string, init: RequestInit = {}, host = "preview.gogocash.co") =>
  new Request(`https://${host}${path}`, init);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("edge worker > routing", () => {
  it("legacy host > given beta.gogocash.co > then 308 to app.gogocash.co keeping path and query", async () => {
    const { env: e, fake } = env();
    const res = await handleRequest(get("/brands/x?ref=1", {}, "beta.gogocash.co"), e);
    expect(res.status).toBe(308);
    expect(res.headers.get("Location")).toBe("https://app.gogocash.co/brands/x?ref=1");
    expect(fake.seen).toEqual([]);
  });

  it("redirects > given a retired legal path > then a relative 301", async () => {
    const { env: e } = env();
    for (const [from, to] of [["/privacy-policy", "/privacy-notice"], ["/term-of-use", "/terms-of-service"], ["/terms", "/terms-of-service"]]) {
      const res = await handleRequest(get(from), e);
      expect(res.status).toBe(301);
      expect(res.headers.get("Location")).toBe(to);
    }
  });

  it("exact files > given /sw.js > then nginx's type, no-cache and nosniff, never the CSP", async () => {
    const { env: e } = env();
    const res = await handleRequest(get("/sw.js"), e);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/javascript");
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
  });

  it("exact files > given a missing seller file > then a hard 404, not the SPA shell", async () => {
    const { env: e, fake } = env();
    const res = await handleRequest(get("/ads.txt"), e);
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).not.toContain("shell");
    expect(fake.seen).toEqual(["/ads.txt"]);
  });

  it("exact files > given /favicon.ico > then a week of public cache with Expires", async () => {
    const { env: e } = env();
    const res = await handleRequest(get("/favicon.ico"), e);
    expect(res.headers.get("Content-Type")).toBe("image/x-icon");
    expect(res.headers.get("Cache-Control")).toBe("max-age=604800, public");
    expect(res.headers.get("Expires")).toBeTruthy();
  });

  it("well-known > given the extensionless AASA > then application/json", async () => {
    const { env: e } = env();
    const res = await handleRequest(get("/.well-known/apple-app-site-association"), e);
    expect(res.headers.get("Content-Type")).toBe("application/json");
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
  });

  it("well-known > given other files > then extensionless ones are JSON, typed ones keep their type, missing ones 404", async () => {
    const { env: e } = env();
    expect((await handleRequest(get("/.well-known/other"), e)).headers.get("Content-Type")).toBe("application/json");
    expect((await handleRequest(get("/.well-known/security.txt"), e)).headers.get("Content-Type")).toBe("text/plain");
    const missing = await handleRequest(get("/.well-known/assetlinks-old.json"), e);
    expect(missing.status).toBe(404);
  });

  it("immutable > given a hashed bundle > then a year of immutable cache plus HSTS", async () => {
    const { env: e } = env();
    const res = await handleRequest(get("/_expo/static/js/web/entry-abc.js"), e);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(IMMUTABLE.cacheControl);
    expect(res.headers.get("Strict-Transport-Security")).toBe(HSTS);
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
  });

  it("immutable > given a missing hashed file > then 404 with nosniff and HSTS, never cached", async () => {
    const { env: e } = env();
    const res = await handleRequest(get("/assets/missing.png"), e);
    expect(res.status).toBe(404);
    expect(res.headers.get("Strict-Transport-Security")).toBe(HSTS);
    expect(res.headers.get("Cache-Control")).toBeNull();
  });

  it("source maps > given any .map under / , /_expo or /assets > then 404 without touching assets", async () => {
    const { env: e, fake } = env({ ...SITE, "/_expo/static/js/web/entry-abc.js.map": { body: "{}", type: "application/json" } });
    for (const p of ["/index.js.map", "/_expo/static/js/web/entry-abc.js.map", "/assets/x.MAP"]) {
      expect((await handleRequest(get(p), e)).status).toBe(404);
    }
    expect(fake.seen).toEqual([]);
  });

  it("document > given routes > then file, dir index, .html, then the SPA shell, all with the enforced CSP", async () => {
    const { env: e } = env();
    const cases: Array<[string, string]> = [
      ["/home", "<html>home</html>"],
      ["/home/", "<html>home</html>"],
      ["/about", "<html>about</html>"],
      ["/brands/123", "<html>shell</html>"],
      ["/", "<html>shell</html>"],
    ];
    for (const [p, body] of cases) {
      const res = await handleRequest(get(p), e);
      expect({ p, status: res.status, body: await res.text() }).toEqual({ p, status: 200, body });
      expect(res.headers.get("Content-Security-Policy")).toBe(APP_CSP);
      expect(res.headers.get("Cache-Control")).toBe("no-cache");
      expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    }
  });

  it("document > given a root file the shell serves > then it carries the document headers like nginx's location /", async () => {
    const { env: e } = env();
    const res = await handleRequest(get("/favicon-32x32.png"), e);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("Content-Security-Policy")).toBe(APP_CSP);
  });

  it("candidates > given try_files > then the nginx order", () => {
    expect(documentCandidates("/home")).toEqual(["/home", "/home/index.html", "/home.html", "/index.html"]);
    expect(documentCandidates("/home/")).toEqual(["/home/index.html", "/home.html", "/index.html"]);
    expect(documentCandidates("/")).toEqual(["/index.html", "/index.html"]);
  });

  it("encoded file names > given an Expo font path with %40 > then assets are asked for the raw encoded name (no redirect loop)", async () => {
    const encoded = "/assets/__node_modules/%40expo-google-fonts/dm-sans/400Regular/DMSans_400Regular.abc.ttf";
    const { env: e, fake } = env({ ...SITE, [encoded]: { body: "ttf", type: "font/ttf" } });
    const res = await handleRequest(get(encoded), e);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(IMMUTABLE.cacheControl);
    expect(fake.seen).toEqual([encoded]);
  });

  it("paths > given encoded or doubled slashes > then they match like nginx; bad escapes are 400", async () => {
    expect(normalizePath("/sw%2Ejs")).toBe("/sw.js");
    expect(normalizePath("//terms")).toBe("/terms");
    expect(normalizePath("/%E0%A4%A")).toBeNull();
    const { env: e } = env();
    expect((await handleRequest(get("/%E0%A4%A"), e)).status).toBe(400);
  });
});

describe("edge worker > proxies", () => {
  it("auth helper > given /__/auth/handler > then Firebase's host with the raw path, no cf-* headers and the frame-only CSP", async () => {
    const upstream = vi.fn(async () => new Response("<html>firebase</html>", { status: 200, headers: { "Cache-Control": "public, max-age=60" } }));
    vi.stubGlobal("fetch", upstream);
    const { env: e } = env();
    const res = await handleRequest(
      get("/__/auth/handler?apiKey=k", { headers: { "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1", cookie: "a=b" } }),
      e,
    );
    const [target, init] = upstream.mock.calls[0] as unknown as [string, RequestInit];
    expect(target).toBe("https://gogocash-7518f.firebaseapp.com/__/auth/handler?apiKey=k");
    const sent = new Headers(init.headers);
    expect(sent.get("cf-connecting-ip")).toBeNull();
    expect(sent.get("x-forwarded-for")).toBe("198.51.100.1, 203.0.113.9");
    expect(init.redirect).toBe("manual");
    expect(res.headers.get("Content-Security-Policy")).toBe(AUTH_HELPER_CSP);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("auth helper > given a missing or invalid helper host > then 503 without any upstream call", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    for (const host of ["", "evil.com/x", "a b"]) {
      const { env: e } = env(SITE, { FIREBASE_HELPER_HOST: host });
      expect((await handleRequest(get("/__/auth/iframe"), e)).status).toBe(503);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("ingest > given static and event paths > then the matching PostHog upstream with the prefix replaced", async () => {
    const upstream = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", upstream);
    const { env: e } = env();
    await handleRequest(get("/ingest/static/array.js"), e);
    await handleRequest(get("/ingest/e/?ip=1&_=2", { method: "POST", body: "{}" }), e);
    const targets = upstream.mock.calls.map((call) => (call as unknown as [string])[0]);
    expect(targets).toEqual(["https://us-assets.i.posthog.com/static/array.js", "https://us.i.posthog.com/e/?ip=1&_=2"]);
  });

  it("ingest > given more than 1 MiB > then 413 without an upstream call", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const { env: e } = env();
    const declared = await handleRequest(get("/ingest/e/", { method: "POST", body: "x", headers: { "content-length": String(1024 * 1024 + 1) } }), e);
    expect(declared.status).toBe(413);
    const streamed = await handleRequest(get("/ingest/e/", { method: "POST", body: new Uint8Array(1024 * 1024 + 1) }), e);
    expect(streamed.status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("ingest > given the rate limiter refuses > then 503 like nginx's limit_req, keyed by client IP", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const limit = vi.fn(async () => ({ success: false }));
    const { env: e } = env(SITE, { INGEST_RATE_LIMITER: { limit } });
    const res = await handleRequest(get("/ingest/e/", { method: "POST", body: "{}", headers: { "cf-connecting-ip": "203.0.113.9" } }), e);
    expect(res.status).toBe(503);
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.9" });
    expect(upstream).not.toHaveBeenCalled();
  });
});
