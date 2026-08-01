import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// F5 — root-level background-prompt re-sync bridge. Precedent: AnalyticsIdentityBridge.
// The gap this closes: the pre-F5 sync path only runs when a GoGoTrack screen is
// mounted (via useGoGoTrackBackgroundPrompts). After the user logs in with opt-in
// already on but never opens the GoGoTrack tab, the native monitor's stored JWT is
// stale — the bridge mounts once inside AppProviders so login (JWT change) always
// re-syncs, even with no GoGoTrack screen on the stack.

const syncBackgroundPromptMonitorConfig = vi.hoisted(() => vi.fn(async () => {}));
const gototrackDetector = { kind: "root-bridge-detector" } as const;

let isGoGoTrackEnabledValue = true;
vi.mock("@mobile/config/featureFlags", () => ({
  isGoGoTrackEnabled: () => isGoGoTrackEnabledValue,
}));

vi.mock("@mobile/gototrack/detectorInstance", () => ({
  gototrackDetector,
}));

vi.mock("@mobile/gototrack/syncBackgroundPromptMonitorConfig", () => ({
  syncBackgroundPromptMonitorConfig,
}));

// Deterministic session snapshot so the bridge can observe login/logout transitions.
type SessionSnapshot = { access_token: string; _id: string } | null;
let currentSession: SessionSnapshot = null;
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => currentSession,
}));

// The settings hook is the source of the opt-in boolean the bridge gates on.
// Return a controllable shape so we can flip readiness + opt-in per test.
let currentSettings = {
  enabled: false,
  usageStatsEnabled: false,
  notificationListenerEnabled: false,
  screenshotRecoveryEnabled: true,
  backgroundPromptsEnabled: false,
};
let settingsReady = true;
vi.mock("@mobile/gototrack/useGoGoTrackSettings", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/gototrack/useGoGoTrackSettings")
  >("@mobile/gototrack/useGoGoTrackSettings");
  return {
    ...actual,
    useGoGoTrackSettings: () => ({
      isSettingsReady: settingsReady,
      settings: currentSettings,
      setField: vi.fn(),
      setFields: vi.fn(),
    }),
  };
});

async function loadBridge() {
  const mod = await import(
    "@mobile/gototrack/GoGoTrackBackgroundPromptBridge"
  );
  return mod.GoGoTrackBackgroundPromptBridge;
}

function renderBridge() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return async () => {
    const Bridge = await loadBridge();
    return render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(Bridge),
      ),
    );
  };
}

describe("GoGoTrackBackgroundPromptBridge (render)", () => {
  beforeEach(() => {
    syncBackgroundPromptMonitorConfig.mockClear();
    isGoGoTrackEnabledValue = true;
    settingsReady = true;
    currentSession = null;
    currentSettings = {
      enabled: false,
      usageStatsEnabled: false,
      notificationListenerEnabled: false,
      screenshotRecoveryEnabled: true,
      backgroundPromptsEnabled: false,
    };
  });

  afterEach(() => {
    syncBackgroundPromptMonitorConfig.mockClear();
  });

  it("mounts null and never invokes sync when GoGoTrack feature flag is off", async () => {
    isGoGoTrackEnabledValue = false;
    currentSession = { access_token: "jwt-1", _id: "user-1" };
    currentSettings.backgroundPromptsEnabled = true;

    const boot = renderBridge();
    const { container, unmount } = await boot();

    expect(container.textContent).toBe("");
    expect(syncBackgroundPromptMonitorConfig).not.toHaveBeenCalled();
    unmount();
  });

  it("installs a fail-closed config when the customer has not opted in to background prompts", async () => {
    currentSession = { access_token: "jwt-1", _id: "user-1" };
    currentSettings.backgroundPromptsEnabled = false;

    const boot = renderBridge();
    const { unmount } = await boot();

    await waitFor(() =>
      expect(syncBackgroundPromptMonitorConfig).toHaveBeenCalledWith(
        gototrackDetector,
        false,
        [],
        { accessToken: "jwt-1", accountId: "user-1" },
      ),
    );
    unmount();
  });

  it("never re-enables the monitor when session JWT is null (logout race)", async () => {
    // clearMobileAppSession pushes enabled=false; without this guard the bridge
    // would race and sync(enabled=true, authToken=null) when opt-in is still on.
    currentSession = null;
    currentSettings.backgroundPromptsEnabled = true;

    const boot = renderBridge();
    const { unmount } = await boot();

    expect(syncBackgroundPromptMonitorConfig).not.toHaveBeenCalled();
    unmount();
  });

  it("re-syncs the native monitor with enabled=true on mount when opt-in is on and a session exists (no GoGoTrack screen mounted)", async () => {
    currentSession = { access_token: "jwt-1", _id: "user-1" };
    currentSettings.backgroundPromptsEnabled = true;

    const boot = renderBridge();
    const { unmount } = await boot();

    await waitFor(() =>
      expect(syncBackgroundPromptMonitorConfig).toHaveBeenCalledWith(
        gototrackDetector,
        true,
        [],
        { accessToken: "jwt-1", accountId: "user-1" },
      ),
    );
    unmount();
  });

  it("keeps the monitor disabled while the account's settings query is loading", async () => {
    settingsReady = false;
    currentSession = { access_token: "jwt-1", _id: "user-1" };
    currentSettings.backgroundPromptsEnabled = true;

    const boot = renderBridge();
    const { unmount } = await boot();

    await waitFor(() =>
      expect(syncBackgroundPromptMonitorConfig).toHaveBeenCalledWith(
        gototrackDetector,
        false,
        [],
        { accessToken: "jwt-1", accountId: "user-1" },
      ),
    );
    unmount();
  });

  it("account replacement > disables B first so an in-flight A opt-in cannot remain installed", async () => {
    currentSession = { access_token: "jwt-a", _id: "account-a" };
    currentSettings.backgroundPromptsEnabled = true;

    const boot = renderBridge();
    const { rerender, unmount } = await boot();
    await waitFor(() =>
      expect(syncBackgroundPromptMonitorConfig).toHaveBeenLastCalledWith(
        gototrackDetector,
        true,
        [],
        { accessToken: "jwt-a", accountId: "account-a" },
      ),
    );

    currentSession = { access_token: "jwt-b", _id: "account-b" };
    settingsReady = false;
    rerender(createElement((await loadBridge())));

    await waitFor(() =>
      expect(syncBackgroundPromptMonitorConfig).toHaveBeenLastCalledWith(
        gototrackDetector,
        false,
        [],
        { accessToken: "jwt-b", accountId: "account-b" },
      ),
    );
    unmount();
  });
});
