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
  assert.ok(PAGE_CSP.includes(`${frame} https://us.posthog.com"`.slice(0, -1)));
  assert.ok(!frame.includes("us.posthog.com"));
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
function expected(
  loc: Node,
  status: number,
  uri: string,
): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const ex = arg(loc, "expires")?.[0];
  if (ex && isSafeStatus(status)) {
    const secs = expiresSeconds(ex);
    out.push(["Expires", httpDate(new Date(NOW.getTime() + secs * 1000))]);
    out.push(["Cache-Control", `max-age=${secs}`]);
  }
  for (const c of loc.children ?? []) {
    if (c.tokens[0] !== "add_header") continue;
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

test("every location sends exactly what the template's add_header and expires give", () => {
  const server = parseConf(source).find(
    (n) => n.tokens[0] === "server" && arg(n, "server_name")![0] === "_",
  )!;
  const locations = (n: Node): Node[] =>
    (n.children ?? [])
      .filter((c) => c.tokens[0] === "location")
      .flatMap((c) => [c, ...locations(c)]);
  const all = locations(server);
  assert.equal(all.length, 35);
  for (const loc of all) {
    const [, a, b] = loc.tokens;
    const match = b === undefined ? a! : `${a} ${b}`;
    const rule = byMatch(match);
    for (const status of [200, 301, 404, 500])
      for (const uri of ["/x.js", "/x.js.br"])
        assert.deepEqual(
          responseHeaders(rule, status, { ...AT, uri }),
          expected(loc, status, uri),
          `${match} at ${status} for ${uri}`,
        );
  }
});
