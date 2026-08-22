import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  isLineInAppBrowser,
  lockLineMiniAppViewport,
  startLineMiniAppAutoLogin,
} from "@mobile/auth/lineMiniApp";
import { resetSharedSessionStoreForTests } from "@mobile/auth/sharedSessionStore";

const LINE_UA =
  "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36 Line/15.2.0";
const CHROME_UA =
  "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36";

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

function createLiffStub({ isLoggedIn }: { isLoggedIn: boolean }) {
  return {
    getAccessToken: vi.fn(() => "line-access"),
    getProfile: vi.fn(async () => ({
      displayName: "LINE User",
      pictureUrl: "https://img.example/avatar.png",
      userId: "U123",
    })),
    init: vi.fn(async () => undefined),
    isLoggedIn: vi.fn(() => isLoggedIn),
    login: vi.fn(),
  };
}

function stubWindow(liff: unknown, localStorage = createMemoryStorage()) {
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    document: { visibilityState: "visible" },
    liff,
    localStorage,
    location: { href: "https://app.gogocash.co/", origin: "https://app.gogocash.co" },
    sessionStorage: createMemoryStorage(),
  });
  return localStorage;
}

function okLoginResponse() {
  return {
    json: async () => ({
      token: "backend-jwt",
      user: { _id: "u1", username: "LINE User" },
    }),
    ok: true,
    status: 200,
  } as unknown as Response;
}

beforeEach(() => {
  resetSharedSessionStoreForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("isLineInAppBrowser", () => {
  it("detects the LINE in-app browser / LIFF webview", () => {
    expect(isLineInAppBrowser(LINE_UA)).toBe(true);
  });

  it("ignores a normal mobile browser", () => {
    expect(isLineInAppBrowser(CHROME_UA)).toBe(false);
  });

  it("does not false-positive on unrelated substrings", () => {
    expect(
      isLineInAppBrowser("Mozilla/5.0 Streamline/2.0 Airline Safari/537.36"),
    ).toBe(false);
  });
});

describe("lockLineMiniAppViewport", () => {
  it("pins maximum-scale=1 inside LINE so search focus does not auto-zoom", () => {
    const meta = { setAttribute: vi.fn(), getAttribute: vi.fn() };
    vi.stubGlobal("document", {
      querySelector: vi.fn(() => meta),
    });

    lockLineMiniAppViewport(LINE_UA);

    expect(meta.setAttribute).toHaveBeenCalledWith(
      "content",
      expect.stringContaining("maximum-scale=1"),
    );
  });

  it("leaves the viewport alone outside LINE", () => {
    const meta = { setAttribute: vi.fn() };
    vi.stubGlobal("document", {
      querySelector: vi.fn(() => meta),
    });

    lockLineMiniAppViewport(CHROME_UA);

    expect(meta.setAttribute).not.toHaveBeenCalled();
  });
});

describe("startLineMiniAppAutoLogin", () => {
  it("is a no-op outside the LINE in-app browser", async () => {
    const fetchImpl = vi.fn();
    stubWindow(createLiffStub({ isLoggedIn: true }));

    await expect(
      startLineMiniAppAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl,
        liffId: "2008237918-mpplkp5Q",
        userAgent: CHROME_UA,
      }),
    ).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("is a no-op when no LIFF id is configured", async () => {
    const fetchImpl = vi.fn();
    stubWindow(createLiffStub({ isLoggedIn: true }));

    await expect(
      startLineMiniAppAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl,
        liffId: "",
        userAgent: LINE_UA,
      }),
    ).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("mints a backend session silently when LINE already has a logged-in user", async () => {
    const fetchImpl = vi.fn(async () => okLoginResponse());
    const liff = createLiffStub({ isLoggedIn: true });
    stubWindow(liff);

    await expect(
      startLineMiniAppAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        liffId: "2008237918-mpplkp5Q",
        userAgent: LINE_UA,
      }),
    ).resolves.toBe(true);

    expect(liff.init).toHaveBeenCalledWith({ liffId: "2008237918-mpplkp5Q" });
    // Silent: it must never bounce the user through an interactive LINE login.
    expect(liff.login).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toContain(
      "/auth/line-login",
    );
  });

  it("never starts an interactive login when LINE has no session", async () => {
    const fetchImpl = vi.fn();
    const liff = createLiffStub({ isLoggedIn: false });
    stubWindow(liff);

    await expect(
      startLineMiniAppAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl,
        liffId: "2008237918-mpplkp5Q",
        userAgent: LINE_UA,
      }),
    ).resolves.toBe(false);
    expect(liff.login).not.toHaveBeenCalled();
  });

  it("leaves an existing GoGoCash session untouched", async () => {
    const fetchImpl = vi.fn(async () => okLoginResponse());
    const storage = createMemoryStorage();
    storage.setItem(
      "gogocash.mobile.session.v1",
      JSON.stringify({ _id: "existing", access_token: "already-signed-in" }),
    );
    stubWindow(createLiffStub({ isLoggedIn: true }), storage);

    await expect(
      startLineMiniAppAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        liffId: "2008237918-mpplkp5Q",
        userAgent: LINE_UA,
      }),
    ).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never rejects when the exchange fails — the user just sees the normal auth screen", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    });
    stubWindow(createLiffStub({ isLoggedIn: true }));

    await expect(
      startLineMiniAppAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        liffId: "2008237918-mpplkp5Q",
        userAgent: LINE_UA,
      }),
    ).resolves.toBe(false);
  });

  it("startLineMiniAppAutoLogin > given a newer session completes during LIFF exchange > then does not clobber it", async () => {
    // TOCTOU: empty-session check runs before LIFF init + /auth/line-login.
    // Phone/Telegram can finish in that window; unconditional persistMobileSession
    // would swap the user onto the LINE account for every subsequent money call.
    const fetchImpl = vi.fn(async () => okLoginResponse());
    stubWindow(createLiffStub({ isLoggedIn: true }));
    const setSession = vi.fn();
    const setSessionIfEmpty = vi.fn().mockReturnValue(false);
    const sessionStore = {
      clearSession: vi.fn(),
      getSession: vi.fn().mockResolvedValueOnce(null),
      setSession,
      setSessionIfEmpty,
    };

    await expect(
      startLineMiniAppAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        liffId: "2008237918-mpplkp5Q",
        sessionStore,
        userAgent: LINE_UA,
      }),
    ).resolves.toBe(false);
    expect(setSessionIfEmpty).toHaveBeenCalledWith(
      expect.objectContaining({ access_token: "backend-jwt" }),
    );
    expect(setSession).not.toHaveBeenCalled();
  });
});
