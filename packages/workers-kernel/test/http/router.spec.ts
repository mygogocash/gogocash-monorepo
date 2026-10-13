import { afterEach, describe, expect, it, vi } from "vitest";

import { createExpressApp, RouteAnswer, type HttpBindings, type Route } from "../../src/http/router.ts";

// What the shared HTTP layer adds for the admin API (W1 S2 F1). Everything
// else it does is proven by apps/customer-api's specs, which run on every
// change to packages/**.

const NOW = new Date("2026-09-21T13:33:20.000Z");
const app = (routes: Route<HttpBindings>[]) => createExpressApp<HttpBindings>(routes, { now: () => NOW });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createExpressApp: route params, default status and RouteAnswer", () => {
  it("passes each {param} of the op's path to the handler, percent-decoded as Express decodes it", async () => {
    const response = await app([{ op: "GET /admin/floating-widget/{market}", handle: async ({ params }) => params }]).request(
      "/admin/floating-widget/T%48",
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"market":"TH"}');
  });

  it("answers the manifest's default status: 201 for a POST op without @HttpCode, 200 for a GET", async () => {
    const routes: Route<HttpBindings>[] = [
      { op: "POST /admin/countries", handle: async () => ({ ok: true }) },
      { op: "GET /admin/countries", handle: async () => ({ ok: true }) },
    ];
    expect((await app(routes).request("/admin/countries", { method: "POST" })).status).toBe(201);
    expect((await app(routes).request("/admin/countries")).status).toBe(200);
  });

  it("writes a RouteAnswer with its own status, and its headers after the route's", async () => {
    const response = await app([
      {
        op: "GET /admin/countries",
        headers: { "Cache-Control": "no-store" },
        handle: async () => new RouteAnswer(503, { statusCode: 503 }, { "retry-after": "300" }),
      },
    ]).request("/admin/countries");
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("300");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await response.text()).toBe('{"statusCode":503}');
  });
});
