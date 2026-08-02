import { afterEach, describe, expect, it, vi } from "vitest";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import { clearLineAuthState } from "@mobile/auth/lineLogin";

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
