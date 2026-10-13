import { afterEach, describe, expect, it, vi } from "vitest";

import { NestHttpException } from "../../src/admin/nest-exception.ts";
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

describe("exceptionResponse: what SanitisedExceptionFilter answers itself", () => {
  it("renders a thrown Nest HttpException with its allowlisted code, the timestamp before the path, and the guard's headers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await app([
      {
        op: "GET /admin/countries",
        handle: async () => {
          throw new NestHttpException({ message: "Slow down.", code: "RATE_LIMITED", retry_after_seconds: 30, internal: "x" }, 429, {
            "retry-after": "30",
          });
        },
      },
    ]).request("/admin/countries?token=abc");
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
    expect(await response.text()).toBe(
      '{"statusCode":429,"message":"Slow down.","code":"RATE_LIMITED","retry_after_seconds":30,"timestamp":"2026-09-21T13:33:20.000Z","path":"/admin/countries?token=[redacted]"}',
    );
  });

  it("renders a body-parser refusal with the filter's fixed text, and logs its type, never its message", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refusal = Object.assign(new Error(`Unexpected token 's', "secret-tok"... is not valid JSON`), {
      status: 400,
      statusCode: 400,
      expose: true,
      type: "entity.parse.failed",
    });
    const response = await app([
      {
        op: "POST /admin/countries",
        handle: async () => {
          throw refusal;
        },
      },
    ]).request("/admin/countries", { method: "POST" });
    expect(response.status).toBe(400);
    expect(await response.text()).toBe(
      '{"statusCode":400,"message":"Malformed request body.","timestamp":"2026-09-21T13:33:20.000Z","path":"/admin/countries"}',
    );
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).toContain("type entity.parse.failed");
    expect(logged).not.toContain("secret-tok");
  });

  it("answers a body-parser refusal with helmet's headers but not cors's, which Nest registers after the parsers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const tooLarge = Object.assign(new Error("request entity too large"), { status: 413, expose: true, type: "entity.too.large" });
    const response = await app([
      {
        op: "POST /admin/countries",
        handle: async () => {
          throw tooLarge;
        },
      },
    ]).request("/admin/countries", { method: "POST", headers: { origin: "https://admin.gogocash.co" } });
    expect(response.status).toBe(413);
    expect(JSON.parse(await response.text())).toMatchObject({ statusCode: 413, message: "Request body too large." });
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("vary")).toBeNull();
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("still answers any other error with the 500 envelope, never its text", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await app([
      {
        op: "GET /admin/countries",
        handle: async () => {
          throw new Error("db at 10.0.0.1 refused");
        },
      },
    ]).request("/admin/countries");
    expect(response.status).toBe(500);
    expect(await response.text()).toBe(
      '{"statusCode":500,"message":"Internal server error","timestamp":"2026-09-21T13:33:20.000Z","path":"/admin/countries"}',
    );
  });
});
