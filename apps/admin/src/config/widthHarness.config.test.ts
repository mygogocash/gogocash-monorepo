import { afterEach, describe, expect, it, vi } from "vitest";

import { WIDTH_HARNESS_PROJECTS } from "../../e2e/width-harness/model";

/**
 * The width harness's config (#5705 S8). It signs in with the mock password
 * and clicks buttons that open panels, so the server it starts must have no
 * way to reach a real API: the browser-side `NEXT_PUBLIC_API_URL` and the
 * server-side `API_URL` (which `resolveAdminRuntimeApiUrl` prefers on the
 * server) are both set empty, which a `.env.local` cannot override.
 */

async function loadConfig() {
  vi.resetModules();
  return (await import("../../playwright.width.config")).default;
}

describe("width harness config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts the mock admin with both API URLs blanked, even when the shell sets them", async () => {
    vi.stubEnv("WIDTH_HARNESS_URL", "");
    vi.stubEnv("API_URL", "http://localhost:8080");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8080");
    const config = await loadConfig();
    const server = config.webServer as { env?: Record<string, string> };
    expect(server.env?.NEXT_PUBLIC_API_URL).toBe("");
    expect(server.env?.API_URL).toBe("");
    expect(server.env?.NEXT_PUBLIC_ADMIN_DESIGN_MIX).toBe("all,edit-quest");
  });

  it("runs one project per width and theme, the set the reporter calls a full run", async () => {
    vi.stubEnv("WIDTH_HARNESS_URL", "");
    const config = await loadConfig();
    expect(config.projects?.map((p) => p.name)).toEqual([
      ...WIDTH_HARNESS_PROJECTS,
    ]);
    expect(WIDTH_HARNESS_PROJECTS).toHaveLength(12);
    expect(WIDTH_HARNESS_PROJECTS).toContain("360-light");
    expect(WIDTH_HARNESS_PROJECTS).toContain("360-dark");
    expect(WIDTH_HARNESS_PROJECTS).toContain("1920-light");
    expect(WIDTH_HARNESS_PROJECTS).toContain("1920-dark");
  });
});
