import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { responseHeaders } from "./headers.ts";
import { arg, parseConf, type Node } from "./parseNginxConf.ts";
import {
  MAX_BODY_BYTES,
  notModelled,
  proxyRequest,
  proxyResponse,
  proxySpecs,
  relyOnNginxDefaults,
  type ProxyEnv,
} from "./proxy.ts";
import { locationRules, resolveRequest, type LocationRule } from "./routes.ts";

const source = readFileSync(
  new URL("../../../apps/app/nginx.conf.template", import.meta.url),
  "utf8",
);
const ENV: ProxyEnv = {
  FIREBASE_HELPER_HOST: "auth.example.test",
  SHARE_API_HOST: "share.example.test",
};
const MIB = 1024 * 1024;

// ---------------------------------------------------------------- parity ---

const serverBlocks = (src: string): Node[] =>
  parseConf(src).filter((n) => n.tokens[0] === "server");
const proxyLocations = (src: string): Node[] =>
  serverBlocks(src)
    .flatMap((s) => s.children ?? [])
    .filter((n) => n.tokens[0] === "location" && arg(n, "proxy_pass"));

// Every directive a proxied location may hold. Modelled ones are compared by
// proxyParity; pinned ones are compared by their exact arguments.
const PROXY_DIRECTIVES = new Set([
  "proxy_pass",
  "proxy_set_header",
  "proxy_ssl_server_name",
  "proxy_ssl_name",
  "client_max_body_size",
  "limit_req",
  "add_header",
]);

function parseSize(size: string): number {
  const m = /^(\d+)([km]?)$/i.exec(size);
  if (!m) throw new Error(`unsupported size: ${size}`);
  const unit = m[2]!.toLowerCase();
  return Number(m[1]) * (unit === "m" ? MIB : unit === "k" ? 1024 : 1);
}

