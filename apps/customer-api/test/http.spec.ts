import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import querystring from "node:querystring";

import { afterEach, describe, expect, it, vi } from "vitest";

// The API's own pure modules, the oracle for the app-level behaviour.
import { apiHelmetCspDirectives } from "../../api/src/common/api-csp.ts";
import {
  API_CORS_ALLOWED_HEADERS,
  API_PREVIEW_CORS_ORIGINS,
  buildCorsAllowSet,
  isCorsOriginAllowed,
} from "../../api/src/common/cors-origins.ts";
import { sanitiseLogUrl as nestSanitiseLogUrl } from "../../api/src/common/sanitise-log-url.ts";
import manifestJson from "../../../packages/api-contract/route-manifest.json" with { type: "json" };
import { HttpError } from "../../../packages/workers-kernel/src/http/errors.ts";
import { parseExpressQuery, queryString, validateQueryDto } from "../../../packages/workers-kernel/src/http/query.ts";
import { createExpressApp, type HttpBindings, type Route } from "../../../packages/workers-kernel/src/http/router.ts";
import { requestTarget, sanitiseLogUrl } from "../../../packages/workers-kernel/src/http/url.ts";

// Express's and Nest's own middleware, run against a stand-in response.
const requireFromHere = createRequire(import.meta.url);
type Middleware = (req: object, res: object, next: (error?: unknown) => void) => void;
const etag = requireFromHere("etag") as (body: Buffer, options: { weak: boolean }) => string;
const fresh = requireFromHere("fresh") as (
  reqHeaders: Record<string, string | undefined>,
  resHeaders: Record<string, string | undefined>,
) => boolean;
const helmet = requireFromHere("helmet") as (options: object) => Middleware;
const cors = requireFromHere("cors") as (options: object) => Middleware;

const MAIN_TS = readFileSync(new URL("../../api/src/main.ts", import.meta.url), "utf8");

/** main.ts CORS_ALLOWLIST: its literal origins plus API_PREVIEW_CORS_ORIGINS. */
const MAIN_ORIGINS = (() => {
  const start = MAIN_TS.indexOf("const CORS_ALLOWLIST = [");
  const end = MAIN_TS.indexOf("];", start);
  const literal = [...MAIN_TS.slice(start, end).matchAll(/'(https?:\/\/[^']+)'/g)].map((match) => match[1]!);
  return [...literal, ...API_PREVIEW_CORS_ORIGINS];
})();
const MAIN_METHODS = /methods: '([^']+)'/.exec(MAIN_TS)![1]!;

const NOW = new Date("2026-10-10T01:02:03.004Z");

afterEach(() => {
  vi.restoreAllMocks();
});

/** What Nest's middleware writes before any route: Express's X-Powered-By, then helmet, then cors. */
function nestMiddleware(method: string, path: string, origin: string | undefined, extraOrigins?: string) {
  const headers = new Map<string, string>();
  const res = {
    statusCode: 200,
    ended: false,
    setHeader: (name: string, value: unknown) => void headers.set(name.toLowerCase(), String(value)),
    getHeader: (name: string) => headers.get(name.toLowerCase()),
    removeHeader: (name: string) => void headers.delete(name.toLowerCase()),
    end() {
      this.ended = true;
    },
  };
  const req = { method, path, headers: origin === undefined ? {} : { origin } };
  res.setHeader("X-Powered-By", "Express");
  helmet({ contentSecurityPolicy: { useDefaults: true, directives: apiHelmetCspDirectives(path) } })(req, res, () => {});
  const allow = buildCorsAllowSet(MAIN_ORIGINS, extraOrigins);
  cors({
    origin: (value: string | undefined, callback: (error: null, allowed: boolean) => void) =>
      callback(null, isCorsOriginAllowed(allow, value)),
    methods: MAIN_METHODS,
    credentials: true,
    allowedHeaders: [...API_CORS_ALLOWED_HEADERS],
  })(req, res, () => {});
  return { preflight: res.ended, status: res.statusCode, headers };
}

