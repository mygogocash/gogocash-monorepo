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

// nginx inheritance, as far as it was verified (see the report and the doc):
// `add_header` is inherited "if and only if there are no add_header directives
// defined on the current level" (ngx_http_headers_module docs). `expires`,
// `default_type`, `charset` and `types` are simple directives that nginx merges
// from the previous level when the block sets none; the docs of `expires` say
// nothing about it, so that part rests on nginx's source and is not run here.
// The table holds the effective values of each block, so the oracle does too.
function factsOf(n: Node, parent?: Facts): Facts & { match: string } {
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
  if (parent) {
    if (f.headers.length === 0) f.headers = [...parent.headers];
    f.defaultType ??= parent.defaultType;
    f.charset ??= parent.charset;
    f.expires ??= parent.expires;
    if (f.types === undefined && parent.types) f.types = [...parent.types];
  }
  const nested = kids
    .filter((c) => c.tokens[0] === "location")
    .map((c) => factsOf(c, f));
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
// Each allowed name is either modelled (compared field by field) or pinned
// (its exact arguments are compared per block, see PINNED). The test below
// fails for a name that is neither, so no allowed directive goes uncompared.
const LOCATION_MODELLED = [
  "default_type",
  "types",
  "charset",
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
  "if",
];
const LOCATION_PINNED = ["charset_types", "gzip_types", "gzip_vary"];
const SERVER_MODELLED = [
  "server_name",
  "absolute_redirect",
  "port_in_redirect",
  "root",
  "index",
  "location",
  "return",
];
const SERVER_PINNED = ["listen", "gzip", "gzip_types", "gzip_min_length"];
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

// Argument counts (after the name) of the directives the table models by their
// first argument. A parser that reads `expires 1y 2y` as `1y` would hide the
// second value, so any other count fails. `add_header` may take `always` as a
// third argument and nothing else.
const ARITY: Record<string, [min: number, max: number]> = {
  default_type: [1, 1],
  charset: [1, 1],
  expires: [1, 1],
  proxy_pass: [1, 1],
  proxy_ssl_server_name: [1, 1],
  proxy_ssl_name: [1, 1],
  client_max_body_size: [1, 1],
  internal: [0, 0],
  add_header: [2, 3],
  proxy_set_header: [2, 2],
  return: [1, 2],
  server_name: [1, 1],
  absolute_redirect: [1, 1],
  port_in_redirect: [1, 1],
  root: [1, 1],
  index: [1, 1],
};

function arityProblems(scope: string, nodes: Node[], out: string[]): void {
  for (const n of nodes) {
    const name = n.tokens[0]!;
    const range = ARITY[name];
    const count = n.tokens.length - 1;
    if (range && !n.children && (count < range[0] || count > range[1]))
      out.push(
        `${scope}: ${name} has ${count} arguments, expected ${range[0]} to ${range[1]}`,
      );
    if (
      name === "add_header" &&
      n.tokens[3] !== undefined &&
      n.tokens[3] !== "always"
    )
      out.push(`${scope}: add_header takes only "always" as a third argument`);
    if (
      n.children &&
      (name === "server" || name === "location" || name === "if")
    )
      arityProblems(
        name === "server"
          ? "a server block"
          : `${scope} ${n.tokens.slice(1).join(" ")}`.trim(),
        n.children,
        out,
      );
  }
}

// The directives the table does not model but the allow-list accepts, with
// their exact arguments in every block that has them. Any edit fails the test
// and forces a look. What the Worker must do when one changes:
// - charset_types: the types that get `; charset=utf-8` in Content-Type. Change
//   the Worker's charset rule for those files in step.
// - gzip_types, gzip_min_length, gzip, gzip_vary: which bodies are compressed
//   and whether `Vary: Accept-Encoding` is sent. On Workers, compression is
//   the platform's; check what it does before keeping the old claim.
// - listen: the port and `default_server`; the beta host is a name-based
//   server next to the default one. Re-check which host answers what.
const PINNED: Record<string, string[][]> = {
  "server _": [
    ["listen", "${PORT}", "default_server"],
    ["listen", "[::]:${PORT}", "default_server"],
    ["gzip", "on"],
    [
      "gzip_types",
      "text/plain",
      "text/css",
      "text/markdown",
      "application/javascript",
      "application/json",
      "application/manifest+json",
      "application/xml",
      "application/rss+xml",
      "image/svg+xml",
    ],
    ["gzip_min_length", "1024"],
  ],
  "server beta.gogocash.co": [
    ["listen", "${PORT}"],
    ["listen", "[::]:${PORT}"],
  ],
  "location = /sitemap.md": [["charset_types", "text/markdown"]],
  "location = /skills.md": [["charset_types", "text/markdown"]],
  "location = /auth.md": [["charset_types", "text/markdown"]],
  "location = /rss.xml": [["charset_types", "application/rss+xml"]],
  "location = /sitemap.xml": [["charset_types", "application/xml"]],
  "location ~ \\.md$": [["charset_types", "text/markdown"]],
  "location ^~ /_md/": [["charset_types", "text/markdown"]],
  "location ~ ^/assets/.+\\.ttf$": [
    ["gzip_types", "font/ttf"],
    ["gzip_vary", "on"],
  ],
};

function pinnedOf(nodes: Node[]): Record<string, string[][]> {
  const out: Record<string, string[][]> = {};
  const add = (key: string, tokens: string[]) => (out[key] ??= []).push(tokens);
  const walkLocation = (loc: Node) => {
    for (const c of loc.children ?? []) {
      if (LOCATION_PINNED.includes(c.tokens[0]!))
        add(`location ${loc.tokens.slice(1).join(" ")}`, c.tokens);
      if (c.tokens[0] === "location") walkLocation(c);
    }
  };
  for (const srv of nodes.filter((n) => n.tokens[0] === "server")) {
    const key = `server ${arg(srv, "server_name")![0]}`;
    for (const c of srv.children ?? []) {
      if (SERVER_PINNED.includes(c.tokens[0]!)) add(key, c.tokens);
      if (c.tokens[0] === "location") walkLocation(c);
    }
  }
  return out;
}

/**
 * The prefix locations nginx redirects when the slash is missing: a prefix
 * (no `=`, no regex; `^~` counts) ending in `/`, handled by proxy_pass, with
 * no exact `= /x` location for the slash-less URI. Read from the template.
 */
function proxiedPrefixes(main: Node): string[] {
  const locs = (main.children ?? []).filter((c) => c.tokens[0] === "location");
  const exact = new Set(
    locs.filter((l) => l.tokens[1] === "=").map((l) => l.tokens[2]),
  );
  return locs
    .filter((l) => {
      const path = l.tokens[l.tokens.length - 1]!;
      const mod = l.tokens.length === 3 ? l.tokens[1] : "";
      return (
        (mod === "" || mod === "^~") &&
        path.endsWith("/") &&
        path.length > 1 &&
        arg(l, "proxy_pass") !== undefined &&
        !exact.has(path.slice(0, -1))
      );
    })
    .map((l) => l.tokens[l.tokens.length - 1]!);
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
  arityProblems("the template", nodes, out);
  const pinned = pinnedOf(nodes);
  for (const key of new Set([...Object.keys(pinned), ...Object.keys(PINNED)]))
    if (canon(pinned[key]) !== canon(PINNED[key]))
      out.push(`pinned directives of ${key} differ from the template`);
  // The automatic trailing-slash redirect. The expected set comes from the
  // template; the table is probed for it, so a proxied prefix the Worker
  // does not redirect (or one it redirects too much) fails here.
  const want = proxiedPrefixes(main);
  const probe = (path: string) => resolveRequest(path.slice(0, -1));
  for (const prefix of want) {
    const got = probe(prefix);
    if (got.outcome !== "redirect" || got.location !== prefix)
      out.push(`the slash-less ${prefix} does not redirect to ${prefix}`);
  }
  for (const r of locationRules) {
    const path = r.match.replace(/^(\^~ )/, "");
    if (!path.startsWith("/") || !path.endsWith("/") || path === "/") continue;
    if (want.includes(path)) continue;
    if (probe(path).outcome === "redirect")
      out.push(`the slash-less ${path} redirects but the template does not`);
  }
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
  assert.deepEqual(redirectFor("app.gogocash.co", "/privacy-policy?a=1"), {
    status: 301,
    location: "/privacy-notice",
  });
  assert.deepEqual(redirectFor("app.gogocash.co", "/term-of-use"), {
    status: 301,
    location: "/terms-of-service",
  });
  assert.deepEqual(redirectFor("app.gogocash.co", "/terms"), {
    status: 301,
    location: "/terms-of-service",
  });
  assert.equal(redirectFor("app.gogocash.co", "/terms/"), undefined);
  assert.equal(redirectFor("app.gogocash.co", "/privacy-notice"), undefined);
});

