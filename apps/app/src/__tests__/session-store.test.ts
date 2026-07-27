import { describe, expect, it, vi } from "vitest";

import {
  clearMobileAppSession,
  createAvailableSessionStore,
  createSecureSessionStore,
  createWebSessionStore,
  mobileSessionStorageKey,
} from "@mobile/auth/session";
import { signOutFirebaseClient } from "@mobile/auth/firebaseClient";
import { clearFirebaseIdTokenCache } from "@mobile/auth/firebaseIdTokenCache";

// prod-readiness F5: logout must also tear down the Firebase client credential
// (which on web survives via browserLocalPersistence and is preferred by the
// API client), so mock those modules and assert the chokepoint invokes them.
vi.mock("@mobile/auth/firebaseClient", () => ({
  signOutFirebaseClient: vi.fn(async () => {}),
}));
vi.mock("@mobile/auth/firebaseIdTokenCache", () => ({
  clearFirebaseIdTokenCache: vi.fn(),
}));
// prod-readiness F5b: logout must also disable the native GoGoTrack background
// monitor. The monitor keeps the JWT in SharedPreferences and would otherwise
// keep polling /gototrack/detect after the session is gone. Mock both modules
// so we can assert the chokepoint pushes `enabled: false` regardless of caller.
const gototrackDetector = { kind: "test-detector" } as const;
const syncBackgroundPromptMonitorConfig = vi.fn(async () => {});
vi.mock("@mobile/gototrack/detectorInstance", () => ({
  gototrackDetector,
}));
vi.mock("@mobile/gototrack/syncBackgroundPromptMonitorConfig", () => ({
  syncBackgroundPromptMonitorConfig,
}));

describe("GoGoCash mobile secure session store", () => {
  it("secure session store > given web-shaped session > then persists it as one secure json value", async () => {
    const secureStore = {
      getItemAsync: vi.fn(),
      setItemAsync: vi.fn(),
      deleteItemAsync: vi.fn(),
    };
    const store = createSecureSessionStore(secureStore);

    await store.setSession({
      _id: "user-1",
      access_token: "token-1",
      email: "tester@gogocash.co",
      provider: "firebase",
      wallet: "100.00",
    });

    expect(secureStore.setItemAsync).toHaveBeenCalledWith(
      mobileSessionStorageKey,
      JSON.stringify({
        _id: "user-1",
        access_token: "token-1",
        email: "tester@gogocash.co",
        provider: "firebase",
        wallet: "100.00",
      })
    );
  });

  it("secure session store > given corrupt secure storage json > then clears and returns null", async () => {
    const secureStore = {
      getItemAsync: vi.fn(async () => "{not-json"),
      setItemAsync: vi.fn(),
      deleteItemAsync: vi.fn(),
    };
    const store = createSecureSessionStore(secureStore);

    await expect(store.getSession()).resolves.toBeNull();
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(mobileSessionStorageKey);
  });

  it("logout session store > given secure and web fallback storage > then clears both stores", async () => {
    const secureStore = {
      getItemAsync: vi.fn(),
      setItemAsync: vi.fn(),
      deleteItemAsync: vi.fn(),
    };
    const localStorageMock = {
      getItem: vi.fn(),
      removeItem: vi.fn(),
      setItem: vi.fn(),
    };

    await clearMobileAppSession({
      secureStore: createSecureSessionStore(secureStore),
      webStore: createWebSessionStore(localStorageMock),
    });

    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(mobileSessionStorageKey);
    expect(localStorageMock.removeItem).toHaveBeenCalledWith(mobileSessionStorageKey);
  });

  it("logout > also signs out the Firebase client and clears the ID-token cache (F5)", async () => {
    vi.mocked(signOutFirebaseClient).mockClear();
    vi.mocked(clearFirebaseIdTokenCache).mockClear();
    const secureStore = {
      getItemAsync: vi.fn(),
      setItemAsync: vi.fn(),
      deleteItemAsync: vi.fn(),
    };

    await clearMobileAppSession({
      secureStore: createSecureSessionStore(secureStore),
      webStore: null,
    });

    // Without this, a logged-out shared browser keeps an auto-refreshing
    // Firebase token the API client prefers over the (now-cleared) session JWT.
    expect(signOutFirebaseClient).toHaveBeenCalledTimes(1);
    expect(clearFirebaseIdTokenCache).toHaveBeenCalledTimes(1);
  });

  it("logout > also disables the native GoGoTrack background monitor (F5b)", async () => {
    // F5b DRY funnel: every caller of clearMobileAppSession — including the
    // profile-menu logout link that doesn't go through useMobileLogout — must
    // leave a logged-out device without a background service still holding the
    // pre-logout JWT and polling /gototrack/detect.
    syncBackgroundPromptMonitorConfig.mockClear();
    const secureStore = {
      getItemAsync: vi.fn(),
      setItemAsync: vi.fn(),
      deleteItemAsync: vi.fn(),
    };

    await clearMobileAppSession({
      secureStore: createSecureSessionStore(secureStore),
      webStore: null,
    });

    expect(syncBackgroundPromptMonitorConfig).toHaveBeenCalledTimes(1);
    expect(syncBackgroundPromptMonitorConfig).toHaveBeenCalledWith(
      gototrackDetector,
      false,
    );
  });

  it("available session store > given an Expo web runtime > then uses localStorage before native SecureStore", async () => {
    const localStorageMock = {
      getItem: vi.fn(),
      removeItem: vi.fn(),
      setItem: vi.fn(),
    };
    vi.stubGlobal("window", {
      localStorage: localStorageMock,
    });

    const store = await createAvailableSessionStore();

    await store?.setSession({
      access_token: "web-session",
      provider: "design_qa",
    });

    expect(localStorageMock.setItem).toHaveBeenCalledWith(
      mobileSessionStorageKey,
      JSON.stringify({
        access_token: "web-session",
        provider: "design_qa",
      })
    );

    vi.unstubAllGlobals();
  });
});
