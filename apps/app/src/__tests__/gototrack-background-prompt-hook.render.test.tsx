import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #2556 — useGoGoTrackBackgroundPrompts (mounted on GoGoTrack screens) used to
// sync `merchantPackages: []` while the catalogue was still loading or after a
// failed fetch. Native treats [] as "clear", so that wiped the stored allowlist.

const syncBackgroundPromptMonitorConfig = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@mobile/gototrack/syncBackgroundPromptMonitorConfig", () => ({
  syncBackgroundPromptMonitorConfig,
}));
vi.mock("@mobile/gototrack/promptBridge", () => ({
  ensureGoGoTrackPromptCoordinator: vi.fn(),
}));
vi.mock("@mobile/gototrack/promptLiveActivityBridge", () => ({
  bindDefaultLiveActivityLoader: vi.fn(),
}));
vi.mock("@mobile/gototrack/useGoGoTrackApi", () => ({
  useGoGoTrackApi: () => ({ activate: vi.fn() }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ access_token: "jwt-1", _id: "user-1" }),
}));
vi.mock("@mobile/gototrack/useGoGoTrackSettings", () => ({
  useGoGoTrackSettings: () => ({
    isSettingsReady: true,
    settings: { backgroundPromptsEnabled: true },
  }),
}));

let merchantsLoading = false;
let currentMerchants: { id: string; androidPackages: string[] }[] = [];
vi.mock("@mobile/gototrack/useGoGoTrackMerchants", () => ({
  useGoGoTrackMerchants: () => ({ loading: merchantsLoading, merchant: null, merchants: currentMerchants }),
}));

const detector = { kind: "hook-detector" } as never;

async function renderPromptsHook() {
  const { useGoGoTrackBackgroundPrompts } = await import("@mobile/gototrack/useGoGoTrackBackgroundPrompts");
  return renderHook(() => useGoGoTrackBackgroundPrompts(detector));
}

describe("useGoGoTrackBackgroundPrompts merchant allowlist (#2556)", () => {
  beforeEach(() => {
    syncBackgroundPromptMonitorConfig.mockClear();
    merchantsLoading = false;
    currentMerchants = [];
  });

  it("given the catalogue is still loading > then keeps the stored allowlist", async () => {
    merchantsLoading = true;
    const { unmount } = await renderPromptsHook();

    await waitFor(() => expect(syncBackgroundPromptMonitorConfig).toHaveBeenCalled());
    for (const call of syncBackgroundPromptMonitorConfig.mock.calls as unknown[][]) {
      expect(call[2]).toBeUndefined();
    }
    unmount();
  });

  it("given the fetch came back empty (possibly a swallowed error) > then never sends []", async () => {
    const { unmount } = await renderPromptsHook();

    await waitFor(() => expect(syncBackgroundPromptMonitorConfig).toHaveBeenCalled());
    for (const call of syncBackgroundPromptMonitorConfig.mock.calls as unknown[][]) {
      expect(call[2]).toBeUndefined();
    }
    unmount();
  });

  it("given the catalogue loaded > then pushes its Android packages", async () => {
    currentMerchants = [{ id: "shopee-th", androidPackages: ["com.shopee.th"] }];
    const { unmount } = await renderPromptsHook();

    await waitFor(() =>
      expect(syncBackgroundPromptMonitorConfig).toHaveBeenCalledWith(
        detector,
        true,
        ["com.shopee.th"],
        { accessToken: "jwt-1", accountId: "user-1" },
      ),
    );
    unmount();
  });
});
