import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { MAX_BODY_BYTES, proxySpecs } from "./proxy.ts";
import { PAGE_CSP } from "./routes.ts";
import workerDefault, { handle, type Env } from "./worker.ts";

const CANONICAL_ORIGIN = "https://app.gogocash.co";
const TEST_AUTH_HOST = "auth-helper.example.test";
const TEST_SHARE_HOST = "share-api.example.test";

const SPA_SHELL = "<!doctype html><html><body>spa-shell</body></html>";

function stripJsonc(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
    } else if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
    } else {
      out += ch;
    }
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function createHarness(options?: {
  assetFiles?: Record<
    string,
    { body: string; contentType: string; status?: number }
  >;
  assetMode?: "spa-fallback" | "404";
  upstream?: (req: Request) => Response | Promise<Response>;
}) {
  const assetCalls: Request[] = [];
  const upstreamCalls: Request[] = [];
  const files = options?.assetFiles ?? {};
  const mode = options?.assetMode ?? "spa-fallback";

  const env: Env = {
    FIREBASE_HELPER_HOST: TEST_AUTH_HOST,
    SHARE_API_HOST: TEST_SHARE_HOST,
    ASSETS: {
      async fetch(req: Request): Promise<Response> {
        assetCalls.push(req);
        const { pathname } = new URL(req.url);
        const exact = files[pathname];
        if (exact) {
          return new Response(exact.body, {
            status: exact.status ?? 200,
            headers: { "content-type": exact.contentType },
          });
        }
        if (mode === "404") {
          return new Response("Not Found", {
            status: 404,
            headers: { "content-type": "text/plain; charset=utf-8" },
          });
        }
        // Cloudflare Workers Assets with `not_found_handling: "single-page-application"`
        // returns 200 with index.html for any path without a matching static file.
        return new Response(SPA_SHELL, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    },
  };

  const send = async (req: Request): Promise<Response> => {
    upstreamCalls.push(req);
    if (options?.upstream) return options.upstream(req);
    return new Response("ok", { status: 200 });
  };

  return { env, send, assetCalls, upstreamCalls };
}

test("wrangler.jsonc W.2 config: main, ASSETS binding, run_worker_first, no routes/secrets, fail-closed .invalid vars", () => {
  const wranglerUrl = new URL("../wrangler.jsonc", import.meta.url);
  const tsconfigUrl = new URL("../tsconfig.json", import.meta.url);
  const wrangler = JSON.parse(
    stripJsonc(readFileSync(wranglerUrl, "utf8")),
  ) as {
    name?: string;
    main?: string;
    compatibility_date?: string;
    workers_dev?: boolean;
    preview_urls?: boolean;
    assets?: {
      directory?: string;
      binding?: string;
      run_worker_first?: boolean;
      not_found_handling?: string;
    };
    vars?: Record<string, string>;
    [key: string]: unknown;
  };
  const tsconfig = JSON.parse(
    stripJsonc(readFileSync(tsconfigUrl, "utf8")),
  ) as {
    compilerOptions?: { outDir?: string };
  };

  assert.equal(wrangler.name, "gogocash-customer-web");
  assert.equal(wrangler.main, `${tsconfig.compilerOptions?.outDir}/worker.js`);
  assert.equal(typeof wrangler.compatibility_date, "string");
  assert.equal(wrangler.workers_dev, false);
  assert.equal(wrangler.preview_urls, false);

  // Built worker entrypoint referenced by `main` exists and exports `fetch`.
  const entryUrl = new URL(`../${wrangler.main}`, import.meta.url);
  assert.equal(existsSync(entryUrl), true, `${wrangler.main} must exist`);
  assert.equal(typeof workerDefault.fetch, "function");

  assert.deepEqual(wrangler.assets, {
    directory: "../../apps/app/dist",
    binding: "ASSETS",
    run_worker_first: true,
    not_found_handling: "single-page-application",
  });

  // No deploy targets, account identifiers, or secrets in wrangler.jsonc.
  for (const forbidden of [
    "route",
    "routes",
    "account_id",
    "zone_id",
    "secret",
    "secrets",
    "custom_domain",
  ]) {
    assert.equal(forbidden in wrangler, false, `forbidden key ${forbidden}`);
  }

  // Only the two non-secret host placeholders with .invalid TLD.
  assert.deepEqual(Object.keys(wrangler.vars ?? {}).sort(), [
    "FIREBASE_HELPER_HOST",
    "SHARE_API_HOST",
  ]);
  for (const [k, v] of Object.entries(wrangler.vars ?? {})) {
    assert.match(v, /\.invalid$/, `${k} must stay .invalid fail-closed`);
  }
});

test("end-to-end proxy parity across all 7 proxy prefixes", async () => {
  const cases: Array<{
    path: string;
    expectedUpstream: string;
    expectedHost: string;
    cleared: string[];
    kept: Array<[string, string]>;
    extraResponseHeaders: Record<string, string>;
  }> = [
    {
      path: "/q/quest-42?ref=INV1",
      expectedUpstream: `https://${TEST_SHARE_HOST}/share/q/quest-42?ref=INV1`,
      expectedHost: TEST_SHARE_HOST,
      cleared: ["cookie", "cf-connecting-ip"],
      kept: [["referer", "https://app.gogocash.co/quests"]],
      extraResponseHeaders: {},
    },
    {
      path: "/s/shop-99?ref=INV2",
      expectedUpstream: `https://${TEST_SHARE_HOST}/share/s/shop-99?ref=INV2`,
      expectedHost: TEST_SHARE_HOST,
      cleared: ["cookie", "cf-connecting-ip"],
      kept: [["referer", "https://app.gogocash.co/shops"]],
      extraResponseHeaders: {},
    },
    {
      path: "/i/friend-7?utm_source=line",
      expectedUpstream: `https://${TEST_SHARE_HOST}/share/i/friend-7?utm_source=line`,
      expectedHost: TEST_SHARE_HOST,
      cleared: ["cookie", "cf-connecting-ip"],
      kept: [["referer", "https://app.gogocash.co/invite"]],
      extraResponseHeaders: {},
    },
    {
      path: "/share/og/quest-42.png?v=2",
      expectedUpstream: `https://${TEST_SHARE_HOST}/share/og/quest-42.png?v=2`,
      expectedHost: TEST_SHARE_HOST,
      cleared: ["cookie", "cf-connecting-ip"],
      kept: [["referer", "https://app.gogocash.co/q/quest-42"]],
      extraResponseHeaders: {},
    },
    {
      path: "/__/auth/handler?apiKey=test&mode=select",
      expectedUpstream: `https://${TEST_AUTH_HOST}/__/auth/handler?apiKey=test&mode=select`,
      expectedHost: TEST_AUTH_HOST,
      cleared: [],
      kept: [
        ["cookie", "session=abc"],
        ["referer", "https://app.gogocash.co/login"],
        ["cf-connecting-ip", "203.0.113.9"],
      ],
      extraResponseHeaders: {
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "strict-transport-security": "max-age=31536000; includeSubDomains",
        "content-security-policy":
          "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://line.me https://*.line.me",
      },
    },
    {
      path: "/ingest/e/?ip=1",
      expectedUpstream: "https://us.i.posthog.com/e/?ip=1",
      expectedHost: "us.i.posthog.com",
      cleared: ["cookie", "referer"],
      kept: [["cf-connecting-ip", "203.0.113.9"]],
      extraResponseHeaders: {},
    },
    {
      path: "/ingest/static/array.js?v=1",
      expectedUpstream: "https://us-assets.i.posthog.com/static/array.js?v=1",
      expectedHost: "us-assets.i.posthog.com",
      cleared: ["cookie", "referer"],
      kept: [["cf-connecting-ip", "203.0.113.9"]],
      extraResponseHeaders: {},
    },
  ];

  assert.equal(cases.length, proxySpecs.length);

  for (const c of cases) {
    const h = createHarness({
      upstream: () =>
        new Response("upstream-body", {
          status: 200,
          headers: { "x-upstream": "yes", connection: "keep-alive" },
        }),
    });
    const res = await handle(
      new Request(`${CANONICAL_ORIGIN}${c.path}`, {
        method: "GET",
        headers: {
          cookie: "session=abc",
          referer:
            c.kept.find(([k]) => k === "referer")?.[1] ??
            "https://app.gogocash.co/",
          "cf-connecting-ip": "203.0.113.9",
          "x-forwarded-for": "198.51.100.1",
        },
      }),
      h.env,
      h.send,
    );

    assert.equal(res.status, 200, c.path);
    assert.equal(await res.text(), "upstream-body", c.path);
    assert.equal(h.assetCalls.length, 0, c.path);
    assert.equal(h.upstreamCalls.length, 1, c.path);

    const out = h.upstreamCalls[0]!;
    assert.equal(out.url, c.expectedUpstream, c.path);
    assert.equal(new URL(out.url).host, c.expectedHost, c.path);
    assert.equal(out.redirect, "manual", c.path);
    assert.equal(
      out.headers.get("x-forwarded-for"),
      "198.51.100.1, 203.0.113.9",
      c.path,
    );

    for (const hdr of c.cleared) {
      assert.equal(out.headers.get(hdr), null, `${c.path} cleared ${hdr}`);
    }
    for (const [hdr, val] of c.kept) {
      assert.equal(out.headers.get(hdr), val, `${c.path} kept ${hdr}`);
    }

    assert.equal(res.headers.get("connection"), null, c.path);
    assert.equal(res.headers.get("x-upstream"), "yes", c.path);
    if (Object.keys(c.extraResponseHeaders).length === 0) {
      assert.equal(res.headers.get("cache-control"), null, c.path);
      assert.equal(res.headers.get("content-security-policy"), null, c.path);
      assert.equal(res.headers.get("x-content-type-options"), null, c.path);
    } else {
      for (const [k, v] of Object.entries(c.extraResponseHeaders)) {
        assert.equal(res.headers.get(k), v, `${c.path} res header ${k}`);
      }
    }
  }

  // Verify 1 MiB body cap on PostHog /ingest/ routes.
  const h = createHarness();
  const overLimit = await handle(
    new Request(`${CANONICAL_ORIGIN}/ingest/e/`, {
      method: "POST",
      body: new Uint8Array(MAX_BODY_BYTES + 1),
    }),
    h.env,
    h.send,
  );
  assert.equal(overLimit.status, 413);
  assert.equal(h.upstreamCalls.length, 0);
});

test("missing trailing-slash 301s across all 7 proxy prefixes", async () => {
  const slashCases: Array<[from: string, to: string, authHeaders: boolean]> = [
    ["/q", "/q/", false],
    ["/q?ref=ABC", "/q/?ref=ABC", false],
    ["/s", "/s/", false],
    ["/s?ref=XYZ", "/s/?ref=XYZ", false],
    ["/i", "/i/", false],
    ["/i?code=1", "/i/?code=1", false],
    ["/share/og", "/share/og/", false],
    ["/share/og?v=2", "/share/og/?v=2", false],
    ["/__/auth", "/__/auth/", true],
    ["/__/auth?mode=select", "/__/auth/?mode=select", true],
    ["/ingest", "/ingest/", false],
    ["/ingest?ip=1", "/ingest/?ip=1", false],
    ["/ingest/static", "/ingest/static/", false],
    ["/ingest/static?v=1", "/ingest/static/?v=1", false],
  ];

  for (const [from, to, authHeaders] of slashCases) {
    const h = createHarness();
    const res = await handle(
      new Request(`${CANONICAL_ORIGIN}${from}`),
      h.env,
      h.send,
    );
    assert.equal(res.status, 301, from);
    assert.equal(res.headers.get("location"), to, from);
    assert.equal(h.assetCalls.length, 0, from);
    assert.equal(h.upstreamCalls.length, 0, from);
    if (authHeaders) {
      assert.equal(res.headers.get("cache-control"), "no-store", from);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", from);
      assert.equal(
        res.headers.get("strict-transport-security"),
        "max-age=31536000; includeSubDomains",
        from,
      );
      assert.match(
        res.headers.get("content-security-policy") ?? "",
        /frame-ancestors/,
        from,
      );
    } else {
      assert.equal(res.headers.get("cache-control"), null, from);
      assert.equal(res.headers.get("content-security-policy"), null, from);
    }
  }
});

test("beta host 308 and legacy legal 301 redirects", async () => {
  const betaCases: Array<[url: string, location: string]> = [
    ["https://beta.gogocash.co/", "https://app.gogocash.co/"],
    [
      "https://beta.gogocash.co/shop/lazada?ref=1",
      "https://app.gogocash.co/shop/lazada?ref=1",
    ],
    [
      "https://BETA.gogocash.co:8443/q?ref=1",
      "https://app.gogocash.co/q?ref=1",
    ],
    [
      "https://beta.gogocash.co/privacy-policy",
      "https://app.gogocash.co/privacy-policy",
    ],
    [
      "https://beta.gogocash.co/a%2Fb//c?x=%7B",
      "https://app.gogocash.co/a%2Fb//c?x=%7B",
    ],
  ];
  for (const [url, location] of betaCases) {
    const h = createHarness();
    const res = await handle(new Request(url), h.env, h.send);
    assert.equal(res.status, 308, url);
    assert.equal(res.headers.get("location"), location, url);
    assert.equal(h.assetCalls.length, 0, url);
    assert.equal(h.upstreamCalls.length, 0, url);
  }

  // Bad request targets on beta host still return 400 before redirecting.
  {
    const h = createHarness();
    const res = await handle(
      new Request("https://beta.gogocash.co/bad%zz"),
      h.env,
      h.send,
    );
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("location"), null);
  }

  const legalCases: Array<[from: string, to: string]> = [
    ["/privacy-policy", "/privacy-notice"],
    ["/term-of-use", "/terms-of-service"],
    ["/terms", "/terms-of-service"],
  ];
  for (const [from, to] of legalCases) {
    const h = createHarness();
    const res = await handle(
      new Request(`${CANONICAL_ORIGIN}${from}`),
      h.env,
      h.send,
    );
    assert.equal(res.status, 301, from);
    assert.equal(res.headers.get("location"), to, from);
    assert.equal(h.assetCalls.length, 0, from);
    assert.equal(h.upstreamCalls.length, 0, from);
  }
});

test("exact-404 files never fall back to SPA HTML and return 404 with nosniff", async () => {
  const exact404Paths = [
    "/.well-known/assetlinks.json",
    "/.well-known/apple-app-site-association",
    "/.well-known/api-catalog",
    "/.well-known/agent-skills/index.json",
    "/.well-known/agent-skills/gogocash/SKILL.md",
    "/.well-known/unknown-file",
    "/robots.txt",
    "/ads.txt",
    "/app-ads.txt",
    "/sw.js",
    "/favicon.ico",
    "/site.webmanifest",
    "/llms.txt",
    "/sitemap.md",
    "/skills.md",
    "/auth.md",
    "/rss.xml",
    "/sitemap.xml",
    "/_expo/static/js/missing.js",
    "/assets/missing.png",
    "/assets/missing.ttf",
  ];

  for (const assetMode of ["spa-fallback", "404"] as const) {
    for (const p of exact404Paths) {
      const h = createHarness({ assetMode });
      const res = await handle(
        new Request(`${CANONICAL_ORIGIN}${p}`),
        h.env,
        h.send,
      );
      assert.equal(res.status, 404, `${p} (${assetMode})`);
      assert.equal(
        res.headers.get("x-content-type-options"),
        "nosniff",
        `${p} (${assetMode})`,
      );
      assert.equal(
        res.headers.get("cache-control"),
        null,
        `${p} (${assetMode})`,
      );
      assert.equal(res.headers.get("expires"), null, `${p} (${assetMode})`);
      assert.equal(
        res.headers.get("content-security-policy"),
        null,
        `${p} (${assetMode})`,
      );
      assert.doesNotMatch(
        res.headers.get("content-type") ?? "",
        /html/i,
        `${p} (${assetMode})`,
      );
      const body = await res.text();
      assert.equal(body, "Not Found\n", `${p} (${assetMode})`);
    }
  }

  // When present (non-HTML asset), those files answer 200 with their expected cache & security headers.
  const present = createHarness({
    assetFiles: {
      "/robots.txt": {
        body: "User-agent: *\nAllow: /\n",
        contentType: "text/plain; charset=utf-8",
      },
      "/ads.txt": {
        body: "google.com, pub-1, DIRECT\n",
        contentType: "text/plain",
      },
      "/sw.js": {
        body: "self.addEventListener('push', () => {});",
        contentType: "application/javascript",
      },
      "/.well-known/apple-app-site-association": {
        body: '{"applinks":{}}',
        contentType: "application/json",
      },
    },
  });
  for (const p of [
    "/robots.txt",
    "/ads.txt",
    "/sw.js",
    "/.well-known/apple-app-site-association",
  ]) {
    const res = await handle(
      new Request(`${CANONICAL_ORIGIN}${p}`),
      present.env,
      present.send,
    );
    assert.equal(res.status, 200, p);
    assert.equal(res.headers.get("cache-control"), "no-cache", p);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", p);
  }
});

test("internal /_md/ tree and .map source maps are blocked at 404 without hitting ASSETS", async () => {
  for (const p of [
    "/_md/",
    "/_md/index.md",
    "/_md/faqs.md",
    "/_md/nested/doc.md",
  ]) {
    const h = createHarness();
    const res = await handle(
      new Request(`${CANONICAL_ORIGIN}${p}`),
      h.env,
      h.send,
    );
    assert.equal(res.status, 404, p);
    assert.equal(h.assetCalls.length, 0, p);
    assert.equal(h.upstreamCalls.length, 0, p);
    assert.equal(res.headers.get("vary"), "Accept", p);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", p);
    assert.equal(res.headers.get("cache-control"), null, p);
    assert.equal(res.headers.get("content-security-policy"), null, p);
    assert.equal(await res.text(), "Not Found\n", p);
  }

  for (const p of [
    "/app.js.map",
    "/_expo/static/js/app.js.map",
    "/assets/x.MAP",
  ]) {
    const h = createHarness();
    const res = await handle(
      new Request(`${CANONICAL_ORIGIN}${p}`),
      h.env,
      h.send,
    );
    assert.equal(res.status, 404, p);
    assert.equal(h.assetCalls.length, 0, p);
    assert.equal(h.upstreamCalls.length, 0, p);
  }
});

test("SPA HTML security and cache headers on canonical pages", async () => {
  for (const p of ["/", "/shops", "/shop/lazada", "/missing-client-route"]) {
    const h = createHarness();
    const res = await handle(
      new Request(`${CANONICAL_ORIGIN}${p}`),
      h.env,
      h.send,
    );
    assert.equal(res.status, 200, p);
    assert.equal(await res.text(), SPA_SHELL, p);
    assert.equal(res.headers.get("cache-control"), "no-cache", p);
    assert.equal(res.headers.get("content-security-policy"), PAGE_CSP, p);
    assert.equal(
      res.headers.get("strict-transport-security"),
      "max-age=31536000; includeSubDomains",
      p,
    );
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", p);
    assert.equal(
      res.headers.get("referrer-policy"),
      "strict-origin-when-cross-origin",
      p,
    );
    assert.equal(
      res.headers.get("link"),
      '</.well-known/api-catalog>; rel="api-catalog", <https://docs.gogocash.co/>; rel="service-doc", </llms.txt>; rel="describedby"; type="text/plain"',
      p,
    );
    assert.equal(res.headers.get("vary"), "Accept", p);
  }

  // Non-safe asset status drops Cache-Control while keeping all `always` security headers.
  const errHarness = createHarness({
    assetFiles: {
      "/": {
        body: "err",
        contentType: "text/html; charset=utf-8",
        status: 500,
      },
    },
  });
  const errRes = await handle(
    new Request(`${CANONICAL_ORIGIN}/`),
    errHarness.env,
    errHarness.send,
  );
  assert.equal(errRes.status, 500);
  assert.equal(errRes.headers.get("cache-control"), null);
  assert.equal(errRes.headers.get("content-security-policy"), PAGE_CSP);
  assert.equal(errRes.headers.get("x-content-type-options"), "nosniff");
});

test("default Worker export works end-to-end and fails closed with .invalid vars", async () => {
  const wranglerUrl = new URL("../wrangler.jsonc", import.meta.url);
  const wrangler = JSON.parse(
    stripJsonc(readFileSync(wranglerUrl, "utf8")),
  ) as {
    vars: { FIREBASE_HELPER_HOST: string; SHARE_API_HOST: string };
  };
  const baseEnv: Env = {
    FIREBASE_HELPER_HOST: wrangler.vars.FIREBASE_HELPER_HOST,
    SHARE_API_HOST: wrangler.vars.SHARE_API_HOST,
    ASSETS: {
      async fetch(): Promise<Response> {
        return new Response(SPA_SHELL, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    },
  };

  // SPA route works via default export.
  const spa = await workerDefault.fetch(
    new Request(`${CANONICAL_ORIGIN}/`),
    baseEnv,
  );
  assert.equal(spa.status, 200);
  assert.equal(spa.headers.get("content-security-policy"), PAGE_CSP);

  // Missing exact-404 file does not leak SPA shell.
  const robots = await workerDefault.fetch(
    new Request(`${CANONICAL_ORIGIN}/robots.txt`),
    baseEnv,
  );
  assert.equal(robots.status, 404);
  assert.equal(robots.headers.get("x-content-type-options"), "nosniff");

  // Unconfigured .invalid proxy vars fail closed with 502 (never resolves externally).
  const share = await workerDefault.fetch(
    new Request(`${CANONICAL_ORIGIN}/q/abc`),
    baseEnv,
  );
  assert.equal(share.status, 502);
  const auth = await workerDefault.fetch(
    new Request(`${CANONICAL_ORIGIN}/__/auth/handler`),
    baseEnv,
  );
  assert.equal(auth.status, 502);
  assert.equal(auth.headers.get("cache-control"), "no-store");
});

test("runtime parity: explicit Content-Type, markdown negotiation, and /__/auth/ Cache-Control replacement", async () => {
  const h = createHarness({
    assetFiles: {
      "/.well-known/apple-app-site-association": {
        body: '{"applinks":{}}',
        contentType: "application/octet-stream",
      },
      "/.well-known/api-catalog": {
        body: '{"linkset":[]}',
        contentType: "text/plain",
      },
      "/.well-known/x.txt": {
        body: "plain-text",
        contentType: "text/plain; charset=utf-8",
      },
      "/_md/index.md": {
        body: "# GoGoCash Home\n",
        contentType: "text/plain",
      },
      "/_md/faqs.md": {
        body: "# FAQs\n",
        contentType: "application/octet-stream",
      },
    },
    upstream: (req) => {
      if (new URL(req.url).pathname.startsWith("/__/auth/")) {
        return new Response("<html>auth</html>", {
          status: 200,
          headers: {
            "cache-control": "public, max-age=1800",
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": "default-src 'self'",
          },
        });
      }
      return new Response("ok", { status: 200 });
    },
  });

  // 1. Explicit Content-Type parity for AASA, api-catalog, and extensioned /.well-known/x.txt.
  const aasa = await handle(
    new Request(`${CANONICAL_ORIGIN}/.well-known/apple-app-site-association`),
    h.env,
    h.send,
  );
  assert.equal(aasa.status, 200);
  assert.equal(aasa.headers.get("content-type"), "application/json");
  assert.equal(aasa.headers.get("cache-control"), "no-cache");
  assert.equal(aasa.headers.get("x-content-type-options"), "nosniff");

  const apiCatalog = await handle(
    new Request(`${CANONICAL_ORIGIN}/.well-known/api-catalog`),
    h.env,
    h.send,
  );
  assert.equal(apiCatalog.status, 200);
  assert.equal(
    apiCatalog.headers.get("content-type"),
    "application/linkset+json",
  );

  const xTxt = await handle(
    new Request(`${CANONICAL_ORIGIN}/.well-known/x.txt`),
    h.env,
    h.send,
  );
  assert.equal(xTxt.status, 200);
  assert.equal(xTxt.headers.get("content-type"), "text/plain; charset=utf-8");

  // 2. Markdown negotiation parity (hit, q=0, miss -> SPA fallback, multi-segment -> SPA, public /_md/ -> 404).
  const mdHome = await handle(
    new Request(`${CANONICAL_ORIGIN}/`, {
      headers: { accept: "text/markdown" },
    }),
    h.env,
    h.send,
  );
  assert.equal(mdHome.status, 200);
  assert.equal(await mdHome.text(), "# GoGoCash Home\n");
  assert.equal(
    mdHome.headers.get("content-type"),
    "text/markdown; charset=utf-8",
  );
  assert.equal(mdHome.headers.get("cache-control"), "no-cache");
  assert.equal(mdHome.headers.get("vary"), "Accept");
  assert.equal(mdHome.headers.get("x-content-type-options"), "nosniff");
  assert.equal(mdHome.headers.get("content-security-policy"), null);
  assert.equal(mdHome.headers.get("strict-transport-security"), null);
  assert.equal(mdHome.headers.get("link"), null);
  assert.equal(mdHome.headers.get("referrer-policy"), null);

  const mdQ0 = await handle(
    new Request(`${CANONICAL_ORIGIN}/faqs/`, {
      headers: { accept: "text/markdown;q=0" },
    }),
    h.env,
    h.send,
  );
  assert.equal(mdQ0.status, 200);
  assert.equal(await mdQ0.text(), "# FAQs\n");
  assert.equal(
    mdQ0.headers.get("content-type"),
    "text/markdown; charset=utf-8",
  );

  const mdMiss = await handle(
    new Request(`${CANONICAL_ORIGIN}/unknown-page`, {
      headers: { accept: "text/markdown" },
    }),
    h.env,
    h.send,
  );
  assert.equal(mdMiss.status, 200);
  assert.equal(await mdMiss.text(), SPA_SHELL);
  assert.equal(mdMiss.headers.get("content-security-policy"), PAGE_CSP);

  const mdMulti = await handle(
    new Request(`${CANONICAL_ORIGIN}/shop/lazada`, {
      headers: { accept: "text/markdown" },
    }),
    h.env,
    h.send,
  );
  assert.equal(mdMulti.status, 200);
  assert.equal(await mdMulti.text(), SPA_SHELL);
  assert.equal(mdMulti.headers.get("content-security-policy"), PAGE_CSP);

  const mdDirect = await handle(
    new Request(`${CANONICAL_ORIGIN}/_md/faqs.md`, {
      headers: { accept: "text/markdown" },
    }),
    h.env,
    h.send,
  );
  assert.equal(mdDirect.status, 404);

  // 3. /__/auth/ replaces upstream Firebase Cache-Control: public, max-age=1800 with strictly no-store.
  const auth = await handle(
    new Request(`${CANONICAL_ORIGIN}/__/auth/handler?mode=select`),
    h.env,
    h.send,
  );
  assert.equal(auth.status, 200);
  assert.equal(auth.headers.get("cache-control"), "no-store");
  assert.deepEqual(auth.headers.getSetCookie?.() ?? [], []);
  assert.equal(auth.headers.get("x-content-type-options"), "nosniff");
  assert.match(
    auth.headers.get("content-security-policy") ?? "",
    /frame-ancestors/,
  );
});
