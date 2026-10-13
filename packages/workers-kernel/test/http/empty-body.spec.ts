import { describe, expect, it } from "vitest";

import { createExpressApp, type HttpBindings, type Route } from "../../src/http/router.ts";

// A handler that returns null or undefined (W1 S2 M1). Nest's
// ExpressAdapter.reply sends it with res.send() and no body
// (@nestjs/platform-express adapters/express-adapter.js: isNil(body)), so
// Express 5.2.1 sets no Content-Type and no ETag; Node writes Content-Length 0
// on a GET and none on a HEAD; only If-None-Match: * makes it fresh (304).

const NOW = new Date("2026-09-21T13:33:20.000Z");
const app = (routes: Route<HttpBindings>[]) => createExpressApp<HttpBindings>(routes, { now: () => NOW });
const answering = (value: unknown, op = "GET /admin/countries"): Route<HttpBindings>[] => [{ op, handle: async () => value }];

describe("createExpressApp: a null or undefined result, as res.send() with no body", () => {
  it("answers the op's status with an empty body, Content-Length 0, no Content-Type and no ETag, with helmet's headers", async () => {
    for (const value of [null, undefined]) {
      const response = await app(answering(value)).request("/admin/countries");
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("");
      expect(response.headers.get("content-length")).toBe("0");
      expect(response.headers.get("content-type")).toBeNull();
      expect(response.headers.get("etag")).toBeNull();
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("answers a HEAD with no Content-Length, as Node writes none for an empty HEAD answer", async () => {
    const response = await app(answering(null)).request("/admin/countries", { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("content-type")).toBeNull();
  });

  it("is fresh only for If-None-Match: *, and never with Cache-Control: no-cache", async () => {
    const served = app(answering(undefined));
    const star = await served.request("/admin/countries", { headers: { "if-none-match": "*" } });
    expect(star.status).toBe(304);
    expect(star.headers.get("content-length")).toBeNull();
    expect(await star.text()).toBe("");
    const stale: Record<string, string>[] = [
      { "if-none-match": 'W/"0-2jmj7l5rSw0yVb/vlWAYkK/YBwk"' },
      { "if-modified-since": "Mon, 21 Sep 2026 13:33:20 GMT" },
      { "if-none-match": "*", "cache-control": "no-cache" },
    ];
    for (const headers of stale) {
      const response = await served.request("/admin/countries", { headers });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-length")).toBe("0");
    }
  });

  it("keeps the manifest's default status: 201 for a POST op without @HttpCode", async () => {
    const response = await app(answering(null, "POST /admin/countries")).request("/admin/countries", { method: "POST" });
    expect(response.status).toBe(201);
    expect(response.headers.get("content-length")).toBe("0");
    expect(await response.text()).toBe("");
  });
});
