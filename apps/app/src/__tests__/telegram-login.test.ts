import { afterEach, describe, expect, it, vi } from "vitest";

import {
  exchangeTelegramAuth,
  getTelegramBotId,
  isTelegramLoginConfigured,
} from "@mobile/auth/telegramLogin";
import { mapLoginResponseToMobileSession } from "@mobile/auth/firebaseLogin";

describe("telegram login > exchangeTelegramAuth", () => {
  const telegramPayload = {
    id: 12345,
    first_name: "GoGo",
    username: "gogo_user",
    auth_date: 1_700_000_000,
    hash: "abc123",
  };

  const okResponse = {
    token: "backend-jwt",
    user: { _id: "user-1", provider: "telegram", username: "gogo_user" },
  };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the public bot-id override when configured", () => {
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_ID", "8471948428");
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_USERNAME", "DifferentBot");

    expect(getTelegramBotId()).toBe("8471948428");
    expect(isTelegramLoginConfigured()).toBe(true);
  });

  it("maps the production GoGoCash bot username to its public bot id", () => {
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_ID", "");
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_USERNAME", "GoGoCashAppBot");

    expect(getTelegramBotId()).toBe("8471948428");
    expect(isTelegramLoginConfigured()).toBe(true);
  });

  it("posts only the exact Telegram-signed payload to /auth/log-in/telegram", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () => Promise.resolve(okResponse),
      ok: true,
      status: 201,
    } as unknown as Response);

    await exchangeTelegramAuth({
      apiUrl: "https://api-staging.gogocash.co",
      country: "TH",
      fetchImpl,
      getConsentId: async () => "install-telegram",
      payload: telegramPayload,
    } as Parameters<typeof exchangeTelegramAuth>[0] & { country: string });

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api-staging.gogocash.co/auth/log-in/telegram");
    expect((init.headers as Record<string, string>)["X-PDPA-Consent-ID"]).toBe(
      "install-telegram",
    );
    expect(JSON.parse(String(init.body))).toEqual(telegramPayload);
  });

  it("exchangeTelegramAuth > given a referral id > then forwards it as referral_id", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () => Promise.resolve(okResponse),
      ok: true,
      status: 201,
    } as unknown as Response);

    await exchangeTelegramAuth({
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      payload: telegramPayload,
      referralId: "K7M2QX",
    });

    const body = JSON.parse(
      String((fetchImpl.mock.calls[0][1] as { body: string }).body),
    ) as Record<string, unknown>;
    expect(body.referral_id).toBe("K7M2QX");
  });

  it("exchangeTelegramAuth > given no referral id > then omits referral_id entirely", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () => Promise.resolve(okResponse),
      ok: true,
      status: 201,
    } as unknown as Response);

    await exchangeTelegramAuth({
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      payload: telegramPayload,
    });

    const body = JSON.parse(
      String((fetchImpl.mock.calls[0][1] as { body: string }).body),
    ) as Record<string, unknown>;
    expect(body).not.toHaveProperty("referral_id");
  });

  it("maps the backend provider into the persisted session", async () => {
    const session = await exchangeTelegramAuth({
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn().mockResolvedValue({
        json: () => Promise.resolve(okResponse),
        ok: true,
        status: 201,
      } as unknown as Response),
      payload: telegramPayload,
    });

    expect(session).toEqual(mapLoginResponseToMobileSession(okResponse));
    expect(session.provider).toBe("telegram");
  });
});
