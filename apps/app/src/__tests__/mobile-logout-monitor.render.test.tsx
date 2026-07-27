import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const clearMobileAppSession = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("expo-router", () => ({
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ clear: vi.fn() }),
}));
vi.mock("@mobile/auth/session", () => ({
  clearMobileAppSession,
}));
vi.mock("@mobile/lib/haptics", () => ({
  haptics: { success: vi.fn(async () => {}) },
}));
vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

import { useMobileLogout } from "@mobile/auth/useMobileLogout";

describe("useMobileLogout (render)", () => {
  it("logout > delegates the native GoGoTrack monitor teardown to clearMobileAppSession (F5b DRY funnel)", async () => {
    // F5b — the monitor teardown lives inside clearMobileAppSession so the
    // profile-menu logout link (which calls clearMobileAppSession directly,
    // never through this hook) is also protected. This hook only needs to
    // call the funnel; it must NOT duplicate the teardown itself.
    const { result } = renderHook(() => useMobileLogout());

    await act(async () => {
      await result.current.logout();
    });

    expect(clearMobileAppSession).toHaveBeenCalledTimes(1);
  });
});
