import { afterEach, describe, expect, it, vi } from "vitest";

import { requestTelegramLogin } from "@mobile/auth/telegramLogin";

const telegramPayload = {
  auth_date: 1_700_000_000,
  first_name: "GoGo",
  hash: "abc123",
  id: 12345,
  username: "gogo_user",
};

function createPopup(): Window {
  return {
    closed: false,
    focus: vi.fn(),
  } as unknown as Window;
}

function dispatchTelegramResult({
  origin = "https://oauth.telegram.org",
  popup,
  result = telegramPayload,
}: {
  origin?: string;
  popup: Window;
  result?: typeof telegramPayload | false;
}) {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: JSON.stringify({ event: "auth_result", result }),
      origin,
      source: popup,
    }),
  );
}

describe("telegram login > direct popup", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("requestTelegramLogin > opens Telegram synchronously from the original click", async () => {
    const popup = createPopup();
    const open = vi.spyOn(window, "open").mockReturnValue(popup);

    const login = requestTelegramLogin("8471948428");
    expect(open).toHaveBeenCalledOnce();
    expect(open.mock.calls[0]?.[0]).toContain(
      "https://oauth.telegram.org/auth?bot_id=8471948428",
    );
    expect(open.mock.calls[0]?.[0]).toContain(
      `origin=${encodeURIComponent(window.location.origin)}`,
    );
    dispatchTelegramResult({ popup });

    await expect(login).resolves.toEqual(telegramPayload);
    expect(
      document.getElementById("gogocash-telegram-login-overlay"),
    ).toBeNull();
    expect(
      document.querySelector('script[src*="telegram-widget.js"]'),
    ).toBeNull();
  });

  it("requestTelegramLogin > ignores forged cross-origin popup messages", async () => {
    const popup = createPopup();
    vi.spyOn(window, "open").mockReturnValue(popup);
    const login = requestTelegramLogin("8471948428");
    let settled = false;
    void login.finally(() => {
      settled = true;
    });

    dispatchTelegramResult({
      origin: "https://evil.example",
      popup,
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    dispatchTelegramResult({ popup });
    await expect(login).resolves.toEqual(telegramPayload);
  });

  it("requestTelegramLogin > blocked popup > rejects instead of leaving auth busy", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);

    await expect(requestTelegramLogin("8471948428")).rejects.toMatchObject({
      code: "auth/popup-blocked",
    });
  });

  it("requestTelegramLogin > provider cancellation > preserves silent-cancel semantics", async () => {
    const popup = createPopup();
    vi.spyOn(window, "open").mockReturnValue(popup);
    const login = requestTelegramLogin("8471948428");

    dispatchTelegramResult({ popup, result: false });

    await expect(login).rejects.toMatchObject({
      code: "auth/popup-closed-by-user",
    });
  });

  it("requestTelegramLogin > popup closes after auth > reads the credentialed fallback result", async () => {
    vi.useFakeTimers();
    const popup = createPopup();
    vi.spyOn(window, "open").mockReturnValue(popup);
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({ user: telegramPayload }),
      ok: true,
    }) as unknown as typeof fetch;
    const login = requestTelegramLogin("8471948428", fetchImpl);

    Object.defineProperty(popup, "closed", {
      configurable: true,
      value: true,
    });
    await vi.advanceTimersByTimeAsync(100);

    await expect(login).resolves.toEqual(telegramPayload);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://oauth.telegram.org/auth/get",
      expect.objectContaining({
        credentials: "include",
        method: "POST",
      }),
    );
  });

  it("requestTelegramLogin > provider never responds > settles with a timeout", async () => {
    vi.useFakeTimers();
    const popup = createPopup();
    vi.spyOn(window, "open").mockReturnValue(popup);
    const login = requestTelegramLogin("8471948428");
    const rejection = expect(login).rejects.toMatchObject({
      code: "auth/popup-timeout",
    });

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

    await rejection;
  });
});
