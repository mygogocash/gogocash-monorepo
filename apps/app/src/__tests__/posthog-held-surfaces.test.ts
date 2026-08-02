import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * PH-5.3 — held/immature surfaces must stay off. This is a source-level
 * assertion (not a runtime probe) because the whole point is that these
 * capabilities must never be reachable, not just unused at runtime.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..");

function readMobileFile(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("posthog held surfaces (PH-5.3) > native session replay stays off", () => {
  it("createPostHogClient.native.ts never enables session replay in any form", () => {
    const nativeClient = readMobileFile("analytics/createPostHogClient.native.ts");

    // Historical/likely SDK flag names for enabling RN session replay.
    expect(nativeClient).not.toMatch(/enableSessionReplay/);
    expect(nativeClient).not.toMatch(/sessionReplay\s*:/i);
    // Web-only recording controls must never appear in the native constructor path.
    expect(nativeClient).not.toMatch(/startSessionRecording/);
    expect(nativeClient).not.toMatch(/session_recording\s*:/);
  });

  it("SessionReplayGate.native.tsx is a null component with no PostHog session import", () => {
    const gateNative = readMobileFile("analytics/SessionReplayGate.native.tsx");
    expect(gateNative).not.toMatch(/startSessionRecording/);
    expect(gateNative).not.toMatch(/from ["']posthog-/);
  });

  it("the PostHog client contract's PostHogAnalyticsContract has no native replay control surface", () => {
    const contract = readMobileFile("analytics/posthogContract.ts");
    // The contract intentionally has no startSessionRecording/stopSessionRecording
    // member — replay is web-only and driven directly against the vendor SDK
    // by SessionReplayGate.web.tsx, not through this shared contract.
    expect(contract).not.toMatch(/startSessionRecording/);
    expect(contract).not.toMatch(/stopSessionRecording/);
  });
});

describe("posthog held surfaces (PH-5.3) > other immature surfaces referenced only in docs", () => {
  it("docs/posthog-held-surfaces.md exists and lists every held capability", () => {
    const repoRoot = path.resolve(mobileRoot, "..", "..", "..");
    const doc = fs.readFileSync(
      path.join(repoRoot, "docs", "posthog-held-surfaces.md"),
      "utf8",
    );
    for (const surface of [
      "OTLP",
      "native replay",
      "Prompts",
      "AI observability",
      "autonomous MCP mutations",
    ]) {
      expect(doc.toLowerCase()).toContain(surface.toLowerCase());
    }
    expect(doc.toLowerCase()).toContain("quarterly review");
    // OTLP graduated for API only — must remain kill-switched in the doc.
    expect(doc.toLowerCase()).toContain("kill-switched");
    expect(doc).toMatch(/POSTHOG_TRACING_ENABLED=true/);
  });

  it("apps/app never imports OpenTelemetry exporters (API-only tracing)", () => {
    const analyticsDir = path.join(mobileRoot, "analytics");
    const files = fs.readdirSync(analyticsDir).filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"));
    for (const file of files) {
      const source = fs.readFileSync(path.join(analyticsDir, file), "utf8");
      expect(source).not.toMatch(/@opentelemetry\//);
      expect(source).not.toMatch(/\/i\/v1\/traces/);
    }
  });
});
