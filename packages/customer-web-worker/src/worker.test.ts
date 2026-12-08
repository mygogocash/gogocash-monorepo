import assert from "node:assert/strict";
import { test } from "node:test";
import { contentTypeForRule } from "./headers.ts";
import {
  markdownVariantPath,
  PAGE_CSP,
  resolveNormalizedLocation,
} from "./routes.ts";
import { handle, rawTargetOf, type Env } from "./worker.ts";

interface Calls {
  assets: Request[];
  upstream: Request[];
}

function setup(upstream?: (r: Request) => Promise<Response> | Response) {
  const calls: Calls = { assets: [], upstream: [] };
  const env: Env = {
    FIREBASE_HELPER_HOST: "auth.example.test",
    SHARE_API_HOST: "share.example.test",
    ASSETS: {
      async fetch(r) {
        calls.assets.push(r);
        return new Response("<asset>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      },
    },
  };
  const fetchStub = async (r: Request): Promise<Response> => {
    calls.upstream.push(r);
    return upstream ? upstream(r) : new Response("upstream", { status: 200 });
  };
  return { calls, env, fetchStub };
}

// A request whose `url` is exactly this string. The runtime serialises a real
// URL before the Worker sees it, so a request like this cannot arrive; it is
// here to prove the handler refuses it anyway.
function forced(url: string, init?: RequestInit): Request {
  const r = new Request("https://app.example.test/", init);
  Object.defineProperty(r, "url", { value: url });
  return r;
}

const H = "https://app.example.test";

async function run(request: Request, s = setup()) {
  const res = await handle(request, s.env, s.fetchStub);
  return { res, calls: s.calls };
}

// ------------------------------------------------------ condition 1: 400 ---

test("a target nginx refuses answers 400 and never reaches assets or an upstream", async () => {
  const bad = [
    "/a%zz",
    "/%",
    "/a%0",
    "/a%00b",
    "/ingest/%zz",
    "/q/%00",
    "/__/auth/%G1",
    "/terms%zz",
  ];
  for (const p of bad) {
    const { res, calls } = await run(new Request(`${H}${p}`));
    assert.equal(res.status, 400, p);
    assert.equal(calls.assets.length, 0, p);
    assert.equal(calls.upstream.length, 0, p);
    assert.equal(res.headers.get("location"), null, p);
  }
});

test("the 400 comes before every redirect, the beta host included", async () => {
  for (const p of ["/a%zz", "/privacy-policy%zz", "/ingest%00", "/%"]) {
    const res = (await run(new Request(`https://beta.gogocash.co${p}`))).res;
    assert.equal(res.status, 400, p);
    assert.equal(res.headers.get("location"), null, p);
  }
});

test("a path the handler refuses is refused whatever the method", async () => {
  for (const method of ["GET", "POST", "HEAD", "OPTIONS", "DELETE"]) {
    const { res } = await run(new Request(`${H}/a%zz`, { method }));
    assert.equal(res.status, 400, method);
  }
});

// ------------------------------------------------- condition 2: raw path ---

test("rawTargetOf takes the target from the serialised URL, path and query as they stand", () => {
  assert.equal(rawTargetOf("https://h.test/a/b?c=1&d=%2F"), "/a/b?c=1&d=%2F");
  assert.equal(rawTargetOf("https://h.test:8443/"), "/");
  assert.equal(rawTargetOf("https://h.test"), "/");
  assert.equal(rawTargetOf("https://h.test/a#frag"), "/a");
  assert.equal(rawTargetOf("https://h.test//a//b"), "//a//b");
  assert.equal(rawTargetOf("https://u:p@h.test/a"), "/a");
  assert.equal(rawTargetOf("not a url"), undefined);
});

test("what a Worker can see: nginx inputs the URL parser has not changed are handled like nginx", async () => {
  // A bad escape, a NUL, a doubled slash and a %2F survive the parser.
  assert.equal(new Request(`${H}/a%zz`).url, `${H}/a%zz`);
  assert.equal(new Request(`${H}/a%00`).url, `${H}/a%00`);
  assert.equal(new Request(`${H}/ingest//x`).url, `${H}/ingest//x`);
  assert.equal(new Request(`${H}/a%2Fb`).url, `${H}/a%2Fb`);
  // A decoded slash can still end a prefix match, as in nginx: /q%2Fabc is /q/abc.
  const s = setup();
  await handle(new Request(`${H}/q%2Fabc`), s.env, s.fetchStub);
  assert.equal(
    s.calls.upstream[0]!.url,
    "https://share.example.test/share/q/abc",
  );
});

test("a literal or %2e dot segment is resolved before the Worker, and nginx resolves it too", async () => {
  for (const p of [
    "/x/../ingest/e/",
    "/ingest/%2e%2e/ingest/e/",
    "/ingest/%2E/e/",
  ]) {
    const s = setup();
    await handle(new Request(`${H}${p}`), s.env, s.fetchStub);
    assert.equal(s.calls.upstream.length, 1, p);
    assert.match(
      s.calls.upstream[0]!.url,
      /^https:\/\/us\.i\.posthog\.com\//,
      p,
    );
  }
  // Pinned: the URL parser already turned these into /terms.
  assert.equal(new Request(`${H}/x/%2e%2e/terms`).url, `${H}/terms`);
});

test("LIMIT, pinned: a backslash is a slash by the time the Worker sees it (nginx keeps it as a byte)", async () => {
  assert.equal(new Request(`${H}/ingest\\e`).url, `${H}/ingest/e`);
  const s = setup();
  await handle(new Request(`${H}/ingest\\e`), s.env, s.fetchStub);
  // nginx would serve the SPA shell for the path `/ingest\e`; the Worker proxies.
  assert.equal(s.calls.upstream.length, 1);
  assert.equal(s.calls.assets.length, 0);
});

test("LIMIT, pinned: `..` above the root is clamped before the Worker (nginx answers 400)", async () => {
  assert.equal(new Request(`${H}/../terms`).url, `${H}/terms`);
  const { res } = await run(new Request(`${H}/../terms`));
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "/terms-of-service");
});

test("LIMIT, pinned: a raw space, tab, CR or LF is encoded or dropped before the Worker", () => {
  assert.equal(new Request(`${H}/a b`).url, `${H}/a%20b`);
  assert.equal(new Request(`${H}/a\tb`).url, `${H}/ab`);
  assert.equal(new Request(`${H}/a\nb`).url, `${H}/ab`);
  assert.equal(new Request(`${H}/a?q=b c`).url, `${H}/a?q=b%20c`);
});

test("LIMIT, pinned: host case and a default port are normalised before the Worker; a fragment stays in Node's url and rawTargetOf drops it", () => {
  assert.equal(new Request("https://APP.example.test:443/a").url, `${H}/a`);
  assert.equal(rawTargetOf(new Request(`${H}/a#f`).url), "/a");
});

// ------------------------------------------- condition 3: above U+00FF ---

test("a target with a character above U+00FF is refused with 400 before any header is built", async () => {
  for (const host of ["app.example.test", "beta.gogocash.co"]) {
    for (const target of ["/€", "/terms€", "/a?q=\u{1F600}", "/ingest/Ł"]) {
      const { res, calls } = await run(forced(`https://${host}${target}`));
      assert.equal(res.status, 400, `${host}${target}`);
      assert.equal(res.headers.get("location"), null);
      assert.equal(calls.assets.length + calls.upstream.length, 0);
    }
  }
  assert.equal(rawTargetOf("https://h.test/€"), undefined);
});

test("a byte in U+0080 to U+00FF is refused too: it cannot arrive, and a header must stay ASCII", async () => {
  const { res } = await run(forced("https://beta.gogocash.co/café"));
  assert.equal(res.status, 400);
});

test("a real request with a non-ASCII path is percent-encoded by the runtime and served", async () => {
  const request = new Request(`${H}/café/€`);
  assert.equal(request.url, `${H}/caf%C3%A9/%E2%82%AC`);
  const { res, calls } = await run(request);
  assert.equal(res.status, 200);
  assert.equal(calls.assets.length, 1);
  const beta = await run(new Request("https://beta.gogocash.co/café"));
  assert.equal(beta.res.status, 308);
  assert.equal(
    beta.res.headers.get("location"),
    "https://app.gogocash.co/caf%C3%A9",
  );
});

// ------------------------------------------------------ condition 4: order ---

test("order: 400 first, then the beta host, then the location redirects", async () => {
  const beta = await run(new Request("https://beta.gogocash.co/terms?a=1"));
  assert.equal(beta.res.status, 308);
  assert.equal(
    beta.res.headers.get("location"),
    "https://app.gogocash.co/terms?a=1",
  );
  // The beta redirect wins over a location redirect, as a server rewrite does.
  const web = await run(new Request(`${H}/terms?a=1`));
  assert.equal(web.res.status, 301);
  assert.equal(web.res.headers.get("location"), "/terms-of-service");
  // The host is taken without its port and case.
  const port = await run(new Request("https://BETA.gogocash.co:8443/x"));
  assert.equal(port.res.status, 308);
  // The beta host does not proxy either.
  const ingest = await run(new Request("https://beta.gogocash.co/ingest/e/"));
  assert.equal(ingest.res.status, 308);
  assert.equal(ingest.calls.upstream.length, 0);
});

test("the beta redirect keeps the raw target byte for byte", async () => {
  const { res } = await run(
    new Request("https://beta.gogocash.co/a%2Fb//c?x=%7B&y=1"),
  );
  assert.equal(
    res.headers.get("location"),
    "https://app.gogocash.co/a%2Fb//c?x=%7B&y=1",
  );
  // No header, and no body from our headers, on a plain redirect.
  assert.equal(res.headers.get("content-security-policy"), null);
});

test("the missing-slash redirect is relative and keeps the query", async () => {
  const { res, calls } = await run(new Request(`${H}/ingest?x=1`));
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "/ingest/?x=1");
  assert.equal(calls.upstream.length, 0);
  const q = await run(new Request(`${H}/q`));
  assert.equal(q.res.headers.get("location"), "/q/");
});