// What the template says per proxied location, in the shape of the table.
function proxyParity(src: string): string[] {
  const problems: string[] = [];
  const locs = proxyLocations(src);
  const seen = new Set<string>();
  const servers = serverBlocks(src);
  const top = parseConf(src);
  // client_max_body_size outside a location would change the 1m default that
  // the four share routes and /__/auth/ rely on.
  for (const scope of [top, ...servers.map((s) => s.children ?? [])])
    if (scope.some((n) => n.tokens[0] === "client_max_body_size"))
      problems.push("client_max_body_size set above the locations");
  for (const loc of locs) {
    const match = loc.tokens.slice(1).join(" ");
    seen.add(match);
    const spec = proxySpecs.find((s) => s.match === match);
    if (!spec) {
      problems.push(`${match}: no entry in the proxy table`);
      continue;
    }
    for (const c of loc.children ?? [])
      if (!PROXY_DIRECTIVES.has(c.tokens[0]!))
        problems.push(`${match}: directive not modelled: ${c.tokens[0]}`);
    const pass = arg(loc, "proxy_pass")![0]!;
    const m = /^https:\/\/([^/]+)(\/.*)?$/.exec(pass);
    if (!m) {
      problems.push(`${match}: proxy_pass is not https://host[/uri]: ${pass}`);
      continue;
    }
    const hostToken = m[1]!;
    const envName = /^\$\{(\w+)\}$/.exec(hostToken)?.[1];
    const wantHost = envName ? { env: envName } : { literal: hostToken };
    if (JSON.stringify(spec.host) !== JSON.stringify(wantHost))
      problems.push(`${match}: upstream host differs`);
    if (spec.prefix !== loc.tokens[loc.tokens.length - 1])
      problems.push(`${match}: prefix differs`);
    if (spec.replacement !== m[2])
      problems.push(`${match}: path rewrite differs (${m[2]})`);
    const sets = (loc.children ?? [])
      .filter((c) => c.tokens[0] === "proxy_set_header")
      .map((c) => c.tokens);
    const host = sets.find((t) => t[1] === "Host")?.[2];
    if (host !== hostToken) problems.push(`${match}: Host is not the upstream`);
    const removes = sets.filter((t) => t[2] === "").map((t) => t[1]!);
    if (JSON.stringify(spec.removes) !== JSON.stringify(removes))
      problems.push(`${match}: removed request headers differ`);
    const others = sets
      .filter((t) => t[1] !== "Host" && t[2] !== "")
      .map((t) => `${t[1]}=${t[2]}`);
    if (
      JSON.stringify(others) !==
      '["X-Forwarded-For=$proxy_add_x_forwarded_for"]'
    )
      problems.push(`${match}: set request headers differ: ${others}`);
    if (arg(loc, "proxy_ssl_server_name")?.[0] !== "on")
      problems.push(`${match}: SNI no longer on`);
    if (arg(loc, "proxy_ssl_name")?.[0] !== hostToken)
      problems.push(`${match}: proxy_ssl_name is not the upstream`);
    const declared = arg(loc, "client_max_body_size")?.[0];
    const want = declared === undefined ? "1m" : declared;
    if (spec.maxBodyBytes !== parseSize(want))
      problems.push(`${match}: body limit differs (${want})`);
    if (spec.maxBodyDeclared !== (declared !== undefined))
      problems.push(`${match}: body limit declared flag differs`);
    // The not-modelled pins: limit_req, SNI and ssl name, exact text.
    const pins = (loc.children ?? [])
      .filter((c) =>
        ["limit_req", "proxy_ssl_server_name", "proxy_ssl_name"].includes(
          c.tokens[0]!,
        ),
      )
      .map((c) => c.tokens.join(" "));
    const pinned = notModelled.find((n) => n.what === `location ${match}`);
    if (JSON.stringify(pinned?.pinned) !== JSON.stringify(pins))
      problems.push(`${match}: not-modelled pins differ: ${pins.join("; ")}`);
    // Response headers the block adds: the table of Part 2 must give the same names.
    const adds = (loc.children ?? [])
      .filter((c) => c.tokens[0] === "add_header")
      .map((c) => c.tokens[1]!)
      .sort();
    const rule = flatRules().find((r) => r.match === match)!;
    const have = responseHeaders(rule, 200)
      .map(([n]) => n)
      .sort();
    if (JSON.stringify(adds) !== JSON.stringify(have))
      problems.push(`${match}: response headers differ`);
  }
  for (const spec of proxySpecs)
    if (!seen.has(spec.match))
      problems.push(`${spec.match}: in the table, not in the template`);
  // nginx defaults the Worker relies on: the template must not set any.
  const names = new Set<string>();
  const walk = (nodes: Node[]) =>
    nodes.forEach((n) => {
      names.add(n.tokens[0]!);
      walk(n.children ?? []);
    });
  walk(top);
  for (const d of relyOnNginxDefaults)
    if (names.has(d.split(" ")[0]!))
      problems.push(`the template now sets ${d.split(" ")[0]}`);
  return problems;
}

const flatRules = (rules: LocationRule[] = locationRules): LocationRule[] =>
  rules.flatMap((r) => [r, ...flatRules(r.nested ?? [])]);

test("parity: the proxy table equals the template, location by location", () => {
  assert.deepEqual(proxyParity(source), []);
  assert.equal(proxyLocations(source).length, 7);
  assert.equal(proxySpecs.length, 7);
});

test("parity: the not-modelled list is pinned and written down", () => {
  assert.ok(notModelled.length >= 3);
  assert.ok(relyOnNginxDefaults.length >= 6);
  for (const n of notModelled) assert.ok(n.why.length > 10, n.what);
});

