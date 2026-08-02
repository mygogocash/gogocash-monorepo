import { createElement } from "react";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_REPLAY_SAMPLE_RATE } from "@mobile/analytics/sessionReplayPolicy";
import type { GranularConsent } from "@mobile/pdpa/cookieConsentStorage";

// Behavioral coverage for SessionReplayGate (D8): consent + route + sample
// drive start/stop on the posthog-js stub. Sample rate is paused at 0 until
// Phase 4 — recording must never start while paused.

let mockPathname = "/shops";
let mockSessionId = "s_gate_sample";
let mockConsent: GranularConsent = {
  essential: true,
  product_analytics: true,
  session_replay: true,
  marketing_analytics: false,
};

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
    mockSessionId = "s_gate_paused";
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

  it("given Phase 0 pause > then sample rate is zero", () => {
    expect(SESSION_REPLAY_SAMPLE_RATE).toBe(0);
  });

  it("given consent + safe path while paused > then does not start recording", async () => {
    const { SessionReplayGate, posthog } = await loadGate();
    const { unmount } = render(createElement(SessionReplayGate));

    const methods = posthog.__getState().calls.map((c) => c.method);
    expect(methods).not.toContain("startSessionRecording");
    expect(methods).toContain("stopSessionRecording");
    expect(posthog.__getState().recording).toBe(false);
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

  it("given session_replay denied (product_analytics granted) > then stops recording", async () => {
    mockConsent = { ...mockConsent, session_replay: false };
    const { SessionReplayGate, posthog } = await loadGate();
    const { unmount } = render(createElement(SessionReplayGate));

    expect(posthog.__getState().calls.map((c) => c.method)).toContain(
      "stopSessionRecording",
    );
    expect(posthog.__getState().recording).toBe(false);
    unmount();
  });

  it("given product_analytics denied (session_replay granted) > then stops recording (PH-4.1 dual consent)", async () => {
    mockConsent = { ...mockConsent, product_analytics: false };
    const { SessionReplayGate, posthog } = await loadGate();
    const { unmount } = render(createElement(SessionReplayGate));

    expect(posthog.__getState().calls.map((c) => c.method)).toContain(
      "stopSessionRecording",
    );
    expect(posthog.__getState().calls.map((c) => c.method)).not.toContain(
      "startSessionRecording",
    );
    expect(posthog.__getState().recording).toBe(false);
    unmount();
  });

  it("given a denied route group (e.g. withdrawal/wallet) > then stops recording (PH-4.1 deny-by-default)", async () => {
    mockPathname = "/withdraw";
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