test("the missing-slash redirect for /__/auth gets the headers nginx adds with `always`", async () => {
  const { res } = await run(new Request(`${H}/__/auth`));
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "/__/auth/");
  assert.equal(res.headers.get("cache-control"), "no-store");
});

// ------------------------------------------------------------- proxying ---

test("/ingest/ goes through the injected fetch with the prefix, Cookie and Referer gone", async () => {
  const s = setup();
  const res = await handle(
    new Request(`${H}/ingest/e/?v=1`, {
      method: "POST",
      body: "{}",
      headers: { cookie: "a=b", referer: "https://r.test/?code=1" },
    }),
    s.env,
    s.fetchStub,
  );
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "upstream");
  assert.equal(s.calls.upstream.length, 1);
  const r = s.calls.upstream[0]!;
  assert.equal(r.url, "https://us.i.posthog.com/e/?v=1");
  assert.equal(r.headers.get("cookie"), null);
  assert.equal(r.headers.get("referer"), null);
  assert.equal(r.redirect, "manual");
  assert.equal(s.calls.assets.length, 0);
});

test("an over-limit body is a 413 and nothing is sent upstream", async () => {
  const s = setup();
  const res = await handle(
    new Request(`${H}/ingest/e/`, {
      method: "POST",
      body: new Uint8Array(1024 * 1024 + 1),
    }),
    s.env,
    s.fetchStub,
  );
  assert.equal(res.status, 413);
  assert.equal(s.calls.upstream.length, 0);
});