test("parity: a changed proxy directive in a copy of the template fails", () => {
  const edits: Array<[string, string, string]> = [
    [
      "a new proxy_set_header",
      'proxy_set_header Cookie "";',
      'proxy_set_header Cookie "";\n        proxy_set_header X-New "1";',
    ],
    ["a dropped Referer clear", 'proxy_set_header Referer "";', ""],
    [
      "a changed body limit",
      "client_max_body_size 1m;",
      "client_max_body_size 2m;",
    ],
    [
      "a new body limit on a share route",
      "proxy_ssl_name ${SHARE_API_HOST};",
      "proxy_ssl_name ${SHARE_API_HOST};\n        client_max_body_size 5m;",
    ],
    [
      "a timeout",
      "proxy_pass https://us.i.posthog.com/;",
      "proxy_pass https://us.i.posthog.com/;\n        proxy_read_timeout 5s;",
    ],
    [
      "a hidden header",
      "proxy_pass https://us.i.posthog.com/;",
      "proxy_pass https://us.i.posthog.com/;\n        proxy_hide_header Set-Cookie;",
    ],
    ["a changed rate limit", "burst=40 nodelay;", "burst=80 nodelay;"],
    [
      "a changed rewrite",
      "proxy_pass https://${SHARE_API_HOST}/share/q/;",
      "proxy_pass https://${SHARE_API_HOST}/share/x/;",
    ],
    [
      "a changed upstream",
      "proxy_pass https://us.i.posthog.com/;",
      "proxy_pass https://eu.i.posthog.com/;",
    ],
    [
      "a server-level body limit",
      "root   /usr/share/nginx/html;",
      "root   /usr/share/nginx/html;\n    client_max_body_size 9m;",
    ],
    [
      "a set proxy_redirect",
      "proxy_pass https://${FIREBASE_HELPER_HOST};",
      "proxy_pass https://${FIREBASE_HELPER_HOST};\n        proxy_redirect off;",
    ],
  ];
  for (const [label, from, to] of edits) {
    assert.ok(source.includes(from), `anchor missing: ${label}`);
    const changed = source.replace(from, () => to);
    assert.notDeepEqual(proxyParity(changed), [], label);
  }
  // A new proxied location with no table entry.
  const extra = source.replace(
    "location ^~ /share/og/ {",
    "location ^~ /extra/ {\n        proxy_pass https://x.example/;\n        proxy_set_header Host x.example;\n    }\n    location ^~ /share/og/ {",
  );
  assert.notDeepEqual(proxyParity(extra), []);
});

// ------------------------------------------------------------- behaviour ---

function ruleFor(request: Request): {
  rule: LocationRule;
  path: string;
  rawTarget: string;
} {
  const u = new URL(request.url);
  const resolved = resolveRequest(u.pathname, u.search.slice(1));
  assert.equal(resolved.outcome, "rule");
  if (resolved.outcome !== "rule") throw new Error("unreachable");
  return {
    rule: resolved.rule,
    path: resolved.path,
    rawTarget: u.pathname + u.search,
  };
}

async function out(
  url: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
  env: ProxyEnv = ENV,
): Promise<Request> {
  const request = new Request(url, init);
  const { rule, path, rawTarget } = ruleFor(request);
  const result = await proxyRequest(request, rule, { path, rawTarget }, env);
  assert.ok(result instanceof Request, `expected a Request, got ${result}`);
  return result;
}

async function refused(
  url: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
  env: ProxyEnv = ENV,
): Promise<Response> {
  const request = new Request(url, init);
  const { rule, path, rawTarget } = ruleFor(request);
  const result = await proxyRequest(request, rule, { path, rawTarget }, env);
  assert.ok(result instanceof Response, "expected a refusal");
  return result;
}

const H = "https://app.example.test";

test("/ingest/ loses its prefix, its Cookie and its Referer", async () => {
  const r = await out(`${H}/ingest/e/?ip=0&v=1`, {
    method: "POST",
    body: "{}",
    headers: {
      cookie: "session=secret",
      referer: "https://app.example.test/auth?code=123",
      "content-type": "application/json",
      "user-agent": "ua",
    },
  });
  assert.equal(r.url, "https://us.i.posthog.com/e/?ip=0&v=1");
  assert.equal(r.method, "POST");
  assert.equal(r.headers.get("cookie"), null);
  assert.equal(r.headers.get("referer"), null);
  assert.equal(r.headers.get("content-type"), "application/json");
  assert.equal(r.headers.get("user-agent"), "ua");
  assert.equal(await r.text(), "{}");
  assert.equal(r.redirect, "manual");
});

