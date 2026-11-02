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

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn(async () => undefined) },
  Platform: {
    OS: "web",
    select: (spec: { web?: unknown; default?: unknown }) =>
      spec.web ?? spec.default,
  },
}));

import {
  trackMintRetryAttempted,
  trackMintRetryFailed,
  trackMintRetrySucceeded,
} from "@mobile/analytics/events";
import { MINT_RETRY_STAGES } from "@gogocash/analytics-schema";
import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  trackClientEvent,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  MINT_AUTO_RETRY_LIMIT,
  decideMintRecovery,
  isAutoRetryableMintFailure,
} from "@mobile/features/mintRetry";
import { translateCopy } from "@mobile/i18n/messages";
import {
  _resetConsentCacheForTesting,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";

const EXHAUSTED_COPY = "The cashback link did not open. Try again, or go back.";
const GO_BACK_COPY = "Go back";

describe("decideMintRecovery", () => {
  it("auto-retries a failed mint exactly once", () => {
    expect(MINT_AUTO_RETRY_LIMIT).toBe(1);
    expect(
      decideMintRecovery({
        stage: "affiliate_link_failed",
        retriesUsed: 0,
        isGuest: false,
        retryable: true,
      }),
    ).toBe("auto_retry");
    expect(
      decideMintRecovery({
        stage: "affiliate_link_failed",
        retriesUsed: 1,
        isGuest: false,
        retryable: true,
      }),
    ).toBe("show_continue");
    expect(
      decideMintRecovery({
        stage: "affiliate_link_failed",
        retriesUsed: 2,
        isGuest: false,
        retryable: true,
      }),
    ).toBe("show_continue");
  });

  it("auto-retries a redirect stall once, then shows continue", () => {
    expect(
      decideMintRecovery({
        stage: "redirect_stalled",
        retriesUsed: 0,
        isGuest: false,
        retryable: true,
      }),
    ).toBe("auto_retry");
    expect(
      decideMintRecovery({
        stage: "redirect_stalled",
        retriesUsed: 1,
        isGuest: false,
        retryable: true,
      }),
    ).toBe("show_continue");
  });

  it("does not retry a failure a second attempt cannot fix", () => {
    expect(
      decideMintRecovery({
        stage: "affiliate_link_failed",
        retriesUsed: 0,
        isGuest: false,
        retryable: false,
      }),
    ).toBe("show_continue");
  });

  it("sends a guest login_required into login-then-mint", () => {
    expect(
      decideMintRecovery({
        stage: "login_required",
        retriesUsed: 0,
        isGuest: true,
        retryable: false,
      }),
    ).toBe("login_then_mint");
    expect(
      decideMintRecovery({
        stage: "login_required",
        retriesUsed: 1,
        isGuest: false,
        retryable: true,
      }),
    ).toBe("login_then_mint");
  });

  it("does not leave a guest on the mint wall", () => {
    expect(
      decideMintRecovery({
        stage: "affiliate_link_failed",
        retriesUsed: 0,
        isGuest: true,
        retryable: true,
      }),
    ).toBe("login_then_mint");
    expect(
      decideMintRecovery({
        stage: "redirect_stalled",
        retriesUsed: 0,
        isGuest: true,
        retryable: true,
      }),
    ).toBe("login_then_mint");
  });
});

/*
 * #5242: only a transient failure is retried without a tap: the
 * abandoned mint finishes server-side, so the retry is a cache read. A
 * provider failure means the API already fenced the mint or asked us to back
 * off, so an immediate retry cannot succeed. It keeps the manual Try again.
 */
describe("isAutoRetryableMintFailure (#5242)", () => {
  it.each([
    ["timeout", undefined],
    ["network_error", undefined],
  ] as const)("retries %s without a tap", (reason, status) => {
    expect(isAutoRetryableMintFailure(reason, status)).toBe(true);
  });

  it.each([
    ["server_error", 502],
    ["server_error", 500],
    ["rate_limited", 429],
    ["server_error", 503],
    ["terms_required", 428],
    ["quota_rationed", 422],
    ["offer_unavailable", 422],
    ["unauthorized", 401],
    ["invalid_url", undefined],
  ] as const)("leaves %s (%s) to the member's own tap", (reason, status) => {
    expect(isAutoRetryableMintFailure(reason, status)).toBe(false);
  });
});

describe("mint retry events", () => {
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
  });

  function captureEvents() {
    const capture = vi.fn();
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        capture(event, props);
      },
    });
    return capture;
  }

  it("emits stage and reason only", () => {
    const capture = captureEvents();
    trackMintRetryAttempted(null, {
      stage: "affiliate_link_failed",
      reason: "timeout",
    });
    trackMintRetrySucceeded(null, {
      stage: "redirect_stalled",
      reason: "redirect_timeout",
    });
    trackMintRetryFailed(null, {
      stage: "affiliate_link_failed",
      reason: "https://merchant.example/user/123?aff_sub=user_id:abc",
    });

    expect(capture.mock.calls.map((call) => call[0])).toEqual([
      "mint_retry_attempted",
      "mint_retry_succeeded",
      "mint_retry_failed",
    ]);
    expect(capture.mock.calls[0][1]).toMatchObject({
      stage: "affiliate_link_failed",
      reason: "timeout",
    });
    expect(capture.mock.calls[1][1]).toMatchObject({
      stage: "redirect_stalled",
      reason: "redirect_timeout",
    });
    expect(capture.mock.calls[2][1]).toMatchObject({
      stage: "affiliate_link_failed",
      reason: "unspecified",
    });
    for (const call of capture.mock.calls) {
      const props = call[1] as Record<string, unknown>;
      expect(props).not.toHaveProperty("email");
      expect(props).not.toHaveProperty("phone");
      expect(props).not.toHaveProperty("brand_name");
      expect(props).not.toHaveProperty("deeplink");
      expect(props).not.toHaveProperty("destination_url");
      expect(JSON.stringify(props)).not.toMatch(/https?:|@|user_id/i);
    }
  });

  // #5242: EVENT_PAYLOAD_KEYS is an allowlist, and a missing or null
  // entry makes the event UNCONSTRAINED. The typed helpers above can only send
  // declared keys, so only an undeclared key proves the entry is there.
  it.each([
    "mint_retry_attempted",
    "mint_retry_succeeded",
    "mint_retry_failed",
  ] as const)("%s drops a key it does not declare", (event) => {
    const capture = captureEvents();
    trackClientEvent(event, {
      stage: "affiliate_link_failed",
      reason: "timeout",
      offer_id: "339",
    } as never);

    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls[0][1]).toMatchObject({
      stage: "affiliate_link_failed",
      reason: "timeout",
    });
    expect(capture.mock.calls[0][1]).not.toHaveProperty("offer_id");
  });

  // #5242: the stage values are a closed list, like last_stage.
  it("names only the two stages a retry can start from", () => {
    expect(MINT_RETRY_STAGES).toEqual([
      "affiliate_link_failed",
      "redirect_stalled",
    ]);
  });
});

describe("mint retry Thai copy", () => {
  it("translates the exhausted state and the back action", () => {
    // #5242: the same word for cashback as the heading above it,
    // "ไม่สามารถเปิดการติดตามแคชแบ็กได้".
    expect(translateCopy(EXHAUSTED_COPY, "th")).toBe(
      "ลิงก์แคชแบ็กยังไม่เปิด ลองอีกครั้ง หรือกลับไป",
    );
    expect(translateCopy(EXHAUSTED_COPY, "vi")).toBe(
      "Liên kết hoàn tiền chưa mở. Thử lại, hoặc quay lại.",
    );
    expect(translateCopy(GO_BACK_COPY, "th")).toBe("กลับ");
    expect(translateCopy(GO_BACK_COPY, "vi")).toBe("Quay lại");
  });
});
