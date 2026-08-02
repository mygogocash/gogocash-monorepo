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

import {
  ANALYTICS_EVENTS,
  trackLoginFailed,
  trackLogout,
  trackSignupStarted,
  trackWithdrawBlocked,
  trackWithdrawFailed,
  trackWithdrawFormError,
  trackWithdrawMethodSelected,
  trackWithdrawRequested,
  trackWithdrawStarted,
} from "@mobile/analytics/events";
import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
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

describe("D9 withdraw + auth helpers", () => {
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

  it("declares withdraw + auth schema event names", () => {
    expect(ANALYTICS_EVENTS.withdrawStarted).toBe("withdraw_started");
    expect(ANALYTICS_EVENTS.withdrawMethodSelected).toBe(
      "withdraw_method_selected",
    );
    expect(ANALYTICS_EVENTS.withdrawFormError).toBe("withdraw_form_error");
    expect(ANALYTICS_EVENTS.withdrawRequested).toBe("withdraw_requested");
    expect(ANALYTICS_EVENTS.withdrawBlocked).toBe("withdraw_blocked");
    expect(ANALYTICS_EVENTS.withdrawFailed).toBe("withdraw_failed");
    expect(ANALYTICS_EVENTS.signupStarted).toBe("signup_started");
    expect(ANALYTICS_EVENTS.loginFailed).toBe("login_failed");
    expect(ANALYTICS_EVENTS.logout).toBe("logout");
    expect(ANALYTICS_EVENTS).not.toHaveProperty("userLogin");
  });

  it("trackWithdrawStarted > emits balance_band, never raw balance", () => {
    const { capture } = makeAdapter();
    trackWithdrawStarted(null, { balance: 3180.24, entryPoint: "wallet" });
    expect(capture.mock.calls[0][0]).toBe("withdraw_started");
    expect(capture.mock.calls[0][1]).toMatchObject({
      balance_band: "1000-5000",
      entry_point: "wallet",
    });
    expect(capture.mock.calls[0][1]).not.toHaveProperty("balance");
    expect(JSON.stringify(capture.mock.calls[0][1])).not.toContain("3180");
  });

  it("trackWithdrawMethodSelected > emits withdraw_method", () => {
    const { capture } = makeAdapter();
    trackWithdrawMethodSelected(null, {
      method: "bank_transfer",
      isFirstTime: true,
    });
    expect(capture.mock.calls[0][0]).toBe("withdraw_method_selected");
    expect(capture.mock.calls[0][1]).toMatchObject({
      withdraw_method: "bank_transfer",
      is_first_time: true,
    });
  });

  it("trackWithdrawFormError > emits field/error_type only", () => {
    const { capture } = makeAdapter();
    trackWithdrawFormError(null, {
      fieldName: "amount",
      errorType: "min_amount",
      attemptNumber: 2,
    });
    expect(capture.mock.calls[0][0]).toBe("withdraw_form_error");
    expect(capture.mock.calls[0][1]).toMatchObject({
      field_name: "amount",
      error_type: "min_amount",
      attempt_number: 2,
    });
    expect(capture.mock.calls[0][1]).not.toHaveProperty("amount");
    expect(capture.mock.calls[0][1]).not.toHaveProperty("account_number");
  });

  it("trackWithdrawRequested > amount_band only (no raw amount / account)", () => {
    const { capture } = makeAdapter();
    trackWithdrawRequested(null, {
      amount: 500,
      method: "bank_transfer",
      currency: "THB",
      balanceAfter: 2680,
    });
    expect(capture.mock.calls[0][0]).toBe("withdraw_requested");
    expect(capture.mock.calls[0][1]).toMatchObject({
      amount_band: "500-1000",
      withdraw_method: "bank_transfer",
      currency: "THB",
      balance_band_after: "1000-5000",
    });
    expect(capture.mock.calls[0][1]).not.toHaveProperty("amount");
    expect(capture.mock.calls[0][1]).not.toHaveProperty("account_number");
    expect(JSON.stringify(capture.mock.calls[0][1])).not.toMatch(/account/i);
  });

  it("trackWithdrawBlocked / Failed > closed reason enums", () => {
    const { capture } = makeAdapter();
    trackWithdrawBlocked(null, { blockReason: "min_amount", amount: 100 });
    trackWithdrawFailed(null, {
      failureReason: "network",
      amount: 500,
      retryEligible: true,
    });
    expect(capture.mock.calls[0][0]).toBe("withdraw_blocked");
    expect(capture.mock.calls[0][1]).toMatchObject({
      block_reason: "min_amount",
      amount_band: "100-500",
    });
    expect(capture.mock.calls[1][0]).toBe("withdraw_failed");
    expect(capture.mock.calls[1][1]).toMatchObject({
      failure_reason: "network",
      amount_band: "500-1000",
      retry_eligible: true,
    });
  });

  it("trackSignupStarted / loginFailed / logout > schema props", () => {
    const { capture } = makeAdapter();
    trackSignupStarted(null, { authProvider: "phone", source: "register" });
    trackLoginFailed(null, {
      authProvider: "email",
      failureReason: "wrong-password",
      attemptNumber: 1,
    });
    trackLogout(null, { trigger: "user", sessionDurationS: 120 });
    expect(capture.mock.calls[0][0]).toBe("signup_started");
    expect(capture.mock.calls[0][1]).toMatchObject({
      auth_provider: "phone",
      source_section: "register",
    });
    expect(capture.mock.calls[1][0]).toBe("login_failed");
    expect(capture.mock.calls[1][1]).toMatchObject({
      auth_provider: "email",
      failure_reason: "wrong-password",
      attempt_number: 1,
    });
    expect(capture.mock.calls[2][0]).toBe("logout");
    expect(capture.mock.calls[2][1]).toMatchObject({
      trigger: "user",
      session_duration_s: 120,
    });
  });
});