test("/ingest/static/ becomes /static/ on the asset host", async () => {
  const r = await out(`${H}/ingest/static/array.js?x=1`);
  assert.equal(r.url, "https://us-assets.i.posthog.com/static/array.js?x=1");
  assert.equal(r.headers.get("cookie"), null);
  assert.equal(r.headers.get("referer"), null);
});

test("/ingest itself maps to the upstream root", async () => {
  const r = await out(`${H}/ingest/`);
  assert.equal(r.url, "https://us.i.posthog.com/");
});

test("the rewrite uses the normalised path, as nginx does with a proxy_pass URI", async () => {
  // Dot segments are resolved (nginx and the URL parser agree).
  assert.equal(
    (await out(`${H}/ingest/a/../b`)).url,
    "https://us.i.posthog.com/b",
  );
  // %2F is decoded by nginx before the prefix is replaced (from nginx's
  // documentation: "the part of a normalized request URI"; not run).
  assert.equal(
    (await out(`${H}/ingest/a%2Fb`)).url,
    "https://us.i.posthog.com/a/b",
  );
  // A byte outside the safe set is escaped again, in upper case.
  assert.equal(
    (await out(`${H}/ingest/a%20b%25c`)).url,
    "https://us.i.posthog.com/a%20b%25c",
  );
  // A decoded `?` must not start a query upstream.
  assert.equal(
    (await out(`${H}/ingest/a%3Fb=1`)).url,
    "https://us.i.posthog.com/a%3Fb=1",
  );
});

test("a body over 1 MiB is refused with 413 before anything is sent", async () => {
  assert.equal(MAX_BODY_BYTES, MIB);
  const over = await refused(`${H}/ingest/e/`, {
    method: "POST",
    body: new Uint8Array(MIB + 1),
  });
  assert.equal(over.status, 413);
  // exactly 1 MiB is allowed ("1m" = 1048576 bytes).
  const exact = await out(`${H}/ingest/e/`, {
    method: "POST",
    body: new Uint8Array(MIB),
  });
  assert.equal((await exact.arrayBuffer()).byteLength, MIB);
});

test("a declared Content-Length over the limit is refused without reading the body", async () => {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      pulled++;
      c.enqueue(new Uint8Array(1024));
    },
  });
  const request = new Request(`${H}/ingest/e/`, {
    method: "POST",
    body,
    duplex: "half",
    headers: { "content-length": String(MIB + 1) },
  } as RequestInit);
  const { rule, path, rawTarget } = ruleFor(request);
  const res = await proxyRequest(request, rule, { path, rawTarget }, ENV);
  assert.ok(res instanceof Response);
  assert.equal(res.status, 413);
  assert.ok(pulled <= 1, `read ${pulled} chunks`);
});

test("a streamed body with no Content-Length is counted and refused past the limit", async () => {
  const chunk = new Uint8Array(256 * 1024);
  const stream = (n: number) => {
    let i = 0;
    return new ReadableStream<Uint8Array>({
      pull(c) {
        if (i++ < n) c.enqueue(chunk);
        else c.close();
      },
    });
  };
  const mk = (n: number) =>
    new Request(`${H}/ingest/e/`, {
      method: "POST",
      body: stream(n),
      duplex: "half",
    } as RequestInit);
  const big = mk(5);
  assert.equal(big.headers.get("content-length"), null);
  let t = ruleFor(big);
  const r1 = await proxyRequest(big, t.rule, t, ENV);
  assert.ok(r1 instanceof Response);
  assert.equal(r1.status, 413);
  const ok = mk(4);
  t = ruleFor(ok);
  const r2 = await proxyRequest(ok, t.rule, t, ENV);
  assert.ok(r2 instanceof Request);
  assert.equal((await r2.arrayBuffer()).byteLength, 4 * chunk.length);
});

