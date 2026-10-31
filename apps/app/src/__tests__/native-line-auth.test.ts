import { beforeEach, describe, expect, it, vi } from "vitest";

import { NATIVE_LINE_CLEANUP_PENDING_KEY } from "@mobile/auth/nativeLineSessionMarker";

const platformState = { OS: "android" as "android" | "ios" | "web" };
/** Native modules this fake binary links (the iOS probe asks TurboModuleRegistry). */
const linkedModules = new Set<string>();
const lifecycleEvents: string[] = [];
const setup = vi.fn();
const login = vi.fn();
const logout = vi.fn();
const getProfile = vi.fn();
const secureStoreItems = new Map<string, string>();

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
    TurboModuleRegistry: {
      get: (name: string) => (linkedModules.has(name) ? {} : null),
    },
  };
});

vi.mock("expo-secure-store", () => ({
  deleteItemAsync: async (key: string) => {
    secureStoreItems.delete(key);
  },
  getItemAsync: async (key: string) => secureStoreItems.get(key) ?? null,
  isAvailableAsync: async () => true,
  setItemAsync: async (key: string, value: string) => {
    secureStoreItems.set(key, value);
  },
}));

vi.mock("@xmartlabs/react-native-line", () => {
  lifecycleEvents.push("line-sdk-root-import");
  return {
    default: {
      getProfile: (...args: unknown[]) => getProfile(...args),
      login: (...args: unknown[]) => login(...args),
      logout: (...args: unknown[]) => logout(...args),
      setup: (...args: unknown[]) => setup(...args),
    },
  };
});

