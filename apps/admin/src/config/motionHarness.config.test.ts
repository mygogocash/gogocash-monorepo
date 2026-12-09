import { afterEach, describe, expect, it, vi } from "vitest";

import {
  comparePngBuffers,
  formatMotionReading,
  framesOverLimit,
  loafUnsupportedNote,
  LOAF_LIMIT_MS,
} from "../../e2e/width-harness/motion";
import { MOTION_CONFIG_PROJECTS } from "../../playwright.motion.config";

/**
 * The motion proof's config (#5709 M6). It reuses the width harness server,
 * so both API URLs stay blank and the design mix stays on. The measuring
 * context does not inherit the width harness's reduced motion.
 */

async function loadConfig() {
  vi.resetModules();
  return (await import("../../playwright.motion.config")).default;
}

describe("motion proof config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("starts the mock admin with both API URLs blanked", async () => {
    vi.stubEnv("MOTION_HARNESS_URL", "");
    vi.stubEnv("WIDTH_HARNESS_URL", "");
    vi.stubEnv("API_URL", "http://localhost:8080");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8080");
    const config = await loadConfig();
    const server = config.webServer as { env?: Record<string, string> };
    expect(server.env?.NEXT_PUBLIC_API_URL).toBe("");
    expect(server.env?.API_URL).toBe("");
    expect(server.env?.NEXT_PUBLIC_ADMIN_DESIGN_MIX).toBe("all,edit-quest");
    expect(String(config.use?.baseURL)).toContain("3117");
  });

  it("measures 390 and 1280 with motion on, one at a time", async () => {
    vi.stubEnv("MOTION_HARNESS_URL", "");
    const config = await loadConfig();
    expect(config.projects?.map((project) => project.name)).toEqual([
      ...MOTION_CONFIG_PROJECTS,
    ]);
    expect(MOTION_CONFIG_PROJECTS).toEqual(["390", "1280"]);
    expect(config.use?.reducedMotion).toBe("no-preference");
    expect(config.workers).toBe(1);
    expect(config.fullyParallel).toBe(false);
    expect(String(config.testMatch)).toContain("motion-proof");
  });
});

describe("motion proof gate", () => {
  it("fails a frame over 50 ms and keeps a frame at 50 ms", () => {
    expect(LOAF_LIMIT_MS).toBe(50);
    const frames = [
      { duration: 50, startTime: 10 },
      { duration: 50.1, startTime: 80 },
      { duration: 12, startTime: 140 },
    ];
    expect(framesOverLimit(frames)).toEqual([
      { duration: 50.1, startTime: 80 },
    ]);
    expect(framesOverLimit([])).toEqual([]);
  });

  it("prints the width, the page and the longest frame", () => {
    expect(
      formatMotionReading({
        width: 390,
        id: "withdraw",
        preference: "no-preference",
        supported: true,
        frames: [{ duration: 12.34, startTime: 1 }],
      }),
    ).toBe(
      "[motion] 390 withdraw no-preference supported=true frames=1 maxMs=12.3",
    );
    expect(loafUnsupportedNote("category", 1280)).toContain(
      "long-animation-frame",
    );
    expect(loafUnsupportedNote("category", 1280)).toContain("1280");
  });

  it("byte-compares screenshots and names the first different byte", () => {
    const same = new Uint8Array([1, 2, 3]);
    expect(comparePngBuffers(same, same).equal).toBe(true);
    const diff = comparePngBuffers(same, new Uint8Array([1, 9, 3, 4]));
    expect(diff.equal).toBe(false);
    expect(diff.differingBytes).toBe(2);
    expect(diff.firstOffset).toBe(1);
    expect(diff.normalBytes).toBe(3);
    expect(diff.reducedBytes).toBe(4);
  });
});