test("the beta host redirects to the app host, keeping path and query", () => {
  assert.deepEqual(redirectFor("beta.gogocash.co", "/shop/1?ref=A"), {
    status: 308,
    location: "https://app.gogocash.co/shop/1?ref=A",
  });
  assert.deepEqual(redirectFor("beta.gogocash.co", "/"), {
    status: 308,
    location: "https://app.gogocash.co/",
  });
  assert.deepEqual(redirectFor("BETA.gogocash.co", "/terms"), {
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
    assert.equal(redirectFor(host, "/x")?.status, 308, host);
  }
  assert.equal(redirectFor("app.gogocash.co.", "/x"), undefined);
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

// ---- #6448 review: trailing-slash redirect ---------------------------------
//
// nginx docs (ngx_http_core_module, `location`): "If a location is defined by
// a prefix string that ends with the slash character, and requests are
// processed by one of proxy_pass, ..., then the special processing is
// performed. In response to a request with URI equal to this string, but
// without the trailing slash, a permanent redirect with the code 301 will be
// returned to the requested URI with the slash appended." An exact `= /x`
// location for the slash-less URI is the documented way to switch it off.
// Relied on from nginx's source, not run here: the redirect is decided during
// the static prefix search, which returns before any regex location is tried,
// so a regex that matches the slash-less URI does not pre-empt it; the
// Location is the location's own name plus `?` and the raw args when there are
// any (an empty `?` adds none). The match is on the normalised URI, so `//q`,
// `/a/../q` and `/%71` all redirect, and `/q/.` (which normalises to `/q/`)
// does not. `absolute_redirect off` in the template makes the Location relative.

const mainServer = (text: string): Node =>
  parseConf(text).find(
    (n) => n.tokens[0] === "server" && arg(n, "server_name")![0] === "_",
  )!;

test("the redirecting prefixes are read from the template and every one redirects", () => {
  const prefixes = proxiedPrefixes(mainServer(source));
  assert.deepEqual([...prefixes].sort(), [
    "/__/auth/",
    "/i/",
    "/ingest/",
    "/ingest/static/",
    "/q/",
    "/s/",
    "/share/og/",
  ]);
  for (const p of prefixes) {
    const bare = p.slice(0, -1);
    assert.deepEqual(
      resolveRequest(bare),
      { outcome: "redirect", status: 301, location: p },
      bare,
    );
    // The args are kept as sent; an empty query adds no `?`.
    assert.deepEqual(resolveRequest(bare, "a=1&b=%20x"), {
      outcome: "redirect",
      status: 301,
      location: `${p}?a=1&b=%20x`,
    });
    assert.equal(resolveRequest(bare, "").outcome, "redirect");
    assert.deepEqual(resolveRequest(bare, ""), {
      outcome: "redirect",
      status: 301,
      location: p,
    });
    // With the slash, or a longer path, the proxy answers.
    for (const path of [p, `${p}x`, `${p}x/y`]) {
      const r = resolveRequest(path);
      assert.equal(r.outcome === "rule" && r.rule.kind, "proxy", path);
    }
    // A longer name that only starts the same way is a page, not a redirect
    // (except under another proxied prefix: /ingest/staticx is under /ingest/).
    const longer = resolveRequest(`${bare}x`);
    const covered = prefixes.some((q) => q !== p && `${bare}x`.startsWith(q));
    assert.equal(
      longer.outcome === "rule" && longer.rule.kind,
      covered ? "proxy" : "page",
      bare,
    );
  }
});

test("the redirect uses the normalised URI", () => {
  for (const raw of ["//q", "/a/../q", "/%71", "/./q", "/x/%2e%2e/q"])
    assert.deepEqual(
      resolveRequest(raw),
      { outcome: "redirect", status: 301, location: "/q/" },
      raw,
    );
  // `/q/.` and `/q//` normalise to `/q/`: the proxy answers, no redirect.
  for (const raw of ["/q/.", "/q//", "/q/%2e"]) {
    const r = resolveRequest(raw);
    assert.equal(r.outcome === "rule" && r.rule.kind, "proxy", raw);
  }
  // `/ingest/static` is itself under `/ingest/`, and still redirects to its own slash.
  assert.deepEqual(resolveRequest("/ingest/static"), {
    outcome: "redirect",
    status: 301,
    location: "/ingest/static/",
  });
  // A regex location that matches the slash-less URI does not pre-empt it.
  assert.equal(resolveRequest("/q.map").outcome, "rule");
  assert.equal(resolveRequest("/s").outcome, "redirect");
});

test("non-proxy prefixes and exact locations never redirect for a missing slash", () => {
  for (const path of ["/assets", "/_expo", "/.well-known", "/_md", "/home"]) {
    const r = resolveRequest(path);
    assert.equal(r.outcome, "rule", path);
  }
  assert.equal(resolveRequest("/terms").outcome, "rule");
  assert.equal(resolveRequest("/").outcome, "rule");
});

test("redirectFor answers the trailing-slash redirect with the args kept", () => {
  assert.deepEqual(redirectFor("app.gogocash.co", "/q?ref=A"), {
    status: 301,
    location: "/q/?ref=A",
  });
  assert.deepEqual(redirectFor("app.gogocash.co", "//ingest"), {
    status: 301,
    location: "/ingest/",
  });
  assert.equal(redirectFor("app.gogocash.co", "/q/"), undefined);
});

test("parity: a proxied prefix the Worker does not redirect, or an exact sibling, is caught", () => {
  const added = source.replace(
    "    location ^~ /i/ {",
    "    location ^~ /z/ {\n        proxy_pass https://${SHARE_API_HOST}/share/z/;\n        proxy_set_header Host ${SHARE_API_HOST};\n        proxy_ssl_name ${SHARE_API_HOST};\n    }\n\n    location ^~ /i/ {",
  );
  assert.notEqual(added, source);
  assert.ok(
    problems(added).includes("the slash-less /z/ does not redirect to /z/"),
    problems(added).join(" | "),
  );
  // An exact `= /q` switches the redirect off in nginx: the table, which
  // redirects /q, is now wrong, and the test says so.
  const sibling = source.replace(
    "    location ^~ /q/ {",
    "    location = /q {\n        return 404;\n    }\n\n    location ^~ /q/ {",
  );
  assert.ok(
    problems(sibling).includes(
      "the slash-less /q/ redirects but the template does not",
    ),
    problems(sibling).join(" | "),
  );
});

// ---- #6448 review: add_header and friends inherited ------------------------

const NESTED = "location ~ \\.md$ {";
const nestedLines = (text: string): string => {
  const start = text.indexOf(NESTED);
  const end = text.indexOf("\n        }\n", start);
  return text.slice(start, end);
};

test("parity: a nested block with no add_header inherits its parent's set", () => {
  // Remove the nested block's two add_header lines.
  const block = nestedLines(source);
  const bare = block
    .split("\n")
    .filter((l) => !l.includes("add_header"))
    .join("\n");
  const removed = source.replace(block, bare);
  assert.notEqual(removed, source);
  // The parent's set is the same two headers, so what nginx sends does not change.
  assert.deepEqual(problems(removed), []);
  // Change the parent's set: nginx now sends the parent's headers for .md files,
  // and the table, which still lists its own, is wrong.
  const parentChanged = removed.replace(
    'location ^~ /.well-known/agent-skills/ {\n        default_type application/json;\n        add_header Cache-Control "no-cache";',
    'location ^~ /.well-known/agent-skills/ {\n        default_type application/json;\n        add_header Cache-Control "no-store";',
  );
  assert.notEqual(parentChanged, removed);
  assert.deepEqual(problems(parentChanged), [
    'location "^~ /.well-known/agent-skills/" differs from the template',
  ]);
  // Without the removal the nested block keeps its own, and only the parent differs.
  assert.deepEqual(
    problems(
      source.replace(
        'location ^~ /.well-known/agent-skills/ {\n        default_type application/json;\n        add_header Cache-Control "no-cache";',
        'location ^~ /.well-known/agent-skills/ {\n        default_type application/json;\n        add_header Cache-Control "no-store";',
      ),
    ),
    ['location "^~ /.well-known/agent-skills/" differs from the template'],
  );
});

test("parity: a nested block with no default_type, charset or types inherits them", () => {
  const block = nestedLines(source);
  const bare = block
    .split("\n")
    .filter((l) => !/default_type|charset utf-8|types \{ \}/.test(l))
    .join("\n");
  const removed = source.replace(block, bare);
  // The parent has default_type application/json and no types or charset: the
  // nested block's own text/markdown is gone, so the table differs.
  assert.deepEqual(problems(removed), [
    'location "^~ /.well-known/agent-skills/" differs from the template',
  ]);
});

// ---- #6448 review: every allowed directive is compared or pinned -----------

test("every allowed directive name is modelled or pinned, and nothing else is listed", () => {
  const location = new Set([...LOCATION_MODELLED, ...LOCATION_PINNED]);
  const server = new Set([...SERVER_MODELLED, ...SERVER_PINNED]);
  for (const name of LOCATION_DIRECTIVES)
    assert.ok(location.has(name), `location: ${name}`);
  for (const name of SERVER_DIRECTIVES)
    assert.ok(server.has(name), `server: ${name}`);
  assert.deepEqual([...location].sort(), [...LOCATION_DIRECTIVES].sort());
  assert.deepEqual([...server].sort(), [...SERVER_DIRECTIVES].sort());
});

test("parity: an edit of a pinned directive fails", () => {
  const edits: Array<[string, string, string]> = [
    [
      "charset_types",
      "charset_types text/markdown;",
      "charset_types text/x-other;",
    ],
    ["gzip_types", "gzip_types font/ttf;", "gzip_types font/ttf font/otf;"],
    ["gzip_vary", "gzip_vary  on;", "gzip_vary  off;"],
    ["gzip_min_length", "gzip_min_length 1024;", "gzip_min_length 256;"],
    ["gzip", "gzip            on;", "gzip            off;"],
    ["listen", "listen       ${PORT} default_server;", "listen       ${PORT};"],
    [
      "listen of the beta server",
      "server_name  beta.gogocash.co;",
      "listen 9090;\n    server_name  beta.gogocash.co;",
    ],
  ];
  for (const [label, from, to] of edits) {
    assert.ok(source.includes(from), label);
    const found = problems(source.replace(from, to));
    assert.ok(
      found.some((p) => p.startsWith("pinned directives of")),
      `${label}: ${found.join(" | ")}`,
    );
  }
  // A new pinned directive in a block that had none is caught too.
  const added = source.replace(
    "location = /llms.txt {",
    "location = /llms.txt {\n        charset_types text/plain;",
  );
  assert.ok(
    problems(added).some(
      (p) =>
        p ===
        "pinned directives of location = /llms.txt differ from the template",
    ),
  );
});

// ---- #6448 review: extra arguments ----------------------------------------

test("parity: extra or wrong arguments of a modelled directive fail", () => {
  const edits: Array<[string, string]> = [
    ["expires    1y;", "expires    1y 2y;"],
    ["expires 7d;", "expires 7d 1h;"],
    ["default_type text/plain;", "default_type text/plain text/html;"],
    ["charset utf-8;", "charset utf-8 utf-16;"],
    [
      'add_header Cache-Control "no-store" always;',
      'add_header Cache-Control "no-store" always extra;',
    ],
    [
      'add_header Cache-Control "public";',
      'add_header Cache-Control "public" never;',
    ],
    ["root   /usr/share/nginx/html;", "root   /usr/share/nginx/html /srv;"],
    ["index  index.html;", "index  index.html other.html;"],
    ["absolute_redirect off;", "absolute_redirect off on;"],
    ["return 301 /privacy-notice;", "return 301 /privacy-notice /x;"],
    ["internal;", "internal x;"],
    ["proxy_ssl_server_name on;", "proxy_ssl_server_name on off;"],
    ["client_max_body_size 1m;", "client_max_body_size 1m 2m;"],
  ];
  for (const [from, to] of edits) {
    assert.ok(source.includes(from), from);
    const found = problems(source.replace(from, to));
    assert.ok(
      found.some((p) => p.includes("argument") || p.includes("third argument")),
      `${to}: ${found.join(" | ")}`,
    );
  }
});

// ---- #6448 review: JS RegExp against PCRE ---------------------------------

test("PCRE rules: `$` also matches before a final newline, `.` matches a carriage return but not a newline", () => {
  const kind = (raw: string) => {
    const r = resolveRequest(raw);
    return r.outcome === "rule" ? `${r.rule.kind}:${r.rule.match}` : r.outcome;
  };
  // `\.map$` matches "/x.map\n" in PCRE: the map is refused, not served as a page.
  assert.equal(kind("/x.map%0A"), "status:~* \\.map$");
  assert.equal(kind("/x.MAP%0A"), "status:~* \\.map$");
  // Only before ONE final newline.
  assert.equal(kind("/x.map%0A%0A"), "page:/");
  // `.+` matches a carriage return, so this bundle name takes the bundle rule.
  assert.equal(
    kind("/_expo/static/js/a%0Db.js"),
    "regex:~ ^/_expo/static/js/.+\\.js$",
  );
  // `.+` does not match a newline: the plain prefix applies.
  assert.equal(kind("/_expo/static/js/a%0Ab.js"), "prefix:/_expo/");
  // And the final-newline rule holds for the bundle rule and the font rule.
  assert.equal(
    kind("/_expo/static/js/a.js%0A"),
    "regex:~ ^/_expo/static/js/.+\\.js$",
  );
  assert.equal(kind("/assets/F.ttf%0A"), "regex:~ ^/assets/.+\\.ttf$");
  assert.equal(kind("/assets/F.ttf%0A%0A"), "prefix:/assets/");
});

// ---- #6448 review: dot segments decode once --------------------------------

test("a double-encoded dot segment is decoded once and stays literal", () => {
  assert.equal(normalizePath("/%252e%252e/x"), "/%2e%2e/x");
  assert.equal(normalizePath("/a/%252e/b"), "/a/%2e/b");
  assert.equal(normalizePath("/%252e%252e"), "/%2e%2e");
  const r = resolveRequest("/%252e%252e/ads.txt");
  assert.equal(r.outcome, "rule");
  if (r.outcome === "rule") {
    assert.equal(r.path, "/%2e%2e/ads.txt");
    assert.equal(r.rule.kind, "page");
  }
});

// ---- #6448 review: the beta redirect keeps the raw request target ----------

test("the beta redirect keeps the raw request target, byte for byte", () => {
  assert.deepEqual(redirectFor("beta.gogocash.co", "//a/./b%20c?x=1"), {
    status: 308,
    location: "https://app.gogocash.co//a/./b%20c?x=1",
  });
  for (const target of [
    "/a/../b",
    "/%7Euser/%2e%2e/x?q=%41&r",
    "/x?",
    "/?a=1?b=2",
    "/a%2Fb",
  ])
    assert.equal(
      redirectFor("beta.gogocash.co", target)?.location,
      `https://app.gogocash.co${target}`,
      target,
    );
});

// ---- #6448 second review: a target that cannot be a request line ------------

test("redirectFor refuses a target that is not an origin-form request target", () => {
  for (const target of [
    "@evil.example/x", // would read as userinfo after the host
    "evil.example/x",
    "",
    "//evil.example\r\nSet-Cookie: x=1",
    "/a\r\nSet-Cookie: x=1",
    "/a\nb",
    "/a?x=1\r\nX: y",
    "/a b",
    "/a\tb",
    "/a\x7fb",
    "/a\x00b",
    "/%zz", // nginx answers 400 before any rewrite
    "/../x",
  ])
    for (const host of ["beta.gogocash.co", "app.gogocash.co"])
      assert.equal(
        redirectFor(host, target),
        undefined,
        JSON.stringify(target),
      );
});

test("resolveRequest answers bad-request for a control character or a space in the path or the query", () => {
  for (const [path, query] of [
    ["/q", "a=1\r\nX: y"],
    ["/q", "a=1\nb"],
    ["/q", "a b"],
    ["/q", "a\x00"],
    ["/q\r\n", ""],
    ["/a b", ""],
    ["/a\x7f", ""],
  ] as const)
    assert.deepEqual(
      resolveRequest(path, query),
      { outcome: "bad-request" },
      JSON.stringify([path, query]),
    );
  // The encoded forms are ordinary bytes and are served.
  assert.equal(resolveRequest("/a%20b", "x=%0A").outcome, "rule");
  assert.deepEqual(resolveRequest("/q", "x=%0D%0A"), {
    outcome: "redirect",
    status: 301,
    location: "/q/?x=%0D%0A",
  });
});
