import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/**
 * PostHog Logs (web):
 * - `logs.serviceName` / `environment` — identity for posthog.logger / captureLog
 * - `captureConsoleLogs: true` — console autocapture on (founder decision,
 *   2026-08-13); consent gate still applies because init requires
 *   product_analytics consent.
 *
 * Native stays without web logs init. Consent still gates the factory.
 */
describe("posthog logs > web SDK wiring", () => {
  it("createPostHogClient.web.ts > enables structured logs with console autocapture", () => {
    const webClient = readMobileFile("src/analytics/createPostHogClient.web.ts");

    expect(webClient).toMatch(/logs:\s*\{/);
    expect(webClient).toMatch(/serviceName:\s*["']gogocash-app["']/);
    expect(webClient).toMatch(/captureConsoleLogs:\s*true/);
  });

  it("createPostHogClient.native.ts > does not enable PostHog web logs config", () => {
    const nativeClient = readMobileFile(
      "src/analytics/createPostHogClient.native.ts",
    );

    expect(nativeClient).not.toMatch(/captureConsoleLogs/);
    expect(nativeClient).not.toMatch(/serviceName:\s*["']gogocash-app["']/);
  });
});
