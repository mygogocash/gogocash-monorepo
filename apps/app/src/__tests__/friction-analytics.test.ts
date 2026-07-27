import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

vi.mock("@sentry/react-native", () => ({
  captureException: vi.fn(() => "sentry-exc-1"),
  captureMessage: vi.fn(() => "sentry-msg-1"),
  init: vi.fn(),
  setUser: vi.fn(),
}));

import * as Sentry from "@sentry/react-native";

import { ApiError, createMobileApiClient } from "@mobile/api/client";
import { API_SLOW_THRESHOLD_MS } from "@mobile/analytics/endpointGroup";
import {
  ANALYTICS_EVENTS,
  trackApiRequestFailed,
  trackApiSlowResponse,
  trackEmptyStateShown,
  trackErrorScreenShown,
  trackException,
} from "@mobile/analytics/events";
import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import type { MobileSessionStore } from "@mobile/auth/session";
import { captureHandledException } from "@mobile/observability/client";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";

function makeAdapter() {
  const capture = vi.fn();
  registerAnalyticsAdapter({
    name: "PH",
    track: (event, props) => {
      capture(event, props);
    },
  });
  return { capture };
}

function createSessionStore(token: string | null): MobileSessionStore {
  return {
    getSession: vi.fn(async () =>
      token
        ? {
            access_token: token,
            email: "tester@gogocash.co",
            username: "tester",
          }
        : null,
    ),
    setSession: vi.fn(),
    clearSession: vi.fn(async () => {
      token = null;
    }),
  };
}

describe("D9 friction analytics helpers", () => {
  beforeEach(async () => {
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ recorded: true }), { status: 200 }),
      ),
    );
    await writeGranularConsent({ product_analytics: true });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("declares friction schema event names", () => {
    expect(ANALYTICS_EVENTS.exception).toBe("$exception");
    expect(ANALYTICS_EVENTS.apiRequestFailed).toBe("api_request_failed");
    expect(ANALYTICS_EVENTS.apiSlowResponse).toBe("api_slow_response");
    expect(ANALYTICS_EVENTS.emptyStateShown).toBe("empty_state_shown");
    expect(ANALYTICS_EVENTS.errorScreenShown).toBe("error_screen_shown");
  });

  it("trackException > emits schema props via the bus", () => {
    const { capture } = makeAdapter();
    trackException({
      exceptionType: "TypeError",
      sentryEventId: "evt-1",
      pageType: "wallet",
      isFatal: false,
    });
    expect(capture).toHaveBeenCalledWith(
      "$exception",
      expect.objectContaining({
        exception_type: "TypeError",
        sentry_event_id: "evt-1",
        page_type: "wallet",
        is_fatal: false,
      }),
    );
  });

  it("trackApiRequestFailed / trackApiSlowResponse > emit schema props", () => {
    const { capture } = makeAdapter();
    trackApiRequestFailed({
      endpointGroup: "withdraw/check",
      statusCode: 502,
      latencyMs: 90,
      retryCount: 0,
    });
    trackApiSlowResponse({
      endpointGroup: "offer",
      latencyMs: 3100,
      thresholdMs: API_SLOW_THRESHOLD_MS,
    });
    expect(capture).toHaveBeenCalledWith(
      "api_request_failed",
      expect.objectContaining({
        endpoint_group: "withdraw/check",
        status_code: 502,
        latency_ms: 90,
        retry_count: 0,
      }),
    );
    expect(capture).toHaveBeenCalledWith(
      "api_slow_response",
      expect.objectContaining({
        endpoint_group: "offer",
        latency_ms: 3100,
        threshold_ms: API_SLOW_THRESHOLD_MS,
      }),
    );
  });

  it("trackEmptyStateShown / trackErrorScreenShown > emit schema props", () => {
    const { capture } = makeAdapter();
    trackEmptyStateShown({ pageType: "favorite" });
    trackErrorScreenShown({
      pageType: "wallet",
      errorType: "error",
      isRetryable: true,
    });
    expect(capture).toHaveBeenCalledWith(
      "empty_state_shown",
      expect.objectContaining({ page_type: "favorite" }),
    );
    expect(capture).toHaveBeenCalledWith(
      "error_screen_shown",
      expect.objectContaining({
        page_type: "wallet",
        error_type: "error",
        is_retryable: true,
      }),
    );
  });
});

describe("D9 friction > api client wiring", () => {
  beforeEach(async () => {
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    await writeGranularConsent({ product_analytics: true });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
  });

  it("api client > given HTTP failure > then emits api_request_failed with endpoint_group", async () => {
    const { capture } = makeAdapter();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () =>
        Response.json({ message: "bad gateway" }, { status: 502 }),
      ),
      sessionStore: createSessionStore(null),
    });

    await expect(client.get("/wallet")).rejects.toBeInstanceOf(ApiError);

    expect(capture).toHaveBeenCalledWith(
      "api_request_failed",
      expect.objectContaining({
        endpoint_group: "wallet",
        status_code: 502,
      }),
    );
    expect(capture).not.toHaveBeenCalledWith(
      "api_slow_response",
      expect.anything(),
    );
  });

  it("api client > given slow success > then emits api_slow_response", async () => {
    const { capture } = makeAdapter();
    const nowSpy = vi
      .spyOn(Date, "now")
      .mockReturnValueOnce(0)
      .mockReturnValue(API_SLOW_THRESHOLD_MS + 25);
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () => Response.json({ ok: true })),
      sessionStore: createSessionStore("tok"),
    });

    try {
      await expect(client.get("/offer/top-brands")).resolves.toEqual({
        ok: true,
      });
      expect(capture).toHaveBeenCalledWith(
        "api_slow_response",
        expect.objectContaining({
          endpoint_group: "offer/top-brands",
          threshold_ms: API_SLOW_THRESHOLD_MS,
          latency_ms: API_SLOW_THRESHOLD_MS + 25,
        }),
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("api client > given network failure > then emits api_request_failed status 0", async () => {
    const { capture } = makeAdapter();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
      sessionStore: createSessionStore(null),
    });

    await expect(client.get("/profile")).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
    });

    expect(capture).toHaveBeenCalledWith(
      "api_request_failed",
      expect.objectContaining({
        endpoint_group: "profile",
        status_code: 0,
      }),
    );
  });
});

describe("D9 friction > observability choke point", () => {
  beforeEach(async () => {
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ recorded: true }), { status: 200 }),
      ),
    );
    await writeGranularConsent({ product_analytics: true });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("captureHandledException > given Error > then emits $exception with sentry id", () => {
    const { capture } = makeAdapter();
    captureHandledException(new TypeError("boom"), { page_type: "withdraw" });

    expect(Sentry.captureException).toHaveBeenCalled();
    expect(capture).toHaveBeenCalledWith(
      "$exception",
      expect.objectContaining({
        exception_type: "TypeError",
        sentry_event_id: "sentry-exc-1",
        page_type: "withdraw",
        is_fatal: false,
      }),
    );
  });

  it("captureHandledException > given non-Error > then emits Unknown $exception", () => {
    const { capture } = makeAdapter();
    captureHandledException("string failure");

    expect(Sentry.captureMessage).toHaveBeenCalled();
    expect(capture).toHaveBeenCalledWith(
      "$exception",
      expect.objectContaining({
        exception_type: "Unknown",
        sentry_event_id: "sentry-msg-1",
        is_fatal: false,
      }),
    );
  });
});
