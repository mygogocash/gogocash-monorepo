import { afterEach, describe, expect, it, vi } from "vitest";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import { clearLineAuthState } from "@mobile/auth/lineLogin";

// react-native resolves to react-native-web here, which pins Platform.OS to
// "web". Keep that default so the web cases below are unchanged, and let the
// native case flip it.
const platformState = { OS: "web" as "web" | "ios" | "android" };

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

describe("clearLineAuthState — logout must let the user switch LINE accounts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    platformState.OS = "web";
  });

  it("revokes the LIFF session when the SDK is already on the page", async () => {
    const logout = vi.fn();
    vi.stubGlobal("window", {
      liff: { isLoggedIn: () => true, logout },
      localStorage: createMemoryStorage(),
      sessionStorage: createMemoryStorage(),
    });

    await clearLineAuthState();

    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("waits for an in-flight LIFF login before clearing provider state", async () => {
    const logout = vi.fn();
    vi.stubGlobal("window", {
      liff: { isLoggedIn: () => true, logout },
      localStorage: createMemoryStorage(),
      sessionStorage: createMemoryStorage(),
    });
    let releaseLogin!: () => void;
    const loginGate = new Promise<void>((resolve) => {
      releaseLogin = resolve;
    });
    const login = runAuthProviderLifecycle(() => loginGate);

    const cleanup = clearLineAuthState();
    await Promise.resolve();
    expect(logout).not.toHaveBeenCalled();

    releaseLogin();
    await login;
    await cleanup;
    expect(logout).toHaveBeenCalledOnce();
  });

  it("sweeps the LIFF_STORE:* keys even when the SDK was never loaded", async () => {
    const localStorage = createMemoryStorage();
    localStorage.setItem("LIFF_STORE:2008237918-mpplkp5Q:accessToken", "tok");
    localStorage.setItem("LIFF_STORE:2008237918-mpplkp5Q:IDToken", "idtok");
    localStorage.setItem("gogocash.mobile.session.v1", "{}");
    vi.stubGlobal("window", {
      localStorage,
      sessionStorage: createMemoryStorage(),
    });

    await clearLineAuthState();

    expect(
      localStorage.getItem("LIFF_STORE:2008237918-mpplkp5Q:accessToken"),
    ).toBeNull();
    expect(
      localStorage.getItem("LIFF_STORE:2008237918-mpplkp5Q:IDToken"),
    ).toBeNull();
    // Only LINE state is swept here; the app session store is cleared by its owner.
    expect(localStorage.getItem("gogocash.mobile.session.v1")).toBe("{}");
  });

  it("drops the pending LINE return href so a stale code cannot resume after logout", async () => {
    const sessionStorage = createMemoryStorage();
    sessionStorage.setItem(
      "gogocash.line.auth.returnHref.v1",
      "https://app.gogocash.co/auth/line-callback?code=abc",
    );
    vi.stubGlobal("window", {
      localStorage: createMemoryStorage(),
      sessionStorage,
    });

    await clearLineAuthState();

    expect(
      sessionStorage.getItem("gogocash.line.auth.returnHref.v1"),
    ).toBeNull();
  });

  it("clears local LINE state and reports when LIFF logout blows up", async () => {
    const sessionStorage = createMemoryStorage();
    sessionStorage.setItem(
      "gogocash.line.auth.returnHref.v1",
      "https://example.test",
    );
    sessionStorage.setItem("gogocash.line.link.owner.v1", "account-a");
    vi.stubGlobal("window", {
      liff: {
        isLoggedIn: () => true,
        logout: () => {
          throw new Error("liff exploded");
        },
      },
      localStorage: createMemoryStorage(),
      sessionStorage,
    });

    await expect(clearLineAuthState()).rejects.toThrow(
      "Could not fully clear LINE auth state.",
    );
    expect(
      sessionStorage.getItem("gogocash.line.auth.returnHref.v1"),
    ).toBeNull();
    expect(sessionStorage.getItem("gogocash.line.link.owner.v1")).toBeNull();
  });

  it("is a no-op on iOS, where React Native defines window but no DOM storage", async () => {
    // `typeof window === "undefined"` is not a platform check: RN's
    // setUpGlobals does `global.window = global`, so window EXISTS on device
    // and the web teardown ran there, threw on the absent
    // sessionStorage/localStorage, and failed every native logout (#1307).
    // An iOS binary without LINE's module has no LINE session to revoke (#4737).
    platformState.OS = "ios";
    vi.stubGlobal("window", { navigator: { product: "ReactNative" } });

    await expect(clearLineAuthState()).resolves.toBeUndefined();
  });

  it("revokes the Android LINE SDK session so the next tap cannot reuse it", async () => {
    platformState.OS = "android";
    const logoutNativeLineSdk = vi.fn().mockResolvedValue(undefined);
    vi.doMock("@mobile/auth/nativeLineSdkClient", () => ({
      logoutNativeLineSdk: () => logoutNativeLineSdk(),
    }));
    vi.resetModules();
    const { clearLineAuthState: clearLine } =
      await import("@mobile/auth/lineLogin");

    await expect(clearLine()).resolves.toBeUndefined();
    expect(logoutNativeLineSdk).toHaveBeenCalledOnce();
  });

  it("#4737: an iOS binary with LINE's module > GoGoCash logout revokes the LINE SDK session, as on Android", async () => {
    platformState.OS = "ios";
    const logoutNativeLineSdk = vi.fn().mockResolvedValue(undefined);
    vi.doMock("@mobile/auth/nativeLineSdkClient", () => ({
      isNativeLineModuleLinked: () => true,
      logoutNativeLineSdk: () => logoutNativeLineSdk(),
    }));
    vi.resetModules();
    const { clearLineAuthState: clearLine } =
      await import("@mobile/auth/lineLogin");

    await expect(clearLine()).resolves.toBeUndefined();
    expect(logoutNativeLineSdk).toHaveBeenCalledOnce();
  });

  it("PIN (#4737): an iOS binary without LINE's module > nothing to revoke, and logout still succeeds", async () => {
    platformState.OS = "ios";
    const logoutNativeLineSdk = vi.fn().mockResolvedValue(undefined);
    vi.doMock("@mobile/auth/nativeLineSdkClient", () => ({
      isNativeLineModuleLinked: () => false,
      logoutNativeLineSdk: () => logoutNativeLineSdk(),
    }));
    vi.resetModules();
    const { clearLineAuthState: clearLine } =
      await import("@mobile/auth/lineLogin");

    await expect(clearLine()).resolves.toBeUndefined();
    expect(logoutNativeLineSdk).not.toHaveBeenCalled();
  });

  it("#4737 (#3670 review F4): an iOS binary with LINE's module > a revoke that fails fails the sign-out, as on Android, and the sign-out waits for it", async () => {
    platformState.OS = "ios";
    const revokeError = new Error("LINE logout failed");
    const logoutNativeLineSdk = vi.fn().mockRejectedValue(revokeError);
    vi.doMock("@mobile/auth/nativeLineSdkClient", () => ({
      isNativeLineModuleLinked: () => true,
      logoutNativeLineSdk: () => logoutNativeLineSdk(),
    }));
    vi.resetModules();
    const { clearLineAuthState: clearLine } =
      await import("@mobile/auth/lineLogin");

    await expect(clearLine()).rejects.toBe(revokeError);
    expect(logoutNativeLineSdk).toHaveBeenCalledOnce();
  });

  it("still reports unusable web storage — the native skip is not a blanket catch", async () => {
    // Companion to the native case above: on web the same storage-less window
    // must keep failing loudly, so a blocked/partitioned browser store can
    // never be mistaken for a completed LINE teardown.
    platformState.OS = "web";
    vi.stubGlobal("window", {});

    await expect(clearLineAuthState()).rejects.toThrow(
      "Could not fully clear LINE auth state.",
    );
  });
});

describe("clearMobileAppSession wiring", () => {
  it("routes LINE teardown through the shared session chokepoint", async () => {
    const { readFileSync } = await import("node:fs");
    const { dirname, resolve } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const sessionSource = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../auth/session.ts"),
      "utf8",
    );
    // Every logout path funnels through clearMobileAppSession, so the LINE cleanup
    // belongs here rather than in each caller.
    expect(sessionSource).toContain("clearLineAuthState");
  });
});
