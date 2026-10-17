import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/health", () => {
  it("reports ok when the Access gate is configured", async () => {
    vi.stubEnv("RAILWAY_ENVIRONMENT", "production");
    vi.stubEnv(
      "CF_ACCESS_TEAM_DOMAIN",
      "https://gogocash.cloudflareaccess.com",
    );
    vi.stubEnv("CF_ACCESS_AUD", "d".repeat(64));

    const response = GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  it("reports ok for a local run with the gate off", async () => {
    expect(GET().status).toBe(200);
  });

  // Railway keeps the previous deployment serving when the health check of a
  // new one fails, so a missing Access setting surfaces as a failed deploy
  // rather than as an admin that answers 503 to everyone.
  it("fails the deploy health check when Railway lacks the Access settings", async () => {
    vi.stubEnv("RAILWAY_ENVIRONMENT", "production");

    const response = GET();

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "error" });
  });
});
