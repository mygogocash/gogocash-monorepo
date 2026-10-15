import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { assertRecordedFrom, GoldenFixtureError, normaliseGoldenRequestBody, parseGoldenFixture, type GoldenFixture, type GoldenSuite } from "../src/index.ts";

const NOW = "2026-09-21T13:33:20.000Z";
const suite: GoldenSuite = {
  op: "GET /countries",
  scenarios: [{ name: "one", now: NOW, collections: { countries: [] }, requests: [{ method: "GET", path: "/countries" }, { method: "GET", path: "/countries", headers: { "if-none-match": "{{etag:0}}" } }] }],
};
const fixture = {
  schema: "gogocash.golden-http.v1",
  op: "GET /countries",
  env: {},
  scenarios: [
    {
      name: "one",
      now: NOW,
      collections: { countries: [] },
      exchanges: [
        { request: { method: "GET", path: "/countries", headers: {} }, response: { status: 200, headers: { etag: 'W/"2-x"' }, body: { text: "{}" } } },
        { request: { method: "GET", path: "/countries", headers: { "if-none-match": 'W/"2-x"' } }, response: { status: 304, headers: { etag: 'W/"2-x"' }, body: { text: "" } } },
      ],
    },
  ],
};

describe("parseGoldenFixture", () => {
  it("accepts a recorded fixture and keeps it as recorded", () => {
    expect(parseGoldenFixture(structuredClone(fixture))).toEqual(fixture);
  });

  it("refuses a stored Bearer token: a token is minted from an auth spec at replay, never committed", () => {
    const withToken = structuredClone(fixture);
    (withToken.scenarios[0]!.exchanges[0]!.request.headers as Record<string, string>).authorization = "Bearer abc";
    expect(() => parseGoldenFixture(withToken)).toThrow(GoldenFixtureError);
  });

  it("refuses an unknown schema, a clock that is not an ISO UTC instant, and a body that is neither text nor base64", () => {
    expect(() => parseGoldenFixture({ ...fixture, schema: "x" })).toThrow(/schema/);
    expect(() => parseGoldenFixture({ ...fixture, scenarios: [{ ...fixture.scenarios[0], now: "2026-09-21" }] })).toThrow(/now/);
    const badBody = structuredClone(fixture);
    (badBody.scenarios[0]!.exchanges[0]!.response as { body: unknown }).body = { text: "{}", base64: "e30=" };
    expect(() => parseGoldenFixture(badBody)).toThrow(/body/);
  });
});

describe("assertRecordedFrom", () => {
  it("passes the fixture recorded from the suite, an ETag placeholder resolved", () => {
    expect(() => assertRecordedFrom(parseGoldenFixture(fixture), suite)).not.toThrow();
  });

  it("fails when the suite changed after recording: a request, a document or the clock", () => {
    const parsed = parseGoldenFixture(fixture);
    const edited = (change: (copy: { scenarios: { now: string; collections: Record<string, unknown[]>; requests: { path: string }[] }[] }) => void) => {
      const copy = structuredClone(suite) as never as { scenarios: { now: string; collections: Record<string, unknown[]>; requests: { path: string }[] }[] };
      change(copy);
      return copy as never as GoldenSuite;
    };
    expect(() => assertRecordedFrom(parsed, edited((copy) => (copy.scenarios[0]!.requests[0]!.path = "/countries?x=1")))).toThrow(/re-record/);
    expect(() => assertRecordedFrom(parsed, edited((copy) => (copy.scenarios[0]!.collections.countries = [{ _id: 1 }])))).toThrow(/documents/);
    expect(() => assertRecordedFrom(parsed, edited((copy) => (copy.scenarios[0]!.now = "2026-09-22T00:00:00.000Z")))).toThrow(/now/);
  });
});

/** One PUT exchange whose request carries `body`, with the given request headers. */
const bodyFixture = (body: unknown, headers: Record<string, string>, method = "PUT") => ({
  schema: "gogocash.golden-http.v1",
  op: "PUT /countries",
  env: {},
  scenarios: [
    {
      name: "one",
      now: NOW,
      collections: { countries: [] },
      exchanges: [{ request: { method, path: "/countries", headers, body }, response: { status: 200, headers: {}, body: { text: "{}" } } }],
    },
  ],
});

