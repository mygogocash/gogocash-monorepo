import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  expiresSeconds,
  httpDate,
  isSafeStatus,
  jsContentEncoding,
  responseHeaders,
} from "./headers.ts";
import { arg, parseConf, type Node } from "./parseNginxConf.ts";
import {
  locationRules,
  PAGE_CSP,
  resolveRequest,
  resolveNormalizedLocation,
  type LocationRule,
} from "./routes.ts";

const source = readFileSync(
  new URL("../../../apps/app/nginx.conf.template", import.meta.url),
  "utf8",
);
const NOW = new Date(Date.UTC(2026, 10, 15));
const AT = { now: NOW };

const flat = (rules: LocationRule[]): LocationRule[] =>
  rules.flatMap((r) => [r, ...flat(r.nested ?? [])]);
const byMatch = (match: string): LocationRule => {
  const rule = flat(locationRules).find((r) => r.match === match);
  assert.ok(rule, match);
  return rule;
};
const names = (list: Array<[string, string]>, name: string): string[] =>
  list.filter(([n]) => n === name).map(([, v]) => v);

test("which statuses nginx adds a plain add_header or an expires header to", () => {
  for (const s of [200, 201, 204, 206, 301, 302, 303, 304, 307, 308])
    assert.equal(isSafeStatus(s), true, String(s));
  for (const s of [100, 202, 400, 403, 404, 405, 429, 499, 500, 502, 503])
    assert.equal(isSafeStatus(s), false, String(s));
});

test("expires times become seconds the way nginx counts them", () => {
  assert.equal(expiresSeconds("1y"), 31536000);
  assert.equal(expiresSeconds("7d"), 604800);
  assert.equal(expiresSeconds("24h"), 86400);
  assert.equal(expiresSeconds("30m"), 1800);
  assert.equal(expiresSeconds("90"), 90);
  assert.equal(expiresSeconds("1h30m"), 5400);
  for (const bad of ["epoch", "max", "off", "-1", "@15h", "", "1x"])
    assert.throws(() => expiresSeconds(bad), bad);
  // CodeQL #116 ReDoS regression: pathological input fails in linear time.
  const start = Date.now();
  assert.throws(() => expiresSeconds(`${"1".repeat(50_000)}!`));
  assert.ok(Date.now() - start < 200);
});

test("httpDate writes an IMF-fixdate", () => {
  assert.equal(httpDate(NOW), "Sun, 15 Nov 2026 00:00:00 GMT");
});

test("the five locations with expires send two Cache-Control lines and an Expires", () => {
  const year = "Mon, 15 Nov 2027 00:00:00 GMT";
  const hsts = [
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains",
  ];
  const nosniff = ["X-Content-Type-Options", "nosniff"];
  const cases: Array<[string, Array<[string, string]>]> = [
    [
      "= /favicon.ico",
      [
        ["Expires", "Sun, 22 Nov 2026 00:00:00 GMT"],
        ["Cache-Control", "max-age=604800"],
        ["Cache-Control", "public"],
        nosniff as [string, string],
      ],
    ],
    ...["/_expo/", "/assets/"].map((m): [string, Array<[string, string]>] => [
      m,
      [
        ["Expires", year],
        ["Cache-Control", "max-age=31536000"],
        ["Cache-Control", "public, immutable"],
        nosniff as [string, string],
        hsts as [string, string],
      ],
    ]),
    [
      "~ ^/_expo/static/js/.+\\.js$",
      [
        ["Expires", year],
        ["Cache-Control", "max-age=31536000"],
        ["Cache-Control", "public, immutable"],
        ["Vary", "Accept-Encoding"],
        nosniff as [string, string],
        hsts as [string, string],
      ],
    ],
    [
      "~ ^/assets/.+\\.ttf$",
      [
        ["Expires", year],
        ["Cache-Control", "max-age=31536000"],
        ["Cache-Control", "public, immutable"],
        nosniff as [string, string],
        hsts as [string, string],
      ],
    ],
  ];
  for (const [match, want] of cases) {
    const got = responseHeaders(byMatch(match), 200, {
      ...AT,
      uri: "/_expo/static/js/a.js",
    });
    assert.deepEqual(got, want, match);
    assert.equal(names(got, "Cache-Control").length, 2, match);
    // An error answer carries only the `always` headers: no cache header at all.
    const err = responseHeaders(byMatch(match), 404, {
      ...AT,
      uri: "/_expo/static/js/a.js",
    });
    assert.deepEqual(
      err.map(([n]) => n),
      want
        .map(([n]) => n)
        .filter((n) => !["Expires", "Cache-Control", "Vary"].includes(n)),
      match,
    );
  }
});