test("the declared-length check is the same for every method", async () => {
  for (const method of ["GET", "HEAD", "DELETE", "POST"]) {
    const over = await refused(`${H}/ingest/e/`, {
      method,
      headers: { "content-length": String(MIB + 1) },
    });
    assert.equal(over.status, 413, method);
    const bad = await refused(`${H}/ingest/e/`, {
      method,
      headers: { "content-length": "abc" },
    });
    assert.equal(bad.status, 400, method);
    const ok = await out(`${H}/ingest/e/`, {
      method,
      headers: { "content-length": String(MIB) },
    });
    assert.ok(ok instanceof Request, method);
  }
});

test("the limit boundary: a declared 1048576 is allowed and 1048577 is refused", async () => {
  const okReq = await out(`${H}/q/a`, {
    method: "POST",
    body: new Uint8Array(MIB),
    headers: { "content-length": String(MIB) },
  });
  assert.equal((await okReq.arrayBuffer()).byteLength, MIB);
  const over = await refused(`${H}/q/a`, {
    method: "POST",
    body: new Uint8Array(4),
    headers: { "content-length": String(MIB + 1) },
  });
  assert.equal(over.status, 413);
});

test("a declared length smaller than the streamed body is still refused past the limit", async () => {
  const chunk = new Uint8Array(256 * 1024);
  let i = 0;
  const request = new Request(`${H}/ingest/e/`, {
    method: "POST",
    body: new ReadableStream<Uint8Array>({
      pull(c) {
        if (i++ < 5) c.enqueue(chunk);
        else c.close();
      },
    }),
    duplex: "half",
    headers: { "content-length": "10" },
  } as RequestInit);
  const t = ruleFor(request);
  const res = await proxyRequest(request, t.rule, t, ENV);
  assert.ok(res instanceof Response);
  assert.equal(res.status, 413);
});

test("an empty query is dropped when the prefix is rewritten, as nginx does", async () => {
  // ruleFor reads `u.search`, which is "" for a bare `?`, so the raw target is given here as the handler has it.
  const via = async (rawTarget: string) => {
    const request = new Request(`${H}${rawTarget}`);
    const path = rawTarget.split("?")[0]!;
    const resolved = resolveRequest(path, rawTarget.split("?")[1] ?? "");
    if (resolved.outcome !== "rule") throw new Error("no rule");
    const r = await proxyRequest(
      request,
      resolved.rule,
      { path: resolved.path, rawTarget },
      ENV,
    );
    assert.ok(r instanceof Request);
    return r.url;
  };
  assert.equal(await via("/q/x?"), "https://share.example.test/share/q/x");
  assert.equal(await via("/ingest/e/?"), "https://us.i.posthog.com/e/");
  assert.equal(
    await via("/q/x?a=1"),
    "https://share.example.test/share/q/x?a=1",
  );
});

test("a bad Content-Length is a 400", async () => {
  for (const bad of ["abc", "-1", "1e3", "1, 2"]) {
    const request = new Request(`${H}/ingest/e/`, {
      method: "POST",
      body: "x",
    });
    request.headers.set("content-length", bad);
    const t = ruleFor(request);
    const res = await proxyRequest(request, t.rule, t, ENV);
    assert.ok(res instanceof Response, bad);
    assert.equal(res.status, 400, bad);
  }
});

test("the body limit holds on the share and auth routes too (the nginx default is 1m)", async () => {
  for (const path of ["/q/a", "/s/a", "/i/a", "/share/og/a", "/__/auth/x"]) {
    const res = await refused(`${H}${path}`, {
      method: "POST",
      body: new Uint8Array(MIB + 1),
    });
    assert.equal(res.status, 413, path);
  }
});

test("a 413 on /__/auth/ carries the headers nginx adds with `always`", async () => {
  const res = await refused(`${H}/__/auth/x`, {
    method: "POST",
    body: new Uint8Array(MIB + 1),
  });
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(res.headers.get("content-security-policy")!, /^frame-ancestors/);
  const ingest = await refused(`${H}/ingest/e/`, {
    method: "POST",
    body: new Uint8Array(MIB + 1),
  });
  assert.equal(ingest.headers.get("cache-control"), null);
});