type TestBindings = HttpBindings;

/** Two served ops from the real manifest, so routing is the API's own. */
function testApp(handle: Route<TestBindings>["handle"] = async ({ query }) => ({ ok: true, query })) {
  return createExpressApp<TestBindings>(
    [
      { op: "GET /countries", handle },
      { op: "GET /flash-sale/current", headers: { "Cache-Control": "no-store" }, handle },
    ],
    { now: () => NOW },
  );
}

async function send(path: string, init: RequestInit = {}, env: TestBindings = {}, app = testApp()) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const response = await app.request(path, init, env);
  return { response, text: await response.text() };
}

describe("the request URL as Express reads it", () => {
  it("keeps the path and query as sent, a bare '?' included, and drops a fragment", () => {
    expect(requestTarget("http://localhost/countries")).toBe("/countries");
    expect(requestTarget("http://localhost/countries?")).toBe("/countries?");
    expect(requestTarget("https://api.gogocash.co:8443/app%2Dchrome?market=th#x")).toBe("/app%2Dchrome?market=th");
    expect(requestTarget("http://localhost//x//?a=%E0")).toBe("//x//?a=%E0");
  });

  it("redacts query values exactly as apps/api's sanitiseLogUrl does", () => {
    for (const url of ["/a", "/a?", "/a?b", "/a?b=1", "/a?b=1&c=2", "/a?=x", "/a?b=1&&c", "/a?b==1", "/a?%62=1", "/a?b=1?c=2", "/a?&"]) {
      expect([url, sanitiseLogUrl(url)]).toEqual([url, nestSanitiseLogUrl(url)]);
    }
  });
});

describe("the query, as Express parses it and the ValidationPipe passes it on", () => {
  it("parses every query string exactly as node:querystring does", () => {
    const tokens = ["k", "country", "=", "&", "%", "%4", "%41", "%E0", "%A4", "+", " ", "é", "Ā", "[]", "__proto__", "toString"];
    let seed = 0xbeef;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let n = 0; n < 3000; n += 1) {
      let qs = "";
      const length = Math.floor(random() * 12);
      for (let i = 0; i < length; i += 1) qs += tokens[Math.floor(random() * tokens.length)];
      const parsed = parseExpressQuery(qs);
      expect(Object.getPrototypeOf(parsed), qs).toBeNull();
      expect(JSON.stringify(Object.entries(parsed)), qs).toBe(JSON.stringify(Object.entries(querystring.parse(qs))));
    }
  });

  it("hands a no-DTO @Query param String() of what Express parsed", () => {
    const query = parseExpressQuery("market=th&both=a&both=b&empty=&bare");
    expect(queryString(query, "market")).toBe("th");
    expect(queryString(query, "both")).toBe("a,b");
    expect(queryString(query, "empty")).toBe("");
    expect(queryString(query, "bare")).toBe("");
    expect(queryString(query, "missing")).toBeUndefined();
    expect(queryString(query, "toString")).toBeUndefined();
  });

  it("refuses like ValidationPipe over an @IsOptional @IsString @MaxLength DTO, in class-validator's order", () => {
    const refuse = (qs: string) => {
      try {
        validateQueryDto(parseExpressQuery(qs), { country: 60 });
      } catch (error) {
        expect(error).toBeInstanceOf(HttpError);
        return [(error as HttpError).status, (error as HttpError).message];
      }
      return null;
    };
    expect(refuse("zeta=1&5=x&alpha=2")).toEqual([400, "property 5 should not exist, property zeta should not exist, property alpha should not exist"]);
    expect(refuse("x=1&country=a&country=b")).toEqual([
      400,
      "property x should not exist, country must be shorter than or equal to 60 characters, country must be a string",
    ]);
    expect(refuse(`country=${"a".repeat(61)}`)).toEqual([400, "country must be shorter than or equal to 60 characters"]);
    expect(refuse(`country=${encodeURIComponent("😀".repeat(60))}`)).toBeNull();
    expect(refuse(`country=${encodeURIComponent("a\uFE0F".repeat(60))}`)).toBeNull();
    expect(refuse("toString=1&__proto__=2&constructor=3&prototype=4&hasOwnProperty=5")).toBeNull();
    expect(validateQueryDto(parseExpressQuery("country=+th+"), { country: 60 })).toEqual({ country: " th " });
    expect(validateQueryDto(parseExpressQuery(""), { country: 60 })).toEqual({ country: undefined });
  });
});