describe("request bodies in a fixture", () => {
  it("accepts each form, with its framing header equal to the byte length", () => {
    const text = parseGoldenFixture(bodyFixture({ text: '{"a":1}' }, { "content-length": "7" }));
    expect(text.scenarios[0]!.exchanges[0]!.request.body).toEqual({ text: '{"a":1}' });
    expect(parseGoldenFixture(bodyFixture({ base64: "e30=" }, { "content-length": "2" })).scenarios[0]!.exchanges[0]!.request.body).toEqual({ base64: "e30=" });
    const parts = { parts: [{ text: '{"a":"' }, { repeat: "x", count: 3 }, { text: '"}' }] };
    expect(parseGoldenFixture(bodyFixture(parts, { "content-length": "11" })).scenarios[0]!.exchanges[0]!.request.body).toEqual(parts);
  });

  it("accepts a bodiless POST with content-length 0, and a body sent with transfer-encoding chunked", () => {
    expect(() => parseGoldenFixture(bodyFixture(undefined, { "content-length": "0" }, "POST"))).not.toThrow();
    expect(() => parseGoldenFixture(bodyFixture({ text: "{}" }, { "transfer-encoding": "chunked" }))).not.toThrow();
  });

  it("refuses each malformed body or framing, with a GoldenFixtureError", () => {
    const bearer = Buffer.from("Bearer x").toString("base64");
    const jwt = Buffer.from("eyJhbGciOi.abc.def").toString("base64");
    const refused: [string, unknown][] = [
      ["a body on GET", bodyFixture({ text: "a" }, { "content-length": "1" }, "GET")],
      ["a body on HEAD", bodyFixture({ text: "a" }, { "content-length": "1" }, "HEAD")],
      ["two forms in one body", bodyFixture({ text: "a", base64: "YQ==" }, { "content-length": "1" })],
      ["empty parts", bodyFixture({ parts: [] }, { "content-length": "0" })],
      ["a part with two forms", bodyFixture({ parts: [{ text: "a", base64: "YQ==" }] }, { "content-length": "1" })],
      ["an empty repeat", bodyFixture({ parts: [{ repeat: "", count: 1 }] }, { "content-length": "0" })],
      ["a count of 1.5", bodyFixture({ parts: [{ repeat: "x", count: 1.5 }] }, { "content-length": "1" })],
      ["a count of 0", bodyFixture({ parts: [{ repeat: "x", count: 0 }] }, { "content-length": "0" })],
      ["a count over 1 MiB", bodyFixture({ parts: [{ repeat: "x", count: 1_048_577 }] }, { "content-length": "1048577" })],
      ["a count that is a string", bodyFixture({ parts: [{ repeat: "x", count: "3" }] }, { "content-length": "3" })],
      ["a total over 1 MiB", bodyFixture({ parts: [{ repeat: "x", count: 1_048_576 }, { text: "y" }] }, { "content-length": "1048577" })],
      ["base64 without padding", bodyFixture({ base64: "YQ" }, { "content-length": "1" })],
      ["base64 with dirty trailing bits", bodyFixture({ base64: "YR==" }, { "content-length": "1" })],
      ["Content-Length as a name", bodyFixture({ text: "a" }, { "Content-Length": "1" })],
      ["content-length with transfer-encoding", bodyFixture({ text: "a" }, { "content-length": "1", "transfer-encoding": "chunked" })],
      ["a body with no framing", bodyFixture({ text: "a" }, {})],
      ["a content-length that is not the byte length", bodyFixture({ text: "a" }, { "content-length": "2" })],
      ["a bodiless POST with content-length 5", bodyFixture(undefined, { "content-length": "5" }, "POST")],
      ["a bodiless request with transfer-encoding", bodyFixture(undefined, { "transfer-encoding": "chunked" }, "POST")],
      ["a Bearer token in a text part", bodyFixture({ text: "Bearer abc" }, { "content-length": "10" })],
      ["a JWT shape in a base64 part", bodyFixture({ base64: jwt }, { "content-length": "18" })],
      ["a Bearer token in a base64 part", bodyFixture({ base64: bearer }, { "content-length": "8" })],
    ];
    for (const [why, value] of refused) {
      expect(() => parseGoldenFixture(value), why).toThrow(GoldenFixtureError);
    }
  });
});