test("/q/, /s/, /i/ and /share/og/ reach the share API with no cookie and no CF-Connecting-IP", async () => {
  const cases: Array<[string, string]> = [
    ["/q/abc?ref=X", "/share/q/abc?ref=X"],
    ["/s/shop-1", "/share/s/shop-1"],
    ["/i/CODE", "/share/i/CODE"],
    ["/share/og/q/abc.png?v=2", "/share/og/q/abc.png?v=2"],
  ];
  for (const [from, to] of cases) {
    const r = await out(`${H}${from}`, {
      headers: {
        referer: "https://l.example/x",
        cookie: "a=b",
        "cf-connecting-ip": "203.0.113.9",
        authorization: "Bearer keep",
        "accept-language": "th",
      },
    });
    assert.equal(r.url, `https://share.example.test${to}`, from);
    assert.equal(r.headers.get("cookie"), null);
    assert.equal(r.headers.get("cf-connecting-ip"), null);
    // The template strips only these two here; the rest is passed on.
    assert.equal(r.headers.get("authorization"), "Bearer keep");
    assert.equal(r.headers.get("accept-language"), "th");
    // The share blocks clear Cookie and CF-Connecting-IP only: Referer goes on.
    assert.equal(r.headers.get("referer"), "https://l.example/x");
  }
});

test("the share routes keep Referer (the template does not clear it there)", async () => {
  const r = await out(`${H}/q/abc`, {
    headers: { referer: "https://l.example/x" },
  });
  assert.equal(r.headers.get("referer"), "https://l.example/x");
});

test("PostHog routes keep CF-Connecting-IP (the template clears it only on the share routes)", async () => {
  const r = await out(`${H}/ingest/e/`, {
    headers: { "cf-connecting-ip": "203.0.113.9" },
  });
  assert.equal(r.headers.get("cf-connecting-ip"), "203.0.113.9");
});

test("/__/auth/ keeps its path and query and goes to the helper host", async () => {
  const r = await out(`${H}/__/auth/handler?apiKey=k&mode=x`, {
    headers: { cookie: "kept=1", referer: "https://r.example/" },
  });
  assert.equal(
    r.url,
    "https://auth.example.test/__/auth/handler?apiKey=k&mode=x",
  );
  // The template clears nothing here: Cookie and Referer go on.
  assert.equal(r.headers.get("cookie"), "kept=1");
  assert.equal(r.headers.get("referer"), "https://r.example/");
});

test("/__/auth/ passes the target as sent, as nginx does with no URI on proxy_pass", async () => {
  const r = await out(`${H}/__/auth/a%2Fb%20c?q=%7B`);
  assert.equal(r.url, "https://auth.example.test/__/auth/a%2Fb%20c?q=%7B");
});

test("X-Forwarded-For is the incoming value plus the client address", async () => {
  const withBoth = await out(`${H}/q/a`, {
    headers: {
      "x-forwarded-for": "198.51.100.1",
      "cf-connecting-ip": "203.0.113.9",
    },
  });
  assert.equal(
    withBoth.headers.get("x-forwarded-for"),
    "198.51.100.1, 203.0.113.9",
  );
  const only = await out(`${H}/q/a`, {
    headers: { "cf-connecting-ip": "2001:db8::1" },
  });
  assert.equal(only.headers.get("x-forwarded-for"), "2001:db8::1");
  const none = await out(`${H}/q/a`);
  assert.equal(none.headers.get("x-forwarded-for"), null);
  const kept = await out(`${H}/q/a`, {
    headers: { "x-forwarded-for": "198.51.100.1" },
  });
  assert.equal(kept.headers.get("x-forwarded-for"), "198.51.100.1");
  // A value that is not an address is not written into the header.
  const junk = await out(`${H}/q/a`, {
    headers: { "cf-connecting-ip": "1.2.3.4, evil" },
  });
  assert.equal(junk.headers.get("x-forwarded-for"), null);
});