test("a brotli twin sends Content-Encoding, the plain bundle sends none (lows 7)", () => {
  const rule = byMatch("~ ^/_expo/static/js/.+\\.js$");
  const twin = responseHeaders(rule, 200, {
    ...AT,
    uri: "/_expo/static/js/a.js.br",
  });
  assert.deepEqual(names(twin, "Content-Encoding"), ["br"]);
  const plain = responseHeaders(rule, 200, {
    ...AT,
    uri: "/_expo/static/js/a.js",
  });
  assert.deepEqual(names(plain, "Content-Encoding"), []);
  assert.equal(
    plain.some(([, v]) => v === ""),
    false,
  );
  assert.equal(jsContentEncoding("/_expo/static/js/a.js.br"), "br");
  assert.equal(jsContentEncoding("/_expo/static/js/a.js"), "");
  assert.equal(jsContentEncoding("/x.js.brx"), "");
  assert.throws(() => responseHeaders(rule, 200, AT), /uri/);
});

test("the page carries its policy and six other headers on every status", () => {
  const page = resolveNormalizedLocation("/home")!;
  const want: Array<[string, string]> = [
    ["Cache-Control", "no-cache"],
    ["Content-Security-Policy", PAGE_CSP],
    ["Strict-Transport-Security", "max-age=31536000; includeSubDomains"],
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "strict-origin-when-cross-origin"],
    [
      "Link",
      '</.well-known/api-catalog>; rel="api-catalog", <https://docs.gogocash.co/>; rel="service-doc", </llms.txt>; rel="describedby"; type="text/plain"',
    ],
    ["Vary", "Accept"],
  ];
  assert.deepEqual(responseHeaders(page, 200, AT), want);
  // Cache-Control has no `always`: it is dropped on an error answer.
  assert.deepEqual(
    responseHeaders(page, 500, AT).map(([n]) => n),
    want.map(([n]) => n).filter((n) => n !== "Cache-Control"),
  );
  assert.equal(names(responseHeaders(page, 200, AT), "Expires").length, 0);
});

test("/__/auth/ carries only its frame policy, on every status", () => {
  const rule = resolveNormalizedLocation("/__/auth/handler")!;
  const frame =
    "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://line.me https://*.line.me";
  for (const status of [200, 404, 502]) {
    const got = responseHeaders(rule, status, AT);
    assert.deepEqual(
      got,
      [
        ["Cache-Control", "no-store"],
        ["X-Content-Type-Options", "nosniff"],
        ["Strict-Transport-Security", "max-age=31536000; includeSubDomains"],
        ["Content-Security-Policy", frame],
      ],
      String(status),
    );
  }
  // Only one directive, and no Report-Only twin.
  assert.deepEqual(
    frame.split(";").map((d) => d.trim().split(" ")[0]),
    ["frame-ancestors"],
  );
  assert.equal(
    responseHeaders(rule, 200, AT).some(([n]) => /report-only/i.test(n)),
    false,
  );
  // The template says the two lists are byte-identical. They are not: the page
  // list adds us.posthog.com. The table keeps each as the template has it.
  const frameSources = frame.split(/\s+/).slice(1);
  const pageFrameAncestors = PAGE_CSP.split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith("frame-ancestors "));
  assert.ok(pageFrameAncestors);
  const pageFrameSources = pageFrameAncestors.split(/\s+/).slice(1);
  assert.deepEqual(pageFrameSources, [
    ...frameSources,
    "https://us.posthog.com",
  ]);
  assert.equal(
    frameSources.some((src) => {
      try {
        return new URL(src).hostname === "us.posthog.com";
      } catch {
        return false;
      }
    }),
    false,
  );
});