describe("Express's res.json on every route", () => {
  const BODY = JSON.stringify({ ok: true, query: { market: "th" } });
  const tag = etag(Buffer.from(BODY), { weak: true });

  it("writes the JSON bytes, Express's content type, Content-Length and a weak ETag", async () => {
    const { response, text } = await send("/countries?market=th");
    expect(response.status).toBe(200);
    expect(text).toBe(BODY);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(BODY)));
    expect(response.headers.get("etag")).toBe(tag);
  });

  const conditions: [string, Record<string, string>][] = [
    ["a matching If-None-Match", { "if-none-match": tag }],
    ["the strong form of the tag", { "if-none-match": tag.slice(2) }],
    ["a list holding the tag", { "if-none-match": `"x", ${tag}` }],
    ["If-None-Match: *", { "if-none-match": "*" }],
    ["another tag", { "if-none-match": 'W/"1-a"' }],
    ["a matching tag with Cache-Control: no-cache", { "if-none-match": tag, "cache-control": "no-cache" }],
    ["If-Modified-Since alone", { "if-modified-since": "Sat, 10 Oct 2026 00:00:00 GMT" }],
  ];

  it.each(conditions)("answers %s as fresh@2 decides", async (_name, headers) => {
    for (const method of ["GET", "HEAD"]) {
      const { response, text } = await send("/countries?market=th", { method, headers });
      const notModified = fresh(headers, { etag: tag });
      expect([method, response.status]).toEqual([method, notModified ? 304 : 200]);
      expect(response.headers.get("etag")).toBe(tag);
      if (notModified) {
        expect(text).toBe("");
        expect(response.headers.get("content-type")).toBeNull();
        expect(response.headers.get("content-length")).toBeNull();
      }
    }
  });

  it("answers HEAD with GET's headers and no body", async () => {
    const { response, text } = await send("/countries?market=th", { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(text).toBe("");
    expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(BODY)));
    expect(response.headers.get("etag")).toBe(tag);
  });

  it("keeps a route's @Header on its answers: 200, 304 and the filter's envelopes", async () => {
    const ok = await send("/flash-sale/current?market=th");
    expect(ok.response.headers.get("cache-control")).toBe("no-store");
    const notModified = await send("/flash-sale/current?market=th", { headers: { "if-none-match": "*" } });
    expect(notModified.response.status).toBe(304);
    expect(notModified.response.headers.get("cache-control")).toBe("no-store");
    const failing = testApp(async () => {
      throw new HttpError(400, "property debug should not exist");
    });
    const refused = await send("/flash-sale/current?debug=1", {}, {}, failing);
    expect(refused.response.status).toBe(400);
    expect(refused.response.headers.get("cache-control")).toBe("no-store");
    expect((await send("/countries")).response.headers.get("cache-control")).toBeNull();
  });
});