test("Host is the upstream host; no request header or path moves the upstream", async () => {
  const attacks = [
    "/ingest//evil.example/x",
    "/ingest/%2F%2Fevil.example/x",
    "/ingest/@evil.example/x",
    "/ingest/..%2F..%2Fevil.example",
    "/q//evil.example/x",
    "/q/@evil.example",
    "/q/a?@evil.example",
    "/__/auth//evil.example/x",
    "/__/auth/@evil.example/x",
    "/__/auth/\\evil.example",
  ];
  for (const a of attacks) {
    const request = new Request(`${H}${a}`, {
      headers: {
        host: "evil.example",
        "x-forwarded-host": "evil.example",
        "x-original-url": "https://evil.example/",
      },
    });
    const u = new URL(request.url);
    // A target nginx refuses (here `..` above the root) never gets this far.
    if (resolveRequest(u.pathname, u.search.slice(1)).outcome === "bad-request")
      continue;
    const t = ruleFor(request);
    const r = await proxyRequest(request, t.rule, t, ENV);
    assert.ok(r instanceof Request, a);
    const host = new URL(r.url).host;
    assert.ok(
      [
        "us.i.posthog.com",
        "us-assets.i.posthog.com",
        "share.example.test",
        "auth.example.test",
      ].includes(host),
      `${a} went to ${host}`,
    );
    assert.equal(new URL(r.url).protocol, "https:");
    assert.notEqual(r.headers.get("host"), "evil.example");
  }
});

test("hop-by-hop headers are not forwarded, nor those a Connection header names", async () => {
  const r = await out(`${H}/q/a`, {
    method: "POST",
    body: "x",
    headers: {
      connection: "keep-alive, x-private",
      "keep-alive": "timeout=5",
      "proxy-authorization": "Basic abc",
      te: "trailers",
      upgrade: "websocket",
      "x-private": "1",
      "x-ok": "1",
    },
  });
  for (const h of [
    "connection",
    "keep-alive",
    "proxy-authorization",
    "te",
    "upgrade",
    "x-private",
    "transfer-encoding",
  ])
    assert.equal(r.headers.get(h), null, h);
  assert.equal(r.headers.get("x-ok"), "1");
});

test("the upstream hosts come from the env, and a bad value is a 502", async () => {
  const r = await out(`${H}/q/a`, {}, { SHARE_API_HOST: "other.example.test" });
  assert.equal(new URL(r.url).host, "other.example.test");
  const bad = [
    undefined,
    "",
    "host/path",
    "user@host",
    "host:8443",
    "https://host",
    "ho st",
    "host\r\nx: y",
    "-.",
  ];
  for (const v of bad) {
    const res = await refused(`${H}/q/a`, {}, { SHARE_API_HOST: v });
    assert.equal(res.status, 502, String(v));
  }
  // PostHog hosts are literals in the template and do not depend on the env.
  const ph = await out(`${H}/ingest/e/`, {}, {});
  assert.equal(new URL(ph.url).host, "us.i.posthog.com");
});

test("an upstream redirect is passed through, not followed", () => {
  const up = new Response(null, {
    status: 302,
    headers: { location: "https://app.example.test/quest/1?ref=X" },
  });
  const res = proxyResponse(up, ruleOf("^~ /q/"));
  assert.equal(res.status, 302);
  assert.equal(
    res.headers.get("location"),
    "https://app.example.test/quest/1?ref=X",
  );
});

const ruleOf = (match: string): LocationRule =>
  flatRules().find((r) => r.match === match)!;

