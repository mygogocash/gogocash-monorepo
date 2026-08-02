import { describe, expect, it, vi } from "vitest";

import { createMobileApiClient } from "@mobile/api/client";
import type { MobileSession, MobileSessionStore } from "@mobile/auth/session";
import { createGoGoTrackApi } from "@mobile/gototrack/api";
import type { GoGoTrackBaseClient } from "@mobile/gototrack/api";

function createBaseClient() {
  return {
    get: vi.fn(async () => ({
      ok: true,
    })) as unknown as GoGoTrackBaseClient["get"],
    post: vi.fn(async () => ({
      ok: true,
    })) as unknown as GoGoTrackBaseClient["post"],
  } as GoGoTrackBaseClient & {
    get: ReturnType<typeof vi.fn>;
    post: ReturnType<typeof vi.fn>;
  };
}

describe("GoGoTrack mobile API wrapper", () => {
  it("live api > pins reads and mutations to the initiating mobile session identity", async () => {
    const baseClient = createBaseClient();
    const requestIdentity = {
      accessToken: "token-account-a",
      accountId: "account-a",
    };
    const requestOptions = {
      expectedSessionIdentity: requestIdentity,
    };
    const api = createGoGoTrackApi(baseClient, requestIdentity);

    await api.getTimeline();
    await api.updateSettings({ backgroundPromptsEnabled: true });

    expect(baseClient.get).toHaveBeenCalledWith(
      "/gototrack/timeline",
      requestOptions,
    );
    expect(baseClient.post).toHaveBeenCalledWith(
      "/gototrack/settings",
      { backgroundPromptsEnabled: true },
      undefined,
      requestOptions,
    );
  });

  it("live api > A wrapper cannot write settings after the shared store switches to B", async () => {
    let storedSession: MobileSession | null = {
      access_token: "token-a",
      _id: "account-a",
    };
    const sessionStore: MobileSessionStore = {
      getSession: async () => storedSession,
      setSession: async (session) => {
        storedSession = session;
      },
      clearSession: async () => {
        storedSession = null;
      },
    };
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" },
        status: 200,
      }),
    ) as unknown as typeof fetch;
    const client = createMobileApiClient({
      baseUrl: "https://api.test",
      fetchImpl,
      sessionStore,
    });
    const apiForAccountA = createGoGoTrackApi(client, {
      accessToken: "token-a",
      accountId: "account-a",
    });

    storedSession = { access_token: "token-b", _id: "account-b" };

    await expect(
      apiForAccountA.updateSettings({ backgroundPromptsEnabled: true }),
    ).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("detection api > given package detection > then posts detection body to backend", async () => {
    const baseClient = createBaseClient();
    const api = createGoGoTrackApi(baseClient);

    await api.detect({
      method: "android_package",
      packageName: "com.shopee.th",
      observedAt: "2026-05-23T09:00:00.000Z",
      platform: "android",
    });

    expect(baseClient.post).toHaveBeenCalledWith("/gototrack/detect", {
      method: "android_package",
      packageName: "com.shopee.th",
      observedAt: "2026-05-23T09:00:00.000Z",
      platform: "android",
    });
  });

  it("activation api > given matched merchant > then posts activation body to backend", async () => {
    const baseClient = createBaseClient();
    const api = createGoGoTrackApi(baseClient);

    await api.activate({
      detectionEventId: "detection-1",
      merchantId: "merchant-shopee",
      offerId: 101,
      networkMerchantId: 201,
      source: "gototrack",
    });

    expect(baseClient.post).toHaveBeenCalledWith("/gototrack/activate", {
      detectionEventId: "detection-1",
      merchantId: "merchant-shopee",
      offerId: 101,
      networkMerchantId: 201,
      source: "gototrack",
    });
  });

  it("settings api > given partial settings > then posts settings body to backend", async () => {
    const baseClient = createBaseClient();
    const api = createGoGoTrackApi(baseClient);

    await api.updateSettings({ enabled: true });

    expect(baseClient.post).toHaveBeenCalledWith("/gototrack/settings", {
      enabled: true,
    });
  });
  it("detect > minimizes URL and notification text before upload", async () => {
    const baseClient = createBaseClient();
    const api = createGoGoTrackApi(baseClient);

    await api.detect({
      method: "notification",
      notificationText:
        "Shopee order 123456789 for +66 81 234 5678 user test@example.com https://merchant.example/receipt?token=secret",
      observedAt: "2026-05-23T09:00:00.000Z",
      platform: "android",
      url: "https://pages.lazada.co.th/wow/i/th/campaign?token=secret#fragment",
    });

    expect(baseClient.post).toHaveBeenCalledWith(
      "/gototrack/detect",
      expect.objectContaining({
        method: "notification",
        notificationText:
          "Shopee order [redacted-number] for [redacted-phone] user [redacted-email] [redacted-url]",
        observedAt: "2026-05-23T09:00:00.000Z",
        platform: "android",
        url: "https://pages.lazada.co.th",
      }),
    );
  });
  it("detect > strips URL credentials before upload", async () => {
    const baseClient = createBaseClient();
    const api = createGoGoTrackApi(baseClient);

    await api.detect({
      method: "browser_url",
      observedAt: "2026-05-23T09:00:00.000Z",
      platform: "android",
      url: "https://user:secret@Merchant.Example:8443/path?token=secret#fragment",
    });

    expect(baseClient.post).toHaveBeenCalledWith(
      "/gototrack/detect",
      expect.objectContaining({
        url: "https://merchant.example:8443",
      }),
    );
  });
});
