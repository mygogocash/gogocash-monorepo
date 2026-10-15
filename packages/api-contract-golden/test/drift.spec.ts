import { describe, expect, it } from "vitest";

import type { GoldenExchange, GoldenFixture, GoldenScenario } from "../src/fixture.ts";
import { locateDrift } from "../src/record/drift.ts";

const SAME = "the content is the same; only the fixture's formatting differs (re-record it)";
const NOW = "2026-09-21T13:33:20.000Z";

const response = (status: number, headers: Record<string, string> = {}, text = "ok") => ({ status, headers, body: { text } });
const exchange = (
  method: string,
  path: string,
  status = 200,
  headers: Record<string, string> = {},
  text = "ok",
  requestHeaders: Record<string, string> = {},
): GoldenExchange => ({
  request: { method, path, headers: requestHeaders },
  response: response(status, headers, text),
});
const scenario = (
  exchanges: GoldenExchange[] = [exchange("GET", "/x"), exchange("HEAD", "/x")],
  name = "s1",
  collections: Record<string, unknown[]> = { countries: [{ _id: "a" }] },
): GoldenScenario => ({ name, now: NOW, collections, exchanges });
const fixture = (scenarios: GoldenScenario[], overrides: Partial<Pick<GoldenFixture, "op" | "env">> = {}): GoldenFixture => ({
  schema: "gogocash.golden-http.v1",
  op: overrides.op ?? "GET /x",
  env: overrides.env ?? {},
  scenarios,
});
/** The committed fixture: op GET /x, env {}, scenario s1 with GET /x and HEAD /x, both 200. */
const recorded = () => fixture([scenario()]);

describe("locateDrift (src/record/drift.ts)", () => {
  it("says the content is the same when nothing structural differs", () => {
    expect(locateDrift(recorded(), recorded())).toEqual([SAME]);
  });

  it("names the exchange whose status changed", () => {
    const now = fixture([scenario([exchange("GET", "/x"), exchange("HEAD", "/x", 404)])]);
    expect(locateDrift(recorded(), now)).toEqual(['scenario "s1" exchange 1 HEAD /x: status 404, recorded 200']);
  });

  it("names a header that was added", () => {
    const now = fixture([scenario([exchange("GET", "/x", 200, { "x-new": "1" }), exchange("HEAD", "/x")])]);
    const lines = locateDrift(recorded(), now);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('header x-new: "1", recorded null');
  });

  it("names a body that changed", () => {
    const now = fixture([scenario([exchange("GET", "/x", 200, {}, "changed"), exchange("HEAD", "/x")])]);
    const lines = locateDrift(recorded(), now);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^scenario "s1" exchange 0 GET \/x: body /);
  });

  it("counts the exchanges when one was dropped", () => {
    const now = fixture([scenario([exchange("GET", "/x")])]);
    expect(locateDrift(recorded(), now)).toEqual(['scenario "s1": 1 exchanges now, 2 recorded']);
  });

  it("stops at a renamed scenario, with no exchange lines for it", () => {
    const now = fixture([scenario(undefined, "s1b")]);
    expect(locateDrift(recorded(), now)).toEqual(['scenario 0: "s1b", recorded "s1"']);
  });

  it("names a changed op and a changed environment", () => {
    expect(locateDrift(recorded(), fixture([scenario()], { op: "GET /y" }))).toEqual(['op "GET /y", recorded "GET /x"']);
    expect(locateDrift(recorded(), fixture([scenario()], { env: { A: "1" } }))).toEqual(['env {"A":"1"}, recorded {}']);
  });

  it("names a scenario whose documents changed, with the suite-changed wording", () => {
    const now = fixture([scenario(undefined, "s1", { countries: [{ _id: "b" }] })]);
    expect(locateDrift(recorded(), now)).toEqual(['scenario "s1": the documents differ from the recorded ones (the suite changed; re-record it)']);
  });

  it("names a request header whose earlier ETag changed, and still diffs that exchange's answer", () => {
    const committed = fixture([
      scenario([exchange("GET", "/x", 200, { etag: 'W/"a"' }), exchange("GET", "/x", 304, {}, "", { "if-none-match": 'W/"a"' })]),
    ]);
    const now = fixture([
      scenario([exchange("GET", "/x", 200, { etag: 'W/"b"' }), exchange("GET", "/x", 200, {}, "fresh", { "if-none-match": 'W/"b"' })]),
    ]);
    const lines = locateDrift(committed, now);
    expect(lines.join("\n")).not.toContain("the suite changed");
    expect(lines).toContain(`scenario "s1" exchange 0 GET /x: header etag: ${JSON.stringify('W/"b"')}, recorded ${JSON.stringify('W/"a"')}`);
    expect(lines).toContain(
      `scenario "s1" exchange 1 GET /x: request header if-none-match: now ${JSON.stringify('W/"b"')}, recorded ${JSON.stringify('W/"a"')} (an earlier response's ETag changed, or the suite did)`,
    );
    expect(lines).toContain('scenario "s1" exchange 1 GET /x: status 200, recorded 304');
    expect(lines).toContain('scenario "s1" exchange 1 GET /x: body {"text":"fresh"}, recorded {"text":""}');
  });

  it("names a request whose method or path changed as the suite changing, with no answer lines for it", () => {
    expect(locateDrift(recorded(), fixture([scenario([exchange("GET", "/y"), exchange("HEAD", "/x")])]))).toEqual([
      'scenario "s1" exchange 0 GET /y: the request differs (the suite changed; re-record it)',
    ]);
  });

  it("names a request whose header names changed as the suite changing, even when its answer also differs", () => {
    const committed = fixture([scenario([exchange("GET", "/x", 200, {}, "ok", { "if-none-match": 'W/"a"' }), exchange("HEAD", "/x")])]);
    const now = fixture([scenario([exchange("GET", "/x", 404), exchange("HEAD", "/x")])]);
    expect(locateDrift(committed, now)).toEqual(['scenario "s1" exchange 0 GET /x: the request differs (the suite changed; re-record it)']);
  });

  it("names a request whose auth changed as the suite changing", () => {
    const withAuth = (sub: string): GoldenExchange => ({ request: { method: "GET", path: "/x", headers: {}, auth: { admin: { sub } } }, response: response(200) });
    const committed = fixture([scenario([withAuth("u1"), exchange("HEAD", "/x")])]);
    const now = fixture([scenario([withAuth("u2"), exchange("HEAD", "/x")])]);
    expect(locateDrift(committed, now)).toEqual(['scenario "s1" exchange 0 GET /x: the request differs (the suite changed; re-record it)']);
  });

  it("reports a changed request body as a different request, with no answer lines for it", () => {
    const put = (text: string): GoldenExchange => ({
      request: { method: "PUT", path: "/x", headers: { "content-length": String(text.length) }, body: { text } },
      response: response(200),
    });
    expect(locateDrift(fixture([scenario([put("{}")])]), fixture([scenario([put("[]")])]))).toEqual([
      'scenario "s1" exchange 0 PUT /x: the request differs (the suite changed; re-record it)',
    ]);
    expect(locateDrift(fixture([scenario([put("{}")])]), fixture([scenario([put("{}")])]))).toEqual([SAME]);
  });

  it("keeps the first limit lines and counts the rest", () => {
    const committed = fixture([scenario(Array.from({ length: 25 }, () => exchange("GET", "/x")))]);
    const now = fixture([scenario(Array.from({ length: 25 }, () => exchange("GET", "/x", 404)))]);
    const lines = locateDrift(committed, now);
    expect(lines).toHaveLength(21);
    expect(lines.at(-1)).toBe("… and 5 more differences");
  });
});
