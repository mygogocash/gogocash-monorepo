import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cacheKeyForRequest,
  cacheTierForRule,
  isCacheableEdgeResponse,
  type CacheLike,
} from "./cache.ts";
import { resolveNormalizedLocation } from "./routes.ts";
import { handle, type Env } from "./worker.ts";

class MemoryEdgeCache implements CacheLike {
  readonly store = new Map<string, Response>();
  matches = 0;
  puts = 0;

  private key(req: Request): string {
    return `${req.url}|ae=${req.headers.get("accept-encoding") ?? ""}`;
  }

  async match(req: Request): Promise<Response | undefined> {
    this.matches++;
    return this.store.get(this.key(req))?.clone();
  }

  async put(req: Request, res: Response): Promise<void> {
    this.puts++;
    this.store.set(this.key(req), res.clone());
  }
}

test("cacheTierForRule classifies immutable, public-short, and bypass routes", () => {
  assert.equal(
    cacheTierForRule(resolveNormalizedLocation("/_expo/static/js/app.js")!),
    "immutable-hashed",
  );
  assert.equal(
    cacheTierForRule(resolveNormalizedLocation("/assets/logo.png")!),
    "immutable-hashed",
  );
  assert.equal(
    cacheTierForRule(resolveNormalizedLocation("/favicon.ico")!),
    "public-short",
  );
  for (const path of [
    "/home",
    "/sw.js",
    "/.well-known/assetlinks.json",
    "/robots.txt",
    "/__/auth/handler",
    "/ingest/e/",
    "/q/abc",
    "/terms",
    "/secret.map",
  ]) {
    assert.equal(
      cacheTierForRule(resolveNormalizedLocation(path)!),
      "bypass",
      path,
    );
  }
});

test("isCacheableEdgeResponse rejects non-200, Set-Cookie, Authorization, Range, and no-cache", () => {
  const rule = resolveNormalizedLocation("/_expo/static/js/app.js")!;
  const get = new Request("https://app.example.test/_expo/static/js/app.js");
  assert.equal(
    isCacheableEdgeResponse(
      get,
      rule,
      new Response("ok", {
        status: 200,
        headers: { "cache-control": "max-age=31536000, public, immutable" },
      }),
    ),
    true,
  );
  assert.equal(
    isCacheableEdgeResponse(
      get,
      rule,
      new Response("err", {
        status: 500,
        headers: { "cache-control": "public, max-age=31536000" },
      }),
    ),
    false,
  );
  assert.equal(
    isCacheableEdgeResponse(
      get,
      rule,
      new Response("ok", {
        status: 200,
        headers: {
          "cache-control": "public, max-age=31536000",
          "set-cookie": "s=1",
        },
      }),
    ),
    false,
  );
  assert.equal(
    isCacheableEdgeResponse(
      new Request("https://app.example.test/_expo/static/js/app.js", {
        headers: { range: "bytes=0-10" },
      }),
      rule,
      new Response("ok", {
        status: 200,
        headers: { "cache-control": "public, max-age=31536000" },
      }),
    ),
    false,
  );
  assert.equal(
    isCacheableEdgeResponse(
      get,
      rule,
      new Response("ok", {
        status: 200,
        headers: { "cache-control": "no-cache" },
      }),
    ),
    false,
  );
});

test("cacheKeyForRequest keeps Accept-Encoding and drops Cookie/Authorization", () => {
  const req = new Request("https://app.example.test/_expo/a.js?v=1", {
    headers: {
      "accept-encoding": "br, gzip",
      cookie: "sid=secret",
      authorization: "Bearer secret",
    },
  });
  const key = cacheKeyForRequest(req, "/_expo/a.js", "/_expo/a.js?v=1");
  assert.equal(key.url, "https://app.example.test/_expo/a.js?v=1");
  assert.equal(key.headers.get("accept-encoding"), "br, gzip");
  assert.equal(key.headers.get("cookie"), null);
  assert.equal(key.headers.get("authorization"), null);
});

test("handle uses caches.default for immutable assets, respects ETag 304, and bypasses HTML/auth", async () => {
  let assetCalls = 0;
  const env: Env = {
    FIREBASE_HELPER_HOST: "auth.example.test",
    SHARE_API_HOST: "share.example.test",
    ASSETS: {
      async fetch(req) {
        assetCalls++;
        const url = new URL(req.url);
        if (url.pathname.startsWith("/_expo/")) {
          const isBr = (req.headers.get("accept-encoding") ?? "").includes(
            "br",
          );
          return new Response(isBr ? "br-bytes" : "plain-bytes", {
            status: 200,
            headers: {
              "content-type": "application/javascript",
              etag: isBr ? '"br-1"' : '"plain-1"',
            },
          });
        }
        return new Response("<html></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
    },
  };
  const cache = new MemoryEdgeCache();
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      pending.push(p);
    },
  };

  // 1. Cache miss -> ASSETS -> cache.put
  const r1 = await handle(
    new Request("https://app.example.test/_expo/static/js/app.js"),
    env,
    undefined,
    { cache, ctx },
  );
  await Promise.all(pending);
  assert.equal(r1.status, 200);
  assert.equal(await r1.text(), "plain-bytes");
  assert.equal(assetCalls, 1);
  assert.equal(cache.puts, 1);

  // 2. Cache hit -> zero ASSETS calls
  const r2 = await handle(
    new Request("https://app.example.test/_expo/static/js/app.js"),
    env,
    undefined,
    { cache, ctx },
  );
  assert.equal(r2.status, 200);
  assert.equal(await r2.text(), "plain-bytes");
  assert.equal(assetCalls, 1);

  // 3. Conditional hit -> 304 Not Modified from cache
  const r3 = await handle(
    new Request("https://app.example.test/_expo/static/js/app.js", {
      headers: { "if-none-match": '"plain-1"' },
    }),
    env,
    undefined,
    { cache, ctx },
  );
  assert.equal(r3.status, 304);
  assert.equal(await r3.text(), "");
  assert.equal(assetCalls, 1);

  // 4. Separate Accept-Encoding variant -> misses plain slot and caches br slot
  const r4 = await handle(
    new Request("https://app.example.test/_expo/static/js/app.js", {
      headers: { "accept-encoding": "br" },
    }),
    env,
    undefined,
    { cache, ctx },
  );
  await Promise.all(pending);
  assert.equal(await r4.text(), "br-bytes");
  assert.equal(assetCalls, 2);
  assert.equal(cache.puts, 2);

  // 5. HTML page (no-cache) never queries or populates edge cache
  const matchesBefore = cache.matches;
  const putsBefore = cache.puts;
  const page = await handle(
    new Request("https://app.example.test/home"),
    env,
    undefined,
    { cache, ctx },
  );
  assert.equal(page.status, 200);
  assert.equal(cache.matches, matchesBefore);
  assert.equal(cache.puts, putsBefore);
});

test("handle fails open to ASSETS when cache.match or cache.put rejects", async () => {
  const brokenCache: CacheLike = {
    async match() {
      throw new Error("cache down");
    },
    async put() {
      throw new Error("cache write down");
    },
  };
  const env: Env = {
    FIREBASE_HELPER_HOST: "auth.example.test",
    SHARE_API_HOST: "share.example.test",
    ASSETS: {
      async fetch() {
        return new Response("asset-ok", {
          status: 200,
          headers: { "content-type": "application/javascript" },
        });
      },
    },
  };
  const res = await handle(
    new Request("https://app.example.test/_expo/static/js/app.js"),
    env,
    undefined,
    { cache: brokenCache },
  );
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "asset-ok");
});
