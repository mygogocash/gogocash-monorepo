import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { arg, parseConf, type Node } from "./parseNginxConf.ts";
import {
  hostRedirects,
  locationRules,
  mapDirectives,
  normalizePath,
  PAGE_CSP,
  rateLimitZones,
  redirectFor,
  resolveRequest,
  resolveNormalizedLocation,
  serverSettings,
  staticFiles,
  type Facts,
  type Header,
  type Kind,
  type LocationRule,
} from "./routes.ts";

// The real template, never a copy. The path is the same from src/ and dist/.
const TEMPLATE = new URL(
  "../../../apps/app/nginx.conf.template",
  import.meta.url,
);

function factsOf(n: Node): Facts & { match: string } {
  const [, a, b] = n.tokens;
  const match = b === undefined ? a! : `${a} ${b}`;
  const kids = n.children ?? [];
  const f: Facts & { match: string } = { match, headers: [] };
  f.defaultType = arg(n, "default_type")?.[0];
  const types = kids.find((c) => c.tokens[0] === "types");
  if (types) f.types = (types.children ?? []).map((t) => t.tokens.join(" "));
  f.charset = arg(n, "charset")?.[0];
  f.expires = arg(n, "expires")?.[0];
  f.tryFiles = arg(n, "try_files")?.join(" ");
  const ret = arg(n, "return");
  if (ret) f.returns = { status: Number(ret[0]), target: ret[1] };
  const upstream = arg(n, "proxy_pass")?.[0];
  if (upstream) {
    const set = kids
      .filter((c) => c.tokens[0] === "proxy_set_header")
      .map((c) => c.tokens);
    f.proxy = {
      upstream,
      host: set.find((t) => t[1] === "Host")![2]!,
      clears: set.filter((t) => t[2] === "").map((t) => t[1]!),
      // Every other proxy_set_header: a new one must show up here.
      sets: set
        .filter((t) => t[1] !== "Host" && t[2] !== "")
        .map((t): [string, string] => [t[1]!, t[2]!]),
      sslServerName: arg(n, "proxy_ssl_server_name")?.[0] === "on",
      sslName: arg(n, "proxy_ssl_name")![0]!,
      maxBody: arg(n, "client_max_body_size")?.[0],
    };
  }
  const limit = arg(n, "limit_req");
  if (limit) f.rateLimit = limit.join(" ");
  if (arg(n, "internal")) f.internal = true;
  // An `if` inside a location is an implicit location of its own: what it
  // holds applies when its condition does, and an add_header there replaces
  // the location's headers. The table pins each block, condition and content.
  const ifs = kids.filter((c) => c.tokens[0] === "if");
  if (ifs.length)
    f.ifs = ifs.map((c) => ({
      condition: c.tokens.slice(1).join(" "),
      directives: (c.children ?? []).map((d) => d.tokens),
    }));
  f.headers = kids
    .filter((c) => c.tokens[0] === "add_header")
    .map((c): Header => [c.tokens[1]!, c.tokens[2]!, c.tokens[3] === "always"]);
  const nested = kids.filter((c) => c.tokens[0] === "location").map(factsOf);
  if (nested.length)
    f.nested = nested.map((x) => ({ kind: classify(x), ...x }));
  return f;
}

function classify(f: Facts & { match: string }): Kind {
  if (f.internal) return "internal";
  if (f.proxy) return "proxy";
  if (f.returns && f.returns.status >= 300 && f.returns.status < 400)
    return "redirect";
  if (f.returns) return "status";
  if (f.match === "/") return "page";
  if (f.match.startsWith("=")) return "exact-file";
  if (f.match.startsWith("~")) return "regex";
  return "prefix";
}

// Normal form for comparison: sorted headers and no undefined keys. The
// content security policy is compared byte for byte like every other value.
function norm(rule: Facts & { match: string }, fromTable: boolean): unknown {
  const kind = fromTable ? (rule as LocationRule).kind : classify(rule);
  const copy = { ...rule, kind } as Record<string, unknown>;
  copy.headers = [...(rule.headers as Header[])].sort((x, y) =>
    x[0].localeCompare(y[0]),
  );
  if (rule.nested) copy.nested = rule.nested.map((x) => norm(x, fromTable));
  return JSON.parse(JSON.stringify(copy));
}

