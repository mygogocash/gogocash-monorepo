import { describe, expect, it, vi } from "vitest";

import {
  exchangeTelegramMiniAppAuth,
  isTelegramMiniAppLaunch,
  readTelegramMiniAppInitData,
  startTelegramMiniAppAutoLogin,
} from "@mobile/auth/telegramMiniApp";

// A realistic signed launch payload. Telegram URL-encodes it into the fragment;
// the API's HMAC is computed over these exact decoded bytes.
const RAW_INIT_DATA =
  "user=%7B%22id%22%3A987654321%2C%22first_name%22%3A%22Ada%22%7D&auth_date=1700000000&hash=abc123";
const LAUNCH_HREF = `https://app.gogocash.co/#tgWebAppData=${encodeURIComponent(
  RAW_INIT_DATA,
)}&tgWebAppVersion=7.0`;

describe("telegram mini app launch detection", () => {
  it("isTelegramMiniAppLaunch > given a tgWebAppData fragment > then it is a Mini App launch", () => {
    expect(isTelegramMiniAppLaunch(LAUNCH_HREF)).toBe(true);
  });

  it("isTelegramMiniAppLaunch > given a plain web url > then it is not a Mini App launch", () => {
    expect(isTelegramMiniAppLaunch("https://app.gogocash.co/home")).toBe(false);
  });

  it("isTelegramMiniAppLaunch > given a malformed href > then it does not throw", () => {
    expect(isTelegramMiniAppLaunch("not-a-url")).toBe(false);
  });

  // React Native defines `window` but not `window.location`. Default-param
  // evaluation of `window.location.href` crashes native boot (_layout.tsx).
  it("isTelegramMiniAppLaunch > given window without location > then it does not throw", () => {
    const previous = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {},
      writable: true,
    });
    try {
      expect(() => isTelegramMiniAppLaunch()).not.toThrow();
      expect(isTelegramMiniAppLaunch()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: previous,
        writable: true,
      });
    }
  });

  it("startTelegramMiniAppAutoLogin > given window without location > then it resolves false", async () => {
    const previous = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {},
      writable: true,
    });
    try {
      await expect(startTelegramMiniAppAutoLogin()).resolves.toBe(false);
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: previous,
        writable: true,
      });
    }
  });

  it("readTelegramMiniAppInitData > given a launch fragment > then it returns the raw initData verbatim", () => {
    expect(readTelegramMiniAppInitData(LAUNCH_HREF)).toBe(RAW_INIT_DATA);
  });

  it("readTelegramMiniAppInitData > given no launch params > then it returns an empty string", () => {
    expect(readTelegramMiniAppInitData("https://app.gogocash.co/home")).toBe(
      "",
    );
  });
});

describe("telegram mini app auth exchange", () => {
  const okResponse = (body: unknown) =>
    ({
      ok: true,
      status: 200,
      json: () => Promise.resolve(body),
    }) as unknown as Response;

  it("exchangeTelegramMiniAppAuth > given initData > then it POSTs it unchanged to the miniapp endpoint", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        okResponse({ token: "jwt-token", user: { _id: "u1" } }),
      );

    await exchangeTelegramMiniAppAuth({
      apiUrl: "https://api.gogocash.co/",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId: async () => "install-telegram-miniapp",
      initData: RAW_INIT_DATA,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    // Trailing slash on apiUrl must not double up.
    expect(url).toBe("https://api.gogocash.co/auth/log-in/telegram-miniapp");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["X-PDPA-Consent-ID"]).toBe(
      "install-telegram-miniapp",
    );
    // Forwarded verbatim — re-encoding would break the server-side HMAC.
    expect(JSON.parse(String(init.body))).toEqual({ initData: RAW_INIT_DATA });
  });

  it("exchangeTelegramMiniAppAuth > given a referral id > then forwards it as referral_id", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        okResponse({ token: "jwt-token", user: { _id: "u1" } }),
      );

    await exchangeTelegramMiniAppAuth({
      apiUrl: "https://api.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      initData: RAW_INIT_DATA,
      referralId: "K7M2QX",
    });

    const body = JSON.parse(
      String((fetchImpl.mock.calls[0][1] as { body: string }).body),
    ) as Record<string, unknown>;
    expect(body.referral_id).toBe("K7M2QX");
    expect(body.initData).toBe(RAW_INIT_DATA);
  });

  it("exchangeTelegramMiniAppAuth > given empty initData > then it throws before any request", async () => {
    const fetchImpl = vi.fn();

    await expect(
      exchangeTelegramMiniAppAuth({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        initData: "   ",
      }),
    ).rejects.toThrow(/Missing Telegram Mini App initData/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  // The auto-login runs at module scope in app/_layout.tsx for EVERY visit, so
  // being an absolute no-op outside a Mini App launch is its safety property.
  it("startTelegramMiniAppAutoLogin > given a plain web visit > then it makes no request and reports false", async () => {
    const fetchImpl = vi.fn();

    await expect(
      startTelegramMiniAppAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        href: "https://app.gogocash.co/home",
      }),
    ).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("startTelegramMiniAppAutoLogin > given a Mini App launch but no configured apiUrl > then it makes no request", async () => {
    const fetchImpl = vi.fn();

    await expect(
      startTelegramMiniAppAutoLogin({
        apiUrl: "   ",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        href: LAUNCH_HREF,
      }),
    ).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("startTelegramMiniAppAutoLogin > given a failing exchange > then it resolves false instead of throwing", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("network down"));

    await expect(
      startTelegramMiniAppAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        href: LAUNCH_HREF,
      }),
    ).resolves.toBe(false);
  });

  it("startTelegramMiniAppAutoLogin > given a newer session completes during exchange > then does not clobber it", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        okResponse({ token: "jwt-telegram", user: { _id: "tg-user" } }),
      );
    const setSession = vi.fn();
    const setSessionIfEmpty = vi.fn().mockReturnValue(false);
    const sessionStore = {
      clearSession: vi.fn(),
      getSession: vi.fn().mockResolvedValueOnce(null),
      setSession,
      setSessionIfEmpty,
    };

    await expect(
      startTelegramMiniAppAutoLogin({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        href: LAUNCH_HREF,
        sessionStore,
      }),
    ).resolves.toBe(false);
    expect(setSessionIfEmpty).toHaveBeenCalledWith(
      expect.objectContaining({ access_token: "jwt-telegram" }),
    );
    expect(setSession).not.toHaveBeenCalled();
  });

  it("exchangeTelegramMiniAppAuth > given a rejected exchange > then it surfaces the API message", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: () => Promise.resolve({ message: "Invalid initData signature" }),
    } as unknown as Response);

    await expect(
      exchangeTelegramMiniAppAuth({
        apiUrl: "https://api.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        initData: RAW_INIT_DATA,
      }),
    ).rejects.toThrow(/Invalid initData signature/);
  });
});
