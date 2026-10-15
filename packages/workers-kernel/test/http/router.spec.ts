import { afterEach, describe, expect, it, vi } from "vitest";

import { NestHttpException } from "../../src/admin/nest-exception.ts";
import { readNestBody } from "../../src/http/body.ts";
import { createExpressApp, RouteAnswer, type HttpBindings, type Route, type RouteContext } from "../../src/http/router.ts";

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

  it("keeps cors on a handler's exposed 4xx: Nest's cors middleware has run before any handler (design S3 D1)", async () => {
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
    expect(response.headers.get("access-control-allow-origin")).toBe("https://admin.gogocash.co");
    expect(response.headers.get("vary")).toContain("Origin");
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

// The body step (W1 S3, design D1, D2, D8): Nest's body parsers run before cors,
// routing and the handlers, and only when the app opts in with readBody.

const ORIGIN = "https://admin.gogocash.co";
const JSON_HEADERS = { "content-type": "application/json" };
const bytes = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(new TextEncoder().encode(text));

const withBody = (routes: Route<HttpBindings>[]) => createExpressApp<HttpBindings>(routes, { now: () => NOW, readBody: readNestBody });

describe("createExpressApp: the body step, when the app opts in with readBody", () => {
  it("answers a malformed body on an unknown path with 400, not 404, and no cors headers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await withBody([]).request("/admin/__golden/no-route", {
      method: "POST",
      headers: { ...JSON_HEADERS, origin: ORIGIN },
      body: bytes("{"),
    });
    expect(response.status).toBe(400);
    expect(JSON.parse(await response.text())).toMatchObject({ statusCode: 400, message: "Malformed request body." });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers a preflight with a malformed body 400 before the preflight, with no cors headers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await withBody([{ op: "PUT /admin/home-layout", handle: async () => ({}) }]).request("/admin/home-layout", {
      method: "OPTIONS",
      headers: { ...JSON_HEADERS, origin: ORIGIN, "access-control-request-method": "PUT" },
      body: bytes("{"),
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers an undecodable parameter with the body's 400 for a malformed body, and Express's for a valid one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const routes: Route<HttpBindings>[] = [{ op: "PUT /admin/flash-sales/{id}", handle: async () => ({}) }];
    const malformed = await withBody(routes).request("/admin/flash-sales/%E0%A4%A", {
      method: "PUT",
      headers: { ...JSON_HEADERS, origin: ORIGIN },
      body: bytes("{"),
    });
    expect(JSON.parse(await malformed.text())).toMatchObject({ message: "Malformed request body." });
    const valid = await withBody(routes).request("/admin/flash-sales/%E0%A4%A", {
      method: "PUT",
      headers: { ...JSON_HEADERS, origin: ORIGIN },
      body: bytes("{}"),
    });
    expect(valid.status).toBe(400);
    expect(JSON.parse(await valid.text())).toMatchObject({ message: "Failed to decode param '%E0%A4%A'" });
    expect(valid.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });

  it("answers a Content-Type that is only parameters with a 500 envelope and no cors headers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await withBody([{ op: "PUT /admin/floating-widget/{market}", handle: async () => ({}) }]).request("/admin/floating-widget/TH", {
      method: "PUT",
      headers: { "content-type": "; charset=utf-8", origin: ORIGIN },
      body: bytes("{}"),
    });
    expect(response.status).toBe(500);
    expect(JSON.parse(await response.text())).toMatchObject({ statusCode: 500, message: "Internal server error" });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("passes the parsed body to the handler as context.body, and the request is read once", async () => {
    const response = await withBody([
      {
        op: "PUT /admin/home-layout",
        handle: async ({ body, request }: RouteContext<HttpBindings>) => ({ body, used: request.bodyUsed }),
      },
    ]).request("/admin/home-layout", { method: "PUT", headers: JSON_HEADERS, body: bytes('{"layout":"published"}') });
    expect(JSON.parse(await response.text())).toEqual({ body: { layout: "published" }, used: true });
  });

  it("gives context.body undefined for GET, which reads no body", async () => {
    const response = await withBody([
      { op: "GET /admin/countries", handle: async ({ body }: RouteContext<HttpBindings>) => ({ body: body ?? null }) },
    ]).request("/admin/countries", { headers: JSON_HEADERS });
    expect(JSON.parse(await response.text())).toEqual({ body: null });
  });

  it("refuses at build time a served op with raw_body: true whose method is not GET or HEAD (D8)", () => {
    expect(() => withBody([{ op: "POST /webhooks/line-messaging", handle: async () => ({}) }])).toThrow(/POST \/webhooks\/line-messaging/);
  });

  it("builds a served GET op with raw_body: true, since a GET reads no body (D8)", () => {
    expect(() => withBody([{ op: "GET /ads/rewarded/ssv", handle: async () => ({}) }])).not.toThrow();
  });

  it("logs a body refusal as its type only, never the body", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await withBody([]).request("/admin/__golden/no-route", {
      method: "POST",
      headers: JSON_HEADERS,
      body: bytes('{"token":"SECRET-MARKER-42"'),
    });
    const logged = log.mock.calls.flat().join(" ");
    expect(logged).toContain("type entity.parse.failed");
    expect(logged).not.toContain("SECRET-MARKER-42");
  });
});

describe("createExpressApp: without readBody (customer-api)", () => {
  it("gives context.body undefined and leaves the request unread", async () => {
    const response = await app([
      {
        op: "POST /admin/countries",
        handle: async ({ body, request }: RouteContext<HttpBindings>) => ({ body: body ?? null, used: request.bodyUsed }),
      },
    ]).request("/admin/countries", { method: "POST", headers: JSON_HEADERS, body: bytes('{"a":1}') });
    expect(JSON.parse(await response.text())).toEqual({ body: null, used: false });
  });
});
