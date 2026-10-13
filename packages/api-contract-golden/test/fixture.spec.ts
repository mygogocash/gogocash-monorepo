import { describe, expect, it } from "vitest";

import { assertRecordedFrom, GoldenFixtureError, parseGoldenFixture, type GoldenSuite } from "../src/index.ts";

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
