import { afterEach, describe, expect, it, vi } from "vitest";

import { AdminUpstream } from "../src/worker.ts";
import type { AdminApiEnv } from "../src/env.ts";

// What the app receives from AdminUpstream.forward: the headers rebuilt as the
// gateway's forwardForAdmin rebuilds them (design D5), and the method, URL and
// body bytes unchanged. app.ts is mocked, so no query runs and no connection opens.

const { seen } = vi.hoisted(() => ({ seen: [] as Request[] }));

vi.mock("../src/app.ts", () => ({
  createAdminApp: () => ({
    fetch: async (request: Request) => {
      seen.push(request);
      return new Response("ok", { status: 200 });
    },
  }),
}));

const ctx = { waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} };
const env: AdminApiEnv = { HYPERDRIVE: { connectionString: "postgres://u:p@127.0.0.1:9/db" }, JWT_ADMIN_SECRET: "test-secret" };

afterEach(() => {
  seen.length = 0;
});

describe("AdminUpstream.forward: the headers the app receives", () => {
  it("rebuilds them as the gateway does, pins the staff IP, and keeps the method, URL and body", async () => {
    const request = new Request("https://admin-api.invalid/admin/countries?x=1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-token-1",
        "x-forwarded-for": "6.6.6.6",
        "x-real-ip": "6.6.6.6",
        "cf-connecting-ip": "6.6.6.6",
        cookie: "session=abc",
        "x-edge-auth": "guess",
        "x-middleware-subrequest": "1",
        connection: "keep-alive",
      },
      body: "hello",
    });

    const response = await new AdminUpstream(ctx as never, env).forward(request, "203.0.113.7");

    expect(response.status).toBe(200);
    expect(seen).toHaveLength(1);
    const received = seen[0];
    expect(received.method).toBe("POST");
    expect(received.url).toBe("https://admin-api.invalid/admin/countries?x=1");
    expect(await received.text()).toBe("hello");
    expect(received.headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(received.headers.get("x-real-ip")).toBe("203.0.113.7");
    expect(received.headers.get("authorization")).toBe("Bearer test-token-1");
    expect(received.headers.get("content-type")).toBe("application/json");
    for (const name of ["cf-connecting-ip", "cookie", "x-edge-auth", "x-middleware-subrequest", "connection"]) {
      expect(received.headers.has(name), name).toBe(false);
    }
  });

  it("forwards a bodiless GET with its headers rebuilt and no body", async () => {
    const request = new Request("https://admin-api.invalid/admin/countries", { headers: { "x-forwarded-for": "6.6.6.6" } });

    await new AdminUpstream(ctx as never, env).forward(request, "2001:db8::7");

    expect(seen[0].method).toBe("GET");
    expect(seen[0].body).toBeNull();
    expect(seen[0].headers.get("x-forwarded-for")).toBe("2001:db8::7");
  });
});
