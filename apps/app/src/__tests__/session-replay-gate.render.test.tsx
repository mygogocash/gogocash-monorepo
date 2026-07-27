import { createElement } from "react";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isSessionInReplaySample } from "@mobile/analytics/sessionReplayPolicy";
import type { GranularConsent } from "@mobile/pdpa/cookieConsentStorage";

// Behavioral coverage for SessionReplayGate (D8): consent + route + sample
// drive start/stop on the posthog-js stub.

let mockPathname = "/shops";
let mockSessionId = "s_gate_sample";
let mockConsent: GranularConsent = {
  essential: true,
  product_analytics: true,
  session_replay: true,
  marketing_analytics: false,
};

function pickSessionId(wantSampled: boolean): string {
  for (let i = 0; i < 500; i += 1) {
    const id = wantSampled ? `s_gate_in_${i}` : `s_gate_out_${i}`;
    if (isSessionInReplaySample(id) === wantSampled) return id;
  }
  throw new Error("could not pick session id for sample membership");
}

vi.mock("expo-router", () => ({
  usePathname: () => mockPathname,
}));

vi.mock("@mobile/pdpa/consentStore", () => ({
  useConsentStore: () => ({
    consent: mockConsent,
    updateConsent: vi.fn(),
  }),
}));

vi.mock("@mobile/analytics/bus", async () => {
  const actual = await vi.importActual<typeof import("@mobile/analytics/bus")>(
    "@mobile/analytics/bus",
  );
  return {
    ...actual,
    getOrCreateSessionId: () => mockSessionId,
  };
});

async function loadGate() {
  vi.resetModules();
  // Re-apply mocks after resetModules so the gate sees the controllable session id.
  const mod = await import("@mobile/analytics/SessionReplayGate.web");
  const stub = await import("posthog-js");
  const posthog = (
    stub as unknown as {
      default: {
        __reset: () => void;
        __getState: () => {
          recording: boolean;
          calls: Array<{ method: string; args: unknown[] }>;
        };
      };
    }
  ).default;
  posthog.__reset();
  return { SessionReplayGate: mod.SessionReplayGate, posthog };
}

describe("SessionReplayGate (render / web)", () => {
  beforeEach(() => {
    mockPathname = "/shops";
    mockSessionId = pickSessionId(true);
    mockConsent = {
      essential: true,
      product_analytics: true,
      session_replay: true,
      marketing_analytics: false,
    };
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("given consent + safe path + sample > then starts session recording", async () => {
    const { SessionReplayGate, posthog } = await loadGate();
    const { unmount } = render(createElement(SessionReplayGate));

    expect(posthog.__getState().calls.map((c) => c.method)).toContain(
      "startSessionRecording",
    );
    expect(posthog.__getState().recording).toBe(true);
    unmount();
  });

  it("given a blocklisted path > then stops recording", async () => {
    mockPathname = "/withdraw";
    const { SessionReplayGate, posthog } = await loadGate();
    const { unmount } = render(createElement(SessionReplayGate));

    const methods = posthog.__getState().calls.map((c) => c.method);
    expect(methods).toContain("stopSessionRecording");
    expect(methods).not.toContain("startSessionRecording");
    expect(posthog.__getState().recording).toBe(false);
    unmount();
  });

  it("given session_replay denied > then stops recording", async () => {
    mockConsent = { ...mockConsent, session_replay: false };
    const { SessionReplayGate, posthog } = await loadGate();
    const { unmount } = render(createElement(SessionReplayGate));

    expect(posthog.__getState().calls.map((c) => c.method)).toContain(
      "stopSessionRecording",
    );
    expect(posthog.__getState().recording).toBe(false);
    unmount();
  });

  it("given an unsampled session > then stops recording", async () => {
    mockSessionId = pickSessionId(false);
    const { SessionReplayGate, posthog } = await loadGate();
    const { unmount } = render(createElement(SessionReplayGate));

    expect(posthog.__getState().calls.map((c) => c.method)).toContain(
      "stopSessionRecording",
    );
    expect(posthog.__getState().recording).toBe(false);
    unmount();
  });

  it("mounts as a null component", async () => {
    const { SessionReplayGate } = await loadGate();
    const { container, unmount } = render(createElement(SessionReplayGate));
    expect(container.textContent).toBe("");
    unmount();
  });
});
