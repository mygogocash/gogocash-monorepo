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
import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  MINT_AUTO_RETRY_LIMIT,
  decideMintRecovery,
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
});

describe("mint retry Thai copy", () => {
  it("translates the exhausted state and the back action", () => {
    expect(translateCopy(EXHAUSTED_COPY, "th")).toBe(
      "ลิงก์เงินคืนยังไม่เปิด ลองอีกครั้ง หรือกลับไป",
    );
    expect(translateCopy(EXHAUSTED_COPY, "vi")).toBe(
      "Liên kết hoàn tiền chưa mở. Thử lại, hoặc quay lại.",
    );
    expect(translateCopy(GO_BACK_COPY, "th")).toBe("กลับ");
    expect(translateCopy(GO_BACK_COPY, "vi")).toBe("Quay lại");
  });
});
