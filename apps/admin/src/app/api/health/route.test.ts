import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

/** Everything the health route reads, cleared before each test. */
const KEYS = [
  "ADMIN_FORWARDER_SECRET",
  "CF_ACCESS_AUD",
  "CF_ACCESS_TEAM_DOMAIN",
  "RAILWAY_ENVIRONMENT",
  "RAILWAY_ENVIRONMENT_NAME",
  "RAILWAY_PROJECT_ID",
  "RAILWAY_SERVICE_NAME",
] as const;

const ORIGINAL: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of KEYS) {
    ORIGINAL[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const key of KEYS) {
    if (ORIGINAL[key] === undefined) delete process.env[key];
    else process.env[key] = ORIGINAL[key];
  }
});

/** Railway with a complete Cloudflare Access gate configuration. */
function stubRailwayWithAccess(): void {
  vi.stubEnv("RAILWAY_ENVIRONMENT", "production");
  vi.stubEnv("CF_ACCESS_TEAM_DOMAIN", "https://gogocash.cloudflareaccess.com");
  vi.stubEnv("CF_ACCESS_AUD", "d".repeat(64));
}

describe("GET /api/health", () => {
  it("reports ok when the Access gate and the forwarder secret are configured", async () => {
    stubRailwayWithAccess();
    vi.stubEnv("ADMIN_FORWARDER_SECRET", "forwarder-secret");

    const response = GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("reports ok for a local run with the gate off", async () => {
    expect(GET().status).toBe(200);
  });

  it("reports ok off Railway with the forwarder secret unset, even when NODE_ENV is production", async () => {
    vi.stubEnv("NODE_ENV", "production");

    expect(GET().status).toBe(200);
  });

  it("gives 503 on Railway when ADMIN_FORWARDER_SECRET is unset, even with the Access gate configured", async () => {
    stubRailwayWithAccess();

    const response = GET();

    expect(response.status).toBe(503);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.json()).toEqual({ status: "error" });
  });

  it("gives 503 on Railway when ADMIN_FORWARDER_SECRET is blank", async () => {
    stubRailwayWithAccess();
    vi.stubEnv("ADMIN_FORWARDER_SECRET", "   ");

    expect(GET().status).toBe(503);
  });

  it("gives 503 on Railway when the Access settings are missing, even with the forwarder secret set", async () => {
    vi.stubEnv("RAILWAY_ENVIRONMENT", "production");
    vi.stubEnv("ADMIN_FORWARDER_SECRET", "forwarder-secret");

    const response = GET();

    expect(response.status).toBe(503);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.json()).toEqual({ status: "error" });
  });

  // Railway keeps the previous deployment serving when the health check of a
  // new one fails, so a missing Access setting surfaces as a failed deploy
  // rather than as an admin that answers 503 to everyone.
  it("fails the deploy health check when Railway lacks the Access settings", async () => {
    vi.stubEnv("RAILWAY_ENVIRONMENT", "production");

    const response = GET();

    expect(response.status).toBe(503);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.json()).toEqual({ status: "error" });
  });
});
