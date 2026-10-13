import { afterEach, describe, expect, it, vi } from "vitest";

import worker, { AdminUpstream } from "../src/worker.ts";
import type { AdminApiEnv } from "../src/env.ts";

// The Worker entry: the gateway's AdminUpstream contract
// (infra/cloudflare/gateway/worker.mjs:23-27, gateway.mjs forwardForAdmin),
// a 503 without Hyperdrive or JWT_ADMIN_SECRET, and a default handler that
// refuses everything. None of these opens a database connection.

const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} };
const call = (env: AdminApiEnv, request: Request, clientIp: unknown) =>
  new AdminUpstream(ctx as never, env).forward(request, clientIp as string);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AdminUpstream.forward", () => {
  it("refuses a call without a literal client IP, as the gateway does, before anything else", async () => {
    for (const ip of [undefined, "", "  ", "10.0.0.1, 10.0.0.2", "256.1.1.1", ":::", "a:b"]) {
      const response = await call({}, new Request("https://admin-api.invalid/admin/countries"), ip);
      expect(response.status).toBe(503);
      expect(await response.text()).toBe("Admin upstream refused: no client IP");
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("answers 503 with Nest's envelope and no connection when the Hyperdrive binding is missing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await call({ JWT_ADMIN_SECRET: "x" }, new Request("https://admin-api.invalid/admin/countries?x=1"), "203.0.113.7");
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const body = JSON.parse(await response.text());
    expect(body).toMatchObject({ statusCode: 503, message: "Service Unavailable", path: "/admin/countries?x=[redacted]" });
    expect(ctx.waitUntil).not.toHaveBeenCalled();
  });

  it("answers 503 the same way when JWT_ADMIN_SECRET is missing or empty", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const secret of [undefined, ""]) {
      const env: AdminApiEnv = { HYPERDRIVE: { connectionString: "postgres://u:p@127.0.0.1:9/db" }, JWT_ADMIN_SECRET: secret };
      const response = await call(env, new Request("https://admin-api.invalid/admin/countries"), "203.0.113.7");
      expect(response.status).toBe(503);
      expect(JSON.parse(await response.text())).toMatchObject({ statusCode: 503, message: "Service Unavailable" });
    }
  });
});

describe("the default handler", () => {
  it("refuses every request with 404 and no-store", () => {
    const response = worker.fetch();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