test("proxies, redirects and the source-map rule add no header of their own", () => {
  for (const path of [
    "/ingest/e/",
    "/ingest/static/a.js",
    "/q/a",
    "/s/a",
    "/i/a",
    "/share/og/a.png",
    "/terms",
    "/privacy-policy",
    "/x.map",
  ])
    for (const status of [200, 301, 404, 502])
      assert.deepEqual(
        responseHeaders(resolveNormalizedLocation(path)!, status, AT),
        [],
        path,
      );
});

test("an outside request for /_md/ answers 404 with only the always headers", () => {
  const r = resolveRequest("/_md/index.md");
  assert.equal(r.outcome, "rule");
  const rule = (r as { rule: LocationRule }).rule;
  assert.deepEqual(responseHeaders(rule, 404, AT), [
    ["Vary", "Accept"],
    ["X-Content-Type-Options", "nosniff"],
  ]);
});

// An oracle read from the template itself, not from the table: for every
// location, what nginx's two documented rules give at 200 and at 404.
//
// Inheritance, as nginx's `add_header` docs state it: the directives "are
// inherited from the previous configuration level if and only if there are no
// add_header directives defined on the current level". So a block's headers
// are its own add_header lines when it has any, else the nearest ancestor's
// (location, then server). `expires` is a simple directive that nginx merges
// from the previous level the same way; its own docs are silent, so that part
// rests on nginx's source (not run here).
type Chain = Node[]; // server, then the enclosing locations, outermost first

const own = (n: Node, name: string): Node[] =>
  (n.children ?? []).filter((c) => c.tokens[0] === name);

function effectiveHeaders(loc: Node, parents: Chain): Node[] {
  for (const n of [loc, ...[...parents].reverse()]) {
    const lines = own(n, "add_header");
    if (lines.length) return lines;
  }
  return [];
}

function effectiveExpires(loc: Node, parents: Chain): string | undefined {
  for (const n of [loc, ...[...parents].reverse()]) {
    const v = arg(n, "expires")?.[0];
    if (v !== undefined) return v;
  }
  return undefined;
}

function expected(
  loc: Node,
  parents: Chain,
  status: number,
  uri: string,
): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const ex = effectiveExpires(loc, parents);
  if (ex && isSafeStatus(status)) {
    const secs = expiresSeconds(ex);
    out.push(["Expires", httpDate(new Date(NOW.getTime() + secs * 1000))]);
    out.push(["Cache-Control", `max-age=${secs}`]);
  }
  for (const c of effectiveHeaders(loc, parents)) {
    const always = c.tokens[3] === "always";
    if (!always && !isSafeStatus(status)) continue;
    const value = c.tokens[2]!.replace(
      "$js_content_encoding",
      uri.endsWith(".js.br") ? "br" : "",
    );
    if (value !== "") out.push([c.tokens[1]!, value]);
  }
  return out;
}

function allLocations(
  templateText: string,
): Array<{ loc: Node; parents: Chain }> {
  const server = parseConf(templateText).find(
    (n) => n.tokens[0] === "server" && arg(n, "server_name")![0] === "_",
  )!;
  const walk = (
    n: Node,
    parents: Chain,
  ): Array<{ loc: Node; parents: Chain }> =>
    own(n, "location").flatMap((c) => [
      { loc: c, parents },
      ...walk(c, [...parents, c]),
    ]);
  return walk(server, [server]);
}