test("share and PostHog responses get no header of ours; /__/auth/ gets the four", async () => {
  const up = () =>
    new Response("<html>", {
      status: 200,
      headers: {
        "content-type": "text/html",
        "content-security-policy": "frame-ancestors 'none'",
        "set-cookie": "s=1",
      },
    });
  for (const m of [
    "^~ /q/",
    "^~ /s/",
    "^~ /i/",
    "^~ /share/og/",
    "^~ /ingest/",
    "^~ /ingest/static/",
  ]) {
    const res = proxyResponse(up(), ruleOf(m));
    assert.deepEqual(
      [...res.headers.keys()].sort(),
      ["content-security-policy", "content-type", "set-cookie"],
      m,
    );
    assert.equal(
      res.headers.get("content-security-policy"),
      "frame-ancestors 'none'",
    );
    assert.equal(await res.text(), "<html>");
  }
  const auth = proxyResponse(up(), ruleOf("^~ /__/auth/"));
  assert.equal(auth.headers.get("cache-control"), "no-store");
  assert.equal(auth.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    auth.headers.get("strict-transport-security"),
    "max-age=31536000; includeSubDomains",
  );
  // Added next to the upstream's own policy, as nginx's add_header does.
  assert.match(
    auth.headers.get("content-security-policy")!,
    /frame-ancestors 'none'/,
  );
  assert.match(
    auth.headers.get("content-security-policy")!,
    /frame-ancestors 'self' https:\/\/web\.telegram\.org/,
  );
});

test("an auth response with an error status still gets the `always` headers", () => {
  const res = proxyResponse(
    new Response("no", { status: 404 }),
    ruleOf("^~ /__/auth/"),
  );
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("hop-by-hop response headers are dropped; empty-body statuses survive", () => {
  const res = proxyResponse(
    new Response(null, {
      status: 204,
      headers: { connection: "close", "keep-alive": "x", "x-up": "1" },
    }),
    ruleOf("^~ /q/"),
  );
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("connection"), null);
  assert.equal(res.headers.get("keep-alive"), null);
  assert.equal(res.headers.get("x-up"), "1");
  const nm = proxyResponse(
    new Response(null, { status: 304 }),
    ruleOf("^~ /q/"),
  );
  assert.equal(nm.status, 304);
});

test("not modelled: a redirect Location is not rewritten (nginx's proxy_redirect default is)", () => {
  const res = proxyResponse(
    new Response(null, {
      status: 301,
      headers: { location: "https://share.example.test/share/q/abc" },
    }),
    ruleOf("^~ /q/"),
  );
  assert.equal(
    res.headers.get("location"),
    "https://share.example.test/share/q/abc",
  );
  assert.ok(notModelled.some((n) => /proxy_redirect/.test(n.what)));
});

test("wrangler.jsonc names the env hosts the table needs, as placeholders, with no route and no secret", () => {
  const text = readFileSync(
    new URL("../wrangler.jsonc", import.meta.url),
    "utf8",
  );
  const code = text
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
  assert.doesNotMatch(code, /"routes?"\s*:/);
  assert.doesNotMatch(code, /"(account_id|secrets?|zone_id|custom_domain)"/);
  const vars = /"vars"\s*:\s*\{([^}]*)\}/.exec(code)![1]!;
  const entries = [...vars.matchAll(/"(\w+)"\s*:\s*"([^"]*)"/g)];
  const needed = proxySpecs
    .flatMap((s) => ("env" in s.host ? [s.host.env] : []))
    .filter((n, i, a) => a.indexOf(n) === i)
    .sort();
  assert.deepEqual(entries.map((e) => e[1]).sort(), needed);
  for (const e of entries) assert.match(e[2]!, /\.invalid$/);
});

test("/__/auth/ replaces upstream Cache-Control max-age=1800 with strictly no-store while keeping other headers", () => {
  const upstream = new Response("<html>auth</html>", {
    status: 200,
    headers: {
      "cache-control": "public, max-age=1800",
      "content-security-policy": "default-src 'self'",
      "content-type": "text/html; charset=utf-8",
    },
  });
  const res = proxyResponse(upstream, ruleOf("^~ /__/auth/"));
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(
    res.headers.get("content-security-policy"),
    "default-src 'self', frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://line.me https://*.line.me",
  );
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");

  // Other proxy routes without no-store keep upstream Cache-Control untouched.
  const shareUp = new Response("ok", {
    status: 200,
    headers: { "cache-control": "public, max-age=60" },
  });
  const shareRes = proxyResponse(shareUp, ruleOf("^~ /q/"));
  assert.equal(shareRes.headers.get("cache-control"), "public, max-age=60");
});
