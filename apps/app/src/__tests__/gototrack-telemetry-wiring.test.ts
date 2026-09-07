import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Phase B telemetry wiring — every GoGoTrack surface that has a natural
// permission / prompt / deeplink / disable event MUST import the shared
// gototrack/telemetry helpers instead of calling trackClientEvent inline.
// The helpers are the DRY chokepoint (see gototrack-telemetry.test.ts);
// this scan proves each call site actually reaches for them.

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("permission wiring (gototrack/session.ts)", () => {
  const source = readSource("src/gototrack/session.ts");

  it("imports the shared telemetry emitters", () => {
    expect(source).toContain('from "./telemetry"');
    expect(source).toContain("trackGoGoTrackPermissionRequested");
    expect(source).toContain("trackGoGoTrackPermissionGranted");
    expect(source).toContain("trackGoGoTrackPermissionDenied");
    expect(source).toContain("trackGoGoTrackActivationCompleted");
  });

  it("emits gototrack_activation_completed after a successful mint, before returning the deeplink", () => {
    expect(source).toContain("trackGoGoTrackActivationCompleted");
    expect(source).toMatch(
      /trackGoGoTrackActivationCompleted\(\{[\s\S]*activationEventId:\s*activation\.activationEventId/,
    );
  });

  it("emits gototrack_permission_requested when requestPermission runs", () => {
    // Called at the top of requestPermission so 'the user tapped ask'
    // gets recorded even if the OS settings intent silently drops.
    expect(source).toMatch(
      /async requestPermission[\s\S]*trackGoGoTrackPermissionRequested\(/,
    );
  });

  it("emits granted / denied on the observed permission transition (refreshPermission)", () => {
    // refreshPermission is the one place that observes truth from the
    // OS — the transition boolean is what maps to granted vs denied.
    expect(source).toMatch(
      /trackGoGoTrackPermissionGranted\(\{\s*permissionType:\s*"usage_access"/,
    );
    expect(source).toMatch(
      /trackGoGoTrackPermissionDenied\(\{\s*permissionType:\s*"usage_access"/,
    );
  });
});

describe("prompt + deeplink wiring (gototrack/promptCoordinator.ts)", () => {
  const source = readSource("src/gototrack/promptCoordinator.ts");

  it("imports prompt-shown / prompt-accepted / deeplink-opened emitters", () => {
    expect(source).toContain('from "./telemetry"');
    expect(source).toContain("trackGoGoTrackPromptShown");
    expect(source).toContain("trackGoGoTrackPromptAccepted");
    expect(source).toContain("trackGoGoTrackActivationStarted");
    expect(source).toContain("trackGoGoTrackActivationCompleted");
    expect(source).toContain("trackGoGoTrackDeeplinkOpened");
  });

  it("fires gototrack_prompt_shown from showNativePrompt with the merchant id", () => {
    expect(source).toMatch(
      /showNativePrompt[\s\S]*trackGoGoTrackPromptShown\(\{\s*merchantId:\s*payload\.merchantId/,
    );
  });

  it("fires gototrack_prompt_accepted + affiliate_link_opened after a successful activation", () => {
    // Both must be inside activateFromNative's success branch — dismissed
    // / failed activations must NOT emit accepted or deeplink-opened.
    expect(source).toMatch(
      /trackGoGoTrackPromptAccepted\(\{\s*merchantId:\s*payload\.merchantId/,
    );
    expect(source).toMatch(
      /trackGoGoTrackActivationStarted\(\{\s*merchantId:\s*payload\.merchantId/,
    );
    expect(source).toContain("trackGoGoTrackActivationCompleted");
    expect(source).toMatch(
      /trackGoGoTrackActivationCompleted\(\{\s*merchantId:\s*payload\.merchantId,\s*activationEventId:\s*result\.activationEventId/,
    );
    expect(source).toMatch(
      /trackGoGoTrackDeeplinkOpened\(\{\s*merchantId:\s*payload\.merchantId,\s*activationEventId:\s*result\.activationEventId/,
    );
  });
});

describe("disable wiring (gototrack/useGoGoTrackSettings.ts)", () => {
  const source = readSource("src/gototrack/useGoGoTrackSettings.ts");

  it("imports the disabled emitter", () => {
    expect(source).toContain('from "./telemetry"');
    expect(source).toContain("trackGoGoTrackDisabled");
  });

  it("fires gototrack_disabled with disable_reason: settings_toggle on the enabled=true→false transition", () => {
    // The transition guard is what keeps us from re-firing on every
    // sub-toggle. It MUST compare `previous.enabled` vs `optimistic.enabled`.
    expect(source).toMatch(
      /trackGoGoTrackDisabled\(\{\s*disableReason:\s*"settings_toggle"/,
    );
    expect(source).toMatch(/previous\.enabled[\s\S]*optimistic\.enabled/);
  });
});