describe("SanitisedExceptionFilter's envelope", () => {
  it("answers a thrown error as 500, byte for byte, logging one line with every query value redacted", async () => {
    const app = testApp(async () => {
      throw new Error("connection terminated: host=db.internal");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await app.request("/countries?market=secret-th&x=1", {}, {});
    const text = await response.text();
    const expected =
      '{"statusCode":500,"message":"Internal server error","timestamp":"2026-10-10T01:02:03.004Z","path":"/countries?market=[redacted]&x=[redacted]"}';
    expect(response.status).toBe(500);
    expect(text).toBe(expected);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("etag")).toBe(etag(Buffer.from(expected), { weak: true }));
    expect(logged).toHaveBeenCalledOnce();
    expect(String(logged.mock.calls[0]![0])).toBe("GET /countries?market=[redacted]&x=[redacted] → 500: connection terminated: host=db.internal");
  });

  it("keeps an HttpError's status and message, and logs its detail only", async () => {
    const app = testApp(async () => {
      throw new HttpError(503, "Service Unavailable", "catalog-not-ported");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await app.request("/countries", {}, {});
    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"statusCode":503,"message":"Service Unavailable","timestamp":"2026-10-10T01:02:03.004Z","path":"/countries"}');
    expect(String(logged.mock.calls[0]![0])).toBe("GET /countries → 503: catalog-not-ported");
  });
});

describe("routing, as Express 5 matches the raw path against the API's manifest", () => {
  it.each(["/countries", "/COUNTRIES", "/Countries/", "/countries?x=1"])("serves %s", async (path) => {
    expect((await send(path)).response.status).toBe(200);
  });

  it.each([
    ["/countries//", "Cannot GET /countries//"],
    ["/countrie%73", "Cannot GET /countrie%73"],
    ["/nope?token=abc", "Cannot GET /nope?token=abc"],
    ["/countries/x", "Cannot GET /countries/x"],
    ["/countries%0A", "Cannot GET /countries%0A"],
    ["/%E2%80%A8countries", "Cannot GET /%E2%80%A8countries"],
  ])("answers Nest's 404 envelope for %s, the query unredacted in the message only", async (path, message) => {
    const { response, text } = await send(path);
    expect(response.status).toBe(404);
    expect(JSON.parse(text)).toEqual({ statusCode: 404, message, timestamp: NOW.toISOString(), path: sanitiseLogUrl(path) });
  });

  it("answers 404 for a method no route takes on a served path, HEAD's included", async () => {
    expect(JSON.parse((await send("/countries", { method: "POST" })).text).message).toBe("Cannot POST /countries");
    expect(JSON.parse((await send("/countries", { method: "DELETE" })).text).message).toBe("Cannot DELETE /countries");
    expect((await send("/nope", { method: "HEAD" })).response.status).toBe(404);
  });

  it("answers Express's 400 when a matching route's parameter cannot be decoded (router layer.js decodeParam)", async () => {
    for (const path of ["/google-drive/file/%E0", "/google-drive/file/%E0/"]) {
      const { response, text } = await send(path);
      expect(response.status).toBe(400);
      expect(JSON.parse(text)).toEqual({
        statusCode: 400,
        message: "Failed to decode param '%E0'",
        timestamp: NOW.toISOString(),
        path,
      });
    }
  });

  it("answers Nest's 404 envelope for an op the API has but this app does not serve", async () => {
    const { response, text } = await send("/health");
    expect(response.status).toBe(404);
    expect(JSON.parse(text)).toEqual({ statusCode: 404, message: "Cannot GET /health", timestamp: NOW.toISOString(), path: "/health" });
  });

  it("relies on no literal manifest segment holding a '%', so the 400 names the first undecodable segment", () => {
    const literals = manifestJson.routes.flatMap((route) => route.path.split("/").filter((segment) => !segment.startsWith("{")));
    expect(literals.filter((segment) => segment.includes("%"))).toEqual([]);
  });

  it("refuses an op the manifest does not have, or one listed twice", () => {
    const handle = async () => ({});
    expect(() => createExpressApp([{ op: "GET /no-such-op", handle }])).toThrow(/not in the route manifest/);
    expect(() => createExpressApp([{ op: "GET /countries", handle }, { op: "GET /countries", handle }])).toThrow(/listed twice/);
  });
});

describe("the headers Nest's bootstrap sets on every response (helmet, enableCors)", () => {
  const ORIGIN = "https://app.gogocash.co";
  const EXTRA = "https://cf-test-app.gogocash.co";
  const cases: [string, string, string, string | undefined, string | undefined][] = [
    ["a GET with no Origin", "GET", "/countries", undefined, undefined],
    ["a GET from an allowed origin", "GET", "/countries", ORIGIN, undefined],
    ["a GET from a refused origin", "GET", "/countries", "https://evil.example", undefined],
    ["a GET from an origin in CORS_EXTRA_ORIGINS", "GET", "/countries", EXTRA, ` ${EXTRA} ,https://other.example`],
    ["a HEAD", "HEAD", "/countries", ORIGIN, undefined],
    ["a 404 under the Telegram verify prefix (inline scripts allowed)", "GET", "/telegram-auth/x", undefined, undefined],
    ["a 404 under the API docs path", "GET", "/doc_68bf99fed9667685c1637607-json", ORIGIN, undefined],
    ["a POST answered 404", "POST", "/countries", ORIGIN, undefined],
    ["a preflight with no Origin", "OPTIONS", "/countries", undefined, undefined],
    ["a preflight from an allowed origin", "OPTIONS", "/flash-sale/current", ORIGIN, undefined],
    ["a preflight from a refused origin (Nest's 404)", "OPTIONS", "/countries", "https://evil.example", undefined],
    ["a preflight on an unknown path", "OPTIONS", "/nope", ORIGIN, undefined],
    ["a GET on a path with an encoded line feed", "GET", "/countries%0A", ORIGIN, undefined],
    ["a preflight with no Origin on a path with an encoded line separator", "OPTIONS", "/countries%E2%80%A8", undefined, undefined],
    ["a preflight from an allowed origin on a path with an encoded carriage return", "OPTIONS", "/countries%0D", ORIGIN, undefined],
  ];

  it.each(cases)("%s", async (_name, method, path, origin, extraOrigins) => {
    const nest = nestMiddleware(method, path, origin, extraOrigins);
    const headers: Record<string, string> = origin === undefined ? {} : { origin };
    const { response, text } = await send(path, { method, headers }, extraOrigins === undefined ? {} : { CORS_EXTRA_ORIGINS: extraOrigins });
    if (nest.preflight) {
      expect(response.status).toBe(nest.status);
      expect(text).toBe("");
      expect(Object.fromEntries(response.headers)).toEqual(Object.fromEntries(nest.headers));
      return;
    }
    // Everything the middleware wrote, and nothing else beside what res.json and the route add.
    const own = new Set(["content-type", "content-length", "etag", "cache-control"]);
    const answered = Object.fromEntries([...response.headers].filter(([name]) => !own.has(name)));
    expect(answered).toEqual(Object.fromEntries(nest.headers));
    expect(response.headers.get("x-powered-by")).toBeNull();
  });

  it("lets every origin in main.ts's allowlist read the answer, and only those", async () => {
    expect(MAIN_ORIGINS.length).toBeGreaterThan(15);
    for (const origin of MAIN_ORIGINS) {
      const { response } = await send("/countries", { headers: { origin } });
      expect([origin, response.headers.get("access-control-allow-origin")]).toEqual([origin, origin]);
    }
    for (const origin of ["https://gogocash.co.evil.example", "http://app.gogocash.co", "https://APP.gogocash.co", "null"]) {
      const { response } = await send("/countries", { headers: { origin } });
      expect([origin, response.headers.get("access-control-allow-origin")]).toEqual([origin, null]);
    }
  });

  it("never sends a deployment revision: Nest sets it only on a Railway deploy", async () => {
    const { response } = await send("/countries");
    expect(response.headers.get("x-gogocash-deployment-revision")).toBeNull();
  });
});