describe("normaliseGoldenRequestBody", () => {
  it("writes each form in canonical key order, whatever order the suite gave", () => {
    expect(normaliseGoldenRequestBody({ parts: [{ count: 3, repeat: "x" }, { base64: "YQ==" }] }, "row")).toEqual({
      parts: [{ repeat: "x", count: 3 }, { base64: "YQ==" }],
    });
    expect(JSON.stringify(normaliseGoldenRequestBody({ parts: [{ count: 3, repeat: "x" }] }, "row"))).toBe('{"parts":[{"repeat":"x","count":3}]}');
  });

  it("refuses a repeated part at the top level, and a lone surrogate in text", () => {
    expect(() => normaliseGoldenRequestBody({ repeat: "x", count: 2 }, "row")).toThrow(GoldenFixtureError);
    expect(() => normaliseGoldenRequestBody({ text: "\uD800" }, "row")).toThrow(GoldenFixtureError);
  });
});

describe("assertRecordedFrom with a body", () => {
  const putSuite = (body: unknown): GoldenSuite => ({
    op: "PUT /countries",
    scenarios: [{ name: "one", now: NOW, collections: { countries: [] }, requests: [{ method: "PUT", path: "/countries", ...(body === undefined ? {} : { body: body as { text: string } }) }] }],
  });
  const recorded = (body: unknown, headers: Record<string, string> = {}) => parseGoldenFixture(bodyFixture(body, headers));

  it("passes a body that matches the suite, and a suite whose body is written in another key order", () => {
    expect(() => assertRecordedFrom(recorded({ text: '{"a":1}' }, { "content-length": "7" }), putSuite({ text: '{"a":1}' }))).not.toThrow();
    const parts = parseGoldenFixture(bodyFixture({ parts: [{ repeat: "x", count: 2 }] }, { "content-length": "2" }));
    const reordered = { op: "PUT /countries", scenarios: [{ name: "one", now: NOW, collections: { countries: [] }, requests: [{ method: "PUT", path: "/countries", body: { parts: [{ count: 2, repeat: "x" }] } }] }] } as GoldenSuite;
    expect(() => assertRecordedFrom(parts, reordered)).not.toThrow();
  });

  it("fails when a body is added, removed or changed after recording", () => {
    expect(() => assertRecordedFrom(recorded({ text: "{}" }, { "content-length": "2" }), putSuite(undefined))).toThrow(/re-record/);
    expect(() => assertRecordedFrom(recorded(undefined, { "content-length": "0" }), putSuite({ text: "{}" }))).toThrow(/re-record/);
    expect(() => assertRecordedFrom(recorded({ text: "{}" }, { "content-length": "2" }), putSuite({ text: "[]" }))).toThrow(/re-record/);
  });
});

/**
 * Committed golden fixtures that record request bodies on purpose, by repo path. Every other committed fixture predates request
 * bodies and must carry none, so a body in any other fixture fails here, and a new body corpus has to be named here.
 */
const BODY_CORPORA: ReadonlySet<string> = new Set(["apps/admin-api/test/golden/body-parser.golden.json"]);

/** Fails when a fixture outside BODY_CORPORA holds a request body. `path` is the fixture's path from the repo root. */
const assertNoBodyOutsideCorpora = (path: string, fixture: GoldenFixture) => {
  if (BODY_CORPORA.has(path)) return;
  for (const scenario of fixture.scenarios) {
    for (const exchange of scenario.exchanges) expect(exchange.request, path).not.toHaveProperty("body");
  }
};

describe("the committed golden fixtures", () => {
  // git lists what is committed, so an untracked local file cannot change what this checks.
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const listed = spawnSync("git", ["ls-files", "-z", "--", "apps/*/test/golden/*.golden.json"], { cwd: root, encoding: "utf8" });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  const fixtures = listed.stdout.split("\0").filter((path) => path.length > 0);

  it("finds every committed fixture", () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(19);
  });

  it("holds no request body outside the body corpora, and re-serialises every fixture to its own bytes", () => {
    for (const path of fixtures) {
      const text = readFileSync(join(root, path), "utf8");
      const parsed = parseGoldenFixture(JSON.parse(text));
      assertNoBodyOutsideCorpora(path, parsed);
      expect(`${JSON.stringify(parsed, null, 2)}\n`, path).toBe(text);
    }
  });

  it("refuses a body in a fixture that is not a named body corpus, and allows one in a named corpus", () => {
    const withBody = parseGoldenFixture(bodyFixture({ text: "{}" }, { "content-length": "2" }));
    expect(() => assertNoBodyOutsideCorpora("apps/customer-api/test/golden/countries.golden.json", withBody)).toThrow("countries.golden.json");
    expect(() => assertNoBodyOutsideCorpora("apps/admin-api/test/golden/body-parser.golden.json", withBody)).not.toThrow();
  });
});