/** Every location whose table headers differ from the template's, as messages. */
function mismatches(
  templateText: string,
  rules: LocationRule[] = locationRules,
): string[] {
  const out: string[] = [];
  for (const { loc, parents } of allLocations(templateText)) {
    const [, a, b] = loc.tokens;
    const match = b === undefined ? a! : `${a} ${b}`;
    const rule = flat(rules).find((r) => r.match === match);
    if (!rule) {
      out.push(`${match}: not in the table`);
      continue;
    }
    for (const status of [200, 301, 404, 500])
      for (const uri of ["/x.js", "/x.js.br"]) {
        const got = JSON.stringify(
          responseHeaders(rule, status, { ...AT, uri }),
        );
        const want = JSON.stringify(expected(loc, parents, status, uri));
        if (got !== want) {
          out.push(`${match} at ${status} for ${uri}`);
          break;
        }
      }
  }
  return out;
}

test("every location sends exactly what the template's add_header and expires give", () => {
  assert.equal(allLocations(source).length, 35);
  assert.deepEqual(mismatches(source), []);
});

const NESTED_OPEN = "location ~ \\.md$ {";
const withoutNestedHeaders = (text: string): string => {
  const start = text.indexOf(NESTED_OPEN);
  const end = text.indexOf("\n        }\n", start);
  const block = text.slice(start, end);
  return text.replace(
    block,
    block
      .split("\n")
      .filter((l) => !l.includes("add_header"))
      .join("\n"),
  );
};
const PARENT =
  'location ^~ /.well-known/agent-skills/ {\n        default_type application/json;\n        add_header Cache-Control "no-cache";';
const PARENT_CHANGED = PARENT.replace('"no-cache"', '"no-store"');
const NESTED = "~ \\.md$";

test("a block with no add_header inherits all of its parent's, and the oracle says so", () => {
  const removed = withoutNestedHeaders(source);
  assert.notEqual(removed, source);
  // The parent's two headers equal the nested block's own: nothing changes.
  assert.deepEqual(mismatches(removed), []);
  // Change the parent: the nested block now sends the parent's set, and the
  // table, which holds its own, is wrong until it follows the parent.
  assert.ok(removed.includes(PARENT));
  const changed = removed.replace(PARENT, PARENT_CHANGED);
  const found = mismatches(changed);
  assert.ok(
    found.some((m) => m.startsWith(NESTED)),
    found.join(" | "),
  );
  // Updating both table entries to the inherited set makes it pass again.
  const rules = structuredClone(locationRules);
  for (const r of flat(rules))
    if (r.match === "^~ /.well-known/agent-skills/" || r.match === NESTED)
      r.headers = [
        ["Cache-Control", "no-store", false],
        ["X-Content-Type-Options", "nosniff", true],
      ];
  assert.deepEqual(mismatches(changed, rules), []);
  // Keeping the nested block's own lines, only the parent differs.
  const parentOnly = mismatches(source.replace(PARENT, PARENT_CHANGED));
  assert.deepEqual(
    [...new Set(parentOnly.map((m) => m.split(" at ")[0]))],
    ["^~ /.well-known/agent-skills/"],
  );
});

test("a server-level add_header or expires reaches the locations that have none", () => {
  const header = source.replace(
    /^server \{\n/m,
    'server {\n    add_header X-Server "1" always;\n',
  );
  const found = mismatches(header);
  // Locations with their own add_header are untouched; `^~ /q/` has none.
  assert.ok(
    found.some((m) => m.startsWith("^~ /q/")),
    found.join(" | "),
  );
  assert.ok(!found.some((m) => m.startsWith("= /ads.txt")));
  const expires = mismatches(
    withoutNestedHeaders(source).replace(
      PARENT,
      `${PARENT}\n        expires 1h;`,
    ),
  );
  // The nested block inherits the parent's expires.
  assert.ok(
    expires.some((m) => m.startsWith(NESTED)),
    expires.join(" | "),
  );
});

test("the .js.br rule follows PCRE: `$` also matches before a final newline", () => {
  assert.equal(jsContentEncoding("/x.js.br\n"), "br");
  assert.equal(jsContentEncoding("/x.js.br\n\n"), "");
  assert.equal(jsContentEncoding("/x.js.br\r"), "");
});