// Key order does not matter between the table and the template.
const canon = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x).sort(([a], [b]) => a.localeCompare(b)),
        )
      : x,
  );

// Every directive the table understands, by level. nginx directives that touch
// a response (proxy_hide_header, proxy_pass_header, proxy_ignore_headers,
// proxy_redirect, more_set_headers, ...) are not in the lists, so a template
// that gains one fails here until the table models it. The same list serves
// every location, nested ones included.
const LOCATION_DIRECTIVES = new Set([
  "default_type",
  "types",
  "charset",
  "charset_types",
  "expires",
  "add_header",
  "try_files",
  "return",
  "proxy_pass",
  "proxy_set_header",
  "proxy_ssl_server_name",
  "proxy_ssl_name",
  "client_max_body_size",
  "limit_req",
  "internal",
  "location",
  "gzip_types",
  "gzip_vary",
  "if",
]);
const SERVER_DIRECTIVES = new Set([
  "listen",
  "server_name",
  "absolute_redirect",
  "port_in_redirect",
  "root",
  "index",
  "location",
  "gzip",
  "gzip_types",
  "gzip_min_length",
  "return",
]);
const TOP_DIRECTIVES = new Set(["limit_req_zone", "map", "server"]);

function unknownDirectives(
  scope: string,
  nodes: Node[],
  allowed: Set<string>,
  out: string[],
  locations = false,
): void {
  for (const n of nodes) {
    const name = n.tokens[0]!;
    if (!allowed.has(name)) {
      out.push(`${scope} has a directive the table does not model: ${name}`);
    } else if (name === "location" && n.children) {
      const label = n.tokens.slice(1).join(" ");
      unknownDirectives(
        `location "${label}"`,
        n.children,
        LOCATION_DIRECTIVES,
        out,
        true,
      );
    } else if (!locations && name === "server" && n.children) {
      unknownDirectives("a server block", n.children, SERVER_DIRECTIVES, out);
    }
  }
}

/** Everything the template has that the table lacks, or says differently. */
function problems(templateText: string): string[] {
  const out: string[] = [];
  const nodes = parseConf(templateText);
  unknownDirectives("the template", nodes, TOP_DIRECTIVES, out);
  const servers = nodes.filter((n) => n.tokens[0] === "server");
  const main = servers.find(
    (s) => !arg(s, "server_name")!.includes("beta.gogocash.co"),
  );
  assert.ok(main, "main server block");
  const fromTemplate = new Map(
    (main.children ?? [])
      .filter((c) => c.tokens[0] === "location")
      .map((c) => [factsOf(c).match, factsOf(c)]),
  );
  const fromTable = new Map(locationRules.map((r) => [r.match, r]));
  for (const key of fromTemplate.keys())
    if (!fromTable.has(key))
      out.push(`template location "${key}" is not in the table`);
  for (const key of fromTable.keys())
    if (!fromTemplate.has(key))
      out.push(`table location "${key}" is not in the template`);
  for (const [key, t] of fromTemplate) {
    const r = fromTable.get(key);
    if (r && canon(norm(t, false)) !== canon(norm(r, true)))
      out.push(`location "${key}" differs from the template`);
  }
  // nginx inherits add_header and expires into every location that has none
  // of its own, so a server-level or http-level one changes the headers of
  // every location the table lists without them.
  for (const s of servers)
    for (const name of ["add_header", "expires"])
      if ((s.children ?? []).some((c) => c.tokens[0] === name))
        out.push(`server-level ${name} is inherited by the locations`);
  if (nodes.some((n) => n.tokens[0] === "add_header"))
    out.push("http-level add_header is inherited by the locations");
  const files = { root: arg(main, "root")![0], index: arg(main, "index")![0] };
  if (JSON.stringify(files) !== JSON.stringify(staticFiles))
    out.push("root or index differ from the template");
  const maps = nodes
    .filter((n) => n.tokens[0] === "map")
    .map((n) => ({
      source: n.tokens[1],
      variable: n.tokens[2],
      entries: (n.children ?? []).map((c) => c.tokens),
    }));
  if (JSON.stringify(maps) !== JSON.stringify(mapDirectives))
    out.push("map directives differ from the template");
  const hosts = servers
    .filter((s) => s !== main)
    .map((s) => ({
      host: arg(s, "server_name")![0],
      status: Number(arg(s, "return")![0]),
      to: arg(s, "return")![1],
    }));
  if (JSON.stringify(hosts) !== JSON.stringify(hostRedirects))
    out.push("host redirects differ from the template");
  const settings = {
    absolute_redirect: arg(main, "absolute_redirect")![0],
    port_in_redirect: arg(main, "port_in_redirect")![0],
  };
  if (JSON.stringify(settings) !== JSON.stringify(serverSettings))
    out.push("redirect settings differ from the template");
  const zones = nodes
    .filter((n) => n.tokens[0] === "limit_req_zone")
    .map((n) => n.tokens.slice(1).join(" "));
  if (JSON.stringify(zones) !== JSON.stringify(rateLimitZones))
    out.push("rate limit zones differ from the template");
  return out;
}

