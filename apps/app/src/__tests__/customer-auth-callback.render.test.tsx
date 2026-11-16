import { createElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Wave B (B1) render coverage for CustomerAuthCallbackScreen — the post-sign-in
// token-handoff STATUS screen (signed-in / pending / expired / failed; no form
// inputs). This MOUNTS the screen (react-native -> react-native-web, happy-dom)
// and drives its REAL state machine via the expo-router param stub, asserting the
// haptic feedback the screen now emits per status transition.
//
// Haptics is the meaningful native win on this screen: the success kind on the
// signed-in state, failure on expired/failed. The screen names its moments
// through the real policy table (playHaptic); we mock only the engine under it,
// @mobile/lib/haptics, and assert the kind it plays fires (once, keyed on the
// status), NOT on every render.

const hapticsSuccess = vi.fn(() => Promise.resolve());
const hapticsError = vi.fn(() => Promise.resolve());

vi.mock("@mobile/lib/haptics", () => ({
  haptics: {
    moment: (kind: string) =>
      kind === "success" ? hapticsSuccess() : kind === "failure" ? hapticsError() : Promise.resolve(),
  },
}));

// Drive the screen's state machine deterministically through the param stub.
// expo-router is aliased to a test stub in vitest.render.config.ts; we override
// useLocalSearchParams per test to choose the success vs expired path.
const searchParams: { current: Record<string, string> } = { current: {} };
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<
    typeof import("../test-support/expoRouterStub")
  >("../test-support/expoRouterStub");
  return {
    ...actual,
    useLocalSearchParams: () => searchParams.current,
  };
});

// Keep persistence deterministic: a resolved secure store so the success path
// reaches setState("success") without depending on expo-secure-store under
// happy-dom. The screen imports these from @mobile/auth/session.
vi.mock("@mobile/auth/session", () => ({
  persistMobileSessionIfEmpty: vi.fn(() => Promise.resolve(true)),
  runMobileAuthTransition: (operation: (lease: { id: symbol }) => unknown) =>
    operation({ id: Symbol("test-mobile-auth") }),
}));

// The code exchange reads the pending handoff from secure storage. A fixed
// pending handoff lets the real exchange run against a stubbed fetch.
vi.mock("@mobile/auth/nativeSocialBrowserHandoff", () => ({
  consumePendingMobileAuthHandoff: vi.fn(() => Promise.resolve()),
  requirePendingMobileAuthHandoff: vi.fn(() =>
    Promise.resolve({ callbackPath: "/", verifier: "b".repeat(64) }),
  ),
}));

import { subscribeMaintenanceWrites } from "@mobile/maintenance/maintenanceWrites";
import { CustomerAuthCallbackScreen } from "@mobile/screens/CustomerAuthCallbackScreen";

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_ENABLE_DEV_RAW_AUTH_CALLBACK", "1");
  hapticsSuccess.mockClear();
  hapticsError.mockClear();
  searchParams.current = {};
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("CustomerAuthCallbackScreen (render)", () => {
  it("mounts without throwing on the pending/expired path", () => {
    expect(() =>
      render(createElement(CustomerAuthCallbackScreen)),
    ).not.toThrow();
  });

  it("fires haptics.success exactly once when it reaches the signed-in state", async () => {
    // A clean dev raw token drives code -> session -> persist -> setState("success").
    searchParams.current = { token: "valid-callback-token" };

    render(createElement(CustomerAuthCallbackScreen));

    await waitFor(() => {
      expect(hapticsSuccess).toHaveBeenCalledTimes(1);
    });
    expect(hapticsError).not.toHaveBeenCalled();
  });

  it("fires haptics.error on the expired state (no code, no token)", async () => {
    searchParams.current = {};

    render(createElement(CustomerAuthCallbackScreen));

    await waitFor(() => {
      expect(hapticsError).toHaveBeenCalledTimes(1);
    });
    expect(hapticsSuccess).not.toHaveBeenCalled();
    // Sanity: the expired-state copy renders.
    expect(screen.getByText("Sign-in link expired")).toBeTruthy();
  });

  // #6406 Part 2 review: this exchange is a direct fetch to our API, so it
  // raises the maintenance signal itself and still ends on the same screen.
  describe("code exchange during the write freeze", () => {
    const code = "a".repeat(64);
    const state = "c".repeat(32);

    async function runExchange(response: Response) {
      const events: unknown[] = [];
      const off = subscribeMaintenanceWrites((event) => events.push(event));
      vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(response)));
      searchParams.current = { code, state };
      try {
        render(createElement(CustomerAuthCallbackScreen));
        await waitFor(() => {
          expect(screen.getByText("Sign-in failed")).toBeTruthy();
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      } finally {
        off();
        vi.unstubAllGlobals();
      }
      return events;
    }

    it("signals paused on the maintenance 503 and still shows the failed state", async () => {
      const events = await runExchange(
        new Response(
          JSON.stringify({ statusCode: 503, code: "MAINTENANCE_WRITES_PAUSED" }),
          { headers: { "Retry-After": "30" }, status: 503 },
        ),
      );
      expect(events).toEqual([{ kind: "paused", retryAfterSeconds: 30 }]);
      expect(hapticsError).toHaveBeenCalledTimes(1);
      expect(hapticsSuccess).not.toHaveBeenCalled();
    });

    it("does not signal on another 503 and shows the same failed state", async () => {
      const events = await runExchange(
        new Response(JSON.stringify({ message: "down" }), { status: 503 }),
      );
      expect(events).toEqual([]);
      expect(hapticsError).toHaveBeenCalledTimes(1);
    });
  });
});