test("/__/auth/ keeps its path and answers no-store", async () => {
  const s = setup();
  const res = await handle(
    new Request(`${H}/__/auth/handler?a=1`),
    s.env,
    s.fetchStub,
  );
  assert.equal(
    s.calls.upstream[0]!.url,
    "https://auth.example.test/__/auth/handler?a=1",
  );
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("an upstream redirect comes back as it is", async () => {
  const s = setup(
    () =>
      new Response(null, {
        status: 302,
        headers: { location: "/quest/1?ref=X" },
      }),
  );
  const res = await handle(new Request(`${H}/q/abc?ref=X`), s.env, s.fetchStub);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/quest/1?ref=X");
});

test("an upstream that cannot be reached is a 502, not a leak of the error", async () => {
  const s = setup(() => {
    throw new Error("secret detail host=10.0.0.1");
  });
  const res = await handle(new Request(`${H}/q/abc`), s.env, s.fetchStub);
  assert.equal(res.status, 502);
  assert.doesNotMatch(await res.text(), /secret|10\.0\.0\.1/);
});

test("a missing upstream host in the env is a 502 and no request goes out", async () => {
  const s = setup();
  delete s.env.SHARE_API_HOST;
  const res = await handle(new Request(`${H}/s/x`), s.env, s.fetchStub);
  assert.equal(res.status, 502);
  assert.equal(s.calls.upstream.length, 0);
});

// --------------------------------------------------------------- the rest ---

test("source maps and the internal markdown tree answer 404 from the Worker, with no asset call", async () => {
  for (const p of [
    "/index.js.map",
    "/_expo/static/js/a.js.map",
    "/_md/index.md",
  ]) {
    const { res, calls } = await run(new Request(`${H}${p}`));
    assert.equal(res.status, 404, p);
    assert.equal(calls.assets.length, 0, p);
  }
});

test("a page request goes to the assets binding and gets the headers of its location", async () => {
  const { res, calls } = await run(new Request(`${H}/home`));
  assert.equal(calls.assets.length, 1);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "<asset>");
  assert.equal(res.headers.get("content-security-policy"), PAGE_CSP);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("vary"), "Accept");
});