const source = readFileSync(TEMPLATE, "utf8");

test("parity: the table holds every rule the template has and nothing else", () => {
  assert.deepEqual(problems(source), []);
});

test("parity: a new exact-match location in the template is caught", () => {
  const edited = source.replace(
    /^server \{/m,
    "server {\n    location = /x { return 404; }",
  );
  assert.deepEqual(problems(edited), [
    'template location "= /x" is not in the table',
  ]);
});

test("parity: a new redirect in the template is caught", () => {
  const edited = source.replace(
    /return 301 \/privacy-notice;/,
    "return 301 /privacy-notice;\n    }\n    location = /old {\n        return 301 /new;",
  );
  assert.deepEqual(problems(edited), [
    'template location "= /old" is not in the table',
  ]);
  const changed = source.replace(
    "return 301 /privacy-notice;",
    "return 302 /privacy-notice;",
  );
  assert.deepEqual(problems(changed), [
    'location "= /privacy-policy" differs from the template',
  ]);
});

test("parity: a new map entry or a changed header in the template is caught", () => {
  const edited = source.replace(
    "default             0;",
    'default             0;\n    "~*text/x-new" 2;',
  );
  assert.deepEqual(problems(edited), [
    "map directives differ from the template",
  ]);
  const header = source.replace(
    /location = \/ads\.txt \{/,
    'location = /ads.txt {\n        add_header X-New "1" always;',
  );
  assert.deepEqual(problems(header), [
    'location "= /ads.txt" differs from the template',
  ]);
});

test("the table counts by kind", () => {
  const count = (k: Kind) => locationRules.filter((r) => r.kind === k).length;
  assert.deepEqual(
    {
      exact: count("exact-file"),
      redirects: count("redirect") + hostRedirects.length,
      status: count("status"),
      maps: mapDirectives.length,
      prefixes: count("prefix") + count("internal"),
      regex: count("regex"),
      proxies: count("proxy"),
      page: count("page"),
    },
    {
      exact: 15,
      redirects: 4,
      status: 1,
      maps: 4,
      prefixes: 5,
      regex: 2,
      proxies: 7,
      page: 1,
    },
  );
});

test("missing exact files answer from their own rule, never the app page", () => {
  for (const path of [
    "/ads.txt",
    "/app-ads.txt",
    "/robots.txt",
    "/sw.js",
    "/.well-known/assetlinks.json",
  ]) {
    const rule = resolveNormalizedLocation(path);
    assert.equal(rule?.kind, "exact-file", path);
    assert.equal(rule?.tryFiles, "$uri =404", path);
    assert.ok(
      rule?.headers.some(
        ([n, v]) => n === "X-Content-Type-Options" && v === "nosniff",
      ),
      path,
    );
  }
  assert.equal(resolveNormalizedLocation("/ads.txt/")?.kind, "page");
  assert.equal(resolveNormalizedLocation("/home")?.kind, "page");
});

test("exact files carry the type and cache header of the template", () => {
  assert.equal(
    resolveNormalizedLocation("/site.webmanifest")?.defaultType,
    "application/manifest+json",
  );
  assert.deepEqual(resolveNormalizedLocation("/sitemap.md")?.types, []);
  assert.equal(
    resolveNormalizedLocation("/sitemap.md")?.defaultType,
    "text/markdown",
  );
  assert.equal(resolveNormalizedLocation("/favicon.ico")?.expires, "7d");
  assert.deepEqual(
    resolveNormalizedLocation("/favicon.ico")?.headers.find(
      ([n]) => n === "Cache-Control",
    ),
    ["Cache-Control", "public", false],
  );
  assert.equal(
    resolveNormalizedLocation("/.well-known/api-catalog")?.defaultType,
    "application/linkset+json",
  );
});

test("well-known paths: the longest prefix wins, and nested markdown gets its type", () => {
  assert.equal(
    resolveNormalizedLocation("/.well-known/other")?.match,
    "^~ /.well-known/",
  );
  assert.equal(
    resolveNormalizedLocation("/.well-known/agent-skills/index.json")?.match,
    "^~ /.well-known/agent-skills/",
  );
  assert.equal(
    resolveNormalizedLocation("/.well-known/agent-skills/a/SKILL.md")?.match,
    "~ \\.md$",
  );
  assert.equal(
    resolveNormalizedLocation("/.well-known/x.map")?.match,
    "^~ /.well-known/",
  );
});

test("source maps answer 404 and win over the plain /_expo/ and /assets/ prefixes", () => {
  for (const path of [
    "/index.js.map",
    "/_expo/static/js/web/a.js.map",
    "/assets/x.MAP",
    "/shop/1.map",
  ]) {
    const rule = resolveNormalizedLocation(path);
    assert.equal(rule?.kind, "status", path);
    assert.deepEqual(rule?.returns, { status: 404 }, path);
  }
  assert.equal(
    resolveNormalizedLocation("/ingest/static/x.js.map")?.kind,
    "proxy",
  );
  assert.equal(resolveNormalizedLocation("/q/x.map")?.kind, "proxy");
});

test("cache classes: hashed bundles and fonts beat their prefix, other files use it", () => {
  assert.equal(
    resolveNormalizedLocation("/_expo/static/js/web/entry-1.js")?.match,
    "~ ^/_expo/static/js/.+\\.js$",
  );
  assert.equal(
    resolveNormalizedLocation("/_expo/static/css/a.css")?.match,
    "/_expo/",
  );
  assert.equal(
    resolveNormalizedLocation("/assets/fonts/A.ttf")?.match,
    "~ ^/assets/.+\\.ttf$",
  );
  assert.equal(resolveNormalizedLocation("/assets/a.png")?.match, "/assets/");
  assert.equal(resolveNormalizedLocation("/_md/index.md")?.kind, "internal");
});

test("proxy rules keep what the template sets", () => {
  assert.equal(
    resolveNormalizedLocation("/ingest/static/a.js")?.proxy?.upstream,
    "https://us-assets.i.posthog.com/static/",
  );
  assert.equal(
    resolveNormalizedLocation("/ingest/e/")?.proxy?.upstream,
    "https://us.i.posthog.com/",
  );
  assert.deepEqual(resolveNormalizedLocation("/ingest/e/")?.proxy?.clears, [
    "Cookie",
    "Referer",
  ]);
  assert.equal(resolveNormalizedLocation("/ingest/e/")?.proxy?.maxBody, "1m");
  assert.equal(
    resolveNormalizedLocation("/ingest/e/")?.rateLimit,
    "zone=posthog_ingest burst=40 nodelay",
  );
  assert.equal(
    resolveNormalizedLocation("/q/abc")?.proxy?.upstream,
    "https://${SHARE_API_HOST}/share/q/",
  );
  assert.deepEqual(resolveNormalizedLocation("/q/abc")?.proxy?.clears, [
    "Cookie",
    "CF-Connecting-IP",
  ]);
  assert.equal(
    resolveNormalizedLocation("/__/auth/handler")?.proxy?.upstream,
    "https://${FIREBASE_HELPER_HOST}",
  );
  assert.equal(
    resolveNormalizedLocation("/share/og/a.png")?.proxy?.upstream,
    "https://${SHARE_API_HOST}/share/og/",
  );
});

test("the three legacy paths redirect with a relative Location and no query", () => {
  assert.deepEqual(redirectFor("app.gogocash.co", "/privacy-policy", "?a=1"), {
    status: 301,
    location: "/privacy-notice",
  });
  assert.deepEqual(redirectFor("app.gogocash.co", "/term-of-use", ""), {
    status: 301,
    location: "/terms-of-service",
  });
  assert.deepEqual(redirectFor("app.gogocash.co", "/terms", ""), {
    status: 301,
    location: "/terms-of-service",
  });
  assert.equal(redirectFor("app.gogocash.co", "/terms/", ""), undefined);
  assert.equal(
    redirectFor("app.gogocash.co", "/privacy-notice", ""),
    undefined,
  );
});

test("the beta host redirects to the app host, keeping path and query", () => {
  assert.deepEqual(redirectFor("beta.gogocash.co", "/shop/1", "?ref=A"), {
    status: 308,
    location: "https://app.gogocash.co/shop/1?ref=A",
  });
  assert.deepEqual(redirectFor("beta.gogocash.co", "/", ""), {
    status: 308,
    location: "https://app.gogocash.co/",
  });
  assert.deepEqual(redirectFor("BETA.gogocash.co", "/terms", ""), {
    status: 308,
    location: "https://app.gogocash.co/terms",
  });
});

test("redirects never carry a host or a port, except the beta alias", () => {
  for (const r of locationRules.filter((x) => x.kind === "redirect")) {
    assert.match(r.returns?.target ?? "", /^\/[^/]/, r.match);
  }
  assert.deepEqual(serverSettings, {
    absolute_redirect: "off",
    port_in_redirect: "off",
  });
});

test("every rule has the nosniff header, except the pass-through and source-map rules", () => {
  const without = locationRules
    .filter(
      (r) =>
        !r.headers.some(
          ([n, v]) => n === "X-Content-Type-Options" && v === "nosniff",
        ),
    )
    .map((r) => r.match);
  assert.deepEqual(
    without.sort(),
    [
      "= /privacy-policy",
      "= /term-of-use",
      "= /terms",
      "^~ /ingest/",
      "^~ /ingest/static/",
      "^~ /q/",
      "^~ /s/",
      "^~ /i/",
      "^~ /share/og/",
      "~* \\.map$",
    ].sort(),
  );
});

test("parity: a server-level or http-level add_header or expires is caught (lows 1)", () => {
  const server = source.replace(
    /^server \{/m,
    'server {\n    add_header X-Frame-Options "DENY" always;',
  );
  assert.deepEqual(problems(server), [
    "a server block has a directive the table does not model: add_header",
    "server-level add_header is inherited by the locations",
  ]);
  const expires = source.replace(/^server \{/m, "server {\n    expires 1h;");
  assert.deepEqual(problems(expires), [
    "a server block has a directive the table does not model: expires",
    "server-level expires is inherited by the locations",
  ]);
  const http = `add_header X-Top "1";\n${source}`;
  assert.deepEqual(problems(http), [
    "the template has a directive the table does not model: add_header",
    "http-level add_header is inherited by the locations",
  ]);
});

test("parity: a new non-empty proxy_set_header, ssl setting, root or index is caught (lows 3, 6)", () => {
  const set = source.replace(
    'proxy_set_header Cookie "";',
    'proxy_set_header Cookie "";\n        proxy_set_header X-New "1";',
  );
  assert.deepEqual(problems(set), [
    'location "^~ /ingest/static/" differs from the template',
  ]);
  const xff = source.replaceAll(
    "proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
    "proxy_set_header X-Forwarded-For $remote_addr;",
  );
  assert.equal(problems(xff).length, 7);
  const ssl = source.replaceAll(
    "proxy_ssl_server_name on;",
    "proxy_ssl_server_name off;",
  );
  assert.equal(problems(ssl).length, 7);
  const name = source.replace(
    "proxy_ssl_name us.i.posthog.com;",
    "proxy_ssl_name other.example;",
  );
  assert.deepEqual(problems(name), [
    'location "^~ /ingest/" differs from the template',
  ]);
  assert.deepEqual(
    problems(source.replace("index  index.html;", "index  home.html;")),
    ["root or index differ from the template"],
  );
  assert.deepEqual(
    problems(source.replace("root   /usr/share/nginx/html;", "root /srv;")),
    ["root or index differ from the template"],
  );
});

test("the page content security policy is the template's line, byte for byte", () => {
  const line =
    /add_header Content-Security-Policy "(default-src[^"]*)" always;/.exec(
      source,
    );
  assert.ok(line, "the page policy line");
  assert.equal(PAGE_CSP, line[1]);
  // envsubst and the Dockerfiles' sed touch only ${PORT}, ${FIREBASE_HELPER_HOST}
  // and ${SHARE_API_HOST}. A policy with no `$` cannot depend on a build argument.
  assert.ok(!PAGE_CSP.includes("$"), "no variable in the policy");
  const vars = new Set([...source.matchAll(/\$\{(\w+)\}/g)].map((m) => m[1]));
  assert.deepEqual([...vars].sort(), [
    "FIREBASE_HELPER_HOST",
    "PORT",
    "SHARE_API_HOST",
  ]);
  const edited = source.replace("object-src 'none'", "object-src 'self'");
  assert.deepEqual(problems(edited), [
    'location "/" differs from the template',
  ]);
  const hash = source.replace("sha256-wvTQj+", "sha256-wvTQj-");
  assert.deepEqual(problems(hash), ['location "/" differs from the template']);
});

test("the host match ignores a port and a trailing dot (lows 8)", () => {
  for (const host of [
    "beta.gogocash.co.",
    "beta.gogocash.co.:443",
    "BETA.GOGOCASH.CO.",
  ]) {
    assert.equal(redirectFor(host, "/x", "")?.status, 308, host);
  }
  assert.equal(redirectFor("app.gogocash.co.", "/x", ""), undefined);
});

test("an outside request for the internal /_md/ path answers 404 through resolveRequest (lows 4)", () => {
  for (const path of [
    "/_md/index.md",
    "/_md/faqs.md",
    "/_md/",
    "/%5Fmd/x.md",
    "//_md/x",
    "/a/../_md/x",
    "/_md%2Fx",
    "/%2F_md/x",
  ]) {
    const r = resolveRequest(path);
    assert.equal(r.outcome, "rule", path);
    if (r.outcome !== "rule") continue;
    assert.equal(r.rule.kind, "status", path);
    assert.equal(r.rule.match, "^~ /_md/", path);
    assert.deepEqual(r.rule.returns, { status: 404 }, path);
    assert.equal(r.rule.internal, undefined, path);
  }
  // Prefix matching is case-sensitive, so these are ordinary page paths.
  for (const path of ["/_MD/x", "/_mdx/a", "/home"]) {
    const r = resolveRequest(path);
    assert.equal(r.outcome === "rule" && r.rule.kind, "page", path);
  }
});

test("resolveRequest takes the raw path and refuses what nginx refuses", () => {
  for (const raw of ["/a%zz", "/%2e%2e/x", "/a%00", "", "home", "a/b"])
    assert.deepEqual(resolveRequest(raw), { outcome: "bad-request" }, raw);
  const ok = resolveRequest("//ads%2Etxt");
  assert.equal(ok.outcome, "rule");
  if (ok.outcome === "rule") {
    assert.equal(ok.path, "/ads.txt");
    assert.equal(ok.rule.kind, "exact-file");
  }
  const map = resolveRequest("/ASSETS/a.MAP");
  assert.equal(map.outcome === "rule" && map.rule.kind, "status");
  // A query string is not part of the path: passing one is a caller error.
  assert.throws(() => resolveRequest("/a?b=1"), /query/);
  assert.throws(() => normalizePath("/a?b=1"), /query/);
});

test("parity: a directive the table does not model fails, in any location (1a)", () => {
  const cases: Array<[string, string, string]> = [
    [
      "proxy_hide_header",
      "location ^~ /q/ {",
      "proxy_hide_header X-Powered-By;",
    ],
    ["proxy_pass_header", "location ^~ /s/ {", "proxy_pass_header Server;"],
    [
      "proxy_ignore_headers",
      "location ^~ /i/ {",
      "proxy_ignore_headers Set-Cookie;",
    ],
    ["proxy_redirect", "location ^~ /share/og/ {", "proxy_redirect off;"],
    [
      "proxy_hide_header",
      "location ^~ /ingest/ {",
      "proxy_hide_header Set-Cookie;",
    ],
    ["gzip_proxied", "location = /sw.js {", "gzip_proxied any;"],
    ["more_set_headers", "location = /ads.txt {", 'more_set_headers "X: 1";'],
    [
      "limit_req_status",
      "location ^~ /ingest/static/ {",
      "limit_req_status 429;",
    ],
  ];
  for (const [name, anchor, line] of cases) {
    assert.ok(source.includes(anchor), anchor);
    const edited = source.replace(anchor, `${anchor}\n        ${line}`);
    const found = problems(edited);
    assert.ok(
      found.some((p) => p.endsWith(`does not model: ${name}`)),
      `${name}: ${found.join(" | ")}`,
    );
  }
  const nested = source.replace(
    "location ~ \\.md$ {",
    "location ~ \\.md$ {\n            proxy_hide_header X;",
  );
  assert.ok(problems(nested).some((p) => p.includes("proxy_hide_header")));
  const server = source.replace(
    "absolute_redirect off;",
    "absolute_redirect off;\n    proxy_hide_header X;",
  );
  assert.ok(problems(server).some((p) => p.includes("a server block")));
  const top = `proxy_hide_header X;\n${source}`;
  assert.ok(problems(top).some((p) => p.includes("the template has")));
});

test("parity: the if block of the page location is pinned, condition and content (1b, 1c)", () => {
  assert.deepEqual(resolveNormalizedLocation("/home")?.ifs, [
    {
      condition: "(-f $document_root$markdown_variant)",
      directives: [["rewrite", "^", "$markdown_variant", "last"]],
    },
  ]);
  for (const line of [
    'add_header X-If "1" always;',
    "expires 1h;",
    "return 404;",
    "proxy_hide_header X;",
  ]) {
    const edited = source.replace(
      "rewrite ^ $markdown_variant last;",
      `rewrite ^ $markdown_variant last;\n            ${line}`,
    );
    assert.deepEqual(
      problems(edited),
      ['location "/" differs from the template'],
      line,
    );
  }
  const cond = source.replace(
    "if (-f $document_root$markdown_variant)",
    "if (-d $document_root$markdown_variant)",
  );
  assert.deepEqual(problems(cond), ['location "/" differs from the template']);
  const second = source.replace(
    "        try_files $uri $uri/ $uri.html /index.html;",
    '        if ($request_method = POST) { add_header X-P "1"; }\n        try_files $uri $uri/ $uri.html /index.html;',
  );
  assert.deepEqual(problems(second), [
    'location "/" differs from the template',
  ]);
});

test("normalizePath does what nginx does before it picks a location (lows 5)", () => {
  const same: Array<[string, string]> = [
    ["/", "/"],
    ["//", "/"],
    ["/a//b///c", "/a/b/c"],
    ["/a/./b", "/a/b"],
    ["/a/b/../c", "/a/c"],
    ["/a/b/..", "/a/"],
    ["/a/.", "/a/"],
    ["/a/b/", "/a/b/"],
    ["/%61ds.txt", "/ads.txt"],
    ["/ads%2Etxt", "/ads.txt"],
    ["/%2e/ads.txt", "/ads.txt"],
    ["/x/%2e%2e/ads.txt", "/ads.txt"],
    ["/a%2Fb", "/a/b"],
    ["/a%2F%2Fb", "/a/b"],
    ["/_md%2Findex.md", "/_md/index.md"],
    ["/.well-known/assetlinks.json", "/.well-known/assetlinks.json"],
    ["/a/..b/.c/d.", "/a/..b/.c/d."],
    ["/caf%C3%A9", "/cafÃ©"],
  ];
  for (const [raw, want] of same) assert.equal(normalizePath(raw), want, raw);
  // nginx answers 400 for these. Not run against nginx here (see the report).
  for (const raw of [
    "/..",
    "/../x",
    "/%2e%2e/x",
    "/a%00b",
    "/a%zz",
    "/a%4",
    "",
    "home",
    "a/b",
    "%2Fhome",
  ])
    assert.equal(normalizePath(raw), undefined, raw);
  // A decoded path reaches the right location, never the app page.
  assert.equal(
    resolveNormalizedLocation(normalizePath("//ads%2Etxt")!)?.kind,
    "exact-file",
  );
  assert.equal(
    resolveNormalizedLocation(normalizePath("/ASSETS/a.MAP")!)?.kind,
    "status",
  );
});
