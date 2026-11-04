import { describe, expect, it, vi } from "vitest";

import {
  clearMobileAppSession,
  createAvailableSessionStore,
  createSecureSessionStore,
  createWebSessionStore,
  mobileSessionMatchesIdentity,
  mobileSessionStorageKey,
  resolveMobileSessionIdentity,
  subscribeMobileSessionChange,
} from "@mobile/auth/session";
import { signOutFirebaseClient } from "@mobile/auth/firebaseClient";
import { clearFirebaseIdTokenCache } from "@mobile/auth/firebaseIdTokenCache";
import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";

// prod-readiness F5: logout must also tear down the Firebase client credential
// (which on web survives via browserLocalPersistence), so mock those modules
// and assert the chokepoint invokes them.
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
  it("session identity > permits same-account token rotation but rejects another or tokenless account", () => {
    const identity = resolveMobileSessionIdentity({
      _id: " user-a ",
      access_token: " old-user-a-token ",
    });

    expect(identity).toEqual({
      accessToken: "old-user-a-token",
      accountId: "user-a",
    });
    expect(
      identity &&
        mobileSessionMatchesIdentity(
          { _id: "user-a", access_token: "refreshed-user-a-token" },
          identity,
        ),
    ).toBe(true);
    expect(
      identity &&
        mobileSessionMatchesIdentity(
          { _id: "user-b", access_token: "backend-user-b" },
          identity,
        ),
    ).toBe(false);
    expect(
      identity && mobileSessionMatchesIdentity({ _id: "user-a" }, identity),
    ).toBe(false);
  });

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
      }),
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
    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(
      mobileSessionStorageKey,
    );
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

    expect(secureStore.deleteItemAsync).toHaveBeenCalledWith(
      mobileSessionStorageKey,
    );
    expect(localStorageMock.removeItem).toHaveBeenCalledWith(
      mobileSessionStorageKey,
    );
  });

  it("logout > given concurrent callers > then runs one process-wide native teardown", async () => {
    vi.mocked(signOutFirebaseClient).mockClear();
    syncBackgroundPromptMonitorConfig.mockClear();
    let releaseDelete: (() => void) | undefined;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const secureStore = {
      getItemAsync: vi.fn(),
      setItemAsync: vi.fn(),
      deleteItemAsync: vi.fn(async () => deleteGate),
    };
    const options = {
      secureStore: createSecureSessionStore(secureStore),
      webStore: null,
    };

    const first = clearMobileAppSession(options);
    const second = clearMobileAppSession(options);
    await vi.waitFor(() =>
      expect(secureStore.deleteItemAsync).toHaveBeenCalledTimes(1),
    );
    releaseDelete?.();

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(signOutFirebaseClient).toHaveBeenCalledTimes(1);
    expect(syncBackgroundPromptMonitorConfig).toHaveBeenCalledTimes(1);
    // Logout is the one sync that must clear the native merchant allowlist.
    expect(syncBackgroundPromptMonitorConfig).toHaveBeenCalledWith(expect.anything(), false, []);
  });

  it("automatic teardown > given a stale A token after B signs in > then preserves B and skips process-wide providers", async () => {
    vi.mocked(signOutFirebaseClient).mockClear();
    syncBackgroundPromptMonitorConfig.mockClear();
    let storedValue = JSON.stringify({
      access_token: "backend-user-b",
      refresh_token: "refresh-user-b",
    });
    const secureStore = {
      getItemAsync: vi.fn(async () => storedValue),
      setItemAsync: vi.fn(async (_key: string, value: string) => {
        storedValue = value;
      }),
      deleteItemAsync: vi.fn(async () => {
        storedValue = "";
      }),
    };

    await expect(
      clearMobileAppSession({
        expectedAccessToken: "backend-user-a",
        secureStore: createSecureSessionStore(secureStore),
        webStore: null,
      }),
    ).resolves.toBe(false);

    expect(JSON.parse(storedValue)).toMatchObject({
      access_token: "backend-user-b",
      refresh_token: "refresh-user-b",
    });
    expect(secureStore.deleteItemAsync).not.toHaveBeenCalled();
    expect(signOutFirebaseClient).not.toHaveBeenCalled();
    expect(syncBackgroundPromptMonitorConfig).not.toHaveBeenCalled();
  });

  it("provider reservation > given B login starts from A's clear notification > then B waits until A cleanup finishes", async () => {
    let storedValue = JSON.stringify({ access_token: "backend-user-a" });
    let releaseProviderCleanup: (() => void) | undefined;
    const providerCleanupGate = new Promise<void>((resolve) => {
      releaseProviderCleanup = resolve;
    });
    vi.mocked(signOutFirebaseClient).mockClear();
    vi.mocked(signOutFirebaseClient).mockImplementationOnce(
      async () => providerCleanupGate,
    );
    const secureStore = {
      getItemAsync: vi.fn(async () => storedValue),
      setItemAsync: vi.fn(async (_key: string, value: string) => {
        storedValue = value;
      }),
      deleteItemAsync: vi.fn(async () => {
        storedValue = "";
      }),
    };
    const store = createSecureSessionStore(secureStore);

    let userBProviderStarted = false;
    let userBLogin: Promise<void> | null = null;
    const unsubscribe = subscribeMobileSessionChange(() => {
      userBLogin = runAuthProviderLifecycle(async () => {
        userBProviderStarted = true;
      });
    });

    const teardown = clearMobileAppSession({
      expectedAccessToken: "backend-user-a",
      secureStore: store,
      webStore: null,
    });
    await vi.waitFor(() =>
      expect(signOutFirebaseClient).toHaveBeenCalledOnce(),
    );
    expect(storedValue).toBe("");
    expect(userBLogin).not.toBeNull();
    expect(userBProviderStarted).toBe(false);

    releaseProviderCleanup?.();
    await expect(teardown).resolves.toBe(true);
    await expect(userBLogin).resolves.toBeUndefined();
    unsubscribe();
    expect(userBProviderStarted).toBe(true);
    expect(signOutFirebaseClient).toHaveBeenCalledTimes(1);
  });

  it("session change > given a same-account field update or token rotation > then listeners are told the account did not change", async () => {
    // Profile sync (wallet, avatar) and token refresh write through
    // updateSessionIfAccessTokenMatches. They keep the account, so the query
    // cache bridge must not throw away that account's freshly loaded data.
    let webValue = JSON.stringify({
      _id: "member-a",
      access_token: "backend-user-a",
    });
    const webStore = createWebSessionStore({
      getItem: vi.fn(() => webValue),
      removeItem: vi.fn(() => {
        webValue = "";
      }),
      setItem: vi.fn((_key: string, value: string) => {
        webValue = value;
      }),
    });
    const secureValues = new Map<string, string>([
      [
        mobileSessionStorageKey,
        JSON.stringify({ _id: "member-a", access_token: "backend-user-a" }),
      ],
    ]);
    const secureStore = createSecureSessionStore({
      deleteItemAsync: vi.fn(async (key: string) => {
        secureValues.delete(key);
      }),
      getItemAsync: vi.fn(async (key: string) => secureValues.get(key) ?? null),
      setItemAsync: vi.fn(async (key: string, value: string) => {
        secureValues.set(key, value);
      }),
    });

    for (const store of [webStore, secureStore]) {
      const changes: unknown[] = [];
      const unsubscribe = subscribeMobileSessionChange((change) => {
        changes.push(change);
      });

      await store?.updateSessionIfAccessTokenMatches?.("backend-user-a", {
        wallet: "0",
      });
      await store?.updateSessionIfAccessTokenMatches?.("backend-user-a", {
        access_token: "rotated-user-a",
      });
      await store?.updateSessionIfAccessTokenMatches?.("rotated-user-a", {
        _id: "member-b",
      });
      await store?.setSession({ _id: "member-a", access_token: "backend-user-a" });
      unsubscribe();

      expect(changes).toEqual([
        { sameAccount: true },
        { sameAccount: true },
        { sameAccount: false },
        undefined,
      ]);
    }
  });

  it("session store compare-and-swap > only the current access token can rotate or clear", async () => {
    let storedValue = JSON.stringify({
      access_token: "backend-user-a",
      refresh_token: "refresh-user-a",
    });
    const localStorageMock = {
      getItem: vi.fn(() => storedValue),
      removeItem: vi.fn(() => {
        storedValue = "";
      }),
      setItem: vi.fn((_key: string, value: string) => {
        storedValue = value;
      }),
    };
    const store = createWebSessionStore(localStorageMock);

    await expect(
      store?.updateSessionIfAccessTokenMatches?.("backend-user-a", {
        access_token: "refreshed-user-a",
        refresh_token: "fresh-refresh-user-a",
      }),
    ).resolves.toBe(true);
    await store?.setSession({
      access_token: "backend-user-b",
      refresh_token: "refresh-user-b",
    });
    await expect(
      store?.updateSessionIfAccessTokenMatches?.("backend-user-a", {
        access_token: "late-user-a",
      }),
    ).resolves.toBe(false);
    await expect(
      store?.clearSessionIfAccessTokenMatches?.("backend-user-a"),
    ).resolves.toBe(false);

    expect(JSON.parse(storedValue)).toMatchObject({
      access_token: "backend-user-b",
      refresh_token: "refresh-user-b",
    });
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

    // Without this, a logged-out shared browser keeps the previous Firebase
    // identity and can silently re-authenticate it on the next provider login.
    expect(signOutFirebaseClient).toHaveBeenCalledTimes(1);
    expect(clearFirebaseIdTokenCache).toHaveBeenCalledTimes(1);
  });

  it("logout > given SecureStore clear throws > then finishes provider teardown but does not report success", async () => {
    vi.mocked(signOutFirebaseClient).mockClear();
    const secureStore = {
      getItemAsync: vi.fn(),
      setItemAsync: vi.fn(),
      deleteItemAsync: vi.fn(async () => {
        throw new Error("Keychain unavailable");
      }),
    };

    await expect(
      clearMobileAppSession({
        secureStore: createSecureSessionStore(secureStore),
        webStore: null,
      }),
    ).rejects.toThrow("Could not clear the saved session");

    expect(secureStore.deleteItemAsync).toHaveBeenCalledTimes(2);
    expect(signOutFirebaseClient).toHaveBeenCalledTimes(1);
  });

  it("logout > given provider sign-out keeps failing > then clears the token cache but rejects incomplete teardown", async () => {
    const providerFailure = new Error("RNFB sign-out unavailable");
    vi.mocked(signOutFirebaseClient).mockClear();
    vi.mocked(signOutFirebaseClient)
      .mockRejectedValueOnce(providerFailure)
      .mockRejectedValueOnce(providerFailure);
    vi.mocked(clearFirebaseIdTokenCache).mockClear();
    const secureStore = {
      getItemAsync: vi.fn(),
      setItemAsync: vi.fn(),
      deleteItemAsync: vi.fn(),
    };

    await expect(
      clearMobileAppSession({
        secureStore: createSecureSessionStore(secureStore),
        webStore: null,
      }),
    ).rejects.toMatchObject({
      errors: [providerFailure],
      sessionCleared: true,
    });

    expect(secureStore.deleteItemAsync).toHaveBeenCalledTimes(1);
    expect(signOutFirebaseClient).toHaveBeenCalledTimes(2);
    expect(clearFirebaseIdTokenCache).toHaveBeenCalledTimes(1);
  });

  it("logout > given a transient SecureStore clear failure > then retries once and reports success", async () => {
    const secureStore = {
      getItemAsync: vi.fn(),
      setItemAsync: vi.fn(),
      deleteItemAsync: vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error("Keychain temporarily unavailable"))
        .mockResolvedValueOnce(undefined),
    };

    await expect(
      clearMobileAppSession({
        secureStore: createSecureSessionStore(secureStore),
        webStore: null,
      }),
    ).resolves.toBe(true);

    expect(secureStore.deleteItemAsync).toHaveBeenCalledTimes(2);
  });

  it("logout > given native SecureStore cannot be acquired > then tears down providers but rejects", async () => {
    vi.mocked(signOutFirebaseClient).mockClear();
    const unavailable = new Error("SecureStore unavailable");

    await expect(
      clearMobileAppSession({
        createSecureStore: async () => {
          throw unavailable;
        },
        webStore: null,
      }),
    ).rejects.toMatchObject({
      message: "Could not clear the saved session. Please try again.",
      errors: [unavailable],
      sessionCleared: false,
    });

    expect(signOutFirebaseClient).toHaveBeenCalledTimes(1);
  });

  it("automatic teardown > given SecureStore ownership cannot be checked > then fails closed before provider cleanup", async () => {
    vi.mocked(signOutFirebaseClient).mockClear();
    const unavailable = new Error("SecureStore unavailable");

    await expect(
      clearMobileAppSession({
        createSecureStore: async () => {
          throw unavailable;
        },
        expectedAccessToken: "backend-user-a",
        webStore: null,
      }),
    ).rejects.toMatchObject({
      errors: [unavailable],
      sessionCleared: false,
    });

    expect(signOutFirebaseClient).not.toHaveBeenCalled();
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
      [],
    );
  });

  it("web session store > setSessionIfEmpty preserves an authenticated session atomically", async () => {
    const current = {
      access_token: "newer-provider-session",
      provider: "firebase",
    };
    const localStorageMock = {
      getItem: vi.fn(() => JSON.stringify(current)),
      removeItem: vi.fn(),
      setItem: vi.fn(),
    };
    const store = createWebSessionStore(localStorageMock);

    await expect(
      store?.setSessionIfEmpty?.({
        access_token: "late-minipay-session",
        provider: "minipay",
      }),
    ).resolves.toBe(false);
    expect(localStorageMock.setItem).not.toHaveBeenCalled();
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
      }),
    );

    vi.unstubAllGlobals();
  });
});
