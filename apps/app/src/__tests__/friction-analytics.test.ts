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

import { ApiError, createMobileApiClient } from "@mobile/api/client";
import {
  API_REQUEST_FAILED_SESSION_CAP,
  API_SLOW_RESPONSE_SESSION_CAP,
  API_TELEMETRY_DEDUPE_WINDOW_MS,
  classifyApiErrorClass,
  resetApiTelemetryBudgetForTests,
} from "@mobile/analytics/apiTelemetryBudget";
import { resetExceptionTelemetryBudgetForTests } from "@mobile/observability/exceptionTelemetryBudget";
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
  const captureException = vi.fn();
  registerAnalyticsAdapter({
    name: "PH",
    track: (event, props) => {
      capture(event, props);
    },
    captureException: (error, context) => {
      captureException(error, context);
    },
  });
  return { capture, captureException };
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
    resetApiTelemetryBudgetForTests();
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
    resetApiTelemetryBudgetForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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
      pageType: "wallet",
      isFatal: false,
    });
    expect(capture).toHaveBeenCalledWith(
      "$exception",
      expect.objectContaining({
        exception_type: "TypeError",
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
        error_class: "server",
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

  it("api telemetry budget > suppresses expected auth 401/403 and still emits server failures", () => {
    const { capture } = makeAdapter();
    resetApiTelemetryBudgetForTests();

    trackApiRequestFailed({
      endpointGroup: "gototrack/settings",
      statusCode: 401,
    });
    trackApiRequestFailed({
      endpointGroup: "user/profile",
      statusCode: 403,
    });
    trackApiRequestFailed({
      endpointGroup: "withdraw/check",
      statusCode: 502,
    });

    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      "api_request_failed",
      expect.objectContaining({
        endpoint_group: "withdraw/check",
        status_code: 502,
        error_class: "server",
      }),
    );
  });

  it("api telemetry budget > dedupes identical failures for 60s and carries suppressed_count", () => {
    const { capture } = makeAdapter();
    resetApiTelemetryBudgetForTests();

    trackApiRequestFailed({
      endpointGroup: "gototrack/settings",
      statusCode: 502,
    });
    trackApiRequestFailed({
      endpointGroup: "gototrack/settings",
      statusCode: 502,
    });
    trackApiRequestFailed({
      endpointGroup: "gototrack/settings",
      statusCode: 502,
    });

    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(
      "api_request_failed",
      expect.objectContaining({
        endpoint_group: "gototrack/settings",
        status_code: 502,
        error_class: "server",
      }),
    );

    // Advance past the dedupe window — next emit carries suppressed_count.
    const afterWindow = Date.now() + API_TELEMETRY_DEDUPE_WINDOW_MS + 1;
    vi.spyOn(Date, "now").mockReturnValue(afterWindow);
    trackApiRequestFailed({
      endpointGroup: "gototrack/settings",
      statusCode: 502,
    });

    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture).toHaveBeenLastCalledWith(
      "api_request_failed",
      expect.objectContaining({
        endpoint_group: "gototrack/settings",
        status_code: 502,
        error_class: "server",
        suppressed_count: 2,
      }),
    );
  });

  it("api telemetry budget > caps api_request_failed at 20 and api_slow_response at 10 per session", () => {
    const { capture } = makeAdapter();
    resetApiTelemetryBudgetForTests();

    for (let i = 0; i < API_REQUEST_FAILED_SESSION_CAP + 5; i += 1) {
      trackApiRequestFailed({
        endpointGroup: `wallet/${i}`,
        statusCode: 502,
      });
    }
    expect(
      capture.mock.calls.filter(([event]) => event === "api_request_failed"),
    ).toHaveLength(API_REQUEST_FAILED_SESSION_CAP);

    capture.mockClear();
    resetApiTelemetryBudgetForTests();

    for (let i = 0; i < API_SLOW_RESPONSE_SESSION_CAP + 5; i += 1) {
      trackApiSlowResponse({
        endpointGroup: `offer/${i}`,
        latencyMs: 4000,
        thresholdMs: API_SLOW_THRESHOLD_MS,
      });
    }
    expect(
      capture.mock.calls.filter(([event]) => event === "api_slow_response"),
    ).toHaveLength(API_SLOW_RESPONSE_SESSION_CAP);
  });

  it("classifyApiErrorClass > maps status codes to low-cardinality classes", () => {
    expect(classifyApiErrorClass(0)).toBe("network");
    expect(classifyApiErrorClass(401)).toBe("auth");
    expect(classifyApiErrorClass(403)).toBe("auth");
    expect(classifyApiErrorClass(404)).toBe("not_found");
    expect(classifyApiErrorClass(429)).toBe("rate_limit");
    expect(classifyApiErrorClass(400)).toBe("client");
    expect(classifyApiErrorClass(502)).toBe("server");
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
    resetApiTelemetryBudgetForTests();
    unregisterAnalyticsAdapter("PH");
    // writeGranularConsent POSTs /pdpa/consent to envDefaults.apiUrl.
    // Unstubbed CI hangs until hookTimeout against api-staging (same as analytics-events.test.ts).
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ recorded: true }), { status: 200 }),
      ),
    );
    await writeGranularConsent({ product_analytics: true });
  });

  afterEach(() => {
    unregisterAnalyticsAdapter("PH");
    resetApiTelemetryBudgetForTests();
    vi.unstubAllGlobals();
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
    // The PostHog exception budget is per-session module state, so without this
    // the second test in this block is deduped against the first and sees no
    // adapter call. Same contract as resetApiTelemetryBudgetForTests above.
    resetExceptionTelemetryBudgetForTests();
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

  it("captureHandledException > given Error > then uses adapter captureException (not bus $exception)", () => {
    const { capture, captureException } = makeAdapter();
    const error = new TypeError("boom");
    captureHandledException(error, { page_type: "withdraw" });

    expect(capture).not.toHaveBeenCalledWith(
      "$exception",
      expect.anything(),
    );
    // PostHog is the only exception sink: exactly one capture per failure, and
    // the context is the caller's (redacted) properties plus the derived fields.
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      page_type: "withdraw",
      env: expect.stringMatching(/^(production|staging|development)$/),
      app_version: "1.0.0",
      release: "1.0.0",
      platform: expect.stringMatching(/^(web|ios|android)$/),
      severity: "error",
      route_group: "withdraw",
    });
  });

  it("captureHandledException > stamps env and app_version so release-quality insights can see $exception", () => {
    // #1397: $exception events carried neither `env` nor `app_version`, so the
    // exception_weekly_by_release insight (env=production filter, app_version
    // breakdown) and both release alerts built on it had never matched a single
    // event. These two keys must use the same derivations as the bus's global
    // super properties, or exceptions land in a different "environment" than
    // every other event from the same session.
    const { captureException } = makeAdapter();
    captureHandledException(new TypeError("boom"), { page_type: "withdraw" });

    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        env: expect.stringMatching(/^(production|staging|development)$/),
        app_version: "1.0.0",
      }),
    );
  });

  it("captureHandledException > given non-Error > then uses adapter captureException with Unknown context", () => {
    const { capture, captureException } = makeAdapter();
    captureHandledException("string failure");

    expect(capture).not.toHaveBeenCalledWith(
      "$exception",
      expect.anything(),
    );
    // The non-Error value is wrapped so PostHog still receives a real Error
    // carrying the original text.
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(
      expect.objectContaining({ message: "string failure" }),
      {
        env: expect.stringMatching(/^(production|staging|development)$/),
        app_version: "1.0.0",
        release: "1.0.0",
        platform: expect.stringMatching(/^(web|ios|android)$/),
        severity: "error",
      },
    );
    expect(captureException.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  });

  it("captureHandledException > forwards caller context (status/ids/fingerprint) to PH", () => {
    // Regression for the affiliate mint fallback: the call site attaches these
    // so PostHog can tell a 503 provider outage from a one-off 429 and group
    // each reason separately. Previously emitExceptionTelemetry dropped them, so
    // properties.status was null on every event and grouping never reached PH.
    const { captureException } = makeAdapter();
    captureHandledException(new Error("affiliate_mint_fallback:server_error"), {
      offerId: 339,
      merchantId: 7339,
      status: 503,
      $exception_fingerprint: "affiliate_mint_fallback:server_error",
    });

    expect(captureException).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "affiliate_mint_fallback:server_error",
      }),
      expect.objectContaining({
        offerId: 339,
        merchantId: 7339,
        status: 503,
        $exception_fingerprint: "affiliate_mint_fallback:server_error",
        severity: "error",
      }),
    );
  });

  it("captureHandledException > redacts sensitive keys in forwarded context", () => {
    // Forwarding caller context must not weaken the zero-secret-leak contract:
    // the PH path redacts sensitive keys before anything leaves the device.
    const { captureException } = makeAdapter();
    captureHandledException(new Error("boom"), {
      offerId: 339,
      email: "member@example.com",
      access_token: "super-secret",
    });

    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        offerId: 339,
        email: "[Filtered]",
        access_token: "[Filtered]",
      }),
    );
  });
});
