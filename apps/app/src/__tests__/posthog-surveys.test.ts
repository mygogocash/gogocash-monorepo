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
 * GGC-327 / GH #2425 — GoGoTrack post-activation PostHog survey
 * (id 019fa665-c63f-0000-a955-e012699b581c) never shown since 2026-07-28.
 *
 * Required wiring:
 * - web SDK surveys stay enabled
 * - native PostHogSurveyProvider mounts against the vendor client
 * - client captures gototrack_activation_completed (schema source both)
 */
describe("posthog surveys > GoGoTrack post-activation wiring", () => {
  it("createPostHogClient.web.ts > pins disable_surveys false", () => {
    const webClient = readMobileFile("src/analytics/createPostHogClient.web.ts");
    expect(webClient).toMatch(/disable_surveys:\s*false/);
  });

  it("PostHogRoot.native.tsx > mounts PostHogSurveyProvider on the vendor client", () => {
    const root = readMobileFile("src/analytics/PostHogRoot.native.tsx");
    expect(root).toContain("PostHogSurveyProvider");
    expect(root).toContain("getNativePostHogVendor");
    expect(root).toContain("autoPresentSurveys");
  });

  it("createPostHogClient.native.ts > patches getSurveys for the live survey id", () => {
    const nativeClient = readMobileFile(
      "src/analytics/createPostHogClient.native.ts",
    );
    expect(nativeClient).toContain("patchGoGoTrackPostActivationSurveys");
    expect(nativeClient).toContain("prepareGoGoTrackPostActivationSurveys");
  });

  it("telemetry.ts > captures the survey trigger event and presents the popover", () => {
    const telemetry = readMobileFile("src/gototrack/telemetry.ts");
    expect(telemetry).toContain('trackClientEvent("gototrack_activation_completed"');
    expect(telemetry).toContain("presentGoGoTrackPostActivationSurvey");
  });
});
