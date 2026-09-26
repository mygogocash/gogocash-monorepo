import { describe, expect, it, vi, beforeEach } from "vitest";

const { getMobileEnv, getSharedSessionStore, sessionState } = vi.hoisted(() => ({
  getMobileEnv: vi.fn(() => ({ apiUrl: "https://api.example.test" })),
  getSharedSessionStore: vi.fn(async () => ({
    getSession: vi.fn(async () =>
      sessionState.accessToken
        ? {
            access_token: sessionState.accessToken,
            _id: sessionState.accountId,
          }
        : null,
    ),
  })),
  sessionState: {
    accessToken: "jwt-abc" as string | null,
    accountId: "account-a" as string | null,
  },
}));

vi.mock("@mobile/config/env", () => ({ getMobileEnv }));
vi.mock("@mobile/auth/sharedSessionStore", () => ({ getSharedSessionStore }));

import {
  resolveBackgroundPromptMonitorConfig,
  syncBackgroundPromptMonitorConfig,
} from "@mobile/gototrack/syncBackgroundPromptMonitorConfig";
import type { GoGoTrackDetector } from "@mobile/gototrack/detector";

describe("syncBackgroundPromptMonitorConfig", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionState.accessToken = "jwt-abc";
    sessionState.accountId = "account-a";
  });

  it("resolveBackgroundPromptMonitorConfig > includes auth token from session", async () => {
    await expect(resolveBackgroundPromptMonitorConfig(true)).resolves.toEqual({
      enabled: true,
      authToken: "jwt-abc",
      apiBaseUrl: "https://api.example.test",
    });
  });

  // #2556 — native syncBackgroundPromptConfig keeps the stored allowlist when the
  // key is absent and clears it when the key is an empty list (#973). A sync
  // that has no allowlist must omit the key, or every cold start wipes the list
  // and background prompts stay silent until a GoGoTrack screen re-syncs it.
  it("resolveBackgroundPromptMonitorConfig > given no allowlist > then omits merchantPackages so native keeps the stored list", async () => {
    const config = await resolveBackgroundPromptMonitorConfig(true, {});

    expect(config).not.toHaveProperty("merchantPackages");
  });

  it("syncBackgroundPromptMonitorConfig > given no allowlist > then the native write leaves the stored list alone", async () => {
    const syncBackgroundPromptConfig = vi.fn(async (_config: Record<string, unknown>) => undefined);
    const detector = { syncBackgroundPromptConfig } as unknown as GoGoTrackDetector;

    await syncBackgroundPromptMonitorConfig(detector, true);

    expect(syncBackgroundPromptConfig).toHaveBeenCalledTimes(1);
    expect(syncBackgroundPromptConfig.mock.calls[0][0]).not.toHaveProperty("merchantPackages");
  });

  it("syncBackgroundPromptMonitorConfig > given an explicit empty allowlist > then clears the stored list", async () => {
    const syncBackgroundPromptConfig = vi.fn(async () => undefined);
    const detector = { syncBackgroundPromptConfig } as unknown as GoGoTrackDetector;

    await syncBackgroundPromptMonitorConfig(detector, false, []);

    // A disabled write also clears the stored session token.
    expect(syncBackgroundPromptConfig).toHaveBeenCalledWith({
      enabled: false,
      authToken: null,
      apiBaseUrl: "https://api.example.test",
      merchantPackages: [],
    });
  });

  it("resolveBackgroundPromptMonitorConfig > given the monitor is disabled > then no auth token is handed to native storage", async () => {
    await expect(resolveBackgroundPromptMonitorConfig(false)).resolves.toEqual({
      enabled: false,
      authToken: null,
      apiBaseUrl: "https://api.example.test",
    });
  });

  it("syncBackgroundPromptMonitorConfig > given the member turns prompts off while signed in > then the native write clears the token", async () => {
    const syncBackgroundPromptConfig = vi.fn(async () => undefined);
    const detector = { syncBackgroundPromptConfig } as unknown as GoGoTrackDetector;

    await syncBackgroundPromptMonitorConfig(detector, false, ["com.shopee.th"]);

    expect(syncBackgroundPromptConfig).toHaveBeenCalledWith({
      enabled: false,
      authToken: null,
      apiBaseUrl: "https://api.example.test",
      merchantPackages: ["com.shopee.th"],
    });
  });

  it("resolveBackgroundPromptMonitorConfig > forwards the merchant package allowlist", async () => {
    await expect(
      resolveBackgroundPromptMonitorConfig(true, {
        merchantPackages: ["com.shopee.th", "com.lazada.android"],
      }),
    ).resolves.toEqual({
      enabled: true,
      authToken: "jwt-abc",
      apiBaseUrl: "https://api.example.test",
      merchantPackages: ["com.shopee.th", "com.lazada.android"],
    });
  });

  it("syncBackgroundPromptMonitorConfig > calls detector sync with resolved config", async () => {
    const syncBackgroundPromptConfig = vi.fn(async () => undefined);
    const detector = { syncBackgroundPromptConfig } as unknown as GoGoTrackDetector;

    await syncBackgroundPromptMonitorConfig(detector, true, ["com.shopee.th"]);

    expect(syncBackgroundPromptConfig).toHaveBeenCalledWith({
      enabled: true,
      authToken: "jwt-abc",
      apiBaseUrl: "https://api.example.test",
      merchantPackages: ["com.shopee.th"],
    });
  });

  it("expected identity > rejects an A config before native write when B owns the store", async () => {
    sessionState.accessToken = "jwt-b";
    sessionState.accountId = "account-b";
    const syncBackgroundPromptConfig = vi.fn(async () => undefined);
    const detector = { syncBackgroundPromptConfig } as unknown as GoGoTrackDetector;

    await expect(
      syncBackgroundPromptMonitorConfig(detector, true, [], {
        accessToken: "jwt-a",
        accountId: "account-a",
      }),
    ).rejects.toMatchObject({ code: "SESSION_CHANGED" });

    expect(syncBackgroundPromptConfig).not.toHaveBeenCalled();
  });

  it("expected identity > allows same-account token rotation and installs the current token", async () => {
    sessionState.accessToken = "jwt-a-refreshed";
    sessionState.accountId = "account-a";
    const syncBackgroundPromptConfig = vi.fn(async () => undefined);
    const detector = { syncBackgroundPromptConfig } as unknown as GoGoTrackDetector;

    await syncBackgroundPromptMonitorConfig(detector, true, [], {
      accessToken: "jwt-a-original",
      accountId: "account-a",
    });

    expect(syncBackgroundPromptConfig).toHaveBeenCalledWith({
      enabled: true,
      authToken: "jwt-a-refreshed",
      apiBaseUrl: "https://api.example.test",
      merchantPackages: [],
    });
  });

  it("expected identity > account changes during native write > fails closed with B disabled", async () => {
    sessionState.accessToken = "jwt-a";
    sessionState.accountId = "account-a";
    let releaseNativeWrite: (() => void) | undefined;
    const syncBackgroundPromptConfig = vi.fn(async () => {
      if (syncBackgroundPromptConfig.mock.calls.length === 1) {
        await new Promise<void>((resolve) => {
          releaseNativeWrite = resolve;
        });
      }
    });
    const detector = { syncBackgroundPromptConfig } as unknown as GoGoTrackDetector;

    const operation = syncBackgroundPromptMonitorConfig(detector, true, [], {
      accessToken: "jwt-a",
      accountId: "account-a",
    });
    await vi.waitFor(() =>
      expect(syncBackgroundPromptConfig).toHaveBeenCalledTimes(1),
    );
    sessionState.accessToken = "jwt-b";
    sessionState.accountId = "account-b";
    releaseNativeWrite?.();

    await expect(operation).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    expect(syncBackgroundPromptConfig).toHaveBeenCalledTimes(2);
    // enabled=false stops the monitor; the global merchant allowlist is kept
    // so B's own enable does not start with an empty list (#2556).
    expect(syncBackgroundPromptConfig).toHaveBeenLastCalledWith({
      enabled: false,
      authToken: null,
      apiBaseUrl: "https://api.example.test",
    });
  });

  it("owned preference side effect > account changes during storage write > fails closed in the same serialized boundary", async () => {
    sessionState.accessToken = "jwt-a";
    sessionState.accountId = "account-a";
    const syncBackgroundPromptConfig = vi.fn(async () => undefined);
    const detector = { syncBackgroundPromptConfig } as unknown as GoGoTrackDetector;
    let releasePreferenceWrite: (() => void) | undefined;
    const persistPreference = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releasePreferenceWrite = resolve;
        }),
    );

    const operation = syncBackgroundPromptMonitorConfig(
      detector,
      true,
      [],
      { accessToken: "jwt-a", accountId: "account-a" },
      persistPreference,
    );
    await vi.waitFor(() => expect(persistPreference).toHaveBeenCalledOnce());
    sessionState.accessToken = "jwt-b";
    sessionState.accountId = "account-b";
    releasePreferenceWrite?.();

    await expect(operation).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    expect(syncBackgroundPromptConfig).toHaveBeenCalledTimes(2);
    // enabled=false stops the monitor; the global merchant allowlist is kept
    // so B's own enable does not start with an empty list (#2556).
    expect(syncBackgroundPromptConfig).toHaveBeenLastCalledWith({
      enabled: false,
      authToken: null,
      apiBaseUrl: "https://api.example.test",
    });
  });

  it("syncBackgroundPromptMonitorConfig > given logout supersedes an unresolved enable > then skips the stale enable and applies disable last", async () => {
    let releaseFirstSessionRead: (() => void) | undefined;
    let sessionReads = 0;
    getSharedSessionStore.mockImplementation(async () => ({
      getSession: vi.fn(async () => {
        sessionReads += 1;
        if (sessionReads === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstSessionRead = resolve;
          });
          return {
            access_token: "jwt-before-logout",
            _id: "account-before-logout",
          };
        }
        return null;
      }),
    }));
    const syncBackgroundPromptConfig = vi.fn(async () => undefined);
    const detector = { syncBackgroundPromptConfig } as unknown as GoGoTrackDetector;

    const enable = syncBackgroundPromptMonitorConfig(detector, true);
    await vi.waitFor(() => expect(sessionReads).toBe(1));
    // Mirrors clearMobileAppSession, which clears the allowlist explicitly.
    const disable = syncBackgroundPromptMonitorConfig(detector, false, []);
    releaseFirstSessionRead?.();
    await Promise.all([enable, disable]);

    expect(syncBackgroundPromptConfig).toHaveBeenCalledTimes(1);
    expect(syncBackgroundPromptConfig).toHaveBeenLastCalledWith({
      enabled: false,
      authToken: null,
      apiBaseUrl: "https://api.example.test",
      merchantPackages: [],
    });
  });
});