test("an exact file gets its own headers, and the asset's own value is replaced, not doubled", async () => {
  const s = setup();
  s.env.ASSETS = {
    async fetch() {
      return new Response("x", {
        headers: { "cache-control": "max-age=1", "content-type": "text/plain" },
      });
    },
  };
  const res = await handle(new Request(`${H}/ads.txt`), s.env, s.fetchStub);
  assert.equal(res.headers.get("cache-control"), "no-cache");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

// What the real assets binding does with a missing file under
// `not_found_handling: "single-page-application"` was not run: the stubs below
// cover both shapes it may take (the shell with 200, a plain 404).
function assetsReturning(make: () => Response) {
  const s = setup();
  s.env.ASSETS = {
    async fetch(r) {
      s.calls.assets.push(r);
      return make();
    },
  };
  return s;
}
const shell = () =>
  new Response("<!doctype html><html>shell</html>", {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
const names = (res: Response) =>
  [...res.headers.keys()].filter((n) => n !== "content-type").sort();

// For each `=404` location: a real file (path, its type, the headers it gets),
// and the headers nginx adds to that location's 404 (the `always` ones only).
const STATIC_CASES: Array<{
  path: string;
  type: string;
  okHeaders: string[];
  notFoundHeaders: string[];
}> = [
  {
    path: "/assets/gone.png",
    type: "image/png",
    okHeaders: [
      "cache-control",
      "expires",
      "strict-transport-security",
      "x-content-type-options",
    ],
    notFoundHeaders: ["strict-transport-security", "x-content-type-options"],
  },
  {
    path: "/_expo/static/css/a.css",
    type: "text/css",
    okHeaders: [
      "cache-control",
      "expires",
      "strict-transport-security",
      "x-content-type-options",
    ],
    notFoundHeaders: ["strict-transport-security", "x-content-type-options"],
  },
  {
    path: "/assets/gone.js",
    type: "application/javascript",
    okHeaders: [
      "cache-control",
      "expires",
      "strict-transport-security",
      "x-content-type-options",
    ],
    notFoundHeaders: ["strict-transport-security", "x-content-type-options"],
  },
  {
    path: "/ads.txt",
    type: "text/plain",
    okHeaders: ["cache-control", "x-content-type-options"],
    notFoundHeaders: ["x-content-type-options"],
  },
  {
    path: "/.well-known/assetlinks.json",
    type: "application/json",
    okHeaders: ["cache-control", "x-content-type-options"],
    notFoundHeaders: ["x-content-type-options"],
  },
  {
    path: "/.well-known/other",
    type: "application/json",
    okHeaders: ["cache-control", "x-content-type-options"],
    notFoundHeaders: ["x-content-type-options"],
  },
];

test("a real static file gets its location's headers", async () => {
  for (const c of STATIC_CASES) {
    const s = assetsReturning(
      () => new Response("x", { headers: { "content-type": c.type } }),
    );
    const res = await handle(new Request(`${H}${c.path}`), s.env, s.fetchStub);
    assert.equal(res.status, 200, c.path);
    assert.deepEqual(names(res), c.okHeaders, c.path);
  }
  const s = assetsReturning(
    () =>
      new Response("x", {
        headers: { "content-type": "application/javascript" },
      }),
  );
  const res = await handle(
    new Request(`${H}/assets/gone.js`),
    s.env,
    s.fetchStub,
  );
  assert.match(res.headers.get("cache-control")!, /immutable/);
  assert.match(res.headers.get("cache-control")!, /max-age=31536000/);
});

test("a missing static file answers 404 with only the `always` headers, whether the binding sends the shell or a 404", async () => {
  const shapes: Array<[string, () => Response]> = [
    ["the shell with 200", shell],
    ["a 404", () => new Response("nf", { status: 404 })],
    [
      "an HTML 404",
      () =>
        new Response("<html>nf</html>", {
          status: 404,
          headers: { "content-type": "text/html" },
        }),
    ],
  ];
  for (const c of STATIC_CASES) {
    for (const [label, make] of shapes) {
      const s = assetsReturning(make);
      const res = await handle(
        new Request(`${H}${c.path}`),
        s.env,
        s.fetchStub,
      );
      const why = `${c.path} (${label})`;
      assert.equal(res.status, 404, why);
      assert.deepEqual(names(res), c.notFoundHeaders, why);
      assert.equal(res.headers.get("cache-control"), null, why);
      assert.equal(res.headers.get("expires"), null, why);
      assert.doesNotMatch(res.headers.get("content-type")!, /html/, why);
      assert.doesNotMatch(await res.text(), /shell|<html/, why);
    }
  }
});

test("the page rule still returns the shell, with the page headers", async () => {
  for (const p of ["/home", "/quest/1", "/no/such/page"]) {
    const s = assetsReturning(shell);
    const res = await handle(new Request(`${H}${p}`), s.env, s.fetchStub);
    assert.equal(res.status, 200, p);
    assert.match(await res.text(), /shell/, p);
    assert.equal(res.headers.get("content-security-policy"), PAGE_CSP, p);
    assert.equal(res.headers.get("cache-control"), "no-cache", p);
  }
});

test("the assets binding is asked for the normalised path and the raw query, with the same method and headers", async () => {
  const cases: Array<[string, string]> = [
    ["//assets/x.js?a=1&b=%2F", "/assets/x.js?a=1&b=%2F"],
    ["/assets%2Fx.js", "/assets/x.js"],
    ["/assets/./y/../x.js", "/assets/x.js"],
    ["/assets/x.js?", "/assets/x.js"],
    ["/assets/caf%C3%A9.js", "/assets/caf%C3%A9.js"],
  ];
  for (const [from, to] of cases) {
    const s = assetsReturning(
      () =>
        new Response("x", {
          headers: { "content-type": "application/javascript" },
        }),
    );
    await handle(
      new Request(`${H}${from}`, {
        method: "HEAD",
        headers: { "accept-encoding": "br", "x-probe": "1" },
      }),
      s.env,
      s.fetchStub,
    );
    assert.equal(s.calls.assets.length, 1, from);
    const r = s.calls.assets[0]!;
    assert.equal(r.url, `${H}${to}`, from);
    assert.equal(r.method, "HEAD", from);
    assert.equal(r.headers.get("x-probe"), "1", from);
    assert.equal(r.headers.get("accept-encoding"), "br", from);
  }
});

test("an unexpected throw is a plain 500 with the matched rule's `always` headers and no detail", async () => {
  const erroring = () =>
    new ReadableStream<Uint8Array>({
      pull(c) {
        c.error(new Error("boom host=auth.example.test secret=abc"));
      },
    });
  for (const [path, header] of [
    ["/__/auth/x", "cache-control"],
    ["/ingest/e/", null],
    ["/q/a", null],
  ] as const) {
    const s = setup();
    const res = await handle(
      new Request(`${H}${path}`, {
        method: "POST",
        body: erroring(),
        duplex: "half",
      } as RequestInit),
      s.env,
      s.fetchStub,
    );
    assert.equal(res.status, 500, path);
    const body = await res.text();
    assert.doesNotMatch(body, /boom|secret|example\.test|posthog|at /, path);
    if (header) assert.equal(res.headers.get(header), "no-store", path);
    assert.equal(s.calls.upstream.length, 0, path);
  }
});

test("the 404 of a status location carries only what its block adds (nothing for .map)", async () => {
  const { res } = await run(new Request(`${H}/a.js.map`));
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("content-security-policy"), null);
});

test("no secret and no account value is read from the env: only the two host names", async () => {
  const s = setup();
  (s.env as unknown as Record<string, string>).SECRET = "x";
  const res = await handle(
    new Request(`${H}/q/a`, { headers: { "x-secret": "1" } }),
    s.env,
    s.fetchStub,
  );
  assert.equal(res.status, 200);
  assert.equal(
    JSON.stringify([...s.calls.upstream[0]!.headers]).includes("SECRET"),
    false,
  );
});

// -------------------------------------------- explicit Content-Type & _md ---

test("contentTypeForRule mirrors nginx default_type and cleared types { }", () => {
  assert.equal(
    contentTypeForRule(
      resolveNormalizedLocation("/.well-known/apple-app-site-association")!,
      "/.well-known/apple-app-site-association",
      "application/octet-stream",
    ),
    "application/json",
  );
  assert.equal(
    contentTypeForRule(
      resolveNormalizedLocation("/.well-known/api-catalog")!,
      "/.well-known/api-catalog",
      "text/plain",
    ),
    "application/linkset+json",
  );
  assert.equal(
    contentTypeForRule(
      resolveNormalizedLocation("/.well-known/x.txt")!,
      "/.well-known/x.txt",
      "text/plain; charset=utf-8",
    ),
    undefined,
  );
  assert.equal(
    contentTypeForRule(
      resolveNormalizedLocation("/.well-known/x.txt")!,
      "/.well-known/x.txt",
      "application/octet-stream",
    ),
    "application/json",
  );
  assert.equal(
    contentTypeForRule(
      resolveNormalizedLocation("/sitemap.md")!,
      "/sitemap.md",
      "text/plain",
    ),
    "text/markdown; charset=utf-8",
  );
});

test("markdownVariantPath mirrors nginx $accepts_markdown and $markdown_variant", () => {
  assert.equal(markdownVariantPath("text/markdown", "/"), "/_md/index.md");
  assert.equal(
    markdownVariantPath("TEXT/MARKDOWN; q=0", "/faqs/"),
    "/_md/faqs.md",
  );
  assert.equal(
    markdownVariantPath("text/html, text/markdown;q=0.5", "/about-us"),
    "/_md/about-us.md",
  );
  assert.equal(markdownVariantPath("text/html", "/faqs"), undefined);
  assert.equal(markdownVariantPath(null, "/"), undefined);
  assert.equal(markdownVariantPath("text/markdown", "/shop/lazada"), undefined);
  assert.equal(markdownVariantPath("text/markdown", "/FAQ"), undefined);
});

test("explicit Content-Type is applied on safe static bodies and skipped on 204/304/4xx", async () => {
  const s = setup();
  s.env.ASSETS = {
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname === "/.well-known/apple-app-site-association") {
        return new Response('{"applinks":{}}', {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      if (pathname === "/.well-known/x.txt") {
        return new Response("ok", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      if (pathname === "/.well-known/api-catalog") {
        return new Response("{}", {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      if (pathname === "/robots.txt") {
        return new Response(null, { status: 204 });
      }
      return new Response("err", {
        status: 500,
        headers: { "content-type": "text/plain" },
      });
    },
  };

  const aasa = await handle(
    new Request(`${H}/.well-known/apple-app-site-association`),
    s.env,
    s.fetchStub,
  );
  assert.equal(aasa.headers.get("content-type"), "application/json");

  const apiCatalog = await handle(
    new Request(`${H}/.well-known/api-catalog`),
    s.env,
    s.fetchStub,
  );
  assert.equal(
    apiCatalog.headers.get("content-type"),
    "application/linkset+json",
  );

  const knownTxt = await handle(
    new Request(`${H}/.well-known/x.txt`),
    s.env,
    s.fetchStub,
  );
  assert.equal(knownTxt.headers.get("content-type"), "text/plain");

  const empty = await handle(
    new Request(`${H}/robots.txt`),
    s.env,
    s.fetchStub,
  );
  assert.equal(empty.status, 204);
  assert.equal(empty.headers.get("content-type"), null);

  const err = await handle(new Request(`${H}/ads.txt`), s.env, s.fetchStub);
  assert.equal(err.status, 500);
  assert.equal(err.headers.get("content-type"), "text/plain");
});

test("markdown negotiation serves /_md/<slug>.md with /_md/ headers and falls through when missing", async () => {
  const s = setup();
  s.env.ASSETS = {
    async fetch(req) {
      s.calls.assets.push(req);
      const { pathname } = new URL(req.url);
      if (pathname === "/_md/index.md") {
        return new Response("# Home\n", {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            etag: '"md-home"',
          },
        });
      }
      return shell();
    },
  };

  // Hit on "/" (and q=0 still matches nginx ~*text/markdown).
  for (const accept of ["text/markdown", "text/html, text/markdown;q=0"]) {
    const res = await handle(
      new Request(`${H}/`, { headers: { accept } }),
      s.env,
      s.fetchStub,
    );
    assert.equal(res.status, 200, accept);
    assert.equal(await res.text(), "# Home\n", accept);
    assert.equal(
      res.headers.get("content-type"),
      "text/markdown; charset=utf-8",
      accept,
    );
    assert.equal(res.headers.get("cache-control"), "no-cache", accept);
    assert.equal(res.headers.get("vary"), "Accept", accept);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", accept);
    assert.equal(res.headers.get("content-security-policy"), null, accept);
    assert.equal(res.headers.get("strict-transport-security"), null, accept);
    assert.equal(res.headers.get("link"), null, accept);
    assert.equal(res.headers.get("referrer-policy"), null, accept);
  }

  // Conditional 304 on negotiated markdown twin.
  const notMod = await handle(
    new Request(`${H}/`, {
      headers: { accept: "text/markdown", "if-none-match": '"md-home"' },
    }),
    s.env,
    s.fetchStub,
  );
  assert.equal(notMod.status, 304);
  assert.equal(notMod.headers.get("vary"), "Accept");
  assert.equal(notMod.headers.get("content-type"), null);

  // Missing twin falls through to SPA shell with full page headers.
  s.calls.assets.length = 0;
  const miss = await handle(
    new Request(`${H}/no-twin`, { headers: { accept: "text/markdown" } }),
    s.env,
    s.fetchStub,
  );
  assert.equal(miss.status, 200);
  assert.match(await miss.text(), /shell/);
  assert.equal(s.calls.assets.length, 2);
  assert.equal(new URL(s.calls.assets[0]!.url).pathname, "/_md/no-twin.md");
  assert.equal(new URL(s.calls.assets[1]!.url).pathname, "/no-twin");
  assert.equal(miss.headers.get("content-security-policy"), PAGE_CSP);

  // Multi-segment page skips /_md/ lookup altogether.
  s.calls.assets.length = 0;
  const multi = await handle(
    new Request(`${H}/shop/lazada`, { headers: { accept: "text/markdown" } }),
    s.env,
    s.fetchStub,
  );
  assert.equal(multi.status, 200);
  assert.equal(s.calls.assets.length, 1);
  assert.equal(new URL(s.calls.assets[0]!.url).pathname, "/shop/lazada");
  assert.equal(multi.headers.get("content-security-policy"), PAGE_CSP);

  // Direct /_md/ request stays 404 without reaching ASSETS.
  s.calls.assets.length = 0;
  const directMd = await handle(
    new Request(`${H}/_md/index.md`, { headers: { accept: "text/markdown" } }),
    s.env,
    s.fetchStub,
  );
  assert.equal(directMd.status, 404);
  assert.equal(s.calls.assets.length, 0);
});

test("WORKER_COMMIT stamps x-gogocash-worker-commit when valid and omits when unset or invalid", async () => {
  const validSha = "a1b2c3d4e5f6789012345678901234567890abcd";

  // 1. Valid commit on 200 HTML page, 301 redirect, 404 exact-404, 400 bad request
  const sValid = setup();
  const envValid = { ...sValid.env, WORKER_COMMIT: validSha };
  const page = await handle(new Request(`${H}/`), envValid, sValid.fetchStub);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-gogocash-worker-commit"), validSha);
  assert.equal(page.headers.get("content-security-policy"), PAGE_CSP);

  const redir = await handle(
    new Request(`${H}/ingest`),
    envValid,
    sValid.fetchStub,
  );
  assert.equal(redir.status, 301);
  assert.equal(redir.headers.get("location"), "/ingest/");
  assert.equal(redir.headers.get("x-gogocash-worker-commit"), validSha);

  const miss = await handle(
    new Request(`${H}/robots.txt`),
    envValid,
    sValid.fetchStub,
  );
  assert.equal(miss.status, 404);
  assert.equal(miss.headers.get("x-gogocash-worker-commit"), validSha);

  const bad = await handle(
    new Request(`${H}/bad%zz`),
    envValid,
    sValid.fetchStub,
  );
  assert.equal(bad.status, 400);
  assert.equal(bad.headers.get("x-gogocash-worker-commit"), validSha);

  // 2. Short tag matching [0-9a-fA-F._-]{7,64} is also accepted
  const sShort = setup();
  const shortRes = await handle(
    new Request(`${H}/`),
    { ...sShort.env, WORKER_COMMIT: "abc1234" },
    sShort.fetchStub,
  );
  assert.equal(shortRes.headers.get("x-gogocash-worker-commit"), "abc1234");

  // 3. Unset, empty, too short, too long, or CRLF/whitespace values must omit header
  for (const invalid of [
    undefined,
    "",
    "abc123",
    "a".repeat(65),
    "abc1234\r\nx-injected: evil",
    "abc1234 bad",
    "abc1234/slash",
  ]) {
    const sInv = setup();
    const invRes = await handle(
      new Request(`${H}/`),
      { ...sInv.env, WORKER_COMMIT: invalid },
      sInv.fetchStub,
    );
    assert.equal(invRes.status, 200);
    assert.equal(
      invRes.headers.get("x-gogocash-worker-commit"),
      null,
      `expected null header for ${JSON.stringify(invalid)}`,
    );
  }
});