describe("nativeLineAuth", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    platformState.OS = "android";
    linkedModules.clear();
    lifecycleEvents.length = 0;
    secureStoreItems.clear();
    setup.mockReset();
    setup.mockResolvedValue(undefined);
    login.mockReset();
    logout.mockReset();
    logout.mockResolvedValue(undefined);
    getProfile.mockReset();
  });

  function configureLine() {
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "google,line");
    vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "2008237916");
  }

  it("android with allowlist and channel id > then true", async () => {
    configureLine();
    const { isNativeLineSignInEnabled } =
      await import("@mobile/auth/nativeLineAuth");
    expect(isNativeLineSignInEnabled()).toBe(true);
  });

  it("android missing the allowlist > then false, so the button stays hidden", async () => {
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "google");
    vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "2008237916");
    const { isNativeLineSignInEnabled } =
      await import("@mobile/auth/nativeLineAuth");
    expect(isNativeLineSignInEnabled()).toBe(false);
  });

  it("iOS on a binary without the LINE module > then hidden, and the TurboModule is never loaded", async () => {
    // Store binaries up to 1.0.10 excluded the SDK from iOS autolinking. JS that
    // reaches one over the air must not grow a LINE button that then faults.
    configureLine();
    platformState.OS = "ios";
    const {
      NativeLineNotConfiguredError,
      isNativeLineSignInEnabled,
      signInWithNativeLine,
    } = await import("@mobile/auth/nativeLineAuth");

    expect(isNativeLineSignInEnabled()).toBe(false);
    await expect(signInWithNativeLine()).rejects.toBeInstanceOf(
      NativeLineNotConfiguredError,
    );
    expect(lifecycleEvents).not.toContain("line-sdk-root-import");
    expect(setup).not.toHaveBeenCalled();
  });

  it("iOS on a binary with the LINE module > then shown, and sign-in runs the SDK", async () => {
    configureLine();
    platformState.OS = "ios";
    linkedModules.add("LineLogin");
    login.mockResolvedValue({
      accessToken: { accessToken: "line-access-token" },
      userProfile: { displayName: "Mai", userId: "U123" },
    });
    const { isNativeLineSignInEnabled, signInWithNativeLine } =
      await import("@mobile/auth/nativeLineAuth");

    expect(isNativeLineSignInEnabled()).toBe(true);
    await expect(signInWithNativeLine()).resolves.toMatchObject({
      accessToken: "line-access-token",
      profile: { userId: "U123" },
    });
    expect(setup).toHaveBeenCalledWith({ channelId: "2008237916" });
  });

  it("fails closed before loading the LINE SDK when config is incomplete", async () => {
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "line");
    vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "");
    const {
      NativeLineNotConfiguredError,
      isNativeLineSignInEnabled,
      signInWithNativeLine,
    } = await import("@mobile/auth/nativeLineAuth");

    expect(isNativeLineSignInEnabled()).toBe(false);
    await expect(signInWithNativeLine()).rejects.toBeInstanceOf(
      NativeLineNotConfiguredError,
    );
    expect(lifecycleEvents).not.toContain("line-sdk-root-import");
    expect(setup).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it("exchanges a LINE access token and profile without Firebase", async () => {
    configureLine();
    login.mockResolvedValue({
      accessToken: { accessToken: "line-access-token" },
      userProfile: {
        displayName: "Mina",
        pictureUrl: "https://profile.line-scdn.net/mina.png",
        userId: "U123",
      },
    });

    const { signInWithNativeLine } = await import("@mobile/auth/nativeLineAuth");

    await expect(signInWithNativeLine()).resolves.toEqual({
      accessToken: "line-access-token",
      profile: {
        displayName: "Mina",
        pictureUrl: "https://profile.line-scdn.net/mina.png",
        userId: "U123",
      },
    });
    expect(setup).toHaveBeenCalledWith({ channelId: "2008237916" });
    expect(login).toHaveBeenCalledWith({ scopes: ["profile"] });
    expect(logout).not.toHaveBeenCalled();
    expect(secureStoreItems.get(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe("1");
  });

  it("maps LOGIN_CANCELLED to a silent user-cancelled error", async () => {
    configureLine();
    login.mockRejectedValue(
      Object.assign(new Error("Login was cancelled by the user"), {
        code: "LOGIN_CANCELLED",
      }),
    );

    const { NativeLineSignInCancelledError, signInWithNativeLine } =
      await import("@mobile/auth/nativeLineAuth");

    await expect(signInWithNativeLine()).rejects.toBeInstanceOf(
      NativeLineSignInCancelledError,
    );
    expect(logout).toHaveBeenCalledOnce();
  });

  it("maps the iOS SDK's userCancelled (3003) to a silent user-cancelled error", async () => {
    // LineSDK Swift rejects with its numeric code when the member closes the
    // login page: LineSDKError.authorizeFailed(.userCancelled) = 3003.
    configureLine();
    platformState.OS = "ios";
    linkedModules.add("LineLogin");
    login.mockRejectedValue(
      Object.assign(new Error("User cancelled or interrupted the login process."), {
        code: "3003",
      }),
    );

    const { NativeLineSignInCancelledError, signInWithNativeLine } =
      await import("@mobile/auth/nativeLineAuth");

    await expect(signInWithNativeLine()).rejects.toBeInstanceOf(
      NativeLineSignInCancelledError,
    );
  });

  it("maps CANCEL to a silent user-cancelled error", async () => {
    configureLine();
    login.mockRejectedValue(
      Object.assign(new Error("CANCEL"), { code: "CANCEL" }),
    );

    const { NativeLineSignInCancelledError, signInWithNativeLine } =
      await import("@mobile/auth/nativeLineAuth");

    await expect(signInWithNativeLine()).rejects.toBeInstanceOf(
      NativeLineSignInCancelledError,
    );
    await expect(signInWithNativeLine()).rejects.toMatchObject({
      code: "auth/user-cancelled",
    });
  });

  it("does not revoke the LINE token before the caller can exchange it", async () => {
    configureLine();
    login.mockResolvedValue({
      accessToken: { accessToken: "keep-this-token" },
      userProfile: { userId: "Ukeep" },
    });

    const { signInWithNativeLine } = await import("@mobile/auth/nativeLineAuth");
    const result = await signInWithNativeLine();

    expect(result.accessToken).toBe("keep-this-token");
    expect(logout).not.toHaveBeenCalled();
  });

  it("GoGoCash logout after a cold start still setups then revokes LINE", async () => {
    configureLine();
    secureStoreItems.set(NATIVE_LINE_CLEANUP_PENDING_KEY, "1");

    const { logoutNativeLineSdk } =
      await import("@mobile/auth/nativeLineSdkClient");
    await logoutNativeLineSdk();

    expect(setup).toHaveBeenCalledWith({ channelId: "2008237916" });
    expect(logout).toHaveBeenCalledOnce();
    expect(secureStoreItems.has(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe(false);
  });

  describe("requestNativeLineIdToken: Confirm it's you with LINE (#3670 s3b)", () => {
    const ID_TOKEN = "line-header.line-payload.line-signature";

    it("asks LINE for profile and openid and returns only that login's ID token: no logout, and only the cleanup mark is stored", async () => {
      configureLine();
      login.mockResolvedValue({
        accessToken: {
          accessToken: "line-access-token",
          expiresIn: 2_592_000,
          idToken: ID_TOKEN,
        },
        idTokenNonce: "sdk-nonce",
        scope: "profile openid",
        userProfile: { displayName: "Mina", userId: "U123" },
      });
      const { requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");

      await expect(requestNativeLineIdToken()).resolves.toBe(ID_TOKEN);
      expect(setup).toHaveBeenCalledWith({ channelId: "2008237916" });
      expect(login).toHaveBeenCalledTimes(1);
      expect(login).toHaveBeenCalledWith({ scopes: ["profile", "openid"] });
      expect(logout).not.toHaveBeenCalled();
      expect([...secureStoreItems.entries()]).toEqual([
        [NATIVE_LINE_CLEANUP_PENDING_KEY, "1"],
      ]);
    });

    it("PIN (#3670): the cleanup mark is set before LINE opens", async () => {
      configureLine();
      let markWhenLineOpened: string | undefined;
      login.mockImplementation(async () => {
        markWhenLineOpened = secureStoreItems.get(
          NATIVE_LINE_CLEANUP_PENDING_KEY,
        );
        return {
          accessToken: { accessToken: "line-access-token", idToken: ID_TOKEN },
          userProfile: { userId: "U123" },
        };
      });
      const { requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");

      await expect(requestNativeLineIdToken()).resolves.toBe(ID_TOKEN);
      expect(markWhenLineOpened).toBe("1");
    });

    it("a LINE session an earlier LINE login left (cleanup pending) > revoked before LINE opens, as sign-in does, and marked again for this login", async () => {
      configureLine();
      secureStoreItems.set(NATIVE_LINE_CLEANUP_PENDING_KEY, "1");
      login.mockResolvedValue({
        accessToken: { accessToken: "line-access-token", idToken: ID_TOKEN },
        userProfile: { userId: "U123" },
      });
      const { requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");

      await expect(requestNativeLineIdToken()).resolves.toBe(ID_TOKEN);
      expect(logout).toHaveBeenCalledTimes(1);
      expect(logout.mock.invocationCallOrder[0]).toBeLessThan(
        login.mock.invocationCallOrder[0],
      );
      expect(secureStoreItems.get(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe("1");
    });

    it("PIN (#3670): that revoke fails > the proof login still runs, and the mark stays", async () => {
      configureLine();
      secureStoreItems.set(NATIVE_LINE_CLEANUP_PENDING_KEY, "1");
      logout.mockRejectedValueOnce(new Error("LINE logout failed"));
      login.mockResolvedValue({
        accessToken: { accessToken: "line-access-token", idToken: ID_TOKEN },
        userProfile: { userId: "U123" },
      });
      const { requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");

      await expect(requestNativeLineIdToken()).resolves.toBe(ID_TOKEN);
      expect(login).toHaveBeenCalledTimes(1);
      expect(secureStoreItems.get(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe("1");
    });

    it.each([[null], [undefined], [""], ["   "], [42]])(
      "LINE sends no usable ID token (%j, openid not granted) > an empty token",
      async (idToken) => {
        configureLine();
        login.mockResolvedValue({
          accessToken: { accessToken: "line-access-token", idToken },
          userProfile: { userId: "U123" },
        });
        const { requestNativeLineIdToken } =
          await import("@mobile/auth/nativeLineAuth");

        await expect(requestNativeLineIdToken()).resolves.toBe("");
      },
    );

    it.each([
      ["android", "LOGIN_CANCELLED", "Login was cancelled by the user"],
      ["ios", "3003", "User cancelled or interrupted the login process."],
    ] as const)(
      "%s: the member closes LINE's login (%s) > the silent cancel, and no logout",
      async (os, code, message) => {
        configureLine();
        platformState.OS = os;
        linkedModules.add("LineLogin");
        login.mockRejectedValue(Object.assign(new Error(message), { code }));
        const { NativeLineSignInCancelledError, requestNativeLineIdToken } =
          await import("@mobile/auth/nativeLineAuth");

        await expect(requestNativeLineIdToken()).rejects.toBeInstanceOf(
          NativeLineSignInCancelledError,
        );
        expect(logout).not.toHaveBeenCalled();
        // PIN (#3670): the mark set before LINE opened stays after a closed login.
        expect(secureStoreItems.get(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe("1");
      },
    );

    it("an iOS binary without LINE's module > not configured, and the LINE SDK is never loaded", async () => {
      configureLine();
      platformState.OS = "ios";
      const { NativeLineNotConfiguredError, requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");

      await expect(requestNativeLineIdToken()).rejects.toBeInstanceOf(
        NativeLineNotConfiguredError,
      );
      expect(lifecycleEvents).not.toContain("line-sdk-root-import");
      expect(login).not.toHaveBeenCalled();
      // PIN (#3670): nothing is stored when LINE cannot run.
      expect(secureStoreItems.size).toBe(0);
    });

    it("PIN (#3670): Android without line in EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS > not configured: LINE never opens and nothing is stored", async () => {
      vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "google");
      vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "2008237916");
      const { NativeLineNotConfiguredError, requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");

      await expect(requestNativeLineIdToken()).rejects.toBeInstanceOf(
        NativeLineNotConfiguredError,
      );
      expect(setup).not.toHaveBeenCalled();
      expect(login).not.toHaveBeenCalled();
      expect(secureStoreItems.size).toBe(0);
    });

    it("PIN (#3670): a GoGoCash logout while the proof login is open waits for it, then revokes LINE (the provider queue)", async () => {
      configureLine();
      const events: string[] = [];
      let finishLogin: () => void = () => {};
      login.mockImplementation(async () => {
        events.push("login-start");
        await new Promise<void>((resolve) => {
          finishLogin = resolve;
        });
        events.push("login-end");
        return {
          accessToken: { accessToken: "line-access-token", idToken: ID_TOKEN },
          userProfile: { userId: "U123" },
        };
      });
      logout.mockImplementation(async () => {
        events.push("logout");
      });
      const { requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");
      const { clearLineAuthState } = await import("@mobile/auth/lineLogin");

      const proof = requestNativeLineIdToken();
      await vi.waitFor(() => expect(events).toEqual(["login-start"]));
      const signOut = clearLineAuthState();
      // Long enough for a logout outside the queue to reach LINE's SDK.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(logout).not.toHaveBeenCalled();

      finishLogin();
      await expect(proof).resolves.toBe(ID_TOKEN);
      await expect(signOut).resolves.toBeUndefined();
      expect(events).toEqual(["login-start", "login-end", "logout"]);
    });
  });

  describe("logoutNativeLineAfterProof: LINE's own session goes once the proof request settled (#3670)", () => {
    const ID_TOKEN = "line-header.line-payload.line-signature";

    it("no newer LINE login > the release revokes the proof's session, and clears the mark", async () => {
      configureLine();
      login.mockResolvedValue({
        accessToken: { accessToken: "line-access-token", idToken: ID_TOKEN },
        userProfile: { userId: "U123" },
      });
      const { logoutNativeLineAfterProof, requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");

      const proof = requestNativeLineIdToken();
      await expect(proof).resolves.toBe(ID_TOKEN);
      await expect(logoutNativeLineAfterProof(proof)).resolves.toBeUndefined();
      expect(setup).toHaveBeenCalledWith({ channelId: "2008237916" });
      expect(logout).toHaveBeenCalledTimes(1);
      expect(secureStoreItems.has(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe(false);
    });

    it("LINE's logout fails > it never rejects, and the mark stays for the next logout", async () => {
      configureLine();
      login.mockResolvedValue({
        accessToken: { accessToken: "line-access-token", idToken: ID_TOKEN },
        userProfile: { userId: "U123" },
      });
      const { logoutNativeLineAfterProof, requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");

      const proof = requestNativeLineIdToken();
      await expect(proof).resolves.toBe(ID_TOKEN);
      logout.mockRejectedValueOnce(new Error("LINE logout failed"));

      await expect(logoutNativeLineAfterProof(proof)).resolves.toBeUndefined();
      expect(secureStoreItems.get(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe("1");
    });

    it("a proof login still open > it waits for it (the provider queue)", async () => {
      configureLine();
      const events: string[] = [];
      let finishLogin: () => void = () => {};
      login.mockImplementation(async () => {
        events.push("login-start");
        await new Promise<void>((resolve) => {
          finishLogin = resolve;
        });
        events.push("login-end");
        return {
          accessToken: { accessToken: "line-access-token", idToken: ID_TOKEN },
          userProfile: { userId: "U123" },
        };
      });
      logout.mockImplementation(async () => {
        events.push("logout");
      });
      const { logoutNativeLineAfterProof, requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");

      const proof = requestNativeLineIdToken();
      await vi.waitFor(() => expect(events).toEqual(["login-start"]));
      const release = logoutNativeLineAfterProof(proof);
      // Long enough for a logout outside the queue to reach LINE's SDK.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(logout).not.toHaveBeenCalled();

      finishLogin();
      await expect(proof).resolves.toBe(ID_TOKEN);
      await expect(release).resolves.toBeUndefined();
      expect(events).toEqual(["login-start", "login-end", "logout"]);
      expect(secureStoreItems.has(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe(false);
    });

    it("F3 (#3670 review): a proof whose request settles after a newer LINE sign-in began does not revoke that sign-in's session", async () => {
      configureLine();
      login
        .mockResolvedValueOnce({
          accessToken: { accessToken: "line-access-token", idToken: ID_TOKEN },
          userProfile: { userId: "U123" },
        })
        .mockResolvedValueOnce({
          accessToken: { accessToken: "line-access-token-2" },
          userProfile: { displayName: "Mina", userId: "U123" },
        });
      const {
        logoutNativeLineAfterProof,
        requestNativeLineIdToken,
        signInWithNativeLine,
      } = await import("@mobile/auth/nativeLineAuth");

      const proof = requestNativeLineIdToken();
      await expect(proof).resolves.toBe(ID_TOKEN);
      // A newer LINE sign-in begins while this proof's request is still out.
      await expect(signInWithNativeLine()).resolves.toMatchObject({
        accessToken: "line-access-token-2",
      });
      logout.mockClear();

      await expect(logoutNativeLineAfterProof(proof)).resolves.toBeUndefined();
      expect(logout).not.toHaveBeenCalled();
    });

    it("F3 (#3670 review): a proof whose request settles after another proof began does not revoke that proof's session", async () => {
      configureLine();
      login
        .mockResolvedValueOnce({
          accessToken: { accessToken: "line-access-token", idToken: ID_TOKEN },
          userProfile: { userId: "U123" },
        })
        .mockResolvedValueOnce({
          accessToken: {
            accessToken: "line-access-token-2",
            idToken: "line-header.line-payload.second-signature",
          },
          userProfile: { userId: "U123" },
        });
      const { logoutNativeLineAfterProof, requestNativeLineIdToken } =
        await import("@mobile/auth/nativeLineAuth");

      const first = requestNativeLineIdToken();
      await expect(first).resolves.toBe(ID_TOKEN);
      await expect(requestNativeLineIdToken()).resolves.toBe(
        "line-header.line-payload.second-signature",
      );
      logout.mockClear();

      await expect(logoutNativeLineAfterProof(first)).resolves.toBeUndefined();
      expect(logout).not.toHaveBeenCalled();
    });

    it("PIN (#3670 review D1): a sign-in called while the provider queue is held counts as begun at once, so the proof's release never revokes its session", async () => {
      configureLine();
      const events: string[] = [];
      login
        .mockImplementationOnce(async () => {
          events.push("proof-login");
          return {
            accessToken: {
              accessToken: "line-access-token",
              idToken: ID_TOKEN,
            },
            userProfile: { userId: "U123" },
          };
        })
        .mockImplementationOnce(async () => {
          events.push("sign-in-login");
          return {
            accessToken: { accessToken: "line-access-token-2" },
            userProfile: { displayName: "Mina", userId: "U123" },
          };
        });
      let releaseHold: () => void = () => {};
      logout
        .mockImplementationOnce(async () => {
          events.push("hold-logout-start");
          await new Promise<void>((resolve) => {
            releaseHold = resolve;
          });
          events.push("hold-logout-end");
        })
        .mockImplementation(async () => {
          events.push("logout");
        });
      const {
        logoutNativeLineAfterProof,
        requestNativeLineIdToken,
        signInWithNativeLine,
      } = await import("@mobile/auth/nativeLineAuth");
      const { clearLineAuthState } = await import("@mobile/auth/lineLogin");

      const proof = requestNativeLineIdToken();
      await expect(proof).resolves.toBe(ID_TOKEN);
      // A GoGoCash logout holds the provider queue inside LINE's logout.
      const signOut = clearLineAuthState();
      await vi.waitFor(() =>
        expect(events).toEqual(["proof-login", "hold-logout-start"]),
      );
      // Held: a newer sign-in is called, then the proof's release.
      const signIn = signInWithNativeLine();
      const release = logoutNativeLineAfterProof(proof);

      releaseHold();
      await expect(signOut).resolves.toBeUndefined();
      await expect(signIn).resolves.toMatchObject({
        accessToken: "line-access-token-2",
      });
      await expect(release).resolves.toBeUndefined();
      // No LINE logout after the sign-in's login, and its cleanup mark stays.
      expect(events).toEqual([
        "proof-login",
        "hold-logout-start",
        "hold-logout-end",
        "sign-in-login",
      ]);
      expect(logout).toHaveBeenCalledTimes(1);
      expect(secureStoreItems.get(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe("1");
    });
  });

  describe("F1 (#3670 review): Android's no-token logout answer is no session", () => {
    const noToken = () =>
      Object.assign(new Error("access token is null"), {
        code: "INTERNAL_ERROR",
      });
    const cancelled = () =>
      Object.assign(new Error("Login was cancelled by the user"), {
        code: "LOGIN_CANCELLED",
      });

    it("a pending mark and the no-token answer > the mark clears, and the logout does not throw", async () => {
      configureLine();
      secureStoreItems.set(NATIVE_LINE_CLEANUP_PENDING_KEY, "1");
      logout.mockRejectedValueOnce(noToken());
      const { logoutNativeLineSdk } =
        await import("@mobile/auth/nativeLineSdkClient");

      await expect(logoutNativeLineSdk()).resolves.toBeUndefined();
      expect(secureStoreItems.has(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe(false);
    });

    it("a closed Confirm with LINE, then its release > no cleanup mark is left", async () => {
      configureLine();
      login.mockRejectedValueOnce(cancelled());
      logout.mockRejectedValue(noToken());
      const {
        NativeLineSignInCancelledError,
        logoutNativeLineAfterProof,
        requestNativeLineIdToken,
      } = await import("@mobile/auth/nativeLineAuth");

      const proof = requestNativeLineIdToken();
      await expect(proof).rejects.toBeInstanceOf(
        NativeLineSignInCancelledError,
      );
      await expect(logoutNativeLineAfterProof(proof)).resolves.toBeUndefined();
      expect(secureStoreItems.has(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe(false);
    });

    it("the native LINE sign-in after that release > reaches LINE's login", async () => {
      configureLine();
      login.mockRejectedValueOnce(cancelled()).mockResolvedValueOnce({
        accessToken: { accessToken: "line-access-token" },
        userProfile: { displayName: "Mina", userId: "U123" },
      });
      logout.mockRejectedValue(noToken());
      const {
        NativeLineSignInCancelledError,
        logoutNativeLineAfterProof,
        requestNativeLineIdToken,
        signInWithNativeLine,
      } = await import("@mobile/auth/nativeLineAuth");

      const proof = requestNativeLineIdToken();
      await expect(proof).rejects.toBeInstanceOf(
        NativeLineSignInCancelledError,
      );
      await logoutNativeLineAfterProof(proof);
      await expect(signInWithNativeLine()).resolves.toMatchObject({
        accessToken: "line-access-token",
        profile: { userId: "U123" },
      });
      expect(login).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["a network error", new Error("Network request failed")],
      [
        "INTERNAL_ERROR with another message",
        Object.assign(new Error("Something else failed"), {
          code: "INTERNAL_ERROR",
        }),
      ],
      [
        "the no-token message under another code",
        Object.assign(new Error("access token is null"), {
          code: "NETWORK_ERROR",
        }),
      ],
    ])(
      "PIN (#3670 review): a LINE logout that fails with %s > it still throws, and the mark stays",
      async (_name, error) => {
        configureLine();
        secureStoreItems.set(NATIVE_LINE_CLEANUP_PENDING_KEY, "1");
        logout.mockRejectedValueOnce(error);
        const { logoutNativeLineSdk } =
          await import("@mobile/auth/nativeLineSdkClient");

        await expect(logoutNativeLineSdk()).rejects.toBe(error);
        expect(secureStoreItems.get(NATIVE_LINE_CLEANUP_PENDING_KEY)).toBe("1");
      },
    );

    it("PIN (#3670 review): sign-in stays fail-closed: its pre-logout throws on a network error, and LINE does not open", async () => {
      configureLine();
      secureStoreItems.set(NATIVE_LINE_CLEANUP_PENDING_KEY, "1");
      const networkError = new Error("Network request failed");
      logout.mockRejectedValueOnce(networkError);
      const { signInWithNativeLine } =
        await import("@mobile/auth/nativeLineAuth");

      await expect(signInWithNativeLine()).rejects.toBe(networkError);
      expect(login).not.toHaveBeenCalled();
    });
  });
});
