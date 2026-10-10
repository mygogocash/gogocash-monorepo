import { createServer, type AddressInfo, type Server, type Socket } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import worker, { type Env } from "../src/worker.ts";

// A database that accepts the TCP connection and drops it, so pg's connect()
// rejects; it counts the connections it was asked for.
let server: Server;
let connections: number;
let url: string;

beforeEach(async () => {
  connections = 0;
  server = createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `postgres://customer_api:unused@127.0.0.1:${(server.address() as AddressInfo).port}/gogocash`;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
});

/** The Worker's own fetch, with the ExecutionContext it gets on Cloudflare. */
async function fetchWorker(path: string, env: Env, init: RequestInit = {}) {
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => void waits.push(promise), passThroughOnException: () => {}, props: {} };
  const response = await worker.fetch(new Request(`https://api.gogocash.test${path}`, init), env, ctx as never);
  await Promise.all(waits);
  return { response, text: await response.text(), waits };
}

describe("the shipped Worker (src/worker.ts)", () => {
  it("refuses every request with the 503 envelope, uncached, without a Hyperdrive binding", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T01:02:03.004Z"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { response, text } = await fetchWorker("/app-chrome?market=th", {});
    expect(response.status).toBe(503);
    expect(text).toBe(
      '{"statusCode":503,"message":"Service Unavailable","timestamp":"2026-10-10T01:02:03.004Z","path":"/app-chrome?market=[redacted]"}',
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(logged).toHaveBeenCalledOnce();
  });

  it("answers the 500 envelope when the database refuses the connection, as Nest does with Mongo down", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-10T01:02:03.004Z"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { response, text, waits } = await fetchWorker("/app-chrome?market=th", { HYPERDRIVE: { connectionString: url } });
    expect(response.status).toBe(500);
    expect(text).toBe(
      '{"statusCode":500,"message":"Internal server error","timestamp":"2026-10-10T01:02:03.004Z","path":"/app-chrome?market=[redacted]"}',
    );
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(connections).toBe(1);
    // The client is closed through waitUntil, and closing a failed one does not throw.
    expect(waits).toHaveLength(1);
  });

  it("never connects for an answer that needs no database", async () => {
    const env: Env = { HYPERDRIVE: { connectionString: url } };
    const flagOff = await fetchWorker("/flash-sale/current?country=TH", env);
    expect(flagOff.response.status).toBe(200);
    expect(JSON.parse(flagOff.text)).toMatchObject({ status: "none", campaign: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await fetchWorker("/floating-widget?cursor=1", env)).response.status).toBe(400);
    expect((await fetchWorker("/nope", env)).response.status).toBe(404);
    expect((await fetchWorker("/countries", env, { method: "OPTIONS" })).response.status).toBe(204);
    expect(connections).toBe(0);
  });

  it("hands the routes its env vars: the floating widget's flag decides whether it reads the database", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const off = await fetchWorker("/floating-widget", { HYPERDRIVE: { connectionString: url }, FLOATING_WIDGET_ENABLED: "0" });
    expect([off.response.status, off.text]).toEqual([200, '{"widget":null}']);
    expect(connections).toBe(0);
    const on = await fetchWorker("/floating-widget", { HYPERDRIVE: { connectionString: url }, FLOATING_WIDGET_ENABLED: "1" });
    expect(on.response.status).toBe(500);
    expect(connections).toBe(1);
  });

  it("answers the 500 envelope within 15 s when the database accepts the connection and never answers", async () => {
    // Nest's Mongoose fails a buffered read after bufferTimeoutMS (10 s, mongoose/lib/connection.js:884).
    const silent: Socket[] = [];
    const quiet = createServer((socket) => void silent.push(socket));
    await new Promise<void>((resolve) => quiet.listen(0, "127.0.0.1", resolve));
    const silentUrl = `postgres://customer_api:unused@127.0.0.1:${(quiet.address() as AddressInfo).port}/gogocash`;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const started = Date.now();
    // Cuts the silent socket at 15 s, so a missing bound fails this test on its timing instead of hanging it.
    const cut = setTimeout(() => void silent.forEach((socket) => socket.destroy()), 15_000);
    try {
      const { response, text } = await fetchWorker("/countries", { HYPERDRIVE: { connectionString: silentUrl } });
      // Nest's buffer waits the full 10 s, so a shorter bound would 500 a slow but healthy connect (9.5 s allows timer slack).
      expect(Date.now() - started).toBeGreaterThanOrEqual(9_500);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(response.status).toBe(500);
      expect(JSON.parse(text)).toMatchObject({ statusCode: 500, message: "Internal server error", path: "/countries" });
    } finally {
      clearTimeout(cut);
      for (const socket of silent) socket.destroy();
      await new Promise((resolve) => quiet.close(resolve));
    }
  }, 30_000);
});
