import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  hostRedirects,
  locationRules,
  mapDirectives,
  PART2_DEFERRED,
  rateLimitZones,
  redirectFor,
  resolveLocation,
  serverSettings,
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

interface Node {
  tokens: string[];
  children?: Node[];
}

// A small nginx parser: comments dropped, quotes stripped, `${VAR}` kept whole.
function parseConf(src: string): Node[] {
  const text = src
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
  let i = 0;
  function block(): Node[] {
    const out: Node[] = [];
    let tokens: string[] = [];
    let tok = "";
    let inTok = false;
    let quote = "";
    const push = () => {
      if (inTok) tokens.push(tok);
      tok = "";
      inTok = false;
    };
    while (i < text.length) {
      const c = text[i]!;
      i++;
      if (quote) {
        if (c === quote) quote = "";
        else tok += c;
      } else if (c === '"' || c === "'") {
        quote = c;
        inTok = true;
      } else if (c === "$" && text[i] === "{") {
        const end = text.indexOf("}", i);
        tok += `$${text.slice(i, end + 1)}`;
        inTok = true;
        i = end + 1;
      } else if (/\s/.test(c)) {
        push();
      } else if (c === ";") {
        push();
        out.push({ tokens });
        tokens = [];
      } else if (c === "{") {
        push();
        out.push({ tokens, children: block() });
        tokens = [];
      } else if (c === "}") {
        push();
        return out;
      } else {
        tok += c;
        inTok = true;
      }
    }
    return out;
  }
  return block();
}

const arg = (n: Node, name: string): string[] | undefined =>
  n.children?.find((c) => c.tokens[0] === name)?.tokens.slice(1);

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
      maxBody: arg(n, "client_max_body_size")?.[0],
    };
  }
  const limit = arg(n, "limit_req");
  if (limit) f.rateLimit = limit.join(" ");
  if (arg(n, "internal")) f.internal = true;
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

// Normal form for comparison: sorted headers, no undefined keys, and the
// content security policy value left to Part 2 (its presence is still checked).
function norm(rule: Facts & { match: string }, fromTable: boolean): unknown {
  const kind = fromTable ? (rule as LocationRule).kind : classify(rule);
  const copy = { ...rule, kind } as Record<string, unknown>;
  const headers = (rule.headers as Header[])
    .map(([n, v, a]): Header => [
      n,
      fromTable && v === PART2_DEFERRED ? "*" : v,
      a,
    ])
    .map(([n, v, a]): Header => [
      n,
      !fromTable &&
      n === "Content-Security-Policy" &&
      v.startsWith("default-src")
        ? "*"
        : v,
      a,
    ])
    .sort((x, y) => x[0].localeCompare(y[0]));
  copy.headers = headers;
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

/** Everything the template has that the table lacks, or says differently. */
function problems(templateText: string): string[] {
  const out: string[] = [];
  const nodes = parseConf(templateText);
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
    const rule = resolveLocation(path);
    assert.equal(rule?.kind, "exact-file", path);
    assert.equal(rule?.tryFiles, "$uri =404", path);
    assert.ok(
      rule?.headers.some(
        ([n, v]) => n === "X-Content-Type-Options" && v === "nosniff",
      ),
      path,
    );
  }
  assert.equal(resolveLocation("/ads.txt/")?.kind, "page");
  assert.equal(resolveLocation("/home")?.kind, "page");
});

test("exact files carry the type and cache header of the template", () => {
  assert.equal(
    resolveLocation("/site.webmanifest")?.defaultType,
    "application/manifest+json",
  );
  assert.deepEqual(resolveLocation("/sitemap.md")?.types, []);
  assert.equal(resolveLocation("/sitemap.md")?.defaultType, "text/markdown");
  assert.equal(resolveLocation("/favicon.ico")?.expires, "7d");
  assert.deepEqual(
    resolveLocation("/favicon.ico")?.headers.find(
      ([n]) => n === "Cache-Control",
    ),
    ["Cache-Control", "public", false],
  );
  assert.equal(
    resolveLocation("/.well-known/api-catalog")?.defaultType,
    "application/linkset+json",
  );
});

test("well-known paths: the longest prefix wins, and nested markdown gets its type", () => {
  assert.equal(
    resolveLocation("/.well-known/other")?.match,
    "^~ /.well-known/",
  );
  assert.equal(
    resolveLocation("/.well-known/agent-skills/index.json")?.match,
    "^~ /.well-known/agent-skills/",
  );
  assert.equal(
    resolveLocation("/.well-known/agent-skills/a/SKILL.md")?.match,
    "~ \\.md$",
  );
  assert.equal(
    resolveLocation("/.well-known/x.map")?.match,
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
    const rule = resolveLocation(path);
    assert.equal(rule?.kind, "status", path);
    assert.deepEqual(rule?.returns, { status: 404 }, path);
  }
  assert.equal(resolveLocation("/ingest/static/x.js.map")?.kind, "proxy");
  assert.equal(resolveLocation("/q/x.map")?.kind, "proxy");
});

test("cache classes: hashed bundles and fonts beat their prefix, other files use it", () => {
  assert.equal(
    resolveLocation("/_expo/static/js/web/entry-1.js")?.match,
    "~ ^/_expo/static/js/.+\\.js$",
  );
  assert.equal(resolveLocation("/_expo/static/css/a.css")?.match, "/_expo/");
  assert.equal(
    resolveLocation("/assets/fonts/A.ttf")?.match,
    "~ ^/assets/.+\\.ttf$",
  );
  assert.equal(resolveLocation("/assets/a.png")?.match, "/assets/");
  assert.equal(resolveLocation("/_md/index.md")?.kind, "internal");
});

test("proxy rules keep what the template sets", () => {
  assert.equal(
    resolveLocation("/ingest/static/a.js")?.proxy?.upstream,
    "https://us-assets.i.posthog.com/static/",
  );
  assert.equal(
    resolveLocation("/ingest/e/")?.proxy?.upstream,
    "https://us.i.posthog.com/",
  );
  assert.deepEqual(resolveLocation("/ingest/e/")?.proxy?.clears, [
    "Cookie",
    "Referer",
  ]);
  assert.equal(resolveLocation("/ingest/e/")?.proxy?.maxBody, "1m");
  assert.equal(
    resolveLocation("/ingest/e/")?.rateLimit,
    "zone=posthog_ingest burst=40 nodelay",
  );
  assert.equal(
    resolveLocation("/q/abc")?.proxy?.upstream,
    "https://${SHARE_API_HOST}/share/q/",
  );
  assert.deepEqual(resolveLocation("/q/abc")?.proxy?.clears, [
    "Cookie",
    "CF-Connecting-IP",
  ]);
  assert.equal(
    resolveLocation("/__/auth/handler")?.proxy?.upstream,
    "https://${FIREBASE_HELPER_HOST}",
  );
  assert.equal(
    resolveLocation("/share/og/a.png")?.proxy?.upstream,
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
